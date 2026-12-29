package com.dreamview.media;

import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import androidx.annotation.OptIn;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.res.ResourcesCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.video.VideoRendererEventListener;
import androidx.media3.ui.PlayerView;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;

/**
 * Player de vídeo nativo (Media3), releitura do player clássico do Windows. Abre imersivo, com as barras
 * escondidas; um toque mostra ou esconde as barras e as do sistema, sem sumiço automático. A tela não é
 * recriada ao girar (configChanges), então a reprodução continua sem interrupção.
 */
public class PlayerActivity extends AppCompatActivity {

    static final String EXTRA_TITLE = "title";
    static final String EXTRA_GUARDED = "guarded";
    static final String EXTRA_THEME = "theme";
    private static final String STATE_POSITION = "position";
    private static final String STATE_PLAYING = "playing";
    private static final String STATE_CONTROLS = "controls";
    private static final String STATE_MUTED = "muted";
    private static final String STATE_VOLUME = "volume";
    private static final String STATE_REPEAT = "repeat";
    private static final String STATE_URI = "uri";
    private static final String STATE_ITEM_TITLE = "itemTitle";
    private static final String STATE_GUARDED = "itemGuarded";
    private static final long HOLD_REPEAT_MS = 450;
    private static final long SEEK_STEP_MS = 10_000;
    private static final long TICK_MS = 250;
    private static final long NOTICE_MS = 5000;
    private static final int CAPSULE_MAX_DP = 460;
    private static final int WIDE_VOLUME_DP = 96;
    private static final int MIN_WIDTH_FOR_VOLUME_DP = 380;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable ticker = this::updateProgress;
    private final Runnable holdSeek = new Runnable() {
        @Override
        public void run() {
            seekBy(holdStep);
            handler.postDelayed(this, HOLD_REPEAT_MS);
        }
    };
    private final Runnable hideNotice = () -> findViewById(R.id.dv_notice).setVisibility(View.GONE);

    private ExoPlayer player;
    private boolean pictureChecked;
    private PlayerView videoView;
    private WindowInsetsControllerCompat systemBars;
    private LinearLayout top, bottom, seekRow, capsule;
    private ImageButton playBtn, centerBtn, muteBtn, repeatBtn;
    private View buffering;
    private SeekBar seek, volumeBar;
    private TextView posText, durText;
    private long resumeAt = 0;
    private boolean resumePlaying = true;
    private boolean dragging = false;
    private boolean controlsVisible = false;
    private boolean muted = false;
    private float volume = 1f;
    private long holdStep = 0;
    private List<PlayerQueue.Item> queue;
    private int index = 0;
    private TextView titleView;
    private boolean repeat = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        applyTheme();
        super.onCreate(savedInstanceState);
        getWindow().setBackgroundDrawable(new ColorDrawable(Color.BLACK));
        setupWindow();
        setContentView(R.layout.dv_player);

        videoView = findViewById(R.id.dv_video);
        videoView.setUseController(false);
        top = findViewById(R.id.dv_top);
        bottom = findViewById(R.id.dv_bottom);
        seekRow = findViewById(R.id.dv_seek_row);
        capsule = findViewById(R.id.dv_capsule);
        playBtn = findViewById(R.id.dv_play);
        centerBtn = findViewById(R.id.dv_center);
        muteBtn = findViewById(R.id.dv_mute);
        repeatBtn = findViewById(R.id.dv_repeat);
        buffering = findViewById(R.id.dv_buffering);
        seek = findViewById(R.id.dv_seek);
        volumeBar = findViewById(R.id.dv_volume);
        posText = findViewById(R.id.dv_pos);
        durText = findViewById(R.id.dv_dur);
        titleView = findViewById(R.id.dv_title);

        // Frutiger se o aparelho tiver; senão a alternativa livre embutida, como no resto do app
        Typeface installed = Typeface.create("Frutiger", Typeface.NORMAL);
        Typeface font = installed != Typeface.DEFAULT ? installed : ResourcesCompat.getFont(this, R.font.dv_open_sans);
        if (font != null) {
            titleView.setTypeface(font);
            posText.setTypeface(font);
            durText.setTypeface(font);
        }
        restoreQueue(savedInstanceState);
        paintTitle();

