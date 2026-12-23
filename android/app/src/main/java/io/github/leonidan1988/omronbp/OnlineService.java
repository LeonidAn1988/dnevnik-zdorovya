package io.github.leonidan1988.omronbp;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Base64;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;

/**
 * An explicitly started, non-restartable foreground data transfer. The service and the
 * Capacitor plugin use the main thread for lease ownership. Only the worker does I/O.
 * The launch and stop intents contain a random lifecycle marker, never the channel ID.
 */
public final class OnlineService extends Service {
    private static final String CHANNEL = "omron-online-v1";
    private static final int NOTICE = 50_000_002;
    private static final int PERIOD = 15_000;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private static OnlineTransfer current;
    private static OnlineTransfer.Status last = new OnlineTransfer.Status(false, null, 0, 0, null);
    private static Consumer<OnlineTransfer.Status> onStart;
    private static String marker;

    private OnlineTransfer mine;
    private boolean showingOffline;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Handler timer = new Handler(Looper.getMainLooper());
    private final OnlineRelay relay = new OnlineRelay(new OnlineRelay.Codec() {
        private static final int FLAGS = Base64.NO_PADDING | Base64.NO_WRAP | Base64.URL_SAFE;
        public String encode(byte[] bytes) { return Base64.encodeToString(bytes, FLAGS); }
        public byte[] decode(String text) { return Base64.decode(text, FLAGS); }
    }, url -> (HttpsURLConnection) url.openConnection());

    private static OnlineTransfer.Status state(OnlineTransfer transfer) {
        return transfer.status(System.currentTimeMillis(), SystemClock.elapsedRealtime());
    }

