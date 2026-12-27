package diagnostic

import (
	"context"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Repeat sampling is additive: an omitted or zero samples value preserves the
// legacy single-observation behavior, so existing wire fixtures are untouched.
// The bound is its own constant because MaxTraceAttempts governs the traceroute
// execution path, not a general sampling budget.

func TestValidateSamplesBounds(t *testing.T) {
	cases := []struct {
		name    string
		target  Target
		wantErr string
	}{
		{"omitted keeps legacy single observation", Target{Kind: KindTCP, Address: "example.test:443"}, ""},
		{"explicit zero is legacy behavior", Target{Kind: KindTCP, Address: "example.test:443", Samples: 0}, ""},
		{"explicit one is allowed", Target{Kind: KindTCP, Address: "example.test:443", Samples: 1}, ""},
		{"explicit bound is allowed", Target{Kind: KindTCP, Address: "example.test:443", Samples: 10}, ""},
		{"above bound is rejected", Target{Kind: KindTCP, Address: "example.test:443", Samples: 11}, "samples must be between 1 and 10"},
		{"negative is rejected", Target{Kind: KindTCP, Address: "example.test:443", Samples: -1}, "samples must be between 1 and 10"},
		{"traceroute keeps attempts as its sampling field", Target{Kind: KindTraceroute, Address: "example.test", Samples: 2}, "samples is only supported for non-traceroute kinds"},
	}

	runner := NewRunner(
		fakeChecker{kind: KindTCP, status: StatusHealthy},
		fakeChecker{kind: KindTraceroute, status: StatusHealthy},
	)
	for _, tc := range cases {
		err := runner.Validate(Request{Targets: []Target{tc.target}})
		if tc.wantErr == "" {
			if err != nil {
				t.Fatalf("%s: unexpected error: %v", tc.name, err)
			}
			continue
		}
		if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
			t.Fatalf("%s: error=%v, want containing %q", tc.name, err, tc.wantErr)
		}
	}
}

func TestSampleStatsUsesNearestRankPercentiles(t *testing.T) {
	observations := []sampleObservation{
		{Success: true, LatencyMS: 100},
		{Success: true, LatencyMS: 120},
		{Success: false, LatencyMS: 500},
		{Success: true, LatencyMS: 105},
		{Success: true, LatencyMS: 110},
		{Success: true, LatencyMS: 115},
	}

	stats := computeSampleStats(observations)
	if stats.Count != 6 || stats.Successes != 5 || stats.Failures != 1 {
		t.Fatalf("outcome counts do not match: %+v", stats)
	}
	if stats.SuccessRate != 83 {
		t.Fatalf("success rate must round to nearest integer percent: %+v", stats)
	}
	if stats.P50MS != 110 || stats.P95MS != 120 || stats.JitterMS != 10 {
		t.Fatalf("nearest-rank distribution must exclude failed samples: %+v", stats)
	}
}

func TestSampleStatsSingleSampleHasZeroJitter(t *testing.T) {
	stats := computeSampleStats([]sampleObservation{{Success: true, LatencyMS: 42}})
	if stats.P50MS != 42 || stats.P95MS != 42 || stats.JitterMS != 0 {
		t.Fatalf("single sample distribution must collapse to the observation: %+v", stats)
	}
	if stats.SuccessRate != 100 {
		t.Fatalf("single success must report 100: %+v", stats)
	}
}

// A distribution cannot be computed from zero successes; reporting zero would
// read as "fast" rather than "no successful observation".
func TestSampleStatsDistributionUnavailableWithoutSuccesses(t *testing.T) {
	stats := computeSampleStats([]sampleObservation{
		{Success: false, LatencyMS: 30},
		{Success: false, LatencyMS: 40},
	})
	if stats.LatencyDistributionAvailable {
		t.Fatalf("distribution must be unavailable without successes: %+v", stats)
	}
	if stats.SuccessRate != 0 || stats.Count != 2 || stats.Successes != 0 || stats.Failures != 2 {
		t.Fatalf("outcome counts must still be reported: %+v", stats)
	}
}

