package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	bolt "go.etcd.io/bbolt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func addUser(t *testing.T, s *service, a browser, name, role string) (browser, string) {
	t.Helper()
	p := rand.Text()
	status(t, call(s, a, "/auth/create", fmt.Sprintf(`{"name":%q,"password":%q,"role":%q}`, name, p, role)), 200)
	temp := login(t, s, name, p)
	if !temp.MustChange {
		t.Fatal("temporary login")
	}
	status(t, call(s, temp, "/auth/sessions", ""), 403)
	status(t, call(s, temp, "/api/v1/health", ""), 403)
	next := rand.Text()
	status(t, call(s, temp, "/auth/password", fmt.Sprintf(`{"current":%q,"password":%q}`, p, next)), 200)
	status(t, call(s, temp, "/auth/me", ""), 401)
	b := login(t, s, name, next)
	if b.Role != role || b.MustChange {
		t.Fatal("updated login")
	}
	return b, next
}
func TestUnchangedRolePreservesSessionsAndVersion(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	w := call(s, a, "/auth/update", `{"name":"owner","version":1,"role":"admin","active":true}`)
	status(t, w, 200)
	if len(w.Result().Cookies()) != 0 || s.users["owner"].Version != 1 {
		t.Fatal("no-op invalidated login or revision")
	}
	status(t, call(s, a, "/auth/me", ""), 200)
	status(t, call(s, a, "/auth/revoke-all", `{"name":"owner","version":1}`), 200)
	status(t, call(s, a, "/auth/me", ""), 401)
}

