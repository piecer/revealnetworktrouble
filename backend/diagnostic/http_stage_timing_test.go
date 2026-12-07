package diagnostic

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// Phase duration arithmetic is asserted against an injected fake clock so the
// numbers are deterministic; the live path only asserts presence/absence,
// never exact timings, so loopback variance cannot make the gate flaky.

func TestStageTimingRecorderComputesPhaseDurationsFromInjectedClock(t *testing.T) {
	clockTime := time.Unix(1700000000, 0).UTC()
	clock := func() time.Time { return clockTime }
	observer := newStageTimingObserver(clock)
	trace := observer.trace()

	trace.DNSStart(httptrace.DNSStartInfo{Host: "example.test"})
	clockTime = clockTime.Add(120 * time.Millisecond)
	trace.DNSDone(httptrace.DNSDoneInfo{})

	trace.ConnectStart("tcp", "192.0.2.1:443")
	clockTime = clockTime.Add(50 * time.Millisecond)
	trace.ConnectDone("tcp", "192.0.2.1:443", nil)

	trace.TLSHandshakeStart()
	clockTime = clockTime.Add(300 * time.Millisecond)
	trace.TLSHandshakeDone(tls.ConnectionState{}, nil)
	trace.GotConn(httptrace.GotConnInfo{Conn: stageTimingTestConn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443}}})

	trace.WroteRequest(httptrace.WroteRequestInfo{})
	clockTime = clockTime.Add(1700 * time.Millisecond)
	trace.GotFirstResponseByte()

	durations := observer.ObservedDurations()
	if len(durations) != 4 {
		t.Fatalf("expected four observed phases, got %+v", durations)
	}
	if durations[ResultDetailDNSPhaseMS] != 120 ||
		durations[ResultDetailConnectPhaseMS] != 50 ||
		durations[ResultDetailTLSPhaseMS] != 300 ||
		durations[ResultDetailTTFBPhaseMS] != 1700 {
		t.Fatalf("phase durations do not match the injected clock: %+v", durations)
	}
}

// A reused connection never fires ConnectStart, and a cached lookup never fires
// DNSStart; recording zero would be false precision, so unobserved phases must
// be absent.
func TestStageTimingRecorderOmitsUnobservedPhasesForReusedConnection(t *testing.T) {
	clockTime := time.Unix(1700000000, 0).UTC()
	clock := func() time.Time { return clockTime }
	observer := newStageTimingObserver(clock)
	trace := observer.trace()

	trace.WroteRequest(httptrace.WroteRequestInfo{})
	trace.GotFirstResponseByte()

	durations := observer.ObservedDurations()
	if len(durations) != 1 {
		t.Fatalf("only TTFB should be observed on a reused connection, got %+v", durations)
	}
	if _, ok := durations[ResultDetailTTFBPhaseMS]; !ok {
		t.Fatalf("TTFB must be observed: %+v", durations)
	}
	for _, key := range []string{ResultDetailDNSPhaseMS, ResultDetailConnectPhaseMS, ResultDetailTLSPhaseMS} {
		if _, exists := durations[key]; exists {
			t.Fatalf("unobserved phase %q must not be recorded: %+v", key, durations)
		}
	}
}

// A failed phase has no duration to report; the failure is already the result
// outcome, so the timing block must stay empty instead of recording partial work.
func TestStageTimingRecorderKeepsNoPhaseForFailedPhases(t *testing.T) {
	observer := newStageTimingObserver(func() time.Time { return time.Unix(1700000000, 0).UTC() })
	trace := observer.trace()

	trace.DNSStart(httptrace.DNSStartInfo{Host: "example.test"})
	trace.DNSDone(httptrace.DNSDoneInfo{Err: errors.New("lookup failed")})
	trace.ConnectStart("tcp", "example.test:443")
	trace.ConnectDone("tcp", "example.test:443", errors.New("dial failed"))
	trace.TLSHandshakeStart()
	trace.TLSHandshakeDone(tls.ConnectionState{}, errors.New("handshake failed"))
	trace.WroteRequest(httptrace.WroteRequestInfo{Err: errors.New("write failed")})
	trace.GotFirstResponseByte()

	if len(observer.ObservedDurations()) != 0 {
		t.Fatalf("failed phases must not record durations: %+v", observer.ObservedDurations())
	}
}