// The representative result is the last observation (current state); the
// aggregate block tells the distribution story separately.
func TestSamplingExecutesRequestedObservationsAndAggregates(t *testing.T) {
	scripted := []Result{
		{Kind: KindTCP, Status: StatusHealthy, LatencyMS: 100},
		{Kind: KindTCP, Status: StatusUnreachable, LatencyMS: 200, ErrorCode: "connection_failed", Message: "connection failed"},
		{Kind: KindTCP, Status: StatusHealthy, LatencyMS: 110},
	}
	calls := 0
	fake := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
		result := scripted[calls]
		calls++
		return result
	}}
	runner := NewRunner(fake)

	report, err := runner.Run(context.Background(), Request{Targets: []Target{{Kind: KindTCP, Address: "example.test:443", Samples: 3}}})
	if err != nil {
		t.Fatalf("run failed: %v", err)
	}
	if calls != 3 {
		t.Fatalf("checker must run once per sample, got %d calls", calls)
	}
	result := report.Results[0]
	block, ok := result.Details[ResultDetailSampleStats].(map[string]any)
	if !ok {
		t.Fatalf("sampled result must carry the aggregate as a wire detail block, got %+v", result.Details)
	}
	if block["count"] != 3.0 || block["successes"] != 2.0 || block["failures"] != 1.0 || block["success_rate"] != 67.0 {
		t.Fatalf("aggregate mismatch: %+v", block)
	}
	if block["p50_ms"] != 100.0 || block["p95_ms"] != 110.0 || block["jitter_ms"] != 10.0 {
		t.Fatalf("nearest-rank distribution over successes [100,110] must be p50=100 p95=110 jitter=10: %+v", block)
	}
	if result.LatencyMS != 110 || result.ErrorCode != "" {
		t.Fatalf("representative must be the last observation: %+v", result)
	}
}

// Single observation stays byte-identical to the legacy path: no aggregate is
// attached when sampling was not requested.
func TestSamplingWithoutSamplesKeepsLegacySingleResult(t *testing.T) {
	fake := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
		return Result{Kind: KindTCP, Status: StatusHealthy, LatencyMS: 100}
	}}
	runner := NewRunner(fake)

	report, err := runner.Run(context.Background(), Request{Targets: []Target{{Kind: KindTCP, Address: "example.test:443"}}})
	if err != nil {
		t.Fatalf("run failed: %v", err)
	}
	if _, exists := report.Results[0].Details[ResultDetailSampleStats]; exists {
		t.Fatalf("legacy single observation must not carry aggregate stats")
	}
}

