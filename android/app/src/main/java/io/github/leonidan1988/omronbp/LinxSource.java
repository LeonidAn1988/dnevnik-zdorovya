package io.github.leonidan1988.omronbp;

import android.app.Notification;
import android.app.NotificationManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.util.AtomicFile;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileDescriptor;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.Arrays;
import org.json.JSONException;
import org.json.JSONObject;

/** Serialized with account consent changes on AccountJobStore.IO. */
final class LinxSource {
    static final String PACKAGE = "com.microtech.aidexx.mgdl";
    private static boolean mustErase;
    private record Installation(int uid, String stamp) {}

    /** User confirms the current installation. Do not silently follow a
     * replacement, upgrade, account change or a new signer. */
    @SuppressWarnings("deprecation")
    private static Installation installed(Context app) {
        if (Build.VERSION.SDK_INT < 29) return null;
        try {
            PackageInfo info = app.getPackageManager().getPackageInfo(PACKAGE, PackageManager.GET_SIGNING_CERTIFICATES);
            if (!PACKAGE.equals(info.packageName) || info.applicationInfo == null || !info.applicationInfo.enabled ||
                    info.signingInfo == null || info.signingInfo.hasMultipleSigners()) return null;
            Signature[] history = info.signingInfo.getSigningCertificateHistory();
            if (history == null || history.length == 0) return null;
            String cert = LinxQueue.fingerprint(history[history.length - 1].toByteArray());
            int uid = info.applicationInfo.uid;
            return new Installation(uid, uid + "/" + info.getLongVersionCode() + "/" + info.firstInstallTime +
                    "/" + info.lastUpdateTime + "/" + cert);
        } catch (PackageManager.NameNotFoundException | RuntimeException unavailable) {
            return null;
        }
    }

    private static boolean granted(Context app) {
        if (Build.VERSION.SDK_INT < 29) return false;
        try {
            return app.getSystemService(NotificationManager.class)
                    .isNotificationListenerAccessGranted(new ComponentName(app, LinxListener.class));
        } catch (RuntimeException unavailable) {
            return false;
        }
    }

    private static boolean authorized(Context app, String device, String epoch) {
        AccountJobPlan.State state = AccountJobStore.open(app).current(epoch);
        return state != null && state.device().equals(device);
    }

    static void configure(Context app, String device, String epoch, String person, String pair) {
        clear(app);
        Installation source = installed(app);
        if (source == null || !granted(app) || !LinxListener.connected() || !authorized(app, device, epoch)) {
            throw new IllegalStateException();
        }
        save(app, new LinxQueue(device, epoch, person, pair, source.stamp(), System.currentTimeMillis()));
    }

    static void stop(Context app, String device) {
        LinxQueue q = read(app);
        if (q != null && q.device.equals(device)) clear(app);
    }

    private static LinxQueue checked(Context app, Installation source, boolean access) {
        LinxQueue q = read(app);
        if (q == null) return null;
        if (!access || source == null || !source.stamp().equals(q.install) || !authorized(app, q.device, q.epoch)) {
            clear(app);
            return null;
        }
        if (!LinxListener.connected()) return null;
        if (q.expire(System.currentTimeMillis(), SystemClock.elapsedRealtime())) save(app, q);
        return q;
    }

    private static LinxQueue current(Context app) { return checked(app, installed(app), granted(app)); }

    static JSONObject status(Context app) {
        Installation source = installed(app);
        boolean access = granted(app);
        LinxQueue q = checked(app, source, access);
        try {
            JSONObject view = new JSONObject().put("installed", source != null).put("granted", access)
                    .put("connected", LinxListener.connected()).put("enabled", q != null);
            if (q != null) {
                view.put("device", q.device).put("person", q.person).put("epoch", q.epoch).put("pair", q.pair)
                        .put("result", q.result);
                if (q.lastAt > 0) view.put("lastAt", q.lastAt);
            }
            return view;
        } catch (JSONException malformed) {
            throw new IllegalStateException();
        }
    }

    static boolean hasPending(Context app) {
        LinxQueue q = current(app);
        return q != null && q.head() != null;
    }

