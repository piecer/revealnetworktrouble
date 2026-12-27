package api

import (
	"errors"
	"net/http"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

const maxIPContextBody = 256

func (s *Server) createIPContext(response responder, request *http.Request) {
	if observeCancellation(request) {
		return
	}
	fail := func(key apiErrorKey) {
		if !observeCancellation(request) {
			response.writeAPIError(key, apiErrorMetadata{RetryAfter: s.busyRetryAfter})
		}
	}
	select {
	case s.contextHandlers <- struct{}{}:
		observationFromRequest(request).contextAdmitted = true
	default:
		fail(apiErrorServerBusy)
		return
	}
	body, failure := decodeRequestBody(s, response, request, maxIPContextBody, readRequestBytes)
	if failure != "" {
		fail(failure)
		return
	}
	address, parseErr := diagnostic.ParseIPContextRequest(body)
	if parseErr != nil {
		if errors.Is(parseErr, diagnostic.ErrIPContextJSON) {
			fail(apiErrorInvalidJSON)
		} else {
			fail(apiErrorInvalidRequest)
		}
		return
	}
	if request.URL.RawQuery != "" || request.URL.ForceQuery {
		fail(apiErrorInvalidRequest)
		return
	}
	if s.ipContext == nil {
		fail(apiErrorServerBusy)
		return
	}
	valueContext, lookupErr := s.ipContext.Lookup(request.Context(), address, observationFromRequest(request).started)
	if observeCancellation(request) {
		return
	}
	if lookupErr != nil {
		if errors.Is(lookupErr, diagnostic.ErrIPContextBusy) {
			fail(apiErrorServerBusy)
			return
		}
		fail(apiErrorInternal)
		return
	}
	payload, marshalErr := diagnostic.MarshalIPContext(valueContext)
	if marshalErr != nil {
		fail(apiErrorSerialization)
		return
	}
	select {
	case s.responseWrites <- struct{}{}:
	default:
		fail(apiErrorWriteCapacity)
		return
	}
	defer func() { <-s.responseWrites }()
	response.writeIPContext(ipContextJSON{payload: payload})
}