func TestSamplingPreservesTLSAndGreetingAnalysis(t *testing.T) {
	for _, tc := range []struct {
		name    string
		result  Result
		finding FindingCode
	}{
		{"expired", Result{Kind: KindHTTPS, Status: StatusUnreachable, ErrorCode: ResultErrorTLSCertificateExpired, Details: map[string]any{
			ResultDetailCertificateBefore: analysisTestNow.Add(-time.Hour).Format(time.RFC3339),
			ResultDetailCertificateAfter:  analysisTestNow.Format(time.RFC3339),
		}}, FindingTLSCertificateExpired},
		{"handshake", Result{Kind: KindSMTPS, Status: StatusUnreachable, ErrorCode: ResultErrorTLSHandshakeFailed}, FindingTLSHandshakeFailed},
		{"ssh_unverified", Result{Kind: KindSSH, Status: StatusDegraded, ErrorCode: ResultErrorServiceGreetingUnverified}, FindingServiceGreetingUnverified},
		{"mail_unverified", Result{Kind: KindSMTP, Status: StatusDegraded, ErrorCode: ResultErrorServiceGreetingUnverified}, FindingServiceGreetingUnverified},
		{"ssh_verified", Result{Kind: KindSSH, Status: StatusHealthy, Details: map[string]any{ResultDetailVerificationScope: VerificationScopeServerGreeting}}, ""},
		{"mail_verified", Result{Kind: KindIMAPS, Status: StatusHealthy, Details: map[string]any{
			ResultDetailVerificationScope: VerificationScopeServerGreeting, ResultDetailTLSVersion: "TLS 1.3",
			ResultDetailCipherSuite: "TLS_AES_128_GCM_SHA256", ResultDetailCertificateSubject: "mail.example",
			ResultDetailCertificateExpires: analysisTestNow.Add(time.Hour).Format(time.RFC3339),
		}}, FindingTLSCertificateExpiring},
	} {
		t.Run(tc.name, func(t *testing.T) {
			checker := checkerFunc{kind: tc.result.Kind, fn: func(_ context.Context, target Target) Result {
				result := tc.result
				result.Address = target.Address
				result.Details = maps.Clone(result.Details)
				return result
			}}
			runner := NewRunnerWithClock(func() time.Time { return analysisTestNow }, checker)
			run := func(samples int) Report {
				t.Helper()
				report, err := runner.Run(context.Background(), Request{Targets: []Target{{Kind: tc.result.Kind, Address: "service.example", Samples: samples}}})
				if err != nil {
					t.Fatal(err)
				}
				return report
			}
			single, repeated := run(1), run(3)
			want, got := *single.Analysis, *repeated.Analysis
			if contractV2CoverageIssue(want, CoverageMalformedDetails) != nil ||
				(tc.finding != "" && !contractV2FindingPresent(want, tc.finding)) || (tc.finding == "" && len(want.Findings) != 0) {
				t.Fatalf("unexpected single result: %+v", want)
			}
			const path = "results[0].details.sample_stats"
			if contractV2CoverageHas(want, path) || !contractV2CoverageHas(got, path) {
				t.Fatalf("wrong sampling coverage: single=%+v repeated=%+v", want.Coverage, got.Coverage)
			}
			got.Coverage.Available = slices.DeleteFunc(slices.Clone(got.Coverage.Available), func(s string) bool { return s == path })
			if !reflect.DeepEqual(got, want) {
				t.Errorf("sampling changed analysis: got findings=%v limitations=%+v, want findings=%v limitations=%+v", got.Findings, got.Coverage.Limitations, want.Findings, want.Coverage.Limitations)
			}

			result := repeated.Results[0]
			result.Details["unexpected"] = true
			if invalid := Analyze([]Result{result}, analysisTestNow); len(invalid.Findings) != 0 || contractV2CoverageIssue(invalid, CoverageMalformedDetails) == nil {
				t.Errorf("accepted extra core detail: %+v", invalid)
			}
			delete(result.Details, "unexpected")
			extra := maps.Clone(result.Details[ResultDetailSampleStats].(map[string]any))
			extra["unexpected"] = true
			for _, bad := range []any{nil, extra, SampleStats{Count: 3, Failures: 1}.DetailValue()} {
				result.Details[ResultDetailSampleStats] = bad
				invalid := Analyze([]Result{result}, analysisTestNow)
				issue := contractV2LimitationForSignal(invalid, ResultDetailSampleStats)
				if issue == nil || issue.Code != CoverageMalformedDetails || contractV2CoverageHas(invalid, path) || len(invalid.Findings) != 0 {
					t.Errorf("accepted malformed stats %v: %+v", bad, invalid)
				}
			}
		})
	}
}

// A callback returning healthy after its child deadline must not become a
// successful observation just because the larger target window is still live.
func TestSamplingDeadlineRejectsLateHealthyObservation(t *testing.T) {
	for _, lateCall := range []int{2, 3} {
		t.Run(fmt.Sprintf("late_call_%d", lateCall), func(t *testing.T) {
			calls := 0
			checker := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
				calls++
				if calls == lateCall {
					<-ctx.Done()
				}
				return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy, StartedAt: time.Now().UTC()}
			}}
			report, err := NewRunnerWithSupervisor(mustSupervisor(t, 1), checker).Run(context.Background(), Request{
				TimeoutMS: 100, Targets: []Target{{Kind: KindTCP, Address: "sampling.example:443", Samples: 3}},
			})
			if err != nil {
				t.Fatal(err)
			}
			result := report.Results[0]
			stats, ok := typedSampleStatsBlock(result.Details)
			if calls != 3 || !ok || stats.Count != 3 || stats.Successes != 2 || stats.Failures != 1 {
				t.Fatalf("late healthy observation counted as success: calls=%d result=%+v stats=%+v", calls, result, stats)
			}
			if lateCall == 3 && (result.Status != StatusUnreachable || result.ErrorCode != "timeout") {
				t.Fatalf("last late result became healthy: %+v", result)
			}
			if lateCall == 2 && (result.Status != StatusHealthy || result.ErrorCode != "") {
				t.Fatalf("on-time final result was lost: %+v", result)
			}
		})
	}
}

