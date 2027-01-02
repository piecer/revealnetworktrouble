define _derive_java_home
normalize_absolute_path() ( \
	path_to_normalize=$$1; normalized=; rest=$${path_to_normalize#/}; \
	while [ -n "$$rest" ]; do \
		case $$rest in */*) component=$${rest%%/*}; rest=$${rest#*/} ;; *) component=$$rest; rest= ;; esac; \
		case $$component in ''|.) ;; ..) case $$normalized in */*) normalized=$${normalized%/*} ;; *) normalized= ;; esac ;; *) normalized=$${normalized:+$$normalized/}$$component ;; esac; \
	done; \
	printf '/%s\n' "$$normalized"; \
); \
javac_path=$$(command -v javac 2>/dev/null) || exit 0; \
case $$javac_path in /*) ;; *) javac_path=$$(normalize_absolute_path "$$PWD/$$javac_path") || exit 0 ;; esac; \
resolved=$$(normalize_absolute_path "$$javac_path") || exit 0; seen=; hops=0; \
while [ -L "$$resolved" ] || [ -h "$$resolved" ]; do \
	case "
$$seen
" in *"
$$resolved
"*) exit 0 ;; esac; \
	seen=$${seen}$${seen:+"
"}$$resolved; \
	[ "$$hops" -lt 40 ] || exit 0; \
	target=$$(readlink "$$resolved" 2>/dev/null) || exit 0; \
	[ -n "$$target" ] || exit 0; \
	case $$target in /*) next=$$target ;; *) parent=$${resolved%/*}; next=$$parent/$$target ;; esac; \
	resolved=$$(normalize_absolute_path "$$next") || exit 0; hops=$$((hops + 1)); \
done; \
[ -f "$$resolved" ] && [ -x "$$resolved" ] || exit 0; \
parent=$${resolved%/*}; normalize_absolute_path "$$parent/.."
endef

ifeq ($(origin JAVA_HOME),undefined)
JAVA_HOME := $(shell $(_derive_java_home))
endif
export JAVA_HOME

_android_home_origin := $(origin ANDROID_HOME)
_android_sdk_root_origin := $(origin ANDROID_SDK_ROOT)
_android_standard_sdk := $(HOME)/Android/Sdk
_android_managed_sdk := $(HOME)/.local/share/checknetwork-android/sdk
ifneq ($(_android_home_origin),undefined)
_android_sdk := $(ANDROID_HOME)
else ifneq ($(_android_sdk_root_origin),undefined)
_android_sdk := $(ANDROID_SDK_ROOT)
else
_android_sdk := $(shell for sdk in "$(_android_standard_sdk)" "$(_android_managed_sdk)"; do if [ -f "$$sdk/platforms/android-37.0/android.jar" ] && [ -x "$$sdk/build-tools/36.0.0/aapt2" ]; then printf '%s\n' "$$sdk"; break; fi; done)
endif
override ANDROID_HOME := $(_android_sdk)
override ANDROID_SDK_ROOT := $(_android_sdk)
export ANDROID_HOME ANDROID_SDK_ROOT

REVISION ?= $(shell git rev-parse HEAD 2>/dev/null)

.PHONY: test test-integration test-race vet frontend-deps web-test web-test-syntax web-test-browser web-test-cors-browser run build \
	android-wrapper-verify android-env-bootstrap-test android-env android-test android-lint \
	android-assemble android-check ci-inner ci ci-clean-archive release verify-release \
	verify-release-real verify-api-archive-real verify-web-archive-real verify-archives-real

.PHONY: web-test-deployment web-test-deployment-live web-test-embedded-browser ci-browser
export BROWSER_OUTPUT_DIR

test: android-env-bootstrap-test ci-policy
	go test ./...
	$(MAKE) web-test

test-integration:
	CHECKNETWORK_RUN_INTEGRATION_TESTS=1 go test -count=1 ./cmd/checknetwork-api -run '^TestComposeResolved|^TestRealComposeCLI'

frontend-deps:
	npm --prefix frontend ci
	@printf 'CI_OK: frontend-deps\n'

web-test:
	npm --prefix frontend test

web-test-syntax:
	npm --prefix frontend run test:syntax

web-test-browser:
	sh scripts/ci-browser.sh browser

# All entrypoints use the locked local package and the same evidence/custody gate.
web-test-embedded-browser: build
	sh scripts/ci-browser.sh embedded

web-test-cors-browser:
	sh scripts/ci-browser.sh cors

ci-browser: build
	sh scripts/ci-browser.sh all

web-test-deployment:
	CHECKNETWORK_RUN_INTEGRATION_TESTS=1 node --test frontend/deployment.test.js
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_deployment_ownership.py -v

web-test-deployment-live:
	@test -n "$(DEPLOYMENT_RECEIPTS)" || { printf '%s\n' 'Set DEPLOYMENT_RECEIPTS to a new evidence directory'; exit 1; }
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/test_deployment_live.py --receipts "$(DEPLOYMENT_RECEIPTS)"

test-race:
	go test -race ./...

vet:
	go vet ./...

run:
	go run ./cmd/checknetwork-api

build:
	go build -trimpath -o bin/checknetwork-api ./cmd/checknetwork-api

# Separate Linux module: the personal build and the v0.1 release stay independent.
.PHONY: service-build service-test service-browser
service-build:
	cd service && go build -mod=readonly -trimpath -o ../bin/checknetwork-service .

service-test:
	cd service && go mod verify && go vet ./... && go test -race -count=1 -cover ./...
	@for file in service/web/*.js service/browser.cjs; do node --check "$$file" || exit 1; done

service-browser: service-build
	python3 -B service/test_browser.py bin/checknetwork-service

release:
	CHECKNETWORK_RELEASE_OUTPUT=bin/checknetwork-api ./scripts/verify-release.sh "$$(git rev-parse HEAD)"

verify-release:
	./scripts/verify-release.sh "$$(git rev-parse HEAD)"

verify-release-real:
	./scripts/verify_release_real_test.sh "$(REVISION)"

verify-api-archive-real:
	CHECKNETWORK_RUN_REAL_BUILDX_TESTS=1 go test ./cmd/checknetwork-api -run '^TestAPIOfflineArchiveRealBuildx$$' -count=1 -v

verify-web-archive-real:
	CHECKNETWORK_RUN_REAL_BUILDX_TESTS=1 go test ./cmd/checknetwork-api -run '^TestWebOfflineArchiveRealBuildx$$' -count=1 -v

verify-archives-real: verify-api-archive-real verify-web-archive-real

android-wrapper-verify:
	./scripts/verify-android-wrapper.sh

android-env-bootstrap-test:
	./scripts/test-android-env-bootstrap.sh

android-env:
	./scripts/verify-android-env.sh

# Set GRADLE_FLAGS=--offline when using an already populated Gradle cache.
GRADLE_FLAGS ?=
.PHONY: android-native-test
android-native-test: android-wrapper-verify android-env
	python3 scripts/run-android-gradle.py $(GRADLE_FLAGS) :app:hostNativeTest

android-test: android-wrapper-verify android-env
	python3 scripts/run-android-gradle.py --test-gate $(GRADLE_FLAGS) :app:testDebugUnitTest :app:testReleaseUnitTest

android-lint: android-wrapper-verify android-env
	python3 scripts/run-android-gradle.py $(GRADLE_FLAGS) :app:lintDebug :app:lintRelease

android-assemble: android-wrapper-verify android-env
	python3 scripts/run-android-gradle.py $(GRADLE_FLAGS) :app:assembleDebug :app:assembleRelease

android-check: android-native-test android-test android-lint android-assemble

ci-inner: frontend-deps ci-policy
	./scripts/ci-inner.sh

ci: ci-inner

ci-clean-archive:
	./scripts/ci-clean-archive.sh "$$(git rev-parse HEAD)"

# Hosted CI calls these same entry points; no alternate test logic in YAML.
CI_TOOLS_DIR ?= $(abspath bin/ci-tools)
export CI_TOOLS_DIR
.PHONY: ci-quick ci-policy ci-workflows ci-security ci-security-tools security-test go-vuln npm-audit secret-scan release-vuln release-bases

ci-quick: frontend-deps
	$(MAKE) test web-test-syntax vet build

ci-policy:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s scripts -p 'test_ci_*.py' -v
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/verify_api_archive_test.py -v
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/verify_web_archive_test.py -v
	@printf 'CI_OK: ci-policy\n'

ci-workflows:
	go run github.com/rhysd/actionlint/cmd/actionlint@v1.7.12 -color

ci-security-tools:
	mkdir -p "$(CI_TOOLS_DIR)"
	GOBIN="$(CI_TOOLS_DIR)" go install golang.org/x/vuln/cmd/govulncheck@v1.9.0
	GOBIN="$(CI_TOOLS_DIR)" go install github.com/zricethezav/gitleaks/v8@v8.30.1

ci-security: frontend-deps ci-security-tools
	sh scripts/ci-security.sh

security-test:
	go test -count=1 ./backend/... ./cmd/checknetwork-api -run 'Public|NetworkPolicy|PolicyTransport|Exposure|TrustedLocal|ComposeResolvedExposure|ReleaseSmokeEnvironment'

go-vuln:
	"$(CI_TOOLS_DIR)/govulncheck" ./...

release-vuln:
	"$(CI_TOOLS_DIR)/govulncheck" -mode=binary bin/checknetwork-api

# Base cache changes happen before verify-release-real takes its inventory.
# Derived archives remain tagless and must never be loaded by this target.
release-bases:
	python3 scripts/prepare-release-bases.py

npm-audit:
	npm --prefix frontend audit --audit-level=high

secret-scan:
	"$(CI_TOOLS_DIR)/gitleaks" git --no-banner --redact=100 --log-opts=--all .
