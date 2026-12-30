import { AGGREGATE_LIMITS, sampleSummary } from './state.js';
import { DOCUMENT as MAX_DOCUMENT_ELEMENTS } from './topology-model.js';
import { label as lexLabel, findingLabel, REPORT_KO, FINDING_TEXT_KO } from './lexicon.js';
import { langFor, makeNode } from './ui-helpers.js';

export const PRESENTATION_SEMANTIC_KEYS = Object.freeze([
  'cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action'
]);
export const SERVER_GREETING_SCOPE = 'Expected server-first greeting observed; command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested.';
const FINDING_ACCORDIONS = new WeakMap();

function findingPresentation(code, cause, expectation, limitation, action, signals = ['error_code']) {
  const key = `finding.${code}`;
  return Object.freeze({ key, cause, expectation, limitation, action, signals: Object.freeze(signals), actionRelationship: `action.${code}` });
}

export const FINDING_PRESENTATION_REGISTRY = Object.freeze(Object.fromEntries([
  findingPresentation('checker_capacity_unavailable', 'Checker execution capacity was unavailable, so no service observation was established.', 'A bounded checker execution is admitted and completes.', 'This finding establishes an execution-capacity condition, not endpoint health.', 'Retry after bounded checker capacity becomes available.'),
  findingPresentation('checker_panic', 'The checker stopped unexpectedly before service behavior was established.', 'The bounded checker completes and produces an observation.', 'This finding establishes a checker runtime failure, not endpoint health.', 'Repeat the bounded check and escalate recurring runtime failures.'),
  findingPresentation('dns_resolution_failed', 'Name resolution did not produce a successful observation.', 'The configured name resolves to at least one intended address.', 'This finding covers DNS resolution only; downstream connectivity was not established.', 'Compare the configured resolver with an approved known-good resolver.'),
  findingPresentation('endpoint_connect_failed', 'The endpoint connection did not complete.', 'The intended endpoint accepts a connection from this observation point.', 'This finding covers connection establishment only; application behavior was not tested.', 'Verify the listener and access policy, then repeat from the same observation point.'),
  findingPresentation('execution_cancelled', 'The check ended after cancellation.', 'The check remains active until a bounded observation completes.', 'Cancellation does not establish service health or failure.', 'Repeat the check when it can remain active through completion.', ['error_code', 'traceroute.attempts_cancelled']),
  findingPresentation('execution_timeout', 'The check did not complete before its bounded deadline.', 'The check completes before the configured deadline.', 'A timeout does not identify whether the endpoint, path, or checker caused the delay.', 'Repeat once with the same bounded timeout and verify endpoint availability independently.', ['error_code', 'traceroute.attempts_timed_out']),
  findingPresentation('http_slow_server_response', 'The response phase was clearly larger than every phase that preceded it, so the measured delay sits past the connection.', 'The response phase stays comparable with the phases that preceded it.', 'Only the phases this observation point measured were compared; the server-side handler and upstream timings were not observed.', 'Compare the same request against the server-side handler and upstream timings.', ['stage_timing']),
  findingPresentation('http_unexpected_status', 'The observed HTTP status did not match the configured status expectation.', 'The endpoint returns the configured HTTP status.', 'Only the bounded HTTP status observation was compared; end-to-end application health was not established.', 'Verify the route, health endpoint, and configured status expectation.', ['http.status_code', 'error_code']),
  findingPresentation('intermittent_connectivity', 'The same target produced different outcomes across its repeated samples.', 'Repeated samples of the same target stay in one outcome class.', 'The sample window is bounded; a failure share does not identify which element caused it.', 'Repeat the check over a longer window and compare the failure share.', ['sample_stats']),
  findingPresentation('invalid_target', 'The target was rejected before a network observation was possible.', 'The target uses accepted syntax, scheme, hostname, and port fields.', 'No network or service-health conclusion can be drawn from rejected input.', 'Correct the target fields and run the bounded check again.'),
  findingPresentation('local_resolver_divergence', 'The local resolver record set did not match the reference record set for the same name.', 'The local resolver and the reference resolver return the same record set.', 'Only completed record sets were compared; the resolver path actually used by the client was not established.', 'Confirm which resolver the client path uses, then recompare the same record type.', ['resolver_comparison']),
  findingPresentation('service_greeting_unverified', 'The expected server-first greeting was not verified after transport connection.', 'The intended service returns its expected bounded server-first greeting without client input.', 'Command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested.', 'Verify the intended listener and server-first greeting, then repeat the check.'),
  findingPresentation('target_policy_blocked', 'Deployment policy blocked the target before a connection was attempted.', 'The target is permitted by the selected deployment policy.', 'No endpoint-health conclusion can be drawn because policy prevented network observation.', 'Use an approved target or an explicitly authorized trusted-local deployment.'),
  findingPresentation('tls_certificate_expired', 'The observed TLS certificate was expired at verification time.', 'The endpoint presents a certificate valid at verification time.', 'Certificate validity does not by itself establish full application or service health.', 'Renew and deploy the intended certificate chain, then repeat verification.', ['error_code', 'tls.certificate_expires_at']),
  findingPresentation('tls_certificate_expiring', 'The observed TLS certificate expires within the bounded renewal window.', 'The endpoint presents a currently valid certificate with adequate renewal margin.', 'The renewal-window observation does not verify that renewal or deployment will succeed.', 'Confirm the certificate renewal schedule and deployed chain.', ['tls.certificate_expires_at']),
  findingPresentation('tls_certificate_not_yet_valid', 'The observed TLS certificate was not yet valid at verification time.', 'The endpoint presents a certificate valid at verification time.', 'The observation does not distinguish deployment error from clock error.', 'Verify certificate activation, deployment, and system clocks.'),
  findingPresentation('tls_downgrade', 'Verified TLS was not preserved for the HTTPS observation.', 'Every redirect and final response preserves verified TLS.', 'The observation is limited to the bounded redirect and response path.', 'Inspect redirects and the final endpoint for verified TLS.'),
  findingPresentation('tls_handshake_failed', 'The transport connected but the TLS handshake did not complete.', 'The TLS handshake completes with the intended endpoint.', 'Application behavior was not tested because TLS establishment failed.', 'Verify certificate chain, server name, protocol versions, and cipher compatibility.'),
  findingPresentation('tls_hostname_mismatch', 'The TLS certificate did not verify for the requested server name.', 'Certificate verification succeeds for the requested server name.', 'This identity failure does not establish other endpoint behavior.', 'Correct certificate identity or endpoint routing, then repeat verification.'),
  findingPresentation('tls_untrusted', 'The TLS certificate chain did not verify to an approved trust anchor.', 'The endpoint chain verifies to an approved trust anchor.', 'This trust-chain result does not establish full application behavior.', 'Deploy the intended complete chain and verify its trust anchor.'),
  findingPresentation('traceroute_execution_failed', 'One or more traceroute command attempts did not produce a completed route observation.', 'Every bounded command attempt completes with parseable route evidence.', 'Failed command attempts provide no route or destination-health evidence.', 'Verify traceroute availability and permissions, then repeat the bounded trace.', ['traceroute.attempts_execution_failed', 'traceroute.execution_failures']),
  findingPresentation('traceroute_partial_reachability', 'Destination reachability varied across completed traceroute attempts.', 'Completed attempts show consistent reachability or a reproducible divergence.', 'Traceroute reachability is path evidence, not end-to-end application health.', 'Compare reached and unreached routes for the first stable divergence.', ['traceroute.attempts_reached']),
  findingPresentation('traceroute_path_degraded', 'A completed route contained a producer-classified degraded segment.', 'Repeated completed routes establish whether the same segment remains degraded.', 'A degraded route segment does not by itself identify root cause or application impact.', 'Repeat from the same and another approved observation point.', ['traceroute.path_status']),
  findingPresentation('traceroute_path_unstable', 'Successful completed traceroute attempts contained more than one path sequence.', 'The path stabilizes or the same divergence is reproduced.', 'Path variation alone does not establish packet loss or application failure.', 'Compare the first divergent hop across repeated successful routes.', ['traceroute.path_signatures']),
  findingPresentation('traceroute_unavailable', 'Traceroute capability was unavailable, so no route observation was established.', 'A functional traceroute capability is available before diagnostics begin.', 'No route or destination-health conclusion can be drawn without a traceroute observation.', 'Restore the supported traceroute capability, then repeat the bounded check.'),
  findingPresentation('traceroute_unreachable', 'No completed traceroute attempt observed the destination as reached.', 'At least one completed trace reaches the destination or establishes a stable last responsive hop.', 'Traceroute non-reachability does not prove that every application protocol is unreachable.', 'Repeat from the same observation point and compare the last responsive hop.', ['traceroute.attempts_reached'])
].map(entry => [entry.key, entry])));

