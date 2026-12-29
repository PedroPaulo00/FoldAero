package com.dreamview.media;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Parcel;
import android.os.SystemClock;
import android.view.Surface;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.decoder.DecoderInputBuffer;
import androidx.media3.exoplayer.BaseRenderer;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.ExoPlaybackException;
import androidx.media3.exoplayer.FormatHolder;
import androidx.media3.exoplayer.RendererCapabilities;
import androidx.media3.exoplayer.source.MediaSource;
import androidx.media3.exoplayer.video.VideoRendererEventListener;
import java.nio.ByteBuffer;

/**
 * Desenha Motion JPEG, comum em .avi de câmeras antigas e sem decodificador na maioria dos aparelhos. Todo
 * quadro é uma imagem completa, então os atrasados são descartados sem prejudicar os seguintes.
 */
@OptIn(markerClass = UnstableApi.class)
final class MjpegRenderer extends BaseRenderer {

    private static final long LATE_US = 40_000;
    private static final long MAX_FREEZE_MS = 200; // aparelho lento ainda mostra a imagem andando

    private final VideoRendererEventListener.EventDispatcher events;
    private final DecoderInputBuffer buffer = new DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL);
    private final Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final Rect area = new Rect();
    private DecoderCounters counters = new DecoderCounters();
    private Surface output, canvasSurface;
    private Bitmap shown, spare;
    private byte[] data = new byte[0];
    private boolean pending, ended, needsFrame, announced;
    private int width, height;
    private long drawnAt;

    MjpegRenderer(Handler handler, VideoRendererEventListener listener) {
        super(C.TRACK_TYPE_VIDEO);
        events = new VideoRendererEventListener.EventDispatcher(handler, listener);
    }

    @Override
    public String getName() {
        return "MjpegRenderer";
    }

    @Override
    public int supportsFormat(Format format) {
        return RendererCapabilities.create(MimeTypes.VIDEO_MJPEG.equals(format.sampleMimeType) ? C.FORMAT_HANDLED : C.FORMAT_UNSUPPORTED_TYPE);
    }

    @Override
    public void handleMessage(int type, Object message) throws ExoPlaybackException {
        if (type == MSG_SET_VIDEO_OUTPUT) {
            releaseCanvas();
            output = message instanceof Surface ? (Surface) message : null;
            announced = false;
            if (getState() != STATE_DISABLED) draw();
        } else if (type == MSG_SET_VIDEO_OUTPUT_RESOLUTION) {
            if (getState() != STATE_DISABLED) draw(); // girou a tela: repinta mesmo em pausa
        } else {
            super.handleMessage(type, message);
        }
    }

    @Override
    protected void onEnabled(boolean joining, boolean mayRenderStartOfStream) {
        counters = new DecoderCounters();
        events.enabled(counters);
    }

    @Override
    protected void onStreamChanged(Format[] formats, long startUs, long offsetUs, MediaSource.MediaPeriodId id) {
        announced = false;
    }

    @Override
    protected void onPositionReset(long positionUs, boolean joining, boolean sampleStreamIsResetToKeyFrame) {
        buffer.clear();
        pending = false;
        ended = false;
        needsFrame = true;
    }

    @Override
    protected void onDisabled() {
        // Solta a superfície para o próximo vídeo, que pode usar o decodificador do aparelho
        releaseCanvas();
        pending = false;
        width = height = 0;
        shown = spare = null;
        events.disabled(counters);
    }

    @Override
    public void render(long positionUs, long elapsedRealtimeUs) throws ExoPlaybackException {
        while (!ended && (pending || readFrame())) {
            long early = buffer.timeUs - positionUs;
            if (early < -LATE_US && (needsFrame || output == null || SystemClock.elapsedRealtime() - drawnAt < MAX_FREEZE_MS)) {
                pending = false;
                continue;
            }
            if (!needsFrame && (getState() != STATE_STARTED || early > 0)) return;
            pending = false;
            if (decode()) {
                draw();
                needsFrame = false;
                return;
            }
        }
    }

    private boolean readFrame() {
        while (true) {
            FormatHolder holder = getFormatHolder();
            buffer.clear();
            int result = readSource(holder, buffer, 0);
            if (result == C.RESULT_FORMAT_READ) {
                if (holder.format != null) events.inputFormatChanged(holder.format, null);
                continue;
            }
            if (result != C.RESULT_BUFFER_READ) return false;
            if (buffer.isEndOfStream()) {
                ended = true;
                return false;
            }
            buffer.flip();
            if (buffer.data == null || !buffer.data.hasRemaining()) continue; // quadro vazio repete o anterior
            pending = true;
            return true;
        }
    }

    /** Um quadro estragado é pulado; o vídeo continua no seguinte. */
    private boolean decode() {
        ByteBuffer source = buffer.data;
        int size = source.remaining();
        if (data.length < size) data = new byte[size * 5 / 4];
        source.get(data, 0, size);
        byte[] jpeg = Mjpeg.complete(data, size);
        if (jpeg != data) size = jpeg.length;
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inMutable = true;
        options.inBitmap = spare;
        Bitmap bitmap;
        try {
            bitmap = BitmapFactory.decodeByteArray(jpeg, 0, size, options);
        } catch (IllegalArgumentException e) {
            options.inBitmap = null; // mudou de tamanho no meio do vídeo
            bitmap = BitmapFactory.decodeByteArray(jpeg, 0, size, options);
        }
        if (bitmap == null) return false;
        spare = shown;
        shown = bitmap;
        if (bitmap.getWidth() != width || bitmap.getHeight() != height) {
            width = bitmap.getWidth();
            height = bitmap.getHeight();
            events.videoSizeChanged(new VideoSize(width, height));
        }
        return true;
    }

    private void draw() {
        if (output == null || shown == null) return;
        try {
            if (canvasSurface == null) canvasSurface = copyOf(output);
            Canvas canvas = canvasSurface.lockHardwareCanvas();
            try {
                area.set(0, 0, canvas.getWidth(), canvas.getHeight());
                canvas.drawBitmap(shown, null, area, paint);
            } finally {
                canvasSurface.unlockCanvasAndPost(canvas);
            }
        } catch (IllegalArgumentException | IllegalStateException | Surface.OutOfResourcesException e) {
            releaseCanvas(); // a superfície sumiu no meio do caminho; outra chega em seguida
            return;
        }
        drawnAt = SystemClock.elapsedRealtime();
        counters.renderedOutputBufferCount++;
        if (!announced) {
            announced = true;
            events.renderedFirstFrame(output);
        }
    }

    /** Desenhar prende a superfície até o objeto ser liberado; com uma cópia dá para soltar sem afetar a tela. */
    private static Surface copyOf(Surface surface) {
        Parcel parcel = Parcel.obtain();
        try {
            surface.writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            return Surface.CREATOR.createFromParcel(parcel);
        } finally {
            parcel.recycle();
        }
    }

    private void releaseCanvas() {
        if (canvasSurface != null) canvasSurface.release();
        canvasSurface = null;
    }

    @Override
    public boolean isReady() {
        return (pending || isSourceReady()) && (!needsFrame || output == null);
    }

    @Override
    public boolean isEnded() {
        return ended;
    }
}
