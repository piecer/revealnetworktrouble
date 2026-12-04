package com.checknetwork.app;

import static org.junit.Assert.*;

import android.os.Looper;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.core.view.ViewCompat;
import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.state.RequestCoordinator;
import java.nio.file.Files;
import java.nio.file.Path;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=35, qualifiers="ko-w360dp-h640dp-mdpi")
public class ReportOverviewActivityTest {
    @After public void reset() { MainActivity.resetSessionFactoryForTests(); }

    @Test public void passingChecksDoNotHideAWarningInFirstReportPanel() throws Exception {
        String raw=Files.readString(Path.of("../../testdata/trace-observation-healthy-varied-paths-full.json"));
        try (var controller=Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            MainActivity activity=controller.get();
            ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
            activity.renderReadyForTest(raw,ReportParser.parse(raw));
            ViewGroup candidate=(ViewGroup)((ViewGroup)activity.findViewById(R.id.results)).getChildAt(0);
            View overview=candidate.getChildAt(0);
            assertEquals("The report must open with the overview, before evidence or topology", "report_overview",overview.getTag());
            assertTrue(ViewCompat.isAccessibilityHeading(overview.findViewWithTag("overview_headline")));
            assertEquals("추가 확인이 필요합니다",text(overview,"overview_headline"));
            assertTrue(text(overview,"overview_source").contains("API 서버"));
            assertEquals("검사 1건 · 이상 상태 0건 · 분석 소견 1건",text(overview,"overview_counts"));
            assertTrue(text(overview,"overview_observation").contains("경로"));
            assertTrue(text(overview,"overview_next").contains("경로"));
            assertFalse(visible(overview).contains("route.example"));
            assertFalse(visible(overview).contains("finding."));
            assertNotNull(candidate.findViewWithTag("topology_graph"));
            assertFalse(visible(candidate).contains("Evidence directness"));
        }
    }

    @Test public void capturedLocalModeKeepsHttpMismatchAndUntestedProbeSeparate() throws Exception {
        JSONObject http=new JSONObject(scenario("finding.http_unexpected_status"));
        JSONObject probe=new JSONObject(scenario("finding.checker_capacity_unavailable")).getJSONArray("results").getJSONObject(0);
        http.getJSONArray("results").put(probe);
        http.getJSONObject("summary").put("total",2).put("passed",0).put("failed",2);
        http.remove("analysis");
        try (var controller=Robolectric.buildActivity(MainActivity.class).setup()) {
            var activity=controller.get();activity.renderReadyForTest("",ReportParser.parse(http.toString()));
            View root=activity.findViewById(R.id.results).findViewWithTag("report_overview");assertNotNull(root);
            String observed=text(root,"overview_observation");
            JSONObject details=http.getJSONArray("results").getJSONObject(0).getJSONObject("details");
            assertTrue(observed,observed.contains("HTTP "+details.getInt("status_code")));
            assertTrue(observed,observed.contains("예상 "+details.getInt("expected_status")));
            assertTrue(text(root,"overview_source").contains("자동 분석 없음"));
            assertTrue(text(root,"overview_counts").contains("미실시 1건"));
            assertTrue(text(root,"overview_next").contains("URL"));
            assertTrue(text(root,"overview_scope").contains("응답 본문"));
        }
    }

    @Test public void unavailablePartialAndEmptyResultsDoNotBecomeDestinationFailures() throws Exception {
        try (var controller=Robolectric.buildActivity(MainActivity.class).setup()) {
            MainActivity a=controller.get();
            for(String[] sample:new String[][]{
                    {scenario("finding.traceroute_unavailable"),"기기에서 대상을 검사하지 못했습니다"},
                    {Files.readString(Path.of("../../testdata/traceroute-timeout-full-report.json")),"일부 검사를 끝내지 못했습니다"},
                    {"{\"id\":\"e\",\"status\":\"healthy\",\"started_at\":\"2026-09-02T00:00:00Z\",\"duration_ms\":0,\"results\":[],\"summary\":{\"total\":0,\"passed\":0,\"failed\":0}}","반환된 검사 결과가 없습니다"}}) {
                a.renderReadyForTest("",ReportParser.parse(sample[0]));
                assertEquals(sample[1],text(a.findViewById(R.id.results),"overview_headline"));
            }
        }
    }