const SAFE_ERROR_CODES = new Set([
  'cancelled', 'checker_capacity_unavailable', 'checker_panic', 'connection_failed', 'invalid_address', 'invalid_url',
  'network_policy_blocked', 'service_greeting_unverified', 'timeout', 'tls_certificate_expired', 'traceroute_unavailable',
  'tls_certificate_not_yet_valid', 'tls_downgrade', 'tls_handshake_failed', 'tls_hostname_mismatch', 'tls_untrusted',
  'unexpected_status'
]);
function evidenceSignal(label, category, observedShape, expectedShape) {
  return Object.freeze({ label, category, observedShape, expectedShape });
}
export const EVIDENCE_SIGNAL_PRESENTATION_REGISTRY = Object.freeze({
  error_code: evidenceSignal('Result error code', 'result', 'closed_error_code', 'none'),
  'http.status_code': evidenceSignal('HTTP status comparison', 'http', 'http_status', 'http_status'),
  resolver_comparison: evidenceSignal('Local resolver record set', 'dns', 'record_set_summary', 'none'),
  sample_stats: evidenceSignal('Repeated sample outcomes', 'result', 'sample_stats_summary', 'none'),
  stage_timing: evidenceSignal('Dominant response phase', 'http', 'stage_timing_summary', 'none'),
  'tls.certificate_expires_at': evidenceSignal('Certificate expiry timestamp', 'tls', 'utc_timestamp', 'none'),
  'traceroute.attempts_cancelled': evidenceSignal('Cancelled traceroute attempts', 'traceroute', 'count', 'count'),
  'traceroute.attempts_execution_failed': evidenceSignal('Failed traceroute command attempts', 'traceroute', 'count', 'count'),
  'traceroute.attempts_reached': evidenceSignal('Completed traceroute reachability', 'traceroute', 'completed_fraction', 'completed_fraction'),
  'traceroute.attempts_timed_out': evidenceSignal('Timed-out traceroute attempts', 'traceroute', 'count', 'count'),
  'traceroute.execution_failures': evidenceSignal('Traceroute execution failures', 'traceroute', 'execution_failure_counts', 'count'),
  'traceroute.path_signatures': evidenceSignal('Successful completed path signatures', 'traceroute', 'path_count', 'none'),
  'traceroute.path_status': evidenceSignal('Degraded completed path evidence', 'traceroute', 'path_count', 'none')
});
function coverageSignal(label, category, plural = false) {
  return Object.freeze({ label, category, plural });
}
export const COVERAGE_SIGNAL_PRESENTATION_REGISTRY = Object.freeze({
  certificate_expires_at: coverageSignal('Certificate expiry timestamp', 'tls'),
  details: coverageSignal('Checker details', 'result', true),
  dns_answers: coverageSignal('DNS answer facts', 'dns', true),
  endpoint: coverageSignal('Connected endpoint facts', 'connectivity', true),
  error_code: coverageSignal('Result error code', 'result'),
  geoip: coverageSignal('GeoIP result facts', 'geoip', true),
  geoip_enrichment: coverageSignal('GeoIP enrichment facts', 'geoip', true),
  http_status: coverageSignal('HTTP status facts', 'http', true),
  kind: coverageSignal('Result kind', 'result'),
  resolver_comparison: coverageSignal('Resolver comparison facts', 'dns', true),
  response_body: coverageSignal('Response body facts', 'http', true),
  result: coverageSignal('Result observation', 'result'),
  sample_stats: coverageSignal('Sampling aggregate facts', 'result', true),
  service_verification_details: coverageSignal('Service verification details', 'service', true),
  service_verification_scope: coverageSignal('Service verification scope', 'service'),
  stage_timing: coverageSignal('Stage timing facts', 'http', true),
  status: coverageSignal('Result status', 'result'),
  tls: coverageSignal('TLS handshake facts', 'tls', true),
  tls_certificate: coverageSignal('TLS certificate facts', 'tls', true),
  tls_failure_details: coverageSignal('TLS failure details', 'tls', true),
  trace_attempts: coverageSignal('Traceroute attempt counters', 'traceroute', true),
  trace_error: coverageSignal('Traceroute error facts', 'traceroute', true),
  trace_paths: coverageSignal('Completed traceroute path facts', 'traceroute', true),
  trace_topology: coverageSignal('Traceroute topology facts', 'traceroute', true)
});
export const COVERAGE_CODE_PRESENTATION_REGISTRY = Object.freeze({
  configuration_disabled: 'A configured lookup was disabled, so its evidence was never attempted.',
  missing_details: 'Required checker details were not observed.',
  malformed_details: 'Observed checker details did not satisfy the closed local contract.',
  unsupported_details: 'Observed details are outside the supported analysis scope.'
});
const DIRECTNESS_LABELS = Object.freeze({ direct: 'Direct result evidence.', corroborated: 'Corroborated evidence from multiple bounded facts.', limited: 'Limited evidence; independent verification is required.' });
const SERVICE_GREETING_KINDS = new Set(['imap', 'imaps', 'pop3', 'pop3s', 'smtp', 'smtps', 'ssh', 'submission']);
const PRESENTATION_FAILURE = Object.freeze({
  kind: 'invalid-response', code: 'unsupported_presentation_contract',
  message: 'This report cannot be presented safely because its presentation contract is unsupported.', retryable: false
});
function presentationFailure() { return { ...PRESENTATION_FAILURE }; }
// Capacity is not evidence that a schema-valid report has unsupported semantics.
// Only this local error permits the app to retain a validated owner's exports.
export class PresentationCapacityError extends Error {
  constructor() {
    super('The current document has insufficient room for a complete bounded report page.');
    this.name = 'PresentationCapacityError';
    this.code = 'presentation_capacity_exceeded';
  }
}

