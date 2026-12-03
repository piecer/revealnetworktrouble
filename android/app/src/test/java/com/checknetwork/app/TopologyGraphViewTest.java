package com.checknetwork.app;

import static org.junit.Assert.*;
import android.view.View;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.GraphicsMode;

/** Native Android Canvas fixture replay, not on-device or fresh network evidence. */
@RunWith(RobolectricTestRunner.class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class TopologyGraphViewTest {
    private ActivityController<MainActivity> controller;
    @After public void cleanup(){if(controller!=null)controller.pause().stop().destroy();MainActivity.resetSessionFactoryForTests();}
    private TopologyGraphView mount(com.checknetwork.app.core.Report report) {
        controller=Robolectric.buildActivity(MainActivity.class).setup().visible();
        controller.get().renderReadyForTest("synthetic fixture replay",report);
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        TopologyGraphView view=controller.get().findViewById(R.id.results).findViewWithTag("topology_graph");
        assertNotNull(view);layout(view,1080);return view;
    }
    private static void layout(View view,int width){view.measure(View.MeasureSpec.makeMeasureSpec(width,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(0,View.MeasureSpec.UNSPECIFIED));view.layout(0,0,width,view.getMeasuredHeight());}
    private static void route(TopologyGraphView view,int index){android.widget.Spinner spinner=view.findViewWithTag("topology_routes");spinner.setSelection(index+1);org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();layout(view,1080);assertEquals(index,view.selectedRouteForTests());}
    private static android.graphics.Bitmap bitmap(View view){android.graphics.Bitmap bitmap=android.graphics.Bitmap.createBitmap(view.getWidth(),view.getHeight(),android.graphics.Bitmap.Config.ARGB_8888);bitmap.eraseColor(0xff101b2c);view.draw(new android.graphics.Canvas(bitmap));return bitmap;}
    private static void screenshot(View view,String name) throws Exception {java.nio.file.Path file=java.nio.file.Path.of(System.getenv().getOrDefault("TMPDIR",System.getProperty("java.io.tmpdir")),name);try(var stream=java.nio.file.Files.newOutputStream(file)){assertTrue(bitmap(view).compress(android.graphics.Bitmap.CompressFormat.PNG,100,stream));}}
    private static String[] thirtyHops(){String[] hops=new String[31];hops[0]="local";for(int i=1;i<hops.length;i++)hops[i]="192.0.2."+i;return hops;}
    private static void assertFitted(TopologyGraphView view,float inset){
        View canvas=view.findViewWithTag("topology_canvas");
        for(int i=0;i<view.projectionForTests().nodes().size();i++){
            var p=view.nodePointForTests(i);String message="node "+i+" at "+p+" in "+canvas.getWidth()+"x"+canvas.getHeight();
            assertTrue(message,Float.isFinite(p.x)&&Float.isFinite(p.y));
            assertTrue(message,p.x>=inset&&p.x<canvas.getWidth()-inset);
            assertTrue(message,p.y>=inset&&p.y<canvas.getHeight()-inset);
        }
    }
    @Test public void resetFitsThirtyHopRouteIncludingEndpointRingsAtNarrowWidths() throws Exception {
        TopologyGraphView view=mount(TopologyGraphModelTest.synthetic(1,1,thirtyHops(),""));route(view,0);
        var projection=view.projectionForTests();assertEquals(31,projection.nodes().size());
        for(int width:new int[]{360,120,32,1080,1}){
            layout(view,width);view.findViewWithTag("topology_reset").performClick();
            // At sub-glyph widths only the centers can fit; no claim of overview legibility.
            assertFitted(view,width>=32?14:0);assertSame(projection,view.projectionForTests());
        }
        layout(view,360);screenshot(view,"topology-thirty-hop-reset-fit.png");
    }
    @Test public void zoomFromSubFloorFitIsMultiplicativeAndZoomOutReturnsToFit() throws Exception {
        TopologyGraphView view=mount(TopologyGraphModelTest.synthetic(1,1,thirtyHops(),""));route(view,0);
        View canvas=view.findViewWithTag("topology_canvas");var projection=view.projectionForTests();
        for(int width:new int[]{360,32,1}){
            layout(view,width);view.findViewWithTag("topology_reset").performClick();
            var first=view.nodePointForTests(0);var tail=view.nodePointForTests(30);float span=tail.x-first.x;
            view.findViewWithTag("topology_zoom_in").performClick();
            assertEquals("zoom in must not jump up to the old floor",span*1.25f,view.nodePointForTests(30).x-view.nodePointForTests(0).x,.001f);
            assertEquals(width/2f+(tail.x-width/2f)*1.25f,view.nodePointForTests(30).x,.001f);
            view.findViewWithTag("topology_zoom_out").performClick();
            assertEquals(tail.x,view.nodePointForTests(30).x,.001f);
            for(int i=0;i<4;i++)view.findViewWithTag("topology_zoom_out").performClick();
            assertEquals("zoom out at fit must not enlarge or disappear",span,view.nodePointForTests(30).x-view.nodePointForTests(0).x,.001f);
            assertFitted(view,0);
            canvas.onKeyDown(android.view.KeyEvent.KEYCODE_PLUS,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_PLUS));
            assertEquals(span*1.25f,view.nodePointForTests(30).x-view.nodePointForTests(0).x,.001f);
            canvas.onKeyDown(android.view.KeyEvent.KEYCODE_MINUS,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_MINUS));
            assertEquals(span,view.nodePointForTests(30).x-view.nodePointForTests(0).x,.001f);
            assertSame(projection,view.projectionForTests());
        }
    }
    @Test public void maximumCombinedGraphFitsAllFiveHundredNodesAndKeepsEveryRouteSelectable() throws Exception {
        var report=TopologyGraphModelTest.synthetic(20,10,thirtyHops(),"");var facts=report.results().stream().map(result->result.details().toString()).toList();
        TopologyGraphView view=mount(report);var projection=view.projectionForTests();
        assertEquals(500,projection.nodes().size());assertEquals(300,projection.edges().size());assertEquals(6200,projection.totalNodes());
        android.widget.Spinner routes=view.findViewWithTag("topology_routes");assertEquals(201,routes.getCount());
        View canvas=view.findViewWithTag("topology_canvas");
        for(int[] size:new int[][]{{360,360},{120,360},{32,32},{1,1},{1080,720}}){
            layout(view,size[0]);canvas.layout(0,0,size[0],size[1]);view.findViewWithTag("topology_reset").performClick();
            assertFitted(view,size[0]>=32&&size[1]>=32?14:0);
            var first=view.nodePointForTests(0);var tail=view.nodePointForTests(499);float span=tail.y-first.y;
            view.findViewWithTag("topology_zoom_in").performClick();
            assertEquals(span*1.25f,view.nodePointForTests(499).y-view.nodePointForTests(0).y,.001f);
            view.findViewWithTag("topology_zoom_out").performClick();
            view.findViewWithTag("topology_zoom_out").performClick();
            assertEquals(span,view.nodePointForTests(499).y-view.nodePointForTests(0).y,.001f);
            assertFitted(view,0);assertSame(projection,view.projectionForTests());
        }
        layout(view,360);view.findViewWithTag("topology_reset").performClick();screenshot(view,"topology-max-combined-fit.png");
        for(int index=0;index<200;index++){
            route(view,index);layout(view,360);assertEquals(31,view.projectionForTests().nodes().size());assertFitted(view,14);
            ((android.widget.Spinner)view.findViewWithTag("topology_nodes")).setSelection(30);
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
            layout(view,360);assertFitted(view,14);
            String details=((android.widget.TextView)view.findViewWithTag("topology_details")).getText().toString();
            assertTrue(details,details.contains("TTL 30"));assertTrue(details,details.contains("192.0.2.30"));assertTrue(details,details.contains("75.00"));
        }
        screenshot(view,"topology-max-last-route-fit-details.png");route(view,-1);assertEquals(projection,view.projectionForTests());assertEquals(facts,report.results().stream().map(result->result.details().toString()).toList());
    }
    @Test public void smallFitRetainsPanDragKeyboardSelectionInspectorAndResetWithoutChangingFacts() throws Exception {
        var report=TopologyGraphModelTest.synthetic(1,1,thirtyHops(),"");var facts=report.results().stream().map(result->result.details().toString()).toList();
        TopologyGraphView view=mount(report);route(view,0);layout(view,360);var projection=view.projectionForTests();
        View canvas=view.findViewWithTag("topology_canvas");
        ((android.widget.Spinner)view.findViewWithTag("topology_nodes")).setSelection(30);
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        // Spinner publication can trigger the Activity's own layout; pin our fixture viewport afterwards.
        layout(view,360);var fitted=view.nodePointForTests(30);
        assertTrue(((android.widget.TextView)view.findViewWithTag("topology_details")).getText().toString().contains("TTL 30"));
        for(int i=0;i<10;i++)view.findViewWithTag("topology_zoom_in").performClick();
        var tail=view.nodePointForTests(30);float dx=canvas.getWidth()/2f-tail.x;
        touch(canvas,0,10,10);touch(canvas,2,10+dx,30);touch(canvas,1,10+dx,30);
        var recovered=view.nodePointForTests(30);assertEquals(canvas.getWidth()/2f,recovered.x,.01f);assertEquals(tail.y+20,recovered.y,.01f);
        touch(canvas,0,recovered.x,recovered.y);touch(canvas,2,recovered.x+24,recovered.y-20);touch(canvas,1,recovered.x+24,recovered.y-20);
        assertEquals(recovered.x+24,view.nodePointForTests(30).x,.01f);assertEquals(recovered.y-20,view.nodePointForTests(30).y,.01f);
        assertTrue(((android.widget.TextView)view.findViewWithTag("topology_details")).getText().toString().contains("TTL 30"));
        canvas.onKeyDown(android.view.KeyEvent.KEYCODE_DPAD_LEFT,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_DPAD_LEFT));
        assertTrue(((android.widget.TextView)view.findViewWithTag("topology_details")).getText().toString().contains("TTL 29"));
        canvas.onKeyDown(android.view.KeyEvent.KEYCODE_DPAD_RIGHT,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_DPAD_RIGHT));
        var beforePan=view.nodePointForTests(30);
        canvas.onKeyDown(android.view.KeyEvent.KEYCODE_DPAD_UP,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_DPAD_UP));
        assertTrue(view.nodePointForTests(30).y>beforePan.y);
        canvas.onKeyDown(android.view.KeyEvent.KEYCODE_DPAD_DOWN,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_DPAD_DOWN));
        assertEquals(beforePan.y,view.nodePointForTests(30).y,.01f);
        screenshot(view,"topology-thirty-hop-zoom-pan-drag-details.png");
        view.findViewWithTag("topology_reset").performClick();assertEquals(fitted,view.nodePointForTests(30));assertFitted(view,14);
        String details=((android.widget.TextView)view.findViewWithTag("topology_details")).getText().toString();
        assertTrue(details,details.contains("TTL 30"));assertTrue(details,details.contains("192.0.2.30"));assertTrue(details,details.contains("75.00"));
        assertSame(projection,view.projectionForTests());assertEquals(facts,report.results().stream().map(result->result.details().toString()).toList());
    }
    @Test public void nativeCanvasBitmapHasNodesCurvedEdgesAndReadableSelectedDetails() throws Exception {
        TopologyGraphView view=mount(TopologyGraphModelTest.fixture("compact-route-visual-report.json"));route(view,4);
        View canvas=view.findViewWithTag("topology_canvas");android.graphics.Bitmap image=bitmap(canvas);
        int colored=0;for(int y=0;y<image.getHeight();y++)for(int x=0;x<image.getWidth();x++)if(image.getPixel(x,y)!=0xff101b2c)colored++;
        assertTrue("Canvas must paint a graph, not an empty background: "+colored,colored>3000);
        android.graphics.PointF first=view.nodePointForTests(0),second=view.nodePointForTests(1);
        assertNotEquals(0xff101b2c,image.getPixel((int)first.x,(int)first.y));
        // Quadratic curve midpoint is below the straight chord, outside either circular node.
        int midpointX=Math.round((first.x+second.x)/2),midpointY=Math.round((first.y+second.y)/2+14);
        boolean edgePixel=false;for(int y=midpointY-5;y<=midpointY+5;y++)for(int x=midpointX-3;x<=midpointX+3;x++)edgePixel|=image.getPixel(x,y)!=0xff101b2c;
        assertTrue("Actual directed curve must paint pixels between nodes",edgePixel);
        android.graphics.PointF tail=view.nodePointForTests(5);
        touch(canvas,android.view.MotionEvent.ACTION_DOWN,tail.x,tail.y);touch(canvas,android.view.MotionEvent.ACTION_UP,tail.x,tail.y);
        android.widget.TextView details=view.findViewWithTag("topology_details");String value=details.getText().toString();
        assertTrue(value,value.contains("9.9.9.9"));assertTrue(value,value.contains("TTL 6"));assertTrue(value,value.contains("180.00"));assertTrue(value,value.contains("aggregate"));
        screenshot(view,"topology-compact-fixture-wide.png");
        layout(view,360);screenshot(view,"topology-compact-fixture-narrow.png");
    }
    private static void touch(View canvas,int action,float x,float y){android.view.MotionEvent event=android.view.MotionEvent.obtain(0,10,action,x,y,0);try{canvas.onTouchEvent(event);}finally{event.recycle();}}
    @Test public void routesUnknownToggleKeyboardAndNodeDragKeepFactsAndAttachedEdges() throws Exception {
        TopologyGraphView view=mount(TopologyGraphModelTest.fixture("compact-route-visual-report.json"));
        android.widget.Spinner selector=view.findViewWithTag("topology_routes");assertEquals(7,selector.getCount());
        for(int i=0;i<6;i++){route(view,i);assertFalse(view.projectionForTests().nodes().isEmpty());}
        route(view,4);android.widget.CheckBox hide=view.findViewWithTag("topology_hide");hide.performClick();
        assertEquals(5,view.projectionForTests().nodes().size());assertTrue(view.projectionForTests().edges().get(3).inferred());
        View canvas=view.findViewWithTag("topology_canvas");var before=view.nodePointForTests(2);var untouched=view.nodePointForTests(1);var image=bitmap(canvas);
        touch(canvas,0,before.x,before.y);touch(canvas,2,before.x+40,before.y-30);touch(canvas,1,before.x+40,before.y-30);
        var after=view.nodePointForTests(2);assertEquals(before.x+40,after.x,.1);assertEquals(before.y-30,after.y,.1);assertEquals(untouched,view.nodePointForTests(1));
        assertFalse(image.sameAs(bitmap(canvas)));
        canvas.onKeyDown(android.view.KeyEvent.KEYCODE_DPAD_RIGHT,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_DPAD_RIGHT));
        assertTrue(((android.widget.TextView)view.findViewWithTag("topology_details")).getText().toString().contains("10.10.2.1"));
        hide.performClick();assertEquals(6,view.projectionForTests().nodes().size());
    }
    @Test public void interruptedOnlyReportDefaultsToExplicitObservedPrefixRatherThanEmptyGraph() throws Exception {
        TopologyGraphView view=mount(TopologyGraphModelTest.synthetic(1,1,new String[]{"local","192.0.2.1","?","?","192.0.2.8"},"timeout"));
        assertEquals(0,view.selectedRouteForTests());assertEquals(4,view.projectionForTests().nodes().size());
        String state=((android.widget.TextView)view.findViewWithTag("topology_status")).getText().toString();
        assertTrue(state,state.contains("Incomplete observed prefix"));assertTrue(state,state.contains("timeout"));
        screenshot(view,"topology-interrupted-fixture.png");
    }
    @Test public void compactOmittedFailureAttemptShowsResultScopedReasonWithoutInventingAttemptOutcome() throws Exception {
        TopologyGraphView view=mount(TopologyGraphModelTest.fixture("traceroute-command-failure-compact-report.json"));route(view,1);
        assertTrue(view.projectionForTests().nodes().isEmpty());
        String state=((android.widget.TextView)view.findViewWithTag("topology_status")).getText().toString();
        assertTrue(state,state.contains("traceroute_failed"));assertTrue(state,state.contains("not attempt-specific"));assertTrue(state,state.contains("does not establish network failure"));
    }
    @Test public void retiredGraphControlsAndGesturesCannotMutateItOrSuccessor() throws Exception {
        TopologyGraphView old=mount(TopologyGraphModelTest.fixture("compact-route-visual-report.json"));route(old,4);
        View oldCanvas=old.findViewWithTag("topology_canvas");var point=old.nodePointForTests(1);var projection=old.projectionForTests();
        controller.get().renderReadyForTest("replacement fixture",TopologyGraphModelTest.fixture("trace-observation-healthy-varied-paths-full.json"));
        TopologyGraphView current=controller.get().findViewById(R.id.results).findViewWithTag("topology_graph");var successor=current.projectionForTests();
        ((android.widget.Spinner)old.findViewWithTag("topology_routes")).setSelection(1);
        old.findViewWithTag("topology_hide").performClick();old.findViewWithTag("topology_zoom_in").performClick();old.findViewWithTag("topology_reset").performClick();
        touch(oldCanvas,0,point.x,point.y);touch(oldCanvas,2,point.x+40,point.y);touch(oldCanvas,1,point.x+40,point.y);
        oldCanvas.onKeyDown(android.view.KeyEvent.KEYCODE_DPAD_RIGHT,new android.view.KeyEvent(0,android.view.KeyEvent.KEYCODE_DPAD_RIGHT));
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertEquals(4,old.selectedRouteForTests());assertSame(projection,old.projectionForTests());assertEquals(point,old.nodePointForTests(1));assertSame(successor,current.projectionForTests());
    }
    @Test public void detachedPresentationMountsVisibleGraphBeforeRawFold() throws Exception {
        controller=Robolectric.buildActivity(MainActivity.class).setup().visible();
        MainActivity activity=controller.get();
        var report=TopologyGraphModelTest.fixture("compact-route-visual-report.json");
        activity.renderReadyForTest("fixture",report);
        View graph=activity.findViewById(R.id.results).findViewWithTag("topology_graph");
        assertNotNull("Native Canvas topology graph must mount, not just a compact count block",graph);
        assertEquals(View.VISIBLE,graph.getVisibility());
    }
}
