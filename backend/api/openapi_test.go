package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

// Compare the public examples with the actual API, without resolving a
// documentation hostname, running a trace command or querying an IP provider.
func TestOpenAPIExamples(t *testing.T) {
	read := func(name string) []byte {
		t.Helper()
		data, err := os.ReadFile(filepath.Join("..", "..", "docs", name))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	type media struct {
		Example  any
		Examples map[string]struct{ Value json.RawMessage }
	}
	type content struct{ Content map[string]media }
	type operation struct {
		OperationID string
		RequestBody content
		Responses   map[string]content
	}
	var spec struct {
		Paths map[string]map[string]operation
	}
	if err := json.Unmarshal(read("openapi.json"), &spec); err != nil {
		t.Fatal(err)
	}
	request := func(handler http.Handler, method, path string, body []byte) map[string]any {
		t.Helper()
		rec := httptest.NewRecorder()
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		handler.ServeHTTP(rec, req)
		var value map[string]any
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &value) != nil {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body)
		}
		return value
	}
	const mime = "application/json"
	const checks = "/api/v1/checks"
	actual := request(newTestHandler(), "GET", checks, nil)
	if !reflect.DeepEqual(spec.Paths[checks]["get"].Responses["200"].Content[mime].Example, actual) {
		t.Fatal("OpenAPI capabilities differ from GET /api/v1/checks")
	}
	apiDocs := read("API.md")
	for _, name := range []string{"health", "checks"} {
		path := "/api/v1/" + name
		block := regexp.MustCompile("(?s)## `GET " + path + "`.*?```json\\n(.*?)\\n```").FindSubmatch(apiDocs)
		var example any
		if block == nil || json.Unmarshal(block[1], &example) != nil || !reflect.DeepEqual(example, spec.Paths[path]["get"].Responses["200"].Content[mime].Example) {
			t.Errorf("API.md and OpenAPI disagree on %s", path)
		}
	}
	service := diagnostic.NewIPContextService(diagnostic.IPContextOptions{Resolver: &contextResolver{}, HTTP: func(context.Context, string) (int, []byte, error) { return 404, nil, nil }})
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		if err := service.Close(ctx); err != nil {
			t.Error(err)
		}
	}()
	trace := diagnostic.NewInjectedTracerouteChecker(func(context.Context, string, ...string) ([]byte, error) {
		return []byte(fixtureTraceOutput([]string{"1.1.1.1"})), nil
	}, nil, nil)
	runner := diagnostic.NewRunner(trace, fixtureResultChecker{kind: diagnostic.KindDNS, result: diagnostic.Result{
		Kind: diagnostic.KindDNS, Status: diagnostic.StatusHealthy, Address: "example.com", StartedAt: fixtureTime,
		Details: map[string]any{"addresses": []string{"192.0.2.53"}, "answer_count": 1},
	}}, fixtureResultChecker{kind: diagnostic.KindHTTPS, result: diagnostic.Result{
		Kind: diagnostic.KindHTTPS, Status: diagnostic.StatusUnreachable, ErrorCode: "timeout", Address: "https://example.com/", StartedAt: fixtureTime,
	}})
	handler, err := NewServerWithConfig(runner, slog.New(slog.NewTextHandler(io.Discard, nil)), "test", ServerConfig{IPContext: service})
	if err != nil {
		t.Fatal(err)
	}
	guide := read("LLM.md")
	schema := readCommittedReportSchema(t)
	seen := map[string]bool{}
	for _, path := range []string{"/api/v1/reports", "/api/v1/ip-context", "/api/v1/tls-expiry"} {
		post := spec.Paths[path]["post"]
		for key, example := range post.RequestBody.Content[mime].Examples {
			if seen[key] || key == "" {
				t.Fatalf("ambiguous example %q", key)
			}
			seen[key] = true
			block := regexp.MustCompile("(?s)<!-- " + regexp.QuoteMeta(post.OperationID+":"+key) + " -->\\n```json\\n(.*?)\\n```").FindSubmatch(guide)
			var doc, specValue any
			if block == nil || json.Unmarshal(block[1], &doc) != nil || json.Unmarshal(example.Value, &specValue) != nil || !reflect.DeepEqual(doc, specValue) {
				t.Fatalf("LLM.md and OpenAPI disagree on %s", key)
			}
			query := ""
			if key == "compact" {
				query = "?geo_details=1"
			}
			if path == "/api/v1/tls-expiry" {
				// Validate the documented origins without contacting them.
				var batch struct{ Sites []string }
				if err := json.Unmarshal(block[1], &batch); err != nil {
					t.Fatal(err)
				}
				if _, err := diagnostic.NewTLSExpiryBatch(batch.Sites); err != nil {
					t.Fatal(err)
				}
				continue
			}
			got := request(handler, "POST", path+query, block[1])
			if path == "/api/v1/ip-context" {
				if got["address"] != doc.(map[string]any)["address"] || got["schema_version"] != 1.0 {
					t.Fatal("context not bound to requested IP")
				}
				continue
			}
			if problems := validateNode(schema["types"].(map[string]any)["report"], got, key, schema); len(problems) != 0 {
				t.Fatal(problems)
			}
			_, compact := got["compact_topology"]
			_, geo := got["geo_details"]
			if compact != (key == "compact") || geo != (query != "") {
				t.Errorf("%s: unexpected topology/Geo negotiation", key)
			}
		}
	}
	if len(seen) != strings.Count(string(guide), "```json\n") || !seen["full"] || !seen["compact"] || !seen["context"] || !seen["certificates"] {
		t.Fatalf("unverified guide or missing example: %v", seen)
	}
}
