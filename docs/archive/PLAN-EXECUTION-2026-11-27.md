# CheckNetwork 개선 실행 계획 (v3 — 코드 직접 확인 반영)

| 항목 | 내용 |
|---|---|
| 대상 | https://github.com/piecer/revealnetworktrouble (제품명 **CheckNetwork**) |
| 작성 | v2 2026-11-27(문서 기반 분석) → v3 2026-11-28(코드 직접 확인) |
| 기준 | HEAD `dbc8162` / tree `1eb3c6675ae2bc106a20528e2f8bf68285527c49`. v2 기준 `04869f2`는 조상으로 확인. 확인 시점까지 추가 커밋 22건 |
| 확인 방법 | 저장소 코드를 직접 읽었다. v2의 추정 경로·함수명을 `path:line` 인용으로 교체. 원격 상태(PR·릴리스·Actions)는 읽기 전용 조회로 2026-11-28 확인 |
| 전제 | 1인 개발, 주 20시간 내외. 팀 규모에 따라 일정만 조정 |
| 위치 | 문서 계약이 루트 Markdown을 6개로 제한한다(`backend/diagnostic/documentation_contract_test.go:38`). 계획 기록은 `docs/archive/`에 두고 live 진입점은 `ROADMAP.md`가 담당한다 |
| 선행 문서 | [ROADMAP](../../ROADMAP.md)(live 남은 작업) · [1차 분석 기록](PLAN-ANALYSIS-2026-11-21.md) · [코드 대조 재검증본](../SUGGESTION.md) — v2가 인용한 `CHECKNETWORK_ANALYSIS_AND_ROADMAP.md`는 저장소에 없다. 인용 경로를 실제 파일로 교체 |

**표기**: `[확인]` 코드·저장소에서 직접 확인 · `[조회]` 읽기 전용 원격 조회(시점 기록) · `[제안]` 분석자 제안

v2는 "소스 코드를 직접 읽지 않았다"고 선언하고 각 작업의 첫 단계를 "현재 코드 확인"으로 뒀다. v3는 그 단계를 수행했다. 아래는 그 결과다.

---

## 0. v3에서 바뀐 점

### 0.1 계획 문서 자신이 게이트를 붉혔다 (신규 finding)

확인 시점 `make test` exit 2. 원인은 계획 문서 파일 자체였다.

| 위반 | 근거 |
|---|---|
| 루트 Markdown 7개 > 상한 6 | `documentation_contract_test.go:38-40`, 실패 메시지 `root has 7 Markdown documents` |
| live 문서의 변동 수치 단언 | 스캐너(`documentation_contract_test.go:77-125`)가 계획 문서 자신의 예시 리터럴과 "P-A1 gate 통과" 문장을 검출 |

즉 계획이 세운 원칙 G5를 계획 문서 자신이 위반했다. 처리: 계획 기록을 `docs/archive/`로 이동하고 수치·테스트 개수 형태 문장을 제거했다. 이동 후 gate 결과는 §17에 receipts로 남긴다. 계획 문서 작성 규칙으로 "self-scan 금지"를 §12.2에 추가했다.

### 0.2 v2가 미래 작업으로 적힌 항목 중 이미 landed된 것

| v2 항목 | 상태 | 근거 |
|---|---|---|
| C1 HTTP 단계별 시간 | producer·rule landed | block 기록 `backend/diagnostic/http.go:180`, dominant phase rule `backend/diagnostic/analysis.go:133`, Web 표시 `frontend/app.js:292` |
| C3 반복 샘플링 | landed | `Samples` 필드 `backend/diagnostic/model.go:45`, `sample_stats` block `backend/diagnostic/sampling.go:19`, window rule `backend/diagnostic/runner.go:456`, gate `docs/TESTING.md:140`, Web validator `frontend/state.js:1545-1592` |
| C4 리졸버 비교 | 부분 | `backend/diagnostic/resolver_comparison.go:38`, finding `local_resolver_divergence` |
| A2 skip/fail 통일 | landed | gate 플래그 `cmd/checknetwork-api/portable_environment_test.go:11-13`, `Makefile:64-65`·`88-90`, 정책 문서 `docs/TESTING.md:40-43` |
| B3 스키마 단일 소스 | 부분 landed | generator `backend/diagnostic/report_schema.go`, committed schema `testdata/report-schema.json`, byte-for-byte gate `backend/api/report_schema_test.go:168`, mutation probe 같은 파일 `:191-201` |
| B4 단일 바이너리 서빙 | 부분 landed | `frontend/embed.go:14`, opt-in `CHECKNETWORK_WEB_UI=on`, gate `Makefile:82` |
| D1 증상 프리셋 | 부분 landed | `frontend/lexicon.js:123-128`, 적용 `frontend/app.js:872`, pin `frontend/lexicon.test.js:51` |
| D5 경로 해석 | 부분 landed | `backend/diagnostic/traceroute.go:58`, jump threshold `:662` |
| F Geo 공급자 off 스위치 | 부분 landed | typed disabled sentinel·strict config 전달 (commit `757a266`, `424106d`) |
| A3 ROADMAP 문장 정리 | v2 주장 미지원 | `실행complete`·`harness pins`은 ROADMAP에 없음(grep 0건). `[실행]` marker와 인용 문장은 정상 |

