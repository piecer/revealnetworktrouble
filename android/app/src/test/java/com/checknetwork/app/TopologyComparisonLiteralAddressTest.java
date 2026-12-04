package com.checknetwork.app;

import static org.junit.Assert.*;

import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.core.TopologyGraphModel;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/**
 * Parser-valid comparison controls plus a compiled-class no-network dependency contract.
 * Host InetAddress behavior does not reproduce Android's resolver/BlockGuard fallback;
 * these are not physical-device StrictMode or intercepted DNS-traffic measurements.
 */
@RunWith(RobolectricTestRunner.class)
public class TopologyComparisonLiteralAddressTest {
    @Test public void compiledModelAndLiteralParserHaveNoNetworkingReferences() throws Exception {
        assertNoNetworkingReferences(TopologyGraphModel.class);
        assertNoNetworkingReferences(Class.forName("com.checknetwork.app.core.GeoAddressPolicy"));
    }

    @Test public void malformedColonAndEmbeddedIpv4LabelsRemainOccurrenceScoped() throws Exception {
        String[] malformed = {
            ":", ":::", "1:", ":1", "1:2", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9",
            "1::2::3", "1:::2", "12345::1", "1:2:3:4:5:6:7::8", "2001:db8::g",
            "::ffff:999.1.1.1", "::ffff:192.0.2", "::ffff:192.0.2.1.5",
            "::ffff:192.0.2.1:", "::ffff:192.0.2.1::", "192.0.2.1::",
            "1:2:3:4:5:6:7:192.0.2.1", "1:2:3:4:5:192.0.2.1",
            "::ffff:192.000.2.1", "::ffff:192.0.2.01", "::ffff:0xc0.0.2.1",
            "::ffff:+192.0.2.1", "::ffff:192..2.1", "::ffff:192.0.2.1.",
            "999.1.1.1", "192.0.2.01", "127.1", "2130706433", "face", "example.test",
            "[2001:db8::1]", "fe80::1%eth0", "fe80::1%1", " 2001:db8::1", "2001:db8::1 ",
            "0".repeat(46), "1:".repeat(23)
        };
        for (String address : malformed) assertPair(address, address, false);
    }

    @Test public void privateAndDocumentationIpv4MappedAliasesShareOnlyTheirDisplayIdentity() throws Exception {
        String[][] aliases = {
            {"10.1.2.3", "::ffff:10.1.2.3", "::FFFF:a01:203"},
            {"192.0.2.1", "::FFFF:192.0.2.1", "0000:0000:0000:0000:0000:ffff:c000:0201"},
            {"198.51.100.42", "::ffff:198.51.100.42", "::ffff:c633:642a"},
            {"203.0.113.255", "::ffff:203.0.113.255", "::ffff:cb00:71ff"},
            {"127.0.0.1", "::ffff:127.0.0.1", "::ffff:7f00:1"},
            {"0.0.0.0", "::ffff:0.0.0.0", "::ffff:0:0"},
            {"255.255.255.255", "::ffff:255.255.255.255", "::FFFF:FFFF:FFFF"}
        };
        for (String[] group : aliases) {
            assertPair(group[0], group[1], true);
            assertPair(group[0], group[2], true);
        }
    }