function boundedEvidenceValue(value, shape, perspective, lang = 'en') {
  const text = String(value ?? '');
  const ko = lang === 'ko';
  const prefix = ko ? (perspective === 'expected' ? '기대' : '관측') : (perspective === 'expected' ? 'Expected' : 'Observed');
  if (shape === 'none') return '';
  if (shape === 'closed_error_code') return SAFE_ERROR_CODES.has(text) ? (ko ? `${prefix} 코드: ${REPORT_KO.errors[text]}.` : `${prefix} code: ${text}.`) : '';
  if (shape === 'http_status') return /^(?:[1-5][0-9]{2})$/.test(text) ? (ko ? `${prefix} HTTP 상태: ${text}.` : `${prefix} HTTP status: ${text}.`) : '';
  if (shape === 'count') return /^(?:0|[1-9]|10)$/.test(text) ? (ko ? `${prefix} 횟수: ${text}.` : `${prefix} count: ${text}.`) : '';
  if (shape === 'completed_fraction') {
    const match = /^(\d{1,2})\/(\d{1,2}) completed attempts reached$/.exec(text);
    return match && +match[1] <= +match[2] && +match[2] <= 10 ? (ko ? `${prefix} 완료 시도 도달: ${match[2]}회 중 ${match[1]}회.` : `${prefix} completed reachability: ${match[1]} of ${match[2]} attempts.`) : '';
  }
  if (shape === 'execution_failure_counts') {
    const match = /^(\d{1,2}) execution failures: (\d{1,2}) timed out, (\d{1,2}) cancelled, (\d{1,2}) command errors$/.exec(text);
    const values = match?.slice(1).map(Number);
    return values && values.every(number => number <= 10) && values[0] === values[1] + values[2] + values[3]
      ? (ko ? `${prefix} 실행 실패: 총 ${values[0]}회, 시간 초과 ${values[1]}회, 취소 ${values[2]}회, 명령 오류 ${values[3]}회.` : `${prefix} execution failures: total ${values[0]}, timed out ${values[1]}, cancelled ${values[2]}, command errors ${values[3]}.`) : '';
  }
  if (shape === 'path_count') {
    const degraded = /^degraded segment observed among (\d{1,2}) completed attempts?$/.exec(text);
    const signatures = /^multiple successful completed path signatures among (\d{1,2}) reached completed attempts$/.exec(text);
    const count = Number((degraded || signatures)?.[1]);
    return Number.isInteger(count) && count >= 0 && count <= 10 ? (ko ? `${prefix} 완료 경로 근거 수: ${count}.` : `${prefix} completed path evidence count: ${count}.`) : '';
  }
  // Accepted aggregate forms are the exact strings the producer can emit, so a
  // summary that is only shaped like one is not presented.
  if (shape === 'stage_timing_summary') {
    const match = /^dominant observed phase (dns|connect|tls|ttfb) (\d{1,6}) ms of (\d{1,6}) ms total$/.exec(text);
    const values = match?.slice(2).map(Number) ?? null;
    return values && values[0] <= values[1] && values[1] <= AGGREGATE_LIMITS.stageTimingMS
      ? (ko ? `${prefix} 지배적 단계 ${match[1]}: 전체 ${values[1]} ms 중 ${values[0]} ms.` : `${prefix} dominant phase ${match[1]}: ${values[0]} ms of ${values[1]} ms.`) : '';
  }
  if (shape === 'sample_stats_summary') {
    const match = /^(\d{1,2}) samples: (\d{1,2}) succeeded, (\d{1,2}) failed, (\d{1,2}) percent success rate$/.exec(text);
    const values = match ? match.slice(1).map(Number) : null;
    return values && values[0] >= 1 && values[0] <= AGGREGATE_LIMITS.samples && values[1] + values[2] === values[0] && values[3] <= 100
      ? (ko ? `${prefix} 표본: 총 ${values[0]}개, 성공 ${values[1]}개, 실패 ${values[2]}개, 성공률 ${values[3]}%.` : `${prefix} samples: ${values[0]}, ${values[1]} succeeded, ${values[2]} failed, ${values[3]} percent success rate.`) : '';
  }
  if (shape === 'record_set_summary') {
    const match = /^record sets differ: (\d{1,3}) system-only, (\d{1,3}) reference-only$/.exec(text);
    const values = match ? match.slice(1).map(Number) : null;
    return values && values[0] <= AGGREGATE_LIMITS.comparisonValues && values[1] <= AGGREGATE_LIMITS.comparisonValues && values[0] + values[1] > 0
      ? (ko ? `${prefix} 레코드 집합 차이: 시스템에만 ${values[0]}개, 기준에만 ${values[1]}개.` : `${prefix} record sets differ: ${values[0]} system-only, ${values[1]} reference-only.`) : '';
  }
  if (shape === 'utc_timestamp') {
    const parsed = new Date(text);
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(text) && !Number.isNaN(parsed.valueOf()) && parsed.toISOString() === text.replace('Z', '.000Z')
      ? (ko ? `${prefix} UTC 시각: ${text}.` : `${prefix} UTC timestamp: ${text}.`) : '';
  }
  return '';
}

function safeEvidenceFacts(finding, evidenceByID, presentation, lang = 'en') {
  const facts = [];
  for (const id of finding.evidence_ids) {
    const item = evidenceByID.get(id); const signal = item && EVIDENCE_SIGNAL_PRESENTATION_REGISTRY[item.signal];
    if (!signal || !presentation.signals.includes(item.signal)) throw presentationFailure();
    const observed = boundedEvidenceValue(item.observed, signal.observedShape, 'observed', lang);
    const expected = boundedEvidenceValue(item.expected, signal.expectedShape, 'expected', lang);
    const label = lang === 'ko' ? lexLabel(`evidence.signal.${item.signal}`, lang) : signal.label;
    if (observed) facts.push(`${label}. ${observed}${expected ? ` ${expected}` : ''}`);
    if (Number.isInteger(item.attempt) && item.attempt >= 1 && item.attempt <= 10) facts.push(lang === 'ko' ? `제한된 시도: ${item.attempt}.` : `Bounded attempt: ${item.attempt}.`);
  }
  return facts.slice(0, 64);
}

function coveragePath(value) {
  const match = /^results\[(\d|1\d)\](?:\.(details)(?:\.([a-z_]+))?|\.([a-z_]+))?$/.exec(String(value));
  if (!match) throw presentationFailure();
  let signal = match[3] || match[4] || (match[2] ? 'details' : 'result');
  if (signal === 'verification_scope') signal = 'service_verification_scope';
  const presentation = COVERAGE_SIGNAL_PRESENTATION_REGISTRY[signal];
  if (!presentation) throw presentationFailure();
  return { index: Number(match[1]), signal, presentation };
}
function coveragePathFact(value, availability, lang) {
  const { index, signal, presentation } = coveragePath(value);
  if (lang === 'ko') return `검사 ${index + 1} · ${REPORT_KO.signals[signal]}: ${availability ? '확인' : '미확인'}.`;
  return `${presentation.label} ${presentation.plural ? 'were' : 'was'} ${availability ? 'available' : 'not available'} for result ${index + 1}.`;
}
function hasGreetingScope(result) {
  return Boolean(result && SERVICE_GREETING_KINDS.has(result.kind) && result.status === 'healthy' && result.details?.verification_scope === 'server_greeting');
}
function coverageIssueFact(issue, results, lang) {
  const presentation = COVERAGE_SIGNAL_PRESENTATION_REGISTRY[issue.signal];
  if (!presentation) throw presentationFailure();
  if (issue.signal === 'service_verification_scope' && issue.code === 'unsupported_details' && hasGreetingScope(results[issue.result_index]) && results[issue.result_index].kind === issue.kind) return lang === 'ko' ? REPORT_KO.greeting : SERVER_GREETING_SCOPE;
  const fact = COVERAGE_CODE_PRESENTATION_REGISTRY[issue.code];
  if (!fact) throw presentationFailure();
  if (lang === 'ko') return `${REPORT_KO.signals[issue.signal]}: ${REPORT_KO.issues[issue.code]}`;
  return `${presentation.label} (${presentation.category}). ${fact}`;
}
function coverageFacts(coverage, results = [], lang = 'en') {
  const facts = [];
  for (const value of coverage.available) facts.push(coveragePathFact(value, true, lang));
  for (const value of coverage.missing) facts.push(coveragePathFact(value, false, lang));
  for (const issue of [...coverage.provider_failures, ...coverage.limitations]) facts.push(coverageIssueFact(issue, results, lang));
  for (const enrichment of coverage.enrichment || []) {
    if (!COVERAGE_SIGNAL_PRESENTATION_REGISTRY.geoip_enrichment) throw presentationFailure();
    if (lang === 'ko') {
      facts.push(`GeoIP 출처: ${REPORT_KO.sources[enrichment.source]}.`, `GeoIP 캐시 사용: ${enrichment.cache_hits}회.`,
        `GeoIP 공급자 조회: ${enrichment.upstream_fetches}회.`, `GeoIP 조회·적재 후 최대 경과 시간: ${enrichment.max_age_ms} ms (24시간 상한). 데이터 갱신일이 아닙니다.`);
      for (const failure of enrichment.failures) facts.push(`GeoIP ${REPORT_KO.failures[failure.kind]}: ${failure.count}회 · ${failure.retryable ? '재시도 가능' : '재시도 불가'}.`);
      continue;
    }
    facts.push(`GeoIP enrichment source category: ${enrichment.source}.`, `GeoIP cache hits: ${enrichment.cache_hits}.`, `GeoIP upstream fetches: ${enrichment.upstream_fetches}.`, `GeoIP maximum age milliseconds: ${enrichment.max_age_ms}. Time since lookup or load, capped at 24 hours; not the dataset update date.`);
    for (const failure of enrichment.failures) facts.push(`GeoIP ${failure.kind} failures: ${failure.count}; retry category: ${failure.retryable ? 'retryable' : 'not retryable'}.`);
  }
  return facts.slice(0, 512);
}
export function validatePresentationContract(report) {
  const analysis = report.analysis;
  if (!analysis) return;
  for (const finding of analysis.findings) {
    const presentation = FINDING_PRESENTATION_REGISTRY[`finding.${finding.code}`];
    if (!presentation) throw presentationFailure();
    for (const id of finding.evidence_ids) {
      const item = analysis.evidence.find(evidence => evidence.id === id);
      if (!item || !EVIDENCE_SIGNAL_PRESENTATION_REGISTRY[item.signal] || !presentation.signals.includes(item.signal)) throw presentationFailure();
    }
  }
  for (const item of analysis.evidence) if (!EVIDENCE_SIGNAL_PRESENTATION_REGISTRY[item.signal]) throw presentationFailure();
  for (const value of [...analysis.coverage.available, ...analysis.coverage.missing]) coveragePath(value);
  for (const issue of [...analysis.coverage.provider_failures, ...analysis.coverage.limitations]) {
    if (!COVERAGE_SIGNAL_PRESENTATION_REGISTRY[issue.signal] || !COVERAGE_CODE_PRESENTATION_REGISTRY[issue.code]) throw presentationFailure();
  }
}

