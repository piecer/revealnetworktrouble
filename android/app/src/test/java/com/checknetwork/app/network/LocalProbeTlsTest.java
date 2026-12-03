package com.checknetwork.app.network;

import static org.junit.Assert.*;
import static com.checknetwork.app.network.LocalProbeTransportTest.*;
import com.checknetwork.app.core.*;
import java.io.*;
import java.net.*;
import java.security.KeyStore;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.*;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalProbeTlsTest {
    // Owned test CA and leaf (localhost DNS + 127.0.0.1 IP SAN), never installed globally.
    private static final String P12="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";
    static SSLContext context(boolean client) throws Exception {
        KeyStore keys=KeyStore.getInstance("PKCS12");
        keys.load(new ByteArrayInputStream(java.util.Base64.getDecoder().decode(P12)),"local-test-only".toCharArray());
        KeyManagerFactory km=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        km.init(keys,"local-test-only".toCharArray());
        KeyStore trust=KeyStore.getInstance(KeyStore.getDefaultType());trust.load(null,null);
        String alias=keys.aliases().nextElement();java.security.cert.Certificate[] chain=keys.getCertificateChain(alias);
        trust.setCertificateEntry("owned-ca",chain[chain.length-1]);
        TrustManagerFactory tm=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());tm.init(trust);
        SSLContext context=SSLContext.getInstance("TLS");context.init(client?null:km.getKeyManagers(),tm.getTrustManagers(),null);return context;
    }
    static LocalProbeTransport trusted() throws Exception {
        return new LocalProbeTransport(h->new InetAddress[]{InetAddress.getByName("127.0.0.1")},context(true).getSocketFactory(),60000);
    }
    static Peer tlsPeer(String response,AtomicInteger applicationBytes) throws Exception {
        SSLSocketFactory factory=context(false).getSocketFactory();
        return raw->{try(SSLSocket tls=(SSLSocket)factory.createSocket(raw,"localhost",raw.getPort(),false)) {
            tls.setUseClientMode(false);tls.setSoTimeout(2000);
            try {tls.startHandshake();
                if(response.startsWith("HTTP")){headers(tls);applicationBytes.incrementAndGet();}
                tls.getOutputStream().write(response.getBytes(java.nio.charset.StandardCharsets.US_ASCII));tls.getOutputStream().flush();
            }catch(SSLException expected) { /* untrusted and hostname-negative controls */ }
        }};
    }
    @Test public void trustedDnsAndIpSanVerifyBeforeSendingGet() throws Exception {
        for(String host:new String[]{"localhost","127.0.0.1"}) {
            AtomicInteger bytes=new AtomicInteger();
            try(Server server=new Server(tlsPeer("HTTP/1.1 200 OK\r\n\r\n",bytes))) {
                JSONObject r=result(trusted(),CheckKind.HTTPS,"https://"+host+":"+server.port(),2000);
                assertEquals(r.toString(),"healthy",r.getString("status"));
                assertEquals(1,bytes.get());assertTrue(r.getJSONObject("details").getJSONObject("stage_timing").has("tls_ms"));
                assertTrue(r.getJSONObject("details").getString("tls_version").startsWith("TLS"));
            }
        }
    }
    @Test public void untrustedAndTrustedWrongHostnameSendNoApplicationBytes() throws Exception {
        for(boolean untrusted:new boolean[]{true,false}) {
            AtomicInteger bytes=new AtomicInteger();
            try(Server server=new Server(tlsPeer("HTTP/1.1 200 OK\r\n\r\n",bytes))) {
                JSONObject r=result(untrusted?new LocalProbeTransport():trusted(),CheckKind.HTTPS,"https://"+(untrusted?"localhost":"wrong.local")+":"+server.port(),2000);
                assertEquals("unreachable",r.getString("status"));
                assertTrue(r.getString("error_code").startsWith("tls_"));assertFalse(r.has("details"));assertEquals(0,bytes.get());
            }
        }
    }
    @Test public void stalledHandshakeIsClosedByTargetDeadline() throws Exception {
        java.util.concurrent.CountDownLatch eof=new java.util.concurrent.CountDownLatch(1);
        try(Server server=new Server(s->{while(s.getInputStream().read()!=-1){}eof.countDown();})) {
            long start=System.nanoTime();JSONObject r=result(trusted(),CheckKind.HTTPS,"https://localhost:"+server.port(),150);
            assertEquals("timeout",r.getString("error_code"));assertTrue((System.nanoTime()-start)/1000000<800);
            assertTrue(eof.await(500,java.util.concurrent.TimeUnit.MILLISECONDS));
        }
    }
    @Test public void implicitTlsServicesVerifyGreetingAndCertificate() throws Exception {
        for(CheckKind kind:new CheckKind[]{CheckKind.SMTPS,CheckKind.IMAPS,CheckKind.POP3S}) {
            String greeting=kind==CheckKind.SMTPS?"220 ready\r\n":kind==CheckKind.IMAPS?"* OK ready\r\n":"+OK ready\r\n";
            try(Server server=new Server(tlsPeer(greeting,new AtomicInteger()))) {
                JSONObject r=result(trusted(),kind,"localhost:"+server.port(),2000);
                assertEquals("healthy",r.getString("status"));assertEquals("server_greeting",r.getJSONObject("details").getString("verification_scope"));
                assertTrue(r.getJSONObject("details").has("certificate_expires_at"));
            }
        }
    }
}
