# 우선순위별 실행 기록 — 2026-11-29

## 기준과 범위

사용자 지시: `ROADMAP.md`를 확인하고 P1 → P2 → P3 순서로 개선한다. 여기서 P는 로드맵 4절의 우선순위이며 Phase 번호와 구분한다.

기준 커밋: `82d7a8b24eb7388866557b5d8ab586354cde6107` (시작 시 main, 작업 트리 clean).

이 기록은 실행 중이다. 항목의 부분 개선과 전체 수용 완료를 구분한다. 이름/모듈 변경, 원격 발행·push·배포·설정 변경, Android 추가 변경/실행은 기존 보류를 유지한다. 의존성을 새로 추가하지 않으며 기본 외부 조회 정책을 확대하지 않는다. 커밋 지시는 없으므로 변경을 작업 트리에 유지한다.

## 코드 대조 결과와 실행 순서

### P1

- U-1: 선택적 내장 UI, 동일 출처 및 Compose 단일 포트 구현. 바이너리 기본값 전환은 exact-SHA 릴리스 검증과 함께 남아 있다. 이번에 기본값을 임의 전환하지 않는다.
- U-2: 제목 번역은 있으나 finding 본문·요약에는 영문이 남는다. 실제 ko/en 원인·기대·한계·다음 단계와 요약을 연결한다. 모든 근거의 접근성·기존 문서 전체 DOM 상한과 안전한 출력 계약은 유지한다.
- D-1: 비교 헬퍼/분석/소비자 블록만 있고 DNSChecker 호출은 없다. 먼저 운영자 opt-in A 레코드 비교를 실제 실행 경로에 연결한다. 기본 off, 명시적 IP:port reference만 허용, public 네트워크 정책 유지, 공통 제한시간·결과 상한·실패 측 coverage gap을 적용한다. 기존 healthy DNS의 닫힌 비교 블록만 사용한다. MX/TXT/CNAME/NS 선택, 정확한 RCODE 분류, 시스템 실패/reference 성공은 별도 계약 확대가 필요하며 전체 D-1 완료로 표시하지 않는다.
- M-1/DOC-1: 기존 개선을 다시 구현하지 않는다. 기준 전체 테스트로 회귀를 확인했다.
- R-1/R-2: 이름 결정과 릴리스 발행은 보류 유지.

### P2

P1 실행 슬라이스 검증 후 다음 순서로 진행한다.

- D-4: 실제 GeoIP off가 traceroute에서 unavailable 실패로 변환되는 경로를 재현하고 configuration-disabled coverage까지 연결한다. 실제 provider/cache 요청이 없는지 검증한다. 공급자 교체·오프라인 DB는 별도 범위로 남긴다.
- M-4: 테스트와 구문 검사 자동 발견. 스크립트형 테스트, 직렬 실행, 명시적 브라우저 게이트를 보존한다. 전체 화면 모듈 분리는 이 변경과 구분한다.
- D-3: 이미 구현된 backend samples를 Web 입력·검증·서명·전송·제한시간·결과에 연결한다. 누락/default 호환성과 상한을 유지한다. IPv4/IPv6 쌍 비교는 별도 미구현이다.
- D-2: 실제 단계별 관측을 사람용 결과에 표시한다. 미관측과 측정된 0을 구분한다.
- U-3: 기존 프리셋의 단일 호스트 입력 확장 가능성을 검토하고 안전한 입력 변환·요청 미실행 조건을 검증한다.
- M-2/U-4/R-4: 이미 적용된 정책·관측 위치 안내를 현재 코드와 동기화한다. Security/minimum-Go 게이트를 제거하지 않는다.
- M-3/S-1 standalone/S-2/R-3 원격: 대규모 내부 타입화·standalone CSP 정책·공개 서비스 인증·원격 triage는 별도 미완료/결정 사항으로 유지한다.

### P3

P2 실행 슬라이스 검증 후 진행한다.

- DOC-2: 실제 지원되는 언어 선택과 빠른 시작·한계·API 링크를 영어 문서에 동기화한다. 부분 UI 번역을 전체 번역 완료라고 표시하지 않는다.
- D-5: 서버 저장 없는, 사용자가 선택한 보고서 JSON 비교를 검토한다. 구현한다면 기존 strict parser, 바이트 상한, 중복 대상 식별, 누락≠정상, 취소/교체/파괴 후 stale 작업 금지와 DOM 상한을 함께 검증한다. 준비만으로 완료 표시하지 않는다.
- M-5: Android 기존 보류 유지.
- S-3/R-5: 기존 확인/적용 기록 유지. 원격 상태를 새로 확인했다고 주장하지 않는다.

