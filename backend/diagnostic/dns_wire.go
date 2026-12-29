package diagnostic

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"strings"
	"sync"
)

const maxComparisonDNSPacket = 4096

var errComparisonDNS = errors.New("incomplete or unsupported DNS comparison response")

// dnsWireReader validates all section framing, not merely the first usable A.
// Name pointers must refer backwards to an observed label boundary (RFC 1035
// 4.1.4); a hop and expanded-length bound also rejects cyclic compression.
type dnsWireReader struct {
	b      []byte
	labels map[int]bool
}

func (p *dnsWireReader) name(off int) (string, int, error) {
	next := -1
	parts := []string{}
	length := 1
	for hops := 0; hops < 128; hops++ {
		if off < 12 || off >= len(p.b) {
			return "", 0, errComparisonDNS
		}
		start := off
		n := int(p.b[off])
		off++
		switch n & 0xc0 {
		case 0xc0:
			if off >= len(p.b) {
				return "", 0, errComparisonDNS
			}
			target := (n&0x3f)<<8 | int(p.b[off])
			off++
			if target >= start || !p.labels[target] {
				return "", 0, errComparisonDNS
			}
			p.labels[start] = true
			if next < 0 {
				next = off
			}
			off = target
		case 0:
			p.labels[start] = true
			if n == 0 {
				if next < 0 {
					next = off
				}
				return strings.ToLower(strings.Join(parts, ".")) + ".", next, nil
			}
			if off+n > len(p.b) || length+n+1 > 255 {
				return "", 0, errComparisonDNS
			}
			// Comparison supports ordinary hostnames, not escaped/binary labels.
			for _, c := range p.b[off : off+n] {
				if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
					return "", 0, errComparisonDNS
				}
			}
			parts = append(parts, string(p.b[off:off+n]))
			length += n + 1
			off += n
		default:
			return "", 0, errComparisonDNS
		}
	}
	return "", 0, errComparisonDNS
}
func (p *dnsWireReader) question() (string, int, error) {
	return p.questionFor(1)
}

func (p *dnsWireReader) questionFor(qtype uint16) (string, int, error) {
	if len(p.b) < 12 || binary.BigEndian.Uint16(p.b[4:6]) != 1 {
		return "", 0, errComparisonDNS
	}
	name, end, err := p.name(12)
	if err != nil || end+4 > len(p.b) {
		return "", 0, errComparisonDNS
	}
	if binary.BigEndian.Uint16(p.b[end:end+2]) != qtype || binary.BigEndian.Uint16(p.b[end+2:end+4]) != 1 {
		return "", 0, errComparisonDNS
	}
	return name, end + 4, nil
}

func validateComparisonDNS(query, response []byte) ([]string, error) {
	return validateRecordDNS(query, response, 1)
}

var (
	errNXDomain = errors.New("reference: NXDOMAIN")
	errServFail = errors.New("reference: SERVFAIL")
	errNoData   = errors.New("no matching answer in response")
)

