package api

import (
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

// These are in-memory transport witnesses through the actual API handler,
// runner, checker, analyzer and serializer, not external-network measurements.
type api01Clock struct {
	mu   sync.Mutex
	time time.Time
}

func (c *api01Clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.time
}

func (c *api01Clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.time = c.time.Add(d)
}

type api01RoundTrip func(*http.Request) (*http.Response, error)

func (f api01RoundTrip) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type api01RedirectBody struct {
	clock  *api01Clock
	read   bool
	closed bool
}

func (b *api01RedirectBody) Read(p []byte) (int, error) {
	if b.read {
		return 0, io.EOF
	}
	if len(p) == 0 {
		return 0, nil
	}
	b.clock.advance(1200 * time.Millisecond)
	b.read = true
	p[0] = 'x'
	return 1, nil
}

func (b *api01RedirectBody) Close() error { b.closed = true; return nil }

func api01Response(r *http.Request, status int) *http.Response {
	return &http.Response{
		StatusCode: status, Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: make(http.Header), Body: io.NopCloser(strings.NewReader("ok")),
		ContentLength: 2, Request: r,
	}
}

func api01Report(t *testing.T, checker diagnostic.Checker, address string) diagnostic.Report {
	t.Helper()
	supervisor, err := diagnostic.NewCheckerSupervisor(1)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if outstanding := supervisor.Shutdown(ctx); outstanding != 0 {
			t.Errorf("unjoined checker workers: %d", outstanding)
		}
	})
	runner := diagnostic.NewRunnerWithSupervisor(supervisor, checker)
	handler := NewServer(runner, slog.New(slog.NewTextHandler(io.Discard, nil)), "api01", nil)
	body, err := json.Marshal(diagnostic.Request{TimeoutMS: 2000, Targets: []diagnostic.Target{{Kind: checker.Kind(), Address: address}}})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/api/v1/reports", strings.NewReader(string(body)))
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("HTTP %d: %s", recorder.Code, recorder.Body.String())
	}
	var report diagnostic.Report
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil {
		t.Fatal(err)
	}
	if len(report.Results) != 1 || report.Analysis == nil {
		t.Fatalf("missing actual producer result or analysis: %s", recorder.Body.String())
	}
	var wireReport map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &wireReport); err != nil {
		t.Fatal(err)
	}
	schema := readCommittedReportSchema(t)
	if violations := validateNode(schema["types"].(map[string]any)["report"], wireReport, "report", schema); len(violations) != 0 {
		t.Fatalf("producer violated unchanged public schema: %v", violations)
	}
	t.Logf("api01 producer wire: %s", recorder.Body.String())
	t.Logf("api01 producer wire base64: %s", base64.StdEncoding.EncodeToString(recorder.Body.Bytes()))
	return report
}

type api01Conn struct {
	net.Conn
	remote net.Addr
}

func (c api01Conn) RemoteAddr() net.Addr { return c.remote }

