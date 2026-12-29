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
import java.io.ByteArrayOutputStream;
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
    private static final int IDX1 = fourCc("idx1"), JUNK = fourCc("JUNK");
    private static final int HAS_INDEX = 0x10, KEY_FRAME = 0x10;
    private static final int MAX_INDEXED = 1_000_000;
    private static final int MAX_STREAMS = 100;
    private static final int PEEK = 64; // o começo do quadro basta para saber se é completo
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

    /* ---------- Índice ---------- */

    /** Arquivo sem índice remontado: cabeçalho corrigido, os quadros como estão no disco e um índice novo no fim. */
    static final class Repaired {
        final byte[] head, tail;
        final long bodyEnd; // os quadros vão de head.length até aqui, na mesma posição do original

        Repaired(byte[] head, long bodyEnd, byte[] tail) {
            this.head = head;
            this.bodyEnd = bodyEnd;
            this.tail = tail;
        }
    }

    /**
     * Gravação interrompida fica sem índice, e sem ele o Media3 erra o tempo do som e trava a imagem.
     * Nulo se o arquivo já tiver índice ou não der para recuperar. Percorre o vídeo todo: fora da tela principal.
     */
    Repaired repair() throws IOException {
        if (moviStart < 0 || moviStart > MAX_HEADER || hasIndex()) return null;
        int[] chunks = new int[MAX_STREAMS];
        long[] bytes = new long[MAX_STREAMS];
        ByteArrayOutputStream index = new ByteArrayOutputStream();
        ByteBuffer entry = ByteBuffer.allocate(16).order(ByteOrder.LITTLE_ENDIAN);
        long at = moviStart, end = moviStart;
        int count = 0;
        while (at + 8 <= moviEnd && count < MAX_INDEXED) {
            ByteBuffer h = read(at, (int) Math.min(8 + PEEK, moviEnd - at));
            int id = h.getInt(0);
            long len = h.getInt(4) & 0xFFFFFFFFL, next = at + 8 + len + (len & 1);
            if (id == LIST && h.limit() >= 12 && h.getInt(8) == REC) {
                at += 12;
                continue;
            }
            int number = streamOf(id);
            if (at + 8 + len > moviEnd || (number < 0 && id != LIST && id != JUNK && (id & 0xFFFF) != ('i' | 'x' << 8))) break; // corte ou lixo
            if (number >= 0) {
                boolean key = number != stream || chunks[number] == 0 || isKeyFrame(h, (int) Math.min(len, h.limit() - 8));
                entry.clear();
                entry.putInt(id).putInt(key ? KEY_FRAME : 0).putInt((int) (at - moviStart + 4)).putInt((int) len);
                index.write(entry.array(), 0, 16);
                chunks[number]++;
                bytes[number] += len;
                count++;
            }
            end = Math.min(next, moviEnd);
            at = next;
        }
        if (chunks[stream] == 0) return null;
        ByteBuffer head = read(0, (int) moviStart);
        fixHeader(head, 12, (int) moviStart - 12, new int[1], chunks, bytes);
        int pad = (int) ((end - moviStart) & 1);
        ByteBuffer tail = ByteBuffer.allocate(pad + 8 + index.size()).order(ByteOrder.LITTLE_ENDIAN);
        tail.position(pad);
        tail.putInt(IDX1).putInt(index.size()).put(index.toByteArray());
        head.putInt(4, (int) (end + tail.capacity() - 8));
        head.putInt((int) moviStart - 8, (int) (end - moviStart + 4));
        return new Repaired(head.array(), end, tail.array());
    }

    private boolean hasIndex() throws IOException {
        long size = in.size();
        int seen = 0;
        for (long at = moviEnd + (moviEnd & 1); at + 8 <= size && seen++ < MAX_STREAMS; ) {
            ByteBuffer h = read(at, 8);
            if (h.getInt(0) == IDX1) return h.getInt(4) != 0;
            long len = h.getInt(4) & 0xFFFFFFFFL;
            at += 8 + len + (len & 1);
        }
        return false;
    }

    /** Número da faixa de um bloco "00dc", "01wb"...; -1 se não for um. */
    private static int streamOf(int id) {
        int tens = (id & 0xFF) - '0', units = (id >> 8 & 0xFF) - '0';
        char a = (char) (id >> 16 & 0xFF), b = (char) (id >>> 24);
        boolean media = (a == 'd' && (b == 'c' || b == 'b')) || (a == 'w' && b == 'b');
        return media && tens >= 0 && tens <= 9 && units >= 0 && units <= 9 ? tens * 10 + units : -1;
    }

    /** {@code h} traz o cabeçalho do bloco (8 bytes) e o começo do quadro. */
    private boolean isKeyFrame(ByteBuffer h, int len) {
        String mime = mime();
        if ("video/mjpeg".equals(mime)) return true;
        if (mime == null) return false;
        boolean avc = MediaFormat.MIMETYPE_VIDEO_AVC.equals(mime);
        for (int i = 8; i + 4 < 8 + len; i++) {
            if (h.get(i) != 0 || h.get(i + 1) != 0 || h.get(i + 2) != 1) continue;
            int code = h.get(i + 3) & 0xFF;
            if (avc) {
                int nal = code & 0x1F;
                if (nal == 5 || nal == 7) return true;
                if (nal == 1) return false;
            } else if (code == 0xB6) {
                return (h.get(i + 4) & 0xC0) == 0;
            } else if (code == 0xB0 || code == 0xB3 || code >= 0x20 && code <= 0x2F) {
                return true; // cabeçalho da sequência só vem antes de um quadro completo
            }
        }
        return false;
    }

    /** As contagens ficam zeradas ou erradas quando a gravação não terminou. */
    private void fixHeader(ByteBuffer b, int at, int end, int[] index, int[] chunks, long[] bytes) {
        while (at + 8 <= end) {
            int id = b.getInt(at), len = b.getInt(at + 4), body = at + 8;
            if (len < 0 || len > end - body) return;
            if (id == LIST && len >= 4 && (b.getInt(body) == HDRL || b.getInt(body) == STRL)) {
                fixHeader(b, body + 4, body + len, index, chunks, bytes);
                if (b.getInt(body) == STRL) index[0]++;
            } else if (id == AVIH && len >= 20) {
                b.putInt(body + 12, b.getInt(body + 12) | HAS_INDEX);
                b.putInt(body + 16, chunks[stream]);
            } else if (id == STRH && len >= 48 && index[0] < MAX_STREAMS) {
                int sample = b.getInt(body + 44);
                b.putInt(body + 32, index[0] != stream && sample > 0 ? (int) (bytes[index[0]] / sample) : chunks[index[0]]);
            }
            at = body + len + (len & 1);
        }
    }

    int readBody(long at, byte[] target, int offset, int length) throws IOException {
        return in.read(ByteBuffer.wrap(target, offset, length), at);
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
