package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	jsonv2 "encoding/json/v2"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	bolt "go.etcd.io/bbolt"
)

const (
	cookieName = "__Host-checknetwork"
	idle       = 30 * time.Minute
	lifetime   = 8 * time.Hour
)

type session struct {
	Name    string    `json:"name"`
	ID      string    `json:"id"`
	Created time.Time `json:"created"`
	Last    time.Time `json:"last"`
	csrf    string
}

func (x session) expired(now time.Time) bool {
	return !now.Before(x.Last.Add(idle)) || !now.Before(x.Created.Add(lifetime))
}

type identity struct {
	profile
	ID        string `json:"id"`
	CSRF      string `json:"csrf"`
	Remaining int64  `json:"remaining"`
}
type window struct {
	until time.Time
	count int
}
type limits map[string]window

func (m limits) allow(key string, n int, now time.Time) bool {
	w := m[key]
	if !now.Before(w.until) {
		if len(m) >= 4096 {
			for k, v := range m {
				if !now.Before(v.until) {
					delete(m, k)
				}
			}
			if len(m) >= 4096 {
				return false
			}
		}
		w = window{until: now.Add(time.Minute)}
	}
	if w.count >= n {
		return false
	}
	w.count++
	m[key] = w
	return true
}

// Single process and exclusive database lock. All changes to account state,
// admissions and session revocations are serialized; no network or KDF under mu.
type service struct {
	mu           sync.Mutex
	db           *bolt.DB
	origin       string
	users        map[string]account
	sessions     map[[32]byte]*session
	attempts     limits
	hashes       chan struct{}
	now          func() time.Time
	api          http.Handler
	key          string
	bearerDigest *[sha256.Size]byte // optional external API credential, distinct from the in-process key
	catalog      []target
	usage        limits
	running      map[string]bool
	delivering   int // buffered POST results being written to slow clients
	stop         func(context.Context) error
}

func validOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil || u.User != nil || u.Hostname() == "" || len(u.Hostname()) > 253 {
		return false
	}
	host := u.Hostname()
	if ip := net.ParseIP(host); ip != nil {
		host = ip.String()
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
	} else {
		if strings.Trim(host, "0123456789.") == "" {
			return false
		}
		for _, part := range strings.Split(host, ".") {
			if !label.MatchString(part) {
				return false
			}
		}
	}
	if port := u.Port(); port != "" {
		if !portAllowed(port) || port == "443" {
			return false
		}
		host += ":" + port
	}
	return origin == "https://"+host
}

func openService(dir, origin string) (*service, error) {
	if !validOrigin(origin) {
		return nil, errors.New("canonical HTTPS origin required (no path)")
	}
	db, err := database(dir, false)
	if err != nil {
		return nil, err
	}
	users, err := load(db)
	if err != nil {
		db.Close()
		return nil, err
	}
	s := &service{
		db: db, origin: origin, users: users, now: time.Now,
		sessions: make(map[[32]byte]*session), attempts: limits{}, hashes: make(chan struct{}, 2),
		usage: limits{}, running: map[string]bool{}, catalog: []target{},
	}
	if err := s.backend(); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}
func one(r *http.Request, name, want string) bool {
	v := r.Header.Values(name)
	return len(v) == 1 && v[0] == want
}

func tokenKey(token string) [32]byte { return sha256.Sum256([]byte(token)) }
func (s *service) current(r *http.Request) *session {
	cookies := r.CookiesNamed(cookieName)
	if len(cookies) != 1 {
		return nil
	}
	key := tokenKey(cookies[0].Value)
	x := s.sessions[key]
	if x != nil && (x.expired(s.now()) || !s.users[x.Name].Active) {
		delete(s.sessions, key)
		return nil
	}
	return x
}
func (s *service) revoke(name, id string) {
	for key, x := range s.sessions {
		if x.Name == name && (id == "" || x.ID == id) {
			delete(s.sessions, key)
		}
	}
}
func (s *service) identity(x *session) identity {
	now := s.now()
	return identity{s.users[x.Name].profile, x.ID, x.csrf, min(x.Last.Add(idle).Sub(now), x.Created.Add(lifetime).Sub(now)).Milliseconds()}
}
func cookie(value string) *http.Cookie {
	ttl := int(lifetime.Seconds())
	if value == "" {
		ttl = -1
	}
	return &http.Cookie{Name: cookieName, Value: value, Path: "/", HttpOnly: true, Secure: true, SameSite: http.SameSiteStrictMode, MaxAge: ttl}
}

