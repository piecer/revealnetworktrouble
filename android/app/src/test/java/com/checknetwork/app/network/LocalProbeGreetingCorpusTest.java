package com.checknetwork.app.network;

import static com.checknetwork.app.network.LocalProbeTransportTest.request;
import static org.junit.Assert.*;

import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportParser;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketException;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.cert.X509Certificate;
import java.time.Instant;
import java.util.Base64;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Same greeting bytes as Go, through real sockets, serialization and the strict parser. */
@RunWith(RobolectricTestRunner.class)
public final class LocalProbeGreetingCorpusTest {
    private static final int TARGET_TIMEOUT_MS = 3000;
    private static final int PEER_TIMEOUT_MS = 5000;
    private static final int MAX_WIRE_BYTES = 32768;
    private static final Path INPUT_CORPUS = Path.of("../../testdata/service-greeting-inputs.json");

    @Test public void sharedGreetingBytesThroughLocalTransportAndReportParser() throws Exception {
        Map<String, GreetingCase> cases = inputCorpus();
        SSLContext serverContext = LocalProbeTlsTest.context(false);
        LocalProbeTransport trusted = LocalProbeTlsTest.trusted();
        LocalProbeTransport plain = new LocalProbeTransport();
        for (GreetingCase item : cases.values()) {
            AtomicInteger applicationBytes = new AtomicInteger();
            AtomicReference<TlsEvidence> negotiated = new AtomicReference<>();
            LocalProbeTransport.Response response;
            String address;
            try (OwnedServer server = new OwnedServer(item.name, raw -> {
                if (secure(item.kind)) {
                    try (SSLSocket tls = serverTls(serverContext, raw)) {
                        // No successful-corpus handshake exception is ever ignored.
                        tls.startHandshake();
                        negotiated.set(new TlsEvidence(tls.getSession()));
                        sendGreeting(tls, item, applicationBytes);
                    }
                } else {
                    sendGreeting(raw, item, applicationBytes);
                }
            })) {
                address = (secure(item.kind) ? "localhost:" : "127.0.0.1:") + server.port();
                response = (secure(item.kind) ? trusted : plain)
                        .newCall(request(item.kind, address, TARGET_TIMEOUT_MS)).execute();
            } catch (Exception failure) {
                throw new AssertionError(item.name + ": local transport or peer failed", failure);
            }
            // close() joins the worker and propagates its assertions before acceptance is printed.
            assertEquals(item.name + ": client application bytes", 0, applicationBytes.get());
            if (secure(item.kind)) assertNotNull(item.name + ": TLS handshake", negotiated.get());
            String raw = response.rawJson();
            Report parsed = assertGreetingReport(item, raw, negotiated.get());
            assertEquals(item.name, address, parsed.results().get(0).address());
            assertEquals(item.name, response.report().id(), parsed.id());
            assertEquals(item.name, "android_device", new JSONObject(raw).getString("observation_point"));
            assertFalse(item.name, new JSONObject(raw).has("analysis"));
            System.out.println("PROTO01_ANDROID_ACCEPT " + item.name);
            // Exact UTF-8 report bytes, not JSONObject.toString() or a reconstructed report.
            System.out.println("PROTO01_ANDROID_WIRE " + item.name + " "
                    + Base64.getEncoder().encodeToString(raw.getBytes(StandardCharsets.UTF_8)));
        }
    }

