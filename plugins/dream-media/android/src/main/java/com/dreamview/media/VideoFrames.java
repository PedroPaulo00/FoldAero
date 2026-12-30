package com.dreamview.media;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.SystemClock;
import java.io.IOException;
import java.nio.ByteBuffer;

/**
 * Lê vários quadros de um trecho do vídeo numa passada só. Pedir um a um ao sistema refaz a decodificação desde o
 * quadro-chave a cada pedido, o que leva dezenas de segundos em vídeos com poucos deles.
 */
final class VideoFrames {

    private static final long STALL_MS = 5000;
    private static final int WAIT_US = 5000;

    interface Target {
        void frame(int index, Bitmap bitmap) throws IOException;
    }

    private VideoFrames() {}

    /** Entrega um quadro para cada instante (em ordem crescente). Falso se o vídeo precisar de outro caminho. */
    static boolean read(Context context, Uri uri, long[] timesUs, int side, Target target) throws IOException {
        MediaExtractor source = new MediaExtractor();
        MediaCodec decoder = null;
        try {
            source.setDataSource(context, uri, null);
            MediaFormat format = null;
            for (int i = 0; i < source.getTrackCount() && format == null; i++) {
                String mime = source.getTrackFormat(i).getString(MediaFormat.KEY_MIME);
                if (mime == null || !mime.startsWith("video/")) continue;
                format = source.getTrackFormat(i);
                source.selectTrack(i);
            }
            // O HDR precisa da conversão de tons que só o sistema faz
            if (format == null || hdr(format)) return false;
            int turn = format.containsKey(MediaFormat.KEY_ROTATION) ? format.getInteger(MediaFormat.KEY_ROTATION) : 0;
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            source.seekTo(timesUs[0], MediaExtractor.SEEK_TO_PREVIOUS_SYNC);
            decoder = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME));
            decoder.configure(format, null, null, 0);
            decoder.start();
            return decode(source, decoder, timesUs, side, turn, target);
        } catch (RuntimeException e) {
            return false; // formato ou decodificador que não aceita este caminho
        } finally {
            if (decoder != null) decoder.release();
            source.release();
        }
    }

    private static boolean decode(MediaExtractor source, MediaCodec decoder, long[] timesUs, int side, int turn, Target target) throws IOException {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        long movedAt = SystemClock.elapsedRealtime();
        boolean inputDone = false;
        Bitmap last = null;
        int next = 0;
        while (next < timesUs.length) {
            int i = inputDone ? -1 : decoder.dequeueInputBuffer(WAIT_US);
            if (i >= 0) {
                ByteBuffer buffer = decoder.getInputBuffer(i);
                int size = buffer == null ? -1 : source.readSampleData(buffer, 0);
                inputDone = size < 0;
                decoder.queueInputBuffer(i, 0, Math.max(0, size), inputDone ? 0 : source.getSampleTime(), inputDone ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
                if (!inputDone) source.advance();
            }
            int o = decoder.dequeueOutputBuffer(info, WAIT_US);
            if (o < 0) {
                if (SystemClock.elapsedRealtime() - movedAt > STALL_MS) return false;
                continue;
            }
            movedAt = SystemClock.elapsedRealtime();
            boolean end = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
            if (info.size > 0 && info.presentationTimeUs >= timesUs[next]) {
                try (Image image = decoder.getOutputImage(o)) {
                    if (image == null || image.getPlanes().length != 3 || image.getPlanes()[0].getPixelStride() != 1) return false;
                    last = toBitmap(image, decoder.getOutputFormat(o), side, turn);
                }
                while (next < timesUs.length && info.presentationTimeUs >= timesUs[next]) target.frame(next++, last);
            }
            decoder.releaseOutputBuffer(o, false);
            if (end) break;
        }
        // A imagem pode acabar um pouco antes do som: o último quadro fica até o fim
        if (last != null) while (next < timesUs.length) target.frame(next++, last);
        return next >= timesUs.length;
    }

    private static boolean hdr(MediaFormat format) {
        if (!format.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) return false;
        int transfer = format.getInteger(MediaFormat.KEY_COLOR_TRANSFER);
        return transfer == MediaFormat.COLOR_TRANSFER_ST2084 || transfer == MediaFormat.COLOR_TRANSFER_HLG;
    }

    /** Converte só os pontos necessários para o lado maior ter até {@code side} pixels. */
    private static Bitmap toBitmap(Image image, MediaFormat format, int side, int turn) {
        Rect crop = image.getCropRect();
        double k = Math.min(1, (double) side / Math.max(crop.width(), crop.height()));
        int w = Math.max(1, (int) (crop.width() * k)), h = Math.max(1, (int) (crop.height() * k));
        Image.Plane[] p = image.getPlanes();
        ByteBuffer yb = p[0].getBuffer(), ub = p[1].getBuffer(), vb = p[2].getBuffer();
        int yRow = p[0].getRowStride(), cRow = p[1].getRowStride(), cStep = p[1].getPixelStride();

        boolean wide = format.containsKey(MediaFormat.KEY_COLOR_STANDARD)
            ? format.getInteger(MediaFormat.KEY_COLOR_STANDARD) == MediaFormat.COLOR_STANDARD_BT709
            : Math.min(crop.width(), crop.height()) >= 720;
        boolean full = format.containsKey(MediaFormat.KEY_COLOR_RANGE) && format.getInteger(MediaFormat.KEY_COLOR_RANGE) == MediaFormat.COLOR_RANGE_FULL;
        int black = full ? 0 : 16, gain = full ? 256 : 298;
        int rv = full ? (wide ? 403 : 359) : wide ? 459 : 409, gu = full ? (wide ? 48 : 88) : wide ? 55 : 100;
        int gv = full ? (wide ? 120 : 183) : wide ? 136 : 208, bu = full ? (wide ? 475 : 454) : wide ? 541 : 516;

        // Média de quatro pontos: reduzindo muito, um ponto só deixaria a imagem serrilhada
        int half = Math.max(0, (int) (1 / k / 2));
        int[] xs = new int[w];
        for (int col = 0; col < w; col++) xs[col] = crop.left + (int) (col / k);
        int[] out = new int[w * h];
        for (int row = 0, n = 0; row < h; row++) {
            int sy = crop.top + (int) (row / k);
            int y0 = sy * yRow, y1 = Math.min(crop.bottom - 1, sy + half) * yRow, c0 = sy / 2 * cRow;
            for (int col = 0; col < w; col++, n++) {
                int x = xs[col], x1 = Math.min(crop.right - 1, x + half), c = c0 + x / 2 * cStep;
                int luma = half == 0 ? yb.get(y0 + x) & 0xFF : ((yb.get(y0 + x) & 0xFF) + (yb.get(y0 + x1) & 0xFF) + (yb.get(y1 + x) & 0xFF) + (yb.get(y1 + x1) & 0xFF) + 2) >> 2;
                int y = gain * (luma - black), u = (ub.get(c) & 0xFF) - 128, v = (vb.get(c) & 0xFF) - 128;
                out[n] = 0xFF000000 | clamp(y + rv * v) << 16 | clamp(y - gu * u - gv * v) << 8 | clamp(y + bu * u);
            }
        }
        Bitmap bitmap = Bitmap.createBitmap(out, w, h, Bitmap.Config.ARGB_8888);
        if (turn % 360 == 0) return bitmap;
        Matrix m = new Matrix();
        m.postRotate(turn);
        return Bitmap.createBitmap(bitmap, 0, 0, w, h, m, true);
    }

    private static int clamp(int v) {
        return Math.max(0, Math.min(255, (v + 128) >> 8));
    }
}
