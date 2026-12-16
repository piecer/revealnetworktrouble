package com.checknetwork.app.network;

import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.core.ReportRequest;
import com.checknetwork.app.core.TargetInput;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.io.IOException;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.FutureTask;
import java.util.concurrent.Semaphore;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Explicit, on-device diagnostics. Never contacts an API or enrichment provider. */
public final class LocalProbeTransport {
    interface Resolver { InetAddress[] resolve(String host) throws IOException; }
    private static final java.util.concurrent.Semaphore EXECUTIONS=new java.util.concurrent.Semaphore(2);
    private static final java.util.concurrent.ThreadFactory DAEMONS=task->{Thread thread=new Thread(task,"local-probe");thread.setDaemon(true);return thread;};
    private static final DnsPool DNS=new DnsPool();
    private static final java.util.concurrent.ScheduledThreadPoolExecutor WATCHDOG=new java.util.concurrent.ScheduledThreadPoolExecutor(2,DAEMONS);
    static { WATCHDOG.setRemoveOnCancelPolicy(true); }
    private final Resolver resolver;
    private final javax.net.ssl.SSLSocketFactory tlsFactory;
    private final int totalBudgetMs;
    private final LocalTraceroute.Probe traceProbe;
    public LocalProbeTransport() { this(InetAddress::getAllByName,(javax.net.ssl.SSLSocketFactory)javax.net.ssl.SSLSocketFactory.getDefault(),60000); }
    /** Package-private, instance-only test seams; production always uses platform trust. */
    LocalProbeTransport(Resolver resolver,javax.net.ssl.SSLSocketFactory tlsFactory,int totalBudgetMs) {
        this(resolver,tlsFactory,totalBudgetMs,NativeTraceProbe::probe);
    }
    LocalProbeTransport(Resolver resolver,javax.net.ssl.SSLSocketFactory tlsFactory,int totalBudgetMs,LocalTraceroute.Probe traceProbe) {
        this.traceProbe=Objects.requireNonNull(traceProbe);
        this.resolver=Objects.requireNonNull(resolver);this.tlsFactory=Objects.requireNonNull(tlsFactory);
        if(totalBudgetMs<1||totalBudgetMs>60000)throw new IllegalArgumentException("invalid budget");
        this.totalBudgetMs=totalBudgetMs;
    }
    public Call newCall(ReportRequest request) { return new Call(Objects.requireNonNull(request)); }
    public static final class Response {
        private final String raw;
        private final Report report;
        private Response(String raw) { this.raw=raw; this.report=ReportParser.parse(raw); }
        public String rawJson() { return raw; }
        public Report report() { return report; }
    }
    public final class Call {
        private final ReportRequest request;
        private final java.util.concurrent.atomic.AtomicBoolean cancelled=new java.util.concurrent.atomic.AtomicBoolean();
        private boolean executed;
        private volatile Scope active;
        private long requestDeadline;
        private Call(ReportRequest request) { this.request=request; }
        public void cancel() { cancelled.set(true); Scope scope=active;if(scope!=null)scope.close(); }
        public Response execute() throws TransportException {
            synchronized(this) {
                if(executed) throw TransportException.of(TransportException.Kind.NETWORK);
                executed=true;
            }
            checkCancelled();
            long start=System.nanoTime();
            requestDeadline=start+totalBudgetMs*1_000_000L;
            Instant wall=Instant.now();
            boolean admitted=EXECUTIONS.tryAcquire();
            try {
                JSONArray results=new JSONArray(); int passed=0; boolean degraded=false;
                for(TargetInput target:request.targets()) {
                    checkCancelled();
                    JSONObject result=admitted?probe(target):base(target);
                    if(!admitted){failure(result,"checker_capacity_unavailable");result.put("latency_ms",0);}
                    results.put(result);
                    if(result.getString("status").equals("healthy")) passed++;
                    if(result.getString("status").equals("degraded")) degraded=true;
                }
                checkCancelled();
                Response response=new Response(new JSONObject().put("id",UUID.randomUUID().toString())
                    .put("observation_point","android_device")
                    .put("started_at",wall.toString()).put("duration_ms",elapsed(start))
                    .put("status",passed==results.length()?"healthy":passed>0||degraded?"degraded":"unreachable")
                    .put("results",results).put("summary",new JSONObject().put("total",results.length())
                        .put("passed",passed).put("failed",results.length()-passed)).toString());
                // Parsing is part of execution, not publication: cancellation still wins.
                checkCancelled();
                return response;
            } catch(JSONException|RuntimeException e) { checkCancelled();throw TransportException.of(TransportException.Kind.INVALID_RESPONSE); }
            finally {if(admitted)EXECUTIONS.release();}
        }
        private JSONObject probe(TargetInput target) throws JSONException {
            long start=System.nanoTime();
            long deadline=Math.min(requestDeadline,start+request.timeoutMs()*1_000_000L);
            JSONObject result=base(target);
            Scope scope=new Scope(deadline);
            active=scope;
            if(cancelled.get())scope.close();
            java.util.concurrent.ScheduledFuture<?> watchdog=null;
            try {
                remaining(deadline);
                watchdog=WATCHDOG.schedule(scope::expire,Math.max(0,deadline-System.nanoTime()),java.util.concurrent.TimeUnit.NANOSECONDS);
                scope.check();
                if(target.kind()==CheckKind.TRACEROUTE) {
                    try {
                        InetAddress destination=LocalTraceroute.select(resolve(LocalTraceroute.host(target.address()),scope));
                        LocalTraceroute.run(result,destination,target.attempts()==null?5:target.attempts(),deadline,scope.stopped,traceProbe);
                    }
                    catch(IllegalArgumentException invalid){failure(result,"invalid_address");}
                }
                else {
                    Endpoint endpoint=endpoint(target);
                    long phase=System.nanoTime();
                    InetAddress[] addresses=resolve(endpoint.host,scope);
                    long dnsMs=elapsed(phase);
                    if(target.kind()==CheckKind.DNS) {
                        JSONArray values=new JSONArray(); for(InetAddress address:addresses) values.put(address.getHostAddress());
                        result.put("status","healthy").put("details",new JSONObject().put("addresses",values).put("answer_count",values.length()));
                    } else try(Socket socket=connect(addresses,endpoint.port,scope)) {
                        if(target.kind()==CheckKind.TCP) result.put("status","healthy").put("details",new JSONObject()
                            .put("local_address",socket.getLocalSocketAddress().toString()).put("remote_address",socket.getRemoteSocketAddress().toString()));
                        else {
                            JSONObject timing=new JSONObject().put("dns_ms",dnsMs).put("connect_ms",elapsed(phase)-dnsMs);
                            javax.net.ssl.SSLSocket tls=null;
                            try {
                                Socket stream=socket;
                                if(isTls(target.kind())) {
                                    long tlsStart=System.nanoTime();
                                    tls=(javax.net.ssl.SSLSocket)tlsFactory.createSocket(socket,endpoint.host,endpoint.port,false);
                                    javax.net.ssl.SSLParameters parameters=tls.getSSLParameters();
                                    parameters.setEndpointIdentificationAlgorithm("HTTPS");
                                    tls.setSSLParameters(parameters);
                                    tls.setSoTimeout(remaining(deadline));
                                    scope.check();tls.startHandshake();scope.check();
                                    timing.put("tls_ms",elapsed(tlsStart));stream=tls;
                                }
                                if(target.kind().supportsExpectedStatus()) {
                                    http(stream,endpoint,target,result,timing,deadline);
                                    if(tls!=null)tlsDetails(tls,result.getJSONObject("details"));
                                } else {
                                    boolean verified=greeting(stream,target.kind(),deadline);
                                    if(verified) {
                                        JSONObject details=new JSONObject().put("verification_scope","server_greeting");
                                        if(tls!=null)tlsDetails(tls,details);
                                        result.put("status","healthy").put("details",details);
                                    } else result.put("status","degraded").put("error_code","service_greeting_unverified");
                                }
                            } finally {
                                // Raw close FIRST avoids close_notify waiting behind a blocked TLS write.
                                closeRaw(socket);if(tls!=null)try{tls.close();}catch(IOException ignored){}
                            }
                        }
                    }
                }
                if(target.kind()!=CheckKind.TRACEROUTE||!result.has("details"))scope.check();
            } catch(Capacity e) { failure(result,"checker_capacity_unavailable"); }
              catch(BadEndpoint e) { failure(result,target.kind().supportsExpectedStatus()?"invalid_url":"connection_failed"); }
              catch(SocketTimeoutException e) { failure(result,"timeout"); }
              catch(javax.net.ssl.SSLException e) { failure(result,tlsError(e)); }
              catch(BadHeaders e) { failure(result,"response_read_failed"); }
              catch(IOException e) { failure(result,"connection_failed"); }
            finally {if(watchdog!=null)watchdog.cancel(false);scope.close();active=null;}
            // Trace attempts classify deadlines at the probe boundary. Never erase
            // their partial observations (or a completed earlier attempt) here.
            if((scope.expired||System.nanoTime()>=deadline)&&(target.kind()!=CheckKind.TRACEROUTE||!result.has("details")))failure(result,"timeout");
            return result.put("latency_ms",elapsed(start));
        }
        private Socket connect(InetAddress[] addresses,int port,Scope scope) throws IOException {
            long deadline=scope.deadline;
            int count=Math.min(addresses.length,8);
            for(int i=0;i<count;i++) {
                scope.check();
                Socket socket=new Socket();
                try {
                    scope.own(socket);
                    socket.connect(new InetSocketAddress(addresses[i],port),Math.max(1,remaining(deadline)/(count-i)));
                    socket.setSoTimeout(remaining(deadline));scope.check();return socket;
                } catch(IOException e) { socket.close(); if(i==count-1)throw e; }
            }
            throw new IOException();
        }
        private void http(Socket socket,Endpoint endpoint,TargetInput target,JSONObject result,JSONObject timing,long deadline) throws IOException,JSONException {
            long start=System.nanoTime();
            socket.getOutputStream().write(("GET "+endpoint.path+" HTTP/1.1\r\nHost: "+endpoint.authority+"\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            try {
            java.io.PushbackInputStream in=new java.io.PushbackInputStream(socket.getInputStream(),1);
            socket.setSoTimeout(remaining(deadline));int first=in.read();
            if(first<0)throw new BadHeaders();
            timing.put("ttfb_ms",elapsed(start));in.unread(first);
            // All informational and final blocks share one byte/line allowance and
            // the original target deadline. Only 101 terminates a 1xx sequence.
            int[] budget={32768};
            int lines=0,interims=0,code;
            String status;
            while(true) {
                status=line(in,8192,budget,socket,deadline);
                if(!status.matches("HTTP/1\\.[01] [1-5][0-9][0-9]( [\\x20-\\x7e]*)?"))throw new BadHeaders();
                code=Integer.parseInt(status.substring(9,12));
                while(true) {
                    String header=line(in,8192,budget,socket,deadline);if(header.isEmpty())break;
                    if(++lines>256||!header.matches("[!#$%&'*+.^_`|~0-9A-Za-z-]+:.*"))throw new BadHeaders();
                }
                if(code>=200||code==101)break;
                if(++interims>8)throw new BadHeaders();
            }
            JSONObject details=new JSONObject().put("protocol",status.substring(0,8)).put("status_code",code).put("stage_timing",timing);
            int expected=target.expectedStatus()==null?200:target.expectedStatus();
            details.put("expected_status",expected);
            result.put("status",code==expected?"healthy":"unreachable");
            if(code!=expected) result.put("error_code","unexpected_status");
            result.put("details",details);
            } catch(SocketTimeoutException e){throw e;}
              catch(IOException e){remaining(deadline);throw new BadHeaders();}
        }
        private void checkCancelled() throws TransportException {
            if(cancelled.get()) throw TransportException.of(TransportException.Kind.CANCELLED);
        }
    }
    private static boolean isTls(CheckKind kind) {
        return kind==CheckKind.HTTPS||kind==CheckKind.SMTPS||kind==CheckKind.IMAPS||kind==CheckKind.POP3S;
    }
    private static String tlsError(javax.net.ssl.SSLException exception) {
        Throwable cause=exception;
        for(int i=0;cause!=null&&i<16;i++,cause=cause.getCause())
            if(cause instanceof java.security.cert.CertPathValidatorException)return "tls_untrusted";
        // Provider-specific exception text is neither portable classification nor safe output.
        return "tls_handshake_failed";
    }
    private static void tlsDetails(javax.net.ssl.SSLSocket socket,JSONObject details) throws IOException,JSONException {
        javax.net.ssl.SSLSession session=socket.getSession();
        java.security.cert.X509Certificate cert=(java.security.cert.X509Certificate)session.getPeerCertificates()[0];
        String subject=cert.getSubjectX500Principal().getName();
        if(subject.length()>4096)throw new javax.net.ssl.SSLException("Certificate metadata exceeds limit");
        details.put("tls_version",session.getProtocol()).put("cipher_suite",session.getCipherSuite())
            .put("certificate_subject",subject).put("certificate_expires_at",cert.getNotAfter().toInstant().toString());
    }
    private static boolean greeting(Socket socket,CheckKind kind,long deadline) throws IOException {
        InputStream in=socket.getInputStream();int[] budget={4096};
        try {
            for(int i=0;i<8;i++) {
                int before=budget[0];
                String text=line(in,512,budget,socket,deadline,kind==CheckKind.SSH&&i==0);
                switch(kind) {
                    case SSH:
                        // Count the actual ending; only SSH 2.0 permits prelines.
                        if(text.startsWith("SSH-"))return before-budget[0]<=255
                            &&(i==0||text.startsWith("SSH-2.0-"))&&text.matches("SSH-(2\\.0|1\\.99)-[!-~]+( [ -~]*)?");
                        break;
                    case SMTP:case SUBMISSION:case SMTPS:
                        if(text.equals("220")||text.startsWith("220 "))return true;
                        if(!text.startsWith("220-"))return false;
                        break;
                    case IMAP:case IMAPS:return imapGreetingToken(text,"* OK")||imapGreetingToken(text,"* PREAUTH");
                    case POP3:case POP3S:return text.equals("+OK")||text.startsWith("+OK ");
                    default:return false;
                }
            }
        } catch(SocketTimeoutException e){throw e;}
          catch(IOException e){remaining(deadline);return false;}
        return false;
    }
    private static boolean imapGreetingToken(String text,String prefix) {
        if(text.length()<prefix.length())return false;
        for(int i=0;i<prefix.length();i++) {
            char value=text.charAt(i);
            if(value>='a'&&value<='z')value=(char)(value-'a'+'A');
            if(value!=prefix.charAt(i))return false;
        }
        return text.length()==prefix.length()||text.charAt(prefix.length())==' ';
    }
    // A worker may not yet be waiting for another job when its last result is
    // published. Buffer that handoff, but never admit more than two lookups
    // (including those still running after cancellation) across all calls.
    static class DnsPool extends ThreadPoolExecutor {
        private static final int LIMIT=2;
        private final Semaphore slots=new Semaphore(LIMIT);

