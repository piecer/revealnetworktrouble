package com.checknetwork.app.network;

import static org.junit.Assert.*;
import static com.checknetwork.app.network.LocalProbeTransportTest.*;
import com.checknetwork.app.core.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.SSLSocketFactory;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalProbeBoundsTest {
    static LocalProbeTransport engine(LocalProbeTransport.Resolver resolver) {
        return new LocalProbeTransport(resolver,(SSLSocketFactory)SSLSocketFactory.getDefault(),60000);
    }
    @Test public void exactHeaderBudgetAcceptedAndPlusOneRejectedWithoutBodyRead() throws Exception {
        for(int extra:new int[]{0,1}) {
            String start="HTTP/1.1 200 OK\r\n";
            String repeated=("X: "+"a".repeat(7995)+"\r\n").repeat(4);
            int rest=32768-start.length()-repeated.length()-2;
            String text=start+repeated+"X: "+"a".repeat(rest-5+extra)+"\r\n\r\n";
            assertEquals(32768+extra,text.length());
            try(Server server=new Server(s->{headers(s);s.getOutputStream().write(text.getBytes(java.nio.charset.StandardCharsets.US_ASCII));s.getOutputStream().flush();assertEquals(-1,s.getInputStream().read());})) {
                JSONObject r=result(new LocalProbeTransport(),CheckKind.HTTP,"http://127.0.0.1:"+server.port(),2000);
                assertEquals(extra==0?"healthy":"unreachable",r.getString("status"));
                if(extra==1)assertEquals("response_read_failed",r.getString("error_code"));
            }
        }
    }
    @Test public void oversizedLineAndMalformedStatusHaveNoReflectedBytes() throws Exception {
        for(String text:new String[]{"HTTP/1.1 200 OK\r\nX: "+"x".repeat(8192)+"SECRET\r\n\r\n","NOTHTTP SECRET\r\n\r\n","HTTP/1.1 200 OK\n\n"}) {
            try(Server server=new Server(s->{headers(s);s.getOutputStream().write(text.getBytes(java.nio.charset.StandardCharsets.US_ASCII));})) {
                JSONObject r=result(new LocalProbeTransport(),CheckKind.HTTP,"http://127.0.0.1:"+server.port(),1000);
                assertEquals("response_read_failed",r.getString("error_code"));assertFalse(r.toString().contains("SECRET"));assertFalse(r.has("details"));
            }
        }
    }
    @Test public void twoExecutionSlotsAreSharedAcrossInstancesAndRecoverAfterCancel() throws Exception {
        CountDownLatch entered=new CountDownLatch(2);
        List<LocalProbeTransport.Call> calls=new ArrayList<>();List<FutureTask<LocalProbeTransport.Response>> tasks=new ArrayList<>();
        try(Server a=new Server(s->{headers(s);entered.countDown();s.getInputStream().read();});Server b=new Server(s->{headers(s);entered.countDown();s.getInputStream().read();})) {
            for(Server server:new Server[]{a,b}) {
                LocalProbeTransport.Call call=new LocalProbeTransport().newCall(request(CheckKind.HTTP,"http://127.0.0.1:"+server.port(),3000));calls.add(call);
                FutureTask<LocalProbeTransport.Response> task=new FutureTask<>(call::execute);tasks.add(task);new Thread(task).start();
            }
            assertTrue(entered.await(2,TimeUnit.SECONDS));
            assertEquals("checker_capacity_unavailable",result(new LocalProbeTransport(),CheckKind.DNS,"localhost",100).getString("error_code"));
            for(LocalProbeTransport.Call call:calls)call.cancel();
            for(FutureTask<?> task:tasks)try{task.get(700,TimeUnit.MILLISECONDS);fail();}catch(ExecutionException e){assertEquals(TransportException.Kind.CANCELLED,((TransportException)e.getCause()).kind());}
        } finally {for(LocalProbeTransport.Call call:calls)call.cancel();for(FutureTask<?> task:tasks)try{task.get(1,TimeUnit.SECONDS);}catch(ExecutionException ignored){}}
        assertEquals("healthy",result(new LocalProbeTransport(),CheckKind.DNS,"localhost",1000).getString("status"));
    }
    @Test public void firstBlackholeDoesNotStarveSecondLoopbackCandidate() throws Exception {
        List<Socket> fillers=new ArrayList<>();
        try(ServerSocket good=new ServerSocket(0,8,InetAddress.getByName("127.0.0.2"));ServerSocket blackhole=new ServerSocket(good.getLocalPort(),1,InetAddress.getByName("127.0.0.3"))) {
            boolean full=false;
            for(int i=0;i<16;i++) {Socket socket=new Socket();fillers.add(socket);try{socket.connect(new InetSocketAddress("127.0.0.3",good.getLocalPort()),30);}catch(SocketTimeoutException expected){full=true;break;}}
            assertTrue("loopback accept backlog must be full",full);
            LocalProbeTransport engine=engine(h->new InetAddress[]{InetAddress.getByName("127.0.0.3"),InetAddress.getByName("127.0.0.2")});
            JSONObject r=result(engine,CheckKind.TCP,"localhost:"+good.getLocalPort(),600);
            assertEquals(r.toString(),"healthy",r.getString("status"));assertTrue(r.getJSONObject("details").getString("remote_address").contains("127.0.0.2"));
        } finally {for(Socket socket:fillers)socket.close();}
    }
    @Test public void ninthCandidateIsNeverDialed() throws Exception {
        List<Socket> fillers=new ArrayList<>();
        try(ServerSocket good=new ServerSocket(0,8,InetAddress.getByName("127.0.0.2"));ServerSocket blackhole=new ServerSocket(good.getLocalPort(),1,InetAddress.getByName("127.0.0.3"))) {
            boolean full=false;
            for(int i=0;i<16;i++){Socket socket=new Socket();fillers.add(socket);try{socket.connect(new InetSocketAddress("127.0.0.3",good.getLocalPort()),30);}catch(SocketTimeoutException expected){full=true;break;}}
            assertTrue(full);
            InetAddress[] addresses=new InetAddress[9];Arrays.fill(addresses,InetAddress.getByName("127.0.0.3"));addresses[8]=InetAddress.getByName("127.0.0.2");
            JSONObject r=result(engine(h->addresses),CheckKind.TCP,"localhost:"+good.getLocalPort(),1000);
            assertEquals(r.toString(),"timeout",r.getString("error_code"));good.setSoTimeout(100);try{good.accept();fail();}catch(SocketTimeoutException expected){}
        } finally {for(Socket socket:fillers)socket.close();}
    }
    @Test public void cancelledBeforeExecutionHasNoDnsAndDuplicateExecutionFails() throws Exception {
        AtomicInteger dns=new AtomicInteger();LocalProbeTransport engine=engine(h->{dns.incrementAndGet();return new InetAddress[]{InetAddress.getLoopbackAddress()};});
        LocalProbeTransport.Call call=engine.newCall(request(CheckKind.DNS,"localhost",100));call.cancel();
        try{call.execute();fail();}catch(TransportException e){assertEquals(TransportException.Kind.CANCELLED,e.kind());}assertEquals(0,dns.get());
        LocalProbeTransport.Call complete=engine.newCall(request(CheckKind.DNS,"localhost",1000));complete.execute();
        try{complete.execute();fail();}catch(TransportException e){assertEquals(TransportException.Kind.NETWORK,e.kind());}
    }
    @Test public void expiredFirstTargetDoesNotCloseSecondTargetsSocket() throws Exception {
        try(Server first=new Server(s->{headers(s);while(s.getInputStream().read()!=-1){}});Server second=new Server(s->{headers(s);Thread.sleep(75);s.getOutputStream().write("HTTP/1.1 200 OK\r\n\r\n".getBytes(java.nio.charset.StandardCharsets.US_ASCII));})) {
            ReportRequest request=ReportRequest.builder().timeoutMs(150).addTarget(TargetInput.of(CheckKind.HTTP,"http://127.0.0.1:"+first.port())).addTarget(TargetInput.of(CheckKind.HTTP,"http://127.0.0.1:"+second.port())).build();
            JSONArray rows=new JSONObject(new LocalProbeTransport().newCall(request).execute().rawJson()).getJSONArray("results");
            assertEquals("timeout",rows.getJSONObject(0).getString("error_code"));assertEquals("healthy",rows.getJSONObject(1).getString("status"));
        }
    }
    @Test public void resetDuringHttpHeadersIsAReadFailureNotConnectionFailure() throws Exception {
        try(Server server=new Server(s->{headers(s);s.getOutputStream().write("HTTP/1.1 200 OK\r\nX: partial".getBytes(java.nio.charset.StandardCharsets.US_ASCII));s.getOutputStream().flush();Thread.sleep(30);s.setSoLinger(true,0);})) {
            JSONObject r=result(new LocalProbeTransport(),CheckKind.HTTP,"http://127.0.0.1:"+server.port(),1000);
            assertEquals("response_read_failed",r.getString("error_code"));assertFalse(r.has("details"));
        }
    }
    @Test public void cancelledDnsCallbacksKeepBothSlotsUntilTheyReallyReturn() throws Exception {
        CountDownLatch entered=new CountDownLatch(2),release=new CountDownLatch(1),finished=new CountDownLatch(2);
        AtomicInteger invocations=new AtomicInteger();
        LocalProbeTransport.Resolver resolver=h->{invocations.incrementAndGet();entered.countDown();try{while(release.getCount()!=0)try{release.await();}catch(InterruptedException ignored){}return new InetAddress[]{InetAddress.getLoopbackAddress()};}finally{finished.countDown();}};
        List<LocalProbeTransport.Call> calls=new ArrayList<>();List<FutureTask<LocalProbeTransport.Response>> tasks=new ArrayList<>();
        try {
            for(int i=0;i<2;i++){LocalProbeTransport.Call call=engine(resolver).newCall(request(CheckKind.DNS,"localhost",3000));calls.add(call);FutureTask<LocalProbeTransport.Response> task=new FutureTask<>(call::execute);tasks.add(task);new Thread(task).start();}
            assertTrue(entered.await(1,TimeUnit.SECONDS));for(LocalProbeTransport.Call call:calls)call.cancel();
            for(FutureTask<?> task:tasks)try{task.get(700,TimeUnit.MILLISECONDS);fail();}catch(ExecutionException e){assertEquals(TransportException.Kind.CANCELLED,((TransportException)e.getCause()).kind());}
            assertEquals("checker_capacity_unavailable",result(engine(resolver),CheckKind.DNS,"localhost",100).getString("error_code"));assertEquals(2,invocations.get());
        }finally{release.countDown();assertTrue(finished.await(1,TimeUnit.SECONDS));Thread.sleep(30);}
        assertEquals("healthy",result(new LocalProbeTransport(),CheckKind.DNS,"localhost",1000).getString("status"));
    }
    @Test public void completedLookupsDoNotBlockAdmissionWhileWorkersReturnToThePool() throws Exception {
        // Hold each worker after its Future publishes, before it can take the next job.
        CountDownLatch retiring=new CountDownLatch(2), release=new CountDownLatch(1);
        LocalProbeTransport.DnsPool pool=new LocalProbeTransport.DnsPool() {
            @Override protected void afterExecute(Runnable job,Throwable error) {
                retiring.countDown();
                try {release.await(5,TimeUnit.SECONDS);}
                catch(InterruptedException interrupted){Thread.currentThread().interrupt();}
            }
        };
        try {
            InetAddress[] answers={InetAddress.getLoopbackAddress()};
            for(int i=0;i<2;i++)assertSame(answers,pool.lookup(()->answers).get(1,TimeUnit.SECONDS));
            assertTrue(retiring.await(1,TimeUnit.SECONDS));
            Future<InetAddress[]> next=pool.lookup(()->answers);
            AtomicInteger cancelledCalls=new AtomicInteger();
            Future<InetAddress[]> cancelled=pool.lookup(()->{cancelledCalls.incrementAndGet();return answers;});
            assertThrows(java.io.IOException.class,()->pool.lookup(()->answers));
            assertTrue(cancelled.cancel(true));
            release.countDown();
            assertSame(answers,next.get(1,TimeUnit.SECONDS));
            pool.shutdown();assertTrue(pool.awaitTermination(2,TimeUnit.SECONDS));
            assertEquals(0,cancelledCalls.get());
        } finally {
            release.countDown();pool.shutdownNow();assertTrue(pool.awaitTermination(2,TimeUnit.SECONDS));
        }
    }
    @Test public void twentyTargetsAreSerialAndSummaryCountsMatch() throws Exception {
        AtomicInteger active=new AtomicInteger(),maximum=new AtomicInteger(),count=new AtomicInteger();
        LocalProbeTransport engine=engine(h->{int n=active.incrementAndGet();maximum.accumulateAndGet(n,Math::max);count.incrementAndGet();try{return new InetAddress[]{InetAddress.getLoopbackAddress()};}finally{active.decrementAndGet();}});
        ReportRequest.Builder request=ReportRequest.builder().timeoutMs(1000);
        for(int i=0;i<20;i++)request.addTarget(TargetInput.of(CheckKind.DNS,"localhost"));
        JSONObject report=new JSONObject(engine.newCall(request.build()).execute().rawJson());
        assertEquals(20,report.getJSONArray("results").length());assertEquals(20,report.getJSONObject("summary").getInt("passed"));assertEquals(20,count.get());assertEquals(1,maximum.get());
    }
    @Test public void hostAndExpectedStatusArePreservedWithNoAmbientCredentials() throws Exception {
        java.util.concurrent.atomic.AtomicReference<String> sent=new java.util.concurrent.atomic.AtomicReference<>();
        try(Server server=new Server(s->{java.io.BufferedReader reader=new java.io.BufferedReader(new java.io.InputStreamReader(s.getInputStream(),java.nio.charset.StandardCharsets.US_ASCII));StringBuilder text=new StringBuilder();String line;while(!(line=reader.readLine()).isEmpty())text.append(line).append('\n');sent.set(text.toString());s.getOutputStream().write("HTTP/1.1 503 Busy\r\n\r\n".getBytes(java.nio.charset.StandardCharsets.US_ASCII));})) {
            ReportRequest request=ReportRequest.builder().timeoutMs(1000).addTarget(TargetInput.builder(CheckKind.HTTP,"http://localhost:"+server.port()+"/a?q=b").expectedStatus(503).build()).build();
            JSONObject r=new JSONObject(new LocalProbeTransport().newCall(request).execute().rawJson()).getJSONArray("results").getJSONObject(0);
            assertEquals("healthy",r.getString("status"));assertEquals("GET /a?q=b HTTP/1.1\nHost: localhost:"+server.port()+"\nConnection: close\n",sent.get());
        }
    }
    @Test public void ipv6DnsLiteralIsResolvedWithoutTreatingItAsAuthorityPort() throws Exception {
        JSONObject r=result(new LocalProbeTransport(),CheckKind.DNS,"::1",1000);
        assertEquals("healthy",r.getString("status"));
        assertEquals(1,r.getJSONObject("details").getInt("answer_count"));
    }
    @Test public void cancellationDuringFinalParserValidationCannotPublishAResponse() throws Exception {
        InetAddress[] answers=new InetAddress[64];Arrays.fill(answers,InetAddress.getLoopbackAddress());
        LocalProbeTransport engine=engine(h->answers);
        ReportRequest.Builder request=ReportRequest.builder().timeoutMs(1000);
        for(int i=0;i<20;i++)request.addTarget(TargetInput.of(CheckKind.DNS,"a".repeat(4096)));
        boolean observed=false;
        for(int attempt=0;attempt<10&&!observed;attempt++) {
            LocalProbeTransport.Call call=engine.newCall(request.build());FutureTask<LocalProbeTransport.Response> task=new FutureTask<>(call::execute);Thread worker=new Thread(task);worker.start();
            while(!task.isDone()&&!observed) {
                for(StackTraceElement frame:worker.getStackTrace())if(frame.getClassName().startsWith("com.checknetwork.app.core.ReportParser")){observed=true;call.cancel();break;}
                Thread.yield();
            }
            if(observed)try{task.get(2,TimeUnit.SECONDS);fail("cancelled during actual parser validation but response published");}catch(ExecutionException e){assertEquals(TransportException.Kind.CANCELLED,((TransportException)e.getCause()).kind());}
            else task.get(2,TimeUnit.SECONDS);
        }
        assertTrue("must observe the actual final parser, not cancel before network work",observed);
    }
    @Test public void invalidTargetsNeverResolveOrDial() throws Exception {
        AtomicInteger dns=new AtomicInteger();LocalProbeTransport engine=engine(h->{dns.incrementAndGet();throw new java.io.IOException("SECRET");});
        for(String text:new String[]{"http://user:secret@localhost/","http://localhost:0/","http://localhost:65536/","http://localhost/a\rb","http://localhost/%00","http://localhost:abc/","http://localhost\\evil/"}) {
            JSONObject r=result(engine,CheckKind.HTTP,text,1000);assertEquals("invalid_url",r.getString("error_code"));assertFalse(r.has("message"));
        }
        assertEquals(0,dns.get());
    }
}
