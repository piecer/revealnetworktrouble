// U-2: code-based ko/en display dictionary. The API keeps `code` as the stable
// contract key; only display strings are translated here. English remains the
// canonical fallback (human export and untranslatable codes), and an unknown
// code always falls back to the code itself rather than throwing.
export const LEXICON_LANGS = Object.freeze(['ko', 'en']);

export function resolveLang(search = '') {
  const lang = new URLSearchParams(String(search)).get('lang');
  return LEXICON_LANGS.includes(lang) ? lang : 'ko';
}

const KO = Object.freeze({
  'nav.title': '주요 메뉴', 'nav.diagnostics': '통합 진단', 'nav.topology': '경로 토폴로지',
  'nav.geo-map': 'Geo 경로 지도', 'nav.ip-labels': 'IP 라벨', 'nav.common-prefix': '공통 구간',
  'ui.title': '네트워크 진단', 'ui.lead': '진단과 경로 추적은 브라우저가 아닌 API 서버에서 실행됩니다.',
  'ui.connection': 'API 연결 설정', 'ui.api': 'API 주소', 'ui.auth': '공개 API Bearer 인증 사용',
  'ui.credential': 'Bearer 인증 정보',
  'ui.apply': '현재 탭에 적용', 'ui.clear': '인증 정보 삭제',
  'credential.empty': '인증 정보를 입력하거나 삭제 버튼을 사용해 주세요.',
  'credential.failed': 'Credential 업데이트에 실패했습니다. 이전 credential은 변경되지 않았습니다.',
  'credential.unknown': 'Credential 상태를 확인할 수 없습니다. 인증 요청 전에 credential을 다시 적용하거나 삭제해 주세요.',
  'credential.insecure': 'Bearer credential은 HTTPS API에만 전송할 수 있습니다.',
  'credential.applied': '이 탭에 인증 정보가 설정되었습니다.', 'credential.cleared': '현재 API 인증 정보를 삭제했습니다.',
  'request.diagnostics': '진단 실패', 'request.topology': '경로 분석 실패', 'request.next': '다음 행동',
  'request.auth': 'API 주소와 인증 설정을 확인한 뒤 다시 실행해 주세요.',
  'request.wait': '{delay} 뒤 API 연결 상태를 확인하고 다시 실행해 주세요.',
  'request.retry': 'API 연결 상태를 확인한 뒤 다시 실행해 주세요.',
  'request.check': '입력과 API 설정·지원 버전을 확인한 뒤 수정해 주세요.',
  'request.response_too_large': '서버 응답이 허용된 크기를 초과했습니다.',
  'topology.started': '경로 분석을 시작했습니다.', 'topology.received': '네트워크 응답을 받았습니다.',
  'ui.setup': '검사 설정', 'ui.add': '+ 검사 추가', 'ui.timeout': '제한 시간', 'ui.expected': '기대 상태',
  'ui.run': '진단 시작', 'ui.running': '진단 중', 'ui.cancel': '취소', 'ui.submission': '메일 제출',
  'ui.analysis': '결과 분석', 'ui.results': '진단 결과', 'ui.report': '보고서 저장', 'ui.json': '원본 JSON',
  'ui.measurements': '검사별 측정 결과',
  'diagnostics.idle': '진단을 시작하면 검사 결과와 다음 단계를 여기서 확인할 수 있습니다.',
  'diagnostics.loading': 'API 서버에서 검사 중입니다.', 'diagnostics.started': '진단을 시작했습니다.',
  'diagnostics.ready': '분석이 완료되었습니다.', 'diagnostics.error': '요청을 완료하지 못했습니다.',
  'diagnostics.cancelled': '요청이 취소되었습니다. 완료된 진단 결과가 아니며, 필요하면 다시 실행해 주세요.',
  'diagnostics.render-limited': '문서 요소 한도로 완전한 진단 페이지를 표시할 수 없습니다. 전체 판정 항목과 근거는 보고서 또는 원본 JSON으로 내려받을 수 있습니다.',

  // Semantic keys (contract order preserved; only the visible heading changes).
  cause: '후보 원인',
  supporting_evidence: '근거',
  expectation: '기대 동작',
  evidence_directness: '근거 직접성',
  coverage_limitation: '커버리지 한계',
  next_action: '다음 단계',

  // Section titles.
  'section.verdict': '판정',
  'section.findings': '판정 항목',
  'section.coverage': '커버리지 한계',
  'section.analysis_unavailable': '자동 분석 불가',
  'unavailable.findings': '이 보고서에는 자동 분석 결과가 없습니다. 검사 결과만으로 원인을 판단할 수 없습니다.',
  'unavailable.evidence': '판정에 연결된 검증된 근거가 없습니다.',
  'unavailable.actions': '자동 분석을 지원하는 API 서버에 연결한 뒤 진단을 다시 실행하세요.',
  'unavailable.coverage': '실행한 검사의 상태와 건수만 요약할 수 있습니다.',
  'findings.empty': '이번 검사 범위에서 주의가 필요한 항목은 발견되지 않았습니다. 서비스 전체가 정상이라는 뜻은 아닙니다.',
  'raw.title': '원시 결과',
  'raw.warning': '원시 결과에는 검사 대상 주소와 진단 세부 정보가 포함될 수 있습니다. 공유 전에 내용을 확인하세요.',
  'raw.show': '원시 측정 결과 보기',
  'raw.json': '원시 측정 결과 JSON',

  // Status one-liner. The scope qualifier is part of the wording: a healthy
  // status means the configured checks completed, never the whole service.
  'status.healthy': '정상 — 검사 범위 내 설정된 검사 완료 (서비스 전체 판정 아님)',
  'status.degraded': '주의 — 검사 범위 내 확인 필요한 관측 (서비스 전체 판정 아님)',
  'status.unreachable': '주의 — 검사 범위 내 모든 항목 실패',

  'summary.status.healthy': '설정된 모든 검사가 관측 범위 안에서 완료되었습니다. 서비스 전체의 정상 여부를 뜻하지 않습니다.',
  'summary.status.degraded': '하나 이상의 제한된 관측에서 품질 저하가 나타났습니다. 더 넓은 범위의 정상 여부는 판단하지 않았습니다.',
  'summary.status.unreachable': '검사 실패만으로 네트워크 단절이나 서비스 전체 장애를 판단할 수 없습니다.',
  'summary.observation_point': 'API 서버 실행 환경이며, 현재 브라우저나 휴대전화가 아닙니다.',
  'summary.coverage_facts': '제한된 커버리지 사실: {count}건',

  // Verdict one-liner.
  'verdict.healthy': '검사 범위 내 주의 필요 판정 없음',
  'verdict.attention': '검사 범위 내 주의 필요',
  'verdict.inconclusive': '검사 범위 내 판정 불가',

  // Per-check status and outcome.
  'result_status.healthy': '이 검사는 검사 범위 내 완료',
  'result_status.degraded': '이 검사에서 확인 필요한 관측',
  'result_status.unreachable': '이 검사는 성공 조건을 충족하지 못했습니다.',
  'outcome.healthy': '관측 완료',
  'outcome.degraded': '관측 주의',
  'outcome.unreachable': '검사 실패',

  // Card labels.
  'metric.checks': '검사',
  'metric.passed': '문제 없음',
  'metric.failed': '문제 보고',
  'metric.duration': '소요',
  'metric.observation_point': '관측 위치',
  'metric.coverage': '커버리지',
  'samples.label': '반복 횟수',
  'samples.help': '경로 추적을 제외한 각 검사를 1~10회 실행합니다. 제한 시간은 1회 기준입니다.',
  'samples.trace_only': '경로 추적의 반복 횟수는 경로 토폴로지에서 설정할 수 있습니다.',
  'samples.title': '반복 검사 결과',
  'samples.failed': '반복 검사 {count}회 중 {failed}회 실패',
  'samples.partial': '반복 검사 집계가 불완전합니다',
  'samples.scope': '상태와 건수는 검사별 최종 결과 기준입니다.',
  'samples.latency': '성공한 검사만 지연 시간이 짧은 순으로 정렬합니다. p50과 p95는 각각 50%와 95% 지점의 측정값입니다(순위는 올림). 지터는 p95에서 p50을 뺀 값입니다.',
  'samples.unavailable': '성공한 검사가 없어 지연 시간을 집계할 수 없습니다.',
  'samples.missing': '집계 없음',
  'samples.final': '최종 결과',
  'check_prefix': '검사',
  'toggle.show_panel': '근거와 한계 보기',
  'toggle.hide_panel': '근거와 한계 접기',
  'finding_pages.label': '판정 항목 페이지',
  'finding_pages.previous': '이전 판정 항목',
  'finding_pages.next': '다음 판정 항목',
  'finding_pages.status': '판정 항목 {start}–{end} / 전체 {total}개 · {page} / {pages}페이지',
  'interpretation_guide': '판단 기준',
  'coverage_detail': '한계 목록',

  'evidence.empty': '표시할 수 있는 허용 목록 내 제한된 근거 값이 없습니다.',
  'evidence.safe_fact': '안전한 범위 내 관측 사실',
  'evidence.signal.error_code': '검사 결과 오류 코드',
  'evidence.signal.http.status_code': 'HTTP 상태 코드 비교',
  'evidence.signal.resolver_comparison': '로컬 해석기 레코드 집합',
  'evidence.signal.sample_stats': '반복 표본 결과',
  'evidence.signal.stage_timing': '지배적인 응답 단계',
  'evidence.signal.tls.certificate_expires_at': '인증서 만료 시각',
  'evidence.signal.traceroute.attempts_cancelled': '취소된 경로 추적 시도',
  'evidence.signal.traceroute.attempts_execution_failed': '실패한 경로 추적 명령 시도',
  'evidence.signal.traceroute.attempts_reached': '완료된 경로 추적의 도달 여부',
  'evidence.signal.traceroute.attempts_timed_out': '시간이 초과된 경로 추적 시도',
  'evidence.signal.traceroute.execution_failures': '경로 추적 실행 실패',
  'evidence.signal.traceroute.path_signatures': '목적지에 도달한 완료 경로의 패턴',
  'evidence.signal.traceroute.path_status': '품질이 저하된 완료 경로 근거',

  // Evidence directness (full finding explanation and short labels).
  'directness.direct': '검사 결과에서 직접 관측한 근거입니다.',
  'directness.corroborated': '여러 제한된 관측 사실이 뒷받침하는 근거입니다.',
  'directness.limited': '제한된 근거이므로 별도의 검증이 필요합니다.',
  direct: '직접 근거',
  corroborated: '교차 검증',
  limited: '한계 근거',

  // U-3 symptom presets: the code is the stable key.
  'symptom_presets': '증상 프리셋',
  'preset.host': '도메인 또는 IP',
  'preset.help': '증상을 선택하면 검사 목록이 채워집니다. 주소는 나중에 입력해도 됩니다.',
  'preset.invalid': '도메인(영문) 또는 IP 한 개만 입력하세요. URL이나 포트가 필요하면 아래 검사 주소에 직접 입력하세요.',
  'preset.pending': '증상을 선택해 주소를 적용하거나, 아래 목록으로 진단하려면 이 입력을 지워 주세요.',
  'preset.replace': '현재 검사 목록을 바꿀까요? 진행 중인 진단은 중단되고 기존 결과는 사라집니다.',
  'preset.limited': '화면 표시 한도로 검사 목록을 바꾸지 못했습니다. 기존 목록은 그대로 유지됩니다.',
  'symptom.website': '웹사이트',
  'symptom.mail': '메일',
  'symptom.ssh': 'SSH',
  'symptom.slow': '느림',
});

