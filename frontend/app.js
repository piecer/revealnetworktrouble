import {
  createRequestLane, canonicalDiagnosticsInput, canonicalTopologyInput, inputSignature,
  canonicalAPIBase, parseTLSExpiry, savedTLSSites, tlsOrigin, TLS_SITE_KEY, TLS_SITE_LIMIT, TLS_BATCH_SIZE,
  transitionRequest, ownsRequest, clientTimeoutMS, normalizeRequestError, parseResponse, SCHEMA_LIMITS, AGGREGATE_LIMITS, sampleSummary, createIPContextController
} from './state.js';
import {
  canonicalIP, topologyModelFromReport, filterTopologyModel,
  LABEL_FILE, LABEL_RECORDS, LABEL_PAGE, LABEL, NOTE, DOCUMENT as MAX_DOCUMENT_ELEMENTS
} from './topology-model.js';
import { mountGeoMap } from './geo-map.js';
import { TopologyRenderCoordinator } from './topology-renderer.js';
import { createViewTransform, resetViewTransform, updateViewTransform, normalizeViewport, routeColor } from './topology-visualizer.js';
import { commonPrefix, compareCanonicalIP, COMMON_MAX_ADDRESSES, COMMON_MAX_INPUT_CHARS } from './common-prefix.js';
import { canonicalPublicIP } from './topology-presentation.js';
import { label as lexLabel, findingLabel, resolveLang, SYMPTOM_PRESETS, FINDING_TEXT_KO } from './lexicon.js';

// U-2: display strings resolve through the ko/en lexicon; contract codes and
// canonical English sentences stay intact (dataset values, human export, guide).
function langFor(doc) {
  return resolveLang(doc?.defaultView?.location?.search ?? '');
}

function localizeDiagnostics(doc, lang) {
  doc.documentElement.lang = lang;
  for (const view of doc.querySelectorAll('[data-view]:not([data-view="diagnostics"])')) view.lang = 'ko';
  doc.querySelector('#fullscreen-status').lang = 'ko';
  doc.querySelector('#topology-error').lang = lang;
  const nav = doc.querySelector('.main-nav');
  nav.setAttribute('aria-label', lexLabel('nav.title', lang));
  for (const link of nav.querySelectorAll('[data-view-link]')) link.textContent = lexLabel(`nav.${link.dataset.viewLink}`, lang);
  for (const element of doc.querySelectorAll('[data-ui]')) {
    // Replace only the caption, never a nested form control or its current value.
    const caption = [...element.childNodes].find(node => node.nodeType === 3 && node.data.trim());
    if (caption) caption.data = lexLabel(`ui.${element.dataset.ui}`, lang);
  }
}

const IP_LABEL_STORAGE_KEY = 'checknetwork.ip-labels.v1';
const IP_LABEL_SAVE_FAILED = '라벨 저장에 실패했습니다. 기존 저장 데이터와 입력은 유지됩니다. 브라우저 저장 공간과 권한을 확인한 후 다시 시도해 주세요.';
const IP_LABEL_CONFLICT = '다른 탭에서 라벨을 변경해 저장하지 않았습니다. 입력을 복사한 뒤 새로고침하여 최신 목록을 확인하세요.';
const IP_LABEL_PRESENTATION_FAILED = '라벨은 저장했지만 화면 갱신에 실패했습니다. 다른 화면으로 이동한 후 돌아오거나 새로고침해 주세요.';
export { LABEL_FILE, LABEL_RECORDS, LABEL_PAGE, LABEL, NOTE, MAX_DOCUMENT_ELEMENTS };
export const MAX_TARGETS = 20;

const placeholders = {
  dns: 'example.com', tcp: '1.1.1.1:443', http: 'http://example.com', https: 'https://example.com', traceroute: 'example.com',
  ssh: 'example.com', smtp: 'mail.example.com', submission: 'mail.example.com', smtps: 'mail.example.com',
  imap: 'mail.example.com', imaps: 'mail.example.com', pop3: 'mail.example.com', pop3s: 'mail.example.com'
};

function canonicalIPAddress(value) {
  const address = String(value ?? '').trim();
  return canonicalIP(address) ?? '';
}

// Accept a bare host only. Never reinterpret a URL, port, scoped IP or
// abbreviated numeric address when expanding one value across protocols.
function isPresetHost(host) {
  if (host.length > 253 || host.includes('%')) return false;
  if (canonicalIP(host)) return true;
  const labels = host.split('.');
  return !/^(?:\d+|0x[\da-f]*)$/i.test(labels.at(-1)) &&
    labels.every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
}

function sortedLabelEntries(labels) {
  return [...labels].sort(([left], [right]) => compareCanonicalIP(left, right));
}

function truncateCharacters(value, maximum) {
  return [...String(value ?? '').trim()].slice(0, maximum).join('');
}

function isIPAddress(value) {
  return canonicalIPAddress(value) !== '';
}

