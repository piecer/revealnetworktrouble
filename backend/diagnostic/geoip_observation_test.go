package diagnostic

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
)

// Decoder-only fixtures omit ip. A response claiming an address needs an
// actual lookup key and is exercised through Lookup below.
func decodeGeoIPResponse(body io.Reader) (IPMetadata, error) {
	return decodeGeoIPResponseForAddress(body, "")
}

func TestGeoIPCoordinatesRequireObservedPair(t *testing.T) {
	for _, coordinates := range []string{"", `,"latitude":null,"longitude":null`, `,"latitude":1`, `,"longitude":2`, `,"latitude":null,"longitude":2`} {
		t.Run(coordinates, func(t *testing.T) {
			calls := 0
			lookup := NewIPWhoIsLookup(&http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				return geoIPResponse(`{"success":true,"connection":{"asn":15169}` + coordinates + `}`), nil
			})}, "https://geo.example/")
			for i := 0; i < 2; i++ {
				metadata, err := lookup.Lookup(context.Background(), net.ParseIP("8.8.8.8"))
				if err != nil || metadata.Geolocation != nil || metadata.ASN == nil || metadata.ASN.Number != 15169 {
					t.Fatalf("missing coordinate was invented or ASN lost: metadata=%+v err=%v", metadata, err)
				}
				if i == 1 && metadata.Source != GeoIPSourceCache {
					t.Fatalf("valid ASN-only observation not cached: %+v", metadata)
				}
			}
			if calls != 1 {
				t.Fatalf("provider calls=%d, want one cached ASN-only lookup", calls)
			}
		})
	}
}

func TestGeoIPNoUsableObservationsAreNotSuccessCached(t *testing.T) {
	for _, body := range []string{`{"success":true}`, `{"success":true,"latitude":null,"longitude":null}`, `{"success":true,"connection":{"asn":0}}`} {
		t.Run(body, func(t *testing.T) {
			calls := 0
			lookup := NewIPWhoIsLookup(&http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				return geoIPResponse(body), nil
			})}, "https://geo.example/")
			for i := 0; i < 2; i++ {
				_, err := lookup.Lookup(context.Background(), net.ParseIP("8.8.8.8"))
				requireGeoIPError(t, err, GeoIPErrorMalformed, false)
			}
			if calls != 2 || len(lookup.cache) != 0 {
				t.Fatalf("empty observations cached: calls=%d cache=%d", calls, len(lookup.cache))
			}
		})
	}
}

func TestGeoIPExplicitZeroCoordinatesRemainObserved(t *testing.T) {
	metadata, err := decodeGeoIPResponse(strings.NewReader(`{"success":true,"latitude":0,"longitude":0}`))
	if err != nil || metadata.Geolocation == nil || metadata.Geolocation.Latitude != 0 || metadata.Geolocation.Longitude != 0 {
		t.Fatalf("explicit zero coordinates lost: metadata=%+v err=%v", metadata, err)
	}
}

func TestGeoIPResponseAddressBindsBothMetadataAndCache(t *testing.T) {
	for _, tc := range []struct{ name, address, bad, good string }{
		{"wrong_ip", "8.8.8.8", `"ip":"1.1.1.1",`, `"ip":"8.8.8.8",`},
		{"null", "8.8.8.8", `"ip":null,`, ``},
		{"invalid", "8.8.8.8", `"ip":"not-an-ip",`, `"ip":"::ffff:8.8.8.8",`},
		{"non_string", "8.8.8.8", `"ip":123,`, ``},
		{"empty", "8.8.8.8", `"ip":"",`, ``},
		{"ambiguous", "8.8.8.8", `"ip":"8.8.8.8","IP":"1.1.1.1",`, `"other":{"ip":"1.1.1.1"},`},
		{"ipv6", "2001:db8::1", `"ip":"2001:db8::2",`, `"ip":"2001:0DB8:0000:0000:0000:0000:0000:0001",`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			calls := 0
			lookup := NewIPWhoIsLookup(&http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				calls++
				if calls == 1 {
					return geoIPResponse(`{` + tc.bad + `"success":true,"city":"wrong","latitude":1,"longitude":2,"connection":{"asn":1}}`), nil
				}
				return geoIPResponse(`{` + tc.good + `"success":true,"city":"correct","latitude":3,"longitude":4,"connection":{"asn":2}}`), nil
			})}, "https://geo.example/")
			ip := net.ParseIP(tc.address)
			metadata, err := lookup.Lookup(context.Background(), ip)
			if metadata != (IPMetadata{}) || len(lookup.cache) != 0 {
				t.Errorf("unbound metadata attributed or cached: %+v cache=%d", metadata, len(lookup.cache))
			}
			requireGeoIPError(t, err, GeoIPErrorMalformed, false)
			for _, source := range []GeoIPSource{GeoIPSourceUpstream, GeoIPSourceCache} {
				metadata, err = lookup.Lookup(context.Background(), ip)
				if err != nil || calls != 2 || metadata.Source != source || metadata.GeoDetails.Source != source || metadata.GeoDetails.City != "correct" ||
					metadata.Geolocation == nil || metadata.Geolocation.City != "correct" || metadata.ASN == nil || metadata.ASN.Number != 2 {
					t.Fatalf("want corrected %s response: calls=%d metadata=%+v err=%v", source, calls, metadata, err)
				}
			}
		})
	}
}

func TestGeoIPWrongAddressRejectsSupplementalOnlyText(t *testing.T) {
	lookup := NewIPWhoIsLookup(&http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return geoIPResponse(`{"success":true,"ip":"1.1.1.1","city":"wrong"}`), nil
	})}, "https://geo.example/")
	metadata, err := lookup.Lookup(context.Background(), net.ParseIP("8.8.8.8"))
	requireGeoIPError(t, err, GeoIPErrorMalformed, false)
	if metadata.GeoDetails != (GeoDetailSnapshot{}) {
		t.Fatalf("wrong-address text survived legacy failure: %+v", metadata.GeoDetails)
	}
}
