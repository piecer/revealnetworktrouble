package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const localAddr = "127.0.0.1:18080"

func localCall(h http.Handler, path, body string, edits ...func(*http.Request)) *httptest.ResponseRecorder {
	return call(h, browser{}, path, body, func(r *http.Request) {
		r.TLS = nil
		r.Host = localAddr
		r.RemoteAddr = "127.0.0.1:42001"
		addr, _ := net.ResolveTCPAddr("tcp", localAddr)
		*r = *r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, addr))
		if body != "" {
			r.Header.Set("Origin", "http://"+r.Host)
		}
		for _, edit := range edits {
			edit(r)
		}
	})
}

func TestDirectLocalConsole(t *testing.T) {
	s, _, p := fixture(t)
	local, err := s.localHandler(localAddr)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/", "/?lang=en", "/index.html", "/app.js", "/session.js", "/console.js", "/auth/targets", health, "/api/v1/checks"} {
		w := localCall(local, path, "")
		status(t, w, 200)
		if len(w.Result().Cookies()) > 0 || w.Header().Get("Strict-Transport-Security") != "" {
			t.Fatal("account transport leaked onto local port")
		}
	}
	if len(s.sessions) != 0 {
		t.Fatal("created an account session")
	}
	status(t, call(s, browser{}, "/", "", func(r *http.Request) { r.RemoteAddr = "127.0.0.1:42002" }), 303)
	status(t, localCall(s, health, ""), 403)
	owner := login(t, s, "owner", p)
	for _, path := range []string{"/login", "/account", "/account.js", "/auth/me", "/auth/sessions", "/auth/users", "/auth/audit"} {
		status(t, localCall(local, path, "", func(r *http.Request) { r.AddCookie(owner.cookie) }), 403)
	}
	for _, path := range []string{"/auth/login", "/auth/logout", "/auth/update", "/auth/create", "/auth/password", "/auth/reset", "/auth/revoke-all"} {
		status(t, localCall(local, path, "{}", func(r *http.Request) { r.AddCookie(owner.cookie); r.Header.Set("X-CSRF-Token", owner.CSRF) }), 403)
	}
	status(t, call(s, owner, "/auth/me", ""), 200)
	calls := 0
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++; w.Write([]byte(`{}`)) })
	status(t, localCall(local, reports, example), 403)
	if calls != 0 {
		t.Fatal("executed without approval")
	}
	s.catalog = []target{{Kind: "dns", Address: "example.invalid"}}
	status(t, localCall(local, reports, example), 200)
	if calls != 1 || !strings.Contains(call(s, owner, "/auth/audit", "").Body.String(), `"actor":"@local"`) {
		t.Fatal("local activity not attributed")
	}
}

func TestLocalHTTPDefaultPort(t *testing.T) {
	s, _, _ := fixture(t)
	s.api = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(`{}`)) })
	s.catalog = []target{{Kind: "dns", Address: "example.invalid"}}
	for _, addr := range []string{"127.0.0.1:80", "[::1]:80"} {
		h, err := s.localHandler(addr)
		if err != nil {
			t.Fatal(err)
		}
		socket, err := net.ResolveTCPAddr("tcp", addr)
		if err != nil {
			t.Fatal(err)
		}
		for _, name := range []string{strings.TrimSuffix(addr, ":80"), "localhost"} {
			set := func(host, origin string) func(*http.Request) {
				return func(r *http.Request) {
					*r = *r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, socket))
					r.Host = host
					r.RemoteAddr = strings.TrimSuffix(addr, ":80") + ":42001"
					if origin != "" {
						r.Header.Set("Origin", "http://"+origin)
					}
				}
			}
			for _, host := range []string{name, name + ":80"} {
				status(t, localCall(h, "/", "", set(host, "")), 200)
				status(t, localCall(h, reports, example, set(host, name)), 200)
				status(t, localCall(h, reports, example, set(host, name+":81")), 403)
			}
			status(t, localCall(h, "/", "", set(name+":80:80", "")), 403)
		}
	}
}

func TestLocalBoundary(t *testing.T) {
	s, _, _ := fixture(t)
	for _, addr := range []string{"", "localhost:8080", ":8080", "0.0.0.0:8080", "[::]:8080", "192.168.1.2:8080", "127.0.0.1:0", "[::ffff:127.0.0.1]:8080"} {
		if _, err := s.localHandler(addr); err == nil {
			t.Errorf("unexpected local address %s", addr)
		}
	}
	local, err := s.localHandler(localAddr)
	if err != nil {
		t.Fatal(err)
	}
	for name, edit := range map[string]func(*http.Request){
		"remote":         func(r *http.Request) { r.RemoteAddr = "192.168.0.1:1234" },
		"bad-peer":       func(r *http.Request) { r.RemoteAddr = "localhost:1234" },
		"wrong-port":     func(r *http.Request) { r.Host = "127.0.0.1:18081" },
		"wrong-host":     func(r *http.Request) { r.Host = "console.example" },
		"socket":         func(r *http.Request) { *r = *r.WithContext(context.Background()) },
		"foreign-origin": func(r *http.Request) { r.Header.Set("Origin", origin) },
		"cross-site":     func(r *http.Request) { r.Header.Set("Sec-Fetch-Site", "cross-site") },
		"forwarded":      func(r *http.Request) { r.Header.Set("Forwarded", "for=127.0.0.1") },
		"xff":            func(r *http.Request) { r.Header.Set("X-Forwarded-For", "127.0.0.1") },
		"xfp":            func(r *http.Request) { r.Header.Set("X-Forwarded-Proto", "https") },
		"real-ip":        func(r *http.Request) { r.Header.Set("X-Real-IP", "127.0.0.1") },
		"authorization":  func(r *http.Request) { r.Header.Set("Authorization", "Bearer invalid") },
	} {
		t.Run(name, func(t *testing.T) { status(t, localCall(local, "/", "", edit), 403) })
	}
	status(t, localCall(local, "/", "", func(r *http.Request) { r.Host = "localhost:18080" }), 200)
	status(t, localCall(local, reports, example, func(r *http.Request) { r.Header.Del("X-CheckNetwork") }), 403)
	v6, err := s.localHandler("[::1]:18080")
	if err != nil {
		t.Fatal(err)
	}
	status(t, localCall(v6, "/", "", func(r *http.Request) {
		r.Host = "[::1]:18080"
		r.RemoteAddr = "[::1]:50000"
		addr, _ := net.ResolveTCPAddr("tcp", r.Host)
		*r = *r.WithContext(context.WithValue(r.Context(), http.LocalAddrContextKey, addr))
	}), 200)
}
