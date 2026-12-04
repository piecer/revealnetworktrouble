package com.checknetwork.app;

import static org.junit.Assert.*;
import android.app.AlertDialog;
import android.view.View;
import android.widget.*;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.state.RequestCoordinator;
import java.util.ArrayList;
import java.util.List;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowAlertDialog;

@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
public class FormUsabilityTest {
    private ActivityController<MainActivity> controller;
    private MainActivity activity;
    private int calls,cancels;
    private boolean allowCalls;
    private DiagnosticsSession session;
    private final List<com.checknetwork.app.core.ReportRequest> requests=new ArrayList<>();
    @Before public void setup() {
        MainActivity.setSessionFactoryForTests(dispatcher -> {
            session=new DiagnosticsSession(new RequestCoordinator(request -> {
                calls++;if(!allowCalls)throw new AssertionError("Unexpected probe");requests.add(request);
                return new RequestCoordinator.CancellableCall(){public void start(RequestCoordinator.Callback ignored){}public void cancel(){cancels++;}};
            }),Runnable::run,null);return session;
        });
        controller=Robolectric.buildActivity(MainActivity.class).setup().visible();
        activity=controller.get();
    }
    @After public void teardown() { controller.destroy(); MainActivity.resetSessionFactoryForTests(); }
    private View row(int i) { return ((LinearLayout)activity.findViewById(R.id.targets)).getChildAt(i); }
    private int id(String name) { int id=activity.getResources().getIdentifier(name,"id",activity.getPackageName()); assertNotEquals(name,0,id); return id; }

    @Test public void imeTraversesOnlyVisibleFieldsAndNeverSubmits() {
        activity.findViewById(R.id.add_target).performClick();
        ((Spinner)row(0).findViewById(R.id.kind)).setSelection(CheckKind.HTTP.ordinal());
        ((Spinner)row(1).findViewById(R.id.kind)).setSelection(CheckKind.TRACEROUTE.ordinal());
        EditText first=row(0).findViewById(R.id.address), expected=row(0).findViewById(R.id.expected_status);
        EditText second=row(1).findViewById(R.id.address), attempts=row(1).findViewById(R.id.attempts);
        EditText timeout=activity.findViewById(R.id.timeout);
        for(EditText field:List.of(first,expected,second,attempts,timeout)) {
            assertTrue("actual single-line transformation",field.getTransformationMethod() instanceof android.text.method.SingleLineTransformationMethod);
            assertNotEquals(0,field.getImeOptions()&android.view.inputmethod.EditorInfo.IME_FLAG_NO_FULLSCREEN);
        }
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertTrue(first.requestFocus());
        EditText previous=first;
        for(EditText next:List.of(expected,second,attempts,timeout)) {
            assertTrue(previous.isFocused());
            previous.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
            assertTrue(next.isFocused());
            previous=next;
        }
        assertEquals(android.view.inputmethod.EditorInfo.IME_ACTION_DONE,timeout.getImeOptions()&255);
        timeout.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_DONE);
        ((Spinner)row(0).findViewById(R.id.kind)).setSelection(CheckKind.DNS.ordinal());
        first.requestFocus();first.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        assertTrue(second.isFocused());
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        ((CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
        EditText api=activity.findViewById(R.id.api_url), bearer=activity.findViewById(R.id.bearer);
        api.requestFocus();api.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);assertTrue(bearer.isFocused());
        bearer.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);assertTrue(first.isFocused());
        ((CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(false);
        api.requestFocus();api.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);assertTrue(first.isFocused());
        assertEquals(0,calls);
    }

    @Test public void addingFocusesNewAddressAndRemovingAtLimitRestoresAdd() {
        assertFalse(row(0).findViewById(R.id.remove).isEnabled());
        assertEquals("Remove target",((Button)row(0).findViewById(R.id.remove)).getText().toString());
        for(int i=1;i<20;i++) {
            activity.findViewById(R.id.add_target).performClick();
            assertTrue(row(i).findViewById(R.id.address).isFocused());
        }
        assertFalse(activity.findViewById(R.id.add_target).isEnabled());
        View removed=row(19);removed.findViewById(R.id.remove).performClick();
        assertEquals(19,((LinearLayout)activity.findViewById(R.id.targets)).getChildCount());
        assertTrue(activity.findViewById(R.id.add_target).isEnabled());
        activity.findViewById(R.id.add_target).performClick();
        assertEquals(20,((LinearLayout)activity.findViewById(R.id.targets)).getChildCount());
        assertTrue(row(19).findViewById(R.id.address).isFocused());assertEquals(0,calls);
    }

