package com.dreamview.media;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.Bundle;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** Tela de widgets do app: lista os que estão na tela inicial, configura e pede para colocar novos. */
@CapacitorPlugin(name = "FoldWidgets")
public class WidgetPlugin extends Plugin {

    private static final int NONE = AppWidgetManager.INVALID_APPWIDGET_ID;
    private static WeakReference<WidgetPlugin> current = new WeakReference<>(null);

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private int pendingEdit = NONE;

    @Override
    public void load() {
        current = new WeakReference<>(this);
        pendingEdit = takeEdit(getActivity().getIntent());
    }

    @Override
    protected void handleOnDestroy() {
        if (current.get() == this) current.clear();
        executor.shutdown();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        int id = takeEdit(intent);
        if (id == NONE) return;
        pendingEdit = id;
        notifyListeners("edit", new JSObject(), true);
    }

    /** Lido uma vez só: o Android reentrega o mesmo pedido ao recriar a tela. */
    private static int takeEdit(Intent intent) {
        if (intent == null) return NONE;
        int id = intent.getIntExtra(Widgets.EXTRA_EDIT, NONE);
        intent.removeExtra(Widgets.EXTRA_EDIT);
        return id;
    }

    static void tellChange() {
        WidgetPlugin plugin = current.get();
        if (plugin != null) plugin.notifyListeners("change", new JSObject());
    }

    private boolean canPin() {
        return Build.VERSION.SDK_INT >= 26 && AppWidgetManager.getInstance(getContext()).isRequestPinAppWidgetSupported();
    }

    @PluginMethod
    public void list(PluginCall call) {
        executor.execute(() -> {
            JSArray items = new JSArray();
            JSObject sizes = new JSObject();
            for (Map.Entry<String, Class<? extends AeroWidget>> e : Widgets.SIZES.entrySet()) {
                sizes.put(e.getKey(), sizeOf(Widgets.guess(e.getKey())));
                for (int id : Widgets.all(getContext(), e.getValue())) {
                    JSONObject record = Widgets.record(getContext(), id);
                    JSObject o = sizeOf(Widgets.sizeDp(getContext(), id));
                    o.put("id", id);
                    o.put("look", record == null ? JSONObject.NULL : record.optJSONObject("look"));
                    o.put("failed", record != null && record.optBoolean("failed"));
                    items.put(o);
                }
            }
            JSObject r = new JSObject();
            r.put("items", items);
            r.put("sizes", sizes);
            r.put("canPin", canPin());
            r.put("loop", WidgetRenderer.LOOP_MS / 1000);
            call.resolve(r);
        });
    }

    private static JSObject sizeOf(int[] dp) {
        JSObject o = new JSObject();
        o.put("w", dp[0]);
        o.put("h", dp[1]);
        return o;
    }

    /** Nada protegido vai para a tela inicial, onde qualquer pessoa vê. Null se o pedido não puder ser atendido. */
    private JSONObject allowedLook(PluginCall call) {
        JSObject look = call.getObject("look");
        LockStore lock = LockStore.get(getContext());
        String reason = null;
        if (look == null || !look.optString("type").matches("image|gif|video") || look.optLong("id") <= 0) reason = "Escolha uma foto ou vídeo";
        else if (lock.appLocked()) reason = "App bloqueado";
        else if (lock.folders().contains(look.optString("album"))) reason = "Item de pasta bloqueada";
        if (reason == null) return look;
        call.reject(reason);
        return null;
    }

    @PluginMethod
    public void save(PluginCall call) {
        int id = call.getInt("id", NONE);
        JSONObject look = allowedLook(call);
        if (look == null) return;
        executor.execute(() -> {
            if (!Widgets.exists(getContext(), id)) {
                call.reject("Widget removido", "GONE");
                return;
            }
            try {
                Widgets.configure(getContext(), id, look);
            } catch (JSONException e) {
                call.reject("Pedido inválido");
                return;
            }
            int frames = Widgets.render(getContext(), id);
            if (frames == 0) call.reject("Não foi possível ler o arquivo");
            else call.resolve(new JSObject().put("frames", frames));
        });
    }

    /** Mostra o pedido do sistema para colocar um widget novo; se aceito, ele já nasce configurado. */
    @PluginMethod
    public void pin(PluginCall call) {
        String size = call.getString("size", "");
        JSONObject look = allowedLook(call);
        if (look == null) return;
        if (Build.VERSION.SDK_INT < 26 || !canPin() || !Widgets.SIZES.containsKey(size)) {
            call.reject("Sem suporte");
            return;
        }
        executor.execute(() -> {
            float[] px = Widgets.pixels(getContext(), Widgets.guess(size));
            Bitmap[] first = new Bitmap[1];
            try {
                WidgetRenderer.render(getContext(), look, (int) px[0], (int) px[1], px[2], 0, (i, bitmap) -> first[0] = bitmap);
            } catch (Exception | OutOfMemoryError e) {
                call.reject("Não foi possível ler o arquivo");
                return;
            }
            Bundle extras = new Bundle();
            extras.putParcelable(AppWidgetManager.EXTRA_APPWIDGET_PREVIEW, Widgets.still(getContext(), first[0]));
            Intent done = new Intent(getContext(), AeroWidget.Size1x1.class).setAction(AeroWidget.ACTION_PINNED);
            done.putExtra(AeroWidget.EXTRA_DRAFT, Widgets.saveDraft(getContext(), look));
            // O sistema acrescenta o número do widget: por isso o pedido precisa ser mutável
            PendingIntent callback = PendingIntent.getBroadcast(getContext(), 0, done, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0));
            ComponentName provider = new ComponentName(getContext(), Widgets.SIZES.get(size));
            bridge.executeOnMainThread(() -> {
                try {
                    call.resolve(new JSObject().put("asked", AppWidgetManager.getInstance(getContext()).requestPinAppWidget(provider, extras, callback)));
                } catch (RuntimeException e) {
                    call.reject("Não foi possível colocar o widget");
                }
            });
        });
    }

    /** Esvazia os widgets cuja foto saiu da galeria ou passou a ser protegida. */
    @PluginMethod
    public void clear(PluginCall call) {
        JSArray ids = call.getArray("ids", new JSArray());
        executor.execute(() -> {
            for (int i = 0; i < ids.length(); i++) Widgets.clear(getContext(), ids.optInt(i, NONE));
            call.resolve();
        });
    }

    @PluginMethod
    public void takeEdit(PluginCall call) {
        JSObject r = new JSObject();
        if (pendingEdit != NONE) r.put("id", pendingEdit);
        pendingEdit = NONE;
        call.resolve(r);
    }
}