    @Test public void uppercaseExpandedAndEmbeddedIpv6LiteralsCanonicalizeLocally() throws Exception {
        String[][] aliases = {
            {"2001:0DB8:0:0:0:0:0:1", "2001:db8::1"},
            {"FC00:0:0:0:0:0:0:ABCD", "fc00::abcd"},
            {"FE80:0:0:0:0:0:0:1", "fe80::1"},
            {"0:0:0:0:0:0:0:1", "::1"}, {"0:0:0:0:0:0:0:0", "::"},
            {"2001:DB8::192.0.2.1", "2001:db8::c000:201"},
            {"::192.0.2.1", "::c000:201"},
            {"1:2:3:4:5:6:192.0.2.1", "1:2:3:4:5:6:c000:201"},
            {"ffff:ffff:ffff:ffff:ffff:ffff:255.255.255.255", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"}
        };
        for (String[] pair : aliases) assertPair(pair[0], pair[1], true);
    }

    @Test public void onlyTheExactIpv4MappedPrefixCollapsesToIpv4() throws Exception {
        for (String ipv6 : new String[]{"::192.0.2.1", "::fffe:c000:201", "::1:ffff:c000:201",
                "64:ff9b::192.0.2.1", "2001:db8::192.0.2.1"}) {
            assertPair(ipv6, "192.0.2.1", false);
        }
        assertPair("2001:db8::1", "2001:db8::2", false);
        assertPair("192.0.2.1", "192.0.2.2", false);
    }

    @Test public void sharedGeoParserAndPublicAdmissionPolicyRemainClosed() throws Exception {
        Class<?> policy = Class.forName("com.checknetwork.app.core.GeoAddressPolicy");
        var publicAddress = policy.getDeclaredMethod("isCanonicalPublic", String.class);
        publicAddress.setAccessible(true);
        assertEquals(true, publicAddress.invoke(null, "8.8.8.8"));
        assertEquals(true, publicAddress.invoke(null, "2606:4700:4700::1111"));
        for (String address : new String[]{"10.1.2.3", "192.0.2.1", "2001:db8::1", "fc00::1",
                "2606:4700:4700:0:0:0:0:1111", "2606:4700:4700::ABCD", "::ffff:8.8.8.8", "::ffff:808:808"}) {
            assertEquals(address, false, publicAddress.invoke(null, address));
        }
        var parse = policy.getDeclaredMethod("parse", String.class);
        parse.setAccessible(true);
        assertNull(parse.invoke(null, "2001:DB8::1"));
        assertNull(parse.invoke(null, "::ffff:192.0.2.1"));
        assertArrayEquals(new byte[]{(byte) 192, 0, 2, 1}, (byte[]) parse.invoke(null, "192.0.2.1"));
    }

    @Test public void interruptedComparisonPreservesRawFactsAndUnknownOccurrences() throws Exception {
        String raw = TopologyComparisonFixtures.raw(1, new String[][]{
            {"local", "2001:DB8::1", "?", ":::", "::FFFF:192.0.2.1"},
            {"local", "2001:db8::1", "?", ":::", "192.0.2.1"}}, new String[]{"", "timeout"});
        var report = ReportParser.parse(raw);
        var facts = report.results().stream().map(r -> r.details().toString()).toList();
        var model = TopologyGraphModel.from(report);
        var routes = List.copyOf(model.routes());
        var completed = model.project(-1, false);
        var interrupted = model.project(1, false);
        var comparison = model.compare(-1, false, true);
        var ids = comparison.displayIds();
        assertEquals(ids.get("0:1"), ids.get("1:1"));
        assertEquals(ids.get("0:4"), ids.get("1:4"));
        assertNotEquals(ids.get("0:2"), ids.get("1:2"));
        assertNotEquals(ids.get("0:3"), ids.get("1:3"));
        assertEquals(10, comparison.occurrences().nodes().size());
        assertEquals(8, comparison.occurrences().edges().size());
        assertEquals(TopologyGraphModel.Eligibility.DIAGNOSTIC_PARTIAL, model.routes().get(1).eligibility());
        assertEquals("timeout", model.routes().get(1).error());
        assertEquals("fixture interrupted; raw reason retained", model.routes().get(1).message());
        assertFalse(model.routes().get(1).complete());
        assertFalse(model.routes().get(1).reached());
        assertEquals(2, model.compare(-1, true, true).occurrences().edges().stream().filter(e -> e.inferred() && e.omittedHops() == 1).count());
        assertEquals(comparison, model.compare(-1, false, true));
        assertEquals(completed, model.project(-1, false));
        assertEquals(interrupted, model.project(1, false));
        assertEquals(routes, model.routes());
        assertEquals(facts, report.results().stream().map(r -> r.details().toString()).toList());
    }

    private static void assertPair(String first, String second, boolean shared) throws Exception {
        String raw = TopologyComparisonFixtures.raw(1, new String[][]{
            {"local", first, "192.0.2.99"}, {"local", second, "192.0.2.99"}}, new String[]{"", ""});
        var report = ReportParser.parse(raw);
        var facts = report.results().stream().map(r -> r.details().toString()).toList();
        var model = TopologyGraphModel.from(report);
        var routes = List.copyOf(model.routes());
        var projection = model.project(-1, false);
        var comparison = model.compare(-1, false, true);
        var ids = comparison.displayIds();
        String context = first + " vs " + second;
        assertEquals(context, shared, ids.get("0:1").equals(ids.get("1:1")));
        assertNotEquals(context, ids.get("0:0"), ids.get("1:0"));
        assertEquals(context, ids.get("0:2"), ids.get("1:2"));
        assertNotEquals(context, ids.get("0:1"), ids.get("0:2"));
        assertEquals(context, shared ? 4 : 5, comparison.nodes().size());
        assertEquals(context, 6, comparison.occurrences().nodes().size());
        assertEquals(context, 4, comparison.occurrences().edges().size());
        assertEquals(context, projection, comparison.occurrences());
        assertEquals(context, routes, model.routes());
        assertEquals(context, first, model.routes().get(0).nodes().get(1).address());
        assertEquals(context, second, model.routes().get(1).nodes().get(1).address());
        assertEquals(context, Double.valueOf(11), model.routes().get(0).nodes().get(1).rttMs());
        assertEquals(context, Double.valueOf(61), model.routes().get(1).nodes().get(1).rttMs());
        assertEquals(context, comparison, model.compare(-1, false, true));
        assertEquals(context, facts, report.results().stream().map(r -> r.details().toString()).toList());
    }

    private static void assertNoNetworkingReferences(Class<?> type) throws Exception {
        String resource = "/" + type.getName().replace('.', '/') + ".class";
        try (var input = type.getResourceAsStream(resource)) {
            assertNotNull("Compiled class must be inspected: " + resource, input);
            byte[] bytes = input.readAllBytes();
            assertEquals("Must inspect actual class bytes", 0xcafebabe,
                    new DataInputStream(new ByteArrayInputStream(bytes)).readInt());
            String constants = new String(bytes, StandardCharsets.ISO_8859_1);
            for (String namespace : new String[]{"java/net/", "javax/net/", "android/net/"}) {
                assertFalse(type.getName() + " must use pure literal parsing, not " + namespace,
                        constants.contains(namespace));
            }
        }
        for (Class<?> nested : type.getDeclaredClasses()) assertNoNetworkingReferences(nested);
    }
}