    @Test public void clearIsAccessibleAndRetiredActionsHaveNoEffects() {
        activity.findViewById(R.id.add_target).performClick();
        View removed=row(0);EditText address=removed.findViewById(R.id.address);
        Button clear=removed.findViewById(id("clear_address"));
        assertEquals("Clear address for target 1",clear.getContentDescription().toString());
        View.OnClickListener callback=org.robolectric.Shadows.shadowOf(clear).getOnClickListener();
        clear.performClick();assertEquals("",address.getText().toString());assertTrue(address.isFocused());
        address.setText("Exact draft");removed.findViewById(R.id.remove).performClick();
        EditText current=row(0).findViewById(R.id.address);current.setText("Current draft");current.requestFocus();
        callback.onClick(clear);address.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        assertEquals("Exact draft",address.getText().toString());assertEquals("Current draft",current.getText().toString());assertTrue(current.isFocused());
        Button currentClear=row(0).findViewById(id("clear_address"));
        View.OnClickListener retired=org.robolectric.Shadows.shadowOf(currentClear).getOnClickListener();
        activity.onRetainNonConfigurationInstance();retired.onClick(currentClear);
        current.onEditorAction(android.view.inputmethod.EditorInfo.IME_ACTION_NEXT);
        assertEquals("Current draft",current.getText().toString());assertTrue(current.isFocused());assertEquals(0,calls);
    }

