package diagnostic

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"time"
)

type Dialer interface {
	DialContext(context.Context, string, string) (net.Conn, error)
}

type TCPChecker struct {
	Dialer Dialer
	Policy *NetworkPolicy
}

func (TCPChecker) Kind() Kind { return KindTCP }

func (c TCPChecker) Check(ctx context.Context, target Target) Result {
	started := time.Now()
	if target.CompareFamilies {
		return c.compareFamilies(ctx, target.Address, started)
	}
	started = started.UTC()
	var dialer Dialer = c.Dialer
	if c.Policy != nil {
		dialer = c.Policy
	} else if dialer == nil {
		dialer = &net.Dialer{}
	}
	conn, err := dialer.DialContext(ctx, "tcp", target.Address)
	result := networkPolicyResult(KindTCP, target.Address, started, err)
	if err == nil {
		result.Details = tcpDetails{local: conn.LocalAddr().String(), remote: conn.RemoteAddr().String()}.detailValue()
		_ = conn.Close()
	}
	return result
}

// Compare the first address of each family from one admitted snapshot. Report
// the first success as the primary observation; a failed sibling is not proof
// that the service as a whole is down. Default TCP retains its normal fallback.
func (c TCPChecker) compareFamilies(ctx context.Context, address string, start time.Time) Result {
	host, port, err := net.SplitHostPort(address)
	var ips []net.IP
	var scopedHost string
	if err == nil && c.Policy != nil {
		ips, err = c.Policy.Resolve(ctx, host)
	} else if err == nil {
		if addr, parseErr := netip.ParseAddr(host); parseErr == nil && addr.Zone() != "" {
			// net.IP keeps the family but loses the literal's interface zone.
			ips = []net.IP{addr.AsSlice()}
			scopedHost = addr.String()
		} else {
			ips, err = net.DefaultResolver.LookupIP(ctx, "ip", host)
		}
	}
	if err != nil || len(ips) == 0 || len(ips) > maxResolvedDiagnosticAddresses {
		switch {
		case errors.Is(err, ErrNetworkPolicyBlocked):
			err = ErrNetworkPolicyBlocked
		case errors.Is(err, context.Canceled):
			err = context.Canceled
		case familyTimeout(err):
			err = context.DeadlineExceeded
		default:
			err = errors.New("no usable TCP address set")
		}
		return networkPolicyResult(KindTCP, address, start.UTC(), err)
	}
	var pair [2]net.IP
	for _, ip := range ips {
		if ip.To16() == nil {
			return baseResult(KindTCP, address, start.UTC(), errors.New("invalid TCP address"))
		}
		family := 1
		if ip.To4() != nil {
			family = 0
		}
		if pair[family] == nil {
			pair[family] = ip
		}
	}
	comparison := &FamilyComparison{}
	var primary Result
	for i, observation := range []*FamilyObservation{&comparison.IPv4, &comparison.IPv6} {
		if pair[i] == nil {
			observation.Outcome = "absent"
			continue
		}
		if ctx.Err() != nil {
			return baseResult(KindTCP, address, start.UTC(), ctx.Err())
		}
		// Keep a margin for the second observation and terminal publication.
		attempt, cancel := candidateDialContext(ctx, 2)
		network := [2]string{"tcp4", "tcp6"}[i]
		dialHost := scopedHost
		if dialHost == "" {
			dialHost = pair[i].String()
		}
		literal := net.JoinHostPort(dialHost, port)
		began := time.Now()
		var conn net.Conn
		if c.Policy != nil {
			conn, err = c.Policy.dialWithContext(attempt, network, literal)
		} else {
			dialer := c.Dialer
			if dialer == nil {
				dialer = &net.Dialer{}
			}
			conn, err = dialer.DialContext(attempt, network, literal)
		}
		finished := time.Now()
		expired := deadlineReached(attempt, finished)
		cancel()
		switch {
		case expired || familyTimeout(err):
			observation.Outcome = "timeout"
		case err != nil || conn == nil:
			observation.Outcome = "failed"
		default:
			ms := finished.Sub(began).Milliseconds()
			observation.Outcome, observation.LatencyMS = "connected", &ms
			if primary.Status == "" {
				primary = baseResult(KindTCP, address, start.UTC(), nil)
				primary.LatencyMS = finished.Sub(start).Milliseconds()
				primary.Details = tcpDetails{local: conn.LocalAddr().String(), remote: conn.RemoteAddr().String()}.detailValue()
			}
		}
		if conn != nil {
			_ = conn.Close()
		}
	}
	if primary.Status == "" {
		primary = baseResult(KindTCP, address, start.UTC(), errors.New("TCP connection failed"))
	}
	primary.families = comparison
	return primary
}

func familyTimeout(err error) bool {
	var netErr net.Error
	return errors.Is(err, context.DeadlineExceeded) || errors.As(err, &netErr) && netErr.Timeout()
}
