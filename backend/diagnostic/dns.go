package diagnostic

import (
	"context"
	"net"
	"net/netip"
	"strings"
	"time"
)

type DNSChecker struct {
	Resolver *net.Resolver
	Policy   *NetworkPolicy
	// Reference opts into A-record comparison. Nil performs no comparison work.
	Reference RecordResolver
	// ComparisonSystem optionally injects same-name A lookups. Nil uses a separate
	// strict stdlib resolver, retaining the active base resolver transport.
	ComparisonSystem RecordResolver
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
	if err == nil {
		result.Details = map[string]any{"addresses": addresses, "answer_count": len(addresses)}
		if c.Reference == nil {
			return result
		}
		_, literalErr := netip.ParseAddr(strings.TrimSpace(strings.TrimSuffix(target.Address, ".")))
		if literalErr != nil {
			// Both sides share one absolute deadline; no query renews the budget.
			now := time.Now()
			budget := 500 * time.Millisecond
			if deadline, ok := ctx.Deadline(); ok {
				budget = min(budget, deadline.Sub(now)/2)
			}
			comparisonCtx, cancel := context.WithDeadline(ctx, now.Add(budget))
			defer cancel()
			comparison, _ := resolveAndCompare(comparisonCtx, c.systemRecordResolver(), c.Reference, target.Address, "A")
			result.Details["resolver_comparison"] = map[string]any{
				"comparable": comparison.Comparable, "match": comparison.Match,
				"only_system":    append([]string{}, comparison.OnlySystem...),
				"only_reference": append([]string{}, comparison.OnlyReference...),
				"gap_side":       comparison.GapSide,
			}
		}
	}
	return result
}
