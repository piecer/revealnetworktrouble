package main

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	bolt "go.etcd.io/bbolt"
)

func TestFixedOriginAndLoopback(t *testing.T) {
	for _, args := range [][]string{nil, {"serve"}, {"init", "-admin", "bad name"}, {"serve", "-listen", "0.0.0.0:8443", "-origin", origin, "-cert", "missing", "-key", "missing"}} {
		if err := run(args); err == nil || len(args) > 4 && !strings.Contains(err.Error(), "loopback") {
			t.Fatal("unexpected CLI admission")
		}
	}
	s, dir, _ := fixture(t)
	s.db.Close()
	for _, bad := range []string{"http://console.example", origin + "/", origin + ":0", origin + ":443", origin + ":65536", "https://Console.example", "https://*.example", "https://user@console.example"} {
		if opened, err := openService(dir, bad); err == nil {
			opened.db.Close()
			t.Errorf("accepted non-browser origin %s", bad)
		}
	}
}

func TestListenCanceledBeforeBind(t *testing.T) {
	s, _, _ := fixture(t)
	occupied, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer occupied.Close()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := s.listen(ctx, occupied.Addr().String(), "", tls.Certificate{}); err != nil {
		t.Fatalf("canceled startup should skip binding: %v", err)
	}
}

func TestListenCanceledAfterBind(t *testing.T) {
	s, _, _ := fixture(t)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	var bound net.Listener
	bind := func(network, addr string) (net.Listener, error) {
		ln, err := net.Listen(network, addr)
		bound = ln
		cancel()
		return ln, err
	}
	var ready strings.Builder
	if err := s.listenWith(ctx, "127.0.0.1:0", "", tls.Certificate{}, bind, &ready); err != nil {
		t.Fatal(err)
	}
	if bound == nil || !errors.Is(bound.Close(), net.ErrClosed) {
		t.Fatal("expected the reserved socket to be closed")
	}
	if ready.Len() != 0 {
		t.Fatal("announced readiness after cancellation during bind")
	}
}

type cancelOnReady func()

func (cancel cancelOnReady) Write(p []byte) (int, error) {
	cancel()
	return len(p), nil
}

func TestListenShutdownAfterReady(t *testing.T) {
	s, _, _ := fixture(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := s.listenWith(ctx, "127.0.0.1:0", "", tls.Certificate{}, net.Listen, cancelOnReady(cancel)); err != nil {
		t.Fatal(err)
	}
	if ctx.Err() != context.Canceled {
		t.Fatal("expected graceful shutdown on cancellation after readiness")
	}
}

func TestRemoteBindIsExplicitAndTLSOnly(t *testing.T) {
	for _, test := range []struct {
		addr, origin string
		enable       bool
		want         string
	}{
		{"192.0.2.10:8443", origin, false, "loopback"},
		{"192.0.2.10:8443", origin, true, "TLS key"},
		{"[2001:db8::1]:8443", origin, true, "TLS key"},
		{"192.0.2.10:8443", "https://localhost:8443", true, "non-local"},
		{"192.0.2.10:8443", "http://console.example", true, "HTTPS origin"},
		{"0.0.0.0:8443", origin, true, "specific"},
		{"[::]:8443", origin, true, "specific"},
	} {
		args := []string{"serve", "-listen", test.addr, "-origin", test.origin, "-cert", "missing", "-key", "missing"}
		if test.enable {
			args = append(args, "-allow-remote")
		}
		if err := run(args); err == nil || !strings.Contains(err.Error(), test.want) {
			t.Errorf("%s: want %s, got %v", test.addr, test.want, err)
		}
	}
}

func TestIncompleteAuthorityIsNotRepaired(t *testing.T) {
	s, dir, _ := fixture(t)
	if err := s.db.Update(func(tx *bolt.Tx) error {
		b := tx.Bucket(usersKey)
		var fields map[string]json.RawMessage
		if err := json.Unmarshal(b.Get([]byte("owner")), &fields); err != nil {
			return err
		}
		delete(fields, "mustChange")
		data, err := json.Marshal(fields)
		if err != nil {
			return err
		}
		return b.Put([]byte("owner"), data)
	}); err != nil {
		t.Fatal(err)
	}
	s.db.Close()
	if opened, err := openService(dir, origin); err == nil {
		opened.db.Close()
		t.Fatal("implicitly defaulted missing authority")
	}
}

func TestExpiryDuringAuditRecordsWithheldDelivery(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	s.catalog = []target{{Kind: "dns", Address: "example.invalid"}}
	s.api = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(`{"private":true}`)) })
	start := s.sessions[tokenKey(a.cookie.Value)].Created
	// Cross the deadline precisely when the finish event becomes durable.
	s.now = func() time.Time {
		var last event
		err := s.db.View(func(tx *bolt.Tx) error {
			_, raw := tx.Bucket(auditKey).Cursor().Last()
			return json.Unmarshal(raw, &last)
		})
		if err != nil {
			t.Fatal(err)
		}
		if last.Action == "reports.finish" {
			return start.Add(lifetime)
		}
		return start
	}
	w := call(s, a, reports, example)
	status(t, w, 401)
	if strings.Contains(w.Body.String(), "private") {
		t.Fatal("delivered a result after expiry")
	}
	s.now = time.Now
	fresh := login(t, s, "owner", p)
	var events []event
	if err := json.Unmarshal(call(s, fresh, "/auth/audit", "").Body.Bytes(), &events); err != nil {
		t.Fatal(err)
	}
	observed := map[string]int{}
	for _, e := range events {
		if e.ID == w.Header().Get("X-Request-ID") {
			observed[e.Action] = e.Status
		}
	}
	if observed["reports.finish"] != 200 || observed["reports.withheld"] != 401 {
		t.Fatal("processing and delivery not distinguished", observed)
	}
}

