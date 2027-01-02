# REST API v1

[외부 LLM 호출 가이드](LLM.md) · [OpenAPI 3.1 단일 파일](openapi.json) · [운영 설정](OPERATIONS.md) · [오류와 재시도](#오류와-재시도)

측정은 **API 프로세스의 네트워크**에서 이루어진다. HTTP 도구에 주소를 등록할 때는 경로를 제외한 origin을 지정한다. 기본값은 Go 직접 실행 `http://127.0.0.1:8080`, Compose 호스트 `http://127.0.0.1:8090`이다. 명세는 저장소 파일이며 서버에 `/openapi.json` 경로가 생기는 것은 아니다.

| 메서드와 경로 | OpenAPI `operationId` | 성공 시 반환 |
|---|---|---|
| `GET /api/v1/checks` | `getChecks` | 검사 종류·모드·상한 |
| `GET /api/v1/health` | `getHealth` | API 빌드 식별 정보 |
| `POST /api/v1/reports` | `createReport` | 대상별 결과가 담긴 동기 보고서 |
| `POST /api/v1/tls-expiry` | `checkTLSExpiry` | HTTPS 원본별 인증서 만료 시각 또는 확인 실패 이유 |
| `POST /api/v1/ip-context` | `lookupIPContext` | 명시적으로 선택한 공인 IP 하나의 별도 정보 |
| `GET`, `HEAD /livez` | `getLiveness`, `headLiveness` | 프로세스 생존 여부 |
| `GET`, `HEAD /readyz` | `getReadiness`, `headReadiness` | 기동·종료 상태 및 경로 검사 준비 여부 |

### 인증과 전송

이 문서는 `checknetwork-api` 계약이다. [팀 서비스](../service/README.md)의 HTTPS 웹은 세션·CSRF, 외부 자동화는 별도 API 전용 Bearer를 사용한다. 선택형 로컬 포트는 같은 출처의 무로그인 콘솔용이다. 모든 경로에 진단 종류·주소·요청량 제한이 추가된다. 기존 `public` API 키를 팀 서비스에 재사용하지 않는다.

- `public`은 `/api/v1/*`의 업무 호출마다 `Authorization: Bearer <API_KEY>`가 필요하다. HTTPS와 출발지별 요청 제한을 사용한다. `health`와 `checks`도 한도를 소비하며 프록시 뒤에서는 직접 연결한 주소 기준이다. `trusted-local`은 인증이 없고 사설 주소 검사도 가능하므로 외부에 공개하지 않는다.
- POST는 `Content-Type: application/json`으로 UTF-8 JSON 객체 하나만 보낸다. 키의 대소문자를 지키고 중복 키, `null`, 미사용 필드를 보내지 않는다. 정수는 `3.0`, `3e0`, `"3"`이 아닌 `3`처럼 쓴다. OpenAPI는 권장 입력 구조를 기술하며 원문 토큰, 바이트 수, 공인 IP 여부, 주소별 정책, 필드 간 산술 관계는 별도로 확인한다.
- `/api/v1/` 아래의 `OPTIONS`는 인증·할당량을 적용하지 않는 CORS 사전 요청으로 `204`와 빈 본문을 돌려준다. 도구로 등록할 필요가 없다. 브라우저의 CORS 허용은 인증이 아니다. `HEAD`는 아래 두 운영 경로에만 사용한다.

## `GET /api/v1/health`

빌드 식별자를 반환한다. 아래는 기본 Go 개발 실행의 예다. Compose 기본 빌드는 `0.1.0-dev`와 0으로 채운 40자리 revision을 사용한다. 릴리스 빌드는 `VERSION`과 40자리 소문자 Git SHA를 사용한다. 이 값만으로 준비 상태나 배포 출처를 보증하지 않는다.

```json
{"status":"ok","version":"dev","revision":"dev"}
```

추가 필드는 없다.

## `GET|HEAD /livez`, `GET|HEAD /readyz`

두 운영 경로는 정확한 경로에서만 인증과 요청 제한을 거치지 않는다. `HEAD`는 GET과 같은 상태·헤더 및 빈 본문을 반환한다. 다른 메서드는 `405`, `Allow: GET, HEAD`, `{"status":"method_not_allowed"}`를 반환하며 업무 API 오류 본문과 다르다. `/livez`의 GET은 프로세스 생존만 나타내며 `200 {"status":"live"}`다. `/readyz`의 GET 응답은 다음뿐이다.

- `200 {"status":"ready"}`
- `503 {"status":"not_ready","reason":"starting"}`
- `503 {"status":"not_ready","reason":"draining"}`
- `503 {"status":"not_ready","reason":"traceroute_unavailable"}`

준비 상태는 기동·종료 단계와 서버의 로컬 traceroute 실행 가능 여부만 반영한다. 특정 대상의 연결 상태, GeoIP 공급자 상태, 일시적인 연결·검사 자원 포화 여부는 확인하지 않는다.

- 기동 시 신뢰하는 배포 환경의 `PATH`에서 traceroute를 찾고 `127.0.0.1`로만 실행해 경로와 인자 형식을 결정한다. 검사 전체 2초, 표준 출력·오류 합계 32 KiB 제한이다. 실행 파일이 없거나 어떤 형식으로도 시간·용량 안에 성공하여 루프백 도달을 확인하지 못하면 `traceroute_unavailable`이다. 실행 중에는 다시 탐색하거나 다른 인자 형식으로 전환하지 않는다.
- `traceroute_unavailable`은 대상에 도달하지 못했다는 뜻이 아니라 경로를 관측하지 못했다는 뜻이다. 화면과 내보내기에는 서버 문구나 대상 대신 `Traceroute capability was unavailable, so no route observation was established.`를 사용한다.
- 종료 준비 중에도 `/livez`는 200이지만 `/readyz`는 503이다. 유효한 업무 경로는 인증과 요청 제한을 먼저 적용한 뒤 `503 server_draining`과 `Retry-After`를 반환한다. 이때 요청 본문을 읽거나 검사를 시작하지 않는다. 경로에 접미사를 붙이거나 문자를 이스케이프한 별칭은 운영 경로가 아니다.

## `GET /api/v1/checks`

현재 서버의 응답이다. `kinds`에 `traceroute`가 있어도 실행 파일이 준비됐다는 뜻은 아니다. `/readyz`의 `traceroute_unavailable`은 다른 종류까지 중단됐다는 뜻도 아니다. `samples` 상한, IP 조회·Geo 상세 지원 여부, 인증 모드는 이 응답에 없다.

```json
{
  "kinds": ["dns", "tcp", "http", "https", "traceroute", "ssh", "smtp", "submission", "smtps", "imap", "imaps", "pop3", "pop3s"],
  "topology_modes": ["full", "compact"],
  "limits": {
    "max_targets": 20,
    "max_traceroute_attempts": 10,
    "timeout_ms_min": 100,
    "timeout_ms_max": 30000,
    "compact_topology_nodes": 500,
    "compact_topology_links": 1000,
    "compact_response_bytes_exclusive": 1048576,
    "compact_geo_bundle_bytes": 4096
  }
}
```

## `POST /api/v1/ip-context`

`{"address":"1.1.1.1"}`처럼 공인 IPv4 또는 IPv6 하나만 보낸다. 공백을 포함해 최대 256바이트이며 쿼리(빈 `?` 포함), 호스트명, 포트, zone, IPv4 매핑 IPv6, 비정규 표기를 허용하지 않는다. `trusted-local`도 동일하다. 잘못된 JSON·중복 키는 `400 invalid_json`, 잘못된 주소·추가 필드·쿼리는 `422 invalid_request`, 본문 초과는 `413 request_too_large`다.

사용자가 현재 보고서에서 응답한 공인 홉을 선택하고 시스템 해석기·RDAP·RIPE로의 전송을 승인한 경우에만 요청한다. 서버는 보고서를 저장하지 않으므로 소속 확인은 호출자의 책임이다. 진단·Geo 결과나 내보내기에는 추가되지 않는다.

성공 본문은 최대 16,384바이트다. `schema_version: 1`, 요청과 동일한 `address`, `source`, `fetched_at`, `expires_at`, `reverse_dns`, `registration`, `routing`을 확인한다. HTTP 200 안에서도 각 조회와 `routing.origins[].rpki`의 `status`가 다를 수 있다. 빈 200은 성공 응답이 아니다. [필드·상태별 제약](IP-CONTEXT.md) · [Web](IP-CONTEXT-WEB.md) · [Android](IP-CONTEXT-ANDROID.md)

## `POST /api/v1/tls-expiry`

운영 권한이 있는 사이트의 갱신 일정을 확인한다. API 서버에서 각 원본 주소에 직접 TLS 1.2 이상으로 연결하며 HTTP 요청·리디렉션·인증서 검증 생략은 하지 않는다. 서버에는 목록을 저장하지 않는다.

```json
{"sites":["https://example.org","https://www.example.org:8443"]}
```

- 쿼리 없이 최대 8,192바이트, `sites` 한 키만 허용한다. 중복 없는 HTTPS 원본 주소 1~20개를 보낸다. 소문자 ASCII 호스트명(국제화 도메인은 Punycode), 정규 IPv4 또는 대괄호로 감싼 정규 IPv6를 사용한다. 포트는 1~65535이며 443은 생략한다. 인증 정보·경로(마지막 `/` 포함)·쿼리·fragment·zone·IPv4 매핑 IPv6는 거절한다.
- `Content-Type: application/json`이 필요하다. 잘못된 JSON은 `400`, 본문 초과는 `413`, 미디어 유형·중복 키·잘못된 주소·빈 쿼리를 포함한 형식 위반은 `422`이며 사이트 검사 전에 요청 전체를 거절한다. 인증과 요청 제한, 진단 실행 슬롯과 검사 작업 한도를 공유한다. 사이트당 제한은 5초다.
- `200`의 `checked_at`은 배치 전체의 검증 기준 시각이다. `results`는 입력과 동일한 수·순서이며 각 `address`가 원본과 일치해야 한다. `expires_at`은 서버가 제시한 **리프 인증서**의 만료 시각이다. 두 시각 모두 UTC 밀리초 표기다. 웹은 응답을 16,384바이트로 제한한다.
- `error_code`가 없으면 검증에 성공했다. `0 < expires_at - checked_at ≤ 7 × 24시간`은 일주일 이내, `≤ 30 × 24시간`은 한 달 이내다. 만료 시각과 같은 순간부터 `tls_certificate_expired`이며 두 집계에서 제외한다. `tls_certificate_not_yet_valid`는 아직 유효하지 않다. 이 두 오류의 날짜는 관측값이지 신뢰 검증 성공을 뜻하지 않는다.
- 나머지 오류는 날짜를 반환하지 않는다. `tls_hostname_mismatch`, `tls_untrusted`, `tls_handshake_failed`, `connection_failed`, `network_policy_blocked`, `timeout`, `cancelled`, `checker_capacity_unavailable`, `checker_panic`을 성공으로 해석하지 않는다. `public`에서 정책이 차단한 주소도 해당 행만 실패한다. 다른 행은 계속 확인한다.

## `POST /api/v1/reports`

동기 요청이다. 응답의 `id`는 추적용이며 보고서 조회·취소·폴링 API는 없다. **HTTP 200은 보고서 반환을 의미하며 검사 성공을 보장하지 않는다.** [일반·compact 요청 예제](LLM.md) · [응답 해석](#보고서-응답)

### 선택적 Geo 상세정보

`POST /api/v1/reports?geo_details=1`은 본문이나 중첩 `geolocation`/`asn`을 바꾸지 않고 선택적 최상위 `geo_details` v1을 요청한다. **쿼리를 생략해도 GeoIP 외부 조회가 꺼지는 것은 아니다.** 운영자는 `CHECKNETWORK_GEOIP=off`로 조회를 끄거나 `CHECKNETWORK_GEOIP=offline`과 `CHECKNETWORK_GEOIP_DB`를 지정해 로컬 위치 CSV만 사용할 수 있다. 오프라인 적중은 `cache`로 집계하고 적재 경과 시간은 24시간을 상한으로 표시한다. 누락은 `not_found`이며 외부 재조회나 공급자 전용 `geo_details` 생성은 없다. `geo_details`는 디코딩된 값 `1` 하나만 허용한다. 빈 값·다른 값·중복 또는 잘못된 쿼리 인코딩은 인증·요청 제한·drain 확인 뒤 본문을 읽기 전에 `422 invalid_request`로 거부한다. 확장이 없어도 재실행하지 않는다.

`geo_details`는 `schema_version`, `total`, `omitted`, `entries`를 포함한다. 항목은 정규화된 공인 IP별로 도시·지역·국가, 대륙·지역 코드·우편번호·시간대, 별도 ISP·조직 도메인 및 공급자/조회 출처를 전달한다. 공급자가 제공하지 않은 선택 필드는 생략한다. 최대 500개 항목과 128 KiB의 독립 인코딩 한도를 적용하며, `total = entries.length + omitted`이다. 전체 응답 한도도 별도로 적용하고 기존 경로 관측을 추가로 제거해 확장을 끼워 넣지 않는다. 확장 전체가 생략될 수도 있다.

`fetched_at`/`expires_at`은 로컬 조회 완료/캐시 만료 시각이며 공급자 DB 갱신 시각이 아니다. 캐시 적중 시 원래 시각을 유지하고 `source`만 `cache`가 된다. 좌표가 없는 주소의 텍스트 정보나 compact 지도에 남지 않은 raw 주소도 항목에 포함될 수 있으므로 `entries` 수는 지도 점 수가 아니다. 확장이 없으면 호환 응답이지만, 존재하는 확장의 잘못된 형식·버전·중복 키·수치는 전체 report 검증 실패다. 정확한 필드, 적격성, byte 계산과 생산자 fixture는 [Geo details v1 계약](GEO-DETAILS.md)을 따른다.

### 요청 본문

서로 다른 종류를 한 번에 요청하는 예다. 예시 주소는 승인된 실제 대상으로 바꾼다.

```json
{
  "timeout_ms": 5000,
  "targets": [
    {"kind": "dns", "address": "example.com"},
    {"kind": "tcp", "address": "example.com:443"},
    {"kind": "https", "address": "https://example.com", "expected_status": 200},
    {"kind": "traceroute", "address": "example.com", "attempts": 5},
    {"kind": "ssh", "address": "example.com"},
    {"kind": "imaps", "address": "mail.example.com"}
  ]
}
```

| 필드 | 허용 범위 | 생략 또는 0 |
|---|---|---|
| `targets` | 필수 배열, 1~20개. 각 객체에 `kind`, 비어 있지 않은 `address` 필수 | 불가 |
| `timeout_ms` | 100~30000, 관측 한 번의 제한 시간(ms) | 5000 |
| `topology_mode` | `full` 또는 모든 대상이 `traceroute`일 때만 `compact` | 생략 시 `full`, 숫자 0 불가 |
| `targets[].expected_status` | `http`·`https`만 100~599 | HTTP(S) 기준 200 |
| `targets[].samples` | `traceroute` 이외에서 1~10 | 1 |
| `targets[].attempts` | `traceroute`만 1~10 | 5 |
| `targets[].dns_record` | `dns` 이름만 `A`, `MX`, `TXT`, `CNAME`, `NS` 중 하나. IP 리터럴 불가 | 생략 시 기존 A 집합 비교 설정 사용 |
| `targets[].compare_families` | `tcp`만 boolean. `true`이면 IPv4·IPv6 별도 관측 | `false` |

새 관측 옵션에 `null`, 빈 문자열, 다른 종류의 옵션을 보내면 `400 invalid_json`이다. 대상별 정수 옵션은 종류와 무관하게 `0`이면 미지정으로 처리한다. 적용되지 않는 옵션은 생략한다. 미등록 본문 필드나 잘못된 JSON 타입은 `400 invalid_json`, 지원하지 않는 종류·범위·조합은 `422 invalid_request`다. 주소 자체의 형식 오류는 검사 단계에서 HTTP 200 안의 `invalid_url`, `invalid_address` 또는 `connection_failed`로 관측될 수도 있다.

| `kind` | `address` 형식 | 확인 범위 |
|---|---|---|
| `dns` | 호스트명, 포트·스킴 제외 | API 서버에서 이름 해석. IP 리터럴은 실제 DNS 질의를 입증하지 않는다. |
| `tcp` | `host:port` 또는 `[IPv6]:port` | 연결 성립 여부. 기본 포트 없음 |
| `http`, `https` | 절대 URL. `http`는 HTTP·HTTPS 허용, `https`는 HTTPS만 허용 | GET 후 최종 응답 `details.status_code`와 기대 코드 비교. 불일치는 `unexpected_status` |
| `traceroute` | 호스트명 또는 IP, 포트·스킴 제외 | 경로 실행과 목적지 도달 여부를 구분 |
| `ssh`, `smtp`, `submission`, `imap`, `pop3` | 호스트 또는 `host:port` | 기본 포트 순서대로 22, 25, 587, 143, 110. 서버 인사말만 확인 |
| `smtps`, `imaps`, `pop3s` | 호스트 또는 `host:port` | 기본 포트 465, 993, 995. TLS 검증 후 서버 인사말 확인 |

대상은 병렬로 실행하며 한 대상의 반복은 순차적이다. 실행 예산은 `timeout_ms × 대상별 유효 반복 횟수 중 최댓값 + 1000 ms`다. 기본 traceroute는 26초, 최대는 301초다. 연결·요청 전송·응답 읽기 시간은 별도다. 보고서 요청 본문은 공백 포함 최대 1 MiB다.

### 보고서 응답

[실제 직렬화 예제: full](../testdata/geo-details-rich-full-report.json) · [같은 입력의 compact](../testdata/geo-details-rich-compact-report.json) · [분석 시나리오](../testdata/presentation-contract.json). 모두 검증용 데이터이며 실시간 외부 측정이 아니다.

- `id`는 24자리 소문자 16진수, `started_at`은 UTC 시각, `duration_ms`는 실행 경과 시간이다. `results[i]`는 `targets[i]`에 대응한다. 반복해도 대상당 결과 한 개다. `kind`, `address`, `status`, `latency_ms`, `started_at`은 필수이며 `error_code`, `message`, `details`는 결과에 따라 생략된다.
- `summary.total = passed + failed = results.length`다. `healthy`만 `passed`이며 `degraded`와 `unreachable`은 `failed`다. 모두 `healthy`면 최상위 `status`도 `healthy`, 모두 `unreachable`이면 `unreachable`, 나머지는 `degraded`다. `analysis.verdict`는 별도 판정이다.
- `samples > 1`일 때 일반적으로 마지막 관측이 대표 결과다. `details.sample_stats`의 `count`는 실제 관측 횟수로 요청보다 적을 수 있다. `successes`는 오류 코드가 없는 관측 수, `failures = count - successes`, `success_rate`는 정수 백분율로 반올림한다. 성공 관측만으로 `p50_ms`, `p95_ms`, `jitter_ms = p95_ms - p50_ms`를 계산한다. `latency_distribution_available=false`일 때 세 값의 0은 관측 부재다. 취소·실행 실패 등으로 집계 자체가 없을 수 있다.
- 마지막 결과가 `healthy`여도 `count >= 3`이고 실패가 3분의 1 이상이면 `intermittent_connectivity`가 나올 수 있다. 반대로 이 finding이 없어도 반복 실패가 없었다고 단정하지 않는다. 개별 샘플 목록은 제공하지 않는다.
- HTTP(S) `details.stage_timing`은 마지막 응답의 교환에서 관측된 `dns_ms`, `connect_ms`, `tls_ms`, `ttfb_ms`만 포함한다. 재사용·관측 불가로 생략된 단계와 0 ms를 구분한다. `ttfb_ms`는 요청 쓰기 완료부터 응답 첫 바이트까지이며 서버 내부 처리 시간 자체가 아니다. 합계가 `latency_ms`와 같을 필요가 없다.
- traceroute의 실행별 `details.attempts`와 대표 `details.topology`는 full 전용이다. `attempts_failed = attempts_unreached + attempts_execution_failed = attempts_total - attempts_reached`다. `attempts_timed_out`·`attempts_cancelled`는 실행 실패의 부분집합이다. 미응답 홉 하나를 패킷 손실로 단정하지 않는다.

### 선택적 DNS A 레코드 비교

`dns_record`를 생략하고 운영자가 `CHECKNETWORK_DNS_REFERENCE`를 명시한 서버를 사용하면 정상 DNS 결과에 기존 선택적 `details.resolver_comparison`을 추가할 수 있다. 요청 형식과 미설정 시의 DNS 결과는 유지한다. 기본 조회가 성공한 이름만 비교하며 IP literal·조회 실패·정책 차단 대상은 추가 조회하지 않는다.

블록의 exact keys는 `comparable`, `match`, `only_system`, `only_reference`, `gap_side`다. 양쪽 A 조회가 완료되면 정규화·중복 제거·정렬한 집합을 비교한다. 일치하면 차집합은 빈 배열이고 `match=true`; 불일치는 기존 `local_resolver_divergence` finding의 근거가 된다. 실패·미완료·빈 응답·원시 답변 상한 초과는 `comparable=false`, `match=false`, 빈 차집합 배열과 `gap_side=system|reference`로 나타나며 불일치 판정을 만들지 않는다. 성공 비교의 `gap_side`는 빈 문자열이다. 배열은 null이 아니며 잘린 응답을 성공 집합으로 표시하지 않는다.

이 블록은 기존 닫힌 계약상 healthy DNS에만 붙는다. 기준 답변은 hosts가 아닌 명시 endpoint의 DNS 응답에서 얻고, 양 DNS 응답은 전체 구조와 같은 이름/타입의 답변 근거를 검증한다. UDP TC·미지원 RDATA/DNSSEC·system search-name 대체는 gap이며 불일치 근거가 아니다. 결과 차이는 API 서버 관측 위치에서 비교한 A 레코드의 차이일 뿐, 로컬 해석기의 장애나 클라이언트 경로의 원인을 확정하지 않는다. 기본 `latency_ms`는 원래 DNS 조회 시간이며 비교 시간은 report 전체 기간에 포함된다. 설정·제3자 전송·공통 제한시간은 [운영 안내](OPERATIONS.md#선택적-dns-비교)를 따른다.

### 선택한 DNS 레코드 및 TCP 주소 체계 비교

추가 관측은 `results[].details`가 아니라 보고서 최상위의 `dns_records`와 `family_comparisons`에 담긴다. 각 배열은 대상별 마지막 검사에 한해 `result_index`(0부터 시작) 오름차순이며, 관측 항목이 없으면 필드를 생략한다. 반복 통계는 여전히 기본 검사 기준이다. Web에서 선택할 수 있고 Android 기본 요청에는 포함되지 않는다.

- `dns_record`를 지정하면 기본 이름 해석은 그대로 하고 위 A 집합 비교 대신 운영자 기준 해석기에 해당 이름·타입을 한 번 질의한다. `record`, `outcome`, `count`를 반환한다. `answered`만 양수이며 레코드 내용은 공개하지 않는다. `nxdomain`(이름 없음), `servfail`(해석기 실패), `no_data`(해당 답변 없음), `timeout`, `unavailable`(잘림·미지원 등)을 구분한다. `not_configured`(기준 미설정), `skipped`(공개 모드의 기본 조회 실패·차단)는 질의하지 않아 `latency_ms`가 없다. 그 외에는 기준 조회 경과 시간(ms)을 표시한다. 신뢰 로컬 모드에서는 기본 조회가 실패해도 남은 시간 내에 기준 응답을 확인할 수 있다. 기준 응답은 기본 판정을 바꾸지 않는다.
- `compare_families: true`는 한 번 해석하고 정책 검사를 통과한 주소 중 첫 IPv4, 첫 IPv6에 순서대로 연결한다. `ipv4`와 `ipv6` 각각의 `outcome`은 `connected`(연결 시간 `latency_ms` 포함, 0도 유효), `absent`(주소 없음), `failed`, `timeout` 중 하나다. 하나라도 성공하면 기본 결과는 `healthy`이며 기본 지연은 해석을 포함해 첫 성공까지의 시간이다. 주소 집합을 확보하지 못한 경우나 정책 거부는 주소 체계별 실패로 기록하지 않는다. 모든 주소의 도달성이나 일반 클라이언트의 주소 선택 순서를 보장하지 않는다.

### Server-first service greeting

SSH/SMTP/submission/SMTPS/IMAP/IMAPS/POP3/POP3S 검사는 연결(필요하면 TLS 협상) 뒤 애플리케이션 데이터를 보내지 않고 서버 인사말만 읽는다. 전체 4,096바이트, 최대 8줄, 줄 끝을 포함해 한 줄 512바이트까지다. 아래 SSH 호환 예외 외에는 CRLF가 필요하다. NUL·줄 내부 CR, 한도 초과, 조기 EOF, 문법 불일치는 `degraded`와 `service_greeting_unverified`로 보고한다. 취소·시간 초과가 우선할 수 있다. 인사말 검증 실패 시 단일 관측의 `details`는 없지만 반복 집계는 별도로 붙을 수 있다.

- SSH: 처음 8줄 안에서 `SSH-`로 시작하는 첫 줄을 판정한다. `SSH-2.0-`은 CRLF, 호환 형식 `SSH-1.99-`는 첫 줄에서만 CRLF 또는 LF를 허용한다. 실제 줄 끝 포함 최대 255바이트다. 접두사 뒤에는 공백으로 시작하지 않는 비어 있지 않은 출력 가능 ASCII 문자열이 필요하다.
- SMTP/submission/SMTPS: `220-...` 연속 줄 0~7개 뒤 `220 ...` 또는 `220`만 있는 종료 줄을 허용한다.
- IMAP/IMAPS: 첫 줄의 `* OK` 또는 `* PREAUTH`를 ASCII 대소문자 구분 없이 비교한다. 뒤에는 공백 또는 즉시 CRLF가 필요하다.
- POP3/POP3S: 첫 line이 `+OK` 뒤 space 또는 즉시 CRLF delimiter를 가져야 한다.

성공 details에는 정확한 scope `"verification_scope":"server_greeting"`가 있다. 이 결과의 UI/Markdown 의미는 정확히 **“Expected server-first greeting observed; command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested.”**이다. greeting 성공은 auth, 명령 transaction, STARTTLS, mailbox 또는 application end-to-end 성공이 아니다.

### Typed TLS failure result

HTTPS와 implicit-TLS service는 frozen verification time에서 Go typed `tls.CertificateVerificationError` cause만 분류한다. hostname cause는 `tls_hostname_mismatch`, unknown authority는 `tls_untrusted`, `x509.Expired`의 verified certificate에 대해 `now >= NotAfter`는 `tls_certificate_expired`, `now < NotBefore`는 `tls_certificate_not_yet_valid`, 나머지 handshake/callback/prose 오류는 `tls_handshake_failed`다. 문자열 오류 문구나 unrelated unverified certificate를 추측에 사용하지 않는다. expired/not-yet-valid 두 shape만 `certificate_not_before`, `certificate_not_after`를 canonical UTC RFC3339 string으로 요구하며 `not_before < not_after`여야 한다. hostname/untrusted/other failure에는 인증서 상세가 없다. 반복 검사에서는 TLS 실패에도 `details.sample_stats`가 있을 수 있다.

### Independent traceroute facts

각 attempt의 execution과 path reachability는 독립 facts다. parse 가능한 topology라도 timeout/cancel/command error가 있으면 그 failed attempt topology는 full raw `details.attempts`에서만 보존될 수 있으며 completed reachability, representative selection, compact route/node/link/stat, 경로 품질 및 Geo aggregate에 참여하지 않는다. completed attempts만 `attempts_reached` 또는 `attempts_unreached`에 들어가고, execution failures는 `attempts_execution_failed` 및 `attempts_timed_out`/`attempts_cancelled`에 별도 집계된다. 별도 completed route가 있으면 full `timeout` 또는 command-failure result가 그 route의 optional representative `details.topology`를 유지할 수 있다. Generic runner-owned `cancelled` result는 13 kind 모두 details를 금지한다. 대표 경로는 첫 completed topology이며, 뒤의 첫 completed reached topology만 앞선 completed unreached 대표를 승격한다. result status는 reached=0이면 unreachable, 일부만 reach하거나 completed reached path가 degraded면 degraded, 모두 reach하면 healthy다. unreachable execution code는 전부 timeout→`timeout`, 전부 cancel→`cancelled`, 모두 기타→`traceroute_failed`, 혼합→순서 독립 `traceroute_execution_incomplete`다. 분석은 completed reached/unreached가 함께 있으면 execution finding과 별개로 partial reachability를 유지하지만 reached+execution-failure만 있고 completed-unreached가 없으면 partial reachability를 만들지 않는다.

실제 실행한 traceroute의 `cancelled`에는 실행 집계가 남을 수 있다. full의 각 topology는 `nodes`, `links`, `reached`를 제공한다. 노드·구간 상태는 `healthy`, `degraded`, `unknown`, `failure`다. 공인 IP 표시는 `public_ip: true`이며 선택적으로 `geolocation`과 `asn`이 붙는다.

Unix 경로 검사는 startup probe가 선택한 exact path와 common numeric `-n -q 1 -w 2 -m 30` 또는 compatible `-q 1 -w 2 -m 30` grammar만 사용하며 runtime fallback은 없다. Windows는 startup-selected `tracert.exe -d -w ... -h 30` grammar와 현재 attempt timeout을 millisecond로 제한해 사용한다. Windows의 세 probe에서는 finite latency 최솟값을 node latency로 사용하고 `*` timeout은 제외한다.

### 보고서 전송 한도

보고서 요청 본문의 hard limit은 정확히 1 MiB이다. 선언된 `Content-Length` 초과는 body-decode slot 획득 전에 `413 request_too_large`이며, streamed 초과도 413, surplus/malformed JSON은 `400 invalid_json`이다. server header parser limit은 64 KiB이다. Full response는 마지막 newline을 포함해 `<= 8 MiB`, compact response는 `< 1 MiB`이다.

accepted connection은 handler 생성 전에 기본 128, `CHECKNETWORK_MAX_CONNECTIONS` hard max 256으로 제한된다. pre-handler overflow socket은 HTTP response 없이 즉시 close되고 accept loop에는 interruptible 5 ms backoff가 적용된다. body decode는 route/auth/rate 뒤에 별도 nonblocking slot을 획득하고 기본값은 effective concurrent-report limit, `CHECKNETWORK_MAX_CONCURRENT_BODY_DECODES` hard max는 64다. slot은 단일 object와 EOF를 decode하는 동안만 유지하며 validation/checker/serialization/write에는 유지하지 않는다. 포화 응답은 `Retry-After`를 포함한 고정 `503 body_decode_capacity_unavailable`이다.

### Compact topology 협상

`topology_mode`를 생략하거나 `"full"`로 지정하면 legacy/raw 응답을 그대로 반환한다. `"compact"`는 traceroute-only 요청에서만 허용되며, 다른 문자열·빈 값은 `422 invalid_request`, JSON string이 아닌 값은 `400 invalid_json`이다.

Compact 응답은 분석이 raw attempts 전체를 처리한 뒤 생성된다. top-level `compact_topology`은 `schema: "compact-v1"`, `selection: "fair-complete-prefix-v1"`, 최대 500 nodes/1,000 directed links와 route당 최대 32 nodes(local + 30 hops + synthetic destination), global/per-result 통계, Geo coverage와 truncation metadata를 제공한다. consecutive canonical self-hop은 route에서 collapse하되 node aggregate observations에는 보존한다.

`compact-v1`은 additive/open object가 아니라 closed shape다. top-level 허용 필드는 `schema`, `selection`, `limits`, `nodes`, `links`, `routes`, `stats`, `result_stats`, `geo`, `truncated`, optional nonempty `truncation_reasons`뿐이다. nested exact sets는 limits=`nodes,links,max_response_bytes_exclusive,max_geo_bundle_bytes`; link=`from,to,status,observations`; route=`result_index,attempt,status,reached,complete,node_ids`; stats=`nodes,links,routes,node_observations,link_observations`; count=`total,displayed,omitted`; route-count=`total,displayed,complete,partial,omitted`; result-stat=`result_index,routes,node_observations,link_observations`; geo=`eligible,available,included,omitted,unavailable`이다. node required는 `id,kind,status,hop_min,hop_max,observations`, optional은 `address,latency_ms_avg,public_ip,geolocation,asn`; geolocation required는 `latitude,longitude`, optional은 `city,region,country,country_code`; ASN optional은 `number,organization`뿐이다. 모든 required collection은 null/생략 대신 non-null array/object여야 하고 zero case도 `nodes:[]`, `links:[]`, `routes:[]`, `result_stats:[...]`처럼 canonical empty를 유지한다. optional field는 absent 또는 유효한 값이어야 하며 explicit null/undefined와 unknown field는 reject된다. `public_ip`가 present하면 true여야 하고 Geo/ASN은 public node에서만 허용된다. ASN은 number≥1 또는 nonempty organization 중 적어도 하나가 있어야 하므로 `{}`와 `{number:0,organization:""}`는 canonical하지 않다. metadata가 없는 public node는 `asn`/`geolocation`을 **생략**하고 geo counters로 unavailable을 표현한다.

Geo/ASN bundle budget은 node JSON에서 `,"geolocation":{...}`와 `,"asn":{...}`가 차지하는 Go `encoding/json` bytes다. UTF-8, quotes/backslash/control, `<>&`, U+2028/U+2029 HTML escape와 숫자 spelling까지 포함해 exact 4,096 bytes를 허용하고 4,097 bytes를 거부한다. producer fixture는 (1) exact boundary, (2) boundary+1 rejection mutation, (3) metadata 없는 public node의 ASN absence를 Web/Android 양쪽에 동일하게 적용한다.

GeoIP enrichment는 완료된 경로 관측보다 우선하지 않는다. 최대 500 ms이며 남은 report deadline의 절반 이하인 child deadline 안에서 처리하고, 실패/포화는 coverage로 보고한다. 후속 attempt의 일반 DNS 오류는 해당 attempt의 실행 실패로 기록하여 이전 완료 경로를 보존한다. 단, 실제 네트워크 정책 거부는 기존과 같이 details 없는 `network_policy_blocked`와 public API 422로 종료하며 이전 관측을 노출하지 않는다. 모든 attempt가 도달해 aggregate가 healthy여도 완료 경로가 달라지면 `traceroute_path_unstable` 분석 finding을 별도로 제공한다.

관측값의 부재는 숫자 0과 다르다. Compact 및 Web legacy/full topology의 `latency_ms_avg`에는 실제 응답한 hop(`hop > 0`, `healthy` 또는 `degraded`)의 RTT만 포함한다. 미응답/합성 destination의 기본 0은 제외하고, 명시적으로 측정된 0 ms는 포함한다. GeoIP provider의 latitude/longitude가 둘 다 명시된 유효 숫자일 때만 `geolocation`을 생성한다. 누락/null 좌표는 위치를 만들지 않지만 유효 ASN은 보존한다. 명시적 `(0,0)`은 유효하며, 위치와 ASN 모두 없는 응답은 `malformed`로 처리하고 성공 cache에 저장하지 않는다.

Compact transport copy에서는 traceroute `details.attempts`와 대표 `details.topology`만 제거한다. result scalar, attempts/provider counters, 기타 details, summary와 전체 `analysis`는 유지한다. newline을 포함한 응답은 1,048,576 bytes 미만이다. 초과하면 reverse node 순서로 Geo bundle을 제거한 뒤 최신 accepted route transaction을 deterministic하게 rollback한다. `truncation_reasons` 순서는 `node_limit`, `link_limit`, `response_size`, `geo_metadata_limit`이다. 축소할 수 없는 base response는 `500 compact_response_too_large`다.

새 traceroute producer는 실패 집계를 목적지 미도달과 실행 실패로 분리한다. `attempts_unreached`, `attempts_execution_failed`, `attempts_timed_out`, `attempts_cancelled`가 각각 기록되며, 혼합 실행 오류의 top-level code는 순서와 무관한 `traceroute_execution_incomplete`다. GeoIP enrichment 실패가 있으면 `geoip_provider_failures`가 기록되고 분석 coverage에 반영된다. 명령에서 수용하는 최대 hop은 30이고, stdout/stderr 합산 출력은 256 KiB로 제한된다. 관측 latency는 요청별 최대 timeout과 같은 30000 ms 이하의 유한한 음이 아닌 값만 수용한다. 제한 초과나 잘못된 latency는 기존 `traceroute_failed` 결과로 처리되며 제한을 넘는 원문은 응답에 보존하지 않는다.

Full topology의 directed link는 선택적인 `latency_delta_ms`를 가진다. 값은 `current hop RTT - previous hop RTT`를 0.01 ms로 반올림한 유한한 0~30000 값이다. RTT가 감소하면 계산값은 0으로 clamp되고 `omitempty` 때문에 field를 생략한다. link의 `latency_ms`는 schema에 없으며 Android consumer도 이를 invalid response로 거부한다.

non-traceroute checker가 반환할 때 server는 그 정확한 completion timestamp로 parent/supervisor cancellation, report deadline, checker deadline을 우선 arbitration한다. timestamp가 deadline과 같거나 늦으면 반환값이 healthy여도 timeout이다. HTTP(S)는 headers 뒤 최대 32 KiB body를 bounded observation하고 나서 latency/status를 확정한다. body read timeout/cancel은 해당 stable code, 그 외 read 실패는 `response_read_failed`로 반환하며 healthy로 처리하지 않는다.

### 분석과 관측 한계

새 report는 `analysis`를 제공한다. 이전 저장 report처럼 이 필드가 없는 JSON도 유효하다. 분석은 배열 순서가 아니라 `evidence_ids`·`action_ids`로 연결한다. 근거의 `result_index`는 0부터, traceroute의 `attempt`는 1부터 시작한다.

- `analysis.verdict`: `healthy`, `attention`, `inconclusive`
- `analysis.findings[]`: stable `code`, severity/category, 제목·요약, `confidence`, evidence/action 참조
- `analysis.evidence[]`: 원본 result index/kind/address, 관측 signal/value, 기대값과 provenance
- `analysis.actions[]`: 안전한 확인 단계, 기대 결과와 escalation 조건
- `analysis.coverage`: 사용한 signal, 누락 signal, provider failure와 limitation

`analysis.coverage.enrichment`는 공급자별 최대 한 개의 집계가 담긴 선택적 배열이다. 아래는 [생산자 예제](../testdata/geo-details-rich-compact-report.json)의 배열 원소다.

```json
{
  "provider": "geoip",
  "source": "mixed",
  "cache_hits": 1,
  "upstream_fetches": 2,
  "max_age_ms": 0,
  "failures": [
    {"kind": "malformed", "count": 1, "retryable": false},
    {"kind": "unavailable", "count": 1, "retryable": true}
  ]
}
```

`source`는 `upstream`, `cache`, `mixed`, `none`, `disabled` 중 하나다. 설정으로 조회를 건너뛴 `disabled`에서는 `cache_hits`, `upstream_fetches`, `max_age_ms`가 모두 0이고 `failures`는 빈 배열이다. 기존 `geoip_provider_failures` 필드도 없거나 0이어야 한다. 해당 결과의 `configuration_disabled`는 `limitations`에 기록하며 공급자 장애로 세지 않는다. 공급자가 응답 최상위에 `ip`를 포함하면 조회한 IP와 같은 주소여야 한다. 다르면 위치·ASN·상세 정보를 사용하거나 캐시하지 않는다.

`retryable`은 `rate_limited`, `timeout`, `unavailable`, `busy`이면 true이고 `not_found`, `policy`, `malformed`, `cancelled`이면 false다. 이는 공급자 실패 분류이지 보고서 POST 재실행 지시가 아니다. 이 집계에는 공급자 URL, IP, 인증 정보나 절대 조회 시각이 없다.

Web과 Android는 findings/evidence/actions를 각각 64개, coverage의 각 목록을 각각 128개에서 제한하며 초과 report 전체를 거부한다. 이는 클라이언트 방어 한도이며 서버가 항상 이만큼 생성한다는 뜻은 아니다. 서버의 직렬화 한도에는 응답 바이트 외에도 누적 문자열 1,000,000바이트와 컨테이너 32,768개가 있다.

`coverage.missing`은 입력에 존재하지 않아 관측할 수 없었던 신호만 포함한다. 키가 존재하지만 타입·범위·상호 관계가 잘못된 신호는 missing으로 중복 표시하지 않고 `coverage.limitations`의 `malformed_details`로 구분한다.

`confidence`는 원인 확률이 아니라 현재 문장에 대한 관측 근거의 직접성(`direct`, `corroborated`, `limited`)이다. `inconclusive`는 취소, 미지원/malformed details 또는 관측 부족으로 상태를 확정할 수 없음을 뜻한다. traceroute 분석은 도달 여부, 실행 실패, 성공 경로 간 변동, producer가 분류한 경로 저하만 설명하며 packet loss나 root cause를 단정하지 않는다. TLS transport가 연결된 뒤 handshake가 실패하면 `tls_handshake_failed`로 구분한다.

## 오류와 재시도

업무 API의 비정상 응답은 아래 형태다. **HTTP 상태와 `error.code`를 함께** 비교한다. `message` 문자열로 분기하지 않는다. 표의 `same`은 wire code가 첫 열과 같다는 뜻이다. `retryable`은 클라이언트 정책용 분류이며 오류 본문 필드가 아니다.

```json
{"error":{"code":"invalid_request","message":"request is invalid"}}
```

- `400/413/422`는 본문·크기·옵션·정책을 확인한다. `public`의 `POST /api/v1/reports`에서 최종 결과 중 `network_policy_blocked`가 있으면 보고서 전체 대신 422다. 다른 대상의 검사까지 미실행이었다고 추정하거나 우회하지 않는다.
- `401`은 실행기 인증 설정, `404/405`는 서버 버전·경로·메서드를 확인한다. `public`에서는 인증·요청 제한이 업무 경로의 404/405보다 먼저 적용될 수 있다.
- `429/503`은 해당 오류에 허용된 유효한 `Retry-After`가 있으면 그 시간 전에는 다시 호출하지 않는다. 연결 종료, `500`, `write_capacity_unavailable` 등은 검사 실행 후에도 발생한다. 멱등성 보장이 없으므로 POST를 자동 반복하지 않는다. HTML·빈 본문·잘린 JSON은 등록된 오류나 성공 보고서로 해석하지 않는다.

응답 JSON은 직렬화에 성공한 뒤 status/header와 함께 기록되며 현재 호환성을 위해 마지막 newline을 유지한다. 서버 응답 값을 직렬화할 수 없으면 부분 `200` 대신 `500`과 `response_serialization_failed` JSON 오류를 반환한다.

closed registry의 `(status,code)` rows와 producer-derived structural mutation corpus, finding/result-shape/matrix cardinality는 gate test가 fixture bytes와 비교해 강제하며 이 문서에 수치를 적지 않는다. Producer-owned finding fixture의 exact matrix bytes와 eight traceroute witness fixtures를 Web과 Android 두 client가 소비한다. `healthy` result는 `error_code` absent/empty만 허용한다. 알려진 status/code/details라도 matrix와 모순이면 두 client는 publication 전에 whole report를 atomic 거부하고 server prose를 반사하지 않는 fixed local `invalid_response`/`INVALID_RESPONSE`를 게시한다. presentation fixture cardinality(evidence signals 포함)도 같은 방식으로 test가 강제한다.

| registry key | HTTP | wire code | retryable | `Retry-After` | fixed wire message |
|---|---:|---|---|---|---|
| `body_decode_capacity_unavailable` | 503 | same | yes | yes | `request body decode capacity is temporarily unavailable` |
| `compact_response_too_large` | 500 | same | yes | no | `compact report response exceeds the size limit` |
| `full_response_too_large` | 500 | same | yes | no | `full report response exceeds the size limit` |
| `internal_error` | 500 | same | yes | no | `report could not be generated` |
| `invalid_json` | 400 | same | no | no | `request body must be a valid JSON report request` |
| `invalid_request` | 422 | same | no | no | `request is invalid` |
| `method_not_allowed` | 405 | `unmatched` | no | no | `route not found` |
| `network_policy_blocked` | 422 | same | no | no | `target is not allowed in public mode` |
| `rate_limited` | 429 | same | yes | yes | `per-client request limit exceeded` |
| `request_too_large` | 413 | same | no | no | `request body exceeds the size limit` |
| `response_serialization_failed` | 500 | same | yes | no | `report response could not be serialized` |
| `route_not_found` | 404 | `unmatched` | no | no | `route not found` |
| `server_busy` | 503 | same | yes | yes | `report capacity is temporarily unavailable` |
| `server_draining` | 503 | same | yes | yes | `server is draining and temporarily unavailable` |
| `unauthorized` | 401 | same | no | no | `valid API credentials are required` |
| `write_capacity_unavailable` | 503 | same | yes | no | `report response write capacity is temporarily unavailable` |

server가 발행하는 `Retry-After`는 retry-after registry row에서만 존재하고 duration을 ceil한 canonical decimal seconds `1..3600`으로 clamp한다. Web/Android는 header를 strict하게 동일 해석한다: ASCII decimal `1..3600`만 valid하며 `0`, `3601`, leading zero, sign, whitespace, HTTP-date, overflow, comma/duplicate는 무시한다.

허용된 Origin의 CORS 응답은 `Access-Control-Expose-Headers: Retry-After`를 명시한다. 따라서 native browser fetch에서도 429/503의 retry timestamp를 계산할 수 있다. Origin allowlist와 `Vary: Origin`은 유지하며 wildcard 노출이나 credential 허용은 추가하지 않는다. 거부된 Origin에는 CORS 노출 헤더를 제공하지 않는다.

Android의 final non-2xx classification은 `ApiError.parse`와 `ApiErrorPresentation.resolve` 두 단계다. `ApiError.parse`는 body를 최대 64 Ki UTF-16 code units로 제한하고 depth≤2, 전체 properties≤3, tokens≤10, field name/value≤128 code units인 exact closed `{"error":{"code":"...","message":"..."}}` shape만 수용한다. Duplicate/unknown/missing/null/wrong-type property, trailing JSON/token과 malformed UTF-16은 모두 invalid다. 정확한 16개 `(status,code)` fixture pair만 typed error이며 wire `message` 대신 registry fixed local message/retryability를 사용한다. Unknown/unregistered status, unknown code, contradictory pair, body read failure, malformed/HTML/plain/empty body는 원래 HTTP status를 보존하지만 code `invalid_server_response`, message `The server returned an invalid error response.`, `retryable=false`, no `retryAt`인 하나의 local result가 된다. Server prose/code는 UI/export에 반사하지 않는다. Report/Capabilities transport는 disconnect 전에 case-insensitive 전체 header collection을 한 번 수집한다. 허용 row에서 exactly one canonical header일 때만 `retryAt=now+seconds`; zero values, duplicate field/case variants, comma-combined, inaccessible/malformed collection, invalid value 또는 retry-after 비허용 row는 timestamp만 absent로 만들고 otherwise-valid typed error와 registry retryability를 무효화하지 않는다. Final Activity UI는 registry retryable이면 header 유무와 무관하게 retry control을 보이고, allowed+present timestamp만 local message 다음 줄에 표시한다. `unauthorized`만 credential control이 visible할 때 그곳에 focus하며 다른 typed error와 `invalid_server_response`는 fixed error에 focus한다.

`server_busy`는 report checker 실행 전에 fail-fast하고, checker pool 포화는 각 대상의 stable `checker_capacity_unavailable` 결과로 bounded completion한다. GeoIP queue 포화는 enrichment failure kind `busy`로 처리되며 본 진단 상태를 덮어쓰지 않는다. write capacity failure는 계산된 큰 body를 queue에 보존하지 않는다. client 취소/timeout은 이미 commit된 status를 재작성하지 않으며 partial/zero network write는 telemetry만 `write_failed_partial`/`write_failed_zero`로 바뀐다.

HTTPS 검사는 redirect 전체가 HTTPS를 유지하고 최종 응답에 검증된 TLS 연결이 있어야 정상이다. downgrade는 결과의 `error_code: "tls_downgrade"`로 보고한다.

## Telemetry 계약

`api_telemetry.outcome`은 transport delivery/lifecycle만 뜻한다. 진단 결과가 unreachable이어도 HTTP 200 body가 완전히 기록되면 `report_finish.outcome`은 `ok`다. 유효하고 완전히 전달된 report의 `report_finish`에만 다음 extension을 함께 기록한다.

- `report_status`: `healthy|degraded|unreachable`
- `analysis_verdict`: `healthy|attention|inconclusive`
- `total_results`: 1~20
- `failed_results`: 0~`total_results`, report status와 관계가 일치해야 함
- `finding_count`: 0~40

nil analysis, invalid enum/count 관계, incomplete/failed write에서는 extension을 전부 생략하되 이미 유효한 base lifecycle event는 그대로 남긴다. telemetry는 positive allowlist이며 target/address/IP, raw path/query/body, credential/header, provider/error/panic prose를 기록하지 않는다. request/report ID는 opaque correlation field일 뿐 metric label이 아니다.
