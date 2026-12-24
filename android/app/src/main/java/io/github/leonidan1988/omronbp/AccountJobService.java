package io.github.leonidan1988.omronbp;

import android.annotation.SuppressLint;
import android.app.job.JobParameters;
import android.app.job.JobService;
import android.os.Handler;
import android.os.Looper;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;
import java.lang.ref.WeakReference;
import java.util.HashMap;
import java.util.function.Consumer;

/**
 * Uses the app's normal WebView profile and HTTPS origin for IndexedDB.
 * No Capacitor bridge, Activity, exported web server or separate process.
 * WebView lifetime and job lifecycle callbacks are confined to the main looper.
 */
public final class AccountJobService extends JobService {
    private static WeakReference<MainActivity> foreground = new WeakReference<>(null);
    private static volatile Active active;

    static void visible(MainActivity activity) {
        foreground = new WeakReference<>(activity);
        if (active != null) active.end(false);
    }

    static void hidden(MainActivity activity) {
        if (foreground.get() != activity) return;
        foreground.clear();
        AccountSyncJobs.requestIfEnabled(activity);
    }

    static int runningId() {
        Active current = active;
        return current == null ? 0 : current.params.getJobId();
    }

    static void cancel(String epoch) {
        Active current = active;
        if (current != null && current.epoch.equals(epoch)) {
            current.main.post(() -> current.end(false));
        }
    }

    @Override public boolean onStartJob(JobParameters params) {
        String epoch = params.getExtras().getString(AccountJobStore.EPOCH);
        if (epoch == null || foreground.get() != null) return false;
        if (active != null) {
            // A second one-shot can arrive while a periodic or previous edit
            // is running. Do another pass after completion, never in parallel.
            if (active.epoch.equals(epoch) && params.getJobId() != AccountJobPlan.PERIODIC) active.again = true;
            return false;
        }
        Active job = new Active(params, epoch);
        active = job;
        job.main.postDelayed(job::timeout, AccountJobRunner.TIMEOUT);
        AccountJobStore.IO.execute(job::check);
        return true;
    }

    @Override public boolean onStopJob(JobParameters params) {
        Active job = active;
        if (job == null || job.params.getJobId() != params.getJobId()
                || !job.epoch.equals(params.getExtras().getString(AccountJobStore.EPOCH))) return false;
        job.release();
        return true;
    }

    @Override public void onDestroy() {
        if (active != null && active.service() == this) active.release();
        super.onDestroy();
    }

    private final class Active extends WebViewClient implements AccountJobRunner.Page {
        final Handler main = new Handler(Looper.getMainLooper());
        final JobParameters params;
        final String epoch;
        private WebView view;
        private AccountJobRunner runner;
        private boolean again;
        private boolean completing;

        Active(JobParameters params, String epoch) {
            this.params = params;
            this.epoch = epoch;
        }

        AccountJobService service() {
            return AccountJobService.this;
        }

        void check() {
            try {
                AccountJobPlan.State state = AccountJobStore.open(service()).current(epoch);
                main.post(() -> {
                    if (state == null) end(false);
                    else open(state.device());
                });
            } catch (RuntimeException unavailable) {
                main.post(() -> end(true));
            }
        }

        @SuppressLint("SetJavaScriptEnabled")
        @SuppressWarnings("deprecation")
        private void open(String device) {
            if (active != this || completing) return;
            try {
                runner = new AccountJobRunner(device, this);
                view = new WebView(getApplicationContext());
                WebSettings settings = view.getSettings();
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setAllowFileAccessFromFileURLs(false);
                settings.setAllowUniversalAccessFromFileURLs(false);
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                settings.setJavaScriptCanOpenWindowsAutomatically(false);
                settings.setGeolocationEnabled(false);
                settings.setBlockNetworkImage(true);
                settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
                settings.setDomStorageEnabled(true);
                settings.setJavaScriptEnabled(true);
                view.setWebViewClient(this);
                view.loadUrl(AccountJobRunner.PAGE);
            } catch (RuntimeException unavailable) {
                finish("retry", null);
            }
        }

        @Override public boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
            // App-initiated loadUrl does not call this callback. Block every navigation.
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (active == this && !request.isRedirect()) {
                if (request.isForMainFrame()) {
                    if (AccountJobRunner.PAGE.equals(url) && "GET".equals(request.getMethod())) {
                        HashMap<String, String> headers = new HashMap<>();
                        headers.put("Cache-Control", "no-store");
                        // The asset itself restricts script-src to its build-time hash.
                        headers.put("Content-Security-Policy", "frame-ancestors 'none'; form-action 'none'; "
                                + "connect-src https:; base-uri 'none'; object-src 'none'");
                        try {
                            return new WebResourceResponse("text/html", "UTF-8", 200, "OK", headers,
                                    getAssets().open("account-sync.html"));
                        } catch (IOException missing) {
                            main.post(() -> finish("invalid", null));
                        }
                    }
                } else if (AccountJobRunner.allowed(request.getMethod(), url)) {
                    return null;
                }
            }
            return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, null);
        }

        @Override public void onPageFinished(WebView web, String url) {
            if (view == web && AccountJobRunner.PAGE.equals(url)) runner.ready();
        }

        @Override public void onReceivedError(WebView web, WebResourceRequest request, WebResourceError error) {
            if (view == web && request.isForMainFrame()) finish("retry", null);
        }

        @Override public boolean onRenderProcessGone(WebView web, RenderProcessGoneDetail detail) {
            if (view == web) finish("retry", null);
            return true;
        }

        @Override public void evaluate(String script, Consumer<String> callback) {
            if (view == null) return;
            try {
                view.evaluateJavascript(script, result -> {
                    if (active == this && view != null) callback.accept(result);
                });
            } catch (RuntimeException unavailable) {
                finish("retry", null);
            }
        }

        @Override public void later(Runnable callback, long delay) {
            main.postDelayed(callback, delay);
        }

        void timeout() {
            if (active != this) return;
            if (completing) {
                end(true);
                return;
            }
            if (runner != null) runner.cancel();
            finish("retry", null);
        }

        @Override public void finish(String result, String reminders) {
            if (active != this || completing) return;
            completing = true;
            destroyView();
            AccountJobStore.IO.execute(() -> {
                if (active != this) return;
                try {
                    AccountJobPlan plan = AccountJobStore.open(service());
                    if (plan.current(epoch) == null) {
                        main.post(() -> end(false));
                        return;
                    }
                    String outcome = result;
                    if (reminders != null && !AccountReminderPlan.apply(service(), reminders, () -> active == this)) {
                        outcome = "reminders";
                    }
                    if (active != this) return;
                    boolean retry = plan.finish(epoch, outcome, System.currentTimeMillis());
                    // Ask JobScheduler for a retry if another one-shot arrived
                    // mid-transfer. Scheduling the same ID before jobFinished
                    // is processed could cancel the job or swallow the edit.
                    main.post(() -> end(retry || (again && !"disconnected".equals(result))));
                } catch (RuntimeException unavailable) {
                    main.post(() -> end(true));
                }
            });
        }

        private void destroyView() {
            WebView web = view;
            view = null;
            if (web != null) web.destroy();
        }

        void release() {
            active = null;
            main.removeCallbacksAndMessages(null);
            if (runner != null) runner.cancel();
            destroyView();
        }

        void end(boolean retry) {
            if (active != this) return;
            release();
            jobFinished(params, retry);
        }
    }
}
