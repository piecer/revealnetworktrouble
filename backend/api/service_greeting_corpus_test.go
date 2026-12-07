package api

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

type serviceGreetingInput struct {
	Name           string          `json:"name"`
	Kind           diagnostic.Kind `json:"kind"`
	GreetingBase64 string          `json:"greeting_base64"`
	ExpectedStatus string          `json:"expected_status"`
}

type serviceGreetingPeerResult struct {
	written, applicationBytes int
	handshake, write, read    error
}

func serviceGreetingTLS(kind diagnostic.Kind) bool {
	return kind == diagnostic.KindSMTPS || kind == diagnostic.KindIMAPS || kind == diagnostic.KindPOP3S
}

// The shared input bytes reach a real owned loopback socket (and real verified
// TLS for secure kinds), ServiceChecker, Runner, analysis and the HTTP serializer.
// This is host acceptance, not evidence from external services or Android devices.
func TestServiceGreetingSharedCorpusAPI(t *testing.T) {
	data, err := os.ReadFile("../../testdata/service-greeting-inputs.json")
	if err != nil {
		t.Fatal(err)
	}
	var corpus struct {
		Schema string                 `json:"schema"`
		Cases  []serviceGreetingInput `json:"cases"`
	}
	if err := json.Unmarshal(data, &corpus); err != nil || corpus.Schema != "service-greeting-input-v1" || len(corpus.Cases) == 0 {
		t.Fatalf("invalid shared input corpus: %v", err)
	}
	certificateServer := httptest.NewTLSServer(http.NotFoundHandler())
	defer certificateServer.Close()
	roots := x509.NewCertPool()
	roots.AddCert(certificateServer.Certificate())
	seen := make(map[string]bool)
	for _, input := range corpus.Cases {
		if input.Name == "" || seen[input.Name] || (input.ExpectedStatus != "healthy" && input.ExpectedStatus != "degraded") {
			t.Fatalf("invalid or duplicate input: %+v", input)
		}
		seen[input.Name] = true
		t.Run(input.Name, func(t *testing.T) {
			serviceGreetingAPIWitness(t, input, certificateServer.TLS.Certificates, &tls.Config{RootCAs: roots, MinVersion: tls.VersionTLS12}, false)
		})
	}
}

func TestServiceGreetingImplicitTLSVerificationAPI(t *testing.T) {
	certificateServer := httptest.NewTLSServer(http.NotFoundHandler())
	defer certificateServer.Close()
	roots := x509.NewCertPool()
	roots.AddCert(certificateServer.Certificate())
	for _, kind := range []diagnostic.Kind{diagnostic.KindSMTPS, diagnostic.KindIMAPS} {
		greeting := "220\r\n"
		if kind == diagnostic.KindIMAPS {
			greeting = "* oK ready\r\n"
		}
		for _, mode := range []string{"untrusted", "wrong_hostname"} {
			t.Run(string(kind)+"."+mode, func(t *testing.T) {
				config := &tls.Config{MinVersion: tls.VersionTLS12}
				if mode == "wrong_hostname" {
					config.RootCAs = roots
					config.ServerName = "wrong.example.test"
				}
				input := serviceGreetingInput{Name: string(kind) + "." + mode, Kind: kind, GreetingBase64: base64.StdEncoding.EncodeToString([]byte(greeting)), ExpectedStatus: "unreachable"}
				serviceGreetingAPIWitness(t, input, certificateServer.TLS.Certificates, config, true)
			})
		}
	}
}

