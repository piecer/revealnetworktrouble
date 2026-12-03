package com.checknetwork.app;

import static org.junit.Assert.*;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportMarkdownExporter;
import com.checknetwork.app.core.ReportParser;
import java.util.List;
import java.util.stream.Collectors;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

/** Wire statuses stay intact; only local human interpretation distinguishes unavailable probes. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public final class LocalDiagnosticsUnavailablePresentationTest {
    @Test public void checkerCapacityUnavailableIsVisibleWithoutImplyingDestinationFailure() {
        assertUnavailable("checker_capacity_unavailable");
    }

    @Test public void checkerPanicIsVisibleWithoutImplyingDestinationFailure() {
        // The parser supports this unobserved outcome even though the current engine does not emit it.
        assertUnavailable("checker_panic");
    }

    @Test public void mixedUnavailableTracerouteAndCheckersDoNotClaimNetworkUnreachable() {
        Report report=report("traceroute_unavailable","checker_capacity_unavailable","checker_panic");
        assertEquals(Report.Status.UNREACHABLE,report.status());
        String visible=visible(report),human=ReportMarkdownExporter.export(report,true);
        for(String text:List.of(visible,human)) {
            assertTrue(text,text.contains("destinations not tested"));
            assertFalse(text,text.contains("Unreachable"));
            assertTrue(text,text.contains("Traceroute capability unavailable; destination not tested"));
            assertTrue(text,text.contains("Probe unavailable"));
        }
    }

    @Test public void observedConnectionFailureRemainsFailureWithUnavailableProbeQualifiedSeparately() {
        Report report=report("connection_failed","checker_capacity_unavailable");
        String visible=visible(report),human=ReportMarkdownExporter.export(report,true);
        for(String text:List.of(visible,human)) {
            assertTrue(text,text.contains("Unreachable"));
            assertTrue(text,text.contains("Probe unavailable"));
            assertTrue(text,text.contains("destination not tested"));
            assertTrue(text,text.contains("includes unavailable probes"));
        }
        assertEquals("Unreachable",ReportMarkdownExporter.localResultOutcome(report.results().get(0)));
        assertEquals("connection_failed",report.results().get(0).errorCode());
    }

    @Test public void remoteFormattingAndParsedWireStatusRemainUnchanged() {
        for(String code:List.of("checker_capacity_unavailable","checker_panic")) {
            Report report=report(code);
            String legacy=ReportMarkdownExporter.export(report);
            assertEquals(legacy,ReportMarkdownExporter.export(report,false));
            assertTrue(legacy,legacy.contains("Overall status: Unreachable"));
            assertFalse(legacy,legacy.contains("Probe unavailable"));
            assertEquals(AnalysisPresentation.from(report).blocks().toString(),AnalysisPresentation.from(report,false).blocks().toString());
            ReportMarkdownExporter.export(report,true);AnalysisPresentation.from(report,true);
            assertEquals(Report.Status.UNREACHABLE,report.status());
            assertEquals(Report.Status.UNREACHABLE,report.results().get(0).status());
            assertEquals(code,report.results().get(0).errorCode());
        }
    }

    private static void assertUnavailable(String code) {
        Report report=report(code);
        for(String text:List.of(visible(report),ReportMarkdownExporter.export(report,true))) {
            assertTrue(text,text.contains("Probe unavailable"));
            assertTrue(text,text.contains("destination not tested"));
            assertTrue(text,text.contains("destinations not tested"));
            assertFalse(text,text.contains("Unreachable"));
        }
    }

    private static String visible(Report report) {
        return AnalysisPresentation.from(report,true).blocks().stream().filter(block->!block.folded())
                .map(AnalysisPresentation.Block::body).collect(Collectors.joining("\n"));
    }

    private static Report report(String... codes) {
        StringBuilder results=new StringBuilder();
        for(String code:codes) {
            if(results.length()>0)results.append(',');
            results.append("{\"kind\":\"").append(code.equals("traceroute_unavailable")?"traceroute":"tcp")
                    .append("\",\"address\":\"127.0.0.1:9\",\"started_at\":\"2026-11-30T00:00:00Z\",\"latency_ms\":0,\"status\":\"unreachable\",\"error_code\":\"")
                    .append(code).append("\"}");
        }
        return ReportParser.parse("{\"id\":\"unavailable\",\"observation_point\":\"android_device\",\"started_at\":\"2026-11-30T00:00:00Z\",\"duration_ms\":1,\"status\":\"unreachable\",\"results\":["+results+"],\"summary\":{\"total\":"+codes.length+",\"passed\":0,\"failed\":"+codes.length+"}}");
    }
}
