import com.checknetwork.app.network.NativeTraceProbe;
import java.io.PrintStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;

/** Test-only admission for a sent successor; NOT_SENT never counts as success. */
final class SuccessorAdmission {
    private static final int MAX_CALLS = 3;
    private static final int TIMEOUT_MS = 40;

    record Packet(int length, InetAddress peer) {}
    @FunctionalInterface interface Probe {
        NativeTraceProbe.Observation call(InetAddress peer, int port, int ttl, int timeout,
                                          AtomicBoolean cancelled) throws Exception;
    }
    @FunctionalInterface interface Receiver { Packet receive() throws Exception; }
    static final class Exhausted extends AssertionError {
        Exhausted() { super("successor admission exhausted after three NOT_SENT calls"); }
    }

    private SuccessorAdmission() {}

    static Receiver receiver(DatagramSocket sink) {
        return () -> {
            sink.setSoTimeout(30);
            // Larger than the expected payload: do not truncate oversize into 16.
            DatagramPacket packet = new DatagramPacket(new byte[32], 32);
            try { sink.receive(packet); }
            catch (SocketTimeoutException empty) { return null; }
            return new Packet(packet.getLength(), packet.getAddress());
        };
    }

    private static void check(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }

    private static Packet receive(Receiver receiver, PrintStream output, String phase) throws Exception {
        try {
            Packet packet = receiver.receive();
            output.println("successor receiver " + phase + " " + (packet == null ? "empty" : packet));
            return packet;
        } catch (Exception | Error failure) {
            output.println("successor receiver " + phase + " error=" + failure.getClass().getName());
            throw failure;
        }
    }

    static void requireEmpty(Receiver receiver, PrintStream output, String phase) throws Exception {
        check(receive(receiver, output, phase) == null, "unexpected packet at " + phase);
    }

    private static void requireEmptyFacts(NativeTraceProbe.Observation result) {
        check("".equals(result.address()) && result.scopeId() == 0 && result.rttNanos() == -1
            && result.errno() == 0 && result.origin() == 0 && result.type() == 0 && result.code() == 0
            && result.correlation() == NativeTraceProbe.Correlation.NONE && result.quotedBytes() == 0,
            "unexpected successor packet facts: " + result);
    }

    static int run(InetAddress peer, int port, Probe probe, Receiver receiver, PrintStream output)
            throws Exception {
        // The cancelled worker must have joined before entering this helper.
        // Reject residual packets; never drain and disregard them.
        requireEmpty(receiver, output, "before admission");
        for (int attempt = 1; attempt <= MAX_CALLS; attempt++) {
            long started = System.nanoTime();
            NativeTraceProbe.Observation result;
            try { result = probe.call(peer, port, 1, TIMEOUT_MS, new AtomicBoolean()); }
            catch (Exception | Error failure) {
                output.println("successor attempt=" + attempt + " requested_ms=" + TIMEOUT_MS
                    + " elapsed_ns=" + (System.nanoTime() - started) + " error=" + failure.getClass().getName());
                throw failure;
            }
            output.println("successor attempt=" + attempt + " requested_ms=" + TIMEOUT_MS
                + " elapsed_ns=" + (System.nanoTime() - started) + " " + result);
            check(result != null && (result.status() == NativeTraceProbe.Status.NOT_SENT
                || result.status() == NativeTraceProbe.Status.TIMEOUT), "unexpected successor outcome: " + result);
            requireEmptyFacts(result);
            if (result.status() == NativeTraceProbe.Status.NOT_SENT) {
                requireEmpty(receiver, output, "NOT_SENT attempt=" + attempt);
                if (attempt == MAX_CALLS) throw new Exhausted();
                continue;
            }
            Packet packet = receive(receiver, output, "TIMEOUT attempt=" + attempt);
            check(packet != null && packet.length() == 16 && peer.equals(packet.peer()),
                "missing or invalid successor packet: " + packet);
            requireEmpty(receiver, output, "after successor");
            return attempt;
        }
        throw new AssertionError("unreachable successor admission state");
    }
}
