package com.dreamview.media;

import android.content.Context;
import android.net.Uri;
import androidx.annotation.OptIn;
import androidx.media3.common.C;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSourceException;
import androidx.media3.datasource.DataSpec;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.TransferListener;
import java.io.IOException;

/** Entrega ao player os arquivos como são, menos o .avi sem índice, que vai com um índice montado na hora. */
@OptIn(markerClass = UnstableApi.class)
final class AviDataSource implements DataSource {

    static final class Factory implements DataSource.Factory {
        private final Context context;
        private final DataSource.Factory normal;
        private Uri checked;
        private AviFile.Repaired repaired;

        Factory(Context context) {
            this.context = context.getApplicationContext();
            normal = new DefaultDataSource.Factory(this.context);
        }

        @Override
        public DataSource createDataSource() {
            return new AviDataSource(this, normal.createDataSource());
        }

        /** O player reabre o arquivo a cada salto: a verificação é feita uma vez por vídeo. */
        private synchronized AviFile.Repaired repairedOf(Uri uri) {
            if (uri.equals(checked)) return repaired;
            checked = uri;
            repaired = null;
            try (AviFile avi = AviFile.open(context, uri)) {
                if (avi != null) repaired = avi.repair();
            } catch (IOException | RuntimeException e) {
                // não deu para recuperar: segue o arquivo original
            }
            return repaired;
        }
    }

    private final Factory factory;
    private final DataSource normal;
    private AviFile.Repaired repaired;
    private AviFile file;
    private Uri uri;
    private long at, left;

    private AviDataSource(Factory factory, DataSource normal) {
        this.factory = factory;
        this.normal = normal;
    }

    @Override
    public void addTransferListener(TransferListener listener) {
        normal.addTransferListener(listener);
    }

    @Override
    public long open(DataSpec spec) throws IOException {
        repaired = factory.repairedOf(spec.uri);
        if (repaired == null) return normal.open(spec);
        uri = spec.uri;
        file = AviFile.open(factory.context, uri);
        if (file == null) throw new DataSourceException(PlaybackException.ERROR_CODE_IO_FILE_NOT_FOUND);
        long total = repaired.bodyEnd + repaired.tail.length;
        if (spec.position > total) throw new DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE);
        at = spec.position;
        left = spec.length == C.LENGTH_UNSET ? total - at : Math.min(spec.length, total - at);
        return left;
    }

    @Override
    public int read(byte[] target, int offset, int length) throws IOException {
        if (repaired == null) return normal.read(target, offset, length);
        if (length == 0) return 0;
        if (left == 0) return C.RESULT_END_OF_INPUT;
        int n = (int) Math.min(length, left);
        if (at < repaired.head.length) {
            n = (int) Math.min(n, repaired.head.length - at);
            System.arraycopy(repaired.head, (int) at, target, offset, n);
        } else if (at < repaired.bodyEnd) {
            n = file.readBody(at, target, offset, (int) Math.min(n, repaired.bodyEnd - at));
            if (n < 0) throw new DataSourceException(PlaybackException.ERROR_CODE_IO_UNSPECIFIED); // o arquivo encolheu
        } else {
            System.arraycopy(repaired.tail, (int) (at - repaired.bodyEnd), target, offset, n);
        }
        at += n;
        left -= n;
        return n;
    }

    @Override
    public Uri getUri() {
        return repaired == null ? normal.getUri() : uri;
    }

    @Override
    public void close() throws IOException {
        if (repaired == null) {
            normal.close();
            return;
        }
        if (file != null) file.close();
        file = null;
        uri = null;
    }
}
