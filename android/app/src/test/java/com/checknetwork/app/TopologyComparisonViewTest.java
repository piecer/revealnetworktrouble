package com.checknetwork.app;

import static org.junit.Assert.*;
import android.view.View;
import android.os.Looper;
import android.widget.Spinner;
import com.checknetwork.app.core.Report;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.Shadows;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.GraphicsMode;

/** Real host native Canvas, fixture topology only; not device/transit-network evidence. */
@RunWith(RobolectricTestRunner.class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class TopologyComparisonViewTest {
    ActivityController<MainActivity> controller;
    @After public void close(){if(controller!=null)controller.pause().stop().destroy();MainActivity.resetSessionFactoryForTests();org.robolectric.RuntimeEnvironment.setFontScale(1f);}
    TopologyGraphView mount(Report report){
        controller=Robolectric.buildActivity(MainActivity.class).setup().visible();
        controller.get().renderReadyForTest("comparison fixture replay",report);idle();
        TopologyGraphView view=controller.get().findViewById(R.id.results).findViewWithTag("topology_graph");
        assertNotNull(view);layout(view,360);return view;
    }
    static void idle(){Shadows.shadowOf(Looper.getMainLooper()).idle();}
    static void layout(View v,int width){v.measure(View.MeasureSpec.makeMeasureSpec(width,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(0,View.MeasureSpec.UNSPECIFIED));v.layout(0,0,width,v.getMeasuredHeight());}
    static int occurrence(TopologyGraphView v,int route,int position){for(int i=0;i<v.projectionForTests().nodes().size();i++){var n=v.projectionForTests().nodes().get(i);if(n.route()==route&&n.position()==position)return i;}throw new AssertionError("missing occurrence");}
    static String details(TopologyGraphView v){return ((android.widget.TextView)v.findViewWithTag("topology_details")).getText().toString();}
    static android.graphics.Bitmap bitmap(View v){var b=android.graphics.Bitmap.createBitmap(v.getWidth(),v.getHeight(),android.graphics.Bitmap.Config.ARGB_8888);b.eraseColor(0xff101b2c);v.draw(new android.graphics.Canvas(b));return b;}
    static void screenshot(View view,String name) throws Exception {
        // Capture the committed checked state, not a mid-transition checkbox animation.
        view.jumpDrawablesToCurrentState();
        var root=java.nio.file.Path.of(System.getenv().getOrDefault("CI_EVIDENCE_DIR",System.getenv().getOrDefault("TMPDIR",System.getProperty("java.io.tmpdir"))),"screenshots");java.nio.file.Files.createDirectories(root);
        var file=java.nio.file.Files.createTempFile(root,name+"-",".png");try(var out=java.nio.file.Files.newOutputStream(file)){assertTrue(bitmap(view).compress(android.graphics.Bitmap.CompressFormat.PNG,100,out));}System.out.println("Native Canvas fixture screenshot: "+file);
    }
    static void touch(View view,int action,float x,float y){var e=android.view.MotionEvent.obtain(0,10,action,x,y,0);try{view.onTouchEvent(e);}finally{e.recycle();}}
    @Test public void compactRangeKeepsRouteOrderAndDoesNotClaimAnExactTtl() throws Exception {
        var report=com.checknetwork.app.core.ReportParser.parse(
                com.checknetwork.app.core.GeoDetailsTest.fixture("compact-observation-integrity-report.json"));
        var view=mount(report);
        int last=occurrence(view,1,3);
        var node=view.projectionForTests().nodes().get(last);
        assertEquals(1,node.ttlMin());assertEquals(3,node.ttlMax());
        assertTrue(view.nodePointForTests(last).x>view.nodePointForTests(occurrence(view,1,2)).x);
        assertNotEquals(view.nodePointForTests(occurrence(view,0,1)),view.nodePointForTests(last));
        ((Spinner)view.findViewWithTag("topology_nodes")).setSelection(last);idle();
        assertTrue(details(view),details(view).contains("1–3"));
        view.findViewWithTag("topology_hide").performClick();
        assertTrue(view.nodePointForTests(occurrence(view,1,3)).x>view.nodePointForTests(occurrence(view,1,1)).x);
    }

    @Test public void sharedDragMovesEveryOccurrenceAndHideUnknownPreservesThePartialTail() throws Exception {
        var report=TopologyComparisonFixtures.mixed();String facts=report.results().toString();var v=mount(report);layout(v,1080);
        var before=v.nodePointForTests(occurrence(v,0,1));var tail=v.nodePointForTests(occurrence(v,0,4));View canvas=v.findViewWithTag("topology_canvas");var image=bitmap(canvas);var projection=v.projectionForTests();
        touch(canvas,0,before.x,before.y);touch(canvas,2,before.x+30,before.y-25);touch(canvas,1,before.x+30,before.y-25);
        for(int r=0;r<3;r++){var after=v.nodePointForTests(occurrence(v,r,1));assertEquals(before.x+30,after.x,.01);assertEquals(before.y-25,after.y,.01);}
        assertEquals(tail,v.nodePointForTests(occurrence(v,0,4)));assertSame(projection,v.projectionForTests());assertFalse(image.sameAs(bitmap(canvas)));
        v.findViewWithTag("topology_hide").performClick();assertEquals(13,v.projectionForTests().nodes().size());
        var bridge=v.projectionForTests().edges().stream().filter(e->e.route()==2&&e.omittedHops()==2).findFirst().orElseThrow();assertTrue(bridge.inferred());
        assertEquals("192.0.2.9",v.projectionForTests().nodes().get(occurrence(v,2,4)).address());
        v.findViewWithTag("topology_hide").performClick();assertEquals(14,v.projectionForTests().nodes().size());assertEquals(facts,report.results().toString());
        ((Spinner)v.findViewWithTag("topology_nodes")).setSelection(occurrence(v,0,1));idle();layout(v,360);v.findViewWithTag("topology_reset").performClick();
        screenshot(canvas,"comparison-mixed-native-canvas-360");screenshot(v,"comparison-mixed-native-panel-360");
    }
    @Test public void absentRttIsCountedAndNeverConvertedToZeroOrAnotherObservation() throws Exception {
        var raw=new org.json.JSONObject(TopologyComparisonFixtures.mixedRaw());raw.getJSONArray("results").getJSONObject(0).getJSONObject("details").getJSONArray("attempts").getJSONObject(1).getJSONObject("topology").getJSONArray("nodes").getJSONObject(1).remove("latency_ms");
        var v=mount(com.checknetwork.app.core.ReportParser.parse(raw.toString()));((Spinner)v.findViewWithTag("topology_nodes")).setSelection(occurrence(v,1,1));idle();
        String d=details(v);assertTrue(d,d.contains("unavailable: 1"));assertTrue(d,d.contains("11.00–111.00 ms"));assertTrue(d,d.contains("RTT unavailable"));
    }
    @Test @org.robolectric.annotation.Config(qualifiers="ko-rKR-w360dp-h900dp-mdpi")
    public void koreanCombinedControlsAndSharedDetailsRenderWithNativeCanvas() throws Exception {
        var v=mount(TopologyComparisonFixtures.mixed());((Spinner)v.findViewWithTag("topology_nodes")).setSelection(occurrence(v,0,1));idle();layout(v,360);
        var routes=(Spinner)v.findViewWithTag("topology_routes");assertEquals("관측 경로 합쳐 보기",routes.getSelectedItem().toString());
        assertTrue(details(v),details(v).contains("표시된 관측 3개"));assertTrue(((android.widget.CheckBox)v.findViewWithTag("topology_include_partial")).getText().toString().contains("중단"));
        screenshot(v.findViewWithTag("topology_canvas"),"comparison-ko-native-canvas-360");screenshot(v,"comparison-ko-native-panel-360");
    }
    @Test @org.robolectric.annotation.Config(qualifiers="en-rUS-w320dp-h900dp-mdpi")
    public void boundedIndividualControlIsReadableAtNarrowWidthAndLargeFont() throws Exception {
        org.robolectric.RuntimeEnvironment.setFontScale(2f);var v=mount(TopologyComparisonFixtures.mixed());
        Spinner routes=v.findViewWithTag("topology_routes");routes.setSelection(3);idle();layout(v,320);
        var selected=(android.widget.TextView)routes.getSelectedView();
        assertFalse("Selected control must use a short stable identity; full target belongs in chooser/details",selected.getText().toString().contains(".example"));
        assertEquals(0,selected.getLayout().getEllipsisCount(selected.getLayout().getLineCount()-1));
        routes.performClick();idle();var dialog=org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();assertNotNull("Use a readable bounded dialog, not a horizontally clipped dropdown",dialog);
        var list=dialog.getListView();assertEquals(5,list.getCount());
        var row=(android.widget.TextView)list.getAdapter().getView(3,null,list);layout(row,280);
        assertTrue(row.getText().toString(),row.getText().toString().contains("comparison-1.example"));
        assertEquals(0,row.getLayout().getEllipsisCount(row.getLayout().getLineCount()-1));
        assertTrue("Full choice must wrap instead of clip",row.getLayout().getLineCount()>1);
        screenshot(row,"comparison-choice-row-en-320-font2");
        list.performItemClick(row,3,list.getAdapter().getItemId(3));idle();assertEquals(2,v.selectedRouteForTests());
    }
    @Test public void mixedCoverageCountsOccurrencesSeparatelyFromSharedDisplayNodes() throws Exception {
        var v=mount(TopologyComparisonFixtures.mixed());
        String state=((android.widget.TextView)v.findViewWithTag("topology_status")).getText().toString();
        assertTrue(state,state.contains("Completed: 2"));assertTrue(state,state.contains("Interrupted: 1"));assertTrue(state,state.contains("No observations: 1"));
        assertTrue("Only interrupted attempts are incomplete, not the completed routes: "+state,state.contains("Interrupted attempts only:"));
        assertTrue("Coverage must not call 14 occurrences fourteen visible nodes: "+state,state.contains("10 display nodes"));
        assertTrue(state,state.contains("14/14"));assertTrue(state,state.contains("11/11"));assertTrue(state,state.contains("Omitted: 0"));
        Spinner routes=v.findViewWithTag("topology_routes");routes.setSelection(4);idle();
        assertTrue(v.projectionForTests().nodes().isEmpty());state=((android.widget.TextView)v.findViewWithTag("topology_status")).getText().toString();
        assertTrue(state,state.contains("timeout"));assertTrue(state,state.contains("does not establish network failure"));
    }
    @Test public void interruptedEdgesHaveDistinctNativeStrokeNotCompletedStyle() throws Exception {
        String[] hops={"local","192.0.2.1","192.0.2.2"};
        var completed=mount(TopologyGraphModelTest.synthetic(1,1,hops,""));var solid=bitmap(completed.findViewWithTag("topology_canvas"));
        controller.pause().stop().destroy();controller=null;
        var interrupted=mount(TopologyGraphModelTest.synthetic(1,1,hops,"timeout"));var dotted=bitmap(interrupted.findViewWithTag("topology_canvas"));
        assertFalse("Interrupted provenance must be visible on Canvas, not only status text",solid.sameAs(dotted));
        int color=android.graphics.Color.HSVToColor(new float[]{173,.58f,.95f}),solidPixels=0,dottedPixels=0;
        for(int y=0;y<solid.getHeight();y++)for(int x=0;x<solid.getWidth();x++){if(solid.getPixel(x,y)==color)solidPixels++;if(dotted.getPixel(x,y)==color)dottedPixels++;}
        assertTrue("Interrupted stroke is dotted",dottedPixels<solidPixels);
    }
    @Test public void coincidentSharedEdgesKeepBothAttemptColorsInsteadOfOverpainting() throws Exception {
        var v=mount(TopologyComparisonFixtures.mixed());layout(v,1080);
        var from=v.nodePointForTests(occurrence(v,0,3));var to=v.nodePointForTests(occurrence(v,0,4));
        var image=bitmap(v.findViewWithTag("topology_canvas"));
        for(int route=0;route<2;route++){
            int color=android.graphics.Color.HSVToColor(new float[]{(route*67+173)%360,.58f,.95f}),count=0;
            for(int y=(int)Math.min(from.y,to.y)-45;y<(int)Math.max(from.y,to.y)+45;y++)for(int x=(int)from.x+35;x<(int)to.x-35;x++)if(image.getPixel(x,y)==color)count++;
            assertTrue("Each shared segment needs its own visible attempt curve, route "+route+": "+count,count>5);
        }
        assertNotEquals(v.nodePointForTests(occurrence(v,0,2)),v.nodePointForTests(occurrence(v,1,2)));
        assertEquals(v.nodePointForTests(occurrence(v,0,3)),v.nodePointForTests(occurrence(v,1,3)));
    }
    @Test public void sharedRttShowsRangeAndEveryContributionWithoutLastWriterWins() throws Exception {
        var v=mount(TopologyComparisonFixtures.mixed());Spinner nodes=v.findViewWithTag("topology_nodes");
        nodes.setSelection(occurrence(v,0,1));idle();layout(v,360);
        String detail=details(v);assertTrue(detail,detail.contains("11.00–111.00 ms"));assertTrue(detail,detail.contains("3 observations"));
        Spinner contributors=v.findViewWithTag("topology_contributions");assertNotNull(contributors);assertEquals(3,contributors.getCount());
        for(int i=0;i<3;i++){
            contributors.setSelection(i);idle();
            detail=details(v);assertTrue(detail,detail.contains(String.format(java.util.Locale.ROOT,"%.2f",11.0+i*50)));
            assertTrue(detail,detail.contains("comparison-"+(i/2)+".example"));
            assertTrue(detail,detail.contains(i==2?"Interrupted":"Completed"));
            assertTrue(detail,detail.contains("11.00–111.00 ms"));
        }
        layout(v,360);var p=v.nodePointForTests(occurrence(v,0,1));var image=bitmap(v.findViewWithTag("topology_canvas"));
        java.util.Set<Integer> colors=new java.util.HashSet<>();
        for(int y=(int)p.y-15;y<=(int)p.y+15;y++)for(int x=(int)p.x-15;x<=(int)p.x+15;x++)colors.add(image.getPixel(x,y));
        assertTrue("Every RTT band must be visible, not the first/last fill",colors.containsAll(java.util.List.of(0xff49d9b2,0xfff1c565,0xffff876e)));
    }
    @Test public void allPartialDefaultIncludesEveryRouteAndFilterDoesNotEraseCatalog() throws Exception {
        var report=TopologyGraphModelTest.synthetic(2,2,new String[]{"local","192.0.2.1","?","?","192.0.2.8"},"timeout");
        var v=mount(report);assertEquals("Never default to an arbitrary partial route",-1,v.selectedRouteForTests());
        assertEquals(16,v.projectionForTests().nodes().size());
        android.widget.CheckBox partial=v.findViewWithTag("topology_include_partial");assertNotNull(partial);assertTrue(partial.isChecked());
        String state=((android.widget.TextView)v.findViewWithTag("topology_status")).getText().toString();
        assertTrue(state,state.contains("Interrupted: 4"));assertTrue(state,state.contains("Completed: 0"));
        partial.performClick();assertTrue(v.projectionForTests().nodes().isEmpty());
        Spinner routes=v.findViewWithTag("topology_routes");assertEquals(5,routes.getCount());
        routes.setSelection(4);idle();assertEquals(4,v.projectionForTests().nodes().size());assertFalse(partial.isEnabled());
        routes.setSelection(0);idle();assertTrue(v.projectionForTests().nodes().isEmpty());assertTrue(partial.isEnabled());
        partial.performClick();assertEquals(16,v.projectionForTests().nodes().size());
        assertTrue(com.checknetwork.app.core.TopologyGraphModel.from(report).project(-1,false).nodes().isEmpty());
    }
    @Test public void defaultCanvasActuallySharesObservedHopPositionsRatherThanSeparateLanes() throws Exception {
        var v=mount(TopologyGraphModelTest.synthetic(2,2,new String[]{"local","192.0.2.1","192.0.2.2"},""));
        assertEquals(-1,v.selectedRouteForTests());
        for(int route=1;route<4;route++)for(int hop=1;hop<3;hop++)
            assertEquals("Same observed IP and TTL must be ONE visible node",v.nodePointForTests(occurrence(v,0,hop)),v.nodePointForTests(occurrence(v,route,hop)));
        assertNotEquals(v.nodePointForTests(occurrence(v,0,0)),v.nodePointForTests(occurrence(v,1,0)));
        assertEquals(12,v.projectionForTests().nodes().size());
        Spinner routes=v.findViewWithTag("topology_routes");assertEquals(5,routes.getCount());
        routes.setSelection(4);idle();assertEquals(3,v.selectedRouteForTests());assertEquals(3,v.projectionForTests().nodes().size());
        routes.setSelection(0);idle();assertEquals(-1,v.selectedRouteForTests());
        assertEquals(v.nodePointForTests(occurrence(v,0,1)),v.nodePointForTests(occurrence(v,3,1)));
    }
}
