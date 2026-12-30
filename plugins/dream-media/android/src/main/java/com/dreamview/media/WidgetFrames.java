package com.dreamview.media;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import java.io.File;
import java.io.FileNotFoundException;
import java.util.List;

/**
 * Entrega à tela inicial os quadros prontos dos widgets, só para leitura. O endereço traz um código aleatório por
 * desenho, que apenas a tela inicial recebe; não há listagem nem consulta.
 */
public class WidgetFrames extends ContentProvider {

    static Uri uri(android.content.Context context, String token, int frame) {
        return new Uri.Builder().scheme("content").authority(context.getPackageName() + ".widgetframes").appendPath(token).appendPath(frame + ".webp").build();
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        List<String> seg = uri.getPathSegments();
        if (!"r".equals(mode) || seg.size() != 2 || !seg.get(0).matches(Widgets.TOKEN) || !seg.get(1).matches("\\d{1,3}\\.webp")) {
            throw new FileNotFoundException();
        }
        return ParcelFileDescriptor.open(new File(Widgets.frameDir(getContext(), seg.get(0)), seg.get(1)), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    @Override
    public String getType(Uri uri) {
        return "image/webp";
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] args) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] args) {
        return 0;
    }
}
