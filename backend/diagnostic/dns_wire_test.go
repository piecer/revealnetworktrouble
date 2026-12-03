package diagnostic

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Real datagrams, with the request question echoed independently of production parsing.
func wireFixture(t *testing.T, mutate func([]byte) []byte) (string, *atomic.Int32) {
	t.Helper()
	c, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	calls := new(atomic.Int32)
	done := make(chan struct{})
	go func() {
		defer close(done)
		b := make([]byte, 8192)
		for {
			n, peer, err := c.ReadFrom(b)
			if err != nil {
				return
			}
			q := b[:n]
			if len(q) < 17 {
				continue
			}
			end := 12
			for end < len(q) && q[end] != 0 {
				end += 1 + int(q[end])
			}
			end += 5
			if end > len(q) {
				continue
			}
			calls.Add(1)
			r := append([]byte{}, q[:end]...)
			binary.BigEndian.PutUint16(r[2:4], 0x8180)
			for _, off := range []int{6, 8, 10} {
				binary.BigEndian.PutUint16(r[off:off+2], 0)
			}
			if binary.BigEndian.Uint16(q[end-4:end-2]) == 1 {
				binary.BigEndian.PutUint16(r[6:8], 1)
				r = append(r, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 8, 8, 8, 9)
				if mutate != nil {
					r = mutate(r)
				}
			}
			if r != nil {
				if n, err := c.WriteTo(r, peer); err != nil || n != len(r) {
					t.Errorf("fixture WriteTo bytes=%d/%d error=%v", n, len(r), err)
				}
			}
		}
	}()
	t.Cleanup(func() { c.Close(); <-done })
	return c.LocalAddr().String(), calls
}

func wireResolver(t *testing.T, side, endpoint string) RecordResolver {
	t.Helper()
	if side == "reference" {
		r, err := NewDNSReference(endpoint, false)
		if err != nil {
			t.Fatal(err)
		}
		return r
	}
	return (DNSChecker{Resolver: &net.Resolver{Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, endpoint)
	}}}).systemRecordResolver()
}

func TestDNSWirePartialPacketRejected(t *testing.T) {
	for _, side := range []string{"system", "reference"} {
		t.Run(side, func(t *testing.T) {
			endpoint, calls := wireFixture(t, func(r []byte) []byte { binary.BigEndian.PutUint16(r[6:8], 2); return append(r, 0xc0) })
			r := wireResolver(t, side, endpoint)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			answers, err := r.LookupType(ctx, "partial.test.", "A")
			if err == nil || len(answers) != 0 || calls.Load() == 0 {
				t.Fatalf("partial DNS packet accepted: answers=%v err=%v calls=%d", answers, err, calls.Load())
			}
		})
	}
}

func TestDNSReferenceHostsMustQueryEndpoint(t *testing.T) {
	for _, host := range []string{"localhost", "localhost.", "printer"} {
		t.Run(host, func(t *testing.T) {
			seen := make(chan string, 4)
			endpoint, calls := wireFixture(t, func(r []byte) []byte {
				var labels []string
				for pos := 12; r[pos] != 0; {
					n := int(r[pos])
					labels = append(labels, string(r[pos+1:pos+1+n]))
					pos += n + 1
				}
				seen <- strings.Join(labels, ".") + "."
				return r
			})
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			answers, err := wireResolver(t, "reference", endpoint).LookupType(ctx, host, "A")
			if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.9"}) || calls.Load() != 1 {
				t.Fatalf("reference bypassed DNS: answers=%v err=%v queries=%d", answers, err, calls.Load())
			}
			select {
			case got := <-seen:
				if got != strings.TrimSuffix(host, ".")+"." {
					t.Fatalf("question substituted: %q", got)
				}
			default:
				t.Fatal("no observed question")
			}
		})
	}
}

