package com.dreamview.media;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

/**
 * Widget da tela inicial. Há uma entrada por tamanho na lista do aparelho, todas com o mesmo comportamento.
 * Os nomes das classes ficam gravados na tela inicial da pessoa: renomear uma delas apaga os widgets em uso.
 */
public abstract class AeroWidget extends AppWidgetProvider {

    static final String ACTION_PINNED = "com.dreamview.media.WIDGET_PINNED";
    static final String EXTRA_DRAFT = "draft";

    public static final class Size1x1 extends AeroWidget {}

    public static final class Size2x1 extends AeroWidget {}

    public static final class Size2x2 extends AeroWidget {}

    public static final class Size4x2 extends AeroWidget {}

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!ACTION_PINNED.equals(intent.getAction())) {
            super.onReceive(context, intent);
            return;
        }
        int id = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        if (id != AppWidgetManager.INVALID_APPWIDGET_ID) Widgets.adoptDraft(context, id, intent.getStringExtra(EXTRA_DRAFT));
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        for (int id : ids) {
            Widgets.show(context, id);
            if (Widgets.unfinished(context, id)) WidgetRenderJob.schedule(context, id, 0);
        }
    }

    /** Chega ao colocar o widget e a cada vez que a pessoa arrasta as bordas dele. */
    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options) {
        Widgets.resized(context, id);
    }

    @Override
    public void onDeleted(Context context, int[] ids) {
        for (int id : ids) Widgets.forget(context, id);
    }
}