### 0.3 여전히 열려 있는 핵심 (잔여)

- **B1 pins 단일 소스**: `versions.env`·`pins.json` 등 단일 소스 파일이 저장소에 없다(find 확인). 제안은 `docs/SUGGESTION.md:67`에 이미 있고 ROADMAP R-3이 "mirror 변경 필요, 단파일 PR 통과 불가"를 기록한다(ROADMAP:234).
- **B2 `Result.Details` 타입화**: `model.go:93-101`이 여전히 `map[string]any`. helper `analysis.go:1364`·`1394`·`1440` 잔존.
- **C2 해석된 IP별 연결 결과**: DNS block은 `addresses`·`answer_count`만 쓴다(`backend/diagnostic/dns.go:35`). IP 순회·IP별 connect 결과·partial failure 규칙이 없다.
- **D2 vantage**: 계약 필드 없음(UI 문구에 "observation point" 표현만 존재, 예 `frontend/app.js:289`).
- **E1 Job API·E3 AIA·E4 mail·E5 CLI·E6 metrics**: 코드에 없음.

### 0.4 원격 상태 갱신 `[조회]` 2026-11-28

| 항목 | ROADMAP 기록 | 확인 시점 |
|---|---|---|
| 열린 PR | 8건 모두 open(ROADMAP:56) | **0건** |
| 릴리스/태그 | v0.1.0 미확인 | **none** (`gh release list` 빈 결과, 로컬 tag 없음) |
| HEAD CI | — | run `46082076994`: Quick ✓ 2m47s, Security ✓ 1m4s, **Full ✗ 5m14s**, required ✗ |

HEAD의 Full 실패는 계획와 무관한 red gate다(계획 문서는 untracked라 CI checkout에 없음). artifact `full-<sha>`는 14일 보존(`ci.yml:61-66`)이므로 log 조회로 원인 확인이 첫 작업이다.

---

## 1. 목표와 성공 지표 (측정 기준 갱신)

**한 줄 목표**: "검증이 잘 된 도구"에서 **"문제 원인을 더 잘 좁히고, 개발이 더 빠른 도구"**로 전환한다.

| # | 지표 | 확인 시점 | 목표 | 측정 방법 |
|---|---|---|---|---|
| M1 | 신규 finding 추가 시 수정 위치 | producer + untyped helper + consumer 3곳 + fixture | 타입 정의 1곳 + 스키마 1곳 + fixture | 실제 신규 finding PR |
| M2 | clean clone → `make test` | 도구 부재 skip 정책 landed. 단 `make test`는 `ci-policy`(Python 3)와 Android bootstrap 테스트(`scripts/test-android-env-bootstrap.sh`)를 항상 실행 — Go·Node·npm·make만으로 성립하지 않는다 | premise를 실제 dependency로 재작성 후 100% skip/passthrough | 최소 컨테이너 job |
| M3 | 핀 변경 PR이 1파일 수정으로 통과 | 미달(단파일 PR 불가 기록 ROADMAP:234) | ≥ 80% | PR 이력 |
| M4 | 필수 CI 시간 | Quick 2m47s / Security 1m4s / Full 5m14s `[조회]` | **이미 목표 충족**; regression guard로 고정 | Actions 요약 |
| M5 | 원인 후보를 좁히는 finding | registry source `backend/diagnostic/model.go:159-184`(확인 시점 기준, v2 작성 후 `intermittent_connectivity`·`local_resolver_divergence`·`traceroute_path_unstable` 추가) | C2·C4·D2 잔여 규칙 추가 | finding 레지스트리 |
| M6 | 첫 결과 표시 지연 | 동기 요청 budget 최대 301초(`runner.go:25`, `docs/TESTING.md:143`), UI는 전체 완료 후 표시 | ≤ 5초 — E1 없이는 도달 불가 | Web 실측 |
| M7 | 측정 위치 표시 | UI 문구에는 observation point 노출(`frontend/app.js:289`), 상시 배지·vantage 필드 없음 | 필드 + 배지 | UI 확인 |

