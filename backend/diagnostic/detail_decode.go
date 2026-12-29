package diagnostic

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Decode both native checker values and JSON round trips. Revalidate at
// analysis time, including injected results and missing vs. malformed fields.
const maxGeoIPLookupsPerResult = MaxTraceAttempts * (MaxTraceHops + 1)

func normalizedEnrichmentCoverage(value any, legacyFailures int, legacyFailuresOK bool) (EnrichmentCoverage, bool) {
	var normalized EnrichmentCoverage
	switch detail := value.(type) {
	case EnrichmentCoverage:
		normalized = detail
	case *EnrichmentCoverage:
		if detail == nil {
			return EnrichmentCoverage{}, false
		}
		normalized = *detail
	case map[string]any:
		if !hasOnlyKeys(detail, "provider", "source", "cache_hits", "upstream_fetches", "max_age_ms", "failures") {
			return EnrichmentCoverage{}, false
		}
		provider, providerOK := detail["provider"].(string)
		sourceText, sourceOK := detail["source"].(string)
		cacheHits, cacheOK := integerDetail(detail, "cache_hits")
		upstreamFetches, upstreamOK := integerDetail(detail, "upstream_fetches")
		maxAge, ageOK := integerDetail(detail, "max_age_ms")
		failures, failuresOK := normalizedEnrichmentFailures(detail["failures"])
		if !providerOK || !sourceOK || !cacheOK || !upstreamOK || !ageOK || !failuresOK {
			return EnrichmentCoverage{}, false
		}
		normalized = EnrichmentCoverage{Provider: provider, Source: EnrichmentSource(sourceText), CacheHits: cacheHits, UpstreamFetches: upstreamFetches, MaxAgeMS: int64(maxAge), Failures: failures}
	default:
		return EnrichmentCoverage{}, false
	}

	if normalized.Failures == nil {
		return EnrichmentCoverage{}, false
	}
	failures, ok := normalizedEnrichmentFailures(normalized.Failures)
	if !ok {
		return EnrichmentCoverage{}, false
	}
	normalized.Failures = failures
	failureCount := enrichmentFailureCount(failures)
	lookupCount := normalized.CacheHits + normalized.UpstreamFetches + failureCount
	if normalized.Provider != "geoip" || normalized.CacheHits < 0 || normalized.UpstreamFetches < 0 || normalized.MaxAgeMS < 0 || normalized.MaxAgeMS > defaultGeoIPCacheTTL.Milliseconds() || lookupCount < 0 || lookupCount > maxGeoIPLookupsPerResult {
		return EnrichmentCoverage{}, false
	}
	if normalized.Source != normalized.sourceForLookups(normalized.Source == EnrichmentSourceDisabled) {
		return EnrichmentCoverage{}, false
	}
	if legacyFailuresOK && legacyFailures >= 0 && legacyFailures != failureCount {
		return EnrichmentCoverage{}, false
	}
	return normalized, true
}

func normalizedEnrichmentFailures(value any) ([]EnrichmentFailure, bool) {
	var failures []EnrichmentFailure
	switch values := value.(type) {
	case []EnrichmentFailure:
		if values == nil {
			return nil, false
		}
		failures = make([]EnrichmentFailure, len(values))
		copy(failures, values)
	case []any:
		if values == nil || len(values) > len(geoIPFailureKinds()) {
			return nil, false
		}
		failures = make([]EnrichmentFailure, 0, len(values))
		for _, value := range values {
			object, ok := value.(map[string]any)
			if !ok || !hasOnlyKeys(object, "kind", "count", "retryable") {
				return nil, false
			}
			kind, kindOK := object["kind"].(string)
			count, countOK := integerDetail(object, "count")
			retryable, retryableOK := object["retryable"].(bool)
			if !kindOK || !countOK || !retryableOK {
				return nil, false
			}
			failures = append(failures, EnrichmentFailure{Kind: GeoIPErrorKind(kind), Count: count, Retryable: retryable})
		}
	default:
		return nil, false
	}
	if len(failures) > len(geoIPFailureKinds()) {
		return nil, false
	}
	seen := make(map[GeoIPErrorKind]struct{}, len(failures))
	for _, failure := range failures {
		if !validGeoIPErrorKind(failure.Kind) || failure.Count <= 0 || failure.Count > maxGeoIPLookupsPerResult || failure.Retryable != geoIPFailureRetryable(failure.Kind) {
			return nil, false
		}
		if _, exists := seen[failure.Kind]; exists {
			return nil, false
		}
		seen[failure.Kind] = struct{}{}
	}
	sort.Slice(failures, func(i, j int) bool { return failures[i].Kind < failures[j].Kind })
	return failures, true
}

