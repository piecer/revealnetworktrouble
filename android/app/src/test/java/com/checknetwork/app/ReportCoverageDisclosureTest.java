package com.checknetwork.app;

import static org.junit.Assert.*;

import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckBox;
import android.widget.TextView;
import com.checknetwork.app.core.AnalysisPresentationRegistry;
import com.checknetwork.app.core.ContractLimits;
import com.checknetwork.app.core.ReportParser;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.List;
import java.util.TreeSet;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, qualifiers = "en")
public class ReportCoverageDisclosureTest {
    @Test public void responseReadFailureWithoutAnyFindingStillExplainsTheMissingEvidence() throws Exception {
        String raw = responseReadFailure();
        var report = ReportParser.parse(raw);
        assertTrue(report.analysis().orElseThrow().findings().isEmpty());
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            var activity = controller.get();
            ((CheckBox) activity.findViewById(R.id.use_remote)).setChecked(true);
            activity.renderReadyForTest(raw, report);
            View results = activity.findViewById(R.id.results);
            View details = results.findViewWithTag("report_details");
            assertFalse(String.join("\n", texts(details)).contains("response sample"));
            details.findViewWithTag("report_details_scope").performClick();
            String scope = String.join("\n", texts(details));
            assertTrue(scope, scope.contains("Not recorded: checker details"));
            assertTrue(scope, scope.contains("Not supported by this analysis: bounded response sample (HTTP body)"));
            String overview = ((TextView) results.findViewWithTag("overview_scope")).getText().toString();
            assertTrue(overview, overview.contains("bounded response sample (HTTP body)"));
            for (String safe : List.of(scope, overview)) {
                for (var issue : report.analysis().orElseThrow().coverage().limitations()) assertFalse(safe, safe.contains(issue.reason()));
                assertFalse(safe.contains(report.results().get(0).address()));
                assertFalse(safe.contains(report.results().get(0).message()));
                assertFalse(safe.contains("response_body"));
                assertFalse(safe.contains("results[0]"));
            }
        }
    }

    @Test @Config(qualifiers = "ko") public void unlinkedGreetingCoverageIsLocalizedInHealthyAndMixedReports() throws Exception {
        var scenarios = new JSONObject(Files.readString(Path.of("../../testdata/presentation-contract.json"))).getJSONArray("scenarios");
        for (String name : List.of("control.greeting_healthy.smtp", "control.mixed_greeting_healthy_dns_failed")) {
            JSONObject raw = null;
            for (int i = 0; i < scenarios.length(); i++) if (name.equals(scenarios.getJSONObject(i).getString("name")))
                raw = scenarios.getJSONObject(i).getJSONObject("report");
            assertNotNull(name, raw);
            var report = ReportParser.parse(raw.toString());
            assertTrue(report.analysis().orElseThrow().evidence().stream().noneMatch(e -> e.resultIndex() == 0));
            var details = new ReportDetailsView(RuntimeEnvironment.getApplication(), AnalysisPresentation.from(report), () -> true);
            details.findViewWithTag("report_details_scope").performClick();
            assertTrue(name, texts(details).contains("이 분석에서 지원하지 않음: 서버 인사 응답 검증 범위"));
        }
    }

    @Test public void fullIssueArraysKeepEveryDistinctPairWithoutCreatingAViewPerIssue() throws Exception {
        var raw = new JSONObject(responseReadFailure());
        var coverage = raw.getJSONObject("analysis").getJSONObject("coverage");
        var contract = new JSONObject(Files.readString(Path.of("../../testdata/presentation-contract.json")));
        var signals = contract.getJSONArray("coverage_signals");
        List<String> codes = List.of("missing_details", "malformed_details", "unsupported_details", "configuration_disabled");
        List<String> prefixes = List.of("Not recorded: ", "Unexpected format: ", "Not supported by this analysis: ", "Disabled by configuration: ");
        var expected = new TreeSet<String>();
        for (int i = 0; i < signals.length(); i++) {
            String signal = signals.getString(i);
            expected.add(signal.equals("response_body") ? "bounded response sample (HTTP body)" :
                    AnalysisPresentationRegistry.coverageSignalLabel(signal));
        }
        for (int bucket = 0; bucket < 2; bucket++) {
            var issues = new JSONArray();
            for (int i = 0; i < ContractLimits.MAX_COVERAGE_ITEMS; i++) {
                // A duplicate prefix would exhaust any input-count display cutoff before distinct pairs arrive.
                int pair = Math.max(0, i - (ContractLimits.MAX_COVERAGE_ITEMS - 2 * signals.length()));
                issues.put(new JSONObject().put("kind", "http").put("result_index", 0).put("reason", "private-canary-" + i)
                        .put("code", codes.get(bucket * 2 + pair / signals.length())).put("signal", signals.getString(pair % signals.length())));
            }
            coverage.put(bucket == 0 ? "provider_failures" : "limitations", issues);
        }
        var details = new ReportDetailsView(RuntimeEnvironment.getApplication(),
                AnalysisPresentation.from(ReportParser.parse(raw.toString())), () -> true);
        details.findViewWithTag("report_details_scope").performClick();
        List<String> visible = texts(details);
        for (String prefix : prefixes) {
            List<String> rows = new ArrayList<>();
            for (String s : visible) if (s.startsWith(prefix)) rows.add(s.substring(prefix.length()));
            assertEquals(prefix, 1, rows.size());
            var terms = Arrays.asList(rows.get(0).split(", "));
            assertEquals(prefix, expected.size(), terms.size());
            assertEquals(prefix, expected, new TreeSet<>(terms));
        }
        assertFalse(String.join("\n", visible).contains("private-canary"));
        assertTrue("Scope must not allocate one child per input item", viewCount(details) <= 12);
        details.findViewWithTag("report_details_scope").performClick();
        assertEquals("Collapsed disclosure retains only the three controls", 4, viewCount(details));
    }

    private static String responseReadFailure() throws Exception {
        var cases = new JSONObject(Files.readString(Path.of("../../testdata/http-stage-timing-contract.json"))).getJSONArray("cases");
        for (int i = 0; i < cases.length(); i++) {
            var item = cases.getJSONObject(i);
            if ("http.simulated.response_read_failed.absent".equals(item.getString("name"))) {
                assertTrue(item.getBoolean("accepted"));
                return new String(Base64.getDecoder().decode(item.getString("wire_base64")), StandardCharsets.UTF_8);
            }
        }
        throw new AssertionError("Missing producer fixture");
    }

    private static int viewCount(View v) {
        int n = 1;
        if (v instanceof ViewGroup group) for (int i = 0; i < group.getChildCount(); i++) n += viewCount(group.getChildAt(i));
        return n;
    }

    private static List<String> texts(View v) {
        List<String> text = new ArrayList<>();
        if (v instanceof TextView label) text.add(label.getText().toString());
        if (v instanceof ViewGroup group) for (int i = 0; i < group.getChildCount(); i++) text.addAll(texts(group.getChildAt(i)));
        return text;
    }
}