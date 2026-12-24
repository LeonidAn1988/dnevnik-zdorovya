package io.github.leonidan1988.omronbp;

import android.content.Context;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/** The bridge accepts only the device digest. All credentials stay in IndexedDB. */
@CapacitorPlugin(name = "AccountSyncJobs")
public final class AccountSyncJobs extends Plugin {
    private enum Command { START, STOP, STATUS, REQUEST }
    private volatile boolean resumed;
    private volatile boolean destroyed;

    @PluginMethod public void start(PluginCall call) { command(call, Command.START); }
    @PluginMethod public void stop(PluginCall call) { command(call, Command.STOP); }
    @PluginMethod public void status(PluginCall call) { command(call, Command.STATUS); }
    @PluginMethod public void request(PluginCall call) { command(call, Command.REQUEST); }

    private void command(PluginCall call, Command command) {
        String device = call.getString("device");
        Context app = getContext().getApplicationContext();
        AccountJobStore.IO.execute(() -> {
            try {
                if (command == Command.START && (destroyed || !resumed)) {
                    call.reject("inactive");
                    return;
                }
                AccountJobPlan plan = AccountJobStore.open(app);
                AccountJobPlan.State state = switch (command) {
                    case START -> plan.start(device);
                    case STOP -> {
                        plan.stop(device);
                        LinxSource.stop(app, device);
                        yield null;
                    }
                    case STATUS, REQUEST -> plan.status(device, command == Command.REQUEST);
                };
                JSObject result = new JSObject();
                result.put("enabled", state != null);
                if (state != null && state.lastRun() > 0) {
                    result.put("lastRun", state.lastRun());
                    result.put("result", state.result());
                }
                call.resolve(result);
            } catch (RuntimeException unavailable) {
                call.reject("unavailable");
            }
        });
    }

    /** Native producers can signal a change, never enable a new account. */
    public static void requestIfEnabled(Context context) {
        AccountJobStore.restore(context, true, null);
    }

    @Override protected void handleOnResume() {
        resumed = true;
        AccountJobStore.restore(getContext(), false, null);
    }

    @Override protected void handleOnPause() {
        resumed = false;
    }

    @Override protected void handleOnDestroy() {
        destroyed = true;
    }
}
