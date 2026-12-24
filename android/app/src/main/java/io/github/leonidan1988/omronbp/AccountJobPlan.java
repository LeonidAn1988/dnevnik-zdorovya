package io.github.leonidan1988.omronbp;

import java.util.UUID;

/**
 * Serialized off the UI thread. A job knows only a random consent generation.
 * Renewing consent, even for the same device, fences off every old callback.
 */
final class AccountJobPlan {
    static final int PERIODIC = 0x414301;
    static final int ONCE = 0x414302;
    static final int FOLLOW_UP = 0x414303;
    static final long INTERVAL = 15 * 60_000L;
    static final long BACKOFF = 30_000L;

    record State(String device, String epoch, long lastRun, String result) {}

    interface Backend {
        State read();
        void store(State state);
        boolean ensure(int id, String epoch);
        void cancel(String epoch);
        int runningId();
    }

    private final Backend backend;

    AccountJobPlan(Backend backend) {
        this.backend = backend;
    }

    static boolean valid(String device) {
        return device != null && device.matches("[A-Za-z0-9_-]{43}");
    }

    State current(String epoch) {
        State state = backend.read();
        return state != null && state.epoch().equals(epoch) ? state : null;
    }

    private State forDevice(String device) {
        if (!valid(device)) throw new IllegalArgumentException();
        State state = backend.read();
        return state != null && device.equals(state.device()) ? state : null;
    }

    private void clear(State state) {
        try {
            backend.store(null);
        } finally {
            backend.cancel(state.epoch());
        }
    }

    void stop(String device) {
        State state = forDevice(device);
        if (state != null) clear(state);
    }

    State start(String device) {
        State state = forDevice(device);
        if (state != null) return restore(true);
        State previous = backend.read();
        if (previous != null) clear(previous);
        state = new State(device, UUID.randomUUID().toString(), 0, null);
        backend.store(state);
        boolean scheduled = false;
        try {
            scheduled = backend.ensure(PERIODIC, state.epoch());
        } finally {
            if (!scheduled) clear(state);
        }
        if (!scheduled) return null;
        wake(state);
        return state;
    }

    State status(String device, boolean wake) {
        return forDevice(device) == null ? null : restore(wake);
    }

    State restore(boolean wake) {
        State state = backend.read();
        if (state == null) return null;
        // A force stop can remove jobs. Repair on the next explicit launch.
        if (!backend.ensure(PERIODIC, state.epoch())) throw new IllegalStateException();
        if (wake) wake(state);
        return state;
    }

    private void wake(State state) {
        // Never replace a running job. An edit arriving mid-transfer needs
        // another pass, even if the earlier snapshot is about to be committed.
        int next = backend.runningId() == ONCE ? FOLLOW_UP : ONCE;
        try {
            backend.ensure(next, state.epoch());
        } catch (IllegalStateException | SecurityException quota) {
            // The persisted periodic task is already registered. Refusal of
            // an extra wake-up cannot be reported as a disabled account.
        }
    }

    boolean finish(String epoch, String result, long now) {
        State state = current(epoch);
        if (state == null) return false;
        if ("disconnected".equals(result)) {
            clear(state);
            return false;
        }
        backend.store(new State(state.device(), epoch, now, result));
        return "retry".equals(result) || "reminders".equals(result);
    }
}