const EN = Object.freeze({
  'nav.title': 'Main navigation', 'nav.diagnostics': 'Diagnostics', 'nav.topology': 'Topology',
  'nav.geo-map': 'Route map', 'nav.ip-labels': 'IP labels', 'nav.common-prefix': 'Common prefix',
  'ui.title': 'Diagnostics', 'ui.lead': 'Checks and traceroutes run on the API server, not in this browser.',
  'ui.connection': 'API settings', 'ui.api': 'API URL', 'ui.auth': 'Use Bearer authentication for the public API',
  'ui.credential': 'Bearer credential',
  'ui.apply': 'Apply to this tab', 'ui.clear': 'Clear credential',
  'credential.empty': 'Enter a credential or choose Clear credential.',
  'credential.failed': 'The update failed. The previous credential is unchanged.',
  'credential.unknown': 'Credential status is unknown. Reapply or clear it before making an authenticated request.',
  'credential.insecure': 'Use an HTTPS API to send a Bearer credential.',
  'credential.applied': 'Credential configured for this tab.', 'credential.cleared': 'Credential cleared for this API.',
  'request.diagnostics': 'Diagnostics failed', 'request.topology': 'Route analysis failed', 'request.next': 'Next step',
  'request.auth': 'Check the API URL and authentication settings, then try again.',
  'request.wait': 'Wait {delay}, then check the API connection and try again.',
  'request.retry': 'Check the API connection and try again.',
  'request.check': 'Check the input, API settings and supported version.',
  'request.response_too_large': 'The server response exceeds the size limit.',
  'topology.started': 'Route analysis started.', 'topology.received': 'Network response received.',
  'ui.setup': 'Set up checks', 'ui.add': '+ Add check', 'ui.timeout': 'Timeout', 'ui.expected': 'Expect',
  'ui.run': 'Run checks', 'ui.running': 'Running', 'ui.cancel': 'Cancel', 'ui.submission': 'Submission',
  'ui.analysis': 'Analysis', 'ui.results': 'Results', 'ui.report': 'Save report', 'ui.json': 'Raw JSON',
  'ui.measurements': 'Per-check measurements',
  'diagnostics.idle': 'Run checks to see the results and next steps here.',
  'diagnostics.loading': 'Running checks on the API server.', 'diagnostics.started': 'Checks started.',
  'diagnostics.ready': 'Analysis complete.', 'diagnostics.error': 'The request could not be completed.',
  'diagnostics.cancelled': 'Request cancelled. These are not completed results. Run the checks again if needed.',
  'diagnostics.render-limited': 'The page cannot display all results within its element limit. Download the report or raw JSON for all findings and evidence.',

  cause: 'Cause',
  supporting_evidence: 'Supporting evidence',
  expectation: 'Expectation',
  evidence_directness: 'Evidence directness',
  coverage_limitation: 'Coverage limitation',
  next_action: 'Next action',

  'section.verdict': 'Verdict',
  'section.findings': 'Findings',
  'section.coverage': 'Coverage limitation',
  'section.analysis_unavailable': 'Automated analysis unavailable',
  'unavailable.findings': 'The bounded report did not include a supported analysis object.',
  'unavailable.evidence': 'No validated supporting evidence was linked.',
  'unavailable.actions': 'Run the check against a producer that supplies the closed analysis contract.',
  'unavailable.coverage': 'Only bounded result status and counts can be summarized.',
  'findings.empty': 'No finding requiring attention was derived from the observed checks. This does not establish overall service health.',
  'raw.title': 'Raw results',
  'raw.warning': 'Raw results can contain targets and diagnostic details. Review them before sharing.',
  'raw.show': 'View raw measurements',
  'raw.json': 'Raw measurement JSON',

  'status.healthy': 'All configured checks completed within their observed scope.',
  'status.degraded': 'Some checks need attention within the observed scope.',
  'status.unreachable': 'No configured check passed.',

  'verdict.healthy': 'No finding in the observed scope requires attention.',
  'verdict.attention': 'A finding in the observed scope requires attention.',
  'verdict.inconclusive': 'The observed scope is insufficient for a conclusion.',

  'result_status.healthy': 'No issue reported in this check scope',
  'result_status.degraded': 'Observation requiring attention in this check',
  'result_status.unreachable': 'This check did not meet its success criteria.',
  'outcome.healthy': 'Observation completed',
  'outcome.degraded': 'Observation requires attention',
  'outcome.unreachable': 'Check failed',

  'metric.checks': 'Checks',
  'metric.passed': 'passed',
  'metric.failed': 'failed',
  'metric.duration': 'duration',
  'metric.observation_point': 'Observation point',
  'metric.coverage': 'Coverage',
  'samples.label': 'Runs per check',
  'samples.help': 'Run each check 1–10 times, except traceroute. The timeout applies to each run.',
  'samples.trace_only': 'Set traceroute attempts in the route topology view.',
  'samples.title': 'Repeated checks',
  'samples.failed': '{failed} of {count} repeat runs failed',
  'samples.partial': 'Incomplete repeat data',
  'samples.scope': 'Status and counts use each check’s final result.',
  'samples.latency': 'Latency covers successful runs only. p50 and p95 are the 50th and 95th percentiles by nearest rank (round the rank up). Jitter is p95 minus p50.',
  'samples.unavailable': 'Latency unavailable: no successful runs.',
  'samples.missing': 'No aggregate available',
  'samples.final': 'Final result',
  'check_prefix': 'Check',
  'toggle.show_panel': 'Show evidence and limits',
  'toggle.hide_panel': 'Hide evidence and limits',
  'finding_pages.label': 'Finding pages',
  'finding_pages.previous': 'Previous findings',
  'finding_pages.next': 'Next findings',
  'finding_pages.status': 'Findings {start}–{end} of {total} · page {page} of {pages}',
  'interpretation_guide': 'Interpretation guide',
  'coverage_detail': 'Coverage details',

  'evidence.empty': 'No allowlisted bounded evidence value was available for display.',
  'evidence.safe_fact': 'Safe bounded fact',

  direct: 'Direct evidence: this check observed the signal itself.',
  corroborated: 'Corroborated by independent observation.',
  limited: 'Limited evidence: independent corroboration is required before a conclusion.',

  'symptom_presets': 'Symptom presets',
  'preset.host': 'Domain or IP',
  'preset.help': 'Choose a symptom to fill the checks. Enter a host now or edit addresses below.',
  'preset.invalid': 'Enter one ASCII domain or IP. For a URL or port, edit the check address below instead.',
  'preset.pending': 'Choose a symptom to apply this host, or clear it to run the checks below.',
  'preset.replace': 'Replace the current checks? This stops any running diagnosis and clears existing results.',
  'preset.limited': 'The display limit prevents adding all checks. Your previous list is unchanged.',
  'symptom.website': 'Website',
  'symptom.mail': 'Mail',
  'symptom.ssh': 'SSH',
  'symptom.slow': 'Slow',
});

