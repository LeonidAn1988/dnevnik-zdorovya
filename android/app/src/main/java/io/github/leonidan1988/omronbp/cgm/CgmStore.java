package io.github.leonidan1988.omronbp.cgm;

import java.util.ArrayList;
import java.util.List;

import static io.github.leonidan1988.omronbp.cgm.CgmMonitor.*;

/** One private database. The selected binding does not follow the active WebView tab. */
final class CgmStore {
    record Checkpoint(State state, long series, String unit, long cursor, boolean enabled, long ttl) {
        Binding binding() { return state.binding(); }
        Checkpoint advance(State next, long nextCursor) {
            return new Checkpoint(next, series, unit, nextCursor, enabled, ttl);
        }
    }

    record Gap(long since, long observed, String outcome, long closed, String delivery,
               long attempted, long recorded, long expires) {}
    record Posted(long generation, long since) {}

    final CgmSql db;

    CgmStore(CgmSql db) {
        this.db = db;
        db.transaction(() -> {
            String version = db.one("PRAGMA user_version")[0];
            if ("1".equals(version)) return null;
            if (!"0".equals(version)) throw new IllegalStateException("Unsupported CGM database");
            // Keep the generation fence and any outstanding OS cancellation even on erasure.
            db.exec("CREATE TABLE control (slot INTEGER PRIMARY KEY CHECK(slot=1), epoch INTEGER NOT NULL," +
                    " posted_gen INTEGER NOT NULL, posted_since INTEGER NOT NULL, retry INTEGER NOT NULL)");
            db.exec("INSERT INTO control VALUES(1,0,0,0,0)");
            db.exec("CREATE TABLE series (id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, source TEXT NOT NULL," +
                    " session TEXT NOT NULL, unit TEXT NOT NULL, UNIQUE(source,session))");
            db.exec("CREATE INDEX owner ON series(person)");
            db.exec("CREATE TABLE samples (series INTEGER NOT NULL, point TEXT NOT NULL, measured INTEGER NOT NULL," +
                    " received INTEGER NOT NULL, value TEXT NOT NULL, origin TEXT NOT NULL," +
                    " PRIMARY KEY(series,point), UNIQUE(series,measured))");
            db.exec("CREATE TABLE active (slot INTEGER PRIMARY KEY CHECK(slot=1), series INTEGER NOT NULL," +
                    " started INTEGER, freshness INTEGER, signal TEXT, activity INTEGER, measured INTEGER," +
                    " received INTEGER, backfill INTEGER, backfill_at INTEGER, checked INTEGER, invalid INTEGER," +
                    " last_fresh INTEGER, gap INTEGER, position INTEGER, enabled INTEGER, ttl INTEGER)");
            db.exec("CREATE TABLE gaps (generation INTEGER, since INTEGER, series INTEGER NOT NULL," +
                    " observed INTEGER, outcome TEXT, closed INTEGER, delivery TEXT, attempted INTEGER," +
                    " recorded INTEGER, expires INTEGER, PRIMARY KEY(generation,since))");
            db.exec("CREATE INDEX events ON gaps(series, generation DESC, since DESC)");
            db.exec("PRAGMA user_version=1");
            return null;
        });
    }

    long epoch() { return number(db.one("SELECT epoch FROM control"), 0); }

    long selectSeries(Binding b, String unit) {
        String[] row = db.one("SELECT id,person,unit FROM series WHERE source=? AND session=?", b.source(), b.session());
        if (row == null) {
            db.exec("INSERT INTO series(person,source,session,unit) VALUES(?,?,?,?)",
                    b.person(), b.source(), b.session(), unit);
            return number(db.one("SELECT id FROM series WHERE source=? AND session=?", b.source(), b.session()), 0);
        }
        if (!row[1].equals(b.person()) || !row[2].equals(unit)) {
            throw new IllegalArgumentException("Series owner or unit mismatch");
        }
        return number(row, 0);
    }

    void save(Checkpoint c) {
        State s = c.state();
        db.exec("INSERT OR REPLACE INTO active(slot,series,started,freshness,signal,activity,measured,received," +
                "backfill,backfill_at,checked,invalid,last_fresh,gap,position,enabled,ttl)" +
                " VALUES(1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                c.series(), s.startedAt(), s.freshForMs(), s.signal(), s.activityAt(), s.measuredAt(),
                s.receivedAt(), s.backfill() ? 1 : 0, s.backfillAt(), s.checkedAt(), s.invalidThrough(),
                s.lastFreshAt(), s.open() ? 1 : 0, c.cursor(), c.enabled() ? 1 : 0, c.ttl());
    }

    Checkpoint load() {
        String[] r = db.one("SELECT s.person,s.source,s.session,c.epoch,a.started,a.freshness,a.signal,a.activity," +
                "a.measured,a.received,a.backfill,a.backfill_at,a.checked,a.invalid,a.last_fresh,a.gap," +
                "a.series,s.unit,a.position,a.enabled,a.ttl FROM active a JOIN series s ON a.series=s.id CROSS JOIN control c");
        if (r == null) return null;
        Binding b = new Binding(r[0], r[1], r[2], number(r, 3));
        State state = new State(b, number(r, 4), number(r, 5), r[6], number(r, 7), number(r, 8), number(r, 9),
                number(r, 10) == 1, number(r, 11), number(r, 12), number(r, 13), number(r, 14), number(r, 15) == 1);
        return new Checkpoint(state, number(r, 16), r[17], number(r, 18), number(r, 19) == 1, number(r, 20));
    }

