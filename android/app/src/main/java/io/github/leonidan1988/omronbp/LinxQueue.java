package io.github.leonidan1988.omronbp;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.Base64;
import java.util.Iterator;

final class LinxQueue {
    static final long TTL = 180_000;
    private static final int CAP = 8;
    private static final SecureRandom RANDOM = new SecureRandom();

    record Event(long postedAt, long receivedAt, long elapsed, String nonce, LinxMessage message) {}
    record Seen(String hash, long postedAt) {}

    final String device, epoch, person, pair, install;
    final long since;
    private final ArrayDeque<Event> queue = new ArrayDeque<>();
    private final ArrayDeque<Seen> seen = new ArrayDeque<>();
    private long posted;
    long lastAt;
    String result = "waiting";

    LinxQueue(String device, String epoch, String person, String pair, String install, long since) {
        if (!device.matches("[A-Za-z0-9_-]{43}") || !epoch.matches("[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}") ||
                !person.matches("[A-Za-z0-9_.:-]{1,128}") || !pair.matches("[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]") ||
                install.isEmpty() || install.length() > 200 || since <= 0) throw new IllegalArgumentException();
        this.device = device;
        this.epoch = epoch;
        this.person = person;
        this.pair = pair;
        this.install = install;
        this.since = since;
    }

    static String fingerprint(byte[] bytes) {
        try {
            return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException();
        }
    }

    Event head() { return queue.peek(); }

    boolean complete(String nonce, boolean sent) {
        if (head() == null || !head().nonce().equals(nonce)) return false;
        queue.remove();
        if (queue.isEmpty()) result = sent ? "sent" : "stale";
        return true;
    }

    boolean expire(long now, long elapsed) {
        // Elapsed time catches clock rollbacks while offline and most reboots.
        boolean changed = false;
        while (head() != null) {
            Event e = head();
            if (now >= e.receivedAt() && now - e.postedAt() < TTL && elapsed >= e.elapsed() &&
                    elapsed - e.elapsed() < TTL - (e.receivedAt() - e.postedAt())) break;
            queue.remove();
            changed = true;
        }
        if (changed && queue.isEmpty() && result.equals("queued")) result = "stale";
        // After acknowledgement only the short-lived duplicate fences remain.
        return seen.removeIf(token -> now - token.postedAt() >= TTL) || changed;
    }

    boolean current(long published, long received, long now) {
        // A value and its own distinct warning may be published in the same millisecond.
        return published > since && published >= posted && published <= received && received >= lastAt &&
                received <= now && now - published < TTL;
    }

    boolean offer(long published, long received, long elapsed, LinxMessage msg) {
        if (!current(published, received, received)) return false;
        if (msg == null) {
            if (head() != null || result.equals("unsupported")) return false;
            lastAt = received;
            result = "unsupported";
            return true;
        }

        // Do not retain notification text, device keys or Android notification IDs.
        // Match equivalent presentations, including different decimal separators.
        boolean reading = msg.alert().equals("none");
        // A queue consisting entirely of warnings has no safe slot for a
        // number. Ignore it before touching the delivery or duplicate fences.
        if (reading && queue.size() == CAP &&
                queue.stream().noneMatch(e -> e.message().alert().equals("none"))) return false;
        long quiet = reading ? 45_000 : TTL;
        String hash = (reading ? "v" : "a") +
                fingerprint((msg.alert() + "/" + msg.unit() + "/" + msg.value()).getBytes(StandardCharsets.UTF_8));
        for (Iterator<Seen> it = seen.iterator(); it.hasNext();) {
            Seen token = it.next();
            if (token.hash().equals(hash) && published - token.postedAt() < quiet) return false;
            // Repeated low after high, or a return to a previous number, is
            // a new event. A numeric update alone cannot clear an alarm fence.
            if (token.hash().charAt(0) == hash.charAt(0) && token.postedAt() < published) it.remove();
        }
        if (seen.size() == CAP * 2) seen.remove();
        seen.add(new Seen(hash, published));
        byte[] bytes = new byte[16];
        RANDOM.nextBytes(bytes);
        String nonce = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        if (queue.size() == CAP) {
            // Make room for the fresh update without evicting a warning
            // for a run of ordinary values when the network is down.
            for (Iterator<Event> it = queue.iterator(); it.hasNext();) {
                if (it.next().message().alert().equals("none")) {
                    it.remove();
                    break;
                }
            }
            if (queue.size() == CAP) queue.remove();
        }
        queue.add(new Event(published, received, elapsed, nonce, msg));
        posted = published;
        lastAt = received;
        result = "queued";
        return true;
    }

