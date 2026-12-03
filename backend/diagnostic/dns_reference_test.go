package diagnostic

import (
	"context"
	"encoding/binary"
	"fmt"
	"net"
	"reflect"
	"sync/atomic"
	"testing"
	"time"
)

// This loopback server answers A only and counts unexpected query types.
func dnsLoopback(t *testing.T, answerCounts ...int) (string, *atomic.Int32, *atomic.Int32) {
	t.Helper()
	conn, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	queries, bad := &atomic.Int32{}, &atomic.Int32{}
	count := 1
	if len(answerCounts) != 0 {
		count = answerCounts[0]
	}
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
				bad.Add(1)
				continue
			}
			end := 12
			for end < len(q) && q[end] != 0 {
				end += 1 + int(q[end])
			}
			end += 5
			if end > len(q) {
				bad.Add(1)
				continue
			}
			typ := binary.BigEndian.Uint16(q[end-4 : end-2])
			queries.Add(1)
			if typ != 1 {
				bad.Add(1)
			}
			reply := append([]byte{}, q[:end]...)
			binary.BigEndian.PutUint16(reply[2:4], 0x8180)
			binary.BigEndian.PutUint16(reply[6:8], 0)
			binary.BigEndian.PutUint16(reply[8:10], 0)
			binary.BigEndian.PutUint16(reply[10:12], 0)
			if typ == 1 {
				binary.BigEndian.PutUint16(reply[6:8], uint16(count))
				for i := 0; i < count; i++ {
					reply = append(reply, 0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 8, 8, 8, 8)
				}
			}
			_, _ = conn.WriteTo(reply, peer)
		}
	}()
	t.Cleanup(func() { _ = conn.Close(); <-done })
	return conn.LocalAddr().String(), queries, bad
}

func TestDNSReferencePinnedLoopbackAOnly(t *testing.T) {
	endpoint, calls, bad := dnsLoopback(t)
	resolver, err := NewDNSReference(endpoint, false)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	answers, err := resolver.LookupType(ctx, "reference.test.", "A")
	if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.8"}) || calls.Load() != 1 || bad.Load() != 0 {
		t.Fatalf("answers=%v err=%v calls=%d wrong=%d", answers, err, calls.Load(), bad.Load())
	}
	for _, typ := range []string{"AAAA", "MX", "TXT", "CNAME", "NS", "SOA"} {
		if _, err := resolver.LookupType(ctx, "reference.test.", typ); err == nil {
			t.Fatalf("unsupported %s admitted", typ)
		}
	}
	if calls.Load() != 1 {
		t.Fatal("unsupported type caused network query")
	}
}

func TestDNSReferenceRawAnswerCap(t *testing.T) {
	for _, count := range []int{0, 64, 65} {
		t.Run(fmt.Sprint(count), func(t *testing.T) {
			endpoint, _, _ := dnsLoopback(t, count)
			resolver, err := NewDNSReference(endpoint, false)
			if err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			answers, err := resolver.LookupType(ctx, "cap.test.", "A")
			if count == 64 {
				if err != nil || len(answers) != 64 {
					t.Fatalf("complete raw answer count lost: %d %v", len(answers), err)
				}
			} else if err == nil {
				t.Fatalf("unusable count accepted: %d %+v", count, answers)
			}
		})
	}
}

func TestDNSComparisonStrictSystemResolver(t *testing.T) {
	endpoint, queries, _ := dnsLoopback(t)
	dial := func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, endpoint)
	}
	injected := &net.Resolver{Dial: dial}
	for _, checker := range []DNSChecker{{Resolver: injected}, {Policy: NewNetworkPolicy(injected, nil)}, {}} {
		resolver := checker.systemRecordResolver().(*aRecordResolver).resolver
		if resolver == injected || resolver == net.DefaultResolver || !resolver.PreferGo || !resolver.StrictErrors {
			t.Fatal("comparison must use separate strict resolver")
		}
		if checker.Resolver != nil || checker.Policy != nil {
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			answers, err := checker.systemRecordResolver().LookupType(ctx, "system.test.", "A")
			cancel()
			if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.8"}) {
				t.Fatalf("injected transport lost: %v %v", answers, err)
			}
		}
	}
	if injected.PreferGo || injected.StrictErrors {
		t.Fatal("base resolver mutated")
	}
	if queries.Load() != 2 {
		t.Fatalf("queries=%d", queries.Load())
	}
	checker := DNSChecker{Resolver: injected, Reference: dnsRecordsFunc(func(context.Context, string, string) ([]string, error) { return []string{"8.8.8.8"}, nil })}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	result := checker.Check(ctx, Target{Address: "checker.test."})
	if result.Status != StatusHealthy || result.Details["resolver_comparison"].(map[string]any)["match"] != true {
		t.Fatalf("default comparison not connected: %+v", result)
	}
}

func TestDNSComparisonUsesActivePolicyResolver(t *testing.T) {
	endpoint, queries, _ := dnsLoopback(t)
	active := &net.Resolver{Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, endpoint)
	}}
	ignoredCalls := 0
	ignored := &net.Resolver{Dial: func(context.Context, string, string) (net.Conn, error) {
		ignoredCalls++
		return nil, fmt.Errorf("inactive resolver used")
	}}
	checker := DNSChecker{Resolver: ignored, Policy: NewNetworkPolicy(active, nil)}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	_, err := checker.systemRecordResolver().LookupType(ctx, "policy.test.", "A")
	if err != nil || queries.Load() != 1 || ignoredCalls != 0 {
		t.Fatalf("comparison must follow base policy resolver: %v queries=%d inactive=%d", err, queries.Load(), ignoredCalls)
	}
}

func TestDNSReferenceConfiguration(t *testing.T) {
	for _, value := range []string{"", " \t\n"} {
		resolver, err := NewDNSReference(value, false)
		if err != nil || resolver != nil {
			t.Fatalf("blank reference not disabled: %q %v %v", value, resolver, err)
		}
	}
	for _, value := range []string{"127.0.0.1:53", "8.8.8.8:1", "8.8.8.8:65535", "[2001:4860:4860::8888]:53"} {
		resolver, err := NewDNSReference(value, false)
		if err != nil || resolver == nil {
			t.Fatalf("literal endpoint rejected: %q %v", value, err)
		}
		adapter := resolver.(*dnsOnlyResolver)
		if adapter.endpoint != value {
			t.Fatal("reference must retain the literal endpoint exactly")
		}
	}
	for _, value := range []string{"localhost:53", "8.8.8.8", "8.8.8.8:0", "8.8.8.8:65536", "8.8.8.8:+53", "8.8.8.8:053", "[fe80::1%eth0]:53", "8.8.8.8:http", "8.8.8.8: 53", " 8.8.8.8:53 "} {
		if _, err := NewDNSReference(value, false); err == nil {
			t.Errorf("invalid endpoint accepted: %q", value)
		}
	}
	for _, value := range []string{"127.0.0.1:53", "10.0.0.1:53", "[::1]:53", "[fe80::1]:53", "[::ffff:127.0.0.1]:53", "192.0.2.1:53", "[2001:db8::1]:53"} {
		if _, err := NewDNSReference(value, true); err == nil {
			t.Errorf("public mode accepted nonpublic reference: %s", value)
		}
	}
	if _, err := NewDNSReference("8.8.8.8:53", true); err != nil {
		t.Fatal(err)
	} // Validation only; no traffic.
}
