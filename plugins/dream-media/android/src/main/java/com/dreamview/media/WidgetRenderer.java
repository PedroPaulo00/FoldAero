package com.dreamview.media;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.LinearGradient;
import android.graphics.Matrix;
import android.graphics.Movie;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.PorterDuff;
import android.graphics.PorterDuffXfermode;
import android.graphics.RectF;
import android.graphics.Shader;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import androidx.exifinterface.media.ExifInterface;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.json.JSONObject;

/**
 * Desenha o widget inteiro (fundo, mídia, brilho e cantos) em cada quadro.
 * As contas de encaixe, vidro e brilho são as mesmas da prévia em www/js/widgets.js: mude as duas juntas.
 */
final class WidgetRenderer {

    static final int LOOP_MS = 6000; // trecho do vídeo que se repete
    private static final int MAX_FRAMES = 60;
    private static final int VIDEO_FPS = 10;
    private static final int GIF_FPS = 15;
    private static final int MIN_INTERVAL_MS = 50;
    private static final double MIN_SCALE = 0.5; // abaixo disso a imagem fica borrada: melhor ter menos quadros
    private static final int RADIUS_DP = 16;
    private static final int MAX_SOURCE = 4096;
    private static final int MAX_GIF_BYTES = 40 << 20;

    private static final int MAX_READERS = 3; // cada leitor abre um decodificador do aparelho

    /** Pode ser chamado de várias linhas de execução, cada uma com o seu quadro. */
    interface Sink {
        void frame(int index, Bitmap bitmap) throws IOException;
    }

    interface Media {
        void draw(Canvas canvas, RectF place);
    }

    static final class Result {

        final int frames, interval;

        Result(int frames, int interval) {
            this.frames = frames;
            this.interval = interval;
        }
    }

    private final Context context;
    private final JSONObject look;
    private final int w, h;
    private final float dp;
    private final Uri uri;
    private final boolean fill;
    private final Paint smooth = new Paint(Paint.FILTER_BITMAP_FLAG | Paint.ANTI_ALIAS_FLAG);

    private WidgetRenderer(Context context, JSONObject look, int w, int h, float dp) {
        this.context = context;
        this.look = look;
        this.w = w;
        this.h = h;
        this.dp = dp;
        this.uri = DreamMediaPlugin.contentUri(look.optString("type"), look.optLong("id"));
        this.fill = !"fit".equals(look.optString("fit"));
    }

    /** budget: memória que a tela inicial pode gastar com todos os quadros; 0 desenha só o primeiro. */
    static Result render(Context context, JSONObject look, int w, int h, float dp, long budget, Sink sink) throws IOException {
        WidgetRenderer r = new WidgetRenderer(context, look, w, h, dp);
        String type = look.optString("type");
        if ("video".equals(type)) return r.video(budget, sink);
        if ("gif".equals(type)) {
            Result gif = r.gif(budget, sink);
            if (gif != null) return gif;
        }
        Bitmap photo = r.photo();
        sink.frame(0, r.compose(photo.getWidth(), photo.getHeight(), 1, (g, place) -> g.drawBitmap(photo, null, place, r.smooth)));
        return new Result(1, 0);
    }

    /** { quantidade de quadros, escala do desenho } para a animação caber na memória. */
    private double[] plan(int frames, long budget) {
        double full = 4.0 * w * h;
        double scale = Math.min(1, Math.sqrt(budget / (frames * full)));
        if (scale < MIN_SCALE) {
            scale = MIN_SCALE;
            frames = (int) Math.max(2, Math.min(frames, budget / (full * scale * scale)));
        }
        return new double[] { frames, scale };
    }

    /* ---------- Fontes ---------- */

