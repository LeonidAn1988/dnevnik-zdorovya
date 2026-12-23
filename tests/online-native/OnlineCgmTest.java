package io.github.leonidan1988.omronbp.cgm;

import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

public final class OnlineCgmTest {
    private OnlineCgmTest() {}

    static final long NOW = 1_800_000_000_000L;
    static final AtomicBoolean granted = new AtomicBoolean(true);
    static final CgmNotice notices = new CgmNotice() {
        public String availability() { return "ready"; }
        public String post(long deadline) { throw new AssertionError("Unexpected notification"); }
        public boolean cancel() { return true; }
    };

    public static void prepare(String file) {
        assert OnlineCgm.pin("owner") == null;
        long[] clock = { NOW - 1000 };
        OnlineCgm.attach(() -> new HostSql(file), b -> granted.get());
        try (HostSql db = new HostSql(file)) {
            CgmSync sync = new CgmSync(db, () -> clock[0], b -> true, notices, (g, at) -> true);
            CgmMonitor.Binding first = sync.bind(0, "owner", "verified", "1", "mmol/L", 20_000, 30_000);
            assert OnlineCgm.pin("other") == null;
            OnlineCgm pin = OnlineCgm.pin("owner");
            assert pin != null && pin.latest(NOW, NOW) == null;
            clock[0] = NOW + 100;
            sync.accept(first, 0, 1, clock[0], "mmol/L", List.of(new CgmSync.Point("a", NOW, "6.2", "import")));
            assert pin.latest(NOW, NOW + 200) == null;
            clock[0] = NOW + 500;
            sync.accept(first, 1, 2, clock[0], "mmol/L", List.of(new CgmSync.Point("b", NOW + 400, "6.3", "live")));
            assert pin.latest(NOW, NOW + 1000).value() == 6.3;
            assert pin.latest(NOW + 401, NOW + 1000) == null;
            assert pin.latest(NOW, NOW + 499) == null;
            assert pin.latest(NOW, NOW + 20_401) == null;
            granted.set(false);
            assert pin.latest(NOW, NOW + 1000) == null;
            assert OnlineCgm.pin("owner") == null;
            granted.set(true);
            clock[0] = NOW + 600;
            CgmMonitor.Binding next = sync.bind(first.generation(), "owner", "verified", "2", "mg/dL", 30_000, 30_000);
            clock[0] = NOW + 1000;
            sync.accept(next, 0, 1, clock[0], "mg/dL", List.of(new CgmSync.Point("c", NOW + 900, "109", "live")));
            assert pin.latest(NOW, NOW + 1500) == null : "an old link must never follow a new session";
            assert OnlineCgm.pin("owner").latest(NOW, NOW + 1500).value() == 109;
        }
    }

    public static void grant(boolean enabled) { granted.set(enabled); }
    public static void detach() { OnlineCgm.attach(null, null); }
}
