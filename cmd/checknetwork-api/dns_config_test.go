package main

import (
	"strings"
	"testing"

	"github.com/network-troubleshooting-company/checknetwork/backend/api"
	"github.com/network-troubleshooting-company/checknetwork/backend/diagnostic"
)

func TestDNSReferenceRuntimeWiring(t *testing.T) {
	for _, value := range []string{"", " \t", "127.0.0.1:5300"} {
		t.Run(value, func(t *testing.T) {
			config, err := loadRuntimeConfig(func(key string) string {
				if key == "CHECKNETWORK_DNS_REFERENCE" {
					return value
				}
				return ""
			})
			if err != nil {
				t.Fatal(err)
			}
			checkers := config.buildCheckers(nil, nil, nil)
			dns, ok := checkers[0].(diagnostic.DNSChecker)
			if !ok {
				t.Fatal("missing DNS checker")
			}
			if strings.TrimSpace(value) == "" {
				if config.dnsReference != nil || dns.Reference != nil {
					t.Fatal("default enabled comparison")
				}
			} else if config.dnsReference == nil || dns.Reference != config.dnsReference {
				t.Fatal("startup lost reference resolver")
			}
		})
	}
}

func TestDNSReferenceRuntimePublicValidation(t *testing.T) {
	for _, value := range []string{"localhost:53", "127.0.0.1:53", "10.0.0.1:53", "[::1]:53", "8.8.8.8:053", "8.8.8.8:65536", "8.8.8.8:53"} {
		t.Run(value, func(t *testing.T) {
			config, err := loadRuntimeConfig(func(key string) string {
				switch key {
				case "CHECKNETWORK_MODE":
					return "public"
				case "CHECKNETWORK_API_KEY":
					return "test-only"
				case "CHECKNETWORK_RATE_LIMIT_PER_MINUTE":
					return "10"
				case "CHECKNETWORK_DNS_REFERENCE":
					return value
				}
				return ""
			})
			if value != "8.8.8.8:53" {
				if err == nil || !strings.Contains(err.Error(), "CHECKNETWORK_DNS_REFERENCE") {
					t.Fatalf("invalid reference not rejected at startup: %v", err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			policy := diagnostic.NewNetworkPolicy(nil, nil)
			dns := config.buildCheckers(policy, nil, nil)[0].(diagnostic.DNSChecker)
			if config.server.Mode != api.ModePublic || dns.Policy != policy || dns.Reference == nil {
				t.Fatal("public DNS wiring lost policy/reference")
			}
		})
	}
}
