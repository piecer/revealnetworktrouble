# CI / 릴리스 후보 검증

## 실행 계층

워크플로는 `.github/workflows/ci.yml`과 `release.yml`이다. 모든 외부 Actions는 커밋 SHA로 고정하며 토큰 권한은 `contents: read`, checkout credential 보존은 비활성화한다. PR에서 secret이나 쓰기 권한을 쓰는 `pull_request_target`은 사용하지 않는다.

아래는 현재 workflow 소스의 필수 작업 계약이며, 새 SHA의 hosted 실행 완료나 branch protection 활성화를 뜻하지 않는다.

| 이벤트 | Quick | Full | Security | Minimum Go | Android PR | Browser | 필수 완료 판정 |
|---|---|---|---|---|---|---|---|
| 모든 PR | 실행 | 의도적으로 skip | 실행 | 실행 | 실행 | 실행 | Quick·Security·Minimum Go·Android PR·Browser 성공; Full만 의도된 skip 허용 |
| main push | 실행 | 실행 | 실행 | 실행 | 의도적으로 skip | 실행 | Quick·Full·Security·Minimum Go·Browser 성공; Android PR만 의도된 skip 허용 |
| merge_group | 실행 | 실행 | 실행 | 실행 | 의도적으로 skip | 실행 | main push와 동일 |
| 주간 schedule / 수동 CI 실행 | 실행 | 실행 | 실행 | 실행 | 의도적으로 skip | 실행 | main push와 동일 |

`Minimum Go declared by go.mod`는 `go.mod`에서 버전을 읽어 build·vet를 실행한다. Android PR은 `make android-check`, non-PR Full은 기존 `make ci`의 Android 경로를 사용한다. Browser는 모든 CI 이벤트에서 별도 `make ci-browser`를 실행한다. Full/Android PR은 상호 보완하며 Browser를 대신하지 않는다. `v*` tag와 수동 release 후보는 별도 `release.yml`의 보안·clean archive·production release verifier 계약을 따르며 위 Browser job을 실행한 것으로 간주하지 않는다.

`CI required` 작업은 `if: always()`로 선행 작업 실패 후에도 결과를 검사한다. `scripts/ci-status.py`는 누락·실패·취소·예기치 않은 skip을 실패로 반환한다. 비활성 Full/Android PR도 결과가 필요하며 success 또는 해당 모드에서 허용한 skipped만 수용한다. 위 표의 skip은 실제 workflow의 실행 조건이다. 워크플로 자체에는 paths 필터를 두지 않아 문서 PR에서도 필수 상태가 누락되지 않는다. gate 스크립트는 실제 종료 코드를 보존하고, Bash의 pipefail로 `tee`가 검사 실패를 숨기지 않게 한다.

Android PR과 Full은 Gradle 모듈과 Robolectric 런타임을 OS·아키텍처와 Android 빌드·Gradle 설정 파일의 해시로 캐시한다. 캐시가 있어도 wrapper 검증, 테스트, lint와 APK 빌드를 생략하지 않는다. 릴리스 후보 검증은 이 캐시를 사용하지 않는다.

`scripts/ci-android-runtime.sh`는 `org.robolectric:nativeruntime-dist-compat:1.0.20`의 POM과 JAR을 준비한다. 캐시에 없으면 Maven Central에서 받고 HTTP 429일 때만 Google의 Maven Central 미러를 한 번 사용한다. 캐시 파일도 매번 SHA-256을 검증하며, 두 파일이 모두 일치해야 해당 버전 전용 임시 저장소를 `CHECKNETWORK_ROBOLECTRIC_REPO`로 전달한다. 다른 의존성의 저장소는 바꾸지 않는다. 최종 다운로드 또는 검증 실패는 CI 실패다.

## 로컬 실행

