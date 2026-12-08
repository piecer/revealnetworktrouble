import com.checknetwork.app.network.NativeTraceProbe;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.Arrays;

/** Synthetic setup timing, but real production core/JNI, sockets and packets. */
public final class TraceSuccessorControl {
    private static native void reset(int delayedCalls);
    private static native int[] counts();

    private static void check(boolean value, String message) {
        if (!value) throw new AssertionError(message);
    }

    public static void main(String[] args) throws Exception {
        check(args.length == 1 && (args[0].equals("recovery") || args[0].equals("exhaustion")), "control mode");
        System.loadLibrary("checknetwork_trace");
        for (int size : new int[] {4, 16}) {
            byte[] bytes = new byte[size]; if (size == 4) bytes[0] = 127; bytes[size - 1] = 1;
            InetAddress address = InetAddress.getByAddress(bytes);
            int[] delays = args[0].equals("recovery") ? new int[] {0, 1, 2} : new int[] {3};
            for (int delayed : delays) {
                try (DatagramSocket sink = new DatagramSocket(new InetSocketAddress(address, 0))) {
                    reset(delayed);
                    int attempts = -1;
                    boolean exhausted = false;
                    try {
                        attempts = SuccessorAdmission.run(address, sink.getLocalPort(), NativeTraceProbe::probe,
                            SuccessorAdmission.receiver(sink), System.out);
                    } catch (SuccessorAdmission.Exhausted failure) {
                        if (delayed != 3) throw failure;
                        exhausted = true;
                    }
                    int[] seen = counts();
                    check(seen != null && seen.length == 6, "native counter shape");
                    String details = "family_bytes=" + size + " forced=" + delayed + " counts=" + Arrays.toString(seen);
                    check(seen[1] == delayed && seen[0] == seen[4] && seen[4] == seen[5],
                        "delays fired and every original native socket closed: " + details);
                    if (delayed == 3) {
                        check(exhausted && attempts == -1 && Arrays.equals(seen, new int[] {3, 3, 3, 0, 3, 3}),
                            "exact exhaustion, zero send, no fourth call: " + details);
                    } else {
                        // Legitimate extra unforced NOT_SENT still consumes the original cap.
                        check(!exhausted && attempts >= delayed + 1 && attempts <= 3
                            && seen[0] == attempts && seen[2] == attempts - 1 && seen[3] == 1,
                            "one real send after bounded zero-send admissions: " + details);
                    }
                    SuccessorAdmission.requireEmpty(SuccessorAdmission.receiver(sink), System.out, "native control terminal");
                    System.out.println("Native successor control PASS " + details);
                }
            }
        }
    }
}
