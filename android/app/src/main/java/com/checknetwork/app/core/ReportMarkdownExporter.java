package com.checknetwork.app.core;

import java.util.BitSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/** Deterministic, bounded, allowlist-only human export. */
public final class ReportMarkdownExporter {
    public static final int MAX_EXPORT_CHARS = 128 * 1024;
    private ReportMarkdownExporter() {}

    public static final String LOCAL_OBSERVATION_POINT = "This Android device (android_device), not an API server.";
    public static final String LOCAL_LIMITATIONS = "HTTP measures status and headers only; response bodies and server internals are not tested. "
            + "On-device UDP traceroute uses the device default network, up to 30 TTLs per attempt and one datagram per TTL. "
            + "No reply at a sent TTL means unknown, not packet loss or router failure; unsent TTLs are not observations. "
            + "UDP replies may be filtered and routes may change with ECMP, network changes or late replies; this is not authenticated path evidence. "
            + "Target and whole-call deadlines bound coverage; increase the configured timeout for longer routes or more attempts. "
            + "No automatic analysis, Geo or IP-context enrichment. "
            + "Raw JSON identifies observation_point: android_device. Unavailable capabilities are not destination failures.";

    private static final String HTTP_STATUS_MISMATCH = "HTTP status did not match the expected status";

    public static String localResultOutcome(Report.Result result) {
        if (result.kind() == CheckKind.TRACEROUTE && "traceroute_unavailable".equals(result.errorCode()))
            return "Traceroute capability unavailable; destination not tested";
        if ("checker_capacity_unavailable".equals(result.errorCode()))
            return "Probe unavailable (local checker capacity); destination not tested";
        if ("checker_panic".equals(result.errorCode()))
            return "Probe unavailable (local checker failure); destination not tested";
        if (localTraceIncomplete(result))
            return "Traceroute measurement incomplete; inspect completed attempts and diagnostic observations";
        if (localHttpMismatch(result)) {
            Integer actual = httpCode(result.details().get("status_code"));
            Integer expected = httpCode(result.details().get("expected_status"));
            if (actual != null && expected != null && !actual.equals(expected))
                return "Received HTTP " + actual + "; expected " + expected;
            return HTTP_STATUS_MISMATCH;
        }
        return AnalysisPresentationRegistry.resultOutcome(result);
    }

    private static boolean localHttpMismatch(Report.Result result) {
        return result.status() != Report.Status.HEALTHY && result.kind().supportsExpectedStatus()
                && "unexpected_status".equals(result.errorCode());
    }

    private static Integer httpCode(Object value) {
        if (!(value instanceof Integer || value instanceof Long)) return null;
        long code = ((Number)value).longValue();
        return code >= 100 && code <= 599 ? (int)code : null;
    }

    public static boolean localProbeUnavailable(Report.Result result) {
        return "checker_capacity_unavailable".equals(result.errorCode())
                || "checker_panic".equals(result.errorCode())
                || result.kind() == CheckKind.TRACEROUTE && "traceroute_unavailable".equals(result.errorCode());
    }

    public static String localReportStatus(Report report) {
        boolean unavailable = report.results().stream().anyMatch(ReportMarkdownExporter::localProbeUnavailable);
        boolean checkerUnavailable = report.results().stream().anyMatch(result ->
                "checker_capacity_unavailable".equals(result.errorCode()) || "checker_panic".equals(result.errorCode()));
        if (unavailable && report.results().stream().allMatch(ReportMarkdownExporter::localProbeUnavailable))
            return checkerUnavailable ? "Probe unavailable; destinations not tested"
                    : "Capability unavailable; destinations not tested";
        boolean incomplete = report.results().stream().anyMatch(ReportMarkdownExporter::localTraceIncomplete);
        String status = incomplete && report.results().stream().allMatch(result ->
                localProbeUnavailable(result) || localTraceIncomplete(result))
                ? "Traceroute measurement incomplete; reachability not established by all attempts"
                : localMeasuredStatus(report)
                    + (incomplete ? " (includes traceroute measurement incomplete)" : "");
        return status
                + (checkerUnavailable ? " (includes unavailable probes; those destinations were not tested)"
                    : unavailable ? " (includes unavailable traceroute; that destination was not tested)" : "");
    }

