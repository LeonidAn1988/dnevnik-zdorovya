package io.github.leonidan1988.omronbp.cgm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Only the diary's explicit timer may wake this receiver. There is no external source input. */
public final class CgmWakeReceiver extends BroadcastReceiver {
    private static final ExecutorService WORKER = Executors.newSingleThreadExecutor();

    @Override public void onReceive(Context context, Intent intent) {
        long generation = AndroidCgmTimer.generation(intent);
        if (generation <= 0) return;
        Context app = context.getApplicationContext();
        PendingResult result = goAsync();
        WORKER.execute(() -> {
            try { check(app, generation); }
            finally { result.finish(); }
        });
    }

    /** In particular, re-evaluate deadlines on the first foreground visit after a reboot. */
    public static void resumeIfConfigured(Context context) {
        Context app = context.getApplicationContext();
        WORKER.execute(() -> check(app, 0));
    }

    private static void check(Context app, long generation) {
        AndroidCgmNotice notice = new AndroidCgmNotice(app);
        try {
            // No CGM file, channel or alarm is created on a normal diary launch.
            if (!AndroidCgmSql.location(app).isFile()) return;
            try (CgmSql db = new AndroidCgmSql(app)) {
                // No provider has passed identity and owner verification yet. Fail closed even
                // if a database is copied into the app. No binding or opt-in via activity extras.
                CgmSync sync = new CgmSync(db, System::currentTimeMillis, binding -> false, notice,
                        new AndroidCgmTimer(app));
                sync.tick(generation == 0 ? sync.epoch() : generation);
            }
        } catch (RuntimeException failure) {
            // Never leak native database errors or leave an unverified status on screen.
            notice.cancel();
        }
    }
}
