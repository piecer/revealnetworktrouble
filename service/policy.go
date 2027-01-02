package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"encoding/json/jsontext"
	jsonv2 "encoding/json/v2"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/api"
	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

// Catalog entries are exact operations, not prefixes or user-supplied globs.
type target struct {
	Kind    string `json:"kind"`
	Address string `json:"address"`
}

var label = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

func hostAllowed(host string) bool {
	if ip, err := netip.ParseAddr(host); err == nil {
		return ip.Zone() == "" && !ip.Is4In6() && ip.String() == host && diagnostic.IsPublicDiagnosticIP(net.IP(ip.AsSlice()))
	}
	parts := strings.Split(host, ".")
	if len(host) > 253 || len(parts) < 2 || strings.Trim(host, "0123456789.") == "" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") {
		return false
	}
	for _, part := range parts {
		if !label.MatchString(part) {
			return false
		}
	}
	return true
}
func portAllowed(p string) bool {
	n, err := strconv.ParseUint(p, 10, 16)
	return err == nil && n > 0 && strconv.Itoa(int(n)) == p
}
func (t target) valid() bool {
	a := t.Address
	if len(a) > 512 || strings.ContainsAny(a, "%*?#@\\ \t\r\n") {
		return false
	}
	switch t.Kind {
	case "dns", "traceroute":
		return hostAllowed(a)
	case "tcp", "ssh", "smtp", "submission", "smtps", "imap", "imaps", "pop3", "pop3s":
		host, port, err := net.SplitHostPort(a)
		if err != nil {
			return t.Kind != "tcp" && hostAllowed(a)
		}
		return portAllowed(port) && hostAllowed(host) && net.JoinHostPort(host, port) == a
	case "https", "http", "tls-expiry":
		u, err := url.Parse(a)
		if err != nil || u.User != nil || !hostAllowed(u.Hostname()) || u.String() != a || strings.HasSuffix(u.Host, ":") || u.Port() != "" && !portAllowed(u.Port()) {
			return false
		}
		if t.Kind == "tls-expiry" {
			_, err = diagnostic.NewTLSExpiryBatch([]string{a})
			return err == nil
		}
		return u.Scheme == t.Kind && !strings.Contains(u.Path, "..")
	case "ip-context":
		data, _ := json.Marshal(map[string]string{"address": a})
		_, err := diagnostic.ParseIPContextRequest(data)
		return err == nil
	}
	return false
}
func (s *service) configure(data []byte) error {
	var list []target
	invalid := errors.New("invalid target catalog")
	if len(data) > 65536 || jsonv2.Unmarshal(data, &list, jsonv2.RejectUnknownMembers(true)) != nil || list == nil || len(list) > 128 {
		return invalid
	}
	for i, t := range list {
		if !t.valid() || slices.Contains(list[:i], t) {
			return invalid
		}
	}
	s.catalog = list
	return nil
}

// CheckRedirect runs after the core policy resolves a new host. Only the
// original catalog host can be resolved on behalf of an HTTP operation.
type targetHost struct{}
type approvedResolver struct{}

func (approvedResolver) LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error) {
	if original, ok := ctx.Value(targetHost{}).(string); ok && host != original {
		return nil, diagnostic.ErrNetworkPolicyBlocked
	}
	return net.DefaultResolver.LookupIPAddr(ctx, host)
}

type noRedirect struct{ diagnostic.Checker }

func (c noRedirect) Check(ctx context.Context, t diagnostic.Target) diagnostic.Result {
	u, _ := url.Parse(t.Address)
	return c.Checker.Check(context.WithValue(ctx, targetHost{}, u.Hostname()), t)
}
func (s *service) backend() error {
	policy := diagnostic.NewNetworkPolicy(approvedResolver{}, nil)
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	capability, _ := diagnostic.ProbeTracerouteCapability()
	geo := diagnostic.NewIPWhoIsLookupWithPolicy(nil, "", policy)
	geo.SetDisabled(true)
	checks := []diagnostic.Checker{diagnostic.DNSChecker{Policy: policy}, diagnostic.TCPChecker{Policy: policy}, noRedirect{diagnostic.HTTPChecker{Client: client, Policy: policy}}, noRedirect{diagnostic.HTTPSChecker{Client: client, Policy: policy}}, diagnostic.NewTracerouteChecker(capability, geo, policy)}
	for _, checker := range diagnostic.DefaultServiceCheckers() {
		c := checker.(diagnostic.ServiceChecker)
		c.Policy = policy
		checks = append(checks, c)
	}
	supervisor, err := diagnostic.NewCheckerSupervisor(16)
	if err != nil {
		return err
	}
	runner := diagnostic.NewRunnerWithSupervisor(supervisor, checks...)
	lookup := diagnostic.NewIPContextService(diagnostic.IPContextOptions{})
	s.stop = func(ctx context.Context) error {
		lookup.BeginDrain()
		if supervisor.Shutdown(ctx) != 0 {
			return errors.New("workers still draining")
		}
		return lookup.Close(ctx)
	}
	s.key = rand.Text() + rand.Text()
	s.api, err = api.NewServerWithConfig(runner, slog.New(slog.NewJSONHandler(io.Discard, nil)), "dev", api.ServerConfig{Mode: api.ModePublic, APIKey: s.key, RateLimitPerMinute: 120, MaxConcurrentReports: 4, IPContext: lookup})
	return err
}
func (s *service) approved(route string, data []byte) int {
	if !jsontext.Value(data).IsValid() {
		return 400
	}
	switch route {
	case "reports":
		var req diagnostic.Request
		if json.Unmarshal(data, &req) != nil || len(req.Targets) < 1 || len(req.Targets) > 5 || req.TimeoutMS > 5000 {
			return 400
		}
		for _, row := range req.Targets {
			if row.Attempts > 5 || row.Samples > 3 || row.DNSRecord != "" {
				return 400
			}
			if !slices.Contains(s.catalog, target{string(row.Kind), row.Address}) {
				return 403
			}
		}
	case "ip-context":
		addr, err := diagnostic.ParseIPContextRequest(data)
		if err != nil {
			return 400
		}
		if !slices.Contains(s.catalog, target{route, addr}) {
			return 403
		}
	case "tls-expiry":
		var req struct {
			Sites []string `json:"sites"`
		}
		if !strict(data, &req) || len(req.Sites) < 1 || len(req.Sites) > 5 {
			return 400
		}
		for _, site := range req.Sites {
			if !slices.Contains(s.catalog, target{route, site}) {
				return 403
			}
		}
	default:
		return 404
	}
	return 200
}