    private static String localMeasuredStatus(Report report) {
        // The wire rollup counts a received but unexpected HTTP response as unreachable.
        if (report.status() != Report.Status.UNREACHABLE || report.results().stream().noneMatch(ReportMarkdownExporter::localHttpMismatch))
            return AnalysisPresentationRegistry.reportStatus(report);
        boolean otherFailure = report.results().stream().anyMatch(result ->
                !localHttpMismatch(result) && !localProbeUnavailable(result) && !localTraceIncomplete(result));
        return otherFailure ? "Unreachable for some checks; others returned an unexpected HTTP status" : HTTP_STATUS_MISMATCH;
    }

    public static boolean localTraceIncomplete(Report.Result result) {
        return result.kind() == CheckKind.TRACEROUTE && (interruption(result.errorCode()) != null
                || count(result.details().get("attempts_execution_failed"), 10) > 0);
    }

    /** Provenance is supplied by the owned run mode, never inferred from report metadata. */
    public static String export(Report report, boolean local) {
        if (!local) return export(report);
        Objects.requireNonNull(report, "report");
        BoundedMarkdown out = new BoundedMarkdown(MAX_EXPORT_CHARS);
        out.add("# Network diagnostic summary\n\n- Observation point: ").add(LOCAL_OBSERVATION_POINT)
                .add("\n- Overall status: ").add(localReportStatus(report))
                .add("\n- Started: ").add(report.startedAt().toString())
                .add("\n- Duration: ").add(String.valueOf(report.durationMs())).add(" ms\n")
                .add("\n## Local scope and limits\n\n").add(LOCAL_LIMITATIONS)
                .add("\n\n## Check outcomes\n\n");
        if (report.results().isEmpty()) out.add("No checks were returned.\n");
        for (int index = 0; index < report.results().size(); index++) {
            Report.Result result = report.results().get(index);
            out.add(String.valueOf(index + 1)).add(". **").add(AnalysisPresentationRegistry.kindLabel(result.kind()))
                    .add("** — ").add(localResultOutcome(result)).add(" (")
                    .add(String.valueOf(result.latencyMs())).add(" ms)\n");
        }
        appendLocalTopology(out, report);
        return out.text();
    }

