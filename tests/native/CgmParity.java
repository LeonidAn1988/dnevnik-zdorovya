package io.github.leonidan1988.omronbp.cgm;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import static io.github.leonidan1988.omronbp.cgm.CgmMonitor.*;

/** Host-only test driver. All identifiers and timestamps come from synthetic TSV vectors. */
public final class CgmParity {
    public static void main(String[] args) throws Exception {
        State state = null;
        var input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8));
        for (String line; (line = input.readLine()) != null; ) {
            String[] f = line.split("\t", -1);
            long now = Long.parseLong(f[1]);
            Binding binding = "tick".equals(f[0]) ? null : new Binding(f[2], f[3], f[4], Long.parseLong(f[5]));
            try {
                if ("start".equals(f[0])) {
                    long limit = Long.parseLong(f[6]);
                    state = state == null ? start(binding, now, limit) : start(state, binding, now, limit);
                    print(state, "start", null);
                } else {
                    Frame frame = binding == null ? null : new Frame(binding, Long.parseLong(f[6]), f[7], f[8], Long.parseLong(f[9]));
                    Step result = step(state, now, frame);
                    state = result.state();
                    print(state, result.status(), result.event());
                }
            } catch (IllegalArgumentException ex) {
                System.out.println("invalid");
            }
        }
    }

    private static void print(State s, String status, Event event) {
        Binding b = s.binding();
        Object[] fields = {
            b.person(), b.source(), b.session(), b.generation(), s.startedAt(), s.freshForMs(),
            s.signal(), s.activityAt(), s.measuredAt(), s.receivedAt(), s.backfill(), s.backfillAt(),
            s.checkedAt(), s.invalidThrough(), s.lastFreshAt(), s.open(), status,
            event == null ? "-" : event.kind(), event == null ? 0 : b.generation(),
            event == null ? 0 : event.since(), event == null ? 0 : event.observedAt()
        };
        var row = new StringBuilder();
        for (Object field : fields) {
            if (!row.isEmpty()) row.append('\t');
            row.append(field);
        }
        System.out.println(row);
    }
}
