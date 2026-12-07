package api

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

type httpStageTimingCase struct {
	Name       string `json:"name"`
	Accepted   bool   `json:"accepted"`
	WireBase64 string `json:"wire_base64"`
}

type httpStageTimingCorpus struct {
	Schema string                `json:"schema"`
	Cases  []httpStageTimingCase `json:"cases"`
}

// This is a simulated transport, not a socket/browser witness. The actual
// HTTP/HTTPS checkers consume deterministic httptrace events and response bodies;
// their reports then pass through Runner, Analyze and the full API serializer.
// Actual HTTP and TLS loopback coverage lives in diagnostic/http_stage_timing_test.go.
type httpStageTimingTransport struct {
	now    *time.Time
	mode   string
	status int
}

func (transport httpStageTimingTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	trace := httptrace.ContextClientTrace(request.Context())
	advance := func(ms int64) { *transport.now = transport.now.Add(time.Duration(ms) * time.Millisecond) }
	if transport.mode == "connection_failed" {
		return nil, errors.New("simulated connection failure")
	}
	if transport.mode == "tls_handshake_failed" {
		trace.TLSHandshakeStart()
		trace.TLSHandshakeDone(tls.ConnectionState{}, errors.New("simulated TLS handshake failure"))
		return nil, errors.New("simulated TLS handshake failure")
	}
	if transport.mode != "absent" {
		if transport.mode == "full" {
			trace.DNSStart(httptrace.DNSStartInfo{Host: request.URL.Hostname()})
			advance(12)
			trace.DNSDone(httptrace.DNSDoneInfo{})
			trace.ConnectStart("tcp", "192.0.2.1:443")
			advance(34)
			trace.ConnectDone("tcp", "192.0.2.1:443", nil)
			if request.URL.Scheme == "https" {
				trace.TLSHandshakeStart()
				advance(56)
				trace.TLSHandshakeDone(tls.ConnectionState{}, nil)
			}
			trace.GotConn(httptrace.GotConnInfo{Conn: api01Conn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443}}})
		}
		trace.WroteRequest(httptrace.WroteRequestInfo{})
		if transport.mode == "cap" {
			advance(int64(diagnostic.MaxRequestBudget / time.Millisecond))
		} else if transport.mode != "zero" {
			advance(1500)
		}
		trace.GotFirstResponseByte()
	}
	response := &http.Response{
		StatusCode: transport.status, Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: make(http.Header), Body: io.NopCloser(strings.NewReader("simulated response")), Request: request,
	}
	if request.URL.Scheme == "https" && transport.mode != "tls_downgrade" {
		response.TLS = &tls.ConnectionState{Version: tls.VersionTLS13, CipherSuite: tls.TLS_AES_128_GCM_SHA256}
	}
	if transport.mode == "response_read_failed" {
		response.Body = httpStageTimingReadFailure{}
	}
	if transport.mode == "redirect_limit" || transport.mode == "redirect_downgrade" {
		response.StatusCode = http.StatusFound
		location := request.URL.String() + "/next"
		if transport.mode == "redirect_downgrade" {
			location = "http://timing.example.test/downgrade"
		}
		response.Header.Set("Location", location)
	}
	return response, nil
}

type httpStageTimingReadFailure struct{}

func (httpStageTimingReadFailure) Read([]byte) (int, error) {
	return 0, errors.New("simulated body read failure")
}
func (httpStageTimingReadFailure) Close() error { return nil }

func httpStageTimingReport(t *testing.T, kind diagnostic.Kind, mode string, status, samples int) diagnostic.Report {
	t.Helper()
	clock := fixtureTime
	client := &http.Client{Transport: httpStageTimingTransport{now: &clock, mode: mode, status: status}}
	now := func() time.Time { return clock }
	var checker diagnostic.Checker = diagnostic.HTTPChecker{Client: client, Now: now}
	if kind == diagnostic.KindHTTPS {
		checker = diagnostic.HTTPSChecker{Client: client, Now: now}
	}
	supervisor, err := diagnostic.NewCheckerSupervisor(1)
	if err != nil {
		t.Fatal(err)
	}
	defer supervisor.Shutdown(context.Background())
	runner := diagnostic.NewRunnerWithClockAndSupervisor(func() time.Time { return fixtureTime }, supervisor, checker)
	report, err := runner.RunWithID(context.Background(), "abababababababababababab", diagnostic.Request{Targets: []diagnostic.Target{{Kind: kind, Address: string(kind) + "://timing.example.test/check", Samples: samples}}})
	if err != nil {
		t.Fatal(err)
	}
	// Only nondeterministic wall-clock metadata is frozen; never timing facts,
	// response status, sample aggregates, or error classification.
	normalizeFixtureReport(&report, 10)
	return report
}