    /** Only fixed vocabulary and bounded numeric observations cross the human-share boundary. */
    private static void appendLocalTopology(BoundedMarkdown out, Report report) {
        for (int index = 0; index < report.results().size(); index++) {
            Report.Result result = report.results().get(index);
            if (result.kind() != CheckKind.TRACEROUTE) continue;
            Map<String, Object> details = result.details();
            out.add("\n### Traceroute result ").add(String.valueOf(index + 1)).add("\n\n");
            if (details.containsKey("attempts_total")) {
                int reached = count(details.get("attempts_reached"), 10);
                int completed = reached + count(details.get("attempts_unreached"), 10);
                out.add("Completed attempts: ").add(String.valueOf(completed)).add("; reached: ")
                        .add(String.valueOf(reached)).add("; interrupted: ")
                        .add(String.valueOf(count(details.get("attempts_execution_failed"), 10))).add("\n");
            }
            if (details.get("attempts") instanceof List<?> attempts) {
                for (Object raw : attempts) {
                    Map<?, ?> attempt = map(raw);
                    out.add("- Attempt ").add(String.valueOf(count(attempt.get("attempt"), 10))).add(": ");
                    Map<?, ?> topology = map(attempt.get("topology"));
                    String interruption = interruption(attempt.get("error_code"));
                    if (interruption != null) out.add("interrupted (").add(interruption)
                            .add("); measurement incomplete; diagnostic observations only");
                    else out.add(Boolean.TRUE.equals(topology.get("reached"))
                            ? "completed; destination reached" : "completed; destination not reached");
                    if (topology.isEmpty()) out.add(". Hop observations unavailable\n");
                    else {
                        BitSet responsive = new BitSet(256), unknown = new BitSet(256);
                        for (Object rawNode : list(topology.get("nodes"))) {
                            Map<?, ?> node = map(rawNode);
                            int ttl = count(node.get("hop"), 255);
                            if (ttl == 0) continue;
                            if (responsive(node)) responsive.set(ttl);
                            else if ("unknown".equals(node.get("status"))) unknown.set(ttl);
                        }
                        out.add(". Responsive hops: ").add(String.valueOf(responsive.cardinality()))
                                .add("; unknown sent TTLs: ").add(String.valueOf(unknown.cardinality())).add("\n");
                    }
                }
            } else if (report.compactTopology().isPresent()) {
                appendCompactAttempts(out, report.compactTopology().orElseThrow().opaqueData(), index);
                if (count(details.get("attempts_execution_failed"), 10) > 0)
                    out.add("Per-attempt interruption details unavailable in compact projection\n");
            } else out.add("Per-attempt observations unavailable\n");
        }
    }

    private static void appendCompactAttempts(BoundedMarkdown out, Map<String, Object> compact, int resultIndex) {
        Map<Object, Map<?, ?>> nodes = new HashMap<>();
        for (Object raw : list(compact.get("nodes"))) {
            Map<?, ?> node = map(raw);
            nodes.put(node.get("id"), node);
        }
        for (Object raw : list(compact.get("routes"))) {
            Map<?, ?> route = map(raw);
            if (count(route.get("result_index"), 19) != resultIndex) continue;
            int responsive = 0, unknown = 0;
            for (Object id : list(route.get("node_ids"))) {
                Map<?, ?> node = nodes.getOrDefault(id, Map.of());
                if ("unknown".equals(node.get("kind"))) unknown++;
                else if (!"local".equals(node.get("kind")) && responsive(node)) responsive++;
            }
            out.add("- Attempt ").add(String.valueOf(count(route.get("attempt"), 10)))
                    .add(Boolean.TRUE.equals(route.get("reached"))
                            ? ": completed; destination reached" : ": completed; destination not reached")
                    .add(". Displayed responsive hop occurrences: ").add(String.valueOf(responsive))
                    .add("; displayed unknown hop occurrences: ").add(String.valueOf(unknown))
                    .add(" (compact projection; sent TTL counts unavailable)");
            if (!Boolean.TRUE.equals(route.get("complete"))) out.add("; projection incomplete");
            out.add("\n");
        }
    }

    private static boolean responsive(Map<?, ?> node) {
        return "healthy".equals(node.get("status")) || "degraded".equals(node.get("status"));
    }

    private static String interruption(Object code) {
        if ("timeout".equals(code)) return "timeout";
        if ("cancelled".equals(code)) return "cancelled";
        if ("traceroute_failed".equals(code) || "traceroute_execution_incomplete".equals(code)) return "execution failed";
        return null;
    }

    private static int count(Object value, int max) {
        if (!(value instanceof Number number)) return 0;
        long valueAsLong = number.longValue();
        return (int) Math.max(0, Math.min(max, valueAsLong));
    }

    private static Map<?, ?> map(Object value) { return value instanceof Map<?, ?> m ? m : Map.of(); }
    private static List<?> list(Object value) { return value instanceof List<?> l ? l : List.of(); }

