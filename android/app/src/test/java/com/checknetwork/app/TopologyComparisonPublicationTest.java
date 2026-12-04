package com.checknetwork.app;

import static org.junit.Assert.*;
import android.content.res.Configuration;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.Spinner;
import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.state.RequestCoordinator;
import java.util.ArrayList;
import java.util.List;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.GraphicsMode;

/** Real Activity/session/publication with parser-valid fixture delivery, not real network/device evidence. */
@RunWith(RobolectricTestRunner.class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class TopologyComparisonPublicationTest {
    ActivityController<MainActivity> controller;
    DiagnosticsSession session;
    final List<RequestCoordinator.Callback> callbacks=new ArrayList<>();
    @After public void close(){if(controller!=null)controller.pause().stop().destroy();if(session!=null)session.destroy();MainActivity.resetSessionFactoryForTests();}
    MainActivity start(){
        session=new DiagnosticsSession(new RequestCoordinator(request->new RequestCoordinator.CancellableCall(){public void start(RequestCoordinator.Callback callback){callbacks.add(callback);}public void cancel(){}}),Runnable::run,null);
        MainActivity.setSessionFactoryForTests(dispatcher->session);controller=Robolectric.buildActivity(MainActivity.class).setup().visible();var activity=controller.get();
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);((EditText)activity.findViewById(R.id.api_url)).setText("https://fixture.invalid");
        activity.findViewById(R.id.run).performClick();assertEquals(1,callbacks.size());return activity;
    }
    void deliver(String raw) throws Exception {callbacks.get(0).onSuccess(raw,ReportParser.parse(raw));TopologyComparisonViewTest.idle();}
    TopologyGraphView graph(MainActivity activity){return activity.findViewById(R.id.results).findViewWithTag("topology_graph");}
    @Test public void actualPublicationCombinesThenRotationRevokesEveryOldComparisonControl() throws Exception {
        MainActivity old=start();String raw=TopologyComparisonFixtures.mixedRaw();deliver(raw);var before=graph(old);assertNotNull(before);
        assertEquals(MainActivity.PresentationPhase.RENDERED,old.presentationPhaseForTests());assertEquals(raw,session.state().rawJson().orElseThrow());
        assertEquals(14,before.projectionForTests().nodes().size());
        ((Spinner)before.findViewWithTag("topology_nodes")).setSelection(TopologyComparisonViewTest.occurrence(before,0,1));TopologyComparisonViewTest.idle();
        var snapshot=before.projectionForTests();String details=TopologyComparisonViewTest.details(before);
        old.onRetainNonConfigurationInstance();
        before.findViewWithTag("topology_include_partial").performClick();before.findViewWithTag("topology_hide").performClick();
        ((Spinner)before.findViewWithTag("topology_contributions")).setSelection(2);((Spinner)before.findViewWithTag("topology_routes")).setSelection(4);TopologyComparisonViewTest.idle();
        assertSame(snapshot,before.projectionForTests());assertEquals(details,TopologyComparisonViewTest.details(before));
        var configuration=new Configuration(old.getResources().getConfiguration());configuration.orientation=Configuration.ORIENTATION_LANDSCAPE;
        controller.configurationChange(configuration).visible();TopologyComparisonViewTest.idle();var current=graph(controller.get());assertNotSame(before,current);assertTrue(current.isAttachedToWindow());
        assertEquals(14,current.projectionForTests().nodes().size());assertEquals(raw,session.state().rawJson().orElseThrow());
        TopologyComparisonViewTest.layout(current,360);assertEquals(current.nodePointForTests(TopologyComparisonViewTest.occurrence(current,0,1)),current.nodePointForTests(TopologyComparisonViewTest.occurrence(current,2,1)));
        TopologyComparisonViewTest.screenshot(current.findViewWithTag("topology_canvas"),"comparison-actual-publication-rotated-native-360");
        var currentSnapshot=current.projectionForTests();old.findViewById(R.id.run).performClick();before.findViewWithTag("topology_reset").performClick();assertEquals(1,callbacks.size());assertSame(currentSnapshot,current.projectionForTests());
    }
    @Test public void cancellationDuringDetachedComparisonPublicationNeverAuthorizesControls() throws Exception {
        MainActivity activity=start();TopologyGraphView[] candidate={null};var renderer=MainActivity.defaultPresentationRendererForTests();
        MainActivity.setPresentationRendererForTests((a,presentation,checkpoint)->{var root=renderer.render(a,presentation,checkpoint);candidate[0]=root.findViewWithTag("topology_graph");assertNotNull(candidate[0]);assertNull(root.getParent());session.cancel();return root;});
        deliver(TopologyComparisonFixtures.mixedRaw());assertNull(graph(activity));var snapshot=candidate[0].projectionForTests();
        candidate[0].findViewWithTag("topology_include_partial").performClick();((Spinner)candidate[0].findViewWithTag("topology_routes")).setSelection(3);TopologyComparisonViewTest.idle();
        assertSame(snapshot,candidate[0].projectionForTests());assertFalse(activity.findViewById(R.id.share).isEnabled());
    }
}
