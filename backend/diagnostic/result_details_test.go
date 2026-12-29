package diagnostic

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"testing"
	"time"
)

func TestCheckerDetailWireCompatibility(t *testing.T) {
	cases := []struct {
		name string
		got  map[string]any
		want string
	}{
		{"dns", dnsDetails{addresses: []string{"1.2.3.4"}, comparison: &recordComparison{Comparable: true, Match: true}}.detailValue(),
			`{"addresses":["1.2.3.4"],"answer_count":1,"resolver_comparison":{"comparable":true,"gap_side":"","match":true,"only_reference":[],"only_system":[]}}`},
		{"tcp", tcpDetails{local: "local", remote: "remote"}.detailValue(), `{"local_address":"local","remote_address":"remote"}`},
		{"http", httpDetails{status: 503, expected: 200, protocol: "HTTP/1.1", phases: map[string]int64{"connect_ms": 0}}.detailValue(),
			`{"content_type":"","expected_status":200,"protocol":"HTTP/1.1","stage_timing":{"connect_ms":0},"status_code":503}`},
		{"service", greetingDetails{}.detailValue(), `{"verification_scope":"` + VerificationScopeServerGreeting + `"}`},
		{"trace", traceDetails{attempts: []TraceAttempt{}, counters: traceCounters{total: 1, executionFailed: 1, timedOut: 1}}.detailValue(),
			`{"attempts":[],"attempts_cancelled":0,"attempts_execution_failed":1,"attempts_failed":1,"attempts_reached":0,"attempts_timed_out":1,"attempts_total":1,"attempts_unreached":0}`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := json.Marshal(tc.got)
			if err != nil || string(got) != tc.want {
				t.Fatalf("detail wire = %s, %v; want %s", got, err, tc.want)
			}
		})
	}
}

func TestSharedTLSDetailWire(t *testing.T) {
	expires := time.Unix(86400, 0).UTC()
	state := &tls.ConnectionState{Version: tls.VersionTLS13, CipherSuite: tls.TLS_AES_128_GCM_SHA256,
		PeerCertificates: []*x509.Certificate{{NotAfter: expires}}}
	for _, details := range []map[string]any{(httpDetails{secure: state}).detailValue(), (greetingDetails{secure: state}).detailValue()} {
		if details[ResultDetailCertificateExpires] != expires || details[ResultDetailCertificateSubject] != "" ||
			details[ResultDetailTLSVersion] != tlsVersionName(state.Version) || details[ResultDetailCipherSuite] != tlsCipherSuiteName(state.CipherSuite) {
			t.Fatalf("lost handshake facts: %+v", details)
		}
	}
}