    @Test public void exactGoHandlerWireManifestIsReplayedWhenProvided() throws Exception {
        String manifestPath = System.getenv("CHECKNETWORK_GREETING_WIRE_CORPUS");
        Assume.assumeTrue("Exact Go handler-wire replay omitted: manifest not supplied", manifestPath != null);
        assertFalse("A supplied Go wire manifest path must not be empty", manifestPath.isEmpty());
        Map<String, GreetingCase> inputs = inputCorpus();
        Map<String, CheckKind> tlsFailures = new LinkedHashMap<>();
        for (CheckKind kind : new CheckKind[]{CheckKind.SMTPS, CheckKind.IMAPS}) {
            tlsFailures.put(kind.wireValue() + ".untrusted", kind);
            tlsFailures.put(kind.wireValue() + ".wrong_hostname", kind);
        }
        Set<String> expectedNames = new HashSet<>(inputs.keySet());
        expectedNames.addAll(tlsFailures.keySet());
        JSONObject manifest = readJson(Path.of(manifestPath), 4 * 1024 * 1024);
        assertEquals("service-greeting-producer-wire-v1", manifest.getString("schema"));
        JSONArray cases = manifest.getJSONArray("cases");
        assertEquals("Exact shared and TLS-refusal Go wire inventory", expectedNames.size(), cases.length());
        Set<String> seen = new HashSet<>();
        for (int index = 0; index < cases.length(); index++) {
            JSONObject entry = cases.getJSONObject(index);
            String name = caseName(entry.getString("name"));
            assertTrue(name + ": duplicate Go wire case", seen.add(name));
            GreetingCase input = inputs.get(name);
            assertTrue(name + ": unknown Go wire case", expectedNames.contains(name));
            assertEquals(name, input == null ? "unreachable" : input.expectedStatus, entry.getString("expected_status"));
            byte[] exactBytes = Base64.getDecoder().decode(entry.getString("wire_base64"));
            assertTrue(name + ": bounded exact report", exactBytes.length <= MAX_WIRE_BYTES);
            String raw = utf8(exactBytes); // Strict decoding; preserve newlines and JSON spelling.
            assertArrayEquals(name, exactBytes, raw.getBytes(StandardCharsets.UTF_8));
            if (input != null) {
                assertGreetingReport(input, raw, null);
            } else {
                parseSingle(name, raw, tlsFailures.get(name), "unreachable");
                JSONObject result = new JSONObject(raw).getJSONArray("results").getJSONObject(0);
                assertTrue(name, result.getString("error_code").startsWith("tls_"));
                assertFalse(name, result.has("details"));
            }
            JSONObject mutation = new JSONObject(raw);
            JSONObject result = mutation.getJSONArray("results").getJSONObject(0);
            JSONObject details = result.optJSONObject("details");
            if (details == null) details = new JSONObject();
            result.put("details", details.put("verification_scope", "authenticated"));
            assertThrows(name + ": unsupported scope", IllegalArgumentException.class,
                    () -> ReportParser.parse(mutation.toString()));
            System.out.println("PROTO01_GO_WIRE_ACCEPT " + name);
        }
        assertEquals("Every shared input and TLS refusal has an exact Go wire witness", expectedNames, seen);
    }

    @Test public void certificateAlertObserverDoesNotHideOtherFailures() {
        for (IOException failure : new IOException[]{
                new SSLHandshakeException("Received fatal alert: protocol_version"),
                new SSLHandshakeException("error:10000416:SSL routines:OPENSSL_internal:SSLV3_ALERT_CERTIFICATE_UNKNOWN_SUFFIX (test)"),
                new SSLException("Received fatal alert: certificate_unknown"),
                new java.net.SocketTimeoutException("Read timed out"),
                new SSLHandshakeException((String) null)}) {
            assertFalse(verificationRejection(failure));
        }
        assertTrue(verificationRejection(new SSLHandshakeException("Received fatal alert: certificate_unknown")));
        // The owned Conscrypt peer reports this certificate alert differently from JSSE.
        assertTrue(verificationRejection(new SSLHandshakeException("Read error: Failure in SSL library\n"
                + "error:10000416:SSL routines:OPENSSL_internal:SSLV3_ALERT_CERTIFICATE_UNKNOWN (test)")));
    }

