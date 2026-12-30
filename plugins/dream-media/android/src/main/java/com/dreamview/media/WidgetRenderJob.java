package com.dreamview.media;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.os.PersistableBundle;

/** Redesenha um widget fora da tela do app: os quadros de um vídeo levam mais tempo do que um aviso do sistema permite. */
public class WidgetRenderJob extends JobService {

    private static final String KEY_ID = "id";
    private static final int JOB_BASE = 71_000_000;

    /** Um pedido novo toma o lugar do anterior: arrastar as bordas gera vários avisos seguidos. */
    static void schedule(Context context, int id, long delayMs) {
        PersistableBundle extras = new PersistableBundle();
        extras.putInt(KEY_ID, id);
        JobInfo job = new JobInfo.Builder(JOB_BASE + id, new ComponentName(context, WidgetRenderJob.class))
            .setExtras(extras)
            .setMinimumLatency(delayMs)
            .setOverrideDeadline(delayMs + 1500)
            .build();
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler != null) scheduler.schedule(job);
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        int id = params.getExtras().getInt(KEY_ID);
        new Thread(() -> {
            Widgets.render(getApplicationContext(), id);
            jobFinished(params, false);
        }, "widget-" + id).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