// U-3: symptom -> contract check kinds. Codes are stable keys; kinds must come
// from the finding contract's result shapes.
export const SYMPTOM_PRESETS = Object.freeze([
  { code: 'website', kinds: Object.freeze(['https', 'http']) },
  { code: 'mail', kinds: Object.freeze(['smtp', 'imap']) },
  { code: 'ssh', kinds: Object.freeze(['ssh']) },
  { code: 'slow', kinds: Object.freeze(['traceroute', 'http']) },
]);

// Short display labels for finding codes. Keys must cover the finding contract
// (testdata/finding-contract.json) plus the coverage codes; a missing key is
// not an error at runtime — label() falls back to the code itself.
const FINDINGS_KO = Object.freeze({
  checker_capacity_unavailable: '검사기 용량 없음',
  checker_panic: '검사기 비정상 종료',
  dns_resolution_failed: 'DNS 해석 실패',
  endpoint_connect_failed: 'endpoint 접속 실패',
  execution_cancelled: '실행 취소됨',
  execution_timeout: '실행 시간 초과',
  http_slow_server_response: 'HTTP 서버 응답 지연',
  http_unexpected_status: 'HTTP 예상 밖 상태',
  intermittent_connectivity: '간헐적 접속',
  invalid_target: '잘못된 대상',
  local_resolver_divergence: '로컬 해석기 차이',
  service_greeting_unverified: '서비스 greeting 미검증',
  target_policy_blocked: '대상 정책 차단',
  tls_certificate_expired: 'TLS 인증서 만료',
  tls_certificate_expiring: 'TLS 인증서 만료 임박',
  tls_certificate_not_yet_valid: 'TLS 인증서 아직 유효 전',
  tls_downgrade: 'TLS 강등 관측',
  tls_handshake_failed: 'TLS handshake 실패',
  tls_hostname_mismatch: 'TLS hostname 불일치',
  tls_untrusted: 'TLS 신뢰 불가',
  traceroute_execution_failed: 'traceroute 실행 실패',
  traceroute_partial_reachability: 'traceroute 부분 도달',
  traceroute_path_degraded: 'traceroute 경로 품질 저하',
  traceroute_path_unstable: 'traceroute 경로 불안정',
  traceroute_unavailable: 'traceroute 사용 불가',
  traceroute_unreachable: 'traceroute 도달 불가',
  configuration_disabled: '설정에서 꺼짐',
  missing_details: '세부 정보 없음',
  malformed_details: '세부 정보 손상',
  unsupported_details: '지원하지 않는 세부 정보',
});