func wireName(name string) []byte {
	b := []byte{}
	for _, s := range strings.Split(strings.TrimSuffix(name, "."), ".") {
		if s != "" {
			b = append(b, byte(len(s)))
			b = append(b, s...)
		}
	}
	return append(b, 0)
}
func wireRR(name string, typ, class uint16, data []byte) []byte {
	b := wireName(name)
	b = binary.BigEndian.AppendUint16(b, typ)
	b = binary.BigEndian.AppendUint16(b, class)
	b = append(b, 0, 0, 0, 30)
	b = binary.BigEndian.AppendUint16(b, uint16(len(data)))
	return append(b, data...)
}
func TestDNSWireSemanticIntegrity(t *testing.T) {
	tests := []struct {
		name   string
		mutate func([]byte) []byte
		good   bool
	}{
		{"unrelated_A", func(r []byte) []byte {
			return append(r[:len(r)-16], wireRR("unrelated.test.", 1, 1, []byte{8, 8, 8, 9})...)
		}, false},
		{"wrong_class", func(r []byte) []byte { r[len(r)-11] = 3; return r }, false},
		{"cname_complete", func(r []byte) []byte {
			r = r[:len(r)-16]
			binary.BigEndian.PutUint16(r[6:8], 2)
			r = append(r, wireRR("wire.test.", 5, 1, wireName("alias.test."))...)
			return append(r, wireRR("alias.test.", 1, 1, []byte{8, 8, 8, 9})...)
		}, true},
		{"cname_unrelated_A", func(r []byte) []byte {
			r = r[:len(r)-16]
			binary.BigEndian.PutUint16(r[6:8], 2)
			r = append(r, wireRR("wire.test.", 5, 1, wireName("alias.test."))...)
			return append(r, wireRR("other.test.", 1, 1, []byte{8, 8, 8, 9})...)
		}, false},
		{"cname_coexists_A", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[6:8], 2)
			return append(r, wireRR("wire.test.", 5, 1, wireName("alias.test."))...)
		}, false},
		{"authority_bad_name", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[8:10], 1)
			return append(r, wireRR("wire.test.", 2, 1, []byte{0xc0})...)
		}, false},
		{"additional_bad_A", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[10:12], 1)
			return append(r, wireRR("wire.test.", 1, 1, []byte{8, 8, 8})...)
		}, false},
		{"authority_SOA_short", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[8:10], 1)
			return append(r, wireRR("wire.test.", 6, 1, []byte{0, 0, 1})...)
		}, false},
		{"additional_TXT_short", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[10:12], 1)
			return append(r, wireRR("wire.test.", 16, 1, []byte{3, 'a'})...)
		}, false},
		{"extended_rcode", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[10:12], 1)
			rr := wireRR(".", 41, 1232, nil)
			rr[5] = 1
			return append(r, rr...)
		}, false},
		{"compressed_SRV_target", func(r []byte) []byte {
			r[11] = 1
			return append(r, wireRR("_svc._tcp.test.", 33, 1, []byte{0, 0, 0, 0, 0, 53, 0xc0, 12})...)
		}, false},
		{"compressed_OPT_root", func(r []byte) []byte {
			r[11] = 1
			opt := wireRR(".", 41, 1232, nil)
			for i := 5; i < 9; i++ {
				opt[i] = 0
			}
			opt = append([]byte{0xc0, 22}, opt[1:]...)
			return append(r, opt...)
		}, false},
		{"unknown_RDATA", func(r []byte) []byte {
			binary.BigEndian.PutUint16(r[10:12], 1)
			return append(r, wireRR("wire.test.", 65000, 1, []byte{0xc0})...)
		}, false},
	}
	for _, tc := range tests {
		for _, side := range []string{"system", "reference"} {
			t.Run(tc.name+"/"+side, func(t *testing.T) {
				endpoint, _ := wireFixture(t, tc.mutate)
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "wire.test.", "A")
				if tc.good {
					if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.9"}) {
						t.Fatalf("complete evidence lost: %v %v", answers, err)
					}
				} else if err == nil || len(answers) != 0 {
					t.Fatalf("invalid evidence accepted: %v %v", answers, err)
				}
			})
		}
	}
}

func TestDNSSystemQuestionMustMatchTarget(t *testing.T) {
	seen := make(chan string, 8)
	endpoint, _ := wireFixture(t, func(r []byte) []byte {
		pos := 12
		var labels []string
		for r[pos] != 0 {
			n := int(r[pos])
			labels = append(labels, string(r[pos+1:pos+1+n]))
			pos += n + 1
		}
		seen <- strings.Join(labels, ".") + "."
		return r
	})
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	answers, err := wireResolver(t, "system", endpoint).LookupType(ctx, "printer", "A")
	// The OS may have no search suffix; either an exact query or an honest gap
	// is acceptable. A successful suffixed answer is never same-name evidence.
	if err == nil && len(answers) > 0 {
		select {
		case name := <-seen:
			if name != "printer." {
				t.Fatalf("system substituted search name as target evidence: %s", name)
			}
		default:
			t.Fatal("no question")
		}
	}
}

