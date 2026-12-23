package io.github.leonidan1988.omronbp;

import io.github.leonidan1988.omronbp.cgm.OnlineCgm;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Rebuild the same allow-list as src/online/snapshot.ts, ignoring all extra fields. */
final class OnlineProjection {
    static final int LIMIT = 512 * 1024;
    private static final long DAY = 86_400_000;
    final long sentAt;
    private final JSONArray pressure, glucose, archive;
    private final boolean unavailable;

    OnlineProjection(String text, boolean bp, boolean sugar, long now) throws JSONException {
        require(text != null && text.length() <= LIMIT && text.getBytes(StandardCharsets.UTF_8).length <= LIMIT);
        JSONObject data = new JSONObject(text);
        require(integer(data, "version") == 1);
        sentAt = integer(data, "sentAt");
        // A 30-minute lease plus this one-minute allowance matches the reader's limit.
        require(sentAt <= now && now - sentAt <= 60_000);
        pressure = clean(data, "pressure", bp ? 100 : 0);
        glucose = clean(data, "glucose", sugar ? 100 : 0);
        archive = clean(data, "archive", sugar ? 1440 : 0);
        unavailable = sugar && Boolean.TRUE.equals(data.opt("archiveUnavailable"));
    }

    static void require(boolean valid) {
        if (!valid) throw new IllegalArgumentException("Invalid online data");
    }

    static long integer(JSONObject obj, String key) throws JSONException {
        long value = count(obj, key);
        require(value > 0);
        return value;
    }

    static long count(JSONObject obj, String key) throws JSONException {
        Object raw = obj.get(key);
        require(raw instanceof Number);
        Number n = (Number) raw;
        require(n.longValue() >= 0 && n.longValue() <= 9_007_199_254_740_991L && n.doubleValue() == n.longValue());
        return n.longValue();
    }

    private static double decimal(JSONObject obj, String key) throws JSONException {
        Object raw = obj.get(key);
        require(raw instanceof Number);
        double value = ((Number) raw).doubleValue();
        require(value > 0 && value < 1000);
        return value;
    }

    private JSONArray clean(JSONObject data, String key, int limit) throws JSONException {
        JSONArray points = data.getJSONArray(key);
        require(points.length() <= limit);
        JSONArray result = new JSONArray();
        long newest = sentAt;
        for (int i = 0; i < points.length(); i++) {
            JSONObject p = points.getJSONObject(i);
            long ts = integer(p, "ts");
            require(ts > sentAt - DAY && ts <= newest);
            newest = ts;
            JSONObject item = new JSONObject().put("ts", ts);
            if ("pressure".equals(key)) {
                long sys = integer(p, "sys"), dia = integer(p, "dia");
                boolean absent = p.get("bpm") == JSONObject.NULL;
                long bpm = absent ? 0 : integer(p, "bpm");
                require(sys < 1000 && dia < 1000 && bpm < 1000);
                item.put("sys", sys).put("dia", dia).put("bpm", absent ? JSONObject.NULL : bpm);
            } else if ("glucose".equals(key)) {
                item.put("mmol", decimal(p, "mmol"));
            } else {
                Object unit = p.get("unit");
                if ("mg/dL".equals(unit)) {
                    long value = integer(p, "value");
                    require(value < 10000);
                    item.put("value", value);
                } else {
                    require("mmol/L".equals(unit));
                    item.put("value", decimal(p, "value"));
                }
                item.put("unit", unit);
            }
            result.put(item);
        }
        return result;
    }

    private static JSONArray window(JSONArray points, long now) throws JSONException {
        JSONArray result = new JSONArray();
        for (int i = 0; i < points.length(); i++) {
            JSONObject p = points.getJSONObject(i);
            if (p.getLong("ts") <= now - DAY) break;
            result.put(p);
        }
        return result;
    }

    byte[] encode(long now, OnlineCgm.Point live) throws JSONException {
        require(now >= sentAt);
        JSONObject result = new JSONObject().put("version", 1)
                .put("sentAt", sentAt).put("background", true).put("heartbeatAt", now)
                .put("pressure", window(pressure, now)).put("glucose", window(glucose, now))
                .put("archive", window(archive, now));
        if (unavailable) result.put("archiveUnavailable", true);
        if (live != null) {
            require(sentAt <= live.ts() && live.ts() <= live.receivedAt() && live.receivedAt() <= now);
            result.put("nativePoint", new JSONObject().put("ts", live.ts()).put("receivedAt", live.receivedAt())
                    .put("value", live.value()).put("unit", live.unit()));
        }
        byte[] bytes = result.toString().getBytes(StandardCharsets.UTF_8);
        require(bytes.length <= LIMIT);
        return bytes;
    }
}