> M1~M4는 개발 속도, M5~M7은 사용자 가치. 두 그룹을 함께 본다.

---

## 2. 운영 원칙 (Guardrails)

변경 없음. 단 G4·G5는 이미 gate로 강제되므로 "원칙"이 아니라 "존재하는 gate"로 취급한다.

| # | 원칙 | 구체 규칙 | 확인 |
|---|---|---|---|
| G1 | 진단의 정직성 | 모든 신규 finding은 확인한 것 / 확인 못 한 것 / 다음 단계를 포함. confidence는 증거 직접성 | `frontend/app.js` presentation model |
| G2 | 검증 인프라 예산 | 한 스프린트 30% 초과 금지. 새 hermetic 장치는 실제 장애 링크가 있을 때만 | 유지 |
| G3 | 계약 변경 묶음 | finding/compact 계약 변경은 contract-v2 한 번에 | 유지 |
| G4 | skip/fail 통일 | 환경 부재 → skip, gate 플래그 명시 요청 시 actionable error | landed: `portable_environment_test.go:11-13`, `docs/TESTING.md:40-43` |
| G5 | 문서 변동 수치 금지 | live 문서에 테스트 수·asset 수·DOM 최대치 금지, 불변 계약만 | 스캐너 landed. 잔여: asset/DOM 패턴 (§5.1) |
| G6 | 새 외부 요청은 SSRF 가드 경유 | AIA·추가 DNS·신규 프로브는 기존 dial 시점 차단 정책 사용 | 유지 |
| G7 | PR 크기 | 1 PR = 1 capability | 유지 |
| G8 | 부하 상한 우선 | 상수는 코드에 두고 문서에 반복하지 않는다. `MaxSamples` 이미 budget 계산에 반영(`runner.go:25`) | 유지 |

---

## 3. 전체 구조와 게이트 정의

```
Phase A  잔여 정책·패턴 정비        (잔여 S)   ── A2 landed, A1 패턴·corpus 잔여
Phase B  구조 토대                  (2~3주)   ── B1 pins·B2 Details 타입화 ★
Phase C  진단 깊이                 (잔여)     ── C1·C3 landed, C2 IP별 + C4 교차 규칙
Phase D  사용자 경험                (3주)      ── D1 부분, D2 vantage, D3 비교, D4 내보내기
Phase E  확장                     (4주)      ── E1 Job API ★, E2~E6 선택
Phase F  선택/장기                 (별도)
```

**gate 정의 정정(v2)**: PR path는 Quick + Security + required이며 Full job는 `github.event_name != 'pull_request'` 조건(`ci.yml:43`)으로 merge 후에만 실행된다. 따라서 Phase 종료 기준은 둘로 나눈다.

1. PR 게이트: `make ci-quick` + `make ci-workflows` + `make ci-security`
2. Phase 종료: `make ci`(Full — race·Android 포함) 확인 + CHANGELOG 갱신

Full은 JDK 17과 Android platform/build-tools 35를 요구한다(`CONTRIBUTING.md:7`). "make ci 통과"를 PR 조건으로 적으면 로컬에서 자주 충족되지 않는다. exact-SHA closure는 릴리스 태그에서만 수행한다(1차 분석의 heavy Stage gate 대체 유지).

---

## 4. Phase A — 잔여 항목

### 4.1 A1 스캐너 패턴 잔여 — S
- landed: `documentation_contract_test.go:80-84`에 5개 패턴 — test/case 형태 2종, 한국어 테스트 형태 2종, `a + b = c` 형태 1종.
- **잔여**: asset·element·DOM 최대치 패턴(v2 제안)과 통과/걸림 **corpus 테이블 테스트**. 스캐너가 주장하는 형태마다 실제로 발화하는지 synthetic violation으로 증명해야 한다(claim만 적힌 스캐너는 false pass).
- 완료 기준: corpus 테이블이 "걸려야 할 문장"을 실제로 검출하고 현행 live 문서를 통과.

