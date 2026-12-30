package com.dreamview.media;

import android.media.MediaMetadataRetriever;
import android.Manifest;
import android.app.Activity;
import android.app.Application;
import android.app.PendingIntent;
import android.app.RecoverableSecurityException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Intent;
import android.content.IntentSender;
import android.content.pm.PackageManager;
import android.content.res.AssetFileDescriptor;
import android.database.ContentObserver;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import android.util.Size;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.RequiresApi;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.exifinterface.media.ExifInterface;
import androidx.fragment.app.FragmentActivity;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.UUID;
import java.util.WeakHashMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.IntConsumer;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Galeria nativa do FoldAero: lista fotos/vídeos do MediaStore, serve miniaturas e
 * originais para a WebView, renomeia, salva cópias editadas, exclui com a confirmação do
 * sistema e abre vídeos no player nativo (Media3).
 */
@CapacitorPlugin(
    name = "DreamMedia",
    permissions = {
        @Permission(alias = "legacy", strings = { Manifest.permission.READ_EXTERNAL_STORAGE }),
        @Permission(alias = "legacyWrite", strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }),
        @Permission(alias = "media", strings = { "android.permission.READ_MEDIA_IMAGES", "android.permission.READ_MEDIA_VIDEO" }),
        @Permission(alias = "partial", strings = { "android.permission.READ_MEDIA_VISUAL_USER_SELECTED" }),
        @Permission(alias = "original", strings = { "android.permission.ACCESS_MEDIA_LOCATION" })
    }
)
public class DreamMediaPlugin extends Plugin {

    static final String ORIGINAL_PERMISSION = "android.permission.ACCESS_MEDIA_LOCATION";
    static final String THUMB_PREFIX = "_dv_thumb";
    static final String MEDIA_PREFIX = "_dv_media";
    static final String HIDDEN_PREFIX = "_dv_hidden";
    static final String EXTERNAL_PREFIX = "_dv_external";
    private static final String SIZE_HEADER = "X-File-Size";
    private static final String HIDDEN_ID = "[0-9a-f-]+";
    private static final java.util.regex.Pattern ISO_6709 = java.util.regex.Pattern.compile("^([+-]\\d+(?:\\.\\d+)?)([+-]\\d+(?:\\.\\d+)?)");
    private final Map<String, long[]> aviInfo = new ConcurrentHashMap<>();
    private static final String MEDIA_TYPE = "image|gif|video";
    private static final String EXPORT_PATH = "Pictures/FoldAero Exportados/";
    private static final int HIDDEN_THUMB_SIZE = 512;
    /** Tempo fora do app até o bloqueio voltar: tolera uma troca rápida de app. */
    private static final long LOCK_GRACE_MS = 5_000;

    private static boolean lifecycleWatched = false;
    private static final Set<Activity> inFront = Collections.newSetFromMap(new WeakHashMap<>());
    private static long backgroundAt = 0;
    /** Escolher um arquivo no seletor do Android leva mais que uma troca rápida de app. */
    private static final long LOCK_PICKER_MS = 120_000;
    private static boolean pickerOpen = false;
    private static final int THUMB_SIZE = 320;
    private static final int FULL_MAX = 2560;
    private static final int HI_MAX = 8192;
    private static final double HI_MAX_PIXELS = 64e6;
    private static final String THUMB_CACHE = "dv-thumbs";
    private static final String FULL_CACHE = "dv-full";
    private static final long CACHE_MAX_BYTES = 256L * 1024 * 1024;
    /** Dados da câmera mantidos na cópia editada (a localização fica de fora). */
    private static final String[] EXIF_TAGS = {
        ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME_DIGITIZED, ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL,
        ExifInterface.TAG_F_NUMBER, ExifInterface.TAG_EXPOSURE_TIME, ExifInterface.TAG_ISO_SPEED_RATINGS,
        ExifInterface.TAG_FOCAL_LENGTH, ExifInterface.TAG_FLASH, ExifInterface.TAG_WHITE_BALANCE
    };

    private static final long CHANGE_GROUP_MS = 700;
    /** O Android recusa pedidos de confirmação com itens demais. */
    private static final int REQUEST_MAX = 2000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tellChange = () -> {
        changePending = false;
        notifyListeners("mediaChanged", new JSObject());
    };
    private boolean changePending;
    /** Uma foto gera vários avisos seguidos: o app recebe um por grupo. */
    private final ContentObserver mediaObserver = new ContentObserver(main) {
        @Override
        public void onChange(boolean selfChange) {
            if (changePending) return;
            changePending = true;
            main.postDelayed(tellChange, CHANGE_GROUP_MS);
        }
    };
    private final ExecutorService executor = Executors.newFixedThreadPool(2);
    private ActivityResultLauncher<IntentSenderRequest> senderLauncher;
    private IntConsumer pendingResult;
    private JSObject pendingOpen;
    private final Map<String, Uri> externals = new ConcurrentHashMap<>();
    private final Map<String, String> externalMimes = new ConcurrentHashMap<>();

