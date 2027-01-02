package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func automation(t *testing.T, s *service, dir string) string {
	t.Helper()
	key := make([]byte, 32)
	rand.Read(key)
	token := hex.EncodeToString(key)
	digest := sha256.Sum256([]byte(token))
	path := filepath.Join(dir, "automation.sha256")
	if err := os.WriteFile(path, []byte(hex.EncodeToString(digest[:])+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := s.loadBearer(path); err != nil {
		t.Fatal(err)
	}
	return token
}

func machine(s *service, token, path, body string, edits ...func(*http.Request)) *httptest.ResponseRecorder {
	return call(s, browser{}, path, body, func(r *http.Request) {
		r.Header.Del("Origin")
		r.Header.Del("X-CheckNetwork")
		r.Header.Set("Authorization", "Bearer "+token)
		for _, edit := range edits {
			edit(r)
		}
	})
}

func TestBearerScope(t *testing.T) {
	s, dir, p := fixture(t)
	a := login(t, s, "owner", p)
	status(t, machine(s, s.key, health, ""), 401)
	token := automation(t, s, dir)
	status(t, machine(s, token, health, ""), 200)
	status(t, machine(s, token, "/api/v1/checks", ""), 200)
	for _, path := range []string{"/", "/account", "/app.js", "/auth/me", "/auth/users", "/auth/audit", "/auth/targets"} {
		status(t, machine(s, token, path, ""), 403)
	}
	status(t, machine(s, token, "/auth/create", "{}"), 403)
	for _, edit := range []func(*http.Request){
		func(r *http.Request) { r.TLS = nil },
		func(r *http.Request) { r.Host = "elsewhere.example" },
		func(r *http.Request) { r.Header.Set("Origin", origin) },
		func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "same-origin") },
		func(r *http.Request) { r.AddCookie(a.cookie) },
		func(r *http.Request) { r.Header.Set("X-CSRF-Token", a.CSRF) },
		func(r *http.Request) { r.Header.Add("Authorization", "Bearer "+token) },
	} {
		status(t, machine(s, token, health, "", edit), 403)
	}
	status(t, machine(s, token, health+"?token=invalid", ""), 400)
	status(t, machine(s, token, reports, example, func(r *http.Request) { r.Header.Del("Content-Type") }), 403)
	for _, bad := range []string{"", s.key, rand.Text(), strings.Repeat("a", 64)} {
		w := machine(s, bad, health, "")
		status(t, w, 401)
		if !strings.HasPrefix(w.Header().Get("WWW-Authenticate"), "Bearer") {
			t.Fatal("missing challenge")
		}
	}
	if len(s.sessions) != 1 {
		t.Fatal("machine requests changed browser sessions")
	}
}

func TestBearerAndroidJSON(t *testing.T) {
	s, dir, _ := fixture(t)
	token := automation(t, s, dir)
	s.catalog = []target{{Kind: "dns", Address: "8.8.8.8"}, {Kind: "ip-context", Address: "8.8.8.8"}}
	hits := 0
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if !one(r, "Content-Type", "application/json") {
			t.Error("unexpected internal content type")
		}
		w.Write([]byte(`{"ok":true}`))
	})
	const androidJSON = "application/json; charset=utf-8"
	const approved = `{"targets":[{"kind":"dns","address":"8.8.8.8"}],"timeout_ms":3000}`
	setAndroidJSON := func(r *http.Request) { r.Header.Set("Content-Type", androidJSON) }
	for _, test := range []struct{ path, body string }{
		{reports + "?geo_details=1", approved},
		{"/api/v1/ip-context", `{"address":"8.8.8.8"}`},
	} {
		t.Run(test.path, func(t *testing.T) {
			status(t, machine(s, token, test.path, test.body, setAndroidJSON), 200)
		})
	}
	status(t, machine(s, token, reports, example, setAndroidJSON), 403) // Unapproved target.
	for _, media := range []string{"text/plain", "application/json; charset=utf-16", androidJSON + "; extra=1"} {
		status(t, machine(s, token, reports, approved, func(r *http.Request) { r.Header.Set("Content-Type", media) }), 403)
	}
	status(t, machine(s, token, reports, approved, func(r *http.Request) { r.Header.Add("Content-Type", androidJSON) }), 403)
	if hits != 2 {
		t.Fatalf("dispatched %d requests, want 2", hits)
	}
}

func TestBearerApprovalQuotaAndAudit(t *testing.T) {
	s, dir, p := fixture(t)
	a := login(t, s, "owner", p)
	token := automation(t, s, dir)
	hits := 0
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits++
		if r.Header.Get("Authorization") != "Bearer "+s.key || r.Header.Get("Cookie") != "" {
			t.Fatal("unexpected upstream credentials")
		}
		w.Write([]byte(`{"ok":true}`))
	})
	status(t, machine(s, token, reports, example), 403)
	if hits != 0 {
		t.Fatal("unauthorized work")
	}
	s.catalog = []target{{Kind: "dns", Address: "example.invalid"}}
	for i := 0; i < 11; i++ {
		status(t, machine(s, token, reports, example), 200)
	}
	status(t, machine(s, token, reports, example), 429)
	status(t, call(s, a, reports, example), 200)
	local, err := s.localHandler(localAddr)
	if err != nil {
		t.Fatal(err)
	}
	status(t, localCall(local, reports, example), 200)
	if hits != 13 {
		t.Fatalf("wrong dispatch count: %d", hits)
	}
	log := call(s, a, "/auth/audit", "").Body.String()
	if !strings.Contains(log, `"actor":"@api"`) || strings.Contains(log, token) || strings.Contains(log, "example.invalid") {
		t.Fatal("audit attribution or privacy")
	}
}

func TestBearerFileRejected(t *testing.T) {
	s, dir, _ := fixture(t)
	path := filepath.Join(dir, "invalid.sha256")
	if s.loadBearer(path) == nil {
		t.Fatal("missing digest")
	}
	for _, v := range []string{"", "value", strings.Repeat("g", 64), strings.Repeat("a", 66), strings.Repeat("1", 64) + "\n\n"} {
		if err := os.WriteFile(path, []byte(v), 0600); err != nil {
			t.Fatal(err)
		}
		if s.loadBearer(path) == nil {
			t.Fatal("accepted invalid digest")
		}
	}
	if err := os.WriteFile(path, []byte(strings.Repeat("f", 64)), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if s.loadBearer(path) == nil {
		t.Fatal("accepted public digest file")
	}
}
