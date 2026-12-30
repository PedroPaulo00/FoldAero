package com.dreamview.media;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaMuxer;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Trecho de vídeo e quadro como foto, sempre em arquivo novo ao lado do original. O trecho é copiado sem
 * recomprimir: não perde qualidade, mas só pode começar num quadro-chave.
 */
final class VideoSaver {

    /** O vídeo é de uma pasta bloqueada e a cópia só caberia fora dela. */
    static final class ProtectedFolder extends IOException {}

    private static final List<String> MP4_VIDEO = Arrays.asList("video/avc", "video/hevc", "video/mp4v-es", "video/3gpp");
    private static final List<String> MP4_AUDIO = Arrays.asList("audio/mp4a-latm", "audio/3gpp", "audio/amr-wb");
    private static final List<String> WEBM_VIDEO = Arrays.asList("video/x-vnd.on2.vp8", "video/x-vnd.on2.vp9");
    private static final List<String> WEBM_AUDIO = Arrays.asList("audio/opus", "audio/vorbis");
    private static final long REORDER_US = 200_000; // alcance da reordenação de quadros B
    private static final int MIN_BUFFER = 1024 * 1024;

    private interface Writer {
        void write(ParcelFileDescriptor out, File file) throws IOException;
    }

    private VideoSaver() {}

    /* ---------- Trecho ---------- */

    /** Faixas que vão para o trecho. Áudio que o formato não aceita impede o corte: a cópia sairia muda. */
    private static final class Plan {
        int video = -1;
        boolean webm;
        final Map<Integer, MediaFormat> tracks = new HashMap<>();
    }

    private static Plan plan(MediaExtractor in) {
        Plan plan = new Plan();
        for (int i = 0; i < in.getTrackCount() && plan.video < 0; i++) {
            String mime = String.valueOf(in.getTrackFormat(i).getString(MediaFormat.KEY_MIME));
            boolean mp4 = MP4_VIDEO.contains(mime) || (Build.VERSION.SDK_INT >= 34 && "video/av01".equals(mime));
            if (!mp4 && !WEBM_VIDEO.contains(mime)) continue;
            plan.video = i;
            plan.webm = !mp4;
        }
        if (plan.video < 0) return null;
        plan.tracks.put(plan.video, in.getTrackFormat(plan.video));
        for (int i = 0; i < in.getTrackCount(); i++) {
            String mime = String.valueOf(in.getTrackFormat(i).getString(MediaFormat.KEY_MIME));
            if (!mime.startsWith("audio/")) continue;
            if (!(plan.webm ? WEBM_AUDIO : MP4_AUDIO).contains(mime)) return null;
            plan.tracks.put(i, in.getTrackFormat(i));
        }
        return plan;
    }

    static boolean canCut(Context context, Uri uri) {
        MediaExtractor in = new MediaExtractor();
        try {
            in.setDataSource(context, uri, null);
            return plan(in) != null;
        } catch (IOException | RuntimeException e) {
            return false;
        } finally {
            in.release();
        }
    }

