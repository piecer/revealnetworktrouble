# CheckNetwork Android

외부 API 설정 없이 Android 기기에서 직접 네트워크를 검사하는 네이티브 앱입니다. Android 8.0(API 26) 이상을 지원하며, 기존 Go 진단 API는 선택적인 원격 모드로 사용할 수 있습니다.

## 필수 환경

- Linux 호스트(검증 환경에 WSL2 포함), Python 3, C11 호스트 컴파일러·링커와 Linux 개발 헤더. Android 테스트는 실제 host JNI/CTest도 실행하므로 NDK만으로 대체할 수 없습니다. 현재 host CMake/JNI 오류 큐 검증은 Linux용이며 macOS/Windows 네이티브 호스트 테스트는 지원하지 않습니다.
- JDK 17 (`JAVA_HOME` 미설정 시 canonical `make`가 `PATH`의 `javac`에서 탐색)
- Android SDK Platform 37.0
- Android SDK Build-Tools 36.0.0
- Android NDK 27.2.12479018 및 CMake 3.22.1 (JNI 경로 측정 엔진 빌드)
- SDK는 `ANDROID_HOME`, `ANDROID_SDK_ROOT`, `~/Android/Sdk`, `~/.local/share/checknetwork-android/sdk` 순으로 선택
- 첫 Gradle 실행에서 플러그인 및 테스트 의존성을 받을 수 있는 네트워크 연결

canonical Gradle 실행기는 Linux procfs와 subreaper/waitid 기능으로 자신이 시작한 빌드 프로세스와 자손의 종료를 확인한 뒤 잠금을 해제합니다. TERM/HUP/INT는 이 정리 경로를 사용하지만 SIGKILL·프로세스 crash·호스트 종료 안전성은 보장하지 않습니다. 자식 종료 확인을 잃으면 겹치는 빌드를 허용하지 않도록 잠금을 유지하므로, 관련 빌드 프로세스의 종료 여부를 확인하기 전 실행기 강제 종료나 잠금 파일 삭제로 우회하지 마세요.

저장소 루트에서 환경과 체크인된 Gradle 9.9.4 wrapper의 출처/해시를 각각 확인할 수 있습니다.

```sh
make android-wrapper-verify
make android-env
```

wrapper JAR은 재현 가능한 빌드를 위해 의도적으로 버전 관리됩니다. 고정된 SHA-256 값과 업그레이드 절차는 [`gradle/wrapper/README.md`](gradle/wrapper/README.md)에 있습니다.

## 실행

1. Android Studio에서 `android/` 디렉터리를 엽니다.
2. JDK 17과 Android SDK 37.0가 선택되어 있는지 확인합니다.
3. `app`을 빌드하여 기기 또는 에뮬레이터에서 실행합니다. 기본 **이 기기** 모드에는 백엔드·API 주소·Bearer가 필요하지 않습니다.
4. 검사 종류와 대상 주소를 입력하고 실행합니다. DNS는 `example.com`, TCP는 `example.com:443`, HTTP/HTTPS는 전체 URL을 입력합니다. 로컬/LAN 대상도 사용자가 지정하여 검사할 수 있습니다.

다른 서버의 관측 지점으로 검사할 때만 **원격 API 사용**을 켜고 API 주소를 설정합니다. 개발 백엔드는 저장소 루트에서 `go run ./cmd/checknetwork-api`로 실행할 수 있습니다. 이 원격 모드에서 에뮬레이터용 개발 API 주소 `http://10.0.2.2:8080`은 호스트 PC의 `localhost:8080`을 가리킵니다. 실기기 원격 모드는 접근 가능한 개발 PC 주소 또는 배포된 HTTPS API 주소가 필요합니다. 로컬 모드에서는 숨겨진 API 주소나 인증 설정을 실행에 사용하지 않습니다.

## 기기 직접 검사 범위

- DNS: 기기의 시스템 resolver를 통한 주소 조회. 공개 DNS 서비스나 별도 API를 요구하지 않습니다.
- TCP: 명시한 호스트·포트 연결 및 실제 소켓 주소/지연 관측.
- HTTP/HTTPS: GET의 상태·헤더 수신, expected status 비교, 관측된 단계별 시간. HTTPS는 플랫폼 신뢰 저장소와 대상 호스트 이름을 검증합니다.
- SSH, SMTP/submission/SMTPS, IMAP/IMAPS, POP3/POP3S: 제한된 서버 첫 인사말 검사. 인증·명령·STARTTLS·메일 송수신은 수행하지 않습니다.
- traceroute: 일반 UDP 소켓에 TTL/IPv6 hop limit를 지정하고 커널 오류 큐의 ICMP 응답으로 홉을 수집합니다. 외부 API·root·raw socket·별도 traceroute 실행 파일을 요구하지 않습니다. 라이브러리/커널/권한이 지원하지 않는 경우에만 명시적으로 검사 불가를 표시하며 원격 API로 자동 전환하지 않습니다.
- HTTP 응답 본문 다운로드, 자동 리디렉션, 쿠키·인증 전달, Geo/IP-context 조회, 자동 원인 분석 및 백그라운드 네트워크 스캔은 하지 않습니다. 결과는 실제 관측과 검사 한계를 구분합니다.