function semanticBlock(doc, key, text, tag = 'div') {
  const block = makeNode(doc, tag); block.dataset.semanticKey = key;
  block.append(makeNode(doc, 'h4', lexLabel(key, langFor(doc))));
  // A null text means the block carries its own content (e.g. the visible
  // action checklist); rendering the sentence twice would duplicate it.
  if (text !== null) block.append(makeNode(doc, 'p', text));
  return block;
}

function analysisSection(doc, name, title) {
  const element = makeNode(doc, 'section');
  element.dataset.analysisSection = name;
  if (title) element.append(makeNode(doc, 'h3', title));
  return element;
}
const OVERALL_STATUS_TEXT = Object.freeze({
  healthy: 'All configured checks completed within their observed scope; no broader service-health claim is made.',
  degraded: 'At least one bounded observation was degraded; no broader health conclusion was made.',
  unreachable: 'The “unreachable” status alone does not establish a network outage or a service-wide failure.'
});
const OVERALL_VERDICT_TEXT = Object.freeze({
  healthy: 'No finding requiring attention was derived from the observed checks; this does not establish broader service health.',
  attention: 'One or more bounded observations require attention.',
  inconclusive: 'The bounded observations were insufficient for a conclusion.'
});
const OBSERVATION_POINT = 'API server execution environment, not this browser or phone.';

const INTERPRETATION_GUIDE = 'Meaning: observed = measured facts; inferred = interpretation; unavailable = no observation established. Confidence describes evidence directness, not the likelihood of a cause. Result-status counts are independent of analysis findings; zero result-status issues does not mean zero warning findings.';
const UNAVAILABLE_ANALYSIS_GUIDANCE = Object.freeze([
  ['evidence', 'supporting_evidence'],
  ['actions', 'next_action'],
  ['coverage', 'coverage_limitation']
]);
function findingPanel(doc, index, detail) {
  const { presentation, facts, directness } = detail;
  const lang = langFor(doc);
  const panel = makeNode(doc, 'div', undefined, 'finding-panel'); panel.id = `finding-panel-${index}`;
  const evidenceRegion = semanticBlock(doc, 'supporting_evidence', facts.length ? null : lexLabel('evidence.empty', lang), 'section');
  evidenceRegion.dataset.analysisSection = 'evidence';
  const evidenceTitle = evidenceRegion.querySelector('h4'); evidenceTitle.id = `finding-evidence-title-${index}`;
  const scroll = makeNode(doc, 'div', undefined, 'evidence-scroll'); scroll.tabIndex = 0; scroll.setAttribute('aria-labelledby', evidenceTitle.id);
  const table = makeNode(doc, 'table'); table.append(makeNode(doc, 'caption', findingLabel(presentation.key.replace('finding.', ''), lang)));
  const head = makeNode(doc, 'thead'); const headRow = makeNode(doc, 'tr'); const th = makeNode(doc, 'th', lexLabel('evidence.safe_fact', lang)); th.scope = 'col'; headRow.append(th); head.append(headRow); table.append(head);
  const body = makeNode(doc, 'tbody');
  for (const fact of facts) { const row = makeNode(doc, 'tr'); row.append(makeNode(doc, 'td', fact)); body.append(row); }
  table.append(body); scroll.append(table); evidenceRegion.append(scroll); panel.append(evidenceRegion);
  panel.append(semanticBlock(doc, 'expectation', presentation.expectation));
  panel.append(semanticBlock(doc, 'evidence_directness', directness));
  panel.append(semanticBlock(doc, 'coverage_limitation', presentation.limitation));
  return panel;
}

function setFindingExpanded(toggle, expanded) {
  toggle.setAttribute('aria-expanded', String(expanded));
  toggle.textContent = lexLabel(expanded ? 'toggle.hide_panel' : 'toggle.show_panel', langFor(toggle.ownerDocument));
}

function closeFindingPanel(state) {
  if (!state?.panel) return;
  setFindingExpanded(state.openToggle, false);
  state.panel.remove();
  state.panel = null; state.openToggle = null;
}

function findingElementCost(node) { return 1 + node.querySelectorAll('*').length; }

function findingCard(doc, index, detail, checked = false) {
  const { presentation, severity } = detail;
  const article = makeNode(doc, 'article', undefined, `finding finding-${severity}`);
  article.dataset.severity = severity;
  article.dataset.presentationKey = presentation.key;
  const actionBlock = semanticBlock(doc, 'next_action', null);
  const list = makeNode(doc, 'ol'); const li = makeNode(doc, 'li'); const checkbox = makeNode(doc, 'input');
  checkbox.type = 'checkbox'; checkbox.id = `action-${index}`; checkbox.checked = checked;
  const actionLabel = makeNode(doc, 'label', presentation.action); actionLabel.htmlFor = checkbox.id;
  li.append(checkbox, actionLabel); list.append(li); actionBlock.append(list);
  article.append(semanticBlock(doc, 'cause', presentation.cause), actionBlock);
  const toggle = makeNode(doc, 'button', undefined, 'finding-toggle');
  toggle.type = 'button'; setFindingExpanded(toggle, false); toggle.dataset.findingIndex = String(index);
  toggle.setAttribute('aria-controls', `finding-panel-${index}`);
  article.append(toggle);
  return article;
}

function findingNavigation(doc, pageIndex, pages, total) {
  const lang = langFor(doc); const page = pages[pageIndex];
  const nav = makeNode(doc, 'nav', undefined, 'mapping-pagination');
  nav.setAttribute('aria-label', lexLabel('finding_pages.label', lang));
  const previous = makeNode(doc, 'button', lexLabel('finding_pages.previous', lang), 'secondary');
  const next = makeNode(doc, 'button', lexLabel('finding_pages.next', lang), 'secondary');
  for (const [button, action] of [[previous, 'previous'], [next, 'next']]) {
    button.type = 'button'; button.id = `finding-page-${action}`;
    button.dataset.findingPageAction = action; button.setAttribute('aria-controls', 'finding-list');
  }
  previous.disabled = pageIndex === 0; next.disabled = pageIndex === pages.length - 1;
  const message = lexLabel('finding_pages.status', lang)
    .replace('{start}', page.start + 1).replace('{end}', page.end).replace('{total}', total)
    .replace('{page}', pageIndex + 1).replace('{pages}', pages.length);
  const status = makeNode(doc, 'span', message); status.id = 'finding-page-status';
  status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); status.setAttribute('aria-atomic', 'true');
  nav.append(previous, status, next);
  return nav;
}

