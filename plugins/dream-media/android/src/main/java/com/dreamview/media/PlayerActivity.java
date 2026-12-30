package com.dreamview.media;

import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.content.BroadcastReceiver;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.Icon;
import android.content.Context;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.util.Rational;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.PixelCopy;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageButton;
import android.widget.LinearLayout;
import android.widget.SeekBar;
import android.widget.TextView;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.annotation.RequiresApi;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.content.ContextCompat;
import androidx.core.content.res.ResourcesCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.lifecycle.Lifecycle;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.video.VideoRendererEventListener;
import androidx.media3.ui.DefaultTrackNameProvider;
import androidx.media3.ui.PlayerView;
import java.io.File;
import java.io.IOException;
import java.lang.ref.WeakReference;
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
    private static final String STATE_SPEED = "speed";
    private static final String STATE_SUBTITLE = "subtitle";
    private static final String STATE_SUBTITLE_NAME = "subtitleName";
    private static final String ACTION_FLOAT_TOGGLE = "com.dreamview.media.FLOAT_TOGGLE";
    private static final String EXTERNAL_SUBTITLE = "foldaero-legenda";
    private static final float[] SPEEDS = { 0.5f, 0.75f, 1f, 1.25f, 1.5f, 2f };
    /** Proporções que o Android aceita na janela flutuante. */
    private static final double FLOAT_MAX_RATIO = 2.39, FLOAT_MIN_RATIO = 0.42;
    private static final long LEVEL_MS = 700;
    private static final float GESTURE_SPAN = 0.7f; // fração da altura que percorre de 0 a 100%
    private static final int GESTURE_EDGE_DP = 40;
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

    /** Um vídeo por vez: abrir outro encerra o que estava na janela flutuante. */
    private static WeakReference<PlayerActivity> open = new WeakReference<>(null);
    private final Runnable hideLevel = () -> findViewById(R.id.dv_level).setVisibility(View.GONE);
    private final BroadcastReceiver floatActions = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            togglePlay();
        }
    };
    private final OnBackPressedCallback closePanel = new OnBackPressedCallback(false) {
        @Override
        public void handleOnBackPressed() {
            showPanel(false);
        }
    };
    private ActivityResultLauncher<String[]> subtitlePicker;
    private float speed = 1f;
    private File subtitle;
    private String subtitleName;
    private boolean selectSubtitle;
    private TrackSelectionParameters trackChoices;
    private boolean secret;
    private boolean saving;
    private boolean cutting;
    private long cutStart, cutEnd;
    private static final long CUT_MIN_MS = 500;
    private static final long CUT_FAR_MS = 1500;
    private boolean repeat = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        setTheme(themeOf(getIntent()));
        super.onCreate(savedInstanceState);
        PlayerActivity previous = open.get();
        if (previous != null && previous != this) previous.finish();
        open = new WeakReference<>(this);
        subtitlePicker = registerForActivityResult(new ActivityResultContracts.OpenDocument(), this::useSubtitle);
        getOnBackPressedDispatcher().addCallback(this, closePanel);
        ContextCompat.registerReceiver(this, floatActions, new IntentFilter(ACTION_FLOAT_TOGGLE), ContextCompat.RECEIVER_NOT_EXPORTED);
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
        // Só a Pasta oculta toca arquivos internos do app: sem capturas nem miniatura nos apps recentes
        secret = "file".equals(current().uri.getScheme());
        if (secret) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            if (videoView.getVideoSurfaceView() instanceof SurfaceView) ((SurfaceView) videoView.getVideoSurfaceView()).setSecure(true);
        }

        LockStore lock = LockStore.get(this);
        if (savedInstanceState != null) {
            resumeAt = savedInstanceState.getLong(STATE_POSITION, 0);
            resumePlaying = savedInstanceState.getBoolean(STATE_PLAYING, true);
            controlsVisible = savedInstanceState.getBoolean(STATE_CONTROLS, false);
            muted = savedInstanceState.getBoolean(STATE_MUTED, false);
            volume = savedInstanceState.getFloat(STATE_VOLUME, 1f);
            repeat = savedInstanceState.getBoolean(STATE_REPEAT, false);
            speed = savedInstanceState.getFloat(STATE_SPEED, 1f);
            String kept = savedInstanceState.getString(STATE_SUBTITLE);
            if (kept != null && new File(kept).exists()) {
                subtitle = new File(kept);
                subtitleName = savedInstanceState.getString(STATE_SUBTITLE_NAME);
            }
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
    static int themeOf(Intent intent) {
        String theme = intent.getStringExtra(EXTRA_THEME);
        if ("light".equals(theme)) return R.style.DvPlayer_Light;
        if ("pink".equals(theme)) return R.style.DvPlayer_Pink;
        if ("green".equals(theme)) return R.style.DvPlayer_Green;
        return R.style.DvPlayer_Dark;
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
        // Legenda e faixas escolhidas eram do vídeo anterior
        dropSubtitle();
        trackChoices = null;
        showPanel(false);
        if (player == null) return;
        player.setTrackSelectionParameters(TrackSelectionParameters.DEFAULT);
        player.setMediaItem(mediaItem());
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
            FrameLayout.LayoutParams panel = (FrameLayout.LayoutParams) findViewById(R.id.dv_panel).getLayoutParams();
            panel.setMargins(safe.left + dp(8), safe.top + dp(52), safe.right + dp(8), safe.bottom + dp(8));
            findViewById(R.id.dv_panel).setLayoutParams(panel);
            return WindowInsetsCompat.CONSUMED;
        });
    }

    private void bindControls() {
        View touch = findViewById(R.id.dv_touch);
        touch.setOnClickListener((v) -> {
            if (cutting) togglePlay(); // um toque sem querer não descarta os pontos já marcados
            else if (closePanel.isEnabled()) showPanel(false);
            else setControlsVisible(!controlsVisible, true);
        });
        touch.setOnTouchListener(new LevelGesture());
        View floating = findViewById(R.id.dv_float);
        floating.setVisibility(canFloat() ? View.VISIBLE : View.GONE);
        floating.setOnClickListener((v) -> startFloating());
        findViewById(R.id.dv_options).setOnClickListener((v) -> showPanel(!closePanel.isEnabled()));
        bottom.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> liftSubtitles());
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
                refreshFloating();
            }

            @Override
            public void onVideoSizeChanged(VideoSize size) {
                refreshFloating();
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                if (selectSubtitle) {
                    for (Tracks.Group group : tracks.getGroups()) {
                        if (group.getType() != C.TRACK_TYPE_TEXT || !isExternal(group)) continue;
                        selectSubtitle = false;
                        chooseTrack(C.TRACK_TYPE_TEXT, group, 0);
                        break;
                    }
                }
                if (closePanel.isEnabled()) fillPanel();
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
        if (trackChoices != null) player.setTrackSelectionParameters(trackChoices);
        player.setPlaybackParameters(new PlaybackParameters(speed));
        player.setMediaItem(mediaItem());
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
        trackChoices = player.getTrackSelectionParameters();
    }

    /* ---------- Opções: velocidade, legendas e áudio ---------- */

    private void showPanel(boolean show) {
        closePanel.setEnabled(show);
        if (!show) cutting = false;
        if (show) fillPanel();
        findViewById(R.id.dv_panel).setVisibility(show ? View.VISIBLE : View.GONE);
    }

    private void fillPanel() {
        LinearLayout rows = findViewById(R.id.dv_panel_rows);
        rows.removeAllViews();
        if (cutting) {
            fillCut(rows);
            return;
        }
        addHeading(rows, R.string.dv_speed);
        LinearLayout speeds = new LinearLayout(this);
        for (float s : SPEEDS) {
            TextView chip = option(String.format(Locale.getDefault(), "%s×", new java.text.DecimalFormat("0.##").format(s)), s == speed, () -> {
                speed = s;
                if (player != null) player.setPlaybackParameters(new PlaybackParameters(s));
                fillPanel();
            });
            chip.setGravity(Gravity.CENTER);
            chip.setPadding(0, 0, 0, 0);
            speeds.addView(chip, new LinearLayout.LayoutParams(0, dp(44), 1));
        }
        rows.addView(speeds);
        if (player == null) return;

        addHeading(rows, R.string.dv_subtitles);
        boolean anyText = false;
        List<TextView> texts = new ArrayList<>();
        for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
            if (group.getType() != C.TRACK_TYPE_TEXT) continue;
            for (int i = 0; i < group.length; i++) {
                if (!group.isTrackSupported(i)) continue;
                int track = i;
                boolean on = group.isTrackSelected(i);
                anyText |= on;
                texts.add(option(isExternal(group) && subtitleName != null ? subtitleName : trackName(group, i), on, () -> chooseTrack(C.TRACK_TYPE_TEXT, group, track)));
            }
        }
        rows.addView(option(getString(R.string.dv_subtitles_off), !anyText, () -> player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build())));
        for (TextView t : texts) rows.addView(t);
        rows.addView(option(getString(R.string.dv_subtitles_file), false, () -> {
            showPanel(false);
            DreamMediaPlugin.openingPicker();
            try {
                subtitlePicker.launch(new String[] { "*/*" }); // .srt não tem um tipo que todos os aparelhos reconheçam
            } catch (android.content.ActivityNotFoundException e) {
                showNotice(getString(R.string.dv_play_error));
            }
        }));

        addHeading(rows, R.string.dv_audio);
        int before = rows.getChildCount();
        for (Tracks.Group group : player.getCurrentTracks().getGroups()) {
            if (group.getType() != C.TRACK_TYPE_AUDIO) continue;
            for (int i = 0; i < group.length; i++) {
                if (!group.isTrackSupported(i)) continue;
                int track = i;
                rows.addView(option(trackName(group, i), group.isTrackSelected(i), () -> chooseTrack(C.TRACK_TYPE_AUDIO, group, track)));
            }
        }
        if (rows.getChildCount() == before) {
            TextView none = option(getString(R.string.dv_audio_none), false, () -> {});
            none.setEnabled(false);
            rows.addView(none);
        }

        if (!canSave()) return;
        addHeading(rows, R.string.dv_save);
        rows.addView(option(getString(R.string.dv_save_frame), false, this::saveFrame));
        rows.addView(option(getString(R.string.dv_cut), false, this::startCut));
    }

    /* ---------- Quadro como foto e corte ---------- */

    /** Item da Pasta oculta fica de fora: a cópia iria parar na galeria. */
    private boolean canSave() {
        return "media".equals(current().uri.getAuthority());
    }

    private interface SaveJob {
        void run() throws IOException;
    }

    private void save(int doneText, SaveJob job) {
        saving = true;
        new Thread(() -> {
            int text = doneText;
            try {
                job.run();
            } catch (VideoSaver.ProtectedFolder e) {
                text = R.string.dv_save_guarded;
            } catch (IOException | RuntimeException | OutOfMemoryError e) {
                text = R.string.dv_save_error;
            }
            int message = text;
            handler.post(() -> {
                saving = false;
                if (!isDestroyed()) showNotice(getString(message));
            });
        }).start();
    }

    /** Copia o quadro que está na tela, em tamanho original: vale para qualquer formato que o player abra. */
    @OptIn(markerClass = UnstableApi.class)
    private void saveFrame() {
        showPanel(false);
        View surface = videoView.getVideoSurfaceView();
        if (player == null || saving || !(surface instanceof SurfaceView)) return;
        VideoSize size = player.getVideoSize();
        if (size.width <= 0 || size.height <= 0) {
            showNotice(getString(R.string.dv_save_error));
            return;
        }
        player.pause();
        PlayerQueue.Item item = current();
        long at = player.getCurrentPosition();
        Context app = getApplicationContext();
        try {
            Bitmap frame = Bitmap.createBitmap(Math.round(size.width * size.pixelWidthHeightRatio), size.height, Bitmap.Config.ARGB_8888);
            saving = true;
            PixelCopy.request((SurfaceView) surface, frame, (result) -> {
                saving = false;
                if (result == PixelCopy.SUCCESS) save(R.string.dv_frame_saved, () -> VideoSaver.saveFrame(app, item.uri, item.title, item.guarded, frame, at));
                else showNotice(getString(R.string.dv_save_error));
            }, handler);
        } catch (IllegalArgumentException | OutOfMemoryError e) {
            saving = false;
            showNotice(getString(R.string.dv_save_error));
        }
    }

    private void startCut() {
        if (player == null || saving) return;
        long duration = player.getDuration();
        showPanel(false);
        PlayerQueue.Item item = current();
        Context app = getApplicationContext();
        new Thread(() -> {
            boolean possible = duration != C.TIME_UNSET && VideoSaver.canCut(app, item.uri);
            handler.post(() -> {
                if (isDestroyed() || item != current() || player == null) return;
                if (!possible) {
                    showNotice(getString(R.string.dv_cut_format));
                    return;
                }
                player.pause();
                cutStart = 0;
                cutEnd = duration;
                cutting = true;
                setControlsVisible(true, true);
                showPanel(true);
            });
        }).start();
    }

    private void fillCut(LinearLayout rows) {
        addHeading(rows, R.string.dv_cut_title);
        rows.addView(option(getString(R.string.dv_cut_start, tenths(cutStart)), false, this::markStart));
        rows.addView(option(getString(R.string.dv_cut_end, tenths(cutEnd)), false, () -> {
            if (player == null) return;
            long at = player.getCurrentPosition();
            if (at < cutStart + CUT_MIN_MS) showNotice(getString(R.string.dv_cut_order));
            else cutEnd = at;
            fillPanel();
        }));
        LinearLayout actions = new LinearLayout(this);
        TextView cancel = option(getString(R.string.dv_cancel), false, () -> showPanel(false));
        TextView save = option(getString(R.string.dv_cut_save), true, this::saveCut);
        cancel.setGravity(Gravity.CENTER);
        save.setGravity(Gravity.CENTER);
        actions.addView(cancel, new LinearLayout.LayoutParams(0, dp(44), 1));
        actions.addView(save, new LinearLayout.LayoutParams(0, dp(44), 1));
        rows.addView(actions);
    }

    /** Sem recomprimir, o trecho só começa num quadro-chave: o vídeo vai até ele, para a pessoa ver o início real. */
    private void markStart() {
        if (player == null) return;
        long at = player.getCurrentPosition();
        PlayerQueue.Item item = current();
        Context app = getApplicationContext();
        new Thread(() -> {
            long key = VideoSaver.keyFrameNear(app, item.uri, at * 1000) / 1000;
            handler.post(() -> {
                if (isDestroyed() || !cutting || item != current() || player == null) return;
                long start = Math.max(0, key);
                if (start > cutEnd - CUT_MIN_MS) {
                    showNotice(getString(R.string.dv_cut_order));
                    return;
                }
                cutStart = start;
                if (Math.abs(start - at) > CUT_FAR_MS) showNotice(getString(R.string.dv_cut_far));
                player.pause();
                player.seekTo(start);
                fillPanel();
            });
        }).start();
    }

    private void saveCut() {
        if (saving) return;
        PlayerQueue.Item item = current();
        long start = cutStart * 1000 + 999, end = cutEnd * 1000; // o arredondamento para ms não pode cair antes do quadro-chave
        Context app = getApplicationContext();
        showPanel(false);
        showNotice(getString(R.string.dv_cut_running));
        handler.removeCallbacks(hideNotice);
        save(R.string.dv_cut_saved, () -> VideoSaver.saveClip(app, item.uri, item.title, item.guarded, start, end));
    }

    private static String tenths(long ms) {
        long t = ms / 100;
        return String.format(Locale.getDefault(), "%d:%02d%c%d", t / 600, (t / 10) % 60, java.text.DecimalFormatSymbols.getInstance().getDecimalSeparator(), t % 10);
    }

    private void addHeading(LinearLayout rows, int text) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextSize(12);
        v.setTextColor(0xFF5A6472);
        v.setTypeface(titleView.getTypeface(), Typeface.BOLD);
        v.setPadding(dp(4), dp(10), 0, dp(4));
        ViewCompat.setAccessibilityHeading(v, true);
        rows.addView(v);
    }

    private TextView option(String text, boolean on, Runnable action) {
        TextView v = new TextView(this);
        v.setText(text);
        v.setTextSize(14);
        v.setTextColor(0xFF1B1B1B);
        v.setTypeface(titleView.getTypeface(), on ? Typeface.BOLD : Typeface.NORMAL);
        v.setGravity(Gravity.CENTER_VERTICAL);
        v.setMinHeight(dp(44));
        v.setPadding(dp(12), dp(6), dp(12), dp(6));
        v.setMaxLines(2);
        v.setSelected(on);
        if (on) {
            GradientDrawable back = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { 0xFFE6F5FF, 0xFFBFE3FC });
            back.setCornerRadius(dp(3));
            back.setStroke(dp(1), 0xFF7DB8E3);
            v.setBackground(back);
        }
        v.setOnClickListener((x) -> action.run());
        return v;
    }

    @OptIn(markerClass = UnstableApi.class)
    private String trackName(Tracks.Group group, int track) {
        return new DefaultTrackNameProvider(getResources()).getTrackName(group.getTrackFormat(track));
    }

    private static boolean isExternal(Tracks.Group group) {
        String id = group.getTrackFormat(0).id;
        return id != null && id.contains(EXTERNAL_SUBTITLE);
    }

    private void chooseTrack(int type, Tracks.Group group, int track) {
        if (player == null) return;
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
            .setTrackTypeDisabled(type, false)
            .setOverrideForType(new TrackSelectionOverride(group.getMediaTrackGroup(), track)).build());
    }

    private MediaItem mediaItem() {
        MediaItem.Builder item = new MediaItem.Builder().setUri(current().uri);
        if (subtitle != null) {
            item.setSubtitleConfigurations(Collections.singletonList(new MediaItem.SubtitleConfiguration.Builder(Uri.fromFile(subtitle))
                .setId(EXTERNAL_SUBTITLE).setMimeType(SubtitleFile.mimeOf(subtitle)).setLabel(subtitleName).setSelectionFlags(C.SELECTION_FLAG_DEFAULT).build()));
        }
        return item.build();
    }

    /** O Android não deixa procurar legendas ao lado do vídeo: a pessoa escolhe o arquivo. */
    private void useSubtitle(Uri uri) {
        if (uri == null) return;
        PlayerQueue.Item target = current();
        new Thread(() -> {
            SubtitleFile read = SubtitleFile.read(this, uri);
            handler.post(() -> {
                if (isDestroyed() || target != current()) {
                    if (read != null) read.file.delete();
                    return;
                }
                if (read == null) {
                    showNotice(getString(R.string.dv_subtitles_bad));
                    return;
                }
                dropSubtitle();
                subtitle = read.file;
                subtitleName = read.name;
                selectSubtitle = true;
                if (player == null) return;
                rememberPlayback();
                player.setMediaItem(mediaItem(), resumeAt);
                player.prepare();
            });
        }).start();
    }

    private void dropSubtitle() {
        if (subtitle != null) subtitle.delete();
        subtitle = null;
        subtitleName = null;
        selectSubtitle = false;
    }

    /* ---------- Janela flutuante ---------- */

    /** Vídeo protegido não flutua: ficaria à vista por cima dos outros apps depois de o bloqueio voltar. */
    private boolean canFloat() {
        if (Build.VERSION.SDK_INT < 26 || secret) return false;
        for (PlayerQueue.Item item : queue) if (item.guarded) return false;
        return getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
    }

    private void startFloating() {
        if (Build.VERSION.SDK_INT < 26 || player == null) return;
        showPanel(false);
        try {
            if (enterPictureInPictureMode(floatParams())) return;
        } catch (IllegalStateException | IllegalArgumentException e) {
            // desligada nas configurações do aparelho
        }
        showNotice(getString(R.string.dv_float_off));
    }

    @RequiresApi(26)
    private PictureInPictureParams floatParams() {
        VideoSize size = player == null ? VideoSize.UNKNOWN : player.getVideoSize();
        double ratio = size.height > 0 && size.width > 0 ? size.width * size.pixelWidthHeightRatio / size.height : 16 / 9.0;
        ratio = Math.max(FLOAT_MIN_RATIO, Math.min(FLOAT_MAX_RATIO, ratio));
        boolean playing = player != null && player.getPlayWhenReady() && player.getPlaybackState() != Player.STATE_ENDED;
        String label = getString(playing ? R.string.dv_pause : R.string.dv_play);
        PendingIntent toggle = PendingIntent.getBroadcast(this, 0, new Intent(ACTION_FLOAT_TOGGLE).setPackage(getPackageName()), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new PictureInPictureParams.Builder()
            .setAspectRatio(new Rational((int) Math.round(ratio * 1000), 1000))
            .setActions(Collections.singletonList(new RemoteAction(Icon.createWithResource(this, playing ? R.drawable.dv_ic_float_pause : R.drawable.dv_ic_float_play), label, label, toggle)))
            .build();
    }

    private void refreshFloating() {
        if (Build.VERSION.SDK_INT >= 26 && isInPictureInPictureMode()) setPictureInPictureParams(floatParams());
    }

    @Override
    @RequiresApi(26)
    public void onPictureInPictureModeChanged(boolean floating, @NonNull Configuration config) {
        super.onPictureInPictureModeChanged(floating, config);
        if (floating) {
            DreamMediaPlugin.leftFront(this);
            setControlsVisible(false, false);
            findViewById(R.id.dv_notice).setVisibility(View.GONE);
            findViewById(R.id.dv_level).setVisibility(View.GONE);
            refreshPlayState();
            return;
        }
        if (!getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.STARTED)) {
            finish(); // fechada pelo X da janela
            return;
        }
        DreamMediaPlugin.cameToFront(this);
        if (LockStore.get(this).appLocked()) finish();
        else refreshPlayState();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        unregisterReceiver(floatActions);
        handler.removeCallbacksAndMessages(null);
        if (isFinishing()) dropSubtitle();
        if (open.get() == this) open.clear();
    }

    /* ---------- Deslizar para brilho e volume ---------- */

    /** Na vertical: metade esquerda, brilho; metade direita, volume. Um toque simples continua mostrando as barras. */
    private final class LevelGesture implements View.OnTouchListener {

        private final AudioManager audio = (AudioManager) getSystemService(AUDIO_SERVICE);
        private final int slop = ViewConfiguration.get(PlayerActivity.this).getScaledTouchSlop();
        private float downX, downY, from, base;
        private boolean blocked, active, bright;

        @Override
        public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX = e.getX();
                    downY = e.getY();
                    active = false;
                    // Perto do topo e da base, o gesto é o das barras do sistema
                    blocked = downY < dp(GESTURE_EDGE_DP) || downY > v.getHeight() - dp(GESTURE_EDGE_DP) || closePanel.isEnabled();
                    v.setPressed(true);
                    return true;
                case MotionEvent.ACTION_POINTER_DOWN:
                    blocked = true;
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = Math.abs(e.getX() - downX), dy = Math.abs(e.getY() - downY);
                    if (!active && !blocked && dy > slop * 2 && dy > dx * 1.5f) {
                        active = true;
                        bright = downX < v.getWidth() / 2f;
                        base = e.getY();
                        from = bright ? brightness() : (float) audio.getStreamVolume(AudioManager.STREAM_MUSIC) / audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                    } else if (!active && Math.max(dx, dy) > slop) {
                        v.setPressed(false); // já não é um toque
                        if (dx > slop * 2) blocked = true;
                    }
                    if (active) setLevel(Math.max(0, Math.min(1, from + (base - e.getY()) / (v.getHeight() * GESTURE_SPAN))));
                    return true;
                case MotionEvent.ACTION_UP:
                    if (!active && v.isPressed()) v.performClick();
                    v.setPressed(false);
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    v.setPressed(false);
                    return true;
                default:
                    return true;
            }
        }

        private void setLevel(float level) {
            int percent = Math.round(level * 100);
            if (bright) {
                WindowManager.LayoutParams attrs = getWindow().getAttributes();
                attrs.screenBrightness = Math.max(0.01f, level);
                getWindow().setAttributes(attrs);
                showLevel(getString(R.string.dv_level_brightness, percent));
                return;
            }
            int max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
            try {
                audio.setStreamVolume(AudioManager.STREAM_MUSIC, Math.round(level * max), 0);
            } catch (SecurityException e) {
                return; // modo Não perturbe
            }
            if (muted && level > 0) {
                muted = false;
                applyVolume();
            }
            showLevel(getString(R.string.dv_level_volume, percent));
        }
    }

    /** Vale só nesta tela: o brilho do aparelho volta ao sair do vídeo. */
    private float brightness() {
        float now = getWindow().getAttributes().screenBrightness;
        if (now >= 0) return now;
        return Math.min(1f, Settings.System.getInt(getContentResolver(), Settings.System.SCREEN_BRIGHTNESS, 128) / 255f);
    }

    private void showLevel(String text) {
        TextView v = findViewById(R.id.dv_level);
        v.setText(text);
        v.setVisibility(View.VISIBLE);
        handler.removeCallbacks(hideLevel);
        handler.postDelayed(hideLevel, LEVEL_MS);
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
        boolean floating = Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode();
        centerBtn.setVisibility(idle && !floating ? View.VISIBLE : View.GONE);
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
        if (!show) showPanel(false);
        liftSubtitles();
        updateProgress();
    }

    /** Com a barra à vista, a legenda sobe para não ficar atrás dela. */
    @OptIn(markerClass = UnstableApi.class)
    private void liftSubtitles() {
        View text = videoView.getSubtitleView();
        if (text == null) return;
        text.post(() -> {
            int[] at = new int[2];
            text.getLocationInWindow(at);
            float end = at[1] - text.getTranslationY() + text.getHeight();
            text.setTranslationY(controlsVisible ? -Math.max(0, end - bottom.getTop()) : 0);
        });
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
        outState.putFloat(STATE_SPEED, speed);
        if (subtitle != null) outState.putString(STATE_SUBTITLE, subtitle.getAbsolutePath());
        outState.putString(STATE_SUBTITLE_NAME, subtitleName);
        outState.putString(STATE_URI, current().uri.toString());
        outState.putString(STATE_ITEM_TITLE, current().title);
        outState.putBoolean(STATE_GUARDED, current().guarded);
    }
}