// Real HTTP and TLS loopback responses retain their completed measurements
// even when the status does not match. Timing presence, not wall time, is asserted.
func TestHTTPUnexpectedStatusLiveTimingRemainsAvailable(t *testing.T) {
	for _, kind := range []Kind{KindHTTP, KindHTTPS} {
		t.Run(string(kind), func(t *testing.T) {
			handler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(http.StatusServiceUnavailable)
			})
			var server *httptest.Server
			var checker Checker
			if kind == KindHTTPS {
				server = httptest.NewTLSServer(handler)
				checker = HTTPSChecker{Client: server.Client()}
			} else {
				server = httptest.NewServer(handler)
				checker = HTTPChecker{Client: server.Client()}
			}
			defer server.Close()
			result := checker.Check(context.Background(), Target{Kind: kind, Address: server.URL})
			if result.Status != StatusUnreachable || result.ErrorCode != "unexpected_status" || result.Details["status_code"] != 503 {
				t.Fatalf("503 facts changed: %+v", result)
			}
			block, ok := result.Details[ResultDetailStageTiming].(map[string]any)
			if !ok || len(block) == 0 {
				t.Fatalf("503 lost measured timing: %+v", result)
			}
			for _, key := range []string{ResultDetailConnectPhaseMS, ResultDetailTTFBPhaseMS} {
				if ms, ok := block[key].(int64); !ok || ms < 0 {
					t.Fatalf("missing measured phase %s: %+v", key, block)
				}
			}
			if _, exists := block[ResultDetailDNSPhaseMS]; exists {
				t.Fatalf("IP-literal request invented DNS timing: %+v", block)
			}
			if _, exists := block[ResultDetailTLSPhaseMS]; exists != (kind == KindHTTPS) {
				t.Fatalf("TLS measurement scope changed: %+v", block)
			}
			analysis := Analyze([]Result{result}, time.Now().UTC())
			if !contractV2CoverageHas(analysis, "results[0].details.stage_timing") || contractV2LimitationForSignal(analysis, "stage_timing") != nil {
				t.Fatalf("measured 503 timing rejected by analysis: %+v", analysis.Coverage)
			}
		})
	}
}

func TestHTTPStageTimingRegistryExactOutcomeScope(t *testing.T) {
	for _, shape := range ProducerFindingContract().ResultShapes {
		want := false
		for _, kind := range shape.Kinds {
			if (kind == KindHTTP || kind == KindHTTPS) && ((shape.Status == StatusHealthy && shape.ErrorCode == "") || (shape.Status == StatusUnreachable && shape.ErrorCode == "unexpected_status")) {
				want = true
			}
		}
		got := false
		for _, detail := range shape.OptionalDetails {
			got = got || detail.Key == ResultDetailStageTiming
		}
		if got != want {
			t.Errorf("%s stage timing allowed=%t, want %t", shape.Name, got, want)
		}
	}
}

func TestHTTPUnexpectedStatusSlowTimingIsCoverageNotSlowFinding(t *testing.T) {
	for _, kind := range []Kind{KindHTTP, KindHTTPS} {
		analysis := Analyze([]Result{{Kind: kind, Status: StatusUnreachable, ErrorCode: "unexpected_status", Details: map[string]any{
			"status_code": 503, "expected_status": 200,
			ResultDetailStageTiming: map[string]int64{ResultDetailConnectPhaseMS: 0, ResultDetailTTFBPhaseMS: 2000},
		}}}, time.Now().UTC())
		if !contractV2CoverageHas(analysis, "results[0].details.stage_timing") {
			t.Errorf("%s missing measured timing coverage: %+v", kind, analysis.Coverage)
		}
		if contractV2FindingPresent(analysis, FindingHTTPSlowServerResponse) {
			t.Errorf("%s invented healthy-only slow-response finding: %+v", kind, analysis.Findings)
		}
		if !contractV2FindingPresent(analysis, FindingHTTPUnexpectedStatus) {
			t.Errorf("%s lost unexpected-status finding: %+v", kind, analysis.Findings)
		}
	}
}

func TestHTTPStageTimingExactPredicateRejectsEveryOtherOutcome(t *testing.T) {
	codes := map[string]bool{"": true, "unexpected_status": true, "unregistered": true}
	for _, shape := range ProducerFindingContract().ResultShapes {
		codes[shape.ErrorCode] = true
	}
	for _, kind := range allKinds() {
		for _, status := range []Status{StatusHealthy, StatusDegraded, StatusUnreachable} {
			for code := range codes {
				want := (kind == KindHTTP || kind == KindHTTPS) && ((status == StatusHealthy && code == "") || (status == StatusUnreachable && code == "unexpected_status"))
				if got := closedBlockLegalFor(kind, status, code, ResultDetailStageTiming); got != want {
					t.Errorf("%s/%s/%s stage timing legal=%t, want %t", kind, status, code, got, want)
				}
			}
		}
	}
}

