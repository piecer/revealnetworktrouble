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

func decodeTLSExpiry(reader io.Reader) (diagnostic.TLSExpiryBatch, apiErrorKey) {
	var empty diagnostic.TLSExpiryBatch
	body, failure := readRequestBytes(reader)
	if failure != "" {
		return empty, failure
	}
	if !json.Valid(body) {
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
	if observeCancellation(request) {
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
	batch, failure := decodeRequestBody(s, response, request, maxTLSExpiryBody, decodeTLSExpiry)
	if observeCancellation(request) {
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
	if observeCancellation(request) {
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