const FINDINGS_EN = Object.freeze({
  checker_capacity_unavailable: 'checker capacity unavailable',
  checker_panic: 'checker panic',
  dns_resolution_failed: 'DNS resolution failed',
  endpoint_connect_failed: 'endpoint connect failed',
  execution_cancelled: 'execution cancelled',
  execution_timeout: 'execution timeout',
  http_slow_server_response: 'HTTP slow server response',
  http_unexpected_status: 'HTTP unexpected status',
  intermittent_connectivity: 'intermittent connectivity',
  invalid_target: 'invalid target',
  local_resolver_divergence: 'local resolver divergence',
  service_greeting_unverified: 'service greeting unverified',
  target_policy_blocked: 'target policy blocked',
  tls_certificate_expired: 'TLS certificate expired',
  tls_certificate_expiring: 'TLS certificate expiring',
  tls_certificate_not_yet_valid: 'TLS certificate not yet valid',
  tls_downgrade: 'TLS downgrade observed',
  tls_handshake_failed: 'TLS handshake failed',
  tls_hostname_mismatch: 'TLS hostname mismatch',
  tls_untrusted: 'TLS untrusted',
  traceroute_execution_failed: 'traceroute execution failed',
  traceroute_partial_reachability: 'traceroute partial reachability',
  traceroute_path_degraded: 'traceroute path degraded',
  traceroute_path_unstable: 'traceroute path unstable',
  traceroute_unavailable: 'traceroute unavailable',
  traceroute_unreachable: 'traceroute unreachable',
  configuration_disabled: 'configuration disabled',
  missing_details: 'missing details',
  malformed_details: 'malformed details',
  unsupported_details: 'unsupported details',
});

