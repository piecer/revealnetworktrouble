package com.checknetwork.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.res.Configuration;

import com.checknetwork.app.core.AnalysisPresentationRegistry;
import com.checknetwork.app.core.Report;

import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import java.util.Locale;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ReportFindingCopyTest {
    @Test public void everyFindingHasItsOwnObservationAndNextCheckInBothLanguages() {
        Context english = localized(Locale.ENGLISH);
        Context korean = localized(Locale.KOREAN);
        for (Report.FindingCode code : Report.FindingCode.values()) {
            assertCopy(english, korean, ReportFindingCopy.observation(code),
                    AnalysisPresentationRegistry.presentationKey(code));
            assertCopy(english, korean, ReportFindingCopy.nextCheck(code),
                    AnalysisPresentationRegistry.actionKey(code));
        }
    }

    private static Context localized(Locale locale) {
        Context app = RuntimeEnvironment.getApplication();
        Configuration configuration = new Configuration(app.getResources().getConfiguration());
        configuration.setLocale(locale);
        return app.createConfigurationContext(configuration);
    }

    private static void assertCopy(Context english, Context korean, int id, String semanticKey) {
        String key = "report_" + semanticKey.replace('.', '_');
        assertEquals(key, english.getResources().getResourceEntryName(id));
        String en = english.getString(id);
        String ko = korean.getString(id);
        assertNotEquals("Missing Korean translation: " + key, en, ko);
        assertTrue(key, ko.codePoints().anyMatch(c -> Character.UnicodeScript.of(c) == Character.UnicodeScript.HANGUL));
        for (String text : new String[]{en, ko}) {
            assertFalse(key, text.isBlank());
            assertTrue("Keep overview copy short: " + key, text.codePointCount(0, text.length()) <= 96);
            assertFalse(key, text.contains("\n"));
            assertFalse("No producer-text slots: " + key, text.contains("%"));
        }
    }
}
