package diagnostic

import (
	"fmt"
	"strings"
	"time"
)

func normalizeResults(results []Result, coverage *Coverage, now time.Time) []normalizedResultFacts {
	facts := make([]normalizedResultFacts, 0, len(results))
	for index, result := range results {
		fact := normalizedResultFacts{index: index, kind: result.Kind, address: result.Address, status: result.Status, statusValid: validStatus(result.Status), detailsValid: true, errorCode: result.ErrorCode}
		coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].status", index))
		if !fact.statusValid {
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "status", Reason: "result status is not a supported value"})
		}
		if result.ErrorCode != "" {
			coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].error_code", index))
		} else if result.Status != StatusHealthy {
			coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].error_code", index))
		}
		if !supportedKind(result.Kind) {
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageUnsupportedDetails, ResultIndex: index, Kind: result.Kind, Signal: "kind", Reason: "result kind is unsupported by this analysis version"})
		}
		tlsFailure := result.Status == StatusUnreachable && isTLSKind(result.Kind) && isTLSFailureErrorCode(result.ErrorCode)
		greetingFailure := isServiceGreetingKind(result.Kind) && result.ErrorCode == ResultErrorServiceGreetingUnverified
		tracerouteUnavailable := result.Kind == KindTraceroute && result.Status == StatusUnreachable && result.ErrorCode == "traceroute_unavailable"
		if result.Details == nil && !(tlsFailure && tlsFailurePermitsNoDetails(result.ErrorCode)) && !greetingFailure && !tracerouteUnavailable {
			coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details", index))
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMissingDetails, ResultIndex: index, Kind: result.Kind, Signal: "details", Reason: "checker details were not observed"})
		}
		if tlsFailure {
			if valid, missing := validTLSFailureDetails(result.ErrorCode, result.Details, now); !valid {
				fact.detailsValid = false
				if missing {
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.tls_validity", index))
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "tls_failure_details", Reason: "TLS failure details did not match the closed error-code contract"})
			}
		}
		if isServiceGreetingKind(result.Kind) && (result.Status == StatusHealthy || greetingFailure) {
			if !validServiceGreetingDetails(result) {
				fact.detailsValid = false
				if result.Status == StatusHealthy {
					if _, exists := result.Details[ResultDetailVerificationScope]; !exists {
						coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.verification_scope", index))
					}
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "service_verification_details", Reason: "service greeting status, error code, scope, or details did not match the closed result contract"})
			} else if result.Status == StatusHealthy {
				coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.verification_scope", index))
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageUnsupportedDetails, ResultIndex: index, Kind: result.Kind, Signal: "service_verification_scope", Reason: "only the expected server-first greeting was observed; command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested"})
			}
		}
		if result.Status == StatusHealthy && result.Kind == KindDNS {
			addresses, addressesOK := stringSliceDetail(result.Details, "addresses")
			count, countOK := integerDetail(result.Details, "answer_count")
			_, addressesExist := result.Details["addresses"]
			_, countExists := result.Details["answer_count"]
			if !addressesOK || !countOK || count < 1 || len(addresses) != count {
				fact.detailsValid = false
				if !addressesExist || !countExists {
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.dns_answers", index))
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "dns_answers", Reason: "DNS answers were missing, empty, malformed, or inconsistent"})
			} else {
				coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.dns_answers", index))
			}
		}
		if result.Status == StatusHealthy && isConnectionDetailKind(result.Kind) {
			remote, remoteOK := stringDetail(result.Details, "remote_address")
			_, remoteExists := result.Details["remote_address"]
			if !remoteOK || strings.TrimSpace(remote) == "" {
				fact.detailsValid = false
				if !remoteExists {
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.endpoint", index))
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "endpoint", Reason: "connected endpoint details were missing or malformed"})
			} else {
				coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.endpoint", index))
			}
		}
		if result.Kind == KindHTTP || result.Kind == KindHTTPS {
			status, statusOK := integerDetail(result.Details, "status_code")
			expected, expectedOK := integerDetail(result.Details, "expected_status")
			_, statusExists := result.Details["status_code"]
			_, expectedExists := result.Details["expected_status"]
			if statusOK && expectedOK && status >= 100 && status <= 599 && expected >= 100 && expected <= 599 {
				fact.httpStatus, fact.httpExpected, fact.hasHTTPStatus = status, expected, true
				coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.http_status", index))
			} else if result.ErrorCode == "unexpected_status" {
				if !statusExists || !expectedExists {
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.http_status", index))
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "http_status", Reason: "HTTP status details were missing or malformed"})
			}
			if result.Status == StatusHealthy && !fact.hasHTTPStatus {
				fact.detailsValid = false
				if !statusExists || !expectedExists {
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.http_status", index))
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "http_status", Reason: "healthy HTTP result lacked valid observed and expected status details"})
			}
		}
		if isTLSKind(result.Kind) && result.Details != nil {
			if result.Status == StatusHealthy {
				if version, ok := stringDetail(result.Details, ResultDetailTLSVersion); !ok || strings.TrimSpace(version) == "" {
					fact.detailsValid = false
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.tls", index))
					coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMissingDetails, ResultIndex: index, Kind: result.Kind, Signal: "tls", Reason: "healthy TLS result lacked handshake facts"})
				}
				if _, exists := result.Details[ResultDetailCertificateExpires]; !exists {
					fact.detailsValid = false
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.tls_certificate", index))
					coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMissingDetails, ResultIndex: index, Kind: result.Kind, Signal: "tls_certificate", Reason: "healthy TLS result lacked certificate expiry facts"})
				}
			}
			if expires, ok := timeDetail(result.Details, ResultDetailCertificateExpires); ok {
				fact.certificateExpires, fact.hasCertificate = expires, true
				coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.tls_certificate", index))
			} else if _, exists := result.Details[ResultDetailCertificateExpires]; exists {
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: ResultDetailCertificateExpires, Reason: "certificate expiry detail was malformed"})
			}
		}
		if result.Kind == KindTraceroute && !tracerouteUnavailable {
			legacyGeoIPFailures, legacyGeoIPFailuresOK := integerDetail(result.Details, "geoip_provider_failures")
			if legacyGeoIPFailuresOK && legacyGeoIPFailures > 0 {
				coverage.ProviderFailures = append(coverage.ProviderFailures, CoverageIssue{Code: CoverageMissingDetails, ResultIndex: index, Kind: result.Kind, Signal: "geoip", Reason: fmt.Sprintf("%d GeoIP enrichment lookups failed", legacyGeoIPFailures)})
			}
			if enrichmentValue, exists := result.Details["geoip_enrichment"]; exists {
				enrichment, ok := normalizedEnrichmentCoverage(enrichmentValue, legacyGeoIPFailures, legacyGeoIPFailuresOK)
				if ok && index < MaxTargets && mergeEnrichmentCoverage(coverage, enrichment) {
					coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.geoip_enrichment", index))
					if enrichment.Source == EnrichmentSourceDisabled {
						// A configuration skip limits what could be observed. It is
						// not a provider failure and must not be counted as one.
						coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageConfigurationDisabled, ResultIndex: index, Kind: result.Kind, Signal: "geoip_enrichment", Reason: "geolocation lookup was disabled by configuration, so no geolocation evidence was available"})
					}
				} else {
					coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "geoip_enrichment", Reason: "GeoIP enrichment coverage was malformed, contradictory, or exceeded its bound"})
				}
			}
			if c, valid, missing := decodeTraceCounters(result); valid {
				total, reached, failed := c.total, c.reached, c.total-c.reached
				unreached, executionFailed, timedOut, cancelled := c.unreached, c.executionFailed, c.timedOut, c.cancelled
				fact.traceTotal, fact.traceReached, fact.traceFailed, fact.hasTraceCounters = total, reached, failed, true
				fact.traceUnreached, fact.traceExecutionFail, fact.traceTimedOut, fact.traceCancelled = unreached, executionFailed, timedOut, cancelled
				topologyValue, topologyExists := result.Details["topology"]
				topology, topologyOK := normalizedTopology(topologyValue)
				attemptsObserved := false
				if attemptsValue, exists := result.Details["attempts"]; exists {
					attemptsObserved = true
					attempts, ok := normalizedTraceAttempts(attemptsValue)
					eligible, eligibleOK := eligibleCompletedTraceAttempts(attempts, reached, unreached)
					if ok && traceAttemptsMatchCounters(attempts, total, reached, unreached, executionFailed, timedOut, cancelled) && eligibleOK {
						attemptsDegraded := traceAttemptsDegraded(eligible)
						if topologyOK && topologyDegraded(topology) && !attemptsDegraded {
							coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "trace_paths", Reason: "traceroute aggregate topology contradicted completed attempt path evidence"})
						}
						fact.tracePathCompleted = len(eligible)
						fact.tracePathReached = reached
						fact.tracePathDegraded = attemptsDegraded
						fact.tracePathUnstable = tracePathsUnstable(eligible)
						coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.trace_paths", index))
					} else {
						fact.hasTraceCounters = false
						fact.detailsValid = false
						reason := "traceroute attempts were malformed"
						if ok {
							reason = "traceroute attempts contradicted aggregate counters or completed path evidence"
						}
						coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "trace_paths", Reason: reason})
					}
				} else if executionFailed == 0 && topologyOK && ((topology.Reached && reached > 0) || (!topology.Reached && unreached > 0)) {
					fact.tracePathCompleted = 1
					if topology.Reached {
						fact.tracePathReached = 1
					}
					fact.tracePathDegraded = topologyDegraded(topology)
				}
				if !traceOuterErrorMatches(result.ErrorCode, result.Status, total, reached, unreached, executionFailed, timedOut, cancelled) {
					fact.hasTraceCounters = false
					fact.detailsValid = false
					coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "trace_error", Reason: "traceroute top-level error contradicted aggregate counters"})
				}
				if fact.traceExecutionFail == 0 && !topologyOK && !attemptsObserved {
					issue := CoverageIssue{ResultIndex: index, Kind: result.Kind, Signal: "trace_topology"}
					if topologyExists {
						issue.Code = CoverageMalformedDetails
						issue.Reason = "traceroute route topology was malformed"
					} else {
						issue.Code = CoverageMissingDetails
						issue.Reason = "traceroute route topology was not observed"
						coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.trace_topology", index))
					}
					coverage.Limitations = append(coverage.Limitations, issue)
				}
				// Partial reachability already explains degradation, even on a stable path.
				if result.Status == StatusDegraded && reached == total && !fact.tracePathUnstable && !fact.tracePathDegraded {
					reason := "degraded traceroute lacked a valid degraded topology or path variation"
					if attemptsObserved {
						reason = "degraded traceroute attempts did not contain an observable degradation signal"
					}
					coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "trace_topology", Reason: reason})
				}
				if fact.hasTraceCounters {
					coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.trace_attempts", index))
				}
			} else {
				fact.detailsValid = false
				if missing {
					coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.trace_attempts", index))
				}
				coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "trace_attempts", Reason: "traceroute counters were missing, malformed, or inconsistent"})
			}
		}
		observeClosedDetailBlocks(index, result, &fact, coverage)
		facts = append(facts, fact)
	}
	return facts
}

