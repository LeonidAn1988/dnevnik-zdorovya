package io.github.leonidan1988.omronbp;

import android.content.Context;
import android.os.Build;
import android.os.Process;
import android.os.SystemClock;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;

/** Receives new posts only. No history, cancellation or actions on notifications. */
public final class LinxListener extends NotificationListenerService {
    private static volatile LinxListener active;
    static boolean connected() { return active != null; }

    @Override public void onListenerConnected() {
        if (Build.VERSION.SDK_INT < 29) return;
        active = this;
        Context app = getApplicationContext();
        AccountJobStore.IO.execute(() -> {
            try {
                if (active == this && LinxSource.hasPending(app)) LinxDispatch.ready(app);
            } catch (RuntimeException unavailable) {
                LinxDispatch.cancel();
            }
        });
    }

    private void closeListener() {
        if (active != this) return;
        active = null;
        Context app = getApplicationContext();
        AccountJobStore.IO.execute(() -> {
            try { LinxSource.clear(app); }
            catch (RuntimeException unavailable) { LinxDispatch.cancel(); }
        });
    }

    @Override public void onListenerDisconnected() { closeListener(); }

    @Override public void onDestroy() {
        closeListener();
        super.onDestroy();
    }

    @Override public void onNotificationPosted(StatusBarNotification post) {
        if (active != this || Build.VERSION.SDK_INT < 29 || post == null ||
                !LinxSource.PACKAGE.equals(post.getPackageName()) || !LinxSource.PACKAGE.equals(post.getOpPkg()) ||
                !Process.myUserHandle().equals(post.getUser())) return;
        long received = System.currentTimeMillis(), elapsed = SystemClock.elapsedRealtime();
        Context app = getApplicationContext();
        AccountJobStore.IO.execute(() -> {
            if (active != this) return;
            try {
                if (LinxSource.receive(app, post, received, elapsed)) LinxDispatch.ready(app);
            } catch (RuntimeException unavailable) {
                // Storage or authorization may be unavailable. Never log the payload.
            }
        });
    }
}
