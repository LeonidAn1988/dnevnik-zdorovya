// Compile the actual notice and wake-up adapters against a small JVM substitute for Android.
// No emulator, broadcasts, notification service or real user data are accessed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const src = join(root, 'android/app/src/main/java/io/github/leonidan1988/omronbp/cgm')
const fake = {
  Manifest: 'package android; public class Manifest { public static class permission { public static final String POST_NOTIFICATIONS="post"; } }',
  Build: `package android.os;
    public class Build {
      public static class VERSION { public static int SDK_INT; }
      public static class VERSION_CODES { public static final int O=26, P=28, Q=29, TIRAMISU=33; }
    }`,
  PackageManager: 'package android.content.pm; public class PackageManager { public static final int PERMISSION_GRANTED=0; }',
  Context: `package android.content;
    import android.app.*;
    public class Context {
      public NotificationManager manager = new NotificationManager();
      public AlarmManager alarms = new AlarmManager();
      public boolean granted = true;
      public String getPackageName() { return "test.diary"; }
      public Context getApplicationContext() { return this; }
      public <T> T getSystemService(Class<T> type) { return type.cast(type==AlarmManager.class ? alarms : manager); }
      public int checkSelfPermission(String perm) {
        assert android.os.Build.VERSION.SDK_INT >= 33 && "post".equals(perm);
        return granted ? 0 : -1;
      }
    }`,
  ComponentName: 'package android.content; public record ComponentName(String getPackageName,String getClassName) {}',
  Intent: `package android.content;
    public class Intent {
      public static final int FLAG_ACTIVITY_NEW_TASK=1, FLAG_ACTIVITY_SINGLE_TOP=2;
      public String pkg, action;
      public Class<?> target;
      public ComponentName component;
      public java.util.Map<String,Long> extras = new java.util.HashMap<>();
      public Intent(Context app, Class<?> target) {
        this.target = target; component = new ComponentName(app.getPackageName(), target.getName());
      }
      public String getPackage() { return pkg; }
      public String getAction() { return action; }
      public ComponentName getComponent() { return component; }
      public Intent putExtra(String key,long value) { extras.put(key,value); return this; }
      public long getLongExtra(String key,long fallback) { return extras.getOrDefault(key,fallback); }
      public Intent setPackage(String p) { pkg = p; return this; }
      public Intent setAction(String a) { action = a; return this; }
      public Intent addFlags(int flags) { return this; }
    }`,
  PendingIntent: `package android.app;
    import android.content.*;
    public record PendingIntent(int code, Intent intent, int flags) {
      public static final int FLAG_IMMUTABLE=1, FLAG_NO_CREATE=2, FLAG_CANCEL_CURRENT=4;
      public static PendingIntent token;
      public static PendingIntent getActivity(Context app,int code,Intent intent,int flags) {
        return new PendingIntent(code,intent,flags);
      }
      public static PendingIntent getBroadcast(Context app,int code,Intent intent,int flags) {
        assert code==50_000_002 && intent.pkg.equals(app.getPackageName()) && intent.target.getSimpleName().equals("CgmWakeReceiver");
        assert (flags & FLAG_IMMUTABLE)!=0;
        if ((flags & FLAG_NO_CREATE)!=0) return token;
        assert (flags & FLAG_CANCEL_CURRENT)!=0 && intent.extras.size()==1;
        return token=new PendingIntent(code,intent,flags);
      }
      public void cancel() { assert this==token; token=null; }
    }`,
  AlarmManager: `package android.app;
    public class AlarmManager {
      public static final int RTC_WAKEUP=0;
      public long deadline;
      public PendingIntent scheduled;
      public boolean fail, failCancel;
      public void setAndAllowWhileIdle(int type, long at, PendingIntent wake) {
        assert type==RTC_WAKEUP && scheduled==null && wake==PendingIntent.token;
        if (fail) throw new IllegalStateException();
        deadline=at; scheduled=wake;
      }
      public void cancel(PendingIntent wake) {
        assert wake!=null && (scheduled==null || wake==scheduled);
        if (failCancel) throw new SecurityException();
        scheduled=null;
      }
    }`,
  NotificationChannel: `package android.app;
    public class NotificationChannel {
      public String id, group;
      public int importance;
      public NotificationChannel(String id,String name,int importance) {
        assert "Перерывы в синхронизации".equals(name);
        this.id = id; this.importance = importance;
      }
      public int getImportance() { return importance; }
      public String getGroup() { return group; }
      public void setShowBadge(boolean b) { assert !b; }
    }`,
  NotificationChannelGroup: 'package android.app; public record NotificationChannelGroup(boolean isBlocked) {}',
  Notification: `package android.app;
    import android.content.Context;
    import static android.os.Build.VERSION.SDK_INT;
    public class Notification {
      public static final int VISIBILITY_SECRET=-1, DEFAULT_SOUND=1;
      public static final String CATEGORY_STATUS="status";
      public String channel, title, body;
      public PendingIntent tap;
      public long ttl;
      public boolean secret, local, once, autoCancel, suggestions = true;
      public static Runnable onBuild = () -> {};
      public static class Builder {
        Notification n = new Notification();
        public Builder(Context app) { assert SDK_INT < 26; }
        public Builder(Context app,String channel) { assert SDK_INT >= 26; n.channel=channel; }
        public Builder setDefaults(int defaults) { assert SDK_INT < 26; return this; }
        public Builder setSmallIcon(int icon) { assert icon != 0; return this; }
        public Builder setContentTitle(String s) { n.title=s; return this; }
        public Builder setContentText(String s) { n.body=s; return this; }
        public Builder setContentIntent(PendingIntent tap) { n.tap=tap; return this; }
        public Builder setCategory(String kind) { assert CATEGORY_STATUS.equals(kind); return this; }
        public Builder setVisibility(int v) { n.secret=v==VISIBILITY_SECRET; return this; }
        public Builder setLocalOnly(boolean b) { n.local=b; return this; }
        public Builder setAutoCancel(boolean b) { n.autoCancel=b; return this; }
        public Builder setOnlyAlertOnce(boolean b) { n.once=b; return this; }
        public Builder setAllowSystemGeneratedContextualActions(boolean b) { assert SDK_INT>=29; n.suggestions=b; return this; }
        public Builder setTimeoutAfter(long ms) { assert SDK_INT>=26; n.ttl=ms; return this; }
        public Notification build() { onBuild.run(); return n; }
      }
    }`,
  NotificationManager: `package android.app;
    import static android.os.Build.VERSION.SDK_INT;
    public class NotificationManager {
      public static final int IMPORTANCE_NONE=0, IMPORTANCE_DEFAULT=3;
      public boolean enabled=true, paused, drop, failCancel;
      public int created, submitted;
      public NotificationChannel channel;
      public NotificationChannelGroup group;
      public Runnable onCreate = () -> {};
      public RuntimeException fail;
      public Notification active;
      public boolean areNotificationsEnabled() { return enabled; }
      public boolean areNotificationsPaused() { assert SDK_INT>=29; return paused; }
      public NotificationChannel getNotificationChannel(String id) {
        assert SDK_INT>=26 && "omron-sync-v1".equals(id);
        return channel;
      }
      public NotificationChannelGroup getNotificationChannelGroup(String id) {
        assert SDK_INT>=28 && "test-group".equals(id);
        return group;
      }
      public void createNotificationChannel(NotificationChannel c) {
        assert SDK_INT>=26 && "omron-sync-v1".equals(c.id) && c.importance==IMPORTANCE_DEFAULT;
        created++; if (!drop) channel=c; onCreate.run();
      }
      public void notify(String tag,int id,Notification n) {
        assert "sync-gap".equals(tag) && id==50_000_001;
        if (fail!=null) throw fail;
        active=n; submitted++;
      }
      public void cancel(String tag,int id) {
        assert "sync-gap".equals(tag) && id==50_000_001;
        if (failCancel) throw new IllegalStateException();
        active=null;
      }
    }`,
  R: 'package io.github.leonidan1988.omronbp; public class R { public static class drawable { public static final int ic_stat_omron=1; } }',
  MainActivity: 'package io.github.leonidan1988.omronbp; public class MainActivity {}',
  CgmWakeReceiver: 'package io.github.leonidan1988.omronbp.cgm; public class CgmWakeReceiver {}',
  NoticeCheck: `package io.github.leonidan1988.omronbp.cgm;
    import android.app.*;
    import android.content.Context;
    import android.content.Intent;
    import android.os.Build;
    import io.github.leonidan1988.omronbp.MainActivity;

    // Package-local test clock for delayed OS calls, compiled only in this temporary JVM.
    class System {
      static long now = 100;
      static long currentTimeMillis() { return now; }
    }
    public class NoticeCheck {
      static void checkTimer(Context app) {
        CgmSync.Timer timer = new AndroidCgmTimer(app);
        AlarmManager alarms = app.alarms;
        assert timer.replace(0,0) && PendingIntent.token==null;
        assert !timer.replace(0,123) && !timer.replace(-1,456) && !timer.replace(1,-1);
        assert timer.replace(1,123) && alarms.deadline==123;
        Intent first=alarms.scheduled.intent();
        assert AndroidCgmTimer.generation(first)==1;
        assert new AndroidCgmTimer(app).replace(2,234) && alarms.deadline==234;
        assert AndroidCgmTimer.generation(first)==1 : "old callback must retain the old generation";
        assert AndroidCgmTimer.generation(alarms.scheduled.intent())==2;
        alarms.failCancel=true;
        assert !timer.replace(2,0) && alarms.scheduled!=null;
        alarms.failCancel=false;
        assert timer.replace(2,0) && alarms.scheduled==null && PendingIntent.token==null;
        assert timer.replace(2,0) && PendingIntent.token==null;
        alarms.fail=true;
        assert !timer.replace(2,345) && alarms.scheduled==null;
        alarms.fail=false;
        assert timer.replace(2,456) && alarms.deadline==456 && timer.replace(2,0);
        assert AndroidCgmTimer.generation(null)==-1;
        Intent bad=new Intent(app,CgmWakeReceiver.class).setPackage(app.getPackageName()).setAction(first.action);
        assert AndroidCgmTimer.generation(bad)==-1;
        bad.extras.putAll(first.extras);
        assert AndroidCgmTimer.generation(bad.setAction("other"))==-1;
        assert AndroidCgmTimer.generation(bad.setAction(first.action).setPackage("other"))==-1;
        bad.setPackage(app.getPackageName());
        bad.extras.replaceAll((key,value)->Long.MAX_VALUE);
        assert AndroidCgmTimer.generation(bad)==-1;
        bad.extras.replaceAll((key,value)->0L);
        assert AndroidCgmTimer.generation(bad)==-1;
        bad.extras.putAll(first.extras);
        bad.component=null;
        assert AndroidCgmTimer.generation(bad)==-1;
        app.alarms=null;
        assert !timer.replace(2,567);
      }
      public static void main(String[] args) {
        for (int api=24; api<=36; api++) {
          Build.VERSION.SDK_INT=api;
          Context app=new Context();
          checkTimer(app);
          NotificationManager m=app.manager;
          CgmNotice notice=new AndroidCgmNotice(app);
          assert notice.availability().equals("ready");
          assert notice.post(100).equals("expired");
          m.enabled=false;
          assert notice.post(200).equals("denied");
          m.enabled=true;
          if (api>=33) {
            app.granted=false;
            assert notice.post(200).equals("denied");
            app.granted=true;
          }
          if (api>=29) {
            m.paused=true;
            assert notice.post(200).equals("unavailable");
            m.paused=false;
          }
          assert m.created==0 && m.submitted==0;
          assert notice.post(200).equals("submitted");
          Notification n=m.active;
          assert n.secret && n.local && n.once && n.autoCancel;
          assert n.ttl==(api>=26 ? 100 : 0);
          assert api>=26 ? "omron-sync-v1".equals(n.channel) : n.channel==null;
          assert api<29 || !n.suggestions;
          assert n.title.equals("Новые данные не поступили") && n.body.equals("Проверьте связь в приложении устройства.");
          assert n.tap.code()==50_000_001 && n.tap.flags()==PendingIntent.FLAG_IMMUTABLE;
          assert n.tap.intent().target==MainActivity.class && n.tap.intent().pkg.equals("test.diary");
          assert n.tap.intent().action.equals("test.diary.OPEN_DIARY");
          assert notice.post(300).equals("submitted") && m.active!=n && m.submitted==2;
          assert m.created==(api>=26 ? 1 : 0);
          m.failCancel=true;
          assert !notice.cancel() && m.active!=null;
          m.failCancel=false; m.enabled=false;
          assert notice.cancel() && notice.cancel() && m.active==null;
          m.enabled=true;
          m.fail=new SecurityException();
          assert notice.post(200).equals("denied");
          m.fail=new IllegalStateException();
          assert notice.post(200).equals("failed");
          m.fail=null;
          Notification.onBuild=()->m.enabled=false;
          assert notice.post(200).equals("denied");
          m.enabled=true;
          Notification.onBuild=()->System.now=200;
          assert notice.post(200).equals("expired");
          Notification.onBuild=()->System.now=99;
          assert notice.post(300).equals("expired");
          Notification.onBuild=()->{};
          System.now=100;
          if (api>=28) {
            m.channel.group="test-group";
            assert notice.post(200).equals("unavailable");
            m.group=new NotificationChannelGroup(true);
            assert notice.post(200).equals("channel-disabled");
            m.group=new NotificationChannelGroup(false);
            assert notice.availability().equals("ready");
          }
          if (api>=26) {
            m.channel.importance=0;
            assert notice.availability().equals("channel-disabled");
            assert notice.post(200).equals("channel-disabled") && m.created==1;
            m.channel=null; m.drop=true;
            assert notice.post(200).equals("unavailable");
            m.drop=false; m.onCreate=()->m.enabled=false;
            assert notice.post(200).equals("denied");
            m.channel=null; m.enabled=true; m.onCreate=()->m.channel.importance=0;
            assert notice.post(200).equals("channel-disabled");
          }
          assert m.submitted==2 && m.active==null;
          app.manager=null;
          assert notice.availability().equals("unavailable") && notice.post(200).equals("unavailable");
          assert !notice.cancel();
        }
      }
    }`,
}

