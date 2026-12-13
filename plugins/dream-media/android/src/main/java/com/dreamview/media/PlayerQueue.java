package com.dreamview.media;

import android.net.Uri;
import java.util.List;

/**
 * Vídeos que o player percorre. Fica em memória porque uma lista longa não cabe em um Intent; se o sistema
 * encerrar o app, o player continua só no vídeo atual, guardado no próprio estado dele.
 */
final class PlayerQueue {

    static final class Item {
        final Uri uri;
        final String title;
        final String key;
        final boolean guarded;

        Item(Uri uri, String title, String key, boolean guarded) {
            this.uri = uri;
            this.title = title;
            this.key = key;
            this.guarded = guarded;
        }
    }

    static List<Item> items;
    static int index;

    private PlayerQueue() {}

    static synchronized void set(List<Item> list, int at) {
        items = list;
        index = Math.max(0, Math.min(at, list.size() - 1));
    }

    static synchronized String currentKey() {
        return items == null || index >= items.size() ? null : items.get(index).key;
    }
}
