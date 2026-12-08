# 현재 프로젝트 검토 및 개선 계획

> 상태: 2026-12-08, A–D 구현은 PR #27로 main에 반영됐고 병합 후 SHA `2f20f9b11ce63acd80f0d0d96c8474d210f47cfa`의 hosted non-PR CI까지 수용했다. E/GATE-01은 main 보호 설정·REST/GraphQL 재조회와, 이후 별도 승인된 관리자 강제 정책의 실제 실패 PR 병합 차단 시험까지 완료했다. 일반 권한 계정의 정책 시험·성공 PR 수용, 최종 SHA의 릴리스·배포·실기기/시험망 검증과 F 선택 기능은 아직 미수행이며 별도 승인·환경이 필요하다. 아래 과거 단계의 로컬-only 기록은 당시 이력으로 보존하며, 후속 실행은 §9 마지막 갱신을 따른다.
> 실행 원칙: 항목별 RED → 최소 수정 → GREEN → 독립 검토. 서로 다른 제품 결함을 한 번의 대규모 리팩터링으로 묶지 않는다.

## 1. 목표와 기준점

**목표:** 현재 구현에서 재현한 데이터 손실·잘못된 진단·사용성 문제를 우선 수정하고, CI 성공과 실제 배포/기기 수용 검증 사이의 공백을 구분해 닫는다.

**구조:** 기존 Go API/진단 생산자, Web ESM/Canvas, Android Java/JNI 구조와 폐쇄형 보고서 계약을 유지한다. 새로운 플랫폼이나 화면 대체물을 만들지 않고 실제 입력 → 생산자 → 응답 → 화면/내보내기 경로를 수리한다.

**검토 기준:** 2026-12-07, `main`, commit `1e4376281caadd5cddba9a07274d0776fb5c10ff`, tree `4736110097bfe161d8a37bbca59933afd9fef5d6`. 감사 시작과 최종 소스 확인 시 tracked 작업 트리는 clean이었다. 아래 초기 감사/수정 계약의 코드 위치는 이 기준점의 줄 번호다. §2의 상태 표와 §8은 초기 감사 이력이며 현재 진행 상태는 §9의 승인된 실행 기록을 따른다.

- 저장소의 루트 Markdown 진입 문서 한도는 `backend/diagnostic/documentation_contract_test.go:34-40`에 있다. 이를 완화하거나 기존 문서를 이동하지 않고 요청한 `PLAN.md`를 `docs/PLAN.md`에 둔다.
- 현재 소스에서 P0 결함은 확인하지 못했다. 이는 전체 보안·운영 환경의 무결함 보증이 아니다.
- 초기 감사 기준 SHA의 CI가 실패 중인 것은 아니었다. 동일 SHA의 GitHub CI run `47825175394`에서 Quick, Full, Security, Minimum Go, CI required가 모두 success임을 조회했다. 이 결과는 아래 신규 경계 사례나 production release gate의 성공을 뜻하지 않는다.
- 기존 구현을 재구현 과제로 잡지 않는다: 내장 Web, strict full/compact 계약, SSRF 재검증, admission/응답 상한, Android 로컬 진단·native traceroute, 폼 안내·draft 보존, route 비교, rich 2D/3D 그래프, Unknown 접기, 오프라인 Geo 지도는 이미 있다. 이전 Android 숫자 주소의 DNS fallback 및 CI NDK 선택 문제도 현재 코드에서 다시 미해결로 분류하지 않는다.

### 근거 등급

| 등급 | 의미 | 이번 검토의 예 |
|---|---|---|
| 실행 재현 | 실제 제품 함수/handler를 주입 의존성으로 실행 | Go handler→checker→analysis→JSON, Web `createApp`/native jsdom Storage |
| 소스 추출 재현 | 원문 메서드를 별도 harness에서 실행 | Android greeting/line/deadline 메서드; Android 런타임 검증은 아님 |
| 정적·artifact 확인 | 실행 경로와 고정 artifact/공식 규약을 대조 | nginx 실행 파일 inventory, Android inset 처리 부재 |
| 수용 공백 | 구현 부재나 재현 결함이 아니라 아직 증명하지 않은 환경 | 실기기, 서명 APK 배포, 브라우저 pixels, hosted release |

## 2. 우선순위와 작업 목록

P1은 데이터 보존 또는 릴리스/병합 통제에 우선 대응할 항목, P2는 도달 가능한 진단·요청·표시 오류 또는 중요한 검증 공백, P3는 국소 접근성·문서 정합성이다. 관리자·실기기 작업은 제품 결함과 별도 완료 상태를 갖는다.

**초기 감사 상태(2026-12-07):** 아래 미착수/승인 필요 표기는 원래 계획의 기준선이다. 이미 통합한 항목을 다시 미해결로 분류하지 않으며, 현재 상태는 §9에서 갱신한다.

| ID | 우선순위 | 분류 | 개선 내용 | 초기 상태 |
|---|---|---|---|---|
| REL-01 | P1 | artifact 확인 | nginx에 없는 `wget`을 호출하는 Web health/release smoke | 미착수 |
| WEB-01 | P1 | 실행 재현 | 저장 실패가 기존 IP 라벨을 삭제하거나 저장 성공으로 표시 | 미착수 |
| GATE-01 | P1 | 운영 설정 공백 | `main`의 CI 필수 상태가 실제 병합 보호로 강제되지 않음 | 관리자 승인 필요 |
| API-01 | P2 | 실행 재현 | redirect 중간 body 시간을 TTFB로 합산해 느린 서버 오판 | 미착수 |
| API-02 | P2 | 실행 재현 | 느린 샘플이 전체 window를 소모하고 이전 관측까지 소거 | 미착수 |
| WEB-02 | P2 | 실행 재현 | 최대 대상 입력폼과 최대 보고서 조합에서 유효 보고서 소실 | 미착수 |
| WEB-03 | P2 | 실행 재현 | 숨긴 HTTP 상태 입력의 native validation이 DNS/TCP 제출 차단 | 미착수 |
| PROTO-01 | P2 | Go 실행/Android 소스 추출 재현 | Go와 Android 모두 정상 서비스 인사말 일부를 오판 | 미착수 |
| AND-01 | P2 | 소스·플랫폼 규약 확인 | target API 35 화면의 system bar/cutout inset 처리 누락 | 미착수; 기기 확인 필요 |
| GATE-02 | P2 | 자동 수용 공백 | PR Android gate 및 필수 real-browser 경로 부족 | 미착수 |
| WEB-04 | P3 | 실행 재현 | Geo 보충 IP 선택 시 키보드 focus가 BODY로 이동 | 미착수 |
| DOC-01 | P3 | 문서·소스 대조 | 과거 pending 기록과 현재 CI/Gradle 결과 구조 설명 혼재 | 미착수 |

## 3. 확인된 제품 결함과 수정 계약

### REL-01 — Web 실행 이미지와 health/release 명령 일치

- 근거: `frontend/Dockerfile:2-34`, `compose.yaml:53-54`, `scripts/verify-release.sh:491-509`, `cmd/checknetwork-api/operations_contract_test.go:336-343`.
- 확인: 고정 nginx의 index → linux/amd64 manifest → config → 전체 layer digest/diffID를 검증했다. 저장소 `scripts/verify_web_archive.py`의 pin과 일치한다. layer에 `wget` 실행 파일이 없고 `usr/bin/curl`은 있으며 entrypoint에서도 wget을 설치하지 않는다. 이번 감사에서는 컨테이너를 시작하지 않았다.
- 영향: opt-in standalone Web health와 production release smoke가 이미지에 없는 명령에 의존한다. 기본 내장 Web 전체가 중단된다고 확대하지 않는다.
- 수정: Web 경로만 이미지에 있는 curl로 바꾼다. HTTP 오류를 실패시키고 connection/전체 timeout을 유지하며 served bytes는 기존 SHA 비교로 확인한다. API Alpine의 wget 경로는 그대로 유지한다. Dockerfile/Compose/release script와 hardcoded 계약을 같은 변경 단위로 맞춘다.
- RED: 실제 pinned nginx에서 현재 Web health 명령의 실행 실패를 invocation-owned loopback container로 확인한다. Docker 부재를 성공/skip으로 처리하지 않는다.
- GREEN: 실제 health 명령, 정적 자산 served-byte 비교, 기존 archive verifier와 production `make verify-release-real REVISION=<승인된 exact SHA>`가 통과한다. Borrowed base·기존 container/network는 불변이어야 한다. Derived archive offline 검증과 borrowed-base smoke를 구분하고 derived archive를 daemon에 load하는 우회는 금지한다.
- 예상 변경: 위 파일과 `frontend/docker.test.js`, release 관련 회귀. Archive parsing 안전 경계를 느슨하게 만들 필요는 없다.

### WEB-01 — 유효한 라벨 보존과 저장 결과의 진실성

- 근거: `frontend/app.js:911-949`, `frontend/app.js:1792-1796`, `frontend/app.js:1834-1836`.
- 재현: native jsdom Storage quota에서 유효한 기존 alias를 읽은 뒤 optional note를 보충하는 rewrite만 실패시켰다. 같은 catch가 이를 잘못된 데이터로 처리해 저장값을 `[]`로 덮어썼다. 별도 수동 저장은 실제 storage가 빈 상태인데 메모리 row와 “저장했습니다” 문구를 남기고 입력을 지웠다.
- 우선순위 이유: 화면 오류뿐 아니라 이미 저장한 사용자 주석의 영구 손실이 가능하므로 P1로 둔다.
- 수정 계약: parse/validation 실패와 persistence 실패를 분리한다. 유효한 기존 storage는 rewrite 실패 시 그대로 둔다. 생성·수정·삭제·import는 durable write 성공 전 기존 확정 메모리 상태와 성공 메시지를 commit하지 않는다. 실패하면 사용자의 편집/import 입력을 재시도할 수 있게 유지하고 저장 실패를 표시한다. 시작 시 normalization write 실패는 기존 bytes를 보존한 채 경고와 유효한 읽기 결과를 제공한다.
- RED/GREEN: `frontend/label-integrity.test.js` 및 `frontend/dom.test.js`에 실제 quota 기반 normalization 성장, create/update/delete/import 실패를 추가한다. 이전 저장 keyset과 reload 결과가 불변이고 실패 후 성공 재시도가 가능해야 한다. 최대 라벨 한도, 기존 key 보존, generation fencing은 유지한다.
- 실제 브라우저: native storage failure/새로고침을 별도 검증한다. 예외를 잡았다는 사실만으로 저장 성공을 주장하지 않는다.