// Hold the result until the terminal audit event and session recheck. Do not
// forward backend headers, caller credentials, or a partial response.
type capture struct {
	h      http.Header
	status int
	data   []byte
	failed bool
}

func (w *capture) Header() http.Header { return w.h }
func (w *capture) WriteHeader(code int) {
	if w.status == 0 {
		w.status = code
	}
}
func (w *capture) Write(p []byte) (int, error) {
	w.WriteHeader(200)
	if len(w.data)+len(p) > 4<<20 {
		w.failed = true
		return 0, io.ErrShortWrite
	}
	w.data = append(w.data, p...)
	return len(p), nil
}
func (s *service) dispatch(r *http.Request, body []byte) (result reply) {
	result = fail(503)
	defer func() {
		if recover() != nil {
			result = fail(503)
		}
	}()
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	if ctx.Err() != nil {
		return fail(503)
	}
	internal := r.Clone(ctx)
	internal.Body = io.NopCloser(bytes.NewReader(body))
	internal.Header = http.Header{}
	internal.Trailer = nil
	internal.GetBody = nil
	internal.Header.Set("Content-Type", "application/json")
	internal.Header.Set("Authorization", "Bearer "+s.key)
	w := &capture{h: http.Header{}}
	s.api.ServeHTTP(w, internal)
	if w.failed || !json.Valid(w.data) || w.status == 0 || ctx.Err() != nil {
		return fail(503)
	}
	return reply{status: w.status, data: json.RawMessage(w.data)}
}
func (s *service) business(r *http.Request, x *session, body []byte, e event) reply {
	route := strings.TrimPrefix(r.URL.Path, "/api/v1/")
	switch r.Method + " " + route {
	case "GET health", "GET checks", "POST reports", "POST tls-expiry", "POST ip-context":
	default:
		return fail(404)
	}
	e.Action = route + ".denied"
	// Only explicitly admitted non-account actors can operate without a
	// session. Keep one policy, quota and audit path for every caller.
	if x == nil && e.Actor != localActor && e.Actor != bearerActor {
		return fail(403)
	}
	if (x != nil && s.users[x.Name].MustChange) || r.Method == "POST" && e.Role != "admin" && e.Role != "operator" {
		return s.reject(e, 403)
	}
	if r.Method == "POST" {
		if !s.usage.allow(e.Actor, 12, s.now()) || s.running[e.Actor] || len(s.running)+s.delivering >= 4 {
			return s.reject(e, 429)
		}
		if code := s.approved(route, body); code != 200 {
			return s.reject(e, code)
		}
		e.Action = route + ".start"
		if err := s.record(e, 202); err != nil {
			return fail(503)
		}
		if x != nil && s.current(r) != x {
			e.Action = route + ".finish"
			return s.reject(e, 401)
		}
		s.running[e.Actor] = true
		defer delete(s.running, e.Actor)
	}
	if x != nil {
		x.Last = s.now()
	}
	s.mu.Unlock()
	result := s.dispatch(r, body)
	s.mu.Lock()
	if r.Method == "POST" {
		e.Action = route + ".finish"
		if err := s.record(e, result.status); err != nil {
			return fail(503)
		}
		if x != nil && s.current(r) != x {
			// Processing succeeded or failed independently of permission to
			// disclose the result. Preserve both facts under one request ID.
			e.Action = route + ".withheld"
			return s.reject(e, 401)
		}
		// Transfer the response budget to ServeHTTP until the write completes.
		if _, ok := result.data.(json.RawMessage); ok {
			s.delivering++
		}
	} else if x != nil && s.current(r) != x {
		return fail(401)
	}
	return result
}
