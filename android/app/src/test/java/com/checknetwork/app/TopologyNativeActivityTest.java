package com.checknetwork.app;

import static org.junit.Assert.*;
import android.os.Looper;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.Spinner;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.TopologyGraphModel;
import com.checknetwork.app.state.RequestState;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

/** Real Activity -> production session/engine -> JNI -> Linux loopback -> parser -> mounted graph.
 * Host Linux/Robolectric evidence only; no fake engine, network responses, or external targets. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public class TopologyNativeActivityTest {
    private ActivityController<MainActivity> controller;
    private DiagnosticsSession session;
    @After public void close(){if(controller!=null)controller.pause().stop().destroy();if(session!=null)session.destroy();MainActivity.resetSessionFactoryForTests();}
    @Test public void blankApiRunProducesRealIpv4AndIpv6NativeRouteGraphs() throws Exception {
        MainActivity.setSessionFactoryForTests(dispatcher->{session=DiagnosticsSession.create(dispatcher);return session;});
        controller=Robolectric.buildActivity(MainActivity.class).setup().visible();MainActivity activity=controller.get();
        assertFalse(((CheckBox)activity.findViewById(R.id.use_remote)).isChecked());
        ((EditText)activity.findViewById(R.id.api_url)).setText("");
        ((Spinner)activity.findViewById(R.id.kind)).setSelection(CheckKind.TRACEROUTE.ordinal());
        Shadows.shadowOf(Looper.getMainLooper()).idle();
        ((EditText)activity.findViewById(R.id.timeout)).setText("3000");
        ((EditText)activity.findViewById(R.id.attempts)).setText("1");
        for(String address:new String[]{"127.0.0.1","::1"}) {
            ((EditText)activity.findViewById(R.id.address)).setText(address);
            activity.findViewById(R.id.run).performClick();
            long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(8);
            do {Shadows.shadowOf(Looper.getMainLooper()).idle();if(session.state().phase()!=RequestState.Phase.LOADING)break;Thread.sleep(5);}while(System.nanoTime()<deadline);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals(session.state().error().toString(),RequestState.Phase.READY,session.state().phase());
            assertEquals(MainActivity.PresentationPhase.RENDERED,activity.presentationPhaseForTests());
            String raw=session.state().rawJson().orElseThrow();assertTrue(raw,raw.contains("android_device"));assertFalse(raw,raw.contains("traceroute_unavailable"));
            var report=session.state().report().orElseThrow();assertEquals("",report.results().get(0).errorCode());
            TopologyGraphView graph=activity.findViewById(R.id.results).findViewWithTag("topology_graph");assertNotNull(graph);
            assertTrue(graph.projectionForTests().nodes().size()>=2);assertFalse(graph.projectionForTests().edges().isEmpty());
            TopologyGraphModel model=AnalysisPresentation.from(report,true).topologyGraph();assertEquals(1,model.routes().size());
            var route=model.routes().get(0);assertEquals(TopologyGraphModel.Eligibility.COMPLETED,route.eligibility());assertTrue(route.reached());
            var destination=route.nodes().get(route.nodes().size()-1);assertNotNull(destination.rttMs());assertFalse(destination.unknown());assertEquals(1,destination.ttlMin());
            assertEquals(java.net.InetAddress.getByName(address),java.net.InetAddress.getByName(destination.address()));
            Path evidence=Files.createTempFile(Path.of(System.getenv().getOrDefault("TMPDIR",System.getProperty("java.io.tmpdir"))),address.contains(":")?"topology-native-ipv6-":"topology-native-ipv4-",".json");
            Files.writeString(evidence,raw);
            System.out.println("Native topology report evidence: "+evidence);
        }
    }
}
