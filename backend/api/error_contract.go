package api

import (
	"encoding/json"
	"math"
	"strconv"
	"time"
)

type apiErrorKey string

const (
	apiErrorBodyDecodeCapacity apiErrorKey = "body_decode_capacity_unavailable"
	apiErrorCompactTooLarge    apiErrorKey = "compact_response_too_large"
	apiErrorFullTooLarge       apiErrorKey = "full_response_too_large"
	apiErrorInternal           apiErrorKey = "internal_error"
	apiErrorInvalidJSON        apiErrorKey = "invalid_json"
	apiErrorInvalidRequest     apiErrorKey = "invalid_request"
	apiErrorMethodNotAllowed   apiErrorKey = "method_not_allowed"
	apiErrorNetworkPolicy      apiErrorKey = "network_policy_blocked"
	apiErrorRateLimited        apiErrorKey = "rate_limited"
	apiErrorRequestTooLarge    apiErrorKey = "request_too_large"
	apiErrorRouteNotFound      apiErrorKey = "route_not_found"
	apiErrorSerialization      apiErrorKey = "response_serialization_failed"
	apiErrorServerBusy         apiErrorKey = "server_busy"
	apiErrorServerDraining     apiErrorKey = "server_draining"
	apiErrorUnauthorized       apiErrorKey = "unauthorized"
	apiErrorWriteCapacity      apiErrorKey = "write_capacity_unavailable"
)

type apiErrorDefinition struct {
	Status     int
	Code       string
	Retryable  bool
	RetryAfter bool
	Message    string
	Outcome    TelemetryOutcome
}

var apiErrorRegistry = map[apiErrorKey]apiErrorDefinition{
	apiErrorBodyDecodeCapacity: {503, "body_decode_capacity_unavailable", true, true, "request body decode capacity is temporarily unavailable", TelemetryOutcomeBodyCapacity},
	apiErrorCompactTooLarge:    {500, "compact_response_too_large", true, false, "compact report response exceeds the size limit", TelemetryOutcomeCompactSize},
	apiErrorFullTooLarge:       {500, "full_response_too_large", true, false, "full report response exceeds the size limit", TelemetryOutcomeFullSize},
	apiErrorInternal:           {500, "internal_error", true, false, "report could not be generated", TelemetryOutcomePanicSafeFailure},
	apiErrorInvalidJSON:        {400, "invalid_json", false, false, "request body must be a valid JSON report request", TelemetryOutcomeInvalidJSON},
	apiErrorInvalidRequest:     {422, "invalid_request", false, false, "request is invalid", TelemetryOutcomeInvalidRequest},
	apiErrorMethodNotAllowed:   {405, "unmatched", false, false, "route not found", TelemetryOutcomeUnmatched},
	apiErrorNetworkPolicy:      {422, "network_policy_blocked", false, false, "target is not allowed in public mode", TelemetryOutcomePolicy},
	apiErrorRateLimited:        {429, "rate_limited", true, true, "per-client request limit exceeded", TelemetryOutcomeRateLimited},
	apiErrorRequestTooLarge:    {413, "request_too_large", false, false, "request body exceeds the size limit", TelemetryOutcomeRequestTooLarge},
	apiErrorRouteNotFound:      {404, "unmatched", false, false, "route not found", TelemetryOutcomeUnmatched},
	apiErrorSerialization:      {500, "response_serialization_failed", true, false, "report response could not be serialized", TelemetryOutcomeSerialization},
	apiErrorServerBusy:         {503, "server_busy", true, true, "report capacity is temporarily unavailable", TelemetryOutcomeServerCapacity},
	apiErrorServerDraining:     {503, "server_draining", true, true, "server is draining and temporarily unavailable", TelemetryOutcomeServerDraining},
	apiErrorUnauthorized:       {401, "unauthorized", false, false, "valid API credentials are required", TelemetryOutcomeUnauthorized},
	apiErrorWriteCapacity:      {503, "write_capacity_unavailable", true, false, "report response write capacity is temporarily unavailable", TelemetryOutcomeWriteCapacity},
}

type apiErrorMetadata struct {
	RetryAfter time.Duration
	Allow      apiAllowMethods
}

type apiAllowMethods uint8

const (
	apiAllowOptions apiAllowMethods = iota + 1
	apiAllowGet
	apiAllowPost
)

type apiErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type apiErrorResponse struct {
	Error apiErrorBody `json:"error"`
}

func apiErrorDefinitionFor(key apiErrorKey) apiErrorDefinition {
	definition, ok := apiErrorRegistry[key]
	if !ok {
		panic("unknown API error registry key")
	}
	return definition
}

func marshalAPIError(key apiErrorKey) []byte {
	definition := apiErrorDefinitionFor(key)
	payload, err := json.Marshal(apiErrorResponse{Error: apiErrorBody{Code: definition.Code, Message: definition.Message}})
	if err != nil {
		panic("fixed API error response did not marshal")
	}
	return append(payload, '\n')
}

type responseHeader interface {
	Set(string, string)
	Del(string)
}

func applyAPIErrorHeaders(header responseHeader, definition apiErrorDefinition, metadata apiErrorMetadata) {
	header.Del("Retry-After")
	header.Del("Allow")
	if definition.RetryAfter {
		header.Set("Retry-After", canonicalRetryAfter(metadata.RetryAfter))
	}
	if definition.Status == 405 {
		switch metadata.Allow {
		case apiAllowGet:
			header.Set("Allow", "GET, OPTIONS")
		case apiAllowPost:
			header.Set("Allow", "POST, OPTIONS")
		default:
			header.Set("Allow", "OPTIONS")
		}
	}
}

func canonicalRetryAfter(duration time.Duration) string {
	seconds := int64(math.Ceil(duration.Seconds()))
	if seconds < 1 {
		seconds = 1
	} else if seconds > 3600 {
		seconds = 3600
	}
	return strconv.FormatInt(seconds, 10)
}
