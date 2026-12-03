package diagnostic

import (
	"context"
	"errors"
	"fmt"
	"net"
	"reflect"
	"testing"
	"time"
)

type dnsRecordsFunc func(context.Context, string, string) ([]string, error)

func (f dnsRecordsFunc) LookupType(ctx context.Context, host, typ string) ([]string, error) {
	return f(ctx, host, typ)
}

type dnsBaseFunc func(context.Context, string) ([]net.IPAddr, error)

func (f dnsBaseFunc) LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error) {
	return f(ctx, host)
}
func dnsBasePolicy() *NetworkPolicy {
	return NewNetworkPolicy(dnsBaseFunc(func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("8.8.8.8")}}, nil
	}), nil)
}
func TestDNSComparisonBoundedAnswers(t *testing.T) {
	sixtyFour := make([]string, 64)
	for i := range sixtyFour {
		sixtyFour[i] = fmt.Sprintf("8.8.8.%d", i+1)
	}
	for _, tc := range []struct {
		name    string
		answers []string
		err     error
		gap     bool
	}{
		{"empty", nil, nil, true},
		{"error", []string{"8.8.8.8"}, errors.New("partial"), true},
		{"invalid", []string{"bogus"}, nil, true},
		{"ipv6", []string{"2001:4860:4860::8888"}, nil, true},
		{"mapped", []string{"::ffff:8.8.8.8"}, nil, true},
		{"noncanonical", []string{"008.8.8.8"}, nil, true},
		{"duplicate_overlimit", append(make([]string, 0, 65), append(sixtyFour, "8.8.8.1")...), nil, true},
		{"at_limit", sixtyFour, nil, false},
		{"sorted_deduped", []string{"9.9.9.9", "1.1.1.1", "9.9.9.9"}, nil, false},
	} {
		for _, side := range []string{"system", "reference"} {
			t.Run(tc.name+"/"+side, func(t *testing.T) {
				calls := 0
				good := dnsRecordsFunc(func(context.Context, string, string) ([]string, error) { calls++; return []string{"8.8.8.8"}, nil })
				other := dnsRecordsFunc(func(context.Context, string, string) ([]string, error) { return tc.answers, tc.err })
				checker := DNSChecker{Policy: dnsBasePolicy(), ComparisonSystem: good, Reference: other}
				if side == "system" {
					checker.ComparisonSystem, checker.Reference = other, good
				}
				result := checker.Check(context.Background(), Target{Address: "example.test"})
				block := result.Details["resolver_comparison"].(map[string]any)
				if result.Status != StatusHealthy || len(block) != 5 {
					t.Fatalf("base or shape changed: %+v", result)
				}
				if tc.gap {
					if block["comparable"] != false || block["match"] != false || block["gap_side"] != side || !reflect.DeepEqual(block["only_system"], []string{}) || !reflect.DeepEqual(block["only_reference"], []string{}) {
						t.Fatalf("gap required: %+v", block)
					}
					if side == "system" && calls != 0 {
						t.Fatal("reference queried despite unusable system answers")
					}
				} else {
					if block["comparable"] != true || block["match"] != false || block["gap_side"] != "" {
						t.Fatalf("divergence expected: %+v", block)
					}
					if tc.name == "sorted_deduped" && !reflect.DeepEqual(block["only_"+side], []string{"1.1.1.1", "9.9.9.9"}) {
						t.Fatalf("not canonical set: %+v", block)
					}
				}
			})
		}
	}
}

