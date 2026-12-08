import com.checknetwork.app.network.NativeTraceProbe;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.net.InetAddress;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;

/** Synthetic policy controls, not evidence of native socket execution. */
public final class SuccessorAdmissionTest {
    private static int cases;
    static void check(boolean value, String description) {
        if (!value) throw new AssertionError(description);
    }

    static NativeTraceProbe.Observation empty(NativeTraceProbe.Status status) {
        return new NativeTraceProbe.Observation(status, "", 0, -1, 0, 0, 0, 0,
            NativeTraceProbe.Correlation.NONE, 0);
    }

    static void unsentThenSent(InetAddress address) throws Exception {
        int[] calls = {0}, reads = {0};
        var outcomes = List.of(empty(NativeTraceProbe.Status.NOT_SENT), empty(NativeTraceProbe.Status.TIMEOUT));
        var packets = Arrays.asList(null, null, new SuccessorAdmission.Packet(16, address), null);
        ByteArrayOutputStream logs = new ByteArrayOutputStream();
        try (PrintStream output = new PrintStream(logs)) {
            int attempts = SuccessorAdmission.run(address, 40000, (peer, port, ttl, timeout, stop) -> {
                check(peer.equals(address) && port == 40000 && ttl == 1 && timeout == 40 && !stop.get(),
                    "unchanged successor arguments");
                return outcomes.get(calls[0]++);
            }, () -> packets.get(reads[0]++), output);
            check(attempts == 2 && calls[0] == 2 && reads[0] == 4,
                "one zero-send admission followed by exactly one sent successor");
        }
        check(logs.toString().contains("NOT_SENT") && logs.toString().contains("TIMEOUT"),
            "record every attempted outcome, including admission on PASS");
        cases++;
    }

    record Arguments(InetAddress peer, int port, int ttl, int timeout, boolean cancelled,
                     AtomicBoolean flag) {}

    static final class Scenario {
        final InetAddress address;
        final Object[] outcomes, packets;
        final List<Arguments> arguments = new ArrayList<>();
        final ByteArrayOutputStream logs = new ByteArrayOutputStream();
        int calls, reads, attempts = -1;
        Throwable failure;

        Scenario(InetAddress address, Object[] outcomes, Object[] packets) {
            this.address = address; this.outcomes = outcomes; this.packets = packets;
        }

        void execute() {
            try (PrintStream output = new PrintStream(logs)) {
                attempts = SuccessorAdmission.run(address, 40000, (peer, port, ttl, timeout, stop) -> {
                    arguments.add(new Arguments(peer, port, ttl, timeout, stop.get(), stop));
                    stop.set(true); // A subsequent call must get its own false flag.
                    Object value = outcomes[calls++];
                    if (value instanceof Exception exception) throw exception;
                    if (value instanceof Error error) throw error;
                    return (NativeTraceProbe.Observation)value;
                }, () -> {
                    Object value = packets[reads++];
                    if (value instanceof Exception exception) throw exception;
                    if (value instanceof Error error) throw error;
                    return (SuccessorAdmission.Packet)value;
                }, output);
            } catch (Throwable actual) { failure = actual; }
            for (int i = 0; i < arguments.size(); i++) {
                Arguments seen = arguments.get(i);
                check(address.equals(seen.peer()) && seen.port() == 40000 && seen.ttl() == 1
                    && seen.timeout() == 40 && !seen.cancelled(), "unchanged per-call inputs: " + seen);
                for (int j = 0; j < i; j++) check(seen.flag() != arguments.get(j).flag(), "fresh cancellation flag");
            }
            cases++;
        }

        void rejected(Class<? extends Throwable> type, int expectedCalls, int expectedReads) {
            execute();
            check(failure != null && failure.getClass() == type && attempts == -1,
                "expected " + type.getName() + " but got " + failure + " attempts=" + attempts);
            check(calls == expectedCalls && reads == expectedReads,
                "no retry/drain after refusal: calls=" + calls + " reads=" + reads);
        }
    }

    static NativeTraceProbe.Observation malformed(int field) {
        return new NativeTraceProbe.Observation(NativeTraceProbe.Status.NOT_SENT,
            field == 0 ? "127.0.0.1" : field == 9 ? null : "", field == 1 ? 1 : 0,
            field == 2 ? 0 : -1, field == 3 ? 1 : 0, field == 4 ? 1 : 0,
            field == 5 ? 1 : 0, field == 6 ? 1 : 0,
            field == 7 ? NativeTraceProbe.Correlation.NONCE : field == 10 ? null : NativeTraceProbe.Correlation.NONE,
            field == 8 ? 1 : 0);
    }