func TestDNSWireFramingMatrix(t *testing.T) {
	tests := []struct {
		name   string
		mutate func([]byte) []byte
		good   bool
	}{
		{"wrong_ID", func(r []byte) []byte { r[0] ^= 1; return r }, false},
		{"not_response", func(r []byte) []byte { r[2] &= 0x7f; return r }, false},
		{"opcode", func(r []byte) []byte { r[2] |= 8; return r }, false},
		{"TC", func(r []byte) []byte { r[2] |= 2; return r }, false},
		{"reserved_Z", func(r []byte) []byte { r[3] |= 64; return r }, false},
		{"rcode", func(r []byte) []byte { r[3] |= 2; return r }, false},
		{"AD_CD", func(r []byte) []byte { r[3] |= 48; return r }, true},
		{"wrong_question_name", func(r []byte) []byte { r[13] = 'x'; return r }, false},
		{"wrong_question_type", func(r []byte) []byte { r[len(r)-19] = 28; return r }, false},
		{"wrong_question_class", func(r []byte) []byte { r[len(r)-17] = 3; return r }, false},
		{"extra_question", func(r []byte) []byte { r[5] = 2; return r }, false},
		{"trailing", func(r []byte) []byte { return append(r, 0) }, false},
		{"truncated_A", func(r []byte) []byte { return r[:len(r)-1] }, false},
		{"authority_missing", func(r []byte) []byte { r[9] = 1; return r }, false},
		{"additional_partial", func(r []byte) []byte { r[11] = 1; return append(r, 0xc0) }, false},
		{"owner_pointer_out_of_bounds", func(r []byte) []byte { r[len(r)-15] = 255; return r }, false},
		{"owner_pointer_into_label", func(r []byte) []byte { r[len(r)-15] = 13; return r }, false},
		{"owner_pointer_into_header", func(r []byte) []byte { r[len(r)-15] = 0; return r }, false},
		{"owner_pointer_self", func(r []byte) []byte { r[len(r)-15] = byte(len(r) - 16); return r }, false},
		{"owner_reserved_label", func(r []byte) []byte { r[len(r)-16] = 0x40; return r }, false},
		{"case_insensitive", func(r []byte) []byte { r[13] = 'W'; return r }, true},
		{"compressed_cname", func(r []byte) []byte {
			r = r[:len(r)-16]
			r[7] = 2
			target := len(r) + 12
			r = append(r, 0xc0, 12, 0, 5, 0, 1, 0, 0, 0, 30, 0, 8, 5, 'a', 'l', 'i', 'a', 's', 0xc0, 17)
			return append(r, 0xc0, byte(target), 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 8, 8, 8, 9)
		}, true},
		{"cname_cycle", func(r []byte) []byte {
			r[7] = 3
			r = append(r, wireRR("wire.test.", 5, 1, wireName("alias.test."))...)
			return append(r, wireRR("alias.test.", 5, 1, wireName("wire.test."))...)
		}, false},
		{"cname_conflict", func(r []byte) []byte {
			r[7] = 3
			r = append(r, wireRR("wire.test.", 5, 1, wireName("alias.test."))...)
			return append(r, wireRR("wire.test.", 5, 1, wireName("other.test."))...)
		}, false},
		{"compressed_name_cycle", func(r []byte) []byte {
			r[9] = 1
			rr := wireRR("wire.test.", 2, 1, nil)
			target := len(r) + len(rr)
			rr[len(rr)-1] = 4
			r = append(r, rr...)
			return append(r, 1, 'x', 0xc0, byte(target))
		}, false},
		{"valid_sections", func(r []byte) []byte {
			r[9] = 2
			r[11] = 7
			r = append(r, wireRR("wire.test.", 2, 1, wireName("ns.test."))...)
			soa := append(wireName("ns.test."), wireName("hostmaster.test.")...)
			soa = append(soa, make([]byte, 20)...)
			r = append(r, wireRR("wire.test.", 6, 1, soa)...)
			r = append(r, wireRR("ns.test.", 1, 1, []byte{8, 8, 4, 4})...)
			r = append(r, wireRR("ns.test.", 28, 1, make([]byte, 16))...)
			r = append(r, wireRR("wire.test.", 15, 1, append([]byte{0, 10}, wireName("mail.test.")...))...)
			r = append(r, wireRR("wire.test.", 16, 1, []byte{2, 'o', 'k', 0})...)
			r = append(r, wireRR("_svc._tcp.test.", 33, 1, append(make([]byte, 6), wireName("srv.test.")...))...)
			r = append(r, wireRR("wire.test.", 12, 1, wireName("ptr.test."))...)
			opt := wireRR(".", 41, 1232, nil)
			for i := 5; i < 9; i++ {
				opt[i] = 0
			}
			r = append(r, opt...)
			return r
		}, true},
	}
	for _, tc := range tests {
		for _, side := range []string{"system", "reference"} {
			t.Run(tc.name+"/"+side, func(t *testing.T) {
				endpoint, calls := wireFixture(t, tc.mutate)
				ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
				defer cancel()
				answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "wire.test.", "A")
				if tc.good {
					if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.9"}) {
						t.Fatalf("complete evidence lost: %v %v", answers, err)
					}
				} else if err == nil || len(answers) != 0 {
					t.Fatalf("invalid evidence accepted: %v %v", answers, err)
				}
				if calls.Load() != 1 {
					t.Fatalf("query budget exceeded: %d", calls.Load())
				}
			})
		}
	}
}

