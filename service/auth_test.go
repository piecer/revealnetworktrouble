package main

import (
	"crypto/rand"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const origin = "https://console.example"

func fixture(t *testing.T) (*service, string, string) {
	t.Helper()
	dir := t.TempDir()
	if err := os.Chmod(dir, 0700); err != nil {
		t.Fatal(err)
	}
	password := rand.Text()
	if err := initialize(dir, "owner", password); err != nil {
		t.Fatal(err)
	}
	s, err := openService(dir, origin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.db.Close() })
	return s, dir, password
}

type browser struct {
	cookie     *http.Cookie
	CSRF       string `json:"csrf"`
	Name       string `json:"name"`
	Role       string `json:"role"`
	MustChange bool   `json:"mustChange"`
	ID         string `json:"id"`
}

func call(s http.Handler, b browser, path, body string, edit ...func(*http.Request)) *httptest.ResponseRecorder {
	method := "GET"
	if body != "" {
		method = "POST"
	}
	r := httptest.NewRequest(method, origin+path, strings.NewReader(body))
	r.RequestURI = r.URL.RequestURI()
	r.URL.Scheme = ""
	r.URL.Host = ""
	r.TLS = &tls.ConnectionState{}
	if b.cookie != nil {
		r.AddCookie(b.cookie)
	}
	r.Header.Set("X-CheckNetwork", "1")
	if b.CSRF != "" {
		r.Header.Set("X-CSRF-Token", b.CSRF)
	}
	if method == "POST" {
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
	}
	for _, fn := range edit {
		fn(r)
	}
	w := httptest.NewRecorder()
	s.ServeHTTP(w, r)
	return w
}
func status(t *testing.T, w *httptest.ResponseRecorder, want int) {
	t.Helper()
	if w.Code != want {
		t.Fatalf("status %d, want %d", w.Code, want)
	}
}
func login(t *testing.T, s http.Handler, user, password string) browser {
	t.Helper()
	w := call(s, browser{}, "/auth/login", fmt.Sprintf(`{"name":%q,"password":%q}`, user, password))
	status(t, w, 200)
	var b browser
	if json.Unmarshal(w.Body.Bytes(), &b) != nil || b.Name != user || b.CSRF == "" || b.ID == "" {
		t.Fatal("missing identity")
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatal("expected one session cookie")
	}
	b.cookie = cookies[0]
	if !b.cookie.HttpOnly || !b.cookie.Secure || b.cookie.SameSite != http.SameSiteStrictMode || b.cookie.Name != "__Host-checknetwork" || b.cookie.Path != "/" || b.cookie.Domain != "" || strings.Contains(w.Body.String(), b.cookie.Value) {
		t.Fatal("session cookie boundary")
	}
	return b
}

func TestLoginReplacementAtSessionLimits(t *testing.T) {
	for _, limit := range []int{8, 1024} {
		t.Run(fmt.Sprint(limit), func(t *testing.T) {
			s, _, p := fixture(t)
			owner := login(t, s, "owner", p)
			other, _ := addUser(t, s, owner, "reader", "viewer")
			body := fmt.Sprintf(`{"name":%q,"password":%q}`, owner.Name, p)
			now := s.now()
			// Fill live slots without consuming the independent login rate budget.
			fill := func(name string) {
				s.sessions[tokenKey(rand.Text())] = &session{Name: name, ID: rand.Text(), Created: now, Last: now}
			}
			prior := owner
			if limit == 8 {
				for i := 1; i < limit; i++ {
					fill(owner.Name)
				}
				status(t, call(s, other, "/auth/login", body), 429)
				status(t, call(s, other, "/auth/me", ""), 200)
			} else {
				prior = other // Switching accounts frees a global slot only.
				for i := 0; len(s.sessions) < limit; i++ {
					name := fmt.Sprintf("user%d", i/8)
					s.users[name] = account{profile: profile{Name: name, Active: true}}
					fill(name)
				}
			}
			count := len(s.sessions)
			status(t, call(s, browser{}, "/auth/login", body), 429)
			w := call(s, prior, "/auth/login", body)
			status(t, w, 200)
			cookies := w.Result().Cookies()
			if len(cookies) != 1 || len(s.sessions) != count {
				t.Fatal("replacement must preserve occupancy and issue one cookie")
			}
			next := browser{cookie: cookies[0]}
			status(t, call(s, prior, "/auth/me", ""), 401)
			me := call(s, next, "/auth/me", "")
			status(t, me, 200)
			if json.Unmarshal(me.Body.Bytes(), &next) != nil || next.Name != owner.Name || next.ID == prior.ID {
				t.Fatal("expected a new session for the login account")
			}
			if err := s.db.Close(); err != nil {
				t.Fatal(err)
			}
			failed := call(s, next, "/auth/login", body)
			status(t, failed, 503)
			if len(failed.Result().Cookies()) != 0 || len(s.sessions) != count {
				t.Fatal("audit failure must not issue a session")
			}
			status(t, call(s, next, "/auth/me", ""), 200)
		})
	}
}

func TestPrivateBootstrapLogin(t *testing.T) {
	s, dir, p := fixture(t)
	if initialize(dir, "other", rand.Text()) == nil {
		t.Fatal("reinitialized existing directory")
	}
	status(t, call(s, browser{}, "/auth/me", ""), 401)
	b := login(t, s, "owner", p)
	if b.Role != "admin" || b.MustChange {
		t.Fatal("bootstrap admin")
	}
	status(t, call(s, b, "/auth/me", ""), 200)
	for _, change := range []func(*http.Request){func(r *http.Request) { r.Header.Del("Origin") }, func(r *http.Request) { r.Host = "other.example" }, func(r *http.Request) { r.Header.Del("X-CSRF-Token") }, func(r *http.Request) { r.TLS = nil }} {
		status(t, call(s, b, "/auth/logout", "{}", change), 403)
	}
	status(t, call(s, b, "/auth/logout", "{}"), 200)
	status(t, call(s, b, "/auth/me", ""), 401)
	b = login(t, s, "owner", p)
	now := s.now()
	s.now = func() time.Time { return now.Add(30 * time.Minute) }
	status(t, call(s, b, "/auth/me", ""), 401)
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(dir, "accounts.db"))
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{p, b.cookie.Value, b.CSRF} {
		if strings.Contains(string(data), v) {
			t.Fatal("raw credential persisted")
		}
	}
}