    private Result video(long budget, Sink sink) throws IOException {
        boolean first = false;
        try (Reader source = new Reader()) {
            String length = source.get.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            long total = length == null ? 0 : Long.parseLong(length);
            long from = Math.max(0, Math.min((long) (look.optDouble("start", 0) * 1000), total - 500));
            long loop = Math.min(LOOP_MS, total - from);
            int wanted = budget == 0 ? 1 : (int) Math.max(1, Math.min(MAX_FRAMES, loop * VIDEO_FPS / 1000));
            double[] plan = plan(wanted, Math.max(1, budget));
            int frames = wanted == 1 ? 1 : (int) plan[0];
            double scale = wanted == 1 ? 1 : plan[1];
            int side = (int) Math.min(MAX_SOURCE, Math.max(w, h) * scale * Math.max(100, look.optInt("zoom", 100)) / 100 * 2);
            if (frames > 1) {
                long[] times = new long[frames];
                for (int i = 0; i < frames; i++) times[i] = (from + loop * i / frames) * 1000;
                boolean read = VideoFrames.read(context, uri, times, side, (i, shot) ->
                    sink.frame(i, compose(shot.getWidth(), shot.getHeight(), scale, (g, place) -> g.drawBitmap(shot, null, place, smooth))));
                if (read) return new Result(frames, (int) Math.max(MIN_INTERVAL_MS, loop / frames));
            }
            first = shots(source, from, loop, frames, 0, 1, side, scale, sink);
            if (first && frames == 1) return new Result(1, 0);
            if (first && allShots(from, loop, frames, side, scale, sink)) return new Result(frames, (int) Math.max(MIN_INTERVAL_MS, loop / frames));
        } catch (RuntimeException e) {
            // Formato que o sistema não lê: tenta como AVI logo abaixo
        }
        if (first) return new Result(1, 0);
        try (AviFile avi = AviFile.open(context, uri)) {
            Bitmap shot = avi == null ? null : avi.frame(Math.max(w, h));
            if (shot == null) throw new IOException("vídeo ilegível");
            sink.frame(0, compose(shot.getWidth(), shot.getHeight(), 1, (g, place) -> g.drawBitmap(shot, null, place, smooth)));
            return new Result(1, 0);
        }
    }

    private final class Reader implements AutoCloseable {

        final MediaMetadataRetriever get = new MediaMetadataRetriever();

        Reader() {
            get.setDataSource(context, uri);
        }

        @Override
        public void close() throws IOException {
            get.release();
        }
    }

    /** Reserva para o que VideoFrames não lê, como HDR: quadro a quadro, em partes ao mesmo tempo para não demorar tanto. */
    private boolean allShots(long from, long loop, int frames, int side, double scale, Sink sink) throws IOException {
        int readers = Math.max(1, Math.min(MAX_READERS, Runtime.getRuntime().availableProcessors() / 2));
        ExecutorService pool = Executors.newFixedThreadPool(readers);
        try {
            List<Future<Boolean>> parts = new ArrayList<>();
            for (int r = 0; r < readers; r++) {
                int start = 1 + (frames - 1) * r / readers, end = 1 + (frames - 1) * (r + 1) / readers;
                parts.add(pool.submit(() -> {
                    try (Reader source = new Reader()) {
                        return shots(source, from, loop, frames, start, end, side, scale, sink);
                    }
                }));
            }
            boolean all = true;
            for (Future<Boolean> part : parts) all &= part.get();
            return all;
        } catch (ExecutionException e) {
            return false;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException(e);
        } finally {
            pool.shutdownNow();
        }
    }

    /** Desenha os quadros de start a end; um que não abra repete o vizinho. Falso se nenhum abriu. */
    private boolean shots(Reader source, long from, long loop, int frames, int start, int end, int side, double scale, Sink sink) throws IOException {
        Bitmap drawn = null;
        int next = start; // primeiro quadro ainda sem imagem
        for (int i = start; i < end; i++) {
            Bitmap shot = shot(source.get, (from + loop * i / frames) * 1000, side);
            if (shot != null) {
                drawn = compose(shot.getWidth(), shot.getHeight(), scale, (g, place) -> g.drawBitmap(shot, null, place, smooth));
                shot.recycle();
            }
            if (drawn != null) while (next <= i) sink.frame(next++, drawn);
        }
        return next >= end;
    }