### API-01 — HTTP 단계별 시간의 exchange 소유권

- 근거: `backend/diagnostic/http_stage_timing.go:68-88`, `backend/diagnostic/http.go:114-139`, `backend/diagnostic/http.go:175-180`, `backend/diagnostic/analysis.go:127-143`.
- 재현: 실제 handler와 HTTPChecker에 fake clock/RoundTripper를 연결해 302 → 200을 수행했다. 각 응답 TTFB는 10ms, 중간 응답 body drain만 1200ms인데 wire `ttfb_ms=1220`과 `http_slow_server_response`가 생성됐다. 최초 start를 유지한 채 나중 complete가 duration을 덮어쓰는 것이 원인이다. 외부 서버 지연 관측이 아니다.
- 선택한 계약: 최종 응답을 만든 HTTP exchange의 단계별 관측만 보고한다. 중간 redirect body·다음 요청 준비는 TTFB가 아니다. 재사용 연결의 DNS/connect 등 관측하지 않은 단계는 생략한다. 병렬/실패 dial은 선택된 성공 연결의 대응 이벤트와 묶고 최초 실패 start와 이후 성공 done을 섞지 않는다.
- RED/GREEN: `backend/diagnostic/http_stage_timing_test.go`, `backend/api/http_stage_timing_fixture_test.go`에 중간 body 지연 회귀를 둔다. 위 fixture의 최종 TTFB는 10ms이고 slow-server finding이 없어야 한다. 동일/다른 host redirect, connection reuse, 실패 후 성공 dial, 단일 응답, redirect limit·TLS downgrade도 유지한다.
- wire 구조를 바꾸지 않는다. 새 fixture가 필요하면 실제 Go producer/serializer에서 생성하고 Web/Android strict parser에 동일 bytes를 통과시킨다.

### API-02 — 전체 window와 개별 샘플 deadline 분리

- 근거: `backend/diagnostic/runner.go:326-367`, `backend/diagnostic/runner.go:441-497`, `backend/diagnostic/tcp.go:20-34`, `backend/diagnostic/runner_test.go:802-835`.
- 재현: 실제 API/TCPChecker에서 `timeout_ms=100`, `samples=3`으로 첫 연결은 성공, 다음 연결은 전달받은 context 만료까지 대기하게 했다. 각 호출에 같은 약 300ms window가 전달되어 마지막 호출은 이미 만료된 context를 받았다. 최종 응답은 details 없는 timeout으로 바뀌어 첫 성공과 sample_stats도 사라졌다.
- 기존 수정과 구분: `timeout × samples` 전체 window와 RequestBudget 배수 계산은 이미 구현되어 있다. 이를 다시 만들거나 전체 timeout을 늘리는 작업이 아니다.
- 수정 계약: 각 실제 샘플은 `timeout_ms` 이하의 child deadline을 갖고, 전체 target/report 상한은 별도로 유지한다. 샘플 자체 timeout은 완료한 실패 관측으로 집계하며 전체 report/parent/supervisor 취소와 구별한다. 취소된 context로 남은 호출을 형식적으로 실행해 관측 수를 채우지 않는다. 비협조 checker가 돌아오기 전에는 lease를 회수하지 않는다. generic cancelled 결과의 기존 closed-detail 규칙과 취소 우선순위는 유지한다.
- RED/GREEN: 위 재현에서 마지막 연결은 살아 있는 context로 실행되고 `count=3`, `successes=2`, `failures=1`이 보존되어야 한다. 모든 샘플 timeout, 마지막 샘플 timeout, 전체 parent 취소, 비협조 checker, samples 생략을 구분한다. 전체 report deadline 전에 반환한 샘플 timeout의 집계를 terminal arbitration이 소거하지 않아야 한다.
- 예상 변경: `backend/diagnostic/runner.go`, `backend/diagnostic/runner_test.go`, 실제 API sampling 회귀. 기존 window 검사는 aggregate envelope와 각 child deadline을 따로 단언하도록 고친다. sample_stats 의미나 허용 result shape 변경이 불가피하면 producer registry/fixture 및 양 client parity를 먼저 닫고 임의의 새 상태를 추가하지 않는다.

### WEB-02 — 지원 입력과 최대 보고서의 합성 DOM 예산

- 근거: `frontend/app.js:704-717`, `frontend/app.js:1550-1568`, `frontend/dom.test.js:1742-1762`, `testdata/maximum-analysis-report.json`.
- 재현: 실제 입력 row를 허용 최대 20개로 채우고 기존 producer 최대 분석 fixture를 전달하면 parser는 수용하지만 합성 presentation 후보가 document 예산에 들어가지 않아 게시 전에 거부된다. 실제 mounted DOM이 상한을 초과했다는 뜻은 아니다. `unsupported_presentation_contract`, report owner 제거, 다운로드 비활성으로 끝난다. 기존 최대-report 검사는 기본 입력폼을 사용해 이 조합을 놓친다.
- 수정 계약: 실제 입력폼/다른 mounted 영역을 먼저 예산에 포함하고 finding/evidence 표시를 bounded pagination으로 계획한다. 전역 1,200-element 상한을 올리지 않는다. 현재 owner의 schema-valid 보고서는 표현 용량 부족만으로 폐기하지 않고 제한 상태와 내보내기를 제공한다. malformed/contradictory report는 여전히 fail closed하며 이 예외로 다운로드를 허용하지 않는다.
- RED/GREEN: 최대 입력폼 × 최대 producer fixture에서 report/export 유지, 모든 finding의 bounded 탐색 가능, evidence panel 전환 및 화면 왕복 후에도 전역 DOM 상한과 owner fencing을 만족한다. 입력 변경·후속 요청·취소 뒤 이전 report export는 계속 금지한다.
- 예상 변경: `frontend/app.js`, 필요 시 `frontend/state.js`, `frontend/dom.test.js`, 브라우저 수용 회귀. 화면용 축약을 raw report 삭제로 구현하지 않는다.

### WEB-03 — 비활성 옵션의 native validation 제거

- 근거: `frontend/app.js:820-833`, `frontend/app.js:902-907`, `frontend/index.html:204-209`.
- 재현: HTTP expected status에 600을 입력하고 DNS로 바꾸면 input은 hidden이지만 disabled가 아니어서 `willValidate=true`, `rangeOverflow=true`다. 실제 `form.requestSubmit()`은 fetch를 발생시키지 않는다. 숨은 값을 200으로 바꾸면 제출된다. synthetic submit event만 발생시키는 검사는 이 오류를 놓친다.
- 수정: HTTP/HTTPS가 아닌 kind에서는 expected-status input을 disable하고 다시 HTTP/HTTPS로 돌아오면 enable한다. 비활성 draft는 보존하되 payload에서 계속 제외한다.
- RED/GREEN: `frontend/dom.test.js`에서 native `requestSubmit()`으로 99/600 → DNS/TCP 전환은 정상 제출, HTTP 복귀 시 invalid 값은 다시 차단됨을 확인한다. 실제 Chromium에서 버튼/Enter 제출과 오류 focus도 확인한다.

### PROTO-01 — Go/Android 서비스 인사말 규약의 공동 수정

- 근거: `backend/diagnostic/service.go:128-205`, `android/app/src/main/java/com/checknetwork/app/network/LocalProbeTransport.java:244-265`, 같은 파일 `:344-351`.
- 재현: Go는 실제 ServiceChecker/API와 in-memory `net.Pipe`, Android는 production 메서드와 byte-identical한 추출 harness로 확인했다. lowercase/mixed-case IMAP OK/PREAUTH, 마지막 행이 bare `220`인 SMTP multiline greeting, SSH `1.99`의 CRLF/LF 식별문이 정상 범위인데 `service_greeting_unverified`가 된다. 정상·부정 대조군도 함께 확인했다. Android socket/TLS 실실행을 주장하지 않는다.
- 공식 근거: RFC 9051 §9의 case-insensitive grammar, RFC 5321 §4.2의 220 reply grammar, RFC 4253 §5.1의 SSH 1.99 호환 식별과 line ending. 공식 원문과 source binding은 감사 증거에 보존했다.
- 수정 계약: IMAP atom은 ASCII case-insensitive + exact delimiter, SMTP terminal은 `220`과 유효한 text 형태를 수용한다. SSH 1.99를 2.0 호환으로 인식하고 해당 protocol line ending을 처리하되 HTTP/SMTP framing까지 LF 허용으로 풀지 않는다. SSH 1.0, OKAY/BYE/221 등 부정 입력은 계속 거부한다.
- 공통 불변식: client greeting write 없음, aggregate/line/count/deadline 상한 유지, SSH 식별 길이는 실제 line ending을 포함해 검사, 확인 범위는 여전히 server greeting이지 인증/로그인 성공이 아니다.
- RED/GREEN: `backend/diagnostic/service_test.go`, `android/app/src/test/java/com/checknetwork/app/network/LocalProbeGreetingTest.java`에 같은 grammar corpus를 추가한다. Go 실제 API와 Android 실제 local transport → serialization → ReportParser에서 판정 parity를 확인한다. IMAPS/SMTPS의 certificate/hostname 검증 후 greeting, exact/+1 크기와 timeout/cancel도 보존한다.

### AND-01 — Android system bar/cutout safe area