func validateRecordDNS(query, response []byte, qtype uint16) ([]string, error) {
	if len(response) > maxComparisonDNSPacket {
		return nil, errComparisonDNS
	}
	q := dnsWireReader{query, make(map[int]bool)}
	qname, _, err := q.questionFor(qtype)
	if err != nil {
		return nil, err
	}
	p := dnsWireReader{response, make(map[int]bool)}
	name, off, err := p.questionFor(qtype)
	if err != nil {
		return nil, err
	}
	if name != qname || binary.BigEndian.Uint16(query[:2]) != binary.BigEndian.Uint16(response[:2]) {
		return nil, errComparisonDNS
	}
	flags := binary.BigEndian.Uint16(response[2:4])
	// Classify RCODE only after validating the complete reply, including OPT.
	if flags&0x8000 == 0 || flags&0x7a40 != 0 {
		return nil, errComparisonDNS
	}
	type address struct{ owner, value string }
	answers := []address{}
	aliases := make(map[string]string)
	an := int(binary.BigEndian.Uint16(response[6:8]))
	ns := int(binary.BigEndian.Uint16(response[8:10]))
	ar := int(binary.BigEndian.Uint16(response[10:12]))
	if an > 64 || an+ns+ar > 128 {
		return nil, errComparisonDNS
	}
	optSeen := false
	for i := 0; i < an+ns+ar; i++ {
		ownerStart := off
		owner, end, err := p.name(off)
		if err != nil || end+10 > len(response) {
			return nil, errComparisonDNS
		}
		typ := binary.BigEndian.Uint16(response[end : end+2])
		class := binary.BigEndian.Uint16(response[end+2 : end+4])
		ttl := binary.BigEndian.Uint32(response[end+4 : end+8])
		size := int(binary.BigEndian.Uint16(response[end+8 : end+10]))
		off = end + 10
		if size > len(response)-off || typ != 41 && class != 1 {
			return nil, errComparisonDNS
		}
		if i < an && typ != qtype && typ != 5 {
			return nil, errComparisonDNS
		}
		if typ == 41 {
			if optSeen || i < an+ns || owner != "." || response[ownerStart] != 0 || ttl&0xffff7fff != 0 {
				return nil, errComparisonDNS
			}
			optSeen = true
		}
		alias, err := p.rdata(typ, off, off+size)
		if err != nil {
			return nil, err
		}
		if i < an {
			if typ == qtype {
				// Only A values participate in set comparisons. Count other
				// validated records without publishing potentially private text.
				var value string
				if typ == 1 {
					value = net.IP(response[off : off+4]).String()
				}
				answers = append(answers, address{owner, value})
			}
			if typ == 5 {
				if previous, ok := aliases[owner]; ok && previous != alias {
					return nil, errComparisonDNS
				}
				aliases[owner] = alias
			}
		}
		off += size
	}
	if off != len(response) {
		return nil, errComparisonDNS
	}
	// Only records belonging to the exact question or its complete in-packet
	// CNAME chain are evidence. No follow-up alias queries, unrelated records,
	// conflicting aliases, cycles, or CNAME/A coexistence are admitted.
	terminal := qname
	visited := make(map[string]bool)
	for {
		alias, ok := aliases[terminal]
		if !ok {
			break
		}
		if visited[terminal] || len(visited) >= 8 {
			return nil, errComparisonDNS
		}
		visited[terminal] = true
		terminal = alias
	}
	if len(visited) != len(aliases) {
		return nil, errComparisonDNS
	}
	if flags&15 != 0 {
		if len(answers) != 0 {
			return nil, errComparisonDNS
		}
		switch flags & 15 {
		case 2:
			return nil, errServFail
		case 3:
			return nil, errNXDomain
		}
		return nil, errComparisonDNS
	}
	if len(answers) == 0 {
		return nil, errNoData
	}
	if qtype == 5 {
		terminal = qname // The alias itself is the requested observation.
	}
	values := make([]string, 0, len(answers))
	for _, answer := range answers {
		if answer.owner != terminal {
			return nil, errComparisonDNS
		}
		values = append(values, answer.value)
	}
	return values, nil
}

// Parse every supported RDATA format, including names in non-answer sections.
// Unknown formats (including DNSSEC RRs) are explicitly unsupported gaps rather
// than opaque bytes which might hide a malformed compressed name. RFC 1035
// 3.3/4.1, RFC 2782 (SRV), and RFC 6891 (OPT) define these wire layouts.
func (p *dnsWireReader) rdata(typ uint16, off, end int) (string, error) {
	var alias string
	var err error
	switch typ {
	case 1:
		if end-off != 4 {
			return "", errComparisonDNS
		}
		off = end
	case 28:
		if end-off != 16 {
			return "", errComparisonDNS
		}
		off = end
	case 2, 5, 12:
		alias, off, err = p.name(off)
	case 6:
		_, off, err = p.name(off)
		if err == nil {
			_, off, err = p.name(off)
		}
		off += 20
	case 15:
		alias, off, err = p.name(off + 2)
	case 33:
		// RFC 2782 forbids compression in the SRV target.
		for cursor := off + 6; cursor < end; {
			n := int(p.b[cursor])
			if n&0xc0 != 0 {
				return "", errComparisonDNS
			}
			cursor += 1 + n
			if n == 0 {
				break
			}
		}
		alias, off, err = p.name(off + 6)
	case 16:
		if off == end {
			return "", errComparisonDNS
		}
		for off < end {
			off += 1 + int(p.b[off])
		}
	case 41:
		for off < end {
			if end-off < 4 {
				return "", errComparisonDNS
			}
			off += 4 + int(binary.BigEndian.Uint16(p.b[off+2:off+4]))
		}
	default:
		return "", errComparisonDNS
	}
	if err != nil || off != end {
		return "", errComparisonDNS
	}
	return alias, nil
}

