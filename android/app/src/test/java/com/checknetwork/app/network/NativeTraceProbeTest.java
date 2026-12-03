package com.checknetwork.app.network;

import static org.junit.Assert.*;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** Real JNI loopback, not a fake native transport. Shares the SDK-35 sandbox. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public final class NativeTraceProbeTest {
    @Test public void tenFieldDecodeKeepsExistingOrdinalsAndAppendsUnsentDeadline() throws Exception {
        var decode=NativeTraceProbe.class.getDeclaredMethod("decode",String[].class);
        decode.setAccessible(true);
        String[] names={"HOP","REACHED","UNREACHABLE","TIMEOUT","CANCELLED","INVALID",
            "UNSUPPORTED","LOCAL_ERROR","REJECTED_LIMIT","NOT_SENT"};
        for(int ordinal=0;ordinal<names.length;ordinal++) {
            String[] fields={Integer.toString(ordinal),"","0","-1","0","0","0","0","0","0"};
            var result=(NativeTraceProbe.Observation)decode.invoke(null,(Object)fields);
            assertEquals(names[ordinal],result.status().name());
            assertEquals(ordinal,result.status().ordinal());
            assertEquals("",result.address()); assertEquals(-1,result.rttNanos());
            assertEquals(0,result.scopeId()); assertEquals(0,result.errno());
            assertEquals(0,result.origin()); assertEquals(0,result.type()); assertEquals(0,result.code());
            assertEquals(NativeTraceProbe.Correlation.NONE,result.correlation()); assertEquals(0,result.quotedBytes());
        }
        for(String[] invalid:new String[][]{null,new String[9],new String[11],
            {"10","","0","-1","0","0","0","0","0","0"}}) {
            var result=(NativeTraceProbe.Observation)decode.invoke(null,(Object)invalid);
            assertEquals(NativeTraceProbe.Status.LOCAL_ERROR,result.status());
        }
    }
    private static InetAddress loopback(boolean ipv6) throws Exception {
        byte[] bytes = new byte[ipv6 ? 16 : 4];
        if (!ipv6) bytes[0] = 127;
        bytes[bytes.length - 1] = 1;
        return InetAddress.getByAddress(bytes);
    }

    @Test public void realIpv4AndIpv6ClosedPortsReturnNonceCorrelatedArrival() throws Exception {
        for (boolean ipv6 : new boolean[] {false, true}) {
            InetAddress address = loopback(ipv6);
            int port;
            try (DatagramSocket reserve = new DatagramSocket(new InetSocketAddress(address, 0))) {
                port = reserve.getLocalPort();
            }
            NativeTraceProbe.Observation result = NativeTraceProbe.probe(address, port, 1, 250, new AtomicBoolean());
            assertEquals(result.toString(), NativeTraceProbe.Status.REACHED, result.status());
            assertEquals(NativeTraceProbe.Correlation.NONCE, result.correlation());
            assertEquals(address, InetAddress.getByName(result.address()));
            assertEquals(16, result.quotedBytes());
            assertTrue(result.rttNanos() >= 0);
            assertEquals(ipv6 ? 3 : 2, result.origin());
            assertEquals(ipv6 ? 1 : 3, result.type());
            assertEquals(ipv6 ? 4 : 3, result.code());
        }
    }

    @Test public void realSilentSinkTimesOutWithoutInventingAddressOrRtt() throws Exception {
        try (DatagramSocket sink = new DatagramSocket(new InetSocketAddress(loopback(false), 0))) {
            NativeTraceProbe.Observation result = NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), 1, 100, new AtomicBoolean());
            assertEquals(NativeTraceProbe.Status.TIMEOUT, result.status());
            assertEquals("", result.address());
            assertEquals(-1, result.rttNanos());
            assertEquals(NativeTraceProbe.Correlation.NONE, result.correlation());
            sink.setSoTimeout(1000);
            DatagramPacket packet = new DatagramPacket(new byte[32], 32);
            sink.receive(packet);
            assertEquals(16, packet.getLength());
        }
    }

    @Test public void cancellationAfterActualSendRetiresNativeWorkerAndDoesNotPoisonSuccessor() throws Exception {
        try (DatagramSocket sink = new DatagramSocket(new InetSocketAddress(loopback(false), 0))) {
            AtomicBoolean cancelled = new AtomicBoolean();
            FutureTask<NativeTraceProbe.Observation> task = new FutureTask<>(() -> NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), 1, 1000, cancelled));
            Thread worker = new Thread(task, "native-trace-cancel-test");
            worker.start();
            try {
                sink.setSoTimeout(1500);
                sink.receive(new DatagramPacket(new byte[32], 32));
                cancelled.set(true);
                assertEquals(NativeTraceProbe.Status.CANCELLED, task.get(750, TimeUnit.MILLISECONDS).status());
            } finally {
                cancelled.set(true);
                worker.join(1500);
                assertFalse(worker.isAlive());
            }
            assertEquals(NativeTraceProbe.Status.TIMEOUT,
                NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), 1, 30, new AtomicBoolean()).status());
        }
    }

    @Test public void precancelAndInvalidAdmissionSendNothing() throws Exception {
        try (DatagramSocket sink = new DatagramSocket(new InetSocketAddress(loopback(false), 0))) {
            AtomicBoolean cancel = new AtomicBoolean(true);
            assertEquals(NativeTraceProbe.Status.CANCELLED, NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), 1, 250, cancel).status());
            for (int ttl : new int[] {0, 31}) assertEquals(NativeTraceProbe.Status.INVALID,
                NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), ttl, 250, new AtomicBoolean()).status());
            for (int timeout : new int[] {0, 1001}) assertEquals(NativeTraceProbe.Status.INVALID,
                NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), 1, timeout, new AtomicBoolean()).status());
            assertEquals(NativeTraceProbe.Status.INVALID, NativeTraceProbe.probe(null, sink.getLocalPort(), 1, 100, new AtomicBoolean()).status());
            assertEquals(NativeTraceProbe.Status.INVALID, NativeTraceProbe.probe(loopback(false), sink.getLocalPort(), 1, 100, null).status());
            byte[] scoped = new byte[16]; scoped[0] = (byte) 0xfe; scoped[1] = (byte) 0x80; scoped[15] = 1;
            Inet6Address address = Inet6Address.getByAddress(null, scoped, 1);
            assertEquals(NativeTraceProbe.Status.INVALID, NativeTraceProbe.probe(address, sink.getLocalPort(), 1, 100, new AtomicBoolean()).status());
            sink.setSoTimeout(50);
            try { sink.receive(new DatagramPacket(new byte[32], 32)); fail("Admission sent a datagram"); }
            catch (SocketTimeoutException expected) { /* no send */ }
        }
    }
}