const tmp = mkdtempSync(join(tmpdir(), 'omron-notice-'))
try {
  const sources = Object.entries(fake).map(([name, body]) => {
    const file = join(tmp, name + '.java')
    writeFileSync(file, body)
    return file
  })
  const native = ['CgmMonitor', 'CgmSync', 'CgmOutbox', 'CgmSql', 'CgmStore', 'CgmNotice', 'AndroidCgmNotice', 'AndroidCgmTimer']
  execFileSync('javac', ['-encoding', 'UTF-8', '-d', tmp, ...native.map(name => join(src, name + '.java')), ...sources])
  execFileSync('java', ['-ea', '-cp', tmp, 'io.github.leonidan1988.omronbp.cgm.NoticeCheck'])
  console.log('PASS AndroidCgmNotice on host JVM, simulated API 24–36: permissions, channels, expiry, failure, privacy and cancellation')
  console.log('PASS AndroidCgmTimer on host JVM: one inexact wake-up, replacement across generations, cancellation and OS errors')
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

// The real reminder adapter sees all active notifications returned by Capacitor.
const removed = [], deleted = []
globalThis.cgmReminderBridge = {
  getDeliveredNotifications: async () => ({ notifications: [
    { id: 123 }, { id: 20_000_123 }, { tag: 'sync-gap', id: 50_000_001 },
  ] }),
  removeDeliveredNotifications: async ({ notifications }) => removed.push(...notifications.map(n => n.id)),
  listChannels: async () => ({ channels: [{ id: 'omron-meds-v2-silent' }, { id: 'omron-sync-v1' }] }),
  deleteChannel: async ({ id }) => deleted.push(id),
  getPending: async () => ({ notifications: [] }),
  createMedsChannel: async () => ({}),
  registerActionTypes: async () => {},
  checkExactNotificationSetting: async () => ({ exact_alarm: 'denied' }),
}
const bundle = await build({
  entryPoints: [join(root, 'src/platform/capacitor/reminders.ts')],
  write: false, format: 'esm', bundle: true,
  plugins: [{ name: 'notice-bridge', setup(builder) {
    builder.onResolve({ filter: /^@capacitor\// }, args => ({ path: args.path, namespace: 'stub' }))
    builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      contents: 'export const LocalNotifications=globalThis.cgmReminderBridge, registerPlugin=()=>LocalNotifications',
    }))
  } }],
})
const { capacitorReminders } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))
await capacitorReminders.schedule([], 'system', () => false)
assert.deepEqual(removed, [123, 20_000_123])
assert.ok(deleted.length > 0 && deleted.every(id => id === 'omron-meds-v2-silent'))
console.log('PASS medication cleanup removes only medication notifications and channels')
