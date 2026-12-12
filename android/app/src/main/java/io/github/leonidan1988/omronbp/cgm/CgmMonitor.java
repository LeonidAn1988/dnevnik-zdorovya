package io.github.leonidan1988.omronbp.cgm;

/**
 * Technical availability of one already verified source. No glucose values, Android APIs or I/O.
 * The owner saves the checkpoint and any journal entry in one transaction. See the executable
 * comparison with src/cgm/source-monitor.ts in tests/cgm-parity.mjs.
 */
public final class CgmMonitor {
    private CgmMonitor() {}

    private static final long MAX_SAFE_INTEGER = 9_007_199_254_740_991L;

    public record Binding(String person, String source, String session, long generation) {}

    // Times are Unix milliseconds. Zero only denotes an absent measurement or last fresh sample.
    public record State(
        Binding binding, long startedAt, long freshForMs, String signal, long activityAt,
        long measuredAt, long receivedAt, boolean backfill, long backfillAt,
        long checkedAt, long invalidThrough, long lastFreshAt, boolean open
    ) {
        private State checkpoint(long checked, long fence, long lastFresh, boolean gapOpen) {
            return new State(binding, startedAt, freshForMs, signal, activityAt, measuredAt, receivedAt,
                backfill, backfillAt, checked, fence, lastFresh, gapOpen);
        }
    }

    /** detail is the sample origin, the source signal or the explicit backfill flag ("true"/"false"). */
    public record Frame(Binding binding, long receivedAt, String kind, String detail, long measuredAt) {}
    public record Event(String kind, long since, long observedAt) {}
    public record Step(State state, String status, Event event) {}

    public static State start(Binding binding, long now, long freshForMs) {
        return start(null, binding, now, freshForMs);
    }

    public static State start(State current, Binding binding, long now, long freshForMs) {
        if (binding == null || blank(binding.person) || blank(binding.source) || blank(binding.session)
                || binding.generation < 0 || binding.generation > MAX_SAFE_INTEGER || !validTime(now)) {
            throw new IllegalArgumentException("Invalid CGM source binding");
        }
        if (current != null && binding.generation <= current.binding.generation) return current;
        if (!validTime(freshForMs)) throw new IllegalArgumentException("Invalid CGM freshness limit");
        return new State(binding, now, freshForMs, "waiting", now, 0, 0, false, now, now, now, 0, false);
    }

    /** Null frame means timer/resume. A missed timer followed by fresh data is history only. */
    public static Step step(State previous, long now, Frame frame) {
        if (!validTime(now) || !validTime(previous.freshForMs)) {
            throw new IllegalArgumentException("Invalid CGM status clock");
        }
        State source = frame == null ? previous : apply(previous, now, frame);
        String status = source.signal;
        if ("receiving".equals(status)) {
            status = source.measuredAt > 0 && now >= source.receivedAt && now - source.measuredAt <= source.freshForMs
                ? "live" : "stale";
        }
        boolean terminal = terminal(status);
        // A verified terminal signal survives clock rollback. An earlier sample cannot become
        // fresh again just because the clock moves forward to the previous check time.
        if (now < previous.checkedAt && !terminal) {
            return new Step(previous.checkpoint(previous.checkedAt, previous.checkedAt,
                previous.lastFreshAt, previous.open), "clock-rollback", null);
        }
        if ("live".equals(status) && source.measuredAt <= previous.invalidThrough) {
            return new Step(previous.checkpoint(now, previous.invalidThrough,
                previous.lastFreshAt, previous.open), "clock-rollback", null);
        }

        long checked = Math.max(now, previous.checkedAt);
        boolean paused = terminal || "waiting".equals(status) || "warming".equals(status);
        boolean fresh = "live".equals(status) && source.measuredAt != previous.measuredAt;
        long last = previous.lastFreshAt;
        String kind = null;
        if (last != 0 && (previous.open || now - last > previous.freshForMs)) {
            if (paused) kind = previous.open ? "cancelled" : null;
            else if (fresh) kind = previous.open ? "recovered" : "missed";
            // A rejected callback or a history update must never serve as the timer.
            else if (!previous.open && (frame == null || (source != previous && !"backfill".equals(frame.kind)))) {
                kind = "opened";
            }
        }
        Event event = kind == null ? null : new Event(kind, last + previous.freshForMs + 1, checked);
        boolean open = !paused && !fresh && (previous.open || "opened".equals(kind));
        long next = paused ? 0 : fresh ? source.measuredAt : last;
        return new Step(source.checkpoint(checked, previous.invalidThrough, next, open), status, event);
    }

    private static State apply(State s, long now, Frame f) {
        if (!s.binding.equals(f.binding) || !validTime(f.receivedAt) || "access-revoked".equals(s.signal)) return s;
        boolean signal = "signal".equals(f.kind);
        boolean terminal = signal && terminal(f.detail);
        if (!terminal && (f.receivedAt < s.startedAt || f.receivedAt > now)) return s;
        if (signal) {
            if ("ended".equals(s.signal) && !"access-revoked".equals(f.detail)) return s;
            if (!terminal) {
                if (!"waiting".equals(f.detail) && !"warming".equals(f.detail) && !"connection-lost".equals(f.detail)) return s;
                if (f.receivedAt < s.activityAt || (s.measuredAt != 0 && f.receivedAt == s.activityAt)) return s;
            }
            return new State(s.binding, s.startedAt, s.freshForMs, f.detail, Math.max(s.activityAt, f.receivedAt),
                s.measuredAt, s.receivedAt, !terminal && s.backfill, s.backfillAt,
                s.checkedAt, s.invalidThrough, s.lastFreshAt, s.open);
        }
        if ("ended".equals(s.signal)) return s;
        if ("backfill".equals(f.kind)) {
            if (f.receivedAt <= s.backfillAt || (!"true".equals(f.detail) && !"false".equals(f.detail))) return s;
            return new State(s.binding, s.startedAt, s.freshForMs, s.signal, s.activityAt, s.measuredAt, s.receivedAt,
                "true".equals(f.detail), f.receivedAt, s.checkedAt, s.invalidThrough, s.lastFreshAt, s.open);
        }
        if (!"sample".equals(f.kind) || !"live".equals(f.detail) || !validTime(f.measuredAt)
                || f.measuredAt > f.receivedAt || f.receivedAt < s.activityAt
                || (!"receiving".equals(s.signal) && f.measuredAt <= s.activityAt)
                || f.measuredAt <= s.measuredAt) return s;
        return new State(s.binding, s.startedAt, s.freshForMs, "receiving", f.receivedAt,
            f.measuredAt, f.receivedAt, s.backfill, s.backfillAt,
            s.checkedAt, s.invalidThrough, s.lastFreshAt, s.open);
    }

    private static boolean terminal(String signal) {
        return "ended".equals(signal) || "access-revoked".equals(signal);
    }

    private static boolean validTime(long value) {
        return value > 0 && value <= MAX_SAFE_INTEGER;
    }

    private static boolean blank(String text) {
        // Match ECMAScript trim(), including non-breaking spaces and the byte order mark.
        if (text == null) return true;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (!(c >= 9 && c <= 13) && c != 0xfeff && !Character.isSpaceChar(c)) return false;
        }
        return true;
    }
}