func TestAccountLifecycle(t *testing.T) {
	s, dir, p := fixture(t)
	a := login(t, s, "owner", p)
	b, p2 := addUser(t, s, a, "reader", "viewer")
	for _, path := range []string{"/auth/users", "/auth/audit"} {
		status(t, call(s, b, path, ""), 403)
		status(t, call(s, a, path, ""), 200)
	}
	status(t, call(s, b, "/auth/update", `{"name":"reader","role":"admin","active":true,"version":2}`), 403)
	status(t, call(s, a, "/auth/update", `{"name":"owner","role":"admin","active":false,"version":1}`), 409)
	status(t, call(s, a, "/auth/update", `{"name":"reader","role":"operator","active":true,"version":1}`), 409)
	status(t, call(s, a, "/auth/update", `{"name":"reader","role":"operator","active":true,"version":2}`), 200)
	status(t, call(s, b, "/auth/me", ""), 401)
	b = login(t, s, "reader", p2)
	if b.Role != "operator" {
		t.Fatal("role not updated")
	}
	sibling := login(t, s, "reader", p2)
	sessions := call(s, b, "/auth/sessions", "")
	status(t, sessions, 200)
	if strings.Contains(sessions.Body.String(), a.ID) || !strings.Contains(sessions.Body.String(), sibling.ID) {
		t.Fatal("session isolation")
	}
	status(t, call(s, b, "/auth/revoke", fmt.Sprintf(`{"id":%q}`, sibling.ID)), 200)
	status(t, call(s, sibling, "/auth/me", ""), 401)
	status(t, call(s, a, "/auth/revoke-all", `{"name":"reader","version":3}`), 200)
	status(t, call(s, b, "/auth/me", ""), 401)
	tmp := rand.Text()
	status(t, call(s, a, "/auth/reset", fmt.Sprintf(`{"name":"reader","version":4,"password":%q}`, tmp)), 200)
	status(t, call(s, browser{}, "/auth/login", fmt.Sprintf(`{"name":"reader","password":%q}`, p2)), 401)
	status(t, call(s, a, "/auth/update", `{"name":"reader","role":"viewer","active":false,"version":5}`), 200)
	status(t, call(s, browser{}, "/auth/login", fmt.Sprintf(`{"name":"reader","password":%q}`, tmp)), 401)
	if err := s.db.Close(); err != nil {
		t.Fatal(err)
	}
	again, err := openService(dir, origin)
	if err != nil {
		t.Fatal(err)
	}
	defer again.db.Close()
	status(t, call(again, a, "/auth/me", ""), 401)
	a = login(t, again, "owner", p)
	body := call(again, a, "/auth/users", "").Body.String()
	if strings.Contains(body, "Hash") || strings.Contains(body, "Salt") || !strings.Contains(body, `"active":false`) {
		t.Fatal("user projection")
	}
	history := call(again, a, "/auth/audit", "").Body.String()
	if !strings.Contains(history, "revoke-all") || !json.Valid([]byte(history)) {
		t.Fatal("missing administration audit")
	}
	for _, v := range []string{tmp, p, p2, a.CSRF, a.cookie.Value} {
		if strings.Contains(body+history, v) {
			t.Fatal("secret in response")
		}
	}
}
func TestInvalidRequestsAndStoreFailure(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	for _, payload := range []string{`{"name":"one","name":"two","role":"admin","password":"more than fifteen"}`, `{"name":"one","role":"admin","password":"short"}`, `{"name":"one","role":"admin","active":true,"password":"more than fifteen"}`} {
		status(t, call(s, a, "/auth/create", payload), 400)
	}
	status(t, call(s, a, "/auth/create", strings.Repeat(" ", 5000)), 413)
	if err := s.db.Update(func(tx *bolt.Tx) error { return tx.DeleteBucket(auditKey) }); err != nil {
		t.Fatal(err)
	}
	status(t, call(s, a, "/auth/create", fmt.Sprintf(`{"name":"bob","role":"admin","password":%q}`, rand.Text())), 503)
	if _, ok := s.users["bob"]; ok {
		t.Fatal("mutation escaped audit failure")
	}
	if err := s.db.View(func(tx *bolt.Tx) error {
		if tx.Bucket(usersKey).Get([]byte("bob")) != nil {
			t.Fatal("account persisted")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}
func TestAdmission(t *testing.T) {
	s, _, p := fixture(t)
	a := login(t, s, "owner", p)
	for i := 0; i < 8; i++ {
		status(t, call(s, browser{}, "/auth/login", `{"name":"absent","password":"wrong"}`), 401)
	}
	status(t, call(s, browser{}, "/auth/login", `{"name":"absent","password":"wrong"}`), 429)
	status(t, call(s, a, "/auth/me", "", func(r *http.Request) { r.Header.Set("Authorization", "Bearer ignored") }), 403)
	status(t, call(s, a, "/auth/logout", "{}", func(r *http.Request) { r.Header.Add("Origin", origin) }), 403)
	status(t, call(s, a, "/auth/logout", "{}", func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") }), 403)
	status(t, call(s, a, "/auth/logout", "{}", func(r *http.Request) { r.Header.Del("X-CheckNetwork") }), 403)
	status(t, call(s, a, "/auth/logout", "{}", func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }), 403)
	status(t, call(s, a, "/auth/me", "", func(r *http.Request) { r.AddCookie(a.cookie) }), 401)
	start := s.sessions[tokenKey(a.cookie.Value)].Created
	for i := 1; i <= 23; i++ {
		s.now = func() time.Time { return start.Add(time.Duration(i) * 20 * time.Minute) }
		status(t, call(s, a, "/auth/sessions", ""), 200)
	}
	s.now = func() time.Time { return start.Add(8 * time.Hour) }
	status(t, call(s, a, "/auth/me", ""), 401)
}
func TestMissingAndInsecureStore(t *testing.T) {
	d := t.TempDir()
	os.Chmod(d, 0700)
	if _, err := openService(d, origin); err == nil {
		t.Fatal("initialized on startup")
	}
	if _, err := os.Stat(filepath.Join(d, "accounts.db")); !os.IsNotExist(err) {
		t.Fatal("created file")
	}
	if err := initialize(d, "root", rand.Text()); err != nil {
		t.Fatal(err)
	}
	os.Chmod(filepath.Join(d, "accounts.db"), 0644)
	if _, err := openService(d, origin); err == nil {
		t.Fatal("insecure store")
	}
}