func TestDeliveryFences(t *testing.T) {
	for _, scenario := range []string{"expired", "terminal-audit", "overflow", "already-cancelled"} {
		t.Run(scenario, func(t *testing.T) {
			s, _, p := fixture(t)
			a := login(t, s, "owner", p)
			if err := s.configure([]byte(`[{"kind":"dns","address":"example.invalid"}]`)); err != nil {
				t.Fatal(err)
			}
			hit := false
			s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				hit = true
				switch scenario {
				case "expired":
					end := s.sessions[tokenKey(a.cookie.Value)].Last.Add(idle)
					s.now = func() time.Time { return end }
				case "terminal-audit":
					if err := s.db.Update(func(tx *bolt.Tx) error { return tx.DeleteBucket(auditKey) }); err != nil {
						t.Error(err)
					}
				case "overflow":
					if _, err := w.Write(make([]byte, (4<<20)+1)); err == nil {
						t.Error("overflow accepted")
					}
				}
				w.Write([]byte(`{"private":true}`))
			})
			w := call(s, a, reports, example, func(r *http.Request) {
				if scenario == "already-cancelled" {
					ctx, cancel := context.WithCancel(r.Context())
					cancel()
					*r = *r.WithContext(ctx)
				}
			})
			want := 503
			if scenario == "expired" {
				want = 401
			}
			status(t, w, want)
			if hit != (scenario != "already-cancelled") || strings.Contains(w.Body.String(), "private") || len(s.running) != 0 {
				t.Fatal("unexpected execution, retained slot or private result")
			}
		})
	}
}

type blockedReply struct {
	*httptest.ResponseRecorder
	entered, finish chan struct{}
}

func (w blockedReply) Write(p []byte) (int, error) {
	close(w.entered)
	<-w.finish
	return w.ResponseRecorder.Write(p)
}

func TestSlowDeliveryCountsAgainstResponseBudget(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	if err := s.configure([]byte(`[{"kind":"dns","address":"example.invalid"}]`)); err != nil {
		t.Fatal(err)
	}
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{}`)) })
	release := make(chan struct{})
	done := make(chan int, 4)
	defer func() {
		close(release)
		for i := 0; i < 4; i++ {
			select {
			case status := <-done:
				if status != 200 {
					t.Errorf("status: %d", status)
				}
			case <-time.After(3 * time.Second):
				t.Error("reply leaked")
				return
			}
		}
	}()
	for i := 0; i < 4; i++ {
		started := make(chan struct{})
		go func() {
			hold := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				s.ServeHTTP(blockedReply{w.(*httptest.ResponseRecorder), started, release}, r)
			})
			done <- call(hold, a, reports, example).Code
		}()
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("missing delivery")
		}
	}
	status(t, call(s, a, reports, example), 429)
	status(t, call(s, a, "/auth/me", ""), 200)
}

func TestPassiveReadDoesNotRefreshAndHashSlotsAreBounded(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	start := s.sessions[tokenKey(a.cookie.Value)].Created
	s.now = func() time.Time { return start.Add(idle - time.Second) }
	for i := 0; i < cap(s.hashes); i++ {
		s.hashes <- struct{}{}
	}
	status(t, call(s, browser{}, "/auth/login", fmt.Sprintf(`{"name":"owner","password":%q}`, p)), 429)
	for len(s.hashes) > 0 {
		<-s.hashes
	}
	status(t, call(s, a, "/auth/me", ""), 200)
	status(t, call(s, a, "/account", ""), 200)
	s.now = func() time.Time { return start.Add(idle) }
	status(t, call(s, a, "/auth/me", ""), 401)
}
