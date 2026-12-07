package com.checknetwork.app;

import static org.junit.Assert.*;

import android.content.Context;
import android.graphics.Rect;
import android.os.Looper;
import android.util.AttributeSet;
import android.view.LayoutInflater;
import android.view.View;
import android.view.WindowInsets;
import android.widget.ScrollView;
import androidx.core.graphics.Insets;
import androidx.core.view.WindowInsetsCompat;
import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.state.RequestCoordinator;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.GraphicsMode;

/**
 * AND-01: real Activity inflation, platform inset dispatch and ScrollView layout.
 * Synthetic host geometry is not device pixels, navigation-mode or OEM IME acceptance.
 * No test installs an inset listener or performs real network probes.
 */
@RunWith(RobolectricTestRunner.class)
@Config(sdk=35, qualifiers="en-w360dp-h640dp-mdpi")
public final class MainActivityInsetsTest {
    private static final int SAFE_TYPES = WindowInsetsCompat.Type.systemBars()
            | WindowInsetsCompat.Type.displayCutout();

    @Before public void forbidProbes() {
        MainActivity.setSessionFactoryForTests(dispatcher -> new DiagnosticsSession(
                new RequestCoordinator(request -> { throw new AssertionError("No probes allowed"); }),
                Runnable::run, null));
    }

    @After public void reset() { MainActivity.resetSessionFactoryForTests(); }

    @Test public void api35AppliesPerEdgeMaximumFromOriginalPaddingWithoutAccumulation() {
        Insets original = Insets.of(3, 5, 7, 11);
        try (ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class)) {
            seedInflatedRootPadding(controller.get(), original);
            controller.create().start().postCreate(null).resume();
            ScrollView scroll = controller.get().findViewById(R.id.scroll);
            Insets contentPadding = padding(scroll.getChildAt(0));
            assertEquals("fixture must precede Activity inset registration", original, padding(scroll));

            // Different winning sources on each edge: take maxima, never sum bars and cutout.
            WindowInsetsCompat first = modernInsets(Insets.of(0, 31, 0, 0),
                    Insets.of(7, 0, 11, 53), Insets.of(43, 19, 29, 17), 0);
            Insets firstSafe = Insets.of(43, 31, 29, 53);
            for (int i = 0; i < 3; i++) {
                dispatch(scroll, first);
                assertPadding(scroll, original, firstSafe);
                assertEquals("inner form spacing must remain unchanged", contentPadding,
                        padding(scroll.getChildAt(0)));
            }

            WindowInsetsCompat changed = modernInsets(Insets.of(0, 13, 0, 0),
                    Insets.of(17, 0, 5, 7), Insets.of(3, 41, 61, 89), 0);
            for (int i = 0; i < 2; i++) {
                dispatch(scroll, changed);
                assertPadding(scroll, original, Insets.of(17, 41, 61, 89));
            }
            dispatch(scroll, modernInsets(Insets.NONE, Insets.NONE, Insets.NONE, 0));
            assertEquals("removed safe insets must restore the original padding", original, padding(scroll));
            dispatch(scroll, first);
            assertPadding(scroll, original, firstSafe);
            assertEquals(contentPadding, padding(scroll.getChildAt(0)));
        }
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void api35PortraitControlsRemainReachableWithinSafeScrollBounds() {
        exerciseVisibleControls(modernInsets(Insets.of(0, 31, 0, 0),
                Insets.of(7, 0, 11, 53), Insets.of(43, 19, 29, 17), 0),
                Insets.of(43, 31, 29, 53));
    }

