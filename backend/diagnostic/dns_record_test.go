package diagnostic

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"net"
	"testing"
	"time"
)

func TestRecordRequiresExplicitSelectionAndAdmittedTarget(t *testing.T) {
	endpoint, calls := wireFixture(t, nil)
	ref, err := NewDNSReference(endpoint, false)
	if err != nil {
		t.Fatal(err)
	}
	checker := DNSChecker{Policy: dnsBasePolicy(), Reference: ref}
	runner := NewRunner(checker, TCPChecker{})
	for _, target := range []Target{
		{Kind: KindDNS, Address: "name.test", DNSRecord: "ANY"},
		{Kind: KindDNS, Address: "127.0.0.1", DNSRecord: "A"},
		{Kind: KindTCP, Address: "name.test:80", DNSRecord: "NS"},
	} {
		if runner.Validate(Request{Targets: []Target{target}}) == nil {
			t.Fatal("invalid selection accepted")
		}
	}
	checker.Policy = NewNetworkPolicy(dnsBaseFunc(func(context.Context, string) ([]net.IPAddr, error) {
		return []net.IPAddr{{IP: net.ParseIP("127.0.0.1")}}, nil
	}), nil)
	target := Target{Address: "name.test", Kind: KindDNS, DNSRecord: "A"}
	blocked := checker.Check(context.Background(), target)
	if blocked.ErrorCode != "network_policy_blocked" || calls.Load() != 0 || blocked.dnsRecord.Outcome != "skipped" {
		t.Fatal("reference must not run after policy denial")
	}
	result := (DNSChecker{Policy: dnsBasePolicy()}).Check(context.Background(), target)
	if result.dnsRecord.Outcome != "not_configured" || result.dnsRecord.LatencyMS != nil {
		t.Fatal("no implicit third party or synthetic measurement")
	}
}

func TestSelectedRecordUsesConfiguredResolverInterface(t *testing.T) {
	for _, tc := range []struct {
		answers []string
		outcome string
		count   int
	}{
		{[]string{"8.8.8.8"}, "answered", 1},
		{[]string{}, "no_data", 0},
		{[]string{"invalid"}, "unavailable", 0},
		{make([]string, 65), "unavailable", 0},
	} {
		calls := 0
		reference := dnsRecordsFunc(func(ctx context.Context, host, record string) ([]string, error) {
			calls++
			if host != "example.test" || record != "A" {
				t.Fatal("unexpected reference question")
			}
			return tc.answers, nil
		})
		checker := DNSChecker{Policy: dnsBasePolicy(), Reference: reference}
		got := checker.Check(context.Background(), Target{Kind: KindDNS, Address: "example.test", DNSRecord: "A"})
		if calls != 1 || got.dnsRecord == nil || got.dnsRecord.Outcome != tc.outcome || got.dnsRecord.Count != tc.count || got.dnsRecord.LatencyMS == nil {
			t.Errorf("calls=%d observation=%+v, want %s", calls, got.dnsRecord, tc.outcome)
		}
	}
}

func TestSelectedDNSRecord(t *testing.T) {
	for _, tc := range []struct {
		name, kind, outcome string
		typ, rcode          byte
		data                []byte
	}{
		{"mail", "MX", "answered", 15, 0, []byte{0, 1, 2, 'm', 'x', 0}},
		{"text", "TXT", "answered", 16, 0, []byte{2, 'o', 'k'}},
		{"nameserver", "NS", "answered", 2, 0, []byte{2, 'n', 's', 0}},
		{"alias", "CNAME", "answered", 5, 0, []byte{1, 'c', 0}},
		{"missing", "A", "nxdomain", 1, 3, nil},
		{"failed", "A", "servfail", 1, 2, nil},
		{"empty", "TXT", "no_data", 16, 0, nil},
		{"broken", "TXT", "unavailable", 16, 0, []byte{5, 'o'}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c, err := net.ListenPacket("udp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			defer func() { c.Close(); <-done }()
			go func() {
				defer close(done)
				packet := make([]byte, 512)
				n, peer, err := c.ReadFrom(packet)
				if err != nil || n < 17 {
					return
				}
				if binary.BigEndian.Uint16(packet[n-4:]) != uint16(tc.typ) {
					t.Errorf("wrong question: %v", packet[n-4:])
				}
				packet[2], packet[3] = 0x81, 0x80|tc.rcode
				reply := packet[:n]
				if tc.data != nil {
					reply[7] = 1
					reply = append(reply, 0xc0, 12, 0, tc.typ, 0, 1, 0, 0, 0, 10, 0, byte(len(tc.data)))
					reply = append(reply, tc.data...)
				}
				_, _ = c.WriteTo(reply, peer)
			}()
			ref, err := NewDNSReference(c.LocalAddr().String(), false)
			if err != nil {
				t.Fatal(err)
			}
			var req Request
			if err := json.Unmarshal([]byte(`{"targets":[{"kind":"dns","address":"example.test","dns_record":"`+tc.kind+`"}]}`), &req); err != nil {
				t.Fatal(err)
			}
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			report, err := NewRunner(DNSChecker{Policy: dnsBasePolicy(), Reference: ref}).Run(ctx, req)
			if err != nil || report.Status != StatusHealthy {
				t.Fatalf("primary changed: %+v %v", report, err)
			}
			wire, err := json.Marshal(report)
			if err != nil {
				t.Fatal(err)
			}
			var got struct {
				Rows []struct {
					Record string `json:"record"`
					Status string `json:"outcome"`
					Count  int    `json:"count"`
				} `json:"dns_records"`
			}
			if err := json.Unmarshal(wire, &got); err != nil || len(got.Rows) != 1 || got.Rows[0].Status != tc.outcome || got.Rows[0].Record != tc.kind || (got.Rows[0].Count == 1) != (tc.outcome == "answered") {
				t.Fatalf("record observation: %+v %v", got, err)
			}
		})
	}
}
