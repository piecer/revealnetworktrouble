package api

import (
	"bytes"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strings"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

const maxTLSExpiryBody = 8192

type tlsExpiryResponse = diagnostic.TLSExpiryResponse

func (s *Server) decodeTLSExpiry(response responder, request *http.Request) (diagnostic.TLSExpiryBatch, apiErrorKey) {
	var empty diagnostic.TLSExpiryBatch
	if request.ContentLength > maxTLSExpiryBody {
		return empty, apiErrorRequestTooLarge
	}
	select {
	case s.bodyDecodes <- struct{}{}:
		defer func() { <-s.bodyDecodes }()
	default:
		return empty, apiErrorBodyDecodeCapacity
	}
	response.limitRequestBody(request, maxTLSExpiryBody)
	body, err := io.ReadAll(request.Body)
	if isRequestTooLarge(err) {
		return empty, apiErrorRequestTooLarge
	}
	if err != nil || !json.Valid(body) {
		return empty, apiErrorInvalidJSON
	}
	// Exactly one case-sensitive key. Struct decoding would merge duplicates.
	decoder := json.NewDecoder(bytes.NewReader(body))
	open, _ := decoder.Token()
	key, _ := decoder.Token()
	var sites []string
	if open != json.Delim('{') || key != "sites" || decoder.Decode(&sites) != nil || decoder.More() {
		return empty, apiErrorInvalidRequest
	}
	batch, err := diagnostic.NewTLSExpiryBatch(sites)
	if err != nil {
		return empty, apiErrorInvalidRequest
	}
	return batch, ""
}

func (s *Server) createTLSExpiry(response responder, request *http.Request) {
	cancelled := func() bool {
		if request.Context().Err() == nil {
			return false
		}
		observation := observationFromRequest(request)
		observation.status, observation.outcome = 499, TelemetryOutcomeCancel
		return true
	}
	if cancelled() {
		return
	}
	// Require a JSON POST even for trusted-local (no simple form submissions).
	mediaType, params, err := mime.ParseMediaType(request.Header.Get("Content-Type"))
	charset, declared := params["charset"]
	if request.URL.RawQuery != "" || request.URL.ForceQuery || len(request.Header.Values("Content-Type")) != 1 ||
		err != nil || mediaType != "application/json" || (declared && !strings.EqualFold(charset, "utf-8")) {
		response.writeAPIError(apiErrorInvalidRequest, apiErrorMetadata{})
		return
	}
	busy := apiErrorMetadata{RetryAfter: s.busyRetryAfter}
	batch, failure := s.decodeTLSExpiry(response, request)
	if cancelled() {
		return
	}
	if failure != "" {
		response.writeAPIError(failure, busy)
		return
	}
	select {
	case s.admission <- struct{}{}:
	default:
		response.writeAPIError(apiErrorServerBusy, busy)
		return
	}
	result := func() tlsExpiryResponse {
		defer func() { <-s.admission }()
		return batch.Check(request.Context(), s.runner, s.mode == ModePublic)
	}()
	if cancelled() {
		return
	}
	select {
	case s.responseWrites <- struct{}{}:
		defer func() { <-s.responseWrites }()
	default:
		response.writeAPIError(apiErrorWriteCapacity, busy)
		return
	}
	response.writeTLSExpiry(result)
}
