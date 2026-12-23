package io.github.leonidan1988.omronbp.cgm;

import java.util.List;
import java.util.function.Predicate;

import static io.github.leonidan1988.omronbp.cgm.CgmMonitor.*;
import static io.github.leonidan1988.omronbp.cgm.CgmSync.*;

/** All times, identities, units and readings here are synthetic test fixtures. */
final class CgmSyncTest implements CgmNotice, AutoCloseable {
    private final String file;
    private HostSql db;
    private CgmSync engine;
    private Binding b;
    private long now = 100, scheduled;
    private Predicate<Binding> grant = ignored -> true;
    private String availability = "ready";
    private int calls, cancellations;
    private boolean cancelWorks = true, alarmWorks = true;
    private Runnable atHandoff = () -> {};

    private CgmSyncTest(String directory, String name) {
        file = directory + "/" + name + ".db";
        reopen();
    }
    private void reopen() {
        if (db != null) db.close();
        db = new HostSql(file);
        engine = new CgmSync(db, () -> now, key -> grant.test(key), this, (epoch, at) -> {
            assert epoch == engine.epoch();
            scheduled = at;
            return alarmWorks;
        });
    }
    private void start(boolean notify) {
        b = engine.bind(engine.epoch(), "test-person", "test-provider", "test-session", "mmol/L", 10, 100000);
        if (notify) engine.optIn(b, true);
    }
    private Point point(long at, String origin) { return new Point("id-" + at, at, "12.30", origin); }
    private Batch push(long cursor, Point... points) {
        return engine.accept(b, cursor, cursor + 1, now, "mmol/L", List.of(points));
    }
    private void live(long cursor, long at) {
        now = at;
        assert push(cursor, point(at, "live")).added() == 1;
    }
    private Diagnostic tick(long at) {
        now = at;
        return engine.tick(b.generation());
    }
    @Override public String availability() { return availability; }
    @Override public String post(long deadline) {
        assert now < deadline;
        if (!"ready".equals(availability)) return availability;
        assert "sending".equals(db.one("SELECT delivery FROM gaps ORDER BY rowid DESC LIMIT 1")[0]);
        calls++;
        atHandoff.run();
        return "submitted";
    }
    @Override public boolean cancel() { cancellations++; return cancelWorks; }
    @Override public void close() { db.close(); }

    private static void rejects(Class<? extends Throwable> expected, Runnable action) {
        try {
            action.run();
            throw new AssertionError("Unexpected success");
        } catch (RuntimeException failure) {
            if (!expected.isInstance(failure)) throw failure;
        }
    }
    private void invalid(Runnable action) { rejects(IllegalArgumentException.class, action); }
    private void stale(Runnable action) { rejects(IllegalStateException.class, action); }
    private void denied(Runnable action) { rejects(SecurityException.class, action); }

    private void batchAndRecovery() {
        start(true);
        assert tick(110).status().equals("waiting") && scheduled == 0;
        Point imported = point(101, "import");
        Point current = point(101, "live");
        invalid(() -> push(0, imported, current));
        invalid(() -> push(0, current, imported));
        invalid(() -> push(0, current, point(102, "live")));
        invalid(() -> push(0, current, point(115, "backfill")));
        invalid(() -> push(0, current, point(99, "bad-origin")));
        invalid(() -> push(0, new Point("x", 101, "0.00", "replay")));
        invalid(() -> engine.accept(b, 0, 1, now, "mg/dL", List.of(current)));
        invalid(() -> engine.accept(b, 0, 2, now, "mmol/L", List.of(current)));
        invalid(() -> engine.accept(b, 0, 1, now + 1, "mmol/L", List.of(current)));
        invalid(() -> engine.accept(b, 0, 1, now, "mmol/L", java.util.Collections.nCopies(513, current)));
        invalid(() -> engine.signal(b, "access-revoked", Long.MAX_VALUE));
        assert engine.history(b, 0, 500, 10).isEmpty();
        assert push(0, imported, imported).equals(new Batch(1, 1, 1));
        Window snapshot = engine.window(b, 0, 150);
        assert snapshot.total() == 1 && engine.page(snapshot, 0).size() == 1;
        assert push(1, current).equals(new Batch(0, 1, 2));
        stale(() -> engine.page(snapshot, 0));
        assert tick(120).status().equals("waiting");
        live(2, 125);
        assert scheduled == 136;
        invalid(() -> push(2, point(121, "backfill")));
        invalid(() -> push(3, point(121, "backfill"), new Point("other", 125, "12.30", "backfill")));
        invalid(() -> push(3, point(121, "backfill"), new Point("id-125", 124, "12.30", "backfill")));
        invalid(() -> push(3, point(121, "backfill"), new Point("id-125", 125, "14.00", "backfill")));
        assert engine.resumeCursor(b) == 3 && engine.history(b, 0, 125, 10).size() == 1;
        db.failOn = "INSERT OR REPLACE INTO active";
        stale(() -> live(3, 140)); // rolls back sample and missed incident, as well as cursor
        reopen();
        assert engine.resumeCursor(b) == 3 && engine.journal(b, 5).isEmpty();
        assert engine.history(b, 0, 500, 10).size() == 2;
        db.afterCommit = () -> { throw new IllegalStateException("before response"); };
        stale(() -> live(3, 140));
        reopen();
        assert engine.resumeCursor(b) == 4;
        assert tick(140).status().equals("live") && calls == 0;
        assert engine.journal(b, 1).get(0).outcome().equals("missed");
        assert engine.history(b, 140, 141, 1).get(0).equals(new Reading("id-140", 140, 140, "12.30", "mmol/L", "live"));
        invalid(() -> engine.history(b, 0, 141, 513));
        db.failOn = "INSERT INTO gaps";
        stale(() -> tick(151));
        reopen();
        assert tick(151).delivery().equals("submitted") && calls == 1;
        assert db.one("PRAGMA integrity_check")[0].equals("ok");
    }