// Validate all counters before exposing any to the analyzer. A present but
// malformed value is a limitation, not a missing observation.
func decodeTraceCounters(result Result) (counters traceCounters, valid, missing bool) {
	total, totalOK := integerDetail(result.Details, "attempts_total")
	reached, reachedOK := integerDetail(result.Details, "attempts_reached")
	failed, failedOK := integerDetail(result.Details, "attempts_failed")
	unreached, unreachedOK := integerDetail(result.Details, "attempts_unreached")
	executionFailed, executionOK := integerDetail(result.Details, "attempts_execution_failed")
	timedOut, timedOutOK := integerDetail(result.Details, "attempts_timed_out")
	cancelled, cancelledOK := integerDetail(result.Details, "attempts_cancelled")
	_, totalExists := result.Details["attempts_total"]
	_, reachedExists := result.Details["attempts_reached"]
	_, failedExists := result.Details["attempts_failed"]
	_, unreachedExists := result.Details["attempts_unreached"]
	_, executionExists := result.Details["attempts_execution_failed"]
	_, timedOutExists := result.Details["attempts_timed_out"]
	_, cancelledExists := result.Details["attempts_cancelled"]
	missing = !totalExists || !reachedExists || !failedExists || !unreachedExists || !executionExists || !timedOutExists || !cancelledExists
	valid = totalOK && reachedOK && failedOK && unreachedOK && executionOK && timedOutOK && cancelledOK &&
		total > 0 && total <= MaxTraceAttempts && reached >= 0 && reached <= total && failed >= 0 && failed <= total &&
		unreached >= 0 && unreached <= total && executionFailed >= 0 && executionFailed <= total &&
		timedOut >= 0 && timedOut <= executionFailed && cancelled >= 0 && cancelled <= executionFailed &&
		failed == unreached+executionFailed && total-reached == failed && timedOut <= executionFailed-cancelled &&
		traceCountersMatchStatus(result.Status, total, reached)
	if !valid {
		return traceCounters{}, false, missing
	}
	return traceCounters{total: total, reached: reached, unreached: unreached,
		executionFailed: executionFailed, timedOut: timedOut, cancelled: cancelled}, true, false
}

