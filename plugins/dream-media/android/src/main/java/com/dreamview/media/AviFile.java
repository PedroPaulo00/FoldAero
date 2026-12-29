package com.dreamview.media;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Rect;
import android.media.Image;
import android.media.MediaCodec;
import android.media.MediaCodecInfo;
import android.media.MediaFormat;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import java.io.Closeable;
import java.io.EOFException;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.channels.FileChannel;
import java.util.Arrays;
import java.util.Locale;

/**
 * Lê de um .avi o que o Android não informa: duração, tamanho da imagem e um quadro para a miniatura.
 * A reprodução fica com o Media3 ({@link PlayerActivity}).
 */
final class AviFile implements Closeable {

    private static final int RIFF = fourCc("RIFF"), AVI = fourCc("AVI "), LIST = fourCc("LIST"), HDRL = fourCc("hdrl");
    private static final int MOVI = fourCc("movi"), REC = fourCc("rec "), AVIH = fourCc("avih"), STRL = fourCc("strl");
    private static final int STRH = fourCc("strh"), STRF = fourCc("strf"), VIDS = fourCc("vids");
    private static final int MAX_HEADER = 4 << 20;
    private static final int MAX_FRAME = 32 << 20;
    private static final int MAX_CHUNKS = 5000; // arquivo estragado não prende a miniatura
    private static final int MAX_SIDE = 8192;
    private static final double THUMB_AT_S = 1; // o começo costuma ser preto
    private static final int MAX_THUMB_FRAMES = 60;
    private static final long DECODE_TIMEOUT_MS = 4000;

    private final ParcelFileDescriptor pfd;
    private final FileChannel in;
    private long moviStart = -1, moviEnd;
    private int stream = -1, codec;
    private double fps;

    int width, height;
    long durationMs;

    static boolean isAvi(String name) {
        return name != null && name.toLowerCase(Locale.ROOT).endsWith(".avi");
    }

    /** Nulo se o arquivo não for um AVI legível. */
    static AviFile open(Context context, Uri uri) {
        AviFile f = null;
        try {
            f = new AviFile(context.getContentResolver().openFileDescriptor(uri, "r"));
            if (f.readHeaders()) return f;
        } catch (Exception ignored) {
            // sem acesso, cabeçalho estragado ou origem que não permite pular pelo arquivo
        }
        if (f != null) f.close();
        return null;
    }

    private AviFile(ParcelFileDescriptor pfd) throws IOException {
        if (pfd == null) throw new IOException("sem acesso ao arquivo");
        this.pfd = pfd;
        in = new FileInputStream(pfd.getFileDescriptor()).getChannel();
    }

    @Override
    public void close() {
        try {
            in.close();
            pfd.close();
        } catch (IOException ignored) {
            // só leitura
        }
    }

    /* ---------- Cabeçalho ---------- */

    private static int fourCc(String s) {
        return s.charAt(0) | s.charAt(1) << 8 | s.charAt(2) << 16 | s.charAt(3) << 24;
    }

    private ByteBuffer read(long at, int size) throws IOException {
        ByteBuffer b = ByteBuffer.allocate(size).order(ByteOrder.LITTLE_ENDIAN);
        while (b.hasRemaining()) if (in.read(b, at + b.position()) < 0) throw new EOFException();
        b.flip();
        return b;
    }

    private boolean readHeaders() throws IOException {
        long size = in.size();
        ByteBuffer top = read(0, 12);
        if (top.getInt(0) != RIFF || top.getInt(8) != AVI) return false;
        for (long at = 12; at + 12 <= size && moviStart < 0; ) {
            ByteBuffer h = read(at, 12);
            long len = h.getInt(4) & 0xFFFFFFFFL;
            if (h.getInt(0) == LIST && h.getInt(8) == HDRL && len >= 4 && len <= MAX_HEADER) {
                readStreams(read(at + 12, (int) Math.min(len - 4, size - at - 12)));
            } else if (h.getInt(0) == LIST && h.getInt(8) == MOVI) {
                moviStart = at + 12;
                // Gravação interrompida deixa o tamanho zerado: vale até o fim do arquivo
                moviEnd = len <= 4 ? size : Math.min(size, at + 8 + len);
            }
            at += 8 + len + (len & 1);
        }
        return stream >= 0 && width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE;
    }