- 근거: `android/app/build.gradle.kts:92-97`, `android/app/src/main/java/com/checknetwork/app/MainActivity.java:114-132`, `android/app/src/main/res/layout/activity_main.xml:2-3`, `android/app/src/main/res/values/styles.xml:3-7`.
- 확인: targetSdk 35인데 Activity에는 inset listener가 없고 root ScrollView 내부의 고정 20dp padding만 있다. Android Developers의 Android 15 behavior-change 규약상 edge-to-edge에서 system bar/cutout inset을 처리해야 한다. 실제 기기에서 가려진 pixels의 크기나 IME 동작은 이번 감사에서 측정하지 않았다.
- 수정 계약: root scroll의 원래 padding을 기준으로 system bars/display cutout의 각 방향 safe inset을 적용한다. 반복 dispatch에서 padding이 누적되지 않아야 한다. IME resize와 inset은 별도로 다루며 고정 padding 추가나 플랫폼 opt-out으로 덮지 않는다.
- RED/GREEN: 실제 Activity에 비대칭 top/bottom/cutout inset과 반복 dispatch를 주입한다. 첫/마지막 control의 안전 위치와 스크롤 도달성을 확인한다. `FormUsabilityLayoutTest.java` 등 기존 폼 회귀는 유지하고 inset 전용 Activity 검사는 신규 파일로 분리한다.
- 기기 수용: API 26 회귀와 API 35 gesture/3-button, portrait/landscape cutout, keyboard 열림/닫힘, 큰 글꼴의 보고서 공유를 구분해 기록한다. host PASS만으로 이 항목의 device 칸을 닫지 않는다.

### WEB-04 — Geo selector의 focus 소유권 유지

- 근거: `frontend/app.js:1156-1158`, `frontend/app.js:1176-1181`, `frontend/app.js:1281-1284`, `frontend/ip-context-ui.test.js:27-50`.
- 재현: rich compact fixture로 Geo를 열고 보충 IP SELECT에 focus한 뒤 주소를 바꾸면 기존 control이 detach되고 `activeElement=BODY`가 된다. topology의 동등한 선택은 focus를 유지한다. 추가 fetch는 발생하지 않는다.
- 수정: 선택 변경 시 context selector를 불필요하게 remount하지 않는다. 교체가 필수면 동일한 current-owner 확인 후 후속 control에만 focus를 복구한다.
- RED/GREEN: `frontend/ip-context-ui.test.js`에 Geo 선택/focus 유지, 선택 identity, 암묵적 fetch 없음, stale callback이 successor focus를 빼앗지 않음을 추가한다. 실제 browser 키보드로 인접 query 버튼까지 이동 가능한지 확인한다.

## 4. CI·운영·문서 개선

### GATE-01 — 실제 병합 보호

- 2026-12-07 read-only GitHub API에서 `main.protected=false`, 상위 설정을 포함한 repository ruleset 목록은 비어 있었다. `docs/CI.md:81-85`도 관리자 활성화가 별도 작업임을 명시한다.
- 관리자 승인 후 `CI required`를 required check로 지정하고 up-to-date 요구, direct/force push·삭제 및 관리자 bypass 정책을 명시한다. 설정 변경 전후 API readback을 보존한다.
- 수용: 승인된 시험 PR의 실패 check 상태에서 일반 권한 merge가 거부되고, 성공 상태만 허용됨을 증명한다. 실제 정책 시험도 별도 승인 범위다. CI YAML 수정이나 초록 check만으로 보호 활성화를 완료 처리하지 않는다.

### GATE-02 — PR Android와 실제 브라우저의 필수 자동 수용

- 초기 감사 시 정책(기준 SHA): `.github/workflows/ci.yml:41-56,120-137`과 `scripts/ci-status.py`는 PR의 Full skip을 의도적으로 허용한다. Quick은 Android build/test를 실행하지 않는다. Full의 Web 부분도 `scripts/ci-inner.sh:32-46` 기준 Node/jsdom이며 Chromium을 실행하지 않는다. 이것은 당시 CI 고장이 아니라 당시 검증 범위다. D 후보의 변경된 현재 source 계약은 §9와 [CI 표](CI.md)에 따로 기록한다.
- 제안된 고정 event matrix: PR은 기존 Quick/Security/Minimum Go + 별도 Android PR job + Browser job 성공을 요구하고 Full skip만 허용한다. main push/merge_group/schedule/workflow_dispatch는 기존 Full + Browser 성공을 요구하고 Android PR job의 의도된 skip만 허용한다. 누락/실패/취소/unexpected skip은 `CI required`에서 실패한다.
- Android PR job은 기존 toolchain action의 `android: true`와 `make android-check`를 재사용한다. non-PR Full에 동일 작업을 중복 추가하지 않는다. JDK/NDK/CMake의 strict local override 검증은 유지한다.
- Browser job의 필수 범위는 기존 `make web-test-browser`와 `make web-test-embedded-browser`, 이번 Web 입력/저장/최대-report/focus 회귀다. Playwright/Chromium은 검토한 exact version/revision을 검증용으로 고정하고 production runtime에 끌어들이지 않는다. 설치 실패·timeout·missing receipt는 실패이며 screenshot/receipt는 성공과 실패 모두 보존한다.
- `frontend/browser-gates.cjs:42-46`의 실행 목록과 별도 browser scripts를 inventory로 대조한다. 빠진 Geo/route gate는 목적·필수/선택 여부를 명시하고 “모든 browser 검증”이라고 뭉뚱그리지 않는다. Fixture replay, 실제 Go-handler browser, 외부/배포 검증의 provenance를 나눈다.
- 예상 변경: `.github/workflows/ci.yml`, `scripts/ci-status.py`, `scripts/test_ci_status.py`, 관련 `scripts/test_ci_*.py`, `Makefile`, browser harness/검증 의존성. 기존 gate를 skip하거나 assertion을 약화하는 방식은 제외한다.
- 수용: 상태 조합 회귀와 `make ci-policy ci-workflows`, exact SHA의 실제 PR/non-PR job·artifact 확인. 기존 security와 최소 Go gate도 계속 필수다.

### DOC-01 — 현재 지원 범위와 과거 기록 분리

- 근거: `docs/TESTING.md:32-34,134-135,168-174`, `docs/CI.md:7-15`, `scripts/assert_android_test_results.py:22-34`, `.github/workflows/ci.yml:90-137`.
- Gradle binary companion 설명을 실제 verifier의 legacy 완전 집합/modern 완전 집합 허용과 맞춘다. 임의 subset/혼합 허용으로 바꾸지 않는다. 코드 주석의 과거 버전 숫자만으로 runtime 호환 결함을 주장하지 않는다.
- CI 표에 이미 필수인 Minimum Go를 반영한다. 과거 단계의 pending 문장은 당시 SHA/시점의 기록임을 명시하고 현재 상태와 분리한다. hosted Full 성공은 반영하되 production release·실기기·서명 배포까지 완료로 바꾸지 않는다.
- 테스트 inventory 숫자를 live 문서에 복제하지 않는다. XML/receipt가 실제 수량을 보유하고 live 문서는 검증 범위와 근거만 설명한다.
- 수용: 문서의 각 현재 주장과 실제 source/workflow가 일치하고 문서 계약이 통과한다. 역사적 기록과 과거 실패 증거는 삭제하지 않는다.

## 5. 구현 결함과 분리할 수용·기능·측정 과제

| 구분 | 필요한 작업 | 진입/완료 조건 |
|---|---|---|
| Android 배포 수용 | 실제 서명·minify된 배포 APK의 install/update, JNI, TLS 거부, 취소 후 재실행 | `android/app/build.gradle.kts:94-115`의 ABI/versionCode/release 설정과 `android/README.md`의 배포 준비를 대조. signing secret은 문서/저장소에 넣지 않음. monotonic versionCode와 exact APK hash를 고정한 뒤 API 26/35 및 배포 ABI별 증거 확보 |
| native traceroute 기기 수용 | rootless UDP error queue, controlled IPv4/IPv6 multihop, filtered reply, VPN·Wi-Fi/mobile 전환 | `trace_core.c`와 host JNI 검증을 유지. device/API/ABI/SELinux·APK hash·관측 datagram·취소 latency·successor health를 기록. host PASS를 OEM/kernel 지원으로 확대하지 않음 |
| 접근성·raw sharing | EN/KO, 320/360dp, 큰 글꼴, TalkBack/Switch Access, OEM IME/chooser, 실제 receiver descriptor·process restart·cleanup 실패 | 전달된 FileProvider URI를 실제 receiving app이 읽는 경로 검증. `RawShareRuntime.java:196-210`의 observed-expiry와 이미 열린 descriptor의 한계를 문서화하고 정확한 시각의 강제 회수를 약속하지 않음 |
| 선택 기능: Web 반복 관측 | backend에 이미 있는 bounded samples를 폼/signature/client deadline/집계 설명까지 연결 | API-02를 먼저 닫음. 현재 기본 단회 동작 유지. `frontend/state.js:729-787`의 timeout과 raw-intent invalidation까지 검증. sampling engine 재구현 아님 |
| 선택 기능: 보존 facts 탐색 | Canvas 화면 계획에서 제외된 retained facts를 bounded inspector paging으로 접근 | `frontend/topology-model.js:566-637,694-700`의 선택 prefix와 서버 compact omission을 구분. client가 보유하지 않은 관측을 복원했다고 주장하지 않음. rich graph/개별 drag/alias/Unknown fold/Geo 지도를 유지 |
| 추가 검증: GeoIP 종료 | report가 끝난 뒤 남은 GeoIP flight와 process shutdown 관계 fault injection | `cmd/checknetwork-api/main.go:184-207`, `backend/diagnostic/geoip.go:277-287,328-374`. 이미 있는 provider timeout/waiter cancellation을 인정하고 무제한 leak으로 단정하지 않음. 요구되는 종료 계약을 확인한 뒤 owner drain 여부 결정 |
| 측정 후 결정: 성능 | 최대 유효 입력에서 Analyze, compact fitting, serialization, 실제 render의 CPU/allocation/latency 분리 | 기존 cap·cached compact 경로 유지. baseline과 병목이 없으면 구조 변경을 시작하지 않음. 새 성능 상한은 측정 뒤 별도 승인 |

