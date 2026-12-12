package io.github.leonidan1988.omronbp.cgm;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;

/** One replaceable, inexact wake-up. The receiver rechecks the durable state and deadline. */
final class AndroidCgmTimer implements CgmSync.Timer {
    private static final String ACTION = "io.github.leonidan1988.omronbp.CHECK_SYNC";
    private static final String GENERATION = "generation";
    private static final int REQUEST = 50_000_002;
    private static final long MAX_GENERATION = 9_007_199_254_740_991L;
    private final Context app;

    AndroidCgmTimer(Context context) {
        app = context.getApplicationContext();
    }

    @Override
    public boolean replace(long generation, long at) {
        if (at < 0 || generation < 0 || generation > MAX_GENERATION || (at != 0 && generation == 0)) {
            return false;
        }
        try {
            AlarmManager alarms = app.getSystemService(AlarmManager.class);
            if (alarms == null) return false;
            Intent wake = new Intent(app, CgmWakeReceiver.class).setAction(ACTION).setPackage(app.getPackageName());
            PendingIntent previous = PendingIntent.getBroadcast(app, REQUEST, wake,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_NO_CREATE);
            if (previous != null) {
                alarms.cancel(previous);
                previous.cancel();
            }
            if (at == 0) return true;

            // Extras are not part of PendingIntent identity. Never update an old token in place
            // with a new generation, even if a callback from it is already in flight.
            wake.putExtra(GENERATION, generation);
            PendingIntent check = PendingIntent.getBroadcast(app, REQUEST, wake,
                    PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_CANCEL_CURRENT);
            alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, check);
            return true;
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    static long generation(Intent intent) {
        if (intent == null || !ACTION.equals(intent.getAction())) return -1;
        ComponentName target = intent.getComponent();
        if (target == null || !CgmWakeReceiver.class.getName().equals(target.getClassName())
                || !target.getPackageName().equals(intent.getPackage())) return -1;
        try {
            long value = intent.getLongExtra(GENERATION, -1);
            return value > 0 && value <= MAX_GENERATION ? value : -1;
        } catch (RuntimeException malformed) {
            return -1;
        }
    }
}
