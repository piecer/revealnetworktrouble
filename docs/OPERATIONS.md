# 운영 및 멀티플랫폼 실행

팀 단위 사용은 [계정 기반 서비스 운영 안내](../service/README.md)를 따른다. 이 문서의 환경 변수와 Compose는 기존 `checknetwork-api`용이며 서비스 로그인이나 계정 저장소를 활성화하지 않는다.

## 환경 변수

- `CHECKNETWORK_ADDR`: API listen 주소, 기본값 `127.0.0.1:8080`
- `CHECKNETWORK_MODE`: `trusted-local`(기본) 또는 `public`
- `CHECKNETWORK_WEB_UI`: `off`(기본) 또는 `on`. `on`이면 같은 listener에서 내장 Web UI와 기존 API를 함께 제공한다. 다른 값은 시작을 거부한다.
- `CHECKNETWORK_EXPOSE_TRUSTED_LOCAL`: trusted-local mode가 loopback 밖 bind를 허용하는 명시적 승인. 값은 정확히 `yes`만 허용한다(기본값 없음, Compose 기본은 yes). 승인 없이는 비loopback bind 시작을 거부한다.
- `CHECKNETWORK_MAX_CONNECTIONS`: handler 생성 전 active accepted connection 상한, 기본 128, 허용 범위 1~256
- `CHECKNETWORK_MAX_CONCURRENT_REPORTS`: 동시에 실행할 report 상한, 기본 4, 허용 범위 1~16. 17 이상은 `loadRuntimeConfig` 단계에서 시작을 거부한다.
- `CHECKNETWORK_MAX_CONCURRENT_BODY_DECODES`: 인증된 report JSON 동시 decode 상한, 미설정 시 effective report 상한과 동일, 허용 범위 1~64
- `CHECKNETWORK_MAX_CONCURRENT_CHECKS`: 프로세스 checker supervisor capacity, 기본 80, 허용 범위 1~1024
- `CHECKNETWORK_API_KEY`: `public` 모드에서 필수인 Bearer API key
- `CHECKNETWORK_RATE_LIMIT_PER_MINUTE`: `public` 모드에서 필수인 source IP별 분당 요청 상한. 활성 client window는 프로세스당 최대 4096개로 제한된다.
- `CHECKNETWORK_ALLOWED_ORIGINS`: 쉼표로 구분한 웹 출처 목록. 직접 실행 기본값은 `http://localhost:3000,http://127.0.0.1:3000`, Compose 기본값은 `http://localhost:8090,http://127.0.0.1:8090`이다. 명시한 값은 기본 목록을 대체한다.
- `CHECKNETWORK_GEOIP`: `on`(기본), `offline` 또는 `off`. `off`면 traceroute의 GeoIP 공급자 조회를 하지 않는다. [IP 추가 정보](IP-CONTEXT.md)와 DNS 조회는 별개다. 기본 Compose는 이 변수를 전달하지 않으므로 필요하면 운영자가 관리하는 API 서비스 환경에 명시한다.
- `CHECKNETWORK_GEOIP_DB`: `offline` 전용 로컬 CSV 경로. 파일 누락·오류 또는 `CHECKNETWORK_GEOIP_URL` 동시 설정은 시작 오류다. 다른 모드에서 DB 경로를 지정해도 시작을 거부한다.
- `CHECKNETWORK_GEOIP_URL`: traceroute 공인 IP의 위치/ASN 조회 API base URL, 기본값 `https://ipwho.is/`
- `CHECKNETWORK_DNS_REFERENCE`: 기존 A 비교 및 [선택 레코드 조회](API.md)에 사용하는 기준 해석기의 IP literal과 포트. 미설정·빈 값이면 추가 조회를 하지 않는다. 명시한 값은 `IP:port` 또는 `[IPv6]:port` 형식이어야 하며 hostname·zone·비정규 포트·값 주변 공백은 시작 단계에서 거부한다. `public` 모드는 기준 IP에도 기존 공인 주소 정책을 적용한다.


`trusted-local`은 사설망 진단을 허용하므로 loopback에만 bind하는 것이 기본이다. `public`은 API key와 rate limit 없이는 시작하지 않으며 DNS, TCP, HTTP(S) redirect, 서비스, traceroute의 모든 실제 dial 주소를 재검사해 사설·loopback·link-local·metadata·특수 목적 대역을 차단한다. CORS 허용은 인증이 아니다. reverse proxy 뒤에서는 현재 직접 연결 source IP가 rate-limit key이므로 프록시 자체의 인증/rate limit도 함께 사용한다. `trusted-local`을 loopback 밖으로 bind해야 하는 환경(예: 공유 LAN)에서는 `CHECKNETWORK_EXPOSE_TRUSTED_LOCAL=yes`로 명시 승인하고 시작 WARN 로그를 확인해야 하며, 가능한 한 `public` mode(API key + rate limit + SSRF policy)를 우선한다.

Public client는 모든 API 요청에 설정된 API key를 Bearer credential로 보낸다. Web UI의 공용 연결 설정에서 API base별 Bearer를 명시적으로 활성화할 수 있으며, 값은 해당 탭의 `sessionStorage`에만 보관된다. 원격 API에는 HTTPS가 필요하고 loopback HTTP만 예외다. credential은 URL, request signature, report, DOM text, JSON/Markdown export 또는 `localStorage`에 포함하지 않는다.

Android release는 빈 API base로 시작해 운영 HTTPS origin을 명시적으로 요구한다. debug에서만 emulator/localhost HTTP를 허용한다. Android Bearer는 Activity/session 메모리에만 존재하고 saved state나 일반 preferences에 쓰지 않는다. 원본 report 공유는 확인 대화상자 뒤 private cache `FileProvider` URI로만 수행한다. process singleton은 한 번에 한 prepare만 받고 queue하지 않으며 모든 UTF-8 sizing/file I/O를 off-main worker에서 수행한다. file당 8 MiB, recognized live set 2 files/16 MiB, reconciliation step당 32 entries/32 deletes다. startup, 새 요청/replacement, final Activity owner retirement와 explicit cleanup retry가 artifacts를 정리한다. cleanup 실패는 새 share를 닫고 owner/raw secret reference를 먼저 제거한다.

`FileProvider`는 exported=false이고 `cache/shared-reports/`만 노출하며 chooser에는 read grant만 준다. raw URI lease 15분은 wall clock expiry를 앱 프로세스가 `observe()`한 경우 revoke/delete하는 **process-observed** policy다. process death 뒤 stock provider grant expiry, recipient의 already-open descriptor 또는 복사본은 제어하지 못한다. 이 동작은 emulator/physical-device process-death acceptance 전까지 보장으로 확대하지 않는다.