위 수용 과제는 해당 배포/지원 주장을 할 때의 gate다. 모든 선택 기능이나 미측정 최적화를 현재 사용 가능 여부의 선행 조건으로 만들지 않는다.

## 6. 권장 실행 순서와 소유권

| 단계 | 작업 | 선행 조건 | 완료 판정 |
|---|---|---|---|
| A | REL-01, WEB-01 | 구현 승인; release 실실행은 자원 범위 확인 | 데이터 보존 회귀와 실제 Web 명령 검증; 릴리스 미실행이면 해당 칸은 미완료 |
| B | API-01, API-02, PROTO-01 | A와 독립 파일은 병렬 가능 | 실제 producer/handler 회귀 + strict consumer parity + race 검사 |
| C | WEB-03 → WEB-02 → WEB-04, AND-01 | WEB-01의 app.js 변경 완료 | native submit/최대 조합/focus 회귀; Android host와 device 상태 별도 |
| D | GATE-02, DOC-01 | 실제 추가 회귀와 실행 목록 확정 | 로컬 policy/workflow 검사 + hosted required jobs; 현재 문서 계약 |
| E | GATE-01, 배포·기기 수용 | 관리자/배포/기기·시험망 승인 | 정책 readback, exact artifact 및 실제 수용 증거 |
| F | 선택 samples/inspector/측정 과제 | 해당 선행 결함 해결 및 필요성 확인 | 별도 작은 계약·예산·회귀를 승인한 범위만 실행 |

- `frontend/app.js`를 건드리는 Web 항목은 한 owner가 순차 통합한다. 각 항목의 회귀와 검토 경계는 분리한다.
- Go timing, sampling, service parser는 개별 production file 소유권을 둘 수 있지만 공통 API fixture/registry 갱신은 단일 통합 owner가 관리한다.
- Android inset과 greeting은 서로 다른 production file이므로 병렬 가능하다. Gradle 실행은 기존 canonical launcher의 잠금/소유권을 따른다.
- CI/Makefile/browser wrapper와 문서 갱신은 마지막 통합 owner가 맡아 실행 목록·필수 판정·설명이 어긋나지 않게 한다.
- 각 코드 변경은 원인에 맞는 RED를 먼저 확인한다. 독립 reviewer가 동일 candidate의 경계 사례를 재현한 뒤 GREEN으로 닫는다. 승인된 커밋은 항목별 검증 단위로 분리한다. 로컬 커밋 승인을 푸시나 운영 변경 승인으로 확대하지 않는다.

## 7. 실행 시 검증 기준

아래는 구현 시 적용할 gate이며 초기 감사에서 전부 실행했다는 뜻이 아니다. 항목별 후속 실행 여부는 §9와 source-bound receipt를 따른다. clean exact-SHA가 필요한 명령은 미커밋 작업 트리에 억지로 적용하지 않는다.

```sh
# Go/Web 및 정책 변경의 기본 회귀
make test
make web-test-syntax
make test-race
make vet
make build

# CI 정책/워크플로 변경
make ci-policy ci-workflows

# Android 변경: canonical launcher와 양 variant, native/lint/APK 포함
make android-check

# docs/CI.md의 local locked Playwright/Chromium 설치를 별도로 완료한 뒤 실행
# canonical caller에는 PLAYWRIGHT_PATH 등 override를 전달하지 않는다.
GOTOOLCHAIN=local GOPROXY=off GOSUMDB=off make ci-browser

# 최종 문서 수정 뒤 반드시 새로 실행
# 캐시된 이전 성공이나 APK hash만으로 문서 변경을 검증했다고 하지 않는다.
go test ./backend/diagnostic -run '^(TestDocumentationContract|TestLiveDocumentation)' -count=1

git diff --check
```

릴리스 변경은 승인된 clean committed candidate에서 `make verify-api-archive-real`, `make verify-web-archive-real`, `make verify-release-real REVISION=<exact SHA>` 및 기존 release pipeline을 확인한다. Component archive PASS는 production verifier PASS를 대체하지 않는다. Container/network cleanup은 nonce/owner/exact-ID 증명과 absence readback을 유지하고 기존 base/cache나 호출자 자원을 삭제하지 않는다.

수용 receipt에는 source SHA/overlay, 명령·종료 코드, runtime/toolchain, 실제 실행 범위, artifact hash, 남은 제한을 함께 기록한다. 환경 설치 실패, 원하는 동작의 RED, 현재 결함을 확인한 characterization exit 0을 서로 다른 결과로 분류한다.

## 8. 초기 감사에서 실제로 확인한 것과 하지 않은 것 (2026-12-07)

### 확인한 것

- frozen snapshot에서 설치된 Go 1.26.11 바이너리로 `go test -count=1 ./...` 성공. 첫 시도의 toolchain checksum/bootstrap 실패는 별도 로그로 보존했고 제품 테스트 실패로 분류하지 않았다.
- Web 관련 Node/jsdom 기존 회귀의 선택 실행 성공. 부모가 실제 `createApp` 기반 최대 조합/storage/native-submit/Geo-focus probe를 다시 실행해 결함과 대조군을 확인했다.
- 부모가 Go 1.26.11에서 실제 API → Runner → checker → analysis → JSON 경로로 redirect, sampling, 서비스 grammar 문제를 재현했다. 서비스 grammar는 Android만의 문제가 아니라 Go에도 있음을 추가 확인했다.
- Android 원문 메서드와 추출 harness의 byte 일치를 확인하고 Java 실행 결과를 재검토했다. inset 문제는 소스와 공식 플랫폼 규약 대조다.
- nginx authenticated artifact inventory와 저장소 pin 일치, 현재 main CI/job 상태와 branch/ruleset 설정을 조회했다.

### 이번 감사에서는 실행하지 않은 것

- 실제 Web 컨테이너/production release verifier, registry publication, 운영 서비스 변경.
- 실제 브라우저 pixels·접근성 tree, 외부 네트워크 진단, 실제 Android device/emulator·OEM/receiving app.
- Android Gradle 전체 gate 재실행. 동일 SHA의 hosted Full 성공은 별도 source-bound 증거이지 이번 로컬 감사의 fresh device 결과가 아니다.
- 제품 코드 수정, Git commit/push, branch protection 변경, SDK/사용자 환경 변경.

### 증거 위치와 보존 범위

이번 감사의 로컬 임시 증거 루트:

`/home/piecer/.hermes/cache/scratch/project-plan-audit-2s6e5p3i`

- `audit-source.json`, `audit-verification.json`: 기준 SHA/tree, snapshot 범위, 초기 환경 실패와 성공 재검증.
- `go-baseline.log`, `go-baseline-direct.log`: 초기 준비 실패와 실제 Go suite 결과.
- `parent-probes/go-probes.go`, `parent-probes/go-probe-results.json`, `parent-probes/verification.json`: 재실행 가능한 in-memory 실제 API 재현과 source binding.
- `frontend-audit-work/audit-probes.mjs`, `frontend-parent-replay.json`: 실제 앱 함수에 연결한 Web 결함/대조군.
- `android-plan-probes-zpfd86kd/`, `parent-probes/android-greeting-replay.txt`: source-extracted Java harness, 공식 규약 원문 및 결과.
- `nginx-evidence/`: 이미지 identity·layer inventory 및 저장소 verifier pin 대조.

scratch는 영구 CI artifact가 아니며 자동 정리될 수 있다. 구현 착수 시 이 문서의 재현 절차를 permanent regression으로 옮기고 새 exact-source receipt를 남긴다. 위 임시 경로가 없다고 과거 실행을 현재의 성공으로 대체하지 않는다. 기존 실패·사용자 작업·이전 증거는 승인 없이 삭제하지 않는다.

## 9. 승인된 실행 기록

2026-12-07: 사용자가 본 계획에 따른 작업과 단계별 커밋을 승인했다. `fix/plan-remediation`에서 진행하며 A → B → C → D 순서로 검증된 항목을 통합한다. 독립 파일의 구현은 병렬 수행할 수 있으나 공통 파일과 커밋은 단일 통합 owner가 관리한다. 위 감사 기록은 원래 기준 SHA에 대한 이력으로 보존한다.

| 단계 | 실행 상태 | 커밋/검증 기록 |
|---|---|---|
| A — REL-01 / WEB-01 | 완료 | REL-01 `c1cb8cf`, WEB-01 `2a78185`; 각 수용 gate와 커밋 bytes 확인 |
| B — API-01 / API-02 / PROTO-01 | 완료 | API-01 `8fae347`, API-02 `8b1e843`, PROTO-01 `5d06f24`; 통합 gate·커밋 bytes 확인 |
| C — Web 입력/표시/focus / Android inset | 로컬 구현·커밋 완료 | WEB-03 `40a37bd`, WEB-02 `d795c02`, AND-01 `aff0b0a`, WEB-04 `92610da`; device 판정 별도 |
| D — CI / 현재 문서 | 구현 및 명시된 SHA의 PR/non-PR hosted 수용 완료 | 원래 코드 `557a0d3`·문서 `285392c`, 후속 CI 수정 `479f2b7`; PR run `48033248602`와 병합 후 main `2f20f9b`의 run `48055125504` attempt 2 및 산출물 확인. 이 후속 문서 변경의 원격 실행은 별도 |
| E — 관리자 / 배포·기기 수용 | main 보호 설정·API 확인 및 관리자 강제 실패 PR 차단 완료; 나머지 수용 미완료 | PR #28의 실제 merge 요청이 실패한 `CI required` 때문에 HTTP 405로 거부됨. main·정책 불변 및 미병합 종료 확인. 일반 권한 계정·성공 PR 병합·배포·기기는 미수행 |
| F — 선택 기능 / 추가 측정 | 보류 | 별도 필요성·범위 승인 전 구현하지 않음 |

