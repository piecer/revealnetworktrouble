package main

import (
	"embed"
	"net/http"
	"strings"

	"github.com/network-troubleshooting-company/checknetwork/frontend"
)

//go:embed web/*.html web/*.js web/*.css
var pages embed.FS
var console = frontend.WithHostedUI(http.NotFoundHandler())

// Only fixed, non-personalized assets live here. Authorization for data is
// always checked afresh by the API, including after a long-running report.
func (s *service) page(w http.ResponseWriter, r *http.Request, mode accessMode) bool {
	path := r.URL.Path
	if strings.HasPrefix(path, "/auth/") || strings.HasPrefix(path, "/api/") {
		return false
	}
	root := path == "/" || path == "/index.html"
	if q := r.URL.RawQuery; q != "" && !(root && (q == "lang=en" || q == "lang=ko")) {
		w.WriteHeader(400)
		return true
	}
	if mode == localAccess {
		switch path {
		case "/session.js":
			// Select the access adapter on the server, not via an input URL.
			serveAsset(w, "/local.js", "text/javascript")
			return true
		case "/console.css", "/console.js", "/reload.js":
		case "/login", "/account", "/login.js", "/account.js", "/access.css":
			w.WriteHeader(403)
			return true
		default:
			console.ServeHTTP(w, r)
			return true
		}
	} else if path != "/login" && path != "/login.js" && path != "/access.css" {
		s.mu.Lock()
		x := s.current(r)
		var u profile
		if x != nil {
			u = s.users[x.Name].profile
		}
		s.mu.Unlock()
		if x == nil {
			if root || path == "/account" {
				http.Redirect(w, r, "/login", 303)
			} else {
				w.WriteHeader(401)
			}
			return true
		}
		if (u.MustChange || u.Role == "viewer") && path != "/account" && path != "/account.js" && path != "/session.js" {
			if root {
				http.Redirect(w, r, "/account", 303)
			} else {
				w.WriteHeader(403)
			}
			return true
		}
	}
	contentType := "text/javascript"
	switch path {
	case "/login", "/account":
		path += ".html"
		contentType = "text/html"
	case "/access.css", "/console.css":
		contentType = "text/css"
	case "/login.js", "/account.js", "/session.js", "/console.js", "/reload.js":
	default:
		console.ServeHTTP(w, r)
		return true
	}
	serveAsset(w, path, contentType)
	return true
}

func serveAsset(w http.ResponseWriter, path, contentType string) {
	data, err := pages.ReadFile("web" + path)
	if err != nil {
		w.WriteHeader(500)
		return
	}
	w.Header().Set("Content-Type", contentType+"; charset=utf-8")
	_, _ = w.Write(data)
}