    private void gaps() {
        start(false);
        live(0, 105);
        assert tick(115).status().equals("live");
        assert tick(116).delivery().equals("disabled") && calls == 0;
        engine.optIn(b, true);
        assert tick(120).delivery().equals("disabled") && calls == 0;
        live(1, 121);
        engine.backfill(b, true, 121);
        now = 132;
        push(2, point(132, "replay"));
        push(3, point(110, "backfill"));
        assert calls == 0;
        assert tick(132).backfill() && calls == 1 && scheduled == 100132;
        reopen();
        assert tick(133).delivery().equals("submitted") && calls == 1;
        live(4, 134);
        assert cancellations == 1 && scheduled == 145;
        var gap = engine.journal(b, 1).get(0);
        assert gap.outcome().equals("recovered") && gap.closed() == 134 && gap.attempted() == 132;
        assert gap.delivery().equals("submitted") && gap.recorded() == 132;
        assert tick(100145).delivery().equals("expired") && calls == 1;
        live(5, 100146);
        availability = "channel-disabled";
        assert tick(100157).delivery().equals("channel-disabled");
        availability = "ready";
        assert tick(100160).delivery().equals("channel-disabled") && calls == 1;
        live(6, 100161);
        availability = "denied";
        assert tick(100172).delivery().equals("denied") && calls == 1;
        availability = "ready";
        live(7, 100173);
        alarmWorks = false;
        assert !tick(100184).timerScheduled() && calls == 2;
        engine.optIn(b, false);
        assert cancellations == 2 && scheduled == 0;
        engine.optIn(b, true);
        tick(100185);
        assert calls == 2;
    }

    private void crashBeforeSend() {
        start(true);
        live(0, 110);
        db.afterCommit = () -> { throw new IllegalStateException("before claim"); };
        stale(() -> tick(121));
        reopen();
        assert engine.journal(b, 1).get(0).delivery().equals("pending");
        live(1, 122);
        assert engine.journal(b, 1).get(0).delivery().equals("cancelled");
        assert calls == 0;
        db.afterCommit = () -> { throw new IllegalStateException("before claim"); };
        stale(() -> tick(133));
        reopen();
        assert tick(134).delivery().equals("submitted") && calls == 1;
        live(2, 135);
        atHandoff = () -> { throw new IllegalStateException("crash at handoff"); };
        stale(() -> tick(146));
        reopen();
        assert tick(147).delivery().equals("uncertain") && calls == 2;
        assert cancellations == 2 && scheduled == 0;
        tick(148);
        assert calls == 2;
    }

