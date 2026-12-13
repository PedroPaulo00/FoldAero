package com.dreamview.media;

import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import javax.crypto.KeyGenerator;
import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * PIN ou senha do bloqueio e o que está protegido. Guarda só um verificador, assinado por uma chave
 * do Keystore que não sai do aparelho, em um arquivo privado e fora do backup. Sem servidor, não há
 * como recuperar o segredo: desinstalar o app apaga o arquivo e a chave.
 */
final class LockStore {

    private static final String KEY_ALIAS = "foldaero_lock";
    private static final int ITERATIONS = 120_000;
    private static final int FREE_ATTEMPTS = 5;
    private static final long BASE_WAIT_MS = 30_000;
    private static final long MAX_WAIT_MS = 3_600_000;

    private static LockStore instance;

    static synchronized LockStore get(Context context) {
        if (instance == null) instance = new LockStore(context.getApplicationContext());
        return instance;
    }

    // Sessão: vale para o processo inteiro (tela principal, player e seletor de fotos)
    private volatile boolean appUnlocked = false;
    private volatile boolean foldersUnlocked = false;

    private final Context context;
    private final File file;
    private JSONObject data;

    private LockStore(Context context) {
        this.context = context;
        file = new File(context.getNoBackupFilesDir(), "lock.json");
        if (file.exists()) {
            try (InputStream in = new FileInputStream(file)) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[4096];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                data = new JSONObject(out.toString("UTF-8"));
            } catch (IOException | JSONException e) {
                // Arquivo ilegível: nada a verificar, mas nunca libera o que estava protegido
                data = new JSONObject();
            }
        }
    }

    synchronized boolean configured() {
        return data != null;
    }

    synchronized String kind() {
        return data == null ? "" : data.optString("kind", "pin");
    }

    synchronized boolean flag(String name) {
        return data != null && data.optBoolean(name);
    }

    boolean appLocked() {
        return flag("appLock") && !appUnlocked;
    }

    boolean foldersLocked() {
        return !foldersUnlocked;
    }

    boolean hiddenLocked() {
        return appLocked() || (flag("hiddenLock") && !foldersUnlocked);
    }

    /** Sem bloqueio configurado, ou com tudo liberado nesta sessão. */
    boolean authenticated() {
        return !configured() || (!appLocked() && foldersUnlocked);
    }

    synchronized List<String> folders() {
        List<String> out = new ArrayList<>();
        JSONArray arr = data == null ? null : data.optJSONArray("folders");
        if (arr != null) for (int i = 0; i < arr.length(); i++) out.add(arr.optString(i));
        return out;
    }

    /**
     * Milissegundos até poder tentar de novo. Conta pelo tempo desde que o aparelho ligou, que não muda
     * com o relógio do sistema. Esse contador zera ao reiniciar: nesse caso a pausa recomeça inteira.
     */
    synchronized long retryAfter() {
        long pause = data == null ? 0 : data.optLong("pauseMs");
        if (pause <= 0) return 0;
        long now = SystemClock.elapsedRealtime();
        long start = data.optLong("pauseStart");
        if (data.optInt("pauseBoot", -1) != bootCount() || now < start) {
            start = now;
            try {
                JSONObject next = new JSONObject(data.toString());
                markPause(next, pause);
                save(next);
            } catch (IOException | JSONException e) {
                // sem gravar, a pausa recomeça de novo na próxima consulta
            }
        }
        return Math.max(0, pause - (now - start));
    }

    private void markPause(JSONObject target, long pause) throws JSONException {
        target.put("pauseMs", pause);
        target.put("pauseStart", SystemClock.elapsedRealtime());
        target.put("pauseBoot", bootCount());
    }

    private int bootCount() {
        return Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, 0);
    }

    void open(String scope) {
        if ("app".equals(scope) || "all".equals(scope)) appUnlocked = true;
        if ("folders".equals(scope) || "all".equals(scope)) foldersUnlocked = true;
    }

    void close(String scope) {
        if ("app".equals(scope) || "all".equals(scope)) appUnlocked = false;
        if ("folders".equals(scope) || "all".equals(scope)) foldersUnlocked = false;
    }

    /** Cria ou troca o segredo, mantendo as demais opções. */
    synchronized void setSecret(String secret, String kind) throws GeneralSecurityException, IOException, JSONException {
        JSONObject next = data == null ? new JSONObject() : new JSONObject(data.toString());
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        String algorithm = Build.VERSION.SDK_INT >= 26 ? "PBKDF2WithHmacSHA256" : "PBKDF2WithHmacSHA1";
        next.put("kind", kind);
        next.put("algorithm", algorithm);
        next.put("salt", Base64.encodeToString(salt, Base64.NO_WRAP));
        next.put("hash", Base64.encodeToString(digest(secret, salt, algorithm), Base64.NO_WRAP));
        next.put("fails", 0);
        next.put("pauseMs", 0);
        save(next);
        open("all");
    }

    /** 0 se o segredo está certo; -1 se está errado; maior que 0 se ainda precisa esperar. */
    synchronized long verify(String secret) throws GeneralSecurityException, IOException, JSONException {
        if (data == null) return 0;
        long wait = retryAfter();
        if (wait > 0) return wait;
        byte[] salt = Base64.decode(data.optString("salt"), Base64.NO_WRAP);
        byte[] expected = Base64.decode(data.optString("hash"), Base64.NO_WRAP);
        boolean ok = expected.length > 0 && MessageDigest.isEqual(digest(secret, salt, data.optString("algorithm")), expected);
        JSONObject next = new JSONObject(data.toString());
        if (ok) {
            next.put("fails", 0);
            next.put("pauseMs", 0);
            save(next);
            return 0;
        }
        int fails = next.optInt("fails") + 1;
        next.put("fails", fails);
        if (fails >= FREE_ATTEMPTS) {
            long pause = Math.min(MAX_WAIT_MS, BASE_WAIT_MS << Math.min(fails - FREE_ATTEMPTS, 10));
            markPause(next, pause);
            save(next);
            return pause;
        }
        save(next);
        return -1;
    }

    synchronized void setOption(String name, boolean value) throws IOException, JSONException {
        JSONObject next = new JSONObject(data.toString());
        next.put(name, value);
        save(next);
    }

    synchronized void setFolders(JSONArray folders) throws IOException, JSONException {
        JSONObject next = new JSONObject(data.toString());
        next.put("folders", folders);
        save(next);
    }

    synchronized void remove() {
        file.delete();
        data = null;
        try {
            KeyStore store = KeyStore.getInstance("AndroidKeyStore");
            store.load(null);
            store.deleteEntry(KEY_ALIAS);
        } catch (GeneralSecurityException | IOException ignored) {
            // A chave sobra sem uso e é trocada no próximo segredo
        }
    }

    private void save(JSONObject next) throws IOException {
        File tmp = new File(file.getParentFile(), file.getName() + ".tmp");
        try (OutputStream out = new FileOutputStream(tmp)) {
            out.write(next.toString().getBytes("UTF-8"));
        }
        if (!tmp.renameTo(file)) throw new IOException("não foi possível gravar o bloqueio");
        data = next;
    }

    private static byte[] digest(String secret, byte[] salt, String algorithm) throws GeneralSecurityException, IOException {
        PBEKeySpec spec = new PBEKeySpec(secret.toCharArray(), salt, ITERATIONS, 256);
        byte[] stretched = SecretKeyFactory.getInstance(algorithm).generateSecret(spec).getEncoded();
        spec.clearPassword();
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(deviceKey());
        return mac.doFinal(stretched);
    }

    private static SecretKey deviceKey() throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(KEY_ALIAS)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_SIGN).build());
            generator.generateKey();
        }
        return (SecretKey) store.getKey(KEY_ALIAS, null);
    }
}
