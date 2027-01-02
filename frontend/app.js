import {
  createRequestLane, canonicalDiagnosticsInput, canonicalTopologyInput, inputSignature,
  canonicalAPIBase,
  transitionRequest, ownsRequest, clientTimeoutMS, normalizeRequestError, parseResponse, readSavedReport, SCHEMA_LIMITS, AGGREGATE_LIMITS, createIPContextController
} from './state.js';
import {
  canonicalIP, topologyModelFromReport, filterTopologyModel,
  LABEL_FILE, LABEL_RECORDS, LABEL_PAGE, LABEL, NOTE, DOCUMENT as MAX_DOCUMENT_ELEMENTS
} from './topology-model.js';
import { mountGeoMap } from './geo-map.js';
import { TopologyRenderCoordinator } from './topology-renderer.js';
import { createViewTransform, resetViewTransform, updateViewTransform, normalizeViewport, routeColor } from './topology-visualizer.js';
import { commonPrefix, COMMON_MAX_ADDRESSES, COMMON_MAX_INPUT_CHARS } from './common-prefix.js';
import { label as lexLabel, SYMPTOM_PRESETS } from './lexicon.js';
import { canonicalIPAddress, sortedLabelEntries, truncateCharacters, parseIPLabelImport, normalizeIPLabelRows, isIPAddress } from './ip-labels.js';
import { eligibleIPContextAddresses, mountIPContextView } from './ip-context-view.js';
import { createTLSInventory } from './tls-inventory.js';
import { makeNode, langFor, readResponseText } from './ui-helpers.js';
import {
  compareReports, exportReport, listenForFindings, presentReport, PresentationCapacityError,
  releaseFindings, validatePresentationContract
} from './diagnostics.js';

export { normalizeIPLabelRows, eligibleIPContextAddresses, mountIPContextView, presentReport };
export {
  PRESENTATION_SEMANTIC_KEYS, SERVER_GREETING_SCOPE, FINDING_PRESENTATION_REGISTRY,
  EVIDENCE_SIGNAL_PRESENTATION_REGISTRY, COVERAGE_SIGNAL_PRESENTATION_REGISTRY, COVERAGE_CODE_PRESENTATION_REGISTRY
} from './diagnostics.js';

// Decorative paths only. Protocol previews come from the same definitions as the editable rows.
const PRESET_ICONS = {
  website: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M3 12h18M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z',
  mail: 'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM3 6l9 7 9-7',
  ssh: 'M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM6 9l3 3-3 3m6 0h5',
  slow: 'M3 18a10 10 0 1 1 18 0H3ZM12 14l5-6M6 13h1m5-7v1m5 6h1'
};

function localizeDiagnostics(doc, lang) {
  doc.documentElement.lang = lang;
  for (const view of doc.querySelectorAll('[data-view]:not([data-view="diagnostics"])')) view.lang = 'ko';
  doc.querySelector('#fullscreen-status').lang = 'ko';
  doc.querySelector('#topology-error').lang = lang;
  const nav = doc.querySelector('.main-nav');
  nav.setAttribute('aria-label', lexLabel('nav.title', lang));
  for (const link of nav.querySelectorAll('[data-view-link]')) {
    link.title = lexLabel(`nav.${link.dataset.viewLink}`, lang);
    link.setAttribute('aria-label', link.title);
    link.replaceChildren(link.querySelector('svg'), link.title);
  }
  for (const element of doc.querySelectorAll('[data-ui]')) {
    // Replace only the caption, never a nested form control or its current value.
    const caption = [...element.childNodes].find(node => node.nodeType === 3 && node.data.trim());
    if (caption) caption.data = lexLabel(`ui.${element.dataset.ui}`, lang);
  }
}

function bindConsole(doc, win, listen, lang) {
  const rail = doc.querySelector('#sidebar-toggle');
  const theme = doc.querySelector('#theme-toggle');
  const key = 'checknetwork.theme.v1';
  function showSidebar(expanded) {
    rail.setAttribute('aria-expanded', String(expanded));
    rail.title = lexLabel(expanded ? 'nav.collapse' : 'nav.expand', lang);
    rail.setAttribute('aria-label', rail.title);
    rail.textContent = rail.title;
  }
  function showTheme(dark) {
    doc.documentElement.dataset.theme = dark ? 'dark' : 'light';
    theme.setAttribute('aria-pressed', String(dark));
  }
  theme.title = lexLabel('ui.dark_mode', lang);
  theme.setAttribute('aria-label', theme.title);
  let dark = false;
  try { dark = win.localStorage.getItem(key) === 'dark'; } catch { /* Storage is optional. */ }
  showTheme(dark);
  showSidebar(true);
  listen(rail, 'click', () => showSidebar(rail.getAttribute('aria-expanded') !== 'true'));
  listen(theme, 'click', () => {
    showTheme(doc.documentElement.dataset.theme !== 'dark');
    try { win.localStorage.setItem(key, doc.documentElement.dataset.theme); } catch { /* Keep the current page usable. */ }
  });
}

