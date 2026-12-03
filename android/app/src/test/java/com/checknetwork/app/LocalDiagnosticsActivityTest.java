package com.checknetwork.app;

import static org.junit.Assert.*;
import android.view.View;
import android.widget.EditText;
import com.checknetwork.app.state.RequestCoordinator;
import com.checknetwork.app.state.RequestState;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.After;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.annotation.Config;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public final class LocalDiagnosticsActivityTest {
    @After public void reset() { MainActivity.resetSessionFactoryForTests(); }

    @Test public void defaultModeHidesApiAndCredentials() {
        var controller = Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity activity = controller.get();
            assertEquals(View.GONE, activity.findViewById(R.id.api_url).getVisibility());
            assertEquals(View.GONE, activity.findViewById(R.id.auth_enabled).getVisibility());
            assertEquals(View.GONE, activity.findViewById(R.id.bearer).getVisibility());
        } finally { controller.pause().stop().destroy(); }
    }

    private static final String TRACE_REPORT = "{\"id\":\"local\",\"observation_point\":\"android_device\",\"started_at\":\"2026-11-30T00:00:00Z\",\"duration_ms\":1,\"status\":\"unreachable\",\"results\":[{\"kind\":\"traceroute\",\"address\":\"127.0.0.1\",\"started_at\":\"2026-11-30T00:00:00Z\",\"latency_ms\":0,\"status\":\"unreachable\",\"error_code\":\"traceroute_unavailable\"}],\"summary\":{\"total\":1,\"passed\":0,\"failed\":1}}";

    @Test public void localPresentationAndShareDiscloseCapabilityInsteadOfDestinationFailure() {
        MainActivity.setSessionFactoryForTests(dispatcher -> new DiagnosticsSession(new RequestCoordinator(request ->
            new RequestCoordinator.CancellableCall() {
                public void start(RequestCoordinator.Callback callback) { callback.onSuccess(TRACE_REPORT, com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT)); }
                public void cancel() { }
            }), Runnable::run, null));
        var controller = Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity activity = controller.get();
            activity.findViewById(R.id.run).performClick();
            String visible = visibleText(activity.findViewById(R.id.results));
            assertTrue(visible, visible.contains("Observation point: This Android device"));
            assertTrue(visible, visible.contains("capability unavailable; destination not tested"));
            assertFalse(visible, visible.contains("Status: Unreachable"));
            assertNull(activity.findViewById(R.id.results).findViewWithTag("ip_context_view"));
            activity.findViewById(R.id.share).performClick();
            android.content.Intent chooser = org.robolectric.Shadows.shadowOf(activity).getNextStartedActivity();
            android.content.Intent send = chooser.getParcelableExtra(android.content.Intent.EXTRA_INTENT);
            String text = send.getStringExtra(android.content.Intent.EXTRA_TEXT);
            assertTrue(text, text.contains("Observation point: This Android device"));
            assertTrue(text, text.contains("capability unavailable; destination not tested"));
            assertFalse(text, text.contains("Overall status: Unreachable"));
            assertTrue(text, text.contains("status and headers only"));
            assertTrue(text, text.contains("No automatic analysis"));
        } finally { controller.pause().stop().destroy(); }
    }

    @Test public void localWholeCallErrorDoesNotTellUserToConfigureApi() {
        java.util.List<RequestCoordinator.Callback> callbacks=new java.util.ArrayList<>();
        controlledSession(callbacks,new AtomicInteger());
        var controller=Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity activity=controller.get();activity.findViewById(R.id.run).performClick();
            callbacks.get(0).onError(com.checknetwork.app.network.TransportException.of(com.checknetwork.app.network.TransportException.Kind.NETWORK));
            String error=((android.widget.TextView)activity.findViewById(R.id.error)).getText().toString();
            assertFalse(error,error.contains("API"));assertTrue(error,error.contains("device"));
            activity.findViewById(R.id.retry).performClick();
            callbacks.get(1).onError(com.checknetwork.app.network.TransportException.of(com.checknetwork.app.network.TransportException.Kind.INVALID_RESPONSE));
            error=((android.widget.TextView)activity.findViewById(R.id.error)).getText().toString();
            assertFalse(error,error.contains("server"));assertTrue(error,error.contains("device"));
        } finally {controller.pause().stop().destroy();}
    }

    @Test public void explicitRemoteKeepsOriginalBytesAndAttributionEvenWithDeviceMarker() {
        java.util.List<RequestCoordinator.Callback> callbacks = new java.util.ArrayList<>();
        DiagnosticsSession session = controlledSession(callbacks, new AtomicInteger());
        var controller = Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity activity = controller.get();
            ((android.widget.CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
            ((EditText)activity.findViewById(R.id.api_url)).setText("https://api.example.test");
            assertEquals(View.VISIBLE,activity.findViewById(R.id.api_url).getVisibility());
            activity.findViewById(R.id.run).performClick();
            callbacks.get(0).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            assertEquals(TRACE_REPORT,session.state().rawJson().orElseThrow());
            String visible=visibleText(activity.findViewById(R.id.results));
            assertTrue(visible,visible.contains("Observation point: API server execution environment"));
            assertFalse(visible,visible.contains("Observation point: This Android device"));
            activity.findViewById(R.id.share).performClick();
            android.content.Intent chooser=org.robolectric.Shadows.shadowOf(activity).getNextStartedActivity();
            android.content.Intent send=chooser.getParcelableExtra(android.content.Intent.EXTRA_INTENT);
            assertEquals(com.checknetwork.app.core.ReportMarkdownExporter.export(session.state().report().orElseThrow()),send.getStringExtra(android.content.Intent.EXTRA_TEXT));
        } finally { controller.pause().stop().destroy(); }
    }

    @Test public void switchToLocalClearsReadyContextAndRetainedCredential() throws Exception {
        java.util.List<RequestCoordinator.Callback> callbacks=new java.util.ArrayList<>();
        DiagnosticsSession session=controlledSession(callbacks,new AtomicInteger());
        var controller=Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity activity=controller.get();
            ((android.widget.CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
            ((EditText)activity.findViewById(R.id.api_url)).setText("https://api.example.test");
            ((android.widget.CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
            ((EditText)activity.findViewById(R.id.bearer)).setText("SECRET-LOCAL-MUST-NOT-RETAIN");
            activity.findViewById(R.id.run).performClick();
            callbacks.get(0).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            activity.onRetainNonConfigurationInstance();
            android.content.res.Configuration config=new android.content.res.Configuration(activity.getResources().getConfiguration());
            config.orientation=android.content.res.Configuration.ORIENTATION_LANDSCAPE;
            controller.configurationChange(config);activity=controller.get();
            ((android.widget.CheckBox)activity.findViewById(R.id.use_remote)).setChecked(false);
            assertEquals(RequestState.Phase.IDLE,session.state().phase());
            assertEquals(View.GONE,activity.findViewById(R.id.report).getVisibility());
            assertFalse(activity.findViewById(R.id.share).isEnabled());
            assertEquals("",((EditText)activity.findViewById(R.id.bearer)).getText().toString());
            assertFalse(((android.widget.CheckBox)activity.findViewById(R.id.auth_enabled)).isChecked());
            java.lang.reflect.Field retainedField=MainActivity.class.getDeclaredField("retained");retainedField.setAccessible(true);
            Object retained=retainedField.get(activity);
            for(String field:new String[]{"bearer","contextConfig"}){
                java.lang.reflect.Field item=retained.getClass().getDeclaredField(field);item.setAccessible(true);
                if(field.equals("bearer"))assertEquals("",item.get(retained));else assertNull(item.get(retained));
            }
            callbacks.get(0).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            assertEquals(RequestState.Phase.IDLE,session.state().phase());
        } finally { controller.pause().stop().destroy(); }
    }

    @Test public void modeInputAndCancelFenceOldCompletionAndHiddenApiIsIgnored() {
        java.util.List<RequestCoordinator.Callback> callbacks=new java.util.ArrayList<>();
        AtomicInteger cancellations=new AtomicInteger();
        DiagnosticsSession session=controlledSession(callbacks,cancellations);
        var controller=Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity activity=controller.get();
            ((EditText)activity.findViewById(R.id.api_url)).setText("not an API".repeat(1000));
            activity.findViewById(R.id.run).performClick();
            assertEquals(RequestState.Phase.LOADING,session.state().phase());
            ((EditText)activity.findViewById(R.id.api_url)).setText("also invalid");
            assertEquals(RequestState.Phase.LOADING,session.state().phase());
            ((android.widget.CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
            assertEquals(RequestState.Phase.IDLE,session.state().phase());
            assertTrue(session.state().signature().startsWith("remote|"));
            callbacks.get(0).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            assertEquals(RequestState.Phase.IDLE,session.state().phase());
            ((android.widget.CheckBox)activity.findViewById(R.id.use_remote)).setChecked(false);
            assertTrue(session.state().signature().startsWith("local|"));
            activity.findViewById(R.id.run).performClick();
            ((EditText)activity.findViewById(R.id.address)).setText("127.0.0.1");
            callbacks.get(1).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            assertEquals(RequestState.Phase.IDLE,session.state().phase());
            activity.findViewById(R.id.run).performClick();
            activity.findViewById(R.id.cancel).performClick();
            callbacks.get(2).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            assertEquals(RequestState.Phase.CANCELLED,session.state().phase());
            assertEquals(3,cancellations.get());
            assertFalse(activity.findViewById(R.id.share).isEnabled());
        } finally { controller.pause().stop().destroy(); }
    }

    @Test public void localRotationRetainsCallAndRetiredModeControlCannotInvalidateIt() {
        java.util.List<RequestCoordinator.Callback> callbacks=new java.util.ArrayList<>();
        AtomicInteger cancellations=new AtomicInteger();
        DiagnosticsSession session=controlledSession(callbacks,cancellations);
        var controller=Robolectric.buildActivity(MainActivity.class).setup();
        try {
            MainActivity old=controller.get();old.findViewById(R.id.run).performClick();
            old.onRetainNonConfigurationInstance();
            android.content.res.Configuration config=new android.content.res.Configuration(old.getResources().getConfiguration());
            config.orientation=android.content.res.Configuration.ORIENTATION_LANDSCAPE;
            controller.configurationChange(config);MainActivity current=controller.get();
            assertNotSame(old,current);
            assertFalse(((android.widget.CheckBox)current.findViewById(R.id.use_remote)).isChecked());
            assertEquals(1,callbacks.size());assertEquals(RequestState.Phase.LOADING,session.state().phase());
            ((android.widget.CheckBox)old.findViewById(R.id.use_remote)).setChecked(true);
            assertEquals(RequestState.Phase.LOADING,session.state().phase());
            assertEquals(0,cancellations.get());
            callbacks.get(0).onSuccess(TRACE_REPORT,com.checknetwork.app.core.ReportParser.parse(TRACE_REPORT));
            assertTrue(visibleText(current.findViewById(R.id.results)).contains("Observation point: This Android device"));
            assertEquals(View.GONE,old.findViewById(R.id.report).getVisibility());
        } finally { controller.pause().stop().destroy(); }
    }

    @Test public void processRecreationRestoresOnlyModeAndNonsecretDraftEvenWhenTimeoutInvalid() {
        for(boolean remote:new boolean[]{false,true}) {
            var controller=Robolectric.buildActivity(MainActivity.class).setup();
            MainActivity activity=controller.get();
            ((android.widget.CheckBox)activity.findViewById(R.id.use_remote)).setChecked(remote);
            ((EditText)activity.findViewById(R.id.bearer)).setText("SECRET-PROCESS");
            ((android.widget.CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
            ((EditText)activity.findViewById(R.id.timeout)).setText("invalid");
            android.os.Bundle saved=new android.os.Bundle();controller.saveInstanceState(saved);controller.pause().stop().destroy();
            assertFalse(saved.toString().contains("SECRET-PROCESS"));
            var restored=Robolectric.buildActivity(MainActivity.class).create(saved).start().restoreInstanceState(saved).resume();
            try {
                MainActivity next=restored.get();
                assertEquals(remote,((android.widget.CheckBox)next.findViewById(R.id.use_remote)).isChecked());
                assertEquals("",((EditText)next.findViewById(R.id.bearer)).getText().toString());
                assertFalse(((android.widget.CheckBox)next.findViewById(R.id.auth_enabled)).isChecked());
                assertEquals(View.GONE,next.findViewById(R.id.progress).getVisibility());
            } finally {restored.pause().stop().destroy();}
        }
    }

    private static DiagnosticsSession controlledSession(java.util.List<RequestCoordinator.Callback> callbacks,AtomicInteger cancellations) {
        DiagnosticsSession session=new DiagnosticsSession(new RequestCoordinator(request->new RequestCoordinator.CancellableCall(){
            public void start(RequestCoordinator.Callback callback){callbacks.add(callback);}
            public void cancel(){cancellations.incrementAndGet();}
        }),Runnable::run,null);
        MainActivity.setSessionFactoryForTests(dispatcher->session);return session;
    }

    private static String visibleText(View view) {
        if(view.getVisibility()!=View.VISIBLE)return "";
        StringBuilder text=new StringBuilder();
        if(view instanceof android.widget.TextView label)text.append(label.getText()).append('\n');
        if(view instanceof android.view.ViewGroup group)for(int i=0;i<group.getChildCount();i++)text.append(visibleText(group.getChildAt(i)));
        return text.toString();
    }

    @Test public void blankApiRunDoesNotConstructConnectionConfig() {
        AtomicInteger starts = new AtomicInteger();
        DiagnosticsSession session = new DiagnosticsSession(new RequestCoordinator(request ->
            new RequestCoordinator.CancellableCall() {
                public void start(RequestCoordinator.Callback callback) { starts.incrementAndGet(); }
                public void cancel() { }
            }), Runnable::run, null);
        MainActivity.setSessionFactoryForTests(dispatcher -> session);
        AtomicInteger configs = new AtomicInteger();
        MainActivity.setConnectionConfigFactoryForTests((base, debug, bearer) -> {
            configs.incrementAndGet();
            throw new IllegalArgumentException("Local mode must not require an API");
        });
        var controller = Robolectric.buildActivity(MainActivity.class).setup();
        try {
            ((EditText) controller.get().findViewById(R.id.api_url)).setText("");
            controller.get().findViewById(R.id.run).performClick();
            assertEquals(0, configs.get());
            assertEquals(1, starts.get());
            assertEquals(RequestState.Phase.LOADING, session.state().phase());
        } finally { controller.pause().stop().destroy(); }
    }
}