// A quoted description can span lines, including lines that look like another IP row.
function* csvRecords(text) {
  let fields = [], value = '', quoted = false, closed = false;
  for (let i = 0; i <= text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === undefined) throw new SyntaxError('Unclosed CSV field');
      if (char !== '"') value += char;
      else if (text[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (char === ',' || char === '\n' || char === '\r' || char === undefined) {
      if (char === ',' || fields.length || value || closed) fields.push(value.trim());
      if (char !== ',' && fields.length) { yield fields; fields = []; }
      value = ''; closed = false;
    } else if ((!value || closed) && /\s/.test(char)) {
      continue;
    } else if (char === '"' && !closed && !value) {
      quoted = true;
    } else {
      if (closed) throw new SyntaxError('Unexpected text after CSV field');
      value += char;
    }
  }
}

function parseIPLabelImport(text, filename = '') {
  if (filename.toLowerCase().endsWith('.json') || String(text).trim().startsWith('{') || String(text).trim().startsWith('[')) {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed.map(row => ({ ip: row.ip || row.address, label: row.label || row.name, note: row.note || row.description || '' }));
    return Object.entries(parsed).map(([ip, value]) => typeof value === 'string' ? { ip, label: value, note: '' } : { ip, label: value?.label || value?.name, note: value?.note || value?.description || '' });
  }
  const records = csvRecords(String(text));
  const header = records.next().value;
  if (!header) return [];
  const first = header.map(value => value.toLowerCase());
  const hasHeader = first.includes('ip') || first.includes('address');
  const ipIndex = hasHeader ? Math.max(first.indexOf('ip'), first.indexOf('address')) : 0;
  const labelIndex = hasHeader ? Math.max(first.indexOf('label'), first.indexOf('name')) : 1;
  const noteIndex = hasHeader ? Math.max(first.indexOf('note'), first.indexOf('description')) : 2;
  const row = fields => ({ ip: fields[ipIndex], label: fields[labelIndex], note: fields[noteIndex] || '' });
  const rows = hasHeader ? [] : [row(header)];
  for (const fields of records) rows.push(row(fields));
  return rows;
}


// Duplicate policy: the last valid plain record for a canonical IP wins.
export function normalizeIPLabelRows(rows, maximum = LABEL_RECORDS) {
  const accepted = new Map(); let invalid = 0; let duplicates = 0;
  if (!Array.isArray(rows)) return { labels: accepted, invalid: 1, omitted: 0 };
  for (const row of rows) {
    const prototype = row && typeof row === 'object' ? Object.getPrototypeOf(row) : undefined;
    if (!row || typeof row !== 'object' || Array.isArray(row) || (prototype !== Object.prototype && prototype !== null)) { invalid++; continue; }
    const ip = canonicalIPAddress(row.ip); const label = truncateCharacters(row.label, LABEL);
    if (!ip || !label) { invalid++; continue; }
    if (accepted.has(ip)) duplicates++;
    accepted.set(ip, { ip, label, note: truncateCharacters(row.note, NOTE) });
  }
  const sorted = sortedLabelEntries(accepted);
  const kept = sorted.slice(0, maximum);
  return { labels: new Map(kept), invalid, omitted: duplicates + Math.max(0, sorted.length - kept.length) };
}

function sanitizeCredentialReflection(value, credential) {
  if (!credential) return value;
  const escaped = credential.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(escaped, 'gi');
  const credentialLower = credential.toLowerCase();
  const copy = current => {
    if (typeof current === 'string') return current.replace(pattern, '[REDACTED CREDENTIAL]');
    if (Array.isArray(current)) return current.map(copy);
    if (current && typeof current === 'object') {
      const result = {};
      for (const [key, entry] of Object.entries(current)) {
        if (key.toLowerCase().includes(credentialLower)) throw new TypeError('response reflected credential in a property name');
        result[key] = copy(entry);
      }
      return result;
    }
    return current;
  };
  return copy(value);
}

const PURPOSE_UI = {
  diagnostics: { workspace: '#diagnostics-workspace', message: '#diagnostics-state-message', form: '#check-form', run: '#run', cancel: '#cancel-diagnostics', report: '#report-section', error: '#error', download: '#download' },
  topology: { workspace: '#topology-workspace', message: '#topology-state-message', form: '#topology-form', run: '#run-topology', cancel: '#cancel-topology', report: '#topology-report-section', error: '#topology-error', download: '#download-topology' }
};
const AUTH_PREFIX = 'checknetwork.bearer.v1:';

export const PRESENTATION_SEMANTIC_KEYS = Object.freeze([
  'cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action'
]);
export const SERVER_GREETING_SCOPE = 'Expected server-first greeting observed; command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested.';
const FINDING_ACCORDIONS = new WeakMap();
const LABEL_ROOT_OWNERS = new WeakMap();
const LABEL_EDITOR_OWNERS = new WeakMap();
const TARGET_FILTER_OWNERS = new WeakMap();
const CONTEXT_VIEW_OWNERS = new WeakMap();
const TLS_VIEW_OWNERS = new WeakMap();

// Input is the current parseResponse-validated report, not Geo success records
// or the presentation graph (which may contain synthetic/folded nodes).
export function eligibleIPContextAddresses(report, selected = new Set(report.results.map((_, i) => i))) {
  const addresses = new Set();
  const admit = address => { const ip = canonicalPublicIP(address); if (ip) addresses.add(ip); };
  if (report.compact_topology) {
    const topology = report.compact_topology;
    const ids = new Set(topology.routes.filter(r => selected.has(r.result_index)).flatMap(r => r.node_ids));
    for (const node of topology.nodes) {
      // A present average proves at least one responsive positive-hop sample,
      // even if a merged occurrence has a worse status. Synthetic failures have
      // no average; explicit zero is a genuine sample, not missing evidence.
      if (ids.has(node.id) && node.kind === 'ip' && node.hop_max > 0 && node.observations > 0 &&
          (['healthy','degraded'].includes(node.status) || Number.isFinite(node.latency_ms_avg) && node.latency_ms_avg >= 0)) admit(node.address);
    }
  } else report.results.forEach((result, index) => {
    if (!selected.has(index) || result.kind !== 'traceroute') return;
    const attempts = result.details?.attempts;
    const sources = Array.isArray(attempts) ? attempts : [{status:result.status,error_code:result.error_code,topology:result.details?.topology}];
    for (const attempt of sources) {
      const topology = attempt.topology;
      if (!topology || attempt.error_code) continue;
      const status = !topology.reached ? 'unreachable' : topology.nodes.some(n => ['unknown','degraded'].includes(n.status)) ? 'degraded' : 'healthy';
      if (attempt.status !== status) continue;
      for (const node of topology.nodes) if (node.hop > 0 && ['healthy','degraded'].includes(node.status)) admit(node.address);
    }
  });
  const all = [...addresses].sort();
  return { addresses: all.slice(0, 500), total: all.length, omitted: Math.max(0, all.length - 500) };
}

const CONTEXT_MESSAGES = Object.freeze({
  idle: '버튼을 눌러 선택한 IP만 조회합니다. 선택·보기 전환만으로는 외부 조회하지 않습니다.',
  loading: '선택한 IP 추가 정보 조회 중 · 최대 10초', ready: '추가 정보 수신 완료', cancelled: '추가 정보 조회 취소됨',
  timeout: '추가 정보 조회 시간이 초과되었습니다. 보고서와 지도는 그대로 사용할 수 있습니다.',
  unsupported: '이 API는 IP 추가 정보 조회를 지원하지 않습니다 (404). 보고서·지도·공유는 사용할 수 있습니다.',
  unauthorized: 'IP 추가 정보 인증을 확인해 주세요.', 'rate-limited': '추가 정보 요청 한도에 도달했습니다. 자동 재시도하지 않습니다.',
  busy: '추가 정보 서비스가 사용 중이거나 비활성 상태입니다. 자동 재시도하지 않습니다.',
  unavailable: '추가 정보를 조회할 수 없습니다. 기존 보고서에는 영향이 없습니다.',
  'invalid-response': '추가 정보 응답을 검증할 수 없습니다. 기존 보고서는 변경하지 않았습니다.',
  'insecure-auth': 'Bearer credential은 HTTPS API 또는 로컬 API에만 전송할 수 있습니다.',
  ineligible: '조회할 수 있는 공인 IP 관측을 선택해 주세요.'
});
const contextStatus = value => ({ok:'확인',limited:'일부 확인 · 생략 있음',not_found:'정보 없음',timeout:'시간 초과',unavailable:'사용 불가',rate_limited:'요청 제한',invalid_response:'응답 검증 실패',confirmed:'정방향 일치',mismatch:'정방향 불일치',valid:'origin 허가',invalid_asn:'ASN 불일치',invalid_length:'길이 불일치',unknown:'적용 가능한 ROA 없음'}[value] || value);
function contextFactText(value, appCache) {
  const r = value.reverse_dns, reg = value.registration, route = value.routing;
  const provenance = v => `출처 ${v.source} · 조회 완료 ${v.fetched_at}`;
  return [
    `${appCache ? '앱 메모리 캐시 재사용 · ' : ''}API 출처 ${value.source} · 스냅샷 완료 ${value.fetched_at} · 만료 ${value.expires_at}\n앱 조회/만료 시각이며 DNS TTL이나 공급자 데이터베이스 갱신 시각이 아닙니다.`,
    `PTR / 정방향 확인: ${contextStatus(r.status)} · ${provenance(r)}\n${r.names.length ? r.names.map(n => `${n.name} · ${contextStatus(n.forward_status)} (${n.forward_status})`).join('\n') : 'PTR 이름 미확인'} · 생략 ${r.omitted}\n시스템 resolver에는 hosts/캐시가 포함될 수 있습니다. 이름 일치는 신원·신뢰·물리적 위치나 DNSSEC 검증이 아닙니다.`,
    `RDAP 등록 정보: ${contextStatus(reg.status)} · ${provenance(reg)} · 레지스트리 ${reg.registry || '미확인'}\n등록 범위 ${reg.start_address || '미확인'} ~ ${reg.end_address || '미확인'}\n조직 ${reg.organization || '미확인'} · 등록 국가 ${reg.country || '미확인'}\n핸들 ${reg.handle || '미확인'} · 이름 ${reg.name || '미확인'} · 유형 ${reg.type || '미확인'}\n등록 ${reg.registered_at || '미확인'} · 변경 ${reg.updated_at || '미확인'}\n등록 조직·국가는 실제 운영자·장비 소재지·물리적 위치를 보장하지 않습니다.`,
    `BGP: ${contextStatus(route.status)} · ${provenance(route)}\n접두 ${route.prefix || '미확인'} · origin ${route.origins.length ? route.origins.map(o => 'AS'+o.asn).join(', ') : '미확인'} · 생략 ${route.omitted}\n외부 RIPE RIS 관측이며 측정한 traceroute 경로가 아닙니다. RIS 8시간(8h) 덤프 기반으로 실시간 발표를 보장하지 않습니다.`,
    `RPKI origin 검증\n${route.origins.length ? route.origins.map(o => `AS${o.asn} · ${route.prefix} · ${contextStatus(o.rpki.status)} / ${o.rpki.validity ? contextStatus(o.rpki.validity)+' ('+o.rpki.validity+')' : '판정 미확인'} · 출처 ${o.rpki.source} · 확인 ${o.rpki.checked_at}`).join('\n') : '검증할 BGP 접두/origin 없음'}\nOrigin 권한 확인이며 공격·보안·서비스 정상 여부 판정이 아닙니다.`
  ];
}

// One detached, fixed-cost fragment: pagination and results reuse admitted slots.
// Even the empty/idle controls count towards the whole-document 1200 ceiling.
export function mountIPContextView({ document: doc, parent, catalog, selectedAddress, isActive = () => true,
  onSelect = () => {}, onQuery = () => {}, onCancel = () => {}, redact = text => text, onLimited = () => {} }) {
  if (!isActive() || !parent?.isConnected) return null;
  CONTEXT_VIEW_OWNERS.get(parent)?.destroy();
  const detached = doc.implementation.createHTMLDocument('');
  const element = (tag, text, attr) => { const n = detached.createElement(tag); if (text) n.textContent = text; if (attr) n.setAttribute(attr, ''); return n; };
  const root = element('section', '', 'data-ip-context-panel'); root.className = 'ip-context-panel'; root.setAttribute('aria-label','선택한 IP 추가 정보');
  const address = element('strong', '', 'data-ip-context-address');
  const controls = element('div'); controls.className = 'ip-context-controls';
  const label = element('label', '공인 IP 선택'); const select = element('select', '', 'data-ip-context-select'); select.setAttribute('aria-label','추가 정보를 조회할 공인 IP'); label.append(select);
  const previous = element('button','이전 IP 페이지','data-ip-context-previous'), next = element('button','다음 IP 페이지','data-ip-context-next'), pageStatus = element('span','','data-ip-context-page');
  const query = element('button','IP 추가 정보 조회','data-ip-context-query'), cancel = element('button','조회 취소','data-ip-context-cancel');
  for (const button of [previous,next,query,cancel]) button.type = 'button';
  const warning = element('p','명시적으로 조회하면 선택한 IP를 API의 시스템 resolver·RIR RDAP·RIPE RIS/RPKI 서비스에 전달합니다. 보고서를 다시 실행하지 않습니다.');
  const status = element('p','','data-ip-context-status'); status.setAttribute('role','status'); status.setAttribute('aria-live','polite');
  const facts = element('div','','data-ip-context-facts'); facts.className='ip-context-facts'; facts.tabIndex=0; facts.setAttribute('role','region'); facts.setAttribute('aria-label','IP 추가 정보 결과와 출처');
  const rows = Array.from({length:5},()=>element('p')); rows.forEach(row=>facts.append(row));
  const slots = Array.from({length:Math.min(64,catalog.addresses.length)},()=>element('option')); slots.forEach(slot=>select.append(slot));
  controls.append(label,previous,pageStatus,next,query,cancel);root.append(address,controls,warning,status,facts);
  const cost = 1 + root.querySelectorAll('*').length;
  if (!isActive() || !parent.isConnected) return null;
  if (cost > 100 || doc.querySelectorAll('*').length + cost > MAX_DOCUMENT_ELEMENTS) { onLimited(); return null; }
  doc.adoptNode(root); parent.append(root);
  let disposed=false, page=0, selected=selectedAddress, current={phase:'idle'};
  const token = { destroy, isActive:live, select:choose, update };
  CONTEXT_VIEW_OWNERS.set(parent,token);
  function live() { return !disposed && root.isConnected && CONTEXT_VIEW_OWNERS.get(parent)===token && isActive(); }
  function renderPage() {
    if (!live()) return;
    const size=Math.max(1,slots.length), pages=Math.max(1,Math.ceil(catalog.addresses.length/size));
    page=Math.max(0,Math.min(page,pages-1));
    slots.forEach((slot,i)=>{const ip=catalog.addresses[page*size+i];slot.value=ip||'';slot.textContent=redact(ip||'');slot.hidden=!ip;slot.disabled=!ip;});
    select.value=selected||'';select.disabled=!catalog.addresses.length;
    previous.disabled=page===0;next.disabled=page>=pages-1;
    pageStatus.textContent=`${page+1}/${pages} · 후보 ${catalog.addresses.length}/${catalog.total} · 생략 ${catalog.omitted}`;
    address.textContent=redact(selected||'선택한 공인 IP 없음');
  }
  function choose(ip) {
    if (!live()) return;
    selected=catalog.addresses.includes(ip)?ip:null;
    if(selected)page=Math.floor(catalog.addresses.indexOf(selected)/Math.max(1,slots.length));
    renderPage(); update(current);
  }
  function update(state) {
    if (!live()) return; current=state;
    root.dataset.state=state.phase;root.setAttribute('aria-busy',String(state.phase==='loading'));
    query.disabled=!selected||state.phase==='loading';cancel.hidden=state.phase!=='loading';
    status.textContent=CONTEXT_MESSAGES[state.phase]||CONTEXT_MESSAGES.unavailable;
    const ready=state.phase==='ready'&&state.value.address===selected;
    facts.hidden=!ready;
    const text=ready?contextFactText(state.value,state.appCache):[];
    rows.forEach((row,i)=>{row.textContent=redact(text[i]||'');});
  }
  select.addEventListener('change',()=>{if(live()&&catalog.addresses.includes(select.value)){choose(select.value);facts.scrollTop=0;onSelect(selected);}});
  previous.addEventListener('click',()=>{if(live()){page--;renderPage();}});
  next.addEventListener('click',()=>{if(live()){page++;renderPage();}});
  query.addEventListener('click',()=>{if(live()&&selected&&!query.disabled)onQuery(selected);});
  cancel.addEventListener('click',()=>{if(live())onCancel();});
  function destroy() { if(disposed)return;disposed=true;root.remove();if(CONTEXT_VIEW_OWNERS.get(parent)===token)CONTEXT_VIEW_OWNERS.delete(parent); }
  choose(selected);return token;
}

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
class PresentationCapacityError extends Error {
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
  if (shape === 'closed_error_code') return SAFE_ERROR_CODES.has(text) ? (ko ? `${prefix} 코드: ${text}.` : `${prefix} code: ${text}.`) : '';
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
function coveragePathFact(value, availability) {
  const { index, presentation } = coveragePath(value);
  return `${presentation.label} ${presentation.plural ? 'were' : 'was'} ${availability ? 'available' : 'not available'} for result ${index + 1}.`;
}
function hasGreetingScope(result) {
  return Boolean(result && SERVICE_GREETING_KINDS.has(result.kind) && result.status === 'healthy' && result.details?.verification_scope === 'server_greeting');
}
function coverageIssueFact(issue, results) {
  const presentation = COVERAGE_SIGNAL_PRESENTATION_REGISTRY[issue.signal];
  if (!presentation) throw presentationFailure();
  if (issue.signal === 'service_verification_scope' && issue.code === 'unsupported_details' && hasGreetingScope(results[issue.result_index]) && results[issue.result_index].kind === issue.kind) return SERVER_GREETING_SCOPE;
  const fact = COVERAGE_CODE_PRESENTATION_REGISTRY[issue.code];
  if (!fact) throw presentationFailure();
  return `${presentation.label} (${presentation.category}). ${fact}`;
}
function coverageFacts(coverage, results = []) {
  const facts = [];
  for (const value of coverage.available) facts.push(coveragePathFact(value, true));
  for (const value of coverage.missing) facts.push(coveragePathFact(value, false));
  for (const issue of [...coverage.provider_failures, ...coverage.limitations]) facts.push(coverageIssueFact(issue, results));
  for (const enrichment of coverage.enrichment || []) {
    if (!COVERAGE_SIGNAL_PRESENTATION_REGISTRY.geoip_enrichment) throw presentationFailure();
    facts.push(`GeoIP enrichment source category: ${enrichment.source}.`, `GeoIP cache hits: ${enrichment.cache_hits}.`, `GeoIP upstream fetches: ${enrichment.upstream_fetches}.`, `GeoIP maximum age milliseconds: ${enrichment.max_age_ms}.`);
    for (const failure of enrichment.failures) facts.push(`GeoIP ${failure.kind} failures: ${failure.count}; retry category: ${failure.retryable ? 'retryable' : 'not retryable'}.`);
  }
  return facts.slice(0, 512);
}
function validatePresentationContract(report) {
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

function makeNode(doc, tag, text, className) {
  const element = doc.createElement(tag);
  if (text !== undefined) element.textContent = String(text);
  if (className) element.className = className;
  return element;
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
const CANCELLATION_MESSAGE = '요청이 취소되었습니다. 완료된 진단 결과가 아니며, 필요하면 다시 실행해 주세요.';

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
  if (fixedElements + allCards + largestPanel <= MAX_DOCUMENT_ELEMENTS) {
    state.pages = all; return; // Preserve the existing all-card small-form view.
  }
  const navigationElements = findingElementCost(findingNavigation(doc, 0, all, count));
  const available = MAX_DOCUMENT_ELEMENTS - fixedElements - navigationElements;
  const pages = [];
  for (let start = 0; start < count;) {
    let end = start; let cards = 0; let panel = 0;
    while (end < count) {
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
  // Canonical English sentences survive in the folded guide: the Korean one-liner
  // must not replace the honest full wording, only head it.
  const guide = makeNode(doc, 'details');
  guide.append(makeNode(doc, 'summary', lexLabel('interpretation_guide', lang)));
  const guideBody = makeNode(doc, 'p');
  guideBody.append(doc.createTextNode(OVERALL_STATUS_TEXT[report.status]), doc.createTextNode(' '), doc.createTextNode(verdictText), doc.createTextNode(' '), doc.createTextNode(OBSERVATION_POINT), doc.createTextNode(' '), doc.createTextNode(INTERPRETATION_GUIDE));
  guide.append(guideBody);
  verdict.append(header, guide);
  root.append(verdict);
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
      const canonical = FINDING_PRESENTATION_REGISTRY[`finding.${finding.code}`];
      if (!canonical || (lang === 'ko' && !FINDING_TEXT_KO[finding.code])) throw presentationFailure();
      const presentation = lang === 'ko' ? { ...canonical, ...FINDING_TEXT_KO[finding.code] } : canonical;
      const severity = ['critical', 'warning', 'info'].includes(finding.severity) ? finding.severity : 'info';
      const facts = safeEvidenceFacts(finding, evidenceByID, presentation, lang);
      accordion.details.push(Object.freeze({ presentation, severity, facts: Object.freeze([...facts]), directness: lang === 'ko' ? lexLabel(`directness.${finding.confidence}`, lang) : DIRECTNESS_LABELS[finding.confidence] }));
    }
    root.append(findings);
    const coverage = analysisSection(doc, 'coverage', lexLabel('section.coverage', lang));
    const details = makeNode(doc, 'details'); details.append(makeNode(doc, 'summary', lexLabel('coverage_detail', lang)));
    const list = makeNode(doc, 'ul');
    for (const fact of coverageFacts(analysis.coverage, report.results)) list.append(makeNode(doc, 'li', fact));
    details.append(list); coverage.append(details); root.append(coverage);
  }
  const raw = analysisSection(doc, 'raw', lexLabel('raw.title', lang));
  raw.append(makeNode(doc, 'p', lexLabel('raw.warning', lang)));
  const details = makeNode(doc, 'details'); details.append(makeNode(doc, 'summary', lexLabel('raw.show', lang)));
  const pre = makeNode(doc, 'pre'); pre.tabIndex = 0; pre.setAttribute('aria-label', lexLabel('raw.json', lang)); pre.textContent = JSON.stringify(report.results, null, 2); details.append(pre); raw.append(details); root.append(raw);
  return accordion;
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
    const item = makeNode(doc, 'div'); item.append(makeNode(doc, 'dt', lexLabel(key, lang)), makeNode(doc, 'dd', value)); metrics.append(item);
  }
  summary.append(metrics);
  const results = targets.results || doc.querySelector('#results'); results.replaceChildren();
  report.results.forEach((item, index) => {
    const article = makeNode(doc, 'article', undefined, 'result');
    const content = makeNode(doc, 'div');
    const resultMeaning = hasGreetingScope(item) ? SERVER_GREETING_SCOPE : lexLabel(`result_status.${item.status}`, lang);
    content.append(makeNode(doc, 'h3', `${lexLabel('check_prefix', lang)} ${index + 1}`), makeNode(doc, 'p', resultMeaning));
    const outcome = makeNode(doc, 'strong', lexLabel(`outcome.${item.status}`, lang), item.status);
    article.append(makeNode(doc, 'span', item.kind.toUpperCase(), 'kind'), content, outcome, makeNode(doc, 'time', `${item.latency_ms} ms`));
    results.append(article);
  });
  return renderAnalysisWorkspace(doc, report, samples, targets.analysis || doc.querySelector('#analysis-report'));
}
function humanReport(report, samples) {
  const analysis = report.analysis;
  const verdict = analysis ? OVERALL_VERDICT_TEXT[analysis.verdict] : OVERALL_VERDICT_TEXT.inconclusive;
  const lines = ['# CheckNetwork bounded report', '', `Observation point: ${OBSERVATION_POINT}`, INTERPRETATION_GUIDE, `Report status: ${OVERALL_STATUS_TEXT[report.status]}`, `Analysis verdict: ${verdict}`, `Started (UTC): ${report.started_at}`, `Duration (ms): ${report.duration_ms}`, `Checks: ${report.summary.total}`, `Result status: no issue reported: ${report.summary.passed}`, `Result status: issue reported: ${report.summary.failed}`, ''];
  if (samples.length) {
    lines.push(`## ${lexLabel('samples.title', 'en')}`, lexLabel('samples.scope', 'en'));
    for (const row of samples) lines.push(`- ${sampleText(row, 'en').join(' · ')}`);
    if (samples.some(row => row.stats?.latency_distribution_available)) lines.push('', lexLabel('samples.latency', 'en'));
    lines.push('');
  }
  if (!analysis) return [...lines, 'Automated analysis: unavailable for this bounded report.',
    ...UNAVAILABLE_ANALYSIS_GUIDANCE.flatMap(([key, heading]) => [`## ${heading}`, lexLabel(`unavailable.${key}`, 'en'), ''])].join('\n');
  const evidenceByID = new Map(analysis.evidence.map(item => [item.id, item]));
  lines.push('## observed_check_scopes');
  for (const result of report.results) if (hasGreetingScope(result)) lines.push(`- ${SERVER_GREETING_SCOPE}`);
  lines.push('', '## findings');
  for (const finding of analysis.findings) {
    const presentation = FINDING_PRESENTATION_REGISTRY[`finding.${finding.code}`];
    if (!presentation) throw presentationFailure();
    const facts = safeEvidenceFacts(finding, evidenceByID, presentation);
    const values = {
      cause: presentation.cause,
      supporting_evidence: facts.length ? facts.join(' ') : 'No allowlisted bounded evidence value was available for export.',
      expectation: presentation.expectation,
      evidence_directness: DIRECTNESS_LABELS[finding.confidence],
      coverage_limitation: presentation.limitation,
      next_action: presentation.action
    };
    for (const key of PRESENTATION_SEMANTIC_KEYS) lines.push(`### ${key} [${presentation.key}]`, values[key], '');
  }
  if (!analysis.findings.length) lines.push('No locally presentable finding requiring attention was derived from the observed checks.', '');
  lines.push('## coverage_facts');
  const facts = coverageFacts(analysis.coverage, report.results);
  if (!facts.length) lines.push('- No allowlisted bounded coverage fact was available.');
  else for (const fact of facts) lines.push(`- ${fact}`);
  return lines.join('\n');
}
export function presentReport(document, report, { isCurrent = () => true, focusResult = true, sampleCounts, checked = new Set() } = {}) {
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
  const markdown = humanReport(report, samples);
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

const APP_VIEW_NAMES = new Set(['diagnostics', 'topology', 'geo-map', 'ip-labels', 'common-prefix', 'tls-expiry']);

async function readResponseText(response, lang, maxBytes = SCHEMA_LIMITS.responseBytes) {
  function oversizedResponseError() {
    return { kind: 'invalid-response', code: 'response_too_large', message: lexLabel('request.response_too_large', lang), retryable: false };
  }
  const declared = Number(response?.headers?.get?.('Content-Length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw oversizedResponseError();
  if (response?.body?.getReader) {
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let total = 0; let text = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) { try { await reader.cancel(); } catch { /* size error remains authoritative */ } throw oversizedResponseError(); }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  }
  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw oversizedResponseError();
  return text;
}
// The inventory lives on this Web origin; observations belong to the current
// API configuration and are never written to storage or refreshed implicitly.
function createTLSInventory({ doc, win, lang, connection, fetchImpl, setTimer, clearTimer }) {
  const root = doc.querySelector('#tls-expiry-view');
  const get = selector => root.querySelector(selector);
  const text = key => lexLabel(`tls.${key}`, lang);
  const pageSize = 10;
  const filters = ['all', 'expired', 'week', 'month', 'later', 'failed', 'unchecked'];
  const results = new Map();
  let sites = [], snapshot, draft = '', filter = 'all', page = 0, active, mounted;
  const message = (value, error = false) => {
    if (!mounted) return;
    const line = get('#tls-message');
    line.textContent = value; line.classList.toggle('tls-error', error);
  };
  const matches = (key, row) => key === 'all' || row.state === key || (key === 'month' && row.state === 'week');
  const date = value => value == null ? '—' : new Date(value).toISOString().slice(0, 19).replace('T', ' ');

  function makeRow(row) {
    const tr = doc.createElement('tr'); tr.dataset.state = row.state;
    const name = makeNode(doc, 'th', row.address.slice('https://'.length));
    name.scope = 'row'; tr.append(name);
    const cell = (key, value) => {
      const td = makeNode(doc, 'td', value);
      td.dataset.label = text(key); tr.append(td); return td;
    };
    const status = cell('status');
    const reason = ['checker_panic', 'checker_capacity_unavailable', 'cancelled'].includes(row.code) ? 'failed' : row.code;
    const label = row.state === 'failed' ? text(reason) : text(row.state);
    status.append(makeNode(doc, 'strong', label, 'tls-badge'));
    if (row.days > 0 && row.state !== 'failed') {
      const left = row.expires - row.checked < 86400000 ? text('soon') : `${row.days}${text('days')}`;
      status.append(makeNode(doc, 'span', left, 'tls-remaining'));
    }
    cell('expiry', date(row.expires));
    cell('checked', row.previous ? `${text('previousResult')} · ${date(row.checked)}` : date(row.checked));
    const actions = cell('actions');
    for (const key of ['retry', 'remove']) {
      const button = makeNode(doc, 'button', text(key), 'secondary');
      button.type = 'button'; button.disabled = Boolean(active);
      button.setAttribute(`data-tls-${key}`, row.address);
      button.setAttribute('aria-label', `${text(key)}: ${name.textContent}`);
      actions.append(button);
    }
    return tr;
  }

  function render() {
    if (!mounted) return;
    const all = sites.map(address => results.get(address) ?? { address, state: 'unchecked' });
    for (const button of get('#tls-filters').children) {
      const key = button.dataset.tlsFilter;
      button.setAttribute('aria-pressed', String(key === filter));
      button.lastChild.textContent = String(all.filter(row => matches(key, row)).length);
    }
    const rows = all.filter(row => matches(filter, row));
    const due = row => row.state === 'failed' ? Infinity : row.expires ?? Infinity;
    rows.sort((a, b) => due(a) - due(b));
    const pages = Math.ceil(rows.length / pageSize);
    page = Math.max(0, Math.min(page, pages - 1));
    get('#tls-prev').disabled = page === 0; get('#tls-next').disabled = page + 1 >= pages;
    get('#tls-pages').hidden = pages <= 1; get('#tls-page').textContent = `${page + 1} / ${pages}`;
    get('#tls-check').disabled = !sites.length || Boolean(active); get('#tls-check').hidden = Boolean(active);
    get('#tls-cancel').hidden = !active; get('#tls-add').disabled = Boolean(active);
    get('#tls-empty').hidden = rows.length > 0; get('#tls-empty').textContent = text(sites.length ? 'none' : 'empty');
    get('#tls-table').hidden = rows.length === 0;
    const tbody = get('#tls-rows');
    const fragment = doc.createDocumentFragment();
    for (const row of rows.slice(page * pageSize, (page + 1) * pageSize)) fragment.append(makeRow(row));
    const fixed = doc.querySelectorAll('*').length - tbody.querySelectorAll('*').length;
    if (fixed + fragment.querySelectorAll('*').length > MAX_DOCUMENT_ELEMENTS) {
      tbody.replaceChildren(); message(text('space'), true); return;
    }
    tbody.replaceChildren(fragment);
  }

  // A storage event can arrive after a click or a fetch continuation. Read the
  // current list at those boundaries too; never run a stale selection implicitly.
  function listUnchanged(initial = false) {
    try {
      const raw = win.localStorage.getItem(TLS_SITE_KEY);
      if (raw === snapshot) return true;
      sites = savedTLSSites(raw);
      snapshot = raw;
    } catch {
      snapshot = undefined; sites = [];
    }
    for (const address of results.keys()) if (!sites.includes(address)) results.delete(address);
    filter = 'all'; page = 0;
    stop();
    if (snapshot === undefined) message(text('storage'), true);
    else if (!initial) message(text('changed'), true);
    if (!initial) render();
    return false;
  }

  function save(next) {
    if (!listUnchanged()) return false;
    try {
      const encoded = JSON.stringify(next);
      win.localStorage.setItem(TLS_SITE_KEY, encoded);
      if (win.localStorage.getItem(TLS_SITE_KEY) !== encoded) throw new Error('storage');
      snapshot = encoded; sites = next; return true;
    } catch { message(text('storage'), true); return false; }
  }

  function add(event) {
    event.preventDefault();
    if (active) return;
    const input = get('#tls-sites');
    if (input.value.length > 65536) { message(text('limit'), true); return; }
    const next = new Set(sites); let duplicates = 0;
    const lines = input.value.split('\n');
    for (const [index, line] of lines.entries()) {
      if (!line.trim()) continue;
      try {
        const origin = tlsOrigin(line);
        if (next.has(origin)) duplicates++;
        next.add(origin);
      } catch { message(`${text('invalid')} ${index + 1}`, true); input.focus(); return; }
      if (next.size > TLS_SITE_LIMIT) { message(text('limit'), true); return; }
    }
    const added = next.size - sites.length;
    if (!added && !duplicates) { message(text('sites'), true); return; }
    if (!save([...next])) return;
    input.value = ''; filter = 'all'; page = 0;
    message(`${text('saved')}: ${added} / ${duplicates}`); render();
  }

  function stop() {
    if (!active) return;
    const job = active; active = undefined;
    clearTimer(job.timer); job.controller.abort();
    message(text('stopped')); render();
  }
  function reset() {
    stop(); results.clear();
    if (mounted) { message(''); render(); }
  }
  async function check(addresses) {
    if (active || !addresses.length || !listUnchanged()) return;
    let owner;
    try { owner = connection(); } catch { message(text('auth'), true); return; }
    const job = { controller: new win.AbortController() }; active = job;
    // Only a validated batch replaces its own rows. An interrupted refresh
    // must not erase the earlier dates or count them as fresh observations.
    for (const address of addresses) {
      const prior = results.get(address);
      if (prior) results.set(address, { ...prior, previous: true });
    }
    if (addresses === sites) { filter = 'all'; page = 0; }
    let done = 0, feedback = 'request';
    try {
      while (done < addresses.length) {
        message(`${text('busy')} · ${done} / ${addresses.length}`); render();
        const batch = addresses.slice(done, done + TLS_BATCH_SIZE);
        const headers = { 'Content-Type': 'application/json' };
        if (owner.token) headers.Authorization = `Bearer ${owner.token}`;
        job.timer = setTimer(() => {
          if (active !== job) return;
          stop(); message(text('timeout'), true);
        }, 10000);
        const response = await fetchImpl(`${owner.base}/api/v1/tls-expiry`, {
          method: 'POST', headers, body: JSON.stringify({ sites: batch }), signal: job.controller.signal,
          credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer'
        });
        if (active !== job) return;
        const body = await readResponseText(response, lang, 16384);
        if (active !== job || !listUnchanged()) return;
        clearTimer(job.timer);
        const current = connection();
        if (owner.base !== current.base || owner.token !== current.token) { reset(); return; }
        if (response.status !== 200) {
          if (response.status === 401) feedback = 'auth';
          if (response.status === 429 || response.status === 503) feedback = 'limited';
          throw new Error('request');
        }
        for (const row of parseTLSExpiry(body, batch)) results.set(row.address, row);
        done += batch.length;
      }
      message(`${text('ready')} · ${done} / ${addresses.length}`);
    } catch {
      if (active === job) message(`${text(feedback)} (${done} / ${addresses.length})`, true);
    } finally {
      if (active === job) { clearTimer(job.timer); active = undefined; render(); }
    }
  }

  function mount() {
    if (mounted || TLS_VIEW_OWNERS.get(root) !== inventory) return;
    const content = doc.querySelector('#tls-expiry-template').content.cloneNode(true);
    for (const element of content.querySelectorAll('[data-tls-text]')) element.textContent = text(element.dataset.tlsText);
    for (const key of filters) {
      const button = makeNode(doc, 'button', text(key));
      button.type = 'button'; button.dataset.tlsFilter = key;
      button.append(makeNode(doc, 'strong', '0'));
      content.querySelector('#tls-filters').append(button);
    }
    if (doc.querySelectorAll('*').length + content.querySelectorAll('*').length > MAX_DOCUMENT_ELEMENTS) {
      root.textContent = text('space'); return;
    }
    root.lang = lang; root.replaceChildren(content);
    mounted = new win.AbortController();
    const listen = (selector, type, handler) => get(selector).addEventListener(type, handler, { signal: mounted.signal });
    listUnchanged(true);
    win.addEventListener('storage', event => {
      if (event.key === null || event.key === TLS_SITE_KEY) listUnchanged();
    }, { signal: mounted.signal });
    get('#tls-sites').value = draft;
    listen('#tls-form', 'submit', add);
    listen('#tls-check', 'click', () => check(sites));
    listen('#tls-cancel', 'click', stop);
    listen('#tls-filters', 'click', event => {
      const button = event.target.closest('[data-tls-filter]');
      if (button) { filter = button.dataset.tlsFilter; page = 0; render(); }
    });
    listen('#tls-prev', 'click', () => { page--; render(); });
    listen('#tls-next', 'click', () => { page++; render(); });
    listen('#tls-rows', 'click', event => {
      if (active) return;
      const { tlsRemove, tlsRetry } = event.target.dataset;
      if (tlsRetry && sites.includes(tlsRetry)) check([tlsRetry]);
      if (tlsRemove && sites.includes(tlsRemove) && win.confirm(`${text('confirm')}\n${tlsRemove}`) && save(sites.filter(site => site !== tlsRemove))) {
        results.delete(tlsRemove); message(text('removed')); render();
      }
    });
    render();
  }
  function unmount() {
    if (!mounted || TLS_VIEW_OWNERS.get(root) !== inventory) return;
    draft = get('#tls-sites').value;
    mounted.abort(); mounted = undefined;
    root.replaceChildren(); stop();
  }
  function destroy() {
    unmount();
    if (TLS_VIEW_OWNERS.get(root) === inventory) TLS_VIEW_OWNERS.delete(root);
  }
  // Retire the previous instance before its requests or controls can affect a successor.
  const inventory = { mount, unmount, stop, reset, destroy };
  TLS_VIEW_OWNERS.get(root)?.destroy();
  TLS_VIEW_OWNERS.set(root, inventory);
  return inventory;
}

function viewFromHash(hash) {
  const requested = String(hash || '').replace(/^#/, '');
  return APP_VIEW_NAMES.has(requested) ? requested : 'diagnostics';
}
function activateView(doc, requestedView) {
  const view = APP_VIEW_NAMES.has(requestedView) ? requestedView : 'diagnostics';
  doc.querySelectorAll('[data-view]').forEach(element => { element.hidden = element.dataset.view !== view; });
  doc.querySelectorAll('[data-view-link]').forEach(link => {
    const selected = link.dataset.viewLink === view; link.classList.toggle('active', selected);
    if (selected) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  });
  return view;
}

export function createApp({ document: doc, window: win, fetchImpl = win.fetch?.bind(win), clock = () => Date.now(), monotonicClock = () => win.performance.now(), setTimer = win.setTimeout.bind(win), clearTimer = win.clearTimeout.bind(win), scheduler, scheduleLabelRender = callback => win.queueMicrotask(callback), cancelLabelRender = () => {} } = {}) {
  let activeInstance = true;
  const labelInstance = {};
  const targetFilterInstance = {};
  const lifecycle = new win.AbortController();
  // Only the embedded server opts into same-origin; standalone deployments keep their configured base.
  const apiAddress = doc.querySelector('#api-base-url');
  if (apiAddress.dataset.apiSameOrigin === 'true' && ['http:', 'https:'].includes(win.location.protocol)) {
    apiAddress.value = win.location.origin;
  }
  const listeners = new Set();
  const listen = (target, type, handler, options) => {
    target.addEventListener(type, handler, options);
    const remove = () => {
      if (!listeners.delete(remove)) return;
      target.removeEventListener(type, handler, options);
    };
    listeners.add(remove);
    return remove;
  };
  const targetsEl = doc.querySelector('#targets');
  const lang = langFor(doc);
  localizeDiagnostics(doc, lang);
  const addTargetButton = doc.querySelector('#add-target');
  const samplesField = doc.querySelector('#samples');
  samplesField.max = String(AGGREGATE_LIMITS.samples);
  doc.querySelector('#samples-label').textContent = lexLabel('samples.label', lang);
  const targetRowDisposers = new WeakMap();
  let protectTargets = targetsEl.children.length > 0; // Retained rows may contain edits.
  let currentDiagnostics;
  let diagnosticsRenderLimited = false;
  let diagnosticsPresentationOwnerCheck;
  let currentTopologyReport;
  let selectedTopologyTargets = new Set();
  let showUnresponsiveTopologyNodes = true;
  let ipLabelPage = 0;
  let ipLabelRenderGeneration = 0;
  let ipLabelImportGeneration = 0;
  let ipLabelRenderHandle;
  let ipLabelRenderLimited = false;
  let ipLabels = new Map();
  let ipLabelLoadStatus = { invalid: 0, omitted: 0 };
  // Unsaved fields belong to this app, never to the authoritative mapping Map.
  // Keys are existing canonical IPs only; raw fields obey LABEL/NOTE code-point bounds.
  const ipLabelDrafts = new Map();
  let ipLabelEditVersion = 0;
  let labelRefreshPending = false;
  let ipLabelEditRetryBusy = false;
  let ipLabelImport = null; // At most one admitted File, its generation and busy flag.
  const labelEditor = doc.querySelector('#ip-labels-view');
  LABEL_EDITOR_OWNERS.set(labelEditor, labelInstance);
  const ownsLabelEditor = () => activeInstance && !lifecycle.signal.aborted && LABEL_EDITOR_OWNERS.get(labelEditor) === labelInstance;

  const scheduleIPLabelRender = scheduleLabelRender;
  function announceTargets(message) {
    doc.querySelector('#request-live').textContent = message;
  }

  function syncSampling() {
    samplesField.disabled = [...targetsEl.querySelectorAll('select')].every(select => select.value === 'traceroute');
    doc.querySelector('#samples-help').textContent = lexLabel(samplesField.disabled ? 'samples.trace_only' : 'samples.help', langFor(doc));
  }

  function refreshTargetRows() {
    const count = targetsEl.children.length;
    doc.querySelector('#target-count').textContent = `${lexLabel('metric.checks', lang)} ${count} / ${MAX_TARGETS}`;
    [...targetsEl.children].forEach((row, offset) => {
      const number = offset + 1;
      row.querySelector('select').setAttribute('aria-label', lang === 'ko' ? `${number}번째 검사 종류` : `Check ${number} type`);
      row.querySelector('input:not(.expected)').setAttribute('aria-label', lang === 'ko' ? `${number}번째 검사 주소` : `Check ${number} address`);
      row.querySelector('.expected').setAttribute('aria-label', lang === 'ko' ? `${number}번째 기대 HTTP 상태` : `Check ${number} expected HTTP status`);
      const remove = row.querySelector('.icon-button');
      remove.setAttribute('aria-label', lang === 'ko' ? `${number}번째 검사 삭제` : `Remove check ${number}`);
      remove.disabled = count === 1;
    });
    addTargetButton.disabled = count >= MAX_TARGETS;
    syncSampling();
  }

  function detachTargetRow(row) {
    targetRowDisposers.get(row)?.();
    targetRowDisposers.delete(row);
  }

  function bindTargetRow(row) {
    if (targetRowDisposers.has(row)) return;
    const select = row.querySelector('select');
    const input = row.querySelector('input:not(.expected)');
    const expected = row.querySelector('.expected');
    const removeButton = row.querySelector('.icon-button');
    row.querySelector('.expected-field').firstChild.data = lexLabel('ui.expected', lang);
    select.querySelector('[value="submission"]').textContent = lexLabel('ui.submission', lang);
    const sync = () => {
      input.placeholder = placeholders[select.value];
      expected.hidden = !['http', 'https'].includes(select.value);
      expected.disabled = expected.hidden;
      expected.closest('.expected-field').hidden = expected.hidden;
    };
    const disposers = [];
    try {
      disposers.push(listen(select, 'change', sync));
      disposers.push(listen(removeButton, 'click', () => {
        if (targetsEl.children.length <= 1 || !row.isConnected) return;
        const index = [...targetsEl.children].indexOf(row);
        detachTargetRow(row);
        row.remove();
        refreshTargetRows();
        protectTargets = true;
        invalidate('diagnostics');
        const count = targetsEl.children.length;
        announceTargets(lang === 'ko' ? `검사 ${count}개.` : `${count} ${count === 1 ? 'check' : 'checks'}.`);
        const survivors = [...targetsEl.children];
        const next = survivors[Math.min(index, survivors.length - 1)];
        next.querySelector(survivors.length === 1 ? 'input' : '.icon-button').focus();
      }));
    } catch (error) {
      for (const dispose of disposers.reverse()) dispose();
      throw error;
    }
    targetRowDisposers.set(row, () => { for (const dispose of disposers.reverse()) dispose(); });
    sync();
  }

  function createTargetRow(kind, address) {
    const row = doc.querySelector('#target-template').content.firstElementChild.cloneNode(true);
    row.querySelector('select').value = kind;
    row.querySelector('input:not(.expected)').value = address;
    return row;
  }

  // Admit the entire replacement before detaching a single editable row.
  function installTargetRows(rows, { replace = false } = {}) {
    const previous = replace ? [...targetsEl.children] : [];
    const retained = doc.querySelectorAll('*').length - (replace ? targetsEl.querySelectorAll('*').length : 0);
    const cost = rows.reduce((total, row) => total + 1 + row.querySelectorAll('*').length, 0);
    if (retained + cost > MAX_DOCUMENT_ELEMENTS || rows.length > MAX_TARGETS) return false;
    try {
      rows.forEach(bindTargetRow);
      if (replace) targetsEl.replaceChildren(...rows);
      else targetsEl.append(...rows);
    } catch (error) {
      rows.forEach(detachTargetRow);
      throw error;
    }
    previous.forEach(detachTargetRow);
    refreshTargetRows();
    return true;
  }

  function addTarget(kind = 'dns', address = '', { announce = true } = {}) {
    if (targetsEl.children.length >= MAX_TARGETS) {
      refreshTargetRows();
      if (announce) announceTargets(lang === 'ko' ? `검사는 최대 ${MAX_TARGETS}개까지 추가할 수 있습니다.` : `Up to ${MAX_TARGETS} checks allowed.`);
      return false;
    }
    const row = createTargetRow(kind, address);
    if (!installTargetRows([row])) {
      if (announce) announceTargets(lang === 'ko' ? '문서 요소 한도로 검사를 추가할 수 없습니다.' : 'Cannot add a check: document element limit reached.');
      return false;
    }
    if (announce) announceTargets(lang === 'ko' ? `검사 ${targetsEl.children.length}개. 최대 ${MAX_TARGETS}개입니다.` : `${targetsEl.children.length} checks. Maximum ${MAX_TARGETS}.`);
    if (addTargetButton.disabled && doc.activeElement === addTargetButton) row.querySelector('.icon-button').focus();
    return true;
  }
  // The helper is separate from the form. Only the editable rows are submitted.
  const presetHost = doc.querySelector('#preset-host');
  const presetHelp = doc.querySelector('#preset-help');
  function showPresetHint(key = 'preset.help') {
    if (key === 'preset.invalid') presetHost.setAttribute('aria-invalid', 'true');
    else presetHost.removeAttribute('aria-invalid');
    presetHelp.classList.toggle('attention', key !== 'preset.help');
    presetHelp.textContent = lexLabel(key, langFor(doc));
    if (key !== 'preset.help') presetHost.focus();
  }
  function applySymptomPreset(code) {
    const preset = SYMPTOM_PRESETS.find(p => p.code === code);
    if (!preset) return;
    const host = presetHost.value.trim();
    if (host && !isPresetHost(host)) return showPresetHint('preset.invalid');
    const lang = langFor(doc);
    const replacingWork = protectTargets || ['loading', 'ready'].includes(lanes.diagnostics.phase);
    if (replacingWork && !win.confirm(lexLabel('preset.replace', lang))) return;
    const authority = host.includes(':') ? `[${host}]` : host;
    const rows = preset.kinds.map(kind => {
      const address = host && ['http', 'https'].includes(kind) ? `${kind}://${authority}` : host;
      return createTargetRow(kind, address);
    });
    if (!installTargetRows(rows, { replace: true })) return showPresetHint('preset.limited');
    protectTargets = Boolean(host);
    presetHost.value = '';
    showPresetHint();
    invalidate('diagnostics');
    announceTargets(`${lexLabel('symptom_presets', lang)}: ${lexLabel('symptom.' + code, lang)}`);
    targetsEl.querySelector('input')?.focus();
  }
  function renderSymptomPresets() {
    const group = doc.querySelector('#symptom-presets');
    if (!group) return;
    const lang = langFor(doc);
    group.setAttribute('aria-label', lexLabel('symptom_presets', lang));
    group.querySelector('.preset-title').textContent = `${lexLabel('symptom_presets', lang)} · ${lexLabel('preset.host', lang)}`;
    showPresetHint();
    listen(presetHost, 'input', () => {
      if (presetHelp.classList.contains('attention')) showPresetHint();
    });
    group.querySelectorAll('[data-symptom]').forEach(button => button.remove());
    for (const preset of SYMPTOM_PRESETS) {
      const button = makeNode(doc, 'button', lexLabel(`symptom.${preset.code}`, lang), 'secondary');
      button.type = 'button';
      button.dataset.symptom = preset.code;
      listen(button, 'click', () => applySymptomPreset(preset.code));
      presetHelp.before(button);
    }
  }
  renderSymptomPresets();

  function collectTargets() {
    return [...targetsEl.children].map(row => {
      const kind = row.querySelector('select').value;
      const target = { kind, address: row.querySelector('input').value.trim() };
      if (kind !== 'traceroute') target.samples = samplesField.value;
      if (['http', 'https'].includes(kind)) target.expected_status = Number(row.querySelector('.expected').value);
      return target;
    });
  }

  // Cooperating tabs serialize the read/merge/write on secure origins. Keep
  // the snapshot guard for other writers and browsers without Web Locks.
  function withLabelLock(write) {
    const run = () => ownsLabelEditor() ? write() : undefined;
    if (!win.navigator?.locks?.request) return run();
    return win.navigator.locks.request(IP_LABEL_STORAGE_KEY, { signal: lifecycle.signal }, run);
  }

  function listenLabelWrite(selector, type, write) {
    const currentTarget = doc.querySelector(selector);
    listen(currentTarget, type, async event => {
      if (type === 'submit') event.preventDefault();
      const target = event.target, originView = activeView, editVersion = ipLabelEditVersion;
      if (type === 'click' && currentTarget !== target && !target.classList.contains('mapping-delete')) return;
      // Never submit a newer form draft or a detached row after waiting.
      const fields = [...(target.closest('form')?.elements || [target])];
      const values = fields.map(field => field.value);
      try {
        await withLabelLock(() => {
          if (!target.isConnected || fields.some((field, i) => field.value !== values[i])) return;
          write({ target, currentTarget, originView, editVersion });
        });
      } catch {
        if (ownsLabelEditor()) doc.querySelector(selector.startsWith('#topology-') ? '#topology-label-message' : '#ip-label-message').textContent = IP_LABEL_SAVE_FAILED;
      }
    });
  }

  function loadIPLabels() {
    let stored;
    try { stored = win.localStorage.getItem(IP_LABEL_STORAGE_KEY); }
    catch { return { labels: new Map(), invalid: 0, omitted: 0, readFailed: true }; }
    let normalized;
    try {
      const rows = JSON.parse(stored || '[]');
      normalized = normalizeIPLabelRows(rows);
    } catch (_) {
      normalized = { labels: new Map(), invalid: 1, omitted: 0 };
    }
    const snapshot = JSON.stringify([...normalized.labels.values()]);
    normalized.snapshot = stored;
    // A failed normalization write does not make successfully read data invalid.
    if (stored !== snapshot) {
      const failed = () => {
        normalized.storageFailed = true;
        if (ownsLabelEditor()) doc.querySelector('#ip-label-message').textContent = '라벨 정리 결과 저장에 실패했습니다. 기존 저장 데이터는 유지됩니다.';
      };
      try {
        withLabelLock(() => {
          if (win.localStorage.getItem(IP_LABEL_STORAGE_KEY) !== stored) return;
          win.localStorage.setItem(IP_LABEL_STORAGE_KEY, snapshot);
          normalized.snapshot = snapshot;
        })?.catch(failed);
      } catch { failed(); }
    }
    return normalized;
  }

  // Only merge independent additions. Never resurrect a deletion, normalize a
  // changed external file on save, or drop an existing label to meet the cap.
  function mergeLabelAdditions(candidate, stored) {
    let latest;
    try { latest = normalizeIPLabelRows(JSON.parse(stored)); } catch { return null; }
    if (JSON.stringify([...latest.labels.values()]) !== stored) return null;
    for (const [ip, row] of ipLabels) {
      const current = latest.labels.get(ip);
      if (!current || current.label !== row.label || current.note !== row.note) return null;
    }
    for (const [ip, row] of latest.labels) {
      if (ipLabels.has(ip)) continue;
      if (candidate.has(ip) || candidate.size >= LABEL_RECORDS) return null;
      candidate.set(ip, row);
    }
    return new Map(sortedLabelEntries(candidate));
  }

  function saveIPLabels(candidate) {
    if (!ownsLabelEditor()) return IP_LABEL_SAVE_FAILED;
    try {
      const storage = win.localStorage;
      const stored = storage.getItem(IP_LABEL_STORAGE_KEY);
      if (stored !== ipLabelLoadStatus.snapshot) {
        candidate = mergeLabelAdditions(candidate, stored);
        if (!candidate) return IP_LABEL_CONFLICT;
      }
      const encoded = JSON.stringify([...candidate.values()]);
      if (storage.getItem(IP_LABEL_STORAGE_KEY) !== stored) return IP_LABEL_CONFLICT;
      storage.setItem(IP_LABEL_STORAGE_KEY, encoded);
      ipLabelLoadStatus.snapshot = encoded;
    } catch { return IP_LABEL_SAVE_FAILED; }
    // Native Storage either commits the complete value or throws without changing it.
    // Publish the isolated candidate only after that durable-success boundary.
    ipLabels = candidate;
    // A later deliberate deletion must never be resurrected by an old draft.
    for (const ip of ipLabelDrafts.keys()) if (!candidate.has(ip)) ipLabelDrafts.delete(ip);
    return null;
  }

  function syncIPLabelRetryControls() {
    if (!ownsLabelEditor()) return;
    doc.querySelector('#ip-label-edit-retry').disabled = !ipLabelDrafts.size || ipLabelEditRetryBusy;
    doc.querySelector('#ip-label-import-retry').disabled = !ipLabelImport || ipLabelImport.busy;
  }

  function restoreIPLabelRetryFocus(button, restore) {
    if (!restore || !ownsLabelEditor() || activeView !== 'ip-labels') return;
    if (doc.activeElement !== button && doc.activeElement !== doc.body) return;
    const target = button.disabled ? doc.querySelector('#ip-label-title') : button;
    if (target !== button) target.tabIndex = -1;
    target.focus();
  }

  function retireIPLabelDrafts(ip, through) {
    const draft = ipLabelDrafts.get(ip);
    if (!draft) return;
    for (const field of Object.keys(draft)) {
      if (draft[field].version <= through) delete draft[field];
    }
    if (!Object.keys(draft).length) ipLabelDrafts.delete(ip);
  }

  function releaseIPLabelImport() {
    // A superseded text() may still settle, but its closure need not retain File.
    if (ipLabelImport) ipLabelImport.file = null;
    ipLabelImport = null;
  }

  function presentIPLabelMutation(originView, present) {
    // A renderer exception after setItem is a display failure, not a rollback.
    try { syncIPLabelRetryControls(); present(); refreshRenderedLabels(originView); return false; }
    catch { return true; }
  }

  // Never use the empty fallback from an unreadable store as an edit or import base.
  function ensureIPLabelsLoaded() {
    if (!ipLabelLoadStatus.readFailed) return true;
    const loaded = loadIPLabels();
    if (loaded.readFailed) return false;
    ipLabels = loaded.labels; ipLabelLoadStatus = loaded;
    return true;
  }

  function upsertIPLabels(rows, { manual = false, originView, editVersion, importBase }) {
    if (!ownsLabelEditor() || !ensureIPLabelsLoaded()) return { imported: 0, invalid: [], omitted: 0, reason: 'storage' };
    if (manual) {
      const row = rows[0] || {}; const ip = canonicalIPAddress(row.ip);
      const rawLabel = String(row.label ?? '').trim(); const rawNote = String(row.note ?? '').trim();
      if ([...rawLabel].length > LABEL || [...rawNote].length > NOTE) return { imported: 0, invalid: [], omitted: 0, reason: 'characters' };
      if (ip && !ipLabels.has(ip) && ipLabels.size >= LABEL_RECORDS) return { imported: 0, invalid: [], omitted: 1, reason: 'capacity' };
    }
    // Normalize the whole bounded file before admission so an existing-key update
    // cannot be discarded just because 500 new keys sort ahead of it.
    const incoming = normalizeIPLabelRows(rows, rows.length);
    // Each save replaces the map, retaining unchanged rows. Check under the
    // write lock, after file.text(), before committing any part of this import.
    if (importBase && importBase !== ipLabels) {
      for (const ip of incoming.labels.keys()) {
        if (importBase.get(ip) !== ipLabels.get(ip)) {
          return { imported: 0, reason: 'storage', error: '파일을 읽는 동안 같은 IP의 라벨이 변경되어 가져오지 않았습니다. 최신 목록을 확인한 뒤 다시 시도하세요.' };
        }
      }
    }
    const combined = new Map(ipLabels);
    const replaced = [];
    let imported = 0;
    incoming.labels.forEach((mapping, key) => {
      if (!combined.has(key) && combined.size >= LABEL_RECORDS) return;
      combined.set(key, mapping); replaced.push(key); imported++;
    });
    const capacityOmitted = incoming.labels.size - imported;
    const candidate = new Map(sortedLabelEntries(combined));
    const invalid = Array.from({ length: incoming.invalid }, () => 'invalid');
    const error = saveIPLabels(candidate);
    if (error) return { imported: 0, invalid: [], omitted: 0, reason: 'storage', error };
    // An explicit replacement supersedes only drafts known at submission.
    for (const ip of replaced) retireIPLabelDrafts(ip, editVersion);
    const presentationFailed = presentIPLabelMutation(originView, () => renderIPLabelTable());
    return { imported, invalid, omitted: incoming.omitted + capacityOmitted, presentationFailed };
  }

  function makeIPLabelRow(ownerDocument, row) {
    const draft = ipLabelDrafts.get(row.ip);
    const tr = ownerDocument.createElement('tr'); tr.dataset.ip = row.ip;
    const addressCell = ownerDocument.createElement('td'); const code = ownerDocument.createElement('code'); code.textContent = row.ip; addressCell.append(code);
    const editCell = (field, maximum, title) => {
      const cell = ownerDocument.createElement('td');
      const editor = ownerDocument.createElement('textarea');
      editor.rows = 1; editor.dataset.field = field; editor.maxLength = maximum;
      editor.value = draft?.[field]?.raw ?? row[field];
      editor.setAttribute('aria-label', `${row.ip} ${title}`);
      cell.append(editor);
      return cell;
    };
    const actionCell = ownerDocument.createElement('td'); const remove = ownerDocument.createElement('button'); remove.type = 'button'; remove.className = 'mapping-delete'; remove.textContent = '삭제'; actionCell.append(remove);
    tr.append(addressCell, editCell('label', LABEL, '표시 라벨'), editCell('note', NOTE, '설명'), actionCell);
    return tr;
  }

  function cancelIPLabelRender() {
    ipLabelRenderGeneration++;
    if (ipLabelRenderHandle !== undefined) {
      try { cancelLabelRender(ipLabelRenderHandle); } catch { /* generation ownership still cancels publication */ }
    }
    ipLabelRenderHandle = undefined;
  }

  function unmountIPLabelTable() {
    labelRefreshPending = false;
    const root = doc.querySelector('#ip-label-rows');
    cancelIPLabelRender();
    const owner = LABEL_ROOT_OWNERS.get(root);
    if (owner?.instance !== labelInstance) return;
    root.replaceChildren();
    doc.querySelector('#ip-labels-view').setAttribute('aria-busy', 'false');
    LABEL_ROOT_OWNERS.delete(root);
  }

  // A lock can settle between focus and change on the next field. Leave its
  // native input, selection and unfinished text intact until focus leaves.
  listen(doc.querySelector('#ip-label-rows'), 'focusout', event => {
    if (!labelRefreshPending || event.currentTarget.contains(event.relatedTarget)) return;
    win.queueMicrotask(() => {
      if (labelRefreshPending && ownsLabelEditor()) renderIPLabelTable();
    });
  });

  function renderIPLabelTable({ focusIndex } = {}) {
    if (!ownsLabelEditor()) return;
    if (activeView !== 'ip-labels') { unmountIPLabelTable(); return; }
    const root = doc.querySelector('#ip-label-rows'); if (!root) return;
    const focused = doc.activeElement;
    if (root.contains(focused) && focused.matches('[data-field]') && ipLabels.has(focused.closest('tr').dataset.ip)) {
      labelRefreshPending = true;
      return;
    }
    labelRefreshPending = false;
    const rows = [...ipLabels.values()];
    const previous = doc.querySelector('#ip-label-prev'); const next = doc.querySelector('#ip-label-next'); const status = doc.querySelector('#ip-label-page-status');
    cancelIPLabelRender();
    const generation = ipLabelRenderGeneration;
    const token = { instance: labelInstance, generation };
    LABEL_ROOT_OWNERS.set(root, token);
    const ownsRender = () => ownsLabelEditor() && generation === ipLabelRenderGeneration && LABEL_ROOT_OWNERS.get(root) === token;
    const view = doc.querySelector('#ip-labels-view');
    if (ipLabelRenderLimited) doc.querySelector('#ip-label-message').textContent = '';
    ipLabelRenderLimited = false;
    view.dataset.state = 'rendering'; view.setAttribute('aria-busy', 'true');
    root.replaceChildren(); let offset = 0;
    // Plan after removing the old page: hidden target controls still consume DOM.
    // Every label row has the same structure; measure it off-document rather than
    // relying on a row count that ignores the document-wide element budget.
    const sample = rows.length ? makeIPLabelRow(doc.implementation.createHTMLDocument(''), rows[0]) : null;
    const rowElements = sample ? 1 + sample.querySelectorAll('*').length : 1;
    const remainingElements = Math.max(0, MAX_DOCUMENT_ELEMENTS - doc.querySelectorAll('*').length);
    const pageSize = Math.max(1, Math.min(LABEL_PAGE, Math.floor(remainingElements / rowElements)));
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    ipLabelPage = Math.max(0, Math.min(ipLabelPage, pages - 1));
    const visible = rows.slice(ipLabelPage * pageSize, (ipLabelPage + 1) * pageSize);
    previous.disabled = ipLabelPage === 0; next.disabled = ipLabelPage >= pages - 1; status.textContent = `${ipLabelPage + 1} / ${pages}`;
    const finish = () => {
      if (!ownsRender()) return;
      view.dataset.state = 'ready'; view.setAttribute('aria-busy', 'false');
      if (Number.isInteger(focusIndex)) root.querySelectorAll('.mapping-delete')[Math.min(focusIndex, visible.length - 1)]?.focus();
    };
    const limit = () => {
      if (!ownsRender()) return;
      root.replaceChildren();
      previous.disabled = true; next.disabled = true; status.textContent = '표시 제한';
      ipLabelRenderLimited = true;
      view.dataset.state = 'render-limited'; view.setAttribute('aria-busy', 'false');
      doc.querySelector('#ip-label-message').textContent = '문서 요소 한도로 IP 라벨을 표시할 수 없습니다. 저장된 매핑은 유지됩니다.';
    };
    if (!visible.length) {
      const row = doc.createElement('tr'); const cell = doc.createElement('td'); cell.colSpan = 4; cell.className = 'empty-mapping'; cell.textContent = '등록된 IP 라벨이 없습니다.'; row.append(cell);
      if (doc.querySelectorAll('*').length + 2 > MAX_DOCUMENT_ELEMENTS) { limit(); return; }
      root.append(row); finish(); return;
    }
    const appendChunk = () => {
      ipLabelRenderHandle = undefined;
      if (!ownsRender()) return;
      const detachedDocument = doc.implementation.createHTMLDocument('');
      const staged = detachedDocument.createDocumentFragment();
      visible.slice(offset, offset + 10).forEach(row => staged.append(makeIPLabelRow(detachedDocument, row)));
      const insertionElements = staged.querySelectorAll('*').length;
      const fragment = doc.createDocumentFragment();
      for (const node of [...staged.childNodes]) fragment.append(doc.importNode(node, true));
      if (!ownsRender()) return;
      if (fragment.querySelectorAll('*').length !== insertionElements || doc.querySelectorAll('*').length + insertionElements > MAX_DOCUMENT_ELEMENTS) { limit(); return; }
      root.append(fragment); offset += 10;
      if (offset < visible.length) { ipLabelRenderHandle = scheduleIPLabelRender(appendChunk); return; }
      finish();
    };
    ipLabelRenderHandle = scheduleIPLabelRender(appendChunk);
  }

  function refreshRenderedLabels(originView) {
    // Only a pending edit carried into Geo can invalidate its mounted labels.
    // An event on a hidden editor must not schedule an unrelated map redraw.
    const enteredGeo = activeView === 'geo-map' && (originView === 'topology' || originView === 'ip-labels');
    if ((activeView === 'topology' || enteredGeo) && currentTopologyReport && currentTopologyModel && renderSource && lanes.topology.phase === 'ready') {
      startActiveTopologyRender(contextView);
    }
  }

  function populateTopologyLabelEditor(address) {
    const ip = canonicalIPAddress(address);
    if (!ip) return false;
    resetTopologyLabelEditorToIP();
    const mapping = ipLabels.get(ip);
    doc.querySelector('#topology-label-address').value = ip;
    doc.querySelector('#topology-label-name').value = mapping?.label || '';
    doc.querySelector('#topology-label-note').value = mapping?.note || '';
    doc.querySelector('#topology-label-delete').hidden = !mapping;
    doc.querySelector('#topology-label-name').focus();
    const message = doc.querySelector('#topology-label-message');
    message.textContent = mapping ? `${ip}의 기존 라벨을 불러왔습니다.` : `${ip}에 적용할 라벨을 입력해 주세요.`;
    message.className = 'mapping-message';
    return true;
  }

  function resetTopologyLabelEditorToIP() {
    doc.querySelector('#topology-label-subject-label').textContent = 'IP 주소';
    doc.querySelector('#topology-label-address').readOnly = false;
  }

  ipLabelRenderGeneration++;
  const loadedLabels = loadIPLabels(); ipLabels = loadedLabels.labels; ipLabelLoadStatus = loadedLabels;
  if (!targetsEl.children.length) {
    addTarget('dns', 'example.com', { announce: false }); addTarget('tcp', '1.1.1.1:443', { announce: false });
    addTarget('https', 'https://example.com', { announce: false }); addTarget('traceroute', 'example.com', { announce: false });
  } else {
    [...targetsEl.children].forEach(bindTargetRow);
    refreshTargetRows();
  }
  const lanes = { diagnostics: createRequestLane('diagnostics'), topology: createRequestLane('topology') };
  const active = new Map(); const laneBases = new Map(); const revisions = new Map(); const credentialIndeterminate = new Set(); let ownerSequence = 0;
  let activeView = viewFromHash(win.location.hash);
  let currentTopologyModel;
  let selectedNodeId = null;
  let contextView = null, selectedContextIP = null, contextLimited = false;
  let renderSource;
  let renderPhase = 'idle';
  let renderEmptyMessage = '';
  let finalTopologyPlan;
  const topologyViewState = { mode: '2d', transform: resetViewTransform() };
  const geoViewState = { mode: '2d' };
  let geoViewReport;
  for (const input of doc.querySelectorAll('input[name="topology-view-mode"]')) input.checked = input.value === topologyViewState.mode;
  doc.querySelector('#topology-view-status').textContent = '2D 그래프';
  let topologyResizeObserver = null;
  let topologyResizeObserved = false;
  let topologyResizeHandle = null;
  let pointerInteraction = null;
  const selectedScheduler = scheduler || (typeof win.requestAnimationFrame === 'function' && typeof win.cancelAnimationFrame === 'function'
    ? { schedule: callback => win.requestAnimationFrame(callback), cancel: handle => win.cancelAnimationFrame(handle) }
    : { schedule: callback => setTimer(callback, 0), cancel: handle => safeClearTimer(handle) });
  let renderCoordinator;
  renderCoordinator = new TopologyRenderCoordinator({
    document: doc,
    schedule: selectedScheduler.schedule.bind(selectedScheduler),
    cancelScheduled: selectedScheduler.cancel.bind(selectedScheduler),
    ownsRequest: (renderOwnerId, signature) => {
      const source = renderSource;
      if (!source || source.renderOwnerId !== renderOwnerId || source.signature !== signature) return false;
      const requestStillActive = ownsRequest(lanes.topology, source.requestOwnerId, signature);
      const readySourceStillCurrent = lanes.topology.phase === 'ready' && lanes.topology.result?.report === source.report && currentTopologyReport === source.report;
      return requestStillActive || readySourceStillCurrent;
    },
    onState: state => {
      if (!renderSource || state.ownerId !== renderSource.renderOwnerId || state.inputSignature !== renderSource.signature) return;
      const observedGeneration = renderSource.renderGeneration ?? 0;
      if (state.generation < observedGeneration) return;
      if (state.phase === 'rendering' || state.generation > observedGeneration) {
        renderSource.renderGeneration = state.generation;
        finalTopologyPlan = undefined;
      } else if (state.generation !== renderSource.renderGeneration) return;
      if (state.phase === 'ready' && state.plan) {
        finalTopologyPlan = { ownerId: state.ownerId, inputSignature: state.inputSignature, generation: state.generation, view: state.view, plan: state.plan };
        if (state.view === 'topology' && state.empty !== true && state.renderable !== false) scheduleTopologyResize();
      }
      renderEmptyMessage = state.empty === true ? state.emptyMessage : '';
      renderPhase = state.phase === 'error' ? 'render-error'
        : state.renderable === false ? 'render-limited'
          : state.empty === true ? 'render-empty' : state.phase;
      if (activeView === 'topology') renderTopologySummary();
      renderState('topology');
      if (contextLimited) announceContextLimit();
    }
  });
  const authKey = base => AUTH_PREFIX + encodeURIComponent(base);
  const authRevision = base => revisions.get(base) || 0;
  const tokenFor = base => { try { return win.sessionStorage.getItem(authKey(base)) || ''; } catch { return ''; } };
  const tlsInventory = createTLSInventory({ doc, win, lang, fetchImpl, setTimer, clearTimer,
    connection() {
      const base = canonicalAPIBase(apiAddress.value);
      const enabled = doc.querySelector('#public-auth-enabled').checked;
      const token = enabled ? tokenFor(base) : '';
      const url = new URL(base);
      if (enabled && (!token || credentialIndeterminate.has(base) ||
          (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw new Error('credential');
      return { base, token };
    }
  });
  const contextController = createIPContextController({ fetchImpl, clock, setTimer, clearTimer,
    onChange: state => contextView?.update(state),
    isCurrentOwner: captured => {
      if (!activeInstance || !contextView?.isActive() || !['topology','geo-map'].includes(activeView)) return false;
      const now = contextOwner();
      return now && now.report === captured.report && now.address === captured.address && now.apiBaseURL === captured.apiBaseURL && now.authRevision === captured.authRevision && now.token === captured.token;
    }
  });
  function contextOwner() {
    if (!currentTopologyReport || !selectedContextIP || lanes.topology.phase !== 'ready') return null;
    try {
      const input = readInput('topology');
      if (input.authEnabled && credentialIndeterminate.has(input.apiBaseURL)) return null;
      return { report: currentTopologyReport, address: selectedContextIP, apiBaseURL: input.apiBaseURL,
        authRevision: `${authRevision(input.apiBaseURL)}:${input.authEnabled}`, token: input.authEnabled ? tokenFor(input.apiBaseURL) : '' };
    } catch { return null; }
  }
  function announceContextLimit() {
    const status = doc.querySelector(activeView === 'geo-map' ? '#geo-render-status' : '#topology-view-status');
    status.textContent = '문서 요소 한도로 IP 추가 정보 컨트롤을 표시할 수 없습니다. 보고서는 유지됩니다. 공간을 확보한 후 다른 화면으로 이동했다가 돌아오세요.';
  }
  function unmountContext(clear = false) {
    contextController.cancel(); contextView?.destroy(); contextView = null; contextLimited = false;
    if (clear) { selectedContextIP = null; contextController.setOwner(null); }
  }
  function selectContextIP(address) {
    selectedContextIP = address;
    contextController.setOwner(contextOwner());
    contextView?.select(address); contextView?.update(contextController.getState());
  }
  function mountContext(model) {
    const geo = activeView === 'geo-map';
    const catalog = eligibleIPContextAddresses(currentTopologyReport, selectedTopologyTargets);
    const selectedNode = model.nodes.find(n => n.id === selectedNodeId);
    selectedContextIP = catalog.addresses.includes(selectedNode?.address) ? selectedNode.address
      : catalog.addresses.includes(selectedContextIP) ? selectedContextIP : catalog.addresses[0] || null;
    contextController.setOwner(contextOwner());
    contextView = mountIPContextView({ document: doc,
      parent: doc.querySelector(geo ? '#geo-map-view .report-panel' : '.topology-view-toolbar'), catalog, selectedAddress: selectedContextIP,
      isActive: () => activeInstance && activeView === (geo ? 'geo-map' : 'topology') && lanes.topology.phase === 'ready',
      redact: text => sanitizeCredentialReflection(text, contextOwner()?.token || ''),
      onSelect: address => {
        selectContextIP(address);
        selectedNodeId = model.nodes.find(n => canonicalIP(n.address) === address)?.id || null;
        // Use the existing Geo selected-node callback/detail path. No network,
        // no changes to immutable detailCache or the Canvas pointer gestures.
        if (geo) startActiveTopologyRender(contextView);
      },
      onQuery: address => { if (address === selectedContextIP) { contextController.setOwner(contextOwner()); void contextController.query(); } },
      onCancel: () => contextController.cancel(),
      onLimited: () => { contextLimited = true; announceContextLimit(); }
    });
    contextView?.update(contextController.getState());
  }
  function safeClearTimer(handle) {
    try { clearTimer(handle); return null; } catch (error) { return error; }
  }
  const ui = purpose => Object.fromEntries(Object.entries(PURPOSE_UI[purpose]).map(([key, selector]) => [key, doc.querySelector(selector)]));
  function filteredTopologyModel(model = currentTopologyModel) {
    if (!model) return null;
    const filtered = filterTopologyModel(model, selectedTopologyTargets, { showUnresponsive: showUnresponsiveTopologyNodes });
    return {
      ...filtered,
      nodes: filtered.nodes.map(node => {
        const address = typeof node.address === 'string' ? canonicalIPAddress(node.address) : '';
        const mapping = address ? ipLabels.get(address) : undefined;
        return mapping ? { ...node, display_label: mapping.label, display_note: mapping.note } : node;
      })
    };
  }
  function renderTopologySummary() {
    const root = doc.querySelector('#topology-result-summary');
    root.replaceChildren();
    if (!currentTopologyModel) return;
    const server = currentTopologyModel.serverStats;
    const line = makeNode(doc, 'p', undefined, 'compact-render-stats');
    const serverText = server
      ? `서버 ${server.nodes.displayed}/${server.nodes.total} 노드 · ${server.links.displayed}/${server.links.total} 링크 · ${server.routes.displayed}/${server.routes.total} 경로`
      : `레거시 변환 ${currentTopologyModel.nodes.length} 노드 · ${currentTopologyModel.links.length} 링크 · ${currentTopologyModel.routes.length} 경로`;
    const limited = currentTopologyModel.serverTruncation?.truncated || currentTopologyModel.adapterTruncation?.truncated ? ' · 제한 적용' : '';
    const owned = finalTopologyPlan && renderSource && finalTopologyPlan.ownerId === renderSource.renderOwnerId &&
      finalTopologyPlan.inputSignature === renderSource.signature && finalTopologyPlan.generation === renderSource.renderGeneration &&
      finalTopologyPlan.view === 'topology';
    const viewText = owned
      ? ['nodes', 'links', 'routes'].map((key, index) => {
        const label = ['노드', '링크', '경로'][index]; const stats = finalTopologyPlan.plan.viewStats[key];
        return `${label} ${stats.displayed}/${stats.total} (생략 ${stats.omitted})`;
      }).join(' · ')
      : '계획 중';
    const p = owned ? finalTopologyPlan.plan.presentation : null;
    const screen = p ? ` · 화면 노드 ${p.nodes.length} · 관측 링크 ${p.links.length} · 점선 구간 ${p.connectors.length}` : '';
    line.textContent = `${serverText} · 검증 원본 ${viewText}${screen}${limited}`;
    // The complete selector has priority; summary text needs no new element.
    if (doc.querySelectorAll('*').length < MAX_DOCUMENT_ELEMENTS) root.append(line);
    else root.textContent = line.textContent;
  }
  function clearTargetFilter(selector) {
    const filter = doc.querySelector(selector);
    if (TARGET_FILTER_OWNERS.get(filter) === targetFilterInstance) filter.replaceChildren();
  }
  function renderTopologyTargetFilter(results, restore = null) {
    const geo = activeView === 'geo-map';
    const filter = doc.querySelector(geo ? '#geo-target-filter' : '#topology-target-filter');
    if (TARGET_FILTER_OWNERS.get(filter) !== targetFilterInstance) return false;
    const active = restore || (() => {
      const element = doc.activeElement;
      if (!filter.contains(element)) return null;
      if (element.dataset.filterAction) return { selector: `[data-filter-action="${element.dataset.filterAction}"]` };
      if (element.matches('[data-toggle-unresponsive]')) return { selector: '[data-toggle-unresponsive]' };
      if (element.dataset.targetIndex !== undefined) return { selector: `[data-target-index="${element.dataset.targetIndex}"]` };
      return null;
    })();
    filter.replaceChildren();
    const heading = makeNode(doc, 'div'); heading.append(makeNode(doc, 'strong', geo ? '지도 점검대상 선택' : 'TRACE 경로 선택'), makeNode(doc, 'span', `${selectedTopologyTargets.size}/${results.length}개 표시`));
    const actions = makeNode(doc, 'div', undefined, 'target-filter-actions');
    for (const [action, text] of [['all', '전체 선택'], ['none', '전체 해제']]) { const button = makeNode(doc, 'button', text); button.type = 'button'; button.dataset.filterAction = action; actions.append(button); }
    if (!geo) {
      const unknown = makeNode(doc, 'label', undefined, 'unknown-node-toggle'); const unknownInput = makeNode(doc, 'input'); unknownInput.type = 'checkbox'; unknownInput.dataset.toggleUnresponsive = ''; unknownInput.checked = showUnresponsiveTopologyNodes; unknown.append(unknownInput, makeNode(doc, 'span', '응답없음 노드')); actions.append(unknown);
    }
    const toggles = makeNode(doc, 'div', undefined, 'target-toggles');
    results.forEach((result, index) => { const label = makeNode(doc, 'label'); label.style.setProperty('--route-color', routeColor(index)); const input = makeNode(doc, 'input'); input.type = 'checkbox'; input.dataset.targetIndex = String(index); input.checked = selectedTopologyTargets.has(index); label.append(input, makeNode(doc, 'i'), makeNode(doc, 'span', `R${index + 1} · ${result.address}`)); toggles.append(label); });
    const catalog = doc.createDocumentFragment();
    catalog.append(heading, actions, toggles);
    // Recount after removing only our predecessor catalog and view content.
    // Admit every control together; never publish a partial target inventory.
    if (doc.querySelectorAll('*').length + catalog.querySelectorAll('*').length > MAX_DOCUMENT_ELEMENTS) {
      filter.textContent = '문서 요소 한도로 점검대상 선택과 경로 화면을 표시할 수 없습니다. 보고서와 선택은 유지됩니다. 공간을 확보한 후 다른 화면으로 이동했다가 다시 돌아오세요.';
      return false;
    }
    filter.append(catalog);
    if (active?.selector) filter.querySelector(active.selector)?.focus();
    return true;
  }
  function resetGeoDetail() {
    doc.querySelector('#geo-node-detail').textContent = '위치가 있는 경로를 불러오세요.';
    doc.querySelector('#geo-map-message').textContent = '';
    doc.querySelector('#geo-page-status').textContent = '0개 위치';
    for (const id of ['geo-node-previous', 'geo-node-next', 'geo-page-previous', 'geo-page-next','geo-mode-2d','geo-mode-3d']) doc.getElementById(id).disabled = true;
  }
  function drawGeo({ canvas, geo, facts, list, isActive, selectedNodeId, onSelect, signal }) {
    if (!canvas) return undefined;
    if(geoViewReport!==currentTopologyReport){
      geoViewReport=currentTopologyReport;
      geoViewState.plane=null;geoViewState.globe=null;geoViewState.selectedNodeId=null;
    }
    return mountGeoMap({ canvas, geo, facts, list, isActive, selectedNodeId, onSelect, signal, win, scheduler: selectedScheduler,viewState:geoViewState,
      controls: { detail: doc.querySelector('#geo-node-detail'), previous: doc.querySelector('#geo-node-previous'), next: doc.querySelector('#geo-node-next'),
        pagePrevious: doc.querySelector('#geo-page-previous'), pageNext: doc.querySelector('#geo-page-next'), pageStatus: doc.querySelector('#geo-page-status'),
        message: doc.querySelector('#geo-map-message'), zoomIn: doc.querySelector('#geo-zoom-in'), zoomOut: doc.querySelector('#geo-zoom-out'), fit: doc.querySelector('#geo-fit'),
        mode2d:doc.querySelector('#geo-mode-2d'),mode3d:doc.querySelector('#geo-mode-3d'),hint:doc.querySelector('#geo-map-hint') } });
  }
  function startActiveTopologyRender(retainedContextView = null) {
    if (TARGET_FILTER_OWNERS.get(doc.querySelector(activeView === 'geo-map' ? '#geo-target-filter' : '#topology-target-filter')) !== targetFilterInstance) return;
    // A selection-only redraw keeps its exact current control/catalog alive.
    // Other callers still retire it; no deferred focus restoration can steal
    // focus from a later user action or successor view.
    const keepContext = activeView === 'geo-map' && retainedContextView !== null && retainedContextView === contextView;
    if (!keepContext) unmountContext();
    unmountDiagnosticsPresentation();
    unmountIPLabelTable();
    renderCoordinator.cancel('view-change');
    resetGeoDetail();
    doc.querySelector(activeView === 'geo-map' ? '#topology-result' : '#geo-map-result').replaceChildren();
    doc.querySelector(activeView === 'geo-map' ? '#topology-render-status' : '#geo-render-status').textContent = '';
    if (!currentTopologyReport || !currentTopologyModel || !renderSource || !['topology', 'geo-map'].includes(activeView)) {
      if (keepContext) unmountContext();
      renderPhase = 'idle';
      renderState('topology');
      return;
    }
    const geo = activeView === 'geo-map';
    if (geo) stopTopologyResizeObservation(); else ensureTopologyResizeObservation();
    clearTargetFilter(geo ? '#topology-target-filter' : '#geo-target-filter');
    doc.querySelector('#topology-result-summary').replaceChildren();
    const root = doc.querySelector(geo ? '#geo-map-result' : '#topology-result');
    const status = doc.querySelector(geo ? '#geo-render-status' : '#topology-render-status');
    renderPhase = 'rendering';
    finalTopologyPlan = undefined;
    if (!renderTopologyTargetFilter(currentTopologyReport.results || [])) {
      if (keepContext) unmountContext();
      root.replaceChildren();
      root.setAttribute('aria-busy', 'false');
      status.textContent = doc.querySelector(geo ? '#geo-target-filter' : '#topology-target-filter').textContent;
      renderPhase = 'render-limited';
      renderState('topology');
      return;
    }
    if (!geo) renderTopologySummary();
    const model = filteredTopologyModel();
    if (!model.nodes.some(node => node.id === selectedNodeId)) selectedNodeId = null;
    if (!keepContext) mountContext(model);
    renderCoordinator.start({
      ownerId: renderSource.renderOwnerId, inputSignature: renderSource.signature,
      view: geo ? 'geo' : 'topology', model, root, status,
      observationState: {
        selectedCount: selectedTopologyTargets.size,
        errorCodes: currentTopologyReport.results.filter((_, index) => selectedTopologyTargets.has(index)).map(result => result.error_code)
      },
      mode: topologyViewState.mode, transform: topologyViewState.transform,
      workspace: {
        selectedNodeId, onSelect: id => {
          selectedNodeId = id;
          const address = model.nodes.find(n => n.id === id)?.address;
          const eligible = eligibleIPContextAddresses(currentTopologyReport, selectedTopologyTargets).addresses;
          selectContextIP(eligible.includes(address) ? address : null);
        },
        tooltip: doc.querySelector('#topology-node-tooltip'),
        disposeHiddenViews() { doc.querySelector(geo ? '#topology-result' : '#geo-map-result').replaceChildren(); },
        drawGeo
      }
    });
    renderState('topology');
  }

  function updateTopologyView({ mode = topologyViewState.mode, transform = topologyViewState.transform, viewport, message } = {}) {
    if (!activeInstance || activeView !== 'topology' || !renderSource || !Number.isInteger(renderSource.renderGeneration)) return false;
    const changed = renderCoordinator.updateTopologyView({
      ownerId: renderSource.renderOwnerId,
      inputSignature: renderSource.signature,
      generation: renderSource.renderGeneration,
      mode, transform, ...(viewport ? { viewport } : {})
    });
    if (!changed) return false;
    topologyViewState.mode = mode;
    topologyViewState.transform = createViewTransform(transform);
    const status = doc.querySelector('#topology-view-status');
    status.textContent = message || `${mode === '3d' ? '3D' : '2D'} 그래프`;
    return true;
  }

  function measuredTopologyViewport() {
    const canvas = doc.querySelector('#topology-result canvas.topology-canvas');
    if (!canvas?.isConnected) return null;
    const rect = canvas.getBoundingClientRect();
    const rootRect = doc.querySelector('#topology-result').getBoundingClientRect();
    return normalizeViewport({
      width: rect.width || rootRect.width || canvas.clientWidth || 800,
      height: rect.height || canvas.clientHeight || Math.max(240, Math.round((rootRect.width || 800) * 0.55)),
      dpr: Number(win.devicePixelRatio) || 1
    });
  }

  function scheduleTopologyResize() {
    if (!activeInstance || activeView !== 'topology' || topologyResizeHandle !== null) return;
    topologyResizeHandle = selectedScheduler.schedule(() => {
      topologyResizeHandle = null;
      const viewport = measuredTopologyViewport();
      if (viewport) updateTopologyView({ viewport });
    });
  }
  function ensureTopologyResizeObservation() {
    if (!topologyResizeObserver || topologyResizeObserved) return;
    topologyResizeObserver.observe(doc.querySelector('#topology-result'));
    topologyResizeObserved = true;
  }
  function stopTopologyResizeObservation() {
    pointerInteraction = null;
    if (topologyResizeHandle !== null) {
      try { selectedScheduler.cancel(topologyResizeHandle); } catch { /* cleanup must continue */ }
      topologyResizeHandle = null;
    }
    if (topologyResizeObserver && topologyResizeObserved) {
      try { topologyResizeObserver.disconnect(); } catch { /* cleanup must continue */ }
      topologyResizeObserved = false;
    }
  }
  function disposeTopologyRender(reason = 'dispose', clearSource = false) {
    stopTopologyResizeObservation();
    renderCoordinator.cancel(reason);
    renderPhase = 'idle';
    doc.querySelector('#topology-result').replaceChildren(); doc.querySelector('#geo-map-result').replaceChildren();
    doc.querySelector('#topology-render-status').textContent = ''; doc.querySelector('#geo-render-status').textContent = '';
    if (clearSource) renderSource = undefined;
    if (clearSource) finalTopologyPlan = undefined;
  }
  function unmountDiagnosticsPresentation() {
    const analysis = doc.querySelector('#analysis-report');
    const state = FINDING_ACCORDIONS.get(analysis);
    if (state && state.checked === currentDiagnostics?.checked && state.isCurrent()) rememberFindingChecks(state);
    closeFindingPanel(state);
    FINDING_ACCORDIONS.delete(analysis);
    doc.querySelector('#summary').replaceChildren();
    doc.querySelector('#results').replaceChildren();
    analysis.replaceChildren(); analysis.hidden = true;
    doc.querySelector('#report-section').hidden = true;
  }
  function showLimitedDiagnosticsPresentation() {
    // Reuse static status/export controls: even zero spare elements is enough.
    // No unrelated document content is removed to manufacture report capacity.
    unmountDiagnosticsPresentation();
    diagnosticsRenderLimited = true;
    doc.querySelector('#report-section').hidden = false;
  }
  // A response may arrive while the user is preparing the next request.
  function canFocusResponse() {
    return !doc.activeElement?.closest('#symptom-presets, #connection-settings');
  }
  function presentOwnedDiagnostics({ report, sampleCounts, checked }, ownerId, signature) {
    const isCurrent = () => {
      const lane = lanes.diagnostics;
      return activeInstance && lane.inputSignature === signature &&
        (ownsRequest(lane, ownerId, signature) || (lane.phase === 'ready' && currentDiagnostics?.report === report &&
          lane.result?.report === report && lane.result.ownerId === ownerId && lane.result.inputSignature === signature));
    };
    if (!isCurrent()) return;
    diagnosticsPresentationOwnerCheck = isCurrent;
    try {
      const focusResult = lanes.diagnostics.phase === 'loading' && canFocusResponse();
      presentReport(doc, report, { isCurrent, focusResult, sampleCounts, checked });
      if (isCurrent()) diagnosticsRenderLimited = false;
    } catch (error) {
      if (!(error instanceof PresentationCapacityError)) throw error;
      if (isCurrent()) showLimitedDiagnosticsPresentation();
    }
  }
  function mountOwnedDiagnosticsPresentation() {
    if (!currentDiagnostics || lanes.diagnostics.phase !== 'ready') return;
    const result = lanes.diagnostics.result;
    try {
      presentOwnedDiagnostics(currentDiagnostics, result.ownerId, result.inputSignature);
      renderState('diagnostics');
    } catch (error) {
      // Capacity was handled separately. Unsupported semantics must never keep
      // an export-enabled ready lane merely because this is a view remount.
      invalidate('diagnostics'); publishError('diagnostics', error);
    }
  }
  function unmountInactiveTopologyPresentation() {
    disposeTopologyRender('view-change');
    doc.querySelector('#topology-result-summary').replaceChildren();
    clearTargetFilter('#topology-target-filter');
    clearTargetFilter('#geo-target-filter');
  }
  function readInput(purpose) {
    const common = { apiBaseURL: doc.querySelector('#api-base-url').value, authEnabled: doc.querySelector('#public-auth-enabled').checked };
    if (purpose === 'diagnostics') return canonicalDiagnosticsInput({ ...common, targets: collectTargets(), timeout_ms: doc.querySelector('#timeout').value });
    const addresses = doc.querySelector('#topology-targets').value.split(/[\r\n,]/).map(address => address.trim()).filter(Boolean);
    if (!addresses.length) throw new TypeError('invalid topology address');
    return canonicalTopologyInput({ ...common, addresses, attempts: doc.querySelector('#topology-attempts').value, timeout_ms: doc.querySelector('#topology-timeout').value });
  }
  function clearRequestAlert(purpose) {
    const alert = doc.querySelector('#request-alert');
    if (alert.dataset.purpose !== purpose) return;
    alert.hidden = true; alert.textContent = ''; delete alert.dataset.purpose;
  }
  function clearPurpose(purpose) {
    if (purpose === 'topology') unmountContext(true);
    clearRequestAlert(purpose);
    const elements = ui(purpose); elements.report.hidden = true; elements.download.disabled = true; elements.error.hidden = true;
    if (purpose === 'diagnostics') {
      unmountDiagnosticsPresentation(); currentDiagnostics = undefined; diagnosticsRenderLimited = false; diagnosticsPresentationOwnerCheck = undefined;
    } else {
      disposeTopologyRender('clear', true);
      doc.querySelector('#topology-result-summary').replaceChildren();
      clearTargetFilter('#topology-target-filter'); clearTargetFilter('#geo-target-filter');
      currentTopologyReport = undefined; currentTopologyModel = undefined; selectedTopologyTargets = new Set();
      geoViewReport=undefined;geoViewState.plane=null;geoViewState.globe=null;geoViewState.selectedNodeId=null;
      selectedNodeId = null;
      resetGeoDetail();
    }
  }
  function renderState(purpose) {
    const lane = lanes[purpose]; const elements = ui(purpose); const loading = lane.phase === 'loading';
    const rendering = purpose === 'topology' && renderPhase === 'rendering' && ['topology', 'geo-map'].includes(activeView);
    const renderStateName = purpose === 'diagnostics' && lane.phase === 'ready' && diagnosticsRenderLimited ? 'render-limited'
      : purpose === 'topology' && ['render-error', 'render-limited', 'render-empty'].includes(renderPhase) ? renderPhase : lane.phase;
    elements.workspace.dataset.state = renderStateName; elements.workspace.setAttribute('aria-busy', String(loading || rendering)); elements.cancel.hidden = !loading; elements.run.disabled = loading; elements.download.disabled = lane.phase !== 'ready';
    if (purpose === 'diagnostics') {
      doc.querySelector('#download-human').disabled = lane.phase !== 'ready';
      elements.run.firstChild.data = lexLabel(loading ? 'ui.running' : 'ui.run', lang);
      elements.message.textContent = lexLabel(`diagnostics.${renderStateName}`, lang);
      return;
    }
    elements.message.textContent = rendering
      ? '네트워크 응답 완료 · 화면을 표시하는 중입니다.'
      : renderStateName === 'render-error' ? '네트워크 응답은 완료했지만 화면 표시 중 오류가 발생했습니다. 원시 JSON 다운로드는 사용할 수 있습니다.'
        : renderStateName === 'render-limited' ? '문서 요소 한도로 토폴로지를 표시할 수 없습니다. 원시 JSON 다운로드는 사용할 수 있습니다.'
          : renderStateName === 'render-empty' ? renderEmptyMessage
            : { idle: '입력을 확인하고 실행해 주세요.', loading: '경로 분석 중입니다.', ready: '네트워크 응답과 화면 표시가 완료되었습니다.', error: '요청을 완료하지 못했습니다.', cancelled: CANCELLATION_MESSAGE }[lane.phase];
  }
  function publishError(purpose, error, { focus = true } = {}) {
    const normalized = normalizeRequestError(error); const alert = doc.querySelector('#request-alert');
    const retrySeconds = normalized.retryable && Number.isFinite(normalized.retryAt)
      ? Math.min(3600, Math.max(0, Math.ceil((normalized.retryAt - clock()) / 1000))) : 0;
    const actionKey = normalized.code === 'unauthorized' ? 'request.auth'
      : retrySeconds > 0 ? 'request.wait' : normalized.retryable ? 'request.retry' : 'request.check';
    const delay = lang === 'ko' ? `${retrySeconds}초` : `${retrySeconds} ${retrySeconds === 1 ? 'second' : 'seconds'}`;
    const action = lexLabel(actionKey, lang).replace('{delay}', delay);
    const message = `${normalized.message}\n${lexLabel('request.next', lang)}: ${action}`;
    ui(purpose).error.textContent = message; ui(purpose).error.hidden = false;
    alert.dataset.purpose = purpose; alert.textContent = `${lexLabel(`request.${purpose}`, lang)}: ${message}`;
    alert.hidden = false; doc.querySelector('#request-live').textContent = '';
    if (!focus) return;
    if (normalized.code === 'unauthorized') { doc.querySelector('#connection-settings').open = true; doc.querySelector('#bearer-token').focus(); } else alert.focus();
  }
  function invalidate(purpose) {
    if (!activeInstance) return false;
    const request = active.get(purpose);
    if (request) {
      safeClearTimer(request.timer);
      try { request.controller.abort('input-change'); }
      catch { /* Ownership invalidation remains authoritative. */ }
      finally { if (active.get(purpose) === request) active.delete(purpose); }
    }
    try { clearPurpose(purpose); } catch { /* Lane ownership must still be invalidated. */ }
    let signature = ''; try { const input = readInput(purpose); signature = inputSignature(purpose, input, authRevision(input.apiBaseURL)); } catch { /* invalid input remains idle */ }
    lanes[purpose] = transitionRequest(lanes[purpose], { type: 'INPUT_CHANGED', inputSignature: signature }); laneBases.delete(purpose); renderState(purpose);
  }
  function invalidateCredentialBase(apiBaseURL) {
    tlsInventory.reset();
    for (const purpose of ['diagnostics', 'topology']) {
      const request = active.get(purpose);
      let ownsBase = request ? request.apiBaseURL === apiBaseURL : laneBases.get(purpose) === apiBaseURL;
      if (!request && !laneBases.has(purpose)) {
        try { ownsBase = readInput(purpose).apiBaseURL === apiBaseURL; } catch { ownsBase = false; }
      }
      if (ownsBase) invalidate(purpose);
    }
  }
  function cancel(purpose, reason = 'user') {
    if (!activeInstance) return false;
    if (purpose === 'topology') contextController.cancel();
    const request = active.get(purpose); if (!request) return;
    const owner = { ownerId: request.ownerId, inputSignature: request.signature };
    // Retire the lane before abort callbacks can run or a stalled body can settle.
    active.delete(purpose); safeClearTimer(request.timer);
    try {
      if (!ownsRequest(lanes[purpose], request.ownerId, request.signature)) return;
      const expired = reason === 'timeout';
      lanes[purpose] = transitionRequest(lanes[purpose], expired
        ? { ...owner, type: 'REQUEST_FAILED', error: { name: 'AbortError', reason } }
        : { ...owner, type: 'REQUEST_CANCELLED', reason: reason === 'user' ? 'user' : 'navigation' });
      lanes[purpose] = transitionRequest(lanes[purpose], { ...owner, type: 'REQUEST_FINALIZED' });
      clearPurpose(purpose); renderState(purpose);
      if (expired) publishError(purpose, lanes[purpose].error, { focus: canFocusResponse() });
      else {
        doc.querySelector('#request-live').textContent = lexLabel('diagnostics.cancelled', lang);
        if (reason === 'user') ui(purpose).run.focus();
      }
    } finally { request.controller.abort(reason); }
  }
  async function start(purpose) {
    if (!activeInstance) return undefined;
    const draft = presetHost.value.trim();
    if (purpose === 'diagnostics' && draft) return showPresetHint(isPresetHost(draft) ? 'preset.pending' : 'preset.invalid');
    const previous = active.get(purpose); if (previous) { active.delete(purpose); safeClearTimer(previous.timer); previous.controller.abort('replaced'); }
    clearPurpose(purpose); let input;
    try { input = readInput(purpose); } catch (error) { lanes[purpose] = transitionRequest(lanes[purpose], { type: 'INPUT_CHANGED', inputSignature: '' }); renderState(purpose); publishError(purpose, { kind: 'http', code: 'invalid_input', message: error.message }); return; }
    const signature = inputSignature(purpose, input, authRevision(input.apiBaseURL)); const ownerId = `${purpose}:${++ownerSequence}`; const controller = new win.AbortController();
    const payload = purpose === 'diagnostics'
      ? { targets: input.targets.map(({ kind, address, expected_status, samples }) => ({
          kind, address, ...(expected_status ? { expected_status } : {}), ...(samples ? { samples } : {})
        })), timeout_ms: input.timeout_ms }
      : { targets: input.addresses.map(address => ({ kind: 'traceroute', address, attempts: input.attempts })), timeout_ms: input.timeout_ms, topology_mode: 'compact' };
    const startedAt = clock(); const total = clientTimeoutMS(payload);
    const deadline = monotonicClock() + total;
    const request = { ownerId, signature, apiBaseURL: input.apiBaseURL, controller, timer: null }; active.set(purpose, request); laneBases.set(purpose, input.apiBaseURL);
    const owns = () => activeInstance && active.get(purpose) === request && ownsRequest(lanes[purpose], ownerId, signature);
    const expire = () => { if (owns()) cancel(purpose, 'timeout'); };
    const live = () => {
      if (!owns()) return false;
      if (monotonicClock() < deadline) return true;
      expire(); return false;
    };
    lanes[purpose] = transitionRequest(lanes[purpose], { type: 'REQUEST_STARTED', ownerId, inputSignature: signature, startedAt }); renderState(purpose);
    doc.querySelector('#request-live').textContent = lexLabel(`${purpose}.started`, lang);
    try {
      if (input.authEnabled && credentialIndeterminate.has(input.apiBaseURL)) {
        throw { kind: 'http', code: 'credential_indeterminate', message: lexLabel('credential.unknown', lang), retryable: false };
      }
      const remaining = Math.max(0, total - Math.max(0, clock() - startedAt));
      if (remaining === 0) return expire();
      request.timer = setTimer(expire, remaining);
      if (!live()) return;
      const headers = { 'Content-Type': 'application/json' }; const token = input.authEnabled ? tokenFor(input.apiBaseURL) : '';
      if (token) { const url = new URL(input.apiBaseURL); if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)) throw { kind: 'http', code: 'insecure_auth', message: lexLabel('credential.insecure', lang), retryable: false }; headers.Authorization = `Bearer ${token}`; }
      const response = await fetchImpl(`${input.apiBaseURL}/api/v1/reports?geo_details=1`, { method: 'POST', headers, body: JSON.stringify(payload), signal: controller.signal });
      if (!live()) return;
      const body = await readResponseText(response, lang);
      if (!live()) return;
      const parsed = parseResponse(response, body, clock()); if (!parsed.ok) throw parsed.error;
      let report;
      try { report = sanitizeCredentialReflection(parsed.report, token); }
      catch { throw { kind: 'invalid-response', code: 'credential_reflection', message: 'The server response reflected an authorization credential.', retryable: false }; }
      let topologyModel;
      if (purpose === 'diagnostics') validatePresentationContract(report);
      if (purpose === 'topology') topologyModel = topologyModelFromReport(report);
      if (!live()) return;
      if (purpose === 'diagnostics') {
        if (activeView === 'diagnostics' && doc.querySelector('#ip-label-rows tr[data-ip]')) unmountIPLabelTable();
        const diagnostics = { report, sampleCounts: payload.targets.map(target => target.samples), checked: new Set() };
        presentOwnedDiagnostics(diagnostics, ownerId, signature);
        if (!live()) return;
        lanes[purpose] = transitionRequest(lanes[purpose], { type: 'REQUEST_SUCCEEDED', ownerId, inputSignature: signature, report, completedAt: clock() });
        currentDiagnostics = diagnostics;
      } else {
        lanes[purpose] = transitionRequest(lanes[purpose], { type: 'REQUEST_SUCCEEDED', ownerId, inputSignature: signature, report, completedAt: clock() });
        currentTopologyReport = report; currentTopologyModel = topologyModel; selectedNodeId = null;
        selectedTopologyTargets = new Set(report.results.map((_, index) => index)); showUnresponsiveTopologyNodes = true;
        renderSource = { requestOwnerId: ownerId, renderOwnerId: `topology-render:${report.id}:${signature}`, signature, report };
        ui(purpose).report.hidden = false;
        startActiveTopologyRender();
      }
      clearRequestAlert(purpose); renderState(purpose);
      doc.querySelector('#request-live').textContent = purpose === 'topology' ? lexLabel('topology.received', lang) : ui(purpose).message.textContent;
      // Align after the cancel button leaves the layout, not while loading.
      if (purpose === 'diagnostics' && activeView === purpose && doc.activeElement === doc.querySelector('#analysis-title')) {
        doc.querySelector('#report-section').scrollIntoView?.({ block: 'start' });
      }
    } catch (error) {
      if (!live()) return;
      lanes[purpose] = transitionRequest(lanes[purpose], { type: 'REQUEST_FAILED', ownerId, inputSignature: signature, error });
      clearPurpose(purpose); renderState(purpose);
      publishError(purpose, lanes[purpose].error, { focus: canFocusResponse() });
    } finally {
      if (activeInstance && active.get(purpose)?.ownerId === ownerId) {
        try { safeClearTimer(request.timer); }
        finally {
          active.delete(purpose);
          try { lanes[purpose] = transitionRequest(lanes[purpose], { type: 'REQUEST_FINALIZED', ownerId, inputSignature: signature }); }
          finally { renderState(purpose); }
        }
      }
    }
  }
  function applyCredential(clear = false) {
    let apiBaseURL;
    try {
      apiBaseURL = canonicalDiagnosticsInput({ apiBaseURL: doc.querySelector('#api-base-url').value, targets: [{ kind: 'dns', address: 'credential.invalid' }], timeout_ms: 5000 }).apiBaseURL;
    } catch (error) { publishError('diagnostics', { kind: 'http', code: 'invalid_input', message: error.message }); return; }
    const tokenInput = doc.querySelector('#bearer-token');
    const feedback = key => { doc.querySelector('#credential-status').textContent = lexLabel(key, lang); };
    const token = tokenInput.value.trim();
    if (!clear && !token) {
      feedback('credential.empty');
      tokenInput.focus();
      return;
    }
    let previous;
    try { previous = win.sessionStorage.getItem(authKey(apiBaseURL)); }
    catch {
      feedback('credential.failed');
      tokenInput.focus();
      return;
    }
    try {
      if (clear) win.sessionStorage.removeItem(authKey(apiBaseURL));
      else win.sessionStorage.setItem(authKey(apiBaseURL), token);
    } catch {
      feedback('credential.failed');
      tokenInput.focus();
      return;
    }
    let committed; let committedRead = false;
    try { committed = win.sessionStorage.getItem(authKey(apiBaseURL)); committedRead = true; }
    catch { /* Roll back below. */ }
    if (!committedRead || committed !== (clear ? null : token)) {
      let rollbackMutationFailed = false;
      try {
        if (previous === null) win.sessionStorage.removeItem(authKey(apiBaseURL));
        else win.sessionStorage.setItem(authKey(apiBaseURL), previous);
      } catch { rollbackMutationFailed = true; }
      let rollback; let rollbackRead = false;
      try { rollback = win.sessionStorage.getItem(authKey(apiBaseURL)); rollbackRead = true; }
      catch { /* The final state cannot be established. */ }
      if (!rollbackMutationFailed && rollbackRead && rollback === previous) {
        feedback('credential.failed');
        tokenInput.focus();
        return;
      }
      credentialIndeterminate.add(apiBaseURL);
      revisions.set(apiBaseURL, authRevision(apiBaseURL) + 1);
      feedback('credential.unknown');
      tokenInput.focus();
      invalidateCredentialBase(apiBaseURL);
      return;
    }
    credentialIndeterminate.delete(apiBaseURL);
    tokenInput.value = ''; revisions.set(apiBaseURL, authRevision(apiBaseURL) + 1);
    feedback(clear ? 'credential.cleared' : 'credential.applied');
    invalidateCredentialBase(apiBaseURL);
  }
  try {
    for (const purpose of ['diagnostics', 'topology']) { listen(ui(purpose).form, 'submit', event => { event.preventDefault(); start(purpose); }); listen(ui(purpose).cancel, 'click', () => cancel(purpose)); renderState(purpose); }
  listen(addTargetButton, 'click', () => {
    if (!addTarget()) return;
    protectTargets = true;
    invalidate('diagnostics');
  });
  for (const type of ['input', 'change']) listen(doc.querySelector('#check-form'), type, event => {
    if (targetsEl.contains(event.target)) protectTargets = true;
    if (event.target.matches('select')) syncSampling();
    invalidate('diagnostics');
  });
  listen(doc.querySelector('#topology-form'), 'input', () => invalidate('topology'));
  const invalidateConnection = () => { tlsInventory.reset(); invalidate('diagnostics'); invalidate('topology'); };
  listen(apiAddress, 'input', invalidateConnection);
  listen(doc.querySelector('#public-auth-enabled'), 'change', invalidateConnection);
  listen(doc.querySelector('#apply-bearer'), 'click', () => applyCredential(false)); listen(doc.querySelector('#clear-bearer'), 'click', () => applyCredential(true));
  const fullscreenStatus = doc.querySelector('#fullscreen-status');
  const fullscreenEntries = [
    { button: doc.querySelector('#topology-fullscreen'), target: doc.querySelector('#topology-report-section') },
    { button: doc.querySelector('#geo-map-fullscreen'), target: doc.querySelector('#geo-map-view') }
  ];
  let fullscreenInvoker = null; let fullscreenTarget = null; let fullscreenGeneration = 0;
  const ownsFullscreen = generation => activeInstance && !lifecycle.signal.aborted && generation === fullscreenGeneration;
  const announceFullscreen = (message, generation = fullscreenGeneration) => { if (ownsFullscreen(generation)) fullscreenStatus.textContent = message; };
  fullscreenEntries.forEach(entry => listen(entry.button, 'click', async () => {
    const generation = ++fullscreenGeneration;
    if (doc.fullscreenElement === entry.target) {
      if (typeof doc.exitFullscreen !== 'function') { announceFullscreen('전체 화면 종료를 지원하지 않습니다.', generation); return; }
      try {
        await doc.exitFullscreen();
        if (!ownsFullscreen(generation)) return;
      } catch { if (ownsFullscreen(generation)) announceFullscreen('전체 화면을 종료하지 못했습니다.', generation); }
      return;
    }
    if (typeof entry.target.requestFullscreen !== 'function') { announceFullscreen('이 브라우저는 전체 화면을 지원하지 않습니다.', generation); return; }
    fullscreenInvoker = entry.button; fullscreenTarget = entry.target;
    try {
      await entry.target.requestFullscreen();
      if (!ownsFullscreen(generation)) return;
    } catch {
      if (!ownsFullscreen(generation)) return;
      fullscreenTarget = null; entry.button.setAttribute('aria-pressed', 'false'); announceFullscreen('전체 화면을 시작하지 못했습니다.', generation);
    }
  }));
  listen(doc, 'fullscreenchange', () => {
    fullscreenEntries.forEach(entry => entry.button.setAttribute('aria-pressed', String(doc.fullscreenElement === entry.target)));
    if (doc.fullscreenElement) { fullscreenTarget = doc.fullscreenElement; announceFullscreen('전체 화면을 시작했습니다.'); }
    else if (fullscreenTarget) { const restore = fullscreenInvoker; fullscreenTarget = null; fullscreenInvoker = null; announceFullscreen('전체 화면을 종료했습니다.'); restore?.focus(); }
    scheduleTopologyResize();
  });
  function downloadOwned(purpose) {
    const lane = lanes[purpose]; if (lane.phase !== 'ready' || !lane.result?.report) return;
    const report = lane.result.report; const blob = new win.Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const link = doc.createElement('a'); link.href = win.URL.createObjectURL(blob); link.download = `${purpose === 'diagnostics' ? 'checknetwork' : 'checknetwork-topology'}-${report.id}.json`; link.click(); win.URL.revokeObjectURL(link.href);
  }
  listen(ui('diagnostics').download, 'click', () => downloadOwned('diagnostics'));
  listen(ui('topology').download, 'click', () => downloadOwned('topology'));
  listen(doc.querySelector('#download-human'), 'click', () => {
    const report = lanes.diagnostics.phase === 'ready' ? lanes.diagnostics.result?.report : null;
    if (!report || currentDiagnostics?.report !== report) return;
    const blob = new win.Blob([humanReport(report, sampleRows(report, currentDiagnostics.sampleCounts))], { type: 'text/markdown;charset=utf-8' }); const link = doc.createElement('a');
    link.href = win.URL.createObjectURL(blob); link.download = 'checknetwork-human-report.md'; link.click(); win.URL.revokeObjectURL(link.href);
  });
  const analysisRoot = doc.querySelector('#analysis-report');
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
      if (error instanceof PresentationCapacityError) {
        showLimitedDiagnosticsPresentation(); renderState('diagnostics');
        doc.querySelector('#request-live').textContent = lexLabel('diagnostics.render-limited', lang);
        doc.querySelector('#analysis-title').focus();
      } else {
        invalidate('diagnostics'); publishError('diagnostics', error);
      }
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
  for (const [view, selector] of [['topology', '#topology-target-filter'], ['geo-map', '#geo-target-filter']]) {
    const filter = doc.querySelector(selector);
    TARGET_FILTER_OWNERS.set(filter, targetFilterInstance);
    filter.replaceChildren();
    listen(filter, 'change', event => {
      if (TARGET_FILTER_OWNERS.get(filter) !== targetFilterInstance || activeView !== view || !currentTopologyReport || lanes.topology.phase !== 'ready') return;
      if (view === 'topology' && event.target.matches('input[type="checkbox"][data-toggle-unresponsive]')) showUnresponsiveTopologyNodes = event.target.checked;
      else {
        if (!event.target.matches('input[type="checkbox"][data-target-index]')) return;
        const token = event.target.dataset.targetIndex;
        const index = Number(token);
        if (!Number.isInteger(index) || String(index) !== token || index < 0 || index >= currentTopologyReport.results.length) return;
        if (event.target.checked) selectedTopologyTargets.add(index); else selectedTopologyTargets.delete(index);
      }
      startActiveTopologyRender();
    });
    listen(filter, 'click', event => {
      if (TARGET_FILTER_OWNERS.get(filter) !== targetFilterInstance || activeView !== view || !currentTopologyReport || lanes.topology.phase !== 'ready' || !event.target.matches('button[data-filter-action]')) return;
      const action = event.target.dataset.filterAction;
      if (action !== 'all' && action !== 'none') return;
      selectedTopologyTargets = action === 'all' ? new Set(currentTopologyReport.results.map((_, index) => index)) : new Set();
      startActiveTopologyRender();
    });
  }
  const topologyRoot = doc.querySelector('#topology-result');
  const topologyViewControls = doc.querySelector('#topology-view-controls');
  listen(topologyViewControls, 'change', event => {
    const mode = event.target.matches('input[name="topology-view-mode"]') ? event.target.value : '';
    if (mode !== '2d' && mode !== '3d') return;
    topologyViewState.mode = mode;
    doc.querySelector('#topology-view-status').textContent = `${mode === '3d' ? '3D' : '2D'} 그래프`;
    topologyViewState.transform = resetViewTransform();
    updateTopologyView({ mode, transform: topologyViewState.transform });
  });
  listen(doc.querySelector('#topology-view-reset'), 'click', () => {
    topologyViewState.transform = resetViewTransform();
    updateTopologyView({ transform: topologyViewState.transform, message: `${topologyViewState.mode === '3d' ? '3D' : '2D'} 그래프 보기를 초기화했습니다.` });
  });
  listen(topologyRoot, 'pointerdown', event => {
    const canvas = event.target.closest?.('canvas.topology-canvas');
    if (!canvas || event.button !== 0 || activeView !== 'topology') return;
    pointerInteraction = { canvas, x: event.clientX, y: event.clientY };
    try { canvas.setPointerCapture?.(event.pointerId); } catch { /* capture is an enhancement */ }
  });
  listen(topologyRoot, 'pointermove', event => {
    if (!pointerInteraction || event.target !== pointerInteraction.canvas || activeView !== 'topology') return;
    const dx = event.clientX - pointerInteraction.x; const dy = event.clientY - pointerInteraction.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return;
    const delta = topologyViewState.mode === '3d' ? { yaw: dx * 0.01, pitch: dy * 0.01 } : { panX: dx, panY: dy };
    const transform = updateViewTransform(topologyViewState.transform, delta);
    if (updateTopologyView({ transform })) {
      pointerInteraction.x = event.clientX; pointerInteraction.y = event.clientY;
      event.preventDefault();
    }
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(topologyRoot, type, event => {
    if (pointerInteraction?.canvas === event.target) pointerInteraction = null;
  });
  listen(topologyRoot, 'wheel', event => {
    if (!event.target.closest?.('canvas.topology-canvas') || activeView !== 'topology' || !Number.isFinite(event.deltaY) || event.deltaY === 0) return;
    const direction = event.deltaY < 0 ? 1 : -1;
    const transform = updateViewTransform(topologyViewState.transform, { zoom: direction * Math.max(0.05, topologyViewState.transform.zoom * 0.12) });
    if (updateTopologyView({ transform })) event.preventDefault();
  }, { passive: false });
  listen(topologyRoot, 'keydown', event => {
    if (!event.target.matches?.('canvas.topology-canvas') || activeView !== 'topology') return;
    let transform;
    if (event.key === 'Home') transform = resetViewTransform();
    else if (event.key === '+' || event.key === '=') transform = updateViewTransform(topologyViewState.transform, { zoom: Math.max(0.05, topologyViewState.transform.zoom * 0.12) });
    else if (event.key === '-') transform = updateViewTransform(topologyViewState.transform, { zoom: -Math.max(0.05, topologyViewState.transform.zoom * 0.12) });
    else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      const x = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      const y = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0;
      transform = topologyViewState.mode === '3d'
        ? updateViewTransform(topologyViewState.transform, { yaw: x * 0.12, pitch: y * 0.12 })
        : updateViewTransform(topologyViewState.transform, { panX: x * 24, panY: y * 24 });
    } else return;
    const message = event.key === 'Home' ? `${topologyViewState.mode === '3d' ? '3D' : '2D'} 그래프 보기를 초기화했습니다.` : undefined;
    if (updateTopologyView({ transform, message })) event.preventDefault();
  });
  listen(win, 'resize', scheduleTopologyResize);
  if (typeof win.ResizeObserver === 'function') {
    topologyResizeObserver = new win.ResizeObserver(() => scheduleTopologyResize());
  }
  const editTopologyNode = target => {
    const item = target.closest('.topology-node[data-label-address]');
    if (!item) return;
    populateTopologyLabelEditor(item.dataset.labelAddress);
  };
  listen(topologyRoot, 'click', event => editTopologyNode(event.target));
  function labelValidationMessage(result) {
    if (result.reason === 'storage') return result.error || IP_LABEL_SAVE_FAILED;
    if (result.reason === 'characters') return `표시 라벨은 ${LABEL}자, 설명은 ${NOTE}자 이하여야 합니다.`;
    if (result.reason === 'capacity') return `IP 라벨은 최대 ${LABEL_RECORDS}개까지 저장할 수 있습니다.`;
    return '올바른 IPv4/IPv6 주소와 라벨을 입력해 주세요.';
  }

  listenLabelWrite('#ip-label-form', 'submit', event => {
    const ip = doc.querySelector('#ip-label-address').value.trim();
    const result = upsertIPLabels([{ ip, label: doc.querySelector('#ip-label-name').value.trim(), note: doc.querySelector('#ip-label-note').value }], { manual: true, originView: event.originView, editVersion: event.editVersion });
    const message = doc.querySelector('#ip-label-message');
    message.textContent = result.presentationFailed ? IP_LABEL_PRESENTATION_FAILED : result.imported ? `${ip} 매핑을 저장했습니다.` : labelValidationMessage(result);
    if (result.imported) event.target.reset();
  });
  async function importIPLabelFile() {
    const pending = ipLabelImport;
    if (!ownsLabelEditor() || !pending || pending.busy) return;
    const originView = activeView, editVersion = ipLabelEditVersion;
    const button = doc.querySelector('#ip-label-import-retry'); const restoreFocus = doc.activeElement === button;
    const message = doc.querySelector('#ip-label-message');
    const ownsImport = () => ownsLabelEditor() && pending.generation === ipLabelImportGeneration;
    pending.busy = true;
    let persisted = false;
    try {
      syncIPLabelRetryControls();
      if (!ensureIPLabelsLoaded()) { message.textContent = IP_LABEL_SAVE_FAILED; return; }
      const importBase = ipLabels;
      const text = await pending.file.text();
      if (!ownsImport()) return;
      // Rebuild against the current committed mappings, not the failed candidate.
      const rows = parseIPLabelImport(text, pending.file.name);
      const result = await withLabelLock(() => ownsImport() && upsertIPLabels(rows, { originView, editVersion, importBase }));
      if (!ownsImport()) return;
      persisted = result.reason !== 'storage';
      if (!persisted) { message.textContent = result.error || IP_LABEL_SAVE_FAILED; return; }
      releaseIPLabelImport();
      doc.querySelector('#ip-label-import').value = '';
      message.textContent = result.presentationFailed ? IP_LABEL_PRESENTATION_FAILED : `${result.imported}개 매핑을 가져왔습니다. ${result.invalid.length}개 행은 유효하지 않아 제외했고 ${result.omitted}개 행은 한도를 초과하거나 중복되어 생략했습니다.`;
    } catch {
      if (ownsImport()) {
        if (persisted) releaseIPLabelImport();
        message.textContent = persisted ? IP_LABEL_PRESENTATION_FAILED : '파일을 가져오지 못했습니다.';
      }
    } finally {
      pending.busy = false;
      if (ownsImport()) { syncIPLabelRetryControls(); restoreIPLabelRetryFocus(button, restoreFocus); }
    }
  }
  listen(doc.querySelector('#ip-label-import'), 'change', event => {
    if (!ownsLabelEditor()) return;
    const file = event.target.files?.[0];
    if (file && ipLabelImport?.file === file && ipLabelImport.busy) return;
    const generation = ++ipLabelImportGeneration;
    releaseIPLabelImport();
    syncIPLabelRetryControls();
    if (!file) return;
    if (!Number.isFinite(file.size) || file.size < 0 || file.size > LABEL_FILE) {
      doc.querySelector('#ip-label-message').textContent = '파일 크기는 1 MiB 이하여야 합니다.'; return;
    }
    ipLabelImport = { file, generation, busy: false };
    void importIPLabelFile();
  });
  listen(doc.querySelector('#ip-label-import-retry'), 'click', () => { void importIPLabelFile(); });
  listenLabelWrite('#ip-label-edit-retry', 'click', event => {
    if (!ownsLabelEditor() || ipLabelEditRetryBusy || !ipLabelDrafts.size) return;
    const button = event.currentTarget; const restoreFocus = doc.activeElement === button;
    const message = doc.querySelector('#ip-label-message');
    ipLabelEditRetryBusy = true;
    try {
      syncIPLabelRetryControls();
      const candidate = new Map(ipLabels);
      for (const [ip, draft] of ipLabelDrafts) {
        const mapping = candidate.get(ip);
        if (!mapping) continue;
        const updated = { ...mapping };
        if (draft.label?.version <= event.editVersion) updated.label = truncateCharacters(draft.label.raw, LABEL);
        if (draft.note?.version <= event.editVersion) updated.note = truncateCharacters(draft.note.raw, NOTE);
        if (updated.label) candidate.set(ip, updated); else candidate.delete(ip);
      }
      const error = saveIPLabels(candidate);
      if (error) { message.textContent = error; return; }
      for (const ip of ipLabelDrafts.keys()) retireIPLabelDrafts(ip, event.editVersion);
      const presentationFailed = presentIPLabelMutation(event.originView, () => renderIPLabelTable());
      message.textContent = presentationFailed ? IP_LABEL_PRESENTATION_FAILED : '보관된 표 편집을 저장했습니다.';
    } finally {
      ipLabelEditRetryBusy = false;
      syncIPLabelRetryControls(); restoreIPLabelRetryFocus(button, restoreFocus);
    }
  });
  listen(doc.querySelector('#ip-label-rows'), 'change', async event => {
    if (!ownsLabelEditor() || ipLabelEditRetryBusy) return;
    const input = event.target, row = input.closest('tr[data-ip]'), originView = activeView;
    const ip = row?.dataset.ip, field = input.dataset.field;
    if (!ipLabels.has(ip) || row.parentElement !== event.currentTarget || !['label', 'note'].includes(field)) return;
    const maximum = field === 'label' ? LABEL : NOTE;
    const raw = input.value, message = doc.querySelector('#ip-label-message');
    // Bound UTF-16 allocation before counting admitted Unicode code points.
    if (raw.length > 2 * maximum || [...raw].length > maximum) { message.textContent = `표시 라벨은 ${LABEL}자, 설명은 ${NOTE}자 이하여야 합니다.`; return; }
    // Blur may be followed by navigation before the lock is granted. Retain
    // this field with its IP, not with the lifetime of the rendered page.
    const edit = { raw, version: ++ipLabelEditVersion };
    ipLabelDrafts.set(ip, { ...ipLabelDrafts.get(ip), [field]: edit });
    try {
      await withLabelLock(() => {
        const mapping = ipLabels.get(ip);
        const draft = ipLabelDrafts.get(ip);
        if (!mapping || draft?.[field] !== edit) return;
        const updated = { ...mapping, [field]: truncateCharacters(raw, maximum) };
        const candidate = new Map(ipLabels);
        if (updated.label) candidate.set(ip, updated); else candidate.delete(ip);
        const error = saveIPLabels(candidate);
        if (error) { syncIPLabelRetryControls(); message.textContent = error; return; }
        delete draft[field];
        if (!Object.keys(draft).length) ipLabelDrafts.delete(ip);
        const presentationFailed = presentIPLabelMutation(originView, () => {
          if (!input.isConnected) { renderIPLabelTable(); return; }
          if (input.value === raw) input.value = updated[field];
          if (!updated.label || ipLabels !== candidate) renderIPLabelTable({ focusIndex: [...row.parentElement.children].indexOf(row) });
        });
        message.textContent = presentationFailed ? IP_LABEL_PRESENTATION_FAILED : updated.label ? `${ip} 매핑을 저장했습니다.` : `${ip} 라벨을 삭제했습니다.`;
      });
    } catch {
      if (ownsLabelEditor()) { syncIPLabelRetryControls(); message.textContent = IP_LABEL_SAVE_FAILED; }
    }
  });
  listenLabelWrite('#ip-label-rows', 'click', event => {
    if (!ownsLabelEditor() || ipLabelEditRetryBusy) return;
    if (!event.target.classList.contains('mapping-delete')) return; const row = event.target.closest('tr[data-ip]');
    if (!row || row.parentElement !== event.currentTarget || !ipLabels.has(row.dataset.ip)) return;
    const candidate = new Map(ipLabels); candidate.delete(row.dataset.ip);
    const message = doc.querySelector('#ip-label-message');
    const error = saveIPLabels(candidate);
    if (error) { message.textContent = error; return; }
    const presentationFailed = presentIPLabelMutation(event.originView, () => renderIPLabelTable({ focusIndex: [...row.parentElement.children].indexOf(row) }));
    message.textContent = presentationFailed ? IP_LABEL_PRESENTATION_FAILED : `${row.dataset.ip} 라벨을 삭제했습니다.`;
  });
  listen(doc.querySelector('#ip-label-prev'), 'click', () => { if (ownsLabelEditor() && ipLabelPage > 0) { ipLabelPage--; renderIPLabelTable(); } });
  listen(doc.querySelector('#ip-label-next'), 'click', event => { if (ownsLabelEditor() && !event.currentTarget.disabled) { ipLabelPage++; renderIPLabelTable(); } });
  listen(doc.querySelector('#topology-label-address'), 'change', event => {
    if (!ownsLabelEditor()) return;
    resetTopologyLabelEditorToIP();
    const ip = event.target.value.trim();
    if (isIPAddress(ip)) populateTopologyLabelEditor(ip);
  });
  listenLabelWrite('#topology-label-form', 'submit', ({ originView, editVersion }) => {
    const label = doc.querySelector('#topology-label-name').value.trim();
    const note = doc.querySelector('#topology-label-note').value.trim();
    const message = doc.querySelector('#topology-label-message');
    const ip = doc.querySelector('#topology-label-address').value.trim();
    const result = upsertIPLabels([{ ip, label, note }], { manual: true, originView, editVersion });
    if (!result.imported) { message.textContent = labelValidationMessage(result); message.className = 'mapping-message failure'; return; }
    message.textContent = result.presentationFailed ? IP_LABEL_PRESENTATION_FAILED : `${ip} 라벨을 저장하고 토폴로지에 반영했습니다.`; message.className = result.presentationFailed ? 'mapping-message' : 'mapping-message healthy'; doc.querySelector('#topology-label-delete').hidden = false;
  });
  listenLabelWrite('#topology-label-delete', 'click', ({ originView }) => {
    if (!ownsLabelEditor()) return;
    const subject = doc.querySelector('#topology-label-address').value.trim();
    const candidate = new Map(ipLabels); const removed = candidate.delete(canonicalIPAddress(subject));
    if (!removed) return;
    const message = doc.querySelector('#topology-label-message');
    const error = saveIPLabels(candidate);
    if (error) { message.textContent = error; message.className = 'mapping-message failure'; return; }
    const presentationFailed = presentIPLabelMutation(originView, () => {
      doc.querySelector('#topology-label-name').value = ''; doc.querySelector('#topology-label-note').value = ''; doc.querySelector('#topology-label-delete').hidden = true;
      renderIPLabelTable();
    });
    message.textContent = presentationFailed ? IP_LABEL_PRESENTATION_FAILED : `${subject} 라벨을 삭제했습니다.`; message.className = presentationFailed ? 'mapping-message' : 'mapping-message healthy';
  });

  // IP 공통 구간: 여러 주소를 family별로 그룹화해 모든 주소가 공유하는 가장 긴
  // 접두(CIDR·범위)를 계산한다. 순수 계산은 common-prefix.js에서 수행하고 여기는
  // 표시만 담당하며, XSS 방지를 위해 요소는 createElement/textContent로만 구성한다.
  const FAMILY_LABEL = { v4: 'IPv4', v6: 'IPv6' };
  function splitAddressList(text) {
    return String(text ?? '').split(/[\n\r\t ,;]+/).map(value => value.trim()).filter(Boolean);
  }
  function renderCommonPrefix() {
    const inputEl = doc.querySelector('#common-prefix-input');
    const rawInput = String(inputEl.value ?? '');
    const emptyEl = doc.querySelector('#common-prefix-empty');
    const reportSection = doc.querySelector('#common-prefix-report-section');
    const summaryEl = doc.querySelector('#common-prefix-summary');
    const resultRoot = doc.querySelector('#common-prefix-result');
    if (rawInput.length > COMMON_MAX_INPUT_CHARS) {
      emptyEl.textContent = `입력은 최대 ${COMMON_MAX_INPUT_CHARS}자까지 분석할 수 있습니다.`;
      emptyEl.hidden = false; reportSection.hidden = true; resultRoot.replaceChildren();
      return;
    }
    emptyEl.textContent = '분석할 IP 주소를 넣고 공통 구간을 확인해 보세요.';
    const list = splitAddressList(rawInput);
    if (list.length === 0) {
      emptyEl.hidden = false; reportSection.hidden = true; resultRoot.replaceChildren();
      return;
    }
    emptyEl.hidden = true; reportSection.hidden = false;
    const analysis = commonPrefix(list); // family별 그룹 + 생략/한도 보고
    summaryEl.textContent = [
      `입력 ${analysis.totalInput}개 · 분석 ${analysis.analyzed}개`,
      analysis.truncated ? `${COMMON_MAX_ADDRESSES}개 초과분은 생략` : null,
      analysis.skipped.length ? `무효 주소 ${analysis.skipped.length}개 제외` : null
    ].filter(Boolean).join(' · ');

    resultRoot.replaceChildren(); // 이전 결과를 완전히 교체해 누적/오래된 DOM 방지
    if (analysis.groups.length === 0) {
      const note = doc.createElement('p'); note.className = 'common-prefix-note';
      note.textContent = `입력한 주소 중 유효한 IPv4/IPv6 주소를 찾지 못했습니다. ${analysis.skipped.map(s => s.raw).join(', ')}`;
      resultRoot.append(note); return;
    }

    for (const group of analysis.groups) {
      const card = doc.createElement('article'); card.className = 'common-prefix-card';
      const head = doc.createElement('header'); head.className = 'common-prefix-card-head';
      const familyTag = doc.createElement('span'); familyTag.className = `common-family common-${group.family}`;
      familyTag.textContent = FAMILY_LABEL[group.family] ?? group.family;
      const countLabel = doc.createElement('span'); countLabel.className = 'common-count';
      countLabel.textContent = `${group.count}개 주소`;
      head.append(familyTag, countLabel); card.append(head);

      if (group.alone) {
        // 같은 family 주소가 하나뿐이면 비교 대상이 없어 공통 구간을 계산하지 않는다.
        const body = doc.createElement('p'); body.className = 'common-prefix-note';
        body.textContent = `비교할 ${FAMILY_LABEL[group.family]} 주소가 1개라 공통 구간을 계산할 수 없습니다.`;
        card.append(body); resultRoot.append(card); continue;
      }

      const dl = doc.createElement('dl'); dl.className = 'common-prefix-metrics';
      const metric = (term, value) => {
        const row = doc.createElement('div'); row.className = 'common-metric';
        const dt = doc.createElement('dt'); dt.textContent = term;
        const dd = doc.createElement('dd'); dd.textContent = String(value); dd.className = 'common-value';
        row.append(dt, dd); return row;
      };
      dl.append(
        metric('공유 비트', `${group.sharedBits}비트`),
        metric('CIDR', group.cidr),
        metric('주소 범위', `${group.rangeFirst} ~ ${group.rangeLast}`)
      );
      card.append(dl);

      if (group.firstDiffBit !== null) {
        const note = doc.createElement('p'); note.className = 'common-prefix-note';
        note.textContent = `첫 다름 비트: MSB 기준 ${group.firstDiffBit}번째에서 주소들이 갈라집니다.`;
        card.append(note);
      }

      const memberList = doc.createElement('ul'); memberList.className = 'common-members';
      memberList.setAttribute('aria-label', `${FAMILY_LABEL[group.family]} 비교 대상`);
      for (const member of group.members) {
        const li = doc.createElement('li'); li.textContent = member.canonical; memberList.append(li);
      }
      card.append(memberList); resultRoot.append(card);
    }

    // 생략된 무효 주소가 있으면 사유를 함께 보여줘 입력을 바로잡게 한다.
    if (analysis.skipped.length) {
      const skipped = doc.createElement('p'); skipped.className = 'common-prefix-skipped';
      skipped.textContent = `무효로 제외됨: ${analysis.skipped.map(s => s.raw).join(', ')}`;
      resultRoot.append(skipped);
    }
  }
  listen(doc.querySelector('#common-prefix-form'), 'submit', event => {
    event.preventDefault(); renderCommonPrefix();
  });

  const switchView = (target, { focus = false } = {}) => {
    const previousView = activeView;
    if (previousView !== target) unmountContext();
    if (previousView === 'diagnostics' && target !== 'diagnostics') cancel('diagnostics', 'navigation');
    if (previousView === 'topology' && target !== 'topology') cancel('topology', 'navigation');
    if (previousView === 'tls-expiry' && target !== previousView) tlsInventory.unmount();
    activeView = activateView(doc, target);
    if (previousView !== activeView) {
      if (activeView !== 'diagnostics') unmountDiagnosticsPresentation();
      if (activeView !== 'ip-labels') unmountIPLabelTable();
      if (!['topology', 'geo-map'].includes(activeView)) unmountInactiveTopologyPresentation();
      if (['topology', 'geo-map'].includes(activeView) && currentTopologyReport && lanes.topology.phase === 'ready') startActiveTopologyRender();
      else if (activeView === 'ip-labels') renderIPLabelTable();
      else if (activeView === 'diagnostics') mountOwnedDiagnosticsPresentation();
    }
    if (activeView === 'tls-expiry') tlsInventory.mount();
    if (focus) {
      const heading = doc.querySelector(`#${activeView}-view h2`);
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    }
  };
  doc.querySelectorAll('[data-view-link]').forEach(link => listen(link, 'click', event => {
    event.preventDefault(); const target = link.dataset.viewLink; switchView(target, { focus: true }); win.location.hash = `#${target}`;
  }));
  listen(win, 'hashchange', () => switchView(viewFromHash(win.location.hash), { focus: true }));
  listen(win, 'beforeunload', () => {
    tlsInventory.stop();
    unmountContext(true);
    for (const purpose of [...active.keys()]) cancel(purpose, 'beforeunload');
    disposeTopologyRender('beforeunload', true);
  });
  const labelMessage = doc.querySelector('#ip-label-message');
  if (ipLabelLoadStatus.readFailed) labelMessage.textContent = '저장된 라벨 읽기에 실패했습니다. 기존 저장 데이터는 변경하지 않았습니다. 브라우저 저장 권한을 확인한 후 다시 시도해 주세요.';
  else if (!ipLabelLoadStatus.storageFailed && (ipLabelLoadStatus.invalid || ipLabelLoadStatus.omitted)) labelMessage.textContent = `저장된 라벨을 정리했습니다. ${ipLabelLoadStatus.invalid}개는 유효하지 않아 제외했고 ${ipLabelLoadStatus.omitted}개는 중복 또는 한도 초과로 생략했습니다.`;
  syncIPLabelRetryControls();
  renderIPLabelTable(); switchView(viewFromHash(win.location.hash), { focus: Boolean(win.location.hash) });
  } catch (error) {
    destroy();
    throw error;
  }
  const getState = () => ({ diagnostics: lanes.diagnostics, topology: lanes.topology });
  function destroy() {
    if (!activeInstance) return false;
    tlsInventory.destroy();
    contextController.destroy(); contextView?.destroy(); contextView = null;
    ipLabelDrafts.clear(); releaseIPLabelImport(); ipLabelEditRetryBusy = false;
    syncIPLabelRetryControls();
    if (LABEL_EDITOR_OWNERS.get(labelEditor) === labelInstance) LABEL_EDITOR_OWNERS.delete(labelEditor);
    const analysis = doc.querySelector('#analysis-report');
    const findingState = FINDING_ACCORDIONS.get(analysis);
    if (diagnosticsPresentationOwnerCheck && findingState?.isCurrent === diagnosticsPresentationOwnerCheck) {
      closeFindingPanel(findingState); FINDING_ACCORDIONS.delete(analysis);
    }
    diagnosticsPresentationOwnerCheck = undefined;
    activeInstance = false;
    ipLabelImportGeneration++;
    lifecycle.abort('destroy');
    stopTopologyResizeObservation();
    topologyResizeObserver = null;
    for (const remove of [...listeners].reverse()) { try { remove(); } catch { /* best-effort listener cleanup */ } }
    for (const request of active.values()) {
      safeClearTimer(request.timer);
      try { request.controller.abort('destroy'); } catch { /* best-effort request cleanup */ }
    }
    active.clear();
    unmountIPLabelTable();
    try { renderCoordinator?.dispose(); } catch { /* scheduler cleanup must not break destruction */ }
    clearTargetFilter('#topology-target-filter');
    clearTargetFilter('#geo-target-filter');
    renderSource = undefined; currentDiagnostics = undefined; currentTopologyReport = undefined; currentTopologyModel = undefined;
    geoViewReport=undefined;geoViewState.plane=null;geoViewState.globe=null;geoViewState.selectedNodeId=null;
    return true;
  }
  return { start, cancel, invalidate, destroy, getState, getOwnedReport: purpose => activeInstance && lanes[purpose]?.phase === 'ready' ? lanes[purpose].result?.report : null };
}

export function bootstrap(dependencies) { return createApp(dependencies); }
export { parseIPLabelImport, isIPAddress, viewFromHash, activateView };

if (globalThis.document?.querySelector('#check-form') && globalThis.window) bootstrap({ document: globalThis.document, window: globalThis.window });