    @Test public void implicitTlsRejectsUntrustedCaAndWrongHostnameBeforeGreeting() throws Exception {
        SSLContext serverContext = LocalProbeTlsTest.context(false);
        // Instance-only platform trust: the owned CA is deliberately not installed here.
        SSLContext platformTrust = SSLContext.getInstance("TLS");
        platformTrust.init(null, null, null);
        LocalProbeTransport untrusted = new LocalProbeTransport(
                host -> new InetAddress[]{InetAddress.getByName("127.0.0.1")},
                platformTrust.getSocketFactory(), 60000);
        LocalProbeTransport trusted = LocalProbeTlsTest.trusted();
        for (CheckKind kind : new CheckKind[]{CheckKind.SMTPS, CheckKind.IMAPS}) {
            for (boolean rejectTrust : new boolean[]{true, false}) {
                String name = kind.wireValue() + (rejectTrust ? ".untrusted_ca" : ".wrong_hostname");
                AtomicInteger applicationBytes = new AtomicInteger();
                LocalProbeTransport.Response response;
                try (OwnedServer server = new OwnedServer(name, raw -> {
                    try (SSLSocket tls = serverTls(serverContext, raw)) {
                        // Deliberately withhold ALL greeting bytes. read() performs the real
                        // handshake and observes any decrypted application input. If verification
                        // is bypassed, the client can only time out, never produce a TLS error.
                        try {
                            assertNoApplicationBytes(tls, applicationBytes, name);
                        } catch (IOException failure) {
                            if (!verificationRejection(failure)) throw failure;
                        }
                    }
                })) {
                    String host = rejectTrust ? "localhost" : "wrong.local";
                    response = (rejectTrust ? untrusted : trusted)
                            .newCall(request(kind, host + ":" + server.port(), TARGET_TIMEOUT_MS)).execute();
                }
                assertEquals(name, 0, applicationBytes.get());
                Report parsed = parseSingle(name, response.rawJson(), kind, "unreachable");
                JSONObject result = new JSONObject(response.rawJson()).getJSONArray("results").getJSONObject(0);
                // Classification is provider-dependent, but neither a greeting failure nor
                // timeout/connection_failed may stand in for certificate verification.
                assertTrue(name, Set.of("tls_untrusted", "tls_hostname_mismatch", "tls_handshake_failed")
                        .contains(result.getString("error_code")));
                assertEquals(name, result.getString("error_code"), parsed.results().get(0).errorCode());
                assertFalse(name, result.has("details"));
                assertTrue(name, parsed.results().get(0).details().isEmpty());
                System.out.println("PROTO01_ANDROID_CONTROL_ACCEPT " + name);
            }
        }
    }

    @Test public void httpBareLfStillFailsWithResponseReadFailed() throws Exception {
        String[] names = {"http.crlf", "http.bare_lf_status", "http.bare_lf_header"};
        String[] responses = {
                "HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
                "HTTP/1.1 200 OK\n\n",
                "HTTP/1.1 200 OK\r\nX-Test: SECRET\n\r\n"
        };
        for (int index = 0; index < responses.length; index++) {
            String name = names[index];
            byte[] payload = responses[index].getBytes(StandardCharsets.US_ASCII);
            AtomicInteger requestBytes = new AtomicInteger();
            AtomicInteger extraBytes = new AtomicInteger();
            LocalProbeTransport.Response response;
            try (OwnedServer server = new OwnedServer(name, socket -> {
                // HTTP is intentionally not server-first: admit its bounded GET, then
                // separately require no more application bytes after the response.
                requestBytes.set(readHttpHeaders(socket));
                socket.getOutputStream().write(payload);
                socket.getOutputStream().flush();
                halfCloseOutput(socket);
                assertNoApplicationBytes(socket, extraBytes, name);
            })) {
                response = new LocalProbeTransport().newCall(request(CheckKind.HTTP,
                        "http://127.0.0.1:" + server.port() + "/", TARGET_TIMEOUT_MS)).execute();
            }
            assertTrue(name, requestBytes.get() > 0);
            assertEquals(name, 0, extraBytes.get());
            Report parsed = parseSingle(name, response.rawJson(), CheckKind.HTTP,
                    index == 0 ? "healthy" : "unreachable");
            JSONObject result = new JSONObject(response.rawJson()).getJSONArray("results").getJSONObject(0);
            if (index == 0) {
                assertEquals(name, 200, result.getJSONObject("details").getInt("status_code"));
            } else {
                assertEquals(name, "response_read_failed", result.getString("error_code"));
                assertEquals(name, "response_read_failed", parsed.results().get(0).errorCode());
                assertFalse(name, result.has("details"));
                assertTrue(name, parsed.results().get(0).details().isEmpty());
            }
            System.out.println("PROTO01_ANDROID_CONTROL_ACCEPT " + name);
        }
    }