## 검증 계약

각 실행 슬라이스는 실제 RED → GREEN, 전체 영향 경로 테스트, 독립 read-only 리뷰를 통과한 뒤 다음 우선순위로 넘어간다. 추가 구조/정책 변경은 그 작업의 근거와 별도로 기록한다. 최종 통합에는 `make test`, `make web-test-syntax`, `make vet`, `make build`를 실행한다. UI 변경에는 실제 브라우저 게이트를 추가하고, fixtures/격리 서버와 사용자 배포 환경을 구분한다. Android/원격 발행/운영 배포 검증은 실행했다고 주장하지 않는다.

## 기준 실행

- 초기 `make test`는 릴리스 SIGHUP 테스트에서 실패했다. 실행 도구의 자식이 SIGHUP=SIG_IGN을 상속한 사실을 Python으로 관측했다.
- 동일 source에서 `env --default-signal=HUP go test -count=1 ./cmd/checknetwork-api -run 'TestReleaseVerifierSignalsRollbackPublicationTransaction|TestReleaseVerifierCleanupFailurePreservesOrdinaryAndSignalStatus|TestReleaseVerifierBuildsTwiceDetectsMismatchAndCleans|TestReleaseVerifierResourceOwnershipLifecycle|TestReleaseVerifierAPIResourceOwnershipMatrix|TestVerifyReleaseRealGateFakeSuite'` 통과.
- `env --default-signal=HUP npm_config_update_notifier=false make test` 전체 통과. 제품 코드나 테스트 조건을 약화하지 않았다. 이후 검증에도 같은 실행 환경 보정을 명시한다.

## P1 실행 중 발견한 차단 결함

- U-2 후보의 finding 본문·근거·요약 번역을 통합했다. 독립 리뷰는 차단 finding 없이 통과했으며 최종 통합 검증 전이다. 원본 후보와 통합 파일의 `cmp` 일치 및 U-2 집중 테스트 통과를 확인했다. 독립 검증은 후보의 전체 DOM suite, 원본 대비 영어 export bytes, corroborated 근거 직접성, 악성 문구 비노출 및 stale toggle 거부를 확인했다. 이는 jsdom 증거이며 아래 실제 HTTP 브라우저 차단을 해소하지 않는다.
- 실제 바이너리와 호출자가 소유한 HTTP 503 서버로 내장 Chromium 게이트를 확장했다. 기존 producer는 `unexpected_status` 결과에도 `stage_timing`을 첨부하지만 닫힌 소비자 계약은 healthy HTTP(S)에서만 허용하여 화면이 `error`가 됐다. 첫 시도는 ready 대기 timeout, 후속 상태 판별로 같은 거부를 직접 확인했다. timeout을 늘리거나 관측값을 지운 fixture로 바꾸지 않았다.
- 실패 증거: `/home/piecer/.hermes/cache/scratch/checknetwork-roadmap-browser/checknetwork-embedded-h6fB85/receipt.json`, `/home/piecer/.hermes/cache/scratch/checknetwork-roadmap-browser/checknetwork-embedded-QYMxox/receipt.json`. 소유한 API 프로세스는 정상 종료했다.
- 선택 질문: 관측값 보존을 위한 Go/Web/Android 계약·테스트 동기화, 또는 Android 제외를 유지하며 실패 응답에서 계약 밖 timing 블록을 보내지 않는 producer 수정. 질문은 시간 내 응답이 없어 미결정이며 승인으로 취급하지 않는다. 별개 DNS 구현·리뷰는 계속할 수 있으나 P1 최종 gate 및 다음 우선순위 이행은 보류한다.

## P1 코드 통합 검증 (브라우저 수용과 별개)

