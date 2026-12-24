// Host-only JVM. No phone, network, installed diary, Android SDK or account.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = 'io.github.leonidan1988.omronbp'
const app = join(root, 'android/app/src/main')
const src = join(app, 'java', ...pkg.split('.'))
const java = (name) => readFileSync(join(src, name + '.java'), 'utf8')
const manifest = readFileSync(join(app, 'AndroidManifest.xml'), 'utf8')
const service = manifest.match(/<service\b[^>]*\.AccountJobService[^>]*>/)?.[0]
assert.match(service, /android:exported="false"/)
assert.match(service, /android:permission="android.permission.BIND_JOB_SERVICE"/)
assert.doesNotMatch(service, /android:process|android:stopWithTask|foregroundServiceType/)
assert.match(manifest, /android.permission.RECEIVE_BOOT_COMPLETED/)
assert.match(manifest, /android.permission.ACCESS_NETWORK_STATE/)
assert.match(manifest, /\.AccountJobReceiver" android:exported="false"/)
assert.match(manifest, /android.intent.action.MY_PACKAGE_REPLACED/)
assert.match(manifest, /android.intent.action.BOOT_COMPLETED/)
assert.match(java('MainActivity'), /registerPlugin\(AccountSyncJobs.class\)/)
assert.match(java('MainActivity'), /AccountJobService.hidden\(this\)/)
assert.match(java('MainActivity'), /AccountJobService.visible\(this\)/)
const store = java('AccountJobStore')
assert.match(store, /setPersisted\(true\)/)
assert.match(store, /NETWORK_TYPE_ANY/)
assert.match(store, /BACKOFF_POLICY_EXPONENTIAL/)
assert.match(store, /setPeriodic\(AccountJobPlan.INTERVAL\)/)
assert.deepEqual(store.match(/extras\.put.+/g), ['extras.putString(EPOCH, epoch);'])
const runner = java('AccountJobService') + java('PrivateJobPage')
assert.match(runner, /getAssets\(\).open\("account-sync.html"\)/)
assert.match(runner, /setMixedContentMode\(WebSettings.MIXED_CONTENT_NEVER_ALLOW\)/)
assert.match(runner, /setAllowFileAccess\(false\)/)
assert.match(runner, /setAllowContentAccess\(false\)/)
assert.match(runner, /setDomStorageEnabled\(true\)/)
assert.match(runner, /onRenderProcessGone/)
assert.match(runner, /postDelayed\(job::timeout, AccountJobRunner.TIMEOUT\)/)
assert.match(runner, /web.destroy\(\)/)
assert.doesNotMatch(
  runner + store + java('AccountSyncJobs'),
  /addJavascriptInterface|Log\.|onReceivedSslError|setWebContentsDebuggingEnabled|\.getRequestHeaders\(\)/
)

const test = String.raw`
package io.github.leonidan1988.omronbp;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Set;
import java.util.function.Consumer;
import static io.github.leonidan1988.omronbp.AccountJobPlan.*;

public final class AccountJobTest {
    private static final String A = "A".repeat(41) + "-_";
    private static final String B = "B".repeat(43);

    private static final class Fake implements Backend {
        private State state;
        private int running;
        private boolean reject;
        private boolean quota;
        private final HashMap<Integer, String> jobs = new HashMap<>();

        public State read() { return state; }
        public void store(State next) { state = next; }
        public int runningId() { return running; }
        public void cancel(String epoch) {
            assert state == null;
            jobs.values().removeIf(epoch::equals);
        }
        public boolean ensure(int id, String epoch) {
            assert state != null && state.epoch().equals(epoch);
            assert id != running : "A running job would be replaced";
            if (reject) return false;
            if (id != PERIODIC && quota) throw new IllegalStateException("quota");
            jobs.put(id, epoch);
            return true;
        }
    }

    private static void schedule() {
        Fake backend = new Fake();
        AccountJobPlan plan = new AccountJobPlan(backend);
        assert INTERVAL == 900_000L && BACKOFF >= 10_000L;
        assert plan.restore(true) == null && plan.status(A, true) == null;
        assert backend.jobs.isEmpty();
        backend.reject = true;
        assert plan.start(A) == null && backend.state == null;
        backend.reject = false;
        backend.quota = true;
        assert plan.start(A) != null && backend.jobs.keySet().equals(Set.of(PERIODIC));
        backend.quota = false;
        State first = plan.start(A);
        assert first.lastRun() == 0 && first.result() == null;
        assert backend.jobs.keySet().equals(Set.of(PERIODIC, ONCE));
        assert plan.start(A).equals(first);
        assert plan.status(B, true) == null;
        plan.stop(B);
        assert first.equals(backend.state);
        backend.running = ONCE;
        plan.status(A, true);
        plan.status(A, true);
        assert backend.jobs.keySet().equals(Set.of(PERIODIC, ONCE, FOLLOW_UP));
        backend.running = FOLLOW_UP;
        plan.status(A, true);
        backend.running = 0;
        assert plan.finish(first.epoch(), "retry", 100L);
        assert plan.finish(first.epoch(), "reminders", 150L);
        assert !plan.finish(first.epoch(), "review", 200L);
        assert plan.status(A, false).result().equals("review");
        assert !plan.finish(first.epoch(), "invalid", 250L);
        assert !plan.finish(first.epoch(), "done", 300L);

        // Process death, force stop, then a launch or boot receiver.
        backend.jobs.clear();
        plan = new AccountJobPlan(backend);
        assert plan.restore(false).lastRun() == 300L;
        assert backend.jobs.keySet().equals(Set.of(PERIODIC));
        assert plan.restore(true).result().equals("done");
        assert backend.jobs.keySet().equals(Set.of(PERIODIC, ONCE));

        plan.stop(A);
        assert backend.jobs.isEmpty() && plan.restore(true) == null;
        State next = plan.start(A);
        assert !first.epoch().equals(next.epoch());
        assert plan.current(first.epoch()) == null;
        assert !plan.finish(first.epoch(), "disconnected", 400L);
        assert backend.state.equals(next);
        State replacement = plan.start(B);
        assert !plan.finish(next.epoch(), "done", 500L);
        assert !plan.finish(next.epoch(), "retry", 500L);
        plan.stop(A);
        assert replacement.equals(backend.state);
        assert !plan.finish(replacement.epoch(), "disconnected", 600L);
        assert backend.jobs.isEmpty() && plan.restore(true) == null;
    }

    private static final class Page implements AccountJobRunner.Page {
        private final ArrayList<String> calls = new ArrayList<>();
        private final ArrayDeque<String> results = new ArrayDeque<>();
        private Runnable tick;
        private String outcome;
        private String plan;
        private String payload = "{}";

        public void evaluate(String script, Consumer<String> callback) {
            calls.add(script);
            if ("window.diaryJobResult".equals(script)) callback.accept(results.remove());
            else if ("window.diaryReminders || null".equals(script)) callback.accept(payload);
            else callback.accept("null");
        }
        public void later(Runnable callback, long delay) {
            assert delay == AccountJobRunner.POLL;
            tick = callback;
        }
        public void finish(String result, String reminders) {
            assert outcome == null;
            outcome = result;
            plan = reminders;
        }
    }

    private static void run() {
        assert AccountJobRunner.TIMEOUT > 115_000L && AccountJobRunner.TIMEOUT <= 180_000L;
        for (String value : new String[]{"done", "retry", "review", "invalid", "reminders", "disconnected", "bad"}) {
            Page page = new Page();
            page.results.add("\"running\"");
            page.results.add("\"" + value + "\"");
            AccountJobRunner runner = new AccountJobRunner(A, page);
            runner.ready();
            runner.ready();
            assert page.calls.getFirst().equals("window.runDiaryJob('" + A + "');void 0");
            assert page.calls.size() == 2 && page.outcome == null;
            page.tick.run();
            page.tick.run();
            assert page.outcome.equals(value.equals("bad") ? "invalid" : value);
            assert value.equals("done") == "{}".equals(page.plan);
        }
        Page incomplete = new Page();
        incomplete.results.add("\"done\"");
        incomplete.payload = "null";
        new AccountJobRunner(A, incomplete).ready();
        assert "reminders".equals(incomplete.outcome);
        Page stopped = new Page();
        stopped.results.add("\"running\"");
        AccountJobRunner canceled = new AccountJobRunner(A, stopped);
        canceled.ready();
        canceled.cancel();
        stopped.tick.run();
        canceled.ready();
        assert stopped.calls.getLast().equals("window.cancelDiaryJob()");
        assert stopped.outcome == null && stopped.calls.size() == 3;
        for (String invalid : new String[]{null, "", A + "-", A.substring(1), A.substring(1) + "'"}) {
            assert !valid(invalid);
            try {
                new AccountJobRunner(invalid, new Page());
                throw new AssertionError("invalid device");
            } catch (IllegalArgumentException expected) { }
        }
    }

    private static void network() {
        assert AccountJobRunner.allowed("POST", "https://relay.example/v2/signal", true);
        assert !AccountJobRunner.allowed("POST", "https://relay.example/v2/signal");
        assert !AccountJobRunner.allowed("POST", "https://relay.example/v2/commit", true);
        for (String action : Set.of("read", "get", "put", "commit", "missing", "revoke", "leave")) {
            String url = "https://relay.example:443/a/b/v2/" + action;
            assert AccountJobRunner.allowed("POST", url);
            assert AccountJobRunner.allowed("OPTIONS", url);
            assert !AccountJobRunner.allowed("GET", url);
        }
        for (String denied : Set.of("http://localhost/v2/read", "https://x/v2/create", "https://x/v2/invite",
                "https://x/v2/join", "https://a:b@x/v2/read", "https://x/v2/read?data=x", "https://x/v2/get#x",
                "https://x/v2/get/data", "content://x/v2/read", "file:///v2/read", "https://x/v1/read",
                "https://x/../v2/read", "javascript:void(0)", "bad URL")) assert !AccountJobRunner.allowed("POST", denied);
    }

    public static void main(String[] args) {
        schedule();
        run();
        network();
    }
}
`

const temp = mkdtempSync(join(tmpdir(), 'omron-jobs-jvm-'))
try {
  const file = join(temp, 'AccountJobTest.java')
  writeFileSync(file, test)
  const sources = ['AccountJobPlan', 'AccountJobRunner'].map((name) => join(src, name + '.java'))
  execFileSync('javac', ['--release', '21', '-Xlint:all', '-Werror', '-d', temp, ...sources, file], {
    stdio: 'inherit',
  })
  execFileSync('java', ['-ea', '-cp', temp, pkg + '.AccountJobTest'], { stdio: 'inherit' })
  console.log('PASS: Android account job consent, recovery, cancellation, stale runs, retries, JS protocol and HTTPS')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