func hasOnlyKeys(object map[string]any, keys ...string) bool {
	if len(object) != len(keys) {
		return false
	}
	for _, key := range keys {
		if _, exists := object[key]; !exists {
			return false
		}
	}
	return true
}

// maxStageTimingPhaseMS bounds one observed phase to the whole request budget,
// so a drifting block cannot report a phase longer than any execution could run.
const maxStageTimingPhaseMS int64 = int64(MaxRequestBudget / time.Millisecond)

// maxComparisonRecordValues bounds a record-set difference to what a single
// comparable lookup could ever produce.
const maxComparisonRecordValues = 64

func typedStageTimingBlock(details map[string]any) (map[string]int64, bool) {
	switch value := details[ResultDetailStageTiming].(type) {
	case map[string]int64:
		if len(value) == 0 {
			return nil, false
		}
		block := make(map[string]int64, len(value))
		for key, ms := range value {
			if !isStageTimingKey(key) || ms < 0 || ms > maxStageTimingPhaseMS {
				return nil, false
			}
			block[key] = ms
		}
		return block, true
	case map[string]any:
		if len(value) == 0 {
			return nil, false
		}
		block := make(map[string]int64, len(value))
		for key := range value {
			if !isStageTimingKey(key) {
				return nil, false
			}
			ms, ok := integerDetail(value, key)
			if !ok || ms < 0 || int64(ms) > maxStageTimingPhaseMS {
				return nil, false
			}
			block[key] = int64(ms)
		}
		return block, true
	}
	return nil, false
}

func isStageTimingKey(key string) bool {
	return stageTimingPhaseName(key) != ""
}

func typedSampleStatsBlock(details map[string]any) (SampleStats, bool) {
	switch value := details[ResultDetailSampleStats].(type) {
	case SampleStats:
		return validateSampleStatsBlock(value)
	case *SampleStats:
		if value == nil {
			return SampleStats{}, false
		}
		return validateSampleStatsBlock(*value)
	case map[string]any:
		if !hasOnlyKeys(value, "count", "successes", "failures", "success_rate", "p50_ms", "p95_ms", "jitter_ms", "latency_distribution_available") {
			return SampleStats{}, false
		}
		count, countOK := integerDetail(value, "count")
		successes, successesOK := integerDetail(value, "successes")
		failures, failuresOK := integerDetail(value, "failures")
		successRate, rateOK := integerDetail(value, "success_rate")
		p50, p50OK := integerDetail(value, "p50_ms")
		p95, p95OK := integerDetail(value, "p95_ms")
		jitter, jitterOK := integerDetail(value, "jitter_ms")
		available, availableOK := value["latency_distribution_available"].(bool)
		if !countOK || !successesOK || !failuresOK || !rateOK || !p50OK || !p95OK || !jitterOK || !availableOK {
			return SampleStats{}, false
		}
		return validateSampleStatsBlock(SampleStats{Count: count, Successes: successes, Failures: failures, SuccessRate: successRate, P50MS: int64(p50), P95MS: int64(p95), JitterMS: int64(jitter), LatencyDistributionAvailable: available})
	}
	return SampleStats{}, false
}

// validateSampleStatsBlock requires the aggregate to be internally consistent:
// a distribution claimed without a successful observation is a contradiction,
// not a value that can be presented.
func validateSampleStatsBlock(stats SampleStats) (SampleStats, bool) {
	if stats.Count < 1 || stats.Count > MaxSamples || stats.Successes < 0 || stats.Failures < 0 || stats.Successes+stats.Failures != stats.Count {
		return SampleStats{}, false
	}
	if stats.SuccessRate != int(math.Round(float64(stats.Successes)*100/float64(stats.Count))) {
		return SampleStats{}, false
	}
	if !stats.LatencyDistributionAvailable {
		if stats.Successes != 0 || stats.P50MS != 0 || stats.P95MS != 0 || stats.JitterMS != 0 {
			return SampleStats{}, false
		}
		return stats, true
	}
	if stats.Successes == 0 || stats.P50MS < 0 || stats.P95MS < stats.P50MS || stats.JitterMS != stats.P95MS-stats.P50MS {
		return SampleStats{}, false
	}
	return stats, true
}