// Only RemoteAddr is available: the observer must never operate on the
// transport-owned connection. No socket is opened by these event schedules.
type stageTimingTestConn struct {
	net.Conn
	remote net.Addr
}

func (c stageTimingTestConn) RemoteAddr() net.Addr { return c.remote }

func TestStageTimingConcurrentCallbacksAreBoundedAndCannotReplaceWinner(t *testing.T) {
	observer := newStageTimingObserver(func() time.Time { return time.Unix(1700000000, 0).UTC() })
	trace := observer.trace()
	trace.ConnectStart("tcp", "192.0.2.1:80")
	trace.ConnectDone("tcp", "192.0.2.1:80", nil)
	trace.GotConn(httptrace.GotConnInfo{Conn: stageTimingTestConn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 80}}})
	var workers sync.WaitGroup
	for i := 0; i < 64; i++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			address := fmt.Sprintf("192.0.2.2:%d", 1000+i)
			trace.ConnectStart("tcp", address)
			trace.ConnectDone("tcp", address, nil)
			_ = observer.ObservedDurations()
		}()
	}
	workers.Wait()
	if len(observer.connects) > maxDialDiagnosticAddresses {
		t.Fatalf("unbounded candidate storage: %d", len(observer.connects))
	}
	trace.WroteRequest(httptrace.WroteRequestInfo{})
	trace.GotFirstResponseByte()
	want := map[string]int64{ResultDetailConnectPhaseMS: 0, ResultDetailTTFBPhaseMS: 0}
	if got := observer.ObservedDurations(); !reflect.DeepEqual(got, want) {
		t.Fatalf("late concurrent callbacks replaced winner: %v", got)
	}
}

func TestHTTPStageTimingRedirectTraceCompositionPreservesCallerHooks(t *testing.T) {
	clock := time.Unix(1700000000, 0).UTC()
	writes, firstBytes, calls, redirectChecks := 0, 0, 0, 0
	external := &httptrace.ClientTrace{
		WroteRequest:         func(httptrace.WroteRequestInfo) { writes++ },
		GotFirstResponseByte: func() { firstBytes++ },
	}
	ctx := httptrace.WithClientTrace(context.Background(), external)
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		trace := httptrace.ContextClientTrace(r.Context())
		trace.WroteRequest(httptrace.WroteRequestInfo{})
		clock = clock.Add(time.Duration(calls) * 10 * time.Millisecond)
		trace.GotFirstResponseByte()
		response := &http.Response{StatusCode: 200, Proto: "HTTP/1.1", Header: make(http.Header), Body: io.NopCloser(strings.NewReader("ok")), Request: r}
		if calls < 3 {
			response.StatusCode = http.StatusFound
			response.Header.Set("Location", "/next")
		}
		return response, nil
	})
	client := &http.Client{Transport: transport, Timeout: time.Second, CheckRedirect: func(r *http.Request, _ []*http.Request) error {
		redirectChecks++
		if httptrace.ContextClientTrace(r.Context()) != external {
			return errors.New("redirect inherited a previous exchange observer")
		}
		return nil
	}}
	result := (HTTPChecker{Client: client, Now: func() time.Time { return clock }}).Check(ctx, Target{Address: "http://example.test/start"})
	if result.Status != StatusHealthy || writes != 3 || firstBytes != 3 || calls != 3 || redirectChecks != 2 {
		t.Fatalf("trace or redirect policy changed: result=%+v writes=%d first=%d calls=%d checks=%d", result, writes, firstBytes, calls, redirectChecks)
	}
	if client.Timeout != time.Second || reflect.ValueOf(client.Transport).Pointer() != reflect.ValueOf(transport).Pointer() {
		t.Fatal("configured client was mutated")
	}
	if got := result.Details[ResultDetailStageTiming]; !reflect.DeepEqual(got, map[string]any{ResultDetailTTFBPhaseMS: int64(30)}) {
		t.Fatalf("final exchange timing=%v, want 30ms", got)
	}
}