한 번에 최대 20개 대상을 순서대로 검사합니다. 대상별 제한은 입력한 100–30000ms이며, 전체 실행은 60초의 남은 시간으로 제한합니다. 전체 시간이 소진된 뒤의 대상에는 새 연결 없이 timeout을 기록합니다. 프로세스 전체 실행 및 시스템 DNS worker는 각각 최대 2개이고 대기 요청을 무제한 적재하지 않습니다. HTTP 헤더는 32KiB, 인사말은 4KiB로 제한합니다. 취소·모드 변경은 현재 소켓을 닫고 이전 결과의 게시를 막습니다. 회전은 같은 실행을 유지하되 앱 프로세스 재시작은 실행을 자동 재개하지 않습니다.

화면과 사람용 공유는 관측 지점을 **이 Android 기기**로 표시합니다. 원본 JSON은 `observation_point: android_device`를 포함합니다. 이 값은 로컬 export 메타데이터이며 원격 응답의 동일 필드를 신뢰하여 원격 관측을 기기 관측으로 바꾸지 않습니다. 로컬 보고서에는 기기에서 수집한 경로 토폴로지가 포함되며 서버 분석·Geo 결과를 만들어 넣지 않습니다.

### 경로 토폴로지 사용과 해석

검사 종류를 traceroute로 선택하고 호스트 이름 또는 IP를 입력합니다. 대상별 시도 횟수는 1~10회(기본 5회), 시도당 최대 30 TTL, TTL당 UDP 한 패킷입니다. 기존 대상별/전체 제한시간을 공유하고 단일 응답 대기는 최대 250ms입니다. 긴 경로에서는 제한시간을 늘리거나 시도 횟수를 줄이세요. 시간 한도를 몰래 연장하거나 보내지 않은 TTL을 무응답으로 채우지 않습니다.

네이티브 2D 그래프는 시도별 경로와 홉 IP·TTL·RTT를 표시합니다. 연속 미응답 구간은 접을 수 있고, 숨겨도 뒤에서 응답한 홉은 남깁니다. 구간을 건너는 연결은 직접 인접성을 입증한 링크가 아닌 추정 표시입니다. 중단된 시도는 완료 경로 통계와 분리한 **미완료 관측 구간**으로 확인합니다. 원본 JSON에는 모든 보존된 시도와 관측이 남고, 사람용 공유에는 주소/호스트명 없이 횟수·범위·완료 여부를 요약합니다.

UDP/ICMP 필터링, 응답 속도 제한, ECMP와 네트워크 변경으로 경로가 일부만 보일 수 있습니다. 무응답은 패킷 손실률이나 라우터 장애의 증거가 아닙니다. 짧은 ICMP 인용은 커널 소켓/목적지 튜플로 연관시키며, 충분한 인용 바이트가 있을 때만 전체 nonce 일치를 확인합니다. 어느 방식도 응답 인증을 뜻하지 않습니다. 기본 네트워크와 VPN 라우팅을 따르고, 인터페이스 지정이 필요한 scoped/link-local IPv6 목적지는 현재 지원하지 않습니다. IPv4/IPv6 및 네 가지 ABI의 호스트/빌드 검증과 실제 Android 기기·경유 라우터 검증은 별개입니다.

## 검증 게이트

저장소 루트에서 다음 게이트를 실행합니다.

```sh
make android-test      # debug/release JVM + Robolectric 테스트; XML 결과가 0건이면 실패
make android-lint      # debug/release Android lint
make android-assemble  # debug/release APK 조립
make android-check     # 위 Android 게이트 전체
make ci                # 기존 Go/웹 테스트와 Android 게이트 전체
```

`android-test`는 에뮬레이터 없이 실행되며 로컬 loopback probing, API 없는 Activity → session → engine → 표시/공유 경로, 원격 `/checks` discovery, request/report schema, body/deadline/cancel 경계, owner lifecycle, manifest/resources와 Activity recreation/share 계약을 검사합니다. `android-lint`는 baseline이나 issue 비활성화 없이 실제 lint 오류에서 실패합니다. 이 JVM/Robolectric 게이트는 실제 Android TLS provider, 기기 Wi-Fi/모바일망, 계측 테스트 또는 스크린 리더 접근성 검증을 대신하지 않습니다.

### 기기 수용 전 확인

호스트 빌드와 별도로 에뮬레이터와 실기기의 기종·API 수준·ABI·앱 버전·결과를 각각 기록합니다. 디버그 APK를 사용하고 승인된 테스트 대상만 검사합니다. 인증 정보, 실제 대상 주소와 원본 보고서는 공개 기록에 넣지 않습니다.