function planFindingPages(doc, state, fixedElements) {
  const count = state.details.length;
  if (!count) return;
  // Only bounded value models and measured integer costs survive planning.
  // A discarded measurement node is never an offscreen retained finding page.
  state.costs = state.details.map((detail, index) => ({
    card: findingElementCost(findingCard(doc, index, detail)),
    panel: findingElementCost(findingPanel(doc, index, detail))
  }));
  const all = [{ start: 0, end: count }];
  const allCards = state.costs.reduce((sum, cost) => sum + cost.card, 0);
  const largestPanel = Math.max(...state.costs.map(cost => cost.panel));
  if (count <= 3 && fixedElements + allCards + largestPanel <= MAX_DOCUMENT_ELEMENTS) {
    state.pages = all; return; // Preserve the existing all-card small-form view.
  }
  const navigationElements = findingElementCost(findingNavigation(doc, 0, all, count));
  const available = MAX_DOCUMENT_ELEMENTS - fixedElements - navigationElements;
  const pages = [];
  for (let start = 0; start < count;) {
    let end = start; let cards = 0; let panel = 0;
    // Lead with at most three candidates; keep every later item reachable in report order.
    const limit = start === 0 ? 3 : 8;
    while (end < count && end - start < limit) {
      const nextPanel = Math.max(panel, state.costs[end].panel);
      if (cards + state.costs[end].card + nextPanel > available) break;
      cards += state.costs[end].card; panel = nextPanel; end++;
    }
    // Do not publish a misleading partial catalog when even one finding with
    // its complete evidence cannot fit. The owning app exposes limited + export.
    if (end === start) throw new PresentationCapacityError();
    pages.push({ start, end }); start = end;
  }
  state.pages = pages;
}

function materializeFindingPage(doc, state, pageIndex) {
  const page = state.pages[pageIndex];
  const fragment = doc.createDocumentFragment();
  fragment.append(makeNode(doc, 'h3', lexLabel('section.findings', langFor(doc))));
  const toggles = new Map(); let panelReserve = 0;
  for (let index = page.start; index < page.end; index++) {
    const card = findingCard(doc, index, state.details[index], state.checked.has(index));
    toggles.set(index, card.querySelector('.finding-toggle'));
    fragment.append(card); panelReserve = Math.max(panelReserve, state.costs[index].panel);
  }
  let previous = null; let next = null;
  if (state.pages.length > 1) {
    const nav = findingNavigation(doc, pageIndex, state.pages, state.details.length);
    previous = nav.querySelector('[data-finding-page-action="previous"]');
    next = nav.querySelector('[data-finding-page-action="next"]');
    fragment.append(nav);
  }
  return { fragment, toggles, previous, next, panelReserve };
}

function ownsFindingState(root, state) {
  return Boolean(state && FINDING_ACCORDIONS.get(root) === state && root.isConnected && !root.hidden && state.isCurrent() &&
    (!state.findingsRoot || (state.findingsRoot.isConnected && root.contains(state.findingsRoot))));
}
function ownsFindingToggle(root, state, toggle) {
  return ownsFindingState(root, state) && toggle.isConnected && state.findingsRoot?.contains(toggle) &&
    state.toggles.get(Number(toggle.dataset.findingIndex)) === toggle;
}
function rememberFindingChecks(state) {
  for (const [index, toggle] of state.toggles) {
    const checkbox = toggle.closest('article')?.querySelector('input[type="checkbox"]');
    if (!checkbox) continue;
    if (checkbox.checked) state.checked.add(index);
    else state.checked.delete(index);
  }
}
function changeFindingPage(root, control) {
  const state = FINDING_ACCORDIONS.get(root);
  if (!ownsFindingState(root, state) || !control.isConnected || !state.findingsRoot?.contains(control) || control.disabled) return;
  const delta = control === state.previous ? -1 : control === state.next ? 1 : 0;
  if (!delta) return;
  const pageIndex = state.pageIndex + delta;
  if (pageIndex < 0 || pageIndex >= state.pages.length) return;
  rememberFindingChecks(state);
  const doc = root.ownerDocument; const candidate = materializeFindingPage(doc, state, pageIndex);
  const oldElements = state.findingsRoot.querySelectorAll('*').length;
  const candidateElements = candidate.fragment.querySelectorAll('*').length;
  if (doc.querySelectorAll('*').length - oldElements + candidateElements + candidate.panelReserve > MAX_DOCUMENT_ELEMENTS) throw new PresentationCapacityError();
  if (!ownsFindingState(root, state)) return;
  closeFindingPanel(state);
  state.findingsRoot.replaceChildren(candidate.fragment);
  state.toggles = candidate.toggles; state.previous = candidate.previous; state.next = candidate.next; state.pageIndex = pageIndex;
  // The activating page control was replaced. Restore focus into the new page,
  // not to a detached/disabled predecessor button; native Tab reaches navigation.
  if (ownsFindingState(root, state)) state.toggles.values().next().value?.focus();
}

function toggleFindingPanel(root, toggle) {
  const state = FINDING_ACCORDIONS.get(root);
  if (!ownsFindingToggle(root, state, toggle)) return;
  const index = Number(toggle.dataset.findingIndex);
  if (state.openToggle === toggle) { closeFindingPanel(state); return; }
  const panel = findingPanel(root.ownerDocument, index, state.details[index]);
  const oldElements = state.panel?.isConnected && state.findingsRoot.contains(state.panel) ? findingElementCost(state.panel) : 0;
  if (root.ownerDocument.querySelectorAll('*').length - oldElements + findingElementCost(panel) > MAX_DOCUMENT_ELEMENTS) throw new PresentationCapacityError();
  if (!ownsFindingToggle(root, state, toggle)) return;
  closeFindingPanel(state);
  toggle.closest('article').append(panel);
  setFindingExpanded(toggle, true);
  state.panel = panel; state.openToggle = toggle;
}

// A result represents the final outcome, not the whole sample window. Keep the
// submitted counts separate from both the editable form and the raw report.
function sampleRows(report, sampleCounts = []) {
  return report.results.map((result, index) => sampleSummary(result, index, sampleCounts[index])).filter(Boolean);
}

function sampleText({ number, kind, status, requested, stats, incomplete }, lang) {
  const ko = lang === 'ko';
  const check = `${lexLabel('check_prefix', lang)} ${number} · ${kind.toUpperCase()}`;
  const request = incomplete ? (ko ? `${requested}회 요청 · ` : `${requested} requested · `) : '';
  if (!stats) return [check, request + lexLabel('samples.missing', lang)];
  const rate = ko ? `성공률 ${stats.success_rate}%` : `${stats.success_rate}% success`;
  const counts = ko ? `${stats.count}회 중 성공 ${stats.successes}회 · 실패 ${stats.failures}회`
    : `${stats.count} observed · ${stats.successes} succeeded · ${stats.failures} failed`;
  const timing = stats.latency_distribution_available
    ? `p50 ${stats.p50_ms} ms · p95 ${stats.p95_ms} ms · ${ko ? '지터' : 'jitter'} ${stats.jitter_ms} ms`
    : lexLabel('samples.unavailable', lang);
  return [`${check} · ${rate}`, `${request}${counts} · ${lexLabel('samples.final', lang)}: ${lexLabel(`outcome.${status}`, lang)}`, timing];
}

function sampleWarning(rows, lang) {
  // A missing aggregate is not an observed failure. Count runs, not targets.
  let count = 0, failures = 0;
  for (const { stats } of rows) {
    if (!stats) continue;
    count += stats.count;
    failures += stats.failures;
  }
  const warnings = [];
  if (failures) warnings.push(lexLabel('samples.failed', lang).replace('{count}', count).replace('{failed}', failures));
  if (rows.some(row => row.incomplete)) warnings.push(lexLabel('samples.partial', lang));
  return warnings.join(' · ');
}

function sampleSection(doc, rows, lang) {
  const section = analysisSection(doc, 'samples', lexLabel('samples.title', lang));
  const list = makeNode(doc, 'ul');
  for (const row of rows) {
    const [title, ...details] = sampleText(row, lang);
    const item = makeNode(doc, 'li');
    const heading = makeNode(doc, 'strong', title, row.incomplete || row.stats?.failures ? 'degraded' : 'healthy');
    if (row.stats) {
      heading.classList.add('sample-rate');
      heading.style.setProperty('--success-rate', `${row.stats.success_rate}%`);
    }
    item.append(heading);
    for (const detail of details) item.append(makeNode(doc, 'span', detail));
    list.append(item);
  }
  section.append(list);
  if (rows.some(row => row.stats?.latency_distribution_available)) section.append(makeNode(doc, 'p', lexLabel('samples.latency', lang)));
  return section;
}

