package io.github.leonidan1988.omronbp;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public final class AccountReminderTest {
    private static JSONObject row(int id, String kind, String key) {
        return new JSONObject().put("id", id).put("channelId", "omron-meds-v2-system")
            .put("extra", new JSONObject().put("kind", kind).put("doseKey", key));
    }

    private static AccountReminderDiff diff(JSONObject p, List<JSONObject> saved, Set<Integer> shown) {
        return new AccountReminderDiff(p, saved, shown, p.getLong("at") + 500, true);
    }

    private static List<JSONObject> applied(List<JSONObject> before, AccountReminderDiff changes) {
        List<JSONObject> after = new ArrayList<>(changes.schedule);
        for (JSONObject old : before) {
            int id = old.getInt("id");
            if (!changes.cancel.contains(id) && changes.schedule.stream().noneMatch(r -> r.getInt("id") == id)) {
                after.add(old);
            }
        }
        return after;
    }

    private static void transitions(JSONObject cases) {
        List<JSONObject> normal = diff(cases.getJSONObject("initial"), List.of(), Set.of()).schedule;
        int card = normal.getFirst().getInt("id");
        AccountReminderDiff shifted = diff(cases.getJSONObject("inserted"), normal, Set.of(card));
        assert !shifted.cancel.contains(card);
        for (int step = 1; step <= 3; step++) {
            assert shifted.cancel.contains(card + step) : "double repeat after inserting an earlier slot";
            assert shifted.times.containsKey(card + 8 + step);
        }
        List<JSONObject> updated = applied(normal, shifted);
        assert updated.stream().filter(r -> r.getJSONObject("extra").getString("doseKey")
                .equals(normal.getFirst().getJSONObject("extra").getString("doseKey"))).count() == 4;
        AccountReminderDiff quiet = diff(cases.getJSONObject("silent"), normal, Set.of(card));
        assert !quiet.cancel.contains(card) && quiet.cancel.containsAll(List.of(card + 1, card + 2, card + 3));

        List<JSONObject> earlier = diff(cases.getJSONObject("earlier"), List.of(), Set.of()).schedule;
        int shown = earlier.getFirst().getInt("id");
        String key = earlier.getFirst().getJSONObject("extra").getString("doseKey");
        int max = AccountReminderDiff.MAX_ID;
        earlier.add(row(AccountReminderDiff.SNOOZE + max, "dose", key));
        Set<Integer> visible = Set.of(shown, max - 1);
        JSONObject removed = cases.getJSONObject("removed");
        AccountReminderDiff moved = diff(removed, earlier, visible);
        assert !moved.cancel.contains(shown) && !moved.cancel.contains(AccountReminderDiff.SNOOZE + max);
        assert !moved.times.containsKey(shown);
        JSONObject noon = moved.schedule.stream().filter(r -> r.getInt("id") == max - 2).findFirst().orElseThrow();
        assert noon.getJSONObject("extra").getString("slot").equals("12:00");
        assert moved.times.get(max - 2) == removed.getLong("today") + 12 * 3600000L;
        AccountReminderDiff stable = diff(removed, applied(earlier, moved), visible);
        assert stable.cancel.isEmpty() && stable.schedule.isEmpty() : "remapped alarms churned";

        JSONObject clash = new JSONObject(removed.toString());
        JSONArray wanted = clash.getJSONArray("wanted");
        clash.put("wanted", new JSONArray().put(wanted.getJSONObject(0).put("id", 123))
                .put(wanted.getJSONObject(1).put("id", 124)));
        List<JSONObject> deferred = List.of(row(123, "dose", key), row(20_000_123, "dose", key),
                row(20_000_124, "dose", key));
        AccountReminderDiff protectedSnoozes = diff(clash, deferred, Set.of(123));
        assert protectedSnoozes.cancel.isEmpty();
        assert protectedSnoozes.schedule.get(0).getInt("id") == max;
        assert protectedSnoozes.schedule.get(1).getInt("id") == max - 1;
        AccountReminderDiff again = diff(clash, applied(deferred, protectedSnoozes), Set.of(123));
        assert again.schedule.isEmpty() && again.cancel.isEmpty();

        List<JSONObject> late = diff(cases.getJSONObject("late"), List.of(), Set.of()).schedule;
        int night = late.getFirst().getInt("id");
        AccountReminderDiff after = diff(cases.getJSONObject("after"), late, Set.of(night));
        AccountReminderDiff stopped = diff(cases.getJSONObject("afterSilent"), late, Set.of(night));
        for (int step = 1; step <= 3; step++) {
            assert !after.cancel.contains(night + step) : "lost yesterday's repeat";
            assert stopped.cancel.contains(night + step) : "retained a disabled repeat";
        }
    }

    public static void main(String[] args) throws Exception {
        JSONObject input = new JSONObject(new String(System.in.readAllBytes(), StandardCharsets.UTF_8));
        transitions(input.getJSONObject("changes"));
        JSONObject p = input.getJSONObject("plan");
        String active = p.getJSONArray("alive").getString(0);
        AccountReminderDiff first = diff(p, List.of(), Set.of());
        assert first.schedule.size() == p.getJSONArray("wanted").length();
        assert first.cancel.isEmpty();
        JSONObject firstRow = first.schedule.get(0);
        assert firstRow.getString("actionTypeId").equals("omron-dose");
        assert firstRow.getBoolean("isExactNotification") && !firstRow.getBoolean("isExactMandatory");
        assert firstRow.getJSONObject("schedule").getBoolean("allowWhileIdle");
        assert firstRow.getString("largeBody").equals(p.getJSONArray("wanted").getJSONObject(0).getString("details"));
        assert firstRow.getJSONObject("extra").getString("doseKey").equals(p.getJSONArray("wanted").getJSONObject(0).getString("doseKey"));
        List<JSONObject> saved = new ArrayList<>(first.schedule);
        saved.add(row(32, "dose", active));                  // delivered and current
        saved.add(row(33, "dose", "old"));                   // delivered and replaced
        saved.add(row(20_000_032, "dose", active));         // user requested snooze
        saved.add(row(20_000_033, "dose", "old"));
        saved.add(row(34, "dose", "old").put("channelId", "another-channel"));
        saved.add(row(16_777_217, "measure", ""));
        saved.add(row(18_000_000, "lab", ""));
        saved.add(row(19_000_000, "timer", ""));
        saved.add(row(40_000_001, "dose", "old"));
        saved.add(row(77_000_000, "cgm", ""));
        AccountReminderDiff stable = diff(p, saved, Set.of(32, 33));
        assert stable.cancel.equals(List.of(33, 20_000_033));
        assert stable.schedule.isEmpty();
        firstRow.getJSONObject("extra").put("doseKey", "replaced");
        AccountReminderDiff changed = diff(p, saved, Set.of(32, 33));
        assert changed.cancel.contains(firstRow.getInt("id"));
        assert changed.schedule.size() == 1;
        assert changed.schedule.get(0).getInt("id") == firstRow.getInt("id");
        JSONObject stopped = new JSONObject(p.toString()).put("alive", new JSONArray()).put("wanted", new JSONArray());
        AccountReminderDiff clear = diff(stopped, saved, Set.of(32, 33));
        assert clear.cancel.size() == first.schedule.size() + 4 && clear.schedule.isEmpty();
        List<JSONObject> busy = new ArrayList<>();
        for (int i=0; i<467; i++) busy.add(row(18_000_000 + i, "lab", ""));
        assert diff(p, busy, Set.of()).schedule.size() == 3;
        AccountReminderDiff occupied = diff(p, List.of(), Set.of(firstRow.getInt("id")));
        assert occupied.schedule.size() == first.schedule.size();
        assert occupied.schedule.getFirst().getInt("id") == AccountReminderDiff.MAX_ID;
        try {
            p.getJSONArray("wanted").getJSONObject(0).put("id", 40_000_001);
            diff(p, saved, Set.of());
            throw new AssertionError("invalid id reached native scheduling");
        } catch (IllegalArgumentException expected) { /* validated before cleanup */ }
        System.out.println("PASS native reminder diff: TS plan, idempotency, dose replacement, slot shifts, midnight repeats, snooze, current cards, unrelated channels, alarm budget, invalid ID");
    }
}