    private void ownership() {
        grant = key -> false;
        denied(() -> start(true));
        assert engine.epoch() == 0;
        grant = key -> true;
        start(true);
        live(0, 110);
        tick(121);
        Binding old = b;
        Binding wrong = new Binding("other", b.source(), b.session(), b.generation());
        stale(() -> engine.history(wrong, 0, 200, 1));
        stale(() -> engine.signal(wrong, "ended", now));
        stale(() -> engine.forgetRevokedOwner(old.person(), old.generation()));
        invalid(() -> engine.bind(old.generation(), "other", b.source(), b.session(), "mmol/L", 10, 20));
        invalid(() -> engine.bind(old.generation(), b.person(), b.source(), b.session(), "mg/dL", 10, 20));
        assert calls == 1 && cancellations == 0;
        b = engine.bind(old.generation(), "other", old.source(), "s2", "mg/dL", 10, 20);
        assert cancellations == 1 && scheduled == 0;
        assert !tick(125).enabled() && engine.tick(old.generation()) == null;
        assert engine.history(b, 0, 200, 1).isEmpty() && engine.journal(b, 1).isEmpty();
        stale(() -> engine.forgetRevokedOwner(old.person(), old.generation()));
        stale(() -> engine.accept(old, 1, 2, now, "mmol/L", List.of(point(now, "live"))));
        stale(() -> engine.bind(old.generation(), old.person(), old.source(), old.session(), "mmol/L", 10, 20));
        start(true);
        assert engine.history(b, 0, 200, 5).size() == 1;
        assert engine.journal(b, 5).get(0).outcome().equals("cancelled");
        assert push(0, point(110, "live")).identical() == 1 && scheduled == 0;
        live(1, 130);
        tick(141);
        grant = key -> { throw new SecurityException("synthetic access failure"); };
        denied(() -> engine.history(b, 0, 200, 5));
        assert cancellations == 2;
        grant = key -> true;
        denied(() -> engine.journal(b, 10));
        denied(() -> engine.history(b, 0, 200, 5));
        stale(() -> engine.resumeCursor(b));
        assert tick(145).status().equals("access-revoked");
        engine.forgetRevokedOwner(b.person(), b.generation());
        reopen();
        assert db.one("SELECT COUNT(*) FROM samples")[0].equals("0");
        assert db.one("SELECT COUNT(*) FROM gaps")[0].equals("0");
        assert db.one("SELECT person FROM series")[0].equals("other");
        assert tick(146) == null;
        start(false);
        assert b.generation() > old.generation() && engine.history(b, 0, 200, 5).isEmpty();
    }

    private void rollback() {
        start(true);
        live(0, 110);
        now = 105;
        stale(() -> push(1, point(105, "live")));
        reopen();
        assert engine.resumeCursor(b) == 1;
        assert tick(110).status().equals("clock-rollback") && scheduled == 0;
        assert tick(121).delivery().equals("clock-rollback") && calls == 0;
        live(1, 122);
        assert tick(133).delivery().equals("submitted") && calls == 1;
        assert tick(120).status().equals("clock-rollback") && cancellations == 1;
        tick(134);
        assert calls == 1;
        engine.signal(b, "ended", 99);
        assert tick(135).status().equals("ended") && scheduled == 0;
        stale(() -> live(2, 136));
        assert engine.journal(b, 1).get(0).outcome().equals("cancelled");
    }

    private void retry() {
        start(true);
        live(0, 110);
        tick(121);
        cancelWorks = false;
        availability = "denied";
        assert tick(122).nextCheck() == 60122;
        availability = "ready";
        reopen();
        assert tick(123).nextCheck() == 60122;
        live(1, 124);
        assert scheduled == 135;
        assert tick(135).delivery().equals("pending") && calls == 1;
        cancelWorks = true;
        assert tick(140).delivery().equals("submitted") && calls == 2;
        tick(100135);
        assert cancellations >= 3 && scheduled == 0;
    }

    private void blockedWhileQueued() {
        start(true);
        live(0, 110);
        assert tick(121).delivery().equals("submitted");
        cancelWorks = false;
        live(1, 122);
        availability = "channel-disabled";
        assert tick(133).delivery().equals("channel-disabled") && calls == 1;
        // A failed cancellation of the old notice must still be retried.
        assert scheduled == 60122;
        reopen();
        availability = "ready";
        cancelWorks = true;
        assert tick(134).delivery().equals("channel-disabled") && calls == 1 && scheduled == 0;
        assert engine.journal(b, 1).get(0).attempted() == 0;

        live(2, 135);
        db.afterCommit = () -> { throw new IllegalStateException("before claim"); };
        stale(() -> tick(146));
        reopen();
        // A history-only callback must observe the denial without attempting delivery.
        availability = "denied";
        now = 147;
        push(3, point(106, "import"));
        assert engine.journal(b, 1).get(0).delivery().equals("denied") && scheduled == 0;
        availability = "ready";
        assert tick(148).delivery().equals("denied") && calls == 1;
        live(4, 149);
        assert tick(160).delivery().equals("submitted") && calls == 2;
    }

