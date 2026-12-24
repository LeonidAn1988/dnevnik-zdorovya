// Exercise the production consent file on the host. The Android file and
// directory calls below inject failures that would require filling a phone.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), 'Library/Android/sdk')
const android = join(sdk, 'platforms/android-36/android.jar')
const json = process.env.ONLINE_JSON_JAR || '/Applications/Android Studio.app/Contents/plugins/grazie/lib/org.json-json.jar'
assert.ok(existsSync(android), 'Set ANDROID_HOME to the Android SDK with platform 36')
assert.ok(existsSync(json), 'Set ONLINE_JSON_JAR to the org.json JAR')
const pkg = 'io.github.leonidan1988.omronbp'
const src = join('android/app/src/main/java', ...pkg.split('.'))
const temp = mkdtempSync(join(tmpdir(), 'account-consent-'))
try {
  const sources = ['AccountJobStore.java', 'AccountJobPlan.java'].map(name => join(src, name))
  function mock(name, code) {
    const file = join(temp, name + '.java')
    writeFileSync(file, code)
    sources.push(file)
  }
  mock('AccountJobService', `package ${pkg};
    final class AccountJobService {
      static int runningId(){ return 0; }
      static void cancel(String epoch){}
    }`)
  mock('AtomicFile', `package android.util;
    import java.io.*;
    public final class AtomicFile {
      public static boolean full, failedRename, denied;
      private final File file, next, backup;
      public AtomicFile(File file) {
        this.file=file; next=new File(file+".new"); backup=new File(file+".bak");
      }
      public File getBaseFile(){return file;}
      public FileInputStream openRead() throws FileNotFoundException {
        if(backup.exists()) backup.renameTo(file);
        return new FileInputStream(file);
      }
      public FileOutputStream startWrite() throws IOException {
        if(full) throw new IOException("ENOSPC");
        return new FileOutputStream(next);
      }
      public void finishWrite(FileOutputStream s) throws IOException {
        s.close(); if(!failedRename) next.renameTo(file);
      }
      public void failWrite(FileOutputStream s) {
        try{s.close();}catch(IOException ignored){}
        next.delete();
      }
      public void delete() { if(!denied){file.delete(); next.delete(); backup.delete();} }
    }`)
  mock('ErrnoException', `package android.system;
    public final class ErrnoException extends Exception {
      private static final long serialVersionUID=1L;
      public final int errno;
      public ErrnoException(int n){ errno=n; }
    }`)
  mock('OsConstants', 'package android.system; public final class OsConstants {public static final int ENOENT=2,O_RDONLY=0;}')
  mock('Os', `package android.system;
    import java.io.*;
    public final class Os {
      public static boolean syncError;
      public static void stat(String path) throws ErrnoException {
        if(!new File(path).exists()) throw new ErrnoException(OsConstants.ENOENT);
      }
      public static FileDescriptor open(String path,int f,int mode){return new FileDescriptor();}
      public static void fsync(FileDescriptor fd) throws ErrnoException {if(syncError) throw new ErrnoException(5);}
      public static void close(FileDescriptor fd){}
    }`)
  mock('AccountConsentTest', `package ${pkg};
    import java.io.*;
    import java.nio.file.*;
    import android.util.AtomicFile;
    import android.system.Os;
    import java.util.UUID;
    import static ${pkg}.AccountJobStore.Consent;
    public class AccountConsentTest {
      static void failed(Runnable operation) {
        try { operation.run(); throw new AssertionError("Unexpected success"); }
        catch(IllegalStateException expected){}
      }
      public static void main(String[] args) throws Exception {
        File dir = new File(args[0]);
        Path file = dir.toPath().resolve("account-jobs.json");
        var grant = new AccountJobPlan.State("D".repeat(43),UUID.randomUUID().toString(),0,null);
        var done = new AccountJobPlan.State(grant.device(),grant.epoch(),42,"done");
        Consent consent = new Consent(dir);
        assert consent.read()==null;
        consent.store(grant);
        assert grant.equals(new Consent(dir).read());
        consent.store(done);
        assert done.equals(new Consent(dir).read());
        AtomicFile.full=true;
        Files.copy(file,Path.of(file+".bak"));
        Files.copy(file,Path.of(file+".new"));
        consent.store(null);
        assert new Consent(dir).read()==null && !Files.exists(file) && !Files.exists(Path.of(file+".bak"));
        failed(()->consent.store(grant));
        assert new Consent(dir).read()==null;
        AtomicFile.full=false;
        AtomicFile.failedRename=true;
        failed(()->consent.store(grant));
        assert new Consent(dir).read()==null;
        AtomicFile.failedRename=false;
        consent.store(grant);
        AtomicFile.denied=true;
        failed(()->consent.store(null));
        failed(()->new Consent(dir).read());
        AtomicFile.denied=false;
        assert new Consent(dir).read()==null && !Files.exists(file);
        Os.syncError=true;
        failed(()->consent.store(grant));
        failed(()->new Consent(dir).read());
        Os.syncError=false;
        assert new Consent(dir).read()==null;
        Files.writeString(file,"{broken");
        assert new Consent(dir).read()==null && !Files.exists(file);
        consent.store(grant);
        AtomicFile.full=true;
        failed(()->consent.store(done));
        assert new Consent(dir).read()==null;
        System.out.println("PASS consent file: persistence, no-space opt-out, failed grant/rename/delete/sync, corruption, restart");
      }
    }`)
  const cp = [temp, json, android].join(delimiter)
  execFileSync('javac', ['--release','21','-Xlint:all','-Werror','-cp',cp,'-d',temp,...sources], {stdio:'inherit'})
  execFileSync('java', ['-ea','-cp',cp,pkg+'.AccountConsentTest',temp], {stdio:'inherit'})
} finally {
  rmSync(temp,{recursive:true,force:true})
}
