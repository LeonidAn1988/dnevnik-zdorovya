package io.github.leonidan1988.omronbp.cgm;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import static io.github.leonidan1988.omronbp.cgm.CgmMonitor.Binding;
import static io.github.leonidan1988.omronbp.cgm.CgmSync.*;

/** Synthetic, incremental file-backed SQLite exercise. No phone, sensor, permissions or real timers. */
public final class CgmVolume {
    private static final long BASE = 1_735_689_600_000L; // 2025-01-01 00:00 UTC
    private static final int[] DAYS = {14, 90, 365};
    private static final int WRITE_PAGE = 512;
    private static final int READ_PAGE = 257; // Deliberately different boundaries.

    private static final CgmNotice SILENT = new CgmNotice() {
        @Override public String availability() { return "disabled"; }
        @Override public String post(long expires) { throw new AssertionError("Unexpected post"); }
        @Override public boolean cancel() { throw new AssertionError("Unexpected cancellation"); }
    };

    // Both owners deliberately use the same point IDs and overlapping times, but different units.
    private record Profile(int minutes, String owner, String session, String unit) {
        int count(int days) { return days * 1_440 / minutes; }
        long time(int index) { return BASE + index * minutes * 60_000L; }
        String value(int index) {
            return minutes == 1 ? "5." + (10 + index % 89) : Integer.toString(90 + index % 61);
        }
        Point point(int index, String origin) {
            return new Point("p" + index, time(index), value(index), origin);
        }
        CgmSync open(HostSql db, AtomicLong clock) {
            return new CgmSync(db, clock::get, b -> owner.equals(b.person()) && session.equals(b.session()),
                    SILENT, (generation, deadline) -> true);
        }
    }

    private static final Profile ONE = new Profile(1, "TEST_A", "SESSION_A", "mmol/L");
    private static final Profile FIVE = new Profile(5, "TEST_B", "SESSION_B", "mg/dL");

