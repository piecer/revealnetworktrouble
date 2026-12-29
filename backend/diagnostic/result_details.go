package diagnostic

import "crypto/tls"

// Checkers construct typed observations. Only this boundary projects their
// fields into Result.Details, the public map also used by injected checkers.
// Do not cache a parallel typed copy: callers can replace or edit that map.
type dnsDetails struct {
	addresses  []string
	comparison *recordComparison
}

func (d dnsDetails) detailValue() map[string]any {
	out := map[string]any{"addresses": d.addresses, "answer_count": len(d.addresses)}
	if c := d.comparison; c != nil {
		out["resolver_comparison"] = map[string]any{
			"comparable": c.Comparable, "match": c.Match,
			"only_system":    append([]string{}, c.OnlySystem...),
			"only_reference": append([]string{}, c.OnlyReference...),
			"gap_side":       c.GapSide,
		}
	}
	return out
}

type tcpDetails struct{ local, remote string }

func (d tcpDetails) detailValue() map[string]any {
	return map[string]any{"local_address": d.local, "remote_address": d.remote}
}

type httpDetails struct {
	status, expected      int
	protocol, contentType string
	phases                map[string]int64
	secure                *tls.ConnectionState
}

func (d httpDetails) detailValue() map[string]any {
	out := map[string]any{
		"status_code": d.status, "expected_status": d.expected,
		"protocol": d.protocol, "content_type": d.contentType,
	}
	if len(d.phases) > 0 {
		block := make(map[string]any, len(d.phases))
		for key, duration := range d.phases {
			block[key] = duration
		}
		out[ResultDetailStageTiming] = block
	}
	addHandshakeDetails(out, d.secure)
	return out
}

type greetingDetails struct{ secure *tls.ConnectionState }

func (d greetingDetails) detailValue() map[string]any {
	out := map[string]any{ResultDetailVerificationScope: VerificationScopeServerGreeting}
	addHandshakeDetails(out, d.secure)
	return out
}

func addHandshakeDetails(out map[string]any, state *tls.ConnectionState) {
	if state == nil {
		return
	}
	out[ResultDetailTLSVersion] = tlsVersionName(state.Version)
	out[ResultDetailCipherSuite] = tlsCipherSuiteName(state.CipherSuite)
	if len(state.PeerCertificates) > 0 {
		certificate := state.PeerCertificates[0]
		out[ResultDetailCertificateSubject] = certificate.Subject.String()
		out[ResultDetailCertificateExpires] = certificate.NotAfter.UTC()
	}
}

type traceCounters struct {
	total, reached, unreached, executionFailed, timedOut, cancelled int
}

type traceDetails struct {
	attempts   []TraceAttempt
	counters   traceCounters
	enrichment *EnrichmentCoverage
	topology   *Topology
}

func (d traceDetails) detailValue() map[string]any {
	c := d.counters
	out := map[string]any{
		"attempts":                  d.attempts,
		"attempts_total":            c.total,
		"attempts_reached":          c.reached,
		"attempts_failed":           c.total - c.reached,
		"attempts_unreached":        c.unreached,
		"attempts_execution_failed": c.executionFailed,
		"attempts_timed_out":        c.timedOut,
		"attempts_cancelled":        c.cancelled,
	}
	if d.enrichment != nil {
		out["geoip_enrichment"] = *d.enrichment
		if failures := enrichmentFailureCount(d.enrichment.Failures); failures > 0 {
			out["geoip_provider_failures"] = failures
		}
	}
	if d.topology != nil {
		out["topology"] = *d.topology
	}
	return out
}
