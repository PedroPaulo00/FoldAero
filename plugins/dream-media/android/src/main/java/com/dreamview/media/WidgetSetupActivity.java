package com.dreamview.media;

import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.Intent;
import android.os.Bundle;

/** A tela inicial pede para configurar um widget: confirma na hora e leva para a tela de widgets do app. */
public class WidgetSetupActivity extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        int id = getIntent().getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID);
        if (id != AppWidgetManager.INVALID_APPWIDGET_ID) {
            setResult(RESULT_OK, new Intent().putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, id));
            // Colocado pelo próprio app, o widget já vem configurado
            Intent edit = Widgets.pinning() ? null : Widgets.editIntent(this, id);
            if (edit != null) startActivity(edit);
        }
        finish();
    }
}
