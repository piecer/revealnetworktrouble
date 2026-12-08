import com.checknetwork.app.network.NativeTraceProbe;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Fresh JVM test: never competes with Robolectric's native-library classloader. */
public final class TraceJniSmoke {
    static void check(boolean value, String description) {
        if (!value) throw new AssertionError(description);
    }
    static void presendRoundTrip() throws Exception {
        var nativeProbe = NativeTraceProbe.class.getDeclaredMethod("nativeProbe", byte[].class,
            int.class, int.class, int.class, AtomicBoolean.class);
        var decode = NativeTraceProbe.class.getDeclaredMethod("decode", String[].class);
        nativeProbe.setAccessible(true); decode.setAccessible(true);
        for (int size : new int[] {4,16}) {
            byte[] bytes = new byte[size]; if(size==4) bytes[0]=127; bytes[size-1]=1;
            try (DatagramSocket sink = new DatagramSocket(new InetSocketAddress(InetAddress.getByAddress(bytes),0))) {
                // This JVM alone loads production core/JNI linked with delayed
                // setsockopt and a fail-on-send guard; no fabricated observation.
                String[] fields = (String[])nativeProbe.invoke(null, bytes, sink.getLocalPort(), 1, 10, new AtomicBoolean());
                check(java.util.Arrays.equals(fields, new String[]{"9","","0","-1","0","0","0","0","0","0"}),
                    "generic JNI ten-field serialization: " + java.util.Arrays.toString(fields));
                var result = (NativeTraceProbe.Observation)decode.invoke(null, (Object)fields);
                check(result.status().name().equals("NOT_SENT"), "unsent status decode: " + result);
                check(result.address().isEmpty() && result.rttNanos()==-1 && result.scopeId()==0,
                    "no address/RTT/scope: " + result);
                check(result.errno()==0 && result.origin()==0 && result.type()==0 && result.code()==0
                    && result.correlation()==NativeTraceProbe.Correlation.NONE && result.quotedBytes()==0,
                    "no packet facts: " + result);
                sink.setSoTimeout(30);
                try { sink.receive(new DatagramPacket(new byte[32],32)); throw new AssertionError("unsent packet received"); }
                catch (java.net.SocketTimeoutException expected) { /* no send */ }
                System.out.println("JNI pre-send deadline IPv" + (size==4?4:6) + " ten-field roundtrip " + result);
            }
        }
    }
    public static void main(String[] args) throws Exception {
        if (args.length == 1 && args[0].equals("presend")) {
            presendRoundTrip();
            return;
        }
        if (args.length == 1 && args[0].equals("unavailable")) {
            var result = NativeTraceProbe.probe(InetAddress.getByAddress(new byte[] {127,0,0,1}),33434,1,100,new AtomicBoolean());
            check(result.status() == NativeTraceProbe.Status.UNSUPPORTED,result.toString());
            System.out.println("JNI missing-library failure is typed UNSUPPORTED: PASS");
            return;
        }
        for (int size : new int[] {4,16}) {
            byte[] bytes = new byte[size]; if(size==4) bytes[0]=127; bytes[size-1]=1;
            InetAddress address = InetAddress.getByAddress(bytes);
            int port;
            try (DatagramSocket reserve = new DatagramSocket(new InetSocketAddress(address,0))) { port=reserve.getLocalPort(); }
            var result = NativeTraceProbe.probe(address,port,1,250,new AtomicBoolean());
            check(result.status()==NativeTraceProbe.Status.REACHED,result.toString());
            check(result.correlation()==NativeTraceProbe.Correlation.NONCE && result.quotedBytes()==16,result.toString());
            check(result.rttNanos()>=0 && InetAddress.getByName(result.address()).equals(address),result.toString());
            System.out.println("JNI real loopback "+result);
            try (DatagramSocket sink = new DatagramSocket(new InetSocketAddress(address,0))) {
                AtomicBoolean stop = new AtomicBoolean();
                FutureTask<NativeTraceProbe.Observation> task = new FutureTask<>(() -> NativeTraceProbe.probe(address,sink.getLocalPort(),1,1000,stop));
                Thread worker = new Thread(task); worker.start();
                try {
                    sink.setSoTimeout(1500); sink.receive(new DatagramPacket(new byte[32],32)); stop.set(true);
                    check(task.get(750,TimeUnit.MILLISECONDS).status()==NativeTraceProbe.Status.CANCELLED,"JNI cancellation");
                } finally { stop.set(true); worker.join(1500); check(!worker.isAlive(),"native worker leaked"); }
                // At most three total calls; only proved pre-send expiry admits
                // another. Success still requires real TIMEOUT and one packet.
                SuccessorAdmission.run(address,sink.getLocalPort(),NativeTraceProbe::probe,
                    SuccessorAdmission.receiver(sink),System.out);
                check(NativeTraceProbe.probe(address,sink.getLocalPort(),1,40,new AtomicBoolean(true)).status()==NativeTraceProbe.Status.CANCELLED,"precancel");
                SuccessorAdmission.requireEmpty(SuccessorAdmission.receiver(sink),System.out,"precancel");
            }
        }
        System.out.println("JNI byte-address/typed-record/cancellation real loopback PASS");
    }
}