Git, Docker CLI/Compose, Python 3, Go 및 Node가 필요하다. `make ci`의 Compose 통합 교차 검증은 daemon 변경 없이 Docker Compose CLI를 사용한다. 기본 `make test`의 Compose 구성 계약은 순수 Go로 검사하므로 Docker CLI가 없어도 강제된다. Full/Android PR에는 Linux 호스트 C11 컴파일러·링커/개발 헤더, JDK 17, Android platform 37.0/build-tools 36.0.0, NDK 27.2.12479018 및 CMake 3.22.1이 추가로 필요하다. host JNI 검증을 포함한 [전체 Android 필수 환경](../android/README.md)을 따른다.

```sh
set -e
# GitHub와 같은 수정 Go 툴체인만 해당 명령에 적용한다. 시스템 Go를 변경하지 않는다.
export GOTOOLCHAIN=go1.27.5
command -v shellcheck >/dev/null
# 설치된 system JDK 17과 SDK는 Make의 자동 탐색을 사용한다.
# 별도 설치를 선택할 때만 유효한 JAVA_HOME/ANDROID_HOME을 명시한다.
make android-env
# 검사 로그와 scanner binary는 저장소 밖에 둔다.
CI_EVIDENCE_DIR="$(mktemp -d "${TMPDIR:?}/checknetwork-ci.XXXXXX")"
export CI_EVIDENCE_DIR
export CI_TOOLS_DIR="${TMPDIR}/checknetwork-ci-tools"
make ci-quick ci-workflows
make ci
make ci-security
```

- `ci-quick`: 기존 `frontend-deps`, `test`, `web-test-syntax`, `vet`, `build` 재사용. GitHub의 PR에서는 Full을 건너뛰므로 Quick 작업이 별도 단계로 `make test-integration`을 실행하고 `compose-config.log`를 보관한다. 다른 이벤트에서는 Full의 `make ci`가 같은 검사를 실행한다.
- `ci-policy`: stdlib Python unittest로 필수 작업 상태 조합, browser entrypoint·toolchain·receipt·process ownership, 보안 게이트 실패 주입, release 입력, 워크플로 계약, 검토된 npm 보안 수정의 최소 버전 및 release base 준비를 검증한다. API와 Web 아카이브 검증기 테스트를 모두 실행하고, Docker 대역으로 목록 조회 실패와 정상적인 빈 목록을 구분하는지 확인한다. `make test`와 `make ci`에도 포함되지만 실제 Chromium 실행이나 Buildx 빌드를 대신하지 않는다.
- `ci-workflows`: actionlint 1.7.12로 GitHub 표현식·스키마·실행 스크립트를 검사한다. CI와 같은 셸 분석을 하려면 ShellCheck가 PATH에 있어야 한다. 없으면 actionlint가 해당 분석을 생략하므로 위 예제는 먼저 존재 여부를 확인한다.
- `ci-security`: 도구를 고정 버전으로 준비한 뒤 `security-test`, `go-vuln`, `npm-audit`, `secret-scan`을 모두 실행한다. 하나가 실패해도 나머지 결과를 수집하지만 최종 성공으로 처리하지 않는다.

### Canonical Chromium 준비와 실행

Linux·Python 3와 준비된 Go/Node가 필요하다. Playwright는 `frontend/package.json`/lock의 검증용 dev dependency `1.66.1`이며 Chromium/headless-shell revision `1260` (`161.0.8219.4`)을 사용한다. 아래 설치 단계는 네트워크와 필요 시 OS dependency 설치 권한을 사용한다. 검증 단계와 분리하며 제품 runtime 의존성이나 자동 fallback으로 만들지 않는다.

```sh
set -e
# 저장소 루트; 설치 단계 (네트워크 허용, 별도 승인된 환경)
unset PLAYWRIGHT_PATH IP_CONTEXT_CHROMIUM NODE_OPTIONS NODE_PATH PWDEBUG
# PW_TEST_* 변수가 있다면 그것도 제거한 환경을 사용한다.
CI_EVIDENCE_DIR="${CI_EVIDENCE_DIR:-$(mktemp -d "${TMPDIR:?}/checknetwork-browser.XXXXXX")}"
export CI_EVIDENCE_DIR
make frontend-deps
PLAYWRIGHT_BROWSERS_PATH="$(mktemp -d "${TMPDIR:?}/checknetwork-playwright.XXXXXX")"
export PLAYWRIGHT_BROWSERS_PATH
node frontend/node_modules/playwright/cli.js install --with-deps chromium
go mod download

# 같은 shell; 검증 단계에는 설치하지 않으며 준비된 package/cache를 사용한다.
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off \
  make ci-browser BROWSER_OUTPUT_DIR="$CI_EVIDENCE_DIR"
```