func TestDNSWireAliasAndAnswerBounds(t *testing.T) {
	for _, side := range []string{"system", "reference"} {
		for _, count := range []int{0, 64, 65} {
			t.Run(fmt.Sprintf("%s/answers_%d", side, count), func(t *testing.T) {
				endpoint, _, _ := dnsLoopback(t, count)
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "cap.test.", "A")
				if count == 64 {
					if err != nil || len(answers) != 64 {
						t.Fatalf("raw answers not retained: %d %v", len(answers), err)
					}
				} else if err == nil || len(answers) != 0 {
					t.Fatalf("raw cap bypass: %d %v", len(answers), err)
				}
			})
		}
		for _, count := range []int{8, 9} {
			t.Run(fmt.Sprintf("%s/aliases_%d", side, count), func(t *testing.T) {
				endpoint, _ := wireFixture(t, func(r []byte) []byte {
					r = r[:len(r)-16]
					r[7] = byte(count + 1)
					owner := "wire.test."
					for i := 0; i < count; i++ {
						next := fmt.Sprintf("a%d.test.", i)
						r = append(r, wireRR(owner, 5, 1, wireName(next))...)
						owner = next
					}
					return append(r, wireRR(owner, 1, 1, []byte{8, 8, 8, 9})...)
				})
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "wire.test.", "A")
				if count == 8 {
					if err != nil || len(answers) != 1 {
						t.Fatalf("bounded chain lost: %v %v", answers, err)
					}
				} else if err == nil {
					t.Fatalf("long chain accepted: %v", answers)
				}
			})
		}
	}
}

func TestDNSWireCancellation(t *testing.T) {
	for _, side := range []string{"system", "reference"} {
		for _, stage := range []string{"before", "during", "timeout", "standalone_budget"} {
			t.Run(side+"/"+stage, func(t *testing.T) {
				seen := make(chan struct{}, 4)
				endpoint, calls := wireFixture(t, func([]byte) []byte { seen <- struct{}{}; return nil })
				ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
				defer cancel()
				if stage == "timeout" {
					ctx, cancel = context.WithTimeout(context.Background(), 60*time.Millisecond)
					defer cancel()
				}
				if stage == "before" {
					cancel()
				}
				if stage == "during" {
					go func() {
						select {
						case <-seen:
							cancel()
						case <-ctx.Done():
						}
					}()
				}
				start := time.Now()
				answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "wire.test.", "A")
				elapsed := time.Since(start)
				if err == nil || len(answers) != 0 || elapsed > 800*time.Millisecond {
					t.Fatalf("lookup not bounded/canceled: %v %v elapsed=%v", answers, err, elapsed)
				}
				if stage == "before" && calls.Load() != 0 {
					t.Fatalf("canceled lookup queried: %d", calls.Load())
				}
				if stage != "before" && calls.Load() != 1 {
					t.Fatalf("query count: %d", calls.Load())
				}
			})
		}
	}
}