### 4.2 A2 skip/fail — 종료
- landed: 부재 skip / 요청 시 fail 단일 정책, flag 이름 `CHECKNETWORK_RUN_INTEGRATION_TESTS`, Makefile pin과 behavior test. `docs/TESTING.md:40-43`에 정책 문서화 완료.
- v2가 두고 있던 "구 이름 한동안 인정" 결정은 구현에서 사라졌다. 잔여 결정: alias 필요 여부. 기본 제안 — 필요 없음(저장소 외부 consumer가 flag에 의존하지 않으므로 CHANGELOG 기록으로 충분).

### 4.3 A3 ROADMAP 문장 — 축소
- v2의 "실행complete / now the harness pins" 주장은 저장소에 없음(grep 0). `빨간 된다` 1건은 정상 한국어.
- 실제 잔여: 작업 ID 체계. ROADMAP의 M-/R-/S-/U-를 live ID로 유지하고, 이 계획 항목은 `P-A1` 형식으로 ROADMAP에 링크만 건다. ROADMAP의 영어 인용문(U-2 근거, ROADMAP:100)은 언어 혼용이 아니라 인용이므로 손대지 않는다.

### 4.4 A4 릴리스·LICENSE — 재정의
- LICENSE: 존재, Apache-2.0, 문서 계약 필수 파일 목록에 포함(`documentation_contract_test.go:20`). v2의 "없으면 추가"는 불필요.
- 열린 PR: 0 `[조회]` 2026-11-28 → PR triage 규칙은 신규 PR 규칙으로 대체.
- 릴리스: tag none. `VERSION`은 `0.1.0`. Android `versionName` 불일치 기록(ROADMAP:168)과 "단일 출처화" 기록(ROADMAP:7)은 확인 시점 build.gradle에 `versionName` literal이 발견되지 않아 후자쪽으로 정합. 릴리스 발행(ROADMAP R-2)만 잔여.
- Q3 LICENSE 결정은 Apache-2.0로 해소.

### 4.5 A5 Go 최소 버전 매트릭스 — 잔여
- CI toolchain은 single pin Go 1.26.11(`.github/actions/toolchain/action.yml:20`), `go.mod`은 `go 1.22`. 최소 버전 주장은 README:27·68, CONTRIBUTING:7에 있으나 CI로 검증되지 않는다.
- 작업: 최소 버전 + CI 버전 2개로 `build`/`vet`/`backend` test. 완료 기준: 주장이 gate로 증명.

### 4.6 A6 검증 인프라 동결 — 유지
- ROADMAP에 한 줄 추가: 새 hermetic/격리 장치는 실제 장애 이슈 링크가 있을 때만(G2).
- pure-Go ERE evaluator는 v2 추정(약 100줄)이 아니라 `docs/SUGGESTION.md:68` 기록대로 약 15줄.

---

## 5. Phase B — 구조 토대

### 5.1 B1 핀 단일 소스 — M (열려 있음)
- 확인: 단일 소스 파일 없음. mirror 지점 = Dockerfile·validator·contract test·prose.
- v2 가정 정정: Dependabot은 per-directory PR이라 임의로 만든 `pins.env`를 갱신할 수 없다. 선택지는 둘 —
  1. 값 owner를 한 파일로 줄이고 gate가 mirror를 그 파일에서 regenerate,
  2. `make pins-update`로 생성된 PR을 Dependabot 대신 사용하는 경로.
- 보안 가치(독립 재감사)는 유지한다. 값 위치만 단일화하고 검증 로직을 약화하지 않는다(R7).

### 5.2 B2 `Result.Details` 타입화 — L ★
- 확인: `model.go:93-101` `Details map[string]any`. helper `stringDetail` `analysis.go:1364`, `integerDetail` `:1394`, `timeDetail` `:1440`. 확인 시점 helper 호출 다수 잔존. consumer도 detail을 재추출한다(`frontend/state.js`, `frontend/app.js`, `android/.../ReportParser.java:552`).
- v2 대비 개선: kind별 키 목록을 손으로 만들 필요가 없다. producer shape registry `backend/diagnostic/finding_contract.go:104`가 kind별 block을 이미 기계적으로 표현하고, 스키마가 그것을 반영한다(`report_schema.go:12` notes). B2 첫 단계는 "registry에서 kind→struct 매핑derive"다.
- 순서(unchanged): checker 단위 PR, 각 PR에서 기존 fixture·golden **무변경** 통과 = wire 불변 증명, 마지막 이관 후 helper 제거.