func TestStageTimingTransportSnapshotsBeforeLateCallbacks(t *testing.T) {
	clock := time.Unix(1700000000, 0).UTC()
	var trace *httptrace.ClientTrace
	transport := &stageTimingTransport{now: func() time.Time { return clock }, base: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		trace = httptrace.ContextClientTrace(r.Context())
		trace.WroteRequest(httptrace.WroteRequestInfo{})
		clock = clock.Add(10 * time.Millisecond)
		trace.GotFirstResponseByte()
		return &http.Response{StatusCode: 200, Body: http.NoBody, Request: r}, nil
	})}
	request, err := http.NewRequest(http.MethodGet, "http://example.test/", nil)
	if err != nil {
		t.Fatal(err)
	}
	response, err := transport.RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	trace.WroteRequest(httptrace.WroteRequestInfo{})
	clock = clock.Add(1500 * time.Millisecond)
	trace.GotFirstResponseByte()
	want := map[string]int64{ResultDetailTTFBPhaseMS: 10}
	if got := transport.ObservedDurations(); !reflect.DeepEqual(got, want) {
		t.Fatalf("late callbacks changed completed response: %v", got)
	}
	copy := transport.ObservedDurations()
	copy[ResultDetailTTFBPhaseMS] = 999
	if !reflect.DeepEqual(transport.ObservedDurations(), want) {
		t.Fatal("snapshot accessor leaked mutable state")
	}
}

func TestStageTimingReusedConnectionIgnoresLateSetupPhases(t *testing.T) {
	clock := time.Unix(1700000000, 0).UTC()
	observer := newStageTimingObserver(func() time.Time { return clock })
	trace := observer.trace()
	trace.DNSStart(httptrace.DNSStartInfo{Host: "example.test"})
	trace.TLSHandshakeStart()
	trace.ConnectStart("tcp", "192.0.2.1:443")
	trace.GotConn(httptrace.GotConnInfo{Reused: true})
	clock = clock.Add(time.Second)
	trace.DNSDone(httptrace.DNSDoneInfo{})
	trace.TLSHandshakeDone(tls.ConnectionState{}, nil)
	trace.ConnectDone("tcp", "192.0.2.1:443", nil)
	trace.WroteRequest(httptrace.WroteRequestInfo{})
	clock = clock.Add(10 * time.Millisecond)
	trace.GotFirstResponseByte()
	want := map[string]int64{ResultDetailTTFBPhaseMS: 10}
	if got := observer.ObservedDurations(); !reflect.DeepEqual(got, want) {
		t.Fatalf("reused connection acquired speculative setup timing: %v", got)
	}
}

func TestStageTimingRetriedWriteMeasuresFinalSuccessfulRequest(t *testing.T) {
	for _, failed := range []bool{false, true} {
		t.Run(map[bool]string{false: "successful_write_retry", true: "failed_write_retry"}[failed], func(t *testing.T) {
			clock := time.Unix(1700000000, 0).UTC()
			observer := newStageTimingObserver(func() time.Time { return clock })
			trace := observer.trace()
			info := httptrace.WroteRequestInfo{}
			if failed {
				info.Err = errors.New("stale connection")
			}
			trace.WroteRequest(info)
			clock = clock.Add(1500 * time.Millisecond)
			trace.WroteRequest(httptrace.WroteRequestInfo{})
			clock = clock.Add(10 * time.Millisecond)
			trace.GotFirstResponseByte()
			clock = clock.Add(time.Second)
			trace.GotFirstResponseByte() // Only the first byte completes this phase.
			want := map[string]int64{ResultDetailTTFBPhaseMS: 10}
			if got := observer.ObservedDurations(); !reflect.DeepEqual(got, want) {
				t.Fatalf("retried write timing=%v, want %v", got, want)
			}
		})
	}
}

func TestStageTimingConnectionRetryOwnsFinalPhases(t *testing.T) {
	clock := time.Unix(1700000000, 0).UTC()
	observer := newStageTimingObserver(func() time.Time { return clock })
	trace := observer.trace()
	for attempt := 0; attempt < 2; attempt++ {
		if trace.GetConn != nil {
			trace.GetConn("example.test:443")
		}
		trace.DNSStart(httptrace.DNSStartInfo{Host: "example.test"})
		clock = clock.Add(3 * time.Millisecond)
		trace.DNSDone(httptrace.DNSDoneInfo{})
		trace.ConnectStart("tcp", "192.0.2.1:443")
		clock = clock.Add(7 * time.Millisecond)
		trace.ConnectDone("tcp", "192.0.2.1:443", nil)
		trace.TLSHandshakeStart()
		clock = clock.Add(11 * time.Millisecond)
		trace.TLSHandshakeDone(tls.ConnectionState{}, nil)
		trace.GotConn(httptrace.GotConnInfo{Conn: stageTimingTestConn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443}}})
		if attempt == 0 {
			trace.WroteRequest(httptrace.WroteRequestInfo{Err: errors.New("retry write")})
			clock = clock.Add(1500 * time.Millisecond)
		}
	}
	trace.WroteRequest(httptrace.WroteRequestInfo{})
	clock = clock.Add(10 * time.Millisecond)
	trace.GotFirstResponseByte()
	want := map[string]int64{ResultDetailDNSPhaseMS: 3, ResultDetailConnectPhaseMS: 7, ResultDetailTLSPhaseMS: 11, ResultDetailTTFBPhaseMS: 10}
	if got := observer.ObservedDurations(); !reflect.DeepEqual(got, want) {
		t.Fatalf("connection retry timing=%v, want %v", got, want)
	}
}

