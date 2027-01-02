# 테스트 및 회귀 기준

## 로컬 검증

별도 [팀 서비스](../service/README.md)는 중첩 Go 모듈이다. 아래 `make test`만으로는 해당 모듈이 검사되지 않는다. Linux에서 `make service-test`와 `make service-browser`를 추가 실행한다. 서비스용 테스트는 임시 인증서와 별도 계정 DB를 사용해 동일 프로세스의 무로그인 로컬 HTTP, 로그인 HTTPS, 인증서 검증을 켠 API Bearer 호출을 검사한다. 운영 인증서나 외부 배포를 검증하지 않는다.

```bash
npm --prefix frontend ci
make test                 # Go/Web + CI 정책; Docker·외부망·Android 불필요(의존성 사전 설치)
make test-integration     # pure Compose contract + 실제 Compose CLI 교차 검증; daemon·컨테이너 시작 없음
make web-test-syntax      # 모든 Web JavaScript 구문 검사
make test-race
make vet
GOFLAGS=-buildvcs=false make build
make android-wrapper-verify # 고정 Gradle wrapper/JAR/distribution checksum
make android-env-bootstrap-test # Make의 JDK/SDK 탐색·override 전달 회귀 검사
make android-env            # JDK/SDK와 고정 NDK/CMake: android/README.md의 전체 필수 환경
make android-test           # debug/release JVM tests + nonzero collection
make android-lint
make android-assemble       # debug + minified release
# Go/Web/Android 로컬 gate: make ci; 별도 필수 Chromium gate: make ci-browser (아래 준비 절차)
go test ./cmd/checknetwork-api -run 'Test.*(ConnectionAdmission|Ready|Release|Operations|Identity)'
go test -count=1 ./cmd/ipatlas-events # Linux: 오프라인 ARP·LEASE 반입 파일 대조 및 저장 경계
go test ./backend/api ./backend/diagnostic -run 'Test.*(Body|Deadline|HTTP|Telemetry|LatencyDelta)'
go test ./... -run 'TestDocumentationContract|Test.*(ExpectedStatus|Greeting|TLS|Trace.*Independent|APIError|PresentationContract|Compact.*Geo|Shutdown)'
git diff --check
```

Android gate에는 [전체 Android 필수 환경](../android/README.md)이 필요하다. 실제 host JNI/CTest도 실행하므로 Linux C11 컴파일러·링커/개발 헤더와 Python 3, 고정 NDK/CMake를 준비한다. 실행기 회귀 fixture는 UNIX socket 경로 한도를 따르므로 `TMPDIR`을 긴 중첩 증거 경로로 바꾸지 않는다. 기존의 짧은 scratch `TMPDIR`을 유지하고 실행 증거 위치는 별도 `CI_EVIDENCE_DIR`로 지정한다.

`make`는 `JAVA_HOME`이 undefined일 때 system `PATH`의 executable `javac`를 시작점으로 portable JAVA_HOME을 자동 유도한다. Plain `readlink <path>`만 사용해 symlink를 최대 40 hops까지 순회하고 lexical `.`/`..`를 정규화한다. Absolute/relative/chained target과 공백·shell metacharacter path를 literal하게 보존하며 cycle, 40 hops 초과, dangling 또는 non-executable terminal target은 빈 derived value로 fail closed한다. `readlink -f`나 `realpath`에는 의존하지 않는다. 유도된 home은 후속 `bin/java` 검사에서 system JDK 17이어야 한다. 반면 caller가 명시한 빈/잘못된 `JAVA_HOME`도 자동 탐색으로 덮어쓰거나 fallback하지 않고 그대로 strict 검사에서 실패한다. SDK precedence는 명시 `ANDROID_HOME` > 명시 `ANDROID_SDK_ROOT` > valid `~/Android/Sdk` > valid `~/.local/share/checknetwork-android/sdk`다. 첫 explicit override가 빈/잘못된 값이거나 두 explicit 값이 충돌해도 `ANDROID_HOME`을 우선해 두 SDK 변수에 exact value를 export하며 다음 후보로 fallback하지 않고 platform 37.0/build-tools 36.0.0 검사에서 fail closed한다.

`make ci-inner`는 fresh gate로 `npm ci`, uncached Go tests, 명시적 Compose config 통합 검사(`make test-integration`), Web tests/syntax, Go race/vet/build, Android wrapper/env bootstrap/env/debug+release tests/lint/assemble를 한 번씩 수행한다. `make ci`는 이를 직접 호출하며 재귀 archive를 만들지 않는다. `make ci-clean-archive`는 **commit 후 clean exact HEAD SHA에서만** 실행하는 외부 acceptance다. 현재 uncommitted tree에서 실행하면 의도적으로 실패하므로 commit 전에 실행하지 않는다. 두 clean-archive 스크립트는 work 전에 스스로 선언한 tool prerequisite set(`required_tools`)을 검사하고 부재하면 tool 이름을 지정한 actionable error로 실패한다. fixture는 선언된 tool만으로 구성한 PATH에서 실행된다 — undeclared binary 의존이 없음을 이 실행으로 증명한다(`TestCleanArchiveContractDeclaresAndChecksItsToolPrerequisites`). harness는 `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOSUMDB=off`로 toolchain download을 시도하지 않는다. `make verify-release`와 `make release`도 clean exact current HEAD 및 Docker CLI+daemon을 필수로 요구하며 Docker 부재를 skip으로 처리하지 않는다. Exact workflow gate인 `make verify-release-real REVISION=<exact-40-character-HEAD-SHA>`은 production `scripts/verify-release.sh`를 umask 077/027/000으로 실행한다. 세 status 0, exact two success lines의 11 digest field equality, private `0700` temp/`0600` stderr captures, canonical Web source modes `0644`, canonical inspect inventory equality와 release label zero를 요구한다. Fake mutation coverage는 uptime/status와 map-order noise를 무시하되 image/container replacement, config/network label, attachment/membership 변화를 검출한다. 이 gate는 manifest-derived clean temporary candidate에서만 나중에 실행한다. `make verify-api-archive-real`, `make verify-web-archive-real`, `make verify-archives-real`은 opt-in actual Buildx **component** regressions이며 exact production release workflow gate를 대신하지 않는다.