- D-1 후보의 지정 소스 8개를 통합하고 후보와 모든 파일의 정확한 바이트 일치를 `cmp`로 확인했다. 실행 코드가 없다는 오래된 `analysis.go` 주석을 수정하고 API/운영 문서에 opt-in 설정, 추가 이름 전송, 공통 deadline, A-only 및 미지원 조건을 명시했다. 독립 DNS 리뷰는 아래 두 차단 결함으로 실패했다.
- 통합 부모 트리에서 `env --default-signal=HUP GOPROXY=off GOTOOLCHAIN=local npm_config_update_notifier=false npm_config_offline=true make test` 통과: CI 정책 29개, 모든 Go 패키지, Web runner 923개(실패·skip 0). `make build`, `go vet ./...`, DNS 양 패키지 `go test -race ... -run '^TestDNS' -count=1`, frontend `test:syntax`, `git diff --check`도 통과했다.
- `TestDNSConfiguredAPIWebWitness`는 소유한 loopback fixture를 사용한 설정 → 실제 DNS checker → Runner/API 직렬화 → Node Web parser 경로다. 공용 해석기/사용자 운영 환경을 진단한 증거는 아니다. 이 통과를 HTTP 503 Chromium 실패 해소나 D-1 전체 완료로 해석하지 않는다.
- 전체 test/build 실행 로그: `/home/piecer/.hermes/cache/terminal-output/out-1795943824-685233-48a0.log`. SIGHUP 상속 보정은 해당 실행에만 적용했고 제품 테스트를 약화하지 않았다. Android 앱 gate·원격 발행·운영 재배포·커밋은 수행하지 않았다.

## DNS 독립 리뷰 차단 및 수정 중

- DNS-1: 실제 UDP 응답에 정상 A 하나와 손상된 두 번째 answer를 넣으면 Go resolver가 일부 주소와 nil error를 반환한다. 후보는 이를 완전한 집합으로 취급해 잘못된 divergence를 만든다. `StrictErrors`만으로 전체 패킷 완전성을 보장할 수 없다.
- DNS-2: 기준 해석기의 custom Dial을 지정해도 `localhost`가 hosts 경로에서 해석되어 기준 endpoint에는 질의가 없고 `match=true`가 된다. 기준 DNS가 답했다는 증거가 아니다.
- 부모에서도 `/home/piecer/.hermes/cache/scratch/dns-adversarial-probe.go`를 변경 없이 실행해 두 결함을 재현했다. 첫 결과는 `PARTIAL_LOOKUP answers=[8.8.8.9] error=<nil>`와 잘못된 comparable divergence, 둘째는 `reference_queries=0`과 match였다. 리뷰를 단순 의견으로 보류하거나 기존 통과 테스트로 기각하지 않았다.
- 원래 격리 DNS 작업 트리에서 실제 malformed-packet 및 hosts-name 회귀 테스트를 추가하여 수정 중이다. 양 DNS 비교 경로의 완전성, 기준 DNS-only 증거, 공통 deadline과 기존 opt-in/privacy 경계를 함께 재검증한다. 아직 수정본 통합이나 독립 재수용은 하지 않았다.

### DNS 수정 후보 재검증

- 격리 후보는 기준 해석기를 hosts/search와 분리한 DNS-only UDP 조회로 바꾸고, 시스템 비교의 native transport 앞에도 전체 메시지 검증을 추가했다. malformed packet·잘못된 질문/소유자·CNAME chain·section/RDATA·원시 응답 상한·취소/제한시간·TCP framing 회귀 테스트를 포함한다. 원래 기본 DNS 조회는 변경하지 않았다.
- 부모가 후보에서 기존 adversarial probe를 변경 없이 재실행했다. partial packet은 오류 및 `gap_side=reference`, localhost는 실제 기준 조회와 `127.0.0.1` 대 `8.8.8.8`의 비교로 바뀌었다. 후보의 두 패키지 `go test ... -run '^TestDNS' -count=1`도 통과했다.
- 새 parser/transport 전체는 별도 독립 재리뷰에서 차단 사항 없이 통과했다. 기준 UDP TC, 미지원 RDATA/DNSSEC 및 시스템 search-name 대체는 명시적 gap이며, 기준 TCP fallback이나 추가 레코드 지원 완료를 주장하지 않는다.

### DNS 수정 통합 및 fresh 검증