    /** Instante do quadro-chave mais próximo, em microssegundos; -1 se não der para saber. */
    static long keyFrameNear(Context context, Uri uri, long us) {
        MediaExtractor in = new MediaExtractor();
        try {
            in.setDataSource(context, uri, null);
            Plan plan = plan(in);
            if (plan == null) return -1;
            in.selectTrack(plan.video);
            in.seekTo(us, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
            return in.getSampleTime();
        } catch (IOException | RuntimeException e) {
            return -1;
        } finally {
            in.release();
        }
    }

    static void saveClip(Context context, Uri source, String title, boolean guarded, long startUs, long endUs) throws IOException {
        MediaExtractor in = new MediaExtractor();
        try {
            in.setDataSource(context, source, null);
            Plan plan = plan(in);
            if (plan == null) throw new IOException("formato sem suporte");
            store(context, source, true, base(title) + "_trecho" + (plan.webm ? ".webm" : ".mp4"), plan.webm ? "video/webm" : "video/mp4", guarded, (out, file) -> {
                int format = plan.webm ? MediaMuxer.OutputFormat.MUXER_OUTPUT_WEBM : MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4;
                MediaMuxer muxer = Build.VERSION.SDK_INT >= 26 ? new MediaMuxer(out.getFileDescriptor(), format) : new MediaMuxer(file.getAbsolutePath(), format);
                try {
                    copy(in, plan, muxer, startUs, endUs);
                } finally {
                    muxer.release();
                }
            });
        } catch (RuntimeException e) {
            throw new IOException(e); // MediaMuxer e MediaExtractor acusam arquivo ruim assim
        } finally {
            in.release();
        }
    }

    private static void copy(MediaExtractor in, Plan plan, MediaMuxer muxer, long startUs, long endUs) throws IOException {
        Map<Integer, Integer> target = new HashMap<>();
        int size = MIN_BUFFER;
        for (Map.Entry<Integer, MediaFormat> track : plan.tracks.entrySet()) {
            MediaFormat f = track.getValue();
            if (f.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) size = Math.max(size, f.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE));
            target.put(track.getKey(), muxer.addTrack(f));
        }
        MediaFormat video = plan.tracks.get(plan.video);
        if (video.containsKey("rotation-degrees")) muxer.setOrientationHint(video.getInteger("rotation-degrees"));
        in.selectTrack(plan.video);
        in.seekTo(startUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
        long origin = in.getSampleTime();
        if (origin < 0) throw new IOException("trecho vazio");
        for (int track : plan.tracks.keySet()) in.selectTrack(track);
        in.seekTo(origin, MediaExtractor.SEEK_TO_PREVIOUS_SYNC);

        muxer.start();
        ByteBuffer buffer = ByteBuffer.allocateDirect(size);
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        boolean pastEnd = false;
        int open = plan.tracks.size();
        while (open > 0) {
            int track = in.getSampleTrackIndex();
            if (track < 0) break;
            long time = in.getSampleTime();
            if (time >= endUs) {
                // Quadros B vêm depois do quadro seguinte de que dependem: o primeiro além do fim ainda entra
                boolean last = track != plan.video || pastEnd || time > endUs + REORDER_US;
                if (track == plan.video) pastEnd = true;
                if (last) {
                    in.unselectTrack(track);
                    open--;
                    continue;
                }
            }
            if (time >= origin) {
                if (Build.VERSION.SDK_INT >= 28 && in.getSampleSize() > buffer.capacity()) buffer = ByteBuffer.allocateDirect((int) in.getSampleSize());
                int n = in.readSampleData(buffer, 0);
                if (n < 0) break;
                boolean key = (in.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0;
                info.set(0, n, time - origin, key ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
                muxer.writeSampleData(target.get(track), buffer, info);
            }
            in.advance();
        }
        if (!pastEnd && Build.VERSION.SDK_INT >= 26) {
            // Diz quanto dura o último quadro: em gravação de tela ele pode ficar parado por segundos
            info.set(0, 0, endUs - origin, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
            muxer.writeSampleData(target.get(plan.video), buffer, info);
        }
        muxer.stop();
    }

    /* ---------- Quadro ---------- */

    static void saveFrame(Context context, Uri source, String title, boolean guarded, Bitmap frame, long ms) throws IOException {
        long s = ms / 1000;
        String name = base(title) + String.format(java.util.Locale.US, "_quadro_%dm%02ds.jpg", s / 60, s % 60);
        store(context, source, false, name, "image/jpeg", guarded, (out, file) -> {
            try (OutputStream stream = new ParcelFileDescriptor.AutoCloseOutputStream(out.dup())) {
                if (!frame.compress(Bitmap.CompressFormat.JPEG, 95, stream)) throw new IOException("quadro não gravado");
            }
        });
    }

    /* ---------- Gravação ---------- */

    private static String base(String title) {
        String name = title == null ? "" : title.replaceFirst("\\.[^.]{1,5}$", "").replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_").trim();
        return name.isEmpty() ? "video" : name.length() > 80 ? name.substring(0, 80) : name;
    }

    private static String column(Context context, Uri uri, String name) {
        try (Cursor c = context.getContentResolver().query(uri, new String[] { name }, null, null, null)) {
            return c != null && c.moveToFirst() ? c.getString(0) : null;
        } catch (RuntimeException e) {
            return null;
        }
    }

    private static void store(Context context, Uri source, boolean video, String name, String mime, boolean guarded, Writer writer) throws IOException {
        if (Build.VERSION.SDK_INT < 29) {
            storeLegacy(context, source, video, name, mime, guarded, writer);
            return;
        }
        String folder = column(context, source, MediaStore.MediaColumns.RELATIVE_PATH);
        // Cada coleção do Android só aceita algumas pastas
        boolean fits = folder != null && (folder.startsWith("DCIM/") || folder.startsWith("Pictures/") || (video && folder.startsWith("Movies/")));
        if (!fits && guarded) throw new ProtectedFolder();
        ContentResolver cr = context.getContentResolver();
        ContentValues v = new ContentValues();
        v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        v.put(MediaStore.MediaColumns.RELATIVE_PATH, fits ? folder : (video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES) + "/FoldAero");
        v.put(MediaStore.MediaColumns.DATE_TAKEN, System.currentTimeMillis());
        v.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = cr.insert(video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
        if (uri == null) throw new IOException("MediaStore recusou o arquivo");
        try {
            try (ParcelFileDescriptor out = cr.openFileDescriptor(uri, "rw")) {
                if (out == null) throw new IOException("sem acesso ao arquivo");
                writer.write(out, null);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            cr.update(uri, done, null, null);
        } catch (IOException | RuntimeException e) {
            cr.delete(uri, null, null);
            throw e;
        }
    }

    @SuppressWarnings("deprecation")
    private static void storeLegacy(Context context, Uri source, boolean video, String name, String mime, boolean guarded, Writer writer) throws IOException {
        String path = column(context, source, MediaStore.MediaColumns.DATA);
        File dir = path == null ? null : new File(path).getParentFile();
        if (dir == null || !dir.canWrite()) {
            if (guarded) throw new ProtectedFolder();
            dir = new File(Environment.getExternalStoragePublicDirectory(video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_PICTURES), "FoldAero");
            if (!dir.exists() && !dir.mkdirs()) throw new IOException("sem permissão de escrita");
        }
        int dot = name.lastIndexOf('.');
        File file = new File(dir, name);
        for (int i = 1; file.exists(); i++) file = new File(dir, name.substring(0, dot) + " (" + i + ")" + name.substring(dot));
        try {
            try (ParcelFileDescriptor out = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE)) {
                writer.write(out, file);
            }
        } catch (IOException | RuntimeException e) {
            file.delete();
            throw e;
        }
        MediaScannerConnection.scanFile(context, new String[] { file.getAbsolutePath() }, new String[] { mime }, null);
    }
}