// Panic recovery must inspect the active child's deadline, not only the larger
// target envelope. Cleanup cancellation must not turn an on-time panic into a
// cancellation, and a mid-loop panic must never publish partial sample stats.
func TestSamplingPanicHonorsActiveChildDeadline(t *testing.T) {
	for _, panicCall := range []int32{1, 2} {
		for _, afterDeadline := range []bool{false, true} {
			phase := "before_deadline"
			wantCode := "checker_panic"
			wantFinding := FindingCheckerPanic
			if afterDeadline {
				phase = "after_deadline"
				wantCode = "timeout"
				wantFinding = FindingExecutionTimeout
			}
			t.Run(fmt.Sprintf("%s_call_%d", phase, panicCall), func(t *testing.T) {
				supervisor := mustSupervisor(t, 1)
				ready := make(chan context.Context, 1)
				release := make(chan struct{})
				var releaseOnce sync.Once
				unblock := func() { releaseOnce.Do(func() { close(release) }) }
				t.Cleanup(func() { unblock(); awaitSamplingRetirement(t, supervisor) })
				var calls atomic.Int32
				checker := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
					if calls.Add(1) == panicCall {
						if afterDeadline {
							<-ctx.Done()
						}
						ready <- ctx
						<-release
						panic("sample panic canary")
					}
					return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy, LatencyMS: 17}
				}}
				type runOutcome struct {
					report Report
					err    error
				}
				done := make(chan runOutcome, 1)
				go func() {
					report, err := NewRunnerWithSupervisor(supervisor, checker).Run(context.Background(), Request{
						TimeoutMS: 100, Targets: []Target{{Kind: KindTCP, Address: "panic.example:443", Samples: 3}},
					})
					done <- runOutcome{report: report, err: err}
				}()
				var child context.Context
				select {
				case child = <-ready:
				case <-time.After(time.Second):
					t.Fatal("panic sample did not reach its return barrier")
				}
				if afterDeadline {
					if child.Err() != context.DeadlineExceeded {
						t.Fatalf("panic barrier must follow child expiry: %v", child.Err())
					}
				} else if child.Err() != nil || deadlineReached(child, time.Now()) {
					t.Fatalf("pre-deadline control lost its live child: %v", child.Err())
				}
				if snapshot := supervisor.Snapshot(); snapshot.Active != 1 || snapshot.Stuck != 0 {
					t.Fatalf("child expiry retired or abandoned a still-running checker: %+v", snapshot)
				}
				select {
				case outcome := <-done:
					t.Fatalf("run completed before the checker physically unwound: %+v", outcome)
				default:
				}
				unblock()
				var outcome runOutcome
				select {
				case outcome = <-done:
				case <-time.After(2 * time.Second):
					t.Fatal("panic recovery did not complete the report")
				}
				if outcome.err != nil {
					t.Fatal(outcome.err)
				}
				awaitSamplingRetirement(t, supervisor)
				if calls.Load() != panicCall {
					t.Errorf("checker invoked after panic: calls=%d, want %d", calls.Load(), panicCall)
				}
				if len(outcome.report.Results) != 1 {
					t.Fatalf("unexpected result count: %+v", outcome.report)
				}
				result := outcome.report.Results[0]
				if result.ErrorCode != wantCode || result.Status != StatusUnreachable {
					t.Errorf("panic deadline precedence: result=%+v, want error_code=%q", result, wantCode)
				}
				if len(result.Details) != 0 {
					t.Errorf("panic published partial sample observations: %+v", result.Details)
				}
				if strings.Contains(result.Message, "canary") || (!afterDeadline && result.Address != "") {
					t.Errorf("panic leaked checker data: %+v", result)
				}
				analysis := outcome.report.Analysis
				if analysis == nil || len(analysis.Findings) != 1 || analysis.Findings[0].Code != wantFinding {
					t.Errorf("panic deadline analysis=%+v, want finding %q", analysis, wantFinding)
				}
				if snapshot := supervisor.Snapshot(); snapshot.Active != 0 || snapshot.Stuck != 0 {
					t.Errorf("physical panic return did not retire the lease: %+v", snapshot)
				}
				if child.Err() == nil {
					t.Error("sample context was not cleaned up after physical return")
				}
			})
		}
	}
}