func typedRecordComparisonBlock(details map[string]any) (recordComparison, bool) {
	switch value := details[ResultDetailResolverComparison].(type) {
	case recordComparison:
		return validateRecordComparisonBlock(value)
	case *recordComparison:
		if value == nil {
			return recordComparison{}, false
		}
		return validateRecordComparisonBlock(*value)
	case map[string]any:
		if !hasOnlyKeys(value, "comparable", "match", "only_system", "only_reference", "gap_side") {
			return recordComparison{}, false
		}
		comparable, ok := value["comparable"].(bool)
		if !ok {
			return recordComparison{}, false
		}
		match, ok := value["match"].(bool)
		if !ok {
			return recordComparison{}, false
		}
		onlySystem, ok := stringSliceDetail(value, "only_system")
		if !ok || onlySystem == nil {
			return recordComparison{}, false
		}
		onlyReference, ok := stringSliceDetail(value, "only_reference")
		if !ok || onlyReference == nil {
			return recordComparison{}, false
		}
		gapSide, ok := value["gap_side"].(string)
		if !ok {
			return recordComparison{}, false
		}
		return validateRecordComparisonBlock(recordComparison{Comparable: comparable, Match: match, OnlySystem: onlySystem, OnlyReference: onlyReference, GapSide: gapSide})
	}
	return recordComparison{}, false
}

func validateRecordComparisonBlock(comparison recordComparison) (recordComparison, bool) {
	if len(comparison.OnlySystem) > maxComparisonRecordValues || len(comparison.OnlyReference) > maxComparisonRecordValues {
		return recordComparison{}, false
	}
	if !comparison.Comparable {
		if comparison.Match || len(comparison.OnlySystem) != 0 || len(comparison.OnlyReference) != 0 {
			return recordComparison{}, false
		}
		if comparison.GapSide != "system" && comparison.GapSide != "reference" {
			return recordComparison{}, false
		}
		return comparison, true
	}
	if comparison.GapSide != "" {
		return recordComparison{}, false
	}
	if comparison.Match && (len(comparison.OnlySystem) != 0 || len(comparison.OnlyReference) != 0) {
		return recordComparison{}, false
	}
	return comparison, true
}

// The runner adds sample_stats to the final observation. Its scope and full
// shape are validated separately by observeClosedDetailBlocks.
func checkerDetailCount(details map[string]any) int {
	if _, sampled := details[ResultDetailSampleStats]; sampled {
		return len(details) - 1
	}
	return len(details)
}

func validTLSFailureDetails(code string, details map[string]any, now time.Time) (valid, missing bool) {
	if tlsFailurePermitsNoDetails(code) {
		return checkerDetailCount(details) == 0, false
	}
	if code != ResultErrorTLSCertificateExpired && code != ResultErrorTLSCertificateNotYetValid {
		return false, false
	}
	if checkerDetailCount(details) != 2 {
		_, before := details[ResultDetailCertificateBefore]
		_, after := details[ResultDetailCertificateAfter]
		return false, !before || !after
	}
	before, beforeOK := canonicalUTCRFC3339Detail(details, ResultDetailCertificateBefore)
	after, afterOK := canonicalUTCRFC3339Detail(details, ResultDetailCertificateAfter)
	if !beforeOK || !afterOK || !before.Before(after) {
		return false, false
	}
	switch code {
	case ResultErrorTLSCertificateExpired:
		return !now.Before(after), false
	case ResultErrorTLSCertificateNotYetValid:
		return now.Before(before), false
	default:
		return false, false
	}
}

func canonicalUTCRFC3339Detail(details map[string]any, key string) (time.Time, bool) {
	text, ok := details[key].(string)
	if !ok {
		return time.Time{}, false
	}
	parsed, err := time.Parse(time.RFC3339, text)
	if err != nil || parsed.UTC().Format(time.RFC3339) != text {
		return time.Time{}, false
	}
	return parsed.UTC(), true
}

func validServiceGreetingDetails(result Result) bool {
	if result.ErrorCode == ResultErrorServiceGreetingUnverified {
		return result.Status == StatusDegraded && checkerDetailCount(result.Details) == 0
	}
	if result.Status != StatusHealthy || result.ErrorCode != "" || result.Details == nil {
		return false
	}
	scope, ok := stringDetail(result.Details, ResultDetailVerificationScope)
	if !ok || scope != VerificationScopeServerGreeting {
		return false
	}
	allowed := map[string]struct{}{ResultDetailVerificationScope: {}, ResultDetailSampleStats: {}}
	if isTLSKind(result.Kind) {
		for _, key := range []string{ResultDetailTLSVersion, ResultDetailCipherSuite, ResultDetailCertificateSubject, ResultDetailCertificateExpires} {
			allowed[key] = struct{}{}
		}
		if value, exists := result.Details[ResultDetailTLSVersion]; exists {
			text, valid := value.(string)
			if !valid || strings.TrimSpace(text) == "" {
				return false
			}
		}
		for _, key := range []string{ResultDetailCipherSuite, ResultDetailCertificateSubject} {
			if value, exists := result.Details[key]; exists {
				if _, valid := value.(string); !valid {
					return false
				}
			}
		}
		if _, exists := result.Details[ResultDetailCertificateExpires]; exists {
			if _, valid := timeDetail(result.Details, ResultDetailCertificateExpires); !valid {
				return false
			}
		}
	}
	for key := range result.Details {
		if _, ok := allowed[key]; !ok {
			return false
		}
	}
	return true
}

