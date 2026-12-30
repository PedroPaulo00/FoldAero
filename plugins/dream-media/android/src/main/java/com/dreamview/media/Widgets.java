package com.dreamview.media;

import android.app.ActivityManager;
import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.widget.RemoteViews;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Widgets em uso: o que cada um mostra, os quadros já desenhados e o envio deles para a tela inicial.
 * A tela inicial não toca vídeo nem GIF; ela alterna os quadros que o app deixou prontos.
 */
final class Widgets {

    static final String TOKEN = "[0-9a-f-]{36}";
    static final String EXTRA_EDIT = "com.dreamview.media.EDIT_WIDGET";
    private static final String PREFS = "dv-widgets";
    private static final long RESIZE_WAIT_MS = 350;
    private static final long PIN_WAIT_MS = 120_000;
    private static final int MAX_SIDE = 1600;
    private static final long FRAMES_BYTES = 32L << 20;
    private static final long FRAMES_BYTES_LOW = 12L << 20;

    static final Map<String, Class<? extends AeroWidget>> SIZES = new LinkedHashMap<>();

    static {
        SIZES.put("1x1", AeroWidget.Size1x1.class);
        SIZES.put("2x1", AeroWidget.Size2x1.class);
        SIZES.put("2x2", AeroWidget.Size2x2.class);
        SIZES.put("4x2", AeroWidget.Size4x2.class);
    }

    private static volatile long pinAskedAt = 0;

    private Widgets() {}

    /* ---------- O que está guardado ---------- */

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONObject read(Context context, String key) {
        String raw = prefs(context).getString(key, null);
        if (raw == null) return null;
        try {
            return new JSONObject(raw);
        } catch (JSONException e) {
            return null;
        }
    }

    /** { look: aparência e mídia, rev, drawn: rev já desenhada, token, frames, interval, w, h, failed } ou null se ainda não foi configurado. */
    static synchronized JSONObject record(Context context, int id) {
        return read(context, "w" + id);
    }

    private static void write(Context context, int id, JSONObject record) {
        prefs(context).edit().putString("w" + id, record.toString()).commit();
    }

    /** Guarda a escolha da pessoa; os quadros antigos ficam até os novos estarem prontos. */
    static synchronized void configure(Context context, int id, JSONObject look) throws JSONException {
        JSONObject record = record(context, id);
        if (record == null) record = new JSONObject();
        record.put("look", look).put("rev", UUID.randomUUID().toString()).put("failed", false);
        write(context, id, record);
        if (record.optInt("frames") == 0) show(context, id);
    }

    static synchronized void forget(Context context, int id) {
        JSONObject record = record(context, id);
        prefs(context).edit().remove("w" + id).commit();
        if (record != null) deleteFrames(context, record.optString("token"));
    }

    /** O sistema encerrou o app no meio do desenho: a escolha está guardada, mas ainda não apareceu. */
    static boolean unfinished(Context context, int id) {
        JSONObject record = record(context, id);
        if (record == null) return false;
        if (!record.has("drawn")) return record.optInt("frames") == 0 && !record.optBoolean("failed");
        return !record.optString("rev").equals(record.optString("drawn"));
    }

    static void clear(Context context, int id) {
        forget(context, id);
        show(context, id);
    }

    static File frameDir(Context context, String token) {
        return new File(new File(context.getNoBackupFilesDir(), "widgets"), token);
    }

    private static void deleteFrames(Context context, String token) {
        if (!token.matches(TOKEN)) return;
        File dir = frameDir(context, token);
        File[] files = dir.listFiles();
        if (files != null) for (File f : files) f.delete();
        dir.delete();
    }

    /* ---------- Colocar pela tela do app ---------- */

    static String saveDraft(Context context, JSONObject look) {
        String key = "draft-" + UUID.randomUUID();
        SharedPreferences.Editor edit = prefs(context).edit();
        // Pedidos recusados não avisam: o rascunho anterior sai quando chega outro
        for (String old : prefs(context).getAll().keySet()) if (old.startsWith("draft-")) edit.remove(old);
        edit.putString(key, look.toString()).commit();
        pinAskedAt = SystemClock.elapsedRealtime();
        return key;
    }

