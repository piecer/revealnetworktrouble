package diagnostic

import (
	"errors"
	"net"
	"net/http/httptrace"
	"testing"
	"time"
)

// ConnectDone identifies an endpoint, not a connection. A completed TCP dial
// may still be negotiating TLS when another dial to the same endpoint starts.
// Neither successful connection can be attributed uniquely by RemoteAddr.
func TestStageTimingConnectSequentialSameEndpointAmbiguity(t *testing.T) {
	for _, test := range []struct {
		name               string
		selectSecond       bool
		retryBeforeDone    bool
		retryAfterDone     bool
		failedAttemptAfter bool
	}{
		{name: "select_first_success"},
		{name: "select_second_success", selectSecond: true},
		{name: "later_failure_cannot_clear_ambiguity", failedAttemptAfter: true},
		{name: "retry_before_old_success_completes", retryBeforeDone: true},
		{name: "retry_after_unselected_success", retryAfterDone: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			clock := time.Unix(1700000000, 0).UTC()
			observer := newStageTimingObserver(func() time.Time { return clock })
			trace := observer.trace()
			const endpoint = "192.0.2.1:443"
			first := &stageTimingTestConn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443}}
			second := &stageTimingTestConn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443}}

			trace.GetConn("example.test:443")
			trace.ConnectStart("tcp", endpoint)
			clock = clock.Add(11 * time.Millisecond)
			if test.retryBeforeDone {
				trace.GetConn("example.test:443")
			}
			trace.ConnectDone("tcp", endpoint, nil)
			if test.retryAfterDone {
				trace.GetConn("example.test:443")
			}

			// The TCP callbacks do not overlap, but both successes remain
			// possible candidates until GotConn selects an actual connection.
			trace.ConnectStart("tcp", endpoint)
			clock = clock.Add(23 * time.Millisecond)
			trace.ConnectDone("tcp", endpoint, nil)
			if test.failedAttemptAfter {
				trace.ConnectStart("tcp", endpoint)
				clock = clock.Add(5 * time.Millisecond)
				trace.ConnectDone("tcp", endpoint, errors.New("later dial failed"))
			}
			selected := first
			if test.selectSecond {
				selected = second
			}
			trace.GotConn(httptrace.GotConnInfo{Conn: selected})
			trace.WroteRequest(httptrace.WroteRequestInfo{})
			clock = clock.Add(7 * time.Millisecond)
			trace.GotFirstResponseByte()

			observed := observer.ObservedDurations()
			if duration, exists := observed[ResultDetailConnectPhaseMS]; exists {
				t.Errorf("ambiguous same-endpoint successes published connect duration %dms: %v", duration, observed)
			}
			if duration, exists := observed[ResultDetailTTFBPhaseMS]; !exists || duration != 7 {
				t.Errorf("uncertain connect evidence discarded independent TTFB: %v", observed)
			}
		})
	}
}

func TestStageTimingConnectAmbiguousMatchingNetworkAlias(t *testing.T) {
	clock := time.Unix(1700000000, 0).UTC()
	observer := newStageTimingObserver(func() time.Time { return clock })
	trace := observer.trace()
	const endpoint = "192.0.2.1:443"
	trace.GetConn("example.test:443")
	for _, network := range []string{"tcp", "tcp", "tcp4"} {
		trace.ConnectStart(network, endpoint)
		clock = clock.Add(11 * time.Millisecond)
		trace.ConnectDone(network, endpoint, nil)
	}
	// TCPAddr reports "tcp" for both network spellings. The ambiguous tcp
	// group must not be ignored while treating tcp4 as the unique candidate.
	trace.GotConn(httptrace.GotConnInfo{Conn: &stageTimingTestConn{
		remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443},
	}})
	if observed := observer.ObservedDurations(); observed[ResultDetailConnectPhaseMS] != 0 {
		t.Fatalf("matching ambiguous candidate was discarded to invent uniqueness: %v", observed)
	}
	if _, exists := observer.ObservedDurations()[ResultDetailConnectPhaseMS]; exists {
		t.Fatal("ambiguous connect duration must be absent, not zero")
	}
}

// A failed dial is not a successful candidate. A connection already selected
// in an earlier generation must not prevent a definitive retry measurement.
func TestStageTimingConnectSameEndpointDefinitiveRetry(t *testing.T) {
	for _, selectedEarlier := range []bool{false, true} {
		name := "failed_then_success"
		if selectedEarlier {
			name = "new_generation_after_selected_success"
		}
		t.Run(name, func(t *testing.T) {
			clock := time.Unix(1700000000, 0).UTC()
			observer := newStageTimingObserver(func() time.Time { return clock })
			trace := observer.trace()
			const endpoint = "192.0.2.1:443"
			connection := &stageTimingTestConn{remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443}}
			trace.GetConn("example.test:443")
			trace.ConnectStart("tcp", endpoint)
			clock = clock.Add(11 * time.Millisecond)
			if selectedEarlier {
				trace.ConnectDone("tcp", endpoint, nil)
				trace.GotConn(httptrace.GotConnInfo{Conn: connection})
				trace.WroteRequest(httptrace.WroteRequestInfo{Err: errors.New("retry stale connection")})
				trace.GetConn("example.test:443")
			} else {
				trace.ConnectDone("tcp", endpoint, errors.New("dial failed"))
			}
			trace.ConnectStart("tcp", endpoint)
			clock = clock.Add(23 * time.Millisecond)
			trace.ConnectDone("tcp", endpoint, nil)
			trace.GotConn(httptrace.GotConnInfo{Conn: connection})

			observed := observer.ObservedDurations()
			if duration, exists := observed[ResultDetailConnectPhaseMS]; !exists || duration != 23 {
				t.Fatalf("definitive same-endpoint retry lost its duration: %v", observed)
			}
		})
	}
}

// Ambiguity only defeats selection when that key could identify the selected
// connection. Other endpoints and incompatible networks remain irrelevant.
func TestStageTimingConnectUnrelatedAmbiguityDoesNotHideWinner(t *testing.T) {
	for _, test := range []struct {
		name    string
		network string
		address string
	}{
		{name: "other_endpoint", network: "tcp", address: "192.0.2.2:443"},
		{name: "incompatible_network", network: "udp", address: "192.0.2.1:443"},
	} {
		t.Run(test.name, func(t *testing.T) {
			clock := time.Unix(1700000000, 0).UTC()
			observer := newStageTimingObserver(func() time.Time { return clock })
			trace := observer.trace()
			trace.GetConn("example.test:443")
			for i := 0; i < 2; i++ {
				trace.ConnectStart(test.network, test.address)
				clock = clock.Add(3 * time.Millisecond)
				trace.ConnectDone(test.network, test.address, nil)
			}
			trace.ConnectStart("tcp4", "192.0.2.1:443")
			clock = clock.Add(11 * time.Millisecond)
			trace.ConnectDone("tcp4", "192.0.2.1:443", nil)
			trace.GotConn(httptrace.GotConnInfo{Conn: &stageTimingTestConn{
				remote: &net.TCPAddr{IP: net.ParseIP("192.0.2.1"), Port: 443},
			}})
			trace.WroteRequest(httptrace.WroteRequestInfo{})
			clock = clock.Add(7 * time.Millisecond)
			trace.GotFirstResponseByte()
			observed := observer.ObservedDurations()
			if len(observed) != 2 || observed[ResultDetailConnectPhaseMS] != 11 || observed[ResultDetailTTFBPhaseMS] != 7 {
				t.Fatalf("unrelated ambiguity changed definitive timing: %v", observed)
			}
		})
	}
}