`make ci-browser`는 현재 바이너리를 빌드하고 `scripts/ci-browser.sh all`을 호출한다. local `frontend/node_modules`의 exact locked package를 요구하며 symlink package 경로·caller-selected Playwright/browser override를 거부한다. 위 Go 설정은 toolchain/module 자동 다운로드를 막는 것이지 OS 네트워크 격리 보장은 아니다. canonical launcher는 npm/Chromium 설치를 수행하지 않는다. 실제 실행 목록·fixture 대 real-handler provenance·receipt/정리 계약과 별도 선택 gate는 [테스트 기준](TESTING.md)에 있다. `make test`/`make ci`만으로 이 Chromium 경로가 실행되지는 않는다.

## 버전과 보안 검사 범위

Android canonical 실행기는 Linux procfs/subreaper와 `waitid`의 unreaped-child 관측으로 자신이 시작한 빌드·검증 프로세스의 종료를 확인합니다. TERM/HUP/INT를 받으면 소유한 프로세스들을 정리하고 XML/receipt를 보관하기 전까지 checkout/호환 잠금을 유지합니다. 종료 확인을 잃거나 커널이 종료를 완료하지 못하면 잠금을 유지하는 실패 상태이며 운영자 확인이 필요합니다. SIGKILL·실행기 crash·호스트 손실은 이 보장 범위 밖입니다. 잠금 파일 삭제나 이름 기반의 전체 Gradle 종료로 우회하지 않습니다.

공유 composite action `.github/actions/toolchain/action.yml`이 Go 1.27.5, Node 22.23.1, Temurin JDK 17.0.21+9, Android CLI tools 12266719/platform 37.0/build-tools 36.0.0/NDK 27.2.12479018/CMake 3.22.1을 고정한다. SDK license 자동 수락은 CI용 설정이다. 호스트 기본 JDK/Go를 바꿀 필요가 없다. Ubuntu runner는 `ubuntu-24.04`이며 runner image 전체가 재현 가능한 digest로 고정된 환경은 아니다.

Android 작업은 Adoptium 버전 조회 API를 호출하지 않는다. 공식 `adoptium/temurin17-binaries` GitHub 릴리스의 Linux x64 JDK를 임시 디렉터리에 받아 SHA-256 검증을 통과한 파일만 `setup-java`의 `jdkfile`로 전달한다. 다운로드나 검증 실패 시 다른 JDK로 대체하지 않는다. 버전 변경 시 배포 URL, 파일 크기 제한, 체크섬, `java-version`과 `scripts/test_ci_definition.py`의 독립 검증값을 함께 갱신한다.

Security 도구:

- govulncheck 1.9.0: 현재 빌드 툴체인의 Go 코드 호출 경로 검사. 취약점 DB 접속/분석 오류도 실패다.
- npm audit: dev dependency를 포함하고 high 이상이면 차단한다. API 오류도 실패이며 `--omit=dev`로 테스트 의존성 취약점을 감추지 않는다.
- Gitleaks 8.30.1: `fetch-depth: 0`으로 받은 전체 Git 이력(`--all`)을 검사하고 출력은 100% redact한다. 로컬 미커밋 파일은 Git 이력 검사 범위가 아니므로 GitHub에 반영한 SHA에서 재검증이 필요하다. 임의의 `.env`나 credential 파일을 읽는 디렉토리 전체 스캔으로 바꾸지 않는다.
- `security-test`: 기존 Public 인증, quota, SSRF·redirect·DNS 재해석과 이번 노출 가드 회귀를 재사용한다.