    @Test @Config(qualifiers="en-w640dp-h360dp-land-mdpi")
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void api35LandscapeControlsRemainReachableWithinSafeScrollBounds() {
        exerciseVisibleControls(modernInsets(Insets.of(0, 19, 0, 0),
                Insets.of(7, 0, 29, 23), Insets.of(67, 11, 17, 7), 0),
                Insets.of(67, 19, 29, 23));
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void api35ImeDoesNotBecomePersistentSystemBarPadding() {
        try (ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class)
                .create().start().postCreate(null).resume()) {
            MainActivity activity = controller.get();
            ScrollView scroll = activity.findViewById(R.id.scroll);
            Insets original = padding(scroll);
            Insets contentPadding = padding(scroll.getChildAt(0));
            controller.visible().topActivityResumed(true);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            int width = scroll.getWidth(), height = scroll.getHeight();
            assertTrue("Activity must have a laid-out viewport", width > 0 && height > 360);

            Insets status = Insets.of(0, 31, 0, 0);
            Insets navigation = Insets.of(7, 0, 11, 53);
            Insets cutout = Insets.of(43, 19, 29, 17);
            Insets safe = Insets.of(43, 31, 29, 53);
            WindowInsetsCompat closed = modernInsets(status, navigation, cutout, 0);
            WindowInsetsCompat open = modernInsets(status, navigation, cutout, 240);
            assertEquals("fixture must really include a larger, visible IME", 240,
                    open.getInsets(WindowInsetsCompat.Type.ime()).bottom);
            assertTrue(open.isVisible(WindowInsetsCompat.Type.ime()));

            dispatch(scroll, closed);
            measure(scroll, width, height);
            assertPadding(scroll, original, safe);
            int closedRange = assertScrollBoundsAndLastControls(activity, scroll, original, safe);

            // Resize the host viewport independently; this does not open a real keyboard.
            for (int i = 0; i < 3; i++) {
                dispatch(scroll, open);
                measure(scroll, width, height - 180);
                assertPadding(scroll, original, safe);
                assertEquals("only the independent viewport resize changes the scroll range",
                        closedRange + 180,
                        assertScrollBoundsAndLastControls(activity, scroll, original, safe));
                assertEquals(contentPadding, padding(scroll.getChildAt(0)));
            }

            dispatch(scroll, closed);
            measure(scroll, width, height);
            assertPadding(scroll, original, safe);
            assertEquals("closing IME must not leave extra padding or scroll extent", closedRange,
                    assertScrollBoundsAndLastControls(activity, scroll, original, safe));
        }
    }

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    public void readyReportRevealKeepsFirstOverviewContentInsideSafeViewport() throws Exception {
        String raw = Files.readString(Path.of("../../testdata/maximum-analysis-report.json"));
        java.util.concurrent.atomic.AtomicInteger calls = new java.util.concurrent.atomic.AtomicInteger();
        MainActivity.setSessionFactoryForTests(dispatcher -> new DiagnosticsSession(
                new RequestCoordinator(request -> new RequestCoordinator.CancellableCall() {
                    @Override public void start(RequestCoordinator.Callback callback) {
                        calls.incrementAndGet();
                        callback.onSuccess(raw, ReportParser.parse(raw));
                    }
                    @Override public void cancel() { }
                }), Runnable::run, null));
        try (ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class)
                .setup().visible()) {
            MainActivity activity = controller.get();
            ((android.widget.CheckBox) activity.findViewById(R.id.use_remote)).setChecked(true);
            ((android.widget.TextView) activity.findViewById(R.id.api_url)).setText("https://fixture.invalid");
            ScrollView scroll = activity.findViewById(R.id.scroll);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            Insets original = padding(scroll);
            Insets safe = Insets.of(13, 96, 19, 47);
            dispatch(scroll, modernInsets(Insets.of(0, safe.top, 0, 0),
                    Insets.of(safe.left, 0, safe.right, safe.bottom), Insets.NONE, 0));
            measure(scroll, 360, 640);
            activity.findViewById(R.id.run).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            measure(scroll, 360, 640);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals("exactly one fixture publication, no network", 1, calls.get());
            assertEquals(MainActivity.PresentationPhase.RENDERED, activity.presentationPhaseForTests());
            assertPadding(scroll, original, safe);
            View overview = activity.findViewById(R.id.results).findViewWithTag("report_overview");
            assertNotNull(overview);
            View report = activity.findViewById(R.id.report);
            assertTrue("safe top must exceed the old reveal allowance", scroll.getPaddingTop() > report.getPaddingTop());
            Rect anchor = new Rect();
            scroll.offsetDescendantRectToMyCoords(overview, anchor);
            int maxScroll = scroll.getChildAt(0).getHeight()
                    - (scroll.getHeight() - scroll.getPaddingTop() - scroll.getPaddingBottom());
            assertTrue("producer fixture must be tall enough not to hide the bug by clamping",
                    anchor.top - report.getPaddingTop() < maxScroll);
            assertTrue("posted reveal must actually scroll into the report", scroll.getScrollY() > 0);
            assertInsideSafeViewport(scroll, overview.findViewWithTag("overview_source"), original, safe);
            assertInsideSafeViewport(scroll, overview.findViewWithTag("overview_headline"), original, safe);
        }
    }

    @Test @Config(sdk=26)
    public void api26DispatchPreservesOriginalPaddingWithoutModernApis() {
        Insets original = Insets.of(3, 5, 7, 11);
        try (ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class)) {
            seedInflatedRootPadding(controller.get(), original);
            controller.create().start().postCreate(null).resume();
            ScrollView scroll = controller.get().findViewById(R.id.scroll);
            Insets contentPadding = padding(scroll.getChildAt(0));
            assertEquals(original, padding(scroll));
            // Pre-attachment delivery avoids borrowing unrelated decor stable-inset values
            // from Robolectric's window. This checks the real Activity's legacy dispatch,
            // not API 26 keyboard/navigation behavior or a display cutout it cannot expose.
            assertFalse(scroll.isAttachedToWindow());
            Insets bars = Insets.of(9, 27, 15, 41);
            WindowInsetsCompat insets = legacyInsets(bars);
            for (int i = 0; i < 3; i++) {
                dispatch(scroll, insets);
                assertPadding(scroll, original, bars);
            }
            Insets smaller = Insets.of(3, 11, 5, 17);
            dispatch(scroll, legacyInsets(smaller));
            assertPadding(scroll, original, smaller);
            dispatch(scroll, legacyInsets(Insets.NONE));
            assertEquals(original, padding(scroll));
            assertEquals(contentPadding, padding(scroll.getChildAt(0)));
        }
    }

    private static void exerciseVisibleControls(WindowInsetsCompat insets, Insets safe) {
        assertEquals("fixture safe-area union", safe, insets.getInsets(SAFE_TYPES));
        try (ActivityController<MainActivity> controller = Robolectric.buildActivity(MainActivity.class)
                .create().start().postCreate(null).resume()) {
            MainActivity activity = controller.get();
            ScrollView scroll = activity.findViewById(R.id.scroll);
            Insets original = padding(scroll);
            Insets contentPadding = padding(scroll.getChildAt(0));
            controller.visible().topActivityResumed(true);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            int width = scroll.getWidth(), height = scroll.getHeight();
            assertTrue("Activity must have a laid-out viewport", width > 0 && height > 0);
            int previousRange = -1;
            for (int i = 0; i < 3; i++) {
                dispatch(scroll, insets);
                measure(scroll, width, height);
                assertPadding(scroll, original, safe);
                assertEquals(contentPadding, padding(scroll.getChildAt(0)));
                scroll.scrollTo(0, 0);
                assertInsideSafeViewport(scroll, activity.findViewById(R.id.hero_heading), original, safe);
                assertInsideSafeViewport(scroll, activity.findViewById(R.id.use_remote), original, safe);
                int range = assertScrollBoundsAndLastControls(activity, scroll, original, safe);
                if (previousRange >= 0) assertEquals("repeat dispatch must not grow the scroll range",
                        previousRange, range);
                previousRange = range;
            }
        }
    }

    private static int assertScrollBoundsAndLastControls(MainActivity activity, ScrollView scroll,
                                                         Insets original, Insets safe) {
        View content = scroll.getChildAt(0);
        int expectedRange = content.getHeight() - (scroll.getHeight()
                - original.top - safe.top - original.bottom - safe.bottom);
        assertTrue("the fixture must need vertical scrolling", expectedRange > 0);
        scroll.scrollTo(-1, -1);
        assertEquals("top bound", 0, scroll.getScrollY());
        assertEquals("left bound", 0, scroll.getScrollX());
        // A finite out-of-range request avoids integer overflow inside framework clamping.
        scroll.scrollTo(scroll.getWidth(), content.getHeight() + scroll.getHeight());
        assertEquals("bottom bound must include the safe padded viewport", expectedRange, scroll.getScrollY());
        assertEquals("the form must not require horizontal scrolling", 0, scroll.getScrollX());
        assertInsideSafeViewport(scroll, activity.findViewById(R.id.run), original, safe);
        assertInsideSafeViewport(scroll, activity.findViewById(R.id.request_status), original, safe);
        return expectedRange;
    }

    private static void assertInsideSafeViewport(ScrollView scroll, View control,
                                                  Insets original, Insets safe) {
        assertNotNull("expected visible control", control);
        String name = control.getId() == View.NO_ID ? String.valueOf(control.getTag())
                : control.getResources().getResourceEntryName(control.getId());
        assertTrue(name + " must be shown", control.isShown());
        assertTrue(name + " must have positive bounds", control.getWidth() > 0 && control.getHeight() > 0);
        Rect bounds = new Rect(0, 0, control.getWidth(), control.getHeight());
        scroll.offsetDescendantRectToMyCoords(control, bounds);
        bounds.offset(-scroll.getScrollX(), -scroll.getScrollY());
        assertTrue(name + " left: " + bounds, bounds.left >= original.left + safe.left);
        assertTrue(name + " top: " + bounds, bounds.top >= original.top + safe.top);
        assertTrue(name + " right: " + bounds,
                bounds.right <= scroll.getWidth() - original.right - safe.right);
        assertTrue(name + " bottom: " + bounds,
                bounds.bottom <= scroll.getHeight() - original.bottom - safe.bottom);
        Rect visible = new Rect();
        assertTrue(name + " must be reachable in the mounted viewport", control.getLocalVisibleRect(visible));
        assertEquals(name + " must be fully visible", new Rect(0, 0, control.getWidth(), control.getHeight()), visible);
    }

    private static WindowInsetsCompat modernInsets(Insets status, Insets navigation,
                                                    Insets cutout, int imeBottom) {
        // Use real typed platform insets, without inventing physical notch geometry.
        return new WindowInsetsCompat.Builder()
                .setInsets(WindowInsetsCompat.Type.statusBars(), status)
                .setInsetsIgnoringVisibility(WindowInsetsCompat.Type.statusBars(), status)
                .setInsets(WindowInsetsCompat.Type.navigationBars(), navigation)
                .setInsetsIgnoringVisibility(WindowInsetsCompat.Type.navigationBars(), navigation)
                .setInsets(WindowInsetsCompat.Type.displayCutout(), cutout)
                .setInsetsIgnoringVisibility(WindowInsetsCompat.Type.displayCutout(), cutout)
                .setVisible(SAFE_TYPES, true)
                .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, imeBottom))
                .setVisible(WindowInsetsCompat.Type.ime(), imeBottom > 0)
                .build();
    }

    @SuppressWarnings("deprecation")
    private static WindowInsetsCompat legacyInsets(Insets bars) {
        return new WindowInsetsCompat.Builder().setSystemWindowInsets(bars).setStableInsets(bars).build();
    }

    private static void dispatch(ScrollView scroll, WindowInsetsCompat insets) {
        WindowInsets platform = insets.toWindowInsets();
        assertNotNull("fixture must reach actual framework dispatch", platform);
        scroll.dispatchApplyWindowInsets(platform);
    }

    private static Insets padding(View view) {
        return Insets.of(view.getPaddingLeft(), view.getPaddingTop(), view.getPaddingRight(), view.getPaddingBottom());
    }

    private static void assertPadding(View view, Insets original, Insets safe) {
        assertEquals("left padding = original + safe inset", original.left + safe.left, view.getPaddingLeft());
        assertEquals("top padding = original + safe inset", original.top + safe.top, view.getPaddingTop());
        assertEquals("right padding = original + safe inset", original.right + safe.right, view.getPaddingRight());
        assertEquals("bottom padding = original + safe inset", original.bottom + safe.bottom, view.getPaddingBottom());
    }

    private static void measure(View view, int width, int height) {
        view.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
        view.layout(view.getLeft(), view.getTop(), view.getLeft() + width, view.getTop() + height);
    }

    private static void seedInflatedRootPadding(MainActivity activity, Insets original) {
        // Alter only the inflation input, before MainActivity can capture its baseline.
        // This is still the actual activity_main.xml and an ordinary framework ScrollView;
        // no padding is changed by this fixture after inflation, and no listener is supplied.
        activity.getLayoutInflater().setFactory2(new LayoutInflater.Factory2() {
            @Override public View onCreateView(View parent, String name, Context context, AttributeSet attrs) {
                if (!"ScrollView".equals(name)) return null;
                ScrollView view = new ScrollView(context, attrs);
                if (view.getId() == R.id.scroll) {
                    view.setPadding(original.left, original.top, original.right, original.bottom);
                }
                return view;
            }
            @Override public View onCreateView(String name, Context context, AttributeSet attrs) {
                return onCreateView(null, name, context, attrs);
            }
        });
    }
}