func httpStageTimingFixtureBytes(t *testing.T) []byte {
	t.Helper()
	corpus := httpStageTimingCorpus{Schema: "http-stage-timing-contract-v1", Cases: []httpStageTimingCase{}}
	seen := map[string]bool{}
	add := func(name string, accepted, timingAvailable bool, report diagnostic.Report) {
		t.Helper()
		if seen[name] {
			t.Fatalf("duplicate case %s", name)
		}
		seen[name] = true
		analysis := diagnostic.Analyze(report.Results, fixtureTime)
		report.Analysis = &analysis
		available := false
		for _, path := range analysis.Coverage.Available {
			available = available || path == "results[0].details.stage_timing"
		}
		if available != timingAvailable {
			t.Fatalf("%s timing coverage=%t, want %t: %+v", name, available, timingAvailable, analysis.Coverage)
		}
		for _, finding := range analysis.Findings {
			if report.Results[0].Status != diagnostic.StatusHealthy && finding.Code == diagnostic.FindingHTTPSlowServerResponse {
				t.Fatalf("%s invented a healthy-only timing finding", name)
			}
		}
		wire, err := marshalFullResponse(report)
		if err != nil {
			t.Fatal(err)
		}
		corpus.Cases = append(corpus.Cases, httpStageTimingCase{Name: name, Accepted: accepted, WireBase64: base64.StdEncoding.EncodeToString(wire)})
	}
	for _, kind := range []diagnostic.Kind{diagnostic.KindHTTP, diagnostic.KindHTTPS} {
		prefix := string(kind) + "."
		for _, mode := range []string{"full", "subset", "zero", "absent", "cap"} {
			report := httpStageTimingReport(t, kind, mode, 503, 1)
			result := report.Results[0]
			if result.Status != diagnostic.StatusUnreachable || result.ErrorCode != "unexpected_status" || result.Details["status_code"] != 503 {
				t.Fatalf("%s/%s lost 503 facts: %+v", kind, mode, result)
			}
			block, present := result.Details[diagnostic.ResultDetailStageTiming].(map[string]any)
			if present != (mode != "absent") {
				t.Fatalf("%s/%s measurement presence changed: %+v", kind, mode, result)
			}
			if mode == "zero" && (len(block) != 1 || block[diagnostic.ResultDetailTTFBPhaseMS] != int64(0)) {
				t.Fatalf("measured zero changed: %+v", block)
			}
			if mode == "subset" && (len(block) != 1 || block[diagnostic.ResultDetailTTFBPhaseMS] != int64(1500)) {
				t.Fatalf("observed subset changed: %+v", block)
			}
			if mode == "full" {
				want := map[string]int64{"dns_ms": 12, "connect_ms": 34, "ttfb_ms": 1500}
				if kind == diagnostic.KindHTTPS {
					want["tls_ms"] = 56
				}
				if len(block) != len(want) {
					t.Fatalf("%s full phase presence changed: %+v", kind, block)
				}
				for key, ms := range want {
					if block[key] != ms {
						t.Fatalf("%s phase %s=%v, want %d", kind, key, block[key], ms)
					}
				}
			}
			if mode == "cap" && (len(block) != 1 || block[diagnostic.ResultDetailTTFBPhaseMS] != int64(diagnostic.MaxRequestBudget/time.Millisecond)) {
				t.Fatalf("existing phase cap boundary changed: %+v", block)
			}
			add(prefix+"simulated.unexpected_status."+mode, true, present, report)
		}
		add(prefix+"simulated.healthy", true, true, httpStageTimingReport(t, kind, "full", 200, 1))
		// All 503 samples have no successful-latency distribution, making the
		// sampling block deterministic without overwriting its measured values.
		sampled := httpStageTimingReport(t, kind, "zero", 503, 3)
		stats, ok := sampled.Results[0].Details[diagnostic.ResultDetailSampleStats].(map[string]any)
		if !ok || stats["count"] != float64(3) || stats["failures"] != float64(3) {
			t.Fatalf("missing actual sampled failures: %+v", sampled.Results[0])
		}
		add(prefix+"simulated.sampled_503", true, true, sampled)
		redirect := httpStageTimingReport(t, kind, "redirect_limit", 503, 1)
		if redirect.Results[0].ErrorCode != "unexpected_status" || redirect.Results[0].Details["status_code"] != 302 {
			t.Fatalf("redirect cap outcome changed: %+v", redirect.Results[0])
		}
		add(prefix+"simulated.redirect_limit", true, true, redirect)
		failures := []string{"connection_failed", "response_read_failed"}
		if kind == diagnostic.KindHTTPS {
			failures = append(failures, "tls_handshake_failed", "tls_downgrade", "redirect_downgrade")
		}
		for _, mode := range failures {
			report := httpStageTimingReport(t, kind, mode, 503, 1)
			wantCode := mode
			if mode == "redirect_downgrade" {
				wantCode = "tls_downgrade"
			}
			if report.Results[0].ErrorCode != wantCode {
				t.Fatalf("%s outcome=%s, want %s", mode, report.Results[0].ErrorCode, wantCode)
			}
			if _, exists := report.Results[0].Details[diagnostic.ResultDetailStageTiming]; exists {
				t.Fatalf("%s published incomplete response timing", mode)
			}
			add(prefix+"simulated."+mode+".absent", true, false, report)
			if report.Results[0].Details == nil {
				report.Results[0].Details = map[string]any{}
			}
			report.Results[0].Details[diagnostic.ResultDetailStageTiming] = map[string]any{"ttfb_ms": int64(0)}
			add(prefix+"mutation."+mode+".timing", false, false, report)
		}
		for _, mutation := range []struct {
			name  string
			block any
		}{
			{"null", nil}, {"empty", map[string]any{}}, {"unknown_key", map[string]any{"ttfb_ms": int64(0), "unknown": int64(1)}},
			{"negative", map[string]any{"ttfb_ms": int64(-1)}}, {"fraction", map[string]any{"ttfb_ms": 0.5}},
			{"cap_overflow", map[string]any{"ttfb_ms": int64(diagnostic.MaxRequestBudget/time.Millisecond) + 1}},
			{"integer_overflow", map[string]any{"ttfb_ms": uint64(1) << 63}},
			{"string", map[string]any{"ttfb_ms": "0"}}, {"boolean", map[string]any{"ttfb_ms": true}},
			{"null_phase", map[string]any{"ttfb_ms": nil}}, {"array", []any{int64(0)}},
		} {
			report := httpStageTimingReport(t, kind, "subset", 503, 1)
			report.Results[0].Details[diagnostic.ResultDetailStageTiming] = mutation.block
			add(prefix+"mutation."+mutation.name, false, false, report)
		}
		for _, code := range []string{"cancelled", "timeout", "checker_capacity_unavailable", "checker_panic", "network_policy_blocked", "invalid_url"} {
			// Synthetic terminal tuple controls are labelled mutations, not
			// checker witnesses. Each otherwise-valid terminal is paired with
			// exactly one forbidden timing addition.
			report := httpStageTimingReport(t, kind, "absent", 503, 1)
			report.Results[0].ErrorCode = code
			report.Results[0].Details = nil
			add(prefix+"mutation."+code+".absent_control", true, false, report)
			report.Results[0].Details = map[string]any{diagnostic.ResultDetailStageTiming: map[string]any{"ttfb_ms": int64(0)}}
			add(prefix+"mutation."+code+".timing", false, false, report)
		}
		for _, mutation := range []struct {
			name  string
			apply func(*diagnostic.Result)
		}{
			{"wrong_kind", func(r *diagnostic.Result) { r.Kind = diagnostic.KindTCP }},
			{"wrong_status", func(r *diagnostic.Result) { r.Status = diagnostic.StatusDegraded }},
			{"healthy_error", func(r *diagnostic.Result) { r.Status = diagnostic.StatusHealthy }},
			{"missing_error", func(r *diagnostic.Result) { r.ErrorCode = "" }},
			{"unknown_error", func(r *diagnostic.Result) { r.ErrorCode = "unknown_error" }},
		} {
			report := httpStageTimingReport(t, kind, "zero", 503, 1)
			mutation.apply(&report.Results[0])
			add(prefix+"mutation."+mutation.name, false, false, report)
		}
	}
	wire, err := json.MarshalIndent(corpus, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	return append(wire, '\n')
}

func TestHTTPStageTimingContractMatchesProducerBytes(t *testing.T) {
	got := httpStageTimingFixtureBytes(t)
	for run := 0; run < 3; run++ {
		if !bytes.Equal(got, httpStageTimingFixtureBytes(t)) {
			t.Fatal("simulated transport corpus bytes are nondeterministic")
		}
	}
	path := "../../testdata/http-stage-timing-contract.json"
	if os.Getenv("UPDATE_HTTP_STAGE_TIMING_FIXTURES") == "1" {
		if err := os.WriteFile(path, got, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := requireFreshFixtureBytes(want, got); err != nil {
		t.Fatalf("%v; regenerate with UPDATE_HTTP_STAGE_TIMING_FIXTURES=1 go test ./backend/api -run '^TestHTTPStageTimingContractMatchesProducerBytes$' -count=1", err)
	}
	var corpus httpStageTimingCorpus
	if err := json.Unmarshal(want, &corpus); err != nil {
		t.Fatal(err)
	}
	schema := readCommittedReportSchema(t)
	for _, item := range corpus.Cases {
		wire, err := base64.StdEncoding.DecodeString(item.WireBase64)
		if err != nil {
			t.Fatal(err)
		}
		var report map[string]any
		if err := json.Unmarshal(wire, &report); err != nil {
			t.Fatal(err)
		}
		// The published schema deliberately covers structure only; semantic
		// null/empty/cap and tuple refusal is independently checked above and
		// by real Web/Android parsers over these exact bytes.
		if item.Accepted {
			if violations := validateNode(schema["types"].(map[string]any)["report"], report, "report", schema); len(violations) != 0 {
				t.Fatalf("%s: %v", item.Name, violations)
			}
		}
	}
}

func TestHTTPStageTimingContractFreshnessRejectsOneByteMutation(t *testing.T) {
	generated := httpStageTimingFixtureBytes(t)
	mutated := append([]byte(nil), generated...)
	mutated[len(mutated)/2] ^= 1
	if requireFreshFixtureBytes(mutated, generated) == nil {
		t.Fatal("accepted stale HTTP timing corpus")
	}
}