### 5.3 B3 스키마 — 부분 landed
- landed: generator + committed schema + byte-for-byte gate + mutation probe.
- 잔여: OpenAPI endpoint layer(`/api/v1` reports·checks·healthz), Web `@ts-check` + `tsc --noEmit`(저장소에 없음 — `tsconfig`·`@ts-check` grep 0), Android model 생성.
- JSON Schema로 표현 불가능한 관계(canonical spelling, block 내 키 집합, threshold semantics)는 fixture·mutation corpus 소유로 유지한다 — generator own notes에 이미 그렇게 적혀 있다.

### 5.4 B4 내장 서빙·포트 — 부분 landed
- landed: `go:embed`(`frontend/embed.go:14`), opt-in `CHECKNETWORK_WEB_UI=on`, gate `web-test-embedded-browser`(`Makefile:82`).
- 잔여: 기본값 전환. 확인 시점 UI 기본 API 주소는 `frontend/index.html:28`(9090), 직접 실행 기본 `127.0.0.1:8080`(`cmd/checknetwork-api/main.go:275`), Compose API `:8080` + allowed origins 8090(`compose.yaml:13-14`). ROADMAP:37·93의 3포트 문제는 살아 있다.
- 완료 기준: 기본값 전환 후 기존 asset closure gate 재사용(G2 — 새 장치 만들지 않는다).

---

## 6. Phase C — 진단 깊이

### 6.1 C1 단계별 시간 — producer/rule landed, 잔여는 rule 분리
- 잔여: dominant phase 하나로 응답 지연을 판정하는 규칙(`analysis.go:133`)을 phase별 finding으로 분리(DNS 지연 vs TTFB 지연 구분). Web은 dominant phase만 표시한다(`frontend/app.js:292`, `:406`) — phase 값 전체 표시 여부 결정 필요.
- 값 합이 총 시간과 모순되지 않는 규칙(재사용 connection·redirect)은 consumer internal consistency gate가 이미 일부 담당한다(`frontend/state.js` block validator). 문서화 대상.

### 6.2 C2 해석된 IP별 연결 — 열려 있음 ★ 잔여 핵심
- anchor: `dns.go:35`이 `addresses`·`answer_count`만 쓴다.
- 작업: 해석 결과 순회, IP 상한(상수는 코드에 두고 문서에 반복하지 않는다), IP별 connect 결과·시간, 부분 실패 / IPv6만 실패 / 전체 실패 규칙, 초과분 `omitted` 보고(기존 `displayed + omitted` 관례).
- 완료 기준: partial failure fixture, finding 등록, 기존 단일 IP 동작 불변.

### 6.3 C3 반복 샘플링 — landed
- shape 확인: `SampleStats`는 `count`·`successes`·`failures`·`success_rate`·`p50_ms`·`p95_ms`·`jitter_ms`·`latency_distribution_available`(`sampling.go:19-29`). v2 sketch의 `n`/`min`/`max`는 실제 shape가 아니다.
- landed: 요청 옵션 `samples`(1~10, traceroute 금지 — `runner.go:284-287`), window rule(`runner.go:456`, gate `docs/TESTING.md:140`), finding `intermittent_connectivity`, consumer consistency(`frontend/state.js:1585`, `android/.../ReportParser.java:552`).
- 잔여: UI 표시와 window가 `samples × timeout`을 담는 경우의 표시 규칙 확인.

### 6.4 C4 이름 vs 연결 교차 — 규칙 잔여
- landed: resolver 비교(`resolver_comparison.go:38`, failed-lookup gap semantics)와 `local_resolver_divergence`.
- 잔여: "이름 해석은 실패, 같은 대상 IP 직접 연결은 성공" 교차 규칙과 대상 짝짓기 결정(Q5).

### 6.5 contract-v2 병합
- 스키마가 이미 `stage_timing`·`sample_stats`·`resolver_comparison`·`addresses`를 안다. contract-v2의 실질 잔여는 C2 block과 D2 vantage뿐이다.

---

## 7. Phase D — 사용자 경험

| 항목 | 상태 | 잔여 |
|---|---|---|
| D1 프리셋 | 부분 landed — `website`·`mail`·`ssh`·`slow` (`frontend/lexicon.js:123-128`) | 정의 데이터(JSON) 분리, "인터넷 전체"/"해외 비교" 2종, 프리셋 추가가 코드 수정 없이 가능해야 함 |
| D2 vantage | 열려 있음 | `vantage` 필드 없음. egress/ASN/resolver/measure 시각. GeoIP·ASN enrichment 재사용 가능(`backend/diagnostic/geoip.go`, `docs/ASN-CONTEXT.md`). 기본 off/opt-in, SEC 반영 |
| D3 비교 | 열려 있음 | client-only diff. server 저장 없음 |
| D4 문의용 요약·익명화 | 열려 있음 | canary 패턴 재사용(`backend/api/error_contract_test.go:160`, `trace_observation_witness_test.go:177`) |
| D5 경로 해석 | 부분 landed | ECMP/경로 분산 표시 없음. ECMP grep 0 |