function localizedFinding(finding, lang) {
  const canonical = FINDING_PRESENTATION_REGISTRY[`finding.${finding.code}`];
  if (!canonical || (lang === 'ko' && !FINDING_TEXT_KO[finding.code])) throw presentationFailure();
  return lang === 'ko' ? { ...canonical, ...FINDING_TEXT_KO[finding.code] } : canonical;
}

export function compareReports(saved, current, lang) {
  const ko = lang === 'ko';
  const group = report => {
    const groups = new Map();
    report.results.forEach((item, i) => {
      const key = JSON.stringify([item.kind, item.address]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ item, number: i + 1 });
    });
    return groups;
  };
  const old = group(saved), now = group(current);
  const lines = [ko ? '파일 → 현재 · 검사 종류와 주소가 같은 항목의 최종 상태입니다. 조건이나 관측 위치가 다를 수 있습니다.'
    : 'File → current · final results matched by kind and address. Settings and measurement locations may differ.',
    `${new Date(saved.started_at).toISOString()} → ${new Date(current.started_at).toISOString()}`];
  for (const key of new Set([...now.keys(), ...old.keys()])) {
    const a = old.get(key) ?? [], b = now.get(key) ?? [];
    const ids = entries => entries.map(e => e.number).join(', ') || '—';
    const header = `${(b[0] ?? a[0]).item.kind.toUpperCase()} · ${lexLabel('check_prefix', lang)} ${ids(a)} → ${ids(b)}`;
    let delta;
    if (!a.length) delta = ko ? '이전 파일에 없음' : 'Not in saved report';
    else if (!b.length) delta = ko ? '현재 검사에 없음' : 'Not in current report';
    else if (a.length !== 1 || b.length !== 1) delta = ko ? '중복 대상 · 개별 비교 불가' : 'Duplicate target · ambiguous match';
    else {
      const before = a[0].item, after = b[0].item;
      delta = `${lexLabel(`outcome.${before.status}`, lang)} → ${lexLabel(`outcome.${after.status}`, lang)}`;
      if (before.status === 'healthy' && after.status === 'healthy') delta += ` · ${before.latency_ms} ms → ${after.latency_ms} ms`;
    }
    lines.push(`${header} · ${delta}`);
  }
  return lines.join('\n');
}

function additionalObservations(report, lang) {
  const ko = lang === 'ko';
  const lines = [];
  const labels = ko ? {
    answered: '응답', nxdomain: '이름 없음(NXDOMAIN)', servfail: '해석기 오류(SERVFAIL)', no_data: '답변에 해당 레코드 없음',
    timeout: '시간 초과', unavailable: '응답 확인 불가', not_configured: '기준 해석기 미설정', skipped: '기본 조회 실패로 생략'
  } : {
    answered: 'Answered', nxdomain: 'Name not found (NXDOMAIN)', servfail: 'Resolver failure (SERVFAIL)', no_data: 'No matching answer',
    timeout: 'Timeout', unavailable: 'Unverified response', not_configured: 'Reference not configured', skipped: 'Skipped after primary lookup failure'
  };
  for (const { result_index, ipv4, ipv6 } of report.family_comparisons ?? []) {
    const display = obs => obs.outcome === 'connected' ? `${obs.latency_ms} ms` : (ko
      ? { absent: '주소 없음', failed: '연결 실패', timeout: '시간 초과' }
      : { absent: 'No address', failed: 'Connection failed', timeout: 'Timeout' })[obs.outcome];
    const outcomes = [ipv4.outcome, ipv6.outcome];
    const split = outcomes.includes('connected') && outcomes.some(o => ['failed', 'timeout'].includes(o));
    const hint = split ? (ko ? ' · 한쪽만 연결됐습니다. 해당 주소 체계의 경로와 서비스 설정을 확인하세요.' : ' · Only one family connected. Check routing and service bindings.') : '';
    lines.push(`${lexLabel('check_prefix', lang)} ${result_index + 1} · IPv4: ${display(ipv4)} · IPv6: ${display(ipv6)}${hint}`);
  }
  if (report.family_comparisons) lines.push(ko ? '마지막 검사에서 각 주소 체계의 첫 주소에 순서대로 연결한 시간입니다. 주소가 없으면 연결을 시도하지 않습니다.' : 'Final check only. First address per family, tested sequentially. Missing addresses were not dialed.');
  for (const row of report.dns_records ?? []) {
    const count = row.count ? (ko ? ` ${row.count}건` : `: ${row.count}`) : '';
    const timing = row.latency_ms === undefined ? '' : ` · ${row.latency_ms} ms`;
    const divergence = row.record === 'A' && row.outcome === 'answered' && report.results[row.result_index].error_code === 'connection_failed';
    const hint = divergence ? (ko ? ' · 시스템 조회만 실패했습니다. 로컬 DNS 설정과 분할 DNS 사용 여부를 확인하세요.' : ' · Only the system lookup failed. Check local and split DNS settings.') : '';
    lines.push(`${lexLabel('check_prefix', lang)} ${row.result_index + 1} · ${ko ? '기준 DNS' : 'Reference DNS'} ${row.record} · ${labels[row.outcome]}${count}${timing}${hint}`);
  }
  if (report.dns_records) lines.push(ko ? '마지막 기준 조회만 표시합니다. 기본 주소 조회와 별개이며, 차이만으로 장애를 단정할 수 없습니다.' : 'Last reference query only. It is separate from the primary lookup; a difference alone is not an outage.');
  return lines;
}