type reply struct {
	status int
	data   any
	cookie *http.Cookie
}

func fail(code int) reply {
	return reply{status: code, data: map[string]string{"error": http.StatusText(code)}}
}
func success(data any) reply { return reply{status: 200, data: data} }
func (s *service) record(e event, code int) error {
	e.Status = code
	e.At = s.now().UTC()
	return s.db.Update(e.append)
}
func (s *service) reject(e event, code int) reply {
	if s.record(e, code) != nil {
		return fail(503)
	}
	return fail(code)
}
func strict(body []byte, v any) bool {
	if !utf8.Valid(body) || !json.Valid(body) || !bytes.HasPrefix(bytes.TrimSpace(body), []byte("{")) {
		return false
	}
	return jsonv2.Unmarshal(body, v, jsonv2.RejectUnknownMembers(true)) == nil
}
func (s *service) passwordWork(fn func()) bool {
	select {
	case s.hashes <- struct{}{}:
	default:
		return false
	}
	s.mu.Unlock()
	defer func() { s.mu.Lock(); <-s.hashes }()
	fn()
	return true
}
func (s *service) login(r *http.Request, body []byte, e event) reply {
	var in struct {
		Name     string `json:"name"`
		Password string `json:"password"`
	}
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	if !s.attempts.allow("ip:"+ip, 20, s.now()) {
		return fail(429)
	}
	if !strict(body, &in) || !validName.MatchString(in.Name) || len(in.Password) > 256 {
		return s.reject(e, 401)
	}
	if !s.attempts.allow("user:"+in.Name, 8, s.now()) {
		return s.reject(e, 429)
	}
	u, ok := s.users[in.Name]
	if !ok {
		u.Salt = make([]byte, 16)
		u.Hash = make([]byte, 32)
	}
	match := false
	if !s.passwordWork(func() { match = u.matches(in.Password) }) {
		return s.reject(e, 429)
	}
	if !ok || !match || !u.Active || s.users[in.Name].Version != u.Version || r.Context().Err() != nil {
		return s.reject(e, 401)
	}
	e.Actor = u.Name
	e.Role = u.Role
	old := s.current(r)
	now := s.now()
	// Count the new session and all live sessions that will survive rotation.
	active, total := 1, 1
	for k, x := range s.sessions {
		if x.expired(now) {
			delete(s.sessions, k)
			continue
		}
		if x == old {
			continue
		}
		total++
		if x.Name == u.Name {
			active++
		}
	}
	if active > 8 || total > 1024 {
		return s.reject(e, 429)
	}
	if err := s.record(e, 200); err != nil {
		return fail(503)
	}
	key := rand.Text() + rand.Text()
	x := &session{Name: u.Name, ID: rand.Text(), csrf: rand.Text(), Created: now, Last: now}
	s.sessions[tokenKey(key)] = x
	if old != nil {
		s.revoke(old.Name, old.ID)
	}
	return reply{200, s.identity(x), cookie(key)}
}
func (s *service) handle(r *http.Request, body []byte, e event, mode accessMode) reply {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r.URL.RawQuery != "" && !(r.URL.Path == "/api/v1/reports" && r.URL.RawQuery == "geo_details=1") {
		return fail(400)
	}
	switch mode {
	case bearerAccess:
		e.Actor, e.Role = bearerActor, "operator"
		return s.business(r, nil, body, e)
	case localAccess:
		if r.Method == "GET" && r.URL.Path == "/auth/targets" {
			return success(s.catalog)
		}
		if !strings.HasPrefix(r.URL.Path, "/api/v1/") {
			return fail(403)
		}
		e.Actor, e.Role = localActor, "operator"
		return s.business(r, nil, body, e)
	case accountAccess:
		// The session and CSRF checks below apply only to account traffic.
	default:
		return fail(403)
	}
	if r.Method == "POST" && r.URL.Path == "/auth/login" {
		e.Action = "login"
		return s.login(r, body, e)
	}
	x := s.current(r)
	if x == nil {
		return fail(401)
	}
	u := s.users[x.Name]
	e.Actor = u.Name
	e.Role = u.Role
	e.Action = "denied"
	if (r.Method == "POST" || len(r.Header.Values("X-CSRF-Token")) != 0) && (len(r.Header.Values("X-CSRF-Token")) != 1 || subtle.ConstantTimeCompare([]byte(x.csrf), []byte(r.Header.Get("X-CSRF-Token"))) != 1) {
		return s.reject(e, 403)
	}
	switch r.Method + " " + r.URL.Path {
	case "GET /auth/me":
		return success(s.identity(x))
	case "POST /auth/logout":
		e.Action = "logout"
		s.revoke(x.Name, x.ID)
		res := success(struct{}{})
		if s.record(e, 200) != nil {
			res = fail(503)
		}
		res.cookie = cookie("")
		return res
	}
	if strings.HasPrefix(r.URL.Path, "/api/v1/") {
		return s.business(r, x, body, e)
	}
	if r.Method == "GET" && r.URL.Path == "/auth/targets" {
		if u.MustChange || u.Role == "viewer" {
			return s.reject(e, 403)
		}
		return success(s.catalog)
	}
	return s.accountRoute(r, x, body, e)
}
func (s *service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	secureOrigin := r.TLS != nil && "https://"+r.Host == s.origin
	if len(r.Header.Values("Authorization")) != 0 {
		s.serve(w, r, bearerAccess, secureOrigin && machineRequest(r))
		return
	}
	s.serve(w, r, accountAccess, secureOrigin && webRequest(r, s.origin))
}

