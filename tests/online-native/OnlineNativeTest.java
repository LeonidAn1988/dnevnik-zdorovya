package io.github.leonidan1988.omronbp;

import io.github.leonidan1988.omronbp.cgm.OnlineCgmTest;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.cert.Certificate;
import java.util.Base64;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

final class OnlineNativeTest {
    private static final long NOW = 1_800_000_000_000L;
    private static final long SEND = NOW + 15_000;
    private static final OnlineRelay.Codec CODEC = new OnlineRelay.Codec() {
        public String encode(byte[] bytes) { return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes); }
        public byte[] decode(String text) { return Base64.getUrlDecoder().decode(text); }
    };
    private static String key(char c) {
        return CODEC.encode(String.valueOf(c).repeat(32).getBytes(StandardCharsets.US_ASCII));
    }

    private static JSONObject packet() {
        JSONObject w = new JSONObject().put("role", "writer").put("paired", true).put("v", 1)
                .put("id", key('i')).put("key", key('k')).put("token", key('t'))
                .put("endpoint", "https://relay.invalid/family").put("revision", 2);
        JSONObject snap = new JSONObject().put("version", 1).put("sentAt", NOW).put("name", "private")
                .put("pressure", new JSONArray().put(new JSONObject().put("ts", NOW).put("sys", 112)
                        .put("dia", 72).put("bpm", JSONObject.NULL).put("medication", "private")))
                .put("archive", new JSONArray().put(new JSONObject().put("ts", NOW - 86_399_999L)
                        .put("unit", "mg/dL").put("value", 100)))
                .put("glucose", new JSONArray().put(new JSONObject().put("ts", NOW).put("mmol", 6.4)
                        .put("sensor", "private")))
                .put("nativePoint", new JSONObject().put("value", 800));
        return new JSONObject().put("writer", w).put("owner", "owner").put("glucose", true)
                .put("bp", true).put("text", snap.toString());
    }

    private static OnlineTransfer.Input input(JSONObject options) {
        return new OnlineTransfer.Input(options, NOW);
    }

    private static OnlineTransfer lease() {
        return new OnlineTransfer(input(packet()), NOW, 0);
    }

    private static void invalid(Consumer<JSONObject> change) {
        JSONObject data = packet();
        change.accept(data);
        try {
            input(data);
            throw new AssertionError("invalid input accepted");
        } catch (RuntimeException expected) {
            // Expected.
        }
    }

    private static void lifecycle() {
        invalid(p -> p.put("owner", ""));
        invalid(p -> p.put("glucose", false));
        invalid(p -> p.put("bp", false));
        invalid(p -> p.put("bp", false).put("glucose", false));
        invalid(p -> p.put("text", "x".repeat(512 * 1024 + 1)));
        invalid(p -> p.getJSONObject("writer").put("role", "reader"));
        invalid(p -> p.getJSONObject("writer").put("paired", false));
        invalid(p -> p.getJSONObject("writer").put("revision", 0));
        invalid(p -> p.getJSONObject("writer").put("token", "B".repeat(43)));
        for (String endpoint : new String[] { "https://a@b", "http://localhost", "https://b/../token",
                "https://b/?x", "https://b#secret", "https://b/a%2fb", "https://b:65536" }) {
            invalid(p -> p.getJSONObject("writer").put("endpoint", endpoint));
        }
        OnlineTransfer t = lease();
        assert t.begin(SEND, 1000) == null;
        t.background(true);
        var old = t.begin(SEND, 1000);
        assert old.revision() == 3;
        t.background(false);
        assert !t.valid(old, SEND, 1100);
        t.finish(old, "blocked");
        assert t.status(SEND, 1100).revision() == 2;
        t.finish(old, null);
        assert t.status(SEND, 1100).revision() == 3 : "an ACK on resume must be preserved";
        JSONObject newer = packet();
        newer.getJSONObject("writer").put("revision", 5);
        t.update(input(newer));
        var stale = lease();
        stale.update(input(newer));
        stale.update(input(packet()));
        assert !stale.status(SEND, 1200).active();
        assert stale.status(SEND, 1200).revision() == 5;
        t.background(true);
        var pending = t.begin(SEND, 2000);
        assert pending.revision() == 6;
        t.finish(pending, "network");
        assert "network".equals(t.status(SEND, 2100).error());
        t.finish(t.begin(SEND, 3000), null);
        assert t.status(SEND, 3100).revision() == 6 && t.status(SEND, 3100).error() == null;
        t.update(input(packet().put("owner", "someone")));
        assert !t.status(SEND, 3200).active();
        assert t.begin(SEND, 3200) == null;
        assert t.status(SEND, 3200).revision() == 6;
        var changed = lease();
        var replacement = packet();
        replacement.getJSONObject("writer").put("key", key('x'));
        changed.update(input(replacement));
        assert !changed.status(SEND, 3000).active();
        // Deleting an item without connectivity must invalidate the old packet
        // before any further successful foreground network request.
        var offline = lease();
        offline.background(true);
        var superseded = offline.begin(NOW + 1, 1);
        JSONObject deletion = packet();
        deletion.put("text", new JSONObject(deletion.getString("text")).put("pressure", new JSONArray())
                .put("archive", new JSONArray()).put("sentAt", NOW + 2).toString());
        offline.update(new OnlineTransfer.Input(deletion, NOW + 2));
        assert !offline.valid(superseded, NOW + 3, 3);
        var replacementAttempt = offline.begin(NOW + 3, 3);
        assert replacementAttempt.revision() == 3;
        String cleaned = new String(replacementAttempt.input().projection.encode(NOW + 3, null), StandardCharsets.UTF_8);
        assert new JSONObject(cleaned).getJSONArray("pressure").length() == 0;
        var resumed = lease();
        resumed.update(input(newer));
        resumed.update(new OnlineTransfer.Input(deletion, NOW + 2));
        resumed.background(true);
        assert resumed.begin(SEND, 1000).revision() == 6;
        var timeout = lease();
        assert timeout.status(NOW + OnlineTransfer.DURATION - 1, 5000).active();
        assert !timeout.status(NOW - 1000, OnlineTransfer.DURATION).active();
        assert !lease().status(NOW + OnlineTransfer.DURATION, 0).active();
        OnlineTransfer clock = lease();
        clock.background(true);
        assert clock.begin(NOW - 1, 1000) == null;
        OnlineTransfer noSugar = new OnlineTransfer(input(packet().put("glucose", false)
                .put("text", new JSONObject(packet().getString("text")).put("archive", new JSONArray())
                        .put("glucose", new JSONArray()).toString())), NOW, 0);
        noSugar.background(true);
        assert noSugar.begin(SEND, 1000).source() == null;
    }

    private static final class Wire extends HttpsURLConnection {
        final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        int response = 200;
        String reply = "{\"paired\":true,\"revision\":3,\"age\":0}";
        Runnable beforeWrite = () -> {};
        boolean closed;
        Wire(URL url) { super(url); }
        @Override public String getCipherSuite() { return "fixture"; }
        @Override public Certificate[] getLocalCertificates() { return null; }
        @Override public Certificate[] getServerCertificates() { return null; }
        @Override public void connect() { throw new AssertionError("No network"); }
        @Override public boolean usingProxy() { return false; }
        @Override public void disconnect() { closed = true; }
        @Override public int getResponseCode() throws IOException {
            if (response == -1) throw new IOException("fixture timeout");
            return response;
        }
        @Override public String getContentType() { return "application/json"; }
        @Override public InputStream getInputStream() {
            return new ByteArrayInputStream(reply.getBytes(StandardCharsets.US_ASCII));
        }
        @Override public OutputStream getOutputStream() {
            assert !getInstanceFollowRedirects() && !getUseCaches();
            assert getReadTimeout() > 0 && getConnectTimeout() > 0;
            assert ("Bearer " + key('t')).equals(getRequestProperty("Authorization"));
            assert "application/json".equals(getRequestProperty("Content-Type"));
            assert "POST".equals(getRequestMethod());
            beforeWrite.run();
            return bytes;
        }
    }

    private static JSONObject send(String expected, Consumer<Wire> mock) {
        OnlineTransfer t = lease();
        t.background(true);
        OnlineTransfer.Attempt attempt = t.begin(SEND, 1000);
        Wire[] captured = new Wire[1];
        OnlineRelay relay = new OnlineRelay(CODEC, url -> {
            assert url.toString().equals("https://relay.invalid/family/v1/publish");
            Wire wire = new Wire(url);
            mock.accept(wire);
            captured[0] = wire;
            return wire;
        });
        String result = relay.publish(attempt, SEND, () -> t.valid(attempt, SEND, 1000));
        assert java.util.Objects.equals(result, expected) : "actual " + result;
        t.finish(attempt, result);
        OnlineTransfer.Status status = t.status(SEND, 2000);
        assert status.active() == (expected == null || "network".equals(expected));
        assert status.revision() == (expected == null ? 3 : 2);
        assert captured[0].closed;
        String body = captured[0].bytes.toString(StandardCharsets.US_ASCII);
        if ("blocked".equals(expected)) {
            assert body.isEmpty();
            return null;
        }
        assert !body.contains("private") && !body.contains("owner") && !body.contains(key('k'));
        JSONObject envelope = new JSONObject(body);
        assert envelope.length() == 4 && envelope.getString("id").equals(key('i'))
                && envelope.getLong("revision") == 3 && envelope.getString("iv").length() == 16;
        return envelope;
    }

    public static void main(String[] args) {
        OnlineCgmTest.prepare(args[0]);
        lifecycle();
        JSONObject first = send(null, w -> {});
        JSONObject second = send(null, w -> {});
        assert !first.getString("iv").equals(second.getString("iv"));
        send("invalid", w -> w.response = 302);
        send("invalid", w -> w.response = 401);
        send("revoked", w -> w.response = 410);
        send("network", w -> w.response = -1);
        send("network", w -> w.response = 429);
        send("network", w -> w.response = 503);
        send("conflict", w -> w.reply = "{\"conflict\":true,\"revision\":10}");
        send("invalid", w -> w.reply = "{\"paired\":true,\"revision\":9}");
        send("invalid", w -> w.reply = "{\"paired\":true,\"revision\":3,\"age\":-1}");
        send("invalid", w -> w.reply = "x".repeat(513));
        OnlineTransfer cancelled = lease();
        cancelled.background(true);
        var waiting = cancelled.begin(SEND, 1000);
        Wire[] stopped = new Wire[1];
        OnlineRelay interrupted = new OnlineRelay(CODEC, url -> {
            stopped[0] = new Wire(url);
            stopped[0].beforeWrite = () -> cancelled.stop("revoked");
            return stopped[0];
        });
        assert "blocked".equals(interrupted.publish(waiting, SEND, () -> cancelled.valid(waiting, SEND, 1100)));
        assert stopped[0].closed && stopped[0].bytes.size() == 0;
        assert !cancelled.status(SEND, 1200).active();
        send("blocked", w -> w.beforeWrite = () -> OnlineCgmTest.grant(false));
        OnlineCgmTest.detach();
        JSONObject noProvider = send(null, w -> {});
        System.out.println(new JSONObject().put("live", first).put("withoutSource", noProvider));
    }
}