U-2·U-3은 ROADMAP에서 완료로 표시돼 있다(ROADMAP:20, 체크리스트 ROADMAP:~U-2/U-3). 이 계획의 D1은 U-3 확장이고, D2는 U-4 경계와 겹친다. ROADMAP live ID를 그대로 쓰고 이 계획은 확장만 적는다.

---

## 8. Phase E — 확장 (전 항목 미착수)

- **E1 Job API + SSE** ★: `/jobs`·`text/event-stream` 코드 없음. M6은 이 항목 없이는 도달 불가능 — UI가 전체 완료 후 표시하고 최대 window가 301초(`runner.go:25`)이기 때문. 제약 유지: 동일 인증·rate limit·admission, in-memory TTL 15분, unguessable job id, 로그에 opaque ID만, key별 소유권·개수 상한.
- **E2 프로브 방식 선택**: 스파이크 선행. 비root UID 65532(`Dockerfile:34`), raw socket 권한 확인 필요. 가능 방식만 capability로 노출하고 결과에 방식 표기.
- **E3 TLS 체인**: AIA grep 0. G6 경유 + 응답 크기·시간 상한.
- **E4 메일 심화**: STARTTLS는 테스트 전용 사용(`tls_integration_test.go:247`), DMARC/SPF grep 0. `verification_scope` 값 추가(G1).
- **E5 CLI**: `cmd/checknetwork` 없음(현재 `cmd/`에는 `checknetwork-api`만).
- **E6 metrics**: `/metrics` 없음.

---

## 9. Phase F — 선택/장기

변경 없음. Geo off 스위치가 이미 landed(`docs/TESTING.md`·`docs/GEO-DETAILS.md` 경유)므로 "외부 조회 비활성 모드"는 F 요구사항이 아니라 기존 기능이다. Android 온디바이스 스파이크는 D2 이후.

---

## 10. 일정 (1인, 주 20시간 가정)

v2 일정은 이미 landed된 C 항목 위에 다시 쌓혀 있었다. 확인 시점 잔여 기준으로 다시 놓는다.

| 주차 | 작업 | 산출 |
|---|---|---|
| 1 | HEAD Full red 원인 확인(artifact), plan 문서 위치·self-scan 정리, A1 corpus, A5 매트릭스 | gate green, A5 PR |
| 2~3 | B1 pins, B2(dns·tcp) | pins 단일 소스, 이관 1차 |
| 4 | B2(http·tls·traceroute·greeting) | untyped helper 제거 |
| 5 | B3 잔여(`@ts-check` + OpenAPI), C1 rule 분리 | type gate |
| 6~7 | C2, C3 표시 | IP별 결과, partial failure |
| 8 | C4 규칙, contract-v2 잔여 block | cross rule |
| 9~10 | D1 확장, D2 vantage | 프리셋 JSON·필드 |
| 11 | D3, D4 | 비교·내보내기 |
| 12 | D5, 릴리스 준비(R-2) | v0.2.0 |
| 13~16 | E1, E2 스파이크, E3 | Job API |

> 일정은 B2 규모에 가장 민감하다. B2가 4주를 넘기면 checker 단위 PR로 쪼개고, 이미 이관된 checker의 신규 필드(C2)부터 시작한다.

---

## 11. 의존성

```
A1 corpus ─> (self-scan 규칙 유지)
B1 pins ─────────────> Dependabot 경로 결정
B2 ──┬──> C1 rule 분리, C2, C4 ──> contract-v2 잔여 block ──> D1~D5
     └──> B3(@ts-check) ───────────────────────────────────> E1, E5
B4 (독립, 병행)
D2(vantage) ──> F(Android 온디바이스, 멀티 vantage)
E1(Job API) ──> F(스케줄·멀티 vantage)
```

---

## 12. 작업 규칙

### 12.1 Definition of Ready
- 현재 코드 확인 완료(경로·함수명이 인용으로 확정됨)
- 완료 기준이 테스트 가능한 문장으로 적힘
- 부하·SSRF·프라이버시 영향 메모 존재(해당 시)