func (s *service) serve(w http.ResponseWriter, r *http.Request, mode accessMode, valid bool) {
	e := event{ID: rand.Text()}
	h := w.Header()
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("X-Frame-Options", "DENY")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Request-ID", e.ID)
	if r.TLS != nil {
		h.Set("Strict-Transport-Security", "max-age=31536000")
	}
	h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
	res := fail(403)
	if valid && mode == bearerAccess && !s.validBearer(r.Header.Get("Authorization")) {
		res = fail(401)
		h.Set("WWW-Authenticate", `Bearer realm="checknetwork"`)
	} else if valid && r.URL.EscapedPath() == r.URL.Path && !r.URL.IsAbs() && !r.URL.ForceQuery {
		if r.Method == "GET" && s.page(w, r, mode) {
			return
		}
		limit := int64(4096)
		if strings.HasPrefix(r.URL.Path, "/api/v1/") {
			limit = 8192
		}
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
		if err != nil {
			res = fail(413)
		} else {
			res = s.handle(r, body, e, mode)
		}
	}
	if res.cookie != nil {
		http.SetCookie(w, res.cookie)
	}
	if res.status == 429 {
		h.Set("Retry-After", "60")
	}
	h.Set("Content-Type", "application/json")
	w.WriteHeader(res.status)
	if raw, ok := res.data.(json.RawMessage); ok {
		if r.Method == "POST" {
			defer func() { s.mu.Lock(); s.delivering--; s.mu.Unlock() }()
		}
		_, _ = w.Write(raw)
		return
	}
	_ = json.NewEncoder(w).Encode(res.data)
}
