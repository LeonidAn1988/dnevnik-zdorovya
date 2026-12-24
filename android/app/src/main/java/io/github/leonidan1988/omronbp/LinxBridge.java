package io.github.leonidan1988.omronbp;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/** Explicit enrollment only. No notification text or raw events cross the bridge. */
@CapacitorPlugin(name = "LinxBridge")
public final class LinxBridge extends Plugin {
    private volatile boolean resumed;

    @PluginMethod public void permission(PluginCall call) {
        if (!resumed || Build.VERSION.SDK_INT < 29) { call.reject("inactive"); return; }
        getActivity().runOnUiThread(() -> {
            if (!resumed) { call.reject("inactive"); return; }
            try {
                getActivity().startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS));
                call.resolve();
            } catch (RuntimeException unavailable) {
                call.reject("unavailable");
            }
        });
    }

    @PluginMethod public void status(PluginCall call) { command(call, "status"); }
    @PluginMethod public void start(PluginCall call) { command(call, "start"); }
    @PluginMethod public void stop(PluginCall call) { command(call, "stop"); }

    private void command(PluginCall call, String action) {
        Context app = getContext().getApplicationContext();
        AccountJobStore.IO.execute(() -> {
            try {
                String device = call.getString("device");
                if (!AccountJobPlan.valid(device)) throw new IllegalStateException();
                if (action.equals("start")) {
                    if (!resumed || Build.VERSION.SDK_INT < 29) throw new IllegalStateException();
                    AccountJobPlan.State state = AccountJobStore.open(app).status(device, false);
                    if (state == null) throw new IllegalStateException();
                    LinxSource.configure(app, device, state.epoch(), call.getString("person"), call.getString("pair"));
                }
                if (action.equals("stop")) LinxSource.stop(app, device);
                JSONObject state = LinxSource.status(app);
                JSObject result = new JSObject();
                result.put("supported", Build.VERSION.SDK_INT >= 29);
                for (String key : new String[]{"installed", "granted", "connected"}) result.put(key, state.optBoolean(key));
                boolean enabled = state.optBoolean("enabled") && device.equals(state.optString("device"));
                result.put("enabled", enabled);
                if (enabled) {
                    for (String key : new String[]{"person", "lastAt", "result"}) result.put(key, state.opt(key));
                }
                call.resolve(result);
            } catch (RuntimeException unavailable) {
                call.reject("unavailable");
            }
        });
    }

    @Override protected void handleOnResume() { resumed = true; }
    @Override protected void handleOnPause() { resumed = false; }
    @Override protected void handleOnDestroy() { resumed = false; }
}