### 12.2 Definition of Done
- PR 게이트(Quick+Security+workflows) 통과, Phase 종료 시 Full 확인, CHANGELOG 항목 추가
- live 문서에 변동 수치 금지(G5) — **계획 문서 자신도 스캐너 대상이 된다**: 문서 예시·"N 테스트" 형태를 본문에 쓰지 않는다. 문서로만 바꾸는 PR은 문서 gate만으로 통과해야 한다(G5·§13.4)
- 새 finding이면 G1 문구 포함
- contract 변경이면 §12.3 체크리스트

### 12.3 contract 변경 체크리스트
1. producer(Go) field·finding code 추가 + shape registry 갱신(`finding_contract.go:104`)
2. schema generator 산출물 regenerate(committed schema byte 비교)
3. 하위 호환 optional로 먼저 병합(구 클라이언트 무손상)
4. fixture·mutation corpus 확장, producer-witnessed scenario 사용
5. Web → Android consumer validator + cross-layer pin 동시 갱신
6. `docs/API.md`·CHANGELOG 갱신, 호환 매트릭스 통과(pinned rows `finding_contract_test.go:59`)

### 12.4 PR 규칙
- 1 PR = 1 capability. 리팩터링 PR은 "wire 불변" 증명 필수
- 핀 변경 PR은 B1 이후 1파일 수정으로 통과
- Android pin은 wrapper gate를 통해 regenerate(fixture hash pin이 committed fixture regenerate와 같은 change set에 있어야 함)

---

## 13. contract-v2 초안 (실제 wire shape 기준으로)

```jsonc
// C1 — landed. phase 키는 "관측된 phase만" 기록; absent = not observed, never zero.
"stage_timing": { "dns_ms": 12, "connect_ms": 25, "tls_ms": 48, "ttfb_ms": 310 }

// C3 — landed shape. nearest-rank percentile, integer-only.
"sample_stats": { "count": 5, "successes": 4, "failures": 1, "success_rate": 80,
                  "p50_ms": 25, "p95_ms": 90, "jitter_ms": 12,
                  "latency_distribution_available": true }

// C4 — landed. failed lookup은 divergence로 비교되지 않는다.
"resolver_comparison": { ... }

// C2 — 잔여. 상한 초과분은 omitted 카운트로 보고.
"addresses": [ { "ip": "203.0.113.10", "family": "v4", "connect": "ok", "connect_ms": 22 } ]

// D2 — 잔여. 기본 opt-in.
"vantage": { "label": "api.example.net", "egress_ip": "198.51.100.7",
             "egress_asn": "AS64500", "resolver": "system", "measured_at": "..." }
```

finding 이름(v2 제안 → 실제 registry 상황):

| v2 제안 | 실제 | 결정 |
|---|---|---|
| `http_slow_ttfb` | `http_slow_server_response` 사용 중 | 신규 `http_slow_dns`만 추가 검토 |
| `intermittent_failure` | `intermittent_connectivity` 존재 | rename 불필요 |
| `name_vs_ip_mismatch` | `local_resolver_divergence` 존재 | 추가 규칙만 필요 |
| `address_partial_failure` | 없음 | C2에서 신규 등록 |
| `ipv6_only_failure` | 없음 | C2에서 신규 등록 |

---

## 14. 리스크와 완화

| # | 리스크 | 완화 |
|---|---|---|
| R1 | B2 규모 과다 | checker 단위 PR, wire 불변 증명, registry에서 derive |
| R2 | contract v2 파급 | 하위 호환 optional 먼저, G3 묶음 |
| R3 | 샘플링·IP별 검사 부하 | 상수 코드 소유, 문서 반복 금지. `MaxSamples` 반영 완료 |
| R4 | 비root 컨테이너 raw socket | 스파이크 선행, capability로 가능 방식만 노출 |
| R5 | AIA가 새 SSRF 경로 | G6, 크기·시간 상한, 가드 경유 테스트 |
| R6 | 검증 인프라 재팽창 | G2·A6, 스프린트 회고에서 비율 확인 |
| R7 | pin 단일화로 독립 재감사 약화 | 위치만 단일화, 검증 로직 유지 |
| R8 | 외부 Geo/ASN 약관 | 공급자 추상화, off 모드(이미 landed) |
| R9 | 이력 저장 개인정보 | 정책 선결정 전 착수 금지 |
| R10 | 계획 문서가 자기 규칙을 위반 | self-scan 규칙(§12.2)과 corpus 테이블로 증명 |

