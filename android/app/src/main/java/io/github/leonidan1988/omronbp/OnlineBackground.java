package io.github.leonidan1988.omronbp;

import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** Explicit foreground opt-in only. No pending Activity results, saved calls or intent extras. */
@CapacitorPlugin(name = "OnlineBackground")
public final class OnlineBackground extends Plugin {
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean resumed;

    private static void reply(PluginCall call, OnlineTransfer.Status state) {
        JSObject result = new JSObject();
        result.put("active", state.active());
        if (state.id() != null) {
            result.put("id", state.id());
            result.put("revision", state.revision());
        }
        if (state.active()) result.put("expiresAt", state.expiresAt());
        if (state.error() != null) result.put("error", state.error());
        call.resolve(result);
    }

    @PluginMethod
    public void start(PluginCall call) {
        try {
            long now = System.currentTimeMillis();
            OnlineTransfer.Input input = new OnlineTransfer.Input(call.getData(), now);
            OnlineTransfer transfer = new OnlineTransfer(input, now, SystemClock.elapsedRealtime());
            main.post(() -> {
                if (!resumed || getActivity().isFinishing() || getActivity().isDestroyed()) {
                    transfer.stop("blocked");
                    reply(call, transfer.status(System.currentTimeMillis(), SystemClock.elapsedRealtime()));
                    return;
                }
                OnlineService.start(getContext(), transfer, state -> reply(call, state));
            });
        } catch (Exception invalid) {
            main.post(() -> reply(call, OnlineService.stop(getContext(), "invalid")));
        }
    }

    @PluginMethod
    public void update(PluginCall call) {
        try {
            OnlineTransfer.Input input = new OnlineTransfer.Input(call.getData(), System.currentTimeMillis());
            main.post(() -> reply(call, OnlineService.update(getContext(), input)));
        } catch (Exception invalid) {
            main.post(() -> reply(call, OnlineService.stop(getContext(), "invalid")));
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        main.post(() -> reply(call, OnlineService.status(getContext())));
    }

    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> reply(call, OnlineService.stop(getContext(), null)));
    }

    @Override protected void handleOnResume() {
        resumed = true;
        OnlineService.background(false);
    }

    @Override protected void handleOnPause() {
        resumed = false;
    }

    @Override protected void handleOnStop() {
        OnlineService.background(true);
    }

    @Override protected void handleOnDestroy() {
        resumed = false;
        OnlineService.stop(getContext(), null);
    }
}
