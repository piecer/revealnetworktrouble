package com.checknetwork.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.content.res.Configuration;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.TextView;
import androidx.core.view.ViewCompat;
import com.checknetwork.app.core.AnalysisPresentationRegistry;
import com.checknetwork.app.core.ReportParser;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ReportDetailsViewTest {
    @Test public void reportDoesNotMountEvidenceBeforeTheUserAsks() throws Exception {
        var controller = Robolectric.buildActivity(MainActivity.class).setup();
        try {
            var report = ReportParser.parse(fixture("checker-execution-report.json"));
            var presentation = AnalysisPresentation.from(report);
            View root = MainActivity.defaultPresentationRendererForTests().render(controller.get(), presentation, ignored -> {});
            String evidence = presentation.blocks().stream().filter(b -> b.key().equals("supporting_evidence"))
                    .findFirst().orElseThrow().body();
            assertFalse("Supporting evidence was mounted before disclosure: " + evidence, texts(root).contains(evidence));
            assertNotNull("Check outcomes must be reachable", root.findViewWithTag("report_details_checks"));
        } finally {
            controller.pause().stop().destroy();
        }
    }

    @Test public void replacedReportDropsItsOpenPageAndRetainedControlsCannotReopenIt() throws Exception {
        String raw = fixture("checker-execution-report.json");
        var report = ReportParser.parse(raw);
        try (var controller = Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            var activity = controller.get();
            ((CheckBox) activity.findViewById(R.id.use_remote)).setChecked(true);
            activity.renderReadyForTest(raw, report);
            View old = activity.findViewById(R.id.results).findViewWithTag("report_details");
            List<String> closed = texts(old);
            View toggle = old.findViewWithTag("report_details_analysis");
            toggle.performClick();
            View next = old.findViewWithTag("report_details_next");
            assertNotNull(next);
            activity.renderReadyForTest(raw, report);
            View successor = activity.findViewById(R.id.results).findViewWithTag("report_details");
            assertNotSame(old, successor);
            assertEquals(closed, texts(successor));
            assertEquals("A replaced report must unmount its evidence", closed, texts(old));
            next.performClick();
            toggle.performClick();
            assertEquals(closed, texts(old));
            assertEquals(closed, texts(successor));
            successor.findViewWithTag("report_details_analysis").performClick();
            assertNotNull(successor.findViewWithTag("report_details_next"));
        }
    }

    @Test public void everySafeBlockRemainsReachableWithOnlyOnePageMounted() throws Exception {
        Context c = localized(Locale.ENGLISH);
        var contract = new JSONObject(fixture("presentation-contract.json")).getJSONArray("scenarios");
        // Includes each finding family, empty findings, healthy greetings and a greeting after a finding.
        for (int i = 0; i < contract.length(); i++) walk(c, contract.getJSONObject(i).getJSONObject("report").toString(), false);
        walk(c, fixture("enrichment-failures-report.json"), false);
        walk(c, fixture("compact-route-visual-report.json"), false);
        walk(c, fixture("maximum-analysis-report.json").replace("max-00.example.test", "private-canary.invalid"), false);
        var legacy = new JSONObject(fixture("checker-execution-report.json"));
        legacy.remove("analysis");
        walk(c, legacy.toString(), false);
        walk(c, legacy.toString(), true);
    }

    private void walk(Context c, String raw, boolean local) {
        var report = ReportParser.parse(raw);
        var p = AnalysisPresentation.from(report, local);
        var view = new ReportDetailsView(c, p, () -> true);
        int closed = count(view);
        assertTrue("Only the section buttons should be mounted", closed <= 4);

        Button checks = view.findViewWithTag("report_details_checks");
        checks.performClick();
        assertTrue(texts(view).containsAll(p.checkRows(c)));
        assertTrue(texts(view).contains("Result summary"));
        assertTrue("At most 20 check rows", count(view) <= 26);
        assertPrivate(view, p);

        List<AnalysisPresentation.Block> semantic = new ArrayList<>();
        for (var b : p.blocks()) if (!b.folded() && AnalysisPresentationRegistry.semanticKeys().contains(b.key())) semantic.add(b);
        Button analysis = view.findViewWithTag("report_details_analysis");
        if (local) assertNull(analysis);
        else {
            analysis.performClick();
            assertFalse(texts(view).contains("Result summary"));
            int fields = AnalysisPresentationRegistry.semanticKeys().size();
            assertTrue(semantic.size() > 0 && semantic.size() % fields == 0);
            int pages = semantic.size() / fields;
            for (int page = 0; page < pages; page++) {
                var mounted = texts(view);
                var expected = new ArrayList<String>();
                for (int n = 0; n < fields; n++) {
                    var block = semantic.get(page * fields + n);
                    expected.add(block.heading());
                    expected.add(block.body());
                }
                assertTrue("Every field on page " + page, Collections.indexOfSubList(mounted, expected) >= 0);
                assertEquals(1, Collections.frequency(mounted, "Supporting evidence"));
                String position = c.getString(R.string.report_details_position, page + 1, pages);
                var findings = report.analysis().map(a -> a.findings()).orElse(List.of());
                String title = page < findings.size() ? c.getString(R.string.report_details_finding_title, position,
                        c.getString(ReportFindingCopy.observation(findings.get(page).code()))) : position;
                assertTrue(title, mounted.contains(title));
                assertTrue("Only one set of six fields", count(view) <= 21);
                assertPrivate(view, p);
                Button next = view.findViewWithTag("report_details_next");
                if (page + 1 < pages) { assertTrue(next.isEnabled()); next.performClick(); }
                else assertTrue(next == null || !next.isEnabled());
            }
        }

        Button scope = view.findViewWithTag("report_details_scope");
        scope.performClick();
        var mounted = texts(view);
        assertFalse(mounted.contains("Supporting evidence"));
        for (var b : p.blocks()) if (!b.folded() && !b.key().equals("result_summary") && !semantic.contains(b)) {
            assertTrue(b.key(), mounted.contains(b.heading()));
            assertTrue(b.key(), mounted.contains(b.body()));
        }
        assertPrivate(view, p);
        scope.performClick();
        assertEquals(closed, count(view));
    }

    @Test public void koreanControlsDescribeTheirStateAndRevokedPagesCannotNavigate() throws Exception {
        Context c = localized(Locale.KOREAN);
        var report = ReportParser.parse(fixture("checker-execution-report.json"));
        var p = AnalysisPresentation.from(report);
        AtomicBoolean current = new AtomicBoolean(true);
        var view = new ReportDetailsView(c, p, current::get);
        Button checks = view.findViewWithTag("report_details_checks");
        Button analysis = view.findViewWithTag("report_details_analysis");
        Button scope = view.findViewWithTag("report_details_scope");
        assertEquals(List.of("검사 결과 보기", "분석 결과 및 근거 보기", "검사 범위, 시간 및 한계 보기"), texts(view));
        for (Button b : List.of(checks, analysis, scope)) {
            assertEquals("접힘", ViewCompat.getStateDescription(b));
            assertTrue(b.isFocusable());
            assertTrue(b.getMinHeight() >= Math.round(48 * c.getResources().getDisplayMetrics().density));
        }
        analysis.performClick();
        assertEquals("펼쳐짐", ViewCompat.getStateDescription(analysis));
        Button next = view.findViewWithTag("report_details_next");
        assertEquals("다음 항목", next.getText());
        var pageOne = texts(view);
        assertTrue(pageOne.contains("판단 근거"));
        next.performClick();
        var pageTwo = texts(view);
        assertNotEquals(pageOne, pageTwo);
        var last = report.analysis().orElseThrow().findings().get(1);
        assertTrue(pageTwo.stream().anyMatch(t -> t.contains(c.getString(ReportFindingCopy.observation(last.code())))));
        view.findViewWithTag("report_details_previous").performClick();
        assertEquals(pageOne, texts(view));
        scope.performClick();
        analysis.performClick();
        next.performClick(); // retained first page, same report, after close/reopen
        assertEquals(pageOne, texts(view));
        current.set(false);
        view.findViewWithTag("report_details_next").performClick();
        checks.performClick();
        assertEquals(pageOne, texts(view));
        current.set(true);
        checks.performClick();
        assertEquals("접힘", ViewCompat.getStateDescription(analysis));
        assertTrue(texts(view).containsAll(p.checkRows(c)));
        assertFalse(texts(view).contains("판단 근거"));
    }

    @Test public void pagingKeepsNativeNavigationFocusAndAnnouncesOnlyTheNewHeading() throws Exception {
        try (var controller = Robolectric.buildActivity(android.app.Activity.class).setup().visible()) {
            var activity = controller.get();
            var p = AnalysisPresentation.from(ReportParser.parse(fixture("maximum-analysis-report.json")));
            var view = new ReportDetailsView(activity, p, () -> true);
            activity.setContentView(view);
            Button toggle = view.findViewWithTag("report_details_analysis");
            toggle.performClick();
            Button next = view.findViewWithTag("report_details_next");
            assertTrue(next.requestFocusFromTouch());
            // ShadowActivity.getCurrentFocus() is a stored test override; query the actual window tree.
            View decor = activity.getWindow().getDecorView();
            assertSame(next, decor.findFocus());
            next.performClick();
            assertSame("Keep the native navigation control attached between pages", next, view.findViewWithTag("report_details_next"));
            assertSame(next, decor.findFocus());
            String position = activity.getString(R.string.report_details_position, 2, p.findingCodes().size());
            var live = new ArrayList<String>();
            collectPoliteHeadings(view, live);
            assertEquals(1, live.size());
            assertTrue(live.get(0).startsWith(position));
            toggle.performClick();
            assertSame(toggle, decor.findFocus());
        }
    }

    private static void collectPoliteHeadings(View view, List<String> headings) {
        if (view.getAccessibilityLiveRegion() == View.ACCESSIBILITY_LIVE_REGION_POLITE) {
            assertTrue(ViewCompat.isAccessibilityHeading(view));
            headings.add(((TextView) view).getText().toString());
        }
        if (view instanceof ViewGroup group) for (int i = 0; i < group.getChildCount(); i++) collectPoliteHeadings(group.getChildAt(i), headings);
    }

    @Test public void emptyChecksAreExplicitWithoutInventingALocalFinding() {
        var report = ReportParser.parse("{\"id\":\"r\",\"status\":\"healthy\",\"started_at\":\"2026-09-02T00:00:00Z\",\"duration_ms\":0,\"summary\":{\"total\":0,\"failed\":0,\"passed\":0},\"results\":[]}");
        for (Locale locale : List.of(Locale.ENGLISH, Locale.KOREAN)) {
            Context c = localized(locale);
            var view = new ReportDetailsView(c, AnalysisPresentation.from(report, true), () -> true);
            assertNull(view.findViewWithTag("report_details_analysis"));
            view.findViewWithTag("report_details_checks").performClick();
            assertTrue(texts(view).contains(c.getString(R.string.report_details_empty_checks)));
            assertFalse(texts(view).contains("Checks: 0 total"));
        }
    }

    private static void assertPrivate(View view, AnalysisPresentation p) {
        var mounted = texts(view);
        assertFalse(mounted.stream().anyMatch(t -> t.contains("private-canary.invalid")));
        for (var b : p.blocks()) if (b.folded()) {
            assertFalse(mounted.contains(b.heading()));
            assertFalse(mounted.contains(b.body()));
        }
    }

    private static int count(View view) {
        int total = 1;
        if (view instanceof ViewGroup group) for (int i = 0; i < group.getChildCount(); i++) total += count(group.getChildAt(i));
        return total;
    }

    private static Context localized(Locale locale) {
        Context app = RuntimeEnvironment.getApplication();
        Configuration config = new Configuration(app.getResources().getConfiguration());
        config.setLocale(locale);
        return app.createConfigurationContext(config);
    }

    private static String fixture(String name) throws Exception {
        return new String(Files.readAllBytes(Paths.get(System.getProperty("user.dir"), "..", "..", "testdata", name)), StandardCharsets.UTF_8);
    }

    /** Includes GONE descendants: hiding a prebuilt block is not lazy disclosure. */
    private static List<String> texts(View view) {
        List<String> out = new ArrayList<>();
        if (view instanceof TextView text) out.add(text.getText().toString());
        if (view instanceof ViewGroup group) for (int i = 0; i < group.getChildCount(); i++) out.addAll(texts(group.getChildAt(i)));
        return out;
    }
}
