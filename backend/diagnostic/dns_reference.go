package diagnostic

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"time"
)

// NewDNSReference opts into comparison against a literal IP:port endpoint.
// Blank disables it. Construction performs no network operations. Public mode
// applies the same conservative IP admission policy as diagnostic targets.
func NewDNSReference(endpoint string, public bool) (RecordResolver, error) {
	if strings.TrimSpace(endpoint) == "" {
		return nil, nil
	}
	host, port, err := net.SplitHostPort(endpoint)
	if err != nil {
		return nil, fmt.Errorf("DNS reference must be a literal IP:port")
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || ip.Zone() != "" {
		return nil, fmt.Errorf("DNS reference must use an IP literal without a zone")
	}
	number, err := strconv.Atoi(port)
	if err != nil || number < 1 || number > 65535 || strconv.Itoa(number) != port {
		return nil, fmt.Errorf("DNS reference port must be canonical and in 1..65535")
	}
	if public && !IsPublicDiagnosticIP(net.ParseIP(host)) {
		return nil, fmt.Errorf("DNS reference is not allowed in public mode")
	}
	return &dnsOnlyResolver{endpoint: endpoint}, nil
}

// dnsOnlyResolver deliberately bypasses net.Resolver: even PreferGo with Dial
// consults hosts and search suffixes. One A/IN question is sent to the admitted
// literal endpoint. UDP truncation is a coverage gap, not partial evidence.
type dnsOnlyResolver struct{ endpoint string }

func (r *dnsOnlyResolver) LookupType(ctx context.Context, host, recordType string) ([]string, error) {
	if recordType != "A" {
		return nil, fmt.Errorf("DNS comparison supports A records only")
	}
	return r.lookupRecord(ctx, host, 1)
}

func (r *dnsOnlyResolver) lookupRecord(ctx context.Context, host string, qtype uint16) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(host) == 0 || len(host) > 254 {
		return nil, errComparisonDNS
	}
	query := make([]byte, 12)
	if _, err := rand.Read(query[:2]); err != nil {
		return nil, err
	}
	binary.BigEndian.PutUint16(query[2:4], 0x0100)
	binary.BigEndian.PutUint16(query[4:6], 1)
	for _, label := range strings.Split(strings.TrimSuffix(host, "."), ".") {
		if len(label) == 0 || len(label) > 63 {
			return nil, errComparisonDNS
		}
		query = append(query, byte(len(label)))
		query = append(query, label...)
	}
	query = append(query, 0, 0, byte(qtype), 0, 1)
	if len(query) > 12+255+4 {
		return nil, errComparisonDNS
	}
	p := dnsWireReader{query, make(map[int]bool)}
	if _, _, err := p.questionFor(qtype); err != nil {
		return nil, err
	}
	conn, err := (&net.Dialer{}).DialContext(ctx, "udp", r.endpoint)
	if err != nil {
		return nil, err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	deadline, _ := ctx.Deadline()
	if err := conn.SetDeadline(deadline); err != nil {
		return nil, err
	}
	if _, err := conn.Write(query); err != nil {
		return nil, err
	}
	packet := make([]byte, maxComparisonDNSPacket+1)
	n, err := conn.Read(packet)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if err != nil {
		return nil, err
	}
	if n > maxComparisonDNSPacket {
		return nil, errComparisonDNS
	}
	return validateRecordDNS(query, packet[:n], qtype)
}

// systemRecordResolver retains an injected DNS transport without copying a
// net.Resolver's internal synchronization state or changing base lookup behavior.
func (c DNSChecker) systemRecordResolver() RecordResolver {
	if c.ComparisonSystem != nil {
		return c.ComparisonSystem
	}
	source := c.Resolver
	if c.Policy != nil {
		source, _ = c.Policy.resolver.(*net.Resolver)
	}
	if source == nil {
		source = net.DefaultResolver
	}
	return &aRecordResolver{resolver: &net.Resolver{PreferGo: true, StrictErrors: true, Dial: source.Dial}}
}

// aRecordResolver deliberately exposes A only; LookupHost's mixed A/AAAA
// result is not equivalent evidence for a same-name, same-type comparison.
type aRecordResolver struct{ resolver *net.Resolver }

func (r *aRecordResolver) LookupType(ctx context.Context, host, recordType string) ([]string, error) {
	if recordType != "A" {
		return nil, fmt.Errorf("DNS comparison supports A records only")
	}
	ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	guard := &dnsWireGuard{expectedName: strings.ToLower(strings.TrimSuffix(host, ".")) + "."}
	resolver := &net.Resolver{PreferGo: true, StrictErrors: true, Dial: func(_ context.Context, network, address string) (net.Conn, error) {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		if err := guard.failure(); err != nil {
			return nil, err
		}
		dial := r.resolver.Dial
		if dial == nil {
			dial = (&net.Dialer{}).DialContext
		}
		// Native LookupIP's singleflight strips the caller deadline. This
		// resolver is private to the lookup, so bind the original shared budget.
		conn, err := dial(ctx, network, address)
		if err != nil {
			return nil, err
		}
		return validatedDNSConn(ctx, conn, guard), nil
	}}
	ips, err := resolver.LookupIP(ctx, "ip4", host)
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if failure := guard.failure(); failure != nil {
		return nil, failure
	}
	if err != nil {
		return nil, err
	}
	// Bound before conversion/deduplication, never truncate into a success.
	if len(ips) == 0 || len(ips) > 64 {
		return nil, fmt.Errorf("DNS comparison answer count outside 1..64")
	}
	answers := make([]string, 0, len(ips))
	for _, ip := range ips {
		if ip.To4() == nil {
			return nil, fmt.Errorf("DNS comparison received a non-A answer")
		}
		answers = append(answers, ip.String())
	}
	return answers, nil
}
