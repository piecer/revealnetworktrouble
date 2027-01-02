package main

import (
	"errors"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
)

// The listener, not the apparent client IP on the HTTPS endpoint, selects
// whether direct local access is possible. Only accountAccess uses sessions.
type accessMode uint8

const (
	accountAccess accessMode = iota
	localAccess
	bearerAccess
)

// These audit and quota keys cannot collide with a valid login name.
const localActor = "@local"
const bearerActor = "@api"

func (s *service) localHandler(addr string) (http.Handler, error) {
	bind, err := netip.ParseAddrPort(addr)
	if err != nil || bind.String() != addr || bind.Port() == 0 || (bind.Addr() != netip.MustParseAddr("127.0.0.1") && bind.Addr() != netip.IPv6Loopback()) {
		return nil, errors.New("local listener requires 127.0.0.1:PORT or [::1]:PORT")
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.serve(w, r, localAccess, directLocal(r, bind))
	}), nil
}

func directLocal(r *http.Request, bind netip.AddrPort) bool {
	socket, ok := r.Context().Value(http.LocalAddrContextKey).(*net.TCPAddr)
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if !ok || socket == nil || socket.Port != int(bind.Port()) || socket.AddrPort().Addr().Unmap() != bind.Addr() {
		return false
	}
	if err != nil || !peer.Addr().IsLoopback() || peer.Addr().Is4In6() || r.TLS != nil {
		return false
	}
	port := ":" + strconv.Itoa(int(bind.Port()))
	host := r.Host
	if bind.Port() == 80 {
		// HTTP clients may keep :80 in Host while browsers omit it in Origin.
		host = strings.TrimSuffix(host, port) + port
	}
	if host != bind.String() && host != "localhost"+port {
		return false
	}
	for name := range r.Header {
		key := strings.ToLower(name)
		if key == "forwarded" || key == "x-real-ip" || key == "via" || strings.HasPrefix(key, "x-forwarded-") {
			return false
		}
	}
	if len(r.Header.Values("Sec-Fetch-Site")) != 0 && !one(r, "Sec-Fetch-Site", "same-origin") && !one(r, "Sec-Fetch-Site", "none") {
		return false
	}
	origin := "http://" + host
	if bind.Port() == 80 && !one(r, "Origin", origin) {
		origin = strings.TrimSuffix(origin, port)
	}
	return webRequest(r, origin)
}

func webRequest(r *http.Request, origin string) bool {
	if len(r.Header.Values("Authorization")) != 0 {
		return false
	}
	if r.Method == "GET" {
		return r.ContentLength == 0 && (len(r.Header.Values("Origin")) == 0 || one(r, "Origin", origin))
	}
	return r.Method == "POST" && one(r, "Origin", origin) && one(r, "Content-Type", "application/json") &&
		one(r, "X-CheckNetwork", "1") && len(r.Header.Values("Content-Encoding")) == 0 &&
		(len(r.Header.Values("Sec-Fetch-Site")) == 0 || one(r, "Sec-Fetch-Site", "same-origin"))
}