1. API 주소 없이 시작해 **이 기기**에서 검사합니다. 결과 첫 화면, 상세 근거, 취소 후 재실행, 회전·백그라운드 복귀 시 이전 응답의 혼입 여부를 확인합니다.
2. Wi-Fi와 모바일망에서 지원되는 주소 체계, UDP 경로의 응답·미응답·중단과 권한 제한을 구분합니다. 에뮬레이터에서 재현하지 못한 네트워크는 통과로 기록하지 않습니다.
3. 큰 글꼴과 TalkBack으로 첫 판정, 접힌 근거, 원본 JSON 공유 전 경고와 돌아가기를 확인합니다. 원격 모드는 승인된 HTTPS 테스트 서버로 별도 실행해 관측 위치 표시와 인증서 오류 처리를 확인합니다.

## 보안 및 배포

- **원격 API 전송**은 기존 정책을 유지합니다. 개발 HTTP API는 디버그 빌드만 허용하고, 릴리스 원격 모드는 HTTPS와 유효한 인증서를 요구합니다. 릴리스의 기본 API 주소가 비어 있어도 로컬 모드는 사용할 수 있습니다.
- **로컬 HTTP 대상 검사**는 사용자가 선택한 cleartext 진단을 raw socket으로 수행하며 debug/release 모두 지원합니다. 이는 원격 API 정책을 완화하는 것이 아니며 API Bearer·쿠키를 보내지 않습니다. HTTPS 대상은 신뢰/호스트 검증 실패 시 HTTP로 재시도하지 않습니다.
- TLS 신뢰는 기존 앱 설정을 따릅니다. debug는 system/user CA, release는 system CA를 사용하며, 이 변경은 release의 사용자 CA 신뢰나 trust-all을 추가하지 않습니다.
- 원격 Bearer는 HTTPS 요청 메모리에만 유지되며 URL, saved state, 일반 preferences, report 및 공유 데이터에 저장하지 않습니다. 로컬 모드로 전환하면 보유 Bearer를 지웁니다.
- 기본 공유는 식별자와 네트워크 관측값을 제외한 사람용 요약입니다. 원본 JSON은 경고 확인 후에만 private cache의 bounded 파일과 일회성 read grant로 공유합니다.
- 릴리스 APK/AAB 생성 전 `versionCode`, `versionName`, 서명 구성을 배포 환경에 맞게 설정합니다.

## 기능

- 기본 로컬 모드는 위 범위의 직접 검사를 수행합니다. 원격 모드에서만 `/api/v1/checks` capability를 확인한 뒤 서버가 지원하는 DNS, TCP, HTTP, HTTPS, traceroute, SSH와 SMTP/IMAP/POP3 계열 검사를 실행합니다.
- HTTP/HTTPS expected status와 traceroute 1~10 attempts, 최대 20 targets, 100~30000ms timeout을 검증합니다.
- 로컬 모드는 관측 상태·지연·검사 한계·경로 그래프·raw result를 표시합니다. 원격 모드는 status/verdict, coverage, findings, evidence, actions, limitations/provider failures, raw result와 full/compact 경로 그래프를 표시합니다.
- 요청 교체·입력 변경·취소·Activity recreation에 owner/signature를 적용하고 stale completion을 게시하지 않습니다.
- redacted human summary와 명시적으로 확인한 bounded raw JSON을 별도 공유합니다.
- 원격 모드의 report POST 한 번에 `geo_details=1`을 요청하고, 확장이 없는 구서버 응답도 재시도 없이 수용합니다. 확장이 존재하면 중복 키·수치 정밀도·공인 IP·시각·byte 한도를 엄격히 검증하며 잘못된 확장을 기본 응답으로 조용히 바꾸지 않습니다.
- Geo 상세 영역은 공인 IP별 추가 위치 텍스트·별도 ISP·조직 도메인·공급자와 조회/캐시 출처를 한 주소씩 표시합니다. 최대 500개 항목을 bounded 탐색으로 접근하며, 좌표 없는 항목도 남깁니다. 조회 시각은 공급자 DB 갱신이나 실제 장비 위치를 뜻하지 않습니다. 원본 JSON 공유는 확장을 포함한 수신 원문을 보존합니다. [Geo details v1](../docs/GEO-DETAILS.md)을 참고하세요.
- 320dp, landscape, large-font reflow와 accessibility labels/live regions를 자동 계약으로 검사합니다.

네이티브 경로 그래프는 구현 범위에 포함됩니다. 실제 Android의 JNI 로딩·커널/SELinux 정책·다중 홉 네트워크, TalkBack·Switch Access, OEM share sheet 및 물리 기기 취소는 별도의 device acceptance 범위입니다. Geo 지도와 네이티브 3D 경로 화면은 제공하지 않습니다. 이번 구현의 검증 진행 상태는 [로컬 경로 계획](../docs/PLAN-ANDROID-LOCAL-TOPOLOGY.md)에 기록합니다.