func TestDNSComparisonSharedBudget(t *testing.T) {
	for _, budget := range []time.Duration{200 * time.Millisecond, 3 * time.Second} {
		t.Run(budget.String(), func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), budget)
			defer cancel()
			var first time.Time
			checker := DNSChecker{Policy: dnsBasePolicy()}
			checker.ComparisonSystem = dnsRecordsFunc(func(ctx context.Context, _, _ string) ([]string, error) {
				var ok bool
				first, ok = ctx.Deadline()
				if !ok {
					t.Fatal("comparison missing deadline")
				}
				remaining := time.Until(first)
				if remaining > 500*time.Millisecond || remaining > budget/2 {
					t.Fatalf("unbounded child deadline: %v", remaining)
				}
				return []string{"8.8.8.8"}, nil
			})
			checker.Reference = dnsRecordsFunc(func(ctx context.Context, _, _ string) ([]string, error) {
				deadline, _ := ctx.Deadline()
				if !deadline.Equal(first) {
					t.Fatal("deadline expanded for reference")
				}
				return []string{"8.8.8.8"}, nil
			})
			result := checker.Check(ctx, Target{Address: "example.test"})
			if result.Status != StatusHealthy {
				t.Fatalf("result %+v", result)
			}
		})
	}
}

func TestDNSComparisonCancellation(t *testing.T) {
	for _, stage := range []string{"before_system", "system", "reference", "system_timeout", "reference_timeout"} {
		t.Run(stage, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 80*time.Millisecond)
			defer cancel()
			calls := []string{}
			checker := DNSChecker{Policy: dnsBasePolicy()}
			lookup := func(side string) RecordResolver {
				return dnsRecordsFunc(func(ctx context.Context, _, _ string) ([]string, error) {
					calls = append(calls, side)
					if stage == side {
						cancel()
					}
					if stage == side+"_timeout" {
						<-ctx.Done()
					}
					// Even a resolver returning usable answers after expiry must not create a verdict.
					return []string{"8.8.8.8"}, nil
				})
			}
			checker.ComparisonSystem, checker.Reference = lookup("system"), lookup("reference")
			if stage == "before_system" {
				cancel()
			}
			result := checker.Check(ctx, Target{Address: "example.test"})
			gap := "system"
			wantCalls := []string{"system"}
			if stage == "before_system" {
				wantCalls = []string{}
			}
			if stage == "reference" || stage == "reference_timeout" {
				gap = "reference"
				wantCalls = append(wantCalls, "reference")
			}
			block := result.Details["resolver_comparison"].(map[string]any)
			if result.Status != StatusHealthy || block["comparable"] != false || block["gap_side"] != gap || !reflect.DeepEqual(calls, wantCalls) {
				t.Fatalf("stage %s result %+v calls %v", stage, result, calls)
			}
		})
	}
}

func TestDNSComparisonSkipsIneligibleTargets(t *testing.T) {
	for _, tc := range []struct {
		name, host string
		policy     *NetworkPolicy
	}{
		{"ipv4", "8.8.8.8", dnsBasePolicy()},
		{"ipv6", "2001:4860:4860::8888", dnsBasePolicy()},
		{"zoned_literal", "2001:4860:4860::8888%eth0", dnsBasePolicy()},
		{"public_blocked", "127.0.0.1", dnsBasePolicy()},
		{"public_blocked_name", "example.test", NewNetworkPolicy(dnsBaseFunc(func(context.Context, string) ([]net.IPAddr, error) {
			return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
		}), nil)},
		{"base_failed", "example.test", NewNetworkPolicy(dnsBaseFunc(func(context.Context, string) ([]net.IPAddr, error) { return nil, errors.New("lookup failed") }), nil)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			lookup := dnsRecordsFunc(func(context.Context, string, string) ([]string, error) { calls++; return []string{"8.8.8.8"}, nil })
			result := (DNSChecker{Policy: tc.policy, ComparisonSystem: lookup, Reference: lookup}).Check(context.Background(), Target{Address: tc.host})
			if calls != 0 || result.Details["resolver_comparison"] != nil {
				t.Fatalf("ineligible comparison %+v calls=%d", result, calls)
			}
			if (tc.name == "public_blocked" || tc.name == "public_blocked_name") && result.ErrorCode != "network_policy_blocked" {
				t.Fatalf("policy changed: %+v", result)
			}
		})
	}
}