// Leave cutoff callbacks unregistered so recovery itself must arbitrate the
// already-observable outer termination, rather than losing to an earlier claim.
func TestSamplingPanicPreservesOuterTerminationPriority(t *testing.T) {
	for _, source := range []string{"parent", "report", "supervisor"} {
		t.Run(source, func(t *testing.T) {
			supervisor := mustSupervisor(t, 1)
			parentCtx, cancelParent := context.WithCancel(context.Background())
			runCtx := parentCtx
			cancelRun := func() {}
			wantCode := "cancelled"
			if source == "report" {
				runCtx, cancelRun = context.WithTimeout(parentCtx, 30*time.Millisecond)
				wantCode = "timeout"
			}
			t.Cleanup(func() {
				cancelRun()
				cancelParent()
				awaitSamplingRetirement(t, supervisor)
			})
			var calls atomic.Int32
			checker := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
				if calls.Add(1) == 1 {
					return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy}
				}
				<-ctx.Done()
				// Parent/shutdown must outrank the already-expired child.
				switch source {
				case "parent":
					cancelParent()
				case "supervisor":
					wait, stop := context.WithCancel(context.Background())
					stop()
					supervisor.ShutdownSnapshot(wait)
				}
				panic("sample panic canary")
			}}
			outcomes := make(chan indexedOutcome, 1)
			lease := supervisor.acquire()
			terminal := &targetTerminal{
				target: Target{Kind: KindTCP, Address: "priority.example:443", Samples: 3}, started: time.Now(),
				parentCtx: parentCtx, runCtx: runCtx, supervisor: supervisor, lease: lease, outcomes: outcomes,
			}
			go NewRunnerWithSupervisor(supervisor, checker).runChecker(runCtx, 100*time.Millisecond, terminal.target, lease, terminal)
			var got Result
			select {
			case outcome := <-outcomes:
				got = outcome.result
			case <-time.After(2 * time.Second):
				t.Fatal("panic recovery did not publish the outer termination")
			}
			awaitSamplingRetirement(t, supervisor)
			if got.ErrorCode != wantCode || got.Status != StatusUnreachable || got.Address != terminal.target.Address || len(got.Details) != 0 {
				t.Fatalf("%s termination lost priority over sampled panic: %+v", source, got)
			}
			if calls.Load() != 2 {
				t.Errorf("checker invoked after panic: calls=%d", calls.Load())
			}
			if snapshot := supervisor.Snapshot(); snapshot.Active != 0 || snapshot.Stuck != 0 {
				t.Errorf("physical return did not retire the lease: %+v", snapshot)
			}
		})
	}
}

func awaitSamplingRetirement(t *testing.T, supervisor *CheckerSupervisor) {
	t.Helper()
	supervisor.mu.Lock()
	drained := supervisor.drained
	supervisor.mu.Unlock()
	select {
	case <-drained:
	case <-time.After(time.Second):
		t.Fatalf("checker failed to physically retire: %+v", supervisor.Snapshot())
	}
}

