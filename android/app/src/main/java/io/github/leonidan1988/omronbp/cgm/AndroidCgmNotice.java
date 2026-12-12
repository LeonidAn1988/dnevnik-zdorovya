package io.github.leonidan1988.omronbp.cgm;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationChannelGroup;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;

import io.github.leonidan1988.omronbp.MainActivity;
import io.github.leonidan1988.omronbp.R;

/** One local, technical notice for the single active source. No data or owner in the intent. */
final class AndroidCgmNotice implements CgmNotice {
    // Capacitor inspects delivered notifications by numeric ID, even when they have a tag.
    // Stay above dose, snooze and sound previews (including IDs 40_000_002..40_000_007).
    private static final int ID = 50_000_001;
    private static final String TAG = "sync-gap";
    private static final String CHANNEL = "omron-sync-v1";
    private final Context app;

    AndroidCgmNotice(Context context) {
        app = context.getApplicationContext();
    }

    /** Read-only. A missing channel can be created on the first authorised post. */
    @Override
    public String availability() {
        try {
            return check(app.getSystemService(NotificationManager.class), false);
        } catch (SecurityException denied) {
            return "denied";
        } catch (RuntimeException unavailable) {
            return "unavailable";
        }
    }

    private String check(NotificationManager manager, boolean requireChannel) {
        if (manager == null) return "unavailable";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                app.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            return "denied";
        }
        if (!manager.areNotificationsEnabled()) return "denied";
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && manager.areNotificationsPaused()) {
            return "unavailable";
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = manager.getNotificationChannel(CHANNEL);
            if (channel == null) return requireChannel ? "unavailable" : "ready";
            if (channel.getImportance() == NotificationManager.IMPORTANCE_NONE) return "channel-disabled";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && channel.getGroup() != null) {
                NotificationChannelGroup group = manager.getNotificationChannelGroup(channel.getGroup());
                if (group == null) return "unavailable";
                if (group.isBlocked()) return "channel-disabled";
            }
        }
        return "ready";
    }

    @SuppressWarnings("deprecation") // API 24–25 have no channels.
    private Notification.Builder builder(NotificationManager manager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return new Notification.Builder(app).setDefaults(Notification.DEFAULT_SOUND);
        }
        if (manager.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(CHANNEL,
                    "Перерывы в синхронизации", NotificationManager.IMPORTANCE_DEFAULT);
            channel.setShowBadge(false);
            manager.createNotificationChannel(channel);
        }
        return new Notification.Builder(app, CHANNEL);
    }

    @Override
    public String post(long expiresAt) {
        long started = System.currentTimeMillis();
        if (expiresAt <= started) return "expired";
        try {
            NotificationManager manager = app.getSystemService(NotificationManager.class);
            String status = check(manager, false);
            if (!"ready".equals(status)) return status;

            Intent open = new Intent(app, MainActivity.class)
                    .setAction(app.getPackageName() + ".OPEN_DIARY")
                    .setPackage(app.getPackageName())
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            PendingIntent tap = PendingIntent.getActivity(app, ID, open, PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder notice = builder(manager)
                    .setSmallIcon(R.drawable.ic_stat_omron)
                    .setContentTitle("Новые данные не поступили")
                    .setContentText("Проверьте связь в приложении устройства.")
                    .setContentIntent(tap)
                    .setCategory(Notification.CATEGORY_STATUS)
                    .setVisibility(Notification.VISIBILITY_SECRET)
                    .setLocalOnly(true)
                    .setAutoCancel(true)
                    .setOnlyAlertOnce(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                notice.setAllowSystemGeneratedContextualActions(false);
            }

            long now = System.currentTimeMillis();
            if (now < started || now >= expiresAt) return "expired";
            // The caller must also cancel on expiry, including on API 24–25.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) notice.setTimeoutAfter(expiresAt - now);
            Notification built = notice.build();
            // System calls above may block, or the user's permission may have changed.
            status = check(manager, true);
            if (!"ready".equals(status)) return status;
            long beforeNotify = System.currentTimeMillis();
            if (beforeNotify < now || beforeNotify >= expiresAt) return "expired";
            manager.notify(TAG, ID, built);
            return "submitted"; // The OS call returned. This does not confirm display or sound.
        } catch (SecurityException denied) {
            return "denied";
        } catch (RuntimeException failure) {
            return "failed";
        }
    }

    @Override
    public boolean cancel() {
        try {
            NotificationManager manager = app.getSystemService(NotificationManager.class);
            if (manager == null) return false;
            manager.cancel(TAG, ID);
            return true;
        } catch (RuntimeException failure) {
            return false;
        }
    }
}