기본 설정에서는 traceroute의 공인 IP가 서버에서 GeoIP 제공자에 전달될 수 있다. 조회를 금지하려면 `CHECKNETWORK_GEOIP=off`를 사용한다. 승인된 내부 프록시로만 조회하려면 호환되는 프록시 주소를 `CHECKNETWORK_GEOIP_URL`로 지정한다. 온라인 성공 조회는 프로세스 메모리에 최대 2048개, 24시간 TTL의 LRU 캐시로 보관되며 GeoIP 실패는 traceroute 상태에 영향을 주지 않는다.

`CHECKNETWORK_GEOIP=offline CHECKNETWORK_GEOIP_DB=/data/geo.csv CHECKNETWORK_WEB_UI=on make run`은 시작할 때 운영자가 준비한 일반 파일을 한 번 읽는다. 컨테이너에서는 읽기 전용으로 마운트한다. DB 자체는 배포하지 않으며 데이터 사용권·정확도·갱신은 운영자가 관리한다. 변경 후 재시작한다. 헤더와 열 순서는 아래와 같다(예시 위치는 가상이다).

```csv
network,latitude,longitude,country_code,city
8.8.8.0/24,0,0,KR,"Fixture, City"
```

UTF-8 CSV(최대 32 MiB, 헤더 외 1~200,000행, 줄바꿈 포함 한 줄 4,096바이트 미만 권장)로, IPv4/IPv6 네트워크 주소 CIDR과 위도·경도는 필수다. 중복 대역, 호스트 비트, IPv4 매핑 IPv6, 범위 밖 좌표는 거부한다. 국가 코드는 영문 대문자 두 글자 또는 빈 값, 도시는 제어문자 없이 최대 256바이트다. 공인 IP에 대해 가장 긴 접두사를 적용하고, 없으면 `not_found`로 기록하며 외부 GeoIP 요청으로 대체하지 않는다. `cache` 적중 시 `max_age_ms`는 적재 이후 시간(24시간 상한)이지 원본 갱신 시각이 아니다. ASN이나 `ipwho.is` 전용 상세 정보를 생성하지 않는다. 이는 traceroute의 위치 보강에만 적용되며, 진단 대상 접속·DNS·사용자가 별도로 실행하는 IP 추가 정보 조회를 막는 전체 오프라인 모드가 아니다.

Geo 상세정보는 같은 공급자 응답의 추가 필드를 보존한다. 이를 위해 IP별 별도 조회나 새 공급자를 추가하지 않는다. `geo_details=1`은 report 응답 확장에 대한 선택이며 GeoIP 외부 조회를 끄는 설정이 아니다. Web/Android가 이 쿼리를 보내도 구서버의 기본 응답을 재시도 없이 사용할 수 있어 서버와 클라이언트를 순차 갱신할 수 있다. 기존 클라이언트의 쿼리 없는 응답 형식은 유지된다. 별도 DB·유료 플랜·새 환경변수는 필요 없다.

화면의 공급자·`upstream`/`cache`·조회/만료 시각은 추가 텍스트 묶음의 출처다. 기존 좌표·ASN이 같은 조회에서 얻어졌다는 보증이나 공급자 DB 갱신 시각으로 해석하지 않는다. 좌표 없는 텍스트 정보는 지점을 만들지 않으며, Anycast/VPN/실제 장비 소재지·패킷 통과 위치를 판정하지 않는다. 기본 사람용 export의 기존 privacy 경계와 원본 JSON 경고를 유지한다. 세부 계약과 한도는 [GEO-DETAILS.md](GEO-DETAILS.md)를 참조한다. 오프라인 지도는 브라우저의 외부 tile 요청을 없애지만 서버의 GeoIP 조회와는 별개다.

## 선택적 DNS 비교

운영자가 `CHECKNETWORK_DNS_REFERENCE`에 승인된 해석기 endpoint를 설정하면, `dns_record`를 생략하고 정상 완료된 DNS 검사 중 IP literal이 아닌 이름에 대해 시스템 설정을 사용하는 별도 strict Go 해석기와 기준 해석기의 A 레코드를 비교한다. 예를 들어 신뢰된 로컬 환경의 DNS 서비스는 `127.0.0.1:5353`처럼 지정할 수 있다. 이 설정은 요청 JSON의 필드가 아니며 기본값은 비활성이다. Compose 환경에 사용하려면 운영자 소유 override의 API service 환경에 명시해야 한다.

자동 비교를 설정하면 비교가 가능한 진단 대상 이름이 해당 기준 해석기로 전달된다. 기준 측은 hosts 파일이나 검색 접미사를 사용하지 않고 입력 이름 자체를 A/IN DNS 질문으로 보낸다. 시스템 측 hosts 결과는 유지하지만 검색 접미사가 붙은 다른 이름은 같은 대상의 비교 근거로 취급하지 않고 system gap으로 남긴다. 원래 DNS 검사에 더해 비교용 조회를 수행하며, 이는 브라우저/휴대전화가 실제 사용하는 해석 경로나 OS별 이름 해석 동작과 동일하다는 보장이 아니다. split DNS, 캐시, 지역별 응답 등으로도 답변이 다를 수 있으므로 불일치만으로 장애 원인을 확정하지 않는다.

비교의 양쪽 조회는 하나의 child deadline을 공유하며 최대 500 ms 및 남은 검사 시간의 절반 이하로 제한한다. 각 측 원시 A 응답은 중복 제거 전 상한을 적용하고, 빈 값·형식 오류·상한 초과·조회 실패는 해당 측의 coverage gap으로 기록한다. 잘린 집합을 완전한 비교로 취급하지 않는다. 정상 기본 조회의 상태와 `latency_ms`는 유지하므로 이 값은 추가 비교 시간을 뜻하지 않는다. 요청 전체 기간에는 비교가 포함되고 부모 취소/제한시간 우선순위도 유지된다.

