package com.dreamview.media;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

/**
 * Recebe os arquivos que outros apps pedem para abrir e repassa para a tela principal, sem interface própria.
 * O repasse usa o mesmo Intent do ícone do app: assim, tocar no ícone depois disso volta para a tarefa como
 * ela está, em vez de abrir outra tela principal ou fechar o vídeo em andamento.
 */
public class OpenActivity extends Activity {

    static final String EXTRA_URI = "com.dreamview.media.OPEN_URI";
    static final String EXTRA_TYPE = "com.dreamview.media.OPEN_TYPE";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent source = getIntent();
        Uri uri = source.getData();
        Intent main = getPackageManager().getLaunchIntentForPackage(getPackageName());
        if (uri != null && main != null) {
            main.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            main.putExtra(EXTRA_URI, uri.toString());
            main.putExtra(EXTRA_TYPE, source.getType());
            if ("content".equals(uri.getScheme())) main.setClipData(ClipData.newRawUri("", uri));
            startActivity(main);
        }
        finish();
    }
}
