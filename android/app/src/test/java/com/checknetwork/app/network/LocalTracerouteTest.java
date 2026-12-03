package com.checknetwork.app.network;

import static org.junit.Assert.*;
import com.checknetwork.app.core.*;
import java.net.InetAddress;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.SSLSocketFactory;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Synthetic observations test orchestration; JNI acceptance lives separately. */
@RunWith(RobolectricTestRunner.class)
public final class LocalTracerouteTest {
    static ReportRequest request(String host,int attempts,int timeout) {
        return ReportRequest.topologyBuilder().timeoutMs(timeout)
            .addTarget(TargetInput.builder(CheckKind.TRACEROUTE,host).attempts(attempts).build()).build();
    }
    static JSONObject result(LocalProbeTransport transport,String host,int attempts,int timeout) throws Exception {
        LocalProbeTransport.Response response=transport.newCall(request(host,attempts,timeout)).execute();
        assertEquals(response.report().id(),ReportParser.parse(response.rawJson()).id());
        JSONObject report=new JSONObject(response.rawJson());
        assertFalse(report.has("compact_topology"));
        return report.getJSONArray("results").getJSONObject(0);
    }
    static NativeTraceProbe.Observation observation(NativeTraceProbe.Status status,String address,NativeTraceProbe.Correlation correlation) {
        return new NativeTraceProbe.Observation(status,address,0,status==NativeTraceProbe.Status.TIMEOUT?-1:2_500_000,0,2,
            status==NativeTraceProbe.Status.HOP?11:3,status==NativeTraceProbe.Status.HOP?0:3,correlation,
            correlation==NativeTraceProbe.Correlation.NONCE?16:0);
    }
    static LocalProbeTransport transport(InetAddress destination,LocalTraceroute.Probe probe) {
        return new LocalProbeTransport(host->new InetAddress[]{destination},(SSLSocketFactory)SSLSocketFactory.getDefault(),60000,probe);
    }
    @Test public void reachedIpv4AndIpv6AreFullParserValidRoutes() throws Exception {
        for(String ip:new String[]{"127.0.0.1","::1"}) {
            InetAddress destination=InetAddress.getByName(ip);
            AtomicInteger sent=new AtomicInteger();
            JSONObject r=result(transport(destination,(address,port,ttl,timeout,cancelled)->{
                assertSame(destination,address);assertEquals(1,ttl);assertTrue(port>=33434&&port<=63433);
                assertTrue(timeout>0&&timeout<=250);assertFalse(cancelled.get());sent.incrementAndGet();
                return observation(NativeTraceProbe.Status.REACHED,address.getHostAddress(),NativeTraceProbe.Correlation.NONCE);
            }),ip,2,1000);
            assertEquals("healthy",r.getString("status"));assertFalse(r.has("error_code"));assertEquals(2,sent.get());
            JSONObject details=r.getJSONObject("details");assertEquals(2,details.getInt("attempts_reached"));
            assertEquals(0,details.getInt("attempts_execution_failed"));
            for(int i=0;i<2;i++) {
                JSONObject attempt=details.getJSONArray("attempts").getJSONObject(i);
                assertEquals(i+1,attempt.getInt("attempt"));
                JSONObject topology=attempt.getJSONObject("topology");assertTrue(topology.getBoolean("reached"));
                assertEquals(2,topology.getJSONArray("nodes").length());assertEquals(1,topology.getJSONArray("links").length());
                JSONObject origin=topology.getJSONArray("nodes").getJSONObject(0);
                assertEquals(0,origin.getInt("hop"));assertEquals("local",origin.getString("address"));assertFalse(origin.has("latency_ms"));
                JSONObject node=topology.getJSONArray("nodes").getJSONObject(1);
                assertEquals(destination.getHostAddress(),node.getString("address"));assertEquals(2.5,node.getDouble("latency_ms"),0.0001);
            }
        }
    }

