package com.checknetwork.app.core;

import static org.junit.Assert.*;


import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.EnumMap;
import java.util.Map;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

@RunWith(RobolectricTestRunner.class)
public final class ReportMarkdownExporterTest {
    private static String checkerExecutionGoFixture() throws Exception {
        Path fixture = Paths.get(System.getProperty("user.dir"), "..", "..", "testdata", "checker-execution-report.json").normalize();
        assertTrue("missing Go-produced fixture at " + fixture, Files.isRegularFile(fixture));
        return new String(Files.readAllBytes(fixture), StandardCharsets.UTF_8);
    }

    @Test public void exportsDeterministicHumanSummaryWithoutSensitiveRawFields() {
        String secret="SUPER-secret-token-123";
        String json="{\"id\":\"report-secret-id\",\"status\":\"unreachable\",\"started_at\":\"2026-09-02T00:00:00Z\",\"duration_ms\":12,"
                +"\"summary\":{\"total\":1,\"passed\":0,\"failed\":1},\"results\":[{\"kind\":\"https\",\"address\":\"private.example.test\",\"status\":\"unreachable\",\"latency_ms\":7,\"started_at\":\"2026-09-02T00:00:00Z\",\"error_code\":\"unexpected_status\",\"message\":\"Bearer "+secret+" at 192.0.2.1\",\"details\":{\"content_type\":\"router.internal\"}}],"
                +"\"analysis\":{\"verdict\":\"attention\",\"findings\":[{\"id\":\"finding-secret\",\"code\":\"tls_downgrade\",\"severity\":\"critical\",\"category\":\"security\",\"title\":\"private.example.test "+secret+"\",\"summary\":\"Observed 192.0.2.1\",\"confidence\":\"direct\",\"evidence_ids\":[\"e\"],\"action_ids\":[\"a\"]}],"
                +"\"evidence\":[{\"id\":\"e\",\"result_index\":0,\"kind\":\"https\",\"address\":\"private.example.test\",\"signal\":\"error_code\",\"observed\":\"http://private.example.test "+secret+"\",\"provenance\":\"details\"}],"
                +"\"actions\":[{\"id\":\"a\",\"title\":\"Visit private.example.test\",\"step\":\"use "+secret+"\",\"expected_result\":\"192.0.2.1\",\"escalation_condition\":\"router.internal\"}],\"coverage\":{\"available\":[],\"missing\":[],\"provider_failures\":[],\"limitations\":[]}}}";
        Report report=ReportParser.parse(json);
        String first=ReportMarkdownExporter.export(report);
        assertEquals(first,ReportMarkdownExporter.export(report));
        for(String forbidden:new String[]{"report-secret-id","private.example.test","192.0.2.1","router.internal",secret,"Bearer","details","Observed","finding-secret"})
            assertFalse("leaked "+forbidden,first.contains(forbidden));
        assertTrue(first.contains("HTTPS"));
        assertTrue(first.contains("finding.tls_downgrade"));
        assertTrue(first.contains("Unreachable"));
    }

    private static JSONObject httpsMismatch() throws Exception {
        return new JSONObject("""
                {"id":"local","status":"unreachable","started_at":"2026-09-02T00:00:00Z","duration_ms":1,
                 "summary":{"total":1,"passed":0,"failed":1},"results":[
                 {"kind":"https","address":"https://SECRET.example/","status":"unreachable","latency_ms":1,
                  "started_at":"2026-09-02T00:00:00Z","error_code":"unexpected_status","message":"SECRET",
                  "details":{"status_code":599,"expected_status":100,"content_type":"SECRET"}}]}
                """);
    }

    @Test public void localHttpsMismatchOnlyDisplaysDistinctValidCodesAndLeavesRemoteUnchanged() throws Exception {
        JSONObject raw = httpsMismatch();
        Report report = ReportParser.parse(raw.toString());
        String human = ReportMarkdownExporter.export(report, true);
        assertTrue(human, human.contains("**HTTPS** — Received HTTP 599; expected 100"));
        assertFalse(human.contains("SECRET"));
        assertFalse(human.contains("Unreachable"));
        String remote = ReportMarkdownExporter.export(report, false);
        assertEquals(ReportMarkdownExporter.export(report), remote);
        assertTrue(remote.contains("Overall status: Unreachable"));
        assertTrue(remote.contains("**HTTPS** — Unreachable"));

        JSONObject details = raw.getJSONArray("results").getJSONObject(0).getJSONObject("details");
        for (Integer[] pair : new Integer[][]{{99,200},{600,200},{503,99},{503,600},{200,200},{null,200},{503,null}}) {
            details.put("status_code", pair[0]).put("expected_status", pair[1]);
            Report parsed = ReportParser.parse(raw.toString());
            assertEquals("HTTP status did not match the expected status", ReportMarkdownExporter.localResultOutcome(parsed.results().get(0)));
            assertFalse(ReportMarkdownExporter.export(parsed, true).contains("Unreachable"));
        }
    }

