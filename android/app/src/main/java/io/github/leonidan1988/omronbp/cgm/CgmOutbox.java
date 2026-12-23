package io.github.leonidan1988.omronbp.cgm;

import java.util.function.LongSupplier;
import java.util.function.Predicate;

import static io.github.leonidan1988.omronbp.cgm.CgmMonitor.*;
import static io.github.leonidan1988.omronbp.cgm.CgmStore.*;

/** Durable, single-slot technical delivery. Never hold a SQLite transaction across an OS call. */
final class CgmOutbox {
    private static final long CANCEL_RETRY_MS = 60_000;
    private final CgmStore store;
    private final LongSupplier clock;
    private final Predicate<Binding> authorized;
    private final CgmNotice notice;

    CgmOutbox(CgmStore store, LongSupplier clock, Predicate<Binding> authorized, CgmNotice notice) {
        this.store = store;
        this.clock = clock;
        this.authorized = authorized;
        this.notice = notice;
    }

    long deadline(Checkpoint c) {
        Posted posted = store.posted();
        Gap gap = store.current(c);
        long now = clock.getAsLong();
        long retry = store.retry();
        if (gap != null) {
            if (posted != null) return retry > 0 ? retry : gap.expires();
            return "pending".equals(gap.delivery()) ? now : 0;
        }
        if (c == null || c.state().lastFreshAt() <= c.state().invalidThrough()) return retry;
        long due = Math.addExact(c.state().lastFreshAt(), c.state().freshForMs() + 1);
        return retry > 0 ? Math.min(retry, due) : due;
    }

    void flush(boolean allowPending) {
        Checkpoint c = store.load();
        Gap gap = store.current(c);
        Posted old = store.posted();
        if (old != null) {
            // A crash after claiming may have occurred on either side of notify(). Do not replay.
            boolean keep = store.retry() == 0 && matches(old, c, gap) && "submitted".equals(gap.delivery())
                    && refusal(c, gap, clock.getAsLong()) == null && "ready".equals(notice.availability());
            if (keep) return;
            store.db.transaction(() -> {
                store.delivered(old, "uncertain", clock.getAsLong());
                return null;
            });
            // A previous notice still owns the slot. Keep checking the new
            // incident for expiry, revocation and denial while cancellation retries.
            if (!cancel()) allowPending = false;
        }
        if (gap == null || !"pending".equals(gap.delivery())) return;
        long gen = c.binding().generation();
        long now = clock.getAsLong();
        String blocked = refusal(c, gap, now);
        // A history-only callback after a crash cannot post, but must remember
        // any denial it observes. Re-enabling a channel never replays old gaps.
        if (blocked == null) {
            String access = notice.availability();
            if (!"ready".equals(access)) blocked = access;
        }
        if (blocked != null) {
            store.suppressPending(gen, blocked, now);
            return;
        }
        if (!allowPending) return;

        Posted key = new Posted(gen, gap.since());
        store.db.transaction(() -> {
            store.claim(key, now);
            return null;
        });
        // Last check after durable claim. A denied or expired incident is never sent on a later grant.
        Checkpoint selected = store.load();
        Gap current = store.current(selected);
        String result = matches(key, selected, current)
                ? refusal(selected, current, clock.getAsLong()) : "cancelled";
        if (result == null) result = notice.post(gap.expires());
        finish(key, result);
    }

    private void finish(Posted key, String result) {
        store.db.transaction(() -> {
            store.delivered(key, result, clock.getAsLong());
            if (!"submitted".equals(result) && !"failed".equals(result)) store.clearPosted();
            return null;
        });
        if ("failed".equals(result)) cancel();
    }

    private boolean cancel() {
        if (notice.cancel()) {
            store.clearPosted();
            return true;
        }
        long now = clock.getAsLong();
        store.retryAt(now, now + CANCEL_RETRY_MS);
        return false;
    }

    private String refusal(Checkpoint c, Gap gap, long now) {
        if (!c.enabled()) return "disabled";
        State s = c.state();
        if (now < s.checkedAt() || s.lastFreshAt() <= s.invalidThrough()) return "clock-rollback";
        if (now >= gap.expires()) return "expired";
        if (!authorized.test(c.binding())) return "revoked";
        return null;
    }

    private static boolean matches(Posted key, Checkpoint c, Gap gap) {
        return gap != null && c.binding().generation() == key.generation() && gap.since() == key.since();
    }
}