    static boolean pinning() {
        return pinAskedAt > 0 && SystemClock.elapsedRealtime() - pinAskedAt < PIN_WAIT_MS;
    }

    static void adoptDraft(Context context, int id, String key) {
        if (key == null || !key.startsWith("draft-")) return;
        JSONObject look = read(context, key);
        prefs(context).edit().remove(key).commit();
        pinAskedAt = 0;
        if (look == null) return;
        try {
            configure(context, id, look);
        } catch (JSONException e) {
            return;
        }
        WidgetRenderJob.schedule(context, id, 0);
        WidgetPlugin.tellChange();
    }

    /* ---------- Medidas ---------- */

    static int[] all(Context context, Class<? extends AeroWidget> size) {
        return AppWidgetManager.getInstance(context).getAppWidgetIds(new ComponentName(context, size));
    }

    static boolean exists(Context context, int id) {
        return sizeName(context, id) != null;
    }

    static String sizeName(Context context, int id) {
        for (Map.Entry<String, Class<? extends AeroWidget>> e : SIZES.entrySet()) {
            for (int other : all(context, e.getValue())) if (other == id) return e.getKey();
        }
        return null;
    }

    /** Medida estimada, em dp, antes de a tela inicial informar a de verdade. */
    static int[] guess(String size) {
        int cols = size.charAt(0) - '0', rows = size.charAt(2) - '0';
        return new int[] { 73 * cols - 16, 100 * rows - 16 };
    }

