package com.checknetwork.app.network;

import static org.junit.Assert.*;
import com.checknetwork.app.core.*;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalProbeTransportTest {
    static ReportRequest request(CheckKind kind, String address, int timeout) {
        return ReportRequest.builder().timeoutMs(timeout).addTarget(TargetInput.of(kind,address)).build();
    }
    interface Peer { void serve(java.net.Socket socket) throws Exception; }
    static final class Server implements AutoCloseable {
        final java.net.ServerSocket listener;
        final Thread thread;
        final java.util.concurrent.atomic.AtomicReference<Throwable> error=new java.util.concurrent.atomic.AtomicReference<>();
        Server(Peer peer) throws Exception {
            listener=new java.net.ServerSocket(0,8,java.net.InetAddress.getByName("127.0.0.1"));
            thread=new Thread(()->{try(java.net.Socket s=listener.accept()){s.setSoTimeout(3000);peer.serve(s);}catch(Throwable e){if(!listener.isClosed()||e instanceof AssertionError)error.set(e);}});
            thread.setDaemon(true); thread.start();
        }
        int port(){return listener.getLocalPort();}
        public void close() throws Exception { listener.close();thread.join(4000);assertFalse(thread.isAlive());if(error.get() instanceof AssertionError)throw (AssertionError)error.get(); }
    }
    static void headers(java.net.Socket s) throws Exception {
        int state=0;
        while(state<4){int b=s.getInputStream().read();if(b<0)throw new java.io.EOFException();state=b=="\r\n\r\n".charAt(state)?state+1:b=='\r'?1:0;}
    }
    static JSONObject result(LocalProbeTransport engine,CheckKind kind,String address,int timeout) throws Exception {
        return new JSONObject(engine.newCall(request(kind,address,timeout)).execute().rawJson()).getJSONArray("results").getJSONObject(0);
    }
    @Test public void tcpConnectAndRefusalAreRealObservations() throws Exception {
        try(Server server=new Server(s->{})) {
            JSONObject r=result(new LocalProbeTransport(),CheckKind.TCP,"127.0.0.1:"+server.port(),1000);
            assertEquals("healthy",r.getString("status"));
            assertTrue(r.getJSONObject("details").getString("remote_address").contains("127.0.0.1"));
        }
        int port;try(java.net.ServerSocket s=new java.net.ServerSocket(0)){port=s.getLocalPort();}
        assertEquals("connection_failed",result(new LocalProbeTransport(),CheckKind.TCP,"127.0.0.1:"+port,1000).getString("error_code"));
    }
    @Test public void httpStatusHeadersOnlyNoBodyOrRedirectFollow() throws Exception {
        for(int status:new int[]{200,503,302}) {
            try(Server server=new Server(s->{headers(s);s.getOutputStream().write(("HTTP/1.1 "+status+" Test\r\nLocation: http://127.0.0.1:1/secret\r\nContent-Length: 999999999\r\n\r\n").getBytes(java.nio.charset.StandardCharsets.US_ASCII));s.getOutputStream().flush();Thread.sleep(250);})) {
                JSONObject r=result(new LocalProbeTransport(),CheckKind.HTTP,"http://localhost:"+server.port()+"/test?q=1",1000);
                assertEquals(status==200?"healthy":"unreachable",r.getString("status"));
                assertEquals(status,r.getJSONObject("details").getInt("status_code"));
                assertFalse(r.toString().contains("secret"));
                assertFalse(r.getJSONObject("details").getJSONObject("stage_timing").has("tls_ms"));
            }
        }
    }
    @Test public void invalidUrlsAreRejectedAndTraceExplicitlyUnavailable() throws Exception {
        for(String value:new String[]{"ftp://localhost/","https://localhost/","http://user:secret@localhost/","http://localhost:0/","http://localhost:65536/","http://localhost/%0d%0aInjected:yes","http://localhost/#fragment"})
            assertEquals(value,"invalid_url",result(new LocalProbeTransport(),CheckKind.HTTP,value,100).getString("error_code"));
        // Capability failure is exceptional, not the default platform behavior.
        LocalProbeTransport unsupported=new LocalProbeTransport(java.net.InetAddress::getAllByName,
            (javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),60000,
            (address,port,ttl,timeout,cancelled)->new NativeTraceProbe.Observation(NativeTraceProbe.Status.UNSUPPORTED,
                "",0,-1,0,0,0,0,NativeTraceProbe.Correlation.NONE,0));
        JSONObject trace=result(unsupported,CheckKind.TRACEROUTE,"localhost",100);
        assertEquals("traceroute_unavailable",trace.getString("error_code"));assertFalse(trace.has("details"));
    }
    @Test public void cancellationClosesActiveSocketAndNeverPublishes() throws Exception {
        for(int run=0;run<4;run++) {
            java.util.concurrent.CountDownLatch accepted=new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.CountDownLatch closed=new java.util.concurrent.CountDownLatch(1);
            try(Server server=new Server(s->{headers(s);accepted.countDown();assertEquals(-1,s.getInputStream().read());closed.countDown();})) {
                LocalProbeTransport.Call call=new LocalProbeTransport().newCall(request(CheckKind.HTTP,"http://127.0.0.1:"+server.port(),3000));
                java.util.concurrent.FutureTask<LocalProbeTransport.Response> task=new java.util.concurrent.FutureTask<>(call::execute);
                new Thread(task).start();assertTrue(accepted.await(2,java.util.concurrent.TimeUnit.SECONDS));call.cancel();
                try{task.get(700,java.util.concurrent.TimeUnit.MILLISECONDS);fail();}catch(java.util.concurrent.ExecutionException e){assertEquals(TransportException.Kind.CANCELLED,((TransportException)e.getCause()).kind());}
                assertTrue(closed.await(700,java.util.concurrent.TimeUnit.MILLISECONDS));assertNull(server.error.get());
            }
        }
    }
    @Test public void nativeDnsSlotsRemainOccupiedAfterTimeoutUntilPhysicalExit() throws Exception {
        java.util.concurrent.CountDownLatch entered=new java.util.concurrent.CountDownLatch(2),release=new java.util.concurrent.CountDownLatch(1),exited=new java.util.concurrent.CountDownLatch(2);
        java.util.concurrent.atomic.AtomicInteger calls=new java.util.concurrent.atomic.AtomicInteger();
        LocalProbeTransport.Resolver resolver=host->{calls.incrementAndGet();entered.countDown();try{while(release.getCount()>0){try{release.await();}catch(InterruptedException ignored){}}return new java.net.InetAddress[]{java.net.InetAddress.getLoopbackAddress()};}finally{exited.countDown();}};
        LocalProbeTransport engine=new LocalProbeTransport(resolver,(javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),60000);
        try {
            for(int i=0;i<2;i++) assertEquals("timeout",result(engine,CheckKind.DNS,"localhost",100).getString("error_code"));
            assertTrue(entered.await(1,java.util.concurrent.TimeUnit.SECONDS));
            for(int i=0;i<5;i++)assertEquals("checker_capacity_unavailable",result(new LocalProbeTransport(resolver,(javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),60000),CheckKind.DNS,"localhost",100).getString("error_code"));
            assertEquals(2,calls.get());
        } finally {release.countDown();assertTrue(exited.await(2,java.util.concurrent.TimeUnit.SECONDS));Thread.sleep(30);}
        assertEquals("healthy",result(new LocalProbeTransport(),CheckKind.DNS,"localhost",1000).getString("status"));
    }
    @Test public void answerAdmissionRejects65AndCapsConnectionCandidatesAtEight() throws Exception {
        java.net.InetAddress[] addresses=new java.net.InetAddress[65];java.util.Arrays.fill(addresses,java.net.InetAddress.getLoopbackAddress());
        LocalProbeTransport engine=new LocalProbeTransport(h->addresses,(javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),60000);
        assertEquals("connection_failed",result(engine,CheckKind.DNS,"localhost",1000).getString("error_code"));
        assertEquals("healthy",result(new LocalProbeTransport(h->java.util.Arrays.copyOf(addresses,64),(javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),60000),CheckKind.DNS,"localhost",1000).getString("status"));
    }
    @Test public void totalBudgetStopsLaterTargetsAndSlowHeadersCannotExtendIt() throws Exception {
        java.util.concurrent.atomic.AtomicInteger dnsCalls=new java.util.concurrent.atomic.AtomicInteger();
        try(Server server=new Server(s->{headers(s);try{for(int i=0;i<80;i++){s.getOutputStream().write('H');s.getOutputStream().flush();Thread.sleep(20);}}catch(java.io.IOException expected){}})) {
            LocalProbeTransport engine=new LocalProbeTransport(h->{dnsCalls.incrementAndGet();return new java.net.InetAddress[]{java.net.InetAddress.getLoopbackAddress()};},(javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),150);
            ReportRequest request=ReportRequest.builder().timeoutMs(1000).addTarget(TargetInput.of(CheckKind.HTTP,"http://localhost:"+server.port())).addTarget(TargetInput.of(CheckKind.DNS,"localhost")).build();
            long before=System.nanoTime();JSONObject wire=new JSONObject(engine.newCall(request).execute().rawJson());
            assertTrue((System.nanoTime()-before)/1000000<800);assertEquals(1,dnsCalls.get());
            for(int i=0;i<2;i++)assertEquals("timeout",wire.getJSONArray("results").getJSONObject(i).getString("error_code"));
        }
    }
    @Test public void localhostDnsProducesExactParserValidDeviceReportWithoutAnalysis() throws Exception {
        LocalProbeTransport.Response response = new LocalProbeTransport().newCall(request(CheckKind.DNS,"localhost",1000)).execute();
        JSONObject wire = new JSONObject(response.rawJson());
        assertEquals("android_device",wire.getString("observation_point"));
        assertFalse(wire.has("analysis"));
        assertEquals(Report.Status.HEALTHY,response.report().status());
        assertEquals(response.report().id(),ReportParser.parse(response.rawJson()).id());
        assertTrue(wire.getJSONArray("results").getJSONObject(0).getJSONObject("details").getInt("answer_count")>0);
    }
}
