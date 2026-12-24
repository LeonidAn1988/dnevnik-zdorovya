package io.github.leonidan1988.omronbp;

import android.app.job.JobInfo;
import android.app.job.JobScheduler;
import android.content.ComponentName;
import android.content.Context;
import android.os.PersistableBundle;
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
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

/** Single process, one queue for plugin commands, jobs and boot recovery. */
final class AccountJobStore implements AccountJobPlan.Backend {
    static final Executor IO = Executors.newSingleThreadExecutor();
    static final String EPOCH = "epoch";
    private final Consent consent;
    private final JobScheduler jobs;
    private final ComponentName service;

    static AccountJobPlan open(Context context) {
        return new AccountJobPlan(new AccountJobStore(context.getApplicationContext()));
    }

    private AccountJobStore(Context app) {
        consent = new Consent(app.getNoBackupFilesDir());
        jobs = app.getSystemService(JobScheduler.class);
        service = new ComponentName(app, AccountJobService.class);
    }

    @Override public AccountJobPlan.State read() {
        return consent.read();
    }

    @Override public void store(AccountJobPlan.State state) {
        consent.store(state);
    }

    /** A job must see a durable grant on disk, never a cached preference.
     * All callers use IO. A failed removal fences even new store instances
     * in this process until the removal has been retried and verified. */
    static final class Consent {
        private static boolean mustErase;
        private final File directory;
        private final AtomicFile file;

        Consent(File directory) {
            if (directory == null) throw new IllegalStateException();
            this.directory = directory;
            file = new AtomicFile(new File(directory, "account-jobs.json"));
        }

        private boolean absent(String suffix) {
            try {
                Os.stat(file.getBaseFile().getPath() + suffix);
                return false;
            } catch (ErrnoException failure) {
                if (failure.errno == OsConstants.ENOENT) return true;
                throw new IllegalStateException();
            }
        }

        private void syncDirectory() {
            try {
                FileDescriptor fd = Os.open(directory.getPath(), OsConstants.O_RDONLY, 0);
                try { Os.fsync(fd); } finally { Os.close(fd); }
            } catch (ErrnoException failure) {
                throw new IllegalStateException();
            }
        }

        private void erase() {
            // No replacement file or free data block required for opt-out.
            mustErase = true;
            file.delete();
            if (!absent("") || !absent(".bak") || !absent(".new")) throw new IllegalStateException();
            syncDirectory();
            mustErase = false;
        }

        AccountJobPlan.State read() {
            if (mustErase) {
                erase();
                return null;
            }
            try (FileInputStream input = file.openRead()) {
                long length = input.getChannel().size();
                if (length <= 0 || length > 512) throw new IOException();
                byte[] bytes = new byte[(int) length];
                new DataInputStream(input).readFully(bytes);
                JSONObject record = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
                String device = record.getString("device");
                String epoch = record.getString(EPOCH);
                long lastRun = record.getLong("lastRun");
                String result = record.optString("result", null);
                if (!AccountJobPlan.valid(device)
                        || !epoch.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
                        || lastRun < 0 || (lastRun == 0) != (result == null)
                        || (result != null && !result.matches("done|retry|review|invalid|reminders"))) {
                    throw new IOException();
                }
                return new AccountJobPlan.State(device, epoch, lastRun, result);
            } catch (FileNotFoundException missing) {
                if (absent("") && absent(".bak") && absent(".new")) return null;
            } catch (IOException | JSONException malformed) {
                // A partial, unreadable or malformed grant never authorizes a job.
            }
            erase();
            return null;
        }

        void store(AccountJobPlan.State state) {
            if (state == null) {
                erase();
                return;
            }
            if (mustErase) throw new IllegalStateException();
            FileOutputStream output = null;
            boolean verified = false;
            try {
                byte[] bytes = new JSONObject().put("device", state.device()).put(EPOCH, state.epoch())
                        .put("lastRun", state.lastRun()).put("result", state.result())
                        .toString().getBytes(StandardCharsets.UTF_8);
                output = file.startWrite();
                output.write(bytes);
                output.getFD().sync();
                file.finishWrite(output);
                output = null;
                syncDirectory();
                // finishWrite() reports no status. Read back through AtomicFile,
                // including its recovery logic, before acknowledging a grant.
                verified = state.equals(read());
                if (!verified) throw new IllegalStateException();
            } catch (IOException | JSONException unavailable) {
                throw new IllegalStateException();
            } finally {
                if (!verified) {
                    try {
                        if (output != null) file.failWrite(output);
                    } finally {
                        erase();
                    }
                }
            }
        }
    }

    @Override public boolean ensure(int id, String epoch) {
        JobInfo previous = jobs.getPendingJob(id);
        if (previous != null && epoch.equals(previous.getExtras().getString(EPOCH))) return true;
        PersistableBundle extras = new PersistableBundle();
        extras.putString(EPOCH, epoch);
        JobInfo.Builder job = new JobInfo.Builder(id, service)
                .setExtras(extras)
                .setPersisted(true)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setBackoffCriteria(AccountJobPlan.BACKOFF, JobInfo.BACKOFF_POLICY_EXPONENTIAL);
        if (id == AccountJobPlan.PERIODIC) job.setPeriodic(AccountJobPlan.INTERVAL);
        else job.setMinimumLatency(3_000L);
        return jobs.schedule(job.build()) == JobScheduler.RESULT_SUCCESS;
    }

    @Override public int runningId() {
        return AccountJobService.runningId();
    }

    @Override public void cancel(String epoch) {
        AccountJobService.cancel(epoch);
        jobs.cancel(AccountJobPlan.PERIODIC);
        jobs.cancel(AccountJobPlan.ONCE);
        jobs.cancel(AccountJobPlan.FOLLOW_UP);
    }

    static void restore(Context context, boolean wake, Runnable finished) {
        Context app = context.getApplicationContext();
        IO.execute(() -> {
            try {
                open(app).restore(wake);
            } catch (RuntimeException unavailable) {
                // Retry on the next launch, edit, boot, or package replacement.
            } finally {
                if (finished != null) finished.run();
            }
        });
    }
}