    private static Map<String, GreetingCase> inputCorpus() throws Exception {
        JSONObject source = readJson(INPUT_CORPUS, 128 * 1024);
        assertEquals("service-greeting-input-v1", source.getString("schema"));
        JSONArray cases = source.getJSONArray("cases");
        assertTrue("Shared greeting corpus must not be empty", cases.length() > 0);
        assertTrue("Bounded shared greeting case inventory", cases.length() <= 256);
        Map<String, GreetingCase> inputs = new LinkedHashMap<>();
        for (int index = 0; index < cases.length(); index++) {
            GreetingCase item = new GreetingCase(cases.getJSONObject(index));
            assertNull(item.name + ": duplicate input", inputs.put(item.name, item));
        }
        return inputs;
    }

    private static final class GreetingCase {
        final String name, expectedStatus;
        final CheckKind kind;
        final byte[] payload;
        final boolean mayRejectBeforeAllBytes;

        GreetingCase(JSONObject entry) throws Exception {
            name = caseName(entry.getString("name"));
            kind = CheckKind.fromWire(entry.getString("kind"));
            assertTrue(name, Set.of(CheckKind.SSH, CheckKind.SMTP, CheckKind.SUBMISSION,
                    CheckKind.SMTPS, CheckKind.IMAP, CheckKind.IMAPS, CheckKind.POP3, CheckKind.POP3S).contains(kind));
            expectedStatus = entry.getString("expected_status");
            assertTrue(name, expectedStatus.equals("healthy") || expectedStatus.equals("degraded"));
            payload = Base64.getDecoder().decode(entry.getString("greeting_base64"));
            assertTrue(name + ": bounded fixture payload", payload.length <= 8192);
            int lines = 0;
            for (byte value : payload) if (value == '\n') lines++;
            // Only negative over-limit inputs can excuse a write interrupted by peer close.
            // Handshakes and every healthy write remain strict, regardless of payload size.
            mayRejectBeforeAllBytes = expectedStatus.equals("degraded") && (payload.length > 512 || lines > 8);
        }
    }

    private static Report assertGreetingReport(GreetingCase item, String raw, TlsEvidence negotiated) throws Exception {
        Report parsed = parseSingle(item.name, raw, item.kind, item.expectedStatus);
        JSONObject result = new JSONObject(raw).getJSONArray("results").getJSONObject(0);
        Report.Result model = parsed.results().get(0);
        if (item.expectedStatus.equals("healthy")) {
            assertFalse(item.name, result.has("error_code"));
            assertEquals(item.name, "", model.errorCode());
            JSONObject details = result.getJSONObject("details");
            assertEquals(item.name, "server_greeting", details.getString("verification_scope"));
            assertEquals(item.name, "server_greeting", model.details().get("verification_scope"));
            if (secure(item.kind)) {
                assertTrue(item.name, details.getString("tls_version").startsWith("TLS"));
                assertFalse(item.name, details.getString("cipher_suite").isEmpty());
                assertFalse(item.name, details.getString("cipher_suite").contains("NULL"));
                assertFalse(item.name, details.getString("certificate_subject").isEmpty());
                Instant.parse(details.getString("certificate_expires_at"));
                if (negotiated != null) {
                    assertEquals(item.name, negotiated.protocol, details.getString("tls_version"));
                    assertEquals(item.name, negotiated.cipher, details.getString("cipher_suite"));
                    assertEquals(item.name, negotiated.subject, details.getString("certificate_subject"));
                    assertEquals(item.name, negotiated.expiry, details.getString("certificate_expires_at"));
                }
            } else {
                assertEquals(item.name, 1, details.length());
            }
        } else {
            assertEquals(item.name, "service_greeting_unverified", result.getString("error_code"));
            assertEquals(item.name, "service_greeting_unverified", model.errorCode());
            assertFalse(item.name + ": omit, do not publish null/empty details", result.has("details"));
            assertTrue(item.name, model.details().isEmpty());
        }
        return parsed;
    }

