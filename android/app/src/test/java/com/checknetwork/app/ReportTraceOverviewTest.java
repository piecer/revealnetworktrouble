package com.checknetwork.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.res.Configuration;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, qualifiers = "en")
public final class ReportTraceOverviewTest {
    private static String fixture(String name) throws Exception {
        return Files.readString(Path.of("../../testdata", name));
    }

    @Test public void mixedAttemptsKeepCompletionAndInterruptionInBothRunModes() throws Exception {
        assertMixedAttempts("traceroute-timeout-full-report.json", Report.Status.UNREACHABLE,
                0, Report.FindingCode.TRACEROUTE_UNREACHABLE);
        // This result has no top-level error code: the interrupted attempt is recorded in the counters.
        assertMixedAttempts("traceroute-mixed-completed-failed-full-report.json", Report.Status.DEGRADED,
                1, Report.FindingCode.TRACEROUTE_EXECUTION_FAILED);
    }

    private static void assertMixedAttempts(String file, Report.Status status, int reached,
                                           Report.FindingCode priority) throws Exception {
        Report report = ReportParser.parse(fixture(file));
        assertEquals(status, report.results().get(0).status());
        Context c = RuntimeEnvironment.getApplication();
        for (boolean local : new boolean[]{false, true}) {
            ReportOverview model = ReportOverview.from(report, local);
            String row = model.checkRows(c).get(0);
            assertTrue(file + ": " + row, row.contains("1 completed (" + reached + " reached the destination); 1 interrupted"));
            assertFalse(row.contains(report.results().get(0).address()));
            assertEquals(1, model.partial());
            assertEquals(1, model.statusIssues());
            if (local) {
                assertEquals(R.string.overview_partial, model.headline());
                assertNull(model.verdict());
            } else {
                assertEquals(Report.Verdict.ATTENTION, model.verdict());
                assertEquals(priority, model.priority());
                assertEquals(ReportFindingCopy.nextCheck(priority), model.nextCheck());
            }
        }
    }

    private static JSONObject scenario(String name) throws Exception {
        JSONArray cases = new JSONObject(fixture("presentation-contract.json")).getJSONArray("scenarios");
        for (int i = 0; i < cases.length(); i++) {
            JSONObject item = cases.getJSONObject(i);
            if (name.equals(item.getString("name"))) return item.getJSONObject("report");
        }
        throw new AssertionError(name);
    }

    private static Context localized(Locale locale) {
        Context c = RuntimeEnvironment.getApplication();
        Configuration config = new Configuration(c.getResources().getConfiguration());
        config.setLocale(locale);
        return c.createConfigurationContext(config);
    }

    @Test public void allInterruptedTracesRecommendRetryEvenWithoutAnyRouteToCompare() throws Exception {
        JSONObject raw = scenario("finding.execution_timeout");
        raw.remove("analysis");
        JSONObject result = raw.getJSONArray("results").getJSONObject(0);
        // Local first-TTL timeout: no representative topology and no observed hop in the attempt.
        JSONObject attempt = new JSONObject(fixture("traceroute-timeout-full-report.json")).getJSONArray("results")
                .getJSONObject(0).getJSONObject("details").getJSONArray("attempts").getJSONObject(1);
        assertFalse(attempt.has("topology"));
        assertFalse(result.getJSONObject("details").has("topology"));
        result.getJSONObject("details").put("attempts", new JSONArray().put(attempt.put("attempt", 1)));
        Report firstTtlTimeout = ReportParser.parse(raw.toString());
        Report interruptedWithTopology = ReportParser.parse(fixture("traceroute-failed-reached-parse-full-report.json"));

        for (Report report : new Report[]{firstTtlTimeout, interruptedWithTopology}) {
            ReportOverview model = ReportOverview.from(report, true);
            assertEquals(1, model.partial());
            assertTrue(model.checkRows(localized(Locale.ENGLISH)).get(0).contains("0 completed (0 reached the destination); 1 interrupted"));
            assertEquals("Retry the trace from the same observation point.", localized(Locale.ENGLISH).getString(model.nextCheck()));
            assertEquals("같은 측정 위치에서 경로 추적을 다시 시도하세요.", localized(Locale.KOREAN).getString(model.nextCheck()));
        }
    }

    @Test public void aBareTimeoutCannotSupplyAttemptCountsOrTurnAnotherKindIntoATrace() throws Exception {
        JSONObject raw = scenario("finding.execution_timeout");
        raw.remove("analysis");
        JSONObject result = raw.getJSONArray("results").getJSONObject(0);
        result.remove("details");
        result.put("message", "SECRET: traceroute 8 completed; 2 interrupted");
        for (String kind : new String[]{"traceroute", "tcp"}) {
            result.put("kind", kind);
            Report report = ReportParser.parse(raw.toString());
            for (boolean local : new boolean[]{false, true}) {
                ReportOverview model = ReportOverview.from(report, local);
                String row = model.checkRows(localized(Locale.ENGLISH)).get(0);
                assertTrue(row, row.contains(kind.equals("traceroute") ? "Not all trace attempts completed" : "No result within the time limit"));
                assertFalse(row, row.contains("SECRET"));
                assertFalse(row, row.contains("reached the destination"));
            }
        }
    }

    @Test public void localCountsShowReportedIssueStatusesAndWhichOfThoseChecksWereLimited() throws Exception {
        JSONObject raw = scenario("control.dns_only_healthy");
        raw.remove("analysis");
        for (String name : new String[]{"finding.checker_capacity_unavailable", "finding.execution_timeout", "finding.http_unexpected_status"}) {
            raw.getJSONArray("results").put(scenario(name).getJSONArray("results").getJSONObject(0));
        }
        raw.put("status", "degraded");
        raw.getJSONObject("summary").put("total", 4).put("passed", 1).put("failed", 3);
        ReportOverview model = ReportOverview.from(ReportParser.parse(raw.toString()), true);
        assertEquals(R.string.overview_local_issue, model.headline());
        assertEquals(R.string.overview_next_http, model.nextCheck());
        assertEquals("Checks: 4 · With issue status: 3\nOf those: 1 not tested · 1 with incomplete traces", model.counts(localized(Locale.ENGLISH)));
        assertEquals("검사 4건 · 보고된 이상 상태 3건\n이 중 미실시 1건 · 경로 추적 미완료 1건", model.counts(localized(Locale.KOREAN)));
    }
}