func TestDNSComparisonMalformedWireIsGap(t *testing.T) {
	for _, side := range []string{"system", "reference"} {
		t.Run(side, func(t *testing.T) {
			malformed, malformedCalls := wireFixture(t, func(r []byte) []byte { r[7] = 2; return append(r, 0xc0) })
			good, goodCalls, _ := dnsLoopback(t)
			system, reference := good, malformed
			referenceCalls := malformedCalls
			if side == "system" {
				system, reference = malformed, good
				referenceCalls = goodCalls
			}
			ref, err := NewDNSReference(reference, false)
			if err != nil {
				t.Fatal(err)
			}
			checker := DNSChecker{Reference: ref, Resolver: &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, network, system)
			}}}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			result := checker.Check(ctx, Target{Address: "partial.test."})
			block, ok := result.Details["resolver_comparison"].(map[string]any)
			want := map[string]any{"comparable": false, "match": false, "gap_side": side, "only_system": []string{}, "only_reference": []string{}}
			if result.Status != StatusHealthy || !ok || !reflect.DeepEqual(block, want) {
				t.Fatalf("partial packet became verdict or changed primary: %+v", result)
			}
			if side == "system" && referenceCalls.Load() != 0 {
				t.Fatalf("reference queried after system gap: %d", referenceCalls.Load())
			}
			if side == "reference" && referenceCalls.Load() != 1 {
				t.Fatalf("reference not exercised: %d", referenceCalls.Load())
			}
		})
	}
}

func TestDNSComparisonSystemHostsReferenceDNS(t *testing.T) {
	system, systemCalls, _ := dnsLoopback(t)
	endpoint, referenceCalls := wireFixture(t, nil)
	ref, err := NewDNSReference(endpoint, false)
	if err != nil {
		t.Fatal(err)
	}
	checker := DNSChecker{Reference: ref, Resolver: &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, system)
	}}}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	result := checker.Check(ctx, Target{Address: "localhost"})
	block, ok := result.Details["resolver_comparison"].(map[string]any)
	want := map[string]any{"comparable": true, "match": false, "gap_side": "", "only_system": []string{"127.0.0.1"}, "only_reference": []string{"8.8.8.9"}}
	if result.Status != StatusHealthy || !ok || !reflect.DeepEqual(block, want) || systemCalls.Load() != 0 || referenceCalls.Load() != 1 {
		t.Fatalf("hosts/DNS independence lost: %+v system=%d reference=%d", result, systemCalls.Load(), referenceCalls.Load())
	}
}

func TestDNSComparisonOptIn(t *testing.T) {
	calls := 0
	lookup := dnsRecordsFunc(func(_ context.Context, host, typ string) ([]string, error) {
		calls++
		if host != "example.test" || typ != "A" {
			t.Fatalf("wrong question: %s %s", host, typ)
		}
		return []string{"8.8.8.8"}, nil
	})
	checker := DNSChecker{Policy: dnsBasePolicy(), ComparisonSystem: lookup}
	base := checker.Check(context.Background(), Target{Address: "example.test"})
	if calls != 0 || base.Details["resolver_comparison"] != nil {
		t.Fatalf("optout did work: %+v, %d", base, calls)
	}
	checker.Reference = lookup
	result := checker.Check(context.Background(), Target{Address: "example.test"})
	want := map[string]any{"comparable": true, "match": true, "only_system": []string{}, "only_reference": []string{}, "gap_side": ""}
	if result.Status != StatusHealthy || calls != 2 || !reflect.DeepEqual(result.Details["resolver_comparison"], want) {
		t.Fatalf("comparison: %+v calls=%d", result, calls)
	}
	delete(result.Details, "resolver_comparison")
	if !reflect.DeepEqual(base.Details, result.Details) {
		t.Fatalf("base details changed: %+v / %+v", base, result)
	}
}
