package io.github.leonidan1988.omronbp.cgm;

import java.util.HashMap;
import java.util.List;
import java.util.function.LongSupplier;
import java.util.function.Predicate;
import java.util.regex.Pattern;

import static io.github.leonidan1988.omronbp.cgm.CgmMonitor.*;
import static io.github.leonidan1988.omronbp.cgm.CgmStore.*;

/**
 * Internal port for a verified native adapter, never a receiver of raw intents or WebView input.
 * All commands including alarm callbacks run on one serial worker in the app process.
 * Timeouts come from a confirmed source contract. A new binding never inherits opt-in.
 */
final class CgmSync {
    record Point(String id, long measured, String value, String origin) {}
    record Reading(String id, long measured, long received, String value, String unit, String origin) {}
    record Window(Binding binding, String unit, long from, long to, long cursor, long total) {}
    record Batch(int added, int identical, long cursor) {}
    private record Commit(Batch batch, boolean opened) {}
    record Diagnostic(String status, boolean backfill, long lastFreshAt, boolean enabled,
                      String availability, String delivery, long nextCheck, boolean timerScheduled) {}

    interface Timer {
        /** Replace the single wake-up. A zero deadline cancels it. */
        boolean replace(long generation, long at);
    }

    private static final int PAGE = 512;
    private static final Pattern ID = Pattern.compile("[!-~]{1,128}");
    // Preserve the supplied precision. The adapter verifies unit, quality, scale and device range.
    private static final Pattern DECIMAL = Pattern.compile("(?:0|[1-9][0-9]{0,8})(?:\\.[0-9]{1,6})?");
    private final CgmStore store;
    private final LongSupplier clock;
    private final Predicate<Binding> authorized;
    private final CgmNotice notice;
    private final Timer timer;
    private final CgmOutbox outbox;

    CgmSync(CgmSql db, LongSupplier clock, Predicate<Binding> authorized, CgmNotice notice, Timer timer) {
        this.store = new CgmStore(db);
        this.clock = clock;
        this.authorized = binding -> {
            try { return authorized.test(binding); }
            catch (RuntimeException unavailable) { return false; }
        };
        this.notice = notice;
        this.timer = timer;
        this.outbox = new CgmOutbox(store, clock, this::stillAuthorized, notice);
    }

    long epoch() { return store.epoch(); }

    long resumeCursor(Binding b) {
        requireAccess(b);
        return store.db.transaction(() -> readable(b).cursor());
    }

    Binding bind(long expectedEpoch, String person, String source, String session, String unit,
                 long freshForMs, long ttl) {
        if (!id(person) || !id(source) || !id(session) || !("mmol/L".equals(unit) || "mg/dL".equals(unit))
                || ttl <= 0 || ttl > 9_007_199_254_740_991L) {
            throw new IllegalArgumentException("Invalid CGM contract");
        }
        Binding binding = new Binding(person, source, session, Math.addExact(expectedEpoch, 1));
        if (!authorized.test(binding)) throw new SecurityException("Unverified CGM binding");
        long now = clock.getAsLong();
        State initial = start(binding, now, freshForMs);
        store.db.transaction(() -> {
            checkEpoch(expectedEpoch);
            long series = store.selectSeries(binding, unit);
            Checkpoint old = store.load();
            if (old != null) advance(old, now, revoked(old, now), old.cursor());
            store.db.exec("UPDATE control SET epoch=?", binding.generation());
            store.save(new Checkpoint(initial, series, unit, 0, false, ttl));
            return null;
        });
        reconcile(false);
        return binding;
    }

    /** The cursor is a monotone local page number, not a sensor sequence or secret provider token. */
    Batch accept(Binding b, long expected, long next, long received, String unit, List<Point> points) {
        requireAccess(b);
        long now = clock.getAsLong();
        if (now < require(b).state().checkedAt()) {
            // Persist the clock fence, but do not consume even one point or move the cursor.
            apply(b, new Frame(b, now, "sample", "replay", 0));
            throw new IllegalStateException("CGM clock moved backwards");
        }
        if (points == null || points.isEmpty() || points.size() > PAGE || expected < 0 ||
                next != expected + 1 || next <= 0 || next > 9_007_199_254_740_991L || received <= 0 || received > now) {
            throw new IllegalArgumentException("Invalid CGM page");
        }
        Commit committed;
        try {
            committed = store.db.transaction(() -> ingest(b, expected, next, received, unit, points, now));
        } catch (SecurityException lost) {
            // The grant may disappear while committing a large page. Roll back it first,
            // then close access in a separate durable transaction.
            apply(b, new Frame(b, clock.getAsLong(), "signal", "access-revoked", 0));
            throw lost;
        }
        reconcile(committed.opened());
        return committed.batch();
    }