func TestAPI01SuccessfulDialTimingSurvivesFailedAndConcurrentAttempts(t *testing.T) {
	for _, concurrent := range []bool{false, true} {
		t.Run(map[bool]string{false: "sequential", true: "concurrent"}[concurrent], func(t *testing.T) {
			clock := &api01Clock{time: fixtureTime}
			client := &http.Client{Transport: api01RoundTrip(func(r *http.Request) (*http.Response, error) {
				trace := httptrace.ContextClientTrace(r.Context())
				trace.ConnectStart("tcp", "192.0.2.1:80")
				clock.advance(1200 * time.Millisecond)
				if !concurrent {
					trace.ConnectDone("tcp", "192.0.2.1:80", errors.New("failed candidate"))
				}
				trace.ConnectStart("tcp", "192.0.2.2:80")
				clock.advance(7 * time.Millisecond)
				trace.ConnectDone("tcp", "192.0.2.2:80", nil)
				if trace.GotConn != nil {
					trace.GotConn(httptrace.GotConnInfo{Conn: api01Conn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.2"), Port: 80}}})
				}
				if concurrent {
					// A losing dial can finish even after the winner was handed off.
					clock.advance(40 * time.Millisecond)
					trace.ConnectDone("tcp", "192.0.2.1:80", nil)
				}
				trace.WroteRequest(httptrace.WroteRequestInfo{})
				clock.advance(10 * time.Millisecond)
				trace.GotFirstResponseByte()
				return api01Response(r, http.StatusOK), nil
			})}
			report := api01Report(t, diagnostic.HTTPChecker{Client: client, Now: clock.now}, "http://dial.example.test/check")
			want := map[string]any{diagnostic.ResultDetailConnectPhaseMS: float64(7), diagnostic.ResultDetailTTFBPhaseMS: float64(10)}
			if got := report.Results[0].Details[diagnostic.ResultDetailStageTiming]; !reflect.DeepEqual(got, want) {
				t.Fatalf("selected successful dial timing=%v, want %v", got, want)
			}
		})
	}
}

func api01TraceExchange(clock *api01Clock, trace *httptrace.ClientTrace, host string, tlsEnabled, reused bool, phaseMS int64, ttfb time.Duration) {
	trace.GetConn(host)
	conn := api01Conn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.2"), Port: 443}}
	if !reused {
		trace.DNSStart(httptrace.DNSStartInfo{Host: host})
		clock.advance(time.Duration(phaseMS) * time.Millisecond)
		trace.DNSDone(httptrace.DNSDoneInfo{})
		trace.ConnectStart("tcp", "192.0.2.2:443")
		clock.advance(time.Duration(phaseMS*2) * time.Millisecond)
		trace.ConnectDone("tcp", "192.0.2.2:443", nil)
		if tlsEnabled {
			trace.TLSHandshakeStart()
			clock.advance(time.Duration(phaseMS*3) * time.Millisecond)
			trace.TLSHandshakeDone(tls.ConnectionState{}, nil)
		}
	}
	trace.GotConn(httptrace.GotConnInfo{Conn: conn, Reused: reused})
	trace.WroteRequest(httptrace.WroteRequestInfo{})
	clock.advance(ttfb)
	trace.GotFirstResponseByte()
}

func TestAPI01FinalExchangePhaseOwnership(t *testing.T) {
	for _, kind := range []diagnostic.Kind{diagnostic.KindHTTP, diagnostic.KindHTTPS} {
		for _, mode := range []string{"ordinary", "ordinary_slow", "redirect_same_host_fresh", "redirect_other_host_fresh", "redirect_reused", "redirect_unobserved"} {
			t.Run(string(kind)+"/"+mode, func(t *testing.T) {
				clock := &api01Clock{time: fixtureTime}
				body := &api01RedirectBody{clock: clock}
				calls := 0
				redirect := strings.HasPrefix(mode, "redirect_")
				ttfb := 10 * time.Millisecond
				if mode == "ordinary_slow" {
					ttfb = 1500 * time.Millisecond
				}
				client := &http.Client{Transport: api01RoundTrip(func(r *http.Request) (*http.Response, error) {
					calls++
					trace := httptrace.ContextClientTrace(r.Context())
					firstHop := redirect && calls == 1
					phaseMS := int64(2)
					if firstHop {
						phaseMS = 100
					}
					if firstHop || mode != "redirect_unobserved" {
						api01TraceExchange(clock, trace, r.URL.Host, kind == diagnostic.KindHTTPS, !firstHop && mode == "redirect_reused", phaseMS, ttfb)
					}
					response := api01Response(r, http.StatusOK)
					if kind == diagnostic.KindHTTPS {
						response.TLS = &tls.ConnectionState{Version: tls.VersionTLS13, CipherSuite: tls.TLS_AES_128_GCM_SHA256}
					}
					if firstHop {
						location := "/final"
						if mode == "redirect_other_host_fresh" {
							location = string(kind) + "://other.example.test/final"
						}
						response.StatusCode = http.StatusFound
						response.Header.Set("Location", location)
						response.Body, response.ContentLength = body, 1
					}
					return response, nil
				})}
				var checker diagnostic.Checker = diagnostic.HTTPChecker{Client: client, Now: clock.now}
				if kind == diagnostic.KindHTTPS {
					checker = diagnostic.HTTPSChecker{Client: client, Now: clock.now}
				}
				report := api01Report(t, checker, string(kind)+"://first.example.test/check")
				if (redirect && (calls != 2 || !body.read || !body.closed)) || (!redirect && calls != 1) {
					t.Fatalf("wrong exchange/body path: calls=%d body=%+v", calls, body)
				}
				result := report.Results[0]
				if result.Status != diagnostic.StatusHealthy {
					t.Fatalf("final response not healthy: %+v", result)
				}
				want := map[string]any{diagnostic.ResultDetailTTFBPhaseMS: float64(ttfb / time.Millisecond)}
				if mode != "redirect_reused" {
					want[diagnostic.ResultDetailDNSPhaseMS] = float64(2)
					want[diagnostic.ResultDetailConnectPhaseMS] = float64(4)
					if kind == diagnostic.KindHTTPS {
						want[diagnostic.ResultDetailTLSPhaseMS] = float64(6)
					}
				}
				if mode == "redirect_unobserved" {
					if _, present := result.Details[diagnostic.ResultDetailStageTiming]; present {
						t.Fatalf("unobserved final exchange inherited earlier timing: %+v", result)
					}
				} else if got := result.Details[diagnostic.ResultDetailStageTiming]; !reflect.DeepEqual(got, want) {
					t.Errorf("final exchange timing=%v, want %v", got, want)
				}
				slow := false
				for _, finding := range report.Analysis.Findings {
					slow = slow || finding.Code == diagnostic.FindingHTTPSlowServerResponse
				}
				if slow != (mode == "ordinary_slow") {
					t.Errorf("slow-server finding=%t, mode=%s", slow, mode)
				}
			})
		}
	}
}

func TestAPI01RedirectPoliciesPreserveFinalResponseTiming(t *testing.T) {
	for _, mode := range []string{"caller_stop", "redirect_limit", "caller_error", "tls_downgrade"} {
		t.Run(mode, func(t *testing.T) {
			clock := &api01Clock{time: fixtureTime}
			calls, configuredChecks := 0, 0
			bodies := []*api01RedirectBody{}
			client := &http.Client{
				CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
					configuredChecks++
					if mode == "caller_stop" {
						return http.ErrUseLastResponse
					}
					if mode == "caller_error" {
						return errors.New("caller rejected redirect")
					}
					return nil
				},
				Transport: api01RoundTrip(func(r *http.Request) (*http.Response, error) {
					calls++
					trace := httptrace.ContextClientTrace(r.Context())
					trace.WroteRequest(httptrace.WroteRequestInfo{})
					clock.advance(time.Duration(calls) * 10 * time.Millisecond)
					trace.GotFirstResponseByte()
					response := api01Response(r, http.StatusFound)
					response.Header.Set("Location", "/next")
					if mode == "tls_downgrade" {
						response.TLS = &tls.ConnectionState{Version: tls.VersionTLS13, CipherSuite: tls.TLS_AES_128_GCM_SHA256}
						response.Header.Set("Location", "http://other.example.test/next")
					}
					body := &api01RedirectBody{clock: clock}
					bodies = append(bodies, body)
					response.Body, response.ContentLength = body, 1
					return response, nil
				}),
			}
			var checker diagnostic.Checker = diagnostic.HTTPChecker{Client: client, Now: clock.now}
			address := "http://first.example.test/start"
			if mode == "tls_downgrade" {
				checker = diagnostic.HTTPSChecker{Client: client, Now: clock.now}
				address = "https://first.example.test/start"
			}
			report := api01Report(t, checker, address)
			wantCalls, wantChecks := 1, 1
			if mode == "redirect_limit" {
				wantCalls, wantChecks = 5, 4
			} else if mode == "tls_downgrade" {
				wantChecks = 0
			}
			if calls != wantCalls || configuredChecks != wantChecks {
				t.Fatalf("redirect policy changed: requests=%d checks=%d, want %d/%d", calls, configuredChecks, wantCalls, wantChecks)
			}
			for i, body := range bodies {
				if !body.read || !body.closed {
					t.Errorf("response %d body ownership changed: %+v", i, body)
				}
			}
			result := report.Results[0]
			wantError := "unexpected_status"
			if mode == "tls_downgrade" {
				wantError = "tls_downgrade"
			} else if mode == "caller_error" {
				wantError = "connection_failed"
			}
			if result.Status != diagnostic.StatusUnreachable || result.ErrorCode != wantError {
				t.Fatalf("redirect outcome changed: %+v", result)
			}
			if wantError == "unexpected_status" {
				want := map[string]any{diagnostic.ResultDetailTTFBPhaseMS: float64(wantCalls * 10)}
				if got := result.Details[diagnostic.ResultDetailStageTiming]; !reflect.DeepEqual(got, want) {
					t.Errorf("stopped redirect must retain last response timing: %v, want %v", got, want)
				}
			} else if _, present := result.Details[diagnostic.ResultDetailStageTiming]; present {
				t.Errorf("failed redirect published partial timing: %+v", result)
			}
		})
	}
}

func TestAPI01LoopbackRedirectReusesConnectionWithoutInventingSetup(t *testing.T) {
	for _, kind := range []diagnostic.Kind{diagnostic.KindHTTP, diagnostic.KindHTTPS} {
		t.Run(string(kind), func(t *testing.T) {
			peers := make(chan string, 2)
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				peers <- r.RemoteAddr
				if r.URL.Path == "/redirect" {
					http.Redirect(w, r, "/final", http.StatusFound)
					return
				}
				_, _ = io.WriteString(w, "ok")
			})
			var server *httptest.Server
			var checker diagnostic.Checker
			if kind == diagnostic.KindHTTPS {
				server = httptest.NewTLSServer(handler)
				checker = diagnostic.HTTPSChecker{Client: server.Client()}
			} else {
				server = httptest.NewServer(handler)
				checker = diagnostic.HTTPChecker{Client: server.Client()}
			}
			t.Cleanup(server.Close)
			report := api01Report(t, checker, server.URL+"/redirect")
			if len(peers) != 2 {
				t.Fatalf("redirect did not reach both exchanges: %d requests", len(peers))
			}
			if first, final := <-peers, <-peers; first != final {
				t.Fatalf("loopback control did not reuse its connection: %s -> %s", first, final)
			}
			result := report.Results[0]
			block, ok := result.Details[diagnostic.ResultDetailStageTiming].(map[string]any)
			if result.Status != diagnostic.StatusHealthy || !ok || len(block) != 1 || block[diagnostic.ResultDetailTTFBPhaseMS] == nil {
				t.Fatalf("reused final response must carry only measured TTFB: %+v", result)
			}
		})
	}
}

