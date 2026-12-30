package com.dreamview.media;

import android.content.pm.ActivityInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import java.io.IOException;

/**
 * Foto Ultra HDR com o brilho estendido da tela. A WebView não garante esse efeito: aqui a imagem é desenhada pelo
 * próprio Android, que aplica o mapa de brilho gravado na foto. Só a partir do Android 14.
 */
@RequiresApi(34)
public class HdrPhotoActivity extends AppCompatActivity {

    private static final int MAX_SIDE = 4096;

    private WindowInsetsControllerCompat systemBars;
    private boolean guarded;

    @Override
    protected void onCreate(Bundle state) {
        setTheme(PlayerActivity.themeOf(getIntent()));
        super.onCreate(state);
        Uri uri = getIntent().getData();
        guarded = getIntent().getBooleanExtra(PlayerActivity.EXTRA_GUARDED, false);
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.BLACK));
        // Só a Pasta oculta abre arquivos internos do app: sem capturas nem miniatura nos apps recentes
        if (uri != null && "file".equals(uri.getScheme())) getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        if (LockStore.get(this).configured()) setRecentsScreenshotEnabled(false);

        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        WindowManager.LayoutParams attrs = getWindow().getAttributes();
        attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        getWindow().setAttributes(attrs);
        systemBars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        systemBars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);

        setContentView(R.layout.dv_hdr);
        View top = findViewById(R.id.dv_top);
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.dv_root), (v, insets) -> {
            Insets safe = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            top.setPadding(safe.left, safe.top, safe.right, 0);
            return WindowInsetsCompat.CONSUMED;
        });
        ((TextView) findViewById(R.id.dv_title)).setText(getIntent().getStringExtra(PlayerActivity.EXTRA_TITLE));
        findViewById(R.id.dv_back).setOnClickListener((v) -> finish());
        findViewById(R.id.dv_photo).setOnClickListener((v) -> showBars(top.getVisibility() != View.VISIBLE));
        showBars(false);
        if (uri == null) finish();
        else new Thread(() -> load(uri)).start();
    }

    private void showBars(boolean show) {
        findViewById(R.id.dv_top).setVisibility(show ? View.VISIBLE : View.GONE);
        if (show) systemBars.show(WindowInsetsCompat.Type.systemBars());
        else systemBars.hide(WindowInsetsCompat.Type.systemBars());
    }

    private void load(Uri uri) {
        Bitmap bmp = null;
        try {
            bmp = ImageDecoder.decodeBitmap(ImageDecoder.createSource(getContentResolver(), uri), (decoder, info, src) -> {
                int side = Math.max(info.getSize().getWidth(), info.getSize().getHeight());
                if (side > MAX_SIDE) decoder.setTargetSampleSize((side + MAX_SIDE - 1) / MAX_SIDE);
            });
        } catch (IOException | RuntimeException | OutOfMemoryError e) {
            Log.w("FoldAero", "foto HDR não aberta", e);
        }
        Bitmap ready = bmp;
        runOnUiThread(() -> {
            if (isDestroyed()) return;
            if (ready == null) {
                finish();
                return;
            }
            // Só enquanto há uma foto HDR na tela, como o Android recomenda
            if (ready.hasGainmap()) getWindow().setColorMode(ActivityInfo.COLOR_MODE_HDR);
            ((ZoomImageView) findViewById(R.id.dv_photo)).setImageDrawable(new BitmapDrawable(getResources(), ready));
        });
    }

    @Override
    protected void onStart() {
        super.onStart();
        // O app foi trancado enquanto estava em segundo plano: quem pede o PIN é a tela principal
        LockStore lock = LockStore.get(this);
        if (lock.appLocked() || (guarded && lock.foldersLocked())) finish();
    }
}