Go source gate의 통과는 Dockerfile의 별도 builder 또는 컨테이너 OS 취약점 해소를 증명하지 않는다. Dockerfile builder와 offline archive validator는 CI와 같은 Go 1.27.5를 요구한다. builder는 공식 `golang:1.27.5`의 index digest `sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a`에 고정한다. `linux/amd64`는 `golang:1.27.5-trixie` 변형이며, binary build-info·synthetic fixtures·lifecycle fake도 같은 버전을 검사한다. `ci-policy`는 이 계약의 퇴행을 거부한다. release에서 추출한 최종 `bin/checknetwork-api`에도 `make release-vuln`을 실행하고 통과 전에 후보를 업로드하지 않는다. Android/Gradle 또는 OS 전체 취약점 스캔은 이 Go/npm 검사 범위와 구분한다.

2026-11-11 source/추출 binary 재검사에서 Go 1.26.10의 GO-2026-6859가 검출됐다. 공식 수정 버전인 1.26.11로 위 계약을 갱신하고 1.26.10 binary를 명시적으로 거부한다. 과거의 0건 검사나 재현 빌드 통과만으로 이 취약점이 있는 후보를 승인하지 않는다.

2026-12-12 CI에서는 Go 1.26.11의 GO-2026-7049·GO-2026-7051·GO-2026-7052가 검출됐다. 당시 Go 1.26.12로 수정했다. 현재 compiler/builder/archive 계약은 Go 1.27.5를 요구하며, 이전 1.26.12와 취약한 1.26.11·1.26.10 binary를 거부한다. 이 compiler 회귀 suite는 `make ci-policy`에서 실제 실행한다. `go.mod`의 Go 1.22는 언어·빌드 호환성 하한이며, Minimum Go job의 build/vet 성공은 해당 구버전의 보안 승인과 다르다.

Dependabot은 Actions, Go module, frontend npm, Android Gradle, 두 Dockerfile에 대해 주간 갱신 PR을 설정했다. 자동 merge를 설정하지 않았다. Makefile의 Go 실행 도구 버전과 composite의 툴체인 patch 버전은 정기 검토에서 수동으로 확인한다.

## 릴리스 후보 (자동 발행 아님)

`Release candidate`는 기존 verifier를 다음 순서로 사용한다.

1. 입력 SHA는 정확히 40자리 소문자 hex여야 하고 checkout HEAD와 일치하며 작업 트리는 clean이어야 한다.
2. tag push이면 tag 이름이 `v` + tracked VERSION과 일치해야 한다. 예: `v0.1.0-rc.1`은 VERSION도 `0.1.0-rc.1`이어야 한다. 태그는 이 워크플로가 생성하지 않는다.
3. Security 통과 후 `make release-bases`로 verifier가 요구하는 exact-digest Alpine/nginx Linux/amd64 base를 daemon에 준비하고 reference·immutable ID·OS·architecture를 검증한다. 이 단계는 모든 verifier의 inventory 기준점보다 먼저 실행한다. 이어 `make ci-clean-archive`로 canonical archive에서 Full CI와 reproducible Docker archive verifier를 실행한다.
4. `make verify-release-real REVISION=<exact SHA>`로 umask 3개에 대해 production verifier를 실행한다.
5. `make release`가 검증한 archive의 binary를 추출한다. `make release-vuln` 통과 후에만 binary, REVISION, VERSION 및 검증한 SHA256SUMS를 후보 artifact로 업로드한다.

Buildx 0.31.1과 BuildKit 0.27.0의 image digest를 고정했다. 위 verifier는 Docker base/cache 요구를 fail-closed로 처리하므로 cold runner의 pull, archive 생성, 실제 smoke를 통과해야 성공이다. Docker archive의 재현성을 검사하지만 archive 자체는 기존 verifier의 private 임시 산출물로 정리되며 artifact로 게시하지 않는다. 다운로드한 executable의 권한은 artifact 전송 시 달라질 수 있으므로 설치 시 실행 권한을 확인한다.

`release-bases`는 borrowed base만 pull하며 파생 archive를 daemon에 load하지 않는다. 별도 BuildKit 저장소에 image가 있거나 tar export가 성공했다는 이유로 daemon cache가 준비됐다고 판단하지 않는다. 준비한 borrowed base는 verifier cleanup에서 제거할 소유 자원이 아니다. 로컬에서 이 준비 단계의 실제 실행·identity 검증은 통과했지만 전체 hosted cold-runner release 성공을 뜻하지 않는다.

