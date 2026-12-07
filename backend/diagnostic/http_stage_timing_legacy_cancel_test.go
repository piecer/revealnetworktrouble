package diagnostic

import (
	"context"
	"errors"
	"io"
	"net/http"
	"sync"
	"testing"
	"time"
)

const stageTimingLegacyGuard = 2 * time.Second

// The installed Go client.go calls setRequestCancel before the outer
// RoundTripper (lines 259-264). Its timer closes Request.Cancel, then calls
// CancelRequest on that outer transport (lines 384-392). The request passed to
// the base transport has another identity after stageTimingTransport.WithContext.
// cancelTimerBody keeps Client.Timeout active through body reads (lines 299-304,
// 985-1002). Both paths must still reach a context-unaware legacy transport.
func TestHTTPStageTimingLegacyCancelRequestTimeout(t *testing.T) {
	for _, bodyWait := range []bool{false, true} {
		phase := "header_wait"
		if bodyWait {
			phase = "response_body_wait"
		}
		t.Run(phase, func(t *testing.T) {
			for _, useChecker := range []bool{false, true} {
				mode := "direct_client_control"
				if useChecker {
					mode = "configured_checker"
				}
				t.Run(mode, func(t *testing.T) {
					base := newStageTimingLegacyTransport(bodyWait)
					const timeout = 250 * time.Millisecond
					client := &http.Client{Transport: base, Timeout: timeout}
					workerDone := make(chan struct{})
					var result Result
					var directErr error

					// Register cleanup before starting the only test-owned worker.
					// A RED must release and join it, not leave a timed-out goroutine
					// stuck inside RoundTrip or Read. Closing backstop also releases
					// any late entry if an implementation incorrectly returns early.
					t.Cleanup(func() {
						base.releaseForTest()
						if !stageTimingLegacyWait(workerDone) {
							t.Error("owned cleanup could not join checker/client worker")
						}
						if stageTimingLegacyClosed(base.entered) && !stageTimingLegacyWait(base.roundTripDone) {
							t.Error("owned cleanup could not join physical RoundTrip")
						}
						if bodyWait && stageTimingLegacyClosed(base.waiting) && !stageTimingLegacyWait(base.readDone) {
							t.Error("owned cleanup could not join physical response-body Read")
						}
					})

					go func() {
						defer close(workerDone)
						if useChecker {
							result = (HTTPChecker{Client: client, Policy: nil}).Check(context.Background(), Target{
								Kind: KindHTTP, Address: "http://legacy.example.test/",
							})
							return
						}
						response, err := client.Get("http://legacy.example.test/")
						if err == nil {
							_, err = io.Copy(io.Discard, response.Body)
							_ = response.Body.Close()
						}
						directErr = err
					}()

					if !stageTimingLegacyWait(base.entered) {
						t.Fatal("legacy RoundTrip was not entered")
					}
					if !stageTimingLegacyWait(base.waiting) {
						t.Fatal("legacy transport did not reach the requested blocking phase")
					}
					base.mu.Lock()
					request := base.request
					base.mu.Unlock()
					if request.Cancel == nil || !stageTimingLegacyWait(request.Cancel) {
						t.Fatal("net/http Client.Timeout did not close the installed Request.Cancel")
					}

					// This barrier observes the actual net/http timeout, not a sleep.
					// The backstop cannot make this assertion pass on the broken code.
					if !stageTimingLegacyWait(workerDone) {
						t.Error("Client.Timeout fired but the checker/client did not return; legacy cancellation was lost")
						base.releaseForTest()
						if !stageTimingLegacyWait(workerDone) {
							t.Fatal("test-owned backstop did not settle the worker")
						}
						t.Log("owned backstop released and joined the blocked worker after RED")
					}
					if !stageTimingLegacyWait(base.roundTripDone) {
						t.Error("logical timeout returned with the physical RoundTrip still active")
					}
					if bodyWait && !stageTimingLegacyWait(base.readDone) {
						t.Error("logical timeout returned with the physical body Read still active")
					}
					if bodyWait && !stageTimingLegacyWait(base.bodyClosed) {
						t.Error("returned response body was not closed")
					}

					base.mu.Lock()
					calls, mismatches := base.cancelCalls, base.cancelMismatches
					closes, idleCloses := base.closeCalls, base.idleCloseCalls
					base.mu.Unlock()
					if calls != 1 || mismatches != 0 {
						t.Errorf("CancelRequest must receive the exact base RoundTrip request once: calls=%d identity_mismatches=%d", calls, mismatches)
					}
					if calls != 0 && !stageTimingLegacyWait(base.cancelDone) {
						t.Error("legacy CancelRequest callback did not physically settle")
					}
					if closes != 0 || idleCloses != 0 {
						t.Errorf("caller-owned transport was closed: Close=%d CloseIdleConnections=%d", closes, idleCloses)
					}
					if client.Timeout != timeout || client.Transport != base {
						t.Error("configured client Timeout or Transport was mutated")
					}
					if useChecker {
						if result.Status != StatusUnreachable || result.ErrorCode != "timeout" {
							t.Errorf("Client.Timeout outcome changed: %+v", result)
						}
					} else if !errors.Is(directErr, context.DeadlineExceeded) {
						t.Errorf("direct-client control did not return a timeout: %v", directErr)
					}
				})
			}
		})
	}
}