    private void readStreams(ByteBuffer b) {
        int index = 0;
        long usPerFrame = 0, totalFrames = 0;
        for (int at = 0; at + 8 <= b.limit(); ) {
            int id = b.getInt(at), len = b.getInt(at + 4), body = at + 8;
            if (len < 0 || len > b.limit() - body) break;
            if (id == AVIH && len >= 20) {
                usPerFrame = b.getInt(body) & 0xFFFFFFFFL;
                totalFrames = b.getInt(body + 16) & 0xFFFFFFFFL;
            } else if (id == LIST && len >= 4 && b.getInt(body) == STRL) {
                if (stream < 0 && readVideoStream(b, body + 4, body + len)) stream = index;
                index++;
            }
            at = body + len + (len & 1);
        }
        if (fps <= 0 && usPerFrame > 0) fps = 1e6 / usPerFrame;
        if (durationMs <= 0) durationMs = totalFrames * usPerFrame / 1000;
    }

    private boolean readVideoStream(ByteBuffer b, int at, int end) {
        boolean video = false;
        while (at + 8 <= end) {
            int id = b.getInt(at), len = b.getInt(at + 4), body = at + 8;
            if (len < 0 || len > end - body) break;
            if (id == STRH && len >= 36 && b.getInt(body) == VIDS) {
                video = true;
                long scale = b.getInt(body + 20) & 0xFFFFFFFFL, rate = b.getInt(body + 24) & 0xFFFFFFFFL, frames = b.getInt(body + 32) & 0xFFFFFFFFL;
                if (scale > 0 && rate > 0) {
                    fps = (double) rate / scale;
                    durationMs = Math.round(frames * 1000.0 / fps);
                }
            } else if (id == STRF && video && len >= 20) {
                width = b.getInt(body + 4);
                height = Math.abs(b.getInt(body + 8)); // negativa: linhas de cima para baixo
                codec = b.getInt(body + 16);
            }
            at = body + len + (len & 1);
        }
        return video;
    }

    /* ---------- Miniatura ---------- */

    private String mime() {
        String cc = new String(new char[] { (char) (codec & 0xFF), (char) (codec >> 8 & 0xFF), (char) (codec >> 16 & 0xFF), (char) (codec >>> 24) });
        switch (cc.toUpperCase(Locale.ROOT)) {
            case "MJPG":
                return "video/mjpeg";
            case "XVID": case "DIVX": case "DX50": case "FMP4": case "MP4V": case "3IVD": case "3IVX":
                return MediaFormat.MIMETYPE_VIDEO_MPEG4;
            case "H264": case "AVC1": case "X264":
                return MediaFormat.MIMETYPE_VIDEO_AVC;
            default:
                return null;
        }
    }

    /** Um quadro perto do primeiro segundo, com o lado maior em até {@code size}; nulo se não der para decodificar. */
    Bitmap frame(int size) {
        String mime = mime();
        if (mime == null || moviStart < 0) return null;
        int target = (int) Math.max(0, Math.min(MAX_THUMB_FRAMES - 1, Math.min(THUMB_AT_S * fps, durationMs / 1000.0 * fps / 3)));
        try {
            Bitmap full = "video/mjpeg".equals(mime) ? jpegFrame(target) : codecFrame(mime, target);
            if (full == null) return null;
            double k = Math.min(1, (double) size / Math.max(full.getWidth(), full.getHeight()));
            if (k == 1) return full;
            Bitmap small = Bitmap.createScaledBitmap(full, Math.max(1, (int) (full.getWidth() * k)), Math.max(1, (int) (full.getHeight() * k)), true);
            if (small != full) full.recycle();
            return small;
        } catch (Exception e) {
            return null;
        }
    }

    /** Percorre os quadros na ordem do arquivo. */
    private final class Frames {
        private long at = moviStart;
        private int chunks;

        byte[] next() throws IOException {
            while (at + 8 <= moviEnd && chunks++ < MAX_CHUNKS) {
                ByteBuffer h = read(at, 8);
                int id = h.getInt(0);
                long len = h.getInt(4) & 0xFFFFFFFFL, body = at + 8;
                if (id == LIST) {
                    // "rec " agrupa imagem e som: entra nele em vez de pular
                    at = body + 4 <= moviEnd && read(body, 4).getInt(0) == REC ? body + 4 : body + len + (len & 1);
                    continue;
                }
                at = body + len + (len & 1);
                int number = ((id & 0xFF) - '0') * 10 + ((id >> 8 & 0xFF) - '0');
                char kind = (char) (id >> 16 & 0xFF), detail = (char) (id >>> 24);
                if (number != stream || kind != 'd' || (detail != 'c' && detail != 'b')) continue;
                if (len == 0) continue; // quadro repetido
                if (len > MAX_FRAME || body + len > moviEnd) return null;
                return read(body, (int) len).array();
            }
            return null;
        }
    }