// Each native lookup has a private fail-closed latch: retries cannot turn a
// malformed first response into a successful comparison or hosts-file fallback.
type dnsWireGuard struct {
	mu           sync.Mutex
	err          error
	expectedName string
}

func (g *dnsWireGuard) fail(err error) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.err == nil {
		g.err = err
	}
	return err
}
func (g *dnsWireGuard) failure() error { g.mu.Lock(); defer g.mu.Unlock(); return g.err }

type dnsValidationConn struct {
	net.Conn
	guard   *dnsWireGuard
	packet  bool
	query   []byte
	pending []byte
	stop    func() bool
}

func (c *dnsValidationConn) Close() error {
	if c.stop != nil {
		c.stop()
	}
	return c.Conn.Close()
}
func (c *dnsValidationConn) Write(b []byte) (int, error) {
	q := b
	if !c.packet {
		if len(b) < 2 || int(binary.BigEndian.Uint16(b[:2])) != len(b)-2 {
			return 0, c.guard.fail(errComparisonDNS)
		}
		q = b[2:]
	}
	if len(q) > maxComparisonDNSPacket {
		return 0, c.guard.fail(errComparisonDNS)
	}
	p := dnsWireReader{q, make(map[int]bool)}
	name, _, err := p.question()
	if err != nil || name != c.guard.expectedName {
		return 0, c.guard.fail(errComparisonDNS)
	}
	c.query = append([]byte{}, q...)
	return c.Conn.Write(b)
}
func (c *dnsValidationConn) Read(b []byte) (int, error) {
	if len(c.pending) == 0 {
		var packet []byte
		if c.packet {
			buf := make([]byte, maxComparisonDNSPacket+1)
			n, err := c.Conn.Read(buf)
			if err != nil {
				return 0, err
			}
			if n > maxComparisonDNSPacket || n > len(b) {
				return 0, c.guard.fail(errComparisonDNS)
			}
			packet = buf[:n]
		} else {
			var prefix [2]byte
			if _, err := io.ReadFull(c.Conn, prefix[:]); err != nil {
				return 0, c.guard.fail(err)
			}
			n := int(binary.BigEndian.Uint16(prefix[:]))
			if n > maxComparisonDNSPacket {
				return 0, c.guard.fail(errComparisonDNS)
			}
			packet = make([]byte, n)
			if _, err := io.ReadFull(c.Conn, packet); err != nil {
				return 0, c.guard.fail(err)
			}
		}
		if _, err := validateComparisonDNS(c.query, packet); err != nil {
			return 0, c.guard.fail(err)
		}
		c.pending = packet
		if !c.packet {
			c.pending = append([]byte{byte(len(packet) >> 8), byte(len(packet))}, packet...)
		}
	}
	n := copy(b, c.pending)
	c.pending = c.pending[n:]
	return n, nil
}

// net.Resolver distinguishes datagrams by the PacketConn interface, not the
// requested network string. Preserve that distinction for injected transports.
type dnsValidationPacketConn struct{ *dnsValidationConn }

func (c *dnsValidationPacketConn) ReadFrom(b []byte) (int, net.Addr, error) {
	n, e := c.Read(b)
	return n, c.RemoteAddr(), e
}
func (c *dnsValidationPacketConn) WriteTo(b []byte, _ net.Addr) (int, error) { return c.Write(b) }
func validatedDNSConn(ctx context.Context, conn net.Conn, g *dnsWireGuard) net.Conn {
	_, packet := conn.(net.PacketConn)
	c := &dnsValidationConn{Conn: conn, guard: g, packet: packet}
	c.stop = context.AfterFunc(ctx, func() { conn.Close() })
	if deadline, ok := ctx.Deadline(); ok {
		conn.SetDeadline(deadline)
	}
	if packet {
		return &dnsValidationPacketConn{c}
	}
	return c
}