    private static boolean allowed(Context context, boolean create) {
        try {
            if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) return false;
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            if (manager == null || !manager.areNotificationsEnabled()) return false;
            if (Build.VERSION.SDK_INT >= 29 && manager.areNotificationsPaused()) return false;
            if (Build.VERSION.SDK_INT < 26) return true;
            if (create && manager.getNotificationChannel(CHANNEL) == null) {
                NotificationChannel channel = new NotificationChannel(CHANNEL, "Фоновый обмен",
                        NotificationManager.IMPORTANCE_LOW);
                channel.setShowBadge(false);
                manager.createNotificationChannel(channel);
            }
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
            return channel != null && channel.getImportance() != NotificationManager.IMPORTANCE_NONE;
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    static void start(Context context, OnlineTransfer transfer, Consumer<OnlineTransfer.Status> reply) {
        if (current != null) {
            // A second command cannot extend the lease or retarget it.
            stop(context, "blocked");
            transfer.stop("blocked");
            reply.accept(state(transfer));
            return;
        }
        if (!allowed(context, true)) {
            transfer.stop("notifications");
            last = state(transfer);
            reply.accept(last);
            return;
        }
        current = transfer;
        marker = UUID.randomUUID().toString();
        onStart = reply;
        try {
            Context app = context.getApplicationContext();
            Intent start = new Intent(app, OnlineService.class).setAction("start." + marker);
            ContextCompat.startForegroundService(app, start);
            MAIN.postDelayed(() -> {
                if (transfer == current && onStart != null) stop(app, "blocked");
            }, 5000);
        } catch (RuntimeException unavailable) {
            stop(context, "blocked");
        }
    }

    private static void answer(OnlineTransfer.Status status) {
        Consumer<OnlineTransfer.Status> reply = onStart;
        onStart = null;
        if (reply != null) reply.accept(status);
    }

    static void background(boolean value) {
        if (current != null) current.background(value);
    }

    static OnlineTransfer.Status update(Context context, OnlineTransfer.Input input) {
        if (current != null) current.update(input);
        return status(context);
    }

    static OnlineTransfer.Status status(Context context) {
        if (current == null) return last;
        OnlineTransfer.Status result = state(current);
        if (!result.active()) return stop(context, result.error());
        if (!allowed(context, false)) return stop(context, "notifications");
        return result;
    }

    static OnlineTransfer.Status stop(Context context, String reason) {
        if (current == null) {
            if (reason != null) last = new OnlineTransfer.Status(false, last.id(), last.revision(), 0, reason);
            return last;
        }
        finish(reason);
        context.stopService(new Intent(context, OnlineService.class));
        return last;
    }

    private static void finish(String reason) {
        current.stop(reason);
        last = state(current);
        current = null;
        marker = null;
        answer(last);
    }

    private Notification notice(boolean offline) {
        Intent end = new Intent(this, OnlineService.class).setAction("stop." + marker);
        PendingIntent stop = PendingIntent.getService(this, NOTICE, end, PendingIntent.FLAG_IMMUTABLE);
        Intent open = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, NOTICE, open, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_omron)
                .setContentTitle("Фоновый обмен включён")
                .setContentText(offline ? "Нет связи. Повторим отправку автоматически." : "Обмен с другим устройством")
                .setContentIntent(tap)
                .addAction(0, "Остановить фон", stop)
                .setDeleteIntent(stop)
                .setOnlyAlertOnce(true)
                .setVisibility(NotificationCompat.VISIBILITY_SECRET)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
                .setOngoing(true)
                .setLocalOnly(true)
                .build();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (current == null) {
            stopSelf(startId);
        } else if (("stop." + marker).equals(action)) {
            stop(this, null);
        } else if (("start." + marker).equals(action) && current != mine) {
            mine = current;
            try {
                showingOffline = false;
                ServiceCompat.startForeground(this, NOTICE, notice(false), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
                OnlineTransfer.Status result = status(this);
                if (result.active()) {
                    answer(result);
                    tick();
                }
            } catch (RuntimeException unavailable) {
                stop(this, "blocked");
            }
        }
        return START_NOT_STICKY;
    }

    private boolean refreshNotice() {
        OnlineTransfer.Status result = status(this);
        if (!result.active()) return false;
        boolean offline = "network".equals(result.error());
        if (offline != showingOffline) {
            try {
                getSystemService(NotificationManager.class).notify(NOTICE, notice(offline));
                showingOffline = offline;
            } catch (RuntimeException unavailable) {
                stop(this, "notifications");
                return false;
            }
        }
        return true;
    }

    private void tick() {
        OnlineTransfer session = mine;
        if (session != current || !refreshNotice()) return;
        OnlineTransfer.Attempt attempt = session.begin(System.currentTimeMillis(), SystemClock.elapsedRealtime());
        if (attempt == null) {
            if (status(this).active()) schedule(session);
            return;
        }
        Runnable timeout = () -> {
            if (session == current) stop(this, "network");
        };
        timer.postDelayed(timeout, 12_000);
        worker.execute(() -> {
            String error = relay.publish(attempt, System.currentTimeMillis(), () ->
                    session.valid(attempt, System.currentTimeMillis(), SystemClock.elapsedRealtime()) && allowed(this, false));
            session.finish(attempt, error);
            timer.post(() -> {
                timer.removeCallbacks(timeout);
                if (session == current && refreshNotice()) schedule(session);
            });
        });
    }

    private void schedule(OnlineTransfer session) {
        long left = state(session).expiresAt() - System.currentTimeMillis();
        timer.postDelayed(() -> {
            if (session == current) tick();
        }, Math.min(PERIOD, Math.max(0, left)));
    }

    @Override public void onTimeout(int startId, int fgsType) {
        if (mine != null && current == mine) finish("expired");
        stopSelf();
    }

    @Override public void onDestroy() {
        if (mine != null && mine == current) finish("blocked");
        timer.removeCallbacksAndMessages(null);
        worker.shutdownNow();
        // disconnect() can block. Consent has already been cleared synchronously.
        new Thread(relay::cancel, "online-cancel").start();
        stopForeground(STOP_FOREGROUND_REMOVE);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