- 독립 리뷰 보고서: `/home/piecer/.hermes/cache/scratch/dns-independent-review-v6p0vufd/review-report.json`. 소스 manifest 10개를 실제 SHA256로 다시 대조한 뒤 수정 3개와 새 wire 구현/테스트 2개를 통합하고, 부모의 DNS 소스 10개 모두 리뷰 후보와 `cmp` 일치를 확인했다. 초기 통합 준비에서 main.go의 텍스트 도구 출력 재구성 해시가 일치하지 않아 쓰기 전에 중단했고, 실제 파일 SHA256와 기존 부모 파일의 동일성을 확인했다. 해당 파일을 재작성하지 않았다.
- 부모에서 원래 악성 패킷/localhost probe를 변경 없이 재실행해 두 결함 해소를 확인했다. 독립 리뷰의 추가 패킷 변형·endpoint origin·retry latch·공통 deadline·취소·TCP framing 검증도 통과했다. 비협조적 주입 Dial의 취소 후 늦은 반환에는 Write 시도 관측이 남았지만 연결 종료를 확인했고 실제 전송이나 성공 오판은 입증되지 않았다. 이 비차단 제안은 기존 cooperative callback 한계로 기록하며 수정했다고 주장하지 않는다.
- 최종 코드에서 부모 canonical `make test`, `make web-test-syntax`, `make vet`, `make build`, `git diff --check` 통과. CI 정책 29개, Web 923개(실패/skip 0), Go 전 패키지를 확인했다. 별도로 `go test -race ./... -count=1` 전 패키지 통과. 실행에만 SIGHUP 기본값 복구, `GOPROXY=off`, `GOTOOLCHAIN=local`, npm offline/update-notifier 비활성을 적용했다.
- canonical 로그: `/home/piecer/.hermes/cache/scratch/checknetwork-p1-integrated-gates-zhRb2p.log`; 전체 race 로그: `/home/piecer/.hermes/cache/scratch/checknetwork-p1-integrated-race-O0IO64.log`.
- 남은 차단: 실제 HTTP 503 응답의 `stage_timing` 계약 충돌 및 Android 수정 범위 선택. P1 전체 완료나 P2/P3 착수로 표시하지 않는다. 기존 Chromium 실패 기록은 유지하며 이번 통과에 포함하지 않는다. 변경은 커밋·원격 반영 없이 작업 트리에 남긴다.

## HTTP 실패 관측값 보존 — 승인 후 실행

- 사용자가 1번 방안(관측값 보존)을 승인했다. Android 보류는 이번 report 계약 수정·검증에 한해서만 해제한다. Android UI/신규 기능/기기 배포, 커밋 및 원격 발행은 범위에 추가하지 않는다.
- 허용 범위는 HTTP/HTTPS의 정상 응답 또는 `unreachable` + `unexpected_status` 응답에 있는 기존 유효한 `stage_timing`이다. timeout/cancel/TLS 실패 등 관측을 publish하지 않는 경로까지 일괄 허용하지 않는다. 측정된 0과 미관측 omission, 기존 필드/수치 상한과 malformed-present 거부를 유지한다.
- Go registry/analysis와 Web, Android parser를 동기화하고 공통 exact-byte 생산자 corpus를 양 소비자가 직접 읽는다. 실제 소유 HTTP 503 endpoint의 Go API → Chromium 경로에서 timing 보존·coverage 및 ko/en 1440/375 화면을 재검증한다. Android는 debug/release tests, lint, assemble로 검증하며 실제 기기 acceptance와 구분한다.

### Go/Web 통합 및 Android 빌드 선행 차단