        LockStore lock = LockStore.get(this);
        if (savedInstanceState != null) {
            resumeAt = savedInstanceState.getLong(STATE_POSITION, 0);
            resumePlaying = savedInstanceState.getBoolean(STATE_PLAYING, true);
            controlsVisible = savedInstanceState.getBoolean(STATE_CONTROLS, false);
            muted = savedInstanceState.getBoolean(STATE_MUTED, false);
            volume = savedInstanceState.getFloat(STATE_VOLUME, 1f);
            repeat = savedInstanceState.getBoolean(STATE_REPEAT, false);
        }
        // Com bloqueio ativo, o quadro do vídeo não aparece nos apps recentes
        if (Build.VERSION.SDK_INT >= 33 && lock.configured()) setRecentsScreenshotEnabled(false);

        applyInsets();
        bindControls();
        applyLayout(getResources().getConfiguration());
        setControlsVisible(controlsVisible, false);
        paintRepeat();
    }

    /** Mesmas cores da galeria. */
    private void applyTheme() {
        String theme = getIntent().getStringExtra(EXTRA_THEME);
        if ("light".equals(theme)) setTheme(R.style.DvPlayer_Light);
        else if ("pink".equals(theme)) setTheme(R.style.DvPlayer_Pink);
        else if ("green".equals(theme)) setTheme(R.style.DvPlayer_Green);
        else setTheme(R.style.DvPlayer_Dark);
    }

    private void restoreQueue(Bundle saved) {
        queue = PlayerQueue.items;
        if (queue != null && !queue.isEmpty()) {
            index = Math.min(PlayerQueue.index, queue.size() - 1);
            return;
        }
        // O sistema encerrou o app: resta o vídeo atual
        Uri uri = saved != null && saved.getString(STATE_URI) != null ? Uri.parse(saved.getString(STATE_URI)) : getIntent().getData();
        String name = saved != null ? saved.getString(STATE_ITEM_TITLE) : getIntent().getStringExtra(EXTRA_TITLE);
        boolean guarded = saved != null ? saved.getBoolean(STATE_GUARDED) : getIntent().getBooleanExtra(EXTRA_GUARDED, false);
        queue = Collections.singletonList(new PlayerQueue.Item(uri, name, null, guarded));
        index = 0;
    }

    private PlayerQueue.Item current() {
        return queue.get(index);
    }

    private void paintTitle() {
        String name = current().title;
        titleView.setText(name == null || name.isEmpty() ? getString(R.string.dv_video) : name);
    }

    /** Toque: outro vídeo da lista; sem vizinho, anda 10 segundos. */
    private void step(int direction) {
        int target = index + direction;
        if (target < 0 || target >= queue.size()) {
            seekBy(direction * SEEK_STEP_MS);
            return;
        }
        index = target;
        if (queue == PlayerQueue.items) PlayerQueue.index = target;
        paintTitle();
        resumeAt = 0;
        resumePlaying = true;
        if (player == null) return;
        player.setMediaItem(MediaItem.fromUri(current().uri));
        player.setPlayWhenReady(true);
        player.prepare();
        updateProgress();
    }

    /** Segurar anda pelo vídeo, como no player clássico. */
    private void bindTransport(View button, int direction) {
        button.setOnClickListener((v) -> step(direction));
        button.setOnLongClickListener((v) -> {
            holdStep = direction * SEEK_STEP_MS;
            handler.post(holdSeek);
            return true;
        });
        button.setOnTouchListener((v, e) -> {
            if (e.getActionMasked() == MotionEvent.ACTION_UP || e.getActionMasked() == MotionEvent.ACTION_CANCEL) handler.removeCallbacks(holdSeek);
            return false;
        });
    }

    /** Vídeo de borda a borda; as barras do sistema voltam por um gesto na borda e somem de novo sozinhas. */
    private void setupWindow() {
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams attrs = getWindow().getAttributes();
            attrs.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(attrs);
        }
        systemBars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        systemBars.setAppearanceLightStatusBars(false);
        systemBars.setAppearanceLightNavigationBars(!"dark".equals(getIntent().getStringExtra(EXTRA_THEME)));
        systemBars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
    }

    /** Só as barras desviam do sistema e do entalhe; o vídeo não muda de tamanho ao mostrá-las. */
    private void applyInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.dv_root), (v, insets) -> {
            Insets safe = insets.getInsetsIgnoringVisibility(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            top.setPadding(safe.left, safe.top, safe.right + dp(12), 0);
            bottom.setPadding(safe.left + dp(10), dp(2), safe.right + dp(10), safe.bottom + dp(2));
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private void bindControls() {
        findViewById(R.id.dv_touch).setOnClickListener((v) -> setControlsVisible(!controlsVisible, true));
        findViewById(R.id.dv_back).setOnClickListener((v) -> finish());
        playBtn.setOnClickListener((v) -> togglePlay());
        centerBtn.setOnClickListener((v) -> togglePlay());
        bindTransport(findViewById(R.id.dv_prev), -1);
        bindTransport(findViewById(R.id.dv_next), 1);
        findViewById(R.id.dv_stop).setOnClickListener((v) -> {
            if (player == null) return;
            player.pause();
            player.seekTo(0);
            updateProgress();
        });
        muteBtn.setOnClickListener((v) -> {
            muted = !muted;
            applyVolume();
        });
        repeatBtn.setOnClickListener((v) -> {
            repeat = !repeat;
            if (player != null) player.setRepeatMode(repeat ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
            paintRepeat();
        });

        volumeBar.setMax(100);
        volumeBar.setProgress(Math.round(volume * 100));
        volumeBar.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (!fromUser) return;
                volume = progress / 100f;
                muted = false;
                applyVolume();
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {}

            @Override
            public void onStopTrackingTouch(SeekBar bar) {}
        });

        seek.setMax(1000);
        seek.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            @Override
            public void onProgressChanged(SeekBar bar, int progress, boolean fromUser) {
                if (fromUser && player != null) posText.setText(format(fraction(progress)));
            }

            @Override
            public void onStartTrackingTouch(SeekBar bar) {
                dragging = true;
            }

            @Override
            public void onStopTrackingTouch(SeekBar bar) {
                dragging = false;
                if (player != null) player.seekTo(fraction(bar.getProgress()));
            }
        });
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        applyLayout(config);
    }

    /** Progresso de ponta a ponta em cima da cápsula. Em pé a cápsula ocupa a largura; deitado, só o necessário. */
    private void applyLayout(Configuration config) {
        boolean wide = config.orientation == Configuration.ORIENTATION_LANDSCAPE;
        LinearLayout.LayoutParams pill = (LinearLayout.LayoutParams) capsule.getLayoutParams();
        pill.width = wide ? LinearLayout.LayoutParams.WRAP_CONTENT : dp(Math.min(config.screenWidthDp - 20, CAPSULE_MAX_DP));
        capsule.setLayoutParams(pill);

        LinearLayout.LayoutParams vol = (LinearLayout.LayoutParams) volumeBar.getLayoutParams();
        vol.width = wide ? dp(WIDE_VOLUME_DP) : 0;
        vol.weight = wide ? 0 : 1;
        volumeBar.setLayoutParams(vol);
        // Em telas muito estreitas a barra ficaria pequena demais; o botão de som continua
        volumeBar.setVisibility(config.screenWidthDp < MIN_WIDTH_FOR_VOLUME_DP ? View.GONE : View.VISIBLE);
    }

    private long fraction(int progress) {
        long d = player == null ? 0 : Math.max(0, player.getDuration());
        return d * progress / 1000;
    }

    @OptIn(markerClass = UnstableApi.class)
    private void startPlayer() {
        if (current().uri == null) {
            finish();
            return;
        }
        // Pede o foco de áudio e pausa se o fone for desconectado
        AudioAttributes audio = new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build();
        player = new ExoPlayer.Builder(this, new Renderers(this)).setMediaSourceFactory(new DefaultMediaSourceFactory(new AviDataSource.Factory(this))).setAudioAttributes(audio, true).setHandleAudioBecomingNoisy(true).build();
        videoView.setPlayer(player);
        player.addListener(new Player.Listener() {
            @Override
            public void onIsPlayingChanged(boolean isPlaying) {
                videoView.setKeepScreenOn(isPlaying);
                refreshPlayState();
            }

            @Override
            public void onMediaItemTransition(MediaItem item, int reason) {
                if (reason != Player.MEDIA_ITEM_TRANSITION_REASON_REPEAT) pictureChecked = false;
            }

            @Override
            public void onPlaybackStateChanged(int state) {
                buffering.setVisibility(state == Player.STATE_BUFFERING ? View.VISIBLE : View.GONE);
                refreshPlayState();
                updateProgress();
                if (state == Player.STATE_READY || state == Player.STATE_ENDED) warnIfNoPicture();
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                buffering.setVisibility(View.GONE);
                showNotice(getString(R.string.dv_play_error));
                setControlsVisible(true, true); // sem imagem, a saída precisa estar à vista
            }
        });
        player.setMediaItem(MediaItem.fromUri(current().uri));
        if (resumeAt > 0) player.seekTo(resumeAt);
        player.setRepeatMode(repeat ? Player.REPEAT_MODE_ONE : Player.REPEAT_MODE_OFF);
        applyVolume();
        player.setPlayWhenReady(resumePlaying);
        player.prepare();
        updateProgress();
    }

    /** Os decodificadores do aparelho e, depois deles, o de Motion JPEG do próprio app. */
    @OptIn(markerClass = UnstableApi.class)
    private static final class Renderers extends DefaultRenderersFactory {

        Renderers(Context context) {
            super(context);
        }

        @Override
        protected void buildVideoRenderers(Context context, int extensionMode, MediaCodecSelector selector, boolean fallback,
                Handler handler, VideoRendererEventListener listener, long joiningMs, ArrayList<Renderer> out) {
            super.buildVideoRenderers(context, extensionMode, selector, fallback, handler, listener, joiningMs, out);
            out.add(new MjpegRenderer(handler, listener));
        }
    }

    /** Sem o codec da imagem o Media3 não acusa erro: tocaria só o som, ou nada, com a tela preta. */
    @OptIn(markerClass = UnstableApi.class)
    private void warnIfNoPicture() {
        if (pictureChecked || player == null) return;
        pictureChecked = true;
        if (player.getCurrentTracks().isTypeSupported(C.TRACK_TYPE_VIDEO, true)) return;
        showNotice(getString(R.string.dv_codec_error));
        setControlsVisible(true, true);
    }

    private void releasePlayer() {
        handler.removeCallbacks(ticker);
        handler.removeCallbacks(holdSeek);
        if (player == null) return;
        rememberPlayback();
        videoView.setPlayer(null);
        player.release();
        player = null;
    }

    private void rememberPlayback() {
        resumeAt = player.getCurrentPosition();
        resumePlaying = player.getPlayWhenReady();
    }

    private void togglePlay() {
        if (player == null) return;
        if (player.getPlaybackState() == Player.STATE_ENDED) {
            player.seekTo(0);
            player.play();
        } else {
            // Durante o carregamento isPlaying() é falso: quem diz a intenção é playWhenReady
            player.setPlayWhenReady(!player.getPlayWhenReady());
        }
    }

    private void seekBy(long delta) {
        if (player == null) return;
        long d = player.getDuration();
        long target = Math.max(0, player.getCurrentPosition() + delta);
        if (d != C.TIME_UNSET) target = Math.min(target, d);
        player.seekTo(target);
        updateProgress();
    }

    private void applyVolume() {
        boolean silent = muted || volume <= 0f;
        if (player != null) player.setVolume(muted ? 0f : volume);
        muteBtn.setImageResource(silent ? R.drawable.dv_ic_mute : R.drawable.dv_ic_volume);
        muteBtn.setContentDescription(getString(silent ? R.string.dv_unmute : R.string.dv_mute));
        volumeBar.setProgress(muted ? 0 : Math.round(volume * 100));
    }

    private void paintRepeat() {
        repeatBtn.setAlpha(repeat ? 1f : 0.45f);
        repeatBtn.setContentDescription(getString(repeat ? R.string.dv_repeat_on : R.string.dv_repeat_off));
    }

    /** Orbe principal alterna tocar/pausar; o orbe grande central aparece com o vídeo parado, mesmo sem as barras. */
    private void refreshPlayState() {
        if (player == null) return;
        boolean playing = player.isPlaying() || (player.getPlayWhenReady() && player.getPlaybackState() == Player.STATE_BUFFERING);
        playBtn.setImageResource(playing ? R.drawable.dv_ic_pause : R.drawable.dv_ic_play);
        playBtn.setContentDescription(getString(playing ? R.string.dv_pause : R.string.dv_play));
        playBtn.setPadding(playing ? 0 : dp(4), 0, 0, 0);
        boolean idle = !playing && player.getPlaybackState() != Player.STATE_BUFFERING;
        centerBtn.setVisibility(idle ? View.VISIBLE : View.GONE);
    }

    /** Roda só enquanto as barras estão à vista: com elas escondidas não há o que atualizar. */
    private void updateProgress() {
        handler.removeCallbacks(ticker);
        if (player == null || !controlsVisible) return;
        long d = player.getDuration();
        long p = player.getCurrentPosition();
        if (d != C.TIME_UNSET && d > 0) {
            p = Math.min(p, d); // no fim do vídeo a posição pode passar alguns milissegundos da duração
            setIfChanged(durText, format(d));
            if (!dragging) {
                setIfChanged(posText, format(p));
                seek.setProgress((int) (p * 1000 / d));
                seek.setSecondaryProgress((int) (player.getBufferedPosition() * 1000 / d));
            }
        }
        handler.postDelayed(ticker, TICK_MS);
    }

    /** O tempo só muda a cada segundo: reescrever o mesmo texto refaria o layout da barra quatro vezes por segundo. */
    private static void setIfChanged(TextView view, String text) {
        if (!text.contentEquals(view.getText())) view.setText(text);
    }

    private void setControlsVisible(boolean show, boolean animate) {
        controlsVisible = show;
        if (show) systemBars.show(WindowInsetsCompat.Type.systemBars());
        else systemBars.hide(WindowInsetsCompat.Type.systemBars());
        slideBar(top, show, -dp(10), animate);
        slideBar(bottom, show, dp(10), animate);
        updateProgress();
    }

    private void slideBar(View bar, boolean show, float hiddenOffset, boolean animate) {
        bar.animate().cancel();
        if (!animate) {
            bar.setAlpha(show ? 1f : 0f);
            bar.setTranslationY(show ? 0f : hiddenOffset);
            bar.setVisibility(show ? View.VISIBLE : View.GONE);
            return;
        }
        if (show) {
            if (bar.getVisibility() != View.VISIBLE) {
                bar.setAlpha(0f);
                bar.setTranslationY(hiddenOffset);
                bar.setVisibility(View.VISIBLE);
            }
            bar.animate().alpha(1f).translationY(0f).setDuration(180).start();
        } else {
            bar.animate().alpha(0f).translationY(hiddenOffset).setDuration(200).withEndAction(() -> {
                if (!controlsVisible) bar.setVisibility(View.GONE);
            }).start();
        }
    }

    /** Balão no estilo do app, igual aos avisos da galeria. */
    private void showNotice(String text) {
        TextView notice = findViewById(R.id.dv_notice);
        notice.setText(text);
        notice.setVisibility(View.VISIBLE);
        notice.announceForAccessibility(text);
        handler.removeCallbacks(hideNotice);
        handler.postDelayed(hideNotice, NOTICE_MS);
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private static String format(long ms) {
        long s = Math.max(0, (ms + 500) / 1000); // mesmo arredondamento para posição e duração
        if (s >= 3600) return String.format(Locale.US, "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60);
        return String.format(Locale.US, "%d:%02d", s / 60, s % 60);
    }

    @Override
    protected void onStart() {
        super.onStart();
        // O app foi trancado enquanto estava em segundo plano: quem pede o PIN é a tela principal
        LockStore lock = LockStore.get(this);
        if (lock.appLocked() || (current().guarded && lock.foldersLocked())) {
            finish();
            return;
        }
        startPlayer();
    }

    @Override
    protected void onStop() {
        super.onStop();
        releasePlayer();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        if (player != null) rememberPlayback();
        outState.putLong(STATE_POSITION, resumeAt);
        outState.putBoolean(STATE_PLAYING, resumePlaying);
        outState.putBoolean(STATE_CONTROLS, controlsVisible);
        outState.putBoolean(STATE_MUTED, muted);
        outState.putFloat(STATE_VOLUME, volume);
        outState.putBoolean(STATE_REPEAT, repeat);
        outState.putString(STATE_URI, current().uri.toString());
        outState.putString(STATE_ITEM_TITLE, current().title);
        outState.putBoolean(STATE_GUARDED, current().guarded);
    }
}