    byte[] encode() throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (DataOutputStream out = new DataOutputStream(bytes)) {
            out.writeInt(1);
            out.writeUTF(device);
            out.writeUTF(epoch);
            out.writeUTF(person);
            out.writeUTF(pair);
            out.writeUTF(install);
            out.writeLong(since);
            out.writeLong(posted);
            out.writeLong(lastAt);
            out.writeUTF(result);
            out.writeByte(queue.size());
            for (Event e : queue) {
                out.writeLong(e.postedAt());
                out.writeLong(e.receivedAt());
                out.writeLong(e.elapsed());
                out.writeUTF(e.nonce());
                out.writeUTF(e.message().alert());
                out.writeDouble(e.message().value());
                out.writeUTF(e.message().unit());
            }
            out.writeByte(seen.size());
            for (Seen s : seen) {
                out.writeUTF(s.hash());
                out.writeLong(s.postedAt());
            }
        }
        return bytes.toByteArray();
    }

    static LinxQueue decode(byte[] bytes) throws IOException {
        try (DataInputStream in = new DataInputStream(new ByteArrayInputStream(bytes))) {
            if (in.readInt() != 1) throw new IOException();
            LinxQueue state = new LinxQueue(in.readUTF(), in.readUTF(), in.readUTF(), in.readUTF(), in.readUTF(), in.readLong());
            state.posted = in.readLong();
            state.lastAt = in.readLong();
            state.result = in.readUTF();
            int size = in.readUnsignedByte();
            if (size > CAP || state.lastAt < state.posted || state.posted < 0 ||
                    !state.result.matches("waiting|stale|queued|sent|unsupported") ||
                    (size != 0) != state.result.equals("queued")) throw new IOException();
            long previous = state.since;
            for (int i = 0; i < size; i++) {
                long time = in.readLong(), received = in.readLong(), elapsed = in.readLong();
                String nonce = in.readUTF(), alert = in.readUTF();
                double value = in.readDouble();
                String unit = in.readUTF();
                if (time <= state.since || time < previous || time > state.posted || received < time || received > state.lastAt ||
                        received - time >= TTL || elapsed < 0 || !nonce.matches("[A-Za-z0-9_-]{22}")) throw new IOException();
                if ("none".equals(alert)) {
                    if (!(value > 0) || !(unit.equals("mmol/L") && value < 100 ||
                            unit.equals("mg/dL") && value < 1000 && value == Math.rint(value))) throw new IOException();
                } else if (!alert.matches("high|low|signal") || value != 0 || !unit.isEmpty()) throw new IOException();
                state.queue.add(new Event(time, received, elapsed, nonce, new LinxMessage(alert, value, unit)));
                previous = time;
            }
            int tokens = in.readUnsignedByte();
            if (tokens > CAP * 2) throw new IOException();
            for (int i = 0; i < tokens; i++) {
                String hash = in.readUTF();
                long at = in.readLong();
                if (!hash.matches("[va][A-Za-z0-9_-]{43}") || at <= state.since || at > state.posted) throw new IOException();
                state.seen.add(new Seen(hash, at));
            }
            if (in.read() != -1) throw new IOException();
            return state;
        } catch (IllegalArgumentException malformed) {
            throw new IOException();
        }
    }
}
