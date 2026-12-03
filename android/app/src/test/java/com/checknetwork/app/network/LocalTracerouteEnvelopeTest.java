package com.checknetwork.app.network;

import static org.junit.Assert.*;
import com.checknetwork.app.core.*;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.SSLSocketFactory;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Full production transport/serialization/parser; only DNS and observations are synthetic. */
@RunWith(RobolectricTestRunner.class)
public final class LocalTracerouteEnvelopeTest {
    private static final String LONGEST_V6 = "2001:db88:aaaa:bbbb:cccc:dddd:eeee:ffff";

    @Test public void originalResponsiveIpv6MaximumRemainsParserValid() throws Exception {
        maximum("original-v6", "2001:db8:aaaa:bbbb:cccc:dddd:eeee:ffff", 253,
            NativeTraceProbe.Correlation.KERNEL_TUPLE, 0, 0, 0);
    }

    @Test public void longestIpv6TupleMaximumAdmittedHostsAndScopeRetainEveryFact() throws Exception {
        maximum("longest-v6-tuple", LONGEST_V6, ContractLimits.MAX_STRING_CHARS,
            NativeTraceProbe.Correlation.KERNEL_TUPLE, Integer.MAX_VALUE, 113, 15);
    }

    @Test public void longestIpv6NonceMaximumAdmittedHostsAndScopeRetainEveryFact() throws Exception {
        maximum("longest-v6-nonce", LONGEST_V6, ContractLimits.MAX_STRING_CHARS,
            NativeTraceProbe.Correlation.NONCE, Integer.MAX_VALUE, 113, 16);
    }

    @Test public void longestDnsNamesAndIpv4MaximumRemainParserValid() throws Exception {
        maximum("ipv4-control", "192.168.100.100", 253,
            NativeTraceProbe.Correlation.KERNEL_TUPLE, 0, 113, 15);
    }

    private static String host(int index, int length) {
        String prefix = String.format(java.util.Locale.ROOT, "t%02d.", index);
        int body = length - prefix.length() - ".invalid".length();
        // DNS-sized labels; 253 is a valid maximum DNS name, while 4096 exercises
        // the actual current request/URI admission bound with an injected resolver.
        return prefix + ("a".repeat(62) + ".").repeat(body / 63)
            + "a".repeat(body % 63) + ".invalid";
    }