        DnsPool() {
            super(LIMIT,LIMIT,30,TimeUnit.SECONDS,new ArrayBlockingQueue<>(LIMIT),DAEMONS);
            allowCoreThreadTimeOut(true);
        }

        Lookup lookup(Callable<InetAddress[]> query) throws Capacity {
            Lookup task=new Lookup(query);
            if(!slots.tryAcquire())throw new Capacity();
            try {execute(task);}
            catch(java.util.concurrent.RejectedExecutionException e){slots.release();throw new Capacity();}
            return task;
        }

        final class Lookup extends FutureTask<InetAddress[]> {
            private final CountDownLatch retired=new CountDownLatch(1);
            Lookup(Callable<InetAddress[]> query){super(query);}
            @Override public void run() {
                try {super.run();}
                finally {
                    // done() can run on the cancelling thread before native DNS exits.
                    slots.release();
                    retired.countDown();
                }
            }
        }
    }
    private InetAddress[] resolve(String host,Scope scope) throws IOException {
        scope.check();
        DnsPool.Lookup future=DNS.lookup(()->{scope.check();return resolver.resolve(host);});
        try {
            while(!future.retired.await(Math.min(25,remaining(scope.deadline)),TimeUnit.MILLISECONDS)) {
                scope.check();
            }
            scope.check();
            InetAddress[] values=future.get();
            if(values==null||values.length==0||values.length>64)throw new IOException();
            for(InetAddress value:values)if(value==null)throw new IOException();
            return values.clone();
        } catch(InterruptedException e){Thread.currentThread().interrupt();throw new IOException();}
          catch(java.util.concurrent.ExecutionException e){throw new IOException();}
        finally {future.cancel(true);}
    }
    /** A watchdog captures this target, never the mutable next target. Only raw socket
     * close runs on watchdog/cancel threads: TLS close_notify cannot stall them. */
    private static final class Scope {
        final long deadline;
        final java.util.concurrent.atomic.AtomicBoolean stopped=new java.util.concurrent.atomic.AtomicBoolean();
        volatile boolean expired;
        private boolean closed;
        private Socket raw;
        Scope(long deadline){this.deadline=deadline;}
        synchronized void own(Socket socket) throws IOException {
            if(closed||System.nanoTime()>=deadline){closeRaw(socket);throw new SocketTimeoutException();}
            raw=socket;
        }
        synchronized void check() throws IOException {
            remaining(deadline);if(closed)throw new IOException();
        }
        void expire(){expired=true;close();}
        void close(){stopped.set(true);Socket socket;synchronized(this){closed=true;socket=raw;raw=null;}closeRaw(socket);}
    }
    private static void closeRaw(Socket socket){if(socket!=null)try{socket.close();}catch(IOException ignored){}}
    private static JSONObject base(TargetInput target) throws JSONException {
        return new JSONObject().put("kind",target.kind().wireValue()).put("address",target.address()).put("started_at",Instant.now().toString());
    }
    private static final class Capacity extends IOException {}
    private static final class BadEndpoint extends Exception {}
    private static final class BadHeaders extends IOException {}
    private static final class Endpoint {
        final String host,path,authority; final int port;
        Endpoint(String host,int port,String path,String authority) {this.host=host;this.port=port;this.path=path;this.authority=authority;}
    }
    private static Endpoint endpoint(TargetInput target) throws BadEndpoint {
        String address=target.address();
        for(int i=0;i<address.length();i++) if(address.charAt(i)<=32||address.charAt(i)>=127)throw new BadEndpoint();
        if(address.toLowerCase(java.util.Locale.ROOT).matches(".*%(0[0-9a-f]|1[0-9a-f]|7f).*"))throw new BadEndpoint();
        try {
            boolean http=target.kind().supportsExpectedStatus();
            String authority=address;
            // DNS accepts an IPv6 literal, while connect targets require [IPv6]:port.
            if(target.kind()==CheckKind.DNS&&address.indexOf(':')>=0&&!address.startsWith("["))authority="["+address+"]";
            URI uri=new URI(http?address:"probe://"+authority);
            if(http&&!target.kind().wireValue().equals(uri.getScheme()))throw new BadEndpoint();
            if(uri.getHost()==null||uri.getRawUserInfo()!=null||uri.getRawFragment()!=null)throw new BadEndpoint();
            if(!http&&((uri.getRawPath()!=null&&!uri.getRawPath().isEmpty())||uri.getRawQuery()!=null))throw new BadEndpoint();
            String host=uri.getHost(); if(host.startsWith("["))host=host.substring(1,host.length()-1);
            if(host.contains("%")||host.isEmpty())throw new BadEndpoint();
            int port=uri.getPort();
            if(port==-1)port=switch(target.kind()) {case HTTP->80;case HTTPS->443;case SSH->22;case SMTP->25;case SUBMISSION->587;case SMTPS->465;case IMAP->143;case IMAPS->993;case POP3->110;case POP3S->995;case DNS->53;default->-1;};
            if(port<1||port>65535||uri.getRawAuthority().endsWith(":"))throw new BadEndpoint();
            String path=uri.getRawPath();if(path==null||path.isEmpty())path="/";
            if(uri.getRawQuery()!=null)path+="?"+uri.getRawQuery();
            return new Endpoint(host,port,path,uri.getRawAuthority());
        }catch(java.net.URISyntaxException|IllegalArgumentException e){throw new BadEndpoint();}
    }
    private static int remaining(long deadline) throws SocketTimeoutException {
        long nanos=deadline-System.nanoTime();if(nanos<=0)throw new SocketTimeoutException();
        return (int)Math.min(Integer.MAX_VALUE,Math.max(1,(nanos+999_999)/1_000_000));
    }
    private static String line(InputStream in,int max,int[] budget,Socket socket,long deadline) throws IOException {
        return line(in,max,budget,socket,deadline,false);
    }
    private static String line(InputStream in,int max,int[] budget,Socket socket,long deadline,boolean sshCompatibilityLF) throws IOException {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();boolean cr=false;int consumed=0;
        while(consumed++<max&&budget[0]>0) {
            socket.setSoTimeout(remaining(deadline));int b=in.read();if(b<0)throw new BadHeaders();budget[0]--;
            if(cr) {if(b!='\n')throw new BadHeaders();return new String(bytes.toByteArray(),StandardCharsets.US_ASCII);}
            if(b=='\n'&&sshCompatibilityLF) {
                String text=new String(bytes.toByteArray(),StandardCharsets.US_ASCII);
                if(text.startsWith("SSH-1.99-"))return text;
                throw new BadHeaders();
            }
            if(b=='\r')cr=true;else {if(b<32&&b!='\t'||b==127||b=='\n')throw new BadHeaders();bytes.write(b);}
        }
        throw new BadHeaders();
    }
    private static void failure(JSONObject result,String code) throws JSONException {
        result.remove("details"); result.put("status","unreachable").put("error_code",code);
    }
    private static long elapsed(long start) { return Math.max(0,(System.nanoTime()-start)/1_000_000); }
}