    private Commit ingest(Binding b, long expected, long next, long received, String unit, List<Point> points, long now) {
        Checkpoint c = require(b);
        if (terminal(c) || expected != c.cursor() || !c.unit().equals(unit) || received < c.state().startedAt()) {
            throw new IllegalArgumentException("CGM page outside current contract");
        }
        int added = 0;
        HashMap<String, String> origins = new HashMap<>();
        Frame live = null;
        boolean foundLive = false;
        for (Point p : points) {
            if (p == null || !id(p.id()) || p.measured() <= 0 || p.measured() > received ||
                    p.value() == null || !DECIMAL.matcher(p.value()).matches() ||
                    Double.parseDouble(p.value()) <= 0) throw new IllegalArgumentException("Invalid CGM point");
            boolean current = "live".equals(p.origin());
            String previousOrigin = origins.put(p.id(), p.origin());
            if (previousOrigin != null && !previousOrigin.equals(p.origin())) {
                throw new IllegalArgumentException("Ambiguous CGM origin");
            }
            // One current point per acquisition. A historical page must mark all older points.
            if (current ? foundLive : !("backfill".equals(p.origin()) || "import".equals(p.origin()) ||
                    "replay".equals(p.origin()))) throw new IllegalArgumentException("Invalid CGM origin");
            foundLive |= current;
            if (!store.insert(c.series(), p, received)) continue;
            added++;
            if (current) live = new Frame(b, received, "sample", "live", p.measured());
        }
        // An empty/duplicate/history-only delivery must never be treated as a timer.
        Frame input = live != null ? live : new Frame(b, received, "sample", "backfill", 0);
        Checkpoint saved = advance(c, now, input, next);
        if (!authorized.test(b)) throw new SecurityException("Lost CGM source access");
        return new Commit(new Batch(added, points.size() - added, next), !c.state().open() && saved.state().open());
    }

    void signal(Binding b, String signal, long received) {
        if (!("warming".equals(signal) || "waiting".equals(signal) || "connection-lost".equals(signal) ||
                "access-revoked".equals(signal) || "ended".equals(signal)) || received <= 0 ||
                received > 9_007_199_254_740_991L) {
            throw new IllegalArgumentException("Invalid CGM signal");
        }
        if (!"access-revoked".equals(signal)) requireAccess(b);
        apply(b, new Frame(b, received, "signal", signal, 0));
    }

    void backfill(Binding b, boolean active, long received) {
        requireAccess(b);
        apply(b, new Frame(b, received, "backfill", Boolean.toString(active), 0));
    }

    void optIn(Binding b, boolean enabled) {
        if (enabled) requireAccess(b);
        long now = clock.getAsLong();
        store.db.transaction(() -> {
            Checkpoint c = require(b);
            if (enabled && terminal(c)) throw new IllegalStateException("Inactive CGM session");
            // Resolve any elapsed deadline with the old preference first.
            Checkpoint checked = advance(c, now, null, c.cursor());
            if (!enabled) store.suppressPending(b.generation(), "disabled", now);
            store.save(new Checkpoint(checked.state(), c.series(), c.unit(), c.cursor(), enabled, c.ttl()));
            return null;
        });
        reconcile(false);
    }

    /** Explicit native erase only after fencing the active writer. No deletion on profile switch. */
    void forgetRevokedOwner(String person, long expectedEpoch) {
        if (!id(person)) throw new IllegalArgumentException("Invalid owner");
        store.db.transaction(() -> {
            checkEpoch(expectedEpoch);
            Checkpoint c = store.load();
            if (c != null && person.equals(c.binding().person()) && !"access-revoked".equals(c.state().signal())) {
                throw new IllegalStateException("Revoke CGM access first");
            }
            store.forget(person);
            return null;
        });
        reconcile(false);
    }

    List<Reading> history(Binding b, long from, long until, int limit) {
        if (from < 0 || until <= from || limit < 1 || limit > PAGE) throw new IllegalArgumentException("Invalid range");
        requireRead(b);
        return store.db.transaction(() -> store.history(readable(b), from, until, limit));
    }

    /** A comparison uses a pinned page cursor and an independent count over [from,to). */
    Window window(Binding b, long from, long to) {
        if (from < 0 || to <= from) throw new IllegalArgumentException("Invalid range");
        requireRead(b);
        return store.db.transaction(() -> {
            Checkpoint c = readable(b);
            long total = Long.parseLong(store.db.one("SELECT count(*) FROM samples " +
                    "WHERE series=? AND measured>=? AND measured<?", c.series(), from, to)[0]);
            return new Window(b, c.unit(), from, to, c.cursor(), total);
        });
    }