    private static final class Counts {
        int added, duplicates, pages, verified;
        long writeNanos, readNanos;
    }

    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
    }

    private static long accept(CgmSync sync, Binding b, Profile p, long cursor, long received,
                               List<Point> points, int added, Counts counts) {
        Batch result = sync.accept(b, cursor, cursor + 1, received, p.unit(), points);
        check(result.equals(new Batch(added, points.size() - added, cursor + 1)), "Unexpected batch result");
        counts.added += result.added();
        counts.duplicates += result.identical();
        return result.cursor();
    }

    private static void exercise(Path file, Profile p, int previousDays, int days, Counts counts) {
        int end = p.count(days);
        long latest = p.time(end - 1);
        AtomicLong clock = new AtomicLong(latest - 1);
        Binding binding;
        long cursor = 0;
        long started = System.nanoTime();
        try (HostSql db = new HostSql(file.toString())) {
            CgmSync sync = p.open(db, clock);
            binding = sync.bind(sync.epoch(), p.owner(), "SYNTHETIC", p.session(), p.unit(), 100, 200);
            clock.set(latest + 1);
            // Leave two holes just before the current point. Fill them by overlapping import below.
            for (int first = p.count(previousDays); first < end - 3; first += WRITE_PAGE) {
                List<Point> page = new ArrayList<>(WRITE_PAGE);
                for (int i = first; i < Math.min(first + WRITE_PAGE, end - 3); i++) {
                    page.add(p.point(i, "backfill"));
                }
                cursor = accept(sync, binding, p, cursor, clock.get(), page, page.size(), counts);
            }
            cursor = accept(sync, binding, p, cursor, clock.get(), List.of(p.point(end - 1, "live")), 1, counts);
            List<Point> overlap = new ArrayList<>();
            for (int i = end - 5; i < end; i++) overlap.add(p.point(i, "import"));
            cursor = accept(sync, binding, p, cursor, clock.incrementAndGet(), overlap, 2, counts);
            cursor = accept(sync, binding, p, cursor, clock.incrementAndGet(), overlap, 0, counts);
        }
        counts.writeNanos += System.nanoTime() - started;

        started = System.nanoTime();
        try (HostSql reopened = new HostSql(file.toString())) {
            CgmSync sync = p.open(reopened, clock);
            check(sync.resumeCursor(binding) == cursor, "Page cursor did not survive reopen");
            Diagnostic state = sync.tick(binding.generation());
            check(!state.enabled() && state.lastFreshAt() == latest && "live".equals(state.status()),
                    "Import changed the live checkpoint or enabled notifications");
            check(sync.journal(binding, 1).isEmpty(), "Unexpected technical incident");
            int seen = 0;
            long from = BASE;
            while (true) {
                List<Reading> rows = sync.history(binding, from, p.time(end), READ_PAGE);
                check(rows.size() == Math.min(READ_PAGE, end - seen), "Missing or extra page entries");
                if (rows.isEmpty()) break;
                counts.pages++;
                for (Reading row : rows) verify(p, seen++, row);
                from = rows.getLast().measured() + 1;
            }
            check(seen == end, "Incomplete history");
            counts.verified += seen;
            List<Reading> slice = sync.history(binding, p.time(end - 4), p.time(end - 2), 4);
            check(slice.size() == 2, "Half-open interval violated");
            verify(p, end - 4, slice.getFirst());
            verify(p, end - 3, slice.getLast());
        }
        counts.readNanos += System.nanoTime() - started;
    }

    private static void verify(Profile p, int index, Reading actual) {
        for (int day : DAYS) {
            int end = p.count(day);
            if (index >= end) continue;
            boolean imported = index == end - 3 || index == end - 2;
            String origin = imported ? "import" : index == end - 1 ? "live" : "backfill";
            long received = p.time(end - 1) + (imported ? 2 : 1);
            Reading expected = new Reading("p" + index, p.time(index), received, p.value(index), p.unit(), origin);
            if (!expected.equals(actual)) throw new AssertionError("Unexpected point at index " + index);
            return;
        }
        throw new AssertionError("Point outside synthetic series");
    }

    private static long ms(long nanos) { return TimeUnit.NANOSECONDS.toMillis(nanos); }

    public static void main(String[] args) throws Exception {
        if (args.length < 1 || args.length > 2 || (args.length == 2 && !"full".equals(args[1]))) {
            throw new IllegalArgumentException("Expected an empty SQLite path and optional full flag");
        }
        Path file = Path.of(args[0]).toAbsolutePath();
        if (Files.exists(file) && Files.size(file) != 0) throw new IllegalArgumentException("Database must be empty");
        int previous = 0;
        for (int days : DAYS) {
            long started = System.nanoTime();
            Counts counts = new Counts();
            // The final five-minute point precedes the final one-minute point on the synthetic clock.
            exercise(file, FIVE, previous, days, counts);
            exercise(file, ONE, previous, days, counts);
            int total = ONE.count(days) + FIVE.count(days);
            check(counts.verified == total && counts.added == total - ONE.count(previous) - FIVE.count(previous),
                    "Incorrect cumulative size");
            try (HostSql db = new HostSql(file.toString())) {
                check(Integer.parseInt(db.one("SELECT count(*) FROM samples")[0]) == total, "Unexpected stored count");
                check("ok".equals(db.one("PRAGMA quick_check")[0]), "SQLite consistency check failed");
            }
            System.out.printf("  ok   CGM SQLite volume {\"days\":%d,\"oneMinute\":%d,\"fiveMinute\":%d," +
                            "\"verified\":%d,\"added\":%d,\"duplicates\":%d,\"pages\":%d,\"dbBytes\":%d," +
                            "\"writeMs\":%d,\"readMs\":%d,\"elapsedMs\":%d}%n",
                    days, ONE.count(days), FIVE.count(days), counts.verified, counts.added, counts.duplicates,
                    counts.pages, Files.size(file), ms(counts.writeNanos), ms(counts.readNanos), ms(System.nanoTime() - started));
            previous = days;
            if (args.length == 1) break;
        }
    }
}