// closedBlockLegalFor reports whether this kind and outcome could have produced
// the block at all. A shape lists the union of blocks its kinds may carry, so one
// result may only hold the blocks its own kind wrote; reading a block from outside
// that scope would let a finding come from data the pinned contract declares
// impossible, and would report it as observed evidence.
func closedBlockLegalFor(kind Kind, status Status, code, key string) bool {
	for _, detail := range aggregateBlocks([]Kind{kind}, status, code) {
		if detail.Key == key {
			return true
		}
	}
	return false
}

// observeClosedDetailBlocks validates the registered closed detail blocks. A block
// is read only when this kind and outcome could have produced it and its key set
// and values match the contract, so no consumer sees a partial or out-of-scope
// aggregate. The phase block is the single exception on key sets: only the phases
// that actually happened have a duration the producer could write.
func observeClosedDetailBlocks(index int, result Result, fact *normalizedResultFacts, coverage *Coverage) {
	if result.Details == nil {
		return
	}
	// The scope check runs before the key sets, so an out-of-scope block is named
	// as itself instead of being absorbed into another signal's limitation. Each
	// signal is emitted as its own literal so the presentation registry stays
	// statically auditable.
	outOfScope := make(map[string]bool, 3)
	if fact.statusValid {
		if _, exists := result.Details[ResultDetailStageTiming]; exists && !closedBlockLegalFor(fact.kind, fact.status, fact.errorCode, ResultDetailStageTiming) {
			outOfScope[ResultDetailStageTiming] = true
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageUnsupportedDetails, ResultIndex: index, Kind: fact.kind, Signal: "stage_timing", Reason: "closed block is outside the scope this kind and outcome could produce"})
		}
		if _, exists := result.Details[ResultDetailSampleStats]; exists && !closedBlockLegalFor(fact.kind, fact.status, fact.errorCode, ResultDetailSampleStats) {
			outOfScope[ResultDetailSampleStats] = true
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageUnsupportedDetails, ResultIndex: index, Kind: fact.kind, Signal: "sample_stats", Reason: "closed block is outside the scope this kind and outcome could produce"})
		}
		if _, exists := result.Details[ResultDetailResolverComparison]; exists && !closedBlockLegalFor(fact.kind, fact.status, fact.errorCode, ResultDetailResolverComparison) {
			outOfScope[ResultDetailResolverComparison] = true
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageUnsupportedDetails, ResultIndex: index, Kind: fact.kind, Signal: "resolver_comparison", Reason: "closed block is outside the scope this kind and outcome could produce"})
		}
	}
	if _, exists := result.Details[ResultDetailStageTiming]; exists && !outOfScope[ResultDetailStageTiming] {
		block, ok := typedStageTimingBlock(result.Details)
		if ok {
			fact.stageTiming = block
			coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.stage_timing", index))
		} else {
			fact.detailsValid = false
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "stage_timing", Reason: "stage timing block did not match the closed detail contract"})
		}
	}
	if _, exists := result.Details[ResultDetailSampleStats]; exists && !outOfScope[ResultDetailSampleStats] {
		stats, ok := typedSampleStatsBlock(result.Details)
		if ok {
			fact.sampleStats = &stats
			coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.sample_stats", index))
		} else {
			fact.detailsValid = false
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "sample_stats", Reason: "sampling aggregate block did not match the closed detail contract"})
		}
	}
	if _, exists := result.Details[ResultDetailResolverComparison]; exists && !outOfScope[ResultDetailResolverComparison] {
		comparison, ok := typedRecordComparisonBlock(result.Details)
		if !ok {
			fact.detailsValid = false
			coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMalformedDetails, ResultIndex: index, Kind: result.Kind, Signal: "resolver_comparison", Reason: "record comparison block did not match the closed detail contract"})
			return
		}
		fact.comparison = &comparison
		if comparison.Comparable {
			coverage.Available = append(coverage.Available, fmt.Sprintf("results[%d].details.resolver_comparison", index))
			return
		}
		// A side that could not be resolved is a coverage gap, never a divergence claim.
		coverage.Missing = append(coverage.Missing, fmt.Sprintf("results[%d].details.resolver_comparison", index))
		coverage.Limitations = append(coverage.Limitations, CoverageIssue{Code: CoverageMissingDetails, ResultIndex: index, Kind: result.Kind, Signal: "resolver_comparison", Reason: fmt.Sprintf("record comparison was not completed on the %s side", comparison.GapSide)})
	}
}