func TestAPI01RedirectFinalExchangeTiming(t *testing.T) {
	for _, test := range []struct {
		name        string
		location    string
		preparation time.Duration
	}{
		{"same_host_body", "/final", 0},
		{"other_host_body", "http://other.example.test/final", 0},
		{"same_host_preparation", "/final", 300 * time.Millisecond},
		{"other_host_preparation", "http://other.example.test/final", 300 * time.Millisecond},
	} {
		t.Run(test.name, func(t *testing.T) {
			clock := &api01Clock{time: fixtureTime}
			body := &api01RedirectBody{clock: clock}
			calls, redirectChecks := 0, 0
			client := &http.Client{
				CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
					redirectChecks++
					// Redirect preparation is not final-response TTFB either.
					clock.advance(test.preparation)
					return nil
				},
				Transport: api01RoundTrip(func(r *http.Request) (*http.Response, error) {
					calls++
					trace := httptrace.ContextClientTrace(r.Context())
					trace.WroteRequest(httptrace.WroteRequestInfo{})
					clock.advance(10 * time.Millisecond)
					trace.GotFirstResponseByte()
					response := api01Response(r, http.StatusOK)
					if calls == 1 {
						response.StatusCode = http.StatusFound
						response.Header.Set("Location", test.location)
						response.Body, response.ContentLength = body, 1
					}
					return response, nil
				}),
			}
			report := api01Report(t, diagnostic.HTTPChecker{Client: client, Now: clock.now}, "http://first.example.test/redirect")
			if calls != 2 || redirectChecks != 1 || !body.read || !body.closed {
				t.Fatalf("redirect/body path not exercised: calls=%d checks=%d body=%+v", calls, redirectChecks, body)
			}
			result := report.Results[0]
			if result.Status != diagnostic.StatusHealthy || result.Details["status_code"] != float64(200) {
				t.Fatalf("final response lost: %+v", result)
			}
			want := map[string]any{diagnostic.ResultDetailTTFBPhaseMS: float64(10)}
			if got := result.Details[diagnostic.ResultDetailStageTiming]; !reflect.DeepEqual(got, want) {
				t.Errorf("final exchange timing=%v, want %v (exclude redirect body/preparation)", got, want)
			}
			for _, finding := range report.Analysis.Findings {
				if finding.Code == diagnostic.FindingHTTPSlowServerResponse {
					t.Errorf("redirect body/preparation became a slow-server finding: %+v", finding)
				}
			}
		})
	}
}
