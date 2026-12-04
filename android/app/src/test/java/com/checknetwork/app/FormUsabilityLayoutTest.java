package com.checknetwork.app;

import static org.junit.Assert.*;
import android.app.AlertDialog;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Rect;
import android.os.Looper;
import android.view.View;
import android.widget.*;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.state.RequestCoordinator;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.*;
import org.junit.runner.RunWith;
import org.robolectric.*;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;
import org.robolectric.shadows.ShadowAlertDialog;

/** Host native Canvas evidence, not physical-device IME/TalkBack acceptance. No probes. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=35)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
public class FormUsabilityLayoutTest {
    @After public void reset() { MainActivity.resetSessionFactoryForTests(); RuntimeEnvironment.setFontScale(1f); }
    @Test @Config(qualifiers="en-w320dp-h640dp-mdpi") public void english320LargeText() throws Exception { exercise(320,"en"); }
    @Test @Config(qualifiers="ko-w320dp-h640dp-mdpi") public void korean320LargeText() throws Exception { exercise(320,"ko"); }
    @Test @Config(qualifiers="en-w360dp-h640dp-mdpi") public void english360LargeText() throws Exception { exercise(360,"en"); }
    @Test @Config(qualifiers="ko-w360dp-h640dp-mdpi") public void korean360LargeText() throws Exception { exercise(360,"ko"); }
    private void exercise(int width,String locale) throws Exception {
        RuntimeEnvironment.setFontScale(2f);
        MainActivity.setSessionFactoryForTests(dispatcher -> new DiagnosticsSession(new RequestCoordinator(request->{throw new AssertionError("No probes allowed");}),Runnable::run,null));
        try(ActivityController<MainActivity> controller=Robolectric.buildActivity(MainActivity.class).setup().visible()) {
            MainActivity activity=controller.get();
            assertEquals(2f,activity.getResources().getConfiguration().fontScale,0f);
            assertEquals(locale,activity.getResources().getConfiguration().getLocales().get(0).getLanguage());
            Spinner kind=activity.findViewById(R.id.kind);kind.performClick();
            AlertDialog dialog=ShadowAlertDialog.getLatestAlertDialog();assertNotNull(dialog);assertTrue(dialog.isShowing());
            ListView list=dialog.getListView();assertEquals(13,list.getCount());
            for(int i=0;i<list.getCount();i++){
                TextView choice=(TextView)list.getAdapter().getView(i,null,list);
                measure(choice,width-48,0);assertFits(choice);assertTrue(choice.getHeight()>=48);
            }
            list.setSelection(CheckKind.TRACEROUTE.ordinal());Shadows.shadowOf(Looper.getMainLooper()).idle();
            TextView title=dialog.findViewById(activity.getResources().getIdentifier("alertTitle","id","android"));
            assertNotNull(title);assertFits(title);
            screenshot(dialog.getWindow().getDecorView(),"dialog-"+locale+"-"+width);
            View trace=list.getAdapter().getView(CheckKind.TRACEROUTE.ordinal(),null,list);
            list.performItemClick(trace,CheckKind.TRACEROUTE.ordinal(),CheckKind.TRACEROUTE.ordinal());
            ScrollView scroll=activity.findViewById(R.id.scroll);measure(scroll,width,640);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            for(int id:new int[]{R.id.kind_label,R.id.address_guidance,R.id.clear_address,R.id.remove}) {
                TextView text=activity.findViewById(id);assertFits(text);
                assertTrue(text.getWidth()<=width);assertTrue(text.getWidth()>0);
                if(text instanceof Button)assertTrue(text.getHeight()>=48);
            }
            kind.requestRectangleOnScreen(new Rect(0,0,kind.getWidth(),kind.getHeight()),true);
            // Capture the actual mounted row at viewport-constrained width, not an offscreen hero.
            screenshot(((LinearLayout)activity.findViewById(R.id.targets)).getChildAt(0),"row-"+locale+"-"+width);
            activity.findViewById(R.id.add_target).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();measure(scroll,width,640);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            LinearLayout rows=activity.findViewById(R.id.targets);EditText added=rows.getChildAt(1).findViewById(R.id.address);
            assertTrue(added.isFocused());Rect bounds=new Rect();assertTrue("new address must be scrolled into view",added.getLocalVisibleRect(bounds));
            assertTrue(scroll.getScrollY()>0);
        }
    }
    private void assertFits(TextView text) {
        assertNotNull(text.getLayout());
        assertEquals("must not ellipsize",0,text.getLayout().getEllipsisCount(text.getLayout().getLineCount()-1));
        assertTrue("all lines must fit height: "+text.getText(),text.getLayout().getLineBottom(text.getLayout().getLineCount()-1)+text.getCompoundPaddingTop()+text.getCompoundPaddingBottom()<=text.getHeight());
    }
    private void measure(View view,int width,int height) {
        view.measure(View.MeasureSpec.makeMeasureSpec(width,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(height,height==0?View.MeasureSpec.UNSPECIFIED:View.MeasureSpec.EXACTLY));
        view.layout(0,0,view.getMeasuredWidth(),view.getMeasuredHeight());
    }
    private void screenshot(View view,String name) throws Exception {
        assertTrue(view.getWidth()>0&&view.getHeight()>0);
        Bitmap bitmap=Bitmap.createBitmap(view.getWidth(),view.getHeight(),Bitmap.Config.ARGB_8888);view.draw(new Canvas(bitmap));
        Path directory=Path.of(System.getenv().getOrDefault("CI_EVIDENCE_DIR",System.getProperty("java.io.tmpdir")));Files.createDirectories(directory);
        Path file=Files.createTempFile(directory,"usability-"+name+"-",".png");
        try(var output=Files.newOutputStream(file)){assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG,100,output));}
        System.out.println("Native form screenshot: "+file);bitmap.recycle();
    }
}
