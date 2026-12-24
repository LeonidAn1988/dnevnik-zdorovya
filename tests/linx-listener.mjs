// Android API contract plus host checks of the real listener, queue and storage.
// The in-process Android stand-ins never subscribe to notification services.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk')
const android = join(sdk, 'platforms/android-36/android.jar')
const json = process.env.ONLINE_JSON_JAR || '/Applications/Android Studio.app/Contents/plugins/grazie/lib/org.json-json.jar'
assert.ok(existsSync(android), 'Set ANDROID_HOME to the Android SDK with platform 36')
assert.ok(existsSync(json), 'Set ONLINE_JSON_JAR to the org.json JAR')
const pkg = 'io.github.leonidan1988.omronbp'
const src = join('android/app/src/main/java', ...pkg.split('.'))
const source = name => join(src, name + '.java')
const manifest = readFileSync('android/app/src/main/AndroidManifest.xml', 'utf8')
const declaration = manifest.match(/<service\b[^>]*\.LinxListener[^>]*>[\s\S]*?<\/service>/)?.[0]
assert.match(declaration, /android:exported="false"/)
assert.match(declaration, /android:permission="android.permission.BIND_NOTIFICATION_LISTENER_SERVICE"/)
assert.match(declaration, /android:name="android.service.notification.NotificationListenerService"/)
assert.equal(manifest.match(/BIND_NOTIFICATION_LISTENER_SERVICE/g)?.length, 1)
assert.match(manifest, /<package android:name="com\.microtech\.aidexx\.mgdl"/)
const real = ['LinxListener', 'LinxSource', 'LinxMessage', 'LinxQueue', 'AccountJobPlan'].map(source)
for (const file of real) {
  assert.doesNotMatch(readFileSync(file, 'utf8'),
    /getActiveNotifications|cancelNotification|snoozeNotification|RemoteViews\.|\.when\b|Log\.|System\.(out|err)|getSharedPreferences/)
}