    List<Reading> page(Window window, long from) {
        if (from < window.from() || from >= window.to()) throw new IllegalArgumentException("Invalid page start");
        requireRead(window.binding());
        return store.db.transaction(() -> {
            Checkpoint c = readable(window.binding());
            if (c.cursor() != window.cursor() || !c.unit().equals(window.unit())) {
                throw new IllegalStateException("Refresh CGM comparison");
            }
            return store.history(c, from, window.to(), PAGE);
        });
    }

    List<Gap> journal(Binding b, int limit) {
        if (limit < 1 || limit > PAGE) throw new IllegalArgumentException("Invalid page size");
        requireRead(b);
        return store.db.transaction(() -> store.journal(readable(b).series(), limit));
    }

    /** Resume or wake-up. An obsolete alarm cannot evaluate a different binding. */
    Diagnostic tick(long expectedEpoch) {
        if (expectedEpoch != epoch()) return null;
        long now = clock.getAsLong();
        String status = store.db.transaction(() -> {
            Checkpoint c = store.load();
            if (c == null) return "unconfigured";
            Frame frame = !terminal(c) && !authorized.test(c.binding()) ? revoked(c, now) : null;
            Step result = step(c.state(), now, frame);
            save(c, result, c.cursor());
            return result.status();
        });
        boolean scheduled = reconcile(true);
        Checkpoint c = store.load();
        if (c == null) return null;
        Gap gap = store.current(c);
        long due = outbox.deadline(c);
        return new Diagnostic(terminal(c) ? c.state().signal() : status, c.state().backfill(), c.state().lastFreshAt(), c.enabled(),
                c.enabled() ? notice.availability() : "disabled", gap == null ? "none" : gap.delivery(),
                due, scheduled && due > 0);
    }

    private void apply(Binding b, Frame frame) {
        boolean opened = store.db.transaction(() -> {
            Checkpoint c = require(b);
            Checkpoint saved = advance(c, clock.getAsLong(), frame, c.cursor());
            return !c.state().open() && saved.state().open();
        });
        reconcile(opened);
    }

    private Checkpoint advance(Checkpoint c, long now, Frame frame, long next) {
        return save(c, step(c.state(), now, frame), next);
    }

    private Checkpoint save(Checkpoint c, Step result, long next) {
        Checkpoint changed = c.advance(result.state(), next);
        if (terminal(changed)) changed = new Checkpoint(changed.state(), c.series(), c.unit(), next, false, c.ttl());
        if (result.event() != null) store.journal(changed, result.event());
        store.save(changed);
        return changed;
    }

    private boolean reconcile(boolean allowPending) {
        outbox.flush(allowPending);
        Checkpoint c = store.load();
        long at = outbox.deadline(c);
        return timer.replace(store.epoch(), at);
    }

    private Checkpoint require(Binding b) {
        Checkpoint c = store.load();
        if (c == null || !c.binding().equals(b)) throw new IllegalStateException("Stale CGM binding");
        return c;
    }

    private void requireAccess(Binding b) {
        Checkpoint c = require(b);
        if (terminal(c)) throw new IllegalStateException("Inactive CGM session");
        requireRead(b);
    }

    private Checkpoint readable(Binding b) {
        Checkpoint c = require(b);
        if ("access-revoked".equals(c.state().signal())) throw new SecurityException("CGM access revoked");
        return c;
    }

    private void requireRead(Binding b) {
        readable(b);
        if (!stillAuthorized(b)) {
            reconcile(false);
            throw new SecurityException("CGM source access revoked");
        }
    }

    /** A failed grant check is terminal, even between claiming an incident and calling Android. */
    private boolean stillAuthorized(Binding b) {
        if (authorized.test(b)) return true;
        store.db.transaction(() -> {
            Checkpoint c = require(b);
            long now = clock.getAsLong();
            return advance(c, now, revoked(c, now), c.cursor());
        });
        return false;
    }

    private void checkEpoch(long expected) {
        if (epoch() != expected) throw new IllegalStateException("Stale CGM generation");
    }

    private static Frame revoked(Checkpoint c, long now) {
        return new Frame(c.binding(), now, "signal", "access-revoked", 0);
    }

    private static boolean terminal(Checkpoint c) {
        return "ended".equals(c.state().signal()) || "access-revoked".equals(c.state().signal());
    }

    private static boolean id(String s) { return s != null && ID.matcher(s).matches(); }
}
