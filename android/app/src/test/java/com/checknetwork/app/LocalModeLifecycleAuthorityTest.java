package com.checknetwork.app;

import static org.junit.Assert.*;
import android.content.res.Configuration;
import android.os.Looper;
import android.view.View;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.TextView;
import com.checknetwork.app.network.ApiConnectionConfig;
import com.checknetwork.app.state.RequestCoordinator;
import com.checknetwork.app.state.RequestState;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public class LocalModeLifecycleAuthorityTest {
    ActivityController<MainActivity> controller;
    DiagnosticsSession session;
    final List<RequestCoordinator.Callback> callbacks=new ArrayList<>();
    @After public void close() throws Exception {
        if(controller!=null) controller.pause().stop().destroy();
        if(session!=null) session.destroy();
        MainActivity.resetSessionFactoryForTests();
    }
    static void idle(){Shadows.shadowOf(Looper.getMainLooper()).idle();}
    MainActivity rotate(){
        MainActivity old=controller.get();
        old.onRetainNonConfigurationInstance();
        Configuration config=new Configuration(old.getResources().getConfiguration());
        config.orientation=config.orientation==Configuration.ORIENTATION_LANDSCAPE?Configuration.ORIENTATION_PORTRAIT:Configuration.ORIENTATION_LANDSCAPE;
        controller.configurationChange(config);idle();
        assertNotSame(old,controller.get());return controller.get();
    }
    static String visible(View view){
        if(view.getVisibility()!=View.VISIBLE)return "";
        StringBuilder text=new StringBuilder();
        if(view instanceof TextView label)text.append(label.getText()).append('\n');
        if(view instanceof android.view.ViewGroup group)for(int i=0;i<group.getChildCount();i++)text.append(visible(group.getChildAt(i)));
        return text.toString();
    }
    MainActivity controlled(){
        session=new DiagnosticsSession(new RequestCoordinator(request->new RequestCoordinator.CancellableCall(){
            public void start(RequestCoordinator.Callback callback){callbacks.add(callback);} public void cancel(){}
        }),Runnable::run,null);
        MainActivity.setSessionFactoryForTests(dispatcher->session);
        controller=Robolectric.buildActivity(MainActivity.class).setup();return controller.get();
    }
    private static final String RAW="{\"id\":\"owned\",\"observation_point\":\"android_device\",\"status\":\"healthy\",\"started_at\":\"2026-09-02T00:00:00Z\",\"duration_ms\":1,\"results\":[],\"summary\":{\"total\":0,\"passed\":0,\"failed\":0}}";
    private void succeed(){callbacks.get(callbacks.size()-1).onSuccess(RAW,com.checknetwork.app.core.ReportParser.parse(RAW));idle();}
    @Test public void retiredRetryAndTargetActionsCannotChangeEitherOwner(){
        MainActivity old=controlled();old.findViewById(R.id.add_target).performClick();
        ((EditText)((android.widget.LinearLayout)old.findViewById(R.id.targets)).getChildAt(1).findViewById(R.id.address)).setText("second.example.test");
        old.findViewById(R.id.run).performClick();MainActivity current=rotate();
        long owner=session.state().ownerId();
        old.findViewById(R.id.retry).performClick();
        assertEquals(1,callbacks.size());assertEquals(owner,session.state().ownerId());
        android.widget.LinearLayout oldTargets=old.findViewById(R.id.targets);
        int count=oldTargets.getChildCount();old.findViewById(R.id.add_target).performClick();
        assertEquals("retired target add",count,oldTargets.getChildCount());
        ((EditText)old.findViewById(R.id.timeout)).setText("1234");
        ((EditText)old.findViewById(R.id.api_url)).setText("https://retired.example.test");
        ((CheckBox)old.findViewById(R.id.use_remote)).setChecked(true);
        assertEquals(owner,session.state().ownerId());assertEquals(RequestState.Phase.LOADING,session.state().phase());
        assertFalse(((CheckBox)current.findViewById(R.id.use_remote)).isChecked());
    }
    @Test public void retentionImmediatelyRevokesHumanShareBeforeDestroy(){
        MainActivity activity=controlled();activity.findViewById(R.id.run).performClick();succeed();
        assertTrue(activity.findViewById(R.id.share).isEnabled());activity.onRetainNonConfigurationInstance();
        activity.findViewById(R.id.share).performClick();
        assertNull("retired human share must not launch",Shadows.shadowOf(activity).getNextStartedActivity());
    }
    @Test public void retentionImmediatelyRevokesRemoveAndDisclosureActions() throws Exception {
        MainActivity activity=controlled();
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        ((EditText)activity.findViewById(R.id.api_url)).setText("https://api.example.test");
        activity.findViewById(R.id.add_target).performClick();
        ((EditText)((android.widget.LinearLayout)activity.findViewById(R.id.targets)).getChildAt(1).findViewById(R.id.address)).setText("second.example.test");
        activity.findViewById(R.id.run).performClick();
        String raw=com.checknetwork.app.core.GeoDetailsTest.fixture("geo-details-rich-compact-report.json");
        callbacks.get(0).onSuccess(raw,com.checknetwork.app.core.ReportParser.parse(raw));idle();
        View geo=activity.findViewById(R.id.results).findViewWithTag("geo_details_toggle");
        View toggle=activity.findViewById(R.id.raw_results_toggle);
        assertNotNull(geo);assertNotNull(toggle);
        activity.onRetainNonConfigurationInstance();
        geo.performClick();toggle.performClick();
        assertNull("retired geo disclosure",activity.findViewById(R.id.results).findViewWithTag("geo_details_body"));
        assertEquals(View.GONE,activity.findViewById(R.id.raw_results_body).getVisibility());
        activity.findViewById(R.id.remove).performClick();
        assertEquals(2,((android.widget.LinearLayout)activity.findViewById(R.id.targets)).getChildCount());
    }
    @Test public void retentionImmediatelyRevokesContextLookup() throws Exception {
        List<Runnable> workers=new ArrayList<>();List<String> queries=new ArrayList<>();
        MainActivity.setContextSessionFactoryForTests(dispatcher->new IPContextSession(Runnable::run,workers::add,(config,address,deadline)->{
            queries.add(address);throw new AssertionError("retired context request");
        },System::nanoTime,java.time.Instant::now));
        MainActivity activity=controlled();((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        ((EditText)activity.findViewById(R.id.api_url)).setText("https://api.example.test");
        activity.findViewById(R.id.run).performClick();
        String raw=com.checknetwork.app.core.GeoDetailsTest.fixture("geo-details-rich-compact-report.json");
        callbacks.get(0).onSuccess(raw,com.checknetwork.app.core.ReportParser.parse(raw));idle();
        activity.findViewById(R.id.results).findViewWithTag("ip_context_toggle").performClick();
        View query=activity.findViewById(R.id.results).findViewWithTag("ip_context_query");assertNotNull(query);
        activity.onRetainNonConfigurationInstance();query.performClick();
        assertTrue(queries.isEmpty());assertTrue(workers.isEmpty());
    }
    @Test public void retainedRawConfirmationCannotPrepareOrLaunch() throws Exception {
        ArrayDeque<Runnable> work=new ArrayDeque<>();RawShareRuntime[] runtime={null};
        MainActivity.setRawRuntimeFactoryForTests(activity->{
            if(runtime[0]==null)runtime[0]=new RawShareRuntime(new RawShareRuntime.SystemFileSystem(activity.getCacheDir()),new RawShareRuntime.Worker(){
                public void execute(Runnable task){work.add(task);}
                public CompletableFuture<Void> shutdown(){return CompletableFuture.completedFuture(null);}
            },System::currentTimeMillis,()->"0123456789abcdef0123456789abcdef",file->android.net.Uri.parse("content://test/"+file.getName()),uri->{},task->new android.os.Handler(Looper.getMainLooper()).post(task),()->{});
            return runtime[0];
        });
        MainActivity activity=controlled();drainWork(work);
        try {
            activity.findViewById(R.id.run).performClick();succeed();assertTrue(activity.findViewById(R.id.share_raw).isEnabled());
            activity.findViewById(R.id.share_raw).performClick();
            android.app.AlertDialog warning=org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();assertNotNull(warning);
            activity.onRetainNonConfigurationInstance();warning.getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick();idle();
            assertEquals("retired confirmation cannot reserve raw slot",RawShareRuntime.Phase.IDLE,runtime[0].snapshot().phase());
            assertTrue(work.isEmpty());assertNull(Shadows.shadowOf(activity).getNextStartedActivity());
        } finally {runtime[0].dispose();drainWork(work);}
    }
    private static void drainWork(ArrayDeque<Runnable> work) throws Exception {
        while(!work.isEmpty()){
            Runnable task=work.remove();Thread worker=new Thread(task,"authority-raw-worker");worker.start();worker.join(5000);assertFalse(worker.isAlive());idle();
        }
    }
    private static com.checknetwork.app.core.ReportRequest request(){
        return com.checknetwork.app.core.ReportRequest.builder().addTarget(com.checknetwork.app.core.TargetInput.builder(com.checknetwork.app.core.CheckKind.DNS,"example.test").build()).build();
    }
    private static String shared(MainActivity activity){
        activity.findViewById(R.id.share).performClick();
        android.content.Intent chooser=Shadows.shadowOf(activity).getNextStartedActivity();assertNotNull(chooser);
        android.content.Intent send=chooser.getParcelableExtra(android.content.Intent.EXTRA_INTENT);
        return send.getStringExtra(android.content.Intent.EXTRA_TEXT);
    }
    @Test public void capturedRemoteProvenanceSurvivesLocalDraftAndRotation(){
        MainActivity activity=controlled();
        session.start(ApiConnectionConfig.create("https://api.example.test",false,null),request());succeed();
        String text=visible(activity.findViewById(R.id.results));
        assertTrue(text,text.contains("Observation point: API server execution environment"));
        assertFalse(text,text.contains("Observation point: This Android device"));
        assertEquals(com.checknetwork.app.core.ReportMarkdownExporter.export(session.state().report().orElseThrow()),shared(activity));
        MainActivity current=rotate();
        assertFalse(((CheckBox)current.findViewById(R.id.use_remote)).isChecked());
        assertTrue(visible(current.findViewById(R.id.results)).contains("Observation point: API server execution environment"));
        assertEquals(com.checknetwork.app.core.ReportMarkdownExporter.export(session.state().report().orElseThrow()),shared(current));
    }
    @Test public void capturedLocalProvenanceDoesNotFollowRemoteDraft(){
        MainActivity activity=controlled();((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        session.start(request());succeed();
        String text=visible(activity.findViewById(R.id.results));
        assertTrue(text,text.contains("Observation point: This Android device"));
        assertNull(activity.findViewById(R.id.results).findViewWithTag("ip_context_view"));
        assertTrue(shared(activity).contains("Observation point: This Android device"));
    }
    @Test public void errorsUseCapturedModeNotDraft(){
        MainActivity activity=controlled();
        session.start(ApiConnectionConfig.create("https://api.example.test",false,null),request());
        callbacks.get(0).onError(com.checknetwork.app.network.TransportException.of(com.checknetwork.app.network.TransportException.Kind.NETWORK));
        assertEquals(activity.getString(R.string.error_network),((TextView)activity.findViewById(R.id.error)).getText().toString());
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);session.start(request());
        callbacks.get(1).onError(com.checknetwork.app.network.TransportException.of(com.checknetwork.app.network.TransportException.Kind.INVALID_RESPONSE));
        assertEquals(activity.getString(R.string.error_local_report),((TextView)activity.findViewById(R.id.error)).getText().toString());
    }
    @Test public void synchronousReentrantReplacementKeepsInnerCapturedMode(){
        session=new DiagnosticsSession(new RequestCoordinator(request->new RequestCoordinator.CancellableCall(){
            public void start(RequestCoordinator.Callback callback){callback.onSuccess(RAW,com.checknetwork.app.core.ReportParser.parse(RAW));}
            public void cancel(){}
        }),Runnable::run,null);
        MainActivity.setSessionFactoryForTests(dispatcher->session);
        controller=Robolectric.buildActivity(MainActivity.class).setup();MainActivity activity=controller.get();
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        java.util.concurrent.atomic.AtomicBoolean replace=new java.util.concurrent.atomic.AtomicBoolean(true);
        MainActivity.PresentationRenderer renderer=MainActivity.defaultPresentationRendererForTests();
        MainActivity.setPresentationRendererForTests((owner,presentation,checkpoint)->{
            if(replace.getAndSet(false))session.start(request());
            return renderer.render(owner,presentation,checkpoint);
        });
        long outer=session.start(ApiConnectionConfig.create("https://api.example.test",false,null),request());
        assertTrue(session.state().ownerId()>outer);assertEquals(RequestState.Phase.READY,session.state().phase());
        assertEquals(MainActivity.PresentationPhase.RENDERED,activity.presentationPhaseForTests());
        assertTrue(visible(activity.findViewById(R.id.results)).contains("Observation point: This Android device"));
        assertTrue(shared(activity).contains("Observation point: This Android device"));
        MainActivity current=rotate();
        assertTrue(visible(current.findViewById(R.id.results)).contains("Observation point: This Android device"));
    }
    @Test public void retiredRetentionCannotRewriteReplacementCredentials(){
        MainActivity old=controlled();((CheckBox)old.findViewById(R.id.use_remote)).setChecked(true);
        ((CheckBox)old.findViewById(R.id.auth_enabled)).setChecked(true);
        ((EditText)old.findViewById(R.id.bearer)).setText("RETIRED-OWNER-SECRET");
        MainActivity current=rotate();((CheckBox)current.findViewById(R.id.use_remote)).setChecked(false);
        Object retained=old.onRetainNonConfigurationInstance();
        try {
            java.lang.reflect.Field bearer=retained.getClass().getDeclaredField("bearer");bearer.setAccessible(true);
            assertEquals("",bearer.get(retained));
        }catch(ReflectiveOperationException failure){throw new AssertionError(failure);}
    }
    @Test public void retirementInsideConnectionFactoryCannotStartItsOldRequest(){
        MainActivity old=controlled();((CheckBox)old.findViewById(R.id.use_remote)).setChecked(true);
        ((EditText)old.findViewById(R.id.api_url)).setText("https://api.example.test");
        MainActivity.setConnectionConfigFactoryForTests((base,debug,bearer)->{
            MainActivity current=rotate();((CheckBox)current.findViewById(R.id.use_remote)).setChecked(false);
            return ApiConnectionConfig.create(base,false,bearer);
        });
        old.findViewById(R.id.run).performClick();
        assertTrue("retired continuation cannot start",callbacks.isEmpty());
        assertEquals(RequestState.Phase.IDLE,session.state().phase());
    }
    @Test public void capturedConfigurationIsReleasedOnEveryTerminalOwnershipBoundary(){
        controlled();ApiConnectionConfig config=ApiConnectionConfig.create("https://api.example.test",false,"SECRET");
        session.start(config,request());RequestState first=session.state();assertSame(config,session.executionConfig(first));
        session.cancel();assertNull(session.executionConfig(first));
        session.start(config,request());session.invalidateInput("changed");assertNull(session.executionConfig(session.state()));
        session.start(config,request());callbacks.get(callbacks.size()-1).onError(com.checknetwork.app.network.TransportException.of(com.checknetwork.app.network.TransportException.Kind.NETWORK));
        assertNull(session.executionConfig(session.state()));assertFalse(session.isLocalExecution(session.state()));
        session.start(config,request());session.start(request());assertTrue(session.isLocalExecution(session.state()));assertNull(session.executionConfig(session.state()));
        session.start(config,request());session.destroy();assertNull(session.executionConfig(session.state()));
    }
    @Test public void retiredRemoteRunMustNotRestoreClearedCredentialAuthority(){
        List<String> forwarded=new ArrayList<>();
        MainActivity.setConnectionConfigFactoryForTests((base,debug,bearer)->{
            forwarded.add(bearer);return ApiConnectionConfig.create(base,false,bearer);
        });
        MainActivity old=controlled();
        ((CheckBox)old.findViewById(R.id.use_remote)).setChecked(true);
        ((EditText)old.findViewById(R.id.api_url)).setText("https://api.example.test");
        ((CheckBox)old.findViewById(R.id.auth_enabled)).setChecked(true);
        ((EditText)old.findViewById(R.id.bearer)).setText("RETIRED-OWNER-SECRET");
        MainActivity current=rotate();
        ((CheckBox)current.findViewById(R.id.use_remote)).setChecked(false);
        assertEquals("",((EditText)current.findViewById(R.id.bearer)).getText().toString());
        assertEquals(RequestState.Phase.IDLE,session.state().phase());
        old.findViewById(R.id.run).performClick();
        System.out.println("retired credential forwarded="+forwarded+" currentRemote="+((CheckBox)current.findViewById(R.id.use_remote)).isChecked()+" phase="+session.state().phase());
        assertTrue("retired Activity must not construct remote credential config: "+forwarded,forwarded.isEmpty());
    }
    @Test public void retiredCancelMustNotCancelReplacementLocalOwner(){
        MainActivity old=controlled();old.findViewById(R.id.run).performClick();
        MainActivity current=rotate();
        current.findViewById(R.id.cancel).performClick();
        current.findViewById(R.id.run).performClick();
        long owner=session.state().ownerId();assertEquals(RequestState.Phase.LOADING,session.state().phase());
        old.findViewById(R.id.cancel).performClick();
        System.out.println("replacement owner="+owner+" after retired cancel="+session.state().phase());
        assertEquals("retired cancel must not mutate replacement owner",RequestState.Phase.LOADING,session.state().phase());
    }
    @Test public void retiredRemoteRunMustNotCallApiOrLabelRemoteReportAsDevice() throws Exception {
        List<String> requests=new CopyOnWriteArrayList<>();
        ExecutorService peer=Executors.newSingleThreadExecutor();
        try(ServerSocket server=new ServerSocket(0,2,InetAddress.getByName("127.0.0.1"))){
            server.setSoTimeout(4000);
            Future<?> serving=peer.submit(()->{
                try{
                    for(int i=0;i<2;i++)try(Socket socket=server.accept()){
                        socket.setSoTimeout(4000);
                        BufferedReader input=new BufferedReader(new InputStreamReader(socket.getInputStream(),StandardCharsets.US_ASCII));
                        String line=input.readLine();requests.add(line);int length=0;
                        while(!(line=input.readLine()).isEmpty())if(line.toLowerCase(Locale.ROOT).startsWith("content-length:"))length=Integer.parseInt(line.substring(15).trim());
                        for(int n=0;n<length;n++)assertTrue(input.read()>=0);
                        String body=i==0?"{\"kinds\":[\"dns\"],\"topology_modes\":[\"full\",\"compact\"],\"limits\":{\"max_targets\":20,\"max_traceroute_attempts\":10,\"timeout_ms_min\":100,\"timeout_ms_max\":30000}}":"{\"id\":\"REMOTE-ONLY\",\"status\":\"healthy\",\"started_at\":\"2026-09-02T00:00:00Z\",\"duration_ms\":1,\"results\":[],\"summary\":{\"total\":0,\"passed\":0,\"failed\":0}}";
                        byte[] bytes=body.getBytes(StandardCharsets.UTF_8);
                        socket.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Length: "+bytes.length+"\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                        socket.getOutputStream().write(bytes);socket.getOutputStream().flush();
                    }
                }catch(SocketTimeoutException expectedNoCall){}catch(IOException failure){throw new RuntimeException(failure);}
            });
            MainActivity.setSessionFactoryForTests(dispatcher->{session=DiagnosticsSession.create(dispatcher);return session;});
            MainActivity.setConnectionConfigFactoryForTests((base,debug,bearer)->ApiConnectionConfig.create(base,true,bearer));
            controller=Robolectric.buildActivity(MainActivity.class).setup();
            MainActivity old=controller.get();
            ((CheckBox)old.findViewById(R.id.use_remote)).setChecked(true);
            ((EditText)old.findViewById(R.id.api_url)).setText("http://127.0.0.1:"+server.getLocalPort());
            MainActivity current=rotate();
            ((CheckBox)current.findViewById(R.id.use_remote)).setChecked(false);
            old.findViewById(R.id.run).performClick();
            long end=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);
            while(System.nanoTime()<end&&(session.state().phase()==RequestState.Phase.LOADING||(session.state().phase()==RequestState.Phase.READY&&current.presentationPhaseForTests()!=MainActivity.PresentationPhase.RENDERED))){idle();Thread.sleep(2);}idle();
            serving.get(5,TimeUnit.SECONDS);
            String visible=visible(current.findViewById(R.id.results));
            System.out.println("retired owner API requests="+requests+" phase="+session.state().phase()+" visible="+visible);
            assertTrue("current local mode must not allow retired remote API calls; observed "+requests+" deviceAttribution="+visible.contains("Observation point: This Android device"),requests.isEmpty());
        }finally{peer.shutdownNow();assertTrue(peer.awaitTermination(5,TimeUnit.SECONDS));}
    }
}