    @Override
    public void load() {
        bridge.setWebViewClient(new DreamWebViewClient(bridge, this));
        watchLifecycle();
        syncRecents();
        ContentResolver cr = getContext().getContentResolver();
        cr.registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, mediaObserver);
        cr.registerContentObserver(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true, mediaObserver);
        // Com o app fechado, o pedido de abrir um arquivo chega só aqui, e não em handleOnNewIntent
        pendingOpen = parseOpenIntent(getActivity().getIntent());
        executor.execute(() -> {
            pruneCache(new File(getContext().getCacheDir(), THUMB_CACHE));
            pruneCache(new File(getContext().getCacheDir(), FULL_CACHE));
        });
        senderLauncher = getActivity().registerForActivityResult(
            new ActivityResultContracts.StartIntentSenderForResult(),
            (result) -> {
                IntConsumer cb = pendingResult;
                pendingResult = null;
                if (cb != null) cb.accept(result.getResultCode());
            }
        );
    }

    @Override
    protected void handleOnDestroy() {
        getContext().getContentResolver().unregisterContentObserver(mediaObserver);
        main.removeCallbacks(tellChange);
        executor.shutdown();
    }

    /** Apaga os arquivos mais antigos quando o cache passa do limite. */
    private static void pruneCache(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return;
        Arrays.sort(files, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
        long total = 0;
        for (File f : files) {
            total += f.length();
            if (total > CACHE_MAX_BYTES) f.delete();
        }
    }

    /** Depois de ocultar, nenhuma cópia reduzida do item pode sobrar no cache comum. */
    private void dropCached(String id) {
        File cache = getContext().getCacheDir();
        String thumb = "[a-z]+_" + id + "_.*";
        String full = id + "_.*";
        File[] thumbs = new File(cache, THUMB_CACHE).listFiles((d, name) -> name.matches(thumb));
        File[] fulls = new File(cache, FULL_CACHE).listFiles((d, name) -> name.matches(full));
        if (thumbs != null) for (File f : thumbs) f.delete();
        if (fulls != null) for (File f : fulls) f.delete();
    }

    /** Abre uma confirmação do sistema (exclusão/escrita) e devolve o resultado ao callback. */
    private void askSystem(IntentSender sender, IntConsumer onResult) {
        bridge.executeOnMainThread(() -> {
            pendingResult = onResult;
            senderLauncher.launch(new IntentSenderRequest.Builder(sender).build());
        });
    }

    /** Uma confirmação por parte. Uma recusa encerra: as partes já aceitas continuam valendo. */
    private void askInParts(List<Uri> uris, Function<List<Uri>, PendingIntent> request, Consumer<Boolean> done) {
        int size = Math.min(REQUEST_MAX, uris.size());
        PendingIntent pi = request.apply(new ArrayList<>(uris.subList(0, size)));
        askSystem(pi.getIntentSender(), (code) -> {
            if (code != Activity.RESULT_OK) done.accept(false);
            else if (size == uris.size()) done.accept(true);
            else askInParts(uris.subList(size, uris.size()), request, done);
        });
    }

    /* ======================= Permissões ======================= */

    private boolean granted(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    private String accessStatus() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (granted("android.permission.READ_MEDIA_IMAGES") || granted("android.permission.READ_MEDIA_VIDEO")) return "granted";
            if (Build.VERSION.SDK_INT >= 34 && granted("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")) return "limited";
            return "denied";
        }
        return granted(Manifest.permission.READ_EXTERNAL_STORAGE) ? "granted" : "denied";
    }

    private boolean hasAccess() {
        return !"denied".equals(accessStatus());
    }

    @PluginMethod
    public void info(PluginCall call) {
        JSObject r = new JSObject();
        r.put("platform", "android");
        r.put("sdk", Build.VERSION.SDK_INT);
        r.put("systemDeleteConfirm", Build.VERSION.SDK_INT >= 30);
        r.put("canRename", true);
        r.put("trashMode", Build.VERSION.SDK_INT >= 30 ? "system" : "app");
        r.put("favorites", Build.VERSION.SDK_INT >= 30);
        r.put("hdr", Build.VERSION.SDK_INT >= 34 && getActivity().getDisplay() != null && getActivity().getDisplay().isHdrSdrRatioAvailable());
        r.put("manageSupported", Build.VERSION.SDK_INT >= 31);
        r.put("canManage", Build.VERSION.SDK_INT >= 31 && MediaStore.canManageMedia(getContext()));
        r.put("originalAccess", Build.VERSION.SDK_INT < 29 || granted(ORIGINAL_PERMISSION));
        JSObject pick = pickRequest();
        if (pick != null) r.put("pick", pick);
        call.resolve(r);
    }

    @PluginMethod
    public void checkAccess(PluginCall call) {
        JSObject r = new JSObject();
        r.put("status", accessStatus());
        call.resolve(r);
    }

    @PluginMethod
    public void requestAccess(PluginCall call) {
        if ("granted".equals(accessStatus())) {
            checkAccess(call);
            return;
        }
        String[] aliases;
        if (Build.VERSION.SDK_INT >= 34) aliases = new String[] { "media", "partial" };
        else if (Build.VERSION.SDK_INT >= 33) aliases = new String[] { "media" };
        else if (Build.VERSION.SDK_INT <= 28) aliases = new String[] { "legacy", "legacyWrite" };
        else aliases = new String[] { "legacy" };
        requestPermissionForAliases(aliases, call, "accessCallback");
    }

    @PermissionCallback
    private void accessCallback(PluginCall call) {
        checkAccess(call);
    }

    /** Para ler o arquivo intacto (sem ela o Android zera o GPS gravado na foto) e para a busca por local. */
    @PluginMethod
    public void requestOriginalAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29 || granted(ORIGINAL_PERMISSION)) {
            call.resolve();
            return;
        }
        requestPermissionForAlias("original", call, "originalCallback");
    }

    @PermissionCallback
    private void originalCallback(PluginCall call) {
        call.resolve();
    }

    /** Coordenadas gravadas nas fotos e nos vídeos pedidos; quem não tem fica de fora. Nada sai do aparelho. */
    @PluginMethod
    public void locations(PluginCall call) {
        JSArray items = call.getArray("items");
        if (items == null || lock().appLocked() || !hasAccess()) {
            call.reject("Sem acesso");
            return;
        }
        if (Build.VERSION.SDK_INT >= 29 && !granted(ORIGINAL_PERMISSION)) {
            call.reject("Sem acesso à localização", "DENIED");
            return;
        }
        executor.execute(() -> {
            JSArray found = new JSArray();
            for (int i = 0; i < items.length(); i++) {
                JSONObject o = items.optJSONObject(i);
                if (o == null) continue;
                try {
                    String type = o.optString("type");
                    Uri uri = original(contentUri(type, Long.parseLong(o.optString("id"))));
                    double[] at = "video".equals(type) ? videoLocation(uri) : photoLocation(uri);
                    if (at != null) found.put(new JSObject().put("id", o.optString("id")).put("lat", at[0]).put("lon", at[1]));
                } catch (Exception | OutOfMemoryError e) {
                    // arquivo ilegível: fica sem local
                }
            }
            call.resolve(new JSObject().put("found", found));
        });
    }

    private double[] photoLocation(Uri uri) throws IOException {
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            return in == null ? null : new ExifInterface(in).getLatLong();
        }
    }

    /** Os vídeos guardam o local no formato ISO 6709: "+27.5916+086.5640+8850/". */
    private double[] videoLocation(Uri uri) throws IOException {
        MediaMetadataRetriever meta = new MediaMetadataRetriever();
        try (ParcelFileDescriptor file = getContext().getContentResolver().openFileDescriptor(uri, "r")) {
            if (file == null) return null;
            meta.setDataSource(file.getFileDescriptor());
            String text = meta.extractMetadata(MediaMetadataRetriever.METADATA_KEY_LOCATION);
            java.util.regex.Matcher m = text == null ? null : ISO_6709.matcher(text);
            return m != null && m.find() ? new double[] { Double.parseDouble(m.group(1)), Double.parseDouble(m.group(2)) } : null;
        } finally {
            meta.release();
        }
    }

    private Uri original(Uri uri) {
        if (Build.VERSION.SDK_INT >= 29 && granted(ORIGINAL_PERMISSION)) return MediaStore.setRequireOriginal(uri);
        return uri;
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(intent);
        call.resolve();
    }

    /* ======================= Listagem ======================= */

    /** {@code limit} > 0 devolve só os itens mais recentes (primeira tela rápida). */
    @PluginMethod
    public void list(PluginCall call) {
        if (lock().appLocked()) {
            call.reject("App bloqueado", "LOCKED");
            return;
        }
        if (!hasAccess()) {
            call.reject("Sem permissão para acessar a galeria", "DENIED");
            return;
        }
        int limit = call.getInt("limit", 0);
        executor.execute(() -> {
            try {
                List<JSObject> rows = new ArrayList<>();
                query(false, limit, rows);
                query(true, limit, rows);
                if (limit > 0 && rows.size() > limit) {
                    Collections.sort(rows, (a, b) -> Long.compare(b.optLong("mod"), a.optLong("mod")));
                    rows = rows.subList(0, limit);
                }
                JSArray items = new JSArray();
                for (JSObject o : rows) items.put(o);
                JSObject r = new JSObject();
                r.put("items", items);
                r.put("complete", limit <= 0);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Falha ao ler a galeria: " + e.getMessage());
            }
        });
    }

    private static Uri collection(boolean video) {
        if (Build.VERSION.SDK_INT >= 29) {
            return video
                ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL)
                : MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL);
        }
        return video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    }

    static Uri contentUri(String type, long id) {
        return ContentUris.withAppendedId(collection("video".equals(type)), id);
    }

    private Cursor sortedQuery(Uri uri, String[] projection, int limit) {
        ContentResolver cr = getContext().getContentResolver();
        if (Build.VERSION.SDK_INT >= 30) {
            Bundle args = new Bundle();
            args.putInt(MediaStore.QUERY_ARG_MATCH_TRASHED, MediaStore.MATCH_INCLUDE);
            if (limit > 0) {
                args.putStringArray(ContentResolver.QUERY_ARG_SORT_COLUMNS, new String[] { "date_modified" });
                args.putInt(ContentResolver.QUERY_ARG_SORT_DIRECTION, ContentResolver.QUERY_SORT_DIRECTION_DESCENDING);
                args.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
            }
            return cr.query(uri, projection, args, null);
        }
        if (limit <= 0) return cr.query(uri, projection, null, null, null);
        return cr.query(uri, projection, null, null, "date_modified DESC LIMIT " + limit);
    }

    private void query(boolean video, int limit, List<JSObject> out) {
        List<String> columns = new ArrayList<>(Arrays.asList("_id", "_display_name", "mime_type", "datetaken", "date_added", "date_modified", "bucket_display_name", "width", "height", "_size"));
        if (video) columns.add("duration");
        // Vídeos só têm a coluna de orientação a partir do Android 10
        if (!video || Build.VERSION.SDK_INT >= 29) columns.add("orientation");
        columns.add(Build.VERSION.SDK_INT >= 29 ? "relative_path" : "_data");
        if (Build.VERSION.SDK_INT >= 30) {
            columns.add("is_trashed");
            columns.add("date_expires");
            columns.add("is_favorite");
        }
        String[] projection = columns.toArray(new String[0]);
        try (Cursor c = sortedQuery(collection(video), projection, limit)) {
            if (c == null) return;
            int durationCol = c.getColumnIndex("duration");
            int orientationCol = c.getColumnIndex("orientation");
            int relativeCol = c.getColumnIndex("relative_path");
            int dataCol = c.getColumnIndex("_data");
            int trashedCol = c.getColumnIndex("is_trashed");
            int expiresCol = c.getColumnIndex("date_expires");
            int favoriteCol = c.getColumnIndex("is_favorite");
            String storageRoot = Environment.getExternalStorageDirectory().getAbsolutePath() + "/";
            while (c.moveToNext()) {
                long id = c.getLong(0);
                String mime = c.getString(2);
                long taken = c.getLong(3);
                long added = c.getLong(4);
                long modified = c.getLong(5);
                String type = video ? "video" : ("image/gif".equalsIgnoreCase(mime) ? "gif" : "image");

                JSObject o = new JSObject();
                o.put("id", String.valueOf(id));
                o.put("type", type);
                o.put("mime", mime == null ? "" : mime);
                // Na lixeira do sistema o arquivo ganha um prefixo no nome
                o.put("name", c.getString(1) == null ? "" : c.getString(1).replaceFirst("^\\.trashed-\\d+-", ""));
                if (relativeCol >= 0) {
                    o.put("path", c.getString(relativeCol) == null ? "" : c.getString(relativeCol));
                } else if (dataCol >= 0 && c.getString(dataCol) != null && c.getString(dataCol).startsWith(storageRoot)) {
                    String rel = c.getString(dataCol).substring(storageRoot.length());
                    o.put("path", rel.contains("/") ? rel.substring(0, rel.lastIndexOf('/') + 1) : "");
                }
                if (trashedCol >= 0 && c.getInt(trashedCol) == 1) {
                    o.put("trashed", true);
                    o.put("expires", expiresCol >= 0 ? c.getLong(expiresCol) : 0);
                }
                if (favoriteCol >= 0 && c.getInt(favoriteCol) == 1) o.put("favorite", true);
                o.put("taken", Math.max(0, taken));
                o.put("date", taken > 0 ? taken : (modified > 0 ? modified * 1000 : added * 1000));
                o.put("mod", modified);
                o.put("album", c.getString(6) == null ? "" : c.getString(6));
                // Largura e altura vêm sem a rotação aplicada
                int orientation = orientationCol >= 0 ? c.getInt(orientationCol) : 0;
                boolean sideways = orientation == 90 || orientation == 270;
                o.put("w", c.getInt(sideways ? 8 : 7));
                o.put("h", c.getInt(sideways ? 7 : 8));
                o.put("size", c.getLong(9));
                if (video) {
                    long duration = c.getLong(durationCol);
                    if (duration <= 0 && AviFile.isAvi(o.optString("name"))) duration = fillFromAvi(o, id, modified);
                    o.put("duration", duration / 1000.0);
                }
                out.add(o);
            }
        }
    }

    /** O Android não lê .avi: duração e tamanho da imagem saem do próprio arquivo, uma vez por versão dele. */
    private long fillFromAvi(JSObject o, long id, long modified) {
        long[] known = aviInfo.computeIfAbsent(id + "_" + modified, (k) -> {
            try (AviFile avi = AviFile.open(getContext(), contentUri("video", id))) {
                return avi == null ? new long[3] : new long[] { avi.durationMs, avi.width, avi.height };
            }
        });
        if (known[1] > 0) {
            o.put("w", known[1]);
            o.put("h", known[2]);
        }
        return known[0];
    }

    /* ======================= Player de vídeo nativo ======================= */

    @PluginMethod
    public void playVideo(PluginCall call) {
        try {
            List<PlayerQueue.Item> items = new ArrayList<>();
            JSArray queue = call.getArray("queue");
            for (int i = 0; queue != null && i < queue.length(); i++) {
                JSONObject o = queue.getJSONObject(i);
                items.add(new PlayerQueue.Item(itemUri(o, "video"), o.optString("title"), o.optString("key"), o.optBoolean("guarded")));
            }
            if (items.isEmpty()) throw new IOException("vídeo indisponível");
            int index = Math.max(0, Math.min(call.getInt("index", 0), items.size() - 1));
            PlayerQueue.set(items, index);
            PlayerQueue.Item item = items.get(index);
            Intent intent = new Intent(getContext(), PlayerActivity.class);
            intent.setData(item.uri);
            intent.putExtra(PlayerActivity.EXTRA_TITLE, item.title);
            intent.putExtra(PlayerActivity.EXTRA_GUARDED, item.guarded);
            intent.putExtra(PlayerActivity.EXTRA_THEME, call.getString("theme", "dark"));
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível abrir o vídeo");
        }
    }

    /** Fotos em movimento e panoramas, pelo índice que o próprio Android mantém: nenhum arquivo é aberto. */
    @PluginMethod
    public void specials(PluginCall call) {
        if (Build.VERSION.SDK_INT < 30 || lock().appLocked() || !hasAccess()) {
            call.resolve(new JSObject());
            return;
        }
        executor.execute(() -> {
            JSObject r = new JSObject();
            r.put("motion", idsWithXmp("%:MotionPhoto=\"1\"%", "%:MotionPhoto>1<%", "%:MicroVideo=\"1\"%", "%:MicroVideo>1<%"));
            r.put("pano", idsWithXmp("%:ProjectionType=\"equirectangular\"%", "%:ProjectionType>equirectangular<%"));
            call.resolve(r);
        });
    }

    @RequiresApi(30)
    private JSArray idsWithXmp(String... patterns) {
        JSArray ids = new JSArray();
        String where = String.join(" OR ", Collections.nCopies(patterns.length, "xmp LIKE ?"));
        try (Cursor c = getContext().getContentResolver().query(collection(false), new String[] { "_id" }, where, patterns, null)) {
            while (c != null && c.moveToNext()) ids.put(c.getString(0));
        } catch (RuntimeException e) {
            // aparelho sem esse índice: a foto é reconhecida ao ser aberta
        }
        return ids;
    }

    @PluginMethod
    public void showHdr(PluginCall call) {
        if (Build.VERSION.SDK_INT < 34) {
            call.reject("Sem suporte");
            return;
        }
        try {
            Intent intent = new Intent(getContext(), HdrPhotoActivity.class);
            intent.setData(itemUri(call.getData(), "image"));
            intent.putExtra(PlayerActivity.EXTRA_TITLE, call.getString("title", ""));
            intent.putExtra(PlayerActivity.EXTRA_GUARDED, call.getBoolean("guarded", false));
            intent.putExtra(PlayerActivity.EXTRA_THEME, call.getString("theme", "dark"));
            getActivity().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível abrir a foto");
        }
    }

    private Uri itemUri(JSONObject o, String type) throws IOException {
        String hidden = o.optString("hidden");
        if (!hidden.isEmpty() && hidden.matches(HIDDEN_ID)) {
            if (lock().hiddenLocked()) throw new IOException("pasta bloqueada");
            return Uri.fromFile(new File(hiddenDir(), hidden + ".bin"));
        }
        String token = o.optString("token");
        if (!token.isEmpty()) {
            Uri uri = externals.get(token);
            if (uri == null) throw new IOException("item indisponível");
            return uri;
        }
        return contentUri(type, Long.parseLong(o.optString("id")));
    }

    /** Impressão digital do arquivo, para a Limpeza conferir cópias sem levar um vídeo inteiro à memória da página. */
    @PluginMethod
    public void digest(PluginCall call) {
        executor.execute(() -> {
            try (InputStream in = getContext().getContentResolver().openInputStream(contentUri(call.getString("type", "image"), Long.parseLong(call.getString("id", ""))))) {
                if (in == null) throw new IOException("sem acesso");
                java.security.MessageDigest sha = java.security.MessageDigest.getInstance("SHA-256");
                byte[] buf = new byte[256 * 1024];
                for (int n; (n = in.read(buf)) > 0;) sha.update(buf, 0, n);
                StringBuilder hex = new StringBuilder();
                for (byte b : sha.digest()) hex.append(String.format("%02x", b));
                call.resolve(new JSObject().put("sha", hex.toString()));
            } catch (Exception e) {
                call.reject("Não foi possível ler o arquivo");
            }
        });
    }

    @PluginMethod
    public void playerCurrent(PluginCall call) {
        JSObject r = new JSObject();
        r.put("key", PlayerQueue.currentKey());
        call.resolve(r);
    }

    /** Visualizador imersivo: esconde as barras do sistema; um gesto na borda as mostra por alguns instantes. */
    @PluginMethod
    public void setImmersive(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        boolean lightNav = call.getBoolean("lightNav", false);
        Activity activity = getActivity();
        bridge.executeOnMainThread(() -> {
            Window window = activity.getWindow();
            WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(window, window.getDecorView());
            bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            bars.setAppearanceLightNavigationBars(lightNav);
            if (on) bars.hide(WindowInsetsCompat.Type.systemBars());
            else bars.show(WindowInsetsCompat.Type.systemBars());
            call.resolve();
        });
    }

    /** Pasta oculta na tela: sem capturas nem gravação, e a miniatura nos apps recentes fica em branco. */
    @PluginMethod
    public void setSecure(PluginCall call) {
        boolean on = call.getBoolean("on", false);
        Activity activity = getActivity();
        bridge.executeOnMainThread(() -> {
            if (on) activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
            call.resolve();
        });
    }

    /* ======================= Renomear ======================= */

    @PluginMethod
    public void rename(PluginCall call) {
        String name = call.getString("name", "").trim();
        if (name.isEmpty() || name.contains("/")) {
            call.reject("Nome inválido");
            return;
        }
        Uri uri;
        try {
            uri = contentUri(call.getString("type", "image"), Long.parseLong(call.getString("id", "")));
        } catch (Exception e) {
            call.reject("Item inválido");
            return;
        }
        if (Build.VERSION.SDK_INT >= 30) {
            // Arquivos de outros apps exigem a autorização do usuário para alteração
            PendingIntent pi = MediaStore.createWriteRequest(getContext().getContentResolver(), Collections.singletonList(uri));
            askSystem(pi.getIntentSender(), (code) -> {
                if (code == Activity.RESULT_OK) executor.execute(() -> doRename(call, uri, name));
                else resolveRenamed(call, null);
            });
            return;
        }
        executor.execute(() -> doRename(call, uri, name));
    }

    @SuppressWarnings("deprecation")
    private void doRename(PluginCall call, Uri uri, String name) {
        ContentResolver cr = getContext().getContentResolver();
        try {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            if (Build.VERSION.SDK_INT <= 28) {
                // Antes do Android 10 o arquivo precisa ser renomeado no disco
                String path = null;
                try (Cursor c = cr.query(uri, new String[] { MediaStore.MediaColumns.DATA }, null, null, null)) {
                    if (c != null && c.moveToFirst()) path = c.getString(0);
                }
                if (path == null) throw new IOException("caminho desconhecido");
                File from = new File(path);
                File to = new File(from.getParentFile(), name);
                if (to.exists()) throw new IOException("já existe um arquivo com esse nome");
                if (!from.renameTo(to)) throw new IOException("falha ao renomear");
                v.put(MediaStore.MediaColumns.DATA, to.getAbsolutePath());
            }
            cr.update(uri, v, null, null);
            resolveRenamed(call, currentName(uri, name));
        } catch (SecurityException e) {
            if (Build.VERSION.SDK_INT == 29 && e instanceof RecoverableSecurityException) {
                IntentSender sender = ((RecoverableSecurityException) e).getUserAction().getActionIntent().getIntentSender();
                askSystem(sender, (code) -> {
                    if (code == Activity.RESULT_OK) executor.execute(() -> doRename(call, uri, name));
                    else resolveRenamed(call, null);
                });
                return;
            }
            call.reject("Sem permissão para renomear", "DENIED");
        } catch (Exception e) {
            call.reject("Não foi possível renomear: " + e.getMessage());
        }
    }

    private String currentName(Uri uri, String fallback) {
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (Exception ignored) {
            // mantém o nome pedido
        }
        return fallback;
    }

    private void resolveRenamed(PluginCall call, String name) {
        JSObject r = new JSObject();
        r.put("renamed", name != null);
        if (name != null) r.put("name", name);
        call.resolve(r);
    }

    /* ======================= Salvar cópia editada ======================= */

    @PluginMethod
    public void save(PluginCall call) {
        String data = call.getString("data");
        String name = call.getString("name", "FoldAero.jpg");
        String mime = call.getString("mime", "image/jpeg");
        String near = call.getString("near"); // id do original, para salvar na mesma pasta
        if (data == null) {
            call.reject("Imagem vazia");
            return;
        }
        boolean guarded = call.getBoolean("guarded", false);
        executor.execute(() -> {
            // Original de pasta bloqueada e a cópia só cabe fora dela: quem decide é a pessoa
            if (guarded && relativePathOf(near) == null) {
                call.reject("Pasta protegida", "PROTECTED");
                return;
            }
            try {
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                JSObject r = Build.VERSION.SDK_INT >= 29 ? saveModern(bytes, name, mime, near) : saveLegacy(bytes, name, mime, near);
                call.resolve(r);
            } catch (Exception | OutOfMemoryError e) {
                call.reject("Não foi possível salvar: " + e.getMessage());
            }
        });
    }

    private String relativePathOf(String id) {
        if (id == null || Build.VERSION.SDK_INT < 29) return null;
        try (Cursor c = getContext().getContentResolver().query(contentUri("image", Long.parseLong(id)), new String[] { "relative_path" }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                String p = c.getString(0);
                // A coleção de imagens só aceita DCIM/ e Pictures/
                if (p != null && (p.startsWith("DCIM/") || p.startsWith("Pictures/"))) return p;
            }
        } catch (Exception ignored) {
            // usa a pasta padrão
        }
        return null;
    }

    private JSObject saveModern(byte[] bytes, String name, String mime, String near) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        String rel = relativePathOf(near);
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, rel != null ? rel : Environment.DIRECTORY_PICTURES + "/FoldAero");
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        v.put("datetaken", System.currentTimeMillis());
        Uri uri = cr.insert(collection(false), v);
        if (uri == null) throw new IOException("MediaStore recusou o arquivo");
        try (OutputStream out = cr.openOutputStream(uri)) {
            if (out == null) throw new IOException("sem acesso ao arquivo");
            out.write(bytes);
        } catch (IOException e) {
            cr.delete(uri, null, null);
            throw e;
        }
        if ("image/jpeg".equals(mime) && near != null) {
            try (ParcelFileDescriptor pfd = cr.openFileDescriptor(uri, "rw")) {
                if (pfd != null) copyExif(near, new ExifInterface(pfd.getFileDescriptor()));
            } catch (Exception ignored) {
                // a cópia continua válida sem os dados da câmera
            }
        }
        ContentValues done = new ContentValues();
        done.put(MediaStore.MediaColumns.IS_PENDING, 0);
        cr.update(uri, done, null, null);
        JSObject r = new JSObject();
        r.put("id", String.valueOf(ContentUris.parseId(uri)));
        r.put("name", currentName(uri, name));
        return r;
    }

    /** O canvas descarta o EXIF e já aplica a rotação: a cópia recebe os dados e orientação normal. */
    private void copyExif(String near, ExifInterface target) throws IOException {
        try (InputStream in = getContext().getContentResolver().openInputStream(contentUri("image", Long.parseLong(near)))) {
            if (in == null) return;
            ExifInterface source = new ExifInterface(in);
            for (String tag : EXIF_TAGS) {
                String value = source.getAttribute(tag);
                if (value != null) target.setAttribute(tag, value);
            }
        }
        target.setAttribute(ExifInterface.TAG_ORIENTATION, String.valueOf(ExifInterface.ORIENTATION_NORMAL));
        target.saveAttributes();
    }

    @SuppressWarnings("deprecation")
    private JSObject saveLegacy(byte[] bytes, String name, String mime, String near) throws IOException {
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "FoldAero");
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("sem permissão de escrita");
        File file = uniqueFile(dir, name);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
        }
        if ("image/jpeg".equals(mime) && near != null) {
            try {
                copyExif(near, new ExifInterface(file.getAbsolutePath()));
            } catch (Exception ignored) {
                // a cópia continua válida sem os dados da câmera
            }
        }
        MediaScannerConnection.scanFile(getContext(), new String[] { file.getAbsolutePath() }, new String[] { mime }, null);
        JSObject r = new JSObject();
        r.put("name", file.getName());
        return r;
    }

    /* ======================= Alterar o próprio arquivo ======================= */

    /** Mantidos ao substituir uma foto. O ExifInterface não informa quais existem: a lista é explícita. */
    private static final String[] KEPT_TAGS = {
        ExifInterface.TAG_DATETIME, ExifInterface.TAG_DATETIME_ORIGINAL, ExifInterface.TAG_DATETIME_DIGITIZED,
        ExifInterface.TAG_OFFSET_TIME, ExifInterface.TAG_OFFSET_TIME_ORIGINAL, ExifInterface.TAG_OFFSET_TIME_DIGITIZED,
        ExifInterface.TAG_SUBSEC_TIME, ExifInterface.TAG_SUBSEC_TIME_ORIGINAL, ExifInterface.TAG_SUBSEC_TIME_DIGITIZED,
        ExifInterface.TAG_MAKE, ExifInterface.TAG_MODEL, ExifInterface.TAG_LENS_MAKE, ExifInterface.TAG_LENS_MODEL,
        ExifInterface.TAG_F_NUMBER, ExifInterface.TAG_APERTURE_VALUE, ExifInterface.TAG_MAX_APERTURE_VALUE,
        ExifInterface.TAG_EXPOSURE_TIME, ExifInterface.TAG_SHUTTER_SPEED_VALUE, ExifInterface.TAG_EXPOSURE_BIAS_VALUE,
        ExifInterface.TAG_EXPOSURE_MODE, ExifInterface.TAG_EXPOSURE_PROGRAM, ExifInterface.TAG_PHOTOGRAPHIC_SENSITIVITY,
        ExifInterface.TAG_FOCAL_LENGTH, ExifInterface.TAG_FOCAL_LENGTH_IN_35MM_FILM, ExifInterface.TAG_FLASH,
        ExifInterface.TAG_METERING_MODE, ExifInterface.TAG_LIGHT_SOURCE, ExifInterface.TAG_WHITE_BALANCE,
        ExifInterface.TAG_SCENE_CAPTURE_TYPE, ExifInterface.TAG_DIGITAL_ZOOM_RATIO, ExifInterface.TAG_BRIGHTNESS_VALUE,
        ExifInterface.TAG_ARTIST, ExifInterface.TAG_COPYRIGHT, ExifInterface.TAG_IMAGE_DESCRIPTION, ExifInterface.TAG_USER_COMMENT,
        ExifInterface.TAG_GPS_VERSION_ID, ExifInterface.TAG_GPS_LATITUDE, ExifInterface.TAG_GPS_LATITUDE_REF,
        ExifInterface.TAG_GPS_LONGITUDE, ExifInterface.TAG_GPS_LONGITUDE_REF, ExifInterface.TAG_GPS_ALTITUDE,
        ExifInterface.TAG_GPS_ALTITUDE_REF, ExifInterface.TAG_GPS_TIMESTAMP, ExifInterface.TAG_GPS_DATESTAMP,
        ExifInterface.TAG_GPS_IMG_DIRECTION, ExifInterface.TAG_GPS_IMG_DIRECTION_REF, ExifInterface.TAG_GPS_SPEED,
        ExifInterface.TAG_GPS_SPEED_REF, ExifInterface.TAG_GPS_PROCESSING_METHOD, ExifInterface.TAG_GPS_H_POSITIONING_ERROR
    };

    private interface FileChange {
        void run(Uri uri) throws Exception;
    }

    /** Pede a autorização do Android, altera o arquivo e só responde quando a galeria já leu o resultado. */
    private void changeFile(PluginCall call, FileChange change) {
        Uri uri;
        try {
            uri = contentUri("image", Long.parseLong(call.getString("id", "")));
        } catch (NumberFormatException e) {
            call.reject("Item inválido");
            return;
        }
        if (Build.VERSION.SDK_INT >= 30) {
            PendingIntent pi = MediaStore.createWriteRequest(getContext().getContentResolver(), Collections.singletonList(uri));
            askSystem(pi.getIntentSender(), (code) -> {
                if (code == Activity.RESULT_OK) executor.execute(() -> applyChange(call, uri, change));
                else resolveChanged(call, false);
            });
            return;
        }
        executor.execute(() -> applyChange(call, uri, change));
    }

    private void applyChange(PluginCall call, Uri uri, FileChange change) {
        try {
            change.run(uri);
            rescanFile(uri, () -> resolveChanged(call, true));
        } catch (SecurityException e) {
            if (Build.VERSION.SDK_INT == 29 && e instanceof RecoverableSecurityException) {
                IntentSender sender = ((RecoverableSecurityException) e).getUserAction().getActionIntent().getIntentSender();
                askSystem(sender, (code) -> {
                    if (code == Activity.RESULT_OK) executor.execute(() -> applyChange(call, uri, change));
                    else resolveChanged(call, false);
                });
                return;
            }
            call.reject("Sem permissão para alterar", "DENIED");
        } catch (Exception | OutOfMemoryError e) {
            call.reject("Não foi possível alterar: " + e.getMessage());
        }
    }

    private void resolveChanged(PluginCall call, boolean changed) {
        JSObject r = new JSObject();
        r.put("changed", changed);
        call.resolve(r);
    }

    @SuppressWarnings("deprecation")
    private void rescanFile(Uri uri, Runnable done) {
        String path = null;
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { MediaStore.MediaColumns.DATA }, null, null, null)) {
            if (c != null && c.moveToFirst()) path = c.getString(0);
        } catch (Exception ignored) {
            // sem o caminho, o próprio sistema relê o arquivo depois
        }
        if (path == null) done.run();
        else MediaScannerConnection.scanFile(getContext(), new String[] { path }, null, (p, u) -> done.run());
    }

    private ParcelFileDescriptor openToChange(Uri uri) throws IOException {
        ParcelFileDescriptor pfd = getContext().getContentResolver().openFileDescriptor(uri, "rw");
        if (pfd == null) throw new IOException("sem acesso ao arquivo");
        return pfd;
    }

    private static void stampDate(ExifInterface exif, long millis) {
        Date date = new Date(millis);
        String text = new SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US).format(date);
        String offset = offsetText(TimeZone.getDefault().getOffset(millis));
        exif.setAttribute(ExifInterface.TAG_DATETIME_ORIGINAL, text);
        exif.setAttribute(ExifInterface.TAG_DATETIME_DIGITIZED, text);
        exif.setAttribute(ExifInterface.TAG_OFFSET_TIME_ORIGINAL, offset);
        exif.setAttribute(ExifInterface.TAG_OFFSET_TIME_DIGITIZED, offset);
        exif.setAttribute(ExifInterface.TAG_SUBSEC_TIME_ORIGINAL, null);
        exif.setAttribute(ExifInterface.TAG_SUBSEC_TIME_DIGITIZED, null);
    }

    private static String offsetText(long offset) {
        long minutes = Math.abs(offset) / 60_000;
        return String.format(Locale.US, "%s%02d:%02d", offset < 0 ? "-" : "+", minutes / 60, minutes % 60);
    }

    /**
     * Alterar o arquivo muda a data de modificação, e a foto não pode pular para hoje por isso. Sem data gravada, grava
     * a que a galeria mostrava ({@code millis}). Com data mas sem fuso, o Android a compara com a de modificação e a
     * descarta se estiverem longe: o fuso precisa ir junto.
     */
    private static void keepDate(ExifInterface exif, long millis) {
        String text = exif.getAttribute(ExifInterface.TAG_DATETIME_ORIGINAL);
        long utc = -1;
        try {
            SimpleDateFormat format = new SimpleDateFormat("yyyy:MM:dd HH:mm:ss", Locale.US);
            format.setTimeZone(TimeZone.getTimeZone("UTC"));
            if (text != null) utc = format.parse(text.trim()).getTime();
        } catch (ParseException ignored) {
            // data ilegível: vale como ausente
        }
        if (utc < 0) {
            if (millis > 0) stampDate(exif, millis);
            return;
        }
        if (exif.getAttribute(ExifInterface.TAG_OFFSET_TIME_ORIGINAL) != null) return;
        long quarter = 15 * 60_000L;
        long offset = Math.round((double) (utc - millis) / quarter) * quarter;
        // Longe demais para ser fuso: a galeria não mostrava a data da câmera
        if (millis <= 0 || Math.abs(offset) > 14 * 3_600_000L) offset = TimeZone.getDefault().getOffset(utc);
        exif.setAttribute(ExifInterface.TAG_OFFSET_TIME_ORIGINAL, offsetText(offset));
    }

    /** JPEG: muda só a orientação gravada. A imagem em si não é recomprimida. */
    @PluginMethod
    public void rotate(PluginCall call) {
        int degrees = call.getInt("degrees", 0);
        long date = call.getLong("date", 0L);
        if (degrees % 90 != 0) {
            call.reject("Giro inválido");
            return;
        }
        changeFile(call, (uri) -> {
            try (ParcelFileDescriptor pfd = openToChange(uri)) {
                ExifInterface exif = new ExifInterface(pfd.getFileDescriptor());
                // Sem a marca, o ExifInterface não tem de onde partir
                if (exif.getAttributeInt(ExifInterface.TAG_ORIENTATION, 0) == ExifInterface.ORIENTATION_UNDEFINED) exif.resetOrientation();
                exif.rotate(degrees);
                keepDate(exif, date);
                exif.saveAttributes();
            }
        });
    }

    @PluginMethod
    public void setDate(PluginCall call) {
        long date = call.getLong("date", 0L);
        changeFile(call, (uri) -> {
            try (ParcelFileDescriptor pfd = openToChange(uri)) {
                ExifInterface exif = new ExifInterface(pfd.getFileDescriptor());
                stampDate(exif, date);
                exif.saveAttributes();
            }
        });
    }

    /** Troca o conteúdo da foto pelo editado, com os dados da câmera e o local. Se falhar no meio, o original volta. */
    @PluginMethod
    public void overwrite(PluginCall call) {
        String data = call.getString("data");
        long date = call.getLong("date", 0L);
        if (data == null || data.isEmpty()) {
            call.reject("Imagem vazia");
            return;
        }
        changeFile(call, (uri) -> {
            File dir = getContext().getCacheDir();
            File backup = File.createTempFile("dv-original", ".bak", dir);
            File edited = File.createTempFile("dv-editada", ".tmp", dir);
            boolean keepBackup = false;
            try {
                Map<String, String> tags = new HashMap<>();
                try (ParcelFileDescriptor pfd = openToChange(uri)) {
                    try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd.dup()); OutputStream out = new FileOutputStream(backup)) {
                        pipe(in, out);
                    }
                }
                ExifInterface source = new ExifInterface(backup.getAbsolutePath());
                for (String tag : KEPT_TAGS) {
                    String value = source.getAttribute(tag);
                    if (value != null) tags.put(tag, value);
                }
                try (OutputStream out = new FileOutputStream(edited)) {
                    out.write(Base64.decode(data, Base64.DEFAULT));
                }
                ExifInterface target = new ExifInterface(edited.getAbsolutePath());
                for (Map.Entry<String, String> e : tags.entrySet()) target.setAttribute(e.getKey(), e.getValue());
                // O editor já entrega a imagem na posição certa
                target.setAttribute(ExifInterface.TAG_ORIENTATION, String.valueOf(ExifInterface.ORIENTATION_NORMAL));
                keepDate(target, date);
                target.saveAttributes();
                try {
                    replaceContent(uri, edited);
                } catch (Exception e) {
                    keepBackup = true;
                    replaceContent(uri, backup);
                    keepBackup = false;
                    throw e;
                }
            } finally {
                edited.delete();
                if (!keepBackup) backup.delete();
            }
        });
    }

    private void replaceContent(Uri uri, File from) throws IOException {
        try (ParcelFileDescriptor pfd = openToChange(uri); FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor()); InputStream in = new FileInputStream(from)) {
            pipe(in, out);
            out.getChannel().truncate(from.length());
            out.getFD().sync();
        }
    }

    private static void pipe(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[64 * 1024];
        for (int n; (n = in.read(buf)) > 0;) out.write(buf, 0, n);
    }

    /* ======================= Compartilhar ======================= */

    /** O menu do sistema oferece os apps de e-mail e mensagens, Bluetooth e Quick Share do aparelho. */
    @PluginMethod
    public void share(PluginCall call) {
        JSArray arr = call.getArray("items");
        ArrayList<Uri> uris = new ArrayList<>();
        boolean images = false, videos = false;
        try {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                String type = o.getString("type");
                if ("video".equals(type)) videos = true;
                else images = true;
                uris.add(contentUri(type, Long.parseLong(o.getString("id"))));
            }
        } catch (JSONException | NumberFormatException e) {
            call.reject("Itens inválidos");
            return;
        }
        if (uris.isEmpty()) {
            call.resolve();
            return;
        }
        try {
            String mime = images && videos ? "*/*" : videos ? "video/*" : "image/*";
            if (uris.size() == 1) {
                String exact = getContext().getContentResolver().getType(uris.get(0));
                if (exact != null) mime = exact;
            }
            Intent send = new Intent(uris.size() == 1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE);
            send.setType(mime);
            if (uris.size() == 1) send.putExtra(Intent.EXTRA_STREAM, uris.get(0));
            else send.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
            ClipData clip = ClipData.newRawUri("", uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            send.setClipData(clip);
            send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(send, getContext().getString(R.string.dv_share)));
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível compartilhar");
        }
    }

    /**
     * Entrega o item a outro app: {@code attach} para papel de parede ou foto de contato, {@code edit} para editar.
     * Só a leitura é liberada: quem quiser gravar por cima precisa pedir ao Android.
     */
    @PluginMethod
    public void openWith(PluginCall call) {
        boolean attach = "attach".equals(call.getString("mode"));
        try {
            String type = call.getString("type", "image");
            Uri uri = contentUri(type, Long.parseLong(call.getString("id", "")));
            String mime = getContext().getContentResolver().getType(uri);
            if (mime == null) mime = "video".equals(type) ? "video/*" : "image/*";
            Intent intent = new Intent(attach ? Intent.ACTION_ATTACH_DATA : Intent.ACTION_EDIT);
            intent.setDataAndType(uri, mime);
            if (attach) intent.putExtra("mimeType", mime); // esperado pelo papel de parede e pelos contatos
            intent.setClipData(ClipData.newRawUri("", uri));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            getActivity().startActivity(Intent.createChooser(intent, getContext().getString(attach ? R.string.dv_use_as : R.string.dv_edit_with)));
            call.resolve();
        } catch (Exception e) {
            call.reject("Não foi possível abrir outro app");
        }
    }

    /* ======================= Favoritos do sistema ======================= */

    /** Android 11+: a mesma marcação que outras galerias leem. */
    @PluginMethod
    public void favorite(PluginCall call) {
        if (Build.VERSION.SDK_INT < 30) {
            call.reject("Favoritos do sistema indisponíveis");
            return;
        }
        try {
            List<Uri> uris = new ArrayList<>();
            for (JSONObject o : itemsOf(call)) uris.add(uriOf(o));
            PendingIntent pi = MediaStore.createFavoriteRequest(getContext().getContentResolver(), uris, call.getBoolean("value", true));
            askSystem(pi.getIntentSender(), (code) -> {
                JSObject r = new JSObject();
                r.put("done", code == Activity.RESULT_OK);
                call.resolve(r);
            });
        } catch (Exception e) {
            call.reject("Não foi possível alterar os favoritos");
        }
    }

    /* ======================= Exclusão e lixeira ======================= */

    @PluginMethod
    public void delete(PluginCall call) {
        List<Uri> uris = new ArrayList<>();
        try {
            for (JSONObject o : itemsOf(call)) uris.add(uriOf(o));
        } catch (JSONException | NumberFormatException e) {
            call.reject("Itens inválidos");
            return;
        }
        deleteUris(uris, (ok) -> resolveDeleted(call, ok));
    }

    /** Apaga de verdade, com a confirmação que o sistema exigir. */
    private void deleteUris(List<Uri> uris, Consumer<Boolean> done) {
        if (uris.isEmpty()) {
            done.accept(true);
            return;
        }
        if (Build.VERSION.SDK_INT >= 30) {
            askInParts(uris, (part) -> MediaStore.createDeleteRequest(getContext().getContentResolver(), part), done);
            return;
        }
        deleteDirect(uris, done);
    }

    private void deleteDirect(List<Uri> uris, Consumer<Boolean> done) {
        executor.execute(() -> {
            ContentResolver cr = getContext().getContentResolver();
            for (int i = 0; i < uris.size(); i++) {
                try {
                    cr.delete(uris.get(i), null, null);
                } catch (SecurityException e) {
                    // Android 10: o sistema precisa confirmar arquivos criados por outros apps
                    if (Build.VERSION.SDK_INT == 29 && e instanceof RecoverableSecurityException) {
                        IntentSender sender = ((RecoverableSecurityException) e).getUserAction().getActionIntent().getIntentSender();
                        List<Uri> rest = new ArrayList<>(uris.subList(i, uris.size()));
                        askSystem(sender, (code) -> {
                            if (code == Activity.RESULT_OK) deleteDirect(rest, done);
                            else done.accept(false);
                        });
                        return;
                    }
                    done.accept(false);
                    return;
                }
            }
            done.accept(true);
        });
    }

    private void resolveDeleted(PluginCall call, boolean deleted) {
        JSObject r = new JSObject();
        r.put("deleted", deleted);
        call.resolve(r);
    }

    /** Android 11+: envia para a lixeira do sistema ({@code value} true) ou restaura dela. */
    @PluginMethod
    public void trash(PluginCall call) {
        if (Build.VERSION.SDK_INT < 30) {
            call.reject("Lixeira do sistema indisponível");
            return;
        }
        List<Uri> uris = new ArrayList<>();
        try {
            for (JSONObject o : itemsOf(call)) uris.add(uriOf(o));
        } catch (JSONException | NumberFormatException e) {
            call.reject("Itens inválidos");
            return;
        }
        if (uris.isEmpty()) {
            resolveDeleted(call, true);
            return;
        }
        boolean value = call.getBoolean("value", true);
        askInParts(uris, (part) -> MediaStore.createTrashRequest(getContext().getContentResolver(), part, value), (ok) -> resolveDeleted(call, ok));
    }

    /** Android 12+: tela do sistema que dispensa a confirmação a cada mover ou excluir. */
    @PluginMethod
    public void openManageMedia(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31) {
            Intent intent = new Intent(Settings.ACTION_REQUEST_MANAGE_MEDIA, Uri.parse("package:" + getContext().getPackageName()));
            getActivity().startActivity(intent);
        }
        call.resolve();
    }

    /* ======================= Pastas reais ======================= */

    private static List<JSONObject> itemsOf(PluginCall call) throws JSONException {
        JSArray arr = call.getArray("items");
        List<JSONObject> out = new ArrayList<>();
        if (arr == null) return out;
        for (int i = 0; i < arr.length(); i++) out.add(arr.getJSONObject(i));
        return out;
    }

    private static Uri uriOf(JSONObject o) throws JSONException {
        return contentUri(o.getString("type"), Long.parseLong(o.getString("id")));
    }

    /** Cada item traz o caminho de destino, relativo ao armazenamento (ex.: Pictures/Viagem/). */
    @PluginMethod
    public void move(PluginCall call) {
        List<JSONObject> items;
        List<Uri> uris = new ArrayList<>();
        try {
            items = itemsOf(call);
            for (JSONObject o : items) uris.add(uriOf(o));
        } catch (JSONException | NumberFormatException e) {
            call.reject("Itens inválidos");
            return;
        }
        if (Build.VERSION.SDK_INT >= 30 && !uris.isEmpty()) {
            askInParts(uris, (part) -> MediaStore.createWriteRequest(getContext().getContentResolver(), part), (ok) -> {
                if (ok) executor.execute(() -> applyMoves(call, items, 0, 0, new JSArray()));
                else resolveMoved(call, 0, new JSArray(), true);
            });
            return;
        }
        executor.execute(() -> applyMoves(call, items, 0, 0, new JSArray()));
    }

    private void applyMoves(PluginCall call, List<JSONObject> items, int from, int movedBefore, JSArray failed) {
        int moved = movedBefore;
        for (int i = from; i < items.size(); i++) {
            JSONObject o = items.get(i);
            try {
                if (moveOne(uriOf(o), o.getString("path"))) moved++;
                else failed.put(o.optString("id"));
            } catch (SecurityException e) {
                if (Build.VERSION.SDK_INT == 29 && e instanceof RecoverableSecurityException) {
                    // Android 10 só autoriza um arquivo de cada vez
                    IntentSender sender = ((RecoverableSecurityException) e).getUserAction().getActionIntent().getIntentSender();
                    int at = i, done = moved;
                    askSystem(sender, (code) -> {
                        if (code == Activity.RESULT_OK) executor.execute(() -> applyMoves(call, items, at, done, failed));
                        else resolveMoved(call, done, failed, done == 0);
                    });
                    return;
                }
                failed.put(o.optString("id"));
            } catch (Exception e) {
                failed.put(o.optString("id"));
            }
        }
        resolveMoved(call, moved, failed, false);
    }

    @SuppressWarnings("deprecation")
    private boolean moveOne(Uri uri, String path) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        ContentValues v = new ContentValues();
        if (Build.VERSION.SDK_INT >= 29) {
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, path);
            return cr.update(uri, v, null, null) > 0;
        }
        // Antes do Android 10 o arquivo precisa ser movido no disco
        String data = null;
        try (Cursor c = cr.query(uri, new String[] { MediaStore.MediaColumns.DATA }, null, null, null)) {
            if (c != null && c.moveToFirst()) data = c.getString(0);
        }
        if (data == null) throw new IOException("caminho desconhecido");
        File source = new File(data);
        File dir = legacyDir(path);
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("sem permissão de escrita");
        File target = uniqueFile(dir, source.getName());
        if (!source.renameTo(target)) throw new IOException("falha ao mover");
        v.put(MediaStore.MediaColumns.DATA, target.getAbsolutePath());
        return cr.update(uri, v, null, null) > 0;
    }

    private void resolveMoved(PluginCall call, int moved, JSArray failed, boolean cancelled) {
        JSObject r = new JSObject();
        r.put("moved", moved);
        r.put("failed", failed);
        r.put("cancelled", cancelled);
        call.resolve(r);
    }

    /** Pasta de destino no armazenamento compartilhado; nunca sai dele. */
    @SuppressWarnings("deprecation")
    private static File legacyDir(String path) throws IOException {
        if (path.contains("..")) throw new IOException("caminho inválido");
        return new File(Environment.getExternalStorageDirectory(), path);
    }

    private static File uniqueFile(File dir, String name) {
        File file = new File(dir, name);
        String base = name.replaceFirst("\\.[^.]+$", "");
        String ext = name.substring(base.length());
        int k = 1;
        while (file.exists()) file = new File(dir, base + " (" + k++ + ")" + ext);
        return file;
    }

    /** Cria uma cópia real do arquivo na pasta de destino de cada item. */
    @PluginMethod
    public void copy(PluginCall call) {
        List<JSONObject> items;
        try {
            items = itemsOf(call);
        } catch (JSONException e) {
            call.reject("Itens inválidos");
            return;
        }
        executor.execute(() -> {
            JSArray copies = new JSArray();
            JSArray failed = new JSArray();
            for (JSONObject o : items) {
                try {
                    Uri uri = uriOf(o);
                    boolean video = "video".equals(o.getString("type"));
                    try (InputStream in = getContext().getContentResolver().openInputStream(original(uri))) {
                        if (in == null) throw new IOException("sem acesso ao arquivo");
                        String to = insertMedia(in, sourceLength(uri), o.getString("name"), o.optString("mime"), video, o.getString("path"), o.optLong("date"));
                        JSObject pair = new JSObject();
                        pair.put("from", o.getString("id"));
                        pair.put("to", to);
                        copies.put(pair);
                    }
                } catch (Exception | OutOfMemoryError e) {
                    failed.put(o.optString("id"));
                }
            }
            JSObject r = new JSObject();
            r.put("copies", copies);
            r.put("failed", failed);
            call.resolve(r);
        });
    }

    /** Grava um novo arquivo na galeria. Confere o total de bytes; devolve o id quando o sistema informa. */
    private String insertMedia(InputStream in, long expected, String name, String mime, boolean video, String path, long taken) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            if (mime != null && !mime.isEmpty()) v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, path);
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            if (taken > 0) v.put("datetaken", taken);
            Uri uri = cr.insert(collection(video), v);
            if (uri == null) throw new IOException("MediaStore recusou o arquivo");
            try (OutputStream out = cr.openOutputStream(uri)) {
                if (out == null) throw new IOException("sem acesso ao arquivo");
                long written = pump(in, out);
                if (written <= 0 || (expected >= 0 && written != expected)) throw new IOException("cópia incompleta");
            } catch (IOException e) {
                cr.delete(uri, null, null);
                throw e;
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
            return String.valueOf(ContentUris.parseId(uri));
        }
        File dir = legacyDir(path);
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("sem permissão de escrita");
        File file = uniqueFile(dir, name);
        long written;
        try (OutputStream out = new FileOutputStream(file)) {
            written = pump(in, out);
        }
        if (written <= 0 || (expected >= 0 && written != expected)) {
            file.delete();
            throw new IOException("cópia incompleta");
        }
        MediaScannerConnection.scanFile(getContext(), new String[] { file.getAbsolutePath() }, new String[] { mime }, null);
        return "";
    }

    private static long pump(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[1 << 16];
        long total = 0;
        int n;
        while ((n = in.read(buf)) > 0) {
            out.write(buf, 0, n);
            total += n;
        }
        return total;
    }

    /** Tamanho real do arquivo, ou -1 se o provedor não informar. */
    private long sourceLength(Uri uri) {
        try (ParcelFileDescriptor pfd = getContext().getContentResolver().openFileDescriptor(uri, "r")) {
            return pfd == null ? -1 : pfd.getStatSize();
        } catch (Exception e) {
            return -1;
        }
    }

    /* ======================= Pasta oculta ======================= */

    /** Armazenamento privado, fora do backup: nenhum outro app lê e desinstalar apaga. */
    private File hiddenDir() throws IOException {
        File dir = new File(getContext().getNoBackupFilesDir(), "hidden");
        if (!dir.exists() && !dir.mkdirs() && !dir.exists()) throw new IOException("armazenamento indisponível");
        return dir;
    }

    private void removeHidden(String id) {
        try {
            File[] files = hiddenDir().listFiles((d, name) -> name.startsWith(id + "."));
            if (files != null) for (File f : files) f.delete();
        } catch (IOException ignored) {
            // nada para limpar
        }
    }

    private JSObject readHiddenMeta(String id) throws IOException, JSONException {
        try (InputStream in = new FileInputStream(new File(hiddenDir(), id + ".json"))) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            pump(in, out);
            return new JSObject(out.toString("UTF-8"));
        }
    }

    private boolean stillExists(Uri uri) {
        try (Cursor c = getContext().getContentResolver().query(uri, new String[] { "_id" }, null, null, null)) {
            return c != null && c.moveToFirst();
        } catch (Exception e) {
            return true; // na dúvida, trata como existente
        }
    }

    /** Copia e confere cada arquivo; só depois pede ao sistema para apagar os originais. */
    @PluginMethod
    public void hide(PluginCall call) {
        List<JSONObject> items;
        try {
            items = itemsOf(call);
        } catch (JSONException e) {
            call.reject("Itens inválidos");
            return;
        }
        executor.execute(() -> {
            ContentResolver cr = getContext().getContentResolver();
            List<Uri> uris = new ArrayList<>();
            List<String> copies = new ArrayList<>();
            List<String> sources = new ArrayList<>();
            JSArray failed = new JSArray();
            for (JSONObject o : items) {
                String hid = UUID.randomUUID().toString();
                try {
                    File dir = hiddenDir();
                    Uri uri = uriOf(o);
                    String id = o.getString("id");
                    long expected = sourceLength(uri);
                    long written;
                    try (InputStream in = cr.openInputStream(original(uri)); OutputStream out = new FileOutputStream(new File(dir, hid + ".bin"))) {
                        if (in == null) throw new IOException("sem acesso ao arquivo");
                        written = pump(in, out);
                    }
                    if (written <= 0 || (expected >= 0 && written != expected)) throw new IOException("cópia incompleta");
                    Bitmap thumb = loadThumbnail(uri, o.getString("type"), Long.parseLong(id), HIDDEN_THUMB_SIZE);
                    if (thumb != null) {
                        writeJpeg(thumb, dir, new File(dir, hid + ".thumb.jpg"), 85);
                        thumb.recycle();
                    }
                    JSObject meta = JSObject.fromJSONObject(o);
                    meta.put("hiddenId", hid);
                    try (OutputStream out = new FileOutputStream(new File(dir, hid + ".json"))) {
                        out.write(meta.toString().getBytes("UTF-8"));
                    }
                    uris.add(uri);
                    copies.add(hid);
                    sources.add(id);
                } catch (Exception | OutOfMemoryError e) {
                    removeHidden(hid);
                    failed.put(o.optString("id"));
                }
            }
            deleteUris(uris, (ok) -> executor.execute(() -> {
                JSArray hidden = new JSArray();
                for (int i = 0; i < uris.size(); i++) {
                    // Recusa no meio do caminho (Android 10): só descarta a cópia se o original continuar lá
                    if (!ok && stillExists(uris.get(i))) {
                        removeHidden(copies.get(i));
                    } else {
                        hidden.put(sources.get(i));
                        dropCached(sources.get(i));
                    }
                }
                JSObject r = new JSObject();
                r.put("hidden", hidden);
                r.put("failed", failed);
                r.put("cancelled", !ok && hidden.length() == 0);
                call.resolve(r);
            }));
        });
    }

    @PluginMethod
    public void hiddenList(PluginCall call) {
        if (lock().hiddenLocked()) {
            call.reject("Pasta bloqueada", "LOCKED");
            return;
        }
        executor.execute(() -> {
            JSArray items = new JSArray();
            try {
                File[] files = hiddenDir().listFiles((d, name) -> name.endsWith(".json"));
                if (files != null) {
                    for (File f : files) {
                        String id = f.getName().substring(0, f.getName().length() - ".json".length());
                        try {
                            if (new File(f.getParentFile(), id + ".bin").exists()) items.put(readHiddenMeta(id));
                        } catch (Exception ignored) {
                            // item ilegível não impede a lista
                        }
                    }
                }
            } catch (IOException e) {
                call.reject("Pasta oculta indisponível");
                return;
            }
            JSObject r = new JSObject();
            r.put("items", items);
            call.resolve(r);
        });
    }

    /** Devolve à galeria. Com {@code export}, grava uma cópia pública e mantém o item oculto. */
    @PluginMethod
    public void unhide(PluginCall call) {
        JSArray ids = call.getArray("ids");
        boolean export = call.getBoolean("export", false);
        if (ids == null) {
            call.reject("Itens inválidos");
            return;
        }
        if (lock().hiddenLocked()) {
            call.reject("Pasta bloqueada", "LOCKED");
            return;
        }
        executor.execute(() -> {
            JSArray done = new JSArray();
            JSArray failed = new JSArray();
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.optString(i);
                try {
                    if (!id.matches(HIDDEN_ID)) throw new IOException("item inválido");
                    JSObject meta = readHiddenMeta(id);
                    boolean video = "video".equals(meta.getString("type"));
                    String path = export ? EXPORT_PATH : restorePath(meta, video);
                    File file = new File(hiddenDir(), id + ".bin");
                    try (InputStream in = new FileInputStream(file)) {
                        insertMedia(in, file.length(), meta.getString("name"), meta.optString("mime"), video, path, meta.optLong("date"));
                    }
                    if (!export) removeHidden(id);
                    done.put(id);
                } catch (Exception | OutOfMemoryError e) {
                    failed.put(id);
                }
            }
            JSObject r = new JSObject();
            r.put("done", done);
            r.put("failed", failed);
            call.resolve(r);
        });
    }

    /** A pasta original, quando o sistema aceita gravar nela; senão, uma com o mesmo nome em Pictures. */
    private static String restorePath(JSONObject meta, boolean video) {
        String path = meta.optString("path");
        if (path.startsWith("DCIM/") || path.startsWith("Pictures/") || (video && path.startsWith("Movies/"))) return path;
        String album = meta.optString("album").replaceAll("[\\\\/:*?\"<>|]", "").trim();
        return album.isEmpty() ? EXPORT_PATH : "Pictures/" + album + "/";
    }

    @PluginMethod
    public void deleteHidden(PluginCall call) {
        if (lock().hiddenLocked()) {
            call.reject("Pasta bloqueada", "LOCKED");
            return;
        }
        JSArray ids = call.getArray("ids");
        if (ids != null) {
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.optString(i);
                if (id.matches(HIDDEN_ID)) removeHidden(id);
            }
        }
        call.resolve();
    }

    /* ======================= Pastas vazias ======================= */

    /** Só apaga subpastas das pastas de mídia, e o sistema recusa se houver qualquer arquivo dentro. */
    @SuppressWarnings("deprecation")
    @PluginMethod
    public void removeEmptyDirs(PluginCall call) {
        JSArray paths = call.getArray("paths");
        executor.execute(() -> {
            JSArray removed = new JSArray();
            for (int i = 0; paths != null && i < paths.length(); i++) {
                String path = paths.optString(i);
                if (!path.matches("(DCIM|Pictures|Movies)(/[^/]+)+/?") || path.contains("..")) continue;
                File dir = new File(Environment.getExternalStorageDirectory(), path);
                if (!dir.exists() || dir.delete()) removed.put(path);
            }
            JSObject r = new JSObject();
            r.put("removed", removed);
            call.resolve(r);
        });
    }

    /* ======================= Escolher para outro app ======================= */

    private JSObject pickRequest() {
        Intent intent = getActivity().getIntent();
        if (intent == null || intent.getAction() == null) return null;
        if (!Intent.ACTION_PICK.equals(intent.getAction()) && !Intent.ACTION_GET_CONTENT.equals(intent.getAction())) return null;
        JSArray mimes = new JSArray();
        String[] extra = intent.getStringArrayExtra(Intent.EXTRA_MIME_TYPES);
        if (extra != null && extra.length > 0) {
            for (String m : extra) mimes.put(normalizeMime(m));
        } else {
            mimes.put(normalizeMime(intent.resolveType(getContext().getContentResolver())));
        }
        JSObject r = new JSObject();
        r.put("multiple", intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false));
        r.put("mimes", mimes);
        return r;
    }

    private static String normalizeMime(String mime) {
        if (mime == null) return "*/*";
        if (mime.equals("vnd.android.cursor.dir/image")) return "image/*";
        if (mime.equals("vnd.android.cursor.dir/video")) return "video/*";
        return mime;
    }

    /** Devolve os itens a quem pediu, com permissão de leitura só para esses arquivos. */
    @PluginMethod
    public void finishPick(PluginCall call) {
        ArrayList<Uri> uris = new ArrayList<>();
        try {
            for (JSONObject o : itemsOf(call)) uris.add(uriOf(o));
        } catch (JSONException | NumberFormatException e) {
            call.reject("Itens inválidos");
            return;
        }
        Activity activity = getActivity();
        Intent result = new Intent();
        if (!uris.isEmpty()) {
            result.setData(uris.get(0));
            ClipData clip = ClipData.newRawUri("", uris.get(0));
            for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
            result.setClipData(clip);
            result.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        }
        bridge.executeOnMainThread(() -> {
            activity.setResult(uris.isEmpty() ? Activity.RESULT_CANCELED : Activity.RESULT_OK, result);
            activity.finish();
        });
        call.resolve();
    }

    /* ======================= Bloqueio ======================= */

    private LockStore lock() {
        return LockStore.get(getContext());
    }

    /** Conta as telas do app em primeiro plano: player e diálogos do sistema não contam como sair do app. */
    private void watchLifecycle() {
        synchronized (DreamMediaPlugin.class) {
            if (lifecycleWatched) return;
            lifecycleWatched = true;
        }
        LockStore store = lock();
        getActivity().getApplication().registerActivityLifecycleCallbacks(new Application.ActivityLifecycleCallbacks() {
            @Override
            public void onActivityStarted(Activity activity) {
                // Em janela flutuante o player não segura o app aberto: a pessoa já saiu dele
                if (Build.VERSION.SDK_INT < 24 || !activity.isInPictureInPictureMode()) cameToFront(activity);
            }

            @Override
            public void onActivityStopped(Activity activity) {
                leftFront(activity);
            }

            @Override
            public void onActivityCreated(Activity activity, Bundle state) {}

            @Override
            public void onActivityResumed(Activity activity) {}

            @Override
            public void onActivityPaused(Activity activity) {}

            @Override
            public void onActivitySaveInstanceState(Activity activity, Bundle state) {}

            @Override
            public void onActivityDestroyed(Activity activity) {}
        });
    }

    static void cameToFront(Activity activity) {
        boolean first = inFront.isEmpty();
        inFront.add(activity);
        if (first && backgroundAt > 0 && System.currentTimeMillis() - backgroundAt > (pickerOpen ? LOCK_PICKER_MS : LOCK_GRACE_MS)) {
            LockStore.get(activity).close("all");
        }
        pickerOpen = false;
        backgroundAt = 0;
    }

    static void leftFront(Activity activity) {
        if (inFront.remove(activity) && inFront.isEmpty()) backgroundAt = System.currentTimeMillis();
    }

    /** Chamado logo antes de abrir o seletor de arquivos do Android. */
    static void openingPicker() {
        pickerOpen = true;
    }

    /** Com bloqueio ativo, a miniatura do app não aparece nos apps recentes. */
    private void syncRecents() {
        if (Build.VERSION.SDK_INT < 33) return;
        boolean visible = !lock().configured();
        Activity activity = getActivity();
        bridge.executeOnMainThread(() -> activity.setRecentsScreenshotEnabled(visible));
    }

    private boolean biometricAvailable() {
        return BiometricManager.from(getContext()).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK) == BiometricManager.BIOMETRIC_SUCCESS;
    }

    private JSObject lockState() {
        LockStore store = lock();
        JSObject r = new JSObject();
        r.put("configured", store.configured());
        r.put("kind", store.kind());
        r.put("appLock", store.flag("appLock"));
        r.put("hiddenLock", store.flag("hiddenLock"));
        r.put("biometricEnabled", store.flag("biometric"));
        r.put("biometricAvailable", biometricAvailable());
        JSArray folders = new JSArray();
        for (String name : store.folders()) folders.put(name);
        r.put("folders", folders);
        r.put("appLocked", store.appLocked());
        r.put("foldersLocked", store.foldersLocked());
        r.put("retryAfter", store.retryAfter());
        return r;
    }

    @PluginMethod
    public void lockStatus(PluginCall call) {
        call.resolve(lockState());
    }

    @PluginMethod
    public void lockCreate(PluginCall call) {
        String secret = call.getString("secret", "");
        String kind = call.getString("kind", "pin");
        if (!lock().authenticated()) {
            call.reject("Confirme o PIN ou a senha atual", "LOCKED");
            return;
        }
        if (secret.isEmpty()) {
            call.reject("Segredo vazio");
            return;
        }
        executor.execute(() -> {
            try {
                lock().setSecret(secret, kind);
                syncRecents();
                call.resolve(lockState());
            } catch (Exception e) {
                call.reject("Não foi possível criar o bloqueio");
            }
        });
    }

    @PluginMethod
    public void lockVerify(PluginCall call) {
        String secret = call.getString("secret", "");
        String scope = call.getString("scope", "all");
        executor.execute(() -> {
            try {
                long result = lock().verify(secret);
                JSObject r = new JSObject();
                r.put("ok", result == 0);
                r.put("retryAfter", Math.max(0, result));
                if (result == 0) lock().open(scope);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Não foi possível verificar");
            }
        });
    }

    @PluginMethod
    public void lockBiometric(PluginCall call) {
        String scope = call.getString("scope", "all");
        Activity activity = getActivity();
        // Antes de a opção ser ligada, a digital só pode ser testada por quem já se autenticou
        boolean allowed = lock().flag("biometric") || lock().authenticated();
        if (!(activity instanceof FragmentActivity) || !allowed || !biometricAvailable()) {
            JSObject r = new JSObject();
            r.put("ok", false);
            call.resolve(r);
            return;
        }
        bridge.executeOnMainThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt((FragmentActivity) activity, ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    lock().open(scope);
                    JSObject r = new JSObject();
                    r.put("ok", true);
                    call.resolve(r);
                }

                @Override
                public void onAuthenticationError(int code, CharSequence message) {
                    JSObject r = new JSObject();
                    r.put("ok", false);
                    call.resolve(r);
                }
            });
            prompt.authenticate(new BiometricPrompt.PromptInfo.Builder()
                .setTitle(getContext().getString(R.string.dv_unlock_title))
                .setNegativeButtonText(getContext().getString(R.string.dv_unlock_fallback))
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
                .build());
        });
    }

    @PluginMethod
    public void lockConfigure(PluginCall call) {
        LockStore store = lock();
        if (!store.configured() || !store.authenticated()) {
            call.reject("Confirme o PIN ou a senha", "LOCKED");
            return;
        }
        try {
            for (String option : new String[] { "appLock", "hiddenLock", "biometric" }) {
                if (call.getData().has(option)) store.setOption(option, call.getBoolean(option, false));
            }
            if (call.getData().has("folders")) store.setFolders(call.getArray("folders"));
            call.resolve(lockState());
        } catch (Exception e) {
            call.reject("Não foi possível salvar o bloqueio");
        }
    }

    @PluginMethod
    public void lockRemove(PluginCall call) {
        if (!lock().authenticated()) {
            call.reject("Confirme o PIN ou a senha", "LOCKED");
            return;
        }
        lock().remove();
        syncRecents();
        call.resolve(lockState());
    }

    @PluginMethod
    public void lockNow(PluginCall call) {
        lock().close(call.getString("scope", "all"));
        call.resolve(lockState());
    }

    /* ======================= Abrir de outros apps ======================= */

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        JSObject open = parseOpenIntent(intent);
        if (open == null) return;
        pendingOpen = open;
        notifyListeners("openIntent", new JSObject(), true);
    }

    private JSObject parseOpenIntent(Intent intent) {
        if (intent == null) return null;
        String forwarded = intent.getStringExtra(OpenActivity.EXTRA_URI);
        if (forwarded == null) return null;
        Uri uri = Uri.parse(forwarded);
        if (!isOpenable(uri)) return null;
        ContentResolver cr = getContext().getContentResolver();
        String mime = intent.getStringExtra(OpenActivity.EXTRA_TYPE);
        if (mime == null) {
            try {
                mime = cr.getType(uri);
            } catch (Exception ignored) {
                // tenta pela extensão
            }
        }
        if (mime == null) mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(MimeTypeMap.getFileExtensionFromUrl(uri.toString()));
        if (mime == null || !(mime.startsWith("image/") || mime.startsWith("video/"))) return null;

        String token = UUID.randomUUID().toString();
        externals.put(token, uri);
        externalMimes.put(token, mime);
        JSObject r = new JSObject();
        r.put("token", token);
        r.put("mime", mime);
        r.put("type", mime.startsWith("video/") ? "video" : "image/gif".equalsIgnoreCase(mime) ? "gif" : "image");
        String name = uri.getLastPathSegment();
        long size = 0;
        try (Cursor c = cr.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                if (c.getString(0) != null) name = c.getString(0);
                size = c.getLong(1);
            }
        } catch (Exception ignored) {
            // file:// e alguns provedores não respondem: fica o nome da URI
        }
        r.put("name", name == null ? "Arquivo" : name);
        r.put("size", size);
        if ("media".equals(uri.getAuthority()) && uri.getLastPathSegment() != null && uri.getLastPathSegment().matches("\\d+")) {
            r.put("mediaId", uri.getLastPathSegment());
        }
        return r;
    }

    /** Outro app decide o endereço: aceita só conteúdo local e recusa o que é privado do FoldAero. */
    private boolean isOpenable(Uri uri) {
        String scheme = uri.getScheme();
        if ("content".equals(scheme)) return !(getContext().getPackageName() + ".fileprovider").equals(uri.getAuthority());
        if (!"file".equals(scheme) || uri.getPath() == null) return false;
        try {
            String path = new File(uri.getPath()).getCanonicalPath();
            String privateDir = new File(getContext().getApplicationInfo().dataDir).getCanonicalPath() + File.separator;
            return !path.startsWith(privateDir);
        } catch (IOException e) {
            return false;
        }
    }

    @PluginMethod
    public void takeOpenIntent(PluginCall call) {
        JSObject r = new JSObject();
        if (pendingOpen != null) r.put("open", pendingOpen);
        pendingOpen = null;
        call.resolve(r);
    }

    /* ======================= Servidor de mídia para a WebView ======================= */

    /** Atende /_dv_thumb/{tipo}/{id}?m={modificado} e /_dv_media/{tipo}/{id}[?jpeg=1 ou ?at={posição}&n={bytes}]. */
    WebResourceResponse serve(WebResourceRequest request) {
        Uri url = request.getUrl();
        List<String> seg = url.getPathSegments();
        if (seg.size() < 3) return null;
        String kind = seg.get(0);
        if (lock().appLocked()) return status(403, "Forbidden");
        try {
            if (HIDDEN_PREFIX.equals(kind)) return serveHidden(seg, url);
            if (EXTERNAL_PREFIX.equals(kind)) return serveExternal(seg, url);
        } catch (Exception | OutOfMemoryError e) {
            return status(404, "Not Found");
        }
        if (!THUMB_PREFIX.equals(kind) && !MEDIA_PREFIX.equals(kind)) return null;
        if (!hasAccess()) return status(403, "Forbidden");
        try {
            String type = seg.get(1);
            String mod = url.getQueryParameter("m");
            if (!type.matches(MEDIA_TYPE) || (mod != null && !mod.matches("\\d+"))) return status(404, "Not Found");
            long id = Long.parseLong(seg.get(2));
            Uri uri = contentUri(type, id);
            if (THUMB_PREFIX.equals(kind)) {
                int size = THUMB_SIZE;
                String s = url.getQueryParameter("s");
                if (s != null) size = Math.max(96, Math.min(1440, Integer.parseInt(s)));
                return serveThumb(uri, type, id, mod == null ? "0" : mod, size);
            }
            if ("1".equals(url.getQueryParameter("jpeg"))) {
                boolean hi = "1".equals(url.getQueryParameter("hi"));
                File cache = new File(new File(getContext().getCacheDir(), FULL_CACHE), id + "_" + (mod == null ? "0" : mod) + (hi ? "_hi" : "") + ".jpg");
                return serveConverted(uri, cache, hi);
            }
            return serveMedia(uri, url, null);
        } catch (Exception | OutOfMemoryError e) {
            return status(404, "Not Found");
        }
    }

    /** Atende /_dv_hidden/thumb/{id} e /_dv_hidden/file/{id}[?jpeg=1[&hi=1]]. */
    private WebResourceResponse serveHidden(List<String> seg, Uri url) throws IOException, JSONException {
        String id = seg.get(2);
        if (!id.matches(HIDDEN_ID)) return status(404, "Not Found");
        if (lock().hiddenLocked()) return status(403, "Forbidden");
        File dir = hiddenDir();
        if ("thumb".equals(seg.get(1))) {
            File thumb = new File(dir, id + ".thumb.jpg");
            return thumb.exists() ? fileResponse(thumb, "image/jpeg") : status(404, "Not Found");
        }
        Uri uri = Uri.fromFile(new File(dir, id + ".bin"));
        if ("1".equals(url.getQueryParameter("jpeg"))) {
            boolean hi = "1".equals(url.getQueryParameter("hi"));
            return serveConverted(uri, new File(dir, id + (hi ? ".hi.jpg" : ".view.jpg")), hi);
        }
        return serveMedia(uri, url, readHiddenMeta(id).optString("mime"));
    }

    /** Atende /_dv_external/thumb/{token} e /_dv_external/file/{token}[?jpeg=1[&hi=1]]. */
    private WebResourceResponse serveExternal(List<String> seg, Uri url) throws IOException {
        String token = seg.get(2);
        Uri uri = externals.get(token);
        if (uri == null) return status(404, "Not Found");
        String mime = externalMimes.get(token);
        if ("thumb".equals(seg.get(1))) {
            Bitmap bmp = null;
            try {
                if (Build.VERSION.SDK_INT >= 29) bmp = getContext().getContentResolver().loadThumbnail(uri, new Size(1080, 1080), null);
            } catch (IOException e) {
                // formato que o sistema não lê
            }
            if (bmp == null && mime != null && mime.startsWith("video/")) bmp = aviThumbnail(uri, 1080);
            if (bmp == null) return status(404, "Not Found");
            File file = new File(new File(getContext().getCacheDir(), FULL_CACHE), "x" + token + ".thumb.jpg");
            writeJpeg(bmp, file.getParentFile(), file, 85);
            bmp.recycle();
            return fileResponse(file, "image/jpeg");
        }
        if ("1".equals(url.getQueryParameter("jpeg"))) {
            boolean hi = "1".equals(url.getQueryParameter("hi"));
            return serveConverted(uri, new File(new File(getContext().getCacheDir(), FULL_CACHE), "x" + token + (hi ? "_hi" : "") + ".jpg"), hi);
        }
        return serveMedia(uri, url, mime);
    }

    private WebResourceResponse serveThumb(Uri uri, String type, long id, String mod, int size) throws IOException {
        File dir = new File(getContext().getCacheDir(), THUMB_CACHE);
        File file = new File(dir, type + "_" + id + "_" + mod + "_" + size + ".jpg");
        if (!file.exists()) {
            Bitmap bmp = loadThumbnail(uri, type, id, size);
            if (bmp == null) return status(404, "Not Found");
            writeJpeg(bmp, dir, file, 78);
            bmp.recycle();
        }
        return fileResponse(file, "image/jpeg");
    }

    private Bitmap loadThumbnail(Uri uri, String type, long id, int size) {
        Bitmap bmp = systemThumbnail(uri, type, id, size);
        return bmp == null && "video".equals(type) ? aviThumbnail(uri, size) : bmp;
    }

    private Bitmap aviThumbnail(Uri uri, int size) {
        try (AviFile avi = AviFile.open(getContext(), uri)) {
            return avi == null ? null : avi.frame(size);
        }
    }

    @SuppressWarnings("deprecation")
    private Bitmap systemThumbnail(Uri uri, String type, long id, int size) {
        ContentResolver cr = getContext().getContentResolver();
        try {
            if (Build.VERSION.SDK_INT >= 29) return cr.loadThumbnail(uri, new Size(size, size), null);
            if ("video".equals(type)) return MediaStore.Video.Thumbnails.getThumbnail(cr, id, MediaStore.Video.Thumbnails.MINI_KIND, null);
            return MediaStore.Images.Thumbnails.getThumbnail(cr, id, MediaStore.Images.Thumbnails.MINI_KIND, null);
        } catch (Exception e) {
            return null;
        }
    }

    /** HEIC/HEIF e RAW não abrem na WebView: converte para JPEG (cacheado), maior quando {@code hi}. */
    private WebResourceResponse serveConverted(Uri uri, File file, boolean hi) throws IOException {
        if (Build.VERSION.SDK_INT < 28) return serveMedia(uri, Uri.EMPTY, null);
        if (!file.exists()) {
            ImageDecoder.Source source = ImageDecoder.createSource(getContext().getContentResolver(), uri);
            Bitmap bmp = ImageDecoder.decodeBitmap(source, (decoder, info, src) -> {
                int w = info.getSize().getWidth(), h = info.getSize().getHeight();
                double k = Math.min(1, (double) (hi ? HI_MAX : FULL_MAX) / Math.max(w, h));
                if (hi) k = Math.min(k, Math.sqrt(HI_MAX_PIXELS / ((double) w * h)));
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                decoder.setTargetSize(Math.max(1, (int) Math.round(w * k)), Math.max(1, (int) Math.round(h * k)));
            });
            writeJpeg(bmp, file.getParentFile(), file, hi ? 95 : 90);
            bmp.recycle();
        }
        return fileResponse(file, "image/jpeg");
    }

    private static void writeJpeg(Bitmap bmp, File dir, File file, int quality) throws IOException {
        if (!dir.exists() && !dir.mkdirs() && !dir.exists()) throw new IOException("cache indisponível");
        File tmp = new File(dir, file.getName() + "." + Thread.currentThread().getId() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            bmp.compress(Bitmap.CompressFormat.JPEG, quality, out);
        }
        if (!tmp.renameTo(file)) tmp.delete();
    }

    private WebResourceResponse fileResponse(File file, String mime) throws IOException {
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "max-age=31536000, immutable");
        headers.put("Content-Length", String.valueOf(file.length()));
        return new WebResourceResponse(mime, null, 200, "OK", headers, new FileInputStream(file));
    }

    /**
     * O arquivo inteiro ou, com ?at={posição}&n={bytes}, um trecho dele. O trecho vai no endereço e não no cabeçalho Range
     * porque a WebView atende Range por conta própria: ela mesma pula o começo do que o app entregar.
     */
    private WebResourceResponse serveMedia(Uri uri, Uri url, String knownMime) throws IOException {
        ContentResolver cr = getContext().getContentResolver();
        String mime = knownMime != null && !knownMime.isEmpty() ? knownMime : cr.getType(uri);
        if (mime == null) mime = "application/octet-stream";
        AssetFileDescriptor afd = cr.openAssetFileDescriptor(uri, "r");
        if (afd == null) return status(404, "Not Found");
        long total = afd.getLength();
        if (total < 0) total = afd.getParcelFileDescriptor().getStatSize();
        InputStream in = afd.createInputStream();

        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        String at = url.getQueryParameter("at");
        if (at != null && total >= 0) {
            long start = Math.min(Long.parseLong(at), total);
            long length = Math.min(Long.parseLong(url.getQueryParameter("n")), total - start);
            skipFully(in, start);
            in = new BoundedInputStream(in, length);
            headers.put(SIZE_HEADER, String.valueOf(total));
            total = length;
        }
        if (total >= 0) headers.put("Content-Length", String.valueOf(total));
        return new WebResourceResponse(mime, null, 200, "OK", headers, in);
    }

    private static void skipFully(InputStream in, long n) throws IOException {
        while (n > 0) {
            long skipped = in.skip(n);
            if (skipped <= 0) {
                if (in.read() < 0) return;
                skipped = 1;
            }
            n -= skipped;
        }
    }

    private static WebResourceResponse status(int code, String reason) {
        return new WebResourceResponse("text/plain", "utf-8", code, reason, new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    /** Limita a leitura a {@code remaining} bytes. */
    private static final class BoundedInputStream extends InputStream {

        private final InputStream in;
        private long remaining;

        BoundedInputStream(InputStream in, long remaining) {
            this.in = in;
            this.remaining = remaining;
        }

        @Override
        public int read() throws IOException {
            if (remaining <= 0) return -1;
            int b = in.read();
            if (b >= 0) remaining--;
            return b;
        }

        @Override
        public int read(byte[] buf, int off, int len) throws IOException {
            if (remaining <= 0) return -1;
            int n = in.read(buf, off, (int) Math.min(len, remaining));
            if (n > 0) remaining -= n;
            return n;
        }

        @Override
        public int available() throws IOException {
            return (int) Math.min(in.available(), remaining);
        }

        @Override
        public void close() throws IOException {
            in.close();
        }
    }
}
