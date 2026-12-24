package io.github.leonidan1988.omronbp;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Handler;
import android.os.Looper;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import org.json.JSONObject;

/**
 * Starts on the notification callback, even when the Activity has stopped.
 * A short retry belongs to the bound listener, not to the 15 minute diary job.
 * The encrypted account is only opened by the bundled page. No tokens, values
 * or sender text in intents, diagnostics, system notices or a second key store.
 */
final class LinxDispatch {
    private static volatile LinxDispatch active;
    private static final Handler MAIN = new Handler(Looper.getMainLooper());
    private final Context app;
    private final Handler timer = new Handler(Looper.getMainLooper());
    private Attempt attempt;
    private ConnectivityManager.NetworkCallback network;
    private int failures;
    private boolean rerun;
    private volatile boolean cancelled;

    private LinxDispatch(Context app) { this.app = app; }

    static void ready(Context context) {
        Context app = context.getApplicationContext();
        MAIN.post(() -> {
            if (active != null && active.cancelled) active.stop();
            if (active == null) active = new LinxDispatch(app);
            active.pump();
        });
    }

    static void cancel() {
        LinxDispatch prior = active;
        if (prior != null) {
            prior.cancelled = true;
            MAIN.post(prior::stop);
        }
    }

    private void stop() {
        if (active != this) return;
        active = null;
        timer.removeCallbacksAndMessages(null);
        unwatch();
        if (attempt != null) attempt.close();
    }