function renderAnalysisWorkspace(doc, report, samples, root = doc.querySelector('#analysis-report')) {
  root.replaceChildren();
  root.hidden = false;
  const lang = langFor(doc);
  const accordion = { details: [], toggles: new Map(), pages: [], pageIndex: 0, panel: null, openToggle: null };
  const analysis = report.analysis;
  const verdict = analysisSection(doc, 'verdict', lexLabel('section.verdict', lang));
  const verdictText = analysis ? OVERALL_VERDICT_TEXT[analysis.verdict] : OVERALL_VERDICT_TEXT.inconclusive;
  const header = makeNode(doc, 'div', undefined, `analysis-verdict verdict-${analysis?.verdict || 'inconclusive'}`);
  header.append(makeNode(doc, 'strong', lexLabel(`verdict.${analysis?.verdict || 'inconclusive'}`, lang)), makeNode(doc, 'time', new Date(report.started_at).toISOString()), makeNode(doc, 'span', `${report.duration_ms} ms`));
  const guide = makeNode(doc, 'details');
  guide.append(makeNode(doc, 'summary', lexLabel('interpretation_guide', lang)));
  const guideBody = makeNode(doc, 'p', lang === 'ko'
    ? [lexLabel(`summary.status.${report.status}`, lang), lexLabel(`verdict.${analysis?.verdict || 'inconclusive'}`, lang), lexLabel('summary.observation_point', lang), REPORT_KO.guide].join(' ')
    : [OVERALL_STATUS_TEXT[report.status], verdictText, OBSERVATION_POINT, INTERPRETATION_GUIDE].join(' '));
  guide.append(guideBody);
  verdict.append(header, guide);
  root.append(verdict);
  const additional = additionalObservations(report, lang);
  if (additional.length) {
    const section = analysisSection(doc, 'additional', lexLabel('ui.extra', lang));
    for (const line of additional) section.append(makeNode(doc, 'p', line));
    root.append(section);
  }
  if (samples.length) root.append(sampleSection(doc, samples, lang));

  if (!analysis) {
    const unsupported = analysisSection(doc, 'findings', lexLabel('section.analysis_unavailable', lang));
    unsupported.append(makeNode(doc, 'p', lexLabel('unavailable.findings', lang)));
    root.append(unsupported);
    for (const [key, heading] of UNAVAILABLE_ANALYSIS_GUIDANCE) {
      const section = analysisSection(doc, key, lexLabel(heading, lang));
      section.append(makeNode(doc, 'p', lexLabel(`unavailable.${key}`, lang))); root.append(section);
    }
  } else {
    const findings = analysisSection(doc, 'findings', lexLabel('section.findings', lang));
    findings.id = 'finding-list'; accordion.findingsRoot = findings;
    const evidenceByID = new Map(analysis.evidence.map(item => [item.id, item]));
    if (!analysis.findings.length) findings.append(makeNode(doc, 'p', lexLabel('findings.empty', lang)));
    for (const finding of analysis.findings) {
      const presentation = localizedFinding(finding, lang);
      const severity = ['critical', 'warning', 'info'].includes(finding.severity) ? finding.severity : 'info';
      const facts = safeEvidenceFacts(finding, evidenceByID, presentation, lang);
      accordion.details.push(Object.freeze({ presentation, severity, facts: Object.freeze([...facts]), directness: lang === 'ko' ? lexLabel(`directness.${finding.confidence}`, lang) : DIRECTNESS_LABELS[finding.confidence] }));
    }
    root.append(findings);
    const coverage = analysisSection(doc, 'coverage', lexLabel('section.coverage', lang));
    const details = makeNode(doc, 'details'); details.append(makeNode(doc, 'summary', lexLabel('coverage_detail', lang)));
    const list = makeNode(doc, 'ul');
    for (const fact of coverageFacts(analysis.coverage, report.results, lang)) list.append(makeNode(doc, 'li', fact));
    details.append(list); coverage.append(details); root.append(coverage);
  }
  const raw = analysisSection(doc, 'raw', lexLabel('raw.title', lang));
  raw.append(makeNode(doc, 'p', lexLabel('raw.warning', lang)));
  const details = makeNode(doc, 'details'); details.append(makeNode(doc, 'summary', lexLabel('raw.show', lang)));
  const pre = makeNode(doc, 'pre'); pre.tabIndex = 0; pre.setAttribute('aria-label', lexLabel('raw.json', lang)); pre.textContent = JSON.stringify(report.results, null, 2); details.append(pre); raw.append(details); root.append(raw);
  return accordion;
}
const PHASES = [
  ['dns_ms', 'DNS 조회', 'DNS lookup'], ['connect_ms', '연결', 'Connect'],
  ['tls_ms', 'TLS 연결', 'TLS handshake'], ['ttfb_ms', '첫 바이트 대기', 'First byte']
];
function phaseNote(lang) {
  return lang === 'ko'
    ? '마지막 응답에서 관측한 단계입니다. 막대는 같은 검사에서 가장 긴 단계와 비교합니다. 첫 바이트 대기는 서버 처리 시간 자체가 아닙니다. 미관측은 0 ms와 다릅니다.'
    : 'Last response only. Bars are relative to the longest observed phase of each check. Time to first byte is not server processing time. Not observed is different from 0 ms.';
}
function phaseRows(item, lang) {
  const timing = item.details?.stage_timing;
  if (!timing || !['http', 'https'].includes(item.kind)) return [];
  return PHASES.map(([key, ko, en]) => {
    const ms = Object.hasOwn(timing, key) ? timing[key] : undefined;
    if (ms !== undefined && (!Number.isSafeInteger(ms) || ms < 0 || ms > AGGREGATE_LIMITS.stageTimingMS)) throw presentationFailure();
    const value = ms === undefined ? (lang === 'ko' ? '미관측' : 'Not observed') : `${ms} ms`;
    return { key, ms, text: `${lang === 'ko' ? ko : en}: ${value}` };
  });
}