const temp = mkdtempSync(join(tmpdir(), 'linx-callback-'))
try {
  function file(name, code) {
    const path = join(temp, name + '.java')
    writeFileSync(path, code)
    return path
  }
  const compile = (cp, sources) =>
    execFileSync('javac', ['--release','21','-Xlint:all','-Werror','-cp',cp,'-d',temp,...sources], {stdio:'inherit'})

  const base = [
    ...real,
    file('AccountJobStore', `package ${pkg};
      import java.util.concurrent.Executor;
      final class AccountJobStore {
        static final Executor IO = Runnable::run;
        static AccountJobPlan.State state;
        static AccountJobStore open(android.content.Context app){return new AccountJobStore();}
        AccountJobPlan.State current(String epoch){return state != null && state.epoch().equals(epoch) ? state : null;}
      }`),
    file('LinxDispatch', `package ${pkg};
      final class LinxDispatch {
        static int starts, cancels;
        static void ready(android.content.Context app){starts++;}
        static void cancel(){cancels++;}
      }`),
  ]
  compile(android, base)
  const mocks = {
    Build: 'package android.os; public final class Build {public static class VERSION {public static int SDK_INT=35;}}',
    Process: 'package android.os; public final class Process {public static String myUserHandle(){return "personal";}}',
    SystemClock: 'package android.os; public final class SystemClock {public static long elapsedRealtime(){return 10000;}}',
    Bundle: `package android.os;
      public final class Bundle {
        public String title="LinX", body="5,8 ммоль/л", big, sub;
        public boolean containsKey(String key){return false;}
        public CharSequence getCharSequence(String key){return switch(key) {
          case "title" -> title; case "body" -> body; case "big" -> big; case "sub" -> sub; case "summary" -> null;
          default -> throw new AssertionError();
        };}
      }`,
    Context: `package android.content;
      import android.app.NotificationManager;
      import android.content.pm.PackageManager;
      public class Context {
        public java.io.File dir;
        public final NotificationManager nm = new NotificationManager();
        public final PackageManager pm = new PackageManager();
        public PackageManager getPackageManager(){return pm;}
        public <T> T getSystemService(Class<T> type){return type.cast(nm);}
        public java.io.File getNoBackupFilesDir(){return dir;}
        public Context getApplicationContext(){return this;}
      }`,
    ComponentName: `package android.content;
      public final class ComponentName {public ComponentName(Context app,Class<?> name){}}`,
    PackageManager: `package android.content.pm;
      public final class PackageManager {
        public static final int GET_SIGNING_CERTIFICATES=1;
        public final PackageInfo info=new PackageInfo();
        public boolean missing;
        public PackageInfo getPackageInfo(String name,int flags) throws NameNotFoundException {
          if(missing || !info.packageName.equals(name) || flags!=1) throw new NameNotFoundException();
          return info;
        }
        public static final class NameNotFoundException extends Exception {private static final long serialVersionUID=1L;}
      }`,
    PackageInfo: `package android.content.pm;
      public final class PackageInfo {
        public String packageName="com.microtech.aidexx.mgdl";
        public long firstInstallTime=100, lastUpdateTime=105, version=1;
        public long getLongVersionCode(){return version;}
        public final App applicationInfo=new App();
        public final Signing signingInfo=new Signing();
        public static class App {public int uid=2001; public boolean enabled=true;}
        public static class Signing {
          public final Signature cert=new Signature();
          public boolean hasMultipleSigners(){return false;}
          public Signature[] getSigningCertificateHistory(){return new Signature[]{cert};}
        }
      }`,
    Signature: `package android.content.pm;
      public final class Signature {public byte mark=8; public byte[] toByteArray(){return new byte[]{mark};}}`,
    NotificationManager: `package android.app;
      public final class NotificationManager {
        public boolean access=true;
        public boolean isNotificationListenerAccessGranted(android.content.ComponentName name){return access;}
      }`,
    Notification: `package android.app;
      public final class Notification {
        public static final int FLAG_GROUP_SUMMARY=8;
        public static final String EXTRA_TITLE="title",EXTRA_TEXT="body",EXTRA_BIG_TEXT="big";
        public static final String EXTRA_TEXT_LINES="lines",EXTRA_SUB_TEXT="sub",EXTRA_SUMMARY_TEXT="summary";
        public int flags;
        public android.os.Bundle extras=new android.os.Bundle();
      }`,
    NotificationListenerService: `package android.service.notification;
      public class NotificationListenerService extends android.content.Context {
        public void onListenerConnected(){}
        public void onListenerDisconnected(){}
        public void onDestroy(){}
        public void onNotificationPosted(StatusBarNotification post){}
      }`,
    StatusBarNotification: `package android.service.notification;
      public final class StatusBarNotification {
        public String pkg="com.microtech.aidexx.mgdl", op=pkg, user="personal";
        public int uid=2001, reads;
        public long posted;
        public android.app.Notification content=new android.app.Notification();
        public String getPackageName(){return pkg;}
        public String getOpPkg(){return op;}
        public String getUser(){return user;}
        public int getUid(){return uid;}
        public long getPostTime(){return posted;}
        public android.app.Notification getNotification(){reads++;return content;}
      }`,
    AtomicFile: `package android.util;
      import java.io.*;
      public final class AtomicFile {
        private final File file, next;
        public static boolean denied, failed;
        public AtomicFile(File file){this.file=file; next=new File(file+".new");}
        public File getBaseFile(){return file;}
        public FileInputStream openRead() throws FileNotFoundException{return new FileInputStream(file);}
        public FileOutputStream startWrite() throws IOException{return new FileOutputStream(next);}
        public void finishWrite(FileOutputStream s) throws IOException{s.close();if(!failed)next.renameTo(file);}
        public void failWrite(FileOutputStream s){try{s.close();}catch(IOException ignored){}next.delete();}
        public void delete(){if(!denied){file.delete();next.delete();}}
      }`,
    ErrnoException: `package android.system;
      public final class ErrnoException extends Exception {
        private static final long serialVersionUID=1L; public int errno=2;
      }`,
    OsConstants: 'package android.system; public final class OsConstants {public static final int ENOENT=2,O_RDONLY=0;}',
    Os: `package android.system;
      import java.io.*;
      public final class Os {
        public static void stat(String path) throws ErrnoException {if(!new File(path).exists())throw new ErrnoException();}
        public static FileDescriptor open(String path,int f,int mode){return new FileDescriptor();}
        public static void fsync(FileDescriptor fd) throws ErrnoException {}
        public static void close(FileDescriptor fd){}
      }`,
  }
  const test = file('LinxTest', `package ${pkg};
    import android.service.notification.StatusBarNotification;
    import android.util.AtomicFile;
    import java.nio.file.Files;
    import org.json.JSONObject;
    import static ${pkg}.LinxSource.*;

    public final class LinxTest {
      static final String DEVICE="A".repeat(43), EPOCH=java.util.UUID.randomUUID().toString(), PAIR="B".repeat(42)+"A";
      static final LinxListener l=new LinxListener();
      static JSONObject pending(){return LinxSource.pending(l,DEVICE,EPOCH);}
      static boolean enabled(){return status(l).getBoolean("enabled");}
      static void enable(){configure(l,DEVICE,EPOCH,"p1",PAIR);assert enabled();}
      static void fails(Runnable fn){try{fn.run();throw new AssertionError();}catch(IllegalStateException expected){}}
      static void post(StatusBarNotification event) throws InterruptedException {
        Thread.sleep(6);
        event.posted=System.currentTimeMillis();
        l.onNotificationPosted(event);
      }
      static void parse(){
        for(String text : new String[]{"5.8 mmol/L","5,8 ммоль/л","Глюкоза: 5,8 ммоль/л ↗","5,8 ммоль/л","→5,8 mmol/L"}){
          LinxMessage m=LinxMessage.parse("LinX",text,null);
          assert m.alert().equals("none") && m.value()==5.8 && m.unit().equals("mmol/L");
          assert LinxMessage.parse(text,null,null).equals(m);
        }
        assert LinxMessage.parse("LinX CGM","104 mg/dL",null).unit().equals("mg/dL");
        assert LinxMessage.parse("104 мг/дл",null,null).value()==104;
        assert LinxMessage.parse("Low BG Alert",null,null).alert().equals("low");
        assert LinxMessage.parse("Низкий уровень глюкозы",null,null).alert().equals("low");
        assert LinxMessage.parse("LinX","High Glucose Alert",null).alert().equals("high");
        assert LinxMessage.parse("LinX","Потеря сигнала",null).alert().equals("signal");
        assert LinxMessage.parse("5,8 ммоль/л","5,9 ммоль/л",null)==null;
        assert LinxMessage.parse("5,8 ммоль/л","", "5,7 ммоль/л")==null;
        assert LinxMessage.parse("High Glucose Alert","10.0 mmol/L",null)==null;
        assert LinxMessage.parse("LinX","5.8 mmol/L","Low glucose limit 3.9 mmol/L")==null;
        for(String text : new String[]{"", "5.8", "high", "below 3.9 mmol/L", "порог 3.9 ммоль/л",
          "≤3.9 mmol/L","5.8 mmol/L yesterday","11:23 5.8 mmol/L", "5.8 mg/dl", "0 mg/dL","01.2 mmol/L",
          "-11 mmol/L","1234 mg/dL","4.1.2 mmol/L","1e2 mg/dL","NaN mmol/L","5.8 mmol/L (test)",
          "5.8 mmol/L 16:20","5.8 mmol/L 104 mg/dL", "5.8 mmol/L"+" ".repeat(110)})
          assert LinxMessage.parse("LinX",text,null)==null : text;
      }
      static void queue() throws Exception {
        long t=1000, ttl=LinxQueue.TTL;
        LinxQueue q=new LinxQueue(DEVICE,EPOCH,"p1",PAIR,"version",t-1);
        LinxMessage m=LinxMessage.parse(null,"5,8 ммоль/л",null);
        assert q.offer(t,t+100,t,m);
        String first=q.head().nonce();
        assert first.matches("[a-zA-Z0-9_-]{22}");
        q=LinxQueue.decode(q.encode());
        assert q.head().nonce().equals(first);
        assert !q.complete("wrong",true);
        assert !q.offer(t,t+100,t,m);
        assert !q.offer(t+200,t+201,t+1,m);
        assert !q.current(t+202,t+201,t+201);
        assert !q.current(t+200,t+201,t+ttl+200);
        q.expire(t+ttl-1,t+ttl-101);
        assert q.head()!=null;
        assert !q.offer(t,t+ttl-1,t+ttl-101,m);
        assert q.expire(t+ttl,t+ttl-100);
        assert q.head()==null && q.result.equals("stale");
        assert q.offer(t+ttl,t+ttl,t+ttl,m);
        assert !q.head().nonce().equals(first);
        assert !q.complete(first,true);
        assert q.expire(t+ttl,1);
        assert q.offer(t+2*ttl,t+2*ttl,5000,m);
        assert q.expire(t+2*ttl-1,5020);
        for(int i=1;i<=30;i++)assert q.offer(t+3*ttl+i,t+3*ttl+i,6000+i,new LinxMessage("none",i,"mg/dL"));
        q=LinxQueue.decode(q.encode());
        for(int i=23;i<=30;i++) {
          assert q.head().message().value()==i;
          assert q.complete(q.head().nonce(),true);
        }
        assert q.head()==null && q.result.equals("sent");
        assert !q.offer(t+3*ttl+31,t+3*ttl+31,6100,new LinxMessage("none",30,"mg/dL"));
        assert q.offer(t+3*ttl+45030,t+3*ttl+45030,51030,new LinxMessage("none",30,"mg/dL"));
        assert q.offer(t+3*ttl+45030,t+3*ttl+45030,51030,new LinxMessage("high",0,""));
        q=LinxQueue.decode(q.encode());
        assert q.complete(q.head().nonce(),true);
        assert q.head().message().alert().equals("high");
        for(int i=1;i<=9;i++)assert q.offer(t+4*ttl+i,t+4*ttl+i,99900+i,new LinxMessage("none",i,"mg/dL"));
        assert q.head().message().alert().equals("high");
        assert !q.offer(t+4*ttl+10,t+4*ttl+10,99910,new LinxMessage("high",0,""));
        assert q.offer(t+4*ttl+11,t+4*ttl+11,99911,new LinxMessage("low",0,""));
        assert q.offer(t+4*ttl+12,t+4*ttl+12,99912,new LinxMessage("high",0,""));
      }
      public static void main(String[] args) throws Exception {
        parse();
        queue();
        l.dir=new java.io.File(args[0]);
        AccountJobStore.state=new AccountJobPlan.State(DEVICE,EPOCH,0,null);
        var n=new StatusBarNotification();
        l.nm.access=false;
        l.onListenerConnected();
        post(n);
        fails(LinxTest::enable);
        l.nm.access=true;
        post(n);
        assert n.reads==0 && LinxDispatch.starts==0;
        enable();
        assert LinxDispatch.starts==0 && pending()==null;
        l.onNotificationPosted(n);
        n.pkg="other";post(n);n.pkg=PACKAGE;
        n.op="other";post(n);n.op=PACKAGE;
        n.user="work";post(n);n.user="personal";
        n.uid=3;post(n);n.uid=2001;
        assert n.reads==0 && pending()==null;
        n.content.extras.body="limit 4.0 mmol/L";
        post(n);
        assert pending()==null && status(l).getString("result").equals("unsupported");
        n.content.extras.body="5,8 ммоль/л";
        n.content.extras.sub="Threshold";
        post(n);
        assert pending()==null;
        n.content.extras.sub=null;
        post(n);
        assert LinxDispatch.starts==1;
        JSONObject reading=pending();
        assert reading.getDouble("value")==5.8 && reading.getString("alert").equals("none");
        assert reading.getString("person").equals("p1") && reading.getString("pair").equals(PAIR);
        assert reading.getLong("postedAt")==n.posted && reading.getLong("receivedAt")>=n.posted;
        assert !reading.has("measuredAt") && !reading.has("text") && !status(l).has("value");
        assert LinxSource.pending(l, "Z".repeat(43), EPOCH)==null;
        assert LinxSource.pending(l, DEVICE, "other")==null;
        l.onNotificationPosted(n);
        n.content.extras.body="5.8 mmol/L";post(n);
        assert LinxDispatch.starts==1;
        n.content.extras.body="High Glucose Alert";post(n);post(n);
        assert LinxDispatch.starts==2;
        ack(l,reading.getString("nonce"));
        assert pending().getString("alert").equals("high") && !pending().has("value") && !pending().has("unit");
        ack(l,pending().getString("nonce"));
        assert pending()==null && status(l).getString("result").equals("sent");
        n.content.extras.body="Signal Lost";post(n);expired(l,pending().getString("nonce"));
        assert pending()==null && status(l).getString("result").equals("stale");
        n.content.extras.body="Low Glucose Alert";post(n);
        assert pending().getString("alert").equals("low");
        l.pm.info.signingInfo.cert.mark++;
        assert pending()==null && !enabled();
        enable();
        l.pm.info.version++;
        assert !enabled();
        enable();l.pm.info.firstInstallTime++;
        assert !enabled();
        enable();l.pm.info.applicationInfo.uid++;
        assert !enabled();
        l.pm.info.applicationInfo.uid--;
        enable();l.nm.access=false;
        assert !enabled();
        l.nm.access=true; assert !enabled();
        enable();l.pm.missing=true;
        assert !enabled() && !status(l).getBoolean("installed");
        l.pm.missing=false;
        enable();post(n);
        l.onListenerDisconnected();
        assert !enabled() && pending()==null;
        l.onListenerConnected();assert !enabled();
        enable();post(n);
        assert pending()!=null;
        AccountJobStore.state=new AccountJobPlan.State(DEVICE,java.util.UUID.randomUUID().toString(),0,null);
        assert pending()==null && !enabled();
        AccountJobStore.state=new AccountJobPlan.State(DEVICE,EPOCH,0,null);
        enable();stop(l,"another");assert enabled();stop(l,DEVICE);assert !enabled();
        enable();AtomicFile.denied=true;
        fails(()->clear(l));
        fails(()->status(l));
        AtomicFile.denied=false;
        assert !enabled();
        AtomicFile.failed=true;
        fails(LinxTest::enable);
        AtomicFile.failed=false;
        assert !enabled();
        enable();Files.write(l.dir.toPath().resolve("linx-notices.bin"),new byte[]{0,1});
        assert !enabled();
        android.os.Build.VERSION.SDK_INT=28;
        fails(LinxTest::enable);
        assert !status(l).getBoolean("granted");
        System.out.println("PASS LinX source: explicit consent, Android identity, units, alert isolation, ordered queue, expiry, revocation and storage failures");
      }
    }`)
  const cp = [temp, json, android].join(delimiter)
  compile(cp, [...base, ...Object.entries(mocks).map(([name, code]) => file(name,code)), test])
  execFileSync('java', ['-ea','-cp',cp,pkg+'.LinxTest',temp], {stdio:'inherit'})
} finally {
  rmSync(temp,{recursive:true,force:true})
}
