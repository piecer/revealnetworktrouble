package diagnostic

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strings"
	"time"
)

type DNSChecker struct {
	Resolver *net.Resolver
	Policy   *NetworkPolicy
	// Reference opts into A comparison or explicitly selected record queries.
	// Nil performs no comparison work.
	Reference RecordResolver
	// ComparisonSystem optionally injects same-name A lookups. Nil uses a separate
	// strict stdlib resolver, retaining the active base resolver transport.
	ComparisonSystem RecordResolver
}

var dnsRecordTypes = map[string]uint16{"A": 1, "NS": 2, "CNAME": 5, "MX": 15, "TXT": 16}

func validRecordHost(host string) bool {
	name := strings.TrimSuffix(host, ".")
	if len(name) == 0 || len(name) > 253 || net.ParseIP(name) != nil {
		return false
	}
	for _, label := range strings.Split(name, ".") {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
				return false
			}
		}
	}
	return true
}

func (c DNSChecker) inspectRecord(ctx context.Context, target Target, primaryErr error) *DNSRecordObservation {
	row := &DNSRecordObservation{Record: target.DNSRecord, Outcome: "not_configured"}
	if c.Reference == nil {
		return row
	}
	if c.Policy != nil && primaryErr != nil {
		row.Outcome = "skipped"
		return row // Never bypass failed public admission with a second resolver.
	}
	start := time.Now()
	budget := 500 * time.Millisecond
	if end, ok := ctx.Deadline(); ok {
		budget = min(budget, end.Sub(start)/2)
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	var answers []string
	err := ctx.Err()
	if err == nil {
		// Keep the pinned resolver's legacy LookupType API A-only. Other
		// resolvers can implement the selected type through the public seam.
		if ref, ok := c.Reference.(*dnsOnlyResolver); ok && target.DNSRecord != "A" {
			answers, err = ref.lookupRecord(ctx, target.Address, dnsRecordTypes[target.DNSRecord])
		} else {
			answers, err = c.Reference.LookupType(ctx, target.Address, target.DNSRecord)
		}
		if ctx.Err() != nil {
			err = ctx.Err()
		}
	}
	ms := time.Since(start).Milliseconds()
	row.LatencyMS = &ms
	var netErr net.Error
	switch {
	case err == nil && len(answers) == 0:
		row.Outcome = "no_data"
	case err == nil && (len(answers) > maxComparisonRecordValues || (row.Record == "A" && !validComparisonA(answers))):
		row.Outcome = "unavailable"
	case err == nil:
		row.Outcome, row.Count = "answered", len(answers)
	case errors.Is(err, errNXDomain):
		row.Outcome = "nxdomain"
	case errors.Is(err, errServFail):
		row.Outcome = "servfail"
	case errors.Is(err, errNoData):
		row.Outcome = "no_data"
	case errors.As(err, &netErr) && netErr.Timeout():
		row.Outcome = "timeout"
	default:
		row.Outcome = "unavailable"
	}
	return row
}

func (DNSChecker) Kind() Kind { return KindDNS }

func (c DNSChecker) Check(ctx context.Context, target Target) Result {
	started := time.Now().UTC()
	var addresses []string
	var err error
	if c.Policy != nil {
		var resolved []net.IP
		resolved, err = c.Policy.Resolve(ctx, target.Address)
		for _, address := range resolved {
			addresses = append(addresses, address.String())
		}
	} else {
		resolver := c.Resolver
		if resolver == nil {
			resolver = net.DefaultResolver
		}
		addresses, err = resolver.LookupHost(ctx, target.Address)
	}
	result := networkPolicyResult(KindDNS, target.Address, started, err)
	if dnsRecordTypes[target.DNSRecord] != 0 && validRecordHost(target.Address) {
		result.dnsRecord = c.inspectRecord(ctx, target, err)
	}
	if err == nil {
		details := dnsDetails{addresses: addresses}
		_, literalErr := netip.ParseAddr(strings.TrimSpace(strings.TrimSuffix(target.Address, ".")))
		if c.Reference != nil && target.DNSRecord == "" && literalErr != nil {
			// Both sides share one absolute deadline; no query renews the budget.
			now := time.Now()
			budget := 500 * time.Millisecond
			if deadline, ok := ctx.Deadline(); ok {
				budget = min(budget, deadline.Sub(now)/2)
			}
			comparisonCtx, cancel := context.WithDeadline(ctx, now.Add(budget))
			defer cancel()
			comparison, _ := resolveAndCompare(comparisonCtx, c.systemRecordResolver(), c.Reference, target.Address, "A")
			details.comparison = &comparison
		}
		result.Details = details.detailValue()
	}
	return result
}
