package main

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"strings"
	"syscall"
)

// Only the verifier for one high-entropy automation token is configured.
// Load before opening either socket. A restart is required for rotation.
func (s *service) loadBearer(path string) error {
	invalid := errors.New("expected private 0600 file with one SHA-256 hex digest")
	file, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return invalid
	}
	defer file.Close()
	st, err := file.Stat()
	if err != nil || !privateInfo(st, false) {
		return invalid
	}
	const size = 2 * sha256.Size
	data, err := io.ReadAll(io.LimitReader(file, int64(size+2)))
	data = bytes.TrimSuffix(data, []byte{'\n'})
	if err != nil || len(data) != size {
		return invalid
	}
	var digest [sha256.Size]byte
	if _, err := hex.Decode(digest[:], data); err != nil {
		return invalid
	}
	s.bearerDigest = &digest
	return nil
}

// A machine request can never borrow a browser login, or vice versa.
func machineRequest(r *http.Request) bool {
	if !strings.HasPrefix(r.URL.Path, "/api/v1/") || len(r.Header.Values("Authorization")) != 1 {
		return false
	}
	for _, h := range []string{"Cookie", "Origin", "Sec-Fetch-Site", "X-CSRF-Token", "Content-Encoding"} {
		if len(r.Header.Values(h)) != 0 {
			return false
		}
	}
	if r.Method == http.MethodGet {
		return r.ContentLength == 0
	}
	// Android's report and IP context transports explicitly declare UTF-8.
	return r.Method == http.MethodPost && (one(r, "Content-Type", "application/json") ||
		one(r, "Content-Type", "application/json; charset=utf-8"))
}

func (s *service) validBearer(header string) bool {
	scheme, token, ok := strings.Cut(header, " ")
	if s.bearerDigest == nil || !ok || !strings.EqualFold(scheme, "Bearer") || len(token) != 2*sha256.Size {
		return false
	}
	for _, c := range token {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			return false
		}
	}
	digest := sha256.Sum256([]byte(token))
	return subtle.ConstantTimeCompare(digest[:], s.bearerDigest[:]) == 1
}
