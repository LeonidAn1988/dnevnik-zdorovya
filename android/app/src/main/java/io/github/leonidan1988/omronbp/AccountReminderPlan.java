package io.github.leonidan1988.omronbp;

import android.app.AlarmManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.capacitorjs.plugins.localnotifications.LocalNotification;
import com.capacitorjs.plugins.localnotifications.LocalNotificationManager;
import com.capacitorjs.plugins.localnotifications.NotificationStorage;
import com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher;
import com.getcapacitor.CapConfig;
import com.getcapacitor.JSObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.BooleanSupplier;
import org.json.JSONObject;

/** Same scheduler and reboot store as the foreground Capacitor plugin, without
 * an Activity, permission prompts, a JS bridge, or access to the account key. */
final class AccountReminderPlan {
    static boolean apply(Context context, String json, BooleanSupplier isCurrent) {
        try {
            if (!isCurrent.getAsBoolean()) return false;
            NotificationStorage storage = new NotificationStorage(context);
            LocalNotificationManager manager = new LocalNotificationManager(storage, null, context,
                    CapConfig.loadDefault(context));
            AlarmManager alarms = context.getSystemService(AlarmManager.class);
            NotificationManager notifications = context.getSystemService(NotificationManager.class);
            List<JSONObject> saved = new ArrayList<>();
            for (String id : storage.getSavedNotificationIds()) {
                JSONObject row = storage.getSavedNotificationAsJSObject(id);
                if (row == null || !id.equals(Integer.toString(row.getInt("id")))) return false;
                saved.add(row);
            }
            boolean exact = Build.VERSION.SDK_INT < Build.VERSION_CODES.S || alarms.canScheduleExactAlarms();
            AccountReminderDiff diff = new AccountReminderDiff(new JSONObject(json), saved,
                    manager.currentlyVisibleIds(), System.currentTimeMillis(), exact);
            List<LocalNotification> toSchedule = new ArrayList<>();
            for (JSONObject item : diff.schedule) {
                toSchedule.add(LocalNotification.Companion.buildNotificationFromJSObject(new JSObject(item.toString())));
            }
            for (int id : diff.cancel) {
                if (!isCurrent.getAsBoolean()) return false;
                cancel(context, alarms, notifications, storage, id);
            }
            if (toSchedule.isEmpty()) return true;
            // Channels are managed solely by the normal settings screen.
            // Never fabricate one or enable permissions from the background.
            if (!manager.areNotificationsEnabled() || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    && notifications.getNotificationChannel(diff.channel) == null)) return false;

            for (LocalNotification notification : toSchedule) {
                if (!isCurrent.getAsBoolean()) return false;
                int id = notification.getId();
                if (diff.times.get(id) <= System.currentTimeMillis()) continue;
                List<LocalNotification> single = Collections.singletonList(notification);
                if (manager.schedule(null, single) == null) return false;
                // Keep the reboot store aligned even when Android interrupts the job.
                storage.appendNotifications(single);
            }
            return true;
        } catch (Exception unavailable) {
            // Notification payloads may contain medical data. Do not log them.
            return false;
        }
    }

    // Mirrors the installed plugin's private cancelTimerForNotification. Calling
    // cancelAll would also cancel measurements, tests and requested snoozes.
    private static void cancel(Context context, AlarmManager alarms, NotificationManager notifications,
                               NotificationStorage storage, int id) {
        int flags = PendingIntent.FLAG_NO_CREATE;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) flags |= PendingIntent.FLAG_MUTABLE;
        PendingIntent pending = PendingIntent.getBroadcast(context, id,
                new Intent(context, TimedNotificationPublisher.class), flags);
        if (pending != null) {
            alarms.cancel(pending);
            pending.cancel();
        }
        notifications.cancel(id);
        storage.deleteNotification(Integer.toString(id));
    }
}