### A / REL-01 — 수정 및 선행 검증

2026-12-07: 실제 pinned nginx의 기존 Compose health 실행에서 wget 부재로 exit 127을 재현했다. Web Compose/release health와 asset fetch만 bounded curl로 수정하고 API Alpine의 wget은 유지했다. 실제 image에서 health 성공, HTTP 오류 거부, served-byte freshness와 exact-ID cleanup/absence를 확인했다. 필수 Go/Web 회귀·독립 검토 후 커밋하며 exact committed SHA의 production release verifier 성공 전까지 릴리스 수용은 미완료로 유지한다. 이 기록은 실행 중인 기존 배포의 변경이나 재배포를 뜻하지 않는다.

2026-12-08 갱신: REL-01은 `c1cb8cff9de537427ed46d5ac470fe64cb53b8b2`로 통합했다. 해당 SHA의 `make verify-release-real`이 API와 Web 검증을 모두 통과했고, 독립 검토에서 커밋의 경로·blob·diff가 검토 후보와 일치함을 확인했다. 실제 실행은 부모가 수행했으며 독립 검토자의 실행으로 표기하지 않는다.

### A / WEB-01 — 저장 성공 경계와 실패 후 재시도

2026-12-08: 기존 저장값을 읽은 뒤 정규화 쓰기만 실패한 경우 원본을 유지하도록 분리했다. 모든 라벨 변경은 격리 후보를 Storage에 저장한 후에만 authoritative memory에 반영한다. 쓰기 실패를 성공으로 안내하거나 입력을 초기화하지 않으며, 저장 완료 후 화면 갱신 실패는 별도로 안내한다.

실제 브라우저 검증에서 같은 파일 재선택과 변경 없는 blur는 재시도가 되지 않는다는 점을 확인해 파일·표 편집의 명시적 재시도 버튼을 추가했다. 제한된 owner별 초안은 페이지 이동·view 재구성·무관한 저장 이후에도 보존하고, 성공한 삭제·교체·owner 종료에서는 해당 초안을 폐기한다. 가져오기 완료는 generation으로 보호한다. 추가 검토에서 발견한 UTF-16 길이와 기존 Unicode code-point 계약의 불일치도 실제 import → Backspace → Tab으로 재현한 뒤 수정했다. 문자·레코드·파일·문서 DOM 한도는 확대하지 않았다.

격리 후보의 전체 Web 회귀·구문 검사, native Chromium Storage quota·재시도·reload·초안 수명·유니코드 검증과 최종 독립 소스 검토가 통과했다. 통합 checkout의 `make test`, `make test-race`, `make vet`, `make build`, `make web-test-syntax`와 브라우저 재검증을 통과한 경우에만 단계 커밋을 생성한다. 이는 기존 배포의 재배포, hosted CI 또는 Android 실기기 수용을 뜻하지 않는다.

실행 증거는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/web01-evidence/`의 원래 RED·후속 GREEN·source manifest·통합 receipt에 보존한다. 재시도와 유니코드 회귀는 저장소 테스트로 유지하며, 초기 jsdom 성공을 후속 native browser 실패의 해결 증거로 대체하지 않는다. scratch의 자동 정리 가능성은 위 보존 범위와 동일하다.

2026-12-08 통합 결과: `2a781850827efa3f41191d010af416553fa1e0a8`로 커밋했다. 위 통합 gate와 실제 Chromium 재검증을 통과했고, 커밋 경로 및 blob hash가 검토 후보와 일치함을 확인했다. 푸시·기존 서비스 재배포는 수행하지 않았다.

### B / API-01 — 최종 HTTP 응답 exchange의 단계 시간

2026-12-08: HTTP 단계 observer를 각 RoundTrip에 두고 응답 반환 전에 snapshot한다. redirect body drain·정책 처리·앞선 응답의 늦은 callback을 최종 TTFB에 합산하지 않는다. 연결 후보는 endpoint·network와 GotConn을 대조하되, 같은 endpoint의 중복 성공·서로 대응하는 network 표기의 모호성은 관측값 없음으로 남긴다. 재사용 연결에서 관측하지 않은 setup 시간을 만들지 않는다.

독립 검토에서 발견한 configured transport의 legacy CancelRequest 전달 누락은 헤더 대기와 본문 읽기에서 실제 timeout으로 재현했다. 추적용 clone의 정확한 요청 identity로 취소를 전달하고, 사전 취소·본문 종료·늦은 이전 요청의 callback을 제한된 exchange 상태로 처리한다. 이 wrapper는 checkHTTP가 소유하는 단일 Client.Do 전용이며 caller의 client·transport를 변경하거나 닫지 않는다. 기존 TLS·network policy는 유지한다.

실제 handler → runner → checker → analysis → serializer 회귀와 공통 fixture freshness를 확인했다. fixture는 원래 redirect-limit TTFB 변경만 반영하며 스키마를 완화하지 않았다. 실제 응답 bytes를 base64로 보존해 Web 및 Android debug/release의 strict parser로 재생했고, 누락된 단계가 0으로 생성되지 않는지도 확인했다. Android 증거는 invocation-owned corpus를 사용하는 Robolectric 검사이지 실기기 네트워크 수용이 아니다.

격리 후보의 `make test test-race vet build`, focused race, 양 client parity와 새 독립 소스 검토가 통과했다. 통합 checkout에서도 필수 gate를 다시 통과한 뒤에만 API-01 단계 커밋을 생성한다. 증거는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/api01-evidence/`에 원래 RED와 구분해 보존한다. API-02 및 PROTO-01 수정은 이 항목에 섞지 않는다.

2026-12-08 통합 결과: `8fae347fae057fb6f4b80da1ae35dc5394170f48`로 커밋했다. 통합 test·race·vet·build·Web syntax gate가 통과했고, 커밋 경로와 blob hash가 검토 후보와 일치한다. 푸시는 수행하지 않았다.

### B / API-02 — 샘플별 시간과 실제 관측 보존

2026-12-08: 반복 진단의 전체 target/report 예산은 유지하고 각 실제 호출에는 별도의 sample deadline을 적용했다. 이미 취소되거나 만료된 호출을 시작하지 않으며, 호출하지 않은 항목을 실패 표본으로 계산하지 않는다. 앞선 관측과 마지막 sample의 timeout은 합법적인 sample_stats로 보존한다. 실제 호출이 단일 관측에 그친 경우도 기존 계약 안에서 표현한다.

독립 검토에서 추가로 발견한 sample deadline 이후 panic의 오분류는 첫 호출과 중간 호출에서 RED로 재현했다. recovery는 cleanup 취소 전에 활성 child의 deadline을 판정한다. 제한시간 이전 panic은 checker_panic으로 남기고, panic 이후 부분 집계나 추가 호출을 만들지 않는다. parent·report·supervisor의 종료 우선순위와 실제 checker 반환 전까지의 lease 점유를 유지했다. unsampled/traceroute 및 RequestBudget 계약은 변경하지 않았다.

실제 API handler → runner → TCPChecker → serializer 응답을 변형 없이 보존해 기존 스키마, Web, Android debug/release strict parser에서 검사했다. source-bound 전체 test·race·vet·build와 새 독립 검토가 통과했다. Android 검증은 Robolectric이며 실기기 수용은 별도다. 통합 checkout의 필수 gate를 다시 통과한 경우에만 이 항목을 별도 커밋한다.

증거는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/api02-evidence/`에 보존한다. 반복 Android 실행이 덮어쓰는 live test-results 경로 대신 canonical launcher가 보관한 exact-hash XML에 수용 receipt를 연결했다. 기존 RED와 초기 replay harness 오류는 성공 기록으로 덮어쓰지 않았다.

2026-12-08 통합 결과: `8b1e843b72697da1278c23a765e8d38e14281f2a`로 커밋했다. 통합 필수 gate와 실제 응답 bytes의 양 client 검증을 통과했으며, 커밋 경로·blob 일치를 확인했다. 푸시는 수행하지 않았다.

### B / PROTO-01 — 서비스 인사말 호환성과 framing 경계

2026-12-08: Go와 Android의 IMAP OK/PREAUTH atom을 ASCII case-insensitive하게 판정하되 정확한 구분자를 유지했다. SMTP의 bare `220` 최종 행을 수용하고, SSH 1.99의 첫 식별문은 CRLF/LF를 구별해 실제 끝 문자를 포함한 길이를 검사한다. SSH 2.0의 기존 CRLF·preamble 지원은 유지하며 다른 protocol이나 Android HTTP의 framing을 LF 허용으로 풀지 않았다. unsupported/malformed SSH 식별문에서는 다음 식별문으로 계속 탐색하지 않는다.

공통 입력 corpus를 실제 Go ServiceChecker → Runner → analysis → API serializer와 Android loopback/TLS → local transport → serializer → ReportParser에 연결했다. 추가 부정 대조군에서 Go가 NUL이나 행 중간 CR을 포함한 인사말을 정상으로 수용하는 문제를 재현해 공유 reader에서 거부했다. 양쪽의 크기·행 수·전체 예산·deadline/cancel, application-level client greeting write 없음, certificate/hostname 거부와 server-greeting-only 확인 범위를 유지했다. 이 유한 corpus 검증을 모든 RFC 문자 규약의 동치성으로 확대하지 않는다.

실제 Go handler bytes는 변형 없이 base64로 보존해 Web 및 Android 양 variant의 strict parser에서 검사했다. 지원하지 않는 인증 완료 scope를 넣은 변형은 거부한다. 저장소의 공통 local-transport corpus 검사는 항상 실행되며, 별도의 Go-wire 재생 검사는 `CHECKNETWORK_GREETING_WIRE_CORPUS`를 제공한 경우 실행한다. 환경변수가 없으면 명시적인 assumption skip이고, 이번 수용 실행에는 manifest를 제공했다.

격리 후보의 `make test test-race vet build web-test-syntax`, `make android-check`와 독립 소스 검토가 통과했다. Android에는 host native/unit/lint 및 debug·minified unsigned release APK 빌드가 포함되며 기기 설치·서명 배포 수용은 아니다. 실제 실행은 부모가 수행했고 reviewer는 source와 보존된 실행 증거만 검토했다. 통합 checkout에서도 필수 gate를 새로 통과한 경우에만 단계 커밋을 생성한다.

초기 전체 검증의 jsdom 누락은 기존 lock과 일치하는 공유 의존성을 변경 없이 연결해 복구했다. TLS 부정 검사의 Conscrypt certificate alert 표현 차이는 test-only 관측기를 좁게 수정하고 다른 오류·timeout을 거부하는 대조군을 유지했다. 실패 로그와 원래 RED는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/proto01-evidence/`에 후속 GREEN·source/통합 receipt와 구분해 보존한다. hosted CI, 외부 서비스 또는 Android 실기기 검증을 수행했다고 표시하지 않는다.

