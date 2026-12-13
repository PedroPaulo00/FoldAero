package com.dreamview.media;

import android.app.Activity;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

/** Intercepta as rotas de mídia do FoldAero e deixa o resto com o servidor do Capacitor. */
class DreamWebViewClient extends BridgeWebViewClient {

    private final DreamMediaPlugin plugin;

    DreamWebViewClient(Bridge bridge, DreamMediaPlugin plugin) {
        super(bridge);
        this.plugin = plugin;
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        String path = request.getUrl().getPath();
        if (path != null && path.startsWith("/_dv_")) {
            WebResourceResponse response = plugin.serve(request);
            if (response != null) return response;
        }
        return super.shouldInterceptRequest(view, request);
    }

    /** O processo da WebView caiu (falta de memória, por exemplo): reabre a tela em vez de encerrar o app. */
    @Override
    public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
        super.onRenderProcessGone(view, detail);
        Activity activity = plugin.getActivity();
        if (activity == null) return false;
        activity.runOnUiThread(activity::recreate);
        return true;
    }
}