func wireTCPFixture(t *testing.T, mode string) (string, *atomic.Int32) {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	calls := new(atomic.Int32)
	done := make(chan struct{})
	var workers sync.WaitGroup
	go func() {
		defer close(done)
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			workers.Add(1)
			go func() {
				defer workers.Done()
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(time.Second))
				var prefix [2]byte
				if _, err := io.ReadFull(conn, prefix[:]); err != nil {
					return
				}
				q := make([]byte, int(binary.BigEndian.Uint16(prefix[:])))
				if _, err := io.ReadFull(conn, q); err != nil {
					return
				}
				calls.Add(1)
				end := 12
				for end < len(q) && q[end] != 0 {
					end += 1 + int(q[end])
				}
				end += 5
				if end > len(q) {
					return
				}
				r := append([]byte{}, q[:end]...)
				binary.BigEndian.PutUint16(r[2:4], 0x8180)
				for _, off := range []int{6, 8, 10} {
					binary.BigEndian.PutUint16(r[off:off+2], 0)
				}
				r[7] = 1
				r = append(r, 0xc0, 12, 0, 1, 0, 1, 0, 0, 0, 30, 0, 4, 8, 8, 8, 9)
				switch mode {
				case "partial":
					r[7] = 2
					r = append(r, 0xc0)
				case "trailing":
					r = append(r, 0)
				case "TC":
					r[2] |= 2
				case "oversize":
					_, _ = conn.Write([]byte{0x10, 1})
					return
				case "short_prefix_then_complete":
					if calls.Load() == 1 {
						_, _ = conn.Write([]byte{0})
						return
					}
				case "short_prefix":
					_, _ = conn.Write([]byte{0})
					return
				case "silent":
					_, _ = io.Copy(io.Discard, conn)
					return
				}
				frame := binary.BigEndian.AppendUint16(nil, uint16(len(r)))
				frame = append(frame, r...)
				if mode == "short_body" {
					frame = frame[:len(frame)-1]
				}
				for _, part := range [][]byte{frame[:1], frame[1:3], frame[3:]} {
					if _, err := conn.Write(part); err != nil {
						return
					}
				}
			}()
		}
	}()
	t.Cleanup(func() { listener.Close(); <-done; workers.Wait() })
	return listener.Addr().String(), calls
}

func TestDNSWireNativeTCP(t *testing.T) {
	for _, mode := range []string{"complete", "partial", "trailing", "TC", "oversize", "short_prefix", "short_prefix_then_complete", "short_body", "silent"} {
		t.Run(mode, func(t *testing.T) {
			endpoint, calls := wireTCPFixture(t, mode)
			checker := DNSChecker{Resolver: &net.Resolver{Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
				return (&net.Dialer{}).DialContext(ctx, "tcp", endpoint)
			}}}
			ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
			defer cancel()
			answers, err := checker.systemRecordResolver().LookupType(ctx, "wire.test.", "A")
			if mode == "complete" {
				if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.9"}) {
					t.Fatalf("TCP success lost: %v %v", answers, err)
				}
			} else if err == nil || len(answers) != 0 {
				t.Fatalf("TCP partial evidence: %v %v", answers, err)
			}
			if calls.Load() == 0 {
				t.Fatal("TCP path not exercised")
			}
		})
	}
}

func TestDNSWireDatagramBounds(t *testing.T) {
	for _, side := range []string{"system", "reference"} {
		for _, size := range []int{1232, 1233} {
			t.Run(fmt.Sprintf("%s/%d", side, size), func(t *testing.T) {
				endpoint, _ := wireFixture(t, func(r []byte) []byte {
					r[11] = 1
					padding := size - len(r) - 11 - 4
					data := []byte{0xfd, 0xe9, byte(padding >> 8), byte(padding)}
					data = append(data, make([]byte, padding)...)
					opt := wireRR(".", 41, 4096, data)
					for i := 5; i < 9; i++ {
						opt[i] = 0
					}
					return append(r, opt...)
				})
				ctx, cancel := context.WithTimeout(context.Background(), time.Second)
				defer cancel()
				answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "wire.test.", "A")
				good := size <= 4096 && (side == "reference" || size <= 1232)
				if good {
					if err != nil || len(answers) != 1 {
						t.Fatalf("bounded datagram rejected: %v %v", answers, err)
					}
				} else if err == nil || len(answers) != 0 {
					t.Fatalf("oversize/truncated datagram accepted: %v %v", answers, err)
				}
			})
		}
	}
}