2026-12-08 통합 결과: `5d06f244f90860c5dbe2545e33574b249fe9d791`로 커밋했다. 통합 test·race·vet·build·Web syntax와 Android 전체 host gate, 새 통합 handler bytes의 양 client 재생을 통과했다. 커밋의 경로·blob이 검토 후보 및 통합 receipt와 일치하며 푸시는 수행하지 않았다.

### C / WEB-03 — 숨긴 HTTP 옵션과 native validation

2026-12-08: HTTP/HTTPS가 아닌 대상 종류에서는 expected-status control을 숨기는 동시에 disable한다. draft와 기존 숫자 제약은 지우지 않고 HTTP/HTTPS 복귀 시 다시 enable하며, 비활성 값은 계속 payload에서 제외한다. row 초기화·추가·preset·retained-row 재사용은 같은 동기화 경로를 사용한다.

native jsdom `requestSubmit()` 및 실제 Chromium의 버튼·Enter·편집 완료 후 programmatic 제출로 유효범위 밖의 draft 보존, DNS/TCP 제출, HTTP/HTTPS 복귀 시 차단·오류 focus와 유효한 값의 정확한 payload를 검사했다. 독립 소스 검토가 통과했다. 브라우저 응답은 명시적 fixture interception이며 실제 진단 네트워크나 Go handler 수용 증거로 표기하지 않는다.

초기 programmatic 검사에서는 아직 focus된 주소 편집의 지연 change가 결과 focus 이동 때 발생해 기존 request-owner invalidation으로 돌아갔다. 해당 실패와 event 관측을 보존하고, 편집을 먼저 완료하도록 준비 순서만 고친 동일 harness로 baseline RED와 후보 GREEN을 다시 확인했다. 미완료 편집 상태의 임의 programmatic 제출을 이번 제품 수정으로 해결했다고 주장하지 않는다.

증거는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/web03-evidence/`에 보존한다. 통합 checkout의 필수 test·race·vet·build·Web syntax와 Chromium 재검증을 통과한 뒤 별도 커밋한다. 새 `frontend/expected-status.browser.cjs`의 browser wrapper·syntax inventory 편입은 D/GATE-02에서 처리하며 현재 자동 포함됐다고 표시하지 않는다.

2026-12-08 통합 결과: `40a37bd3167dfc3cc0d5bfe367bdf96d296060d9`로 커밋했다. 통합 canonical gate와 Chromium 재검증이 통과했고, 커밋의 경로·blob이 검토 후보와 일치한다. 푸시는 수행하지 않았다.

### C / AND-01 — root safe inset과 보고서 도착 위치

2026-12-08: 실제 root ScrollView의 원래 padding을 inflation 직후 한 번 캡처하고, system bars/display cutout의 방향별 최대 inset을 더한다. 반복 dispatch는 누적되지 않고 줄어들거나 제거된 inset도 반영한다. 내부 폼 spacing은 그대로 두고 IME inset은 포함하지 않는다. insets는 소비하지 않고 반환하며 기존 window fitting 정책을 opt-out이나 별도 강제 전환으로 바꾸지 않았다.

독립 검토에서 기존 보고서 자동 스크롤이 새 root top padding을 고려하지 않는 결함을 발견했다. 변경하지 않은 최대 producer fixture를 no-network RequestCoordinator로 실제 READY 게시해 양 variant에서 첫 overview 내용이 안전 영역 위로 올라가는 RED를 확인했다. 충분히 긴 보고서로 bottom clamping이 오류를 가리지 않음을 단언한 뒤, 게시된 reveal callback이 실행될 때의 root padding과 기존 report spacing을 모두 빼도록 수정했다. focus·owner·generation 검사는 유지했다. 초기 폼 전용 GREEN을 이 보고서 경계의 수용 증거로 대체하지 않았다.

최종 소스의 Robolectric 검사는 실제 Activity inflation, framework inset dispatch, 비대칭·반복·변경·제거, portrait/landscape의 form control·scroll bounds와 READY 보고서 첫 내용을 검사한다. IME 검사는 별도의 synthetic viewport resize이며 실제 키보드가 아니다. API 26 검사는 attachment 전 legacy dispatch다. 초기 attachment 요청의 실제 전달과 descendant 수신은 별도로 단언하지 않았고, 기기 navigation mode·cutout·keyboard·큰 글꼴 공유 수용은 여전히 남아 있다.

격리 최종 후보의 `make android-check`와 독립 재검토가 통과했다. 여기에는 host native/unit/lint와 debug·minified unsigned release APK 빌드가 포함되며 기기 설치·서명 배포를 뜻하지 않는다. Web의 WEB-03 → WEB-02 → WEB-04 순서는 유지하면서 파일이 겹치지 않는 Android 항목을 별도 통합한다. 통합 checkout에서도 필수 gate를 새로 통과한 경우에만 커밋한다.

증거는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/and01-evidence/`의 원래 inset RED, 최초 GREEN, 독립 검토 FAIL, report-reveal RED/GREEN, 최종 source·XML·APK receipt에 보존한다. 실행은 부모가 수행했고 reviewer는 source와 보존된 기록만 검토했다. 테스트 주석의 no-network 범위 정정도 최종 검증 source에 포함한다.

2026-12-08 통합 결과: `aff0b0a30df2431aad75e8d3f607a7b0b988649c`로 커밋했다. 통합 test·race·vet·build·Web syntax, Android 전체 host/native/unit/lint 및 APK 빌드가 통과했고 staged/committed bytes가 검토 후보와 일치한다. 기기 검증과 푸시는 수행하지 않았다.

### C / WEB-02 — 전체 보고서 보존과 실제 document 예산

2026-12-08: 실제 유효한 최대 입력폼과 변경하지 않은 producer 최대 분석 보고서를 합성했다. 원래 실패는 off-document admission 거부였으며 전역 상한을 넘긴 게시가 아니었다. 같은 최종 Node·Chromium harness를 원래 production 소스와 후보에 적용해 RED/GREEN을 확인했다.

전체 보고서의 의미·표시 관계와 human export를 먼저 검증하고, 현재 document에서 교체할 소유 subtree만 제외한 나머지 영역을 예산에 포함한다. 고정 summary/results/verdict/coverage/raw 영역, 실제 card·navigation 비용과 페이지에서 가장 큰 완전한 evidence panel을 예약해 연속 finding 페이지를 구성한다. 기본 작은 폼에서 전부 들어가면 기존 전체 card 표시를 유지한다. 숨긴 모든 페이지 DOM을 보관하거나 fixture·raw facts를 줄이지 않으며 전역 1,200-element 상한도 그대로다.

실제 다음 control로 전체 finding index를 순회하고 이전 control의 페이지 복귀, 키보드 활성화·새 페이지 첫 control focus, checklist 상태, 단일 evidence panel, 화면 왕복 및 stale control의 무효화를 검사했다. 원시 JSON은 기존 parser 기본값 외의 producer facts를 보존하고 human export는 각 finding의 모든 semantic section을 유지한다. 입력 변경·후속 요청·취소와 늦은 응답에서는 이전 export 권한이 계속 제거된다.

표현 용량 부족은 로컬 `PresentationCapacityError`로 의미 오류와 구분한다. 고정 영역 또는 완전한 단일 finding을 담을 수 없으면 기존 static control로 `render-limited`를 알리고 검증된 현재 owner와 두 export를 보존한다. unsupported/contradictory 응답에 이 예외를 적용하지 않는다. 단일 완전 panel의 정확한 상한, 한 element 부족, 게시 후 외부 DOM 증가, 공간 회복 후 refetch 없는 remount를 검사했다. 직접 presentation 거부는 이전 root와 foreign content를 건드리지 않으며, 이미 상한을 넘긴 외부 DOM을 삭제해 여유를 만들지도 않는다.

격리 후보의 `make test test-race vet build web-test-syntax`, 새 browser script의 개별 syntax 검사와 실제 Chromium 검증, 제품 코드 및 회귀/증거의 독립 검토가 통과했다. 실행은 부모가 수행했고 reviewer는 source/Git/hash와 보존된 기록만 검토했다. Chromium은 실제 앱에 producer fixture bytes를 interception한 검증이며 live backend·외부 진단·screen reader 수용은 아니다. 통합 checkout에서 필수 gate를 새로 통과한 뒤 별도 커밋한다.