    private void finalCheck() {
        start(true);
        live(0, 110);
        grant = key -> db.one("SELECT * FROM gaps WHERE delivery='sending'") == null;
        assert tick(121).status().equals("access-revoked");
        grant = key -> true;
        assert calls == 0;
        stale(() -> live(1, 122));
        denied(() -> engine.history(b, 0, 200, 1));
        assert db.one("SELECT delivery FROM gaps")[0].equals("revoked");
    }

    private void midPageRevocation() {
        start(true);
        live(0, 110);
        assert tick(121).delivery().equals("submitted");
        now = 122;
        grant = key -> db.one("SELECT point FROM samples WHERE point='id-122'") == null;
        denied(() -> push(1, point(105, "backfill"), point(122, "live")));
        reopen();
        assert tick(123).status().equals("access-revoked") && cancellations == 1;
        assert db.one("SELECT count(*) FROM samples")[0].equals("1");
        assert db.one("SELECT position FROM active")[0].equals("1");
        assert db.one("SELECT outcome FROM gaps")[0].equals("cancelled");
    }

    private void sourceSignals() {
        start(true);
        now = 110;
        engine.signal(b, "warming", now);
        assert tick(130).status().equals("warming") && calls == 0 && scheduled == 0;
        live(0, 131);
        now = 142;
        engine.signal(b, "connection-lost", now);
        assert calls == 1 && tick(143).delivery().equals("submitted");
        engine.signal(b, "waiting", now);
        assert cancellations == 1 && scheduled == 0;
        live(1, 145);
        now = 180;
        push(2, point(146, "live"));
        assert calls == 2 && tick(181).status().equals("stale");
        engine.signal(b, "access-revoked", 9);
        assert cancellations == 2 && !tick(182).timerScheduled();
    }

    /** Cross-language fixture for the TypeScript archive comparison. Synthetic entries only. */
    private void comparison(String directory) throws java.io.IOException {
        long base = 1_735_689_600_000L;
        now = base - 1;
        start(false);
        now = base + 180_000;
        push(0, point(base, "backfill"), point(base + 60_000, "backfill"),
                point(base + 120_000, "import"), point(now, "live"));
        reopen();
        Window w = engine.window(b, base, now + 1);
        StringBuilder rows = new StringBuilder();
        rows.append(String.join("\t", b.person(), b.source(), b.session(), Long.toString(b.generation()),
                w.unit(), Long.toString(w.from()), Long.toString(w.to()), Long.toString(w.total()))).append('\n');
        for (Reading r : engine.page(w, base)) {
            rows.append(String.join("\t", r.id(), Long.toString(r.measured()), Long.toString(r.received()),
                    r.value(), r.unit(), r.origin())).append('\n');
        }
        java.nio.file.Files.writeString(java.nio.file.Path.of(directory, "fixture.tsv"), rows);
    }

    public static void main(String[] args) throws java.io.IOException {
        if (!CgmSyncTest.class.desiredAssertionStatus()) throw new IllegalStateException("Enable assertions");
        for (String name : List.of("batch", "gaps", "crash", "owner", "clock", "cancel", "blocked", "permission", "midpage", "signals")) {
            try (CgmSyncTest test = new CgmSyncTest(args[0], name)) {
                switch (name) {
                    case "batch" -> test.batchAndRecovery();
                    case "gaps" -> test.gaps();
                    case "crash" -> test.crashBeforeSend();
                    case "owner" -> test.ownership();
                    case "clock" -> test.rollback();
                    case "cancel" -> test.retry();
                    case "blocked" -> test.blockedWhileQueued();
                    case "permission" -> test.finalCheck();
                    case "midpage" -> test.midPageRevocation();
                    case "signals" -> test.sourceSignals();
                }
                System.out.println("PASS: SQLite " + name);
            }
        }
        try (CgmSyncTest test = new CgmSyncTest(args[0], "compare")) {
            test.comparison(args[0]);
        }
    }
}
