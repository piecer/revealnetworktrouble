package diagnostic

import (
	"context"
	"crypto/tls"
	"io"
	"net/http"
	"net/http/httptrace"
	"sync"
	"time"
)

// stageTimingTransport owns one observer per RoundTrip, not per Client.Do.
// Redirects inherit the original request context, so attaching the trace here
// avoids composing observers from earlier hops and excludes body draining and
// CheckRedirect work. Snapshot before returning: late callbacks from an earlier
// exchange must not change the final response's measurements.
type stageTimingTransport struct {
	base      http.RoundTripper
	now       func() time.Time
	mu        sync.Mutex
	durations map[string]int64
	// Each instance belongs to one checkHTTP Client.Do. Redirects finish the
	// previous response body before the next RoundTrip, so one slot suffices.
	active *stageTimingExchange
}

type stageTimingExchange struct {
	request   *http.Request
	traced    *http.Request
	cancelled bool
}

func (t *stageTimingTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	observer := newStageTimingObserver(t.now)
	traced := request.WithContext(httptrace.WithClientTrace(request.Context(), observer.trace()))
	exchange := &stageTimingExchange{request: request, traced: traced}
	t.mu.Lock()
	// net/http closes Request.Cancel before invoking CancelRequest. Check it
	// while registering, so cancellation before registration needs no retained
	// unknown-request entries and cannot be lost by the WithContext clone.
	err := request.Context().Err()
	if err == nil {
		select {
		case <-request.Cancel:
			err = context.Canceled
		default:
		}
	}
	if err != nil {
		t.durations = nil
		t.mu.Unlock()
		if request.Body != nil {
			_ = request.Body.Close()
		}
		return nil, err
	}
	t.active = exchange
	t.mu.Unlock()

	response, err := t.base.RoundTrip(traced)
	t.mu.Lock()
	t.durations = observer.ObservedDurations()
	t.mu.Unlock()
	if err != nil || response == nil || response.Body == nil || response.Body == http.NoBody {
		t.finishExchange(exchange)
	} else {
		// Client.Timeout also covers reading the returned body. Retain the
		// exact request identity until the body terminates, not just headers.
		response.Body = &stageTimingBody{ReadCloser: response.Body, finish: func() { t.finishExchange(exchange) }}
	}
	return response, err
}

func (t *stageTimingTransport) CancelRequest(request *http.Request) {
	canceler, ok := t.base.(interface{ CancelRequest(*http.Request) })
	if !ok {
		return
	}
	t.mu.Lock()
	exchange := t.active
	if exchange == nil || exchange.request != request || exchange.cancelled {
		t.mu.Unlock()
		return
	}
	exchange.cancelled = true
	traced := exchange.traced
	t.mu.Unlock()
	// Never invoke caller-owned code under our mutex. A late cancellation
	// still addresses only its original clone, never a subsequent redirect.
	canceler.CancelRequest(traced)
}

func (t *stageTimingTransport) finishExchange(exchange *stageTimingExchange) {
	t.mu.Lock()
	if t.active == exchange {
		t.active = nil
	}
	t.mu.Unlock()
}

type stageTimingBody struct {
	io.ReadCloser
	finish func()
}

func (b *stageTimingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err != nil {
		b.finish()
	}
	return n, err
}

func (b *stageTimingBody) Close() error {
	defer b.finish()
	return b.ReadCloser.Close()
}

func (t *stageTimingTransport) ObservedDurations() map[string]int64 {
	t.mu.Lock()
	defer t.mu.Unlock()
	observed := make(map[string]int64, len(t.durations))
	for key, duration := range t.durations {
		observed[key] = duration
	}
	return observed
}

// stageTimingObserver records completed phases of the selected connection and
// request. Failed, ambiguous and unobserved phases stay absent, never zero.
// GotConn excludes speculative setup work when an idle connection wins.
type stageTimingObserver struct {
	mu               sync.Mutex
	now              func() time.Time
	starts           map[string]stagePhaseStart
	abandoned        map[string]bool
	durations        map[string]int64
	connects         map[stageConnectKey]*stageConnectAttempt
	generation       uint64
	connectionChosen bool
}

type stagePhaseStart struct {
	time       time.Time
	generation uint64
}

type stageConnectKey struct {
	network string
	address string
}

type stageConnectAttempt struct {
	start      time.Time
	generation uint64
	duration   int64
	pending    bool
	succeeded  bool
	selected   bool
	ambiguous  bool
}

func newStageTimingObserver(now func() time.Time) *stageTimingObserver {
	clock := now
	if clock == nil {
		clock = time.Now
	}
	return &stageTimingObserver{
		now:       clock,
		starts:    map[string]stagePhaseStart{},
		abandoned: map[string]bool{},
		durations: map[string]int64{},
		connects:  map[stageConnectKey]*stageConnectAttempt{},
	}
}

