package com.dreamview.media;

import android.content.Context;
import android.graphics.Matrix;
import android.graphics.drawable.Drawable;
import android.util.AttributeSet;
import android.view.GestureDetector;
import android.view.MotionEvent;
import android.view.ScaleGestureDetector;
import androidx.appcompat.widget.AppCompatImageView;

/** Foto enquadrada na tela: pinça amplia, arrastar move e toque duplo alterna o zoom. */
public class ZoomImageView extends AppCompatImageView {

    private static final float MAX_ZOOM = 6f;
    private static final float TAP_ZOOM = 2.5f;

    private final Matrix matrix = new Matrix();
    private final ScaleGestureDetector pinch;
    private final GestureDetector taps;
    private float zoom = 1f, panX = 0f, panY = 0f; // deslocamento a partir do centro

    public ZoomImageView(Context context, AttributeSet attrs) {
        super(context, attrs);
        setScaleType(ScaleType.MATRIX);
        pinch = new ScaleGestureDetector(context, new ScaleGestureDetector.SimpleOnScaleGestureListener() {
            @Override
            public boolean onScale(ScaleGestureDetector d) {
                zoomAt(zoom * d.getScaleFactor(), d.getFocusX(), d.getFocusY());
                return true;
            }
        });
        taps = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override
            public boolean onDown(MotionEvent e) {
                return true;
            }

            @Override
            public boolean onScroll(MotionEvent from, MotionEvent to, float dx, float dy) {
                panX -= dx;
                panY -= dy;
                apply();
                return true;
            }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                zoomAt(zoom > 1.05f ? 1f : TAP_ZOOM, e.getX(), e.getY());
                return true;
            }

            @Override
            public boolean onSingleTapConfirmed(MotionEvent e) {
                return performClick();
            }
        });
    }

    private void zoomAt(float target, float x, float y) {
        float next = Math.max(1f, Math.min(MAX_ZOOM, target)), k = next / zoom;
        float fx = x - getWidth() / 2f, fy = y - getHeight() / 2f;
        panX = fx - (fx - panX) * k;
        panY = fy - (fy - panY) * k;
        zoom = next;
        apply();
    }

    private void apply() {
        Drawable d = getDrawable();
        if (d == null || d.getIntrinsicWidth() <= 0 || getWidth() == 0) return;
        float w = d.getIntrinsicWidth(), h = d.getIntrinsicHeight();
        float scale = Math.min(getWidth() / w, getHeight() / h) * zoom;
        float maxX = Math.max(0, (w * scale - getWidth()) / 2), maxY = Math.max(0, (h * scale - getHeight()) / 2);
        panX = Math.max(-maxX, Math.min(maxX, panX));
        panY = Math.max(-maxY, Math.min(maxY, panY));
        matrix.setScale(scale, scale);
        matrix.postTranslate((getWidth() - w * scale) / 2 + panX, (getHeight() - h * scale) / 2 + panY);
        setImageMatrix(matrix);
    }

    @Override
    public void setImageDrawable(Drawable drawable) {
        super.setImageDrawable(drawable);
        if (matrix != null) apply(); // o construtor da classe mãe também passa por aqui
    }

    @Override
    protected void onSizeChanged(int w, int h, int oldW, int oldH) {
        super.onSizeChanged(w, h, oldW, oldH);
        apply();
    }

    @Override
    public boolean onTouchEvent(MotionEvent e) {
        pinch.onTouchEvent(e);
        if (!pinch.isInProgress()) taps.onTouchEvent(e);
        return true;
    }

    @Override
    public boolean performClick() {
        return super.performClick();
    }
}