    @Test public void localMismatchKeepsIndependentFailuresAndProbeLimitationsDistinct() throws Exception {
        JSONObject raw = httpsMismatch();
        JSONObject other = new JSONObject().put("kind", "tcp").put("address", "SECRET:443").put("latency_ms", 1)
                .put("started_at", raw.getString("started_at")).put("status", "unreachable").put("error_code", "connection_failed");
        raw.getJSONArray("results").put(other);
        raw.getJSONObject("summary").put("total", 2).put("failed", 2);
        String mixed = ReportMarkdownExporter.export(ReportParser.parse(raw.toString()), true);
        assertTrue(mixed, mixed.contains("Overall status: Unreachable for some checks"));
        assertTrue(mixed.contains("**HTTPS** — Received HTTP 599; expected 100"));
        assertTrue(mixed.contains("**TCP** — Unreachable"));
        assertFalse(mixed.contains("SECRET"));

        other.put("error_code", "checker_capacity_unavailable");
        String limited = ReportMarkdownExporter.localReportStatus(ReportParser.parse(raw.toString()));
        assertTrue(limited, limited.contains("HTTP status") && limited.contains("includes unavailable probes"));
        assertFalse(limited.contains("Unreachable"));
        other.put("kind", "traceroute").put("error_code", "timeout");
        String partial = ReportMarkdownExporter.localReportStatus(ReportParser.parse(raw.toString()));
        assertTrue(partial, partial.contains("HTTP status") && partial.contains("measurement incomplete"));
        assertFalse(partial.contains("Unreachable"));

        other.put("kind", "http").put("status", "healthy").remove("error_code");
        raw.put("status", "degraded").getJSONObject("summary").put("passed", 1).put("failed", 1);
        assertEquals("Degraded", ReportMarkdownExporter.localReportStatus(ReportParser.parse(raw.toString())));
    }

    @Test public void legacyReportHasExplicitAnalysisUnavailableLine() {
        Report report=ReportParser.parse("{\"id\":\"x\",\"status\":\"healthy\",\"started_at\":\"2026-09-02T00:00:00Z\",\"duration_ms\":0,\"summary\":{\"total\":0,\"passed\":0,\"failed\":0},\"results\":[]}");
        assertTrue(ReportMarkdownExporter.export(report).contains("Analysis unavailable"));
    }

    @Test public void checkerExecutionFixtureUsesSpecificPrivacySafeLabelsInsteadOfTracerouteFailure() throws Exception {
        String markdown = ReportMarkdownExporter.export(ReportParser.parse(checkerExecutionGoFixture()));
        assertTrue(markdown.contains("finding.checker_panic"));
        assertTrue(markdown.contains("finding.checker_capacity_unavailable"));
        assertFalse(markdown.contains("Traceroute execution failed"));

        String hostile = checkerExecutionGoFixture()
                .replace("Checker execution failed", "BACKEND-TITLE-CANARY")
                .replace("The checker stopped unexpectedly, so service health was not established.", "BACKEND-SUMMARY-CANARY")
                .replace("Checker capacity was unavailable", "BACKEND-CAPACITY-TITLE-CANARY")
                .replace("The bounded checker supervisor had no execution slot, so service health was not established.", "BACKEND-CAPACITY-SUMMARY-CANARY");
        String hostileMarkdown = ReportMarkdownExporter.export(ReportParser.parse(hostile));
        for (String canary : new String[]{"BACKEND-TITLE-CANARY", "BACKEND-SUMMARY-CANARY",
                "BACKEND-CAPACITY-TITLE-CANARY", "BACKEND-CAPACITY-SUMMARY-CANARY"}) {
            assertFalse("leaked backend prose " + canary, hostileMarkdown.contains(canary));
        }
        assertTrue(hostileMarkdown.contains("finding.checker_panic"));
        assertTrue(hostileMarkdown.contains("finding.checker_capacity_unavailable"));
    }

    @Test public void everyFindingCodeHasAnExplicitFixedPresentationKey() {
        assertEquals("new FindingCode requires an explicit registry entry",
                java.util.EnumSet.allOf(Report.FindingCode.class), AnalysisPresentationRegistry.registeredCodes());
        for (Report.FindingCode code : Report.FindingCode.values())
            assertEquals("finding." + code.name().toLowerCase(java.util.Locale.ROOT),
                    AnalysisPresentationRegistry.presentationKey(code));
    }
}
