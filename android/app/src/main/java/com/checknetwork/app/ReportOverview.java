package com.checknetwork.app;

import android.content.Context;
import com.checknetwork.app.core.AnalysisPresentationRegistry;
import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportMarkdownExporter;
import java.util.ArrayList;
import java.util.List;

/** The first screen retains only closed classifications and bounded, typed measurements. */
record ReportOverview(boolean local, List<Check> checks, int statusIssues, int unavailable, int partial,
                      Report.Verdict verdict, List<Report.FindingCode> findings, Report.FindingCode priority,
                      boolean limitedEvidence, boolean limitedEnrichment, boolean greeting) {
    record TraceAttempts(int completed, int reached, int interrupted) {
        static TraceAttempts from(Report.Result result) {
            // The parser validates trace counters as a bounded, consistent set. A bare
            // interruption code is still incomplete, but does not supply any counts.
            var details = result.details();
            if (details.get("attempts_reached") instanceof Number reached &&
                    details.get("attempts_unreached") instanceof Number unreached &&
                    details.get("attempts_execution_failed") instanceof Number interrupted && interrupted.intValue() > 0) {
                return new TraceAttempts(reached.intValue() + unreached.intValue(), reached.intValue(), interrupted.intValue());
            }
            return null;
        }
    }

    record Check(CheckKind kind, int outcome, Integer received, Integer expected, long latency, TraceAttempts attempts) {
        String outcomeText(Context c) {
            if (attempts != null) return c.getString(R.string.overview_trace_attempts, attempts.completed(), attempts.reached(), attempts.interrupted());
            return received == null ? c.getString(outcome) : c.getString(R.string.overview_http_codes, received, expected);
        }
        boolean incomplete() { return outcome == R.string.overview_check_partial; }
        boolean untested() { return outcome == R.string.overview_check_unavailable || outcome == R.string.overview_trace_unavailable; }
        boolean ok() { return outcome == R.string.overview_check_pass || outcome == R.string.overview_check_greeting; }
    }

    static ReportOverview from(Report report, boolean local) {
        List<Check> checks = new ArrayList<>();
        int unavailable = 0, partial = 0;
        for (Report.Result result : report.results()) {
            Check check = check(result, local);
            checks.add(check);
            if (check.untested()) unavailable++;
            if (check.incomplete()) partial++;
        }
        Report.Analysis analysis = local ? null : report.analysis().orElse(null);
        List<Report.FindingCode> findings = new ArrayList<>();
        Report.Finding priority = null;
        if (analysis != null) for (Report.Finding finding : analysis.findings()) {
            findings.add(finding.code());
            // Highest severity first; preserve producer order for ties.
            if (priority == null || rank(finding.severity()) > rank(priority.severity())) priority = finding;
        }
        Report.Coverage coverage = analysis == null ? null : analysis.coverage();
        return new ReportOverview(local, List.copyOf(checks), report.summary().failed(), unavailable, partial,
                analysis == null ? null : analysis.verdict(), List.copyOf(findings), priority == null ? null : priority.code(),
                coverage != null && (!coverage.missing().isEmpty() || !coverage.limitations().isEmpty() || !coverage.providerFailures().isEmpty()),
                coverage != null && coverage.enrichment().stream().anyMatch(e -> !e.failures().isEmpty()),
                AnalysisPresentationRegistry.hasHealthyGreeting(report));
    }

    private static int rank(Report.Severity severity) {
        return switch (severity) { case CRITICAL -> 3; case WARNING -> 2; case INFO -> 1; };
    }

    private static Check check(Report.Result r, boolean local) {
        int outcome;
        Integer received = null, expected = null;
        if (local && ReportMarkdownExporter.localProbeUnavailable(r)) {
            outcome = "traceroute_unavailable".equals(r.errorCode()) ? R.string.overview_trace_unavailable : R.string.overview_check_unavailable;
        } else if (ReportMarkdownExporter.localTraceIncomplete(r)) outcome = R.string.overview_check_partial;
        else if (AnalysisPresentationRegistry.isHealthyGreeting(r)) outcome = R.string.overview_check_greeting;
        else if (r.status() != Report.Status.HEALTHY && r.kind().supportsExpectedStatus() && "unexpected_status".equals(r.errorCode())) {
            outcome = R.string.overview_check_http;
            Integer actual = httpCode(r.details().get("status_code")), wanted = httpCode(r.details().get("expected_status"));
            if (actual != null && wanted != null && !actual.equals(wanted)) { received = actual; expected = wanted; }
        } else if (r.status() != Report.Status.HEALTHY && "timeout".equals(r.errorCode())) outcome = R.string.overview_check_timeout;
        else outcome = switch (r.status()) {
            case HEALTHY -> R.string.overview_check_pass;
            case DEGRADED -> R.string.overview_check_degraded;
            case UNREACHABLE -> R.string.overview_check_failed;
        };
        return new Check(r.kind(), outcome, received, expected, r.latencyMs(),
                outcome == R.string.overview_check_partial ? TraceAttempts.from(r) : null);
    }

    private static Integer httpCode(Object value) {
        if (!(value instanceof Integer || value instanceof Long)) return null;
        long code = ((Number)value).longValue();
        return code >= 100 && code <= 599 ? (int)code : null;
    }

    List<String> checkRows(Context c) {
        List<String> rows = new ArrayList<>();
        for (Check check : checks) rows.add(c.getString(R.string.overview_check_row, rows.size()+1,
                AnalysisPresentationRegistry.kindLabel(check.kind()), check.outcomeText(c), check.latency()));
        return List.copyOf(rows);
    }

    private int firstCheck() {
        // Do not let a successful or unperformed check bury an observed issue.
        for (int i=0; i<checks.size(); i++) {
            Check item = checks.get(i);
            if (!item.ok() && !item.untested() && !item.incomplete()) return i;
        }
        for (int i=0; i<checks.size(); i++) if (!checks.get(i).ok()) return i;
        return 0;
    }

    int headline() {
        if (!local && verdict != null) return switch (verdict) {
            case ATTENTION -> R.string.overview_attention;
            case INCONCLUSIVE -> R.string.overview_inconclusive;
            case HEALTHY -> R.string.overview_no_finding;
        };
        if (checks.isEmpty()) return R.string.overview_empty;
        if (!local) return R.string.overview_no_analysis;
        if (unavailable == checks.size()) return R.string.overview_untested;
        if (checks.stream().anyMatch(c -> !c.ok() && !c.incomplete() && !c.untested())) return R.string.overview_local_issue;
        if (unavailable + partial > 0) return R.string.overview_partial;
        return R.string.overview_pass;
    }

    String counts(Context c) {
        if (!local && verdict != null) return c.getString(R.string.overview_analysis_counts, checks.size(), statusIssues, findings.size());
        if (local && (unavailable + partial > 0)) return c.getString(R.string.overview_partial_counts, checks.size(), statusIssues, unavailable, partial);
        return c.getString(R.string.overview_counts, checks.size(), statusIssues);
    }

    String observation(Context c) {
        if (priority != null) return c.getString(ReportFindingCopy.observation(priority));
        if (checks.isEmpty()) return null;
        int index = firstCheck(); Check item = checks.get(index);
        return c.getString(R.string.overview_observation, index+1, AnalysisPresentationRegistry.kindLabel(item.kind()), item.outcomeText(c));
    }

    int nextCheck() {
        if (priority != null) return ReportFindingCopy.nextCheck(priority);
        if (checks.isEmpty()) return R.string.overview_next_empty;
        Check item = checks.get(firstCheck());
        if (item.untested()) return R.string.overview_next_untested;
        if (item.incomplete()) return R.string.overview_next_trace;
        if (item.outcome() == R.string.overview_check_http) return R.string.overview_next_http;
        if (!item.ok()) return R.string.overview_next_issue;
        if (greeting) return R.string.overview_next_greeting;
        return R.string.overview_next_ok;
    }
}