const CANCELLATION_MESSAGE = '요청이 취소되었습니다. 완료된 진단 결과가 아니며, 필요하면 다시 실행해 주세요.';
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

// Accept a bare host only. Never reinterpret a URL, port, scoped IP or
// abbreviated numeric address when expanding one value across protocols.
function isPresetHost(host) {
  if (host.length > 253 || host.includes('%')) return false;
  if (canonicalIP(host)) return true;
  const labels = host.split('.');
  return !/^(?:\d+|0x[\da-f]*)$/i.test(labels.at(-1)) &&
    labels.every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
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

const LABEL_ROOT_OWNERS = new WeakMap();
const LABEL_EDITOR_OWNERS = new WeakMap();
const TARGET_FILTER_OWNERS = new WeakMap();

const APP_VIEW_NAMES = new Set(['diagnostics', 'topology', 'geo-map', 'ip-labels', 'common-prefix', 'tls-expiry']);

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

export function createApp({ document: doc, window: win, fetchImpl = win.fetch?.bind(win), clock = () => Date.now(), monotonicClock = () => win.performance.now(), setTimer = win.setTimeout.bind(win), clearTimer = win.clearTimeout.bind(win), scheduler, scheduleLabelRender = callback => win.queueMicrotask(callback), cancelLabelRender = () => {}, workspaceStorage, approvedTargets = [] } = {}) {
  const targetLimit = workspaceStorage ? 5 : MAX_TARGETS;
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

  function syncCheckOptions() {
    const kinds = new Set([...targetsEl.querySelectorAll('select')].map(select => select.value));
    const record = doc.querySelector('#dns-record');
    const compare = doc.querySelector('#compare-families');
    record.disabled = Boolean(workspaceStorage) || !kinds.has('dns');
    compare.disabled = !kinds.has('tcp');
    compare.closest('label').hidden = compare.disabled;
    record.closest('label').hidden = doc.querySelector('[data-ui="record_help"]').hidden = record.disabled;
    const extra = doc.querySelector('#extra-checks');
    extra.hidden = record.disabled && compare.disabled;
    const active = [];
    if (!compare.disabled && compare.checked) active.push('IPv4 / IPv6');
    if (!record.disabled && record.value) active.push(`DNS ${record.value}`);
    extra.querySelector('summary').textContent = [lexLabel('ui.extra', lang), ...active].join(' · ');
    extra.classList.toggle('configured', active.length > 0);
    samplesField.disabled = kinds.size === 1 && kinds.has('traceroute');
    doc.querySelector('#samples-help').textContent = workspaceStorage && !samplesField.disabled
      ? (lang === 'ko' ? '경로 추적 외 검사당 1~3회 · 1회 최대 5초' : '1–3 runs per check except traceroute · up to 5 seconds each')
      : lexLabel(samplesField.disabled ? 'samples.trace_only' : 'samples.help', lang);
  }

  function refreshTargetRows() {
    const count = targetsEl.children.length;
    doc.querySelector('#target-count').textContent = `${lexLabel('metric.checks', lang)} ${count} / ${targetLimit}`;
    [...targetsEl.children].forEach((row, offset) => {
      const number = offset + 1;
      row.querySelector('select').setAttribute('aria-label', lang === 'ko' ? `${number}번째 검사 종류` : `Check ${number} type`);
      row.querySelector('input:not(.expected)').setAttribute('aria-label', lang === 'ko' ? `${number}번째 검사 주소` : `Check ${number} address`);
      row.querySelector('.expected').setAttribute('aria-label', lang === 'ko' ? `${number}번째 기대 HTTP 상태` : `Check ${number} expected HTTP status`);
      const remove = row.querySelector('.icon-button');
      remove.setAttribute('aria-label', lang === 'ko' ? `${number}번째 검사 삭제` : `Remove check ${number}`);
      remove.disabled = count === 1;
    });
    addTargetButton.disabled = count >= targetLimit;
    syncCheckOptions();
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
    if (retained + cost > MAX_DOCUMENT_ELEMENTS || rows.length > targetLimit) return false;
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
    if (targetsEl.children.length >= targetLimit) {
      refreshTargetRows();
      if (announce) announceTargets(lang === 'ko' ? `검사는 최대 ${targetLimit}개까지 추가할 수 있습니다.` : `Up to ${targetLimit} checks allowed.`);
      return false;
    }
    const row = createTargetRow(kind, address);
    if (!installTargetRows([row])) {
      if (announce) announceTargets(lang === 'ko' ? '문서 요소 한도로 검사를 추가할 수 없습니다.' : 'Cannot add a check: document element limit reached.');
      return false;
    }
    if (announce) announceTargets(lang === 'ko' ? `검사 ${targetsEl.children.length}개. 최대 ${targetLimit}개입니다.` : `${targetsEl.children.length} checks. Maximum ${targetLimit}.`);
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
    group.querySelector('.preset-title').textContent = lexLabel('symptom_presets', lang);
    group.querySelector('label').textContent = lexLabel('preset.host', lang);
    showPresetHint();
    listen(presetHost, 'input', () => {
      if (presetHelp.classList.contains('attention')) showPresetHint();
    });
    group.querySelectorAll('[data-symptom]').forEach(button => button.remove());
    for (const preset of SYMPTOM_PRESETS) {
      const button = makeNode(doc, 'button', lexLabel(`symptom.${preset.code}`, lang), 'secondary');
      button.type = 'button';
      button.dataset.symptom = preset.code;
      button.setAttribute('aria-controls', 'targets');
      button.setAttribute('aria-label', button.textContent);
      const preview = preset.code === 'ssh' ? lexLabel('preset.greeting', lang)
        : preset.kinds.map(kind => kind === 'traceroute' ? 'Traceroute' : kind.toUpperCase()).join(' + ');
      button.setAttribute('aria-description', preview);
      const icon = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      const path = doc.createElementNS(icon.namespaceURI, 'path');
      path.setAttribute('d', PRESET_ICONS[preset.code]);
      icon.append(path);
      button.prepend(icon);
      listen(button, 'click', () => applySymptomPreset(preset.code));
      presetHelp.before(button);
    }
  }
  renderSymptomPresets();

  function collectTargets() {
    return [...targetsEl.children].map(row => {
      const kind = row.querySelector('select').value;
      const target = { kind, address: row.querySelector('input').value.trim() };
      const record = doc.querySelector('#dns-record').value;
      if (kind === 'tcp' && doc.querySelector('#compare-families').checked) target.compare_families = true;
      if (kind === 'dns' && record) target.dns_record = record;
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
    try { stored = (workspaceStorage ?? win.localStorage).getItem(IP_LABEL_STORAGE_KEY); }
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
          const storage = workspaceStorage ?? win.localStorage;
          if (storage.getItem(IP_LABEL_STORAGE_KEY) !== stored) return;
          storage.setItem(IP_LABEL_STORAGE_KEY, snapshot);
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
      const storage = workspaceStorage ?? win.localStorage;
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
  if (workspaceStorage) {
    for (const selector of ['#bearer-token', '#public-auth-enabled', '#apply-bearer', '#clear-bearer']) doc.querySelector(selector).disabled = true;
    doc.querySelector('#public-auth-enabled').checked = false;
    doc.querySelector('#topology-targets').value = approvedTargets.filter(t => t.kind === 'traceroute').slice(0, targetLimit).map(t => t.address).join('\n');
    doc.querySelector('#topology-targets').placeholder = '';
    doc.querySelector('.topology-target-field .field-hint').textContent = lang === 'ko' ? '한 줄에 하나 · 최대 5개' : 'One per line · up to 5';
    doc.querySelector('#ip-labels-view .section-description').textContent = lang === 'ko' ? '라벨은 이 페이지에서만 유지됩니다. 새로고침하거나 페이지를 떠나면 삭제됩니다.' : 'Labels are cleared when you reload or leave this page.';
    for (const [id, max] of Object.entries({ samples: 3, timeout: 5000, 'topology-timeout': 5000, 'topology-attempts': 5 })) doc.getElementById(id).max = String(max);
    targetsEl.replaceChildren();
    const first = approvedTargets.find(t => !['tls-expiry', 'ip-context'].includes(t.kind));
    addTarget(first?.kind, first?.address, { announce: false });
  } else if (!targetsEl.children.length) {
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
  const tokenFor = base => { if (workspaceStorage) return ''; try { return win.sessionStorage.getItem(authKey(base)) || ''; } catch { return ''; } };
  const tlsInventory = createTLSInventory({ doc, win, lang, fetchImpl, setTimer, clearTimer, workspaceStorage,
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
  const comparisonInput = doc.querySelector('#compare-report');
  const comparisonOutput = doc.querySelector('#comparison-result');
  let comparisonReader;
  function resetComparison() {
    const pending = comparisonReader;
    comparisonReader = undefined;
    pending?.abort();
    comparisonInput.value = '';
    comparisonOutput.textContent = '';
  }
  function loadComparison() {
    const owner = currentDiagnostics;
    if (!activeInstance || !owner || activeView !== 'diagnostics' || lanes.diagnostics.phase !== 'ready') return;
    const file = comparisonInput.files?.[0];
    resetComparison();
    if (!file) return;
    const failure = lang === 'ko' ? '비교할 수 없습니다. 8 MiB 이하의 원본 JSON을 확인하세요.' : 'Cannot compare. Choose a valid raw JSON report up to 8 MiB.';
    if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > SCHEMA_LIMITS.responseBytes) {
      comparisonOutput.textContent = failure;
      return;
    }
    const reader = new win.FileReader();
    comparisonReader = reader;
    const owns = () => activeInstance && owner === currentDiagnostics && comparisonReader === reader && activeView === 'diagnostics';
    const finish = text => {
      if (!owns()) return;
      comparisonReader = undefined;
      comparisonOutput.textContent = text;
    };
    comparisonOutput.textContent = lang === 'ko' ? '파일 확인 중…' : 'Reading file…';
    reader.onerror = reader.onabort = () => finish(failure);
    reader.onload = () => {
      if (!owns()) return;
      try {
        const previous = readSavedReport(reader.result);
        validatePresentationContract(previous);
        finish(compareReports(previous, owner.report, lang));
      } catch { finish(failure); }
    };
    try { reader.readAsArrayBuffer(file); } catch { finish(failure); }
  }
  function unmountDiagnosticsPresentation() {
    resetComparison();
    const analysis = doc.querySelector('#analysis-report');
    releaseFindings(analysis, currentDiagnostics?.checked);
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
    if (!addresses.length || addresses.length > targetLimit) throw new TypeError('invalid topology address');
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
      ? { targets: input.targets.map(({ kind, address, expected_status, samples, dns_record, compare_families }) => ({
          ...(compare_families ? { compare_families } : {}),
          ...(dns_record ? { dns_record } : {}),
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
    if (workspaceStorage) return;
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
    if (event.target.matches('select, #compare-families')) syncCheckOptions();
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
  listen(comparisonInput, 'change', loadComparison);
  listen(doc.querySelector('#download-human'), 'click', () => {
    const report = lanes.diagnostics.phase === 'ready' ? lanes.diagnostics.result?.report : null;
    if (!report || currentDiagnostics?.report !== report) return;
    const blob = new win.Blob([exportReport(report, currentDiagnostics.sampleCounts, langFor(doc))], { type: 'text/markdown;charset=utf-8' }); const link = doc.createElement('a');
    link.href = win.URL.createObjectURL(blob); link.download = 'checknetwork-human-report.md'; link.click(); win.URL.revokeObjectURL(link.href);
  });
  const analysisRoot = doc.querySelector('#analysis-report');
  listenForFindings(analysisRoot, listen, error => {
    if (error instanceof PresentationCapacityError) {
      showLimitedDiagnosticsPresentation(); renderState('diagnostics');
      doc.querySelector('#request-live').textContent = lexLabel('diagnostics.render-limited', lang);
      doc.querySelector('#analysis-title').focus();
    } else {
      invalidate('diagnostics'); publishError('diagnostics', error);
    }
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
    const title = lexLabel(activeView === 'diagnostics' ? 'ui.title' : `nav.${activeView}`, lang);
    doc.querySelector('.view-title h1').textContent = title;
    doc.querySelector('.view-title .lead').textContent = workspaceStorage && activeView === 'ip-labels'
      ? (lang === 'ko' ? '현재 페이지의 라벨을 경로에 표시합니다.' : 'Show labels from this page on routes.')
      : lexLabel(activeView === 'diagnostics' ? 'ui.lead' : `lead.${activeView}`, lang);
    doc.title = `${title} · CheckNetwork`;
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
      // The first diagnostics h2 belongs to the independent preset editor, not the whole view.
      const heading = doc.querySelector(activeView === 'diagnostics' ? '.view-title h1' : `#${activeView}-view h2`);
      if (heading) { heading.tabIndex = -1; heading.focus(); }
    }
  };
  bindConsole(doc, win, listen, lang);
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
    if (diagnosticsPresentationOwnerCheck) releaseFindings(analysis, undefined, diagnosticsPresentationOwnerCheck);
    diagnosticsPresentationOwnerCheck = undefined;
    activeInstance = false;
    resetComparison();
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

if (globalThis.document?.querySelector('#check-form') && globalThis.window && !globalThis.document.documentElement.hasAttribute('data-hosted')) bootstrap({ document: globalThis.document, window: globalThis.window });
