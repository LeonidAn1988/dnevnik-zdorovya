package io.github.leonidan1988.omronbp.cgm;

import java.util.List;
import java.util.function.Predicate;
import java.util.function.Supplier;

/**
 * Read one live sample from an already verified native source. No imports,
 * notifications, broadcast extras or WebView settings can install a provider.
 * Absent until a native adapter has verified the source and its owner.
 */
public final class OnlineCgm {
    public record Point(long ts, long receivedAt, double value, String unit) {}
    private record Provider(Supplier<CgmSql> open, Predicate<CgmMonitor.Binding> verified) {}
    private static volatile Provider provider;
    private final Provider source;
    private final CgmMonitor.Binding binding;

    private OnlineCgm(Provider source, CgmMonitor.Binding binding) {
        this.source = source;
        this.binding = binding;
    }

    /** Package-private, for the verified adapter only. Pass a new connection per call. */
    static void attach(Supplier<CgmSql> open, Predicate<CgmMonitor.Binding> verified) {
        provider = open == null ? null : new Provider(open, verified);
    }

    public static OnlineCgm pin(String owner) {
        Provider p = provider;
        if (p == null) return null;
        try (CgmSql db = p.open.get()) {
            if (!"1".equals(db.one("PRAGMA user_version")[0])) return null;
            CgmStore.Checkpoint c = new CgmStore(db).load();
            if (c != null && owner.equals(c.binding().person()) && p.verified.test(c.binding()) && p == provider) {
                return new OnlineCgm(p, c.binding());
            }
        } catch (RuntimeException unavailable) {
            // The authorised WebView projection is independent of the live adapter.
        }
        return null;
    }

    public Point latest(long sentAt, long now) {
        if (source != provider) return null;
        try (CgmSql db = source.open.get()) {
            if (!"1".equals(db.one("PRAGMA user_version")[0])) return null;
            CgmStore store = new CgmStore(db);
            Point point = db.transaction(() -> {
                CgmStore.Checkpoint c = store.load();
                if (c == null || !binding.equals(c.binding()) || !source.verified.test(binding)) return null;
                CgmMonitor.State state = c.state();
                long ts = state.measuredAt();
                if (ts < sentAt || ts > state.receivedAt() || state.receivedAt() > now ||
                        !"live".equals(CgmMonitor.step(state, now, null).status())) return null;
                List<CgmSync.Reading> found = store.history(c, ts, ts + 1, 1);
                if (found.size() != 1) return null;
                CgmSync.Reading sample = found.get(0);
                if (!"live".equals(sample.origin()) || sample.received() != state.receivedAt()) return null;
                double value = Double.parseDouble(sample.value());
                boolean valid = "mg/dL".equals(sample.unit()) ? value < 10000 && value == Math.rint(value)
                        : "mmol/L".equals(sample.unit()) && value < 1000;
                return valid && value > 0 ? new Point(ts, sample.received(), value, sample.unit()) : null;
            });
            return source == provider && source.verified.test(binding) ? point : null;
        } catch (RuntimeException unavailable) {
            return null;
        }
    }
}