    private Bitmap jpegFrame(int target) throws IOException {
        Frames frames = new Frames();
        byte[] last = null;
        for (int i = 0; i <= target; i++) {
            byte[] f = frames.next();
            if (f == null) break;
            last = f;
        }
        if (last == null) return null;
        byte[] jpeg = Mjpeg.complete(last, last.length);
        return BitmapFactory.decodeByteArray(jpeg, 0, jpeg.length);
    }

    // Um decodificador por vez: a grade pede várias miniaturas juntas e o aparelho tem poucos
    private Bitmap codecFrame(String mime, int target) throws IOException {
        synchronized (AviFile.class) {
            Frames frames = new Frames();
            byte[] first = frames.next();
            if (first == null) return null;
            MediaFormat format = MediaFormat.createVideoFormat(mime, width, height);
            format.setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatYUV420Flexible);
            format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, Math.max(1 << 20, width * height * 3 / 2));
            byte[] config = MediaFormat.MIMETYPE_VIDEO_MPEG4.equals(mime) ? mpeg4Config(first) : null;
            if (config != null) format.setByteBuffer("csd-0", ByteBuffer.wrap(config));
            MediaCodec decoder = MediaCodec.createDecoderByType(mime);
            try {
                decoder.configure(format, null, null, 0);
                decoder.start();
                return decode(decoder, frames, first, target);
            } finally {
                decoder.release();
            }
        }
    }

    private Bitmap decode(MediaCodec decoder, Frames frames, byte[] first, int target) throws IOException {
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        long deadline = SystemClock.elapsedRealtime() + DECODE_TIMEOUT_MS;
        byte[] next = first;
        Bitmap best = null;
        int sent = 0;
        boolean inputDone = false;
        while (SystemClock.elapsedRealtime() < deadline) {
            int i = inputDone ? -1 : decoder.dequeueInputBuffer(5000);
            if (i >= 0) {
                ByteBuffer buffer = decoder.getInputBuffer(i);
                if (next == null || sent > target || buffer == null || buffer.capacity() < next.length) {
                    decoder.queueInputBuffer(i, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                    inputDone = true;
                } else {
                    buffer.clear();
                    buffer.put(next);
                    decoder.queueInputBuffer(i, 0, next.length, (long) (sent++ * 1e6 / Math.max(1, fps)), 0);
                    next = frames.next();
                }
            }
            int o = decoder.dequeueOutputBuffer(info, 5000);
            if (o < 0) continue;
            boolean end = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
            // Só converte o primeiro, como garantia, e o pedido
            if (info.size > 0 && (best == null || info.presentationTimeUs >= (long) (target * 1e6 / Math.max(1, fps)))) {
                Image image = decoder.getOutputImage(o);
                if (image != null) {
                    best = toBitmap(image);
                    image.close();
                }
            }
            decoder.releaseOutputBuffer(o, false);
            if (end) break;
        }
        return best;
    }

    /** O cabeçalho do MPEG-4 vem no começo do primeiro quadro, antes da imagem (código 0x1B6). */
    private static byte[] mpeg4Config(byte[] f) {
        for (int i = 0; i + 3 < f.length; i++) {
            if (f[i] == 0 && f[i + 1] == 0 && f[i + 2] == 1 && (f[i + 3] & 0xFF) == 0xB6) return i > 0 ? Arrays.copyOf(f, i) : null;
        }
        return null;
    }

    private static Bitmap toBitmap(Image image) {
        Rect crop = image.getCropRect();
        int w = crop.width(), h = crop.height();
        Image.Plane[] p = image.getPlanes();
        ByteBuffer yb = p[0].getBuffer(), ub = p[1].getBuffer(), vb = p[2].getBuffer();
        int yRow = p[0].getRowStride(), yStep = p[0].getPixelStride(), cRow = p[1].getRowStride(), cStep = p[1].getPixelStride();
        int[] out = new int[w * h];
        for (int row = 0, n = 0; row < h; row++) {
            int y0 = (crop.top + row) * yRow, c0 = (crop.top + row) / 2 * cRow;
            for (int col = 0; col < w; col++, n++) {
                int x = crop.left + col, c = c0 + x / 2 * cStep;
                int y = 298 * ((yb.get(y0 + x * yStep) & 0xFF) - 16), u = (ub.get(c) & 0xFF) - 128, v = (vb.get(c) & 0xFF) - 128;
                out[n] = 0xFF000000 | clamp(y + 409 * v) << 16 | clamp(y - 100 * u - 208 * v) << 8 | clamp(y + 516 * u);
            }
        }
        return Bitmap.createBitmap(out, w, h, Bitmap.Config.ARGB_8888);
    }

    private static int clamp(int v) {
        return Math.max(0, Math.min(255, (v + 128) >> 8));
    }
}