    static void boundaryControls(InetAddress address) throws Exception {
        var unsent = empty(NativeTraceProbe.Status.NOT_SENT);
        var timeout = empty(NativeTraceProbe.Status.TIMEOUT);
        var packet = new SuccessorAdmission.Packet(16, address);
        for (int prefix = 0; prefix < 3; prefix++) {
            Object[] outcomes = new Object[prefix + 1]; Arrays.fill(outcomes, unsent); outcomes[prefix] = timeout;
            Object[] packets = new Object[prefix + 3]; packets[prefix + 1] = packet;
            Scenario test = new Scenario(address, outcomes, packets); test.execute();
            check(test.failure == null && test.attempts == prefix + 1 && test.calls == prefix + 1
                && test.reads == prefix + 3, "bounded success: " + test.failure);
            String logs = test.logs.toString();
            for (int attempt = 1; attempt <= prefix + 1; attempt++)
                check(logs.contains("attempt=" + attempt + " requested_ms=40 elapsed_ns="), "attempt diagnostics");
            check(logs.contains("TIMEOUT") && logs.contains("length=16"), "packet/result diagnostics");
        }
        new Scenario(address, new Object[] {unsent, unsent, unsent}, new Object[4])
            .rejected(SuccessorAdmission.Exhausted.class, 3, 4);
        for (var status : NativeTraceProbe.Status.values()) {
            if (status == NativeTraceProbe.Status.NOT_SENT || status == NativeTraceProbe.Status.TIMEOUT) continue;
            for (int prefix : new int[] {0, 1, 2}) {
                Object[] outcomes = new Object[prefix + 1]; Arrays.fill(outcomes, unsent); outcomes[prefix] = empty(status);
                new Scenario(address, outcomes, new Object[prefix + 1]).rejected(AssertionError.class, prefix + 1, prefix + 1);
            }
        }
        for (Object outcome : new Object[] {null, empty(null)})
            new Scenario(address, new Object[] {outcome}, new Object[] {null}).rejected(AssertionError.class, 1, 1);
        for (int field = 0; field < 11; field++)
            new Scenario(address, new Object[] {malformed(field)}, new Object[] {null}).rejected(AssertionError.class, 1, 1);
        new Scenario(address, new Object[0], new Object[] {packet}).rejected(AssertionError.class, 0, 1);
        new Scenario(address, new Object[] {unsent}, new Object[] {null, packet}).rejected(AssertionError.class, 1, 2);

        byte[] wrongBytes = address.getAddress(); wrongBytes[wrongBytes.length - 1] = 2;
        InetAddress wrongPeer = InetAddress.getByAddress(wrongBytes);
        for (Object invalid : new Object[] {null, new SuccessorAdmission.Packet(0, address),
                new SuccessorAdmission.Packet(15, address), new SuccessorAdmission.Packet(17, address),
                new SuccessorAdmission.Packet(32, address), new SuccessorAdmission.Packet(16, wrongPeer),
                new SuccessorAdmission.Packet(16, null)})
            new Scenario(address, new Object[] {timeout}, new Object[] {null, invalid}).rejected(AssertionError.class, 1, 2);
        new Scenario(address, new Object[] {timeout}, new Object[] {null, packet, packet})
            .rejected(AssertionError.class, 1, 3);
        // Same packet failures after permitted admissions must not reopen admission.
        new Scenario(address, new Object[] {unsent, timeout}, new Object[] {null, null, null})
            .rejected(AssertionError.class, 2, 3);

        for (Throwable sentinel : new Throwable[] {new IOException("probe/receiver sentinel"), new AssertionError("sentinel")}) {
            for (int prefix : new int[] {0, 1, 2}) {
                Object[] outcomes = new Object[prefix + 1]; Arrays.fill(outcomes, unsent); outcomes[prefix] = sentinel;
                Scenario probe = new Scenario(address, outcomes, new Object[prefix + 1]);
                probe.rejected(sentinel.getClass(), prefix + 1, prefix + 1);
                check(probe.failure == sentinel, "preserve probe exception identity");
            }
            for (Object[] receivers : new Object[][] {{sentinel}, {null, sentinel}, {null, packet, sentinel}}) {
                Scenario receive = new Scenario(address, new Object[] {timeout}, receivers);
                receive.rejected(sentinel.getClass(), receivers.length == 1 ? 0 : 1, receivers.length);
                check(receive.failure == sentinel, "preserve receiver exception identity");
            }
            Scenario unsentReceive = new Scenario(address, new Object[] {unsent}, new Object[] {null, sentinel});
            unsentReceive.rejected(sentinel.getClass(), 1, 2);
            check(unsentReceive.failure == sentinel, "NOT_SENT receiver failure stops admission");
        }
    }

    public static void main(String[] args) throws Exception {
        for (int size : new int[] {4, 16}) {
            byte[] bytes = new byte[size]; if (size == 4) bytes[0] = 127; bytes[size - 1] = 1;
            unsentThenSent(InetAddress.getByAddress(bytes));
            boundaryControls(InetAddress.getByAddress(bytes));
        }
        System.out.println("Synthetic successor admission policy controls PASS cases=" + cases);
    }
}
