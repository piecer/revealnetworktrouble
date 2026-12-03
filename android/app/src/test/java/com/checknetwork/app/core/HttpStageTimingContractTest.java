package com.checknetwork.app.core;

import static org.junit.Assert.*;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.Base64;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;

/** Consumes the shared producer corpus without rewriting its report bytes. */
@RunWith(RobolectricTestRunner.class)
public final class HttpStageTimingContractTest {
    @Test public void consumesExactProducerBytesAndRetainsObservedTiming() throws Exception {
        Path fixture = Paths.get(System.getProperty("user.dir"), "..", "..", "testdata",
                "http-stage-timing-contract.json").normalize();
        assertTrue("missing Go-produced fixture at " + fixture, Files.isRegularFile(fixture));
        JSONObject corpus = new JSONObject(Files.readString(fixture, StandardCharsets.UTF_8));
        assertEquals("http-stage-timing-contract-v1", corpus.getString("schema"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertTrue("empty producer corpus", cases.length() > 0);
        Set<String> names = new HashSet<>();
        Set<CheckKind> unexpectedTimedKinds = new HashSet<>();
        int rejected = 0;
        for (int i = 0; i < cases.length(); i++) {
            JSONObject testCase = cases.getJSONObject(i);
            String name = testCase.getString("name");
            assertFalse("empty case name", name.isEmpty());
            assertTrue("duplicate case name: " + name, names.add(name));
            assertTrue(name + ": accepted must be boolean", testCase.get("accepted") instanceof Boolean);
            // This string, not a JSONObject reserialization, is the real parser input.
            String wire = new String(Base64.getDecoder().decode(testCase.getString("wire_base64")),
                    StandardCharsets.UTF_8);
            if (!testCase.getBoolean("accepted")) {
                assertThrows(name, ReportParseException.class, () -> ReportParser.parse(wire));
                rejected++;
                continue;
            }
            Report parsed;
            try {
                parsed = ReportParser.parse(wire);
            } catch (ReportParseException failure) {
                throw new AssertionError(name + ": expected acceptance of exact producer bytes", failure);
            }
            // Inspect only after admission; never feed this parsed object back into ReportParser.
            JSONArray wireResults = new JSONObject(wire).getJSONArray("results");
            assertEquals(name, wireResults.length(), parsed.results().size());
            for (int resultIndex = 0; resultIndex < wireResults.length(); resultIndex++) {
                JSONObject wireResult = wireResults.getJSONObject(resultIndex);
                JSONObject details = wireResult.optJSONObject("details");
                Map<String, Object> parsedDetails = parsed.results().get(resultIndex).details();
                if (details == null || !details.has("stage_timing")) {
                    assertFalse(name + ": unobserved timing must stay absent",
                            parsedDetails.containsKey("stage_timing"));
                    continue;
                }
                JSONObject expected = details.getJSONObject("stage_timing");
                Object retained = parsedDetails.get("stage_timing");
                assertTrue(name + ": timing must be retained", retained instanceof Map);
                Map<?, ?> actual = (Map<?, ?>) retained;
                Set<String> expectedPhases = new HashSet<>();
                Iterator<String> keys = expected.keys();
                while (keys.hasNext()) {
                    String phase = keys.next();
                    expectedPhases.add(phase);
                    assertTrue(name + ": " + phase, actual.get(phase) instanceof Number);
                    assertEquals(name + ": " + phase, expected.getLong(phase),
                            ((Number) actual.get(phase)).longValue());
                }
                assertEquals(name + ": missing phases must not become zero", expectedPhases, actual.keySet());
                assertThrows(name + ": timing must be immutable", UnsupportedOperationException.class, actual::clear);
                if ("unexpected_status".equals(wireResult.optString("error_code"))) {
                    assertEquals(name, Report.Status.UNREACHABLE, parsed.results().get(resultIndex).status());
                    unexpectedTimedKinds.add(parsed.results().get(resultIndex).kind());
                }
            }
        }
        assertTrue("no rejection cases exercised", rejected > 0);
        assertEquals("both completed unexpected-status protocols must be represented",
                Set.of(CheckKind.HTTP, CheckKind.HTTPS), unexpectedTimedKinds);
    }
}
