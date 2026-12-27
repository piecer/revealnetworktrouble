package diagnostic

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

// The off switch must short-circuit before any provider request, and the
// disabled state has to be observable as a typed sentinel so analysis can
// report a configuration limitation instead of guessing from missing details.

func TestDisabledGeoIPLookupMakesNoProviderRequests(t *testing.T) {
	requests := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests++
		w.Write([]byte(`{}`))
	}))
	defer server.Close()

	lookup := NewIPWhoIsLookupWithConfig(http.DefaultClient, server.URL+"/", nil, GeoIPCacheConfig{})
	lookup.SetDisabled(true)
	metadata, err := lookup.Lookup(context.Background(), net.ParseIP("203.0.113.7"))
	if !errors.Is(err, ErrGeoIPDisabled) {
		t.Fatalf("disabled lookup must return the disabled sentinel, got %v", err)
	}
	if metadata.Source != GeoIPSourceDisabled {
		t.Fatalf("disabled metadata must report its source, got %q", metadata.Source)
	}
	if requests != 0 {
		t.Fatalf("disabled lookup must not contact the provider, got %d requests", requests)
	}
}

// Cached metadata is not evidence of the current configuration state: a
// disabled switch reports disabled even when the cache still holds a hit.
func TestDisabledGeoIPLookupDoesNotServeCache(t *testing.T) {
	lookup := NewIPWhoIsLookupWithConfig(http.DefaultClient, "https://ipwho.is/", nil, GeoIPCacheConfig{})
	lookup.SetDisabled(true)
	lookup.mu.Lock()
	lookup.storeCacheLocked("203.0.113.7", IPMetadata{
		Geolocation: &GeoLocation{Country: "KR"},
		Source:      GeoIPSourceCache,
		FetchedAt:   time.Now(),
	}, time.Now())
	lookup.mu.Unlock()
	_, err := lookup.Lookup(context.Background(), net.ParseIP("203.0.113.7"))
	if !errors.Is(err, ErrGeoIPDisabled) {
		t.Fatalf("cache must not serve metadata while disabled, got %v", err)
	}
}

func TestDisabledGeoIPRejectsContradictoryObservations(t *testing.T) {
	for _, observation := range []EnrichmentCoverage{
		{CacheHits: 1, Failures: []EnrichmentFailure{}},
		{UpstreamFetches: 1, Failures: []EnrichmentFailure{}},
		{MaxAgeMS: 1, Failures: []EnrichmentFailure{}},
		{Failures: []EnrichmentFailure{{Kind: GeoIPErrorTimeout, Count: 1, Retryable: true}}},
	} {
		observation.Provider, observation.Source = "geoip", EnrichmentSourceDisabled
		if _, ok := normalizedEnrichmentCoverage(mustLegacyJSONValue(t, observation), 0, false); ok {
			t.Errorf("accepted lookup evidence while disabled: %+v", observation)
		}
	}
}

func TestDisabledGeoIPSkipsDoNotHideRealLookups(t *testing.T) {
	skip := fmt.Errorf("configured lookup: %w", ErrGeoIPDisabled)
	if kind, retryable := normalizedGeoIPFailure(skip); kind != "" || retryable {
		t.Errorf("disabled classified as %q retryable=%t", kind, retryable)
	}
	checker := NewInjectedTracerouteChecker(func(_ context.Context, _ string, args ...string) ([]byte, error) {
		address := args[len(args)-1]
		return []byte(fmt.Sprintf("traceroute to %[1]s (%[1]s)\n1 8.8.8.8 1 ms\n2 %[1]s 2 ms\n", address)), nil
	}, geoIPLookupFunc(func(_ context.Context, ip net.IP) (IPMetadata, error) {
		switch ip.String() {
		case "1.1.1.1":
			return IPMetadata{}, errors.New("provider unavailable")
		case "9.9.9.9":
			return IPMetadata{Source: GeoIPSourceCache}, nil
		default:
			return IPMetadata{}, skip
		}
	}), nil)
	check := func(address string) Result {
		return checker.Check(context.Background(), Target{Kind: KindTraceroute, Address: address, Attempts: 2})
	}
	disabled := check("8.8.8.8")
	failed := check("1.1.1.1")
	cached := check("9.9.9.9")
	if failed.Details["geoip_provider_failures"] != 1 || cached.Details["geoip_provider_failures"] != nil {
		t.Errorf("incorrect failure counts: failed=%v cached=%v", failed.Details["geoip_provider_failures"], cached.Details["geoip_provider_failures"])
	}
	for _, tc := range []struct {
		result Result
		want   EnrichmentCoverage
	}{
		{failed, EnrichmentCoverage{Provider: "geoip", Source: EnrichmentSourceNone, Failures: []EnrichmentFailure{{Kind: GeoIPErrorUnavailable, Count: 1, Retryable: true}}}},
		{cached, EnrichmentCoverage{Provider: "geoip", Source: EnrichmentSourceCache, CacheHits: 1, Failures: []EnrichmentFailure{}}},
	} {
		for _, results := range [][]Result{{tc.result, disabled}, {disabled, tc.result}} {
			coverage := Analyze(results, analysisTestNow).Coverage
			if !reflect.DeepEqual(coverage.Enrichment, []EnrichmentCoverage{tc.want}) || len(coverage.ProviderFailures) != len(tc.want.Failures) ||
				len(coverage.Limitations) != 1 || coverage.Limitations[0].Code != CoverageConfigurationDisabled || results[coverage.Limitations[0].ResultIndex].Address != disabled.Address {
				t.Errorf("disabled skewed real lookup coverage: %+v", coverage)
			}
		}
	}
}