    private static Report parseSingle(String name, String raw, CheckKind kind, String status) throws Exception {
        assertTrue(name + ": bounded report marker", raw.getBytes(StandardCharsets.UTF_8).length <= MAX_WIRE_BYTES);
        assertFalse(name + ": raw greeting secret leaked", raw.contains("SECRET"));
        Report parsed = ReportParser.parse(raw);
        JSONObject root = new JSONObject(raw);
        assertFalse(name + ": escaped greeting secret leaked", root.toString().contains("SECRET"));
        assertEquals(name, status, root.getString("status"));
        assertEquals(name, 1, root.getJSONArray("results").length());
        assertEquals(name, status, root.getJSONArray("results").getJSONObject(0).getString("status"));
        Report.Status expected = switch (status) {
            case "healthy" -> Report.Status.HEALTHY;
            case "degraded" -> Report.Status.DEGRADED;
            case "unreachable" -> Report.Status.UNREACHABLE;
            default -> throw new AssertionError(name + ": unsupported expected status");
        };
        assertEquals(name, expected, parsed.status());
        assertEquals(name, 1, parsed.results().size());
        assertEquals(name, expected, parsed.results().get(0).status());
        assertEquals(name, kind, parsed.results().get(0).kind());
        assertEquals(name, 1, parsed.summary().total());
        assertEquals(name, expected == Report.Status.HEALTHY ? 1 : 0, parsed.summary().passed());
        assertEquals(name, expected == Report.Status.HEALTHY ? 0 : 1, parsed.summary().failed());
        return parsed;
    }

    private static boolean secure(CheckKind kind) {
        return kind == CheckKind.SMTPS || kind == CheckKind.IMAPS || kind == CheckKind.POP3S;
    }

    private static SSLSocket serverTls(SSLContext context, Socket raw) throws IOException {
        SSLSocket tls = (SSLSocket) context.getSocketFactory().createSocket(raw, "localhost", raw.getPort(), false);
        tls.setUseClientMode(false);
        tls.setSoTimeout(PEER_TIMEOUT_MS);
        return tls;
    }

    private static final class TlsEvidence {
        final String protocol, cipher, subject, expiry;
        TlsEvidence(SSLSession session) {
            X509Certificate certificate = (X509Certificate) session.getLocalCertificates()[0];
            protocol = session.getProtocol();
            cipher = session.getCipherSuite();
            subject = certificate.getSubjectX500Principal().getName();
            expiry = certificate.getNotAfter().toInstant().toString();
        }
    }

    private static void sendGreeting(Socket socket, GreetingCase item, AtomicInteger applicationBytes) throws Exception {
        try {
            // Do not decode/normalize text or substitute CRLF: these are the corpus bytes.
            socket.getOutputStream().write(item.payload);
            socket.getOutputStream().flush();
        } catch (IOException failure) {
            if (!item.mayRejectBeforeAllBytes || !peerClosed(failure)) throw failure;
        }
        halfCloseOutput(socket);
        assertNoApplicationBytes(socket, applicationBytes, item.name);
    }

    private static void halfCloseOutput(Socket socket) throws IOException {
        try {
            // In the TLS case this must be SSLSocket.shutdownOutput(), not the raw TCP
            // socket: it emits close_notify and still lets us inspect client application input.
            socket.shutdownOutput();
        } catch (IOException failure) {
            // A client that has already read its complete verdict can close before the
            // half-close/close_notify. This never excuses a handshake or payload write.
            if (!peerClosed(failure)) throw failure;
        }
    }

    private static void assertNoApplicationBytes(Socket socket, AtomicInteger count, String name) throws IOException {
        try {
            int value = socket.getInputStream().read();
            if (value != -1) {
                count.incrementAndGet();
                fail(name + ": client wrote application data");
            }
        } catch (IOException failure) {
            // Production closes raw TCP before TLS disposal; reset/EOF is a valid end,
            // not permission to discard timeouts or arbitrary TLS/protocol errors.
            if (!peerClosed(failure)) throw failure;
        }
        assertEquals(name, 0, count.get());
    }