    /** Never promote history to live. A collision on either key rejects the complete batch. */
    boolean insert(long series, CgmSync.Point point, long received) {
        // Two indexed probes. An OR here can scan the whole series for every new point.
        String[] old = db.one("SELECT point,measured,value FROM samples WHERE series=? AND point=? UNION ALL " +
                "SELECT point,measured,value FROM samples WHERE series=? AND measured=? LIMIT 1",
                series, point.id(), series, point.measured());
        if (old != null) {
            if (old[0].equals(point.id()) && number(old, 1) == point.measured() && old[2].equals(point.value())) {
                return false;
            }
            throw new IllegalArgumentException("Conflicting CGM sample");
        }
        db.exec("INSERT INTO samples(series,point,measured,received,value,origin) VALUES(?,?,?,?,?,?)",
                series, point.id(), point.measured(), received, point.value(), point.origin());
        return true;
    }

    List<CgmSync.Reading> history(Checkpoint c, long from, long until, int limit) {
        List<CgmSync.Reading> result = new ArrayList<>();
        for (String[] r : db.rows("SELECT point,measured,received,value,origin FROM samples " +
                "WHERE series=? AND measured>=? AND measured<? ORDER BY measured LIMIT ?", c.series(), from, until, limit)) {
            result.add(new CgmSync.Reading(r[0], number(r, 1), number(r, 2), r[3], c.unit(), r[4]));
        }
        return result;
    }

    void journal(Checkpoint c, Event event) {
        long gen = c.binding().generation();
        long at = event.observedAt();
        boolean opened = "opened".equals(event.kind());
        if (opened || "missed".equals(event.kind())) {
            long expires = Math.addExact(event.since(), c.ttl());
            String delivery = !opened ? "historical" : !c.enabled() ? "disabled"
                    : at >= expires ? "expired" : "pending";
            db.exec("INSERT INTO gaps VALUES(?,?,?,?,?,?,?,0,?,?)", gen, event.since(), c.series(), at,
                    event.kind(), opened ? 0 : at, delivery, at, expires);
        } else {
            db.exec("UPDATE gaps SET outcome=?,closed=? WHERE generation=? AND since=?",
                    event.kind(), at, gen, event.since());
            suppressPending(gen, "cancelled", at);
        }
    }

    void suppressPending(long gen, String reason, long now) {
        db.exec("UPDATE gaps SET delivery=?,recorded=? WHERE generation=? AND delivery='pending'", reason, now, gen);
    }

    Gap current(Checkpoint c) {
        if (c == null || !c.state().open()) return null;
        String[] r = db.one("SELECT since,observed,outcome,closed,delivery,attempted,recorded,expires " +
                "FROM gaps WHERE generation=? AND outcome='opened' ORDER BY since DESC LIMIT 1", c.binding().generation());
        if (r == null) throw new IllegalStateException("Missing CGM incident");
        return gap(r);
    }

    List<Gap> journal(long series, int limit) {
        List<Gap> result = new ArrayList<>();
        for (String[] r : db.rows("SELECT since,observed,outcome,closed,delivery,attempted,recorded,expires " +
                "FROM gaps WHERE series=? ORDER BY generation DESC,since DESC LIMIT ?", series, limit)) {
            result.add(gap(r));
        }
        return result;
    }

    Posted posted() {
        String[] r = db.one("SELECT posted_gen,posted_since FROM control");
        return number(r, 0) == 0 ? null : new Posted(number(r, 0), number(r, 1));
    }

    long retry() { return number(db.one("SELECT retry FROM control"), 0); }

    void retryAt(long now, long next) {
        db.exec("UPDATE control SET retry=? WHERE retry<=? OR retry>?", next, now, next);
    }

    void clearPosted() { db.exec("UPDATE control SET posted_gen=0,posted_since=0,retry=0"); }

    void claim(Posted key, long now) {
        db.exec("UPDATE control SET posted_gen=?,posted_since=?", key.generation(), key.since());
        db.exec("UPDATE gaps SET delivery='sending',attempted=?,recorded=? WHERE generation=? AND since=?",
                now, now, key.generation(), key.since());
    }

    void delivered(Posted key, String result, long now) {
        db.exec("UPDATE gaps SET delivery=?,recorded=? WHERE generation=? AND since=? AND delivery='sending'",
                result, now, key.generation(), key.since());
    }

    void forget(String person) {
        db.exec("DELETE FROM active WHERE series IN (SELECT id FROM series WHERE person=?)", person);
        db.exec("DELETE FROM samples WHERE series IN (SELECT id FROM series WHERE person=?)", person);
        db.exec("DELETE FROM gaps WHERE series IN (SELECT id FROM series WHERE person=?)", person);
        db.exec("DELETE FROM series WHERE person=?", person);
    }

    private static Gap gap(String[] r) {
        return new Gap(number(r, 0), number(r, 1), r[2], number(r, 3), r[4], number(r, 5), number(r, 6), number(r, 7));
    }

    private static long number(String[] row, int field) { return Long.parseLong(row[field]); }
}
