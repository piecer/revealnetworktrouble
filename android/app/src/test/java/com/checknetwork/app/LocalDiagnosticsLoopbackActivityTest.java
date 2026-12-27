package com.checknetwork.app;

import static org.junit.Assert.*;
import android.content.Intent;
import android.content.res.Configuration;
import android.os.Looper;
import android.view.View;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.Spinner;
import android.widget.TextView;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.network.ApiConnectionConfig;
import com.checknetwork.app.state.RequestState;
import java.io.ByteArrayOutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

/** Host loopback acceptance: production Activity -> session -> native engine, no transport substitutes. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public final class LocalDiagnosticsLoopbackActivityTest {
    private ActivityController<MainActivity> controller;
    private DiagnosticsSession session;
    // Robolectric replaces Application/cache roots between methods but retains app statics.
    // End the preceding simulated process before using the real process runtime again.
    @org.junit.Before public void isolateApplicationLifetime() throws Exception {
        RawReportShare.processRuntime(org.robolectric.RuntimeEnvironment.getApplication()).dispose().get(5,TimeUnit.SECONDS);
        clearFileProviderPathStrategy();
    }
    @After public void close() throws Exception {
        try {
            if(controller!=null){
                controller.pause().stop().destroy();
                RawReportShare.processRuntime(controller.get()).dispose().get(5,TimeUnit.SECONDS);
            }
        } finally {
            MainActivity.resetSessionFactoryForTests();
            clearFileProviderPathStrategy();
        }
    }
    private static void clearFileProviderPathStrategy() {
        android.app.Application application=org.robolectric.RuntimeEnvironment.getApplication();
        String authority=application.getPackageName()+".raw-report-provider";
        android.content.pm.ProviderInfo info=application.getPackageManager().resolveContentProvider(
                authority,android.content.pm.PackageManager.GET_META_DATA);
        assertNotNull("manifest FileProvider must exist",info);
        // AndroidX core 1.19.1 attachInfo removes only this authority's static path
        // strategy without resolving a new one. Robolectric resets its provider
        // registry, but not that AndroidX cache, when it replaces Application roots.
        // Use the real manifest and public lifecycle API; never mock URI/file access.
        new androidx.core.content.FileProvider().attachInfo(application,info);
    }
    private MainActivity create() {
        MainActivity.setSessionFactoryForTests(dispatcher -> {session=DiagnosticsSession.create(dispatcher);return session;});
        MainActivity.setConnectionConfigFactoryForTests((base,debug,bearer)->{throw new AssertionError("Local must never construct API/bearer config");});
        controller=Robolectric.buildActivity(MainActivity.class).setup();
        MainActivity activity=controller.get();
        ((EditText)activity.findViewById(R.id.api_url)).setText("");
        return activity;
    }
    private static void target(MainActivity activity,CheckKind kind,String address) {
        ((Spinner)activity.findViewById(R.id.kind)).setSelection(kind.ordinal());
        idle();((EditText)activity.findViewById(R.id.address)).setText(address);
        ((EditText)activity.findViewById(R.id.timeout)).setText("5000");
    }
    private static void idle(){Shadows.shadowOf(Looper.getMainLooper()).idle();}
    private void ready() throws Exception {
        long end=System.nanoTime()+TimeUnit.SECONDS.toNanos(8);
        while(System.nanoTime()<end&&controller.get().presentationPhaseForTests()!=MainActivity.PresentationPhase.RENDERED){idle();Thread.sleep(2);}
        idle();
        assertEquals(session.state().error().toString(),RequestState.Phase.READY,session.state().phase());
        assertEquals(MainActivity.PresentationPhase.RENDERED,controller.get().presentationPhaseForTests());
    }

    @Test public void blankApiDefaultRunsRealTcpAndHttp503WithDeviceSharingAndNoCredentials() throws Exception {
        MainActivity activity=create();
        assertFalse(((CheckBox)activity.findViewById(R.id.use_remote)).isChecked());
        // Even a programmatically populated hidden credential must not enter the local request.
        ((CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
        ((EditText)activity.findViewById(R.id.bearer)).setText("SECRET-NEVER-TO-LOCAL");
        try(Peer tcp=new Peer(socket->{})) {
            target(activity,CheckKind.TCP,"127.0.0.1:"+tcp.port());
            activity.findViewById(R.id.run).performClick();ready();tcp.verify();
            assertEquals(Report.Status.HEALTHY,session.state().report().orElseThrow().results().get(0).status());
        }
        AtomicReference<String> request=new AtomicReference<>();
        try(Peer http=new Peer(socket->{
            request.set(headers(socket));
            socket.getOutputStream().write("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 99999999\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().flush();
            // No body is sent: success must mean status/header receipt, not body completion.
            assertEquals(-1,socket.getInputStream().read());
        })) {
            target(activity,CheckKind.HTTP,"http://127.0.0.1:"+http.port()+"/probe");
            activity.findViewById(R.id.run).performClick();ready();http.verify();
            Report.Result result=session.state().report().orElseThrow().results().get(0);
            assertEquals(Report.Status.UNREACHABLE,result.status());
            assertEquals("unexpected_status",result.errorCode());
            assertEquals(503,((Number)result.details().get("status_code")).intValue());
            View overview=activity.findViewById(R.id.results).findViewWithTag("report_overview");assertNotNull(overview);
            assertTrue(((TextView)overview.findViewWithTag("overview_observation")).getText().toString().contains("Received HTTP 503; expected 200"));
            assertTrue(((TextView)overview.findViewWithTag("overview_next")).getText().toString().contains("URL path"));
            assertTrue(request.get(),request.get().startsWith("GET /probe HTTP/1.1"));
            assertFalse(request.get().contains("Authorization"));assertFalse(request.get().contains("SECRET"));
            String raw=session.state().rawJson().orElseThrow();
            assertTrue(raw,raw.contains("android_device"));assertFalse(raw.contains("SECRET"));
            assertNull(activity.findViewById(R.id.results).findViewWithTag("ip_context_view"));
            activity.findViewById(R.id.share).performClick();
            Intent chooser=Shadows.shadowOf(activity).getNextStartedActivity();
            Intent send=chooser.getParcelableExtra(Intent.EXTRA_INTENT);
            assertEquals(Intent.ACTION_SEND,send.getAction());
            assertEquals("text/plain",send.getType());
            String human=send.getStringExtra(Intent.EXTRA_TEXT);
            assertTrue(human,human.contains("Observation point: This Android device"));
            assertTrue(human,human.contains("status and headers only"));
            assertTrue(human,human.contains("**HTTP** — Received HTTP 503; expected 200"));
            assertTrue(human,human.contains("Overall status: HTTP status did not match the expected status"));
            assertFalse(human,human.contains("Unreachable"));
            assertFalse(human.contains("127.0.0.1"));
            assertFalse(human.contains("SECRET"));
            assertTrue(activity.findViewById(R.id.share_raw).isEnabled());
            activity.findViewById(R.id.share_raw).performClick();
            android.app.AlertDialog warning=org.robolectric.shadows.ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull(warning);warning.getButton(android.app.AlertDialog.BUTTON_POSITIVE).performClick();
            Intent rawChooser=null;long shareEnd=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);
            while(rawChooser==null&&System.nanoTime()<shareEnd){idle();rawChooser=Shadows.shadowOf(activity).getNextStartedActivity();if(rawChooser==null)Thread.sleep(2);}
            assertNotNull("real raw-share runtime must launch the chooser",rawChooser);
            Intent rawSend=rawChooser.getParcelableExtra(Intent.EXTRA_INTENT);
            assertEquals("application/json",rawSend.getType());
            android.net.Uri stream=rawSend.getParcelableExtra(Intent.EXTRA_STREAM);
            assertNotNull(stream);
            try(java.io.InputStream shared=activity.getContentResolver().openInputStream(stream)) {
                assertNotNull(shared);
                assertEquals("raw share must preserve exact local-engine provenance and bytes",raw,new String(shared.readAllBytes(),StandardCharsets.UTF_8));
            }
            // The local raw-socket HTTP permission is not an API transport policy change.
            assertThrows(IllegalArgumentException.class,()->ApiConnectionConfig.create("http://127.0.0.1:"+http.port(),false,null));
        }
    }

    @Test public void actualHttpCallSurvivesRotationAndOnlyCurrentActivityRenders() throws Exception {
        CountDownLatch received=new CountDownLatch(1),release=new CountDownLatch(1);
        try(Peer http=new Peer(socket->{headers(socket);received.countDown();assertTrue(release.await(5,TimeUnit.SECONDS));socket.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n".getBytes(StandardCharsets.US_ASCII));socket.getOutputStream().flush();})) {
            MainActivity old=create();target(old,CheckKind.HTTP,"http://127.0.0.1:"+http.port()+"/");
            old.findViewById(R.id.run).performClick();assertTrue(received.await(5,TimeUnit.SECONDS));
            old.onRetainNonConfigurationInstance();Configuration config=new Configuration(old.getResources().getConfiguration());config.orientation=Configuration.ORIENTATION_LANDSCAPE;
            controller.configurationChange(config);
            assertNotSame(old,controller.get());assertEquals(RequestState.Phase.LOADING,session.state().phase());
            release.countDown();ready();http.verify();
            assertEquals(View.GONE,old.findViewById(R.id.report).getVisibility());
            assertTrue(controller.get().findViewById(R.id.share).isEnabled());
            assertFalse(((CheckBox)controller.get().findViewById(R.id.use_remote)).isChecked());
        } finally {release.countDown();}
    }

    @Test public void actualHttpCancellationOnModeChangeClosesSocketAndCannotPublishAfterReplacement() throws Exception {
        CountDownLatch received=new CountDownLatch(1),closed=new CountDownLatch(1);
        try(Peer http=new Peer(socket->{headers(socket);received.countDown();assertEquals(-1,socket.getInputStream().read());closed.countDown();});Peer tcp=new Peer(socket->{})) {
            MainActivity activity=create();target(activity,CheckKind.HTTP,"http://127.0.0.1:"+http.port()+"/");
            activity.findViewById(R.id.run).performClick();assertTrue(received.await(5,TimeUnit.SECONDS));
            ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
            assertTrue(closed.await(5,TimeUnit.SECONDS));assertEquals(RequestState.Phase.IDLE,session.state().phase());
            ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(false);
            target(activity,CheckKind.TCP,"127.0.0.1:"+tcp.port());activity.findViewById(R.id.run).performClick();ready();
            http.verify();tcp.verify();idle();
            assertEquals(CheckKind.TCP,session.state().report().orElseThrow().results().get(0).kind());
            assertFalse(((TextView)activity.findViewById(R.id.request_status)).getText().toString().isEmpty());
        }
    }

    private interface Handler { void run(Socket socket) throws Exception; }
    private static final class Peer implements AutoCloseable {
        final ServerSocket server;final Thread thread;final AtomicReference<Throwable> failure=new AtomicReference<>();final CountDownLatch done=new CountDownLatch(1);
        Peer(Handler handler) throws Exception {
            server=new ServerSocket(0,1,InetAddress.getByName("127.0.0.1"));server.setSoTimeout(8000);
            thread=new Thread(()->{try(Socket socket=server.accept()){socket.setSoTimeout(6000);handler.run(socket);}catch(Throwable error){if(!server.isClosed())failure.set(error);}finally{done.countDown();}},"owned-local-diagnostics-peer");thread.setDaemon(true);thread.start();
        }
        int port(){return server.getLocalPort();}
        void verify() throws Exception {assertTrue(done.await(8,TimeUnit.SECONDS));if(failure.get()!=null)throw new AssertionError(failure.get());}
        public void close() throws Exception {server.close();thread.join(8000);assertFalse(thread.isAlive());}
    }
    private static String headers(Socket socket)throws Exception {
        ByteArrayOutputStream bytes=new ByteArrayOutputStream();int state=0;
        while(state<4&&bytes.size()<32768){int b=socket.getInputStream().read();assertTrue(b>=0);bytes.write(b);state=b=="\r\n\r\n".charAt(state)?state+1:b=='\r'?1:0;}
        assertEquals(4,state);return bytes.toString(StandardCharsets.US_ASCII);
    }
}