    static JSONObject pending(Context app, String device, String epoch) {
        LinxQueue q = current(app);
        if (q == null || !q.device.equals(device) || !q.epoch.equals(epoch) || q.head() == null) return null;
        LinxQueue.Event e = q.head();
        LinxMessage m = e.message();
        try {
            JSONObject payload = new JSONObject().put("person", q.person).put("pair", q.pair)
                    .put("postedAt", e.postedAt()).put("receivedAt", e.receivedAt())
                    .put("nonce", e.nonce()).put("alert", m.alert());
            if (m.alert().equals("none")) payload.put("value", m.value()).put("unit", m.unit());
            return payload;
        } catch (JSONException malformed) {
            throw new IllegalStateException();
        }
    }

    static void ack(Context app, String nonce) {
        LinxQueue q = current(app);
        if (q != null && q.complete(nonce, true)) save(app, q);
    }

    static void expired(Context app, String nonce) {
        LinxQueue q = current(app);
        if (q != null && q.complete(nonce, false)) save(app, q);
    }

    static boolean receive(Context app, StatusBarNotification post, long received, long elapsed) {
        Installation source = installed(app);
        LinxQueue q = checked(app, source, granted(app));
        if (q == null || source == null || source.uid() != post.getUid() ||
                !q.current(post.getPostTime(), received, System.currentTimeMillis())) return false;
        // Only here may notification content be inspected. Never inflate
        // RemoteViews, inspect actions, traverse extras or retain source text.
        Notification notification = post.getNotification();
        if (notification == null || (notification.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return false;
        Bundle extras = notification.extras;
        LinxMessage message = extras == null || extras.containsKey(Notification.EXTRA_TEXT_LINES) ||
                extras.getCharSequence(Notification.EXTRA_SUB_TEXT) != null ||
                extras.getCharSequence(Notification.EXTRA_SUMMARY_TEXT) != null ? null : LinxMessage.parse(
                extras.getCharSequence(Notification.EXTRA_TITLE), extras.getCharSequence(Notification.EXTRA_TEXT),
                extras.getCharSequence(Notification.EXTRA_BIG_TEXT));
        if (!q.offer(post.getPostTime(), received, elapsed, message)) return false;
        save(app, q);
        return message != null;
    }

    private static AtomicFile file(Context app) {
        File dir = app.getNoBackupFilesDir();
        if (dir == null) throw new IllegalStateException();
        return new AtomicFile(new File(dir, "linx-notices.bin"));
    }

    private static boolean absent(AtomicFile file) {
        for (String suffix : new String[] {"", ".bak", ".new"}) {
            try {
                Os.stat(file.getBaseFile().getPath() + suffix);
                return false;
            } catch (ErrnoException error) {
                if (error.errno != OsConstants.ENOENT) throw new IllegalStateException();
            }
        }
        return true;
    }

    private static void sync(AtomicFile file) {
        try {
            FileDescriptor fd = Os.open(file.getBaseFile().getParent(), OsConstants.O_RDONLY, 0);
            try { Os.fsync(fd); } finally { Os.close(fd); }
        } catch (ErrnoException error) {
            throw new IllegalStateException();
        }
    }

    static void clear(Context app) {
        mustErase = true;
        LinxDispatch.cancel();
        AtomicFile file = file(app);
        file.delete();
        if (!absent(file)) throw new IllegalStateException();
        sync(file);
        mustErase = false;
    }

    private static byte[] readBytes(AtomicFile file) throws IOException {
        try (FileInputStream input = file.openRead()) {
            long length = input.getChannel().size();
            if (length <= 0 || length > 4096) throw new IOException();
            byte[] bytes = new byte[(int) length];
            new DataInputStream(input).readFully(bytes);
            return bytes;
        }
    }

    private static LinxQueue read(Context app) {
        if (mustErase) clear(app);
        AtomicFile file = file(app);
        try {
            return LinxQueue.decode(readBytes(file));
        } catch (FileNotFoundException missing) {
            if (absent(file)) return null;
        } catch (IOException malformed) {
            // A partial record is never consent.
        }
        clear(app);
        return null;
    }

    private static void save(Context app, LinxQueue q) {
        AtomicFile file = file(app);
        FileOutputStream out = null;
        boolean verified = false;
        try {
            byte[] bytes = q.encode();
            out = file.startWrite();
            out.write(bytes);
            out.getFD().sync();
            file.finishWrite(out);
            out = null;
            sync(file);
            verified = Arrays.equals(bytes, readBytes(file));
            if (!verified) throw new IllegalStateException();
        } catch (IOException unavailable) {
            throw new IllegalStateException();
        } finally {
            if (!verified) {
                try { if (out != null) file.failWrite(out); }
                finally { clear(app); }
            }
        }
    }
}
