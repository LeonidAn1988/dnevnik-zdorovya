package io.github.leonidan1988.omronbp;

import java.net.URI;
import java.util.regex.Pattern;
import org.json.JSONException;
import org.json.JSONObject;
import io.github.leonidan1988.omronbp.cgm.OnlineCgm;
import static io.github.leonidan1988.omronbp.OnlineProjection.integer;
import static io.github.leonidan1988.omronbp.OnlineProjection.require;

/** One memory-only lease. All worker results are conditional on the original foreground handoff. */
final class OnlineTransfer {
    static final long DURATION = 30 * 60_000;
    private static final Pattern TOKEN = Pattern.compile("[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]");

    static final class Input {
        final String owner, endpoint, id, key, token;
        final boolean bp, glucose;
        final long revision;
        final OnlineProjection projection;

        Input(JSONObject data, long now) throws JSONException {
            JSONObject w = data.getJSONObject("writer");
            require("writer".equals(w.get("role")) && Boolean.TRUE.equals(w.get("paired")) && integer(w, "v") == 1);
            id = credential(w, "id");
            key = credential(w, "key");
            token = credential(w, "token");
            endpoint = w.getString("endpoint");
            URI address = URI.create(endpoint);
            require(endpoint.length() <= 512 && "https".equals(address.getScheme()) && address.getHost() != null
                    && address.getUserInfo() == null && address.getRawQuery() == null && address.getRawFragment() == null
                    && address.getPort() <= 65535 && address.getPort() != 0 && address.normalize().equals(address)
                    && address.getRawPath().matches("(/[-a-zA-Z0-9_~.]+)*"));
            for (String part : address.getRawPath().split("/")) require(!part.equals(".") && !part.equals(".."));
            revision = integer(w, "revision");
            require(data.get("owner") instanceof String);
            owner = data.getString("owner");
            require(!owner.trim().isEmpty() && owner.length() <= 512);
            bp = Boolean.TRUE.equals(data.opt("bp"));
            glucose = Boolean.TRUE.equals(data.opt("glucose"));
            require(bp || glucose);
            projection = new OnlineProjection(data.getString("text"), bp, glucose, now);
        }

        private static String credential(JSONObject w, String key) throws JSONException {
            require(w.get(key) instanceof String);
            String value = w.getString(key);
            require(TOKEN.matcher(value).matches());
            return value;
        }

        boolean matches(Input other) {
            return owner.equals(other.owner) && id.equals(other.id) && key.equals(other.key)
                    && token.equals(other.token) && endpoint.equals(other.endpoint)
                    && bp == other.bp && glucose == other.glucose;
        }
    }

    record Status(boolean active, String id, long revision, long expiresAt, String error) {}
    record Attempt(Input input, OnlineCgm source, long revision, long epoch) {}

    private final String id;
    private final long expiresAt, deadline;
    private Input current;
    private OnlineCgm source;
    private long revision, epoch;
    private boolean background;
    private String error;

    OnlineTransfer(Input input, long wall, long elapsed) {
        id = input.id;
        current = input;
        revision = input.revision;
        expiresAt = wall + DURATION;
        deadline = elapsed + DURATION;
        source = input.glucose ? OnlineCgm.pin(input.owner) : null;
    }

    synchronized void update(Input next) {
        if (current == null) return;
        if (!current.matches(next)) {
            stop("invalid");
            return;
        }
        // The WebView hands off the newest projection *before* attempting its
        // network write. A deletion while offline must displace the last ACKed
        // projection, even though its revision has not changed yet. On resume
        // the WebView can also still be catching up with our confirmed ACKs.
        if (next.projection.sentAt < current.projection.sentAt ||
                (next.revision < revision && next.projection.sentAt == current.projection.sentAt)) {
            stop("conflict");
            return;
        }
        epoch++;
        current = next;
        revision = Math.max(revision, next.revision);
        error = null;
    }

    synchronized void background(boolean value) {
        if (background != value) epoch++;
        background = value;
    }

    synchronized void stop(String reason) {
        epoch++;
        current = null;
        source = null;
        error = reason;
    }

    synchronized Status status(long now, long elapsed) {
        if (current != null && (now >= expiresAt || elapsed >= deadline)) stop("expired");
        if (current != null && now < current.projection.sentAt) stop("invalid");
        return new Status(current != null, id, revision, expiresAt, error);
    }

    synchronized Attempt begin(long now, long elapsed) {
        if (!status(now, elapsed).active || !background) return null;
        if (revision >= 9_007_199_254_740_991L) {
            stop("invalid");
            return null;
        }
        return new Attempt(current, source, revision + 1, epoch);
    }

    synchronized boolean valid(Attempt attempt, long now, long elapsed) {
        return status(now, elapsed).active && background && attempt.epoch == epoch
                && current == attempt.input && attempt.revision == revision + 1;
    }

    synchronized void finish(Attempt attempt, String failure) {
        if (current != attempt.input || attempt.revision != revision + 1) return;
        // An ACK for the same immutable snapshot can arrive just after Activity.onResume.
        // Keep the accepted revision, but ignore cancellations and errors from the old epoch.
        if (failure != null && epoch != attempt.epoch) return;
        if (failure == null) {
            revision = attempt.revision;
            error = null;
        } else if ("network".equals(failure)) {
            error = failure;
        } else {
            // A lost ACK can cause a conflict. Only the foreground can take a
            // fresh projection and safely reconcile it with a later revision.
            stop(failure);
        }
    }
}