    private static void maximum(String name, String ip, int hostLength,
                                NativeTraceProbe.Correlation correlation,
                                int scope, int hopErrno, int quoted) throws Exception {
        if(name.startsWith("longest-v6")) assertEquals(39, ip.length());
        InetAddress chosen = InetAddress.getByName(ip);
        AtomicInteger resolutions = new AtomicInteger(), probes = new AtomicInteger();
        Set<Integer> ports = new HashSet<>();
        ReportRequest.Builder builder = ReportRequest.topologyBuilder().timeoutMs(30000);
        for(int target = 0; target < 20; target++) {
            String address = host(target, hostLength);
            assertEquals(hostLength, address.length());
            assertEquals(address, LocalTraceroute.host(address));
            builder.addTarget(TargetInput.builder(CheckKind.TRACEROUTE, address).attempts(10).build());
        }
        LocalProbeTransport transport = new LocalProbeTransport(address -> {
            assertEquals(host(resolutions.getAndIncrement(), hostLength), address);
            return new InetAddress[]{chosen};
        }, (SSLSocketFactory)SSLSocketFactory.getDefault(), 60000, (address, port, ttl, wait, cancelled) -> {
            assertSame(chosen, address);
            assertEquals(probes.getAndIncrement() % 30 + 1, ttl);
            assertTrue(port >= 33434 && port <= 63433);
            assertTrue(ports.add(port));
            assertTrue(wait > 0 && wait <= 250);
            assertFalse(cancelled.get());
            // Real ICMP6 Time Exceeded/EHOSTUNREACH and destination Port
            // Unreachable/ECONNREFUSED. Scope uses the largest admitted int;
            // tuple correlation uses the longest incomplete nonce prefix.
            boolean reached = ttl == 30;
            return new NativeTraceProbe.Observation(reached ? NativeTraceProbe.Status.REACHED : NativeTraceProbe.Status.HOP,
                ip, scope, 1234567, reached ? 111 : hopErrno, 3, reached ? 1 : 3,
                reached ? 4 : 0, correlation, quoted);
        });
        LocalProbeTransport.Response response = transport.newCall(builder.build()).execute();
        assertEquals(20, resolutions.get());
        assertEquals(6000, probes.get());
        assertEquals(6000, ports.size());
        String raw = response.rawJson();
        Report parsed = ReportParser.parse(raw);
        assertEquals(response.report().id(), parsed.id());
        JSONObject report = new JSONObject(raw);
        int chars = stringChars(report);
        assertTrue("aggregate string chars=" + chars, chars <= ContractLimits.MAX_REPORT_STRING_CHARS);
        assertTrue(raw.getBytes(StandardCharsets.UTF_8).length <= ContractLimits.MAX_TRANSPORT_BYTES);
        JSONArray results = report.getJSONArray("results");
        assertEquals(20, results.length());
        int attempts = 0, nodes = 0, links = 0, representativeNodes = 0, representativeLinks = 0;
        for(int target = 0; target < results.length(); target++) {
            JSONObject result = results.getJSONObject(target);
            assertEquals(host(target, hostLength), result.getString("address"));
            assertEquals("healthy", result.getString("status"));
            JSONObject details = result.getJSONObject("details");
            assertEquals(10, details.getInt("attempts_total"));
            assertEquals(10, details.getInt("attempts_reached"));
            assertEquals(0, details.getInt("attempts_failed"));
            assertEquals(0, details.getInt("attempts_execution_failed"));
            JSONArray routes = details.getJSONArray("attempts");
            assertEquals(10, routes.length());
            assertEquals(routes.getJSONObject(0).getJSONObject("topology").toString(), details.getJSONObject("topology").toString());
            representativeNodes += details.getJSONObject("topology").getJSONArray("nodes").length();
            representativeLinks += details.getJSONObject("topology").getJSONArray("links").length();
            Set<String> targetIds = new HashSet<>();
            for(int attempt = 0; attempt < routes.length(); attempt++) {
                attempts++;
                JSONObject route = routes.getJSONObject(attempt);
                assertEquals(attempt + 1, route.getInt("attempt"));
                assertEquals("healthy", route.getString("status"));
                assertFalse(route.has("error_code"));
                String message = route.getString("message");
                assertTrue(message.length() <= ContractLimits.MAX_STRING_CHARS);
                assertTrue(message.contains(correlation + "=30"));
                JSONObject topology = route.getJSONObject("topology");
                assertTrue(topology.getBoolean("reached"));
                JSONArray routeNodes = topology.getJSONArray("nodes"), routeLinks = topology.getJSONArray("links");
                assertEquals(31, routeNodes.length());
                assertEquals(30, routeLinks.length());
                nodes += routeNodes.length(); links += routeLinks.length();
                for(int ttl = 0; ttl <= 30; ttl++) {
                    JSONObject node = routeNodes.getJSONObject(ttl);
                    assertTrue("occurrence identity must not collapse across attempts", targetIds.add(node.getString("id")));
                    assertEquals(ttl, node.getInt("hop"));
                    assertEquals("healthy", node.getString("status"));
                    assertEquals(ttl == 0 ? "local" : ip, node.getString("address"));
                    if(ttl == 0) { assertFalse(node.has("latency_ms")); continue; }
                    assertEquals(1.234567, node.getDouble("latency_ms"), 0.00000001);
                    JSONObject link = routeLinks.getJSONObject(ttl - 1);
                    assertEquals(routeNodes.getJSONObject(ttl - 1).getString("id"), link.getString("from"));
                    assertEquals(node.getString("id"), link.getString("to"));
                    assertEquals("healthy", link.getString("status"));
                    String fact = "ttl=" + ttl + ":" + (ttl == 30 ? "REACHED" : "HOP")
                        + ",o=3,t=" + (ttl == 30 ? 1 : 3) + ",c=" + (ttl == 30 ? 4 : 0)
                        + ",e=" + (ttl == 30 ? 111 : hopErrno) + ",s=" + scope + ",q=" + quoted + "," + correlation + ";";
                    assertTrue("missing observation: " + fact, message.contains(fact));
                }
            }
        }
        assertEquals(200, attempts); assertEquals(6200, nodes); assertEquals(6000, links);
        assertEquals(620, representativeNodes); assertEquals(600, representativeLinks);
        System.out.println("ENVELOPE " + name + " bytes=" + raw.getBytes(StandardCharsets.UTF_8).length
            + " string_chars=" + chars + " attempts=" + attempts + " nodes=" + nodes + " links=" + links
            + " representative_nodes=" + representativeNodes + " representative_links=" + representativeLinks);
        String output = System.getProperty("envelope.output");
        if(output != null) {
            Path file = Path.of(output, name + ".json");
            Files.createDirectories(file.getParent()); Files.writeString(file, raw);
        }
    }

    private static int stringChars(Object value) throws Exception {
        if(value instanceof String) return ((String)value).length();
        int count = 0;
        if(value instanceof JSONObject) {
            JSONObject object = (JSONObject)value;
            java.util.Iterator<String> keys = object.keys();
            while(keys.hasNext()) count += stringChars(object.get(keys.next()));
        } else if(value instanceof JSONArray) {
            JSONArray array = (JSONArray)value;
            for(int i = 0; i < array.length(); i++) count += stringChars(array.get(i));
        }
        return count;
    }
}
