package io.github.leonidan1988.omronbp;

import java.text.ParseException;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Validate and diff the complete plan before making the first Android call.
 * No general-purpose plugin options or notification actions cross this boundary. */
final class AccountReminderDiff {
    static final int MAX_ID = 16_777_215;
    static final int SNOOZE = 20_000_000;
    static final String PREFIX = "omron-meds-v2-";
    static final String ACTION = "omron-dose";

    final List<Integer> cancel = new ArrayList<>();
    final List<JSONObject> schedule = new ArrayList<>();
    final String channel;
    final Map<Integer, Long> times = new LinkedHashMap<>();

    private static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException("Invalid dose plan");
    }

    private static boolean owned(JSONObject item, int id) {
        if (id < 0 || (id > MAX_ID && (id < SNOOZE || id > SNOOZE + MAX_ID))) return false;
        JSONObject extra = item.optJSONObject("extra");
        return extra != null && "dose".equals(extra.optString("kind"))
            && (item.optString("channelId").startsWith(PREFIX)
                || (!item.has("channelId") && ACTION.equals(item.optString("actionTypeId"))));
    }

    private static boolean unchanged(JSONObject a, JSONObject b) throws JSONException {
        for (String field : new String[]{"title", "body", "largeBody", "channelId", "actionTypeId"}) {
            if (!a.optString(field).equals(b.optString(field))) return false;
        }
        JSONObject x = a.optJSONObject("extra"), y = b.getJSONObject("extra");
        if (x == null || a.optBoolean("cancelled")) return false;
        for (String field : new String[]{"doseKey", "day", "slot", "step", "person"}) {
            if (!x.optString(field).equals(y.optString(field))) return false;
        }
        JSONObject time = a.optJSONObject("schedule");
        return time != null && time.optBoolean("allowWhileIdle")
            && time.optString("at").equals(b.getJSONObject("schedule").getString("at"))
            && a.optBoolean("isExactNotification") == b.getBoolean("isExactNotification");
    }

    // A dose can stay active while its future repeats move to other IDs or
    // are turned off. Keep the shown card and explicit snoozes, not every
    // alarm with the same doseKey. Today's plan cannot list yesterday's
    // 23:59 repeats, so preserve that bounded tail until its last firing.
    private static boolean keep(JSONObject row, int id, Set<Integer> visible, Set<String> current,
                                SimpleDateFormat iso, long now, long today, boolean repeat) throws JSONException {
        JSONObject extra = row.getJSONObject("extra");
        if (!current.contains(extra.optString("doseKey"))) return false;
        if (visible.contains(id) || id >= SNOOZE) return true;
        JSONObject schedule = row.optJSONObject("schedule");
        if (schedule == null) return false;
        try {
            long at = iso.parse(schedule.optString("at")).getTime();
            return at <= now || (repeat && extra.optLong("day", today) < today
                    && extra.optInt("step") > 0 && at <= today + 45 * 60_000L);
        } catch (ParseException malformed) {
            return false;
        }
    }

    private static int doseId(int id) {
        // The TS adapter uses SNOOZE + id for "later". Reusing this base ID
        // could replace an unrelated snooze when its new card is acted on.
        return id >= SNOOZE && id <= SNOOZE + MAX_ID ? id - SNOOZE : id;
    }

    AccountReminderDiff(JSONObject plan, List<JSONObject> saved, Set<Integer> visible,
                        long now, boolean exact) throws JSONException {
        long generated = plan.getLong("at");
        require(plan.getInt("version") == 1 && generated > 0 && Math.abs(now - generated) < 180_000);
        long today = plan.getLong("today");
        boolean repeat = plan.getBoolean("repeat");
        require(today > 0 && today <= generated && generated - today < 26 * 3600000L);
        String sound = plan.getString("sound");
        require(sound.matches("silent|system|kolokolchik|myagkiy|pereliv"));
        channel = PREFIX + sound;

        JSONArray alive = plan.getJSONArray("alive"), wanted = plan.getJSONArray("wanted");
        require(alive.length() <= 800 && wanted.length() <= 400);
        Set<String> current = new HashSet<>();
        for (int i = 0; i < alive.length(); i++) {
            String key = alive.getString(i);
            require(!key.isEmpty());
            current.add(key);
        }
        SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        iso.setTimeZone(TimeZone.getTimeZone("UTC"));
        Map<Integer, JSONObject> next = new LinkedHashMap<>();
        long previous = generated;
        for (int i = 0; i < wanted.length(); i++) {
            JSONObject r = wanted.getJSONObject(i);
            int id = r.getInt("id");
            long at = r.getLong("at");
            require(id >= 0 && id <= MAX_ID && !times.containsKey(id) && r.getLong("id") == id
                    && at > generated && at >= previous && at - generated <= 16 * 86400000L
                    && "dose".equals(r.getString("kind")) && !r.getString("doseKey").isEmpty()
                    && r.getString("slot").matches("([01][0-9]|2[0-3]):[0-5][0-9]"));
            previous = at;
            times.put(id, at);
            if (at <= now) {
                current.add(r.getString("doseKey"));
                continue;
            }
            JSONObject extra = new JSONObject().put("kind", "dose").put("day", r.getLong("day"))
                    .put("slot", r.getString("slot")).put("step", r.getInt("step"))
                    .put("doseKey", r.getString("doseKey"));
            if (r.has("person")) extra.put("person", r.getString("person"));
            JSONObject notification = new JSONObject().put("id", id).put("title", r.getString("title"))
                    .put("body", r.getString("body")).put("largeBody", r.getString("details"))
                    .put("summaryText", r.getString("title")).put("channelId", channel)
                    .put("isExactNotification", exact).put("isExactMandatory", false).put("extra", extra)
                    .put("schedule", new JSONObject().put("at", iso.format(new Date(at))).put("allowWhileIdle", true));
            if (r.getBoolean("markable")) notification.put("actionTypeId", ACTION);
            next.put(id, notification);
        }

        // Never evict tests, sensors, measurements, labs or timers to gain space.
        // Reserve even overdue alarms if they might be pending during Doze.
        int reserved = 0;
        Set<Integer> protectedIds = new HashSet<>();
        for (int id : visible) protectedIds.add(doseId(id));
        Map<Integer, JSONObject> ours = new LinkedHashMap<>();
        for (JSONObject old : saved) {
            int id = old.getInt("id");
            if (!owned(old, id) || keep(old, id, visible, current, iso, now, today, repeat)) {
                protectedIds.add(doseId(id));
                if (!visible.contains(id)) reserved++;
            } else {
                ours.put(id, old);
            }
        }
        int remaining = Math.max(0, 470 - reserved);
        int spare = MAX_ID;
        for (Map.Entry<Integer, JSONObject> entry : next.entrySet()) {
            int id = entry.getKey();
            if (remaining-- <= 0) break;
            if (protectedIds.contains(id)) {
                // Match the foreground adapter's deterministic allocation.
                // Repeated syncs then compare the same alarm instead of
                // canceling and recreating it under another temporary ID.
                while (spare >= 0 && (times.containsKey(spare) || protectedIds.contains(spare))) spare--;
                require(spare >= 0);
                id = spare--;
                times.put(id, times.remove(entry.getKey()));
                entry.getValue().put("id", id);
            }
            JSONObject old = ours.remove(id);
            if (old != null && unchanged(old, entry.getValue())) continue;
            // A recycled ID may now mean a different prescription. Remove the
            // unsafe card even when Android cannot install its replacement.
            if (old != null && !old.getJSONObject("extra").optString("doseKey")
                    .equals(entry.getValue().getJSONObject("extra").getString("doseKey"))) {
                cancel.add(id);
            }
            schedule.add(entry.getValue());
        }
        cancel.addAll(ours.keySet());
    }
}