func (o *stageTimingObserver) trace() *httptrace.ClientTrace {
	return &httptrace.ClientTrace{
		GetConn: o.getConn,
		DNSStart: func(_ httptrace.DNSStartInfo) {
			o.begin(ResultDetailDNSPhaseMS)
		},
		DNSDone: func(info httptrace.DNSDoneInfo) {
			o.complete(ResultDetailDNSPhaseMS, info.Err)
		},
		ConnectStart: o.connectStart,
		ConnectDone:  o.connectDone,
		GotConn:      o.gotConn,
		TLSHandshakeStart: func() {
			o.begin(ResultDetailTLSPhaseMS)
		},
		TLSHandshakeDone: func(_ tls.ConnectionState, err error) {
			o.complete(ResultDetailTLSPhaseMS, err)
		},
		WroteRequest: o.wroteRequest,
		GotFirstResponseByte: func() {
			o.complete(ResultDetailTTFBPhaseMS, nil)
		},
	}
}

func (o *stageTimingObserver) getConn(_ string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	// Transport may retry inside a RoundTrip. Keep pending event identities
	// so a late old completion cannot pair with a new start at the same key.
	o.generation++
	o.connectionChosen = false
	clear(o.durations)
}

func (o *stageTimingObserver) wroteRequest(info httptrace.WroteRequestInfo) {
	o.mu.Lock()
	defer o.mu.Unlock()
	delete(o.starts, ResultDetailTTFBPhaseMS)
	delete(o.durations, ResultDetailTTFBPhaseMS)
	if info.Err == nil {
		o.starts[ResultDetailTTFBPhaseMS] = stagePhaseStart{o.now(), o.generation}
	}
}

func (o *stageTimingObserver) connectStart(network, address string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	key := stageConnectKey{network, address}
	if previous := o.connects[key]; previous != nil {
		// httptrace has no attempt ID. A successful TCP dial may still be
		// negotiating TLS when another dial to that endpoint starts. Keep
		// the ambiguity across retries unless the old success was uniquely
		// selected in an earlier generation.
		unresolvedSuccess := previous.succeeded && (!previous.selected || previous.generation == o.generation)
		if previous.pending || previous.ambiguous || unresolvedSuccess {
			previous.ambiguous = true
			return
		}
	} else if len(o.connects) >= maxDialDiagnosticAddresses {
		// Keep observation memory bounded even for a custom dialer.
		return
	}
	o.connects[key] = &stageConnectAttempt{start: o.now(), generation: o.generation, pending: true}
}

func (o *stageTimingObserver) connectDone(network, address string, err error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	attempt := o.connects[stageConnectKey{network, address}]
	if attempt == nil || !attempt.pending || attempt.ambiguous {
		return
	}
	attempt.pending = false
	if err == nil {
		attempt.succeeded = true
		attempt.duration = o.now().Sub(attempt.start).Milliseconds()
	}
}

func (o *stageTimingObserver) gotConn(info httptrace.GotConnInfo) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.connectionChosen = true
	delete(o.durations, ResultDetailConnectPhaseMS)
	if info.Reused {
		// A speculative dial/lookup may have run even though the transport
		// ultimately selected an idle connection.
		delete(o.durations, ResultDetailDNSPhaseMS)
		delete(o.durations, ResultDetailTLSPhaseMS)
		return
	}
	if info.Conn == nil || info.Conn.RemoteAddr() == nil {
		return
	}
	remote := info.Conn.RemoteAddr()
	var selected *stageConnectAttempt
	for key, attempt := range o.connects {
		networkMatches := key.network == remote.Network() ||
			(remote.Network() == "tcp" && (key.network == "tcp4" || key.network == "tcp6"))
		if key.address != remote.String() || !networkMatches {
			continue
		}
		if attempt.ambiguous {
			// A matching ambiguous key still represents possible connections,
			// including network aliases. It defeats uniqueness, not relevance.
			return
		}
		if !attempt.succeeded || attempt.generation != o.generation {
			continue
		}
		if selected != nil {
			return // Multiple matching successes are not a unique observation.
		}
		selected = attempt
	}
	if selected != nil {
		selected.selected = true
		o.durations[ResultDetailConnectPhaseMS] = selected.duration
	}
}

func (o *stageTimingObserver) begin(key string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.connectionChosen {
		return
	}
	delete(o.durations, key)
	if _, exists := o.starts[key]; exists {
		// DNS/TLS callbacks have no identity to disambiguate overlapping work.
		o.abandoned[key] = true
		return
	}
	o.starts[key] = stagePhaseStart{o.now(), o.generation}
}

func (o *stageTimingObserver) complete(key string, err error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	start, ok := o.starts[key]
	delete(o.starts, key)
	if !ok || err != nil || o.abandoned[key] || start.generation != o.generation || (o.connectionChosen && key != ResultDetailTTFBPhaseMS) {
		return
	}
	o.durations[key] = o.now().Sub(start.time).Milliseconds()
}

func (o *stageTimingObserver) ObservedDurations() map[string]int64 {
	o.mu.Lock()
	defer o.mu.Unlock()
	observed := make(map[string]int64, len(o.durations))
	for key, duration := range o.durations {
		observed[key] = duration
	}
	return observed
}
