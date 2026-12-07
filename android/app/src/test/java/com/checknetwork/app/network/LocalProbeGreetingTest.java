package com.checknetwork.app.network;

import static org.junit.Assert.*;
import static com.checknetwork.app.network.LocalProbeTransportTest.*;
import com.checknetwork.app.core.*;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalProbeGreetingTest {
    static JSONObject greeting(CheckKind kind,String greeting) throws Exception {
        try(Server server=new Server(s->{s.getOutputStream().write(greeting.getBytes(java.nio.charset.StandardCharsets.US_ASCII));s.getOutputStream().flush();assertEquals(-1,s.getInputStream().read());})) {
            JSONObject r=result(new LocalProbeTransport(),kind,"127.0.0.1:"+server.port(),1000);
            assertFalse(r.toString().contains("SECRET"));return r;
        }
    }
    @Test public void serverFirstServicesReadOnlyVerifyStrictPositiveGrammar() throws Exception {
        for(CheckKind kind:new CheckKind[]{CheckKind.SSH,CheckKind.SMTP,CheckKind.SUBMISSION,CheckKind.IMAP,CheckKind.POP3}) {
            String text=switch(kind){case SSH->"notice\r\nSSH-2.0-owned\r\n";case SMTP,SUBMISSION->"220-first\r\n220 ready\r\n";case IMAP->"* PREAUTH ready\r\n";default->"+OK ready\r\n";};
            JSONObject r=greeting(kind,text);assertEquals("healthy",r.getString("status"));assertEquals("server_greeting",r.getJSONObject("details").getString("verification_scope"));
        }
    }
    @Test public void sshCompatibilityFramingKeepsExactWireBounds() throws Exception {
        String prefix="SSH-1.99-";
        for(String ending:new String[]{"\r\n","\n"}) {
            for(String text:new String[]{prefix+"owned comment"+ending,prefix+"x".repeat(255-prefix.length()-ending.length())+ending}) {
                JSONObject r=greeting(CheckKind.SSH,text);
                assertEquals("healthy",r.getString("status"));
                assertEquals("server_greeting",r.getJSONObject("details").getString("verification_scope"));
            }
            String oversized=prefix+"x".repeat(256-prefix.length()-ending.length())+ending;
            assertEquals("degraded",greeting(CheckKind.SSH,oversized).getString("status"));
        }
    }
    @Test public void sshCompatibilityRejectsMalformedOrUnsupportedIdentification() throws Exception {
        for(String text:new String[]{"SSH-1.0-owned\r\n","SSH-1.99-\r\n","SSH-2.0-\r\n",
                "SSH-1.99-owned\u0000SECRET\r\n","SSH-2.0-owned\u0000SECRET\r\n",
                "notice\r\nSSH-1.99-owned\r\n","SSH-2.0-owned\n"}) {
            JSONObject r=greeting(CheckKind.SSH,text);
            assertEquals("degraded",r.getString("status"));
            assertEquals("service_greeting_unverified",r.getString("error_code"));
            assertFalse(r.has("details"));
        }
    }
    @Test public void imapGreetingAtomsAreAsciiCaseInsensitive() throws Exception {
        for(String text:new String[]{"* ok ready\r\n","* PreAuth ready\r\n"}) {
            JSONObject r=greeting(CheckKind.IMAP,text);
            assertEquals("healthy",r.getString("status"));
            assertEquals("server_greeting",r.getJSONObject("details").getString("verification_scope"));
        }
        for(String text:new String[]{"* okay rejected\r\n","* preauthenticated rejected\r\n","* bye rejected\r\n"}) {
            assertEquals("degraded",greeting(CheckKind.IMAP,text).getString("status"));
        }
    }
    @Test public void smtpBareTerminalReplyIsAcceptedWithoutRelaxingFraming() throws Exception {
        for(CheckKind kind:new CheckKind[]{CheckKind.SMTP,CheckKind.SUBMISSION}) {
            for(String text:new String[]{"220\r\n","220-mail.example ready\r\n220\r\n"}) {
                JSONObject r=greeting(kind,text);
                assertEquals("healthy",r.getString("status"));
                assertEquals("server_greeting",r.getJSONObject("details").getString("verification_scope"));
            }
            for(String text:new String[]{"220\n","2200\r\n","220-mail.example ready\r\n221\r\n"}) {
                assertEquals("degraded",greeting(kind,text).getString("status"));
            }
        }
    }
    @Test public void negativesFramingAndBudgetsNeverClaimServiceHealth() throws Exception {
        for(String text:new String[]{"220 SECRET\n","221 SECRET\r\n","220-wait\r\n221 SECRET\r\n","220 "+"X".repeat(507)+"\r\n","220-"+"X".repeat(506)+"\r\n".repeat(1)+("220-"+"X".repeat(506)+"\r\n").repeat(7)+"220 OK\r\n"}) {
            JSONObject r=greeting(CheckKind.SMTP,text);assertEquals("degraded",r.getString("status"));assertEquals("service_greeting_unverified",r.getString("error_code"));assertFalse(r.has("details"));
        }
        for(String text:new String[]{"* OKAY SECRET\r\n","* BYE SECRET\r\n"})assertEquals("degraded",greeting(CheckKind.IMAP,text).getString("status"));
        assertEquals("degraded",greeting(CheckKind.POP3,"+OKAY SECRET\r\n").getString("status"));
        assertEquals("degraded",greeting(CheckKind.SSH,"SSH-1.0-SECRET\r\n").getString("status"));
    }
    @Test public void exact512ByteLinesAndEightLinesAreAccepted() throws Exception {
        String continuation="220-"+"X".repeat(506)+"\r\n";
        assertEquals("healthy",greeting(CheckKind.SMTP,continuation.repeat(7)+"220 "+"X".repeat(506)+"\r\n").getString("status"));
    }
    @Test public void ssh255ByteIdentificationIncludingCrlfIsVerified() throws Exception {
        String identification="SSH-2.0-"+"x".repeat(245)+"\r\n";
        assertEquals(255,identification.getBytes(java.nio.charset.StandardCharsets.US_ASCII).length);
        JSONObject r=greeting(CheckKind.SSH,identification);
        assertEquals("healthy",r.getString("status"));
        assertEquals("server_greeting",r.getJSONObject("details").getString("verification_scope"));
    }
    @Test public void ssh256ByteIdentificationIncludingCrlfIsUnverified() throws Exception {
        String identification="SSH-2.0-"+"x".repeat(246)+"\r\n";
        assertEquals(256,identification.getBytes(java.nio.charset.StandardCharsets.US_ASCII).length);
        JSONObject r=greeting(CheckKind.SSH,identification);
        assertEquals("degraded",r.getString("status"));
        assertEquals("service_greeting_unverified",r.getString("error_code"));
        assertFalse(r.has("details"));
    }
    @Test public void sshIdentificationLimitPreservesGenericPreambleBudgets() throws Exception {
        String preamble="p".repeat(510)+"\r\n";
        String identification="SSH-2.0-"+"x".repeat(245)+"\r\n";
        assertEquals("healthy",greeting(CheckKind.SSH,preamble.repeat(7)+identification).getString("status"));
        JSONObject r=greeting(CheckKind.SSH,preamble.repeat(8)+identification);
        assertEquals("degraded",r.getString("status"));
        assertEquals("service_greeting_unverified",r.getString("error_code"));
        assertFalse(r.has("details"));
    }
    @Test public void slowGreetingIsBoundByWholeTargetBudget() throws Exception {
        try(Server server=new Server(s->{try{for(int i=0;i<100;i++){s.getOutputStream().write('2');s.getOutputStream().flush();Thread.sleep(20);}}catch(java.io.IOException expected){}})) {
            long start=System.nanoTime();JSONObject r=result(new LocalProbeTransport(),CheckKind.SMTP,"127.0.0.1:"+server.port(),150);
            assertEquals("timeout",r.getString("error_code"));assertTrue((System.nanoTime()-start)/1000000<800);
        }
    }
}