**과거 Stage 8/9 작업 기록 — 현재 실행 상태가 아님.** 다음 pending 문장은 당시 source/manifest에 대한 미완료 기록으로 보존한다. 현재 단계별 커밋과 남은 수용 범위는 [승인된 실행 기록](PLAN.md#9-승인된-실행-기록)을 따른다. 원래 감사 SHA `1e4376281caadd5cddba9a07274d0776fb5c10ff`의 hosted Quick/Full/Security/Minimum Go/CI required 성공은 그 SHA에만 귀속되며 새 후보의 hosted 수용은 아니다.

> Historical record: Compose SemVer regression fix 뒤의 source inventory reading은 live 문서에 고정하지 않고 archived record([implementation history](archive/IMPLEMENTATION-HISTORY.md))가 과거 values를 보존한다. current cardinality는 gate 실행으로 관측한다. Producer contract cardinality는 contract test가 단언하는 fixture 값만 live 문서에 남긴다. 최신 parent focused gates와 Task 1~15 task-level reviews는 blocker 0 / major 0이지만 documentation edit 뒤 `env -u JAVA_HOME -u ANDROID_HOME -u ANDROID_SDK_ROOT make ci`는 아직 pending이다. Prior current-byte CI/count evidence는 final evidence가 아니다. Repository root의 ignored `checknetwork-api` binary는 candidate manifest/검증에서 제외되어 있으나 비파괴 요청 때문에 제거하지 않고 retained 상태다. New manifest/temp release/five-way review/commit/exact-SHA closure도 pending이며 이전 임시 manifest version/record count/hash는 current evidence가 아니다.

> **과거 route-visual/Geo 통합 기록:** Route-visual slice와 Geo/shared-prefix source inventory의 과거 reading은 live 문서에 고정하지 않고 archived record([implementation history](archive/IMPLEMENTATION-HISTORY.md))에만 있다. production Web closure는 self-contained `geo-map.js`와 `common-prefix.js`를 포함한다. ASN context는 presentation-only inference이며 private-IP ownership나 Geo enrichment가 아니다. See [ASN context evidence](ASN-CONTEXT.md). Independent review/release remains pending. See [Geo map evidence and reproduction](GEO-MAP.md) for the separate actual API, saved replay, no-Geo and pixel-seam browser gates.

프런트엔드는 ESM과 Node 내장 test runner를 사용하고 `jsdom`은 `package.json`과 lockfile에 고정한다. state/model/renderer/DOM tests가 schema, planning, progressive ownership과 실제 DOM event를 실행한다.

## 테스트 계층

### Compose 구성 해석 계약

`compose.yaml` 계약은 기본 Go suite에서 순수 Go resolver로 강제한다: single-port default, loopback-only host publication, opt-in `standalone-web` profile, documented environment와 shared build args, exec-form healthcheck. 기본 suite는 Docker CLI를 호출하지 않는다. 회귀 검사는 PATH에 기록용 fake docker만 놓고(다른 실행 파일 없이) 실행해 skip도 CLI 호출도 없음을 확인한다(`TestComposeContractIsEnforcedWithoutDocker`).
canonical SemVer ERE 판정도 pure Go로 한다: POSIX ERE와 semantics가 같은 construct만 허용하고 그 밖은 fail-closed로 실패한다. `grep -E`는 존재할 때만 같은 corpus로 교차 검증한다(`TestCanonicalERECrossChecksPOSIXGrepWhenPresent`) — 부재는 이 교차 검증만 skip하고 enforce된 판정 자체는 이미 pure Go로 실행된다.
resolver가 정확히 읽을 수 없는 구성(anchors, merge keys, tags, multi-document, block scalar, flow mapping, tab 들여쓰기, CRLF, compact mapping, duplicate key)은 다른 값으로 조용히 해석되지 않고 gate가 실패한다.
`make test-integration`은 실제 Compose CLI로 같은 계약을 교차 검증한다. PR에서는 Quick이, 그 외 CI 이벤트에서는 Full이 실행하며 명시적으로 요청한 검사에서 CLI가 없으면 실패한다. `--env-file /dev/null`과 격리된 설정 디렉터리를 이용해 호출자의 `.env`와 Docker 설정을 읽지 않는다. `DOCKER_HOST`는 임시 디렉터리가 길어도 소켓 경로 한도를 넘지 않도록 `/dev/null` 아래의 연결 불가능한 짧은 경로로 고정한다. 구성만 해석하며 데몬이나 컨테이너를 시작하거나 이미지를 빌드하지 않는다.

### CI 필수 Chromium gate와 선택적 단독 실행

[고정 도구 설치 절차](CI.md#canonical-chromium-준비와-실행)를 먼저 수행한다. canonical entrypoint는 설치 없이 local locked Playwright/Chromium을 사용하며 `PLAYWRIGHT_PATH` 등 caller override를 거부한다. `make ci-browser`는 현재 API 바이너리 빌드와 아래 전체 목록을 실행한다. `make web-test-browser`는 fixture/Storage/native-form 항목과 실제 CORS를, `make web-test-embedded-browser`는 빌드 후 embedded 항목만, `make web-test-cors-browser`는 CORS만 선택한다. 이 부분 실행은 전체 Browser job의 수용을 대신하지 않는다. 기본 `make test`/`make ci`는 Chromium을 실행하지 않는다.

`frontend/browser-gates.cjs`와 `scripts/verify-browser-receipts.py`의 필수 inventory는 다음과 같다. 파일은 모두 `frontend/` 아래에 있다.

| 필수 경로 | 검증 범위와 관측 출처 |
|---|---|
| `graph-first.browser.cjs` | 저장된 producer fixture의 Canvas pixels·2D/3D·semantic DOM; pixels만 지우는 negative canary |
| `route-visual.browser.cjs` → `rich-topology.browser.cjs` | route/RTT 색상과 glyph density, drag/edit/reload·저장 주석; fixture replay이며 rich-topology interaction도 필수 |
| `label-integrity.browser.cjs` | native import/Storage readback·라벨 페이지·입력 admission; 응답 interception |
| `topology-empty.browser.cjs` | 실제 Go HTTP 경로로 생성해 보존한 unavailable fixture의 선택·export·overflow replay |
| `ip-context.browser.cjs` | 소유한 HTTP 서버의 고정 report/context fixture, UI·접근성·DOM budget; live provider 아님 |
| `label-storage.browser.cjs` | 실제 Chromium Storage quota·실패 후 재시도·reload·Unicode; 진단 API 요청 없음 |
| `expected-status.browser.cjs` | native constraints와 button/Enter/편집 완료 후 `requestSubmit()`; 응답 interception |
| `report-budget.browser.cjs` | 변경하지 않은 최대 producer fixture와 최대 입력폼의 합성, 모든 finding 페이지·export·owner 수명 |
| `geo-focus.browser.cjs` | 고정 producer fixture의 native SELECT 키보드 focus·Tab 이동; 추가 provider 요청 없음 |
| `cors-retry.browser.cjs` | `TestCORSRetryAfterBrowser`의 실제 loopback Go handler와 native preflight/fetch; API interception 없음 |
| `embedded-ui.browser.cjs` | 현재 Go 바이너리의 동일 출처 UI/API와 소유한 TCP/HTTP endpoint, public 인증/CSP, TLS 목록 복원·사설 주소 차단; topology/Geo만 fixture replay |

Graph-first는 latency fill과 route-colored link의 실제 pixels를 확인한다. 화면 크기·모드별로 draw-state/semantic DOM/recorded commands를 그대로 둔 채 pixels만 지우는 negative canary가 같은 oracle에서 실패해야 한다. `expected-status`의 미완료 dirty 편집에 focus한 채 임의 `requestSubmit()`을 호출하는 기존 owner-invalidation 동작은 해결된 것으로 보지 않는다. 숨긴 HTTP 옵션의 native-validation 수정과 별개다.

`BROWSER_OUTPUT_DIR` → `CI_EVIDENCE_DIR` → `TMPDIR` → `/tmp` 순으로 output parent를 선택하고 그 아래 충돌 시 재사용하지 않는 고유 run 디렉터리를 만든다. `source.json`, 각 command의 `started.json`/`command.json`·로그, 검증된 `verified.json`·artifact hash와 최종 `results.json`을 구분한다. 시작 receipt, producer JSON의 success 값 또는 command exit 0만으로는 PASS가 아니다. caller는 원래 owner의 종료·retirement acknowledgment, 정확한 선택 inventory, 필수 receipt/capture, bounded schema와 source/hash 일치를 모두 요구한다. 실패·timeout·취소·누락/손상·source drift는 실패로 남기며 기존 증거를 덮어쓰지 않는다. 저장소 장애나 강제 종료 때 아직 만들어지지 않은 산출물의 보존까지 보장하지는 않는다.

각 command는 120초, embedded는 180초의 cooperative deadline을 사용한다. `scripts/run-browser-command.py`는 Linux procfs/subreaper/waitid 기반 기존 owned-command 실행기를 사용하고 timeout을 cleanup exit 0으로 바꾸지 않는다. TERM/HUP/INT에서도 소유 프로세스의 retirement 확인까지 기다리며 owner에 SIGKILL을 보내거나 PID로 다시 소유권을 얻지 않는다. 종료 증명을 잃거나 커널 task가 종료하지 않으면 유한 시간 정리를 주장하지 않고 fail-closed hold로 운영자 확인을 요구한다. SIGKILL·crash·호스트 손실은 보장 범위 밖이다.

설치와 검증은 분리한다. workflow의 `GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off`는 준비된 Go cache만 쓰게 하지만 OS 차원의 외부망 차단은 아니다. 위 provenance의 fixture/소유 loopback 검증을 외부 진단·배포·live GeoIP 또는 실제 기기 수용으로 확대하지 않는다.

### 필수 목록 밖의 별도 browser/배포 gate

다음 standalone scripts는 위 Browser job이 자동 실행하지 않는다. 해당 script의 CLI/입력과 설치된 Playwright를 명시해 별도 실행하며, standalone `PLAYWRIGHT_PATH` 예시는 canonical Make target의 override 허용을 뜻하지 않는다.

| 별도 경로 (`frontend/`) | 범위 |
|---|---|
| `geo-context.browser.cjs`, `geo-target-colors.browser.cjs`, `geo-target-selection.browser.cjs` | controlled/synthetic Geo 렌더링·색상·대상 선택; [Geo 검증 절차](GEO-MAP.md#verification-commands-and-evidence-scope) |
| `geo-details.browser.cjs`, `geo-details-producer.browser.cjs` | synthetic 상세 표시 또는 frozen producer replay; live provider 아님 |
| `geo-map.browser.cjs`, `geo-map-adversarial.browser.cjs` | 명시적 captured replay/별도 live API 모드와 renderer-only seam 대조군을 구분 |
| `unknown-presentation.browser.cjs` | caller가 제공한 report replay의 Unknown 표시 |
| `documentation.browser.cjs` | caller가 지정한 UI/API origin의 native API 검사와 별도 표기된 topology/Geo fixture; 임의 live-service 실행 권한은 아님 |

`make web-test-deployment`와 `make web-test-deployment-live`도 별도 계약이다. 아래처럼 Compose 구성 검증과 실제 nginx/daemon 검증을 구분한다. 이 선택 목록이나 필수 Browser PASS를 “모든 browser/배포 검증 완료”라고 표현하지 않는다.

### 내장 UI 실제 바이너리 gate의 경계

`make web-test-embedded-browser`는 바이너리를 빌드하고 별도 작업 디렉터리에서 ephemeral loopback listener로 시작한다. Python/static 서버 없이 동일 출처로 실제 Go API와 소유한 TCP/HTTP fixture를 검사하고, public 모드의 UI 공개·API 401/인증 후 200을 확인한다. 1440/375 px의 topology 2D/3D와 Geo는 producer fixture replay로 명시한다. 정상 화면 동작의 CSP 위반/스크립트 오류 없음, 같은 origin 요청, 고의 inline script·외부 origin fetch 차단도 검사한다. 실제 외부 경로 측정·운영 HTTPS·다른 기기의 DNS/CA 검증은 아니다.

대상 바이너리 외 Web 파일을 runtime 작업 디렉터리에 복사하지 않는다. served assets는 source와 비교하되 `index.html`은 production `frontend/embed.go`의 정확한 standalone → same-origin input 변환을 적용한 bytes와 비교한다. 나머지 assets는 source bytes 그대로이며 임의 정규화는 허용하지 않는다. binary hash·소유 API child 종료와 outer retirement도 요구한다. 기본 Go suite에는 내장 파일 허용 목록·MIME/HEAD/no-store·보안 헤더·API/probe pass-through와 실제 시작 경로의 on/off/public 회귀가 포함된다.

실제 CORS 부분은 `make web-test-cors-browser`로 선택할 수 있다. Go가 소유한 ephemeral loopback UI/API origins에서 interception 없이 native preflight/fetch와 production Web parser를 실행한다. 실제 429/503의 `Retry-After` 노출·`retryAt` 계산, 별도 거부 Origin 차단을 검사하며 외부 배포나 프록시의 CORS 설정 검증을 대신하지 않는다.

### 배포 설정과 static freshness

`make web-test-deployment`는 Docker Compose CLI의 실제 config resolution, post-COPY Dockerfile recipe, jsdom `createApp` request path, malformed port rejection, canonical Web asset bytes/manifest/mtime 및 harness ownership tests를 실행한다. Docker daemon이나 image build는 사용하지 않는다. Deployment JS tests는 기본 Web suite에도 수집되지만 Compose CLI가 없으면 config-resolution case만 skip한다. 명시적 deployment target에서는 CLI 부재가 실패다. 이 skip은 compose 계약 자체를 미검증으로 만들지 않는다: default single-port, opt-in profile과 loopback-only publication은 같은 suite의 Go pure resolver gate에서 CLI와 무관하게 실행된다. Ownership Python tests는 Go canonical suite에서도 실행한다.

실제 nginx gate는 `make web-test-deployment-live DEPLOYMENT_RECEIPTS=/absolute/new/evidence-directory`로 별도 실행한다. Docker daemon/Compose CLI와 이미 캐시된 pinned nginx base가 필요하며 기존 디렉터리를 증거 경로로 재사용하지 않는다. 자체 nonce-owned container/ephemeral loopback port만 만들고 read-only config/assets를 mount한다. Caller `.env`와 product overrides를 제외해 실제 Compose Web health 명령을 resolve하고 pinned image 안에서 실행한다. 성공과 실제 HTTP 오류의 실패를 `healthcheck.json`에 기록한다. Web은 bounded curl을, 별도 Alpine API는 기존 wget을 사용한다. 동일 epoch와 길이의 두 세대에 대한 conditional responses가 모두 새 bytes의 200/no-store여야 하며 exact container ID/name/owner 재확인 후 제거·absence readback을 요구한다. Borrowed image와 기존 서비스는 변경하지 않는다. 이 gate는 실제 nginx 응답 검증이지 production deployment나 두 release build의 재현성 검증은 아니다.

Ownership regression은 signal unmask 도중과 직후의 HUP/INT/TERM을 구분한다. 직후 schedule은 실제 Python process signal과 stateful fake Docker를 사용해 deterministic exit, 성공한 create receipt, exact-ID removal 및 ID/name absence readback을 검증하며 실제 daemon에는 호출하지 않는다.

### 관측 보존과 Web 데이터 접근 회귀

`make test`는 Go 실제 producer/handler에서 생성한 full·compact 관측 fixture의 exact bytes, Web RTT presence와 topology empty-state, 라벨 기존 key 보존·최대 입력 pagination·textarea 구분자 회귀를 수집한다. `make android-test`도 동일 관측 fixture를 읽는다. 라벨 회귀는 startup 작업을 끝낸 뒤 1/4/20 targets × 0/100/500 labels의 모든 페이지·수정·삭제를 확인한다.

다음 Chromium gate는 자체 ephemeral loopback 정적 서버만 소유한다. 위 canonical 경로에도 포함되며 아래는 standalone 재현 예시다. 준비된 Playwright/Chromium으로 API fixture replay 또는 intercepted request payload를 검증한다. 실제 배포나 외부 네트워크 진단 검증을 대신하지 않는다.

```bash
PLAYWRIGHT_PATH=/path/to/playwright node frontend/label-integrity.browser.cjs OUTPUT_LABELS
PLAYWRIGHT_PATH=/path/to/playwright node frontend/topology-empty.browser.cjs OUTPUT_EMPTY
```

첫 gate는 native JSON/CSV import, localStorage readback, 모든 label page와 입력 admission을 검사한다. 두 번째는 실제 Go HTTP 경로에서 생성된 unavailable 응답을 375/1440 px 화면에서 재생하고 선택 해제·재선택·다운로드 활성 상태·DOM/overflow를 검사한다. 증거 JSON과 screenshot은 지정한 출력 디렉터리에 저장한다.

### Android capability preflight 분리 회귀

`CheckCapabilitiesPreflightTest`는 test-only `FrozenCheckCapabilities`에 보존한 분리 직전 구현과 현재 parser를 같은 deterministic corpus에 통과시킨다. 각 variant에서 동일 corpus의 acceptance, exact exception class/message, capability sets/limits와 accepted entry별 request-validation projections를 비교한다. Corpus cardinality는 fixture/검증 결과에 두며 live 문서에는 고정하지 않는다. Frozen class는 production helper에 위임하지 않으며 의도한 계약 변경 없이 새 구현에 맞춰 갱신하지 않는다. 별도 직접 helper tests는 UTF-8 byte exact/+1, object root, depth 8/9, decoded duplicate keys, unknown nested values, strict lexemes 및 malformed UTF-16을 검증한다. 기존 discovery 실패 시 zero POST와 Activity/session 회귀는 그대로 수집한다. 모두 `make android-test`의 debug/release JVM/Robolectric 검증이며 실제 기기 acceptance를 대신하지 않는다.

### Host JNI successor admission

`TraceJniSmoke`의 취소 후 successor는 IPv4/IPv6 각각 총 호출 상한 3회, 매 호출 40ms, CTest 20초를 유지한다. 정확한 empty `NOT_SENT`와 bounded 수신 검사의 no-packet 증거만 다음 호출을 허용하며, 최종 성공에는 실제 production JNI `TIMEOUT`과 예상 peer의 실제 16-byte datagram 하나 및 추가 packet 없음이 필요하다. 다른 status·예외·잘못된 facts/packet·상한 소진은 재시도 없이 실패한다. 이는 사용자 승인된 host fixture admission이며 app/native core 변경이나 첫 호출 성공 보장이 아니다. 원래 실패는 반환 status를 기록하지 않아 원인 불명으로 보존하고, synthetic policy·native delayed-setup 대조군과 후속 canonical 실행을 구별한다. 승인·실행 기록은 [현재 계획](PLAN.md)의 D/GATE-02 항목에 있다.

### Rich topology replay

`frontend/rich-topology.browser.cjs` is required indirectly through `route-visual.browser.cjs` in the canonical gate. Its standalone example uses an explicitly installed Playwright and private static URL. It replays the linked fixture and optional captured REPORT log at 1440/375 px, checks real Canvas glyph rectangles in both modes (also after drag/edit/reload), attached curves, unchanged other nodes, inert tooltip/editor text, saved alias/note persistence, stale-handler cleanup, document budget and overflow. No live network diagnostic success or deployed-image acceptance is implied.

Example: `PLAYWRIGHT_PATH=/path/to/playwright node frontend/rich-topology.browser.cjs http://127.0.0.1:18763 /tmp/rich-topology-evidence [REPORT_LOG]` (omit the optional final argument if unavailable).

Labels use nine bounded vertical candidates and conservative 160 px maximum-width rectangles with saved aliases first. Crowding hides visual text only, not nodes, links or inspector/tooltip facts. Dense mobile graphs still require zoom/filter/hover; label-to-node proximity and edge/node occlusion are not solved by label-label collision avoidance. Historical tooltip-only measurements changed the then-current baseline from 711 to 712 elements and navigation peak from 1,151 to 1,152. These are retained historical readings, not the current maximum-form/report envelope; current admission remains bounded by the document-wide limit.

### Graph-first browser replay

Historical Stage 9 record: 회귀 추가 전후의 Node inventory reading은 archived record([implementation history](archive/IMPLEMENTATION-HISTORY.md))에만 있고 app contract script는 별도로 실행한다. 기존 Stage 8/9 historical 수치는 archived record로 유지한다.

`frontend/graph-first.browser.cjs`는 canonical 필수 목록에 포함되며, 아래 standalone 예시는 명시적으로 설치한 Playwright Chromium으로 committed singleton/linked fixtures와 선택적인 captured `REPORT ` log를 replay한다. Production dependency나 실제 network probe를 추가하지 않는다.

```bash
# 별도 terminal에서 이 worktree의 frontend만 private loopback server로 제공
python3 -m http.server 18763 --bind 127.0.0.1 --directory frontend
# 다른 terminal: OUTPUT_DIR와 optional CAPTURED_REPORT_LOG는 caller가 지정
PLAYWRIGHT_PATH=/path/to/playwright node frontend/graph-first.browser.cjs \
  http://127.0.0.1:18763 OUTPUT_DIR CAPTURED_REPORT_LOG
```

1440/375 px × 2D/3D에서 screenshots, 실제 link midpoint 색상 pixels, visible Canvas, 기본 닫힌 inspector, keyboard Enter 펼침, DOM≤1,200, horizontal overflow 없음, mode/reset 추가 report request 0을 검사한다. 초기 fit은 두 모드의 실제 projected finite bounds에서 계산하며 node/link 데이터는 바꾸지 않는다. Desktop target checkbox overflow는 label-relative 1px input으로 제한하고 전역 overflow 숨김으로 덮지 않는다. Dense multi-route labels는 좁은 화면에서 여전히 겹칠 수 있어 zoom/filter/inspector를 사용한다. 이 isolated Chromium replay는 physical devices, Firefox/Safari, 실제 screen reader나 live deployment 검증을 대체하지 않는다.

- 단위: 입력 정규화, 상태 집계, checker 오류 분류
- 통합: `httptest` 기반 API 요청·응답과 CORS
- 회귀: 성공과 일부 실패가 섞인 리포트, 잘못된 JSON, 과도한 대상 수
- 분석 계약: typed/legacy details 정규화, deterministic finding/evidence/action, confidence/coverage 분리, malformed 입력의 inconclusive 처리
- 분석 cardinality: Go가 생성·직렬화한 최대 HTTPS fixture를 Web `normalizeReport`와 Android `ReportParser`에 직접 통과시키고, fixture의 finding/evidence/action/available counts는 gate가 pin하고 문서에는 적지 않는다. 64/64/64 및 coverage 각 128의 cap+1은 양쪽에서 거부
- 생산자 정확성: traceroute 부분 출력과 command error 동시 발생, attempt별 timeout, 전체 latency
- topology link schema: optional `latency_delta_ms`의 finite/nonnegative/30000 cap, RTT 감소 시 zero clamp+omit, Android의 `latency_ms` rejection
- 런타임 경계: traceroute 30-hop/256 KiB parser 경계, 실제 subprocess overflow 취소·prefix 상한·process-group pipe 정리, Unix/Windows compile
- Windows traceroute: `tracert.exe` command spec과 세 probe parser fixture, 386/amd64/arm64 compile을 검증한다. 명령은 `CREATE_SUSPENDED`로 시작하고 `KILL_ON_JOB_CLOSE` Job Object에 할당한 뒤 primary thread를 재개한다.
- API 직렬화: non-finite 값과 실패 Marshaler가 부분 200을 만들지 않고 안정적인 `response_serialization_failed` 500을 반환
- Compact API: full 호환, transport pruning, 500/1,000, 1 MiB exclusive boundary, Geo/transaction rollback, deterministic bytes와 통계·참조 무결성
- Compact 성능: 최대 Geo fixture의 logarithmic marshal/build 횟수, linear reference와 byte-identical 최대 보존, raw/cache 불변
- 프런트엔드 model/renderer: strict schema, malformed no-fallback, bounded legacy canonicalization, fair prefix, owner-safe chunk≤100/document≤1,200, active-view unmount와 Canvas cleanup
- Web topology visualizer: Stage 8의 semantic single-element/no-visual-layer 회귀를 고정하고, 같은 facts에 대한 default 2D/optional 3D Canvas projection, no-refetch/no-diagnosis-change, pointer/wheel/keyboard/reset/fullscreen interaction과 no-continuous-animation redraw를 검증한다. Nodes 500/links 1,000/routes 1,000/DPR≤4, semantic inspector/context-failure fallback, global DOM≤1,200을 함께 검사한다.
- Web state: 독립 lane, owner/signature, stale success/finalize 차단, invalidation/cancel, error/Retry-After, ready-only report와 credential-free signature
- Web DOM/jsdom: A/B stale ownership, 입력 변경·navigation·`beforeunload`·timeout abort, 초기 deep-link focus, same-lane stale alert cleanup, ready-only export와 session credential 격리
- Web target admission: `MAX_TARGETS=20`, remove/re-add/HMR ownership, hidden retained view를 포함한 global `MAX_DOCUMENT_ELEMENTS=1200`, exact-fit 20번째 허용과 cap+1 pre-append atomic rejection을 검증한다.
- Web response/schema: 8 MiB `Content-Length`/stream/multibyte/cancel-failure, 누적 topology/string/container budget, 정상 최대 traceroute 수용, hostile multiplicative report 거부, non-plain/accessor 거부
- Web 보안/계층: reflected Bearer 비저장, 대소문자·겹침·report ID human redaction, XSS inert DOM, legacy analysis, compact header→analysis→folded raw 순서
- Web label/lifecycle: import 1 MiB/500 stored records/256 label/1024 note, 기존 key 보존과 정확한 omissions, 남은 document budget에 따른 최대 100-row pagination, active-view-only mount, A/B 격리, destroy/HMR와 timer/scheduler/import/fullscreen late-completion faults
- Web 접근성/반응형: concise live/alert/busy, native import, roving topology focus, Canvas accessible list, caption/scope 표, fullscreen focus, 320/375/400 reflow, reduced motion
- Android JVM/Robolectric: request/report/error/state contracts, debug/release network policy, lifecycle/resource/accessibility contracts. 각 result directory 바로 아래의 Gradle XML을 bounded XML parser로 검증한다. 일반 suite와 variant 전용 suite 모두 root `testsuite`의 `tests`가 양수이고 직계 자식 `testcase` 수와 정확히 일치해야 한다. 중첩된 `testcase`는 거부하고, 중첩 suite의 `tests`나 `system-out`의 로그 문자열은 합산하지 않는다. 모든 XML은 well-formed이고 `errors=0`, `failures=0`이어야 하며 symlink/special/non-XML entry, unexpected/nested directory, duplicate/ambiguous basename을 거부한다. Debug에는 정확히 하나의 `TEST-com.checknetwork.app.DebugNetworkSecurityContractTest.xml`이 필요하며 root 이름과 각 `testcase`의 `classname`이 이 클래스와 일치해야 한다. Release 전용 클래스는 금지하며 release에서는 반대 조건을 적용한다.
- Gradle가 같은 result directory에 만드는 유일한 예외 companion은 exact `binary/` direct directory다. 존재하면 **legacy 완전 집합** `{output.bin, output.bin.idx, results.bin}` 또는 **modern 완전 집합** `{output-events.bin, results-generic.bin}` 중 정확히 하나여야 한다. 각 entry는 regular non-symlink 파일이며 subset·두 layout의 혼합/합집합·미완료 `in-progress-results-generic.bin`·nested directory/XML/extra/missing/duplicate/special entry는 거부한다. 각 파일은 ≤64 MiB, 해당 layout 전체는 ≤128 MiB, depth는 1로 제한한다. 이 binary metadata는 layout compatibility용 bounded **non-evidence companion**이고 XML test total이나 variant-canary count에 절대 더하지 않는다. 현재 허용 집합의 근거는 `scripts/assert_android_test_results.py`이며 주석의 과거 Gradle 버전 숫자를 현재 wrapper 버전으로 오인하지 않는다.
- 각 variant에서 같은 root suite 이름을 가진 XML을 두 번 집계하지 않는다. 파일명만 바꾼 사본이나 다른 suite에 추가한 variant 전용 클래스의 `testcase`가 있으면 검증에 실패한다.
- Stage 8의 과거 direct-child XML/variant inventory와 당시 pending 기록은 [implementation history](archive/IMPLEMENTATION-HISTORY.md)에 보존한다. 과거 수량은 permanent protocol constant나 verifier acceptance threshold가 아니다. 현재 실행의 실제 inventory는 보관된 XML/receipt가 기록하며 구조적 계약은 nonzero total/variant evidence를 요구한다.
- Android Stage 7: checker panic/capacity finding의 exhaustive export labels, discovery+report 단일 315초 `OperationDeadline`, discovery `min(10s, remaining)` 및 report local intersection, clock regression/cancel/zero-remaining, typed `UNSUPPORTED_CAPABILITY` 5 reasons와 fixed UI, malformed `INVALID_RESPONSE` 분리를 검증한다.
- Android architecture-remediation regressions: `DiagnosticsSessionProductionTest`가 실제 single worker의 ERROR commit → delayed dispatch → input invalidation/IDLE 순서를 재현하고 stale delivery 차단을 확인한다. `CheckCapabilitiesTest`는 duplicate decoded names, unknown nested fields, strict string/number/keyword grammar, malformed UTF-16, depth 8/9, UTF-8 64 KiB exact/+1을 검사하며 production discovery의 malformed body는 `INVALID_RESPONSE`와 report POST 0회를 검증한다.
- `RawShareActivityTest`는 chooser/materialization 실패, observed lease expiry, GRANTED replacement, 경고 취소/중복/회전, cleanup retry 버튼의 중복 클릭과 반복 실패/회복을 실제 Activity에서 검증한다. `FormProjectionActivityTest`는 spinner 변경 및 저장/재생성 후 production transport가 작성한 POST body에 current-kind 옵션만 들어가고 inactive draft는 보존됨을 검사한다. 외부 인터넷이나 physical-device acceptance를 대신하지 않는다.
- Android build: Gradle Wrapper checksum, JDK/SDK 환경, debug/release lint와 assemble을 독립 gate로 실행한다.
- pre-handler/body admission: connection default 128/hard 256/env validation, 256 incomplete-header bounded/recovery probe, immediate-close overflow와 interruptible backoff, body effective-report default/hard 64/env, auth/rate 뒤 acquisition, declared oversize preflight, decode-only lifetime, fixed 503/recovery를 검증한다.
- checker/HTTP truth: exact completion timestamp의 parent/supervisor/report/check deadline arbitration과 no-late-healthy, 32 KiB bounded body observation, timeout/cancel 및 `response_read_failed`를 검증한다.
- 반복 샘플링 window: target window가 `timeout × samples`를 담는지, 요청 deadline이 최대 valid request의 `timeout × max(attempts, samples)`를 담는지 behavior gate로 확인한다. window가 samples를 못 담으면 aggregate가 observation이 아니라 budget artifact로 채워지므로 gate가 실패해야 한다. samples 없는 대상은 timeout 하나로 control되므로 계산이 모든 window를 부풀리지 않는지도 같은 suite로 확인한다(`TestSampledTargetWindowCanHoldEverySample`, `TestUnsampledTargetWindowIsOneTimeout`, `TestRequestBudgetCoversRepeatedSamples`).
- operational probes: exact GET/HEAD path/method, public unauth/no-rate repeated `/livez`/`/readyz`, fixed startup/ready/drain/traceroute-unavailable bodies, loopback-only startup capability probe와 temporary saturation no-flap, outer business pass-through, exact route→auth→rate→`server_draining`→body/report/checker ordering을 검증한다. Unix fake executable로 trusted PATH resolution, `-n` rejection 뒤 compatible grammar selection, all-reject nil capability fail-closed, 전체 2초 timeout, 32 KiB overflow, selected execution parity와 no runtime fallback을 검증한다. Web/Android는 exact fixed `Traceroute capability was unavailable, so no route observation was established.`를 표시하고 raw server prose/target을 반사하지 않는다. GNU inetutils가 설치된 host에서는 live loopback readiness+execution을 수행한다. Linux common/iputils, Alpine BusyBox 및 Darwin numeric grammar는 platform command contract로 유지한다.
- telemetry: delivery-only outcome, valid complete-write `report_finish`의 5 diagnostic fields, enum/count/status 관계 및 20/40 bounds, malformed tuple extension omission+base retention, privacy canary와 write/serialization/capacity paths를 검증한다.
- 운영 config: connection 1/256 accepted 및 257 rejected, body 1/64 accepted 및 65 rejected, report 16 accepted/17 rejected, checker 1/1,024 accepted 및 1,025 rejected를 확인한다. `H=5s`, `B=30s`, `E=301s`, `R=5s`, `D=5s`와 HTTP/1 식(35/336/346초), 64 KiB header를 exact field로 검증한다.
- 배포 contract: Compose 6분 stop, CPU/memory/PID, `/readyz` API health dependency, nginx worker 2, API non-root image를 source contract와 `docker compose config`로 검증한다. resolved API/Web 기본 build args가 exact 개발 sentinel `VERSION=0.1.0-dev`, `REVISION=0000000000000000000000000000000000000000`, `SOURCE_DATE_EPOCH=0`으로 같고 frontend Dockerfile의 SemVer/40-lowercase-hex validator를 통과하며, 명시 override가 verbatim 공유되는지도 executable regression으로 검증한다. zero revision은 개발 전용이며 release provenance가 아니다. Docker daemon이 있으면 개발 API/Web image build와 health smoke도 수행한다.
- release contract: `VERSION=0.1.0`, exact health/startup/OCI identity, digest-pinned bases, Go 1.27.5, checksum-pinned traceroute APK, clean exact SHA/commit epoch/canonical `git archive`, API/Web tagless archive double-build byte equality와 offline archive/config/manifest/rootfs/selected-file determinism을 검증한다. Docker는 mandatory이며 unavailable이면 실패한다.
- Stage 8 shutdown: HTTP drain 성공/실패와 noncooperative checker를 조합해 terminal exit 1, 한 ERROR, no completed INFO, one atomic `active=stuck=remaining=1`, later release 후 accounting 0을 검증한다.
- request/status: omitted/0 `expected_status`를 13 kind 전체에서 수용하고 explicit 100/599 HTTP(S), 99/600 및 non-HTTP nonzero pre-admission rejection, redirect의 final response status를 검증한다.
- service greeting: zero client writes, exact aggregate 4,096/+1, 8 lines/+1, CRLF 포함 512/+1, SSH 255/+1, SMTP continuation/terminal, IMAP/POP3 delimiters, EOF/read/cancel과 exact `server_greeting` scope/result shape를 검증한다.
- TLS/traceroute: typed expired exact NotAfter boundary, not-yet-valid, hostname, untrusted, wrapped causes, generic prose fallback와 validity fields를 검증한다. Failed traceroute attempt의 parseable topology는 full raw attempts에만 남고 compact route/node/link/stat 및 Geo aggregate에서는 제외된다. 별도 completed route가 있는 full timeout/command-failure는 optional representative topology를 유지할 수 있고 generic runner-owned cancelled는 13 kind 모두 closed aggregate block을 금지하고, traceroute의 attempt aggregate은 kind 자체의 block이므로 attempt이 실제로 실행된 cancellation에서는 허용된다(producer-witnessed mixed scenario가 그것을 carry한다). reached/unreached/execution-failed 혼합에서 execution finding과 independent partial/path findings 및 order-independent top-level code도 검증한다.
- `testdata/report-schema.json`은 model JSON tag과 `producerResultShapeRegistry`에서 generator가 produce하는 machine-readable single source이고 wire structure만 표현한다. canonical spelling, block 내부 key set, threshold semantics처럼 JSON Schema가 표현할 수 없는 relationship은 producer fixture와 mutation corpus가 owner로 유지되고 generator own notes가 그것을 명시한다. gate는 committed bytes를 generator output과 byte-for-byte 비교해 hand-edit를 거부하고, producer-witnessed report이 registered shape set에서 정확히 한 branch와 match되지 않으면 실패한다. branch가 알지 못하게 된 registered detail key를 지운 뒤 그 report이 여전히 validate되면 gate가 실패해야 하고(presence rule이 아니라 schema itself가 단언해야 한다), unknown key는 registered set 밖이므로 거부되어야 한다. registered optional key를 `required`에서도 함께 지운 mutation probe가 그 구분의 원인임을 proves. traceroute attempt aggregate은 closed aggregate block이 아니라 kind 자체의 block이므로 generic shape에서는 attempt이 실제로 실행된 outcome에서만 allowed다. generator가 shape registry가 실제로 쓸 수 있는 형태로 shape을 등록하지 않거나 multi-kind shape를 첫 kind에 pin하면 consumer가 잘못된 값에 pin되므로 gate가 그것을 거부해야 한다. gate 이름: `TestProducerWitnessedReportsValidateAgainstCommittedSchema`, `TestReportSchemaRejectsDetailKeyOutsideRegisteredShape`, `TestReportSchemaEnforcesItsOwnRegisteredOptionalKeys`, `TestCommittedReportSchemaMatchesGeneratedRegistry`, `TestReportSchemaFreshnessRejectsOneByteMutation`.
- closed producer fixtures: `finding-contract.json`의 findings/result shapes와 expanded `(kind,status,error_code,details)` matrix cardinality를 `ProducerFindingContract()` source와 source-generated bytes 모두에 비교해 강제한다. 그 cardinality는 gate가 pin하고 이 문서에는 수치를 적지 않는다. Web/Android 양쪽은 그 exact producer matrix와 timeout/command-failure/failed-reached-parse/mixed-completed-failed full+compact의 witness fixtures를 소비한다. Web의 fixture-derived corpus는 semantic mutation 전체와 generic cancelled-detail rejection 케이스를 포함한다(cardinality는 gate가 pin한다). healthy+nonempty `error_code` 또는 알려진 값의 contradictory tuple/details는 whole-report 단위로 publication 전에 거부해 fixed local invalid response만 남긴다. 별도 `presentation-contract.json`의 cardinality(evidence signals 포함)와 scenario sources가 producer pipeline을 통해 만든 references를 비교한다. `CHECKNETWORK_DNS_REFERENCE`가 설정되면 정상 DNS 이름 조회에서 `resolver_comparison`이 생성될 수 있다. result shape의 optional_details block list는 kinds 전체의 union이며, 하나의 result가 담을 수 있는 block은 그 kind와 outcome이 producer로서 만들 수 있는 projection만이다. producer gate(`closedBlockLegalFor`)와 Web gate(`aggregateKeysForKind`)가 같은 per-kind rule을 pin하고, union-only shape(traceroute을 포함한 cancelled/timeout/connection_failed/invalid_address)에서 per-kind rule이 union을 거부하는 케이스를 test가 직접 단언한다. API error fixture의 rows와 structural mutations도 같은 방식으로 test가 강제한다. fixture를 자동 regenerate하지 않고 drift 시 test가 실패한다.
- strict compact: top-level/nested 14 object boundary unknown-key mutation, required collection null/absence, canonical zero-node/zero-route/zero-attempt arrays, optional absence, empty ASN rejection을 Web/Android 양쪽에서 실행한다. exact Geo fixture와 ASCII/multibyte/HTML-escape/mixed bundle 4,096 acceptance 및 4,097 rejection이 Go/Web/Android에서 일치한다.
- client API errors/presentation: `(status,code)` rows와 Retry-After cases(cardinality는 gate가 pin한다)를 Web/Android가 공통 fixture로 소비한다. Android final classifier는 invalid pair/body를 status-preserving `invalid_server_response`, fixed local message, non-retryable/no timestamp로 닫고, valid pair의 local retryability/UI focus를 exhaustive하게 검사한다. Report/Capabilities transports 모두 disconnect 전 full header collection을 한 번 읽으며 single canonical `1..3600`만 allowed row의 `now+seconds`가 된다. Absent/malformed/duplicate case variants/comma/inaccessible/disallowed Retry-After는 typed body/retry button을 유지하고 timestamp만 없앤다. 모든 finding은 semantic key set과 fixed typed evidence/action relationship만 screen/export에 내고 poison target/IP/URL/Bearer/provider/error/panic prose를 노출하지 않는다.
- Web maximum DOM: 최대 producer 보고서와 최대 입력폼을 합성하고 finding 페이지·단일 evidence panel의 소유권을 조정해 document-wide 1,200 상한을 유지한다. 이전 기본 폼의 initial 699/peak 732 관측은 과거 측정이며 현재 최대 조합의 수량으로 단언하지 않는다. 단순 표현 용량 부족은 `render-limited`로 표시하면서 검증된 현재 보고서와 raw/human export를 보존한다. 의미적으로 잘못된 보고서는 계속 거부하고, 직접 `presentReport`의 capacity 거부는 기존 root·foreign content를 변경하지 않는다. 입력 변경·후속 요청·취소가 이전 export 권한을 제거하는 경계는 유지한다.
- Android Activity/raw share: detached render failure, pre/post single-swap checkpoint failure, stale owner/generation, rollback/focus/share eligibility를 Robolectric에서 검증한다. process singleton one-slot/no-queue, off-main UTF-8 8 MiB exact/+1, 2 files/16 MiB, 32-entry/32-delete multi-pass scan, generation/detach, atomic/path/link checks, revoke/delete/URI/cleanup failure와 15-minute observed boundary를 검증한다.
- Android variant collection canary: bounded XML parser는 debug 결과에 정확히 하나의 `DebugNetworkSecurityContractTest`를 요구하고 release class를 금지하며, release 결과에는 정확히 하나의 `ReleaseNetworkSecurityContractTest`를 요구하고 debug class를 금지한다. 각 suite의 testcase count/class identity, total nonzero, errors/failures=0를 독립 확인하므로 한 variant 결과를 복사하거나 누락해도 실패한다.
- API offline release artifact: required buildx flags/rewrite timestamp, tagless single-manifest archive, exact 512 MiB/4,096/256 MiB/512 MiB/64/256 MiB/512 MiB/128 MiB bounds, trusted pinned Alpine layer/diff-ID/history prefix, traversal/duplicate/ambiguity/member-type/whiteout rejection, exact `/checknetwork-api`+`/traceroute` selected set/mode/hash/Go identity, safe empty caller-owned directory extraction과 rollback을 검사한다. OCI layer-local marker set에서 root/directory opaque와 ordinary whiteout은 lower target/descendants만 제거하고 same-layer recreation은 marker의 tar 순서와 무관하게 보존하는지 synthetic projection으로 회귀 검사한다. 두 build의 archive bytes와 archive/config/manifest/rootfs/layers/binary/traceroute/Go fields가 같아야 한다. Validator count는 gate를 실행해 관측하고 문서로 단언하지 않는다.
- API+Web release ownership: derived API/Web archives는 daemon에 load/daemon-tag/import/delete/execute되지 않음을 static fake-daemon과 real inventory tests로 검사한다. API owned roles는 smoke container+API network 정확히 두 개이고 Web도 smoke container+internal network 정확히 두 개다. Borrowed pinned bases와 read-only selected-file mounts는 compatibility smoke일 뿐 derived archive execution evidence가 아니다. 각 container/network는 normal response와 daemon-success/CLI-response-loss에서 pending name+nonce+owner→immutable ID proof를 요구하고 ordinary failure/HUP/INT/TERM에서 owned cleanup, caller/collision/replacement/mismatch preservation, 129/130/143 status를 확인한다.
- Web release artifact: exact `linux/amd64`, buildx required flags/rewrite timestamp와 tagless archive를 검증한다. Real gate는 `SOURCE_DATE_EPOCH=0`, private generated `FROM nginx@exactdigest`-only context로 base를 두 번 export하고 base bytes, derived bytes, validator result 및 daemon image/tag/container/network inventories를 각각 비교하며 EXIT/HUP/INT/TERM에서 private archives를 정리한다. Exact 512 MiB/4,096/256 MiB/512 MiB/64/256 MiB/32 MiB bounds에서 outer declared-byte aggregate exact/+1, compressed outer expansion bomb, 4,096/4,097 small-member boundary를 검사한다. Actual Docker-media Buildx OCI index/layout shape는 허용하지만 `manifest.json`, exact referenced config/layers, optional coupled index/layout와 그 index의 single referenced manifest blob 외 regular(`repositories`, `unexpected-secret.txt` 포함), non-ancestor directory, link/special은 거부하며 implicit tar parent directories는 요구하지 않는다. Full-validator mutation은 authenticated exact pinned nginx config/layer/diff-ID/history prefix가 traversal 전에 성립하는지, spoofed diff-ID/history/reorder와 crafted positional layer가 base 권한을 얻지 못하는지, inherited base의 legitimate canonical symlink/hardlink는 통과하는지 확인한다. Base device/FIFO/socket 및 모든 selected special을 거부하고, 모든 post-base unselected symlink/hardlink/device/FIFO/socket도 selection 전에 거부한다. Root opaque, nginx/html directory opaque, parent-directory/individual ordinary whiteout, nested descendants, same-layer recreation의 marker 전후 tar 순서를 synthetic layer와 multi-layer Docker archive로 검사하며 재생성되지 않은 canonical selected closure는 실패한다. Offline traversal/member/budget/whiteout/canonical file-set과 two-build output/config/manifest/rootfs/asset digest equality를 보존한다. Success output은 exact six API fields `api_archive/api_config/api_manifest/api_rootfs/api_binary/api_traceroute`와 five Web fields `archive/config/manifest/rootfs/asset_manifest`다.
- documentation contract: 필수 현재 문서와 보관 문서의 존재, root 진입 문서 한도, inline 상대 문서·이미지 링크를 검사한다. `docs/API.md`의 오류 표는 producer fixture의 registry key, HTTP status, wire code, retryable, Retry-After, message를 행 단위로 대조한다. 산문·Stage 상태·변동하는 테스트 개수·소스 코드 문자열은 고정하지 않는다. API/finding/presentation producer bytes, 보안·자원 경계와 client 회귀는 각 제품 테스트가 계속 검증한다. Fragment anchor와 reference-style Markdown 링크는 이 검사 범위 밖이다.
- CI script contract: POSIX `sh -n`, no recursive archive, no `eval`, exact 40-char lowercase SHA/current clean HEAD, trap cleanup, canonical archive equality, archive preexisting generated directory rejection, Go JSON/Node TAP/Android XML machine count를 검증한다. `ci-clean-archive.sh`와 그 fixture는 `python3`를 필수 도구로 선언한다. Archive gate는 `scripts/assert_android_test_results.py --counts`로 두 결과 디렉터리를 다시 검증하고 debug와 release 각각에 `>=134` 하한을 적용한다. 한쪽의 초과분으로 다른 쪽의 부족분을 채울 수 없다. 일반 Android 실행기의 두 인자 검증에는 이 하한을 적용하지 않는다. `python3 scripts/test_ci_android_results.py -v`로 실제 빌드나 릴리스 없이 이 계약을 확인한다.
- 수동: Windows/macOS/Linux에서 실행, 브라우저 UI, 실제 DNS/TCP/HTTPS 대상

외부 인터넷 대상은 수동·스테이징 시험에서만 사용한다. 자동 테스트는 로컬 리스너와 테스트 서버로 결정적이어야 한다.

## 외부 API 명세 검증

[OpenAPI](openapi.json)는 [보고서 구조 레지스트리](../testdata/report-schema.json), [오류 계약](../testdata/api-error-contract.json), 분석·IP 조회 예제와 `scripts/generate_openapi.py`의 HTTP 정의를 합친 산출물이다. 레지스트리 자체는 독립적인 검증 스키마가 아니다. 명세 안의 `#/components/schemas/report`를 진입점으로 사용하고, 참조 해석에는 전체 파일을 제공한다. 본문 바이트 한도, 주소 정책, 시간·집계·참조 관계는 [API 계약](API.md)과 각 소비자 검증을 함께 적용한다.

저장소 루트에서 다음 검사를 실행한다. Go 검사는 [LLM 가이드](LLM.md)의 요청 본문과 명세 예제를 대조한다. 진단·IP 조회 예제는 외부 검사·IP 공급자 대역과 실제 HTTP 핸들러를 사용한다. 인증서 예제는 외부로 접속하지 않고 실제 주소 검증기를 통과해야 한다. `go test ./backend/... -run TLSExpiry`는 별도로 로컬 인증서의 TLS 핸드셰이크와 API 요청 제한·정책 차단을 검사한다. Python 검사는 표준 라이브러리로 명세 재생성 결과, 로컬 참조와 도구별 경로·인증을 확인한다. 모두 `make test`에 포함되며 외부 도구의 가져오기 호환성까지 보증하지 않는다.

```sh
go test -count=1 ./backend/api -run 'OpenAPI|ReportSchema|ProducerWitnessedReports'
python3 -B -m unittest scripts.test_ci_openapi
```

의도적으로 모델이나 명세를 변경한 경우에만 아래 순서로 갱신하고 차이를 검토한 뒤 위 검사를 다시 실행한다. 첫 줄은 보고서 구조가 바뀐 경우에만 필요하다. 두 번째 줄은 `docs/openapi.json`을 덮어쓴다.

```sh
UPDATE_REPORT_FIXTURES=1 go test -count=1 ./backend/api -run '^TestCommittedReportSchemaMatchesGeneratedRegistry$'
python3 scripts/generate_openapi.py > docs/openapi.json
```

## 아직 자동 gate가 대신하지 않는 acceptance

- physical Chrome/Firefox/Safari의 320/375/400 px viewport, Canvas pointer/wheel/keyboard/DPR behavior와 실제 screen-reader semantic inspector/fallback path
- Android emulator와 physical device, TalkBack/Switch Access, OEM share sheet, process kill 뒤 stock `FileProvider` grant expiry 및 already-open descriptor
- TLS reverse proxy의 HTTP/2 deadline/cancellation probe
- production registry push/signature/SBOM과 새 후보 SHA의 hosted required jobs; 원래 감사 SHA의 hosted Full 성공과 구분
- 새 최종 후보의 postcommit exact-SHA `make ci-clean-archive` 및 clean committed tree에서만 가능한 deterministic `make verify-release`/`make release`; [REL-01에 기록한 이전 exact-SHA production verifier 성공](PLAN.md)은 후속 후보를 대신하지 않음

따라서 JVM/jsdom/contract test 통과를 물리 기기/브라우저 검증으로 보고하지 않는다.
