package io.github.leonidan1988.omronbp;

import java.net.URI;
import java.util.function.Consumer;

/** Protocol of the private, self-contained page bundled in this APK. */
final class AccountJobRunner {
    static final String PAGE = "https://localhost/account-sync.html";
    static final long TIMEOUT = 150_000L;
    static final long POLL = 500L;

    interface Page {
        void evaluate(String script, Consumer<String> result);
        void later(Runnable callback, long delay);
        void finish(String result, String reminders);
    }

    private final String device;
    private final Page page;
    private boolean started;
    private boolean ended;

    AccountJobRunner(String device, Page page) {
        if (!AccountJobPlan.valid(device)) throw new IllegalArgumentException();
        this.device = device;
        this.page = page;
    }

    // Only the account exchange and previously requested disconnection can
    // use the network. A custom HTTPS endpoint may include a path prefix.
    static boolean allowed(String method, String url) {
        return allowed(method, url, false);
    }

    static boolean allowed(String method, String url, boolean linx) {
        if (url == null || url.length() > 540 || !("POST".equals(method) || "OPTIONS".equals(method))) return false;
        try {
            URI uri = URI.create(url);
            return "https".equals(uri.getScheme()) && uri.getHost() != null
                    && uri.getUserInfo() == null && uri.getQuery() == null && uri.getFragment() == null
                    && !uri.getRawPath().contains("/../") && !uri.getRawPath().contains("/./")
                    && uri.getRawPath().matches("/([A-Za-z0-9_~.-]+/)*v2/" + (linx ? "signal" : "(read|get|missing|put|commit|revoke|leave)"));
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    }

    void ready() {
        if (started || ended) return;
        started = true;
        page.evaluate("window.runDiaryJob('" + device + "');void 0", ignored -> poll());
    }

    private void poll() {
        if (ended) return;
        page.evaluate("window.diaryJobResult", value -> {
            if (ended) return;
            switch (value == null ? "" : value) {
                case "\"running\"" -> page.later(this::poll, POLL);
                case "\"done\"" -> page.evaluate("window.diaryReminders || null", plan -> {
                    // Even an empty plan matters. It can remove obsolete alarms.
                    if (plan == null || "null".equals(plan)) finish("reminders", null);
                    else finish("done", plan);
                });
                case "\"review\"" -> finish("review", null);
                case "\"reminders\"" -> finish("reminders", null);
                case "\"disconnected\"" -> finish("disconnected", null);
                case "\"retry\"" -> finish("retry", null);
                default -> finish("invalid", null);
            }
        });
    }

    private void finish(String result, String reminders) {
        if (ended) return;
        ended = true;
        page.finish(result, reminders);
    }

    void cancel() {
        if (ended) return;
        ended = true;
        if (started) page.evaluate("window.cancelDiaryJob()", ignored -> {});
    }
}
