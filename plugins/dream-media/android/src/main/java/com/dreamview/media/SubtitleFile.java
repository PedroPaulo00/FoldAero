package com.dreamview.media;

import android.content.Context;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import androidx.media3.common.MimeTypes;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;

/**
 * Legenda escolhida pela pessoa, copiada em UTF-8 para o cache do app. O formato vem do conteúdo, e não da
 * extensão, e legendas antigas em Windows-1252 (comuns em português) são convertidas para os acentos saírem certos.
 */
final class SubtitleFile {

    private static final int MAX_BYTES = 8 * 1024 * 1024;

    final File file;
    final String name;

    private SubtitleFile(File file, String name) {
        this.file = file;
        this.name = name;
    }

    static String mimeOf(File file) {
        String n = file.getName();
        return n.endsWith(".vtt") ? MimeTypes.TEXT_VTT : n.endsWith(".ssa") ? MimeTypes.TEXT_SSA : MimeTypes.APPLICATION_SUBRIP;
    }

    /** Devolve null se o arquivo não puder ser lido ou não for uma legenda. */
    static SubtitleFile read(Context context, Uri uri) {
        try {
            String text = decode(bytes(context, uri));
            String extension = text.startsWith("WEBVTT") ? ".vtt" : text.contains("[Script Info]") ? ".ssa" : text.contains("-->") ? ".srt" : null;
            if (extension == null) return null;
            File file = File.createTempFile("legenda", extension, context.getCacheDir());
            try (OutputStream out = new FileOutputStream(file)) {
                out.write(text.getBytes(StandardCharsets.UTF_8));
            }
            return new SubtitleFile(file, nameOf(context, uri));
        } catch (IOException | RuntimeException e) {
            return null;
        }
    }

    private static byte[] bytes(Context context, Uri uri) throws IOException {
        try (InputStream in = context.getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("sem acesso");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16 * 1024];
            for (int n; (n = in.read(buf)) > 0;) {
                out.write(buf, 0, n);
                if (out.size() > MAX_BYTES) throw new IOException("grande demais para uma legenda");
            }
            return out.toByteArray();
        }
    }

    private static String decode(byte[] b) {
        String text;
        if (b.length > 1 && b[0] == (byte) 0xFF && b[1] == (byte) 0xFE) text = new String(b, StandardCharsets.UTF_16LE);
        else if (b.length > 1 && b[0] == (byte) 0xFE && b[1] == (byte) 0xFF) text = new String(b, StandardCharsets.UTF_16BE);
        else {
            try {
                text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(b)).toString();
            } catch (CharacterCodingException e) {
                text = new String(b, Charset.forName("windows-1252"));
            }
        }
        return text.startsWith("\uFEFF") ? text.substring(1) : text;
    }

    private static String nameOf(Context context, Uri uri) {
        try (Cursor c = context.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (RuntimeException ignored) {
            // sem nome: usa o texto padrão
        }
        return "Legenda";
    }
}