    private void unwatch() {
        if (network == null) return;
        try { app.getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network); }
        catch (RuntimeException unavailable) { /* Stale callbacks cannot restart a closed sender. */ }
        network = null;
    }

    // Keep a single callback only while this queue is draining. A handover
    // may replace the default network without any interval of no connection.
    private void watch(ConnectivityManager cm, Network initial) {
        if (network != null) return;
        network = new ConnectivityManager.NetworkCallback() {
            private Network last = initial;

            @Override public void onAvailable(Network n) {
                MAIN.post(() -> {
                    if (active != LinxDispatch.this || network != this || cancelled || n.equals(last)) return;
                    last = n;
                    failures = 0;
                    if (attempt == null || attempt.closed) { pump(); return; }
                    // A preparing attempt will read the current network itself.
                    // Retry a stranded request with the same nonce. Only the
                    // replacement WebView can complete it and advance the queue.
                    if (attempt.web != null && !n.equals(attempt.path)) {
                        rerun = true;
                        attempt.finish("retry");
                    }
                });
            }

            @Override public void onLost(Network n) {
                MAIN.post(() -> {
                    if (active != LinxDispatch.this || network != this || cancelled) return;
                    if (n.equals(last)) last = null;
                    if (attempt != null && n.equals(attempt.path)) attempt.finish("retry");
                });
            }
        };
        try { cm.registerDefaultNetworkCallback(network); }
        catch (RuntimeException unavailable) { network = null; } // Timer retries remain available.
    }

    private void retry() {
        if (active != this) return;
        timer.postDelayed(this::pump, 1000L << Math.min(3, failures++));
    }

    private void pump() {
        if (active != this) return;
        if (attempt != null) { rerun = true; return; }
        timer.removeCallbacksAndMessages(null);
        rerun = false;
        attempt = new Attempt();
        AccountJobStore.IO.execute(attempt::prepare);
    }

    private final class Attempt extends PrivateJobPage {
        private WebView web;
        private Network path;
        private String nonce;
        private String device;
        private String epoch;
        private boolean started;
        private volatile boolean closed;

        @Override Context context() { return app; }
        @Override boolean current() { return active == LinxDispatch.this && !closed && !cancelled && LinxListener.connected(); }
        @Override boolean allow(String method, String url) { return AccountJobRunner.allowed(method, url, true); }

        void prepare() {
            if (!current()) return;
            try {
                JSONObject status = LinxSource.status(app);
                device = status.optString("device");
                epoch = status.optString("epoch");
                JSONObject event = status.optBoolean("enabled") ?
                        LinxSource.pending(app, device, epoch) : null;
                if (event != null) nonce = event.getString("nonce");
            } catch (Exception unavailable) {
                // Storage or authorization failed. Do not retry without a newly validated event.
                nonce = null;
            }
            MAIN.post(() -> {
                if (!current()) return;
                if (nonce == null) {
                    attempt = null;
                    if (rerun) pump(); else stop();
                    return;
                }
                try {
                    ConnectivityManager cm = app.getSystemService(ConnectivityManager.class);
                    if (cm != null) {
                        path = cm.getActiveNetwork();
                        watch(cm, path);
                        if (path == null) { finish("retry"); return; }
                    }
                    timer.postDelayed(() -> finish("retry"), 15_000);
                    web = createView();
                    web.loadUrl(AccountJobRunner.PAGE);
                } catch (RuntimeException unavailable) { finish("retry"); }
            });
        }

        @Override public void onPageFinished(WebView page, String url) {
            if (!current() || page != web || !AccountJobRunner.PAGE.equals(url) || started) return;
            started = true;
            AccountJobStore.IO.execute(() -> {
                if (!current()) return;
                // Recheck the grant and installation *after* WebView startup.
                try {
                    JSONObject event = LinxSource.pending(app, device, epoch);
                    if (event == null || !nonce.equals(event.optString("nonce"))) {
                        MAIN.post(() -> finish("expired"));
                        return;
                    }
                    String script = "window.sendLinxEvent(" + JSONObject.quote(device) + "," +
                            JSONObject.quote(event.getString("pair")) + "," + event.toString() + ");void 0";
                    MAIN.post(() -> {
                        if (!current()) return;
                        try { web.evaluateJavascript(script, ignored -> poll()); }
                        catch (RuntimeException unavailable) { finish("retry"); }
                    });
                } catch (Exception unavailable) { MAIN.post(() -> finish("retry")); }
            });
        }

        void poll() {
            if (!current()) return;
            try {
                web.evaluateJavascript("window.linxResult", result -> {
                    if (!current()) return;
                    switch (result == null ? "" : result) {
                        case "\"running\"" -> timer.postDelayed(this::poll, 120);
                        case "\"sent\"" -> finish("sent");
                        case "\"expired\"" -> finish("expired");
                        case "\"disabled\"" -> finish("disabled");
                        default -> finish("retry");
                    }
                });
            } catch (RuntimeException unavailable) { finish("retry"); }
        }

        @Override public void onReceivedError(WebView page, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) finish("retry");
        }
        @Override public boolean onRenderProcessGone(WebView page, RenderProcessGoneDetail detail) {
            finish("retry");
            return true;
        }

        void close() {
            if (closed) return;
            closed = true;
            if (web != null) web.destroy();
            web = null;
        }

        void finish(String result) {
            if (!current()) return;
            timer.removeCallbacksAndMessages(null);
            close();
            AccountJobStore.IO.execute(() -> {
                if (active != LinxDispatch.this) return;
                try {
                    if (result.equals("disabled")) {
                        JSONObject status = LinxSource.status(app);
                        JSONObject head = LinxSource.pending(app, status.optString("device"), status.optString("epoch"));
                        if (head != null && nonce.equals(head.optString("nonce"))) LinxSource.clear(app);
                    } else if (result.equals("sent")) LinxSource.ack(app, nonce);
                    else if (result.equals("expired")) LinxSource.expired(app, nonce);
                } catch (RuntimeException unavailable) {
                    MAIN.post(LinxDispatch.this::stop);
                    return;
                }
                MAIN.post(() -> {
                    if (active != LinxDispatch.this) return;
                    attempt = null;
                    if (result.equals("disabled")) { stop(); return; }
                    if (result.equals("retry") && !rerun) retry();
                    else { failures = 0; pump(); }
                });
            });
        }
    }
}
