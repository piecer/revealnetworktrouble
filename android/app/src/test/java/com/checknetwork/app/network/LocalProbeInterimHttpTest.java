package com.checknetwork.app.network;

import static org.junit.Assert.*;
import static com.checknetwork.app.network.LocalProbeTransportTest.*;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.ReportRequest;
import com.checknetwork.app.core.TargetInput;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalProbeInterimHttpTest {
    private static final String CONTINUE="HTTP/1.1 100 Continue\r\n\r\n";
    private static final String HINTS="HTTP/1.1 103 Early Hints\r\nLink: SECRET\r\n\r\n";
    private static JSONObject exchange(String response,int expected) throws Exception {
        try(Server server=new Server(socket->{
            headers(socket);
            socket.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().flush();
        })) {
            ReportRequest request=ReportRequest.builder().timeoutMs(2000).addTarget(
                TargetInput.builder(CheckKind.HTTP,"http://127.0.0.1:"+server.port()).expectedStatus(expected).build()).build();
            return new JSONObject(new LocalProbeTransport().newCall(request).execute().rawJson()).getJSONArray("results").getJSONObject(0);
        }
    }
    private static void readFailure(JSONObject result) throws Exception {
        assertEquals("unreachable",result.getString("status"));
        assertEquals("response_read_failed",result.getString("error_code"));
        assertFalse(result.has("details"));
        assertFalse(result.toString().contains("SECRET"));
    }
    @Test public void continueAndEarlyHintsAreSkippedBeforeFinal200() throws Exception {
        JSONObject result=exchange(CONTINUE+HINTS+"HTTP/1.1 200 OK\r\n\r\n",200);
        assertEquals("healthy",result.getString("status"));
        assertEquals(200,result.getJSONObject("details").getInt("status_code"));
        assertFalse(result.toString().contains("SECRET"));
    }
    @Test public void earlyHintsDoNotHideFinal503() throws Exception {
        JSONObject result=exchange(HINTS+"HTTP/1.1 503 Busy\r\n\r\n",200);
        assertEquals("unexpected_status",result.getString("error_code"));
        assertEquals(503,result.getJSONObject("details").getInt("status_code"));
    }
    @Test public void interimOnlyEofCannotSatisfyExpected100() throws Exception {
        readFailure(exchange(CONTINUE,100));
    }
    @Test public void eightInterimsAreAcceptedButNinthIsRejected() throws Exception {
        assertEquals("healthy",exchange(CONTINUE.repeat(8)+"HTTP/1.1 200 OK\r\n\r\n",200).getString("status"));
        readFailure(exchange(CONTINUE.repeat(9)+"HTTP/1.1 200 OK\r\n\r\n",200));
    }
    private static String paddedBlock(String status,int bytes) {
        StringBuilder result=new StringBuilder(status+"\r\n");
        int remaining=bytes-result.length()-2;
        while(remaining>0) {
            int line=Math.min(8000,remaining);
            if(remaining-line>0&&remaining-line<5)line-=5;
            if(line<5)throw new AssertionError("invalid test header budget");
            result.append("X: ").append("a".repeat(line-5)).append("\r\n");remaining-=line;
        }
        result.append("\r\n");assertEquals(bytes,result.length());return result.toString();
    }
    @Test public void byteBudgetIsSharedAcrossInterimAndFinalHeaders() throws Exception {
        String interim=paddedBlock("HTTP/1.1 103 Early Hints",16000);
        assertEquals("healthy",exchange(interim+paddedBlock("HTTP/1.1 200 OK",16768),200).getString("status"));
        readFailure(exchange(interim+paddedBlock("HTTP/1.1 200 OK",16769),200));
    }
    @Test public void headerLineBudgetIsSharedAcrossBlocks() throws Exception {
        String interim="HTTP/1.1 103 Early Hints\r\n"+"X: a\r\n".repeat(128)+"\r\n";
        assertEquals("healthy",exchange(interim+"HTTP/1.1 200 OK\r\n"+"X: a\r\n".repeat(128)+"\r\n",200).getString("status"));
        readFailure(exchange(interim+"HTTP/1.1 200 OK\r\n"+"X: a\r\n".repeat(129)+"\r\n",200));
    }
    @Test public void switchingProtocolsIsTerminalWithoutReadingUpgradeData() throws Exception {
        try(Server server=new Server(socket->{
            headers(socket);
            socket.getOutputStream().write((HINTS+"HTTP/1.1 101 Switching Protocols\r\nUpgrade: owned\r\nConnection: Upgrade\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().flush();
            assertEquals(-1,socket.getInputStream().read());
        })) {
            ReportRequest request=ReportRequest.builder().timeoutMs(500).addTarget(
                TargetInput.builder(CheckKind.HTTP,"http://127.0.0.1:"+server.port()).expectedStatus(101).build()).build();
            JSONObject result=new JSONObject(new LocalProbeTransport().newCall(request).execute().rawJson()).getJSONArray("results").getJSONObject(0);
            assertEquals("healthy",result.getString("status"));assertEquals(101,result.getJSONObject("details").getInt("status_code"));
        }
    }
    @Test public void interimResponsesCannotResetTargetDeadline() throws Exception {
        try(Server server=new Server(socket->{
            headers(socket);
            socket.getOutputStream().write(CONTINUE.getBytes(StandardCharsets.US_ASCII));socket.getOutputStream().flush();
            Thread.sleep(125);
            socket.getOutputStream().write(HINTS.getBytes(StandardCharsets.US_ASCII));socket.getOutputStream().flush();
            assertEquals(-1,socket.getInputStream().read());
        })) {
            long start=System.nanoTime();
            JSONObject result=result(new LocalProbeTransport(),CheckKind.HTTP,"http://127.0.0.1:"+server.port(),250);
            assertEquals("timeout",result.getString("error_code"));assertFalse(result.has("details"));
            assertTrue((System.nanoTime()-start)/1000000<800);
        }
    }
}
