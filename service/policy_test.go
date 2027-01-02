package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	bolt "go.etcd.io/bbolt"
	"net/http"
	"strings"
	"testing"
	"time"
)

const (
	health  = "/api/v1/health"
	reports = "/api/v1/reports"
	example = `{"targets":[{"kind":"dns","address":"example.invalid"}]}`
)

func TestClosedRoutes(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	v, _ := addUser(t, s, a, "reader", "viewer")
	op, _ := addUser(t, s, a, "engineer", "operator")
	for _, path := range []string{health, "/api/v1/checks"} {
		status(t, call(s, browser{}, path, ""), 401)
		status(t, call(s, v, path, ""), 200)
	}
	for _, path := range []string{reports, "/api/v1/tls-expiry", "/api/v1/ip-context"} {
		status(t, call(s, browser{}, path, example), 401)
		status(t, call(s, v, path, example), 403)
		status(t, call(s, a, path, ""), 404)
	}
	s.api = http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("empty catalog dispatched a request") })
	for _, b := range []browser{a, op} {
		status(t, call(s, b, reports, example), 403)
		status(t, call(s, b, reports+"?geo_details=1", example), 403)
		status(t, call(s, b, "/api/v1/tls-expiry", `{"sites":["https://example.invalid"]}`), 403)
		status(t, call(s, b, "/api/v1/ip-context", `{"address":"8.8.8.8"}`), 403)
		status(t, call(s, b, "/api/v1/future", example), 404)
	}
}
func TestCatalogAndQuota(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	op, _ := addUser(t, s, a, "engineer", "operator")
	if err := s.configure([]byte(`[{"kind":"dns","address":"example.invalid"},{"kind":"tls-expiry","address":"https://example.invalid"},{"kind":"ip-context","address":"8.8.8.8"}]`)); err != nil {
		t.Fatal(err)
	}
	hits := 0
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.Header.Get("Cookie") != "" || r.Header.Get("X-CSRF-Token") != "" || r.Header.Get("X-Forwarded-For") != "" || r.Header.Get("Authorization") != "Bearer "+s.key {
			t.Error("backend boundary")
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"result":true}`))
	})
	status(t, call(s, a, reports, `{"targets":[{"kind":"dns","address":"example.invalid"},{"kind":"dns","address":"other.invalid"}]}`), 403)
	status(t, call(s, a, reports, `{"targets":[{"kind":"tcp","address":"example.invalid"}]}`), 403)
	status(t, call(s, a, reports, `{"targets":[{"kind":"dns","address":"other.invalid","address":"example.invalid"}]}`), 400)
	status(t, call(s, a, reports, `{"targets":[{"kind":"dns","address":"example.invalid","samples":10}]}`), 400)
	if hits != 0 {
		t.Fatal("disallowed dispatch")
	}
	status(t, call(s, op, "/api/v1/tls-expiry", `{"sites":["https://example.invalid"]}`), 200)
	status(t, call(s, op, "/api/v1/ip-context", `{"address":"8.8.8.8"}`), 200)
	for i := 0; i < 10; i++ {
		status(t, call(s, op, reports+"?geo_details=1", example), 200)
	}
	status(t, call(s, op, reports, example), 429)
	status(t, call(s, a, reports, example), 200)
	if hits != 13 {
		t.Fatalf("dispatch count: %d", hits)
	}
	audit := call(s, a, "/auth/audit", "").Body.String()
	if strings.Contains(audit, "example.invalid") || !strings.Contains(audit, "reports.start") || !strings.Contains(audit, "reports.finish") {
		t.Fatal("audit scope")
	}
	if err := s.db.Update(func(tx *bolt.Tx) error { return tx.DeleteBucket(auditKey) }); err != nil {
		t.Fatal(err)
	}
	status(t, call(s, a, reports, example), 503)
	if hits != 13 {
		t.Fatal("missing audit")
	}
}
func TestInFlightRevoke(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	op, _ := addUser(t, s, a, "engineer", "operator")
	if err := s.configure([]byte(`[{"kind":"dns","address":"example.invalid"}]`)); err != nil {
		t.Fatal(err)
	}
	entered := make(chan struct{})
	finish := make(chan struct{})
	done := make(chan int, 1)
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(entered)
		<-finish
		w.Write([]byte(`{"sample":true}`))
	})
	go func() { done <- call(s, op, reports, example).Code }()
	select {
	case <-entered:
	case <-time.After(3 * time.Second):
		t.Fatal("no admission")
	}
	status(t, call(s, op, reports, example), 429)
	status(t, call(s, a, "/auth/revoke-all", `{"name":"engineer","version":2}`), 200)
	close(finish)
	if <-done != 401 {
		t.Fatal("delivered revoked result")
	}
}
func TestCatalogStrict(t *testing.T) {
	s, _, _ := fixture(t)
	for _, bad := range []string{`null`, `{}`, `[{"kind":"dns","address":"*"}]`, `[{"kind":"https","address":"https://user@example.org/"}]`, `[{"kind":"tcp","address":"127.0.0.1:80"}]`, `[{"kind":"tcp","address":"10.0.0.1:80"}]`, `[{"kind":"dns","address":"test.invalid"},{"kind":"dns","address":"test.invalid"}]`, `[{"kind":"http","address":"http://example.invalid/?token=x"}]`, `[{"kind":"https","address":"https://a.invalid","extra":true}]`} {
		if s.configure([]byte(bad)) == nil {
			t.Fatal("accepted invalid target file")
		}
	}
}
func TestProductionAPI(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	if err := s.configure([]byte(`[{"kind":"tcp","address":"localhost.invalid:443"}]`)); err != nil {
		t.Fatal(err)
	}
	// Prove the real backend enforces public-address policy without a network call.
	s.catalog = []target{{Kind: "tcp", Address: "127.0.0.1:443"}}
	w := call(s, a, reports, `{"targets":[{"kind":"tcp","address":"127.0.0.1:443"}]}`)
	status(t, w, http.StatusUnprocessableEntity)
	if !json.Valid(w.Body.Bytes()) || !strings.Contains(w.Body.String(), "network_policy_blocked") || strings.Contains(w.Body.String(), s.key) {
		t.Fatal("public policy")
	}
	status(t, call(s, browser{}, "/auth/login", fmt.Sprintf(`{"name":"owner","password":%q}`, rand.Text())), 401)
}
