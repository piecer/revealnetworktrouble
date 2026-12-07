package api

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

type samplingDeadlineAPI02Dialer func(context.Context, string, string) (net.Conn, error)

func (dial samplingDeadlineAPI02Dialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	return dial(ctx, network, address)
}

// Exercise the real handler -> runner -> TCPChecker -> analysis -> serializer.
// The dialer owns only in-memory pipe endpoints; no external traffic is sent.
func TestSamplingDeadlineAPI02SuccessTimeoutSuccess(t *testing.T) {
	testSamplingDeadlineAPI02(t, []bool{false, true, false}, 2, 1, 67)
}

func TestSamplingDeadlineAPI02AllTimeouts(t *testing.T) {
	testSamplingDeadlineAPI02(t, []bool{true, true, true}, 0, 3, 0)
}

func TestSamplingDeadlineAPI02LastTimeout(t *testing.T) {
	testSamplingDeadlineAPI02(t, []bool{false, false, true}, 2, 1, 67)
}

// A noncooperative dial can consume the entire target envelope. Its late
// successful connection is one failed observation, not three synthetic ones.
func TestSamplingDeadlineAPI02SingleActualObservation(t *testing.T) {
	supervisor, err := diagnostic.NewCheckerSupervisor(1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if snapshot := supervisor.ShutdownSnapshot(ctx); snapshot.Active != 0 || snapshot.Stuck != 0 {
			t.Errorf("checker did not physically retire: %+v", snapshot)
		}
	})
	var calls atomic.Int32
	checker := diagnostic.TCPChecker{Dialer: samplingDeadlineAPI02Dialer(func(ctx context.Context, _, _ string) (net.Conn, error) {
		call := calls.Add(1)
		deadline, ok := ctx.Deadline()
		if !ok {
			t.Error("sample has no deadline")
			return nil, context.DeadlineExceeded
		}
		if window := time.Until(deadline); window <= 0 || window > 100*time.Millisecond || ctx.Err() != nil {
			t.Errorf("sample must start with a live child budget <=100ms: window=%s err=%v", window, ctx.Err())
		}
		if call == 1 {
			// The first child starts no earlier than the target's 300ms
			// envelope. Its deadline plus 200ms is therefore at/after the
			// target cutoff, while the report's original grace remains.
			<-time.After(time.Until(deadline.Add(200 * time.Millisecond)))
			if ctx.Err() != context.DeadlineExceeded {
				t.Errorf("noncooperative dial returned before child expiry: %v", ctx.Err())
			}
			if snapshot := supervisor.Snapshot(); snapshot.Active != 1 || snapshot.Stuck != 0 {
				t.Errorf("target cutoff changed the still-running checker's lease: %+v", snapshot)
			}
		}
		conn, peer := net.Pipe()
		_ = peer.Close()
		return conn, nil
	})}
	runner := diagnostic.NewRunnerWithSupervisor(supervisor, checker)
	handler := NewServer(runner, slog.New(slog.NewTextHandler(io.Discard, nil)), "sampling-deadline-api02", nil)
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/v1/reports", strings.NewReader(`{"timeout_ms":100,"targets":[{"kind":"tcp","address":"sampling.example.test:443","samples":3}]}`))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	var report diagnostic.Report
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 || len(report.Results) != 1 || report.Analysis == nil {
		t.Fatalf("expected one actual observation with analysis: calls=%d report=%+v", calls.Load(), report)
	}
	result := report.Results[0]
	if result.Status != diagnostic.StatusUnreachable || result.ErrorCode != "timeout" {
		t.Fatalf("late successful dial escaped deadline arbitration: %+v", result)
	}
	stats, ok := result.Details[diagnostic.ResultDetailSampleStats].(map[string]any)
	if !ok || len(stats) != 8 || stats["count"] != 1.0 || stats["successes"] != 0.0 || stats["failures"] != 1.0 || stats["success_rate"] != 0.0 ||
		stats["latency_distribution_available"] != false || stats["p50_ms"] != 0.0 || stats["p95_ms"] != 0.0 || stats["jitter_ms"] != 0.0 {
		t.Fatalf("partial aggregate must contain only the actual failed observation: %+v", stats)
	}
	if len(report.Analysis.Findings) != 1 || report.Analysis.Findings[0].Code != diagnostic.FindingExecutionTimeout {
		t.Fatalf("partial timeout analysis=%+v", report.Analysis)
	}
	available := false
	for _, path := range report.Analysis.Coverage.Available {
		available = available || path == "results[0].details.sample_stats"
	}
	if !available || len(report.Analysis.Coverage.Limitations) != 0 {
		t.Fatalf("single actual observation was not accepted as coverage: %+v", report.Analysis.Coverage)
	}
	if snapshot := supervisor.Snapshot(); snapshot.Active != 0 || snapshot.Stuck != 0 {
		t.Fatalf("physical return did not retire the lease: %+v", snapshot)
	}
	var wire map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	schema := readCommittedReportSchema(t)
	if violations := validateNode(schema["types"].(map[string]any)["report"], wire, "report", schema); len(violations) != 0 {
		t.Fatalf("producer wire violates existing schema: %v", violations)
	}
	t.Logf("sampling deadline wire: %s", recorder.Body.Bytes())
	t.Logf("sampling deadline wire base64: %s", base64.StdEncoding.EncodeToString(recorder.Body.Bytes()))
}