func TestSamplingTargetCutoffCountsSingleActualCall(t *testing.T) {
	calls := 0
	checker := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
		calls++
		if calls == 1 {
			deadline, _ := ctx.Deadline()
			<-time.After(time.Until(deadline.Add(200 * time.Millisecond)))
		}
		return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy}
	}}
	report, err := NewRunnerWithSupervisor(mustSupervisor(t, 1), checker).Run(context.Background(), Request{
		TimeoutMS: 100, Targets: []Target{{Kind: KindTCP, Address: "slow.example:443", Samples: 3}},
	})
	if err != nil {
		t.Fatal(err)
	}
	result := report.Results[0]
	stats, ok := typedSampleStatsBlock(result.Details)
	if calls != 1 || !ok || stats.Count != 1 || stats.Successes != 0 || stats.Failures != 1 || stats.LatencyDistributionAvailable {
		t.Fatalf("partial sampling must count only the returned invocation: calls=%d result=%+v stats=%+v", calls, result, stats)
	}
	if result.ErrorCode != "timeout" || result.Status != StatusUnreachable {
		t.Fatalf("late callback became healthy: %+v", result)
	}
}

func TestSamplingCancellationStopsFurtherCalls(t *testing.T) {
	for _, source := range []string{"parent", "supervisor"} {
		t.Run(source, func(t *testing.T) {
			supervisor := mustSupervisor(t, 1)
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			var calls atomic.Int32
			checker := checkerFunc{kind: KindTCP, fn: func(_ context.Context, target Target) Result {
				if calls.Add(1) == 2 {
					if source == "parent" {
						cancel()
					} else {
						wait, stop := context.WithCancel(context.Background())
						stop()
						supervisor.ShutdownSnapshot(wait)
					}
				}
				return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy}
			}}
			report, err := NewRunnerWithSupervisor(supervisor, checker).Run(ctx, Request{
				TimeoutMS: 100, Targets: []Target{{Kind: KindTCP, Address: "cancel.example:443", Samples: 3}},
			})
			if err != nil {
				t.Fatal(err)
			}
			awaitSamplingRetirement(t, supervisor)
			if calls.Load() != 2 {
				t.Errorf("called checker after %s cancellation: calls=%d", source, calls.Load())
			}
			if got := report.Results[0]; got.ErrorCode != "cancelled" || got.Status != StatusUnreachable || len(got.Details) != 0 {
				t.Fatalf("generic cancellation must win without sample details: %+v", got)
			}
		})
	}
}

func TestSamplingReportDeadlineStopsFurtherCalls(t *testing.T) {
	supervisor := mustSupervisor(t, 1)
	runCtx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	var calls atomic.Int32
	checker := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
		if calls.Add(1) == 2 {
			<-ctx.Done()
		}
		return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy}
	}}
	outcomes := make(chan indexedOutcome, 1)
	lease := supervisor.acquire()
	terminal := &targetTerminal{
		target: Target{Kind: KindTCP, Address: "report.example:443", Samples: 3}, started: time.Now(),
		parentCtx: context.Background(), runCtx: runCtx, supervisor: supervisor, lease: lease, outcomes: outcomes,
	}
	terminal.stopRun = context.AfterFunc(runCtx, terminal.cutoff)
	go NewRunnerWithSupervisor(supervisor, checker).runChecker(runCtx, time.Second, terminal.target, lease, terminal)
	got := (<-outcomes).result
	awaitSamplingRetirement(t, supervisor)
	if calls.Load() != 2 {
		t.Errorf("called checker after report deadline: calls=%d", calls.Load())
	}
	if got.ErrorCode != "timeout" || got.Status != StatusUnreachable || len(got.Details) != 0 {
		t.Fatalf("report timeout must replace the partial samples: %+v", got)
	}
}