---

## 15. 소유자 결정 필요

| # | 결정 | 기본 제안 | 상태 |
|---|---|---|---|
| Q1 | 주 사용자(일반/고객지원/엔지니어) | 고객지원·엔지니어 우선 | 열려 |
| Q2 | 배포 모델(self-hosted / 공개) | self-hosted 우선 | 열려 |
| Q3 | LICENSE | Apache-2.0 존재 — 결정 해소 | **완료** |
| Q4 | R-1 이름·모듈 경로 | 보류 유지 | 보류 |
| Q5 | C4 짝짓기(preset 생성 vs `group`) | preset 생성 | 열려 |
| Q6 | B4 전환 범위 | embed 서빙 추가, nginx 경로 공존, 기본값 전환 시점 결정 | 열려 |
| Q7 | Android 스파이크 수행 | D2 이후 | 열려 |
| Q8 | Dependabot 경로(설정 vs `make pins-update`) | pins-update 스크립트 | 신규 |

---

## 16. 하지 않을 것 (Parking lot)

변경 없음: 새 hermetic/격리 장치(G2), CI 생성 count report(사용자 보류), MTU/PMTUD, 이력 DB·SaaS 멀티테넌시, R-1 이름 변경.

---

## 17. Receipts (확인 시점 2026-11-28)

- `make test` (HEAD `dbc8162`, 확인 시점): exit 2. 두 finding은 계획 문서 파일에서 발생(루트 Markdown 상한, live 문서 수치 단언).
- 같은 gate 재실행(`go test ./backend/diagnostic -run 'TestDocumentationContractRequiredFilesAndLocalLinks|TestLiveDocumentationDoesNotAssertTestCounts' -count=1 -v`, un-piped): exit 0 — 두 case PASS. 계획 문서 이동·문구 정리로 plan 기원 finding은 해소되었고, 남은 red는 아래 Full gate다.
- `[조회]` run `46082076994`: Full job exit 2 (step "Full gates including race and Android variants"), Quick·Security green. 원인은 artifact `full-<sha>` 보존 기간 내 조회 필요. log는 API로 내려받지 못해 확인 불가로 남긴다.
- `gh` read-only: 열린 PR 0, release none, tag none.
- 문서 contract 정합: `docs/archive/README.md:7`이 "루트 PLAN.md 상한 준수를 보관 기록으로 이동" 규칙을 이미 기록하고 있다. 이 계획은 그 규칙을 따른다.

## 18. 첫 주 체크리스트

| 일 | 작업 |
|---|---|
| 1 | HEAD Full red 원인(artifact 조회) → red gate 원인 커밋/환경 분리. 계획 문서 위치·self-scan 정리(§0.1) |
| 2 | A1 잔여 패턴 + 통과/걸림 corpus 테이블 |
| 3 | A5 Go 최소 버전 매트릭스(PR gate에 추가) |
| 4 | B1 pins 조사(단일 owner 파일 + Dependabot 경로 결정, Q8) |
| 5 | B2 사전 조사: shape registry에서 kind→struct 매핑 derive, 이관 순서 확정 |

---

## 부록 A. 확인 완료 / 잔여 매핑

| 항목 | 상태 |
|---|---|
| Actions 실행 기록 | ROADMAP:56 기록은 as-of 값. `[조회]`로 갱신(§0.4) |
| LICENSE | Apache-2.0 존재, contract 필수 파일 |
| pure-Go resolver·`required_tools` | 유지(G2) — v2의 "약 100줄" 추정 정정 |
| 스키마 single source | landed, `@ts-check`·OpenAPI 잔여 |
| 포트·소스 실행 | 잔여(기본값 미전환) |
| kind별 Details 키·타입 | registry·schema에서 machine-readable로 확인 가능 |
| CI 계층 | Quick/Full/Security/required + Full PR 제외 조건 |

## 부록 B. 아직 확인하지 못한 항목

- Full gate 실패 원인(log 미확보). Android 게이트 prerequisites 미실행.
- 브랜치 보호·security settings 상태(ROADMAP:11 기록 이후 재조회 필요, 쓰기 설정 변경은 별도 승인).
- Android `versionName` 출처(ROADMAP:7과 ROADMAP:168 중 어느쪽이 current인지 build 파일 확인 필요 — 확인 시점 gradle 파일에 `versionName` literal 없음).
- 브라우저·Docker gate 로컬 실행 결과.