    private static boolean peerClosed(IOException failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof EOFException) return true;
            if (cause instanceof SocketException) {
                String message = cause.getMessage();
                if ("Connection reset".equals(message) || "Connection reset by peer".equals(message)
                        || "Broken pipe".equals(message)) return true;
            }
        }
        return failure instanceof SSLException
                && "closing inbound before receiving peer's close_notify".equals(failure.getMessage());
    }

    private static boolean verificationRejection(IOException failure) {
        if (peerClosed(failure)) return true;
        if (!(failure instanceof SSLHandshakeException)) return false;
        String message = failure.getMessage();
        if (message == null) return false;
        return Set.of("Received fatal alert: certificate_unknown", "Received fatal alert: bad_certificate",
                "Received fatal alert: unknown_ca").contains(message)
                || java.util.regex.Pattern.compile("(?m)^error:[0-9a-fA-F]+:SSL routines:OPENSSL_internal:SSLV3_ALERT_CERTIFICATE_UNKNOWN \\(")
                        .matcher(message).find();
    }

    private static int readHttpHeaders(Socket socket) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] end = {'\r', '\n', '\r', '\n'};
        int matched = 0;
        while (bytes.size() < 8192) {
            int value = socket.getInputStream().read();
            if (value == -1) throw new EOFException("HTTP request ended before headers");
            bytes.write(value);
            matched = value == end[matched] ? matched + 1 : value == '\r' ? 1 : 0;
            if (matched == end.length) {
                assertTrue("Expected real HTTP GET", bytes.toString(StandardCharsets.US_ASCII).startsWith("GET / HTTP/1.1\r\n"));
                return bytes.size();
            }
        }
        throw new AssertionError("HTTP request exceeded owned peer header bound");
    }

    private static String caseName(String name) {
        assertTrue("Bounded case identifier required", name.matches("[a-z0-9_.-]{1,80}"));
        return name;
    }

    private static JSONObject readJson(Path path, int limit) throws Exception {
        try (InputStream input = Files.newInputStream(path)) {
            byte[] bytes = input.readNBytes(limit + 1);
            assertTrue("Fixture exceeds byte bound", bytes.length <= limit);
            return new JSONObject(utf8(bytes));
        }
    }

    private static String utf8(byte[] bytes) throws Exception {
        return StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
    }

    /** Unlike the older helper, every worker failure is retained and joined before return. */
    private static final class OwnedServer implements AutoCloseable {
        private final String name;
        private final ServerSocket listener;
        private final Thread worker;
        private final AtomicReference<Throwable> error = new AtomicReference<>();
        private volatile Socket accepted;

        OwnedServer(String name, LocalProbeTransportTest.Peer peer) throws IOException {
            this.name = name;
            listener = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"));
            try {
                listener.setSoTimeout(PEER_TIMEOUT_MS);
            } catch (IOException | RuntimeException | Error failure) {
                try { listener.close(); } catch (IOException cleanup) { failure.addSuppressed(cleanup); }
                throw failure;
            }
            worker = new Thread(() -> {
                try (Socket socket = listener.accept()) {
                    accepted = socket;
                    socket.setSoTimeout(PEER_TIMEOUT_MS);
                    peer.serve(socket);
                } catch (Throwable failure) {
                    error.set(failure);
                }
            }, "proto01-peer-" + name);
            try {
                worker.setDaemon(true); // Defensive only: successful cleanup must still join it.
                worker.start();
            } catch (RuntimeException | Error failure) {
                try { listener.close(); } catch (IOException cleanup) { failure.addSuppressed(cleanup); }
                throw failure;
            }
        }

        int port() { return listener.getLocalPort(); }

        @Override public void close() {
            Throwable cleanup = null;
            boolean interrupted = false;
            try {
                worker.join(PEER_TIMEOUT_MS + 1000L);
            } catch (InterruptedException failure) {
                interrupted = true;
                cleanup = failure;
            }
            boolean forced = worker.isAlive();
            if (forced) {
                cleanup = append(cleanup, new AssertionError(name + ": peer did not retire within bound"));
            }
            try { listener.close(); } catch (IOException failure) { cleanup = append(cleanup, failure); }
            if (forced) {
                Socket socket = accepted;
                if (socket != null) {
                    try { socket.close(); } catch (IOException failure) { cleanup = append(cleanup, failure); }
                }
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2);
                while (worker.isAlive() && System.nanoTime() < deadline) {
                    try { worker.join(50); }
                    catch (InterruptedException failure) {
                        interrupted = true;
                        cleanup = append(cleanup, failure);
                    }
                }
            }
            if (worker.isAlive()) cleanup = append(cleanup, new AssertionError(name + ": owned worker still alive"));
            cleanup = append(cleanup, error.get());
            if (interrupted) Thread.currentThread().interrupt();
            if (cleanup != null) throw new AssertionError(name + ": owned peer failed", cleanup);
        }

        private static Throwable append(Throwable first, Throwable next) {
            if (first == null) return next;
            if (next != null && next != first) first.addSuppressed(next);
            return first;
        }
    }
}
