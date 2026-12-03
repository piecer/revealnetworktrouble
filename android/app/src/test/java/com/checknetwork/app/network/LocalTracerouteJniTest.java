package com.checknetwork.app.network;

import static org.junit.Assert.*;
import static com.checknetwork.app.network.LocalTracerouteTest.*;
import com.checknetwork.app.core.*;
import java.net.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import javax.net.ssl.SSLSocketFactory;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** Full Java transport -> real host JNI -> kernel -> report parser. Loopback only. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public final class LocalTracerouteJniTest {
    private static DatagramSocket reserveHighPort(InetAddress address) throws Exception {
        for(int port=60000;port<=60100;port++) {
            DatagramSocket socket=new DatagramSocket(null);
            try {socket.bind(new InetSocketAddress(address,port));return socket;}
            catch(BindException occupied){socket.close();}
        }
        throw new AssertionError("No owned high-range loopback port available");
    }
    private static int closedHighPort(InetAddress address) throws Exception {
        try(DatagramSocket reserve=reserveHighPort(address)){return reserve.getLocalPort();}
    }
    private static LocalProbeTransport nativeTransport(InetAddress destination,int ownedPort,AtomicInteger calls,
                                                       AtomicReference<NativeTraceProbe.Observation> last) {
        // Explicit port-control seam only: no synthetic observations or native fallback.
        return new LocalProbeTransport(host->new InetAddress[]{destination},(SSLSocketFactory)SSLSocketFactory.getDefault(),60000,
            (address,allocatedPort,ttl,timeout,cancelled)->{
                assertSame(destination,address);assertTrue(allocatedPort>=33434&&allocatedPort<=63433);calls.incrementAndGet();
                NativeTraceProbe.Observation actual=NativeTraceProbe.probe(address,ownedPort,ttl,timeout,cancelled);
                last.set(actual);return actual;
            });
    }
    @Test public void fullTransportRealJniReachesOwnedClosedIpv4AndIpv6Ports() throws Exception {
        for(String ip:new String[]{"127.0.0.1","::1"}) {
            InetAddress address=InetAddress.getByName(ip);int port=closedHighPort(address);
            AtomicInteger sent=new AtomicInteger();AtomicReference<NativeTraceProbe.Observation> last=new AtomicReference<>();
            JSONObject r=result(nativeTransport(address,port,sent,last),ip,2,2000);
            assertEquals(last.get().toString(),NativeTraceProbe.Status.REACHED,last.get().status());
            assertEquals("healthy",r.getString("status"));assertEquals(2,sent.get());
            assertEquals(NativeTraceProbe.Correlation.NONCE,last.get().correlation());
            assertEquals(2,r.getJSONObject("details").getInt("attempts_reached"));
            for(int i=0;i<2;i++) {
                JSONObject attempt=r.getJSONObject("details").getJSONArray("attempts").getJSONObject(i);
                assertTrue(attempt.getString("message").contains("NONCE=1"));
                JSONObject topology=attempt.getJSONObject("topology");assertTrue(topology.getBoolean("reached"));
                assertEquals(2,topology.getJSONArray("nodes").length());assertEquals(1,topology.getJSONArray("links").length());
                JSONObject hop=topology.getJSONArray("nodes").getJSONObject(1);
                assertEquals(address,InetAddress.getByName(hop.getString("address")));assertEquals(1,hop.getInt("hop"));
                assertTrue(hop.getDouble("latency_ms")>=0);assertFalse(topology.getJSONArray("nodes").getJSONObject(0).has("latency_ms"));
            }
            System.out.println("REAL_TRANSPORT_JNI "+ip+" port="+port+" reached="+sent.get()+" correlation="+last.get().correlation());
        }
    }
    @Test public void realNativeCancellationAfterDatagramStopsBothFamiliesAndSuccessorRemainsUsable() throws Exception {
        for(String ip:new String[]{"127.0.0.1","::1"}) {
            InetAddress address=InetAddress.getByName(ip);
            AtomicInteger sent=new AtomicInteger();AtomicReference<NativeTraceProbe.Observation> last=new AtomicReference<>();
            try(DatagramSocket sink=reserveHighPort(address)) {
                LocalProbeTransport.Call call=nativeTransport(address,sink.getLocalPort(),sent,last).newCall(request(ip,10,30000));
                FutureTask<LocalProbeTransport.Response> task=new FutureTask<>(call::execute);Thread worker=new Thread(task,"local-trace-jni-cancel");worker.start();
                try {
                    sink.setSoTimeout(2000);DatagramPacket packet=new DatagramPacket(new byte[64],64);sink.receive(packet);assertEquals(16,packet.getLength());
                    long start=System.nanoTime();call.cancel();
                    try{task.get(750,TimeUnit.MILLISECONDS);fail("cancelled report published");}
                    catch(ExecutionException expected){assertEquals(TransportException.Kind.CANCELLED,((TransportException)expected.getCause()).kind());}
                    assertEquals(NativeTraceProbe.Status.CANCELLED,last.get().status());assertEquals(1,sent.get());
                    sink.setSoTimeout(100);
                    try{sink.receive(new DatagramPacket(new byte[64],64));fail("extra native send after cancellation");}catch(SocketTimeoutException expected){}
                    System.out.println("REAL_TRANSPORT_CANCEL "+ip+" sends="+sent.get()+" elapsed_ms="+(System.nanoTime()-start)/1_000_000);
                } finally {call.cancel();worker.join(2000);assertFalse(worker.isAlive());}
            }
            JSONObject successor=result(nativeTransport(address,closedHighPort(address),new AtomicInteger(),new AtomicReference<>()),ip,1,1000);
            assertEquals("healthy",successor.getString("status"));
        }
    }
    @Test public void realSentTimeoutStillPublishesUnknownHop() throws Exception {
        for(String ip:new String[]{"127.0.0.1","::1"}) {
            InetAddress address=InetAddress.getByName(ip);
            AtomicInteger calls=new AtomicInteger(); AtomicReference<NativeTraceProbe.Observation> last=new AtomicReference<>();
            try(DatagramSocket sink=reserveHighPort(address)) {
                LocalProbeTransport transport=transport(address,(destination,allocatedPort,ttl,timeout,cancelled)->{
                    calls.incrementAndGet();
                    if(ttl==2) {
                        // Synthetic unsent termination isolates the real silent
                        // probe from the target watchdog; this TTL sends nothing.
                        return new NativeTraceProbe.Observation(NativeTraceProbe.Status.NOT_SENT,"",0,-1,
                            0,0,0,0,NativeTraceProbe.Correlation.NONE,0);
                    }
                    assertEquals(1,ttl);
                    NativeTraceProbe.Observation actual=NativeTraceProbe.probe(destination,sink.getLocalPort(),ttl,40,cancelled);
                    last.set(actual);return actual;
                });
                JSONObject r=result(transport,ip,1,2000);
                assertEquals(NativeTraceProbe.Status.TIMEOUT,last.get().status()); assertEquals(2,calls.get());
                assertEquals("timeout",r.getString("error_code"));
                JSONObject details=r.getJSONObject("details"); assertFalse(details.has("topology"));
                assertEquals(1,details.getInt("attempts_timed_out")); assertEquals(0,details.getInt("attempts_unreached"));
                JSONObject topology=details.getJSONArray("attempts").getJSONObject(0).getJSONObject("topology");
                assertFalse(topology.getBoolean("reached"));
                assertEquals(2,topology.getJSONArray("nodes").length()); assertEquals(1,topology.getJSONArray("links").length());
                JSONObject hop=topology.getJSONArray("nodes").getJSONObject(1);
                assertEquals(1,hop.getInt("hop")); assertEquals("unknown",hop.getString("status"));
                assertFalse(hop.has("address")); assertFalse(hop.has("latency_ms"));
                assertEquals("unknown",topology.getJSONArray("links").getJSONObject(0).getString("status"));
                sink.setSoTimeout(1000); DatagramPacket packet=new DatagramPacket(new byte[32],32);
                sink.receive(packet); assertEquals(16,packet.getLength());
                sink.setSoTimeout(30);
                try{sink.receive(packet);fail("extra datagram after deadline");}catch(SocketTimeoutException expected){}
            }
        }
    }
}