증거는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/web02-evidence/`에 보존한다. download 관측기가 navigation anchor까지 가로챈 최초 실패와 잘못된 workspace selector 관측 실패도 지우지 않았다. 제품 동작 대신 해당 관측기만 정정하고 원래 navigation/상태 단언을 유지했다. `frontend/report-budget.browser.cjs`의 상시 browser/syntax inventory 등록은 D/GATE-02에서 처리하며, 현재 standalone 실행 증거와 구분한다.

2026-12-08 통합 결과: `d795c0268d9713e0319c6088ec25fa9c8799a248`로 커밋했다. 통합 canonical gate와 Chromium 전체 finding 순회·export·lifecycle 검증이 통과했고 커밋 경로·blob이 검토 후보와 일치한다. 최초 통합 gate의 문서 개수 검사 오인은 작업 ID 뒤의 표현만 고쳐 전체 재실행으로 닫았으며 검사 규칙과 실패 로그는 보존했다. 푸시는 수행하지 않았다.

### C / WEB-04 — Geo 선택 control의 focus 수명

2026-12-08: WEB-02 커밋을 기준으로 새 격리 checkout을 만들고 준비된 회귀만 옮겼다. 이전 worktree의 `app.js`를 덮어쓰지 않았다. 실제 앱의 Geo 보충 IP SELECT에서 IPv4/IPv6를 선택하면 값·Canvas 선택 node·detail은 갱신되지만 focused control이 제거되어 BODY로 focus가 떨어지는 RED를 Node와 native Chromium에서 확인했다. 늦은 렌더링과 retired control이 새 query focus를 빼앗지 않는 대조군은 유지했다.

Geo 선택만 바뀌는 redraw에는 정확히 현재 소유한 context view를 유지한다. 지연 callback으로 focus를 강제로 복구하지 않으며, 일반 report/filter/navigation redraw는 원래 view 정리·재생성을 유지한다. invalid source 또는 target catalog 예산 거부의 조기 종료도 유지 중인 context를 정리한다. immutable report/detail, Canvas 선택 전달, 명시적 query 경계와 기존 renderer generation 검사를 바꾸지 않았다.

같은 회귀의 GREEN과 native Home/End/ArrowUp 선택, 인접 query까지 Tab·Shift+Tab 복귀를 넓은 viewport와 좁은 viewport에서 검사했다. 선택된 값·표시 주소·node/detail은 일치하고 화면당 보고서 fixture 요청 외의 IP-context 요청은 없었다. 앱 source bytes·fixture·harness hash 및 소유 browser/server 정리를 확인했다. 이 증거는 실제 앱의 fixture interception이며 live backend·외부 provider·실기기·screen reader 수용은 아니다.

격리 후보의 `make test test-race vet build web-test-syntax`, 새 browser script의 개별 syntax와 Chromium 검증, 독립 소스/회귀 검토가 통과했다. 실행은 부모가 수행했고 reviewer는 source와 보존된 증거만 검토했다. 통합 checkout에서도 전체 필수 gate를 새로 통과한 경우에만 단계 커밋한다. `frontend/geo-focus.browser.cjs`의 상시 browser/syntax inventory 편입은 D/GATE-02에 남겨 둔다.

원래 RED·후속 GREEN·source 및 통합 receipt는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/web04-evidence/`에 보존한다. 좁은 viewport는 Chromium viewport 변경이지 실제 모바일 IME나 접근성 도구 검증이 아니다.

2026-12-08 통합 기록: WEB-04를 `92610da5b98f8a369f5bac1179e3851ade77139a`로 로컬 커밋했다. 이로써 C의 구현 커밋은 완료됐으며 Android 기기·screen reader·hosted/배포 수용은 별도다.

### D / GATE-02 — 필수 작업 행렬과 source-bound browser 수용

2026-12-08 통합 결과: 격리 후보의 검증·독립 소스 검토 뒤 root에 통합했고, 부모가 frozen precommit source bytes의 프로젝트·browser·Android 전체 host gate를 새로 통과한 뒤 receipt/artifact/source hash를 재대조했다. GATE-02는 `557a0d32365c5bd76cb3df9a28b8253a2e8f931a` (tree `12d01e5897e1243d1e7958ad4c2ddc951c57236c`)로 로컬 커밋했으며 검토·검증한 bytes와 커밋 blob이 일치한다. 빌드는 커밋 전 실행했으므로 산출물의 VCS metadata가 새 커밋을 지칭한다고 주장하지 않는다. `integration/acceptance.json`의 당시 commit-pending 기록과 후속 `integration/committed.json`을 함께 보존한다. 이 기록은 GATE-02 코드 커밋 당시의 수용이며 DOC-01 문서 검증은 아래의 별도 범위다. 푸시·새 SHA hosted 실행은 수행하지 않았다.

현재 workflow 소스는 Quick/Security/Minimum Go/Browser를 모든 CI 이벤트에서 요구한다. PR에는 Android PR의 `make android-check` 성공과 Full의 의도된 skip을, non-PR에는 Full의 `make ci` 성공과 Android PR의 의도된 skip을 적용한다. 누락·실패·취소·unexpected skip은 `CI required` 실패다. Browser는 `make ci`와 분리된 `make ci-browser`이며 exact locked Playwright와 준비된 Chromium을 사용한다. 설치 단계, source-bound receipt 검증과 원래 owner의 종료/retirement를 분리하고 timeout이나 누락된 capture를 PASS로 바꾸지 않는다. 정확한 필수/선택 script 목록은 [테스트 기준](TESTING.md), event matrix와 설치 절차는 [CI 문서](CI.md)에 있다.

원래 Android canonical 실행은 `trace_jni_loopback`의 `successor isolated timeout` 단언에서 실패했고 뒤의 unit/lint/APK 단계에는 도달하지 못했다. 그 실행은 실제 반환 observation/status를 출력하지 않아 **원인은 여전히 불명**이다. 별도 관측 실행의 TIMEOUT 성공은 NO_REPRO 진단이지 원래 실패의 원인 규명이나 canonical 실패 면제가 아니다.

사용자는 이후 successor **fixture admission만** IPv4/IPv6 각각 **총 호출 최대 3회**로 바꾸는 것을 승인했다. 매 호출 40ms와 CTest 20초는 그대로다. 취소 worker 종료·잔여 packet 없음 확인 후, 주소 없음/scope 0/RTT -1/errno·origin·type·code 0/correlation NONE/quoted bytes 0인 정확한 `NOT_SENT`와 bounded receiver의 no-packet 증거일 때만 다음 호출을 허용한다. 성공은 같은 빈 packet facts를 가진 실제 production JNI `TIMEOUT`과 예상 loopback peer의 실제 16-byte successor datagram 하나, 추가 packet 없음이 모두 성립해야 한다. 다른 status·예외·malformed facts·잘못되거나 누락/추가된 packet·상한 소진은 재시도 없이 실패한다. 첫 호출 성공 보장은 이 승인으로 바뀐 검증 범위이며 `NOT_SENT` 자체를 성공으로 수용하지 않는다.

변경은 host-test helper/CMake/control library에 한정된다. production `trace_core.c`, `trace_jni.c`, `NativeTraceProbe.java`나 app 동작을 바꾸지 않는다. Synthetic policy 대조군, 실제 native delayed-setup의 zero-send/recovery/exhaustion 증거, 후속 격리 canonical `make android-check`와 독립 검토를 각각 보존한다. 후속 host native/JVM·unit·lint·debug/minified unsigned APK 성공은 원래 raw 실패를 지우거나 기기/서명 배포 수용을 증명하지 않는다.

증거 루트는 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/gate02-evidence/`다. `android-fresh.log`, `android-failure-diagnosis.json`, `jni-fixture-contract-review.json`의 원래 실패·당시 승인 대기 판정은 그대로 남기고 `jni-admission/authorization.json`, native/policy 대조군, `jni-admission/canonical-android.json` 및 `review-accepted.json`을 후속 기록으로 구분한다. browser 초기 receipt/namespace·embedded HTML 변환·필수 capture 거부와 후속 성공도 별도 보존한다. 이 scratch는 자동 정리 가능한 임시 증거이며 영구 hosted artifact가 아니다.

### D / DOC-01 — 현재 계약과 역사적 pending 분리

현재 CI 표에 Minimum Go와 상호 보완 Android/Full 및 별도 Browser를 반영하고, canonical local package-lock 설치·필수 inventory·receipt/cleanup·offline 설정의 한계를 문서에 반영했다. Gradle companion은 legacy 또는 modern 완전 집합만 허용하고 subset/혼합은 거부한다. 과거 pending/실패는 해당 단계의 기록으로 남기며 변동하는 inventory 수량은 live 문서 대신 XML/receipt와 기존 archive에 둔다. 최종 문서 반영 뒤 uncached documentation contract와 diff 검사를 새로 통과한 경우에만 DOC-01을 별도 커밋한다. 코드 gate의 수용과 문서 gate의 수용을 구분하며 최종 검증·커밋 identity는 Git 이력과 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/doc01-evidence/`에 기록한다.

DOC-01 로컬 커밋 당시에는 새 SHA의 hosted PR/non-PR jobs/artifacts와 branch protection/실패 PR, signed release·실기기·외부/liveservice acceptance가 미수행이었다. 이 당시 상태를 아래 후속 수용과 구분한다. 기존 Web dirty-edit에 focus한 임의 `requestSubmit()`의 owner-invalidation 동작은 native-validation 수정이나 Browser inventory 편입으로 해결하지 않았으며 별도 후속 항목으로 남는다.

### D / 후속 갱신 — PR 및 병합 후 hosted 수용

2026-12-08: 사용자 승인으로 PR #27을 게시하고 hosted CI에서 드러난 ShellCheck SC2155를 수정했다. command substitution을 `export`와 분리해 browser cache 할당 실패가 성공으로 가려지지 않게 했으며 실제 workflow shell의 실패 전파 회귀와 독립 검토를 거쳐 `479f2b7de62fe86f69149eb8f6200c513af79cb1`을 게시했다. 원래 실패 run `48026241968`은 후속 성공으로 대체하거나 삭제하지 않았다.