    @Test public void validationFocusesActualOffendingFieldWithoutRewritingText() {
        activity.findViewById(R.id.add_target).performClick();
        EditText address=row(1).findViewById(R.id.address);
        address.setText("   ");assertInputError(address,"error_address");
        address.setText("https://Exact.example/Path?Case=YES#Frag");
        ((Spinner)row(1).findViewById(R.id.kind)).setSelection(CheckKind.HTTPS.ordinal());
        EditText expected=row(1).findViewById(R.id.expected_status);expected.setText("600");
        assertInputError(expected,"error_expected_status");assertEquals("600",expected.getText().toString());
        expected.setText(" 201 ");
        ((Spinner)row(1).findViewById(R.id.kind)).setSelection(CheckKind.TRACEROUTE.ordinal());
        EditText attempts=row(1).findViewById(R.id.attempts);attempts.setText("11");
        assertInputError(attempts,"error_attempts");
        attempts.setText(" 2 ");
        EditText timeout=activity.findViewById(R.id.timeout);timeout.setText("99");assertInputError(timeout,"error_timeout");
        timeout.setText("5000");
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        EditText api=activity.findViewById(R.id.api_url);api.setText(" https://api.example.test ");assertInputError(api,"error_api_base");
        assertEquals(" https://api.example.test ",api.getText().toString());api.setText("https://api.example.test");
        ((CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
        EditText bearer=activity.findViewById(R.id.bearer);bearer.setText("bad\ncredential");assertInputError(bearer,"error_bearer_input");
        assertEquals("https://Exact.example/Path?Case=YES#Frag",address.getText().toString());
        assertEquals(" 201 ",expected.getText().toString());assertEquals(" 2 ",attempts.getText().toString());assertEquals(0,calls);
    }
    private void assertInputError(EditText field,String resource) {
        String original=field.getText().toString();activity.findViewById(R.id.run).performClick();
        assertTrue("offending field must receive focus: "+resource,field.isFocused());
        int text=activity.getResources().getIdentifier(resource,"string",activity.getPackageName());assertNotEquals(resource,0,text);
        assertEquals(activity.getString(text),String.valueOf(field.getError()));assertEquals(original,field.getText().toString());
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        android.graphics.Rect visible=new android.graphics.Rect();assertTrue(field.getLocalVisibleRect(visible));
    }
    @Test @Config(qualifiers="ko") public void koreanErrorsAreLocalAndNeverLeakParserMessages() {
        EditText address=row(0).findViewById(R.id.address);address.setText("");assertInputError(address,"error_address");
        assertTrue(address.getError().toString().contains("주소"));
        address.setText("host.example");((Spinner)row(0).findViewById(R.id.kind)).setSelection(CheckKind.HTTP.ordinal());
        EditText expected=row(0).findViewById(R.id.expected_status);expected.setText("99");assertInputError(expected,"error_expected_status");
        assertTrue(expected.getError().toString().contains("상태"));assertEquals(0,calls);
    }
    @Test public void invalidTimeoutAndInactiveDraftsSurviveRotationByteForByte() {
        EditText address=row(0).findViewById(R.id.address);address.setText("  Exact.Example/Path?X=Y  ");
        ((Spinner)row(0).findViewById(R.id.kind)).setSelection(CheckKind.HTTP.ordinal());
        ((EditText)row(0).findViewById(R.id.expected_status)).setText(" 201 ");
        ((Spinner)row(0).findViewById(R.id.kind)).setSelection(CheckKind.TRACEROUTE.ordinal());
        ((EditText)row(0).findViewById(R.id.attempts)).setText(" 3 ");
        ((Spinner)row(0).findViewById(R.id.kind)).setSelection(CheckKind.DNS.ordinal());
        ((EditText)activity.findViewById(R.id.timeout)).setText("99");
        activity.onRetainNonConfigurationInstance();
        android.content.res.Configuration changed=new android.content.res.Configuration(activity.getResources().getConfiguration());
        changed.orientation=android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        controller.configurationChange(changed).visible();activity=controller.get();
        assertEquals("99",((EditText)activity.findViewById(R.id.timeout)).getText().toString());
        assertEquals("  Exact.Example/Path?X=Y  ",((EditText)row(0).findViewById(R.id.address)).getText().toString());
        assertEquals(" 201 ",((EditText)row(0).findViewById(R.id.expected_status)).getText().toString());
        assertEquals(" 3 ",((EditText)row(0).findViewById(R.id.attempts)).getText().toString());
        assertEquals(CheckKind.DNS.ordinal(),((Spinner)row(0).findViewById(R.id.kind)).getSelectedItemPosition());assertEquals(0,calls);
    }

    @Test public void retiredClearAndImeCallbacksCannotInvalidateReplacementOwner() {
        activity.findViewById(R.id.add_target).performClick();View removed=row(0);
        Button clear=removed.findViewById(R.id.clear_address);EditText removedAddress=removed.findViewById(R.id.address);
        View.OnClickListener clearCallback=org.robolectric.Shadows.shadowOf(clear).getOnClickListener();
        TextView.OnEditorActionListener editor=editorCallback(removedAddress);
        removed.findViewById(R.id.remove).performClick();
        EditText current=row(0).findViewById(R.id.address);current.setText("Current.Example");
        allowCalls=true;activity.findViewById(R.id.run).performClick();
        Object active=session.state();int before=cancels;
        clearCallback.onClick(clear);editor.onEditorAction(removedAddress,android.view.inputmethod.EditorInfo.IME_ACTION_NEXT,null);
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertSame(active,session.state());assertEquals(before,cancels);assertEquals(1,calls);
        assertEquals("example.com",removedAddress.getText().toString());
        Button oldClear=row(0).findViewById(R.id.clear_address);
        View.OnClickListener retired=org.robolectric.Shadows.shadowOf(oldClear).getOnClickListener();
        TextView.OnEditorActionListener oldEditor=editorCallback(current);
        activity.onRetainNonConfigurationInstance();
        android.content.res.Configuration config=new android.content.res.Configuration(activity.getResources().getConfiguration());
        config.orientation=android.content.res.Configuration.ORIENTATION_LANDSCAPE;
        controller.configurationChange(config).visible();activity=controller.get();
        EditText replacement=row(0).findViewById(R.id.address);replacement.requestFocus();
        retired.onClick(oldClear);oldEditor.onEditorAction(current,android.view.inputmethod.EditorInfo.IME_ACTION_NEXT,null);
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle();
        assertEquals("Current.Example",replacement.getText().toString());assertTrue(replacement.isFocused());
        assertSame(active,session.state());assertEquals(before,cancels);assertEquals(1,calls);
    }
    private TextView.OnEditorActionListener editorCallback(EditText field) {
        Object editor=org.robolectric.util.ReflectionHelpers.getField(field,"mEditor");
        Object content=org.robolectric.util.ReflectionHelpers.getField(editor,"mInputContentType");
        return org.robolectric.util.ReflectionHelpers.getField(content,"onEditorActionListener");
    }
    @Test public void explicitRunPreservesAddressAndInactiveDraftsWithoutSchemeOrPortInsertion() {
        allowCalls=true;Spinner kind=row(0).findViewById(R.id.kind);EditText address=row(0).findViewById(R.id.address);
        ((EditText)row(0).findViewById(R.id.expected_status)).setText("999");
        ((EditText)row(0).findViewById(R.id.attempts)).setText("99");
        for(CheckKind value:List.of(CheckKind.DNS,CheckKind.TCP,CheckKind.SSH,CheckKind.TRACEROUTE,CheckKind.HTTPS)) {
            kind.setSelection(value.ordinal());
            if(value==CheckKind.TRACEROUTE)((EditText)row(0).findViewById(R.id.attempts)).setText("");
            if(value==CheckKind.HTTPS)((EditText)row(0).findViewById(R.id.expected_status)).setText("");
            String raw=value==CheckKind.HTTPS?"https://Exact.example/Case?X=Yes#Frag":"Exact.Example";
            address.setText(raw);activity.findViewById(R.id.run).performClick();
            var target=requests.get(requests.size()-1).targets().get(0);
            assertEquals(value,target.kind());assertEquals(raw,target.address());assertEquals(raw,address.getText().toString());
            assertNull(target.expectedStatus());assertNull(target.attempts());
        }
        assertEquals(5,calls);
    }

    @Test public void connectionFactoryIsSoleConfigAdmissionAndRunsOnce() {
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        ((EditText)activity.findViewById(R.id.api_url)).setText("factory-owned-origin");
        ((CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
        ((EditText)activity.findViewById(R.id.bearer)).setText("exact credential");
        int[] constructions={0};
        var owned=com.checknetwork.app.network.ApiConnectionConfig.create("https://factory.example.test",false,"exact credential");
        MainActivity.setConnectionConfigFactoryForTests((base,debug,bearer)->{
            constructions[0]++;assertEquals("factory-owned-origin",base);assertEquals("exact credential",bearer);return owned;
        });
        allowCalls=true;activity.findViewById(R.id.run).performClick();
        assertEquals(1,constructions[0]);assertEquals(1,calls);
        assertSame(owned,session.executionConfig(session.state()));
    }
    @Test public void configFailurePreservesFirstInvalidFieldAndCallsFactoryOncePerRun() {
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        ((CheckBox)activity.findViewById(R.id.auth_enabled)).setChecked(true);
        EditText api=activity.findViewById(R.id.api_url),bearer=activity.findViewById(R.id.bearer);
        api.setText("http://not-loopback.example.test");bearer.setText("bad\ncredential");
        int[] constructions={0};
        MainActivity.setConnectionConfigFactoryForTests((base,debug,secret)->{
            constructions[0]++;return com.checknetwork.app.network.ApiConnectionConfig.create(base,debug,secret);
        });
        assertInputError(api,"error_api_base");assertEquals(1,constructions[0]);assertNull(bearer.getError());
        api.setText("https://api.example.test");assertInputError(bearer,"error_bearer_input");assertEquals(2,constructions[0]);assertNull(api.getError());
        bearer.setText("x".repeat(4097));assertInputError(bearer,"error_bearer_input");assertEquals(3,constructions[0]);
        assertEquals(0,calls);
    }
    @Test public void reentrantFactoryFailureCannotPublishOverNewLocalOwner() {
        ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(true);
        ((EditText)activity.findViewById(R.id.api_url)).setText("https://api.example.test");
        int[] constructions={0};allowCalls=true;
        MainActivity.setConnectionConfigFactoryForTests((base,debug,bearer)->{
            constructions[0]++;
            ((CheckBox)activity.findViewById(R.id.use_remote)).setChecked(false);
            ((EditText)row(0).findViewById(R.id.address)).setText("replacement.example");
            activity.findViewById(R.id.run).performClick();
            throw new IllegalArgumentException("API base URL must be an allowed origin");
        });
        activity.findViewById(R.id.run).performClick();
        assertEquals(1,constructions[0]);assertEquals(1,calls);assertEquals(0,cancels);
        assertEquals(com.checknetwork.app.state.RequestState.Phase.LOADING,session.state().phase());
        assertTrue(session.isLocalExecution(session.state()));assertNull(session.executionConfig(session.state()));
        assertEquals(View.GONE,activity.findViewById(R.id.error).getVisibility());
        assertNull(((EditText)activity.findViewById(R.id.api_url)).getError());
    }

    @Test public void dialogOffersEveryKindWithDescriptionsAndPersistentGuidance() {
        Spinner kind=row(0).findViewById(R.id.kind);
        for(CheckKind value:CheckKind.values()) {
            assertTrue(kind.performClick());
            AlertDialog dialog=ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull("selection must open a dialog, not a dropdown",dialog);
            assertTrue(dialog.isShowing());
            ListView list=dialog.getListView(); assertEquals(13,list.getCount());
            View choice=list.getAdapter().getView(value.ordinal(),null,list);
            String label=((TextView)choice).getText().toString();
            assertTrue("readable descriptive choice: "+label,label.contains(" — "));
            list.performItemClick(choice,value.ordinal(),value.ordinal());
            assertEquals(value.ordinal(),kind.getSelectedItemPosition());
            assertFalse(dialog.isShowing());
            TextView guidance=row(0).findViewById(id("address_guidance"));
            assertEquals(View.VISIBLE,guidance.getVisibility());
            assertFalse(guidance.getText().toString().isBlank());
            String before=guidance.getText().toString();
            ((EditText)row(0).findViewById(R.id.address)).setText("Exact Draft /?x=1 ");
            assertEquals(before,guidance.getText().toString());
            assertEquals(kind.getId(),((TextView)row(0).findViewById(id("kind_label"))).getLabelFor());
        }
        assertEquals(0,calls);
    }
}
