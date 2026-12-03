package com.checknetwork.app;

import static org.junit.Assert.*;
import android.content.res.Configuration;
import android.os.Looper;
import android.view.View;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Spinner;
import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.state.RequestCoordinator;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;

/** Fixture-fed coordinator lifecycle tests, not native/network execution acceptance. */
@RunWith(RobolectricTestRunner.class)
public class TopologyGraphPublicationTest {
    ActivityController<MainActivity> controller;
    DiagnosticsSession session;
    final List<RequestCoordinator.Callback> callbacks=new ArrayList<>();
    @After public void close(){if(controller!=null)controller.pause().stop().destroy();if(session!=null)session.destroy();MainActivity.resetSessionFactoryForTests();}
    private MainActivity start(){
        session=new DiagnosticsSession(new RequestCoordinator(request->new RequestCoordinator.CancellableCall(){public void start(RequestCoordinator.Callback callback){callbacks.add(callback);}public void cancel(){}}),Runnable::run,null);
        MainActivity.setSessionFactoryForTests(dispatcher->session);
        controller=Robolectric.buildActivity(MainActivity.class).setup().visible();MainActivity a=controller.get();
        ((CheckBox)a.findViewById(R.id.use_remote)).setChecked(true);((EditText)a.findViewById(R.id.api_url)).setText("https://fixture.invalid");
        a.findViewById(R.id.run).performClick();assertEquals(1,callbacks.size());return a;
    }
    private void deliver()throws Exception{String raw=Files.readString(Path.of("../../testdata/compact-route-visual-report.json"));callbacks.get(0).onSuccess(raw,ReportParser.parse(raw));Shadows.shadowOf(Looper.getMainLooper()).idle();}
    @Test public void realDetachedPublicationRetainsGraphAcrossRotationAndRevokesOldControlsImmediately()throws Exception{
        MainActivity old=start();deliver();TopologyGraphView graph=old.findViewById(R.id.results).findViewWithTag("topology_graph");assertNotNull(graph);assertEquals(MainActivity.PresentationPhase.RENDERED,old.presentationPhaseForTests());
        Spinner routes=graph.findViewWithTag("topology_routes");routes.setSelection(5);Shadows.shadowOf(Looper.getMainLooper()).idle();assertEquals(4,graph.selectedRouteForTests());var snapshot=graph.projectionForTests();
        old.onRetainNonConfigurationInstance(); // revoke before actual detach, not only after destruction
        routes.setSelection(2);graph.findViewWithTag("topology_hide").performClick();Shadows.shadowOf(Looper.getMainLooper()).idle();assertSame(snapshot,graph.projectionForTests());
        Configuration configuration=new Configuration(old.getResources().getConfiguration());configuration.orientation=Configuration.ORIENTATION_LANDSCAPE;
        controller.configurationChange(configuration);Shadows.shadowOf(Looper.getMainLooper()).idle();MainActivity current=controller.get();assertNotSame(old,current);
        TopologyGraphView replacement=current.findViewById(R.id.results).findViewWithTag("topology_graph");assertNotNull(replacement);assertNotSame(graph,replacement);
        assertEquals(6,((Spinner)replacement.findViewWithTag("topology_routes")).getCount()-1);assertEquals(MainActivity.PresentationPhase.RENDERED,current.presentationPhaseForTests());
        old.findViewById(R.id.run).performClick();assertEquals(1,callbacks.size());assertSame(snapshot,graph.projectionForTests());
    }
    @Test public void cancelledDuringDetachedPublicationNeverInstallsCandidateGraph()throws Exception{
        MainActivity a=start();TopologyGraphView[] graph={null};var renderer=MainActivity.defaultPresentationRendererForTests();
        MainActivity.setPresentationRendererForTests((activity,presentation,checkpoint)->{View candidate=renderer.render(activity,presentation,checkpoint);graph[0]=candidate.findViewWithTag("topology_graph");assertNotNull(graph[0]);assertNull(candidate.getParent());session.cancel();return candidate;});
        deliver();assertEquals(0,((LinearLayout)a.findViewById(R.id.results)).getChildCount());assertFalse(a.findViewById(R.id.share).isEnabled());assertNull(a.findViewById(R.id.results).findViewWithTag("topology_graph"));
        var snapshot=graph[0].projectionForTests();graph[0].findViewWithTag("topology_hide").performClick();((Spinner)graph[0].findViewWithTag("topology_routes")).setSelection(3);Shadows.shadowOf(Looper.getMainLooper()).idle();assertSame(snapshot,graph[0].projectionForTests());
    }
}