    private static String scenario(String name) throws Exception {
        var cases=new JSONObject(Files.readString(Path.of("../../testdata/presentation-contract.json"))).getJSONArray("scenarios");
        for (int i=0;i<cases.length();i++) if(name.equals(cases.getJSONObject(i).getString("name"))) return cases.getJSONObject(i).getJSONObject("report").toString();
        throw new AssertionError(name);
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) public void publishedConclusionActionAndCoverageFitPhoneViewport() throws Exception {
        String raw=scenario("control.mixed_greeting_healthy_dns_failed");
        MainActivity.setSessionFactoryForTests(dispatcher -> new DiagnosticsSession(new RequestCoordinator(request -> new RequestCoordinator.CancellableCall() {
            public void start(RequestCoordinator.Callback cb){cb.onSuccess(raw,ReportParser.parse(raw));}
            public void cancel(){}
        }),Runnable::run,null));
        try(var controller=Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            MainActivity a=controller.get();((CheckBox)a.findViewById(R.id.use_remote)).setChecked(true);
            ((TextView)a.findViewById(R.id.api_url)).setText("https://fixture.invalid");
            a.findViewById(R.id.run).performClick(); Shadows.shadowOf(Looper.getMainLooper()).idle();
            View scroll=a.findViewById(R.id.scroll);scroll.measure(View.MeasureSpec.makeMeasureSpec(360,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(640,View.MeasureSpec.EXACTLY));scroll.layout(0,0,360,640);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals(MainActivity.PresentationPhase.RENDERED,a.presentationPhaseForTests());
            View overview=a.findViewById(R.id.results).findViewWithTag("report_overview"); assertNotNull(overview);
            for(String tag:new String[]{"overview_headline","overview_counts","overview_observation","overview_next","overview_scope"}) {
                TextView line=overview.findViewWithTag(tag);Rect visible=new Rect();
                assertTrue(tag+" must be visible after publishing",line.getLocalVisibleRect(visible));
                assertEquals(tag+" must not be clipped",line.getHeight(),visible.height());
                assertEquals(tag+" must wrap",0,line.getLayout().getEllipsisCount(line.getLineCount()-1));
            }
            assertTrue(text(overview,"overview_scope").contains("로그인"));
            assertTrue("A later critical DNS finding must precede the informational cancellation",text(overview,"overview_observation").contains("DNS"));
            Path output=Files.createTempFile(Path.of(System.getenv().getOrDefault("CI_EVIDENCE_DIR",System.getProperty("java.io.tmpdir"))),"overview-ko-360-",".png");
            // Draw through the parent: View.draw(canvas) on the ScrollView itself skips
            // the scroll translation normally applied when the parent draws that child.
            int[] location=new int[2];scroll.getLocationInWindow(location);
            Bitmap image=Bitmap.createBitmap(360,640,Bitmap.Config.ARGB_8888);
            Canvas canvas=new Canvas(image);canvas.translate(-location[0],-location[1]);
            a.getWindow().getDecorView().draw(canvas);
            try(var stream=Files.newOutputStream(output)){assertTrue(image.compress(Bitmap.CompressFormat.PNG,100,stream));}finally{image.recycle();}
            System.out.println("Mounted report viewport: "+output);
        }
    }

    @Test @Config(qualifiers="en-w320dp-h640dp-mdpi") @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void englishOverviewWrapsAtLargeTextWithoutDiscardingNextCheckOrSourceLimits() throws Exception {
        org.robolectric.RuntimeEnvironment.setFontScale(2f);
        try(var controller=Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            MainActivity a=controller.get(); ((CheckBox)a.findViewById(R.id.use_remote)).setChecked(true);
            String raw=Files.readString(Path.of("../../testdata/enrichment-failures-report.json"));
            a.renderReadyForTest(raw,ReportParser.parse(raw));
            View root=a.findViewById(R.id.results).findViewWithTag("report_overview");
            View scroll=a.findViewById(R.id.scroll);scroll.measure(View.MeasureSpec.makeMeasureSpec(320,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(640,View.MeasureSpec.EXACTLY));scroll.layout(0,0,320,640);
            assertTrue(text(root,"overview_scope").contains("supplementary lookups"));
            for(String tag:new String[]{"overview_headline","overview_counts","overview_observation","overview_next","overview_scope"}) {
                TextView v=root.findViewWithTag(tag);var layout=v.getLayout();assertNotNull(layout);
                assertTrue(v.getWidth()>0 && v.getWidth()<=320);
                for(int i=0;i<layout.getLineCount();i++) assertEquals(0,layout.getEllipsisCount(i));
                assertTrue(layout.getLineBottom(layout.getLineCount()-1)+v.getCompoundPaddingTop()+v.getCompoundPaddingBottom()<=v.getHeight());
            }
        } finally { org.robolectric.RuntimeEnvironment.setFontScale(1f); }
    }

    @Test public void queuedScrollForReplacedReportCannotMoveSuccessorViewport() throws Exception {
        String raw=scenario("control.dns_only_healthy");
        MainActivity.setSessionFactoryForTests(dispatcher -> new DiagnosticsSession(new RequestCoordinator(request -> new RequestCoordinator.CancellableCall() {
            public void start(RequestCoordinator.Callback cb) { cb.onSuccess(raw,ReportParser.parse(raw)); }
            public void cancel() { }
        }),Runnable::run,null));
        var posted=new java.util.ArrayList<Runnable>();
        var renderer=MainActivity.defaultPresentationRendererForTests();
        MainActivity.setPresentationRendererForTests((a,p,checkpoint)->{
            LinearLayout candidate=(LinearLayout)renderer.render(a,p,checkpoint);
            View overview=candidate.getChildAt(0);
            candidate.removeViewAt(0);
            // Use the real overview and capture the actual post-layout delivery at View.post.
            LinearLayout anchor=new LinearLayout(a) {
                @Override public boolean post(Runnable r) { posted.add(r); return true; }
            };
            anchor.setOrientation(LinearLayout.VERTICAL);anchor.setTag("report_overview");
            anchor.addView(overview);candidate.addView(anchor,0);return candidate;
        });
        try(var controller=Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            MainActivity a=controller.get();ScrollView scroll=a.findViewById(R.id.scroll);
            for(int run=0;run<2;run++) {
                a.findViewById(R.id.run).performClick();Shadows.shadowOf(Looper.getMainLooper()).idle();
                scroll.measure(View.MeasureSpec.makeMeasureSpec(360,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(640,View.MeasureSpec.EXACTLY));scroll.layout(0,0,360,640);
                assertEquals(MainActivity.PresentationPhase.RENDERED,a.presentationPhaseForTests());
                assertEquals(run+1,posted.size());
            }
            assertTrue(a.findViewById(R.id.report).isFocused());scroll.scrollTo(0,0);
            posted.get(0).run();assertEquals(0,scroll.getScrollY());
            posted.get(1).run();assertTrue(scroll.getScrollY()>0);
        }
    }

    static String text(View root,String tag) {
        TextView view=root.findViewWithTag(tag); assertNotNull(tag,view);return view.getText().toString();
    }
    static String visible(View view) {
        if(view.getVisibility()!=View.VISIBLE)return "";
        StringBuilder out=new StringBuilder();
        if(view instanceof TextView text)out.append(text.getText()).append('\n');
        if(view instanceof ViewGroup group)for(int i=0;i<group.getChildCount();i++)out.append(visible(group.getChildAt(i)));
        return out.toString();
    }
}