function renderSafeResults(doc, report, samples, targets = {}) {
  const summary = targets.summary || doc.querySelector('#summary'); summary.replaceChildren();
  const lang = langFor(doc);
  // Keep the full observation-scope qualifier in the selected display language.
  const warning = sampleWarning(samples, lang);
  summary.append(makeNode(doc, 'p', warning || lexLabel(`status.${report.status}`, lang), `status-line ${warning ? 'degraded' : report.status}`));
  const status = makeNode(doc, 'div', undefined, `status ${report.status}`);
  const scope = samples.length ? `${lexLabel('samples.scope', lang)} ` : '';
  status.append(makeNode(doc, 'span'), doc.createTextNode(scope + (lang === 'ko' ? lexLabel(`summary.status.${report.status}`, lang) : OVERALL_STATUS_TEXT[report.status])));
  summary.append(status);
  const coverage = report.analysis?.coverage;
  const coverageSummary = coverage
    ? (lang === 'ko' ? lexLabel('summary.coverage_facts', lang).replace('{count}', coverageFacts(coverage, report.results).length) : `${coverageFacts(coverage, report.results).length} bounded coverage facts`)
    : lexLabel('section.analysis_unavailable', lang);
  const metrics = makeNode(doc, 'dl');
  for (const [key, value] of [['metric.checks', report.summary.total], ['metric.passed', report.summary.passed], ['metric.failed', report.summary.failed], ['metric.duration', `${report.duration_ms} ms`], ['metric.observation_point', lang === 'ko' ? lexLabel('summary.observation_point', lang) : OBSERVATION_POINT], ['metric.coverage', coverageSummary]]) {
    const item = makeNode(doc, 'div');
    if (key === 'metric.failed' && value > 0) item.classList.add('has-issues');
    item.append(makeNode(doc, 'dt', lexLabel(key, lang)), makeNode(doc, 'dd', value));
    metrics.append(item);
  }
  summary.append(metrics);
  const results = targets.results || doc.querySelector('#results'); results.replaceChildren();
  let displayedTiming = false;
  report.results.forEach((item, index) => {
    const article = makeNode(doc, 'article', undefined, 'result');
    const content = makeNode(doc, 'div');
    const resultMeaning = hasGreetingScope(item) ? (lang === 'ko' ? REPORT_KO.greeting : SERVER_GREETING_SCOPE) : lexLabel(`result_status.${item.status}`, lang);
    content.append(makeNode(doc, 'h3', `${lexLabel('check_prefix', lang)} ${index + 1}`), makeNode(doc, 'p', resultMeaning));
    const outcome = makeNode(doc, 'strong', lexLabel(`outcome.${item.status}`, lang), item.status);
    article.append(makeNode(doc, 'span', item.kind.toUpperCase(), 'kind'), content, outcome, makeNode(doc, 'time', `${item.latency_ms} ms`));
    const phases = phaseRows(item, lang);
    if (phases.length) {
      if (!displayedTiming) results.append(makeNode(doc, 'p', phaseNote(lang), 'phase-note'));
      displayedTiming = true;
      const chart = makeNode(doc, 'div', undefined, 'phase-chart');
      const longest = Math.max(1, ...phases.map(row => row.ms ?? 0));
      for (const phase of phases) {
        const bar = makeNode(doc, 'span', phase.text);
        bar.dataset.phase = phase.key;
        if (phase.ms !== undefined) bar.style.setProperty('--phase-width', `${100 * phase.ms / longest}%`);
        else bar.className = 'unobserved';
        chart.append(bar);
      }
      article.append(chart);
    }
    results.append(article);
  });
  return renderAnalysisWorkspace(doc, report, samples, targets.analysis || doc.querySelector('#analysis-report'));
}
function humanReport(report, samples, lang = 'en') {
  const ko = lang === 'ko';
  const analysis = report.analysis;
  const verdict = analysis ? OVERALL_VERDICT_TEXT[analysis.verdict] : OVERALL_VERDICT_TEXT.inconclusive;
  const lines = ko ? ['# CheckNetwork 진단 보고서', '', `관측 위치: ${lexLabel('summary.observation_point', lang)}`, REPORT_KO.guide,
    `검사 상태: ${lexLabel(`summary.status.${report.status}`, lang)}`, `판정: ${lexLabel(`verdict.${analysis?.verdict || 'inconclusive'}`, lang)}`,
    `시작 (UTC): ${report.started_at}`, `소요 시간 (ms): ${report.duration_ms}`, `검사: ${report.summary.total}`,
    `최종 결과 문제 없음: ${report.summary.passed}`, `최종 결과 문제 보고: ${report.summary.failed}`, ''] : ['# CheckNetwork bounded report', '', `Observation point: ${OBSERVATION_POINT}`, INTERPRETATION_GUIDE, `Report status: ${OVERALL_STATUS_TEXT[report.status]}`, `Analysis verdict: ${verdict}`, `Started (UTC): ${report.started_at}`, `Duration (ms): ${report.duration_ms}`, `Checks: ${report.summary.total}`, `Result status: no issue reported: ${report.summary.passed}`, `Result status: issue reported: ${report.summary.failed}`, ''];
  if (samples.length) {
    lines.push(`## ${lexLabel('samples.title', lang)}`, lexLabel('samples.scope', lang));
    for (const row of samples) lines.push(`- ${sampleText(row, lang).join(' · ')}`);
    if (samples.some(row => row.stats?.latency_distribution_available)) lines.push('', lexLabel('samples.latency', lang));
    lines.push('');
  }
  const additional = additionalObservations(report, lang);
  if (additional.length) lines.push(`## ${lexLabel('ui.extra', lang)}`, ...additional.map(line => `- ${line}`), '');
  const timings = report.results.map((item, index) => ({ number: index + 1, phases: phaseRows(item, lang) })).filter(row => row.phases.length);
  if (timings.length) {
    lines.push(ko ? '## HTTP 단계별 시간' : '## HTTP phase timings', phaseNote(lang));
    for (const row of timings) lines.push(`- ${lexLabel('check_prefix', lang)} ${row.number} · ${row.phases.map(p => p.text).join(' · ')}`);
    lines.push('');
  }
  if (!analysis) return [...lines, ko ? lexLabel('unavailable.findings', lang) : 'Automated analysis: unavailable for this bounded report.',
    ...UNAVAILABLE_ANALYSIS_GUIDANCE.flatMap(([key, heading]) => [`## ${ko ? lexLabel(heading, lang) : heading}`, lexLabel(`unavailable.${key}`, lang), ''])].join('\n');
  const evidenceByID = new Map(analysis.evidence.map(item => [item.id, item]));
  lines.push(ko ? '## 관측 범위' : '## observed_check_scopes');
  for (const result of report.results) if (hasGreetingScope(result)) lines.push(`- ${ko ? REPORT_KO.greeting : SERVER_GREETING_SCOPE}`);
  lines.push('', ko ? '## 판정 항목' : '## findings');
  for (const finding of analysis.findings) {
    const presentation = localizedFinding(finding, lang);
    const facts = safeEvidenceFacts(finding, evidenceByID, presentation, lang);
    const values = {
      cause: presentation.cause,
      supporting_evidence: facts.length ? facts.join(' ') : ko ? lexLabel('evidence.empty', lang) : 'No allowlisted bounded evidence value was available for export.',
      expectation: presentation.expectation,
      evidence_directness: ko ? lexLabel(`directness.${finding.confidence}`, lang) : DIRECTNESS_LABELS[finding.confidence],
      coverage_limitation: presentation.limitation,
      next_action: presentation.action
    };
    for (const key of PRESENTATION_SEMANTIC_KEYS) lines.push(ko ? `### ${lexLabel(key, lang)} [${findingLabel(finding.code, lang)}]` : `### ${key} [${presentation.key}]`, values[key], '');
  }
  if (!analysis.findings.length) lines.push(ko ? lexLabel('findings.empty', lang) : 'No locally presentable finding requiring attention was derived from the observed checks.', '');
  lines.push(ko ? '## 관측 범위와 한계' : '## coverage_facts');
  const facts = coverageFacts(analysis.coverage, report.results, lang);
  if (!facts.length) lines.push(ko ? '- 표시할 수 있는 관측 범위 정보가 없습니다.' : '- No allowlisted bounded coverage fact was available.');
  else for (const fact of facts) lines.push(`- ${fact}`);
  return lines.join('\n');
}
export function presentReport(document, report, { isCurrent = () => true, focusResult = true, sampleCounts, checked = new Set(), exportLang = 'en' } = {}) {
  validatePresentationContract(report);
  const actual = {
    summary: document.querySelector('#summary'), results: document.querySelector('#results'),
    analysis: document.querySelector('#analysis-report')
  };
  const staged = {
    summary: document.createElement('div'), results: document.createElement('div'), analysis: document.createElement('div')
  };
  const samples = sampleRows(report, sampleCounts);
  const accordion = renderSafeResults(document, report, samples, staged);
  // Finish semantic/export validation for the COMPLETE report before capacity
  // can select a page or become a retained-owner limited presentation.
  const markdown = humanReport(report, samples, exportLang);
  accordion.isCurrent = isCurrent;
  accordion.checked = checked;
  const replacedElements = () => Object.values(actual).reduce((count, root) => count + root.querySelectorAll('*').length, 0);
  const candidateElements = () => Object.values(staged).reduce((count, root) => count + root.querySelectorAll('*').length, 0);
  const fixedElements = document.querySelectorAll('*').length - replacedElements() + candidateElements();
  planFindingPages(document, accordion, fixedElements);
  let panelReserve = 0;
  if (accordion.details.length) {
    const page = materializeFindingPage(document, accordion, 0);
    accordion.findingsRoot.replaceChildren(page.fragment);
    accordion.toggles = page.toggles; accordion.previous = page.previous; accordion.next = page.next;
    panelReserve = page.panelReserve;
  }
  if (document.querySelectorAll('*').length - replacedElements() + candidateElements() + panelReserve > MAX_DOCUMENT_ELEMENTS) throw new PresentationCapacityError();
  if (!isCurrent()) return markdown;
  // No owned root changes before the complete candidate is admitted. Empty ALL
  // replaced roots before mounting any successor, so old analysis cannot overlap
  // the new summary/results and create a transient document-budget peak.
  closeFindingPanel(FINDING_ACCORDIONS.get(actual.analysis));
  FINDING_ACCORDIONS.delete(actual.analysis);
  for (const root of Object.values(actual)) root.replaceChildren();
  for (const key of ['summary', 'results', 'analysis']) actual[key].replaceChildren(...staged[key].childNodes);
  actual.analysis.hidden = false;
  FINDING_ACCORDIONS.set(actual.analysis, accordion);
  document.querySelector('#report-section').hidden = false;
  if (focusResult && isCurrent()) document.querySelector('#analysis-title').focus({ preventScroll: true });
  return markdown;
}

export function exportReport(report, counts, lang) {
  return humanReport(report, sampleRows(report, counts), lang);
}

export function releaseFindings(root, checked, ownerCheck) {
  const state = FINDING_ACCORDIONS.get(root);
  if (!state || (ownerCheck && state.isCurrent !== ownerCheck)) return;
  if (checked && state.checked === checked && state.isCurrent()) rememberFindingChecks(state);
  closeFindingPanel(state);
  FINDING_ACCORDIONS.delete(root);
}

export function listenForFindings(analysisRoot, listen, onError) {
  listen(analysisRoot, 'click', event => {
    const state = FINDING_ACCORDIONS.get(analysisRoot);
    if (!ownsFindingState(analysisRoot, state)) return;
    try {
      const page = event.target.closest('[data-finding-page-action]');
      if (page) { changeFindingPage(analysisRoot, page); return; }
      const toggle = event.target.closest('.finding-toggle');
      if (toggle) toggleFindingPanel(analysisRoot, toggle);
    } catch (error) {
      if (!ownsFindingState(analysisRoot, state)) return;
      onError(error);
    }
  });
  listen(analysisRoot, 'keydown', event => {
    const toggle = event.target.closest('.finding-toggle'); if (!toggle) return;
    const state = FINDING_ACCORDIONS.get(analysisRoot);
    if (!ownsFindingToggle(analysisRoot, state, toggle)) return;
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle.click(); return; }
    const toggles = [...state.toggles.values()]; const index = toggles.indexOf(toggle);
    const target = event.key === 'Home' ? toggles[0] : event.key === 'End' ? toggles.at(-1) : event.key === 'ArrowDown' ? toggles[(index + 1) % toggles.length] : event.key === 'ArrowUp' ? toggles[(index - 1 + toggles.length) % toggles.length] : null;
    if (target) { event.preventDefault(); target.focus(); }
  });
}