func stringDetail(details map[string]any, key string) (string, bool) {
	if details == nil {
		return "", false
	}
	value, ok := details[key].(string)
	return value, ok
}

func stringSliceDetail(details map[string]any, key string) ([]string, bool) {
	if details == nil {
		return nil, false
	}
	switch values := details[key].(type) {
	case []string:
		return values, true
	case []any:
		result := make([]string, 0, len(values))
		for _, value := range values {
			text, ok := value.(string)
			if !ok || strings.TrimSpace(text) == "" {
				return nil, false
			}
			result = append(result, text)
		}
		return result, true
	default:
		return nil, false
	}
}

func integerDetail(details map[string]any, key string) (int, bool) {
	if details == nil {
		return 0, false
	}
	switch value := details[key].(type) {
	case int:
		return value, true
	case int8:
		return int(value), true
	case int16:
		return int(value), true
	case int32:
		return int(value), true
	case int64:
		if value >= int64(math.MinInt) && value <= int64(math.MaxInt) {
			return int(value), true
		}
	case uint:
		if uint64(value) <= uint64(math.MaxInt) {
			return int(value), true
		}
	case uint64:
		if value <= uint64(math.MaxInt) {
			return int(value), true
		}
	case float64:
		if math.IsNaN(value) || math.IsInf(value, 0) || math.Trunc(value) != value {
			return 0, false
		}
		if strconv.IntSize == 64 {
			if value < -9223372036854775808 || value >= 9223372036854775808 {
				return 0, false
			}
		} else if value < -2147483648 || value >= 2147483648 {
			return 0, false
		}
		return int(value), true
	case json.Number:
		parsed, err := strconv.ParseInt(string(value), 10, 64)
		if err == nil && parsed >= int64(math.MinInt) && parsed <= int64(math.MaxInt) {
			return int(parsed), true
		}
	}
	return 0, false
}

func timeDetail(details map[string]any, key string) (time.Time, bool) {
	if details == nil {
		return time.Time{}, false
	}
	switch value := details[key].(type) {
	case time.Time:
		if !value.IsZero() {
			return value.UTC(), true
		}
	case string:
		parsed, err := time.Parse(time.RFC3339, value)
		if err == nil {
			return parsed.UTC(), true
		}
	}
	return time.Time{}, false
}

func normalizedTopology(value any) (Topology, bool) {
	if value == nil {
		return Topology{}, false
	}
	if topology, ok := value.(Topology); ok {
		return topology, len(topology.Nodes) > 0
	}
	if topology, ok := value.(*Topology); ok && topology != nil {
		return *topology, len(topology.Nodes) > 0
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return Topology{}, false
	}
	var topology Topology
	if err := json.Unmarshal(encoded, &topology); err != nil || len(topology.Nodes) == 0 {
		return Topology{}, false
	}
	return topology, true
}

func normalizedTraceAttempts(value any) ([]TraceAttempt, bool) {
	if typed, ok := value.([]TraceAttempt); ok {
		return validateTraceAttempts(typed)
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return nil, false
	}
	var attempts []TraceAttempt
	if err := json.Unmarshal(encoded, &attempts); err != nil {
		return nil, false
	}
	return validateTraceAttempts(attempts)
}

func topologyDegraded(value any) bool {
	switch topology := value.(type) {
	case Topology:
		for _, node := range topology.Nodes {
			if node.Status == "degraded" {
				return true
			}
		}
		for _, link := range topology.Links {
			if link.Status == "degraded" {
				return true
			}
		}
	case *Topology:
		if topology != nil {
			return topologyDegraded(*topology)
		}
	case map[string]any:
		for _, key := range []string{"nodes", "links"} {
			items, ok := topology[key].([]any)
			if !ok {
				continue
			}
			for _, item := range items {
				if object, ok := item.(map[string]any); ok && object["status"] == "degraded" {
					return true
				}
			}
		}
	}
	return false
}
