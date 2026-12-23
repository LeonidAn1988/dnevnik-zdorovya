package io.github.leonidan1988.omronbp;

import io.github.leonidan1988.omronbp.cgm.OnlineCgm;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.function.BooleanSupplier;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONException;
import org.json.JSONObject;

/** Implements only /v1/publish, using the same envelope as Web Crypto in transport.ts. */
final class OnlineRelay {
    interface Codec {
        String encode(byte[] bytes);
        byte[] decode(String text);
    }

    interface Connector {
        HttpsURLConnection open(URL url) throws IOException;
    }

    private final Codec codec;
    private final Connector connector;
    private final SecureRandom random = new SecureRandom();
    private volatile HttpsURLConnection pending;

    OnlineRelay(Codec codec, Connector connector) {
        this.codec = codec;
        this.connector = connector;
    }

    private byte[] seal(OnlineTransfer.Attempt attempt, long now, OnlineCgm.Point live)
            throws JSONException, GeneralSecurityException {
        OnlineTransfer.Input input = attempt.input();
        byte[] iv = new byte[12];
        random.nextBytes(iv);
        byte[] key = codec.decode(input.key);
        byte[] bytes = input.projection.encode(now, live);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, iv));
            String aad = "diary/online/v1/" + input.id + "/" + attempt.revision();
            cipher.updateAAD(aad.getBytes(StandardCharsets.UTF_8));
            JSONObject body = new JSONObject().put("id", input.id).put("revision", attempt.revision())
                    .put("iv", codec.encode(iv)).put("data", codec.encode(cipher.doFinal(bytes)));
            return body.toString().getBytes(StandardCharsets.US_ASCII);
        } finally {
            Arrays.fill(key, (byte) 0);
            Arrays.fill(bytes, (byte) 0);
        }
    }

    void cancel() {
        HttpsURLConnection connection = pending;
        if (connection != null) connection.disconnect();
    }

    private static String verify(HttpsURLConnection connection, long expected) throws IOException, JSONException {
        int code = connection.getResponseCode();
        if (code == 410) return "revoked";
        if (code == 429 || code >= 500) return "network";
        if (code != 200 || connection.getContentType() == null ||
                !connection.getContentType().startsWith("application/json")) return "invalid";
        try (InputStream stream = connection.getInputStream()) {
            byte[] buffer = new byte[513];
            int count = 0;
            while (count < buffer.length) {
                int n = stream.read(buffer, count, buffer.length - count);
                if (n < 0) break;
                count += n;
            }
            if (count > 512) return "invalid";
            JSONObject reply = new JSONObject(new String(buffer, 0, count, StandardCharsets.US_ASCII));
            if (Boolean.TRUE.equals(reply.opt("conflict"))) return "conflict";
            if (!Boolean.TRUE.equals(reply.opt("paired")) ||
                    OnlineProjection.integer(reply, "revision") != expected) return "invalid";
            if (reply.get("age") != JSONObject.NULL) OnlineProjection.count(reply, "age");
            return null;
        }
    }

    /** Single worker. Recheck consent after encryption and immediately before handing off any body. */
    String publish(OnlineTransfer.Attempt attempt, long now, BooleanSupplier valid) {
        if (!valid.getAsBoolean()) return "blocked";
        try {
            OnlineTransfer.Input input = attempt.input();
            OnlineCgm source = attempt.source();
            OnlineCgm.Point live = source == null ? null : source.latest(input.projection.sentAt, now);
            byte[] body = seal(attempt, now, live);
            if (!valid.getAsBoolean()) return "blocked";
            HttpsURLConnection connection = connector.open(URI.create(input.endpoint + "/v1/publish").toURL());
            pending = connection;
            try {
                connection.setConnectTimeout(4000);
                connection.setReadTimeout(4000);
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setRequestMethod("POST");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(body.length);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("Authorization", "Bearer " + input.token);
                if (!valid.getAsBoolean()) return "blocked";
                try (OutputStream out = connection.getOutputStream()) {
                    if (live != null && !live.equals(source.latest(input.projection.sentAt, now))) return "blocked";
                    if (!valid.getAsBoolean()) return "blocked";
                    out.write(body);
                }
                return verify(connection, attempt.revision());
            } finally {
                pending = null;
                connection.disconnect();
            }
        } catch (IOException network) {
            return "network";
        } catch (Exception invalid) { // JSONException is checked on Android and unchecked on the host JVM.
            return "invalid";
        }
    }
}