위 자동 비교는 기본 DNS 조회 실패나 정책 차단 후에는 실행하지 않는다. 반면 사용자가 `dns_record`를 고르면 자동 비교 대신 선택한 타입(A/MX/TXT/CNAME/NS)의 단일 UDP 질의를 기준 해석기로 보낸다. 이때도 남은 검사 시간의 절반과 500 ms 중 짧은 한도를 적용한다. 공개 모드의 기본 조회가 실패하거나 정책상 차단되면 추가 질의를 생략한다. 신뢰 로컬 모드에서는 시스템 조회에 실패한 이름도 전송할 수 있으므로 내부 이름을 처리해도 되는 해석기만 설정한다. 기준 레코드 내용은 보고서에 남기지 않으며, 건수 및 NXDOMAIN·SERVFAIL 등의 상태는 기본 조회와 별개다. [API 비교 블록](API.md#선택적-dns-a-레코드-비교)을 참조한다.

비교 DNS 응답은 일부 A 주소만 읽고 성공으로 처리하지 않는다. 질문·응답 식별, 전체 section/RDATA 구조와 압축 이름, 답변 소유자를 검증한다. 상한은 메시지 4096 bytes, 원시 answer 64개, 전체 RR 128개, 같은 응답에 완결된 CNAME chain 8단계다. 기준 조회는 UDP-only이며 TC 응답에 TCP fallback이나 별도 alias 조회를 하지 않는다. 미지원 RDATA/DNSSEC, 손상·불완전 응답, 시스템 native UDP 버퍼보다 큰 응답도 해당 측 gap으로 처리한다. 시스템 비교의 native TCP framing 검증은 기준 TCP 지원과 다르다. 사용자가 주입하는 Dial callback은 context를 준수해야 하며 무기한 반환하지 않는 callback의 격리까지 보장하지 않는다.

## 배포 모드와 인증 경계

| 실행 방식 | 바인딩과 승인 | 접근 경계 |
|---|---|---|
| 직접 실행 기본값 | `127.0.0.1:8080`, `trusted-local`, 별도 승인 불필요 | 같은 호스트의 신뢰할 수 있는 사용자만 사용 |
| 직접 실행 비loopback | `:8080`, `[::]:8080`, LAN IP 또는 hostname이면 `CHECKNETWORK_EXPOSE_TRUSTED_LOCAL=yes` 필수 | 인증 없는 사설망 진단 기능이 노출됨. 승인 변수 자체는 인증이나 방화벽이 아님 |
| 기본 Compose | 컨테이너 `:8080` + 승인 `yes`; 호스트 내장 Web과 API 모두 `127.0.0.1:8090` | 같은 Docker 네트워크의 컨테이너는 API에 직접 접근할 수 있으므로 네트워크 구성원도 신뢰 대상 |
| Public + reverse proxy | `public`, API key 및 양수 rate limit 필수 | 프록시에서 TLS·인증·사용자별 rate limit을 적용하고, backend 직접 접근은 loopback/격리 네트워크로 제한 |

승인은 앞뒤 공백 없는 소문자 `yes`만 인정한다. `YES`, `true`, `1`, ` yes`는 승인으로 보지 않는다. `localhost` 같은 hostname은 DNS 결과에 의존하므로 loopback 예외로 인정하지 않으며, 로컬 실행은 IP literal을 사용한다. 승인한 비loopback trusted-local 구성은 시작 시 WARN을 기록한다. Public 모드에서는 승인 변수가 있어도 API key/rate limit 요구가 완화되지 않는다.

현재 API는 `Forwarded`, `X-Forwarded-For`, `X-Real-IP`를 인증이나 rate-limit 식별자로 신뢰하지 않는다. rate limit은 실제 연결의 `RemoteAddr` IP를 사용하므로 하나의 reverse proxy 뒤 사용자들은 backend quota를 공유한다. 프록시는 외부에서 받은 forwarding 헤더를 정리하고 사용자별 제한을 별도로 적용해야 한다. 프록시의 TLS 종료는 backend `public` 인증·SSRF 정책을 끄는 이유가 되지 않는다. CORS 허용 Origin이나 헤더는 인증을 대신하지 않는다.

릴리스 검증용 smoke 컨테이너도 `CHECKNETWORK_MODE=trusted-local`과 승인 `yes`를 실행 인자로 전달한다. 이 예외는 검증용 격리 네트워크에 한정하며, 이미지 기본 환경에 승인 값을 bake하지 않는다.

## 선택적 내장 Web UI

`CHECKNETWORK_WEB_UI=on`으로 바이너리의 `go:embed` UI를 활성화한다. `/` 또는 `/index.html`과 명시된 production asset만 GET/HEAD로 제공하며 테스트·소스·디렉터리 목록·임의 SPA 경로는 공개하지 않는다. `/api/v1/*`와 operational probe는 기존 인증·rate limit·JSON error·readiness 경계를 유지한다. `public`에서도 UI 파일은 credential 없이 로드하지만 API 요청에는 기존 Bearer 인증이 필요하다.

API 주소는 서버 Host/forwarded header를 HTML에 삽입하지 않고 브라우저의 `location.origin`으로 정한다. 내장 화면의 주소 필드는 읽기 전용이고 CSP `connect-src 'self'`로 다른 API origin에 연결할 수 없다. 별도 API 주소가 필요한 경우 기존 standalone Web을 사용한다. 역방향 프록시는 UI와 API를 같은 도메인의 root에 함께 전달해야 한다. URL prefix 하위 배포나 현재 분리 도메인 ingress의 자동 전환을 지원·수행했다는 뜻은 아니다.

내장 정적 응답(GET/HEAD와 405)은 `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`와 CSP를 보낸다. script/style element는 자체 origin만, inline script·frame·object·base·form 제출은 금지한다. 경로 색/툴팁 위치와 정적 범례의 style 속성만 `style-src-attr 'unsafe-inline'` 예외로 허용한다. 이것은 인증이나 SSRF 방어의 대체가 아니며 기존 standalone nginx에 같은 정책을 자동 적용하지 않는다.

기본 `off`와 기존 두 이미지 Compose/release 구성은 유지한다. API Docker builder에는 내장에 필요한 production 파일만 추가하며 Web 이미지의 asset bytes·manifest 계약은 바꾸지 않는다. 기본값 전환과 exact-SHA 재현 릴리스·운영 재배포는 별도 검증/승인 항목이다.

## 실행 및 자원 envelope

Compose의 `CHECKNETWORK_API_PORT`는 API host publish와 frontend `API_PORT` build argument의 단일 입력이며 unset/empty 기본값은 8090이다. 예를 들어 `CHECKNETWORK_API_PORT=18090 docker compose up --build --wait`는 API와 새 Web HTML 기본 주소를 함께 18090으로 바꾼다. 포트는 leading zero 없는 1..65535 decimal만 허용한다. 이 값은 build-time 설정이므로 기존 Web container의 환경 변수만 변경해서는 HTML이 바뀌지 않는다. Canonical release와 Compose 밖의 frontend Dockerfile 기본값은 9090이며, 그 경우 nine source assets의 bytes는 바뀌지 않는다. 이것은 설정 예시이며 이번 회귀 검증에서 실행 중인 배포를 재시작하지 않았다.

nginx stable asset URLs는 `etag off`, `if_modified_since off`, `Cache-Control: no-store`를 함께 적용한다. 동일 `SOURCE_DATE_EPOCH`와 같은 길이의 다른 파일에 오래된 conditional validators를 보내도 새 bytes를 200으로 반환해야 한다. 단순 `no-cache`만으로 잘못된 304를 해결했다고 간주하지 않는다. 재현 가능한 mtime 정규화와 asset manifest 생성은 유지한다.

| 계층 | 기본/고정 경계 | 포화·초과 결과 |
|---|---:|---|
| accepted connections | 기본 128, 설정 hard max 256 | handler 생성 전 socket 즉시 close + interruptible 5 ms accept backoff; HTTP status 없음 |
| authenticated body decode | effective report limit 기본, 설정 hard max 64 | `503 body_decode_capacity_unavailable` + `Retry-After` |
| active reports | 기본 4, 설정 hard max 16 | 실행 전 `503 server_busy` + `Retry-After` |
| active checker goroutines | 기본 80, 설정 hard max 1,024 | target별 `checker_capacity_unavailable` |
| GeoIP provider | process-wide active 8, queued 64 | queue 포화는 retryable enrichment `busy`; duplicate waiter는 queue slot을 쓰지 않음 |
| GeoIP cache | LRU 2,048, TTL 24h | oldest entry eviction; failure/cancel/abandoned result는 cache하지 않음 |
| response writes | hard max 16, report limit 이하 | 큰 payload 폐기 후 `503 write_capacity_unavailable` |
| HTTP input | header 64 KiB, body 1 MiB | parser rejection / `413 request_too_large` |
| HTTP output | full `<=8 MiB`, compact `<1 MiB` | `500 full_response_too_large` / `compact_response_too_large` |
| public rate windows | active source windows 4,096 | bounded eviction; proxy rate-limit도 중첩 필요 |

Full transport validation은 depth 64, containers 32,768, nodes 262,144, cumulative string bytes 1,000,000, topology nodes 8,192/links 16,384도 제한한다. Compose API는 CPU 2.0, memory 512 MiB, PID 256이고 Web은 CPU 0.25, memory 64 MiB, PID 64이다. nginx는 worker 2개, worker당 connection 256개로 고정한다. 애플리케이션이 별도 FD ulimit을 설정하지 않으므로 실제 FD ceiling은 container runtime/host의 `nofile` limit이다. 배포자는 host FD와 memory pressure를 함께 감시해야 한다.

Connection lease는 실제 accepted socket `Close`에서 exactly once 반환된다. body admission은 exact report route와 auth/rate limit을 통과한 뒤 적용되고, 선언된 `Content-Length >1 MiB`는 body slot 전에 거부한다. 획득한 slot은 `MaxBytesReader`로 JSON object 하나와 EOF를 decode하는 동안만 유지하며 malformed/stream overflow/cancel/panic에서도 반환한다. validation, report/checker 실행, serialization 또는 response write가 body slot을 점유하지 않는다.

checker/GeoIP worker가 context cancellation을 지키지 않으면 Go process가 그 goroutine 또는 injected transport를 강제로 종료할 수 없다. request는 budget에서 synthetic timeout/cancel로 반환되지만 worker는 실제 종료 때까지 active slot을 점유한다. HTTP drain과 checker supervisor shutdown은 하나의 346초 end-to-end deadline을 공유한다. deadline 직후 supervisor는 같은 lock에서 `0..capacity`(configured hard max 1,024)의 bounded `active`, `stuck`, `remaining`(`remaining=active`)을 atomic하게 capture한다. 어느 값이든 nonzero이면 fixed reason의 ERROR를 한 번 기록하고 runMain/프로세스는 exit 1을 반환한다. HTTP shutdown error와 checker drain error는 같은 deadline 안에서 join하며 incomplete drain에 “completed” INFO를 출력하지 않는다. barrier를 나중에 release하면 active/stuck accounting은 0으로 회복하지만 이미 반환한 nonzero status는 변경하지 않는다.

## Deadline 모델과 graceful drain

HTTP/1 상수는 header `H=5s`, body `B=30s`, execution `E=301s`, marshal/write grace `R=5s`, shutdown margin `D=5s`이다.

- `ReadHeaderTimeout = H = 5s`
- accept 기준 `ReadTimeout = H+B = 35s`
- post-header `WriteTimeout = B+E+R = 336s`
- HTTP drain과 checker supervisor가 공유하는 end-to-end `ShutdownTimeout = H+B+E+R+D = 346s`
- 정상 Web/Android report deadline = 315s = `E+R` 306s + network/scheduler reserve 9s

315초 client 계약에는 hostile slow-body 30초를 더하지 않는다. Go HTTP/2 stream의 `WriteTimeout` 의미는 HTTP/1 connection deadline과 다를 수 있으므로, TLS reverse proxy와 실제 Chrome/Firefox/Safari 조합은 별도 staging probe 대상이다. Compose `stop_grace_period: 6m`은 단일 346초 drain deadline 뒤 signal/exit를 위한 14초 margin을 포함한다.

checker terminal arbitration은 반환 직후의 exact timestamp를 사용한다. parent/supervisor cancellation, report deadline, checker deadline이 returned result보다 우선하며 timestamp가 deadline과 같거나 늦으면 late healthy를 timeout으로 대체한다. HTTP(S)는 headers 후 최대 32 KiB body를 읽어 bounded observation을 완료해야 성공하며 timeout/cancel 외 read 오류는 stable `response_read_failed`다.

## Liveness, readiness와 drain

정확한 `GET`/`HEAD /livez`와 `/readyz`는 business auth/rate middleware보다 바깥에 있어 public mode에서도 credential이 필요 없고 source quota를 소비하지 않는다. 고정 JSON state는 다음과 같다.

- liveness: `200 {"status":"live"}`
- accepting readiness: `200 {"status":"ready"}`
- startup: `503 {"status":"not_ready","reason":"starting"}`
- drain: `503 {"status":"not_ready","reason":"draining"}`
- startup에서 traceroute 실행 파일이 없거나 호환 가능한 command grammar를 선택하지 못함: `503 {"status":"not_ready","reason":"traceroute_unavailable"}`

Startup은 version 문자열을 판정하지 않는다. Trusted deployment input인 `PATH`에서 exact platform 실행 파일(Unix `traceroute`, Windows `tracert.exe`)을 한 번 resolve하고 `127.0.0.1`만 대상으로 fixed candidate grammar를 기능 probe한다. 전체 probe deadline은 2초, stdout+stderr 합계는 32 KiB이며 timeout/overflow/nonzero/해석 불가/loopback 미도달은 그 candidate를 거부한다. Unix는 먼저 Linux iputils/traceroute, Alpine BusyBox와 Darwin에서 공통인 numeric grammar `-n -q 1 -w 2 -m 30`을 시도하고, 그 옵션을 거부하는 GNU inetutils-compatible grammar `-q 1 -w 2 -m 30`을 시도한다. 성공한 exact 실행 경로와 grammar는 immutable capability로 startup에서 한 번 캐시되어 readiness와 모든 실제 traceroute 실행에 함께 사용된다. 실행 파일 부재나 모든 grammar 실패는 nil capability로 fail closed한다. Runtime PATH lookup이나 다른 grammar fallback은 없으며 service가 다른 route를 제공하더라도 readiness는 계속 `traceroute_unavailable`이다. Web/Android screen/export의 exact fixed copy는 `Traceroute capability was unavailable, so no route observation was established.`이고 raw server message/target을 반사하지 않는다. Application probe가 전달하는 destination은 loopback뿐이며 GeoIP나 임의 target을 조회하지 않는다.

보안 경계: 이 기능 probe는 `PATH`에서 찾은 실행 파일을 실제로 시작한다. timeout, output cap, process-group/descendant cleanup은 정지하지 않거나 noisy한 프로세스를 제한하지만 악성 실행 파일을 sandbox하지 않으며 종료 전에 수행한 side effect를 되돌릴 수 없다. 운영 image와 `PATH`의 traceroute binary는 trusted deployment input이어야 한다. 이름이 같은 임의 사용자 제공 파일이 먼저 오는 `PATH`로 service를 시작하지 않는다.

Readiness는 외부 네트워크/GeoIP/임의 target을 호출하지 않고 일시적인 connection/report/body/checker capacity 포화에도 변하지 않는다. shutdown은 먼저 irreversible atomic drain phase로 전환한다. 이후 `/livez`만 200을 유지하고 `/readyz`는 operational 503을 반환한다. Business route는 outer wrapper가 raw response를 쓰지 않고 API로 전달하며 closed **route → public auth → rate limit → server_draining → body decode → report/checker admission** 순서를 지킨다. 따라서 unauthorized/rate-limited request는 그 canonical error를 먼저 받고, drain rejection은 body를 읽거나 report/checker/SSRF work를 시작하지 않은 채 fixed `503 server_draining`과 canonical `Retry-After`로 닫힌다. Compose API healthcheck는 `/readyz`다.

## Telemetry 및 privacy

JSON log `msg=api_telemetry`의 event allowlist는 `http_terminal`, `report_submit`, `report_admit`, `report_reject`, `report_start`, `report_computed`, `report_finish`, `report_cancel`이다. base payload fields는 `event`, `outcome`, `request_id`, `report_id`, `method`, `route`, `status`, `active`, `capacity`, `request_bytes`, `response_attempted_bytes`, `response_bytes`, `duration_ms`, `runner_duration_ms`, `marshal_duration_ms`, `write_duration_ms`이며 `msg`는 항상 `api_telemetry`다. outcome allowlist는 `ok`, `unauthorized`, `rate_limited`, `invalid_json`, `invalid_request`, `request_too_large`, `server_capacity_unavailable`, `server_draining`, `body_decode_capacity_unavailable`, `checker_capacity_unavailable`, `write_capacity_unavailable`, `policy_blocked`, `timeout`, `cancelled`, `panic_safe_failure`, `serialization_failed`, `full_response_too_large`, `compact_response_too_large`, `write_failed_zero`, `write_failed_partial`, `unmatched`이다. outcome은 진단 성공 여부가 아니라 delivery/lifecycle만 뜻한다. route는 실제 path가 아니라 `GET /api/v1/health`, `GET /api/v1/checks`, `POST /api/v1/reports`, `POST /api/v1/ip-context`, `POST /api/v1/tls-expiry`, `OPTIONS /api/v1/`, `unmatched` 중 하나다.

유효한 report가 HTTP 200으로 전부 기록된 `report_finish`에만 `report_status`, `analysis_verdict`, `total_results`, `failed_results`, `finding_count`가 함께 추가된다. status/verdict는 closed enum이고 total은 1~20, failed는 total 이하이며 status 관계를 만족하고 finding은 0~40이다. 진단이 unreachable이어도 delivery가 완전하면 `outcome=ok`다. analysis 부재나 enum/count 모순 등 diagnostic tuple이 malformed이면 extension 전체를 생략하지만 valid base `report_finish`는 유지한다. incomplete/failed write에도 extension은 없다.

Positive allowlist이므로 다음 값은 **기록하지 않는다**: raw URL/path/query, `Authorization`/Bearer/API key, request/response body, target/address/IP와 client IP, provider URL·응답·오류 prose, panic text/stack. request/report ID는 server-owned opaque correlation ID이고 metric label로 사용하지 않는다. write failure는 attempted/actual byte와 `write_failed_zero|write_failed_partial`만 남기며 network error text는 제외한다.

`analysis.coverage.enrichment`도 provider ID/source/cache hit/upstream fetch/max age/fixed failure kind·count·retryable만 허용한다. IP, target, provider URL/prose, credential, precise fetch timestamp는 포함하지 않는다.

웹 Geo 보기는 외부 지도 runtime, tile host 또는 지도 credential을 사용하지 않는다. 서버가 선택한 public-IP 좌표를 bounded Canvas에 투영하고 같은 selection의 접근 가능한 위치 목록을 제공한다. 위치는 IP 등록 정보 기반 추정치이며 실제 장비 소재지를 보장하지 않는다.

## 교차 빌드

```bash
GOOS=linux GOARCH=amd64 go build -o bin/checknetwork-linux-amd64 ./cmd/checknetwork-api
GOOS=darwin GOARCH=arm64 go build -o bin/checknetwork-darwin-arm64 ./cmd/checknetwork-api
GOOS=windows GOARCH=amd64 go build -o bin/checknetwork-windows-amd64.exe ./cmd/checknetwork-api
```

## Docker

```bash
docker compose up --build
```

Compose 기본 구성은 service 하나가 host의 `127.0.0.1:8090` 포트에서 내장 Web UI와 API를 같은 origin으로 제공한다. 컨테이너 API는 `trusted-local`로 실행되며 host publish도 loopback으로 제한한다.

별도 Web 서비스(`127.0.0.1:3000`)를 쓰려면 위 명령 대신 다음을 실행한다. `standalone-web` 프로필만으로는 API의 CORS 허용 목록이 바뀌지 않는다.

```bash
COMPOSE_PROFILES=standalone-web CHECKNETWORK_ALLOWED_ORIGINS=http://localhost:3000,http://127.0.0.1:3000 docker compose up --build --wait
```

`CHECKNETWORK_WEB_PORT`를 변경하면 두 웹 출처의 포트도 함께 변경한다. 와일드카드 대신 직접 관리하는 출처만 허용한다. 브라우저에서 `http://localhost:3000` 또는 `http://127.0.0.1:3000`을 열어 `http://localhost:8090`의 API를 사용한다. `/api/v1/reports`의 `OPTIONS` 응답은 허용하지 않은 출처에도 `204`이므로 `Access-Control-Allow-Origin`이 요청 출처와 일치하는지 확인한다. 종료 명령은 `docker compose --profile standalone-web down`이다.

외부 공개 시에는 `public` 모드와 TLS reverse proxy를 사용하고 proxy 계층에도 인증/rate limit을 둔다. 기본 Compose build args의 exact 개발 sentinel은 `CHECKNETWORK_VERSION=0.1.0-dev`, `CHECKNETWORK_REVISION=0000000000000000000000000000000000000000`, `SOURCE_DATE_EPOCH=0`이며 API/Web에 동일하게 전달된다. zero revision은 개발 전용 sentinel이고 실제 commit 또는 release provenance가 아니므로 release artifact로 배포하지 않는다. 명시적인 `CHECKNETWORK_VERSION`, `CHECKNETWORK_REVISION`, `SOURCE_DATE_EPOCH` override는 Compose가 그대로 두 service에 전달한다.

API image는 non-root `65532:65532`로 실행하고 Web image는 nginx `worker_processes 2`를 사용한다. 두 service 모두 exec-form healthcheck가 있으며 Web은 API `/readyz` health를 기다린다. 기본 구성의 운영 smoke는 `docker compose config --quiet`, `docker compose up --build --wait`, 같은 포트의 `/`과 `/readyz` 확인, `docker compose down` 순서로 수행한다. 두 포트 구성에서는 위 실행 명령의 환경 변수를 `config --quiet`에도 동일하게 지정하고 별도 Web URL과 API를 모두 확인한다.

### 로컬 Compose 설정 보존

공통 `compose.yaml`은 저장소의 loopback 기본값과 환경 변수 override 계약을 유지한다. 호스트별 포트·네트워크·인증 설정은 Git에서 제외되는 `compose.local.yaml`에 보관한다. 이 파일은 독립 구성으로, 공통 파일과 함께 `-f` 두 개로 merge하지 않는다. 로컬 파일에는 민감 설정이 포함될 수 있으므로 원문이나 resolved config 전체를 로그·이슈·커밋에 넣지 않는다.

```sh
# 저장소 루트에서 로컬 파일만 해석한다. resolved 값은 출력하지 않는다.
docker compose -f compose.local.yaml config --quiet
# 기존 로컬 스택의 상태만 조회한다. 컨테이너를 재생성하지 않는다.
docker compose -f compose.local.yaml ps
```

로컬 배포의 `up`·`stop`·`down`에도 같은 `-f compose.local.yaml` 선택을 유지한다. 기본 `docker compose ...`는 공통 파일을 선택하므로 기존 로컬 배포 관리에 대신 사용하지 않는다. 공통 파일 복구는 기존 로컬 파일이나 실행 중인 컨테이너를 갱신하지 않으며, 운영 재시작·재배포는 별도 승인 대상이다. 보존된 파일을 자동 생성하거나 덮어쓰지 않는다.

## Release identity와 재현성

tracked `VERSION`은 `0.1.0`이다. release binary는 `-trimpath -buildvcs=false -buildid=`와 ldflags로 version 및 exact 40자리 lowercase revision을 주입한다. `/api/v1/health`의 exact schema `{"status":"ok","version":"0.1.0","revision":"<revision>"}`, `server started` JSON log, OCI `org.opencontainers.image.version`/`revision` labels가 일치해야 한다.

Dockerfile의 Go builder, Alpine traceroute extraction, runtime base는 모두 image digest로 고정된다. builder는 CI와 같은 Go `1.27.5`를 확인하며 offline validator와 fixture도 이 버전을 요구한다. traceroute는 Alpine v3.20 `traceroute-2.1.5-r0.apk` URL과 SHA-256 checksum으로 고정된다. `SOURCE_DATE_EPOCH`은 wall clock이나 ambient env가 아니라 exact commit timestamp에서 만든다.

```bash
# 개발 전체 gate
make ci
# commit 후 clean exact current HEAD에서 canonical archive + 전체 CI + release를 검증
make ci-clean-archive
# clean exact current HEAD deterministic release만 검증
make verify-release
# 같은 검증 후 첫 image의 binary를 bin/checknetwork-api로 복사
make release
# clean exact current HEAD에서 production verifier를 umask 077/027/000으로 세 번 실행하는 exact release gate
make verify-release-real REVISION=<exact-40-character-HEAD-SHA>
# opt-in actual Buildx archive component regressions (shared daemon inventory readback 포함;
# verify-release-real의 exact production workflow를 대신하지 않음)
make verify-api-archive-real
make verify-web-archive-real
make verify-archives-real
```

release verifier는 clean current HEAD, tracked single-line SemVer VERSION, optional archive의 embedded commit ID와 canonical `git archive` byte equality를 먼저 검증한다. Caller와 무관하게 private temp/captured stderr/archive는 `0700`/`0600`으로 유지하고 canonical extraction만 build-facing umask `022`를 사용한다. 추출 root는 다시 `0700`이며 `nginx.conf`와 six Web assets는 build 전에 exact `0644`여야 한다. 동일 private canonical source/commit epoch에서 API를 concrete `docker buildx build --no-cache --provenance=false --output=type=docker,dest=<archive>,rewrite-timestamp=true .`로 두 번 build한다. 두 tagless archive의 bytes와 validator schema `archive/config/manifest/rootfs/layers/binary/traceroute/go_version/go_path` 전체가 같아야 하고 두 추출 binary/traceroute bytes도 각각 같아야 한다.

`verify_api_archive.py`의 hard bounds는 archive 512 MiB, outer/layer members 4,096, member 256 MiB, outer member total 512 MiB, layers 64, compressed layer 256 MiB, expanded layer 512 MiB, expanded selected-file total 128 MiB다. Exact pinned Alpine layer digest, diff-ID와 history prefix를 **layer tar member 해석 전에 trusted base**로 확정한다. Tagless single manifest/config/OCI graph만 허용하고 traversal/noncanonical/duplicate/unreferenced ambiguity, post-base link/device/FIFO/socket, malformed whiteout와 wrong runtime identity를 거부한다. OCI whiteout은 layer-local marker set이다: root opaque는 lower entries 전체, directory opaque는 lower descendants, ordinary whiteout은 lower target/descendants만 제거하고 marker와 같은 layer에서 생성된 entry는 tar 순서와 무관하게 보존한다. 제거된 canonical selected file은 같은 layer 또는 이후 layer에서 재생성되어야 한다. Final selected filesystem은 executable `0755` regular `/checknetwork-api`와 `/traceroute` 두 파일만 허용하며 traceroute pinned APK payload SHA와 Go build version/path/revision을 검사한다.

각 pass의 selected files는 미리 만든 caller-owned empty real directory를 dir-fd로 열고 no-follow + create-exclusive로 생성한 뒤 exact mode, complete write, fsync, no-follow readback size/hash를 확인한다. 실패 시 그 invocation이 생성한 파일만 제거한다. `CHECKNETWORK_RELEASE_OUTPUT` publication은 destination-local temp/backup, immutable extracted source copy, mode `0755`, original-tree revalidation, atomic rename과 stateful rollback을 사용하며 symlink/directory destination을 거부한다. rename 전에 durable commit boundary는 self scope다: staging 파일과 destination directory를 fsync하고 host-wide sync를 쓰지 않는다 — host-wide sync는 다른 wedged filesystem의 writeback completion까지 기다려 release를 멈춘다.

API verifier가 shared daemon에서 소유하는 role은 API network와 `smoke` container **정확히 두 개**다. High-entropy name의 nonce label과 별도 independent owner label을 쓰고 daemon call 전에 `create_pending`으로 전환한다. 정상 create response 또는 daemon-success/CLI-response-loss recovery로 얻은 immutable ID를 exact name+labels와 대조한다. Cleanup은 name absence를 명시적으로 확인해야만 성공하고, exact-owned resource가 있으면 immutable ID로 제거한 뒤 name absence를 다시 확인한다. Inspect/remove 결과가 모호하거나 identity mismatch/replacement이면 caller resource를 보존하면서 cleanup 실패로 닫는다. Pending response-loss 상태도 exact name+labels+ID를 모두 재확인하거나 name absence를 확인할 때만 정리된다. Borrowed pinned Alpine base에 검증·추출된 binary와 traceroute를 read-only mount해 traceroute, `/livez`, `/readyz`, health/startup identity를 확인하지만 이는 mount compatibility만 증명하고 derived API archive 실행을 증명하지 않는다.

Web도 같은 revision/version/epoch와 exact release platform `linux/amd64`를 사용한다. Derived command contract는 `docker buildx build --platform linux/amd64 --no-cache --provenance=false --output=type=docker,dest=<archive>,rewrite-timestamp=true frontend`이고 두 output은 tagless(`RepoTags` absent/null)여야 한다. Pinned base archive도 `docker image save`가 아니라 mode `0700` private generated context의 유일한 Dockerfile `FROM nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7`에서 같은 platform/Buildx exporter로 두 번 만든다. 이 Dockerfile에는 `COPY`가 없고 project/ambient bytes가 base context에 들어가지 않는다. Base는 revision-independent이므로 canonical `SOURCE_DATE_EPOCH=0`을 사용한다. 이는 pinned-layer/config timestamps를 바꾸지 않으면서 outer descriptor/tar timestamps를 고정하며, 두 base archive bytes가 다르면 실패한다. Web hard bounds는 archive 512 MiB, outer/layer members 4,096, outer/layer member 256 MiB, outer regular-member declared-byte total 512 MiB, layers 64, compressed/expanded layer 256 MiB, final selected-file total 32 MiB다. Outer member declared size를 stream 순서로 retain/read 전에 합산하여 compressed archive의 aggregate expansion도 512 MiB에서 닫는다. Exact outer regular graph는 `manifest.json` + 그 manifest가 참조한 config/layers + optional coupled `index.json`/`oci-layout` + index가 참조한 single OCI manifest blob이다. Actual tagless Buildx shape에 불필요한 `repositories`와 모든 unreferenced regular은 금지한다. Explicit directory는 referenced blobs의 ancestor `blobs`/`blobs/sha256`만 허용하고 implicit tar parents는 요구하지 않으며, unknown directory와 모든 outer symlink/hardlink/device/FIFO/socket을 거부한다. `verify_web_archive.py`는 base archive가 tagless single-platform `linux/amd64`인지와 exact pinned nginx config digest, ordered layer digest/diff-ID, canonical history digest를 먼저 인증하고 derived config의 pinned nginx config/layer/rootfs/history prefix까지 **어떤 layer tar member도 순회하기 전에** 확인한다. 그 뒤에만 authenticated inherited base의 canonical contained-target symlink/hardlink를 허용한다. Base에서 불필요한 device/FIFO/socket과 selected special은 거부하고, 모든 post-base symlink/hardlink/device/FIFO/socket은 selection 전에 거부한다. 즉 폐쇄 정책 토큰은 pinned nginx config/layer/rootfs/history prefix 및 post-base symlink/hardlink/device/FIFO/socket 이다. Archive size/member/layer/expanded-file budgets, path traversal·duplicate, manifest/config ambiguity, tags, invalid whiteout도 offline 거부한다. OCI layer order와 `.wh.<name>`/`.wh..wh..opq`를 적용해 canonical `/etc/nginx/nginx.conf`와 Web root의 정확한 six files(`app.js`, `index.html`, `state.js`, `styles.css`, `topology-model.js`, `topology-renderer.js`) bytes/modes만 남는지 확인한다. 두 build의 archive/config/manifest/rootfs/asset-manifest digests가 같아야 한다.

인증된 pinned Debian base layer의 크기 0인 `.` 디렉터리 메타데이터만 별도로 허용한다. 이 항목도 member count와 중복 검사를 거치며 파일 투영에는 영향을 주지 않는다. Outer archive와 post-base layer의 `.` 및 다른 비정규 경로·타입은 계속 거부한다.

**Derived API archive와 derived Web archive는 모두 shared daemon에 load, daemon-tag, import, delete 또는 execute하지 않는다.** 따라서 둘 다 derived daemon image/tag/cleanup role이 없다. Web verifier가 소유하는 daemon role은 internal network와 smoke container 정확히 두 개이고 runtime smoke의 pinned nginx base image/cache는 borrowed resource다. Canonical nginx config와 six assets를 read-only bind mount하므로 pinned base가 같은 bytes를 serve함만 증명하고 derived Web archive 실행을 증명하지 않는다. 두 owned role은 random 128-bit nonce name과 independent owner token labels를 사용한다. create 호출 **전에** pending state를 기록하고, normal response의 ID 또는 daemon-success/CLI-response-loss 뒤 exact name+nonce+owner lookup으로 immutable ID를 확보한다. API/Web cleanup은 confirmed name absence만 성공으로 취급하며 exact-owned present 상태는 immutable ID 제거 뒤 absence를 재검사한다. Daemon/inspect/remove ambiguity와 identity mismatch/replacement는 caller를 보존한 채 cleanup 실패다. 성공 line과 publication commit 전에 네 owned resource 모두 이 barrier를 통과해야 하며 실패하면 publication을 exact rollback하고 nonzero로 끝난다. EXIT cleanup은 idempotent하고 ordinary error는 nonzero를 유지하며 HUP/INT/TERM은 cleanup 실패에도 129/130/143과 고정된 비식별 cleanup diagnostic을 유지한다.

`verify-release-real` production gate는 umask 077/027/000 세 pass의 output을 비교한다. Shared-daemon closure는 canonical Docker inspect JSON projection(image ID/tags/digests, container immutable ID/name/image/sorted config labels/sorted attachments, network ID/name/driver/scope/sorted labels/sorted membership endpoints)을 사용한다. Exact fake gate는 self-pinned fixed case set이며 uptime/status와 map formatting은 제외하지만 caller replacement, label, attachment/membership 변화와 release-label residue는 실패한다. Production child 실패는 captured stderr를 private temp에 두고 fixed `production release verification failed`만 출력하며, 모든 pass 성공 시 정상 build stderr를 전달한다.

성공 output은 API `api_archive`, `api_config`, `api_manifest`, `api_rootfs`, `api_binary`, `api_traceroute` 여섯 field와 Web `archive`, `config`, `manifest`, `rootfs`, `asset_manifest` 다섯 field다. Docker CLI/daemon/buildx 또는 required pinned base cache 부재는 skip이 아니라 실패다. Stage inventory cardinality는 live 문서에 고정하지 않고 archived record([implementation history](archive/IMPLEMENTATION-HISTORY.md))가 과거 reading을 보존한다; current cardinality는 gate 실행으로 관측한다. Producer fixture와 semantic matrix cardinality는 contract test가 단언한다. 최신 parent focused gates와 Task 1~15 task-level reviews는 blocker 0 / major 0이지만 documentation edits 뒤 final clean-environment `make ci`는 아직 pending이다. Repository root의 ignored `checknetwork-api` binary는 candidate manifest/검증에서 제외되어 있으나 비파괴 요청 때문에 제거하지 않고 retained 상태다. New manifest/temp release/five-way review/commit 및 postcommit exact-SHA `make ci-clean-archive`, `make verify-release`, `make release`도 pending이며 final claim이 아니다. 이전 임시 manifest version/record count/hash는 current evidence가 아니다.

Historical route-visual slice and merged Geo/shared-prefix source inventories are not asserted in live documents; past readings live in the archived record ([implementation history](archive/IMPLEMENTATION-HISTORY.md)). Production Web closure contains ten assets, including self-contained `geo-map.js` and `common-prefix.js`. ASN context is presentation-only inference, never private-IP ownership or Geo enrichment. See [ASN context evidence](ASN-CONTEXT.md). Independent review/release remains pending.

## Offline runtime startup 계약

현재 offline runtime 검증은 API의 exact PATH-only environment, UID/GID `65532:65532`, entrypoint `/checknetwork-api`, WorkingDir `/`, port `8080/tcp`, absent/null/empty Cmd를 요구하고 추가 runtime fields를 거부한다. `CHECKNETWORK_*`는 이미지에 bake하지 않고 deployment에서 주입한다. Web은 인증된 pinned nginx base의 전체 non-label runtime config와 일치해야 하며 canonical EXPOSE 80만 허용한다. 두 이미지 모두 OCI label 값은 string이어야 한다. Self-consistent archive mutation tests는 이 정책의 거부 경계를 검증하지만 실제 derived image 실행이나 clean exact-SHA release acceptance를 대신하지 않는다.

## Stage 8 manifest/commit 운영 순서

Stage 8 candidate의 required parent는 `36dc1dca9838337a5b5d1cf6ebc76bb35f5a4243`이다. 최종 documentation edit와 fresh `make ci`, generated-artifact cleanup 뒤 **어떤 temporary commit보다 먼저** `${TMPDIR}/stage8-manifest.jsonl`을 repository 밖에 생성한다. canonical UTF-8 JSONL header는 exact parent를 포함하고 add/modify/delete records는 raw path bytes의 unpadded base64 순, operation rank, normalized `0644|0755`, byte size/SHA-256로 닫힌다. saved manifest bytes의 SHA-256과 candidate exact path/content/mode set을 확인한 다음에만 isolated clone에서 base의 direct-child temporary commit을 materialize한다. temporary tree fingerprint/parent, supplied canonical archive release, independent reviews가 모두 같은 manifest를 가리켜야 한다. 이 순서 전에는 Stage 8 final commit 또는 SHA를 주장하지 않는다.

Android build에는 system JDK 17, platform 37.0와 build-tools 36.0.0이 필요하다. `JAVA_HOME`이 undefined이면 canonical `make`가 `PATH`의 executable `javac`에서 portable JAVA_HOME을 자동 유도한다. Plain `readlink`로 absolute/relative symlink chain과 공백·shell metacharacter path를 lexical하게 최대 40 hops까지 해석하고 `readlink -f`/`realpath`에는 의존하지 않는다. Cycle, cap 초과, dangling/non-executable terminal은 빈 derived value로 닫혀 JDK 검사에서 실패한다. Caller가 명시한 빈 값/잘못된 값을 포함한 `JAVA_HOME`은 자동 fallback 없이 그대로 보존하고 fail closed한다. SDK precedence는 명시 `ANDROID_HOME` > 명시 `ANDROID_SDK_ROOT` > valid `~/Android/Sdk` > valid project-managed `~/.local/share/checknetwork-android/sdk`다. 첫 explicit override가 빈 값/잘못된 값이어도 다음 후보로 fallback하지 않고 두 SDK 변수를 그 exact 값으로 export한 뒤 strict platform/build-tools 검사에서 실패한다. `make android-check`가 wrapper checksum, debug/release JVM tests, lint와 assemble을 실행한다. Emulator/physical device, TalkBack·Switch Access와 OEM share-sheet 동작은 이 gate에 포함되지 않는다.

Android native 빌드에는 NDK 27.2.12479018과 CMake 3.22.1도 필요하며, host JNI/CTest에는 Linux C11 컴파일러·링커/개발 헤더와 Python 3가 필요하다. NDK는 호스트 개발 도구를 대신하지 않는다. 전체 필수 환경은 [Android 안내](../android/README.md)에 있다.

Web 자동 tests/jsdom도 실제 Chrome/Firefox/Safari, 320/375/400 px 물리 viewport, screen reader, HTTP/2 reverse-proxy 동작을 검증하지 않는다. 실제 Android 기기/브라우저 acceptance는 release 전 별도 수동 gate이며 현재 자동화 완료로 간주하지 않는다.
