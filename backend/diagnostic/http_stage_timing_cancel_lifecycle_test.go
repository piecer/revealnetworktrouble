package diagnostic

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptrace"
	"testing"
)

// net/http closes Request.Cancel before calling the outer CancelRequest. If
// that happens before RoundTrip registers its clone, it must not start work or
// retain a pending-request map. An already-cancelled context is also terminal.
func TestStageTimingLegacyCancellationBeforeRegistration(t *testing.T) {
	for _, mode := range []string{"client_cancel_channel", "cancelled_context"} {
		t.Run(mode, func(t *testing.T) {
			body := &stageTimingLifecycleBody{}
			request, err := http.NewRequest(http.MethodGet, "http://legacy.example.test/", body)
			if err != nil {
				t.Fatal(err)
			}
			if mode == "client_cancel_channel" {
				cancelled := make(chan struct{})
				request.Cancel = cancelled
				close(cancelled)
			} else {
				ctx, cancel := context.WithCancel(request.Context())
				cancel()
				request = request.WithContext(ctx)
			}
			calls, cancels := 0, 0
			transport := &stageTimingTransport{base: stageTimingLifecycleTransport{
				roundTrip: func(*http.Request) (*http.Response, error) {
					calls++
					return &http.Response{StatusCode: 200, Body: http.NoBody}, nil
				},
				cancel: func(*http.Request) { cancels++ },
			}}
			transport.CancelRequest(request)
			response, err := transport.RoundTrip(request)
			if response != nil && response.Body != nil {
				_ = response.Body.Close()
			}
			if response != nil || !errors.Is(err, context.Canceled) {
				t.Errorf("pre-registration cancellation started an exchange: response=%v error=%v", response, err)
			}
			if calls != 0 || cancels != 0 || body.closes != 1 {
				t.Errorf("pre-registration ownership: RoundTrip=%d CancelRequest=%d request-body closes=%d", calls, cancels, body.closes)
			}
			stageTimingAssertNoActiveExchange(t, transport)
		})
	}
}

func TestStageTimingLegacyCancellationSettlesAtExchangeBoundary(t *testing.T) {
	for _, mode := range []string{"body_close", "body_eof", "body_error", "roundtrip_error", "nil_response", "nil_body", "no_body"} {
		t.Run(mode, func(t *testing.T) {
			body := &stageTimingLifecycleBody{}
			if mode == "body_error" {
				body.readErr = errors.New("body failure")
			}
			var traced *http.Request
			cancels := 0
			var transport *stageTimingTransport
			transport = &stageTimingTransport{base: stageTimingLifecycleTransport{
				roundTrip: func(request *http.Request) (*http.Response, error) {
					traced = request
					switch mode {
					case "roundtrip_error":
						return nil, errors.New("round trip failed")
					case "nil_response":
						return nil, nil
					case "nil_body":
						return &http.Response{StatusCode: 200, Request: request}, nil
					case "no_body":
						return &http.Response{StatusCode: 200, Request: request, Body: http.NoBody}, nil
					default:
						return &http.Response{StatusCode: 200, Request: request, Body: body}, nil
					}
				},
				cancel: func(request *http.Request) {
					cancels++
					if request != traced {
						t.Error("cancellation did not preserve the base request identity")
					}
					// Caller callbacks must run outside the wrapper's mutex.
					if !transport.mu.TryLock() {
						t.Error("caller CancelRequest invoked while wrapper mutex held")
					} else {
						transport.mu.Unlock()
					}
				},
			}}
			request, err := http.NewRequest(http.MethodGet, "http://legacy.example.test/", nil)
			if err != nil {
				t.Fatal(err)
			}
			response, roundTripErr := transport.RoundTrip(request)
			if response != nil && response.Body != nil {
				t.Cleanup(func() { _ = response.Body.Close() })
			}
			if traced == request || traced == nil || httptrace.ContextClientTrace(traced.Context()) == nil {
				t.Fatal("base transport did not receive a separately traced request")
			}
			wantCancels := 0
			switch mode {
			case "body_close", "body_eof", "body_error":
				if roundTripErr != nil || response == nil || response.Body == nil {
					t.Fatalf("body exchange failed: response=%v error=%v", response, roundTripErr)
				}
				transport.CancelRequest(request)
				transport.CancelRequest(request) // Repeated cancellation is idempotent.
				wantCancels = 1
				if mode == "body_close" {
					if err := response.Body.Close(); err != nil {
						t.Fatal(err)
					}
				} else {
					wantErr := io.EOF
					if body.readErr != nil {
						wantErr = body.readErr
					}
					if _, err := response.Body.Read(make([]byte, 1)); !errors.Is(err, wantErr) {
						t.Fatalf("terminal body error changed: got %v, want %v", err, wantErr)
					}
				}
			}
			stageTimingAssertNoActiveExchange(t, transport)
			transport.CancelRequest(request)
			if cancels != wantCancels {
				t.Errorf("cancellation escaped exchange lifetime: got %d calls, want %d", cancels, wantCancels)
			}
		})
	}
}

