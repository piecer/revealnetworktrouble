package diagnostic

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

func TestTLSExpiryCanonicalOrigins(t *testing.T) {
	good := []string{"https://example.org", "https://xn--bcher-kva.example:8443", "https://[::1]", "https://127.0.0.1:4430"}
	if _, err := NewTLSExpiryBatch(good); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"", "example.org", "http://example.org", "https://EXAMPLE.org", "https://@example.org", "https://user:pw@example.org", "https://example.org?", "https://example.org#", "https://example.org/", "https://example.org/path", "https://a_b", "https://.bad", "https://a..b", "https://bad-", "https://example.org:443", "https://example.org:0", "https://example.org:0001", "https://example.org:65536", "https://[::1%25eth0]", "https://[::ffff:127.0.0.1]", "https://127.1", "https://a\nb"} {
		if _, err := NewTLSExpiryBatch([]string{bad}); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}
	for _, bad := range [][]string{nil, {good[0], good[0]}, make([]string, 21)} {
		if _, err := NewTLSExpiryBatch(bad); err == nil {
			t.Error("accepted invalid batch")
		}
	}
}

func TestTLSExpiryRealHandshake(t *testing.T) {
	now := time.Date(2031, 1, 2, 0, 0, 0, 0, time.UTC)
	cert, roots, leaf := newTLSCertificateFixture(t, now, now.Add(7*24*time.Hour))
	var requests atomic.Int32
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { requests.Add(1) }))
	server.TLS = &tls.Config{Certificates: []tls.Certificate{cert}}
	server.StartTLS()
	defer server.Close()
	dial := dialFunc(func(ctx context.Context, network, address string) (net.Conn, error) {
		if address != tlsTestServerName+":443" && address != "wrong.test:8443" {
			t.Errorf("unexpected target %q", address)
		}
		return (&net.Dialer{}).DialContext(ctx, network, server.Listener.Addr().String())
	})
	for _, tc := range []struct {
		at      time.Time
		host    string
		roots   *x509.CertPool
		code    string
		visible bool
	}{
		{now, tlsTestServerName, roots, "", true},
		{leaf.NotAfter, tlsTestServerName, roots, "tls_certificate_expired", true},
		{now.Add(-time.Second), tlsTestServerName, roots, "tls_certificate_not_yet_valid", true},
		{now, "wrong.test:8443", roots, "tls_hostname_mismatch", false},
		{now, tlsTestServerName, x509.NewCertPool(), "tls_untrusted", false},
	} {
		address := "https://" + tc.host
		batch, err := NewTLSExpiryBatch([]string{address})
		if err != nil {
			t.Fatal(err)
		}
		r := NewRunnerWithClock(func() time.Time { return tc.at })
		response := batch.check(context.Background(), r, dial, tc.roots)
		row := response.Results[0]
		if row.Address != address || row.ErrorCode != tc.code || (row.ExpiresAt != "") != tc.visible || (tc.visible && row.ExpiresAt != "2031-01-09T00:00:00.000Z") {
			t.Errorf("%s: %+v", tc.code, row)
		}
	}
	if requests.Load() != 0 {
		t.Error("certificate checks must not issue HTTP requests")
	}
}

func TestTLSExpiryCancellationAndPolicy(t *testing.T) {
	batch, err := NewTLSExpiryBatch([]string{"https://[::1]", "https://127.0.0.1"})
	if err != nil {
		t.Fatal(err)
	}
	r := NewRunner()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	for _, row := range batch.Check(ctx, r, false).Results {
		if row.ErrorCode != "cancelled" {
			t.Fatalf("%+v", row)
		}
	}
	for _, row := range batch.Check(context.Background(), r, true).Results {
		if row.ErrorCode != "network_policy_blocked" {
			t.Fatalf("%+v", row)
		}
	}
}

func TestTLSExpirySharesWorkerCapacityUntilCancellationDrains(t *testing.T) {
	supervisor, err := NewCheckerSupervisor(1)
	if err != nil {
		t.Fatal(err)
	}
	batch, err := NewTLSExpiryBatch([]string{"https://a.test"})
	if err != nil {
		t.Fatal(err)
	}
	r := NewRunnerWithSupervisor(supervisor)
	entered := make(chan struct{})
	release := make(chan struct{})
	dial := dialFunc(func(ctx context.Context, _, _ string) (net.Conn, error) {
		close(entered)
		<-ctx.Done()
		<-release
		return nil, ctx.Err()
	})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan TLSExpiryResponse, 1)
	go func() { done <- batch.check(ctx, r, dial, nil) }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("dial never entered")
	}
	cancel()
	select {
	case got := <-done:
		if got.Results[0].ErrorCode != "cancelled" {
			t.Errorf("cancelled check: %+v", got)
		}
	case <-time.After(3 * time.Second):
		close(release)
		t.Fatal("cancellation did not return")
	}
	if lease := supervisor.acquire(); lease != nil {
		supervisor.release(lease)
		t.Error("released capacity before worker exit")
	}
	close(release)
	drain, stop := context.WithTimeout(context.Background(), 3*time.Second)
	defer stop()
	if remaining := supervisor.Shutdown(drain); remaining != 0 {
		t.Fatalf("%d workers not released", remaining)
	}
}
