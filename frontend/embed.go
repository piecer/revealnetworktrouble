// Package frontend serves the optional, embedded Web workspace without a runtime filesystem.
package frontend

import (
	"embed"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// Keep the explicit production inventory aligned with the standalone Web image.
//
//go:embed index.html styles.css app.js lexicon.js diagnostics.js ip-context-view.js ip-labels.js tls-inventory.js ui-helpers.js common-prefix.js state.js topology-model.js topology-renderer.js geo-map.js topology-presentation.js topology-visualizer.js
var assets embed.FS

type asset struct {
	body        []byte
	contentType string
}

// WithUI handles only exact public asset paths. Every other request keeps the
// existing API authentication, error, telemetry and operational-probe boundary.
func WithUI(next http.Handler) http.Handler {
	return withUI(next, false)
}

// WithHostedUI selects the session-aware entry point. Its caller must gate
// access to every asset; this helper does not authenticate requests.
func WithHostedUI(next http.Handler) http.Handler {
	return withUI(next, true)
}

// Keep status and recovery usable before either hosted module loads. Only
// fixed translations, never request data, are inserted into the HTML.
func hostedHTML(body, lang, loading, reload, hint string) []byte {
	for before, after := range map[string]string{
		`<html lang="ko">`: `<html lang="` + lang + `" data-hosted>`,
		`<body>`: `<body>
  <div id="console-startup">
    <span role="status">` + loading + `</span>
    <span id="console-reload" data-label="` + reload + `">` + hint + `</span>
  </div>
  <script async src="/reload.js"></script>
  <div id="console-workspace" hidden inert>`,
		`id="connection-settings"`:                     `id="connection-settings" hidden`,
		`<script type="module" src="app.js"></script>`: `</div><link rel="stylesheet" href="/console.css"><script type="module" src="/console.js"></script>`,
	} {
		if strings.Count(body, before) != 1 {
			panic("hosted workspace entry point is missing or ambiguous")
		}
		body = strings.Replace(body, before, after, 1)
	}
	return []byte(body)
}

func withUI(next http.Handler, hosted bool) http.Handler {
	public := make(map[string]asset)
	var englishHTML []byte
	entries, err := assets.ReadDir(".")
	if err != nil {
		panic(err)
	}
	for _, entry := range entries {
		body, err := assets.ReadFile(entry.Name())
		if err != nil {
			panic(err)
		}
		contentType := "text/javascript; charset=utf-8"
		switch path.Ext(entry.Name()) {
		case ".html":
			contentType = "text/html; charset=utf-8"
			const standalone = `id="api-base-url" type="url" value="http://localhost:9090"`
			const sameOrigin = `id="api-base-url" type="url" value="" data-api-same-origin="true" readonly title="내장 UI는 현재 주소의 API에 연결합니다."`
			if strings.Count(string(body), standalone) != 1 {
				panic("embedded UI requires exactly one API address input")
			}
			body = []byte(strings.Replace(string(body), standalone, sameOrigin, 1))
			if hosted {
				englishHTML = hostedHTML(string(body), "en", "Loading approved checks…", "Reload", "Use your browser’s Reload button to try again.")
				body = hostedHTML(string(body), "ko", "승인된 검사 목록을 불러오는 중…", "새로고침", "다시 시도하려면 브라우저의 새로고침 버튼을 누르세요.")
			}
		case ".css":
			contentType = "text/css; charset=utf-8"
		}
		public["/"+entry.Name()] = asset{body: body, contentType: contentType}
	}
	public["/"] = public["/index.html"]
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		value, ok := public[request.URL.Path]
		if !ok || request.URL.EscapedPath() != request.URL.Path {
			next.ServeHTTP(writer, request)
			return
		}
		writer.Header().Set("Cache-Control", "no-store")
		writer.Header().Set("X-Content-Type-Options", "nosniff")
		writer.Header().Set("X-Frame-Options", "DENY")
		writer.Header().Set("Referrer-Policy", "no-referrer")
		// Dynamic route colors and tooltip positions use style properties; allow
		// attributes only, never inline scripts or style elements. API fetches stay local.
		writer.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'")
		if request.Method != http.MethodGet && request.Method != http.MethodHead {
			writer.Header().Set("Allow", "GET, HEAD")
			writer.WriteHeader(http.StatusMethodNotAllowed)
			return
		}
		if hosted && request.URL.RawQuery == "lang=en" && (request.URL.Path == "/" || request.URL.Path == "/index.html") {
			value.body = englishHTML
		}
		writer.Header().Set("Content-Type", value.contentType)
		writer.Header().Set("Content-Length", strconv.Itoa(len(value.body)))
		if request.Method == http.MethodHead {
			writer.WriteHeader(http.StatusOK)
			return
		}
		_, _ = writer.Write(value.body)
	})
}
