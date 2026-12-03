package com.checknetwork.app.network;

import java.net.Inet6Address;
import java.net.InetAddress;
import java.util.concurrent.atomic.AtomicBoolean;

/** One rootless, numeric UDP probe. No thread other than JNI's worker owns its fd. */
public final class NativeTraceProbe {
    public enum Status {
        HOP, REACHED, UNREACHABLE, TIMEOUT, CANCELLED, INVALID, UNSUPPORTED, LOCAL_ERROR, REJECTED_LIMIT,
        // Append only: native/JNI ordinals are stable. Deadline expired before send.
        NOT_SENT
    }
    public enum Correlation { NONE, KERNEL_TUPLE, NONCE }

    public record Observation(Status status, String address, int scopeId, long rttNanos,
                              int errno, int origin, int type, int code,
                              Correlation correlation, int quotedBytes) {}

    private static final boolean AVAILABLE = loadLibrary();
    private NativeTraceProbe() {}

    private static boolean loadLibrary() {
        try {
            System.loadLibrary("checknetwork_trace");
            return true;
        } catch (UnsatisfiedLinkError | SecurityException unavailable) {
            return false;
        }
    }

    public static Observation probe(InetAddress address, int port, int ttl, int timeoutMs,
                                    AtomicBoolean cancelled) {
        if (address == null || cancelled == null || port < 1024 || port > 65535
                || ttl < 1 || ttl > 30 || timeoutMs < 1 || timeoutMs > 1000
                || address.isAnyLocalAddress() || address.isMulticastAddress()
                || address instanceof Inet6Address && (address.isLinkLocalAddress()
                    || address.isSiteLocalAddress() || ((Inet6Address) address).getScopeId() != 0)) {
            return empty(Status.INVALID);
        }
        if (cancelled.get()) return empty(Status.CANCELLED);
        if (!AVAILABLE) return empty(Status.UNSUPPORTED);
        try {
            Observation result = decode(nativeProbe(address.getAddress(), port, ttl, timeoutMs, cancelled));
            // A retired caller cannot turn a queued native response into success.
            return cancelled.get() ? empty(Status.CANCELLED) : result;
        } catch (UnsatisfiedLinkError unavailable) {
            return empty(Status.UNSUPPORTED);
        }
    }

    private static Observation empty(Status status) {
        return new Observation(status, "", 0, -1, 0, 0, 0, 0, Correlation.NONE, 0);
    }

    private static Observation decode(String[] fields) {
        if (fields == null || fields.length != 10) return empty(Status.LOCAL_ERROR);
        try {
            Status status = Status.values()[Integer.parseInt(fields[0])];
            String address = fields[1];
            if (address == null || address.length() > 45) return empty(Status.LOCAL_ERROR);
            int scope = Integer.parseInt(fields[2]);
            long rtt = Long.parseLong(fields[3]);
            int errno = Integer.parseInt(fields[4]);
            int origin = Integer.parseInt(fields[5]);
            int type = Integer.parseInt(fields[6]);
            int code = Integer.parseInt(fields[7]);
            Correlation correlation = Correlation.values()[Integer.parseInt(fields[8])];
            int quoted = Integer.parseInt(fields[9]);
            if (scope < 0 || rtt < -1 || errno < 0 || errno > 4095 || origin < 0 || origin > 255
                    || type < 0 || type > 255 || code < 0 || code > 255 || quoted < 0 || quoted > 16) {
                return empty(Status.LOCAL_ERROR);
            }
            return new Observation(status, address, scope, rtt, errno, origin, type, code, correlation, quoted);
        } catch (IllegalArgumentException | IndexOutOfBoundsException malformed) {
            return empty(Status.LOCAL_ERROR);
        }
    }

    // Only JDK types cross JNI; no reflective Observation/enum constructor lookup.
    private static native String[] nativeProbe(byte[] numericAddress, int port, int ttl,
                                               int timeoutMs, AtomicBoolean cancelled);
}
