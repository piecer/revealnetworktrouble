package com.checknetwork.app.network;

import static org.junit.Assert.*;
import static com.checknetwork.app.network.LocalTracerouteTest.*;
import com.checknetwork.app.core.*;
import java.net.InetAddress;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import javax.net.ssl.SSLSocketFactory;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalTracerouteLifecycleTest {
    @Test public void lateCancellationPreventsNextSendAndPublication() throws Exception {
        CountDownLatch entered=new CountDownLatch(1),release=new CountDownLatch(1);
        AtomicInteger sent=new AtomicInteger();AtomicReference<AtomicBoolean> flag=new AtomicReference<>();
        LocalProbeTransport.Call call=transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            sent.incrementAndGet();flag.set(cancelled);entered.countDown();
            try{assertTrue(release.await(2,TimeUnit.SECONDS));}catch(InterruptedException e){throw new AssertionError(e);}
            return observation(NativeTraceProbe.Status.HOP,"192.0.2.1",NativeTraceProbe.Correlation.NONCE);
        }).newCall(request("localhost",10,30000));
        FutureTask<LocalProbeTransport.Response> task=new FutureTask<>(call::execute);Thread worker=new Thread(task);worker.start();
        try {
            assertTrue(entered.await(2,TimeUnit.SECONDS));call.cancel();assertTrue(flag.get().get());release.countDown();
            try{task.get(1,TimeUnit.SECONDS);fail("cancelled report published");}
            catch(ExecutionException expected){assertEquals(TransportException.Kind.CANCELLED,((TransportException)expected.getCause()).kind());}
            assertEquals(1,sent.get());
        } finally {call.cancel();release.countDown();worker.join(2000);assertFalse(worker.isAlive());}
    }
    @Test public void originalWholeCallDeadlineStopsLaterResolutionsAndUnsentAttempts() throws Exception {
        AtomicInteger resolved=new AtomicInteger(),sent=new AtomicInteger();
        LocalProbeTransport engine=new LocalProbeTransport(host->{resolved.incrementAndGet();return new InetAddress[]{InetAddress.getByName("127.0.0.1")};},
            (SSLSocketFactory)SSLSocketFactory.getDefault(),100,(address,port,ttl,timeout,cancelled)->{
                assertTrue(timeout<=50);sent.incrementAndGet();sleep(140);
                return observation(NativeTraceProbe.Status.HOP,"192.0.2.1",NativeTraceProbe.Correlation.KERNEL_TUPLE);
            });
        ReportRequest request=ReportRequest.builder().timeoutMs(1000)
            .addTarget(TargetInput.builder(CheckKind.TRACEROUTE,"localhost").attempts(2).build())
            .addTarget(TargetInput.of(CheckKind.DNS,"localhost")).build();
        LocalProbeTransport.Response response=engine.newCall(request).execute();ReportParser.parse(response.rawJson());
        JSONArray results=new JSONObject(response.rawJson()).getJSONArray("results");
        assertEquals(1,resolved.get());assertEquals(1,sent.get());
        JSONObject trace=results.getJSONObject(0);assertEquals("timeout",trace.getString("error_code"));
        JSONObject d=trace.getJSONObject("details");assertEquals(2,d.getInt("attempts_timed_out"));
        assertEquals(2,d.getJSONArray("attempts").getJSONObject(0).getJSONObject("topology").getJSONArray("nodes").length());
        assertFalse(d.getJSONArray("attempts").getJSONObject(1).has("topology"));
        assertEquals("timeout",results.getJSONObject(1).getString("error_code"));
    }
    @Test public void attemptBudgetsDivideRemainingTimeAndNeverResetWithinAnAttempt() throws Exception {
        AtomicInteger attempt=new AtomicInteger();java.util.List<Integer> waits=new java.util.ArrayList<>();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            if(ttl==1)attempt.incrementAndGet();waits.add(timeout);
            if(attempt.get()==1){sleep(ttl==1?50:timeout+3);return observation(ttl==1?NativeTraceProbe.Status.HOP:NativeTraceProbe.Status.TIMEOUT,
                ttl==1?"192.0.2.1":"",ttl==1?NativeTraceProbe.Correlation.KERNEL_TUPLE:NativeTraceProbe.Correlation.NONE);}
            return observation(NativeTraceProbe.Status.REACHED,address.getHostAddress(),NativeTraceProbe.Correlation.NONCE);
        }),"localhost",2,200);
        assertEquals("degraded",r.getString("status"));assertEquals(3,waits.size());
        assertTrue(waits.get(0)<=100);assertTrue(waits.get(1)<waits.get(0));assertTrue(waits.get(2)<=150);
        JSONObject d=r.getJSONObject("details");assertEquals(1,d.getInt("attempts_timed_out"));assertEquals(1,d.getInt("attempts_reached"));
        assertEquals("attempt-2-ttl-0",d.getJSONObject("topology").getJSONArray("nodes").getJSONObject(0).getString("id"));
    }
    @Test public void mixedExecutionFailuresUseExistingAggregateCode() throws Exception {
        AtomicInteger attempt=new AtomicInteger();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            if(attempt.incrementAndGet()==1)return observation(NativeTraceProbe.Status.LOCAL_ERROR,"",NativeTraceProbe.Correlation.NONE);
            sleep(140);return observation(NativeTraceProbe.Status.TIMEOUT,"",NativeTraceProbe.Correlation.NONE);
        }),"localhost",2,100);
        assertEquals("traceroute_execution_incomplete",r.getString("error_code"));
        assertEquals(2,r.getJSONObject("details").getInt("attempts_execution_failed"));
        assertEquals(1,r.getJSONObject("details").getInt("attempts_timed_out"));
    }
    @Test public void defaultFiveAttemptsShareOneResolvedNumericSnapshot() throws Exception {
        AtomicInteger resolved=new AtomicInteger(),sent=new AtomicInteger();InetAddress selected=InetAddress.getByName("127.0.0.1");
        java.util.Set<Integer> ports=new java.util.HashSet<>();
        LocalProbeTransport engine=new LocalProbeTransport(host->{resolved.incrementAndGet();return new InetAddress[]{selected,InetAddress.getByName("::1")};},
            (SSLSocketFactory)SSLSocketFactory.getDefault(),60000,(address,port,ttl,timeout,cancelled)->{
                assertSame(selected,address);assertTrue(ports.add(port));assertTrue(port>=33434&&port<=63433);sent.incrementAndGet();
                return observation(NativeTraceProbe.Status.REACHED,address.getHostAddress(),NativeTraceProbe.Correlation.NONCE);
            });
        LocalProbeTransport.Response response=engine.newCall(ReportRequest.topologyBuilder().timeoutMs(1000)
            .addTarget(TargetInput.of(CheckKind.TRACEROUTE,"localhost")).build()).execute();
        assertEquals(Report.Status.HEALTHY,ReportParser.parse(response.rawJson()).status());assertEquals(1,resolved.get());assertEquals(5,sent.get());
    }
    @Test public void unsupportedCapabilityMakesNoDestinationHealthClaim() throws Exception {
        AtomicInteger calls=new AtomicInteger();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            calls.incrementAndGet();return observation(NativeTraceProbe.Status.UNSUPPORTED,"",NativeTraceProbe.Correlation.NONE);
        }),"localhost",5,1000);
        assertEquals(1,calls.get());assertEquals("traceroute_unavailable",r.getString("error_code"));assertFalse(r.has("details"));
        assertTrue(r.optString("message").contains("reachability was not tested"));
    }
}