func testSamplingDeadlineAPI02(t *testing.T, timeouts []bool, successes, failures, successRate float64) {
	t.Helper()
	supervisor, err := diagnostic.NewCheckerSupervisor(1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if snapshot := supervisor.ShutdownSnapshot(ctx); snapshot.Active != 0 || snapshot.Stuck != 0 {
			t.Errorf("checker did not physically retire: %+v", snapshot)
		}
	})
	var remaining []time.Duration
	var live []bool
	checker := diagnostic.TCPChecker{Dialer: samplingDeadlineAPI02Dialer(func(ctx context.Context, _, _ string) (net.Conn, error) {
		deadline, ok := ctx.Deadline()
		if !ok {
			t.Error("sample has no deadline")
		}
		remaining = append(remaining, time.Until(deadline))
		live = append(live, ctx.Err() == nil && time.Now().Before(deadline))
		if timeouts[len(live)-1] {
			<-ctx.Done()
			return nil, ctx.Err()
		}
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		conn, peer := net.Pipe()
		_ = peer.Close()
		return conn, nil
	})}
	runner := diagnostic.NewRunnerWithSupervisor(supervisor, checker)
	handler := NewServer(runner, slog.New(slog.NewTextHandler(io.Discard, nil)), "sampling-deadline-api02", nil)
	recorder := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "/api/v1/reports", strings.NewReader(`{"timeout_ms":100,"targets":[{"kind":"tcp","address":"sampling.example.test:443","samples":3}]}`))
	request.Header.Set("Content-Type", "application/json")
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	var report diagnostic.Report
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if len(report.Results) != 1 || report.Analysis == nil {
		t.Fatalf("missing report result/analysis: %+v", report)
	}
	if len(live) != 3 || !live[0] || !live[1] || !live[2] {
		t.Errorf("every sample must actually start with a live context: live=%v remaining=%v", live, remaining)
	}
	for i, window := range remaining {
		if window <= 0 || window > 100*time.Millisecond {
			t.Errorf("sample %d budget=%s; want live child budget <=100ms", i+1, window)
		}
	}
	result := report.Results[0]
	stats, ok := result.Details[diagnostic.ResultDetailSampleStats].(map[string]any)
	if !ok || stats["count"] != 3.0 || stats["successes"] != successes || stats["failures"] != failures || stats["success_rate"] != successRate {
		t.Fatalf("completed observations lost: result=%+v", result)
	}
	if timeouts[len(timeouts)-1] {
		if result.Status != diagnostic.StatusUnreachable || result.ErrorCode != "timeout" {
			t.Fatalf("representative must be the final timed-out call: %+v", result)
		}
	} else if result.Status != diagnostic.StatusHealthy || result.ErrorCode != "" {
		t.Fatalf("representative must be the final successful call: %+v", result)
	}
	if stats["latency_distribution_available"] != (successes > 0) {
		t.Fatalf("distribution presence disagrees with actual successes: %+v", stats)
	}
	found := false
	for _, finding := range report.Analysis.Findings {
		found = found || finding.Code == diagnostic.FindingIntermittentConnectivity
	}
	// Existing analysis gives a terminal timeout its execution finding; only
	// healthy representatives produce the intermittent-connectivity finding.
	if found != (!timeouts[len(timeouts)-1] && successes > 0 && failures > 0) {
		t.Fatalf("sample findings changed: %+v", report.Analysis)
	}
	available := false
	for _, path := range report.Analysis.Coverage.Available {
		available = available || path == "results[0].details.sample_stats"
	}
	if !available || len(report.Analysis.Coverage.Limitations) != 0 {
		t.Fatalf("completed sample aggregates were not accepted as coverage: %+v", report.Analysis.Coverage)
	}
	var wire map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	schema := readCommittedReportSchema(t)
	if violations := validateNode(schema["types"].(map[string]any)["report"], wire, "report", schema); len(violations) != 0 {
		t.Fatalf("producer wire violates existing schema: %v", violations)
	}
	t.Logf("sampling deadline wire: %s", recorder.Body.Bytes())
	t.Logf("sampling deadline wire base64: %s", base64.StdEncoding.EncodeToString(recorder.Body.Bytes()))
}
