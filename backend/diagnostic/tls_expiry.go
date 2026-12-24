package diagnostic

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const expiryTimestamp = "2006-01-02T15:04:05.000Z"

// TLSExpiryBatch contains validated origins, never HTTP paths or credentials.
type TLSExpiryBatch struct{ targets []Target }

type TLSExpiryResponse struct {
	CheckedAt string            `json:"checked_at"`
	Results   []TLSExpiryResult `json:"results"`
}

type TLSExpiryResult struct {
	Address   string `json:"address"`
	ExpiresAt string `json:"expires_at,omitempty"`
	ErrorCode string `json:"error_code,omitempty"`
}

func validTLSOrigin(site string) bool {
	u, err := url.Parse(site)
	if err != nil || u.User != nil || site != "https://"+u.Host {
		return false
	}
	host := u.Hostname()
	authority := host
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.Zone() != "" || ip.Is4In6() || ip.String() != host {
			return false
		}
		if ip.Is6() {
			authority = "[" + host + "]"
		}
	} else if !contextDNSName(host) || strings.Contains(host, "_") || strings.Trim(host, "0123456789.") == "" {
		return false
	}
	if port := u.Port(); port != "" {
		n, err := strconv.ParseUint(port, 10, 16)
		if err != nil || n == 0 || n == 443 || port[0] == '0' {
			return false
		}
		authority += ":" + port
	}
	return u.Host == authority
}

func NewTLSExpiryBatch(sites []string) (TLSExpiryBatch, error) {
	if len(sites) == 0 || len(sites) > MaxTargets {
		return TLSExpiryBatch{}, errors.New("invalid site count")
	}
	seen := make(map[string]bool, len(sites))
	batch := TLSExpiryBatch{targets: make([]Target, len(sites))}
	for i, site := range sites {
		if seen[site] || !validTLSOrigin(site) {
			return TLSExpiryBatch{}, errors.New("invalid or duplicate HTTPS origin")
		}
		seen[site] = true
		batch.targets[i] = Target{Kind: KindHTTPS, Address: site}
	}
	return batch, nil
}

// Keep a shared bound on outstanding public dials, including late completions.
var publicExpiryPolicy = NewNetworkPolicy(nil, nil)

func (b TLSExpiryBatch) Check(ctx context.Context, runner *Runner, public bool) TLSExpiryResponse {
	var dialer Dialer = &net.Dialer{}
	if public {
		dialer = publicExpiryPolicy
	}
	return b.check(ctx, runner, dialer, nil)
}

func (b TLSExpiryBatch) check(ctx context.Context, runner *Runner, dialer Dialer, roots *x509.CertPool) TLSExpiryResponse {
	now := frozenTLSVerificationTime(runner.now)
	// Use the same leases, deadlines and cancellation arbitration as diagnostics,
	// without replacing the HTTP checker or producing an HTTP report.
	worker := newRunner(runner.now, runner.supervisor, expiryChecker{dialer, roots, now})
	report := worker.runTargets(ctx, Request{Targets: b.targets})
	out := TLSExpiryResponse{CheckedAt: now.Format(expiryTimestamp), Results: make([]TLSExpiryResult, len(b.targets))}
	for i, result := range report.Results {
		expires, _ := result.Details[ResultDetailCertificateAfter].(string)
		out.Results[i] = TLSExpiryResult{Address: b.targets[i].Address, ExpiresAt: expires, ErrorCode: result.ErrorCode}
	}
	return out
}

type expiryChecker struct {
	dialer Dialer
	roots  *x509.CertPool
	now    time.Time
}

func (expiryChecker) Kind() Kind { return KindHTTPS }

func (c expiryChecker) Check(ctx context.Context, target Target) Result {
	u, _ := url.Parse(target.Address) // Only constructed by NewTLSExpiryBatch.
	port := u.Port()
	if port == "" {
		port = "443"
	}
	result := Result{Kind: KindHTTPS, Address: target.Address, Status: StatusUnreachable}
	raw, err := c.dialer.DialContext(ctx, "tcp", net.JoinHostPort(u.Hostname(), port))
	if err != nil {
		result.ErrorCode = "connection_failed"
		if errors.Is(err, ErrNetworkPolicyBlocked) {
			result.ErrorCode = "network_policy_blocked"
		}
		return result
	}
	defer raw.Close()
	config := &tls.Config{ServerName: u.Hostname(), RootCAs: c.roots, MinVersion: tls.VersionTLS12}
	configureTLSVerificationClock(config, c.now)
	conn := tls.Client(raw, config)
	var leaf *x509.Certificate
	if err := conn.HandshakeContext(ctx); err != nil {
		failure := classifyTLSFailure(err, c.now)
		result.ErrorCode = failure.errorCode
		if failure.details == nil {
			return result
		}
		// A chain validity error is not evidence of the leaf's expiration.
		var verification *tls.CertificateVerificationError
		var invalid x509.CertificateInvalidError
		if !errors.As(err, &verification) || len(verification.UnverifiedCertificates) == 0 ||
			!errors.As(verification.Err, &invalid) || !invalid.Cert.Equal(verification.UnverifiedCertificates[0]) {
			result.ErrorCode = ResultErrorTLSHandshakeFailed
			return result
		}
		leaf = invalid.Cert
	} else {
		leaf = conn.ConnectionState().PeerCertificates[0]
		result.Status = StatusHealthy
	}
	result.Details = map[string]any{ResultDetailCertificateAfter: leaf.NotAfter.UTC().Format(expiryTimestamp)}
	return result
}