PR run `48033248602` attempt 1은 Quick·Security·Minimum Go·Android PR·Browser·`CI required`가 성공했고 Full만 PR 정책대로 skip했다. 실제 checkout인 synthetic merge `e4425fa818417ba71ea1ea9ba5b7c22e907038d6`와 PR head의 tree·source binding을 확인했다. PR #27은 이후 main에 반영됐으며 최종 SHA는 `2f20f9b11ce63acd80f0d0d96c8474d210f47cfa`다. 원래 PR head와 이 main의 tree는 `740eec01307fb6fa4bf731ba484e2e5669f24cb2`로 같다. 앞선 A–D의 단계별 커밋은 당시 원브랜치 이력으로 보존한다.

병합 후 main run `48055125504` attempt 1은 native 검증을 통과한 뒤 Android unit runtime dependency인 `org.robolectric:nativeruntime-dist-compat:1.0.20` 다운로드에서 Maven Central HTTP 429로 실패했다. 해당 단위 테스트 본문과 뒤의 lint/APK 완료를 이 시도로 주장하지 않는다. 원래 로그·산출물을 hash 검증해 보존한 뒤 코드나 gate를 바꾸지 않고 동일 SHA의 전체 workflow를 한 번 재실행했다.

attempt 2에서는 Quick·Full·Security·Minimum Go·Browser·`CI required`가 성공했고 Android PR만 non-PR 정책대로 skip했다. 새 실행의 산출물은 run/SHA, producer job, 생성 시각과 archive digest를 대조했다. 실제 전달된 browser source manifest·command retirement·capture hash, Full의 Go/Web·race·vet·build·Android unit/lint/assemble 결과와 archived XML을 확인했다. Full API binary의 VCS revision은 위 main SHA이고 modified=false이며 Browser의 embedded binary hash와도 일치했다. 이 확인은 산출물 재조회이며 브라우저나 Android native 실행을 로컬에서 새로 반복했다는 뜻이 아니다.

hosted Android에서는 `CHECKNETWORK_GREETING_WIRE_CORPUS`가 공급되지 않아 선택적인 `exactGoHandlerWireManifestIsReplayedWhenProvided`가 명시적으로 skip됐다. 항상 실행되는 공통 local-transport corpus와 구분하며, 앞선 manifest-supplied 로컬 실행의 무-skip 결과를 hosted 실행으로 옮겨 적지 않는다. 위 hosted 수용은 명시한 SHA에 한정되고 이 후속 문서 변경의 새 커밋을 원격에서 실행한 증거는 아니다. release workflow, 기존 서비스 재배포, 서명 APK 설치·기기 수용도 포함하지 않는다.

보존된 증거는 기존 임시 루트 `/home/piecer/.hermes/cache/scratch/plan-remediation-93_qpgi_/`의 `pr27-ci-fix-48026241968/hosted-artifact-readback.json`, `postmerge-2f20f9b/attempt1-preserved.json`, `postmerge-2f20f9b/attempt2-acceptance.json`에 있다. 테스트 inventory 수량은 이 receipt/XML에 두며 live 계획에 복제하지 않는다. scratch는 자동 정리될 수 있고 hosted artifact도 [CI 문서](CI.md)의 보관 기간을 따른다.

### E / GATE-01 — 승인된 설정과 실제 정책 시험의 경계

2026-12-08: 사용자가 main 보호 설정과 API 확인만 승인했다. 이전 `main.protected=false` 및 비어 있던 inherited ruleset 목록을 보존하고, 정확히 main에 classic branch protection을 적용했다. REST와 GraphQL을 각각 재조회해 다음 설정을 확인했다.

- PR 경유를 요구하되 `required_approving_review_count=0`으로 추가 리뷰 승인은 요구하지 않는다.
- required check는 GitHub Actions 앱 `15368`의 정확한 `CI required`이며, strict/up-to-date를 요구한다.
- 관리자에게도 정책을 강제하고 force push와 브랜치 삭제를 허용하지 않는다.
- PR 및 force push bypass 허용 목록은 비어 있다.
- main은 protected=true이고 위 `2f20f9b11ce63acd80f0d0d96c8474d210f47cfa`에서 변경되지 않았다. 정책 적용은 소스 변경·추가 커밋·실제 merge를 수반하지 않았다.

설정 요청의 deprecated `contexts`/`checks` 동시 전송과 개인 저장소의 조직 전용 bypass 목록 필드는 API에서 거부됐다. 각각 GET으로 보호가 아직 생성되지 않았음을 확인해 실패 증거를 보존했으며, 지원되지 않는 요청 형식만 정정했다. required check의 provider binding이나 관리자 강제를 느슨하게 하지 않았다. 설정 전후와 검증 기록은 위 임시 루트의 `gate01-main-protection/completed.json` 및 인접 request/readback 파일에 있다.

위 설정 단계의 결과는 **설정·API 확인 완료**이지 §4의 **일반 권한으로 실제 실패 PR 병합 거부 및 성공 PR 수용 완료**가 아니다. 사용한 계정의 저장소 권한은 admin이며, 관리자 강제 상태로 수행하는 시험과 별도 일반 권한 계정의 시험도 구분해야 한다. 당시에는 실제 실패/성공 PR의 merge 시도, direct/force push·삭제 시도, 배포·서명·실기기 작업을 승인 범위에서 제외했고 실행하지 않았다. 이후 실패 PR만 대상으로 받은 승인과 실제 결과는 아래에 따로 기록한다.

### E / 후속 갱신 — 관리자 강제 정책의 실제 실패 PR 차단

2026-12-08: 사용자가 실패 PR 병합 차단 시험을 명시적으로 승인했다. main `2f20f9b11ce63acd80f0d0d96c8474d210f47cfa`에서 격리한 `test/gate01-required-failure-_u8y97r4`에 의도적인 상대 링크 오류를 가진 `docs/archive/GATE-01-BLOCKING-PROBE.md`만 추가했다. 기존 문서 계약은 원본에서 통과하고 이 문서 추가 후 지정된 링크 오류로 실패했다. 제품·테스트·workflow·보호 설정을 변경하지 않았으며, 독립 설계/후보 검토 뒤 시험 커밋 `6b0319a924170d5c7d50e22a4c07330c2b4ccb32`를 PR #28로 게시했다. 기존 로컬 문서 브랜치는 이 PR에 포함하지 않았다.

실제 PR run `48071577451` attempt 1에서 Quick은 그 링크 오류로 실패했고, GitHub Actions 앱 `15368`의 `CI required`도 집계 결과 false로 실패했다. Security·Minimum Go·Android PR·Browser는 성공했고 Full은 PR 정책대로 skip했다. 실패한 job만 보고 판단하지 않고 Quick 원문 로그, 집계기가 출력한 전체 결과, 해당 head에 연결된 check identity와 완료된 job 행렬을 확인했다.

PR이 non-draft이고 충돌 없이 mergeable=true인 상태에서 main·전체 보호 설정·rulesets·PR head·문서 diff를 재확인했다. 그 뒤 정확한 head SHA를 넣은 `PUT /repos/piecer/revealnetworktrouble/pulls/28/merge`를 squash 방식으로 한 번 호출했다. admin bypass, auto-merge, 의도적으로 잘못된 SHA는 사용하지 않았다. GitHub는 HTTP 405를 반환하고 `CI required` 필수 검사가 실패 중이라는 사유를 명시했다. 따라서 draft·conflict·권한 부족·head mismatch에 의한 거부를 정책 성공으로 오인한 결과가 아니다.

요청 뒤 PR의 merged=false, main의 위 SHA 불변, 보호 설정 불변과 시험 branch의 head 보존을 재조회했다. PR #28은 결과를 본문에 기록한 뒤 병합 없이 닫고 closed·unmerged를 다시 확인했다. 원격 branch와 의도된 실패 CI 이력은 삭제하지 않았다. 실제 요청/응답, 전후 조회 및 종료 증거는 임시 루트 `/home/piecer/.hermes/cache/scratch/gate01-negative-pr-_u8y97r4/`의 `merge-preflight.json`, `merge-response.json`, `merge-post-readbacks.json`, `closure-readback.json`, `completed.json`에 보존하며 scratch 자동 정리 제한은 동일하다.

완료 범위는 **관리자 계정에 강제된 보호 정책의 실제 실패 PR 차단**이다. 일반 권한 계정으로 실행한 시험, 성공 PR의 실제 병합 대조군, direct/force push·삭제 시험, 배포·기기 수용은 실행하지 않았다. 이 부정 대조군의 CI 실패는 예상한 결과이며, 같은 probe를 재실행해 초록으로 만들거나 E 전체 완료로 표시하지 않는다.

### 다음 작업 — E 수용 진입 조건

| 순서 / 범위 | 현재 상태 | 다음 실행의 필수 조건 |
|---|---|---|
| E / 실제 병합 정책 시험 | 관리자 강제 실패 차단 완료; 일반 권한·성공 대조군 미수행 | 완료된 PR #28 시험은 반복하지 않음. 남은 일반 권한 계정 준비와 성공 PR 실제 merge 범위를 별도 승인하고 main 변경 가능성·대상 문서를 확정 |
| E / 최종 SHA 릴리스·배포 수용 | 미수행; REL-01의 과거 SHA 검증과 구분 | 검증할 exact SHA·artifact와 소유 자원 범위를 지정. release 후보 검증과 실제 registry 게시·배포 권한을 분리하고 기존 서비스·base/cache를 보존 |
| E / 서명 APK·기기·시험망 수용 | 미수행 | 대상 기기/API/ABI, 승인된 APK hash·서명 경로 및 통제된 시험망을 지정. 비밀값을 문서·채팅·저장소에 기록하지 않으며 host/Robolectric 성공으로 대체하지 않음 |
| F / samples·retained facts·GeoIP 종료·성능 | 보류 | 원하는 항목과 작은 계약·예산·검증 범위를 먼저 선택. E의 환경 공백을 이유로 임의 기능 확대를 시작하지 않음 |

남은 정책 시험의 범위가 확정되기 전에는 추가 시험 PR 게시나 merge를 하지 않는다. 이 후속 기록 변경은 문서 정합성 작업으로 별도 검증·로컬 커밋하며, 미수행 수용 항목을 완료로 바꾸지 않는다.
