package diagnostic

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sync/atomic"
	"syscall"
	"testing"
)

func TestFamilyComparisonDoesNotDiscardIPv6Zone(t *testing.T) {
	target := Target{Kind: KindTCP, Address: "[fe80::1%eth0]:443", CompareFamilies: true}
	var dialed string
	checker := TCPChecker{Dialer: contextDialFunc(func(ctx context.Context, network, address string) (net.Conn, error) {
		dialed = address
		return nil, errors.New("end of local test")
	})}
	checker.Check(context.Background(), target)
	if dialed != target.Address {
		t.Fatalf("scoped TCP endpoint changed: got %q, want %q", dialed, target.Address)
	}
}

func TestFamilyComparisonResolutionErrors(t *testing.T) {
	for _, tc := range []struct {
		err           error
		code, message string
	}{
		{context.DeadlineExceeded, "timeout", context.DeadlineExceeded.Error()},
		{context.Canceled, "cancelled", context.Canceled.Error()},
		{&net.DNSError{IsTimeout: true}, "timeout", context.DeadlineExceeded.Error()},
		{errors.New("lookup failed"), "connection_failed", "no usable TCP address set"},
	} {
		p := NewNetworkPolicy(dnsBaseFunc(func(context.Context, string) ([]net.IPAddr, error) {
			return nil, fmt.Errorf("private resolver message: %w", tc.err)
		}), nil)
		got := (TCPChecker{Policy: p}).Check(context.Background(), Target{Kind: KindTCP, Address: "service.test:443", CompareFamilies: true})
		if got.ErrorCode != tc.code || got.Message != tc.message || got.families != nil {
			t.Errorf("%T: got %q %q; want %q %q and no observations", tc.err, got.ErrorCode, got.Message, tc.code, tc.message)
		}
	}
}

func TestFamilyComparisonPolicyAndObservations(t *testing.T) {
	for _, tc := range []struct {
		name, extra, outcome string
		calls                int32
	}{
		{"single", "", "absent", 1},
		{"mixed", "2606:4700:4700::1111", "failed", 2},
		{"transport timeout", "2606:4700:4700::1111", "timeout", 2},
		{"prohibited", "::1", "", 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var calls, lookups atomic.Int32
			p := NewNetworkPolicy(dnsBaseFunc(func(context.Context, string) ([]net.IPAddr, error) {
				lookups.Add(1)
				ips := []net.IPAddr{{IP: net.ParseIP("8.8.8.8")}}
				if tc.extra != "" {
					ips = append(ips, net.IPAddr{IP: net.ParseIP(tc.extra)})
				}
				return ips, nil
			}), contextDialFunc(func(ctx context.Context, network, address string) (net.Conn, error) {
				calls.Add(1)
				if network == "tcp6" && address == "[2606:4700:4700::1111]:443" {
					if tc.name == "transport timeout" {
						return nil, &net.OpError{Op: "dial", Net: network, Err: syscall.ETIMEDOUT}
					}
					return nil, errors.New("private failure text")
				}
				if address != "8.8.8.8:443" || network != "tcp4" {
					t.Errorf("unexpected dial %q %q", network, address)
				}
				conn, peer := net.Pipe()
				peer.Close()
				return conn, nil
			}))
			var req Request
			if err := json.Unmarshal([]byte(`{"targets":[{"kind":"tcp","address":"service.test:443","compare_families":true}]}`), &req); err != nil {
				t.Fatal(err)
			}
			report, err := NewRunner(TCPChecker{Policy: p}).Run(context.Background(), req)
			if err != nil || calls.Load() != tc.calls || lookups.Load() != 1 {
				t.Fatalf("calls=%d lookups=%d err=%v", calls.Load(), lookups.Load(), err)
			}
			if tc.calls == 0 {
				if report.Results[0].ErrorCode != "network_policy_blocked" {
					t.Fatal(report)
				}
				return
			}
			wire, err := json.Marshal(report)
			if err != nil {
				t.Fatal(err)
			}
			type observation struct {
				Outcome string `json:"outcome"`
				Latency *int64 `json:"latency_ms"`
			}
			var got struct {
				Rows []struct{ IPv4, IPv6 observation } `json:"family_comparisons"`
			}
			if err := json.Unmarshal(wire, &got); err != nil || report.Status != StatusHealthy || len(got.Rows) != 1 || got.Rows[0].IPv4.Outcome != "connected" || got.Rows[0].IPv4.Latency == nil || got.Rows[0].IPv6.Outcome != tc.outcome || got.Rows[0].IPv6.Latency != nil {
				t.Fatalf("comparison: %s", wire)
			}
		})
	}
}