func serviceGreetingAPIWitness(t *testing.T, input serviceGreetingInput, certificates []tls.Certificate, tlsConfig *tls.Config, verificationFailure bool) {
	t.Helper()
	payload, err := base64.StdEncoding.DecodeString(input.GreetingBase64)
	if err != nil || len(payload) > 8192 {
		t.Fatalf("invalid bounded input: %v", err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	peerDone := make(chan serviceGreetingPeerResult, 1)
	go func() {
		observation := serviceGreetingPeerResult{}
		defer func() { peerDone <- observation }()
		raw, acceptErr := listener.Accept()
		if acceptErr != nil {
			observation.handshake = acceptErr
			return
		}
		defer raw.Close()
		_ = raw.SetDeadline(time.Now().Add(3 * time.Second))
		var connection net.Conn = raw
		var halfClose func() error = raw.(*net.TCPConn).CloseWrite
		if serviceGreetingTLS(input.Kind) {
			secured := tls.Server(raw, &tls.Config{Certificates: certificates, MinVersion: tls.VersionTLS12})
			observation.handshake = secured.Handshake()
			if observation.handshake != nil {
				return
			}
			connection, halfClose = secured, secured.CloseWrite
		}
		observation.written, observation.write = connection.Write(payload)
		// Give incomplete frames an actual EOF rather than turning them into a
		// timeout. Keep the read half alive to observe application-level writes.
		_ = halfClose()
		one := make([]byte, 1)
		observation.applicationBytes, observation.read = connection.Read(one)
	}()
	supervisor, err := diagnostic.NewCheckerSupervisor(1)
	if err != nil {
		_ = listener.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = listener.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		if snapshot := supervisor.ShutdownSnapshot(ctx); snapshot.Active != 0 || snapshot.Stuck != 0 {
			t.Errorf("checker did not physically retire: %+v", snapshot)
		}
		select {
		case observed := <-peerDone:
			if observed.applicationBytes != 0 {
				t.Errorf("greeting sent application data: %+v", observed)
			}
			if verificationFailure {
				if observed.handshake == nil || observed.written != 0 {
					t.Errorf("TLS refusal was not before greeting: %+v", observed)
				}
				return
			}
			if observed.handshake != nil {
				t.Errorf("peer handshake failed: %+v", observed)
			}
			if input.ExpectedStatus == "healthy" && (observed.write != nil || observed.written != len(payload)) {
				t.Errorf("positive peer did not send complete input: %+v", observed)
			}
			if observed.write != nil && !serviceGreetingPeerClosed(observed.write) {
				t.Errorf("unexpected peer write failure: %+v", observed)
			}
			if observed.read != io.EOF && !serviceGreetingPeerClosed(observed.read) {
				t.Errorf("peer did not observe bounded client closure: %+v", observed)
			}
		case <-ctx.Done():
			t.Error("owned greeting peer did not retire")
		}
	})
	checker := diagnostic.ServiceChecker{ServiceKind: input.Kind, DefaultPort: 1, UseTLS: serviceGreetingTLS(input.Kind), TLSConfig: tlsConfig}
	handler := NewServer(diagnostic.NewRunnerWithSupervisor(supervisor, checker), slog.New(slog.NewTextHandler(io.Discard, nil)), "service-greeting-corpus", nil)
	requestBody, err := json.Marshal(map[string]any{"timeout_ms": 2000, "targets": []map[string]any{{"kind": input.Kind, "address": listener.Addr().String()}}})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/api/v1/reports", bytes.NewReader(requestBody))
	request.Header.Set("Content-Type", "application/json")
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	if recorder.Code != http.StatusOK {
		t.Fatalf("handler status=%d body=%s", recorder.Code, recorder.Body.String())
	}
	var report diagnostic.Report
	if err := json.Unmarshal(recorder.Body.Bytes(), &report); err != nil || len(report.Results) != 1 || report.Analysis == nil {
		t.Fatalf("invalid actual report: %v %+v", err, report)
	}
	result := report.Results[0]
	if string(result.Status) != input.ExpectedStatus || string(report.Status) != input.ExpectedStatus {
		t.Fatalf("status mismatch: expected=%s report=%+v", input.ExpectedStatus, report)
	}
	if input.ExpectedStatus == "healthy" {
		if result.ErrorCode != "" || result.Details[diagnostic.ResultDetailVerificationScope] != diagnostic.VerificationScopeServerGreeting {
			t.Fatalf("greeting scope drift: %+v", result)
		}
		if serviceGreetingTLS(input.Kind) && (result.Details[diagnostic.ResultDetailTLSVersion] == nil || result.Details[diagnostic.ResultDetailCertificateExpires] == nil) {
			t.Fatalf("missing real TLS observations: %+v", result)
		}
	} else if len(result.Details) != 0 || (verificationFailure && !strings.HasPrefix(result.ErrorCode, "tls_")) || (!verificationFailure && result.ErrorCode != diagnostic.ResultErrorServiceGreetingUnverified) {
		t.Fatalf("failure detail/code drift: %+v", result)
	}
	var wire map[string]any
	if err := json.Unmarshal(recorder.Body.Bytes(), &wire); err != nil {
		t.Fatal(err)
	}
	if input.ExpectedStatus != "healthy" {
		if _, present := wire["results"].([]any)[0].(map[string]any)["details"]; present {
			t.Fatal("failure details must be omitted, not empty")
		}
	}
	if bytes.Contains(recorder.Body.Bytes(), []byte("SECRET")) {
		t.Fatal("raw greeting prose escaped into report")
	}
	schema := readCommittedReportSchema(t)
	if violations := validateNode(schema["types"].(map[string]any)["report"], wire, "report", schema); len(violations) != 0 {
		t.Fatalf("actual producer violates existing report schema: %v", violations)
	}
	t.Logf("PROTO01_GO_WIRE %s %s", input.Name, base64.StdEncoding.EncodeToString(recorder.Body.Bytes()))
}

func serviceGreetingPeerClosed(err error) bool {
	return errors.Is(err, net.ErrClosed) || errors.Is(err, io.ErrClosedPipe) || errors.Is(err, syscall.EPIPE) || errors.Is(err, syscall.ECONNRESET)
}