    public static String export(Report report) {
        Objects.requireNonNull(report, "report");
        BoundedMarkdown out = new BoundedMarkdown(MAX_EXPORT_CHARS);
        out.add("# Network diagnostic summary\n\n")
                .add("- Observation point: ").add(AnalysisPresentationRegistry.OBSERVATION_POINT).add("\n")
                .add(AnalysisPresentationRegistry.INTERPRETATION_GUIDE).add("\n")
                .add("- Overall status: ").add(AnalysisPresentationRegistry.reportStatus(report)).add("\n")
                .add("- Started: ").add(report.startedAt().toString()).add("\n")
                .add("- Duration: ").add(String.valueOf(report.durationMs())).add(" ms\n")
                .add("- Checks: ").add(String.valueOf(report.summary().total())).add(" total, ");
        out.add(String.valueOf(report.summary().passed())).add(" result statuses with no issue reported, ")
                .add(String.valueOf(report.summary().failed())).add(" result statuses with an issue reported\n");
        out.add("- Verdict: ").add(AnalysisPresentationRegistry.verdict(report)).add("\n\n")
                .add("## Check outcomes\n\n");
        if (report.results().isEmpty()) out.add("No checks were returned.\n");
        for (int index = 0; index < report.results().size(); index++) {
            Report.Result result = report.results().get(index);
            out.add(String.valueOf(index + 1)).add(". **").add(AnalysisPresentationRegistry.kindLabel(result.kind()))
                    .add("** — ").add(AnalysisPresentationRegistry.resultOutcome(result)).add(" (")
                    .add(String.valueOf(result.latencyMs())).add(" ms)\n");
        }
        out.add("\n## Analysis\n\n");
        for (AnalysisPresentationRegistry.Section section : AnalysisPresentationRegistry.sections(report)) {
            out.add("<!-- semantic-key: ").add(section.key()).add(" -->\n")
                    .add("### ").add(section.key()).add("\n\n")
                    .add(section.body()).add("\n\n");
        }
        if (report.analysis().isPresent()) {
            for (Report.EnrichmentCoverage enrichment : report.analysis().orElseThrow().coverage().enrichment()) {
                out.add("<!-- semantic-key: enrichment_coverage -->\n### enrichment_coverage\n\n")
                        .add("- Source category: ").add(enrichment.source().name().toLowerCase(java.util.Locale.ROOT)).add("\n")
                        .add("- Cache hits: ").add(String.valueOf(enrichment.cacheHits())).add("\n")
                        .add("- Upstream fetches: ").add(String.valueOf(enrichment.upstreamFetches())).add("\n")
                        .add("- Maximum age: ").add(String.valueOf(enrichment.maxAgeMs())).add(" ms\n");
                for (Report.EnrichmentFailure failure : enrichment.failures()) {
                    out.add("- ").add(failure.kind().name().toLowerCase(java.util.Locale.ROOT)).add(": ")
                            .add(String.valueOf(failure.count())).add(failure.retryable() ? " (retryable)\n" : " (not retryable)\n");
                }
                out.add("\n");
            }
        }
        report.compactTopology().ifPresent(topology -> out.add("## Compact topology summary\n\n")
                .add("- Nodes: ").add(String.valueOf(topology.nodeCount())).add("\n")
                .add("- Links: ").add(String.valueOf(topology.linkCount())).add("\n")
                .add("- Routes: ").add(String.valueOf(topology.routeCount())).add("\n")
                .add("- Truncated: ").add(topology.truncated() ? "yes\n" : "no\n"));
        return out.text();
    }

    private static final class BoundedMarkdown {
        private final int limit;
        private final StringBuilder value = new StringBuilder();
        private boolean truncated;
        BoundedMarkdown(int limit) { this.limit = limit; }
        BoundedMarkdown add(String text) {
            if (truncated || text == null) return this;
            int remaining = limit - value.length();
            if (text.length() <= remaining) value.append(text);
            else {
                if (remaining > 1) value.append(text, 0, remaining - 1);
                if (remaining > 0) value.append('…');
                truncated = true;
            }
            return this;
        }
        String text() { return value.toString(); }
    }
}