// checkHTTP owns a serial Client.Do: redirects finish the previous body before
// starting the next exchange. A late old timer or repeated old Body.Close must
// neither cancel nor unregister the new request, even at the same URL.
func TestStageTimingLegacyCancellationIgnoresStaleRequests(t *testing.T) {
	var traced [2]*http.Request
	var cancelled [2]*http.Request
	trips, cancels := 0, 0
	transport := &stageTimingTransport{base: stageTimingLifecycleTransport{
		roundTrip: func(request *http.Request) (*http.Response, error) {
			if trips >= len(traced) {
				return nil, errors.New("unexpected extra exchange")
			}
			traced[trips] = request
			trips++
			return &http.Response{StatusCode: 200, Request: request, Body: &stageTimingLifecycleBody{}}, nil
		},
		cancel: func(request *http.Request) {
			if cancels < len(cancelled) {
				cancelled[cancels] = request
			}
			cancels++
		},
	}}
	first, err := http.NewRequest(http.MethodGet, "http://legacy.example.test/", nil)
	if err != nil {
		t.Fatal(err)
	}
	firstResponse, err := transport.RoundTrip(first)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = firstResponse.Body.Close() })
	if err := firstResponse.Body.Close(); err != nil {
		t.Fatal(err)
	}
	stageTimingAssertNoActiveExchange(t, transport)

	second := first.Clone(first.Context())
	secondResponse, err := transport.RoundTrip(second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = secondResponse.Body.Close() })
	_ = firstResponse.Body.Close()
	transport.CancelRequest(first)
	transport.CancelRequest(first.Clone(first.Context())) // Unknown identity.
	if cancels != 0 {
		t.Fatal("stale or unknown request cancelled the next exchange")
	}
	transport.CancelRequest(second)
	if cancels != 1 || cancelled[0] != traced[1] || cancelled[0] == second {
		t.Fatalf("active exchange lost its exact clone identity: calls=%d", cancels)
	}
	_ = secondResponse.Body.Close()
	stageTimingAssertNoActiveExchange(t, transport)
	transport.CancelRequest(second)
	transport.CancelRequest(first)
	stageTimingAssertNoActiveExchange(t, transport)
	if cancels != 1 {
		t.Fatalf("settled requests retained cancellation ownership: calls=%d", cancels)
	}
}

func stageTimingAssertNoActiveExchange(t *testing.T, transport *stageTimingTransport) {
	t.Helper()
	transport.mu.Lock()
	active := transport.active != nil
	transport.mu.Unlock()
	if active {
		t.Error("finished exchange retained request cancellation state")
	}
}

type stageTimingLifecycleTransport struct {
	roundTrip func(*http.Request) (*http.Response, error)
	cancel    func(*http.Request)
}

func (t stageTimingLifecycleTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return t.roundTrip(request)
}

func (t stageTimingLifecycleTransport) CancelRequest(request *http.Request) {
	t.cancel(request)
}

type stageTimingLifecycleBody struct {
	readErr error
	closes  int
}

func (b *stageTimingLifecycleBody) Read(_ []byte) (int, error) {
	if b.readErr != nil {
		return 0, b.readErr
	}
	return 0, io.EOF
}

func (b *stageTimingLifecycleBody) Close() error {
	b.closes++
	return nil
}
