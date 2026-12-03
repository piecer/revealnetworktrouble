package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/api"
	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

// The protocol fixture is loopback-only. The production stdlib resolver still
// parses the real DNS packets; no report/comparison/analysis output is injected.
func dnsWitnessEndpoint(t *testing.T, answer byte, fail bool) (string, *atomic.Int32) {
	t.Helper()
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	calls := &atomic.Int32{}
	go func() {
		defer close(done)
		buf := make([]byte, 4096)
		for {
			n, peer, err := conn.ReadFrom(buf)
			if err != nil {
				return
			}
			q := buf[:n]
			if len(q) < 17 {
				continue
			}
			end := 12
			for end < len(q) && q[end] != 0 {
				end += 1 + int(q[end])
			}
			end += 5
			if end > len(q) {
				continue
			}
			calls.Add(1)
			if answer == 0 && !fail {
				continue
			} // Deliberately silent timeout fixture.
			typ := binary.BigEndian.Uint16(q[end-4 : end-2])
			reply := append([]byte{}, q[:end]...)
			binary.BigEndian.PutUint16(reply[2:4], 0x8180)
			binary.BigEndian.PutUint16(reply[6:8], 0)
			binary.BigEndian.PutUint16(reply[8:10], 0)
			binary.BigEndian.PutUint16(reply[10:12], 0)
			if fail {
				binary.BigEndian.PutUint16(reply[2:4], 0x8182)
			} else if typ == 1 {
				binary.BigEndian.PutUint16(reply[6:8], 1)
				reply = append(reply, 0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 8, 8, 8, answer)
			}
			_, _ = conn.WriteTo(reply, peer)
		}
	}()
	t.Cleanup(func() { _ = conn.Close(); <-done })
	return conn.LocalAddr().String(), calls
}

func TestDNSConfiguredAPIWebWitness(t *testing.T) {
	for _, tc := range []struct {
		name         string
		answer       byte
		fail, optout bool
	}{
		{name: "match", answer: 8}, {name: "diverge", answer: 9}, {name: "reference_gap", fail: true}, {name: "optout", answer: 9, optout: true}, {name: "reference_timeout"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			system, systemCalls := dnsWitnessEndpoint(t, 8, false)
			reference, calls := dnsWitnessEndpoint(t, tc.answer, tc.fail)
			config, err := loadRuntimeConfig(func(key string) string {
				if key == "CHECKNETWORK_DNS_REFERENCE" && !tc.optout {
					return reference
				}
				return ""
			})
			if err != nil {
				t.Fatal(err)
			}
			checkers := config.buildCheckers(nil, nil, nil)
			dns := checkers[0].(diagnostic.DNSChecker)
			dns.Resolver = &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, system)
			}}
			supervisor, err := diagnostic.NewCheckerSupervisor(1)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				if s := supervisor.ShutdownSnapshot(ctx); s.Active != 0 {
					t.Errorf("checker leak: %+v", s)
				}
			})
			runner := newProductionRunner(supervisor, dns)
			handler, err := api.NewServerWithConfig(runner, slog.New(slog.NewTextHandler(io.Discard, nil)), "dns-witness", config.server)
			if err != nil {
				t.Fatal(err)
			}
			response := httptest.NewRecorder()
			request := httptest.NewRequest(http.MethodPost, "/api/v1/reports", strings.NewReader(`{"targets":[{"kind":"dns","address":"witness.test."}],"timeout_ms":2000}`))
			handler.ServeHTTP(response, request)
			if response.Code != http.StatusOK {
				t.Fatalf("API status %d: %s", response.Code, response.Body.String())
			}
			var report diagnostic.Report
			if err := json.Unmarshal(response.Body.Bytes(), &report); err != nil {
				t.Fatal(err)
			}
			if len(report.Results) != 1 || report.Results[0].Status != diagnostic.StatusHealthy {
				t.Fatalf("base changed: %+v", report)
			}
			wantSystemCalls := int32(3) // Base A + AAAA, then comparison A only.
			if tc.optout {
				wantSystemCalls = 2
			}
			if systemCalls.Load() != wantSystemCalls {
				t.Fatalf("system lookup work = %d, want %d", systemCalls.Load(), wantSystemCalls)
			}
			gap := tc.fail || tc.name == "reference_timeout"
			block, exists := report.Results[0].Details["resolver_comparison"]
			if tc.optout {
				if exists || calls.Load() != 0 {
					t.Fatalf("optout added work: %v %d", block, calls.Load())
				}
			} else {
				if !exists || calls.Load() == 0 {
					t.Fatalf("not production reference evidence: %v %d", block, calls.Load())
				}
				want := map[string]any{"comparable": !gap, "match": tc.name == "match", "only_system": []any{}, "only_reference": []any{}, "gap_side": ""}
				if tc.name == "diverge" {
					want["only_system"] = []any{"8.8.8.8"}
					want["only_reference"] = []any{"8.8.8.9"}
				}
				if gap {
					want["gap_side"] = "reference"
				}
				if !reflect.DeepEqual(block, want) {
					t.Fatalf("wire shape/verdict: got %+v want %+v", block, want)
				}
			}
			// Feed the exact API response bytes into the unchanged shipped normalizer.
			// Node is optional for ordinary Go-only environments, but this focused gate
			// must actually run in the full Web development/CI environment.
			node, err := exec.LookPath("node")
			if err != nil {
				t.Skip("Node unavailable; API producer passed, Web witness requires Node")
			}
			module, err := filepath.Abs("../../frontend/state.js")
			if err != nil {
				t.Fatal(err)
			}
			script := `import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const {normalizeReport}=await import(pathToFileURL(process.argv[1]));
const report=normalizeReport(JSON.parse(readFileSync(0,'utf8')));
const scenario=process.argv[2];
assert.equal(report.results[0].status,'healthy');
const comparison=report.results[0].details.resolver_comparison;
assert.equal(report.analysis.findings.some(f=>f.code==='local_resolver_divergence'),scenario==='diverge');
assert.equal(report.analysis.coverage.limitations.some(i=>i.signal==='resolver_comparison'),scenario==='reference_gap'||scenario==='reference_timeout');
if(scenario==='optout') assert.equal(comparison,undefined);
else { assert.deepEqual(Object.keys(comparison).sort(),['comparable','gap_side','match','only_reference','only_system']);
assert.ok(Array.isArray(comparison.only_system));assert.ok(Array.isArray(comparison.only_reference)); }
console.log('DNS_API_WEB_WITNESS_OK '+scenario);`
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, node, "--input-type=module", "-e", script, module, tc.name)
			cmd.Stdin = bytes.NewReader(response.Body.Bytes())
			out, err := cmd.CombinedOutput()
			if err != nil {
				t.Fatalf("Web rejected actual producer bytes: %v\n%s\n%s", err, out, response.Body.String())
			}
			t.Log(strings.TrimSpace(string(out)))
		})
	}
}
