package diagnostic

import (
	"bufio"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// A read-only preloaded cache. No resolver, HTTP client, fallback or refresh.
// Use a small operator-supplied subset, not an unbounded full Internet dump.
type prefixCache struct {
	rows   map[netip.Prefix]GeoLocation
	loaded time.Time
}

const maxOfflineBytes = 32 << 20
const maxOfflineNetworks = 200000

func LoadGeoIPCache(path string) (GeoIPLookup, error) {
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Size() > maxOfflineBytes {
		return nil, errors.New("expected a regular GeoIP CSV no larger than 32 MiB")
	}
	file, err := os.Open(path)
	if err != nil {
		return nil, errors.New("could not open GeoIP CSV")
	}
	defer file.Close()
	limited := &io.LimitedReader{R: file, N: maxOfflineBytes + 1}
	scanner := bufio.NewScanner(limited)
	scanner.Buffer(make([]byte, 4096), 4096)
	if !scanner.Scan() || scanner.Text() != "network,latitude,longitude,country_code,city" {
		return nil, errors.New("invalid GeoIP CSV header")
	}
	rows := make(map[netip.Prefix]GeoLocation)
	for scanner.Scan() {
		reader := csv.NewReader(strings.NewReader(scanner.Text()))
		reader.FieldsPerRecord = 5
		fields, err := reader.Read()
		if err != nil || len(rows) >= maxOfflineNetworks {
			return nil, fmt.Errorf("invalid GeoIP CSV or too many rows at line %d", len(rows)+2)
		}
		prefix, parseErr := netip.ParsePrefix(fields[0])
		latitude, latErr := strconv.ParseFloat(fields[1], 64)
		longitude, lonErr := strconv.ParseFloat(fields[2], 64)
		geo := GeoLocation{Latitude: latitude, Longitude: longitude, CountryCode: fields[3], City: fields[4]}
		_, duplicate := rows[prefix]
		if parseErr != nil || duplicate || prefix.Addr().Is4In6() || prefix != prefix.Masked() ||
			latErr != nil || lonErr != nil || strings.IndexFunc(geo.City, unicode.IsControl) >= 0 ||
			!validIPMetadata(IPMetadata{Geolocation: &geo}) {
			return nil, fmt.Errorf("invalid or duplicate GeoIP row at line %d", len(rows)+2)
		}
		rows[prefix] = geo
	}
	if scanner.Err() != nil || limited.N <= 0 || len(rows) == 0 {
		return nil, errors.New("incomplete or empty GeoIP CSV")
	}
	return &prefixCache{rows: rows, loaded: time.Now().UTC()}, nil
}

func (c *prefixCache) Lookup(ctx context.Context, ip net.IP) (IPMetadata, error) {
	if err := ctx.Err(); err != nil {
		return IPMetadata{}, geoIPContextError(err)
	}
	addr, ok := netip.AddrFromSlice(ip)
	if !ok || !isPublicIP(ip) {
		return IPMetadata{}, newGeoIPError(GeoIPErrorPolicy, false, nil)
	}
	addr = addr.Unmap()
	for bits := addr.BitLen(); bits >= 0; bits-- {
		if geo, found := c.rows[netip.PrefixFrom(addr, bits).Masked()]; found {
			return IPMetadata{Geolocation: &geo, Source: GeoIPSourceCache, FetchedAt: c.loaded}, nil
		}
	}
	return IPMetadata{}, newGeoIPError(GeoIPErrorNotFound, false, nil)
}
