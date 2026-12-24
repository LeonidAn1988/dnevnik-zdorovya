package io.github.leonidan1988.omronbp;

import android.annotation.SuppressLint;
import android.content.Context;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.IOException;
import java.util.HashMap;

/** One signed, offline HTML asset. No Activity, Capacitor bridge, navigation or external resources. */
abstract class PrivateJobPage extends WebViewClient {
    abstract Context context();
    abstract boolean allow(String method, String url);
    abstract boolean current();

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    final WebView createView() {
        WebView view = new WebView(context());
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
        return view;
    }

    @Override public final boolean shouldOverrideUrlLoading(WebView web, WebResourceRequest request) {
        return true;
    }

    @Override public final WebResourceResponse shouldInterceptRequest(WebView web, WebResourceRequest request) {
        String url = request.getUrl().toString();
        if (current() && !request.isRedirect()) {
            if (request.isForMainFrame()) {
                if (AccountJobRunner.PAGE.equals(url) && "GET".equals(request.getMethod())) {
                    HashMap<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    headers.put("Content-Security-Policy", "frame-ancestors 'none'; form-action 'none'; "
                            + "connect-src https:; base-uri 'none'; object-src 'none'");
                    try {
                        return new WebResourceResponse("text/html", "UTF-8", 200, "OK", headers,
                                context().getAssets().open("account-sync.html"));
                    } catch (IOException missing) {
                        // Fail closed. The client's main-frame error or deadline will terminate the job.
                    }
                }
            } else if (allow(request.getMethod(), url)) return null;
        }
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Blocked", null, null);
    }
}