// No socket or transport-owned goroutine is created. RoundTrip or Body.Read
// blocks synchronously in the joined checker/client worker. Neither Context nor
// Request.Cancel releases it: only a matching CancelRequest, Body.Close, or the
// explicitly test-owned cleanup backstop can do that.
type stageTimingLegacyTransport struct {
	mu               sync.Mutex
	request          *http.Request
	bodyWait         bool
	cancelCalls      int
	cancelMismatches int
	closeCalls       int
	idleCloseCalls   int
	entered          chan struct{}
	waiting          chan struct{}
	roundTripDone    chan struct{}
	readDone         chan struct{}
	bodyClosed       chan struct{}
	cancelled        chan struct{}
	cancelDone       chan struct{}
	backstop         chan struct{}
	waitOnce         sync.Once
	readDoneOnce     sync.Once
	bodyCloseOnce    sync.Once
	cancelOnce       sync.Once
	cancelDoneOnce   sync.Once
	backstopOnce     sync.Once
}

func newStageTimingLegacyTransport(bodyWait bool) *stageTimingLegacyTransport {
	return &stageTimingLegacyTransport{
		bodyWait: bodyWait,
		entered:  make(chan struct{}), waiting: make(chan struct{}),
		roundTripDone: make(chan struct{}), readDone: make(chan struct{}),
		bodyClosed: make(chan struct{}), cancelled: make(chan struct{}),
		cancelDone: make(chan struct{}), backstop: make(chan struct{}),
	}
}

func (t *stageTimingLegacyTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	t.mu.Lock()
	t.request = request
	t.mu.Unlock()
	close(t.entered)
	defer close(t.roundTripDone)
	if !t.bodyWait {
		return nil, t.waitForCancellation()
	}
	return &http.Response{
		StatusCode: http.StatusOK, Proto: "HTTP/1.1", Header: make(http.Header),
		Body: &stageTimingLegacyBody{transport: t}, ContentLength: -1, Request: request,
	}, nil
}

func (t *stageTimingLegacyTransport) waitForCancellation() error {
	t.waitOnce.Do(func() { close(t.waiting) })
	select {
	case <-t.cancelled:
		return errors.New("legacy transport CancelRequest")
	case <-t.bodyClosed:
		return io.ErrClosedPipe
	case <-t.backstop:
		return errors.New("test-owned cleanup released legacy transport")
	}
}

func (t *stageTimingLegacyTransport) CancelRequest(request *http.Request) {
	t.mu.Lock()
	t.cancelCalls++
	matches := request == t.request
	if !matches {
		t.cancelMismatches++
	}
	t.mu.Unlock()
	if matches {
		t.cancelOnce.Do(func() { close(t.cancelled) })
	}
	t.cancelDoneOnce.Do(func() { close(t.cancelDone) })
}

func (t *stageTimingLegacyTransport) CloseIdleConnections() {
	t.mu.Lock()
	t.idleCloseCalls++
	t.mu.Unlock()
}

func (t *stageTimingLegacyTransport) Close() error {
	t.mu.Lock()
	t.closeCalls++
	t.mu.Unlock()
	return nil
}

func (t *stageTimingLegacyTransport) releaseForTest() {
	t.backstopOnce.Do(func() { close(t.backstop) })
}

type stageTimingLegacyBody struct {
	transport *stageTimingLegacyTransport
}

func (b *stageTimingLegacyBody) Read(_ []byte) (int, error) {
	defer b.transport.readDoneOnce.Do(func() { close(b.transport.readDone) })
	return 0, b.transport.waitForCancellation()
}

func (b *stageTimingLegacyBody) Close() error {
	b.transport.bodyCloseOnce.Do(func() { close(b.transport.bodyClosed) })
	return nil
}

func stageTimingLegacyWait(done <-chan struct{}) bool {
	timer := time.NewTimer(stageTimingLegacyGuard)
	defer timer.Stop()
	select {
	case <-done:
		return true
	case <-timer.C:
		return false
	}
}

func stageTimingLegacyClosed(done <-chan struct{}) bool {
	select {
	case <-done:
		return true
	default:
		return false
	}
}
