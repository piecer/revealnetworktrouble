package main

import (
	"net/http"
	"strings"
	"testing"
)

func TestPages(t *testing.T) {
	s, _, p := fixture(t)
	anon := browser{}
	for _, path := range []string{"/", "/account", "/index.html"} {
		w := call(s, anon, path, "")
		status(t, w, 303)
		if w.Header().Get("Location") != "/login" {
			t.Fatal("login redirect")
		}
	}
	for _, path := range []string{"/login", "/access.css", "/login.js"} {
		status(t, call(s, anon, path, ""), 200)
	}
	for _, path := range []string{"/app.js", "/styles.css", "/account.js", "/console.js", "/api/v1/checks", "/auth/targets", "/auth/users"} {
		status(t, call(s, anon, path, ""), 401)
	}
	w := call(s, anon, "/login", "")
	if !strings.Contains(w.Body.String(), `method="post"`) || !strings.Contains(w.Body.String(), "disabled") || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("inert login")
	}
	a := login(t, s, "owner", p)
	v, _ := addUser(t, s, a, "reader", "viewer")
	status(t, call(s, v, "/account", ""), 200)
	status(t, call(s, v, "/app.js", ""), 403)
	status(t, call(s, v, "/auth/targets", ""), 403)
	w = call(s, v, "/", "")
	status(t, w, 303)
	if w.Header().Get("Location") != "/account" {
		t.Fatal("viewer landing")
	}
	w = call(s, a, "/?lang=en", "")
	status(t, w, 200)
	for _, part := range []string{"data-hosted", `src="/console.js"`, "data-api-same-origin", `id="connection-settings" hidden`} {
		if !strings.Contains(w.Body.String(), part) {
			t.Fatal(part)
		}
	}
	if strings.Contains(w.Body.String(), s.key) || strings.Contains(w.Body.String(), a.cookie.Value) {
		t.Fatal("credential in shell")
	}
	status(t, call(s, a, "/app.js", ""), 200)
	status(t, call(s, a, "/api/v1/unknown", ""), 404)
	status(t, call(s, a, "/auth/users", "", func(r *http.Request) { r.Header.Set("X-CSRF-Token", "stale") }), 403)
}