    static int[] sizeDp(Context context, int id) {
        Bundle o = AppWidgetManager.getInstance(context).getAppWidgetOptions(id);
        boolean land = context.getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        int w = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH : AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH);
        int h = o.getInt(land ? AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT : AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT);
        if (w > 0 && h > 0) return new int[] { w, h };
        String size = sizeName(context, id);
        return guess(size == null ? "2x2" : size);
    }

    /** { largura, altura } em pixels e a densidade usada, já dentro do limite. */
    static float[] pixels(Context context, int[] dp) {
        float density = context.getResources().getDisplayMetrics().density;
        density = Math.min(density, (float) MAX_SIDE / Math.max(dp[0], dp[1]));
        return new float[] { Math.max(1, Math.round(dp[0] * density)), Math.max(1, Math.round(dp[1] * density)), density };
    }

    static long frameBudget(Context context) {
        ActivityManager am = context.getSystemService(ActivityManager.class);
        return am != null && am.isLowRamDevice() ? FRAMES_BYTES_LOW : FRAMES_BYTES;
    }

    /* ---------- Desenhar e mostrar ---------- */

    static void resized(Context context, int id) {
        JSONObject record = record(context, id);
        if (record == null) {
            show(context, id);
            return;
        }
        int[] dp = sizeDp(context, id);
        if (record.optInt("w") != dp[0] || record.optInt("h") != dp[1]) WidgetRenderJob.schedule(context, id, RESIZE_WAIT_MS);
    }

    /** Desenha os quadros do widget e os mostra. Devolve quantos são, ou 0 se a mídia não pôde ser lida. */
    static int render(Context context, int id) {
        synchronized (WidgetRenderer.class) {
            JSONObject before = record(context, id);
            if (before == null) return 0;
            JSONObject look = before.optJSONObject("look");
            String rev = before.optString("rev");
            String token = UUID.randomUUID().toString();
            File dir = frameDir(context, token);
            int[] dp = sizeDp(context, id);
            WidgetRenderer.Result result = null;
            try {
                if (look == null || (!dir.mkdirs() && !dir.isDirectory())) throw new IOException("sem espaço");
                float[] px = pixels(context, dp);
                result = WidgetRenderer.render(context, look, (int) px[0], (int) px[1], px[2], frameBudget(context), (frame, bitmap) -> {
                    if (frame == 0 && before.optInt("frames") == 0) showFirst(context, id, rev, bitmap);
                    save(bitmap, new File(dir, frame + ".webp"));
                });
            } catch (Exception | OutOfMemoryError e) {
                deleteFrames(context, token);
            }
            synchronized (Widgets.class) {
                JSONObject now = record(context, id);
                // Esvaziado ou configurado de novo enquanto desenhava: este resultado já não vale
                if (now == null || !rev.equals(now.optString("rev"))) {
                    deleteFrames(context, token);
                    return 0;
                }
                String old = now.optString("token");
                try {
                    now.put("failed", result == null).put("drawn", rev).put("w", dp[0]).put("h", dp[1]);
                    now.put("token", result == null ? "" : token).put("frames", result == null ? 0 : result.frames).put("interval", result == null ? 0 : result.interval);
                } catch (JSONException e) {
                    return 0;
                }
                write(context, id, now);
                show(context, id);
                deleteFrames(context, old);
            }
            WidgetPlugin.tellChange();
            return result == null ? 0 : result.frames;
        }
    }

    /** Num widget novo, a imagem parada aparece logo, enquanto o resto da animação é preparado. */
    private static synchronized void showFirst(Context context, int id, String rev, Bitmap bitmap) {
        JSONObject now = record(context, id);
        if (now != null && rev.equals(now.optString("rev"))) AppWidgetManager.getInstance(context).updateAppWidget(id, still(context, bitmap));
    }

    @SuppressWarnings("deprecation")
    private static void save(Bitmap bitmap, File file) throws IOException {
        Bitmap.CompressFormat format = Build.VERSION.SDK_INT >= 30 ? Bitmap.CompressFormat.WEBP_LOSSY : Bitmap.CompressFormat.WEBP;
        try (FileOutputStream out = new FileOutputStream(file)) {
            if (!bitmap.compress(format, 88, out)) throw new IOException("sem espaço");
        }
    }

    static void show(Context context, int id) {
        JSONObject record = record(context, id);
        int frames = record == null ? 0 : record.optInt("frames");
        String token = record == null ? "" : record.optString("token");
        RemoteViews views = null;
        if (frames > 1) {
            views = new RemoteViews(context.getPackageName(), R.layout.dv_widget_flip);
            views.removeAllViews(R.id.dv_widget_flip);
            views.setInt(R.id.dv_widget_flip, "setFlipInterval", record.optInt("interval", 100));
            for (int i = 0; i < frames; i++) {
                RemoteViews frame = new RemoteViews(context.getPackageName(), R.layout.dv_widget_frame);
                frame.setImageViewUri(R.id.dv_widget_frame, WidgetFrames.uri(context, token, i));
                views.addView(R.id.dv_widget_flip, frame);
            }
        } else if (frames == 1) {
            Bitmap still = BitmapFactory.decodeFile(new File(frameDir(context, token), "0.webp").getPath());
            if (still != null) views = still(context, still);
        }
        if (views == null) {
            views = new RemoteViews(context.getPackageName(), R.layout.dv_widget_empty);
            boolean waiting = record != null && !record.optBoolean("failed");
            views.setTextViewText(R.id.dv_widget_text, context.getString(record == null ? R.string.dv_widget_setup : waiting ? R.string.dv_widget_wait : R.string.dv_widget_missing));
            views.setOnClickPendingIntent(android.R.id.background, activity(context, id * 2 + 1, editIntent(context, id)));
        } else {
            JSONObject look = record.optJSONObject("look");
            views.setContentDescription(android.R.id.background, look.optString("name"));
            views.setOnClickPendingIntent(android.R.id.background, activity(context, id * 2, openIntent(context, look)));
        }
        AppWidgetManager.getInstance(context).updateAppWidget(id, views);
    }

    static RemoteViews still(Context context, Bitmap bitmap) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.dv_widget_still);
        views.setImageViewBitmap(R.id.dv_widget_still, bitmap);
        return views;
    }

    /* ---------- Toques ---------- */

    private static PendingIntent activity(Context context, int code, Intent intent) {
        return PendingIntent.getActivity(context, code, intent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static Intent mainIntent(Context context) {
        Intent main = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        return main.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    static Intent editIntent(Context context, int id) {
        return mainIntent(context).putExtra(EXTRA_EDIT, id);
    }

    private static Intent openIntent(Context context, JSONObject look) {
        return mainIntent(context)
            .putExtra(OpenActivity.EXTRA_URI, DreamMediaPlugin.contentUri(look.optString("type"), look.optLong("id")).toString())
            .putExtra(OpenActivity.EXTRA_TYPE, look.optString("mime"));
    }
}