func TestDNSWirePacketSizeLimits(t *testing.T) {
	// This environment drops 4KiB UDP loopback datagrams even in an independent
	// Python socket probe. Exercise exact parser boundaries without pretending
	// those dropped packets reached the resolver; real UDP boundaries are above.
	query := make([]byte, 12)
	query[5] = 1
	query = append(query, wireName("wire.test.")...)
	query = append(query, 0, 1, 0, 1)
	for _, size := range []int{4096, 4097} {
		r := append([]byte{}, query...)
		binary.BigEndian.PutUint16(r[2:4], 0x8180)
		r[7] = 1
		r[11] = 1
		r = append(r, wireRR("wire.test.", 1, 1, []byte{8, 8, 8, 9})...)
		padding := size - len(r) - 15
		data := []byte{0xfd, 0xe9, byte(padding >> 8), byte(padding)}
		data = append(data, make([]byte, padding)...)
		opt := wireRR(".", 41, 4096, data)
		for i := 5; i < 9; i++ {
			opt[i] = 0
		}
		r = append(r, opt...)
		if len(r) != size {
			t.Fatalf("fixture size %d != %d", len(r), size)
		}
		answers, err := validateComparisonDNS(query, r)
		if size == 4096 {
			if err != nil || len(answers) != 1 {
				t.Fatalf("bounded packet lost: %v %v", answers, err)
			}
		} else if err == nil {
			t.Fatal("oversized packet accepted")
		}
	}
}

func TestDNSReferenceRejectsInvalidNamesBeforeIO(t *testing.T) {
	endpoint, calls := wireFixture(t, nil)
	r := wireResolver(t, "reference", endpoint)
	for _, host := range []string{"", ".", "a..test", "a.test..", " white.test", "bad\\x00.test", strings.Repeat("a", 64) + ".test", strings.Repeat("long.", 1000)} {
		answers, err := r.LookupType(context.Background(), host, "A")
		if err == nil || len(answers) != 0 {
			t.Fatalf("invalid name admitted: %q %v %v", host, answers, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("invalid name sent to endpoint: %d", calls.Load())
	}
}

func TestDNSNativeDialRetainsComparisonDeadline(t *testing.T) {
	endpoint, _, _ := dnsLoopback(t)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	expected, _ := ctx.Deadline()
	observed := make(chan time.Time, 4)
	resolver := &net.Resolver{Dial: func(ctx context.Context, network, _ string) (net.Conn, error) {
		deadline, _ := ctx.Deadline()
		observed <- deadline
		return (&net.Dialer{}).DialContext(ctx, network, endpoint)
	}}
	answers, err := (DNSChecker{Resolver: resolver}).systemRecordResolver().LookupType(ctx, "wire.test.", "A")
	if err != nil || len(answers) != 1 {
		t.Fatalf("lookup failed: %v %v", answers, err)
	}
	select {
	case deadline := <-observed:
		if deadline.IsZero() || deadline.After(expected) {
			t.Fatalf("injected Dial deadline expanded by native resolver: got=%v expected<=%v", deadline, expected)
		}
	default:
		t.Fatal("Dial not exercised")
	}
}

func FuzzDNSComparisonWire(f *testing.F) {
	query := make([]byte, 12)
	query[0] = 1
	query[5] = 1
	query = append(query, wireName("wire.test.")...)
	query = append(query, 0, 1, 0, 1)
	response := append([]byte{}, query...)
	binary.BigEndian.PutUint16(response[2:4], 0x8180)
	response[7] = 1
	response = append(response, wireRR("wire.test.", 1, 1, []byte{8, 8, 8, 9})...)
	f.Add(response)
	f.Add([]byte{0xc0})
	f.Add(append(append([]byte{}, response...), 0xc0))
	f.Fuzz(func(t *testing.T, packet []byte) {
		answers, err := validateComparisonDNS(query, packet)
		if err == nil && !validComparisonA(answers) {
			t.Fatalf("unbounded or invalid successful evidence: %v", answers)
		}
		if err != nil && len(answers) != 0 {
			t.Fatalf("partial evidence escaped: %v %v", answers, err)
		}
	})
}

func TestDNSWireCompleteControl(t *testing.T) {
	for _, side := range []string{"system", "reference"} {
		t.Run(side, func(t *testing.T) {
			endpoint, calls := wireFixture(t, nil)
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			answers, err := wireResolver(t, side, endpoint).LookupType(ctx, "control.test.", "A")
			if err != nil || !reflect.DeepEqual(answers, []string{"8.8.8.9"}) || calls.Load() != 1 {
				t.Fatalf("complete response lost: %v %v calls=%d", answers, err, calls.Load())
			}
		})
	}
}
