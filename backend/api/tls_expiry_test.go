package api

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

func TestTLSExpiryEndpoint(t *testing.T) {
	s, err := newServer(diagnostic.NewRunner(), slog.New(slog.NewTextHandler(io.Discard, nil)), "test", ServerConfig{
		Mode: ModePublic, APIKey: "test-key", RateLimitPerMinute: 100, MaxConcurrentReports: 1, MaxConcurrentBodyDecodes: 1, MaxConcurrentResponseWrites: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := newNetHTTPAdapter(s)
	const path = "/api/v1/tls-expiry"
	const valid = `{"sites":["https://127.0.0.1","https://[::1]:8443"]}`
	run := func(method, url, body, auth string, status int) string {
		t.Helper()
		req := httptest.NewRequest(method, url, strings.NewReader(body))
		req.Header.Set("Authorization", auth)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status || strings.Contains(w.Body.String(), "CANARY") {
			t.Fatalf("expected %d, got %d: %s", status, w.Code, w.Body.String())
		}
		return w.Body.String()
	}
	const auth = "Bearer test-key"
	for _, mime := range []string{"", "text/plain", "application/x-www-form-urlencoded", "application/json; charset=utf-16"} {
		req := httptest.NewRequest("POST", path, strings.NewReader(valid))
		req.Header.Set("Authorization", auth)
		req.Header.Set("Content-Type", mime)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != 422 {
			t.Errorf("accepted non-JSON request %q: %d", mime, w.Code)
		}
	}
	run("POST", path, valid, "", 401)
	run("GET", path, "", auth, 405)
	run("POST", path+"?", valid, auth, 422)
	run("POST", path, "{", auth, 400)
	run("POST", path, strings.Repeat(" ", 8193), auth, 413)
	for _, bad := range []string{`{"sites":[]}`, `{"Sites":["https://a"]}`, `{"sites":null}`, `{"sites":["https://a/CANARY"]}`, `{"sites":["https://a"],"sites":["https://b"]}`, `{"sites":["https://a"],"extra":true}`} {
		run("POST", path, bad, auth, 422)
	}
	for _, slots := range []chan struct{}{s.bodyDecodes, s.admission, s.responseWrites} {
		slots <- struct{}{}
		run("POST", path, valid, auth, 503)
		<-slots
	}
	body := run("POST", path, valid, auth, 200)
	var response struct {
		CheckedAt time.Time           `json:"checked_at"`
		Results   []map[string]string `json:"results"`
	}
	if err := json.Unmarshal([]byte(body), &response); err != nil || response.CheckedAt.IsZero() || len(response.Results) != 2 {
		t.Fatal(body)
	}
	for i, site := range []string{"https://127.0.0.1", "https://[::1]:8443"} {
		row := response.Results[i]
		if len(row) != 2 || row["error_code"] != "network_policy_blocked" || row["address"] != site {
			t.Fatal(body)
		}
	}
	if len(s.admission)+len(s.bodyDecodes)+len(s.responseWrites) != 0 {
		t.Error("leaked capacity")
	}
}