// Full finding copy is local, never translated from producer-supplied prose.
// English remains in the canonical presentation registry used by human export.
export const FINDING_TEXT_KO = Object.freeze(Object.fromEntries([
  ['checker_capacity_unavailable', '검사 실행 용량을 확보하지 못해 서비스 동작을 관측하지 못했습니다.', '정해진 한도 내에서 검사 실행이 허용되고 완료됩니다.', '검사 실행 용량에 관한 결과이며, 대상 서비스의 정상 여부를 뜻하지 않습니다.', '검사 실행 용량이 확보되면 다시 시도하세요.'],
  ['checker_panic', '서비스 동작을 확인하기 전에 검사기가 예기치 않게 중단되었습니다.', '검사기가 정해진 한도 내에서 검사를 완료하고 관측 결과를 제공합니다.', '검사기 실행 오류에 관한 결과이며, 대상 서비스의 정상 여부를 뜻하지 않습니다.', '제한된 검사를 다시 실행하고, 실행 오류가 반복되면 담당자에게 전달하세요.'],
  ['dns_resolution_failed', '이름 해석에 성공한 관측 결과를 얻지 못했습니다.', '설정한 이름이 의도한 주소 하나 이상으로 해석됩니다.', 'DNS 이름 해석만 다루며, 이후 연결 가능 여부는 확인하지 못했습니다.', '설정한 해석기의 결과를 사용이 승인된 정상 해석기와 비교하세요.'],
  ['endpoint_connect_failed', '대상 엔드포인트와의 연결이 완료되지 않았습니다.', '의도한 엔드포인트가 이 관측 위치에서의 연결을 허용합니다.', '연결 수립만 다루며, 애플리케이션 동작은 검사하지 않았습니다.', '수신 서비스와 접근 정책을 확인한 뒤 같은 관측 위치에서 다시 검사하세요.'],
  ['execution_cancelled', '취소 요청으로 검사가 종료되었습니다.', '제한된 관측이 완료될 때까지 검사가 계속 실행됩니다.', '취소된 검사로 서비스의 정상이나 장애를 판단할 수 없습니다.', '검사가 완료될 때까지 실행할 수 있는 상황에서 다시 검사하세요.'],
  ['execution_timeout', '정해진 제한 시간 안에 검사가 완료되지 않았습니다.', '설정한 제한 시간 안에 검사가 완료됩니다.', '시간 초과만으로는 대상, 경로, 검사기 중 어디에서 지연이 발생했는지 알 수 없습니다.', '같은 제한 시간으로 한 번 더 검사하고, 대상의 가용성은 별도로 확인하세요.'],
  ['http_slow_server_response', '응답 단계가 앞선 각 단계보다 뚜렷하게 길어, 측정된 지연은 연결 수립 이후에 나타났습니다.', '응답 단계의 소요 시간이 앞선 단계들과 비슷한 수준입니다.', '이 관측 위치에서 측정한 단계만 비교했으며, 서버 처리기와 상위 서비스의 소요 시간은 관측하지 않았습니다.', '같은 요청의 서버 처리기 및 상위 서비스 소요 시간과 비교하세요.'],
  ['http_unexpected_status', '관측한 HTTP 상태 코드가 설정한 기대 상태 코드와 다릅니다.', '엔드포인트가 설정한 HTTP 상태 코드를 반환합니다.', '제한된 HTTP 상태 코드 관측만 비교했으며, 애플리케이션의 종단 간 정상 여부는 확인하지 못했습니다.', '경로, 상태 확인 엔드포인트, 설정한 기대 상태 코드를 확인하세요.'],
  ['intermittent_connectivity', '같은 대상의 반복 표본에서 서로 다른 결과가 관측되었습니다.', '같은 대상의 반복 표본이 동일한 결과 유형을 유지합니다.', '표본의 관측 기간은 제한적이며, 실패 비율만으로 원인이 되는 구성 요소를 알 수 없습니다.', '더 긴 기간에 걸쳐 검사를 반복하고 실패 비율을 비교하세요.'],
  ['invalid_target', '네트워크 관측을 시작하기 전에 대상 입력이 거부되었습니다.', '대상의 문법, 스킴, 호스트 이름, 포트가 허용된 형식입니다.', '거부된 입력으로 네트워크나 서비스의 정상 여부를 판단할 수 없습니다.', '대상 입력을 수정한 뒤 제한된 검사를 다시 실행하세요.'],
  ['local_resolver_divergence', '같은 이름에 대한 로컬 해석기의 레코드 집합이 기준 해석기의 결과와 다릅니다.', '로컬 해석기와 기준 해석기가 같은 레코드 집합을 반환합니다.', '완료된 레코드 집합만 비교했으며, 클라이언트가 실제로 사용하는 해석기 경로는 확인하지 못했습니다.', '클라이언트 경로에서 사용하는 해석기를 확인한 뒤 같은 레코드 유형으로 다시 비교하세요.'],
  ['service_greeting_unverified', '전송 계층 연결 후 기대한 서버 선행 인사 응답을 확인하지 못했습니다.', '의도한 서비스가 클라이언트 입력 없이 정해진 범위의 서버 선행 인사 응답을 반환합니다.', '명령, 인증, STARTTLS, 사서함, 종단 간 서비스 동작은 검사하지 않았습니다.', '의도한 수신 서비스와 서버 선행 인사 응답을 확인한 뒤 다시 검사하세요.'],
  ['target_policy_blocked', '연결을 시도하기 전에 배포 정책이 대상을 차단했습니다.', '선택한 배포 정책이 해당 대상을 허용합니다.', '정책으로 네트워크 관측이 차단되어 대상의 정상 여부를 판단할 수 없습니다.', '승인된 대상이나 명시적으로 권한을 부여받은 신뢰된 로컬 배포를 사용하세요.'],
  ['tls_certificate_expired', '관측한 TLS 인증서는 검증 시점에 이미 만료되어 있었습니다.', '엔드포인트가 검증 시점에 유효한 인증서를 제공합니다.', '인증서 유효성만으로 애플리케이션이나 서비스 전체의 정상 여부를 판단할 수 없습니다.', '의도한 인증서 체인을 갱신하고 배포한 뒤 다시 검증하세요.'],
  ['tls_certificate_expiring', '관측한 TLS 인증서가 정해진 갱신 기간 안에 만료됩니다.', '엔드포인트가 현재 유효하고 갱신까지 충분한 여유가 있는 인증서를 제공합니다.', '갱신 기간 관측만으로 갱신이나 배포의 성공 여부를 확인할 수 없습니다.', '인증서 갱신 일정과 배포된 인증서 체인을 확인하세요.'],
  ['tls_certificate_not_yet_valid', '관측한 TLS 인증서는 검증 시점에 아직 유효 기간이 시작되지 않았습니다.', '엔드포인트가 검증 시점에 유효한 인증서를 제공합니다.', '이 관측만으로 배포 오류와 시스템 시계 오류를 구분할 수 없습니다.', '인증서 유효 기간 시작 시점, 배포 상태, 시스템 시계를 확인하세요.'],
  ['tls_downgrade', 'HTTPS 관측 과정에서 검증된 TLS가 유지되지 않았습니다.', '모든 리다이렉트와 최종 응답이 검증된 TLS를 유지합니다.', '정해진 범위의 리다이렉트 및 응답 경로에 한정된 관측입니다.', '리다이렉트와 최종 엔드포인트에서 검증된 TLS가 유지되는지 확인하세요.'],
  ['tls_handshake_failed', '전송 계층 연결은 수립되었지만 TLS 핸드셰이크가 완료되지 않았습니다.', '의도한 엔드포인트와 TLS 핸드셰이크가 완료됩니다.', 'TLS 연결 수립에 실패하여 애플리케이션 동작은 검사하지 않았습니다.', '인증서 체인, 서버 이름, 프로토콜 버전, 암호군 호환성을 확인하세요.'],
  ['tls_hostname_mismatch', 'TLS 인증서를 요청한 서버 이름으로 검증하지 못했습니다.', '요청한 서버 이름으로 인증서 검증이 성공합니다.', '이 신원 검증 실패만으로 엔드포인트의 다른 동작을 판단할 수 없습니다.', '인증서의 이름이나 엔드포인트 라우팅을 수정한 뒤 다시 검증하세요.'],
  ['tls_untrusted', 'TLS 인증서 체인을 승인된 신뢰 기준점까지 검증하지 못했습니다.', '엔드포인트의 인증서 체인이 승인된 신뢰 기준점까지 검증됩니다.', '이 신뢰 체인 결과만으로 애플리케이션 전체의 동작을 판단할 수 없습니다.', '의도한 인증서 체인 전체를 배포하고 신뢰 기준점을 확인하세요.'],
  ['traceroute_execution_failed', '하나 이상의 경로 추적 명령 시도에서 완료된 경로 관측을 얻지 못했습니다.', '정해진 범위의 각 명령 시도가 완료되어 해석 가능한 경로 근거를 제공합니다.', '실패한 명령 시도는 경로나 목적지의 정상 여부에 관한 근거를 제공하지 않습니다.', '경로 추적 도구의 가용성과 권한을 확인한 뒤 제한된 경로 추적을 다시 실행하세요.'],
  ['traceroute_partial_reachability', '완료된 경로 추적 시도들 사이에서 목적지 도달 여부가 달랐습니다.', '완료된 시도에서 일관된 도달 여부 또는 재현 가능한 차이가 나타납니다.', '경로 추적의 도달 여부는 경로 근거이며, 애플리케이션의 종단 간 정상 여부를 뜻하지 않습니다.', '도달한 경로와 도달하지 못한 경로에서 처음으로 일관된 차이가 나타나는 지점을 비교하세요.'],
  ['traceroute_path_degraded', '완료된 경로에 분석기가 품질 저하로 분류한 구간이 포함되어 있습니다.', '완료된 경로를 반복 관측하여 같은 구간의 품질 저하가 지속되는지 확인합니다.', '경로 구간의 품질 저하만으로 근본 원인이나 애플리케이션 영향을 알 수 없습니다.', '같은 관측 위치와 사용이 승인된 다른 관측 위치에서 다시 검사하세요.'],
  ['traceroute_path_unstable', '목적지에 도달한 완료된 경로 추적 시도에서 서로 다른 경로 순서가 관측되었습니다.', '경로가 안정되거나 같은 경로 차이가 재현됩니다.', '경로 변화만으로 패킷 손실이나 애플리케이션 장애를 판단할 수 없습니다.', '목적지에 도달한 경로들을 반복 비교하여 처음으로 달라지는 홉을 확인하세요.'],
  ['traceroute_unavailable', '경로 추적 기능을 사용할 수 없어 경로를 관측하지 못했습니다.', '진단 시작 전에 정상 동작하는 경로 추적 기능을 사용할 수 있습니다.', '경로 추적 관측 없이는 경로나 목적지의 정상 여부를 판단할 수 없습니다.', '지원되는 경로 추적 기능을 복구한 뒤 제한된 검사를 다시 실행하세요.'],
  ['traceroute_unreachable', '완료된 경로 추적 시도 중 목적지에 도달한 관측이 없습니다.', '하나 이상의 완료된 경로 추적이 목적지에 도달하거나 마지막으로 응답하는 홉을 일관되게 확인합니다.', '경로 추적의 미도달만으로 모든 애플리케이션 프로토콜이 도달 불가라고 판단할 수 없습니다.', '같은 관측 위치에서 다시 검사하고 마지막으로 응답하는 홉을 비교하세요.']
].map(([code, cause, expectation, limitation, action]) => [code, Object.freeze({ cause, expectation, limitation, action })])));

export const LEXICON = Object.freeze({ ko: KO, en: EN });
export const FINDING_LABELS = Object.freeze({ ko: FINDINGS_KO, en: FINDINGS_EN });

export function label(code, lang = 'ko') {
  const table = LEXICON[lang] || EN;
  return table[code] ?? EN[code] ?? code;
}

export function findingLabel(code, lang = 'ko') {
  const table = FINDING_LABELS[lang] || FINDINGS_EN;
  return table[code] ?? FINDINGS_EN[code] ?? code;
}