func TestStageTimingConnectUsesSelectedSuccessfulAttempt(t *testing.T) {
	for _, mode := range []string{"failed_then_success", "parallel_failed_first", "parallel_success_first", "late_loser", "reused_with_speculative_dial", "unmatched_remote", "same_key_overlap", "tcp4"} {
		t.Run(mode, func(t *testing.T) {
			clock := time.Unix(1700000000, 0).UTC()
			observer := newStageTimingObserver(func() time.Time { return clock })
			trace := observer.trace()
			advance := func(ms int64) { clock = clock.Add(time.Duration(ms) * time.Millisecond) }
			const loser, winner = "192.0.2.1:80", "192.0.2.2:80"
			network := "tcp"
			if mode == "tcp4" {
				network = "tcp4"
			}
			trace.ConnectStart(network, loser)
			advance(100)
			if mode == "failed_then_success" {
				trace.ConnectDone(network, loser, errors.New("dial failed"))
			}
			trace.ConnectStart(network, winner)
			if mode == "same_key_overlap" {
				trace.ConnectStart(network, winner)
			}
			advance(7)
			trace.ConnectDone(network, winner, nil)
			if mode == "parallel_failed_first" {
				trace.ConnectDone(network, loser, errors.New("dial failed"))
			}
			if mode == "parallel_success_first" {
				advance(30)
				trace.ConnectDone(network, loser, nil)
			}
			remote := net.ParseIP("192.0.2.2")
			if mode == "unmatched_remote" {
				remote = net.ParseIP("192.0.2.3")
			}
			if trace.GotConn != nil {
				trace.GotConn(httptrace.GotConnInfo{Conn: stageTimingTestConn{remote: &net.TCPAddr{IP: remote, Port: 80}}, Reused: mode == "reused_with_speculative_dial"})
			}
			if mode == "late_loser" {
				advance(40)
				trace.ConnectDone(network, loser, nil)
			}
			trace.WroteRequest(httptrace.WroteRequestInfo{})
			advance(10)
			trace.GotFirstResponseByte()
			want := map[string]int64{ResultDetailTTFBPhaseMS: 10}
			if mode != "reused_with_speculative_dial" && mode != "unmatched_remote" && mode != "same_key_overlap" {
				want[ResultDetailConnectPhaseMS] = 7
			}
			if got := observer.ObservedDurations(); !reflect.DeepEqual(got, want) {
				t.Fatalf("selected connection timing=%v, want %v", got, want)
			}
		})
	}
}

// An IP literal performs no DNS lookup and plain HTTP performs no TLS handshake.
func TestHTTPCheckerLivePathRecordsConnectAndTTFBPhases(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	result := (HTTPChecker{}).Check(context.Background(), Target{Kind: KindHTTP, Address: server.URL})
	if result.Status != StatusHealthy {
		t.Fatalf("unexpected result: %+v", result)
	}
	blockValue, ok := result.Details[ResultDetailStageTiming]
	if !ok {
		t.Fatalf("live HTTP result must carry the stage timing block, got %+v", result.Details)
	}
	block, ok := blockValue.(map[string]any)
	if !ok {
		t.Fatalf("stage timing block must be an object, got %#v", blockValue)
	}
	if _, ok := block[ResultDetailConnectPhaseMS]; !ok {
		t.Fatalf("connect phase must be observed over loopback: %+v", block)
	}
	if _, ok := block[ResultDetailTTFBPhaseMS]; !ok {
		t.Fatalf("TTFB phase must be observed over loopback: %+v", block)
	}
	for _, key := range []string{ResultDetailDNSPhaseMS, ResultDetailTLSPhaseMS} {
		if _, exists := block[key]; exists {
			t.Fatalf("phase %q must not be recorded for an IP-literal plain HTTP check: %+v", key, block)
		}
	}
	for key, value := range block {
		number, ok := value.(int64)
		if !ok || number < 0 {
			t.Fatalf("phase %q must be a non-negative integer, got %#v", key, value)
		}
	}
}
