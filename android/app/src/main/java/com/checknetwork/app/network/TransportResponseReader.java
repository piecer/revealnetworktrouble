package com.checknetwork.app.network;

import com.checknetwork.app.core.ApiError;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.time.Instant;

/** Shared HTTP response handling. Each call retains its own deadline and cancellation state. */
final class TransportResponseReader {
    static final int MAX_ERROR_BODY_BYTES = 64 * 1024;

    @FunctionalInterface
    interface Checkpoint { void check() throws TransportException; }

    private TransportResponseReader() { }

    static String read(HttpURLConnection connection, int status, int successLimit,
            ReportTransport.Clock clock, Checkpoint deadline) throws IOException, TransportException {
        if (status < 200 || status >= 300) {
            String body = readErrorBody(connection, deadline);
            deadline.check();
            String retryAfter = RetryAfterHeaderExtractor.extract(connection);
            deadline.check();
            Instant now = clock.now();
            deadline.check();
            ApiError error = ApiError.parse(status, body, retryAfter, now);
            deadline.check();
            throw new TransportException(error);
        }
        byte[] bytes = readBody(connection, successLimit, false, deadline);
        deadline.check();
        String json;
        try { json = decodeUtf8(bytes); }
        catch (CharacterCodingException invalid) {
            throw TransportException.of(TransportException.Kind.INVALID_RESPONSE);
        }
        deadline.check();
        return json;
    }

    // An unavailable or malformed error body must not replace the HTTP status.
    private static String readErrorBody(HttpURLConnection connection, Checkpoint deadline) throws TransportException {
        try {
            byte[] bytes = readBody(connection, MAX_ERROR_BODY_BYTES, true, deadline);
            if (bytes == null) return "";
            String body;
            try { body = decodeUtf8(bytes); }
            catch (CharacterCodingException invalid) { body = ""; }
            deadline.check();
            return body;
        } catch (IOException | RuntimeException unavailable) {
            return "";
        }
    }

    private static byte[] readBody(HttpURLConnection connection, int limit, boolean errorBody,
            Checkpoint deadline) throws IOException, TransportException {
        deadline.check();
        long length = connection.getContentLengthLong();
        deadline.check();
        if (length > limit) {
            if (errorBody) return null;
            throw TransportException.of(TransportException.Kind.RESPONSE_TOO_LARGE);
        }
        deadline.check();
        InputStream input = errorBody ? connection.getErrorStream() : connection.getInputStream();
        deadline.check();
        if (errorBody && input == null) return null;
        byte[] bytes = readBounded(input, limit, errorBody, deadline);
        deadline.check();
        try { input.close(); }
        catch (IOException | RuntimeException ignored) { }
        deadline.check();
        return bytes;
    }

    private static byte[] readBounded(InputStream input, int limit, boolean errorBody,
            Checkpoint deadline) throws IOException, TransportException {
        ByteArrayOutputStream output = new ByteArrayOutputStream(Math.min(limit, 16 * 1024));
        byte[] buffer = new byte[16 * 1024];
        int total = 0;
        while (true) {
            deadline.check();
            int count = input.read(buffer, 0, Math.min(buffer.length, limit - total + 1));
            deadline.check();
            if (count < 0) break;
            if (count == 0) continue;
            total = Math.addExact(total, count);
            if (total > limit) {
                if (errorBody) return null;
                throw TransportException.of(TransportException.Kind.RESPONSE_TOO_LARGE);
            }
            output.write(buffer, 0, count);
        }
        deadline.check();
        return output.toByteArray();
    }

    private static String decodeUtf8(byte[] bytes) throws CharacterCodingException {
        return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
    }
}