- 통합 도구의 승인 만료로 실행하지 않은 변경은 재시도하지 않고 보존했다. 사용자가 소스 통합과 고정 Android 의존성 다운로드를 모두 명시 승인한 뒤 지정한 Go/Web 8개 및 Android 회귀 테스트 2개를 부모에 통합하고 원본과 바이트 일치를 확인했다. production Android parser는 behavioral RED 전이라 아직 변경하지 않았다.
- Go/Web의 허용 predicate는 HTTP/HTTPS의 healthy+빈 code 또는 unreachable+unexpected_status로 한정한다. `http.go`의 원래 측정은 바꾸지 않았다. 공통 corpus는 정확한 API wire bytes 86개(수용 35, 거부 51)이며 Android 테스트는 fixture가 실제 생성된 이후 통합했다. Android 실행 전 차단을 TDD RED나 parser 통과로 표시하지 않는다.
- 실제 소유 HTTP 503 endpoint → Go API → Chromium gate 통과: 1440/375, ko/en에서 측정값과 coverage를 보존하고 ready 보고서를 표시했다. 관측 0과 connection 재사용 시 connect omission도 보존했다. receipt와 응답 JSON: `/home/piecer/.hermes/cache/scratch/checknetwork-timing-browser-green/checknetwork-embedded-HBkihF/`. 이 기능적 통과는 모바일 요약의 좁은 다중 열에 긴 관측 위치 문구가 세로로 몰리는 시각적 문제까지 해소한 것은 아니다. screenshot 직접 검토에서 확인했으며 UX 완료로 표시하지 않는다.
- 통합 canonical test/syntax/vet/build 및 diff check 통과: Web 926개, 실패/skip 0. 전체 uncached Go race도 통과했다. 로그: `/home/piecer/.hermes/cache/scratch/checknetwork-timing-integrated-gates-WiMvyc.log`, `/home/piecer/.hermes/cache/scratch/checknetwork-timing-integrated-race-HwfU2H.log`. Go/Web 독립 계약 리뷰도 차단 사항 없이 통과했다. 리뷰어는 독립 생성한 897개 JSON case를 Web의 raw-response/direct 경계 및 Go 분석에 적용해 같은 수용·거부와 timing coverage를 검증했다. 보고서: `/home/piecer/.hermes/cache/scratch/http-timing-independent-brorhy/review.json`. Android와 시각적 UX는 이 통과에 포함하지 않는다. 직접 객체의 non-enumerable extra data property 생략은 기준 HEAD에도 있는 JSON으로 표현 불가능한 동작으로 분리했으며 새 wire 결함으로 취급하지 않았다.
- Android wrapper/environment 검증 후 승인된 online 실행에서 고정 AGP 9.5.2가 Build Tools 36을 요구하여 설치했다. 빌드 설정 자체는 바꾸지 않았다. 이후 `:app:checkDebugAarMetadata`가 core 1.19.1의 compileSdk 37 이상 요구와 현재 compileSdk 35의 충돌로 실패했다. 테스트 본문은 실행되지 않았으며 이전 XML을 이번 실행 증거로 쓰지 않는다.
- compileSdk를 37로 올리고 AGP가 요구한 Build Tools 36을 설정에 맞추는 최소 수정은 별도 승인 요청 후 답변 대기다. minSdk/targetSdk/의존성 버전 변경, AAR metadata 검사 우회는 하지 않는다. 이전 작업자의 `--offline` wrapper 실행 중 Gradle 본체 다운로드는 당시 no-install 지시와 다른 실행이었다는 기록도 유지한다. 이후 다운로드 승인으로 과거 실행 예외를 소급해서 지우지 않는다.

### 최소 빌드 설정 승인 후

- 사용자가 최소 빌드 설정 수정을 승인했다. compileSdk 37 / Build Tools 36.0.0을 적용하고 실제 SDK package `platforms;android-37.0` 설치를 확인했다. minSdk 26, targetSdk 35 및 고정 의존성 버전은 유지했다. canonical Make 자동 탐색·환경 검사·CI 설치와 현재 설정 문서도 같은 package로 맞췄다. bootstrap 및 CI pin 테스트의 RED→GREEN, 명시 환경변수 없이 `make android-env` 통과를 확인했다.
- 테스트 컴파일을 막던 기존 presentation enum switch 누락을 명시적 세 case로 복구한 뒤, Android 실제 파서가 unexpected_status timing 및 공통 corpus를 거부하는 behavioral RED를 확보했다. 기존 enum count 23/현재 26 불일치도 함께 관측했다. RED XML 보존: `/home/piecer/.hermes/cache/scratch/checknetwork-android-timing-red-QVsOFl/test-results.tar`.
- Android parser의 timing 허용 predicate를 Go/Web과 동일하게 수정했다. focused parser/corpus/presentation 11개가 debug/release 각각 통과했다. 그 후 전체 `make android-check`의 debug 771개 중 기존 fixture generator/contract pin 관련 6개가 실패했다. 로그 `/home/piecer/.hermes/cache/scratch/checknetwork-android-full-4rsBtV.log`. 해당 실패는 별도 수정 중이며 focused 통과를 전체 Android 완료로 표시하지 않는다.
- 모바일 요약의 장문 열 폭은 실제 375px 브라우저에서 약 42px, 높이 365px로 RED를 재현했다. 요약에만 적용되는 mobile grid로 긴 두 항목을 전체 폭으로 표시하도록 수정했다. ko/en desktop/mobile 전체 gate와 캡처 직접 검토에서 해당 세로 압축을 해소했다. 증거: `/home/piecer/.hermes/cache/scratch/checknetwork-summary-red/checknetwork-embedded-iEZJP7/`, `/home/piecer/.hermes/cache/scratch/checknetwork-summary-green/checknetwork-embedded-siuWCG/`. 전체 P1 UX 완료를 뜻하지는 않는다.

### 승인 범위 최종 통합 검증 — 2026-11-30