    /** Quadro já girado, com o lado maior em até {@code side} pixels. */
    private static Bitmap shot(MediaMetadataRetriever source, long us, int side) {
        if (Build.VERSION.SDK_INT < 27) return source.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST);
        return source.getScaledFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST, side, side);
    }

    /** Null quando o GIF tem um quadro só ou não pôde ser lido como animação. */
    @SuppressWarnings("deprecation")
    private Result gif(long budget, Sink sink) throws IOException {
        byte[] bytes = bytes();
        Movie movie = bytes == null ? null : Movie.decodeByteArray(bytes, 0, bytes.length);
        if (movie == null || movie.width() <= 0 || movie.height() <= 0 || movie.duration() <= 0) return null;
        int total = movie.duration();
        int wanted = budget == 0 ? 1 : Math.max(2, Math.min(MAX_FRAMES, Math.round(total * GIF_FPS / 1000f)));
        double[] plan = plan(wanted, Math.max(1, budget));
        int frames = wanted == 1 ? 1 : (int) plan[0];
        for (int i = 0; i < frames; i++) {
            movie.setTime((int) ((long) total * i / frames));
            sink.frame(i, compose(movie.width(), movie.height(), frames == 1 ? 1 : plan[1], (g, place) -> {
                g.save();
                g.translate(place.left, place.top);
                g.scale(place.width() / movie.width(), place.height() / movie.height());
                movie.draw(g, 0, 0, smooth);
                g.restore();
            }));
        }
        return new Result(frames, Math.max(MIN_INTERVAL_MS, total / frames));
    }

    private byte[] bytes() throws IOException {
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("sem acesso ao arquivo");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0;) {
                out.write(buf, 0, n);
                if (out.size() > MAX_GIF_BYTES) return null;
            }
            return out.toByteArray();
        }
    }

    /** A foto em pé e só com o tamanho que o widget precisa. */
    private Bitmap photo() throws IOException {
        if (Build.VERSION.SDK_INT >= 28) {
            return ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.getContentResolver(), uri), (decoder, info, src) -> {
                int mw = info.getSize().getWidth(), mh = info.getSize().getHeight();
                double k = Math.min(1, Math.min(factor(mw, mh), (double) MAX_SOURCE / Math.max(mw, mh)));
                decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                decoder.setTargetSize(Math.max(1, (int) Math.round(mw * k)), Math.max(1, (int) Math.round(mh * k)));
                decoder.setOnPartialImageListener((e) -> true);
            });
        }
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            BitmapFactory.decodeStream(in, null, o);
        }
        if (o.outWidth <= 0) throw new IOException("imagem ilegível");
        int turn;
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            turn = in == null ? 0 : new ExifInterface(in).getRotationDegrees();
        }
        double k = Math.min(factor(turn % 180 == 0 ? o.outWidth : o.outHeight, turn % 180 == 0 ? o.outHeight : o.outWidth), (double) MAX_SOURCE / Math.max(o.outWidth, o.outHeight));
        o.inJustDecodeBounds = false;
        o.inSampleSize = Math.max(1, Integer.highestOneBit((int) Math.max(1, 1 / k)));
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            Bitmap raw = BitmapFactory.decodeStream(in, null, o);
            if (raw == null) throw new IOException("imagem ilegível");
            if (turn == 0) return raw;
            Matrix m = new Matrix();
            m.postRotate(turn);
            return Bitmap.createBitmap(raw, 0, 0, raw.getWidth(), raw.getHeight(), m, true);
        }
    }

    /* ---------- Desenho ---------- */

    private int percent(String key, int fallback, int min, int max) {
        return Math.max(min, Math.min(max, look.optInt(key, fallback)));
    }

    /** Quanto a mídia cresce ou encolhe para o encaixe e o zoom escolhidos. */
    private double factor(double mw, double mh) {
        double base = fill ? Math.max(w / mw, h / mh) : Math.min(w / mw, h / mh);
        return base * percent("zoom", 100, fill ? 100 : 25, 400) / 100;
    }

    private RectF place(double mw, double mh) {
        double k = factor(mw, mh), dw = mw * k, dh = mh * k;
        double cx = w / 2.0 + percent("x", 0, -100, 100) / 100.0 * reach(dw, w);
        double cy = h / 2.0 + percent("y", 0, -100, 100) / 100.0 * reach(dh, h);
        return new RectF((float) (cx - dw / 2), (float) (cy - dh / 2), (float) (cx + dw / 2), (float) (cy + dh / 2));
    }

    /** Preenchendo, a mídia nunca descobre o fundo; ajustando, ela pode ir até metade para fora. */
    private double reach(double size, double box) {
        return fill ? Math.max(0, size - box) / 2 : Math.max(size, box) / 2;
    }

    private static int mix(int color, int other, double k, double alpha) {
        return Color.argb(
            (int) Math.round(255 * alpha),
            (int) Math.round(Color.red(color) + (Color.red(other) - Color.red(color)) * k),
            (int) Math.round(Color.green(color) + (Color.green(other) - Color.green(color)) * k),
            (int) Math.round(Color.blue(color) + (Color.blue(other) - Color.blue(color)) * k)
        );
    }

    private static int white(double alpha) {
        return mix(Color.WHITE, Color.WHITE, 0, alpha);
    }

    private Bitmap compose(double mw, double mh, double scale, Media media) {
        Bitmap out = Bitmap.createBitmap(Math.max(1, (int) Math.round(w * scale)), Math.max(1, (int) Math.round(h * scale)), Bitmap.Config.ARGB_8888);
        Canvas g = new Canvas(out);
        g.scale((float) out.getWidth() / w, (float) out.getHeight() / h);
        String bg = look.optString("bg", "none");
        boolean clear = !"glass".equals(bg) && !"white".equals(bg) && !"black".equals(bg);
        RectF box = new RectF(0, 0, w, h);
        float radius = Math.min(RADIUS_DP * dp, Math.min(w, h) / 4f);
        int color = Color.parseColor(look.optString("color").matches("#[0-9a-fA-F]{6}") ? look.optString("color") : "#5aa9ff");

        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        if ("white".equals(bg)) g.drawColor(Color.WHITE);
        else if ("black".equals(bg)) g.drawColor(Color.BLACK);
        else if (!clear) {
            paint.setShader(new LinearGradient(0, 0, 0, h,
                new int[] { mix(color, Color.WHITE, .55, .62), mix(color, Color.WHITE, .15, .42), mix(color, Color.WHITE, 0, .36), mix(color, Color.WHITE, .3, .5) },
                new float[] { 0, .48f, .5f, 1 }, Shader.TileMode.CLAMP));
            g.drawRect(box, paint);
        }

        RectF place = place(mw, mh);
        media.draw(g, place);

        double gloss = percent("gloss", 0, 0, 100) / 100.0;
        boolean framed = !clear || fill;
        if (gloss > 0) {
            // Sem fundo, o brilho fica só sobre a própria imagem
            RectF on = new RectF(box);
            if (clear && !on.intersect(place)) on.setEmpty();
            if (!on.isEmpty()) gloss(g, on, gloss, clear);
        }
        if ("glass".equals(bg)) {
            edge(g, .5f * dp, radius, mix(color, Color.BLACK, .5, .55));
            edge(g, 1.5f * dp, radius, white(.65));
        } else if (framed && gloss > 0) {
            edge(g, .5f * dp, radius, white(.5 * gloss));
        }
        if (framed) {
            Path outside = new Path();
            outside.addRoundRect(box, radius, radius, Path.Direction.CW);
            outside.setFillType(Path.FillType.INVERSE_WINDING);
            Paint erase = new Paint(Paint.ANTI_ALIAS_FLAG);
            erase.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.CLEAR));
            g.drawPath(outside, erase);
        }
        return out;
    }

    private void gloss(Canvas g, RectF on, double k, boolean onlyMedia) {
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        if (onlyMedia) paint.setXfermode(new PorterDuffXfermode(PorterDuff.Mode.SRC_ATOP));
        float gw = on.width(), gh = on.height();
        g.save();
        g.clipRect(on);
        paint.setShader(new LinearGradient(0, on.top, 0, on.top + .5f * gh, white(.7 * k), white(.14 * k), Shader.TileMode.CLAMP));
        g.drawOval(new RectF(on.left - .2f * gw, on.top - .6f * gh, on.right + .2f * gw, on.top + .5f * gh), paint);
        paint.setShader(new LinearGradient(0, on.top + .62f * gh, 0, on.bottom, white(0), white(.24 * k), Shader.TileMode.CLAMP));
        g.drawRect(on.left, on.top + .62f * gh, on.right, on.bottom, paint);
        g.restore();
    }

    private void edge(Canvas g, float inset, float radius, int color) {
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(dp);
        paint.setColor(color);
        float r = Math.max(0, radius - inset);
        g.drawRoundRect(new RectF(inset, inset, w - inset, h - inset), r, r, paint);
    }
}