    @Test public void reachedWithGapsPreservesResponsiveTailAndRepeatedAddressIdentities() throws Exception {
        java.util.Set<Integer> ports=new java.util.HashSet<>();
        AtomicInteger sent=new AtomicInteger();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            assertTrue(ports.add(port));sent.incrementAndGet();
            return switch(ttl) {
                case 1,3 -> observation(NativeTraceProbe.Status.HOP,"192.0.2.1",NativeTraceProbe.Correlation.KERNEL_TUPLE);
                case 2 -> observation(NativeTraceProbe.Status.TIMEOUT,"",NativeTraceProbe.Correlation.NONE);
                default -> observation(NativeTraceProbe.Status.REACHED,address.getHostAddress(),NativeTraceProbe.Correlation.NONCE);
            };
        }),"localhost",1,1000);
        assertEquals("degraded",r.getString("status"));assertFalse(r.has("error_code"));assertEquals(4,sent.get());
        JSONObject topology=r.getJSONObject("details").getJSONArray("attempts").getJSONObject(0).getJSONObject("topology");
        org.json.JSONArray nodes=topology.getJSONArray("nodes");assertEquals(5,nodes.length());
        JSONObject gap=nodes.getJSONObject(2);assertEquals("unknown",gap.getString("status"));
        assertFalse(gap.has("address"));assertFalse(gap.has("latency_ms"));
        assertNotEquals(nodes.getJSONObject(1).getString("id"),nodes.getJSONObject(3).getString("id"));
        assertEquals(4,nodes.getJSONObject(4).getInt("hop"));assertTrue(topology.getBoolean("reached"));
    }

    @Test public void allUnknownCompletedRoutesHaveThirtySentHopsNotInventedDestination() throws Exception {
        for(int count:new int[]{1,10}) {
            AtomicInteger sent=new AtomicInteger();
            JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
                assertEquals(sent.getAndIncrement()%30+1,ttl);
                return observation(NativeTraceProbe.Status.TIMEOUT,"",NativeTraceProbe.Correlation.NONE);
            }),"localhost",count,30000);
            assertEquals(count*30,sent.get());assertEquals("destination_unreached",r.getString("error_code"));
            JSONObject d=r.getJSONObject("details");assertEquals(count,d.getInt("attempts_unreached"));
            assertEquals(0,d.getInt("attempts_execution_failed"));assertEquals(0,d.getInt("attempts_timed_out"));
            for(int i=0;i<count;i++) {
                JSONObject topology=d.getJSONArray("attempts").getJSONObject(i).getJSONObject("topology");
                assertFalse(topology.getBoolean("reached"));assertEquals(31,topology.getJSONArray("nodes").length());
                assertEquals(30,topology.getJSONArray("links").length());
                for(int ttl=1;ttl<=30;ttl++) {
                    JSONObject node=topology.getJSONArray("nodes").getJSONObject(ttl);
                    assertEquals("unknown",node.getString("status"));assertFalse(node.has("address"));assertFalse(node.has("latency_ms"));
                }
            }
        }
    }

    static void sleep(long ms) {try {Thread.sleep(ms);}catch(InterruptedException e){Thread.currentThread().interrupt();throw new AssertionError(e);}}
    @Test public void firstTtlNotSentIsIncompleteTimeoutWithoutTopology() throws Exception {
        unsentDeadline(false);
    }
    @Test public void observedPrefixThenNotSentKeepsOnlyPriorNodesAndLinks() throws Exception {
        unsentDeadline(true);
    }
    private static void unsentDeadline(boolean prefix) throws Exception {
        for(String ip:new String[]{"127.0.0.1","::1"}) {
            AtomicInteger calls=new AtomicInteger();
            LocalProbeTransport transport=transport(InetAddress.getByName(ip),(address,port,ttl,timeout,cancelled)->{
                calls.incrementAndGet();
                if(prefix&&ttl==1)return observation(NativeTraceProbe.Status.HOP,"192.0.2.1",NativeTraceProbe.Correlation.NONCE);
                assertEquals(prefix?2:1,ttl);
                // Native's per-probe deadline can expire before the attempt's
                // deadline. No sleep or fabricated ICMP/address/RTT facts.
                return new NativeTraceProbe.Observation(NativeTraceProbe.Status.NOT_SENT,"",0,-1,
                    0,0,0,0,NativeTraceProbe.Correlation.NONE,0);
            });
            LocalProbeTransport.Response response=transport.newCall(request(ip,2,2000)).execute();
            Report parsed=ReportParser.parse(response.rawJson());
            assertEquals(1,parsed.results().size());
            assertEquals(Report.Status.UNREACHABLE,parsed.results().get(0).status());
            assertEquals("timeout",parsed.results().get(0).errorCode());
            JSONObject raw=new JSONObject(response.rawJson()).getJSONArray("results").getJSONObject(0);
            assertEquals("timeout",raw.getString("error_code"));
            assertEquals(prefix?4:2,calls.get());
            // Verify both serialized bytes and the actual parser's retained details.
            for(JSONObject d:new JSONObject[]{raw.getJSONObject("details"),new JSONObject(parsed.results().get(0).details())}) {
                assertEquals(2,d.getInt("attempts_total")); assertEquals(0,d.getInt("attempts_reached"));
                assertEquals(2,d.getInt("attempts_failed")); assertEquals(0,d.getInt("attempts_unreached"));
                assertEquals(2,d.getInt("attempts_execution_failed")); assertEquals(2,d.getInt("attempts_timed_out"));
                assertEquals(0,d.getInt("attempts_cancelled")); assertFalse(d.has("topology"));
                assertEquals(2,d.getJSONArray("attempts").length());
                for(int i=0;i<2;i++) {
                    JSONObject attempt=d.getJSONArray("attempts").getJSONObject(i);
                    assertEquals(i+1,attempt.getInt("attempt")); assertEquals("unreachable",attempt.getString("status"));
                    assertEquals("timeout",attempt.getString("error_code"));
                    assertTrue(attempt.getString("message").contains("Diagnostic-only incomplete attempt: timeout."));
                    assertTrue(attempt.getString("message").contains("ttl="+(prefix?2:1)+":NOT_SENT,o=0,t=0,c=0,e=0,s=0,q=0,NONE;"));
                    if(!prefix) {assertFalse(attempt.has("topology"));continue;}
                    JSONObject topology=attempt.getJSONObject("topology"); assertFalse(topology.getBoolean("reached"));
                    assertEquals(2,topology.getJSONArray("nodes").length()); assertEquals(1,topology.getJSONArray("links").length());
                    JSONObject origin=topology.getJSONArray("nodes").getJSONObject(0),hop=topology.getJSONArray("nodes").getJSONObject(1);
                    assertEquals(0,origin.getInt("hop")); assertEquals("local",origin.getString("address"));
                    assertEquals(1,hop.getInt("hop")); assertEquals("192.0.2.1",hop.getString("address"));
                    assertEquals("healthy",hop.getString("status")); assertEquals(2.5,hop.getDouble("latency_ms"),0.0001);
                    JSONObject link=topology.getJSONArray("links").getJSONObject(0);
                    assertEquals(origin.getString("id"),link.getString("from")); assertEquals(hop.getString("id"),link.getString("to"));
                    assertEquals("healthy",link.getString("status"));
                }
            }
        }
    }
    @Test public void partialTimeoutRetainsOnlySentFactsAndIsNotRepresentative() throws Exception {
        AtomicInteger sent=new AtomicInteger();java.util.List<Integer> waits=new java.util.ArrayList<>();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            sent.incrementAndGet();waits.add(timeout);
            if(ttl==1)return observation(NativeTraceProbe.Status.HOP,"192.0.2.1",NativeTraceProbe.Correlation.NONCE);
            if(ttl==2){sleep(140);return observation(NativeTraceProbe.Status.TIMEOUT,"",NativeTraceProbe.Correlation.NONE);}
            return observation(NativeTraceProbe.Status.REACHED,address.getHostAddress(),NativeTraceProbe.Correlation.NONCE);
        }),"localhost",1,100);
        assertEquals("timeout",r.getString("error_code"));assertTrue("partial facts discarded",r.has("details"));
        JSONObject d=r.getJSONObject("details");assertEquals(1,d.getInt("attempts_timed_out"));assertFalse(d.has("topology"));
        JSONObject attempt=d.getJSONArray("attempts").getJSONObject(0);assertEquals("timeout",attempt.getString("error_code"));
        assertEquals(3,attempt.getJSONObject("topology").getJSONArray("nodes").length());assertEquals(2,sent.get());
        assertTrue(waits.get(0)<=100);assertTrue(waits.get(1)<=waits.get(0));
    }
    @Test public void completedThenLateReachedAttemptIsMixedAndKeepsRawFact() throws Exception {
        AtomicInteger sent=new AtomicInteger();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            if(sent.incrementAndGet()==2)sleep(140);
            return observation(NativeTraceProbe.Status.REACHED,address.getHostAddress(),NativeTraceProbe.Correlation.KERNEL_TUPLE);
        }),"localhost",2,100);
        assertEquals("degraded",r.getString("status"));assertFalse(r.has("error_code"));
        JSONObject d=r.getJSONObject("details");assertEquals(1,d.getInt("attempts_reached"));assertEquals(1,d.getInt("attempts_timed_out"));
        assertEquals(1,d.getInt("attempts_failed"));assertEquals(0,d.getInt("attempts_unreached"));
        JSONObject late=d.getJSONArray("attempts").getJSONObject(1);
        assertEquals("unreachable",late.getString("status"));assertEquals("timeout",late.getString("error_code"));
        assertTrue(late.getJSONObject("topology").getBoolean("reached"));
        assertEquals(d.getJSONArray("attempts").getJSONObject(0).getJSONObject("topology").toString(),d.getJSONObject("topology").toString());
    }

    @Test public void icmpUnreachableIsObservedFailureNotArrivalOrCapabilityFailure() throws Exception {
        AtomicInteger sent=new AtomicInteger();
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->{
            sent.incrementAndGet();return new NativeTraceProbe.Observation(NativeTraceProbe.Status.UNREACHABLE,
                "192.0.2.9",0,1_000_000,113,2,3,13,NativeTraceProbe.Correlation.KERNEL_TUPLE,0);
        }),"localhost",1,1000);
        assertEquals(1,sent.get());assertEquals("destination_unreached",r.getString("error_code"));
        JSONObject d=r.getJSONObject("details");assertEquals(1,d.getInt("attempts_unreached"));assertEquals(0,d.getInt("attempts_execution_failed"));
        JSONObject topology=d.getJSONObject("topology");assertFalse(topology.getBoolean("reached"));
        JSONObject hop=topology.getJSONArray("nodes").getJSONObject(1);assertEquals("192.0.2.9",hop.getString("address"));
        assertEquals("failure",hop.getString("status"));assertEquals(2,topology.getJSONArray("nodes").length());
    }
    @Test public void localErrorsRetainEarlierFactsWithoutPromotingIncompleteRoutes() throws Exception {
        for(NativeTraceProbe.Status status:new NativeTraceProbe.Status[]{NativeTraceProbe.Status.LOCAL_ERROR,NativeTraceProbe.Status.INVALID,
            NativeTraceProbe.Status.REJECTED_LIMIT,NativeTraceProbe.Status.UNSUPPORTED}) {
            JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->
                observation(ttl==1?NativeTraceProbe.Status.HOP:status,ttl==1?"192.0.2.1":"",NativeTraceProbe.Correlation.KERNEL_TUPLE)),"localhost",1,1000);
            assertEquals("traceroute_failed",r.getString("error_code"));JSONObject d=r.getJSONObject("details");assertFalse(d.has("topology"));
            assertEquals(1,d.getInt("attempts_execution_failed"));
            assertEquals(2,d.getJSONArray("attempts").getJSONObject(0).getJSONObject("topology").getJSONArray("nodes").length());
        }
    }

    @Test public void rawAttemptMessagesPreserveBoundedCorrelationAndIcmpMetadata() throws Exception {
        JSONObject r=result(transport(InetAddress.getByName("127.0.0.1"),(address,port,ttl,timeout,cancelled)->
            new NativeTraceProbe.Observation(ttl==30?NativeTraceProbe.Status.REACHED:NativeTraceProbe.Status.HOP,
                ttl==30?address.getHostAddress():"192.0.2.1",0,1_000_000,113,2,ttl==30?3:11,ttl==30?3:0,
                ttl%2==0?NativeTraceProbe.Correlation.NONCE:NativeTraceProbe.Correlation.KERNEL_TUPLE,ttl%2==0?16:0)),"localhost",1,30000);
        JSONObject attempt=r.getJSONObject("details").getJSONArray("attempts").getJSONObject(0);
        assertTrue("missing bounded raw correlation metadata",attempt.has("message"));
        String message=attempt.getString("message");assertTrue(message.length()<=4096);
        for(String text:new String[]{"UDP","default network","ECMP","not authentication","NONCE=15","KERNEL_TUPLE=15","ttl=1:","ttl=30:","q=0","q=16","e=113"})
            assertTrue(text+": "+message,message.contains(text));
        assertFalse(attempt.has("correlation"));assertFalse(r.getJSONObject("details").has("correlation"));
    }

    @Test public void unsafeResolvedAddressesAreRejectedBeforeNativeTraffic() throws Exception {
        for(String host:new String[]{"0.0.0.0","224.0.0.1","255.255.255.255","::","ff02::1","fe80::1","fec0::1"}) {
            InetAddress unsafe=InetAddress.getByName(host);
            LocalProbeTransport transport=new LocalProbeTransport(name->new InetAddress[]{InetAddress.getLoopbackAddress(),unsafe},
                (SSLSocketFactory)SSLSocketFactory.getDefault(),60000,(address,port,ttl,timeout,cancelled)->{
                    fail("unsafe resolver snapshot reached probe: "+host);return null;
                });
            JSONObject result=result(transport,"localhost",1,1000);
            assertEquals(host,"invalid_address",result.getString("error_code"));
        }
        InetAddress scoped=java.net.Inet6Address.getByAddress(null,InetAddress.getByName("::1").getAddress(),2);
        LocalProbeTransport transport=new LocalProbeTransport(name->new InetAddress[]{scoped},(SSLSocketFactory)SSLSocketFactory.getDefault(),60000);
        assertEquals("invalid_address",result(transport,"localhost",1,1000).getString("error_code"));
    }

    @Test public void malformedTraceTargetsNeverResolveOrProbe() throws Exception {
        AtomicInteger resolutions=new AtomicInteger();
        LocalProbeTransport transport=new LocalProbeTransport(host->{resolutions.incrementAndGet();return new InetAddress[]{InetAddress.getLoopbackAddress()};},
            (SSLSocketFactory)SSLSocketFactory.getDefault(),60000);
        for(String host:new String[]{"http://localhost/","localhost:80","user@localhost","localhost/path","localhost?x", "fe80::1%1", "[::1]:80", "bad host"}) {
            JSONObject result=result(transport,host,1,1000);
            assertEquals(host,"invalid_address",result.getString("error_code"));
            assertFalse(result.has("details"));
        }
        assertEquals(0,resolutions.get());
    }
}