- 위 Android 실패 6건은 source-bound fixture 생성·oracle·hash pin 정렬과 닫힌 terminal shape의 빈 details 거부로 수정했다. Go producer freshness를 확인한 뒤 presentation fixture SHA pin을 갱신했으며 fixture 자체와 기존 negative assertion은 유지했다. DNS/TCP legacy 및 취소 traceroute의 기존 예외는 이번에 확장하지 않았다. 회귀 RED와 XML: `/home/piecer/.hermes/cache/scratch/android-parser-contract-red-qmktai_y/`.
- Gradle 9.9.2의 실제 metadata pair(`output-events.bin`, `results-generic.bin`) 때문에 기존 결과 검증기가 실패한 원인도 확인했다. 설치된 JAR의 writer/reader 구현과 실제 파일을 대조하여 기존 3파일 또는 새 2파일의 완전한 집합만 허용한다. 미완료 임시 파일, 혼합/누락/알 수 없는 파일, symlink/FIFO/하위 디렉터리 및 용량 초과는 계속 거부한다. XML만 테스트 증거로 집계하며 86개 회귀 case가 통과했다. 수정 전후 생성 결과 94파일 보존 증거: `/home/piecer/.hermes/cache/scratch/android-metadata-guard-4jkwxcgn/`.
- 부모 fresh `make android-check` 전체 통과: debug/release 각각 45 suites, 773 tests, 실패/error/skip 0을 XML testcase 수와 다시 대조했다. lint 및 debug/release assemble도 통과했다. lint 경고는 debug 35/release 33개이며 Gradle 10 호환 deprecation 경고도 남는다. 경고가 없다고 주장하지 않는다. 로그: `/home/piecer/.hermes/cache/scratch/checknetwork-final-android-check-7Jnzw1.log`.
- 부모 fresh `make test`, `make web-test-syntax`, `make vet`, `make build`, metadata verifier 회귀 및 `make web-test-embedded-browser`와 diff check가 모두 통과했다. CI 정책 29개, Web 926개(실패/skip 0). 실제 소유 HTTP 503 endpoint → Go API → Chromium에서 1440/375와 ko/en 모두 timing 보존·ready 화면·모바일 장문 가독성 assertion을 통과했다. topology/geo 화면은 별도의 producer fixture replay이며 실제 traceroute/지리 서비스 실행 증거로 확대하지 않는다. 통합 로그: `/home/piecer/.hermes/cache/scratch/checknetwork-final-integrated-RTemUU.log`; browser receipt/캡처: `/home/piecer/.hermes/cache/scratch/checknetwork-final-browser/checknetwork-embedded-oQ1f64/`.
- 전체 uncached Go race 통과 로그: `/home/piecer/.hermes/cache/scratch/checknetwork-final-go-race-SzVu9t.log`. 이 실행 이후 Go 제품 코드는 변경하지 않았다.
- 독립 Android parser/SDK 리뷰에서 새 blocker는 없었다. timing exact-byte corpus 86개(수용 35/거부 51), producer freshness, Web 90개 및 별도 231개 terminal-shape 검사와 override 거부를 검증했다. 다만 기존 `traceroute/unreachable/cancelled/details:{}`는 Android 수용/Web 거부이고, `traceroute/unreachable/timeout/details:{}`는 Web 수용/Android 거부임을 재현했다. 기존 HEAD에도 있는 차이이므로 이번 timing 계약 수용과 구분하고 전체 Web/Android parity를 주장하지 않는다.
- metadata 검증기 독립 리뷰도 blocker 없이 통과했다. 기존 86개 회귀 외에 파일명 부분집합·변형·symlink root 등 78개 독립 control을 통과했고, 부분집합 허용/용량 제한 제거/symlink 추적의 세 mutation은 모두 기존 회귀에서 실패했다. XML 해석·identity·집계 함수는 HEAD와 AST가 같음을 확인했다. 독립 receipt와 mutation 증거: `/home/piecer/.hermes/cache/scratch/android-guard-independent.tXfhEL/`. 이 리뷰는 Gradle을 재실행하지 않았으며 실제 Android 전체 실행 증거는 위 부모 canonical gate다.
- APK는 `android/app/build/outputs/apk/debug/app-debug.apk`, `android/app/build/outputs/apk/release/app-release-unsigned.apk`에 생성됐다. release는 unsigned이며 실제 기기 설치/실행·서명·배포는 수행하지 않았다. 커밋·push 없이 작업 트리에 유지한다. P1의 D-1/U-2 전체 잔여 및 U-1 릴리스 조건, P2/P3는 이 제한된 수용과 별개다.