func TestSamplingTargetCutoffCountsOnlyActualCallsAndRetainsLease(t *testing.T) {
	supervisor := mustSupervisor(t, 1)
	blocked := make(chan time.Time, 1)
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(func() { unblock(); awaitSamplingRetirement(t, supervisor) })
	var calls atomic.Int32
	checker := checkerFunc{kind: KindTCP, fn: func(ctx context.Context, target Target) Result {
		if calls.Add(1) == 2 {
			deadline, _ := ctx.Deadline()
			blocked <- deadline
			<-release // Intentionally ignore the child and target cancellation.
		}
		return Result{Kind: target.Kind, Address: target.Address, Status: StatusHealthy}
	}}
	runner := NewRunnerWithSupervisor(supervisor, checker)
	req := Request{TimeoutMS: 100, Targets: []Target{{Kind: KindTCP, Address: "blocked.example:443", Samples: 3}}}
	done := make(chan Report, 1)
	go func() { report, _ := runner.Run(context.Background(), req); done <- report }()
	childDeadline := <-blocked
	// This upper bound on the target deadline works for both the former shared
	// context and the child context. The report's original grace remains open.
	<-time.After(time.Until(childDeadline.Add(200 * time.Millisecond)))
	if snapshot := supervisor.Snapshot(); snapshot.Active != 1 {
		t.Fatalf("lease was freed before the blocked callback returned: %+v", snapshot)
	}
	saturated, err := runner.Run(context.Background(), req)
	if err != nil || saturated.Results[0].ErrorCode != "checker_capacity_unavailable" || calls.Load() != 2 {
		t.Fatalf("blocked callback lost capacity ownership: report=%+v err=%v calls=%d", saturated, err, calls.Load())
	}
	unblock()
	report := <-done
	awaitSamplingRetirement(t, supervisor)
	result := report.Results[0]
	stats, ok := typedSampleStatsBlock(result.Details)
	if calls.Load() != 2 || !ok || stats.Count != 2 || stats.Successes != 1 || stats.Failures != 1 {
		t.Fatalf("unstarted sample fabricated or completed observations lost: calls=%d result=%+v stats=%+v", calls.Load(), result, stats)
	}
	if result.Status != StatusUnreachable || result.ErrorCode != "timeout" {
		t.Fatalf("late healthy callback escaped deadline arbitration: %+v", result)
	}
	if snapshot := supervisor.Snapshot(); snapshot.Active != 0 || snapshot.Stuck != 0 {
		t.Fatalf("physical return did not retire the lease: %+v", snapshot)
	}
}

func TestSamplingReportCutoffKeepsIgnoredCancellationLease(t *testing.T) {
	supervisor := mustSupervisor(t, 1)
	started := make(chan struct{})
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	t.Cleanup(func() { unblock(); awaitSamplingRetirement(t, supervisor) })
	var calls atomic.Int32
	checker := checkerFunc{kind: KindTCP, fn: func(_ context.Context, target Target) Result {
		if calls.Add(1) == 1 {
			close(started)
			<-release
		}
		return Result{Kind: target.Kind, Address: "late.example:443", Status: StatusHealthy}
	}}
	runner := NewRunnerWithSupervisor(supervisor, checker)
	req := Request{TimeoutMS: 100, Targets: []Target{{Kind: KindTCP, Address: "blocked.example:443", Samples: 3}}}
	report, err := runner.Run(context.Background(), req)
	if err != nil {
		t.Fatal(err)
	}
	<-started
	if got := report.Results[0]; got.ErrorCode != "timeout" || got.Status != StatusUnreachable || len(got.Details) != 0 {
		t.Fatalf("report cutoff did not publish a closed timeout: %+v", got)
	}
	if snapshot := supervisor.Snapshot(); snapshot.Active != 1 || snapshot.Stuck != 1 {
		t.Fatalf("logical timeout retired a physical worker: %+v", snapshot)
	}
	saturated, err := runner.Run(context.Background(), req)
	if err != nil || saturated.Results[0].ErrorCode != "checker_capacity_unavailable" || calls.Load() != 1 {
		t.Fatalf("capacity reused before return: %+v err=%v calls=%d", saturated, err, calls.Load())
	}
	unblock()
	awaitSamplingRetirement(t, supervisor)
	if calls.Load() != 1 {
		t.Fatalf("late return started phantom samples: calls=%d", calls.Load())
	}
	if got := report.Results[0]; got.ErrorCode != "timeout" || got.Address != req.Targets[0].Address || len(got.Details) != 0 {
		t.Fatalf("late return mutated the published report: %+v", got)
	}
	followup, err := runner.Run(context.Background(), Request{Targets: []Target{{Kind: KindTCP, Address: "followup.example:443"}}})
	if err != nil || followup.Results[0].Status != StatusHealthy || calls.Load() != 2 {
		t.Fatalf("physical return did not restore capacity: %+v err=%v calls=%d", followup, err, calls.Load())
	}
}