고정 reference의 OCI index digest와 daemon의 image ID는 구분한다. classic image store는 선택한 Linux/amd64 config digest를, containerd image store는 index digest를 ID로 반환할 수 있다. 준비 단계와 canonical source의 verifier는 같은 `scripts/borrowed_base_identity.py`로 exact RepoDigests 문자열 배열·OS·architecture와 해당 base의 알려진 index/config ID만 검증한다. 다른 base의 ID나 임의 SHA는 허용하지 않으며 manifest ID까지 임의로 확대하지 않는다. 검증 후 실제 반환 ID를 그대로 사용하고, container/network 소유권·nonce·독립 owner·정리 및 inventory 전후 비교의 exact-ID 계약은 바꾸지 않는다.

GitHub Release 작성, container registry push, 배포, 태그 생성은 없다. 후보 성공도 실기기·브라우저·reverse proxy 검증을 대신하지 않는다.

## 로그 보존

Quick/Security/Full/Minimum Go/Android PR/Browser는 성공·실패 모두 증거 업로드를 시도한다(14일). Full과 Android PR에는 Android test XML/lint report도 포함한다. Browser는 고유 실행 디렉터리의 source manifest, command/검증 receipt, 로그와 생성된 capture를 보존하며 hidden staging 파일도 업로드한다. 설치·실행 실패로 생성되지 않은 receipt/capture를 성공으로 대체하지 않는다. release 로그와 성공 후보는 30일 보관한다. 후보 artifact 업로드는 기본 success 조건을 사용하며, 앞선 gate나 로그 업로드가 실패하면 실행되지 않는다. Secret scanner는 redacted 로그만 보존하고 credential 자체를 산출물로 남기지 않는다.

## Merge 차단 활성화 — 관리자 작업

저장소 파일만으로 GitHub branch protection을 바꿀 수는 없다. 워크플로 반영 후 실제 PR의 `CI required` check가 생성되는지 확인하고, main ruleset/branch protection의 required status checks에 이 check를 지정해야 한다. strict/up-to-date 요구와 관리자 우회 여부도 저장소 정책에 맞춰 설정한다. merge queue를 사용하면 merge_group 이벤트 결과까지 확인한다.

2026-11-07 로컬 재개 시 read-only API 조회는 `Branch not protected (HTTP 404)`를 반환했다. 이는 과거 readback이며 현재 설정의 재검증이나 merge 차단 활성화 증거가 아니다. 워크플로 push, 의도적인 실패 PR, branch protection readback은 별도 승인 후 수행해야 한다.

## 취약점 대응 기준

- 실제 key/token 탐지: PR 차단. 먼저 폐기·교체하고 영향 범위를 확인한다. 로그/보고서에 원문을 붙이지 않는다. 이력 재작성은 별도 승인 절차다.
- 호출 가능한 Go 취약점 또는 npm high/critical: 차단. 해당 툴체인 patch/잠금 의존성을 최소 갱신하고 전체 테스트·audit를 재실행한다.
- 도구 설치·DB/API·권한 오류: 미검증이지 안전한 상태가 아니므로 차단한다.
- vendor advisory와 audit feed가 다르면 공식 affected range·수정 버전을 직접 확인한다. 이번 undici GHSA-mqg3-3v4r-cm32는 audit 0건 이후 독립 리뷰로 확인했으며 8.12.4로 보완했다. `ci-policy`의 최소 버전 회귀는 feed 반영 지연 중 해당 수정의 퇴행도 차단한다.
- 오탐 예외: advisory/정확한 위치, 도달 불가 근거, 검토자와 만료 조건을 기록한 좁은 변경만 검토한다. 이번 추가에서는 예외나 경고 수준 하향을 사용하지 않았다.
- advisory DB는 변하므로 과거 0건 결과를 릴리스의 현재 검증으로 대체하지 않는다.
