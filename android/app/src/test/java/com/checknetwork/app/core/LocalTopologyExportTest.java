package com.checknetwork.app.core;

import static org.junit.Assert.*;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class LocalTopologyExportTest {
    private static final String[] WITNESSES = {
        "traceroute-timeout", "traceroute-command-failure",
        "traceroute-failed-reached-parse", "traceroute-mixed-completed-failed"
    };

    private static String fixture(String name) throws Exception {
        Path directory = Path.of(System.getProperty("user.dir")).toAbsolutePath();
        while (directory != null && !Files.isDirectory(directory.resolve("testdata"))) directory = directory.getParent();
        assertNotNull("repository fixture directory", directory);
        return Files.readString(directory.resolve("testdata").resolve(name), StandardCharsets.UTF_8);
    }

    @Test public void localScopeDescribesBoundedDeviceUdpWithoutClaimingPacketLoss() {
        String scope = ReportMarkdownExporter.LOCAL_LIMITATIONS;
        assertTrue(scope.contains("UDP"));
        assertTrue(scope.contains("default network"));
        assertTrue(scope.contains("30"));
        assertTrue(scope.contains("one datagram"));
        assertTrue(scope.contains("not packet loss"));
        assertTrue(scope.contains("No automatic analysis, Geo or IP-context enrichment"));
        assertFalse(scope.contains("No automatic analysis, traceroute"));
    }

    @Test public void fullAttemptsCountObservationsWithoutRepresentativeDuplication() throws Exception {
        String timeout = ReportMarkdownExporter.export(ReportParser.parse(fixture("traceroute-timeout-full-report.json")), true);
        assertTrue(timeout.contains("### Traceroute result 1"));
        assertTrue(timeout.contains("Completed attempts: 1; reached: 0; interrupted: 1"));
        assertTrue(timeout.contains("Attempt 1: completed; destination not reached"));
        assertTrue(timeout.contains("Responsive hops: 1; unknown sent TTLs: 1"));
        assertTrue(timeout.contains("Attempt 2: interrupted (timeout)"));
        assertTrue(timeout.contains("Hop observations unavailable"));
        assertEquals(1, occurrences(timeout, "Attempt 1:"));
        String mixed = ReportMarkdownExporter.export(ReportParser.parse(fixture("traceroute-mixed-completed-failed-full-report.json")), true);
        assertTrue(mixed.contains("Completed attempts: 1; reached: 1; interrupted: 1"));
        assertTrue(mixed.contains("Attempt 1: completed; destination reached"));
        assertTrue(mixed.contains("Attempt 2: interrupted (execution failed)"));
        assertEquals(2, occurrences(mixed, "Responsive hops: 2; unknown sent TTLs: 0"));
        assertFalse(mixed.contains("Attempt 2: completed"));
    }

    @Test public void compactWitnessesExposeAggregateTruthWithoutInventingMissingAttemptOutcomes() throws Exception {
        for (String mode : new String[]{"full", "compact"}) {
            String mixed = ReportMarkdownExporter.export(ReportParser.parse(fixture("traceroute-mixed-completed-failed-" + mode + "-report.json")), true);
            assertTrue(mixed.contains("Completed attempts: 1; reached: 1; interrupted: 1"));
        }
        String compact = ReportMarkdownExporter.export(ReportParser.parse(fixture("traceroute-timeout-compact-report.json")), true);
        assertTrue(compact.contains("Attempt 1: completed; destination not reached"));
        assertTrue(compact.contains("Displayed responsive hop occurrences: 1; displayed unknown hop occurrences: 1"));
        assertTrue(compact.contains("sent TTL counts unavailable"));
        assertTrue(compact.contains("Per-attempt interruption details unavailable in compact projection"));
        assertFalse(compact.contains("Attempt 2:"));
        String failed = ReportMarkdownExporter.export(ReportParser.parse(fixture("traceroute-failed-reached-parse-compact-report.json")), true);
        assertTrue(failed.contains("Completed attempts: 0; reached: 0; interrupted: 1"));
        assertFalse(failed.contains("Attempt 1:"));
    }

    @Test public void interruptedTraceNeverAloneDeclaresNetworkUnreachableButKeepsOtherFailures() throws Exception {
        for (String witness : WITNESSES) {
            Report report = ReportParser.parse(fixture(witness + "-full-report.json"));
            assertTrue(ReportMarkdownExporter.localResultOutcome(report.results().get(0)).contains("measurement incomplete"));
            assertTrue(ReportMarkdownExporter.localReportStatus(report).contains("measurement incomplete"));
            assertFalse(ReportMarkdownExporter.localReportStatus(report).contains("Unreachable"));
        }
        JSONObject mixed = new JSONObject(fixture("traceroute-timeout-full-report.json"));
        mixed.remove("analysis");
        JSONObject tcp = new JSONObject().put("kind", "tcp").put("address", "SECRET-HOST:443")
                .put("status", "unreachable").put("error_code", "connection_failed")
                .put("started_at", "2026-09-02T00:00:00Z").put("latency_ms", 1);
        mixed.getJSONArray("results").put(tcp);
        mixed.getJSONObject("summary").put("total", 2).put("failed", 2);
        Report parsed = ReportParser.parse(mixed.toString());
        assertTrue(ReportMarkdownExporter.localReportStatus(parsed).contains("Unreachable"));
        assertTrue(ReportMarkdownExporter.localReportStatus(parsed).contains("measurement incomplete"));
        assertEquals("Unreachable", ReportMarkdownExporter.localResultOutcome(parsed.results().get(1)));
        assertTrue(ReportMarkdownExporter.export(parsed, true).contains("**TCP** — Unreachable"));
    }

    @Test public void cancelledAndNoDetailsTimeoutRemainIncompleteWhileUnavailableIsNotTested() throws Exception {
        JSONObject root = new JSONObject(fixture("traceroute-timeout-full-report.json"));
        root.remove("analysis");
        JSONObject result = root.getJSONArray("results").getJSONObject(0);
        result.put("error_code", "cancelled");
        JSONObject details = result.getJSONObject("details");
        details.put("attempts_timed_out", 0).put("attempts_cancelled", 1);
        details.getJSONArray("attempts").getJSONObject(1).put("error_code", "cancelled");
        String cancelled = ReportMarkdownExporter.export(ReportParser.parse(root.toString()), true);
        assertTrue(cancelled.contains("Attempt 2: interrupted (cancelled)"));
        assertFalse(cancelled.contains("Unreachable"));
        result.remove("details");
        result.put("error_code", "timeout");
        Report noDetails = ReportParser.parse(root.toString());
        assertTrue(ReportMarkdownExporter.localReportStatus(noDetails).contains("measurement incomplete"));
        result.put("error_code", "traceroute_unavailable");
        Report unavailable = ReportParser.parse(root.toString());
        assertEquals("Capability unavailable; destinations not tested", ReportMarkdownExporter.localReportStatus(unavailable));
        assertEquals("Traceroute capability unavailable; destination not tested", ReportMarkdownExporter.localResultOutcome(unavailable.results().get(0)));
    }

    @Test public void unknownGapKeepsResponsiveTailAndCountsOnlySentTtls() throws Exception {
        JSONObject root = new JSONObject(fixture("traceroute-timeout-full-report.json"));
        root.remove("analysis");
        JSONObject result = root.getJSONArray("results").getJSONObject(0);
        JSONObject details = result.getJSONObject("details");
        JSONObject attempt = details.getJSONArray("attempts").getJSONObject(0);
        JSONObject topology = attempt.getJSONObject("topology");
        // TTL 2 is unknown, TTL 3 responds; the same IP at TTL 1 and 3 is two observations.
        topology.put("reached", true);
        topology.getJSONArray("nodes").getJSONObject(3).put("status", "healthy")
                .put("address", "192.0.2.1").put("latency_ms", 3);
        topology.getJSONArray("links").getJSONObject(2).put("status", "healthy");
        attempt.put("status", "degraded");
        result.put("status", "degraded");
        result.remove("error_code");
        details.put("attempts_reached", 1).put("attempts_failed", 1).put("attempts_unreached", 0);
        root.put("status", "degraded");
        String text = ReportMarkdownExporter.export(ReportParser.parse(root.toString()), true);
        assertTrue(text.contains("Attempt 1: completed; destination reached. Responsive hops: 2; unknown sent TTLs: 1"));
        assertEquals(1, occurrences(text, "Responsive hops: 2; unknown sent TTLs: 1"));
        assertTrue(text.contains("Attempt 2: interrupted (timeout)"));
        assertFalse(text.contains("unknown sent TTLs: 30"));
    }

    @Test public void arbitraryAddressesMessagesAndCorrelationNeverEnterHumanShare() throws Exception {
        for (String mode : new String[]{"full", "compact"}) {
            JSONObject root = new JSONObject(fixture("traceroute-mixed-completed-failed-" + mode + "-report.json"));
            root.remove("analysis");
            poison(root);
            Report parsed = ReportParser.parse(root.toString());
            String safe = ReportMarkdownExporter.export(parsed, true);
            assertFalse(safe.contains("SECRET"));
            assertFalse(safe.contains("8.8.8.8"));
            assertFalse(safe.contains("1.1.1.1"));
            assertFalse(safe.contains("192.0.2.1"));
            assertFalse(safe.contains("KERNEL_TUPLE"));
            assertTrue(safe.contains("Completed attempts: 1; reached: 1; interrupted: 1"));
            assertTrue("raw input retains original facts", root.toString().contains("SECRET"));
        }
    }

    private static void poison(Object value) throws Exception {
        if (value instanceof JSONObject object) {
            java.util.List<String> keys = new java.util.ArrayList<>();
            object.keys().forEachRemaining(keys::add);
            for (String key : keys) {
                if (key.equals("address") || key.equals("message")) object.put(key, "SECRET<&>\nKERNEL_TUPLE router.private 203.0.113.7");
                else poison(object.get(key));
            }
            if (object.has("attempt") && object.has("topology")) {
                object.put("message", "SECRET correlation=NONCE");
                object.put("correlation", "SECRET-KERNEL_TUPLE");
            }
        } else if (value instanceof org.json.JSONArray array) for (int i = 0; i < array.length(); i++) poison(array.get(i));
    }

    @Test public void maximumTargetsAttemptsAndHopsStayBoundedWithoutLosingLastAttempt() throws Exception {
        JSONObject root = new JSONObject(fixture("traceroute-mixed-completed-failed-full-report.json"));
        root.remove("analysis");
        JSONObject result = root.getJSONArray("results").getJSONObject(0);
        JSONObject details = result.getJSONObject("details");
        JSONObject healthy = details.getJSONArray("attempts").getJSONObject(0);
        org.json.JSONArray nodes = new org.json.JSONArray(), links = new org.json.JSONArray();
        nodes.put(new JSONObject().put("id", "hop-0").put("hop", 0).put("address", "local").put("status", "healthy"));
        for (int ttl = 1; ttl <= 30; ttl++) {
            nodes.put(new JSONObject().put("id", "hop-" + ttl).put("hop", ttl).put("address", "192.0.2.1")
                    .put("status", "healthy").put("latency_ms", 1));
            links.put(new JSONObject().put("from", "hop-" + (ttl - 1)).put("to", "hop-" + ttl).put("status", "healthy"));
        }
        healthy.getJSONObject("topology").put("nodes", nodes).put("links", links);
        // Max target/attempt/TTL inventory; leave room under the independent aggregate string cap.
        healthy.put("message", "SECRET" + "x".repeat(2000));
        org.json.JSONArray attempts = new org.json.JSONArray();
        for (int i = 1; i <= 10; i++) attempts.put(new JSONObject(healthy.toString()).put("attempt", i));
        details.remove("topology");
        details.put("attempts", attempts).put("attempts_total", 10).put("attempts_reached", 10)
                .put("attempts_failed", 0).put("attempts_unreached", 0).put("attempts_execution_failed", 0);
        result.put("status", "healthy");
        org.json.JSONArray results = new org.json.JSONArray();
        for (int i = 0; i < 20; i++) results.put(new JSONObject(result.toString()));
        root.put("results", results).put("status", "healthy").put("summary", new JSONObject().put("total", 20).put("passed", 20).put("failed", 0));
        Report parsed = ReportParser.parse(root.toString());
        String text = ReportMarkdownExporter.export(parsed, true);
        assertTrue(text.length() <= ReportMarkdownExporter.MAX_EXPORT_CHARS);
        assertTrue(text.contains("### Traceroute result 20"));
        assertEquals(20, occurrences(text, "Attempt 10: completed; destination reached"));
        assertEquals(200, occurrences(text, "Responsive hops: 30; unknown sent TTLs: 0"));
        assertFalse(text.contains("SECRET"));
        assertEquals(text, ReportMarkdownExporter.export(parsed, true));
    }

    private static int occurrences(String text, String needle) {
        return (text.length() - text.replace(needle, "").length()) / needle.length();
    }

    @Test public void remoteWitnessBytesRemainFrozen() throws Exception {
        String[] expected = {
            "d49740b1a6beda1a4fea657386740f2f269544d38d7d08d8f85b040c1908d550",
            "7b3435ec036404f46094a6426fbd5f5d712e17f83526b51d6ba53a429979518d",
            "831cc1daa7a01db566141c174c3ddc2bfca74ca09a47de78b18a77ed04653e9d",
            "9dd93d79ead3aba2997191efce16b581d0a6e67630da9e84938c2ee644dbf549",
            "d22eb14510c718c3f6c0c129cfc1a836ca726b1fea37e58c73dd2286b243c7c2",
            "e57150af10c66201c79bea4ba619d092c5f3be3a4edff539fd767818c532f100",
            "188f790a5cb228306d91dec7e92a7bc9dd0d7f956c0a3cdb4ebd6b925f5e338a",
            "ccfa6cb34b5b16441bd654d9a3d26e631eeeec09305e48f3483dccb441c7c0e1"
        };
        int index = 0;
        for (String witness : WITNESSES) for (String mode : new String[]{"full", "compact"}) {
            String name = witness + "-" + mode + "-report.json";
            Report report = ReportParser.parse(fixture(name));
            String remote = ReportMarkdownExporter.export(report);
            assertEquals(remote, ReportMarkdownExporter.export(report, false));
            assertEquals(name, expected[index++], java.util.HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(remote.getBytes(StandardCharsets.UTF_8))));
        }
    }
}
