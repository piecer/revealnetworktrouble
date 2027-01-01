# Changelog

`VERSION`은 소스 버전이다. 아래 발행일은 GitHub Release의 UTC 시각을 기준으로 한다.

## [Unreleased]

## [0.1.0](https://github.com/piecer/revealnetworktrouble/releases/tag/v0.1.0) — 2026-12-31

첫 공개 릴리스다. 태그 `v0.1.0`은 [커밋 `e4f7dda`](https://github.com/piecer/revealnetworktrouble/commit/e4f7ddae731b5a2d01560da514f9c26b9aae8dee)를 가리킨다. [태그 CI](https://github.com/piecer/revealnetworktrouble/actions/runs/52987626281)가 통과한 뒤 한국 시간 2027-01-01 00:27에 발행했다.

- **배포:** Linux amd64·arm64, macOS arm64, Windows amd64용 실행 파일과 내장 웹 화면을 패키지로 제공한다. [SHA256SUMS](https://github.com/piecer/revealnetworktrouble/releases/download/v0.1.0/SHA256SUMS)는 압축 파일용이며, 각 패키지에는 `START-HERE.txt`와 `CONTENTS.sha256`이 있다.
- **진단:** DNS 레코드와 IPv4·IPv6 연결 비교, HTTP 단계별 지연, TLS 인증서와 SSH·메일 초기 응답 확인, 한국어·영어 요약 및 저장한 JSON 보고서 비교를 지원한다.
- **화면:** 2D·3D 경로 그래프와 지도, IP 라벨, 접이식 메뉴와 다크 모드를 제공한다. IPAtlas 연동은 선택 사항이다.
- **검증 범위:** Linux amd64는 직접, arm64는 QEMU에서 실행했다. macOS와 Windows는 빌드와 파일 형식만 확인했다. 발행자 서명·공증, Android APK 및 GHCR 이미지는 이번 배포에 포함하지 않았다.

## 첫 릴리스 전 구현 기록

아래 항목의 버전과 보류 사항은 각 변경 당시의 기록이다.

### 첫 사용 경험 — 선택적 내장 UI

- `CHECKNETWORK_WEB_UI=on`으로 같은 바이너리·listener에서 정적 Web UI와 API를 제공한다. 기존 API-only 기본값과 standalone Web/API 두 이미지는 유지한다.
- 내장 UI는 API 주소 입력 없이 현재 페이지 origin으로 연결하며 CSP·nosniff·frame/referrer 정책과 명시적인 production asset 경계를 적용한다. API 인증·readiness 계약은 유지한다.
- 실제 시작 경로와 분리 배포 보존 회귀, 선택적 실제 바이너리 Chromium gate를 추가한다. 공개 릴리스 발행·Android·운영 배포는 이번 추가에 포함하지 않는다.

### 배포 — 단일 포트 serving 기본값

- Compose 기본 구성을 service 하나로 전환한다: 같은 listener에서 Web workspace와 API를 같은 origin으로 제공하고 host loopback publish를 하나의 포트(기본 `127.0.0.1:8090`)로만 노출한다.
- 화면과 API를 분리하는 두 포트 구성(Web `3000`, API `8090`)은 `standalone-web` profile로 선택할 때만 시작된다.
- Compose 노출 경계와 build identity 계약 테스트를 단일 포트 기본값과 profile 경로 양쪽에 대해 회귀 검사로 갱신했다. binary 기본값 `off`와 릴리스 검증 경계는 유지한다.

### 테스트 계층 — Compose 계약의 clean-environment 강제 집행

- Compose 구성 계약(default single-port, loopback-only host publication, opt-in `standalone-web` profile, documented environment와 shared build args, exec-form healthcheck)을 Docker CLI 없이 기본 Go suite에서 실행하는 pure-Go resolver를 추가한다. 실제 Compose CLI는 Docker가 존재할 때만 같은 결과를 교차 검증한다.
- resolver는 `compose.yaml`이 사용하는 YAML subset만 읽고 subset 밖의 구성(anchors, merge keys, tags, multi-document, block scalar, flow mapping, compact mapping, duplicate key, tab 들여쓰기, CRLF)은 조용히 오독하지 않고 gate가 실패한다.
- skip 경로와 CLI 호출 없음을 확인하는 regression tests를 추가한다(`TestComposeContractIsEnforcedWithoutDocker`), 명시적으로 요청한 opt-in gate의 CLI 부재는 actionable error로 유지한다.
- canonical SemVer ERE 판정을 external `grep` 대신 pure Go subset evaluator로 수행한다(POSIX ERE와 semantics가 같은 construct만 허용, 그 밖은 fail-closed). `grep -E`가 존재할 때만 같은 corpus로 교차 검증한다.
- pure resolver와 real Compose CLI의 결과 일치는 gate로 검증한다: `TestRealComposeCLIResolvesIdenticallyToPureResolver`는 Compose CLI가 존재할 때만 같은 corpus로 실행되고, 다른 Compose CLI 버전과 diverge하면 실패한다. Android·브라우저·운영 환경 acceptance는 이 변경으로 해결된 것이 아니다.

### 클린 환경 prerequisite 계약

- `scripts/ci-clean-archive.sh`와 `scripts/ci-clean-archive-test.sh`는 work 전에 스스로 선언한 tool prerequisite set(`required_tools`)을 검사하고, 부재하면 cryptic exec error가 아니라 tool 이름을 지정한 actionable error로 실패한다.
- fixture를 선언된 tool만으로 구성한 PATH에서 실행해 undeclared binary 의존이 없음을 증명한다. 이 실행이 `tar` 의존을 발견해 선언 set에 추가했다. `make`은 gate prerequisite이고 fixture는 fake make로 대체한다.
- harness는 `GOTOOLCHAIN=local`, `GOPROXY=off`, `GOSUMDB=off`로 toolchain download을 시도하지 않는다. 회귀 검사: `TestCleanArchiveContractDeclaresAndChecksItsToolPrerequisites`.

### 문서 정책 — live 문서의 테스트 수 주장 금지

- live 문서(root Markdown, `docs/` direct children, `android/README.md`)는 테스트 수·case inventory를 주장하지 않는다. 과거 reading은 `docs/archive/` record에만 두고 current cardinality는 gate 실행으로 관측한다. contract test가 단언하는 fixture cardinality는 유지한다.
- live 문서에 테스트 수 주장이 나타나면 `TestLiveDocumentationDoesNotAssertTestCounts`가 실패한다(RED로 확인 후 문서 rewriting으로 green). CI가 생성하는 count report는 보류한다.

### Go 표준 라이브러리 보안 갱신 — 2026-11-11

- 실제 source/추출 binary 검사에서 GO-2026-6859가 검출된 Go 1.26.10 후보를 제외하고 CI·Docker builder·offline validator·fixture를 Go 1.26.11로 함께 갱신한다.
- 공식 builder index digest를 고정하고 취약한 1.26.10 산출물 거부 및 README 실행 툴체인의 회귀 검사를 추가한다. 과거 검증 기록은 당시 버전과 수치를 보존한다.
- 변경된 정확한 후보 SHA에서 보안·재현 빌드·전체 CI를 다시 통과해야 하며, 버전 갱신 자체를 공개 릴리스 승인으로 간주하지 않는다.

### 보안·자동화 — 734885a

- trusted-local의 non-loopback bind에 exact `CHECKNETWORK_EXPOSE_TRUSTED_LOCAL=yes` 승인과 startup WARN을 요구한다. 기본 Compose의 host loopback 공개를 유지한다.
- 실제 startup WARN, proxy forwarded-header 인증/rate-limit 경계 및 release smoke 실행 인자의 회귀 검증을 추가했다.
- PR Quick/Security, main/merge queue/정기 Full, fail-closed aggregate와 검증 전용 exact-SHA release candidate workflow, 고정 toolchain 및 Dependabot 설정을 추가했다.
- source-map-js 1.2.2와 undici 8.12.4, CI Go 1.26.10으로 보안 findings를 최소 보완했다. vendor advisory 수정 버전 하한도 정책 테스트로 검사한다.
- production verifier의 inventory 기준점 전에 exact borrowed Alpine/nginx base를 준비하고 identity/platform을 검증한다. 파생 archive를 daemon에 load하지 않는다.
- 로컬 Full/Quick/Security 및 독립 리뷰 기록을 추가했다. GitHub required-check 원격 활성화와 실제 clean-SHA 릴리스 성공으로 간주하지 않는다.

### 문서 정비 — 진행 중

- 현재 아키텍처와 과거 Stage 기록을 분리하고 한국어/영어 사용 안내, 기여·보안 정책을 정리한다.
- README에 사전부터 있던 공통 경로 초안은 실제 지원 기능과 구분해 [이력](docs/archive/IMPLEMENTATION-HISTORY.md)에 보존한다.
- 사용자 결정에 따라 Apache Software Foundation의 Apache-2.0 원문을 `LICENSE`에 추가했다.
- 비공개 보안 신고 채널, 원격 metadata/CI 반영, 실기기 acceptance 및 공개 릴리스는 별도 결정/검증 항목이다. 사용자는 이번 작업의 원격 변경 없이 로컬 커밋만 승인했다.

과거 기능·계약·수치의 원문은 [구현 이력](docs/archive/IMPLEMENTATION-HISTORY.md), 과거 실행 증거는 [이전 Phase 2 검증](docs/archive/PHASE2-VERIFICATION.md)을 참조한다.
