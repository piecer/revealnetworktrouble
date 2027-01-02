import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { createApp, LABEL_PAGE, MAX_DOCUMENT_ELEMENTS, MAX_TARGETS } from './app.js';
import { label as lexLabel, findingLabel, SYMPTOM_PRESETS } from './lexicon.js';

const markup = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const started = '2026-09-01T12:00:00Z';
const result = (overrides = {}) => ({ kind: 'dns', address: 'example.test', status: 'healthy', latency_ms: 4, started_at: started, details: {}, ...overrides });
const report = (id, overrides = {}) => ({ id, status: 'healthy', started_at: started, duration_ms: 10, summary: { total: 1, passed: 1, failed: 0 }, results: [result()], ...overrides });
const compactTraceResult = (address, {
  attemptsTotal = 1, attemptsReached = attemptsTotal, attemptsUnreached = 0,
  status = 'healthy', errorCode
} = {}) => result({
  kind: 'traceroute', address, status,
  ...(errorCode ? { error_code: errorCode } : {}),
  details: {
    attempts_total: attemptsTotal,
    attempts_reached: attemptsReached,
    attempts_failed: attemptsTotal - attemptsReached,
    attempts_unreached: attemptsUnreached,
    attempts_execution_failed: 0,
    attempts_timed_out: 0,
    attempts_cancelled: 0
  }
});
const compactTopology = (overrides = {}) => ({
  schema: 'compact-v1', selection: 'fair-complete-prefix-v1',
  limits: { nodes: 500, links: 1000, max_response_bytes_exclusive: 1048576, max_geo_bundle_bytes: 4096 },
  nodes: [
    { id: 'n1', kind: 'local', address: 'local', status: 'healthy', hop_min: 0, hop_max: 0, observations: 1 },
    { id: 'n2', kind: 'ip', address: '192.0.2.1', status: 'healthy', hop_min: 1, hop_max: 1, observations: 1, public_ip: true, geolocation: { city: 'Seoul', country: 'KR', country_code: 'KR', latitude: 37.5, longitude: 127 } }
  ],
  links: [{ from: 'n1', to: 'n2', status: 'healthy', observations: 1 }],
  routes: [{ result_index: 0, attempt: 1, status: 'healthy', reached: true, complete: true, node_ids: ['n1', 'n2'] }],
  stats: {
    nodes: { total: 2, displayed: 2, omitted: 0 }, links: { total: 1, displayed: 1, omitted: 0 },
    routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 },
    node_observations: { total: 2, displayed: 2, omitted: 0 }, link_observations: { total: 1, displayed: 1, omitted: 0 }
  },
  result_stats: [{ result_index: 0, routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 }, node_observations: { total: 2, displayed: 2, omitted: 0 }, link_observations: { total: 1, displayed: 1, omitted: 0 } }],
  geo: { eligible: 1, available: 1, included: 1, omitted: 0, unavailable: 0 },
  truncated: false, ...overrides
});
const fullAnalysis = (value = 'safe') => ({
  verdict: 'attention',
  findings: [{ id: 'f1', code: 'dns_resolution_failed', severity: 'critical', category: 'name_resolution', title: value, summary: 'No answer', confidence: 'direct', evidence_ids: ['e1'], action_ids: ['a1'] }],
  evidence: [{ id: 'e1', result_index: 0, kind: 'dns', address: 'example.test', signal: 'error_code', observed: value, expected: 'answer', provenance: 'result' }],
  actions: [{ id: 'a1', title: 'Check DNS', step: value, expected_result: 'answer', escalation_condition: 'still fails' }],
  coverage: { available: ['results[0].status'], missing: ['results[0].details'], provider_failures: [], limitations: [] }
});
const response = (body, status = 200, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: n => headers[n] ?? null }, text: async () => body });
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };

function setup(fetchImpl = async () => response(JSON.stringify(report('one'))), options = {}) {
  const { url = 'https://ui.example.test/#diagnostics', storageQuota, configureWindow, ...appOptions } = options;
  const dom = new JSDOM(markup, { url, ...(storageQuota === undefined ? {} : { storageQuota }) });
  configureWindow?.(dom.window);
  const app = createApp({ document: dom.window.document, window: dom.window, fetchImpl, ...appOptions });
  return { dom, app, document: dom.window.document };
}
test('hosted workspace uses approved defaults and never shares labels or TLS sites with browser storage', () => {
  const memory = new Map();
  const reads = [];
  const workspaceStorage = { getItem(key) { reads.push(key); return memory.get(key) ?? null; }, setItem(key, value) { memory.set(key, value); } };
  const { dom, app, document } = setup(undefined, { workspaceStorage, approvedTargets: [{ kind: 'dns', address: 'approved.example' }], url: 'https://ui.example.test/#tls-expiry' });
  try {
    assert.equal(document.querySelectorAll('.target-row').length, 1);
    assert.equal(document.querySelector('.target-row input').value, 'approved.example');
    assert.equal(document.querySelector('#topology-targets').value, '');
    assert.equal(document.querySelector('#public-auth-enabled').disabled, true);
    assert.equal(document.querySelector('#dns-record').disabled, true);
    assert.equal(document.querySelector('#extra-checks').hidden, true);
    document.querySelector('#tls-sites').value = 'approved.example';
    submit(document, '#tls-form');
    assert.ok(new Set(reads).size >= 2);
    assert.ok([...memory.values()].some(value => value.includes('approved.example')));
    assert.equal(dom.window.localStorage.length, 0);
    assert.equal(dom.window.sessionStorage.length, 0);
  } finally { app.destroy(); dom.window.close(); }
});

test('embedded UI uses its own HTTP(S) origin without changing standalone API settings', async () => {
  for (const url of ['http://127.0.0.1:18080/#topology', 'https://rnt.example.test/#diagnostics', 'http://[::1]:18080/']) {
    const calls = [];
    const { dom, app, document } = setup(async request => {
      calls.push(request);
      return response(JSON.stringify(report('embedded')));
    }, { url, configureWindow(win) {
      const input = win.document.querySelector('#api-base-url');
      input.value = '';
      input.dataset.apiSameOrigin = 'true';
      input.readOnly = true;
    } });
    try {
      assert.equal(document.querySelector('#api-base-url').value, new URL(url).origin);
      assert.equal(document.querySelector('#api-base-url').readOnly, true);
      await app.start('diagnostics');
      assert.deepEqual(calls, [`${new URL(url).origin}/api/v1/reports?geo_details=1`]);
      assert.equal(app.getState().diagnostics.phase, 'ready');
    } finally { app.destroy(); dom.window.close(); }
  }
  const { dom, app, document } = setup(undefined, { configureWindow(win) {
    win.document.querySelector('#api-base-url').value = 'https://separate-api.example.test';
  } });
  try {
    assert.equal(document.querySelector('#api-base-url').value, 'https://separate-api.example.test');
    assert.equal(document.querySelector('#api-base-url').readOnly, false);
  } finally { app.destroy(); dom.window.close(); }
});

function submit(document, selector = '#check-form') { document.querySelector(selector).dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true })); }
async function flush() { await new Promise(resolve => setTimeout(resolve, 0)); }
function labelRows(count, offset = 0) {
  return Array.from({ length: count }, (_, index) => {
    const value = index + offset;
    return { ip: `10.${Math.floor(value / 65536)}.${Math.floor(value / 256) % 256}.${value % 256}`, label: `node-${value}`, note: `note-${value}` };
  });
}
function drain(queue) { while (queue.length) queue.shift()(); }

// The shared-prefix and Geo controls consume the same document-wide budget.
function assertBudgetedLabelPage(document, total) {
  const rows = [...document.querySelectorAll('#ip-label-rows tr[data-ip]')];
  assert.ok(rows.length > 0);
  const rowElements = rows[0].querySelectorAll('*').length + 1;
  const baseElements = document.querySelectorAll('*').length - rows.length * rowElements;
  const capacity = Math.min(LABEL_PAGE, Math.floor((MAX_DOCUMENT_ELEMENTS - baseElements) / rowElements));
  assert.equal(rows.length, Math.min(total, capacity), 'fill the page without exceeding either bound');
  assert.ok(document.querySelectorAll('*').length <= MAX_DOCUMENT_ELEMENTS);
  return Math.ceil(total / capacity);
}

const credentialBase = 'http://localhost:9090';
const credentialKey = base => `checknetwork.bearer.v1:${encodeURIComponent(base)}`;
function installCredentialStorageFaults(win, { initial = [], steps = [] } = {}) {
  const storage = win.sessionStorage;
  const prototype = win.Storage.prototype;
  const originals = Object.fromEntries(['getItem', 'setItem', 'removeItem'].map(name => [name, prototype[name]]));
  const values = new Map(initial);
  const calls = [];
  function invoke(method, args, normal) {
    if (this !== storage) return originals[method].apply(this, args);
    const step = steps[calls.length];
    calls.push({ method, key: args[0] });
    if (step) assert.equal(method, step.method, `storage operation ${calls.length}`);
    if (step?.throw) throw new Error('injected storage failure');
    if (step?.mismatch) return step.value;
    if (step?.noop) return undefined;
    return normal();
  };
  prototype.getItem = function (key) { return invoke.call(this, 'getItem', [key], () => values.get(key) ?? null); };
  prototype.setItem = function (key, value) { return invoke.call(this, 'setItem', [key, value], () => { values.set(key, String(value)); }); };
  prototype.removeItem = function (key) { return invoke.call(this, 'removeItem', [key], () => { values.delete(key); }); };
  return { values, calls };
}

test('credential transaction rejects blank Apply without storage mutation or lane invalidation', async () => {
  let aborts = 0; let faults;
  const { document, app } = setup((_url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => {
      aborts++;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  }), { configureWindow(win) { faults = installCredentialStorageFaults(win); } });
  const pending = app.start('diagnostics'); await flush();
  const signature = app.getState().diagnostics.inputSignature;
  document.querySelector('#bearer-token').value = '   ';
  document.querySelector('#apply-bearer').click();
  assert.deepEqual(faults.calls, []);
  assert.equal(aborts, 0);
  assert.equal(app.getState().diagnostics.inputSignature, signature);
  assert.equal(app.getState().diagnostics.phase, 'loading');
  assert.equal(document.querySelector('#bearer-token').value, '   ');
  assert.match(document.querySelector('#credential-status').textContent, /required|입력|비어/i);
  app.cancel('diagnostics'); await pending;
});

test('credential transaction commits Apply and explicit Clear only after exact readback', async () => {
  let faults; const requests = [];
  const key = credentialKey(credentialBase);
  const { document, app } = setup(async (_url, init) => {
    requests.push(init);
    return response(JSON.stringify(report(`credential-${requests.length}`)));
  }, { configureWindow(win) {
    faults = installCredentialStorageFaults(win, { steps: [
      { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem' }, { method: 'getItem' },
      { method: 'getItem' }, { method: 'removeItem' }, { method: 'getItem' }, { method: 'getItem' }
    ] });
  } });
  document.querySelector('#public-auth-enabled').checked = true;
  document.querySelector('#bearer-token').value = 'transaction-secret';
  document.querySelector('#apply-bearer').click();
  assert.equal(faults.values.get(key), 'transaction-secret');
  assert.equal(document.querySelector('#bearer-token').value, '');
  assert.match(document.querySelector('#credential-status').textContent, /설정|configured/i);
  await app.start('diagnostics');
  const appliedSignature = app.getState().diagnostics.inputSignature;
  assert.equal(requests[0].headers.Authorization, 'Bearer transaction-secret');

  document.querySelector('#bearer-token').value = 'must-not-be-written';
  document.querySelector('#clear-bearer').click();
  assert.equal(faults.values.has(key), false);
  assert.equal(document.querySelector('#bearer-token').value, '');
  assert.match(document.querySelector('#credential-status').textContent, /삭제|removed|cleared/i);
  await app.start('diagnostics');
  assert.notEqual(app.getState().diagnostics.inputSignature, appliedSignature);
  assert.equal(Object.hasOwn(requests[1].headers, 'Authorization'), false);
  assert.deepEqual(faults.calls.map(call => call.method), [
    'getItem', 'setItem', 'getItem', 'getItem',
    'getItem', 'removeItem', 'getItem', 'getItem'
  ]);
  assert.doesNotMatch(document.body.textContent, /transaction-secret|must-not-be-written/);
});

test('credential transaction storage fault matrix distinguishes preserved from indeterminate state', async t => {
  const previous = 'previous-secret';
  const requested = 'requested-secret';
  const key = credentialKey(credentialBase);
  const preservedMessage = 'Credential 업데이트에 실패했습니다. 이전 credential은 변경되지 않았습니다.';
  const reconciliationMessage = 'Credential 상태를 확인할 수 없습니다. 인증 요청 전에 credential을 다시 적용하거나 삭제해 주세요.';
  const cases = [
    { name: 'Apply initial read throws', action: 'apply', steps: [{ method: 'getItem', throw: true }], methods: ['getItem'], indeterminate: false },
    { name: 'Clear initial read throws', action: 'clear', steps: [{ method: 'getItem', throw: true }], methods: ['getItem'], indeterminate: false },
    { name: 'Apply set throws', action: 'apply', steps: [{ method: 'getItem' }, { method: 'setItem', throw: true }], methods: ['getItem', 'setItem'], indeterminate: false },
    { name: 'Clear remove throws', action: 'clear', steps: [{ method: 'getItem' }, { method: 'removeItem', throw: true }], methods: ['getItem', 'removeItem'], indeterminate: false },
    { name: 'Apply readback throws and rollback verifies', action: 'apply', steps: [{ method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true }, { method: 'setItem' }, { method: 'getItem' }], indeterminate: false },
    { name: 'Clear readback mismatches and rollback verifies', action: 'clear', steps: [{ method: 'getItem' }, { method: 'removeItem' }, { method: 'getItem', mismatch: true, value: 'phantom' }, { method: 'setItem' }, { method: 'getItem' }], indeterminate: false },
    { name: 'Apply silent set mismatch rolls back previous value', action: 'apply', steps: [{ method: 'getItem' }, { method: 'setItem', noop: true }, { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem' }], indeterminate: false },
    { name: 'Clear silent remove mismatch rolls back previous value', action: 'clear', steps: [{ method: 'getItem' }, { method: 'removeItem', noop: true }, { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem' }], indeterminate: false },
    { name: 'Apply with no previous value rolls back by removing', action: 'apply', previousNull: true, steps: [{ method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true }, { method: 'removeItem' }, { method: 'getItem' }], indeterminate: false },
    { name: 'Apply rollback set throws', action: 'apply', steps: [{ method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true }, { method: 'setItem', throw: true }, { method: 'getItem' }], indeterminate: true },
    { name: 'Apply rollback remove throws with no previous value', action: 'apply', previousNull: true, steps: [{ method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true }, { method: 'removeItem', throw: true }, { method: 'getItem' }], indeterminate: true },
    { name: 'Clear rollback set throws', action: 'clear', steps: [{ method: 'getItem' }, { method: 'removeItem' }, { method: 'getItem', throw: true }, { method: 'setItem', throw: true }, { method: 'getItem' }], indeterminate: true },
    { name: 'Apply rollback read throws', action: 'apply', steps: [{ method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true }, { method: 'setItem' }, { method: 'getItem', throw: true }], indeterminate: true },
    { name: 'Clear rollback read mismatches', action: 'clear', steps: [{ method: 'getItem' }, { method: 'removeItem' }, { method: 'getItem', throw: true }, { method: 'setItem' }, { method: 'getItem', mismatch: true, value: 'phantom' }], indeterminate: true }
  ];
  for (const fixture of cases) await t.test(fixture.name, async () => {
    let faults; let fetches = 0;
    const { document, app } = setup(async () => {
      fetches++;
      return response(JSON.stringify(report(`fault-${fetches}`)));
    }, { configureWindow(win) {
      faults = installCredentialStorageFaults(win, { initial: fixture.previousNull ? [] : [[key, previous]], steps: fixture.steps });
    } });
    await app.start('diagnostics');
    const laneBefore = app.getState().diagnostics;
    document.querySelector('#public-auth-enabled').checked = true;
    document.querySelector('#bearer-token').value = requested;
    document.querySelector(fixture.action === 'clear' ? '#clear-bearer' : '#apply-bearer').click();

    assert.equal(document.querySelector('#bearer-token').value, requested, fixture.name);
    assert.deepEqual(faults.calls.map(call => call.method), fixture.methods ?? fixture.steps.map(step => step.method), fixture.name);
    assert.equal(document.querySelector('#credential-status').textContent, fixture.indeterminate ? reconciliationMessage : preservedMessage, fixture.name);
    assert.doesNotMatch(document.body.textContent, /previous-secret|requested-secret|phantom/, fixture.name);
    if (!fixture.indeterminate) {
      assert.strictEqual(app.getState().diagnostics, laneBefore, fixture.name);
      assert.equal(faults.values.get(key) ?? null, fixture.previousNull ? null : previous, fixture.name);
      return;
    }
    assert.equal(app.getState().diagnostics.phase, 'idle', fixture.name);
    assert.notStrictEqual(app.getState().diagnostics, laneBefore, fixture.name);
    const callsBeforeBlockedRequest = faults.calls.length;
    await app.start('diagnostics');
    assert.equal(fetches, 1, fixture.name);
    assert.equal(faults.calls.length, callsBeforeBlockedRequest, fixture.name);
    assert.equal(app.getState().diagnostics.phase, 'error', fixture.name);
    assert.equal(app.getState().diagnostics.error.code, 'credential_indeterminate', fixture.name);
    assert.equal(app.getState().diagnostics.error.message, reconciliationMessage, fixture.name);
    await app.start('topology');
    assert.equal(fetches, 1, `${fixture.name}: topology fetch`);
    assert.equal(faults.calls.length, callsBeforeBlockedRequest, `${fixture.name}: topology storage read`);
    assert.equal(app.getState().topology.phase, 'error', fixture.name);
    assert.equal(app.getState().topology.error.code, 'credential_indeterminate', fixture.name);
  });
});

test('credential indeterminate invalidation survives cleanup throws and rejects both stale lane owners', async () => {
  const waits = { diagnostics: deferred(), topology: deferred() }; const pending = []; const aborts = { diagnostics: 0, topology: 0 };
  let faults;
  const { document, app } = setup((_url, init) => {
    const purpose = pending.length === 0 ? 'diagnostics' : 'topology';
    pending.push(purpose);
    init.signal.addEventListener('abort', () => { aborts[purpose]++; });
    return waits[purpose].promise;
  }, { configureWindow(win) {
    faults = installCredentialStorageFaults(win, { initial: [[credentialKey(credentialBase), 'old']], steps: [
      { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true },
      { method: 'setItem', throw: true }, { method: 'getItem' }
    ] });
    const abort = win.AbortController.prototype.abort;
    win.AbortController.prototype.abort = function (reason) {
      const result = abort.call(this, reason);
      if (reason === 'input-change') throw new Error('injected abort cleanup failure');
      return result;
    };
  } });
  const diagnostics = app.start('diagnostics');
  const topology = app.start('topology');
  await flush();
  const signatures = {
    diagnostics: app.getState().diagnostics.inputSignature,
    topology: app.getState().topology.inputSignature
  };
  document.querySelector('#bearer-token').value = 'new-secret';
  document.querySelector('#apply-bearer').click();

  assert.deepEqual(aborts, { diagnostics: 1, topology: 1 });
  for (const purpose of ['diagnostics', 'topology']) {
    assert.equal(app.getState()[purpose].phase, 'idle', purpose);
    assert.equal(app.getState()[purpose].active, null, purpose);
    assert.notEqual(app.getState()[purpose].inputSignature, signatures[purpose], purpose);
  }
  waits.diagnostics.resolve(response(JSON.stringify(report('stale-diagnostics'))));
  waits.topology.resolve(response(JSON.stringify(report('stale-topology'))));
  await Promise.all([diagnostics, topology]); await flush();
  assert.doesNotMatch(document.body.textContent, /stale-diagnostics|stale-topology/);
  assert.equal(document.querySelector('#bearer-token').value, 'new-secret');
  assert.equal(faults.calls.length, 5);
});

test('explicit Apply and Clear each recover an indeterminate base only after a fresh verified transaction', async t => {
  for (const recovery of ['Apply', 'Clear']) await t.test(recovery, async () => {
    const key = credentialKey(credentialBase); let faults; const requests = [];
    const recoverySteps = recovery === 'Apply'
      ? [{ method: 'getItem' }, { method: 'setItem' }, { method: 'getItem' }, { method: 'getItem' }]
      : [{ method: 'getItem' }, { method: 'removeItem' }, { method: 'getItem' }, { method: 'getItem' }];
    const { document, app } = setup(async (_url, init) => {
      requests.push(init);
      return response(JSON.stringify(report(`recovered-${recovery}`)));
    }, { configureWindow(win) {
      faults = installCredentialStorageFaults(win, { initial: [[key, 'old-secret']], steps: [
        { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true },
        { method: 'setItem', throw: true }, { method: 'getItem' }, ...recoverySteps
      ] });
    } });
    document.querySelector('#public-auth-enabled').checked = true;
    document.querySelector('#bearer-token').value = 'failed-secret';
    document.querySelector('#apply-bearer').click();
    const indeterminateSignature = app.getState().diagnostics.inputSignature;
    assert.match(document.querySelector('#credential-status').textContent, /확인할 수 없습니다|reconcil/i);
    assert.doesNotMatch(document.querySelector('#credential-status').textContent, /이전.*변경되지|previous.*unchanged/i);
    await app.start('diagnostics');
    assert.equal(requests.length, 0, recovery);

    document.querySelector('#bearer-token').value = 'recovery-secret';
    document.querySelector(recovery === 'Apply' ? '#apply-bearer' : '#clear-bearer').click();
    assert.equal(document.querySelector('#bearer-token').value, '', recovery);
    assert.notEqual(app.getState().diagnostics.inputSignature, indeterminateSignature, recovery);
    await app.start('diagnostics');
    assert.equal(requests.length, 1, recovery);
    if (recovery === 'Apply') {
      assert.equal(requests[0].headers.Authorization, 'Bearer recovery-secret');
      assert.equal(faults.values.get(key), 'recovery-secret');
    } else {
      assert.equal(Object.hasOwn(requests[0].headers, 'Authorization'), false);
      assert.equal(faults.values.has(key), false);
    }
    assert.equal(faults.calls.length, 9, recovery);
  });
});

test('credential updates invalidate only lanes owned by the same canonical API base', async () => {
  const wait = deferred(); let aborts = 0; let faults;
  const otherBase = 'https://other.example.test/api';
  const { document, app } = setup((_url, init) => {
    init.signal.addEventListener('abort', () => { aborts++; });
    return wait.promise;
  }, { configureWindow(win) {
    faults = installCredentialStorageFaults(win, { steps: [
      { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem' }
    ] });
  } });
  const pending = app.start('diagnostics'); await flush();
  const laneBefore = app.getState().diagnostics;
  document.querySelector('#api-base-url').value = `${otherBase}/`;
  document.querySelector('#bearer-token').value = 'other-base-secret';
  document.querySelector('#apply-bearer').click();

  assert.equal(aborts, 0);
  assert.strictEqual(app.getState().diagnostics, laneBefore);
  assert.equal(app.getState().diagnostics.phase, 'loading');
  assert.equal(faults.values.get(credentialKey(otherBase)), 'other-base-secret');
  wait.resolve(response(JSON.stringify(report('original-base-owner'))));
  await pending;
  assert.equal(app.getState().diagnostics.phase, 'ready');
  assert.equal(app.getState().diagnostics.result.report.id, 'original-base-owner');
  assert.doesNotMatch(document.body.textContent, /original-base-owner/);
});

test('credential indeterminate state is isolated when the canonical API base changes', async () => {
  const otherBase = 'https://other.example.test/api'; let faults; const requests = [];
  const { dom, document, app } = setup(async (url, init) => {
    requests.push({ url, init });
    return response(JSON.stringify(report('other-base')));
  }, { configureWindow(win) {
    faults = installCredentialStorageFaults(win, { initial: [[credentialKey(credentialBase), 'old-secret']], steps: [
      { method: 'getItem' }, { method: 'setItem' }, { method: 'getItem', throw: true },
      { method: 'setItem', throw: true }, { method: 'getItem' }, { method: 'getItem' }
    ] });
  } });
  document.querySelector('#public-auth-enabled').checked = true;
  document.querySelector('#bearer-token').value = 'failed-secret';
  document.querySelector('#apply-bearer').click();

  document.querySelector('#api-base-url').value = `${otherBase}/`;
  document.querySelector('#api-base-url').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await app.start('diagnostics');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, `${otherBase}/api/v1/reports?geo_details=1`);
  assert.equal(Object.hasOwn(requests[0].init.headers, 'Authorization'), false);
  assert.equal(faults.calls.length, 6);

  document.querySelector('#api-base-url').value = `${credentialBase}/`;
  document.querySelector('#api-base-url').dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await app.start('diagnostics');
  assert.equal(requests.length, 1);
  assert.equal(faults.calls.length, 6);
  assert.equal(app.getState().diagnostics.error.code, 'credential_indeterminate');
});

test('offline GeoIP retains a measured origin, a missing location and the cache age qualification', async () => {
  for (const name of ['offline', 'offline-compact']) {
    const raw = await readFile(new URL(`../testdata/enrichment-${name}-report.json`, import.meta.url), 'utf8');
    const { app, document, dom } = setup(async () => response(raw));
    try {
      await app.start('diagnostics');
      const report = app.getOwnedReport('diagnostics');
      const nodes = report.compact_topology?.nodes ?? report.results[0].details.topology.nodes;
      const point = nodes.find(node => node.address === '8.8.8.8').geolocation;
      assert.deepEqual([point.latitude, point.longitude, point.city], [0, 0, 'Fixture, City']);
      assert.ok(!nodes.find(node => node.address === '1.1.1.1').geolocation);
      const text = document.querySelector('[data-analysis-section="coverage"]').textContent;
      assert.match(text, /캐시 사용: 1회.*공급자 조회: 0회.*데이터 갱신일이 아닙니다.*정보 없음: 1회/);
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('coverage renders fixed enrichment summaries after available and missing without reflecting prose', async () => {
  const serialized = await readFile(new URL('../testdata/enrichment-failures-report.json', import.meta.url), 'utf8');
  const parsed = JSON.parse(serialized);
  parsed.analysis.coverage.available = ['results[0].status'];
  parsed.analysis.coverage.missing = ['results[0].details'];
  // Isolate the enrichment renderer from the fixture's correctly derived
  // aggregate provider-failure coverage, which is rendered separately.
  parsed.analysis.coverage.provider_failures = [];
  const { app, document } = setup(async () => response(JSON.stringify(parsed)), { url: 'https://ui.example.test/?lang=en#diagnostics' });
  await app.start('diagnostics');
  const coverage = document.querySelector('[data-analysis-section="coverage"]');
  assert.ok(coverage);
  const text = coverage.textContent;
  assert.doesNotMatch(text, /SAFE-AVAILABLE|SAFE-MISSING/);
  assert.match(text, /GeoIP enrichment source category: none/);
  assert.match(text, /GeoIP cache hits: 0/);
  assert.match(text, /GeoIP upstream fetches: 0/);
  assert.match(text, /GeoIP maximum age milliseconds: 0/);
  assert.match(text, /GeoIP busy failures: 1; retry category: retryable/);
  assert.match(text, /GeoIP cancelled failures: 2; retry category: not retryable/);
  assert.ok(coverage.compareDocumentPosition(document.querySelector('[data-analysis-section="raw"]')) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.doesNotMatch(text, /provider/i);

  const hostile = JSON.parse(serialized);
  hostile.analysis.coverage.enrichment[0].provider = 'PROVIDER-CANARY';
  hostile.analysis.coverage.enrichment[0].url = 'URL-CANARY';
  hostile.analysis.coverage.enrichment[0].ip = 'IP-CANARY';
  hostile.analysis.coverage.enrichment[0].target = 'TARGET-CANARY';
  hostile.analysis.coverage.enrichment[0].error = 'ERROR-CANARY';
  const rejected = setup(async () => response(JSON.stringify(hostile)));
  await rejected.app.start('diagnostics');
  assert.doesNotMatch(rejected.document.body.textContent, /CANARY/);
  assert.match(rejected.document.body.textContent, /expected schema|response|응답/i);
});

test('concurrent apps send only their own diagnostics and topology inputs', async () => {
  const callsA = []; const callsB = [];
  const topology = address => report(`topology-${address}`, {
    results: [compactTraceResult(address)],
    compact_topology: compactTopology()
  });
  const a = setup(async (_url, init) => {
    const payload = JSON.parse(init.body); callsA.push(payload);
    return response(JSON.stringify(payload.topology_mode ? topology('a-route.example') : report('A')));
  }, { url: 'https://a.example.test/#topology', scheduler: { schedule: callback => { callback(); return 1; }, cancel() {} } });
  const b = setup(async (_url, init) => {
    const payload = JSON.parse(init.body); callsB.push(payload);
    return response(JSON.stringify(payload.topology_mode ? topology('b-route.example') : report('B')));
  }, { url: 'https://b.example.test/#topology', scheduler: { schedule: callback => { callback(); return 1; }, cancel() {} } });

  a.document.querySelector('#targets input').value = 'a-diagnostic.example';
  b.document.querySelector('#targets input').value = 'b-diagnostic.example';
  a.document.querySelector('#topology-targets').value = 'a-route.example';
  b.document.querySelector('#topology-targets').value = 'b-route.example';

  await a.app.start('diagnostics'); await b.app.start('diagnostics');
  await a.app.start('topology'); await b.app.start('topology');

  assert.equal(callsA[0].targets[0].address, 'a-diagnostic.example');
  assert.equal(callsB[0].targets[0].address, 'b-diagnostic.example');
  assert.deepEqual(callsA[1].targets.map(target => target.address), ['a-route.example']);
  assert.deepEqual(callsB[1].targets.map(target => target.address), ['b-route.example']);
});

test('destroy aborts owned work and gates every public method without affecting another app', async () => {
  const wait = deferred(); let abortsA = 0; let fetchesA = 0; let fetchesB = 0;
  const scheduledA = []; const cancelledA = [];
  const a = setup((_url, init) => {
    fetchesA++;
    init.signal.addEventListener('abort', () => abortsA++);
    return wait.promise;
  }, { scheduler: { schedule(callback) { scheduledA.push(callback); return callback; }, cancel(handle) { cancelledA.push(handle); } } });
  const b = setup(async () => { fetchesB++; return response(JSON.stringify(report('B'))); });

  const startA = a.app.start('diagnostics'); await flush();
  await b.app.start('diagnostics');
  const bBefore = b.document.body.textContent;
  assert.equal(a.document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'true');

  assert.equal(a.app.destroy(), true);
  assert.equal(a.app.destroy(), false);
  assert.equal(abortsA, 1);
  assert.ok(cancelledA.length <= scheduledA.length);
  const destroyedState = a.app.getState();
  await a.app.start('diagnostics');
  a.app.cancel('diagnostics');
  a.app.invalidate('diagnostics');
  a.document.querySelector('#check-form').dispatchEvent(new a.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  a.dom.window.dispatchEvent(new a.dom.window.Event('hashchange'));
  await flush();

  assert.equal(fetchesA, 1);
  assert.deepEqual(a.app.getState(), destroyedState);
  assert.equal(fetchesB, 1);
  assert.equal(b.document.body.textContent, bBefore);
  wait.resolve(response(JSON.stringify(report('stale-A'))));
  await startA; await flush();
  assert.doesNotMatch(a.document.body.textContent, /stale-A/);
  assert.match(b.document.body.textContent, /B/);
});

test('label CRUD and view events remain owned by their app instance', async () => {
  const a = setup(undefined, { configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify([{ ip: '192.0.2.1', label: 'A-only', note: '' }])); } });
  const b = setup(undefined, { configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify([{ ip: '198.51.100.1', label: 'B-only', note: '' }])); } });
  a.document.querySelector('[data-view-link="ip-labels"]').click();
  b.document.querySelector('[data-view-link="ip-labels"]').click();
  await flush();
  a.document.querySelector('#ip-label-address').value = '203.0.113.10';
  a.document.querySelector('#ip-label-name').value = 'A-new';
  a.document.querySelector('#ip-label-form').dispatchEvent(new a.dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();

  assert.match(a.document.querySelector('#ip-label-rows').textContent, /192\.0\.2\.1|203\.0\.113\.10/);
  assert.doesNotMatch(b.document.body.textContent, /A-only|A-new|203\.0\.113\.10/);
  assert.match(b.document.querySelector('#ip-label-rows').textContent, /198\.51\.100\.1/);
  assert.equal(JSON.parse(a.dom.window.localStorage.getItem('checknetwork.ip-labels.v1')).length, 2);
  assert.deepEqual(JSON.parse(b.dom.window.localStorage.getItem('checknetwork.ip-labels.v1')).map(row => row.label), ['B-only']);

  const bView = b.document.querySelector('#diagnostics-view').hidden;
  a.document.querySelector('[data-view-link="diagnostics"]').click();
  a.dom.window.dispatchEvent(new a.dom.window.Event('hashchange'));
  assert.equal(b.document.querySelector('#diagnostics-view').hidden, bView);
});

test('Geo target catalog is active-view-only and cleared on invalidation, replacement and destroy', async () => {
  const queue = [];
  const scheduler = { schedule(callback) { queue.push(callback); return queue.length; }, cancel() {} };
  let next = report('geo-first', { results: [compactTraceResult('first.example')], compact_topology: compactTopology() });
  let requests = 0;
  const { app, document, dom } = setup(async () => { requests++; return response(JSON.stringify(next)); }, {
    url: 'https://geo.example/#topology', scheduler, configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  await flush(); await app.start('topology');
  const old = document.querySelector('#topology-target-filter input');
  document.querySelector('[data-view-link="geo-map"]').click();
  assert.equal(document.querySelector('#topology-target-filter').childElementCount, 0, 'hidden catalog must not consume budget or accept stale actions');
  assert.equal(document.querySelector('#topology-result-summary').childElementCount, 0);
  assert.equal(document.querySelectorAll('#geo-target-filter input[data-target-index]').length, 1);
  old.click(); drain(queue);
  assert.equal(document.querySelector('#geo-target-filter input').checked, true);
  assert.equal(document.querySelector('#topology-result').childElementCount, 0);
  for (const view of ['diagnostics', 'ip-labels', 'common-prefix', 'geo-map', 'topology', 'geo-map']) {
    document.querySelector(`[data-view-link="${view}"]`).click(); drain(queue);
    assert.equal(document.querySelector('#geo-target-filter').childElementCount > 0, view === 'geo-map');
    assert.equal(document.querySelector('#topology-target-filter').childElementCount > 0, view === 'topology');
  }
  app.invalidate('topology'); drain(queue);
  assert.equal(document.querySelector('#geo-target-filter').childElementCount, 0);
  next = report('geo-replacement', { results: [compactTraceResult('replacement.example')], compact_topology: compactTopology() });
  await app.start('topology');
  const stale = document.querySelector('#geo-target-filter input');
  assert.match(document.querySelector('#geo-target-filter').textContent, /replacement.example/);
  assert.doesNotMatch(document.querySelector('#geo-target-filter').textContent, /first.example/);
  app.destroy(); drain(queue);
  assert.equal(document.querySelector('#geo-target-filter').childElementCount, 0);
  assert.equal(document.querySelector('#topology-target-filter').childElementCount, 0);
  const successor = createApp({ document, window: dom.window, scheduler, fetchImpl: async () => response(JSON.stringify(next)) });
  await flush(); await successor.start('topology'); drain(queue);
  stale.click(); app.destroy(); drain(queue);
  assert.equal(document.querySelector('#geo-target-filter input').checked, true, 'predecessor cannot influence successor');
  assert.equal(requests, 2);
  successor.destroy();
});

test('Geo target actions reject malformed indexes and unknown actions before mutating selection', async () => {
  const queue = [];
  const scheduler = { schedule(callback) { queue.push(callback); return queue.length; }, cancel() {} };
  const next = report('geo-inputs', { results: [compactTraceResult('only.example')], compact_topology: compactTopology() });
  const { app, document } = setup(async () => response(JSON.stringify(next)), {
    url: 'https://geo.example/#geo-map', scheduler, configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  await flush(); await app.start('topology'); drain(queue);
  const root = document.querySelector('#geo-target-filter');
  const before = app.getOwnedReport('topology');
  for (const token of ['', '01', '1e0', '-1', '1', '1.5', 'NaN', '0"]']) {
    const input = document.createElement('input'); input.type = 'checkbox'; input.dataset.targetIndex = token; input.checked = true; root.append(input);
    input.dispatchEvent(new document.defaultView.Event('change', { bubbles: true })); input.remove(); drain(queue);
    assert.match(root.textContent, /1\/1개 표시/, `invalid index ${JSON.stringify(token)} is inert`);
    assert.equal(root.querySelector('input').checked, true);
  }
  const invalid = document.createElement('button'); invalid.dataset.filterAction = 'erase'; root.append(invalid); invalid.click(); invalid.remove(); drain(queue);
  assert.equal(root.querySelector('input').checked, true, 'unknown action must not become None');
  assert.equal(app.getOwnedReport('topology'), before);
  app.destroy();
});

test('Geo target controls retain focus, raw report and full error-only inventory through rapid redraws', async () => {
  const queue = [];
  const scheduler = { schedule(callback) { queue.push(callback); return queue.length; }, cancel() {} };
  const hostile = '<img src=x onerror=alert(1)>-<svg/onload=alert(1)>';
  const next = report('geo-errors', { status: 'unreachable', summary: { total: 2, passed: 0, failed: 2 }, results: ['failed.example', hostile].map(address => result({ kind: 'traceroute', address, status: 'unreachable', error_code: 'traceroute_unavailable', details: undefined })) });
  let requests = 0;
  const { app, document } = setup(async () => { requests++; return response(JSON.stringify(next)); }, {
    url: 'https://geo.example/#geo-map', scheduler, configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  await flush(); await app.start('topology'); drain(queue);
  const owned = app.getOwnedReport('topology'), raw = JSON.stringify(owned), root = document.querySelector('#geo-target-filter');
  assert.equal(root.querySelectorAll('input[data-target-index]').length, 2);
  assert.ok(root.textContent.includes(hostile)); assert.equal(root.querySelectorAll('img,svg,[onerror],[onload]').length, 0);
  assert.equal(root.querySelectorAll('[data-toggle-unresponsive]').length, 0);
  for (const action of ['none', 'all', 'none']) {
    const button = root.querySelector(`[data-filter-action="${action}"]`); button.focus(); button.click();
    assert.equal(document.activeElement, root.querySelector(`[data-filter-action="${action}"]`));
  }
  for (const index of [1, 0, 1, 1]) {
    const input = root.querySelector(`[data-target-index="${index}"]`); input.focus(); input.click();
    assert.equal(document.activeElement, root.querySelector(`[data-target-index="${index}"]`));
  }
  drain(queue);
  assert.deepEqual([...root.querySelectorAll('input')].map(e => e.checked), [true, true]);
  assert.equal(root.querySelectorAll('input[data-target-index]').length, 2);
  assert.equal(requests, 1); assert.equal(app.getOwnedReport('topology'), owned); assert.equal(JSON.stringify(owned), raw);
  app.destroy();
});

test('Geo successor catalog rejects predecessor cleanup and event listeners on the same document', async () => {
  const queue = [], scheduler = { schedule(callback) { queue.push(callback); return queue.length; }, cancel() {} };
  const next = report('geo-successor', { results: [compactTraceResult('successor.example')], compact_topology: compactTopology() });
  const { app: predecessor, dom, document } = setup(async () => response(JSON.stringify(next)), {
    url: 'https://geo.example/#geo-map', scheduler, configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  await flush(); await predecessor.start('topology');
  const successor = createApp({ document, window: dom.window, scheduler, fetchImpl: async () => response(JSON.stringify(next)) });
  await flush(); await successor.start('topology'); drain(queue);
  const root = document.querySelector('#geo-target-filter');
  const input = root.querySelector('input'); input.focus(); input.click(); drain(queue);
  assert.equal(root.querySelector('input').checked, false, 'one native activation has one owner');
  predecessor.destroy(); drain(queue);
  assert.equal(root.querySelectorAll('input[data-target-index]').length, 1, 'old cleanup cannot erase a successor catalog');
  assert.equal(root.querySelector('input').checked, false);
  root.querySelector('[data-filter-action="all"]').click(); drain(queue);
  assert.equal(root.querySelector('input').checked, true);
  successor.destroy();
});

test('Geo selector is counted before planning and remains operable when only its full catalog fits', async () => {
  const queue = [];
  const scheduler = { schedule(callback) { queue.push(callback); return queue.length; }, cancel() {} };
  const next = report('geo-budget', { results: [compactTraceResult('budget.example')], compact_topology: compactTopology() });
  const { app, document } = setup(async () => response(JSON.stringify(next)), {
    url: 'https://geo.example/#geo-map', scheduler, configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  await flush(); await app.start('topology'); drain(queue);
  const root = document.querySelector('#geo-target-filter'), catalogElements = root.querySelectorAll('*').length;
  assert.equal(catalogElements, 11);
  app.invalidate('topology');
  const ballast = document.createElement('div'); document.body.append(ballast);
  ballast.append(...Array.from({ length: MAX_DOCUMENT_ELEMENTS - document.querySelectorAll('*').length - catalogElements }, () => document.createElement('i')));
  await app.start('topology'); drain(queue);
  assert.equal(document.querySelectorAll('*').length, MAX_DOCUMENT_ELEMENTS);
  assert.equal(document.querySelector('#topology-workspace').dataset.state, 'render-limited');
  assert.equal(document.querySelector('#geo-map-result').childElementCount, 0);
  assert.equal(root.querySelectorAll('input[data-target-index]').length, 1);
  for (const action of ['none', 'all']) {
    root.querySelector(`[data-filter-action="${action}"]`).click(); drain(queue);
    assert.equal(document.querySelectorAll('*').length, MAX_DOCUMENT_ELEMENTS);
    assert.equal(root.querySelector('input').checked, action === 'all');
  }
  ballast.remove(); root.querySelector('[data-filter-action="all"]').click(); drain(queue);
  assert.equal(document.querySelector('#geo-map-result canvas').dataset.markers, '1');
  app.destroy();
});

for (const view of ['geo-map', 'topology']) for (const capacity of ['one-slot-deficit', 'zero-remaining', 'exact-fit']) {
  test(`${view} selector admission is atomic at ${capacity} and recovers without refetch`, async () => {
    const queue = []; let requests = 0;
    const next = report('selector-admission', { results: [compactTraceResult('budget.example')], compact_topology: compactTopology() });
    const { app, dom, document } = setup(async () => { requests++; return response(JSON.stringify(next)); }, {
      url: `https://budget.example/#${view}`,
      scheduler: { schedule(callback) { queue.push(callback); return queue.length; }, cancel() {} },
      configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
    });
    try {
      const navigate = async target => { document.querySelector(`[data-view-link="${target}"]`).click(); await flush(); drain(queue); };
      await flush(); await app.start('topology'); drain(queue);
      const filter = document.querySelector(view === 'geo-map' ? '#geo-target-filter' : '#topology-target-filter');
      const root = document.querySelector(view === 'geo-map' ? '#geo-map-result' : '#topology-result');
      const status = document.querySelector(view === 'geo-map' ? '#geo-render-status' : '#topology-render-status');
      const catalogElements = filter.querySelectorAll('*').length;
      assert.equal(catalogElements, view === 'geo-map' ? 11 : 14);
      filter.querySelector('[data-filter-action="none"]').click(); drain(queue);
      const owned = app.getOwnedReport('topology'), raw = JSON.stringify(owned);
      await navigate('diagnostics');
      const ballast = document.createElement('div'); document.body.append(ballast);
      const before = capacity === 'zero-remaining' ? MAX_DOCUMENT_ELEMENTS : MAX_DOCUMENT_ELEMENTS - catalogElements + (capacity === 'one-slot-deficit' ? 1 : 0);
      ballast.append(...Array.from({ length: before - document.querySelectorAll('*').length }, () => document.createElement('i')));
      assert.equal(document.querySelectorAll('*').length, before);
      const ballastElements = [...ballast.children];
      let peak = before;
      for (const method of ['append', 'replaceChildren']) {
        const original = dom.window.Element.prototype[method];
        dom.window.Element.prototype[method] = function (...items) {
          const value = original.apply(this, items);
          peak = Math.max(peak, document.querySelectorAll('*').length);
          return value;
        };
      }
      await navigate(view);
      assert.ok(peak <= MAX_DOCUMENT_ELEMENTS, `publication peak ${peak} exceeds document ceiling`);
      assert.deepEqual([...ballast.children], ballastElements, 'foreign capacity must not be reclaimed');
      assert.equal(document.querySelector('#topology-workspace').dataset.state, 'render-limited');
      assert.equal(root.childElementCount, 0, 'no map may masquerade as fully controllable');
      assert.equal(root.getAttribute('aria-busy'), 'false');
      assert.equal(document.querySelector('#download-topology').disabled, false);
      assert.equal(app.getOwnedReport('topology'), owned);
      if (capacity === 'exact-fit') {
        assert.equal(document.querySelectorAll('*').length, MAX_DOCUMENT_ELEMENTS);
        assert.equal(filter.querySelectorAll('*').length, catalogElements);
        assert.equal(filter.querySelector('input[data-target-index]').checked, false);
        for (const action of ['all', 'none']) {
          const button = filter.querySelector(`[data-filter-action="${action}"]`); button.focus(); button.click(); drain(queue);
          assert.equal(document.activeElement, filter.querySelector(`[data-filter-action="${action}"]`));
          assert.equal(document.querySelectorAll('*').length, MAX_DOCUMENT_ELEMENTS);
        }
      } else {
        assert.equal(document.querySelectorAll('*').length, before, 'refusal publishes zero elements');
        assert.equal(filter.querySelectorAll('*').length, 0, 'never publish a partial catalog');
        assert.match(filter.textContent, /문서 요소 한도.*선택/);
        assert.match(status.textContent, /선택.*유지.*다시/);
      }
      ballast.remove(); await navigate('diagnostics'); await navigate(view);
      assert.equal(filter.querySelectorAll('*').length, catalogElements);
      assert.equal(filter.querySelector('input[data-target-index]').checked, false, 'all-off selection survives refusal');
      assert.doesNotMatch(filter.textContent, /문서 요소 한도/);
      filter.querySelector('[data-filter-action="all"]').click(); drain(queue);
      assert.ok(root.querySelector('canvas'), 'normal action recovers full rendering');
      assert.equal(filter.querySelector('input[data-target-index]').checked, true);
      assert.equal(requests, 1); assert.equal(app.getOwnedReport('topology'), owned); assert.equal(JSON.stringify(owned), raw);
      assert.ok(peak <= MAX_DOCUMENT_ELEMENTS);
    } finally { app.destroy(); dom.window.close(); }
  });
}

test('topology checkbox keeps focus across its synchronous filter rebuild', async () => {
  const jobs = []; let id = 0;
  const scheduler = { schedule(callback) { jobs.push({ id: ++id, callback }); return id; }, cancel() {} };
  const topologyReport = report('focus-topology', {
    results: [compactTraceResult('focus.example')],
    compact_topology: compactTopology()
  });
  const { app, document } = setup(async () => response(JSON.stringify(topologyReport)), { url: 'https://focus.example/#topology', scheduler });
  await app.start('topology');
  while (jobs.length) jobs.shift().callback();
  const checkbox = document.querySelector('[data-target-index="0"]');
  checkbox.focus(); checkbox.checked = false;
  checkbox.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
  assert.equal(document.activeElement, document.querySelector('[data-target-index="0"]'));
});

test('topology all and none actions restore focus across synchronous rebuilds', async () => {
  const jobs = []; let id = 0;
  const scheduler = { schedule(callback) { jobs.push({ id: ++id, callback }); return id; }, cancel() {} };
  const topologyReport = report('focus-actions', {
    results: [compactTraceResult('focus.example')],
    compact_topology: compactTopology()
  });
  const { app, document } = setup(async () => response(JSON.stringify(topologyReport)), { url: 'https://focus.example/#topology', scheduler });
  await app.start('topology');
  while (jobs.length) jobs.shift().callback();
  for (const action of ['none', 'all']) {
    const button = document.querySelector(`[data-filter-action="${action}"]`);
    button.focus(); button.click();
    assert.equal(document.activeElement, document.querySelector(`[data-filter-action="${action}"]`));
    while (jobs.length) jobs.shift().callback();
  }
});

test('zero selected targets renders a bounded explicit empty state without scheduling work', async () => {
  const jobs = []; let id = 0;
  const scheduler = { schedule(callback) { jobs.push({ id: ++id, callback }); return id; }, cancel() {} };
  const topologyReport = report('empty-selection', {
    results: [compactTraceResult('focus.example')],
    compact_topology: compactTopology()
  });
  const { app, document } = setup(async () => response(JSON.stringify(topologyReport)), { url: 'https://empty.example/#topology', scheduler });
  await app.start('topology');
  while (jobs.length) jobs.shift().callback();
  const none = document.querySelector('[data-filter-action="none"]');
  none.focus(); none.click();

  assert.equal(jobs.length, 0);
  assert.equal(document.activeElement, document.querySelector('[data-filter-action="none"]'));
  assert.equal(document.querySelectorAll('#topology-result .topology-empty-state').length, 1);
  assert.match(document.querySelector('#topology-result').textContent, /선택.*0|0.*선택/);
  assert.match(document.querySelector('#topology-render-status').textContent, /0/);
  assert.match(document.querySelector('#topology-result-summary').textContent, /노드 0\/0.*링크 0\/0.*경로 0\/0/);
  assert.equal(document.querySelector('#topology-result').getAttribute('aria-busy'), 'false');
  assert.ok(document.querySelectorAll('*').length <= 1200);
});

test('destroy then recreate resets topology view controls and leaves stale mode owners inert', () => {
  const dom = new JSDOM(markup, { url: 'https://hmr-view.example/#topology' });
  const document = dom.window.document;
  const first = createApp({ document, window: dom.window, fetchImpl: async () => response('{}') });
  const threeD = document.querySelector('[name="topology-view-mode"][value="3d"]');
  threeD.checked = true;
  threeD.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(document.querySelector('#topology-view-status').textContent, '3D 그래프');
  first.destroy();

  const second = createApp({ document, window: dom.window, fetchImpl: async () => response('{}') });
  assert.equal(document.querySelector('[name="topology-view-mode"][value="2d"]').checked, true);
  assert.equal(document.querySelector('[name="topology-view-mode"][value="3d"]').checked, false);
  assert.equal(document.querySelector('#topology-view-status').textContent, '2D 그래프');
  second.destroy();
});

test('destroy then recreate on the same document behaves like HMR without duplicate owners', async () => {
  const dom = new JSDOM(markup, { url: 'https://hmr.example/#diagnostics' });
  let oldFetches = 0; let newFetches = 0;
  const oldApp = createApp({ document: dom.window.document, window: dom.window, fetchImpl: async () => { oldFetches++; return response(JSON.stringify(report('old'))); } });
  assert.equal(oldApp.destroy(), true);
  const newApp = createApp({ document: dom.window.document, window: dom.window, fetchImpl: async () => { newFetches++; return response(JSON.stringify(report('new'))); } });
  submit(dom.window.document); await flush();
  assert.equal(oldFetches, 0);
  assert.equal(newFetches, 1);
  assert.equal(newApp.getState().diagnostics.result.report.id, 'new');
  assert.doesNotMatch(dom.window.document.querySelector('#analysis-report').textContent, /\bnew\b/);
  assert.equal(newApp.destroy(), true);
});

test('repeat count applies to non-trace checks in one POST, extends the timer and retires stale replies', async () => {
  const calls = [], delays = [], pending = deferred();
  const { dom, app, document } = setup((_url, init) => {
    calls.push({ body: JSON.parse(init.body), signal: init.signal });
    return calls.length === 1 ? pending.promise : response(JSON.stringify(report('single')));
  }, { clock: () => 1000, setTimer: (_, ms) => delays.push(ms), clearTimer() {} });
  try {
    const field = document.querySelector('#samples');
    assert.ok(field?.labels.length, 'the repeat count needs a visible label');
    assert.equal(field.value, '1');
    const edit = value => {
      field.value = value;
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    };
    edit('8');
    const first = app.start('diagnostics');
    assert.deepEqual(calls[0].body, { timeout_ms: 5000, targets: [
      { kind: 'dns', address: 'example.com', samples: 8 },
      { kind: 'tcp', address: '1.1.1.1:443', samples: 8 },
      { kind: 'https', address: 'https://example.com', expected_status: 200, samples: 8 },
      { kind: 'traceroute', address: 'example.com' }
    ] });
    assert.deepEqual(delays, [55000]);
    edit('1');
    assert.equal(calls[0].signal.aborted, true);
    await app.start('diagnostics');
    pending.resolve(response(JSON.stringify(report('late'))));
    await first;
    assert.equal(app.getState().diagnostics.result.report.id, 'single');
    assert.equal(calls.length, 2);
    assert.ok(calls[1].body.targets.every(target => !Object.hasOwn(target, 'samples')));
    edit('2');
    assert.equal(document.querySelector('#download-human').disabled, true);
    assert.equal(document.querySelector('#report-section').hidden, true);
  } finally { app.destroy(); dom.window.close(); }
});

test('an invalid repeat draft never submits or blocks a traceroute-only form', async () => {
  const calls = [];
  const { dom, app, document } = setup((_url, init) => {
    calls.push(JSON.parse(init.body));
    return response(JSON.stringify(report('trace')));
  });
  try {
    const field = document.querySelector('#samples');
    assert.ok(field);
    for (const invalid of ['', '0', '1.5', '11']) {
      field.value = invalid;
      assert.equal(field.checkValidity(), false);
      document.querySelector('#run').click();
      await app.start('diagnostics');
      assert.equal(calls.length, 0);
    }
    for (const remove of [...document.querySelectorAll('#targets button')].slice(0, 3)) remove.click();
    assert.equal(field.disabled, true);
    document.querySelector('#run').click();
    await flush();
    assert.deepEqual(calls, [{ timeout_ms: 5000, targets: [{ kind: 'traceroute', address: 'example.com' }] }]);
    const kind = document.querySelector('#targets select');
    kind.value = 'ssh';
    kind.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.equal(field.disabled, false);
    assert.equal(field.value, '11');
    assert.equal(field.checkValidity(), false);
    field.value = '10';
    await app.start('diagnostics');
    assert.equal(calls[1].targets[0].samples, 10);
  } finally { app.destroy(); dom.window.close(); }
});

test('WEB-03 native expected-status validation follows the active target kind without losing its draft', async t => {
  const addresses = {
    dns: 'example.test', tcp: '192.0.2.20:443',
    http: 'http://example.test/health', https: 'https://example.test/health'
  };
  for (const invalidStatus of ['99', '600']) {
    for (const inactiveKind of ['dns', 'tcp']) {
      for (const httpKind of ['http', 'https']) {
        await t.test(`${httpKind} ${invalidStatus} → ${inactiveKind} → ${httpKind}`, async () => {
          const requests = [];
          const { dom, document, app } = setup(async (url, init) => {
            const payload = JSON.parse(init.body);
            requests.push({ url, method: init.method, payload });
            const { kind, address, expected_status } = payload.targets[0];
            const details = kind === 'tcp'
              ? { local_address: '192.0.2.10:50000', remote_address: '192.0.2.20:443' }
              : ['http', 'https'].includes(kind) ? { expected_status, status_code: expected_status } : {};
            return response(JSON.stringify(report('native-expected-status', { results: [result({ kind, address, details })] })));
          });
          try {
            // Keep one real row via the app's controls so no other target can mask validation.
            for (const extra of [...document.querySelectorAll('#targets .target-row')].slice(1)) extra.querySelector('.icon-button').click();
            const row = document.querySelector('#targets .target-row');
            const select = row.querySelector('select');
            const address = row.querySelector('input:not(.expected)');
            const expected = row.querySelector('.expected');
            const form = document.querySelector('#check-form');
            const run = document.querySelector('#run');
            const invalidControls = [];
            let submissions = 0;
            form.addEventListener('invalid', event => invalidControls.push(event.target), true);
            form.addEventListener('submit', () => { submissions++; });
            const changeKind = kind => {
              select.value = kind;
              select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
              address.value = addresses[kind];
              address.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
            };
            const changeStatus = value => {
              expected.value = value;
              expected.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
            };
            const rangeError = invalidStatus === '99' ? 'rangeUnderflow' : 'rangeOverflow';
            assert.equal(form.noValidate, false);
            assert.equal(run.formNoValidate, false);
            changeKind(httpKind);
            changeStatus(invalidStatus);
            assert.equal(expected.validity[rangeError], true);

            // Do not use submit(document) or app.start(): both skip native constraints.
            form.requestSubmit(run); await flush();
            assert.equal(requests.length, 0, 'an active out-of-range HTTP status must not dispatch');
            assert.equal(submissions, 0);
            assert.deepEqual(invalidControls, [expected], 'the expected-status field is the only invalid control');

            changeKind(inactiveKind);
            invalidControls.length = 0;
            form.requestSubmit(run); await flush();
            assert.equal(requests.length, 1, `${inactiveKind} must dispatch despite the retained ${invalidStatus} HTTP draft`);
            assert.equal(submissions, 1);
            assert.deepEqual(invalidControls, []);
            assert.deepEqual(requests[0], {
              url: 'http://localhost:9090/api/v1/reports?geo_details=1', method: 'POST',
              payload: { targets: [{ kind: inactiveKind, address: addresses[inactiveKind] }], timeout_ms: 5000 }
            }, 'inactive expected_status must be absent, not zeroed or sent with its old value');
            assert.equal(expected.value, invalidStatus, 'deactivation must preserve the invalid draft');
            assert.equal(expected.hidden, true);
            assert.equal(expected.disabled, true);
            assert.equal(expected.willValidate, false);
            assert.equal(form.checkValidity(), true);
            assert.equal(app.getState().diagnostics.phase, 'ready');

            changeKind(httpKind);
            assert.equal(expected.value, invalidStatus, 'reactivation must restore the same draft');
            assert.equal(expected.hidden, false);
            assert.equal(expected.disabled, false);
            assert.equal(expected.willValidate, true);
            assert.equal(expected.validity[rangeError], true);
            invalidControls.length = 0;
            form.requestSubmit(run); await flush();
            assert.equal(requests.length, 1, 'returning to HTTP(S) must reject the draft before dispatch');
            assert.equal(submissions, 1, 'native validation must stop the submit event, not just the fetch');
            assert.deepEqual(invalidControls, [expected]);
            assert.equal(expected.value, invalidStatus, 'a rejected submission must not clear the draft');
            // jsdom reports the invalid control; interactive error focus is a Chromium acceptance check.

            for (const validStatus of [200, 204]) {
              changeStatus(String(validStatus));
              invalidControls.length = 0;
              const previousRequests = requests.length;
              form.requestSubmit(run); await flush();
              assert.equal(requests.length, previousRequests + 1, 'an explicit valid HTTP status still dispatches');
              assert.equal(submissions, requests.length);
              assert.deepEqual(invalidControls, []);
              assert.deepEqual(requests.at(-1).payload, {
                targets: [{ kind: httpKind, address: addresses[httpKind], expected_status: validStatus }], timeout_ms: 5000
              }, 'active HTTP(S) must retain the exact numeric expectation');
              assert.equal(expected.value, String(validStatus));
              assert.equal(expected.willValidate, true);
              assert.equal(form.checkValidity(), true);
              assert.equal(app.getState().diagnostics.phase, 'ready');
              const observed = app.getOwnedReport('diagnostics').results[0];
              assert.equal(observed.kind, httpKind);
              assert.equal(observed.status, 'healthy');
              assert.equal(observed.details.expected_status, validStatus);
              assert.equal(observed.details.status_code, validStatus);
            }
          } finally { app.destroy(); dom.window.close(); }
        });
      }
    }
  }
});

test('console appearance follows the selected tool without submitting drafts or leaving listeners behind', () => {
  for (const lang of ['ko', 'en']) {
    let calls = 0;
    const { app, document, dom } = setup(() => { calls++; }, { url: `https://ui.example.test/?lang=${lang}` });
    try {
      const theme = document.querySelector('#theme-toggle');
      const rail = document.querySelector('#sidebar-toggle');
      assert.ok(theme && rail, 'both presentation controls should be available');
      assert.equal(theme.getAttribute('aria-label'), lang === 'ko' ? '다크 모드' : 'Dark mode');
      assert.equal(theme.getAttribute('aria-pressed'), 'false');
      assert.equal(rail.getAttribute('aria-expanded'), 'true');
      assert.equal(document.querySelectorAll('.main-nav a svg[aria-hidden="true"]').length, 6);
      const host = document.querySelector('#preset-host');
      host.value = 'draft.example';
      theme.click(); rail.click();
      assert.equal(document.documentElement.dataset.theme, 'dark');
      assert.equal(theme.getAttribute('aria-pressed'), 'true');
      assert.equal(rail.getAttribute('aria-expanded'), 'false');
      assert.equal(rail.getAttribute('aria-label'), lang === 'ko' ? '메뉴 펼치기' : 'Expand sidebar');
      for (const link of document.querySelectorAll('.main-nav a')) {
        assert.equal(link.title, lexLabel(`nav.${link.dataset.viewLink}`, lang));
        link.click();
        assert.equal(link.getAttribute('aria-current'), 'page');
        assert.equal(document.documentElement.dataset.theme, 'dark');
      }
      assert.equal(host.value, 'draft.example');
      assert.equal(calls, 0);
      app.destroy();
      theme.click(); rail.click();
      assert.equal(theme.getAttribute('aria-pressed'), 'true');
      assert.equal(rail.getAttribute('aria-expanded'), 'false');
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('console chrome preserves the document space for the maximum Geo catalog and its accessible list', () => {
  const { app, document, dom } = setup();
  try {
    // The old header occupied 45 elements. At 20 retained checks + 20 routes
    // the Geo canvas, complete legend and 26 list slots use the remaining budget.
    const chrome = document.querySelectorAll('.console-sidebar, .console-sidebar *, .product-header, .product-header *');
    assert.ok(chrome.length <= 45, `${chrome.length} chrome elements reduce the accessible Geo page`);
  } finally { app.destroy(); dom.window.close(); }
});

test('blocked local storage does not disable theme switching or the diagnosis form', () => {
  const dom = new JSDOM(markup, { url: 'https://ui.example.test/' });
  Object.defineProperty(dom.window, 'localStorage', { get() { throw new Error('denied'); } });
  const app = createApp({ window: dom.window, document: dom.window.document });
  try {
    const doc = dom.window.document;
    const theme = doc.querySelector('#theme-toggle');
    assert.ok(theme, 'theme toggle must be available without storage');
    theme.click();
    assert.equal(doc.documentElement.dataset.theme, 'dark');
    theme.click();
    assert.equal(doc.documentElement.dataset.theme, 'light');
    assert.equal(doc.querySelector('#run').disabled, false);
  } finally { app.destroy(); dom.window.close(); }
});

test('workspace title follows the current tool without losing the draft or submitting it', () => {
  for (const lang of ['ko', 'en']) {
    let calls = 0;
    const { app, document, dom } = setup(() => { calls++; }, { url: `https://ui.example.test/?lang=${lang}#topology` });
    try {
      const host = document.querySelector('#preset-host');
      host.value = 'draft.example';
      const links = [...document.querySelectorAll('.main-nav a')];
      for (const view of ['topology', 'geo-map', 'ip-labels', 'common-prefix', 'tls-expiry', 'diagnostics']) {
        const active = links.find(link => link.dataset.viewLink === view);
        if (view !== 'topology') active.click();
        const title = view === 'diagnostics' ? lexLabel('ui.title', lang) : lexLabel(`nav.${view}`, lang);
        assert.equal(document.querySelector('h1').textContent, title);
        if (view === 'diagnostics') assert.equal(document.activeElement, document.querySelector('.view-title h1'));
        assert.equal(document.title, `${title} · CheckNetwork`);
        const local = ['ip-labels', 'common-prefix'].includes(view);
        const scope = document.querySelector('.view-title .lead').textContent;
        assert.match(scope, local ? (lang === 'ko' ? /브라우저/ : /browser/) : (lang === 'ko' ? /API 서버/ : /API server/));
        if (local) assert.doesNotMatch(scope, /API/);
        assert.deepEqual(links.filter(link => link.hasAttribute('aria-current')), [active]);
        assert.equal(active.textContent.trim(), lexLabel(`nav.${view}`, lang));
      }
      assert.equal(host.value, 'draft.example');
      assert.equal(calls, 0);
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('quick setup previews the actual protocols, separate from the named editable check list', () => {
  for (const lang of ['ko', 'en']) {
    const { app, document, dom } = setup(undefined, { url: `https://ui.example.test/?lang=${lang}` });
    try {
      const form = document.querySelector('#check-form');
      assert.equal(form.getAttribute('aria-labelledby'), 'setup-title');
      assert.ok(form.contains(document.querySelector('#setup-title')));
      assert.ok(!form.contains(document.querySelector('#symptom-presets')));
      for (const preset of SYMPTOM_PRESETS) {
        const button = document.querySelector(`[data-symptom="${preset.code}"]`);
        const kinds = preset.kinds.map(kind => kind === 'traceroute' ? 'Traceroute' : kind.toUpperCase());
        const greeting = lang === 'ko' ? '서버 인사말' : 'Server greeting';
        assert.equal(button.getAttribute('aria-description'), preset.code === 'ssh' ? greeting : kinds.join(' + '));
        assert.equal(button.getAttribute('aria-label'), lexLabel(`symptom.${preset.code}`, lang));
        assert.equal(button.getAttribute('aria-controls'), 'targets');
      }
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('collapsed additional checks identify only the options still applicable to the editable rows', () => {
  const { app, document, dom } = setup();
  try {
    const summary = document.querySelector('#extra-checks summary');
    const flag = document.querySelector('#compare-families');
    const type = document.querySelector('#dns-record');
    const change = (field, value) => { field.value = value; field.dispatchEvent(new dom.window.Event('change', { bubbles: true })); };
    const base = summary.textContent;
    flag.click();
    change(type, 'MX');
    assert.equal(summary.parentElement.open, false);
    assert.match(summary.textContent, /IPv4.*IPv6.*DNS.*MX/);
    const rows = document.querySelectorAll('#targets select');
    change(rows[0], 'http');
    assert.match(summary.textContent, /IPv6/);
    assert.doesNotMatch(summary.textContent, /MX/);
    change(rows[1], 'https');
    assert.equal(summary.parentElement.hidden, true);
    assert.equal(summary.textContent, base);
    change(rows[0], 'dns');
    assert.match(summary.textContent, /DNS.*MX/);
    assert.doesNotMatch(summary.textContent, /IPv6/);
  } finally { app.destroy(); dom.window.close(); }
});

test('setup identifies where checks run, counts rows and protects the final check', () => {
  const { app, document, dom } = setup();
  try {
    assert.match(document.querySelector('.lead').textContent, /API 서버/);
    const count = document.querySelector('#target-count');
    assert.match(count.textContent, /4\s*\/\s*20/);
    const rows = document.querySelector('#targets').children;
    assert.match(rows[2].querySelector('.expected').labels[0].textContent, /기대 상태/);
    while (rows.length > 1) rows[0].querySelector('button').click();
    assert.match(count.textContent, /1\s*\/\s*20/);
    assert.equal(rows[0].querySelector('button').disabled, true);
    assert.equal(document.activeElement, rows[0].querySelector('input'));
    document.querySelector('#add-target').click();
    assert.match(count.textContent, /2\s*\/\s*20/);
    assert.equal(rows[0].querySelector('button').disabled, false);
  } finally { app.destroy(); dom.window.close(); }
});

test('English diagnostics keep the form, accessible row names and request controls in the selected language', async () => {
  const pending = deferred();
  const { app, document, dom } = setup(() => pending.promise, { url: 'https://ui.example.test/?lang=en' });
  const get = selector => document.querySelector(selector);
  try {
    assert.equal(document.documentElement.lang, 'en');
    assert.match(get('.main-nav [aria-current]').textContent, /Diagnostics/);
    assert.match(get('.lead').textContent, /API server/);
    assert.match(get('#setup-title').textContent, /checks/i);
    assert.match(get('#target-count').textContent, /4 \/ 20/);
    assert.match(get('#timeout').labels[0].textContent, /Timeout/);
    assert.match(get('#targets .expected:not([hidden])').labels[0].textContent, /Expect/);
    assert.match(get('#analysis-title').textContent, /Results/);
    assert.doesNotMatch(get('#diagnostics-view').textContent + get('#connection-settings').textContent, /[가-힣]/);
    get('#targets button').click(); get('#add-target').click();
    assert.equal(get('#targets .target-row:last-child select').getAttribute('aria-label'), 'Check 4 type');
    assert.equal(get('#targets .expected:not([hidden])').getAttribute('aria-label'), 'Check 2 expected HTTP status');
    assert.equal(get('#targets .icon-button').getAttribute('aria-label'), 'Remove check 1');
    assert.match(get('#request-live').textContent, /4 checks/);
    get('#targets .target-row:last-child > input').value = 'example.test';
    const request = app.start('diagnostics');
    assert.match(get('#run').textContent, /Running/);
    assert.match(get('#cancel-diagnostics').textContent, /Cancel/);
    assert.match(get('#request-live').textContent, /started/);
    get('#cancel-diagnostics').click();
    assert.match(get('#run').textContent, /Run checks/);
    assert.match(get('#diagnostics-state-message').textContent, /cancelled/i);
    assert.equal(document.activeElement, get('#run'));
    pending.resolve(response(JSON.stringify(report('late')))); await request;
    assert.equal(app.getState().diagnostics.phase, 'cancelled');
  } finally { app.destroy(); dom.window.close(); }
});

test('English connection feedback and diagnostic recovery follow the selected language without resubmitting', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/api-error-contract.json', import.meta.url), 'utf8'));
  const errors = ['unauthorized', 'rate_limited'].map(code => contract.errors.find(item => item.code === code));
  let posts = 0;
  const { dom, app, document } = setup(async () => {
    const fixture = errors[posts++];
    return response(fixture.body, fixture.status, { 'Retry-After': '30' });
  }, { url: 'https://ui.example.test/?lang=en', clock: () => 1000 });
  const get = selector => document.querySelector(selector);
  try {
    await app.start('diagnostics');
    assert.equal(document.activeElement, get('#bearer-token'));
    assert.match(get('#request-alert').textContent, /Next step:.*API URL.*authentication/);
    get('#apply-bearer').click();
    assert.match(get('#credential-status').textContent, /enter.*credential/i);
    get('#clear-bearer').click();
    assert.match(get('#credential-status').textContent, /cleared/i);
    get('#run').focus(); // A new run from the form, not an active settings draft.
    await app.start('diagnostics');
    assert.equal(document.activeElement, get('#request-alert'));
    assert.match(get('#error').textContent, /30 seconds/);
    assert.doesNotMatch(get('#request-alert').textContent + get('#error').textContent, /[가-힣]|HOSTILE-SERVER-PROSE/);
    assert.equal(posts, 2);
  } finally { app.destroy(); dom.window.close(); }
});

test('English retry hints use a singular second at the lower bound', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/api-error-contract.json', import.meta.url), 'utf8'));
  const limit = contract.errors.find(item => item.code === 'rate_limited');
  const { dom, app, document } = setup(async () => response(limit.body, limit.status, { 'Retry-After': '1' }),
    { url: 'https://ui.example.test/?lang=en', clock: () => 1000 });
  try {
    await app.start('diagnostics');
    assert.match(document.querySelector('#request-alert').textContent, /1 second\b/);
  } finally { app.destroy(); dom.window.close(); }
});

test('target rows stop exactly at 20 and survive remove, re-add, and HMR without leaked ownership', t => {
  let audit;
  const { dom, document, app } = setup(undefined, { configureWindow(win) {
    const prototype = win.EventTarget.prototype;
    const add = prototype.addEventListener;
    const remove = prototype.removeEventListener;
    const registrations = [];
    const belongsToTargetRow = target => target instanceof win.Element && Boolean(target.closest('.target-row'));
    prototype.addEventListener = function (type, handler, options) {
      if (belongsToTargetRow(this)) registrations.push({ target: this, type, handler, options, active: true });
      return add.call(this, type, handler, options);
    };
    prototype.removeEventListener = function (type, handler, options) {
      const registration = registrations.findLast(item => item.active && item.target === this && item.type === type && item.handler === handler);
      if (registration) registration.active = false;
      return remove.call(this, type, handler, options);
    };
    audit = { active: () => registrations.filter(item => item.active).length };
  } });
  const add = document.querySelector('#add-target');
  const status = document.querySelector('#request-live');
  const statusCount = document.querySelectorAll('[role="status"]').length;
  let maximumObserved = document.querySelectorAll('*').length;
  const observe = () => { maximumObserved = Math.max(maximumObserved, document.querySelectorAll('*').length); };
  const rows = () => [...document.querySelectorAll('#targets .target-row')];
  const assertNames = () => rows().forEach((row, offset) => {
    const number = offset + 1;
    assert.equal(row.querySelector('select').getAttribute('aria-label'), `${number}번째 검사 종류`);
    assert.equal(row.querySelector('input:not(.expected)').getAttribute('aria-label'), `${number}번째 검사 주소`);
    assert.equal(row.querySelector('.expected').getAttribute('aria-label'), `${number}번째 기대 HTTP 상태`);
    assert.equal(row.querySelector('.icon-button').getAttribute('aria-label'), `${number}번째 검사 삭제`);
    assert.equal(row.querySelectorAll('[id]').length, 0);
  });

  assert.equal(rows().length, 4);
  assert.equal(audit.active(), 8);
  add.focus();
  for (let count = 4; count < 19; count++) { add.click(); observe(); }
  assert.equal(rows().length, 19, '4→19 accepts exactly fifteen additions');
  assert.equal(document.activeElement, add);
  const listenersAt19 = audit.active();

  add.click(); observe();
  assert.equal(rows().length, 20, '19→20 is accepted');
  assert.equal(audit.active(), listenersAt19 + 2);
  assert.equal(add.disabled, true);
  assert.ok(document.activeElement === add || document.activeElement === rows().at(-1).querySelector('.icon-button'));
  const elementsAt20 = document.querySelectorAll('*').length;
  const listenersAt20 = audit.active();
  for (let index = 0; index < 300; index++) {
    add.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: index % 2 }));
    observe();
  }
  assert.equal(rows().length, 20, '20→304 attempted activations are rejected');
  assert.equal(document.querySelectorAll('*').length, elementsAt20, 'refusal creates no partial DOM');
  assert.equal(audit.active(), listenersAt20, 'refusal creates no listeners');
  assert.equal(document.querySelectorAll('[role="status"]').length, statusCount, 'announcement uses a fixed live region');
  assert.match(status.textContent, /최대 20|20.*maximum/i);
  assert.ok(status.textContent.length <= 80);
  assertNames();

  const removed = rows()[9].querySelector('.icon-button');
  removed.focus(); removed.click(); observe();
  assert.equal(rows().length, 19);
  assert.equal(add.disabled, false);
  assert.equal(audit.active(), listenersAt20 - 2, 'removed row listeners detach immediately');
  assert.equal(document.activeElement, rows()[9].querySelector('.icon-button'), 'focus moves to the relevant surviving remove control');
  assertNames();

  add.click(); observe();
  assert.equal(rows().length, 20);
  assert.equal(add.disabled, true);
  assert.equal(audit.active(), listenersAt20);
  assertNames();

  app.destroy();
  assert.equal(audit.active(), 0, 'destroy detaches every row listener');
  const recreated = createApp({ document, window: dom.window, fetchImpl: async () => response(JSON.stringify(report('hmr'))) });
  assert.equal(rows().length, 20, 'HMR adopts rather than duplicates retained rows');
  assert.equal(audit.active(), listenersAt20);
  const retainedSelect = rows()[0].querySelector('select');
  retainedSelect.value = 'https';
  retainedSelect.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(rows()[0].querySelector('.expected').hidden, false, 'successor owns retained row behavior');
  rows().at(-1).querySelector('.icon-button').click();
  assert.equal(rows().length, 19);
  add.click(); observe();
  assert.equal(rows().length, 20, 'successor owns Add exactly once');
  recreated.destroy();
  assert.equal(audit.active(), 0);
  const staleCount = rows().length;
  rows()[0].querySelector('.icon-button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  add.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  assert.equal(rows().length, staleCount, 'destroyed app controls cannot mutate retained rows');
  assert.ok(maximumObserved <= 1200, `target row peak ${maximumObserved}`);
  t.diagnostic(`target row DOM peak=${maximumObserved}`);
});

test('target row admission counts hidden retained views and accepts exact DOM fit but rejects plus one atomically', t => {
  function boundary(extra) {
    let audit;
    const value = setup(undefined, { configureWindow(win) {
      const prototype = win.EventTarget.prototype;
      const add = prototype.addEventListener;
      const remove = prototype.removeEventListener;
      const registrations = [];
      const belongsToTargetRow = target => target instanceof win.Element && Boolean(target.closest('.target-row'));
      prototype.addEventListener = function (type, handler, options) {
        if (belongsToTargetRow(this)) registrations.push({ target: this, type, handler, active: true });
        return add.call(this, type, handler, options);
      };
      prototype.removeEventListener = function (type, handler, options) {
        const registration = registrations.findLast(item => item.active && item.target === this && item.type === type && item.handler === handler);
        if (registration) registration.active = false;
        return remove.call(this, type, handler, options);
      };
      audit = { active: () => registrations.filter(item => item.active).length };
    } });
    const { dom, document } = value;
    const add = document.querySelector('#add-target');
    for (let count = 4; count < 19; count++) add.click();
    assert.equal(document.querySelectorAll('#targets .target-row').length, 19);
    const candidate = document.querySelector('#target-template').content.firstElementChild;
    const candidateElements = candidate.querySelectorAll('*').length + 1;
    const ballastElements = 1200 - document.querySelectorAll('*').length - candidateElements + extra;
    assert.ok(ballastElements >= 1);
    const ballast = document.createElement('aside');
    ballast.dataset.retainedViewBallast = 'true';
    ballast.append(...Array.from({ length: ballastElements - 1 }, () => document.createElement('i')));
    const retainedView = document.querySelector('#ip-labels-view');
    assert.equal(retainedView.hidden, true);
    retainedView.append(ballast);
    const before = {
      elements: document.querySelectorAll('*').length,
      listeners: audit.active(),
      statusNodes: document.querySelectorAll('[role="status"]').length
    };
    let peak = before.elements;
    add.focus();
    for (let index = 0; index < (extra ? 100 : 1); index++) {
      add.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, detail: index % 2 }));
      peak = Math.max(peak, document.querySelectorAll('*').length);
    }
    return { ...value, add, audit, before, peak, candidateElements };
  }

  const exact = boundary(0);
  assert.equal(exact.document.querySelectorAll('#targets .target-row').length, 20);
  assert.equal(exact.document.querySelectorAll('*').length, 1200);
  assert.equal(exact.audit.active(), exact.before.listeners + 2);
  assert.equal(exact.add.disabled, true);
  assert.ok(exact.peak <= 1200);
  exact.app.destroy();

  const plusOne = boundary(1);
  assert.equal(plusOne.before.elements, 1200 - plusOne.candidateElements + 1);
  assert.equal(plusOne.document.querySelectorAll('#targets .target-row').length, 19);
  assert.equal(plusOne.document.querySelectorAll('*').length, plusOne.before.elements, 'DOM-budget refusal commits no nodes');
  assert.equal(plusOne.audit.active(), plusOne.before.listeners, 'DOM-budget refusal commits no listeners');
  assert.equal(plusOne.document.querySelectorAll('[role="status"]').length, plusOne.before.statusNodes);
  assert.equal(plusOne.add.disabled, false, 'a later retained-view removal can make Add admissible');
  assert.equal(plusOne.document.activeElement, plusOne.add);
  assert.match(plusOne.document.querySelector('#request-live').textContent, /문서.*요소.*한도|document.*element.*limit/i);
  assert.ok(plusOne.document.querySelector('#request-live').textContent.length <= 80);
  assert.ok(plusOne.peak <= 1200, `plus-one target peak ${plusOne.peak}`);
  plusOne.app.destroy();
  t.diagnostic(`target DOM exact=${exact.peak}, plus-one=${plusOne.peak}`);
});

test('initial stored-label render failure destroys partial app before rethrow and recreation has one submission', async () => {
  const dom = new JSDOM(markup, { url: 'https://bootstrap.example/#ip-labels' });
  dom.window.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify([{ ip: '192.0.2.4', label: 'stored', note: '' }]));
  let abandonedFetches = 0;
  assert.throws(() => createApp({
    document: dom.window.document,
    window: dom.window,
    fetchImpl: async () => { abandonedFetches++; return response(JSON.stringify(report('abandoned'))); },
    scheduleLabelRender: () => { throw new Error('label scheduler failed'); }
  }), /label scheduler failed/);

  let recreatedFetches = 0;
  const recreated = createApp({
    document: dom.window.document,
    window: dom.window,
    fetchImpl: async () => { recreatedFetches++; return response(JSON.stringify(report('recreated'))); }
  });
  submit(dom.window.document); await flush();
  assert.equal(abandonedFetches, 0);
  assert.equal(recreatedFetches, 1);
  assert.equal(recreated.getState().diagnostics.result.report.id, 'recreated');
  assert.doesNotMatch(dom.window.document.querySelector('#analysis-report').textContent, /recreated/);
  recreated.destroy();
});

test('bootstrap exposes idle workspaces, concise live regions, and a native focusable import', () => {
  const { document } = setup();
  assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'idle');
  assert.equal(document.querySelector('#request-live').getAttribute('role'), 'status');
  assert.equal(document.querySelector('#request-alert').getAttribute('role'), 'alert');
  assert.equal(document.querySelector('#report-section').hasAttribute('aria-live'), false);
  for (const id of ['topology-render-status', 'geo-render-status']) {
    const status = document.getElementById(id);
    assert.equal(status.getAttribute('role'), 'status', id);
    assert.equal(status.getAttribute('aria-live'), 'polite', id);
    assert.equal(status.getAttribute('aria-atomic'), 'true', id);
  }
  assert.equal(document.querySelector('#geo-map-result').hasAttribute('aria-live'), false);
  const input = document.querySelector('#ip-label-import');
  assert.equal(input.hidden, false);
  assert.notEqual(input.tabIndex, -1);
});

test('stored labels are sanitized, bounded, rewritten, paginated, and progressively inserted', () => {
  const rows = [...labelRows(502), { ip: '999.1.1.1', label: 'bad' }, { ip: '10.0.0.1', label: 'last wins' }];
  const queue = []; const batches = [];
  const { dom, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels',
    scheduleLabelRender: callback => queue.push(callback),
    configureWindow(win) {
      win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(rows));
      const append = win.Element.prototype.append;
      win.Element.prototype.append = function (...nodes) {
        if (this.id === 'ip-label-rows') for (const node of nodes) if (node?.nodeType === 11) batches.push(node.querySelectorAll('*').length);
        return append.apply(this, nodes);
      };
    }
  });
  assert.equal(document.querySelector('#ip-label-rows').children.length, 0, 'scheduled rendering must not synchronously append every row');
  drain(queue);
  const stored = JSON.parse(dom.window.localStorage.getItem('checknetwork.ip-labels.v1'));
  assert.equal(stored.length, 500);
  assert.equal(stored.find(row => row.ip === '10.0.0.1').label, 'last wins');
  assert.match(document.querySelector('#ip-label-message').textContent, /제외|생략/);
  const pages = assertBudgetedLabelPage(document, stored.length);
  assert.equal(document.querySelector('#ip-label-page-status').textContent, `1 / ${pages}`);
  assert.equal(document.querySelector('#ip-label-prev').disabled, true);
  assert.equal(document.querySelector('#ip-label-next').disabled, false);
  assert.ok(batches.length > 1);
  assert.ok(batches.every(count => count <= 100), `oversized insertion batch: ${batches}`);
  assert.ok(document.querySelectorAll('*').length <= 1200);

  const next = document.querySelector('#ip-label-next'); next.focus(); next.click(); drain(queue);
  assert.equal(document.activeElement, next);
  assert.equal(document.querySelector('#ip-label-page-status').textContent, `2 / ${pages}`);
  assertBudgetedLabelPage(document, stored.length);

  const deleted = document.querySelector('#ip-label-rows .mapping-delete'); deleted.focus(); deleted.click(); drain(queue);
  assert.equal(document.activeElement?.classList.contains('mapping-delete'), true, 'delete must move focus to a surviving row action');
});

test('first diagnosis page limits candidate cards and preserves every checklist entry', async () => {
  const wire = await readFile(new URL('../testdata/maximum-analysis-report.json', import.meta.url), 'utf8');
  const { dom, app, document } = setup(async () => response(wire));
  try {
    await app.start('diagnostics');
    assert.equal(document.querySelectorAll('#finding-list .finding').length, 3);
    assert.match(document.querySelector('#finding-page-status').textContent, /1–3.*40/);
    document.querySelector('#action-1').click();
    document.querySelector('#finding-page-next').click();
    assert.ok(document.querySelector('#action-3'));
    document.querySelector('#finding-page-previous').click();
    assert.equal(document.querySelector('#action-1').checked, true);
  } finally { app.destroy(); dom.window.close(); }
});

test('maximum report navigation and budgeted label import stay within the document-wide element budget', async t => {
  const maximum = JSON.parse(await readFile(new URL('../testdata/maximum-analysis-report.json', import.meta.url), 'utf8'));
  const queue = []; let peak = 0;
  const { dom, app, document } = setup(async () => response(JSON.stringify(maximum)), {
    scheduleLabelRender(callback) { queue.push(callback); return callback; }
  });
  const observe = () => { peak = Math.max(peak, document.querySelectorAll('*').length); };
  const drainObserved = () => { while (queue.length) { queue.shift()(); observe(); } };

  await app.start('diagnostics'); observe();
  const initialElements = document.querySelectorAll('*').length;
  const tlsShell = document.querySelectorAll('[data-view-link="tls-expiry"], #tls-expiry-view, #tls-expiry-template');
  assert.equal(tlsShell.length, 3, 'only a navigation link, empty view and inert template are retained');
  assert.ok(initialElements < 1030, 'initial candidate summary is smaller than the legacy all-card mount');
  assert.equal(document.querySelector('#tls-expiry-view').childElementCount, 0);
  document.querySelector('[data-view-link="tls-expiry"]').click(); observe();
  assert.equal(document.querySelector('#analysis-report').childElementCount, 0);
  assert.ok(document.querySelector('#tls-sites'));
  document.querySelector('[data-view-link="ip-labels"]').click();
  assert.equal(document.querySelector('#tls-expiry-view').childElementCount, 0);
  const imported = JSON.stringify(labelRows(500));
  const input = document.querySelector('#ip-label-import');
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'labels.json', size: imported.length, text: async () => imported }] });
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await flush(); drainObserved();

  assertBudgetedLabelPage(document, 500);
  assert.ok(peak <= 1200, `document peak ${peak}`);
  assert.equal(document.querySelector('#analysis-report').childElementCount, 0, 'inactive report is unmounted, not retained hidden');

  document.querySelector('[data-view-link="diagnostics"]').click(); observe();
  assert.equal(document.querySelectorAll('#ip-label-rows tr').length, 0);
  assert.equal(document.querySelectorAll('.finding-toggle').length, 3, 'navigation reconstructs the owned summary');
  assert.ok(document.querySelectorAll('*').length <= initialElements, 'reconstructed report remains no larger than the original mount');
  document.querySelector('[data-view-link="ip-labels"]').click(); drainObserved();
  assertBudgetedLabelPage(document, 500); // Navigation reconstructs the budgeted page.
  assert.ok(peak <= 1200, `document peak after repeated navigation ${peak}`);
  t.diagnostic(`maximum report/label navigation DOM peak=${peak}`);
});

test('label chunk admission accepts an exact 1200-element fit and atomically rejects plus one without partial rows', async t => {
  function addBallast(document, elements) {
    assert.ok(elements >= 1);
    const ballast = document.createElement('aside');
    ballast.append(...Array.from({ length: elements - 1 }, () => document.createElement('i')));
    document.body.append(ballast);
  }
  function boundary(extra) {
    const queue = []; let peak = 0;
    const value = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(labelRows(20))); }
    });
    const observe = () => { peak = Math.max(peak, value.document.querySelectorAll('*').length); };
    assert.equal(queue.length, 1);
    queue.shift()(); observe();
    assert.equal(value.document.querySelectorAll('#ip-label-rows tr').length, 10);
    const secondChunkElements = 90;
    addBallast(value.document, 1200 - value.document.querySelectorAll('*').length - secondChunkElements + extra);
    observe();
    assert.ok(value.document.querySelectorAll('*').length <= 1200);
    queue.shift()(); observe();
    return { ...value, peak };
  }

  const exact = boundary(0);
  assert.equal(exact.document.querySelectorAll('*').length, 1200);
  assert.equal(exact.document.querySelectorAll('#ip-label-rows tr').length, 20);

  const plusOne = boundary(1);
  assert.ok(plusOne.peak <= 1200, `plus-one peak ${plusOne.peak}`);
  assert.equal(exact.document.querySelector('#ip-labels-view').dataset.state, 'ready');
  assert.equal(plusOne.document.querySelectorAll('#ip-label-rows tr').length, 0, 'the first committed chunk is rolled back');
  assert.equal(plusOne.document.querySelector('#ip-labels-view').dataset.state, 'render-limited');
  assert.equal(plusOne.document.querySelector('#ip-labels-view').getAttribute('aria-busy'), 'false');
  assert.match(plusOne.document.querySelector('#ip-label-message').textContent, /문서.*요소.*한도|render.*limit/i);
  assert.ok(plusOne.peak <= 1200, `plus-one peak ${plusOne.peak}`);
  t.diagnostic(`label chunk exact=${exact.peak}, plus-one=${plusOne.peak}`);
});

test('stale label owners cannot publish across navigation, HMR, or hidden topology and Geo disposal', async () => {
  const labelJobs = []; const topologyJobs = [];
  const options = {
    url: 'https://owners.example/#ip-labels',
    scheduleLabelRender(callback) { labelJobs.push(callback); return callback; },
    cancelLabelRender() { throw new Error('injected label cancellation failure'); },
    scheduler: { schedule(callback) { topologyJobs.push(callback); return callback; }, cancel() {} },
    configureWindow(win) {
      win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(labelRows(30)));
      win.HTMLCanvasElement.prototype.getContext = () => null;
    }
  };
  const first = setup(async () => response(JSON.stringify(report('owner-topology', {
    results: [compactTraceResult('owner.example')], compact_topology: compactTopology()
  }))), options);
  const staleFirstChunk = labelJobs.shift();
  first.document.querySelector('[data-view-link="topology"]').click();
  await first.app.start('topology'); drain(topologyJobs);
  first.document.querySelector('[data-view-link="geo-map"]').click(); drain(topologyJobs);
  assert.ok(first.document.querySelector('#geo-map-result').childElementCount > 0);
  first.document.querySelector('[data-view-link="ip-labels"]').click();
  assert.equal(first.document.querySelector('#topology-result').childElementCount, 0);
  assert.equal(first.document.querySelector('#geo-map-result').childElementCount, 0);
  assert.ok(labelJobs.length > 0);
  labelJobs.shift()();
  const currentText = first.document.querySelector('#ip-label-rows').textContent;
  staleFirstChunk?.();
  assert.equal(first.document.querySelector('#ip-label-rows').textContent, currentText);
  assert.ok(first.document.querySelectorAll('*').length <= 1200);

  const staleRemaining = [...labelJobs];
  first.app.destroy();
  const second = createApp({
    document: first.document, window: first.dom.window, fetchImpl: async () => response('{}'),
    scheduleLabelRender(callback) { labelJobs.push(callback); return callback; }
  });
  const successor = labelJobs.at(-1); successor();
  const successorText = first.document.querySelector('#ip-label-rows').textContent;
  for (const callback of staleRemaining) callback();
  assert.equal(first.document.querySelector('#ip-label-rows').textContent, successorText);
  assert.notEqual(first.document.querySelector('#ip-labels-view').dataset.state, 'render-limited');
  assert.ok(first.document.querySelectorAll('*').length <= 1200);
  second.destroy();
});

test('oversized label import rejects before reading file text', async () => {
  let textCalls = 0;
  const { dom, document } = setup();
  const file = { name: 'labels.json', size: 1024 * 1024 + 1, text: async () => { textCalls++; return '[]'; } };
  const input = document.querySelector('#ip-label-import');
  Object.defineProperty(input, 'files', { configurable: true, value: [file] });
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush();
  assert.equal(textCalls, 0);
  assert.match(document.querySelector('#ip-label-message').textContent, /1 MiB|크기/);
});

test('deferred label import from destroyed app cannot overwrite recreated app storage or DOM', async () => {
  const text = deferred();
  const dom = new JSDOM(markup, { url: 'https://labels.example/#ip-labels' });
  const document = dom.window.document;
  const oldApp = createApp({ document, window: dom.window, fetchImpl: async () => response('{}') });
  const input = document.querySelector('#ip-label-import');
  Object.defineProperty(input, 'files', { configurable: true, value: [{ name: 'old.json', size: 64, text: () => text.promise }] });
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await flush();

  oldApp.destroy();
  const newApp = createApp({ document, window: dom.window, fetchImpl: async () => response('{}') });
  document.querySelector('#ip-label-address').value = '198.51.100.9';
  document.querySelector('#ip-label-name').value = 'fresh B';
  document.querySelector('#ip-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  const storageBefore = dom.window.localStorage.getItem('checknetwork.ip-labels.v1');
  const domBefore = document.querySelector('#ip-label-rows').textContent;
  const labelBefore = document.querySelector('#ip-label-rows [data-field="label"]').value;

  text.resolve('[{"ip":"192.0.2.9","label":"stale A"}]');
  await flush(); await flush();
  assert.equal(dom.window.localStorage.getItem('checknetwork.ip-labels.v1'), storageBefore);
  assert.equal(document.querySelector('#ip-label-rows').textContent, domBefore);
  assert.equal(document.querySelector('#ip-label-rows [data-field="label"]').value, labelBefore);
  assert.equal(labelBefore, 'fresh B');
  assert.doesNotMatch(document.body.textContent, /stale A/);
  newApp.destroy();
});

test('manual labels enforce character and record ceilings with explicit status', () => {
  const { dom, document } = setup(undefined, { configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(labelRows(500))); } });
  document.querySelector('#ip-label-address').value = '192.0.2.1';
  document.querySelector('#ip-label-name').value = 'x'.repeat(257);
  document.querySelector('#ip-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.match(document.querySelector('#ip-label-message').textContent, /256/);
  document.querySelector('#ip-label-name').value = 'new label';
  document.querySelector('#ip-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.match(document.querySelector('#ip-label-message').textContent, /500/);
});

test('new request removes prior report, stale A cannot publish or clear B busy, and owner B finalizes', async () => {
  const a = deferred(); const b = deferred(); let calls = 0;
  const { document, app } = setup(() => (++calls === 1 ? a.promise : b.promise));
  submit(document); await flush();
  document.querySelector('#timeout').value = '5001';
  submit(document); await flush();
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'true');
  assert.equal(document.querySelector('#analysis-report').hidden, true);
  a.resolve(response(JSON.stringify(report('A')))); await flush();
  assert.equal(document.querySelector('#analysis-report').textContent.includes('리포트 A'), false);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'true');
  b.resolve(response(JSON.stringify(report('B')))); await flush();
  assert.equal(app.getState().diagnostics.result.report.id, 'B');
  assert.doesNotMatch(document.querySelector('#analysis-report').textContent, /리포트 B/);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
});

test('throwing timer cleanup cannot block request replacement ownership', async () => {
  let calls = 0; let firstAbort = 0;
  const { document, app } = setup((_url, init) => {
    calls++;
    if (calls === 2) return response(JSON.stringify(report('replacement')));
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => {
      firstAbort++;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    }));
  }, { setTimer: () => 1, clearTimer: () => { throw new Error('clear failed'); } });
  const first = app.start('diagnostics'); await flush();
  document.querySelector('#timeout').value = '5001';
  await assert.doesNotReject(app.start('diagnostics'));
  await assert.doesNotReject(first);
  assert.equal(firstAbort, 1);
  assert.equal(calls, 2);
  assert.equal(app.getState().diagnostics.phase, 'ready');
  assert.equal(app.getState().diagnostics.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
});

test('input invalidation aborts, clears ready result immediately, and returns to idle', async () => {
  const { document } = setup(); submit(document); await flush();
  assert.equal(document.querySelector('#analysis-report').hidden, false);
  document.querySelector('#timeout').value = '6000';
  document.querySelector('#timeout').dispatchEvent(new document.defaultView.Event('input', { bubbles: true }));
  assert.equal(document.querySelector('#analysis-report').hidden, true);
  assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'idle');
});

test('throwing timer cleanup cannot block input invalidation ownership cleanup', async () => {
  let aborts = 0;
  const { document, app } = setup((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => {
    aborts++;
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  })), { setTimer: () => 1, clearTimer: () => { throw new Error('clear failed'); } });
  const pending = app.start('diagnostics'); await flush();
  assert.doesNotThrow(() => app.invalidate('diagnostics'));
  await assert.doesNotReject(pending);
  assert.equal(aborts, 1);
  assert.equal(app.getState().diagnostics.phase, 'idle');
  assert.equal(app.getState().diagnostics.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
});

test('explicit cancel aborts once, renders cancelled, and restores run focus', async () => {
  const wait = deferred(); let aborts = 0;
  const { document } = setup((_url, init) => { init.signal.addEventListener('abort', () => aborts++); return wait.promise; });
  submit(document); await flush(); document.querySelector('#cancel-diagnostics').click(); await flush();
  assert.equal(aborts, 1);
  assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'cancelled');
  assert.equal(document.activeElement, document.querySelector('#run'));
});

test('throwing timer cleanup cannot block explicit cancellation ownership cleanup', async () => {
  let aborts = 0;
  const { document, app } = setup((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => {
    aborts++;
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  })), { setTimer: () => 1, clearTimer: () => { throw new Error('clear failed'); } });
  const pending = app.start('diagnostics'); await flush();
  assert.doesNotThrow(() => app.cancel('diagnostics'));
  await assert.doesNotReject(pending);
  assert.equal(aborts, 1);
  assert.equal(app.getState().diagnostics.phase, 'cancelled');
  assert.equal(app.getState().diagnostics.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
  assert.equal(document.activeElement, document.querySelector('#run'));
});

test('navigation and beforeunload abort active requests without allowing stale publication', async () => {
  const waits = [deferred(), deferred()]; let call = 0; let aborts = 0;
  const { dom, document } = setup((_url, init) => { init.signal.addEventListener('abort', () => aborts++); return waits[call++].promise; });
  submit(document); await flush();
  document.querySelector('[data-view-link="topology"]').click(); await flush();
  assert.equal(aborts, 1);
  submit(document); await flush();
  dom.window.dispatchEvent(new dom.window.Event('beforeunload'));
  assert.equal(aborts, 2);
});

test('throwing timer cleanup cannot stop beforeunload from releasing every request owner', async () => {
  let aborts = 0;
  const { dom, app } = setup((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => {
    aborts++;
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  })), { setTimer: () => 1, clearTimer: () => { throw new Error('clear failed'); } });
  const diagnostics = app.start('diagnostics');
  const topology = app.start('topology');
  await flush();
  dom.window.dispatchEvent(new dom.window.Event('beforeunload'));
  await assert.doesNotReject(Promise.all([diagnostics, topology]));
  assert.equal(aborts, 2);
  app.destroy();
  assert.equal(aborts, 2, 'beforeunload must remove owners so destroy cannot abort them again');
});

test('timer registration failure finalizes the owning request and restores controls', async () => {
  let fetchCalls = 0;
  const { document, app } = setup(async () => { fetchCalls++; return response(JSON.stringify(report('never'))); }, { setTimer: () => { throw new Error('timer unavailable'); } });
  submit(document); await flush();
  const lane = app.getState().diagnostics;
  assert.equal(fetchCalls, 0);
  assert.equal(lane.phase, 'error');
  assert.equal(lane.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
  assert.equal(document.querySelector('#run').disabled, false);
  assert.match(document.querySelector('#request-alert').textContent, /실패/);
});

test('throwing timer cleanup cannot strand a successful request and a retry remains ready', async () => {
  let fetchCalls = 0;
  const { document, app } = setup(async () => response(JSON.stringify(report(`ready-${++fetchCalls}`))), {
    setTimer: () => 17,
    clearTimer: () => { throw new Error('clear failed'); }
  });
  await assert.doesNotReject(app.start('diagnostics'));
  assert.equal(app.getState().diagnostics.phase, 'ready');
  assert.equal(app.getState().diagnostics.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
  assert.equal(document.querySelector('#run').disabled, false);
  await assert.doesNotReject(app.start('diagnostics'));
  assert.equal(fetchCalls, 2);
  assert.equal(app.getState().diagnostics.phase, 'ready');
  assert.equal(app.getState().diagnostics.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
});

test('report deadline subtracts setup elapsed since client request start', async () => {
  const times = [1000, 1250];
  let delay;
  const { app } = setup((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => {
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  })), {
    clock: () => {
      assert.ok(times.length, 'request setup must not read the clock more than twice');
      return times.shift();
    },
    setTimer: (_callback, milliseconds) => { delay = milliseconds; return 1; }
  });
  const pending = app.start('diagnostics');
  assert.equal(delay, 39750);
  assert.equal(times.length, 0);
  app.cancel('diagnostics');
  await pending;
});

test('clock regression cannot extend the report deadline beyond its total budget', async () => {
  const times = [1000, 750];
  let delay;
  const { app } = setup((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => {
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  })), {
    clock: () => {
      assert.ok(times.length, 'request setup must not read the clock more than twice');
      return times.shift();
    },
    setTimer: (_callback, milliseconds) => { delay = milliseconds; return 1; }
  });
  const pending = app.start('diagnostics');
  assert.equal(delay, 40000);
  assert.equal(times.length, 0);
  app.cancel('diagnostics');
  await pending;
});

test('deadline reached during setup aborts at the exact boundary without timer or fetch', async () => {
  const times = [1000, 41000]; let timerCalls = 0; let fetchCalls = 0;
  const { app, document } = setup(async () => { fetchCalls++; return response(JSON.stringify(report('stale'))); }, {
    clock: () => {
      assert.ok(times.length, 'expired request setup must read the clock exactly twice');
      return times.shift();
    },
    setTimer: () => { timerCalls++; return 1; }
  });
  await app.start('diagnostics');
  assert.equal(times.length, 0);
  assert.equal(timerCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(app.getState().diagnostics.phase, 'error');
  assert.equal(app.getState().diagnostics.active, null);
  assert.equal(document.querySelector('#diagnostics-workspace').getAttribute('aria-busy'), 'false');
  assert.match(document.querySelector('#request-alert').textContent, /시간|timed out/i);
});

test('replacement and destroy own request-start clocks, timers, and aborts independently', async () => {
  const times = [1000, 1250, 2000, 2500]; const delays = []; const cleared = []; let aborts = 0; let fetches = 0;
  const { app } = setup((_url, init) => {
    fetches++;
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => {
      aborts++;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    }));
  }, {
    clock: () => {
      assert.ok(times.length, 'each request setup must read the clock exactly twice');
      return times.shift();
    },
    setTimer: (_callback, milliseconds) => { delays.push(milliseconds); return delays.length; },
    clearTimer: handle => { cleared.push(handle); }
  });
  const first = app.start('diagnostics');
  const second = app.start('diagnostics');
  assert.deepEqual(delays, [39750, 39500]);
  assert.equal(times.length, 0);
  assert.equal(fetches, 2);
  assert.equal(aborts, 1);
  assert.equal(app.destroy(), true);
  assert.equal(aborts, 2);
  await assert.doesNotReject(Promise.all([first, second]));
  assert.ok(cleared.includes(1));
  assert.ok(cleared.includes(2));
});

test('late report responses cannot recover an expired or unloaded request or replace its retry', async t => {
  for (const purpose of ['diagnostics', 'topology']) {
    for (const cause of ['timer', 'beforeunload', 'delayed timer']) await t.test(`${purpose}: ${cause}`, async t => {
      const pending = deferred(); let timer, delay, signal, now = 0, requests = 0;
      const { dom, app, document } = setup((_url, options) => {
        signal = options.signal;
        return ++requests === 1 ? pending.promise : response(JSON.stringify(report('retry')));
      }, {
        clock: () => now, monotonicClock: () => now,
        setTimer(fn, ms) { timer = fn; delay = ms; return 1; }, clearTimer() {}
      });
      t.after(() => { app.destroy(); dom.window.close(); });
      const first = app.start(purpose);
      const expected = cause === 'beforeunload' ? 'cancelled' : 'error';
      if (cause === 'timer') timer();
      if (cause === 'beforeunload') dom.window.dispatchEvent(new dom.window.Event('beforeunload'));
      if (cause !== 'delayed timer') {
        assert.equal(signal.aborted, true);
        assert.equal(app.getState()[purpose].phase, expected, 'do not wait for a stalled transport');
        assert.equal(app.getState()[purpose].active, null);
      } else now = delay;
      const oldTimer = timer;
      if (cause === 'delayed timer') {
        pending.resolve(response(JSON.stringify(report('too-late'))));
        await first;
      }
      const state = app.getState()[purpose];
      assert.equal(state.phase, expected);
      assert.equal(state.active, null);
      assert.equal(state.result, null);
      if (expected === 'error') assert.equal(state.error.code, 'timeout');
      assert.equal(document.querySelector(purpose === 'topology' ? '#download-topology' : '#download').disabled, true);
      const retry = app.start(purpose);
      oldTimer();
      if (cause !== 'delayed timer') pending.resolve(response(JSON.stringify(report('too-late'))));
      await Promise.all([first, retry]);
      assert.equal(app.getState()[purpose].phase, 'ready');
      assert.equal(app.getState()[purpose].result.report.id, 'retry');
    });
  }
});

test('timeout abort produces focused error alert and previous output stays removed', async () => {
  let timer;
  const { document } = setup((_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))), { setTimer: fn => { timer = fn; return 1; }, clearTimer: () => {} });
  submit(document); await flush(); timer(); await flush();
  assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'error');
  assert.equal(document.activeElement, document.querySelector('#request-alert'));
  assert.match(document.querySelector('#request-alert').textContent, /시간|timed out/i);
});

test('Bearer is isolated per API base in session storage and only sent in Authorization', async () => {
  const requests = []; const { dom, document, app } = setup(async (url, init) => { requests.push({ url, init }); return response(JSON.stringify(report('auth'))); });
  document.querySelector('#public-auth-enabled').checked = true;
  document.querySelector('#bearer-token').value = 'raw-super-secret';
  document.querySelector('#apply-bearer').click();
  assert.equal(document.querySelector('#bearer-token').value, '');
  submit(document); await flush();
  assert.equal(requests[0].init.headers.Authorization, 'Bearer raw-super-secret');
  assert.doesNotMatch(requests[0].url, /raw-super-secret/);
  assert.doesNotMatch(document.body.textContent, /raw-super-secret/);
  assert.doesNotMatch(JSON.stringify(app.getState()), /raw-super-secret/);
  assert.equal(dom.window.localStorage.getItem('checknetwork.ip-labels.v1'), '[]');
  assert.equal(dom.window.localStorage.length, 1);
  assert.equal(dom.window.sessionStorage.length > 0, true);
});

test('analysis renders verdict then findings/evidence/actions/coverage/raw and keeps XSS inert', async () => {
  const attack = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  const { document } = setup(async () => response(JSON.stringify(report('analysis-id', { analysis: fullAnalysis(attack) }))));
  submit(document); await flush();
  const root = document.querySelector('#analysis-report');
  assert.deepEqual([...root.querySelectorAll('[data-analysis-section]')].map(node => node.dataset.analysisSection), ['verdict', 'findings', 'coverage', 'raw']);
  assert.doesNotMatch(root.textContent, /analysis-id|<img src=x|alert\(1\)/);
  assert.deepEqual([...root.querySelectorAll('article [data-semantic-key]')].map(node => node.dataset.semanticKey), ['cause', 'next_action']);
  assert.equal(root.querySelector('img, script, iframe'), null);
  assert.equal(document.activeElement.id, 'analysis-title');
  const toggle = root.querySelector('.finding-toggle');
  toggle.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.ok(document.getElementById(toggle.getAttribute('aria-controls'))?.isConnected);
  assert.deepEqual([...root.querySelectorAll('article [data-semantic-key]')].map(node => node.dataset.semanticKey), ['cause', 'next_action', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation']);
  assert.ok(root.querySelector('table caption'));
  assert.ok(root.querySelector('ol input[type="checkbox"] + label'));
  const actionCard = toggle.closest('article');
  const actionBlock = actionCard.querySelector('[data-semantic-key="next_action"]');
  assert.equal(actionBlock.querySelectorAll('p').length, 0, 'the visible action block is the heading plus the checklist, not a repeated sentence');
  assert.equal(actionCard.textContent.split(actionBlock.querySelector('label').textContent).length - 1, 1, 'the action sentence appears exactly once on the card');
});

test('checker execution findings render generic text instead of backend prose', async () => {
  const serialized = await readFile(new URL('../testdata/checker-execution-report.json', import.meta.url), 'utf8');
  const backend = JSON.parse(serialized);
  backend.analysis.findings[0].title = 'private target and panic prose';
  backend.analysis.findings[0].summary = 'Bearer secret-token';
  const { document } = setup(async () => response(JSON.stringify(backend)), { url: 'https://ui.example.test/?lang=en#diagnostics' });
  submit(document); await flush();
  const findings = document.querySelector('[data-analysis-section="findings"]');
  assert.match(findings.textContent, /checker stopped unexpectedly/i);
  assert.match(findings.textContent, /execution capacity was unavailable/i);
  assert.doesNotMatch(findings.textContent, /private target|panic prose|secret-token|Bearer/i);
});

test('Korean result guide, coverage and download use local copy without disclosing raw details', async () => {
  const { scenarios } = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url)));
  const { dom, app, document } = setup();
  const { presentReport } = await import('./app.js');
  try {
    for (const { report: value } of scenarios) {
      const markdown = presentReport(document, value, { exportLang: 'ko' });
      const guide = document.querySelector('[data-analysis-section="verdict"] details p').textContent;
      assert.match(guide, /신뢰도.*근거.*확률/);
      assert.match(markdown, /관측 위치: API 서버/);
      assert.doesNotMatch(guide + markdown, /observed checks|greeting|unreachable|finding\.|coverage_limitation|connection_failed|missing_details/);
      for (const line of document.querySelectorAll('[data-analysis-section="coverage"] li')) {
        assert.match(line.textContent, /[가-힣]/);
        assert.ok(markdown.includes(line.textContent));
      }
      assert.equal(markdown.split('### 다음 단계 [').length - 1, value.analysis.findings.length);
    }
  } finally { app.destroy(); dom.window.close(); }
});

test('U-2 localizes every finding body and directness without changing default English export', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const { FINDING_PRESENTATION_REGISTRY, presentReport } = await import('./app.js');
  const seen = new Set();
  for (const scenario of contract.scenarios.filter(item => item.name.startsWith('finding.'))) {
    let englishExport;
    for (const lang of ['ko', 'en']) {
      const { document, app, dom } = setup(undefined, { url: `https://ui.example.test/?lang=${lang}#diagnostics` });
      try {
        const value = structuredClone(scenario.report);
        const before = JSON.stringify(value);
        const markdown = presentReport(document, value);
        if (lang === 'ko') englishExport = markdown;
        else assert.equal(markdown, englishExport, `${scenario.name}: UI language must not change export`);
        for (const [index, finding] of value.analysis.findings.entries()) {
          seen.add(finding.code);
          const entry = FINDING_PRESENTATION_REGISTRY[`finding.${finding.code}`];
          const article = document.querySelectorAll('.finding')[index];
          assert.equal(article.querySelector('.finding-panel'), null);
          article.querySelector('.finding-toggle').click();
          for (const [key, field, selector] of [['cause', 'cause', 'p'], ['next_action', 'action', 'label'], ['expectation', 'expectation', 'p'], ['coverage_limitation', 'limitation', 'p']]) {
            const text = article.querySelector(`[data-semantic-key="${key}"] ${selector}`).textContent;
            if (lang === 'en') assert.equal(text, entry[field]);
            else {
              assert.match(text, /[가-힣]/u, `${finding.code}.${field}`);
              assert.notEqual(text, entry[field], `${finding.code}.${field}`);
            }
            assert.ok(markdown.includes(entry[field]), `${finding.code}: canonical export ${field}`);
          }
          const directness = article.querySelector('[data-semantic-key="evidence_directness"] p').textContent;
          const expected = lang === 'ko' ? {
            direct: '검사 결과에서 직접 관측한 근거입니다.',
            corroborated: '여러 제한된 관측 사실이 뒷받침하는 근거입니다.',
            limited: '제한된 근거이므로 별도의 검증이 필요합니다.'
          } : {
            direct: 'Direct result evidence.',
            corroborated: 'Corroborated evidence from multiple bounded facts.',
            limited: 'Limited evidence; independent verification is required.'
          };
          assert.equal(directness, expected[finding.confidence]);
          assert.equal(document.querySelectorAll('.finding-panel').length, 1);
          assert.ok(document.querySelectorAll('*').length <= MAX_DOCUMENT_ELEMENTS);
        }
        assert.equal(JSON.stringify(value), before, 'localization cannot mutate the report');
      } finally { app.destroy(); dom.window.close(); }
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(FINDING_PRESENTATION_REGISTRY).map(key => key.slice('finding.'.length)).sort());
});

test('U-2 Korean summary localizes status scope and bounded coverage without changing counts or export', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const { presentReport } = await import('./app.js');
  const statuses = {
    healthy: '설정된 모든 검사가 관측 범위 안에서 완료되었습니다. 서비스 전체의 정상 여부를 뜻하지 않습니다.',
    degraded: '하나 이상의 제한된 관측에서 품질 저하가 나타났습니다. 더 넓은 범위의 정상 여부는 판단하지 않았습니다.',
    unreachable: '검사 실패만으로 네트워크 단절이나 서비스 전체 장애를 판단할 수 없습니다.'
  };
  for (const [status, text] of Object.entries(statuses)) {
    for (const withAnalysis of [false, true]) {
      const { document, app, dom } = setup();
      try {
        const value = structuredClone(contract.scenarios.find(item => item.report.status === status).report);
        if (!withAnalysis) delete value.analysis;
        const markdown = presentReport(document, value);
        assert.equal(document.querySelector('#summary .status').textContent, text);
        const highlighted = document.querySelector('#summary .has-issues dd');
        assert.equal(highlighted?.textContent, value.summary.failed ? String(value.summary.failed) : undefined);
        const metrics = [...document.querySelectorAll('#summary dl > div')].map(node => [node.querySelector('dt').textContent, node.querySelector('dd').textContent]);
        assert.deepEqual(metrics, [
          ['검사', String(value.summary.total)], ['문제 없음', String(value.summary.passed)], ['문제 보고', String(value.summary.failed)], ['소요', `${value.duration_ms} ms`],
          ['관측 위치', 'API 서버 실행 환경이며, 현재 브라우저나 휴대전화가 아닙니다.'],
          ['커버리지', withAnalysis ? `제한된 커버리지 사실: ${status === 'degraded' ? 9 : 2}건` : '자동 분석 불가']
        ]);
        assert.doesNotMatch(document.querySelector('#summary').textContent, /bounded coverage facts|execution environment|At least one|All configured/);
        assert.match(markdown, /Observation point: API server execution environment, not this browser or phone\./);
        assert.ok(markdown.includes(`Result status: no issue reported: ${value.summary.passed}`));
      } finally { app.destroy(); dom.window.close(); }
    }
  }
});

test('repeated results show mixed outcomes even when the final check passed, without exposing targets', async () => {
  const { scenarios } = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const mixed = scenarios.find(item => item.name === 'finding.intermittent_connectivity').report;
  const { presentReport } = await import('./app.js');
  for (const lang of ['ko', 'en']) {
    const { dom, app, document } = setup(undefined, { url: `https://ui.example.test/?lang=${lang}` });
    try {
      const value = structuredClone(mixed);
      const markdown = presentReport(document, value);
      const section = document.querySelector('[data-analysis-section="samples"]');
      assert.ok(section && !section.closest('[hidden],details'), 'no disclosure required to see failures');
      assert.match(document.querySelector('#summary .status-line').textContent, lang === 'ko' ? /반복.*실패/ : /failed/i);
      assert.match(document.querySelector('#summary .status-line').textContent, lang === 'ko' ? /3회 중 2회 실패/ : /2 of 3 repeat runs failed/);
      assert.equal(section.querySelector('strong').style.getPropertyValue('--success-rate'), '33%');
      assert.match(document.querySelector('#summary').textContent, lang === 'ko' ? /최종 결과/ : /final result/i);
      assert.match(section.textContent, lang === 'ko' ? /검사 1.*TCP.*성공률 33%.*3회 중 성공 1회.*실패 2회/ : /Check 1.*TCP.*33% success.*1 succeeded.*2 failed/);
      assert.match(section.textContent, /p50 100 ms.*p95 100 ms.*0 ms/);
      assert.match(section.querySelector('p').textContent, lang === 'ko' ? /50%.*95%.*순위.*올림/ : /50th.*95th.*nearest.rank/i);
      assert.match(markdown, /Check 1.*TCP.*33% success.*1 succeeded.*2 failed.*p50 100 ms.*p95 100 ms.*jitter 0 ms/);
      assert.match(markdown, /50th.*95th.*nearest.rank/i);
      assert.doesNotMatch(markdown + section.textContent, /198\.51\.100\.23/);
      const toggle = document.querySelector('.finding-toggle');
      const collapsed = toggle.textContent;
      toggle.click();
      assert.match(toggle.textContent, lang === 'ko' ? /접기/ : /Hide/);
      assert.equal(toggle.getAttribute('aria-expanded'), 'true');
      const fact = document.querySelector('.finding-panel td').textContent;
      assert.equal(document.querySelector('.finding-panel').textContent.split(fact).length, 2, 'each fact is presented only once');
      toggle.click();
      assert.equal(toggle.textContent, collapsed);
      assert.equal(toggle.getAttribute('aria-expanded'), 'false');
      assert.deepEqual(value, mixed);
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('direct sample presentation rejects untrusted labels and invalid aggregates before replacing the previous report', async () => {
  const { presentReport } = await import('./app.js');
  const { dom, document, app } = setup();
  try {
    const sample_stats = { count: 3, successes: 3, failures: 0, success_rate: 100,
      p50_ms: 1, p95_ms: 4, jitter_ms: 3, latency_distribution_available: true };
    const good = result({ details: { sample_stats } });
    presentReport(document, report('good', { results: [good] }));
    const current = document.querySelector('[data-analysis-section="samples"]');
    assert.match(current.textContent, /100%/);
    for (const invalid of [{ kind: 'private.example' }, { status: ['healthy'] }, { kind: 'traceroute' },
      { error_code: 'checker_panic', status: 'unreachable' }, { details: { sample_stats: null } },
      { details: { sample_stats: { ...sample_stats, successes: 0 } } }]) {
      assert.throws(() => presentReport(document, report('invalid', { results: [{ ...good, ...invalid }] })));
      assert.ok(current.isConnected);
    }
  } finally { app.destroy(); dom.window.close(); }
});

test('file comparison is local, groups ambiguous duplicates, keeps missing targets distinct and retires stale reads', async () => {
  const value = report('now', { results: [result({latency_ms:0}), result({address:'other.test'})], summary: {total:2, passed:2, failed:0} });
  let calls = 0;
  const { app, document, dom } = setup(async () => { calls++; return response(JSON.stringify(value)); });
  try {
    await app.start('diagnostics');
    const file = document.querySelector('#compare-report');
    const output = document.querySelector('#comparison-result');
    assert.ok(file && output);
    const pending = [];
    dom.window.FileReader = class {
      readAsArrayBuffer() { pending.push(this); }
      abort() { this.aborted = true; }
    };
    function choose(text, size = new TextEncoder().encode(text).length) {
      Object.defineProperty(file, 'files', {configurable:true, value:[{size}]});
      file.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
      const reader = pending.at(-1);
      return () => { reader.result = new TextEncoder().encode(text).buffer; reader.onload?.(); };
    }
    const old = choose(JSON.stringify(value));
    const before = JSON.parse(JSON.stringify(app.getOwnedReport('diagnostics')));
    before.results[0].latency_ms = 7;
    before.results[1].address = 'old.test';
    choose(JSON.stringify(before))();
    assert.match(output.textContent, /7 ms → 0 ms/);
    assert.match(output.textContent, /이전 파일에 없음/);
    assert.match(output.textContent, /현재 검사에 없음/);
    assert.doesNotMatch(output.textContent, /example\.test|other\.test|old\.test/);
    const kept = output.textContent;
    old(); assert.equal(output.textContent, kept);
    before.results[1].address = 'example.test';
    choose(JSON.stringify(before))();
    assert.match(output.textContent, /중복/);
    assert.doesNotMatch(output.textContent, /7 ms →/);
    choose('{"id":"duplicated",' + JSON.stringify(before).slice(1))();
    assert.match(output.textContent, /비교할 수 없/);
    const n = pending.length;
    choose('', 8 * 1024 * 1024 + 1);
    assert.equal(pending.length, n);
    const stale = choose(JSON.stringify(before));
    await app.start('diagnostics'); stale();
    assert.equal(output.textContent, '');
    const navigated = choose(JSON.stringify(value));
    document.querySelector('[data-view-link="topology"]').click();
    document.querySelector('[data-view-link="diagnostics"]').click();
    navigated();
    assert.equal(output.textContent, '');
    const destroyed = choose(JSON.stringify(value));
    app.destroy();
    const next = createApp({ document, window: dom.window });
    try {
      output.textContent = 'next owner';
      destroyed();
      assert.equal(output.textContent, 'next owner');
    } finally { next.destroy(); }
    assert.equal(calls, 2);
  } finally { app.destroy(); dom.window.close(); }
});

test('saved report comparison does not turn a fractional primary latency into an observed zero', async () => {
  const { readSavedReport } = await import('./state.js');
  const wire = JSON.stringify(report('saved-latency', { results: [result({latency_ms: 0})] }));
  const load = token => readSavedReport(new TextEncoder().encode(wire.replace('"latency_ms":0', `"latency_ms":${token}`)));
  assert.equal(load('0.0').results[0].latency_ms, 0);
  assert.equal(load('5e1').results[0].latency_ms, 50);
  assert.throws(() => load('1e-999'));
  assert.throws(() => load('1.00000000000000001'));
});

test('raw additional observations reject rounding and underflow in live and saved reports', async () => {
  const { parseResponse, readSavedReport } = await import('./state.js');
  const value = report('precision', {
    results: [result(), result({kind:'tcp', details:{local_address:'', remote_address:''}})],
    summary: {total: 2, passed: 2, failed: 0},
    dns_records: [{result_index: 0, record: 'MX', outcome: 'answered', count: 1, latency_ms: 301000}],
    family_comparisons: [{result_index: 1, ipv4: {outcome: 'connected', latency_ms: 0}, ipv6: {outcome: 'absent'}}]
  });
  const wire = JSON.stringify(value);
  const load = raw => readSavedReport(new TextEncoder().encode(raw));
  assert.equal(parseResponse(response(wire), wire).ok, true);
  assert.equal(load(wire).dns_records[0].latency_ms, 301000);
  for (const [from, to] of [
    ['"result_index":0', '"result_index":1e-999'],
    ['"result_index":1', '"result_index":1.00000000000000001'],
    ['"count":1', '"count":1.00000000000000001'],
    ['"latency_ms":301000', '"latency_ms":301000.00000000001'],
    ['"latency_ms":0', '"latency_ms":1e-999']
  ]) {
    const bad = wire.replace(from, to);
    assert.notEqual(bad, wire);
    assert.equal(parseResponse(response(bad), bad).ok, false, to);
    assert.throws(() => load(bad));
  }
});

test('TCP family comparison distinguishes a missing family from a failed dial and a real zero', async () => {
  const extra = { result_index: 0, ipv4: {outcome: 'connected', latency_ms: 0}, ipv6: {outcome: 'absent'} };
  const value = report('family', { results: [result({kind: 'tcp', details: {local_address:'', remote_address:''}})], family_comparisons: [extra] });
  let payload;
  const { app, document, dom } = setup(async (_, init) => { payload = JSON.parse(init.body); return response(JSON.stringify(value)); });
  try {
    const control = document.querySelector('#compare-families');
    assert.ok(control);
    const kind = document.querySelector('#targets select');
    kind.value = 'tcp'; kind.dispatchEvent(new dom.window.Event('change', {bubbles:true}));
    document.querySelector('#targets input').value = 'service.test:443';
    control.click();
    await app.start('diagnostics');
    assert.ok(payload.targets[0].compare_families);
    const text = () => document.querySelector('#analysis-report').textContent;
    assert.match(text(), /IPv4.*0 ms.*IPv6.*주소 없음/);
    assert.doesNotMatch(text(), /한쪽만/);
    extra.ipv6.outcome = 'failed';
    await app.start('diagnostics');
    assert.match(text(), /IPv6.*실패.*한쪽만/);
    extra.ipv6.latency_ms = 0;
    await app.start('diagnostics');
    assert.equal(app.getState().diagnostics.phase, 'error');
  } finally { app.destroy(); dom.window.close(); }
});

test('a skipped reference query cannot be attributed to a healthy primary DNS lookup', async () => {
  const { parseResponse, readSavedReport } = await import('./state.js');
  const value = report('skipped', { dns_records: [{result_index: 0, record: 'A', outcome: 'skipped', count: 0}] });
  const invalid = JSON.stringify(value);
  const failed = JSON.stringify({ ...value, status: 'unreachable', summary: {total: 1, passed: 0, failed: 1},
    results: [result({status: 'unreachable', error_code: 'connection_failed', details: undefined})] });
  const read = raw => readSavedReport(new TextEncoder().encode(raw));
  assert.equal(parseResponse(response(failed), failed).ok, true);
  assert.equal(read(failed).dns_records[0].outcome, 'skipped');
  assert.equal(parseResponse(response(invalid), invalid).ok, false);
  assert.throws(() => read(invalid));
});

test('DNS record selection belongs to the submitted DNS rows only and displays reference outcomes separately', async () => {
  const posts = [];
  const wire = JSON.stringify(report('lookup', { dns_records: [{result_index: 0, record: 'MX', outcome: 'servfail', count: 0, latency_ms: 0}] }));
  const { parseResponse } = await import('./state.js');
  const { dom, document, app } = setup(async (url, options) => { posts.push(JSON.parse(options.body)); return response(wire); });
  try {
    const control = document.querySelector('#dns-record');
    assert.ok(control);
    const kind = document.querySelector('#targets select');
    kind.value = 'dns'; kind.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    document.querySelector('#targets input').value = 'example.test';
    control.value = 'MX'; control.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.equal(posts.length, 0);
    await app.start('diagnostics');
    assert.equal(posts[0].targets[0].dns_record, 'MX');
    assert.match(document.querySelector('#analysis-report').textContent, /MX.*SERVFAIL.*0 ms/);
    for (const invalid of [{count: 1}, {record:'ANY'}, {outcome:'bogus'}, {result_index: 8}, {latency_ms: null}]) {
      const bad = JSON.parse(wire); Object.assign(bad.dns_records[0], invalid);
      assert.equal(parseResponse(response(wire), JSON.stringify(bad)).ok, false);
    }
    kind.value = 'https'; kind.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.equal(app.getOwnedReport('diagnostics'), null);
    document.querySelector('#targets input').value = 'https://example.test';
    await app.start('diagnostics');
    assert.equal(Object.hasOwn(posts[1].targets[0], 'dns_record'), false);
  } finally { app.destroy(); dom.window.close(); }
});

test('HTTP phase chart and export retain zero, missing and measured phases on the exact producer responses', async () => {
  const { cases } = JSON.parse(await readFile(new URL('../testdata/http-stage-timing-contract.json', import.meta.url)));
  const { parseResponse } = await import('./state.js');
  const { presentReport } = await import('./app.js');
  for (const lang of ['ko', 'en']) {
    const { document, app, dom } = setup(undefined, { url: `https://ui.example.test/?lang=${lang}` });
    try {
      for (const suffix of ['full', 'zero', 'subset', 'absent']) {
        const item = cases.find(entry => entry.name === `https.simulated.unexpected_status.${suffix}`);
        const wire = Buffer.from(item.wire_base64, 'base64').toString();
        const value = parseResponse(response(wire), wire).report;
        const before = JSON.stringify(value);
        const saved = presentReport(document, value, { exportLang: lang });
        const timings = value.results[0].details.stage_timing;
        const chart = document.querySelector('#results .phase-chart');
        assert.equal(Boolean(chart), !!timings, suffix);
        if (!timings) continue;
        for (const phase of ['dns_ms', 'connect_ms', 'tls_ms', 'ttfb_ms']) {
          const row = chart.querySelector(`[data-phase="${phase}"]`);
          const expected = Object.hasOwn(timings, phase) ? `${timings[phase]} ms` : lang === 'ko' ? '미관측' : 'Not observed';
          assert.ok(row.textContent.endsWith(expected));
          assert.ok(saved.includes(row.textContent));
        }
        assert.match(document.querySelector('#results').textContent, lang === 'ko' ? /서버 처리 시간.*아닙니다/ : /not server processing time/);
        assert.equal(JSON.stringify(value), before);
      }
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('sampled HTTP failures do not display zero latency as a measured distribution', async () => {
  const { cases } = JSON.parse(await readFile(new URL('../testdata/http-stage-timing-contract.json', import.meta.url), 'utf8'));
  const wire = Buffer.from(cases.find(item => item.name === 'http.simulated.sampled_503').wire_base64, 'base64').toString();
  const { dom, app, document } = setup(async () => response(wire));
  try {
    const downloads = [];
    dom.window.Blob = class { constructor(parts) { downloads.push(parts.join('')); } };
    dom.window.URL.createObjectURL = () => 'blob:repeated'; dom.window.URL.revokeObjectURL = () => {};
    const click = dom.window.HTMLAnchorElement.prototype.click;
    dom.window.HTMLAnchorElement.prototype.click = function () { if (!this.hasAttribute('download')) click.call(this); };
    for (const extra of [...document.querySelectorAll('#targets button')].slice(1)) extra.click();
    const kind = document.querySelector('#targets select');
    kind.value = 'http'; kind.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    document.querySelector('#targets input').value = JSON.parse(wire).results[0].address;
    document.querySelector('#samples').value = '5';
    await app.start('diagnostics');
    assert.equal(app.getState().diagnostics.phase, 'ready');
    const samples = () => document.querySelector('[data-analysis-section="samples"]')?.textContent || '';
    assert.match(samples(), /성공률 0%.*3회 중 성공 0회.*실패 3회/);
    assert.match(samples(), /5회 요청.*3회/);
    assert.match(document.querySelector('#summary .status-line').textContent, /3회 중 3회 실패.*불완전/);
    assert.equal(document.querySelector('[data-analysis-section="samples"] strong').style.getPropertyValue('--success-rate'), '0%');
    assert.match(samples(), /성공한 검사가 없어/);
    assert.doesNotMatch(samples(), /p50|p95|0 ms/);
    document.querySelector('#samples').value = '9'; // uncommitted DOM changes cannot alter a completed report
    document.querySelector('[data-view-link="common-prefix"]').click();
    await flush();
    assert.equal(samples(), '', 'navigating away must unmount the owned sample rows');
    document.querySelector('[data-view-link="diagnostics"]').click();
    await flush();
    assert.match(samples(), /5회 요청.*3회/);
    document.querySelector('#download-human').click(); document.querySelector('#download').click();
    assert.match(downloads[0], /5회 요청.*3회 중 성공 0회.*실패 3회.*지연 시간을 집계할 수 없/);
    assert.doesNotMatch(downloads[0], /p50|p95|timing\.example/);
    assert.deepEqual(JSON.parse(downloads[1]).results[0].details, JSON.parse(wire).results[0].details);
  } finally { app.destroy(); dom.window.close(); }
});

test('repeated checks distinguish missing aggregates from successful zero-ms samples without automated analysis', async () => {
  const stats = { count: 2, successes: 2, failures: 0, success_rate: 100, p50_ms: 0, p95_ms: 0, jitter_ms: 0, latency_distribution_available: true };
  const value = report('sampling', { results: [result({ details: { sample_stats: stats } }), result(), compactTraceResult('example.test')], summary: { total: 3, passed: 3, failed: 0 } });
  const { presentReport } = await import('./app.js');
  const { dom, app, document } = setup();
  try {
    const markdown = presentReport(document, value, { sampleCounts: [2, 2, undefined] });
    const rows = document.querySelectorAll('[data-analysis-section="samples"] li');
    assert.equal(rows.length, 2);
    assert.match(rows[0].textContent, /100%.*p50 0 ms.*p95 0 ms/);
    assert.match(rows[1].textContent, /집계 없음/);
    assert.doesNotMatch(rows[1].textContent, /%|p50|p95/);
    assert.equal(rows[0].querySelector('strong').style.getPropertyValue('--success-rate'), '100%');
    assert.equal(rows[1].querySelector('strong').style.getPropertyValue('--success-rate'), '');
    const headline = document.querySelector('#summary .status-line');
    assert.match(headline.textContent, /불완전/);
    assert.doesNotMatch(headline.textContent, /실패/);
    assert.match(markdown, /Check 2.*2 requested.*no aggregate/i);
    assert.match(markdown, /Automated analysis: unavailable/);
  } finally { app.destroy(); dom.window.close(); }
});

test('repeat headline totals only observed runs across checks, not missing samples or trace attempts', async () => {
  const counts = { count: 3, successes: 2, failures: 1, success_rate: 67, p50_ms: 0, p95_ms: 1, jitter_ms: 1, latency_distribution_available: true };
  const value = report('sampling', { results: [
    result({ details: { sample_stats: counts } }), result({ details: { sample_stats: { ...counts, count: 2, successes: 1, success_rate: 50 } } }),
    result(), compactTraceResult('example.test')
  ], summary: { total: 4, passed: 4, failed: 0 } });
  const { presentReport } = await import('./app.js');
  const { dom, app, document } = setup(undefined, { url: 'https://ui.example.test/?lang=en' });
  try {
    presentReport(document, value, { sampleCounts: [3, 3, 3, undefined] });
    assert.match(document.querySelector('#summary .status-line').textContent, /2 of 5 repeat runs failed.*incomplete/i);
    assert.deepEqual([...document.querySelectorAll('#summary dd')].slice(0, 3).map(node => node.textContent), ['4', '4', '0']);
  } finally { app.destroy(); dom.window.close(); }
});

test('U-2 localizes all bounded evidence shapes while preserving values and omitting hostile prose', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const { presentReport } = await import('./app.js');
  const examples = {
    error_code: '관측 코드:',
    'http.status_code': '관측 HTTP 상태: 503. 기대 HTTP 상태: 200.',
    resolver_comparison: '관측 레코드 집합 차이: 시스템에만 1개, 기준에만 1개.',
    sample_stats: '관측 표본: 총 3개, 성공 1개, 실패 2개, 성공률 33%.',
    stage_timing: '관측 지배적 단계 ttfb: 전체 1970 ms 중 1500 ms.',
    'tls.certificate_expires_at': '관측 UTC 시각: 2026-09-09T00:00:00Z.',
    'traceroute.attempts_cancelled': '관측 횟수: 1. 기대 횟수: 0.',
    'traceroute.attempts_execution_failed': '관측 횟수: 1. 기대 횟수: 0.',
    'traceroute.attempts_reached': '관측 완료 시도 도달: 2회 중 1회. 기대 완료 시도 도달: 2회 중 2회.',
    'traceroute.attempts_timed_out': '관측 횟수: 1. 기대 횟수: 0.',
    'traceroute.execution_failures': '관측 실행 실패: 총 2회, 시간 초과 1회, 취소 1회, 명령 오류 0회.',
    'traceroute.path_signatures': '관측 완료 경로 근거 수: 2.',
    'traceroute.path_status': '관측 완료 경로 근거 수: 1.'
  };
  const seen = new Set();
  for (const scenario of contract.scenarios) {
    for (const evidence of scenario.report.analysis.evidence) {
      if (seen.has(evidence.signal)) continue;
      seen.add(evidence.signal);
      const value = structuredClone(scenario.report);
      const findingIndex = value.analysis.findings.findIndex(finding => finding.evidence_ids.includes(evidence.id));
      const ko = setup();
      const en = setup(undefined, { url: 'https://ui.example.test/?lang=en#diagnostics' });
      try {
        const target = value.analysis.evidence.find(item => item.id === evidence.id);
        target.attempt = 10;
        const englishExport = presentReport(en.document, value);
        assert.equal(presentReport(ko.document, value), englishExport);
        for (const view of [ko, en]) view.document.querySelectorAll('.finding-toggle')[findingIndex].click();
        const rows = view => [...view.document.querySelectorAll('.finding-panel tbody tr')].map(row => row.textContent);
        const koRows = rows(ko); const enRows = rows(en);
        assert.equal(koRows.length, enRows.length);
        assert.ok(koRows.some(row => row.includes(examples[evidence.signal])), evidence.signal);
        assert.ok(koRows.includes('제한된 시도: 10.'));
        for (const [index, row] of koRows.entries()) {
          assert.match(row, /[가-힣]/u);
          assert.deepEqual((row.match(/\d+/g) || []).sort(), (enRows[index].match(/\d+/g) || []).sort(), `${evidence.signal}: numeric values`);
        }
        assert.equal(ko.document.querySelector('.finding-panel th').textContent, '안전한 범위 내 관측 사실');
        assert.equal(en.document.querySelector('.finding-panel th').textContent, 'Safe bounded fact');
        const poison = 'PRIVATE_CANARY https://secret.example/credential 192.0.2.1 <script>secret</script>';
        for (const item of value.analysis.evidence) { item.observed = poison; item.expected = poison; item.address = poison; delete item.attempt; }
        for (const finding of value.analysis.findings) { finding.title = poison; finding.summary = poison; }
        for (const action of value.analysis.actions) { action.title = poison; action.step = poison; }
        for (const view of [ko, en]) {
          const markdown = presentReport(view.document, value);
          view.document.querySelectorAll('.finding-toggle')[findingIndex].click();
          const panel = view.document.querySelector('.finding-panel');
          assert.equal(panel.querySelectorAll('tbody tr').length, 0);
          assert.doesNotMatch(panel.textContent + markdown, /PRIVATE_CANARY|secret\.example|credential|192\.0\.2\.1|<script>/);
          assert.ok(panel.textContent.includes(view === ko ? '표시할 수 있는 허용 목록 내 제한된 근거 값이 없습니다.' : 'No allowlisted bounded evidence value was available for display.'));
        }
      } finally { for (const view of [ko, en]) { view.app.destroy(); view.dom.window.close(); } }
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(examples).sort());
});

test('Web presentation registry exhaustively matches all producer finding keys with fixed relationships', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/finding-contract.json', import.meta.url), 'utf8'));
  const { FINDING_PRESENTATION_REGISTRY, EVIDENCE_SIGNAL_PRESENTATION_REGISTRY, COVERAGE_CODE_PRESENTATION_REGISTRY } = await import('./app.js');
  const expected = contract.findings.map(finding => finding.presentation_key).sort();
  assert.equal(expected.length, 26);
  assert.deepEqual(Object.keys(FINDING_PRESENTATION_REGISTRY).sort(), expected);
  assert.deepEqual(Object.keys(EVIDENCE_SIGNAL_PRESENTATION_REGISTRY).sort(), [
    'error_code', 'http.status_code', 'resolver_comparison', 'sample_stats', 'stage_timing',
    'tls.certificate_expires_at', 'traceroute.attempts_cancelled',
    'traceroute.attempts_execution_failed', 'traceroute.attempts_reached', 'traceroute.attempts_timed_out',
    'traceroute.execution_failures', 'traceroute.path_signatures', 'traceroute.path_status'
  ]);
  assert.deepEqual(Object.keys(COVERAGE_CODE_PRESENTATION_REGISTRY).sort(), ['configuration_disabled', 'malformed_details', 'missing_details', 'unsupported_details']);
  for (const key of expected) {
    const entry = FINDING_PRESENTATION_REGISTRY[key];
    assert.equal(entry.key, key);
    assert.equal(entry.actionRelationship, `action.${key.slice('finding.'.length)}`);
    assert.deepEqual(Object.keys(entry).sort(), ['action', 'actionRelationship', 'cause', 'expectation', 'key', 'limitation', 'signals'].sort());
    assert.ok(entry.signals.length > 0, key);
  }
});

test('all 24 coverage issues combine their fixed private label and category with fixed code text', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const base = contract.scenarios.find(scenario => scenario.name === 'finding.dns_resolution_failed').report;
  const { COVERAGE_SIGNAL_PRESENTATION_REGISTRY, COVERAGE_CODE_PRESENTATION_REGISTRY, presentReport } = await import('./app.js');
  const expectedSignals = {
    certificate_expires_at: ['Certificate expiry timestamp', 'tls'], details: ['Checker details', 'result'],
    dns_answers: ['DNS answer facts', 'dns'], endpoint: ['Connected endpoint facts', 'connectivity'],
    error_code: ['Result error code', 'result'], geoip: ['GeoIP result facts', 'geoip'],
    geoip_enrichment: ['GeoIP enrichment facts', 'geoip'], http_status: ['HTTP status facts', 'http'],
    kind: ['Result kind', 'result'], resolver_comparison: ['Resolver comparison facts', 'dns'],
    response_body: ['Response body facts', 'http'],
    result: ['Result observation', 'result'], sample_stats: ['Sampling aggregate facts', 'result'],
    service_verification_details: ['Service verification details', 'service'],
    service_verification_scope: ['Service verification scope', 'service'], stage_timing: ['Stage timing facts', 'http'], status: ['Result status', 'result'],
    tls: ['TLS handshake facts', 'tls'], tls_certificate: ['TLS certificate facts', 'tls'],
    tls_failure_details: ['TLS failure details', 'tls'], trace_attempts: ['Traceroute attempt counters', 'traceroute'],
    trace_error: ['Traceroute error facts', 'traceroute'], trace_paths: ['Completed traceroute path facts', 'traceroute'],
    trace_topology: ['Traceroute topology facts', 'traceroute']
  };
  assert.deepEqual(Object.keys(expectedSignals).sort(), [...contract.coverage_signals].sort());
  for (const [signal, [label, category]] of Object.entries(expectedSignals)) {
    const value = structuredClone(base);
    const reason = `PRIVATE-REASON-${signal}`;
    value.analysis.coverage.available = [];
    value.analysis.coverage.missing = [];
    value.analysis.coverage.provider_failures = [];
    value.analysis.coverage.limitations = Object.keys(COVERAGE_CODE_PRESENTATION_REGISTRY).map(code => ({ code, result_index: 0, kind: 'dns', signal, reason }));
    const { dom, document } = setup(undefined, { url: 'https://ui.example.test/?lang=en#diagnostics' });
    const markdown = presentReport(document, value);
    assert.equal(COVERAGE_SIGNAL_PRESENTATION_REGISTRY[signal].label, label, signal);
    assert.equal(COVERAGE_SIGNAL_PRESENTATION_REGISTRY[signal].category, category, signal);
    for (const codeText of Object.values(COVERAGE_CODE_PRESENTATION_REGISTRY)) {
      const fact = `${label} (${category}). ${codeText}`;
      assert.match(document.querySelector('[data-analysis-section="coverage"]').textContent, new RegExp(fact.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${signal}: ${codeText}`);
      assert.match(markdown, new RegExp(fact.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `${signal}: ${codeText}`);
    }
    assert.doesNotMatch(document.body.textContent, /PRIVATE-REASON/, signal);
    assert.doesNotMatch(markdown, /PRIVATE-REASON/, signal);
    dom.window.close();
  }
});

// WEB-02 uses the real admitted form and unchanged producer bytes, not a reduced
// document. Traverse every finding through the actual page/evidence controls.
test('WEB-02 maximum target form retains the maximum producer report within the document budget', t => exerciseMaximumForm(t));
test('WEB-02 maximum repeated checks retain all sample rows and finding panels within the document budget', t => exerciseMaximumForm(t, 10));

async function exerciseMaximumForm(t, samples) {
  let serialized = await readFile(new URL('../testdata/maximum-analysis-report.json', import.meta.url), 'utf8');
  const maximum = JSON.parse(serialized);
  if (samples) {
    // Synthetic presentation stress case: retain the full finding catalog and add
    // a successful latency distribution plus a failed last run for every check.
    maximum.results.forEach((item, index) => {
      item.details.sample_stats = { count: 10, successes: 9, failures: 1, success_rate: 90,
        latency_distribution_available: true, p50_ms: 1, p95_ms: 3, jitter_ms: 2 };
      maximum.analysis.coverage.available.push(`results[${index}].details.sample_stats`);
    });
    serialized = JSON.stringify(maximum);
  }
  const { parseResponse } = await import('./state.js');
  const accepted = parseResponse(response(serialized), serialized);
  assert.equal(accepted.ok, true, 'maximum report must pass the real response parser');
  assert.equal(MAX_TARGETS, 20);
  assert.equal(MAX_DOCUMENT_ELEMENTS, 1200, 'do not repair presentation by raising the cap');
  assert.equal(maximum.results.length, MAX_TARGETS);
  assert.equal(maximum.analysis.findings.length, 40);
  const targets = maximum.results.map(item => ({ kind: item.kind, address: item.address, expected_status: item.details.expected_status, ...(samples ? { samples } : {}) }));
  const requests = [];
  const successor = deferred(); const cancelled = deferred();
  const { dom, document, app } = setup(async (url, init) => {
    requests.push({ url, method: init.method, payload: JSON.parse(init.body), signal: init.signal });
    assert.ok(requests.length <= 4, 'presentation must not fetch another report');
    if (requests.length === 3) return successor.promise;
    if (requests.length === 4) return cancelled.promise;
    return response(serialized);
  });
  const downloads = [];
  const restores = [];
  let peak = 0; let traversalComplete = false;
  const budget = label => {
    const count = document.querySelectorAll('*').length;
    peak = Math.max(peak, count);
    assert.ok(peak <= MAX_DOCUMENT_ELEMENTS, `${label}: document peak=${peak}, current=${count}`);
  };
  // Observe synchronous publication, not just MutationObserver's eventual view
  // after an over-budget subtree might already have been removed.
  const observeMounts = () => {
    for (const [prototype, name] of [[dom.window.Element.prototype, 'append'], [dom.window.Element.prototype, 'replaceChildren'],
      [dom.window.Node.prototype, 'appendChild'], [dom.window.Node.prototype, 'insertBefore']]) {
      const original = prototype[name];
      prototype[name] = function (...args) {
        const value = original.apply(this, args);
        if (this.isConnected) peak = Math.max(peak, document.querySelectorAll('*').length);
        return value;
      };
      restores.push(() => { prototype[name] = original; });
    }
  };
  const rows = () => [...document.querySelectorAll('#targets .target-row')];
  const root = document.querySelector('#analysis-report');
  const form = document.querySelector('#check-form');
  const assertOwner = ownerId => {
    const lane = app.getState().diagnostics;
    assert.equal(lane.phase, 'ready', `schema-valid maximum report must retain its owner, not ${lane.error?.code || lane.phase}`);
    assert.equal(lane.result.ownerId, ownerId);
    assert.equal(lane.result.inputSignature, lane.inputSignature);
    assert.equal(app.getOwnedReport('diagnostics'), lane.result.report);
    assert.deepEqual(lane.result.report, accepted.report, 'presentation must not trim retained raw facts');
    assert.equal(document.querySelector('#download').disabled, false);
    assert.equal(document.querySelector('#download-human').disabled, false);
    assert.equal(document.querySelector('#report-section').hidden, false);
    assert.equal(rows().length, MAX_TARGETS);
    assert.equal(root.querySelectorAll('[data-analysis-section="samples"] li').length, samples ? MAX_TARGETS : 0);
    budget('retained report');
  };
  const assertNoExport = label => {
    assert.equal(app.getOwnedReport('diagnostics'), null, label);
    const before = downloads.length;
    for (const selector of ['#download', '#download-human']) {
      const button = document.querySelector(selector);
      assert.equal(button.disabled, true, label);
      // Deliver a queued event as well as checking the disabled public control.
      button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    }
    assert.equal(downloads.length, before, `${label}: old export handler must be inert`);
    assert.equal(root.querySelectorAll('.finding-panel').length, 0, label);
    budget(label);
  };
  try {
    await flush(); await flush(); // Finish startup/hidden-view microtasks BEFORE adding maximum inputs.
    budget('startup'); observeMounts();
    const add = document.querySelector('#add-target');
    for (let count = rows().length; count < MAX_TARGETS; count++) {
      add.click();
      assert.equal(rows().length, count + 1, 'each real target row must be admitted');
      budget('target admission');
    }
    assert.equal(add.disabled, true);
    rows().forEach((row, index) => {
      const target = targets[index];
      const select = row.querySelector('select'); select.value = target.kind;
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      for (const [selector, value] of [['input:not(.expected)', target.address], ['.expected', String(target.expected_status)]]) {
        const input = row.querySelector(selector); input.value = value;
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      }
      assert.equal(row.querySelector('.expected').disabled, false);
      budget('configured target');
    });
    if (samples) {
      const field = document.querySelector('#samples'); field.value = String(samples);
      field.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    }
    assert.equal(form.checkValidity(), true, 'all 20 real rows must satisfy native constraints');
    assert.equal(requests.length, 0);
    dom.window.Blob = class { constructor(parts, options) { downloads.push({ text: parts.join(''), type: options.type }); } };
    dom.window.URL.createObjectURL = () => 'blob:web02'; dom.window.URL.revokeObjectURL = () => {};
    const originalAnchorClick = dom.window.HTMLAnchorElement.prototype.click;
    dom.window.HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute('download')) { downloads.at(-1).filename = this.download; return; }
      return originalAnchorClick.call(this);
    };
    restores.push(() => { dom.window.HTMLAnchorElement.prototype.click = originalAnchorClick; });
    form.requestSubmit(document.querySelector('#run'));
    const firstOwner = app.getState().diagnostics.active?.ownerId;
    await flush();
    assert.equal(requests.length, 1, 'the valid form must actually submit');
    assert.deepEqual(requests[0].payload, { targets, timeout_ms: 5000 });
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, 'http://localhost:9090/api/v1/reports?geo_details=1');
    budget('first response');
    assertOwner(firstOwner);

    const seen = new Set(); let pageCount = 0;
    const firstCheckbox = root.querySelector('.finding input[type="checkbox"]');
    assert.ok(firstCheckbox); firstCheckbox.click(); assert.equal(firstCheckbox.checked, true);
    const checkedID = firstCheckbox.id;
    for (;;) {
      const toggles = [...root.querySelectorAll('.finding-toggle')];
      assert.ok(toggles.length > 0, 'retain a usable finding page, not only an export button');
      assert.ok(++pageCount <= maximum.analysis.findings.length, 'bounded forward traversal');
      let previousPanel;
      for (const toggle of toggles) {
        const index = Number(toggle.dataset.findingIndex);
        assert.equal(seen.has(index), false, 'page ranges must not duplicate findings'); seen.add(index);
        assert.equal(toggle.closest('article').dataset.presentationKey, `finding.${maximum.analysis.findings[index].code}`);
        toggle.focus(); toggle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        const panel = document.getElementById(toggle.getAttribute('aria-controls'));
        assert.ok(panel?.isConnected, `finding ${index} must expose its complete evidence`);
        assert.equal(document.activeElement, toggle);
        assert.equal(root.querySelectorAll('.finding-panel').length, 1);
        assert.ok(panel.querySelector('tbody tr'), 'producer evidence must remain available');
        assert.deepEqual([...toggle.closest('article').querySelectorAll('[data-semantic-key]')].map(node => node.dataset.semanticKey),
          ['cause', 'next_action', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation']);
        if (previousPanel) assert.equal(previousPanel.isConnected, false);
        previousPanel = panel; budget(`evidence ${index}`);
      }
      const next = root.querySelector('#finding-page-next');
      if (!next || next.disabled) { toggles.at(-1).click(); break; }
      const previous = root.querySelector('#finding-page-previous');
      assert.equal(previous.disabled, pageCount === 1);
      assert.equal(root.querySelector('#finding-page-status').getAttribute('aria-live'), 'polite');
      next.click();
      assert.equal(previousPanel.isConnected, false, 'page change retires its open panel');
      assert.equal(root.querySelectorAll('.finding-panel').length, 0);
      const focused = root.querySelector('.finding-toggle');
      assert.equal(document.activeElement, focused);
      const pageText = root.querySelector('#finding-page-status').textContent;
      next.click(); previous.click(); toggles[0].click();
      assert.equal(root.querySelector('#finding-page-status').textContent, pageText, 'retired page controls cannot navigate');
      assert.equal(document.activeElement, focused, 'retired controls cannot steal focus');
      assert.equal(root.querySelectorAll('.finding-panel').length, 0);
      assertOwner(firstOwner);
    }
    assert.deepEqual([...seen].sort((a, b) => a - b), maximum.analysis.findings.map((_, index) => index));
    traversalComplete = true;
    let backwards = 0;
    while (root.querySelector('#finding-page-previous') && !root.querySelector('#finding-page-previous').disabled) {
      assert.ok(++backwards < pageCount, 'bounded backward traversal');
      root.querySelector('#finding-page-previous').click();
      assert.equal(document.activeElement, root.querySelector('.finding-toggle'));
      assertOwner(firstOwner);
    }
    assert.equal(document.getElementById(checkedID).checked, true, 'checklist selection survives page retirement');
    budget('collapsed evidence');
    assert.equal(root.querySelectorAll('.finding-panel').length, 0);
    document.querySelector('#download').click();
    assert.deepEqual(JSON.parse(downloads.at(-1).text), JSON.parse(JSON.stringify(accepted.report)));
    document.querySelector('#download-human').click();
    const human = downloads.at(-1);
    assert.equal(human.filename, 'checknetwork-human-report.md');
    assert.equal(human.type, 'text/markdown;charset=utf-8');
    assert.equal(human.text.match(/성공률 90%/g)?.length ?? 0, samples ? MAX_TARGETS : 0);
    for (const key of ['cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action']) {
      assert.deepEqual(human.text.split('\n').filter(line => line.startsWith(`### ${lexLabel(key, 'ko')} [`)),
        maximum.analysis.findings.map(finding => `### ${lexLabel(key, 'ko')} [${findingLabel(finding.code, 'ko')}]`), `complete export: ${key}`);
    }
    for (const view of ['topology', 'ip-labels', 'tls-expiry']) {
      const retiredViewToggle = root.querySelector('.finding-toggle');
      const retiredCheck = document.getElementById(checkedID);
      document.querySelector(`[data-view-link="${view}"]`).click(); await flush(); budget(view);
      assert.equal(app.getState().diagnostics.result.ownerId, firstOwner);
      assert.equal(root.children.length, 0, 'inactive report must not retain mounted cards');
      retiredCheck.click();
      document.querySelector('[data-view-link="diagnostics"]').click(); await flush();
      assertOwner(firstOwner);
      assert.equal(document.getElementById(checkedID).checked, true, `checklist survives ${view}`);
      retiredViewToggle.click();
      assert.equal(root.querySelectorAll('.finding-panel').length, 0, 'retired navigation controls are inert');
    }
    document.getElementById(checkedID).click();
    document.querySelector('[data-view-link="tls-expiry"]').click(); await flush();
    document.querySelector('[data-view-link="diagnostics"]').click(); await flush();
    assert.equal(document.getElementById(checkedID).checked, false, 'unchecking survives without a page change');
    document.getElementById(checkedID).click();
    assert.equal(requests.length, 1, 'details, exports and view round trips must not refetch');

    const stale = root.querySelector('.finding-toggle');
    const timeout = document.querySelector('#timeout'); timeout.value = '6000';
    timeout.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    stale.click(); assertNoExport('input changed');
    form.requestSubmit(document.querySelector('#run')); await flush();
    const recoveredOwner = app.getState().diagnostics.result?.ownerId;
    assertOwner(recoveredOwner); assert.notEqual(recoveredOwner, firstOwner);
    assert.equal(document.getElementById(checkedID).checked, false, 'input changes reset the checklist');
    document.getElementById(checkedID).click();
    const replacedToggle = root.querySelector('.finding-toggle');
    form.requestSubmit(document.querySelector('#run')); await flush();
    assert.equal(requests.length, 3);
    const successorOwner = app.getState().diagnostics.active.ownerId;
    assert.notEqual(successorOwner, recoveredOwner);
    assertNoExport('successor pending');
    successor.resolve(response(serialized)); await flush();
    assertOwner(successorOwner);
    assert.equal(document.getElementById(checkedID).checked, false, 'a new run owns a fresh checklist even with identical bytes');
    replacedToggle.click(); assert.equal(root.querySelectorAll('.finding-panel').length, 0);
    const cancelledToggle = root.querySelector('.finding-toggle');
    form.requestSubmit(document.querySelector('#run')); await flush();
    assert.equal(requests.length, 4);
    document.querySelector('#cancel-diagnostics').click();
    assert.equal(requests[3].signal.aborted, true);
    assertNoExport('cancelled');
    cancelled.resolve(response(serialized)); await flush();
    cancelledToggle.click();
    assert.equal(app.getState().diagnostics.phase, 'cancelled');
    assertNoExport('late cancelled response');
    assert.equal(requests.length, 4);
    for (const request of requests.slice(1)) assert.deepEqual(request.payload, { targets, timeout_ms: 6000 });
    assert.equal(JSON.stringify(maximum), JSON.stringify(JSON.parse(serialized)), 'fixture must remain unchanged');
  } finally {
    successor.resolve(response(serialized)); cancelled.resolve(response(serialized));
    app.destroy(); await flush();
    for (const restore of restores.reverse()) restore();
    dom.window.close();
    t.diagnostic(`WEB-02 document peak=${peak}; requests=${requests.length}; complete finding traversal=${traversalComplete}`);
  }
}

test('maximum producer report lazily owns one bounded finding panel and rejects an oversized atomic commit', async t => {
  const maximum = JSON.parse(await readFile(new URL('../testdata/maximum-analysis-report.json', import.meta.url), 'utf8'));
  const poison = 'MAXIMUM_PRIVATE_PROSE_CANARY';
  for (const resultValue of maximum.results) resultValue.message = poison;
  for (const finding of maximum.analysis.findings) { finding.title = poison; finding.summary = poison; }
  for (const evidence of maximum.analysis.evidence) evidence.address = poison;
  for (const action of maximum.analysis.actions) {
    action.title = poison; action.step = poison; action.expected_result = poison; action.escalation_condition = poison;
  }
  for (const issue of [...maximum.analysis.coverage.provider_failures, ...maximum.analysis.coverage.limitations]) issue.reason = poison;
  const { dom, document, app } = setup(async () => response(JSON.stringify(maximum)));
  await app.start('diagnostics');
  const root = document.querySelector('#analysis-report');
  assert.equal(root.querySelectorAll('.finding-toggle').length, 3);
  assert.equal(root.querySelectorAll('.finding-panel').length, 0);
  assert.equal(root.querySelectorAll('[data-semantic-key="cause"]').length, 3);
  assert.equal(root.querySelectorAll('[data-semantic-key="next_action"]').length, 3);
  const initialElements = document.querySelectorAll('*').length;
  let peakElements = initialElements;
  assert.ok(initialElements <= 1200, `initial document elements: ${initialElements}`);
  let previousPanel;
  let visited = 0;
  for (;;) {
    const page = [...root.querySelectorAll('.finding-toggle')];
    assert.ok(page.length);
    for (const [index, toggle] of page.entries()) {
      toggle.focus();
      toggle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: index % 2 ? 'Enter' : ' ', bubbles: true }));
      const panel = document.getElementById(toggle.getAttribute('aria-controls'));
      assert.ok(panel?.isConnected, `panel ${index}`);
      assert.match(toggle.textContent, /접기/);
      if (index) assert.match(page[index - 1].textContent, /보기/);
      assert.equal(document.activeElement, toggle, `focus ${index}`);
      assert.equal(root.querySelectorAll('.finding-panel').length, 1, `owned panel ${index}`);
      assert.deepEqual([...toggle.closest('article').querySelectorAll('[data-semantic-key]')].map(node => node.dataset.semanticKey),
        ['cause', 'next_action', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation'], `keys ${index}`);
      const cardActionBlock = toggle.closest('article').querySelector('[data-semantic-key="next_action"]');
      assert.equal(cardActionBlock.querySelectorAll('p').length, 0, `card ${index}: the action sentence is shown once, as the checklist label`);
      assert.equal(toggle.closest('article').textContent.split(cardActionBlock.querySelector('label').textContent).length - 1, 1, `card ${index}: no duplicated action sentence`);
      if (previousPanel) assert.equal(previousPanel.isConnected, false, `prior panel ${index}`);
      const elementCount = document.querySelectorAll('*').length;
      peakElements = Math.max(peakElements, elementCount);
      assert.ok(elementCount <= 1200, `document elements ${index}: ${elementCount}`);
      const visible = document.querySelector('#diagnostics-view').cloneNode(true);
      visible.querySelector('[data-analysis-section="raw"]')?.remove();
      visible.querySelector('.secondary-results')?.remove();
      assert.doesNotMatch(visible.textContent, new RegExp(poison), `producer prose ${index}`);
      for (const item of maximum.results) assert.doesNotMatch(visible.textContent, new RegExp(item.address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), `raw target ${index}`);
      previousPanel = panel;
    }
    visited += page.length;
    assert.ok(visited <= maximum.analysis.findings.length);
    const next = root.querySelector('#finding-page-next');
    if (!next || next.disabled) break;
    next.click();
  }
  assert.equal(visited, 40);
  const toggles = [...root.querySelectorAll('.finding-toggle')];
  toggles.at(-1).click();
  assert.equal(root.querySelectorAll('.finding-panel').length, 0);

  toggles[1].focus();
  for (const [key, expected] of [['ArrowDown', toggles[2]], ['ArrowUp', toggles[1]], ['End', toggles.at(-1)], ['Home', toggles[0]]]) {
    document.activeElement.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }));
    assert.equal(document.activeElement, expected, key);
  }

  let markdown = '';
  dom.window.Blob = class { constructor(parts) { markdown = parts.join(''); } };
  dom.window.URL.createObjectURL = () => 'blob:human'; dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = () => {};
  document.querySelector('#download-human').click();
  for (const key of ['cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action']) {
    assert.equal(markdown.split(`### ${lexLabel(key, 'ko')} [`).length - 1, 40, key);
  }
  for (const item of maximum.results) assert.doesNotMatch(markdown, new RegExp(item.address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.doesNotMatch(markdown, new RegExp(poison));
  assert.equal([...root.querySelectorAll('[data-analysis-section]')].at(-1).dataset.analysisSection, 'raw');
  assert.equal(root.querySelector('[data-analysis-section="raw"] details').open, false);

  const stale = toggles[0];
  await app.start('diagnostics');
  stale.click();
  assert.equal(root.querySelectorAll('.finding-panel').length, 0);

  const { document: guarded } = setup();
  guarded.querySelector('#summary').append(Object.assign(guarded.createElement('strong'), { textContent: 'old summary' }));
  guarded.querySelector('#results').append(Object.assign(guarded.createElement('strong'), { textContent: 'old results' }));
  guarded.querySelector('#analysis-report').append(Object.assign(guarded.createElement('strong'), { textContent: 'old analysis' }));
  const ballast = guarded.createElement('div');
  for (let index = 0; index < 1100; index++) ballast.append(guarded.createElement('i'));
  guarded.body.append(ballast);
  const { presentReport } = await import('./app.js');
  // Capacity refusal is distinct from semantic rejection, but remains atomic.
  const priorRoots = ['#summary', '#results', '#analysis-report'].map(selector => guarded.querySelector(selector).firstChild);
  const foreignNodes = [...ballast.children];
  assert.throws(() => presentReport(guarded, maximum), error => error.code === 'presentation_capacity_exceeded');
  assert.equal(guarded.querySelector('#summary').textContent, 'old summary');
  assert.equal(guarded.querySelector('#results').textContent, 'old results');
  assert.equal(guarded.querySelector('#analysis-report').textContent, 'old analysis');
  assert.deepEqual(['#summary', '#results', '#analysis-report'].map(selector => guarded.querySelector(selector).firstChild), priorRoots);
  assert.deepEqual([...ballast.children], foreignNodes, 'capacity planning must not remove foreign content');
  const unsupported = structuredClone(maximum); unsupported.analysis.findings[0].code = 'unsupported_canary';
  assert.throws(() => presentReport(guarded, unsupported), error => error.code === 'unsupported_presentation_contract');
  assert.deepEqual(['#summary', '#results', '#analysis-report'].map(selector => guarded.querySelector(selector).firstChild), priorRoots);

  let runtimeResponse = maximum; let runtimeRequests = 0; let foreign;
  const guardedRuntime = setup(async () => { runtimeRequests++; return response(JSON.stringify(runtimeResponse)); }, {
    configureWindow(win) {
      const extra = win.document.createElement('div');
      for (let index = 0; index < 1200; index++) extra.append(win.document.createElement('i'));
      win.document.body.append(extra); foreign = extra;
    }
  });
  const beforeRuntime = guardedRuntime.document.querySelectorAll('*').length;
  const runtimeForeignNodes = [...foreign.children];
  await guardedRuntime.app.start('diagnostics');
  assert.equal(runtimeRequests, 1);
  assert.equal(guardedRuntime.app.getState().diagnostics.phase, 'ready');
  assert.equal(guardedRuntime.app.getOwnedReport('diagnostics').id, maximum.id);
  assert.equal(guardedRuntime.document.querySelector('#diagnostics-workspace').dataset.state, 'render-limited');
  assert.equal(guardedRuntime.document.querySelector('#analysis-report').hidden, true);
  assert.equal(guardedRuntime.document.querySelector('#download').disabled, false);
  assert.equal(guardedRuntime.document.querySelector('#download-human').disabled, false);
  assert.equal(guardedRuntime.document.querySelector('#request-alert').hidden, true);
  assert.ok(guardedRuntime.document.querySelectorAll('*').length <= beforeRuntime, 'already-over-cap foreign DOM cannot be deleted or enlarged');
  assert.deepEqual([...foreign.children], runtimeForeignNodes);
  assert.doesNotMatch(guardedRuntime.document.body.textContent, new RegExp(poison));
  runtimeResponse = structuredClone(maximum); runtimeResponse.summary.total++;
  await guardedRuntime.app.start('diagnostics');
  assert.equal(runtimeRequests, 2);
  assert.equal(guardedRuntime.app.getState().diagnostics.phase, 'error', 'contradictory report must not use the capacity exception');
  assert.equal(guardedRuntime.app.getOwnedReport('diagnostics'), null);
  assert.equal(guardedRuntime.document.querySelector('#download').disabled, true);
  assert.equal(guardedRuntime.document.querySelector('#download-human').disabled, true);
  assert.deepEqual([...foreign.children], runtimeForeignNodes);
  guardedRuntime.app.destroy(); guardedRuntime.dom.window.close();
  t.diagnostic(`maximum report DOM elements: initial=${initialElements}, peak=${peakElements}, findings=${visited}`);
});

test('WEB-02 one complete finding fits at the exact bound and capacity-only retirement preserves exports', async t => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const producer = contract.scenarios.find(item => item.name === 'finding.dns_resolution_failed').report;
  assert.equal(producer.analysis.findings.length, 1);
  const serialized = JSON.stringify(producer);
  const { parseResponse } = await import('./state.js');
  const accepted = parseResponse(response(serialized), serialized); assert.equal(accepted.ok, true);
  let requests = 0; const downloads = [];
  const { app, dom, document } = setup(async () => { requests++; return response(serialized); });
  const count = () => document.querySelectorAll('*').length;
  let completeElements;
  try {
    await flush(); await flush();
    const baseline = count();
    await app.start('diagnostics');
    assert.equal(app.getState().diagnostics.phase, 'ready');
    const initialToggle = document.querySelector('.finding-toggle'); assert.ok(initialToggle); initialToggle.click();
    assert.equal(document.querySelectorAll('.finding-panel').length, 1);
    completeElements = count() - baseline;
    assert.ok(completeElements > 0);
    app.invalidate('diagnostics'); assert.equal(count(), baseline);
    const ballast = document.createElement('div');
    const spare = MAX_DOCUMENT_ELEMENTS - baseline - completeElements;
    assert.ok(spare > 1);
    for (let index = 1; index < spare; index++) ballast.append(document.createElement('i'));
    document.body.append(ballast);
    const foreignNodes = [...ballast.children];
    await app.start('diagnostics');
    assert.equal(app.getState().diagnostics.phase, 'ready');
    assert.notEqual(document.querySelector('#diagnostics-workspace').dataset.state, 'render-limited');
    const toggle = document.querySelector('.finding-toggle'); assert.ok(toggle); toggle.click();
    assert.equal(document.querySelectorAll('.finding-panel').length, 1);
    assert.equal(count(), MAX_DOCUMENT_ELEMENTS, 'reserve exactly one complete evidence panel');
    const owner = app.getState().diagnostics.result.ownerId;
    toggle.click(); assert.equal(document.querySelectorAll('.finding-panel').length, 0);
    ballast.append(document.createElement('i'));
    assert.ok(count() <= MAX_DOCUMENT_ELEMENTS, 'foreign growth itself stays inside the hard cap');
    toggle.click();
    assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'render-limited');
    assert.equal(document.querySelectorAll('.finding-toggle, .finding-panel').length, 0);
    assert.equal(app.getState().diagnostics.result.ownerId, owner);
    assert.deepEqual(app.getOwnedReport('diagnostics'), accepted.report);
    assert.ok(count() <= MAX_DOCUMENT_ELEMENTS);
    assert.deepEqual([...ballast.children].slice(0, -1), foreignNodes);
    dom.window.Blob = class { constructor(parts) { downloads.push(parts.join('')); } };
    dom.window.URL.createObjectURL = () => 'blob:capacity'; dom.window.URL.revokeObjectURL = () => {};
    const originalClick = dom.window.HTMLAnchorElement.prototype.click;
    dom.window.HTMLAnchorElement.prototype.click = function () { if (!this.hasAttribute('download')) return originalClick.call(this); };
    for (const selector of ['#download', '#download-human']) {
      assert.equal(document.querySelector(selector).disabled, false); document.querySelector(selector).click();
    }
    assert.deepEqual(JSON.parse(downloads[0]), JSON.parse(JSON.stringify(accepted.report)));
    assert.match(downloads[1], /### 근거 \[DNS 해석 실패\]/);
    // A fresh response with the same one-element deficit also uses the explicit
    // limited path; it must not preserve the previous request's authority.
    await app.start('diagnostics');
    assert.notEqual(app.getState().diagnostics.result.ownerId, owner);
    assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'render-limited');
    assert.deepEqual(app.getOwnedReport('diagnostics'), accepted.report);
    document.querySelector('[data-view-link="topology"]').click(); await flush();
    ballast.lastChild.remove(); // Only this test removes its own added deficit.
    document.querySelector('[data-view-link="diagnostics"]').click(); await flush();
    assert.notEqual(document.querySelector('#diagnostics-workspace').dataset.state, 'render-limited');
    assert.ok(document.querySelector('.finding-toggle'));
    assert.equal(requests, 3, 'remount uses the retained current report, not another request');
    toggle.click(); initialToggle.click();
    assert.equal(document.querySelectorAll('.finding-panel').length, 0, 'retired controls stay inert after recovery');
    app.invalidate('diagnostics');
    for (const selector of ['#download', '#download-human']) {
      assert.equal(document.querySelector(selector).disabled, true);
      document.querySelector(selector).dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    }
    assert.equal(downloads.length, 2); assert.equal(app.getOwnedReport('diagnostics'), null);
    assert.deepEqual([...ballast.children], foreignNodes);
  } finally {
    app.destroy(); dom.window.close();
    t.diagnostic(`WEB-02 measured complete single-finding elements=${completeElements}; requests=${requests}`);
  }
});

test('all 26 finding families render and export only six stable local semantic sections with safe facts', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/finding-contract.json', import.meta.url), 'utf8'));
  const { FINDING_PRESENTATION_REGISTRY } = await import('./app.js');
  const poison = {
    report: 'POISON_REPORT_ID', findingID: 'POISON_FINDING_ID', title: 'POISON_TITLE', summary: 'POISON_SUMMARY',
    evidenceID: 'POISON_EVIDENCE_ID', observed: 'POISON_ERROR_PANIC_DETAILS', expected: 'POISON_EXPECTATION',
    actionID: 'POISON_ACTION_ID', action: 'POISON_ACTION_PROSE', target: 'POISON_TARGET_URL_HOST_IP_TOKEN',
    reason: 'POISON_PROVIDER_REASON'
  };
  const findings = contract.findings.map((entry, index) => ({
    id: `${poison.findingID}_${index}`, code: entry.code, severity: 'warning', category: 'execution',
    title: `${poison.title}_${index}`, summary: `${poison.summary}_${index}`, confidence: 'direct',
    evidence_ids: [`${poison.evidenceID}_${index}`], action_ids: [`${poison.actionID}_${index}`]
  }));
  const safeEvidence = signal => ({
    error_code: ['connection_failed', ''],
    'http.status_code': ['503', '200'],
    resolver_comparison: ['record sets differ: 1 system-only, 1 reference-only', ''],
    sample_stats: ['3 samples: 1 succeeded, 2 failed, 33 percent success rate', ''],
    stage_timing: ['dominant observed phase ttfb 1500 ms of 1970 ms total', ''],
    'tls.certificate_expires_at': ['2026-09-09T00:00:00Z', ''],
    'traceroute.attempts_cancelled': ['1', '0'],
    'traceroute.attempts_execution_failed': ['1', '0'],
    'traceroute.attempts_reached': ['1/2 completed attempts reached', '2/2 completed attempts reached'],
    'traceroute.attempts_timed_out': ['1', '0'],
    'traceroute.execution_failures': ['2 execution failures: 1 timed out, 1 cancelled, 0 command errors', '0'],
    'traceroute.path_signatures': ['multiple successful completed path signatures among 2 reached completed attempts', ''],
    'traceroute.path_status': ['degraded segment observed among 1 completed attempt', '']
  })[signal];
  const evidence = contract.findings.map((entry, index) => {
    const signal = FINDING_PRESENTATION_REGISTRY[entry.presentation_key].signals[0];
    const [observed, expected] = safeEvidence(signal);
    return {
      id: `${poison.evidenceID}_${index}`, result_index: 0, kind: 'dns', address: poison.target,
      signal, observed, expected, provenance: 'result'
    };
  });
  const actions = contract.findings.map((entry, index) => ({
    id: `${poison.actionID}_${index}`, title: poison.action, step: poison.action,
    expected_result: poison.action, escalation_condition: poison.action
  }));
  const analysis = {
    verdict: 'attention', findings, evidence, actions,
    coverage: {
      available: ['results[0].status'], missing: ['results[0].details'], enrichment: [], provider_failures: [],
      limitations: [{ code: 'missing_details', result_index: 0, kind: 'dns', signal: 'details', reason: poison.reason }]
    }
  };
  let exported = '';
  const { dom, document } = setup(async () => response(JSON.stringify(report(poison.report, {
    status: 'unreachable', summary: { total: 1, passed: 0, failed: 1 },
    results: [result({ address: poison.target, status: 'unreachable', error_code: 'connection_failed', message: poison.observed, details: { poison: poison.observed } })], analysis
  }))), { url: 'https://ui.example.test/?lang=en#diagnostics' });
  dom.window.Blob = class { constructor(parts) { exported = parts.join(''); } };
  dom.window.URL.createObjectURL = () => 'blob:human'; dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = () => {};
  submit(document); await flush();

  const semanticKeys = ['cause', 'next_action', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation'];
  const seen = new Set();
  for (;;) {
    for (const article of document.querySelectorAll('[data-analysis-section="findings"] article')) {
      assert.ok(!seen.has(article.dataset.presentationKey));
      seen.add(article.dataset.presentationKey);
      article.querySelector('.finding-toggle').click();
      assert.deepEqual([...article.querySelectorAll('[data-semantic-key]')].map(node => node.dataset.semanticKey), semanticKeys);
      for (const value of Object.values(poison)) assert.doesNotMatch(article.textContent, new RegExp(value, 'i'));
    }
    const next = document.querySelector('#finding-page-next');
    if (!next || next.disabled) break;
    next.click();
  }
  assert.equal(seen.size, 26);
  const visible = document.querySelector('#diagnostics-view').cloneNode(true);
  visible.querySelector('[data-analysis-section="raw"]')?.remove();
  visible.querySelector('.secondary-results')?.remove();
  const visibleText = visible.textContent;
  for (const value of Object.values(poison)) assert.doesNotMatch(visibleText, new RegExp(value, 'i'), value);

  document.querySelector('#download-human').click();
  for (const key of semanticKeys) assert.equal(exported.match(new RegExp(`^### ${key} \\[finding\\.`, 'gm'))?.length, 26, key);
  assert.match(exported, /Observed code: connection_failed/);
  assert.match(exported, /Result status was available/);
  assert.match(exported, /Checker details were not available/);
  assert.match(exported, /Required checker details were not observed/);
  for (const value of Object.values(poison)) assert.doesNotMatch(exported, new RegExp(value, 'i'), value);
});

test('all eight valid greeting then close service kinds retain exact bounded meaning on screen and in Markdown', async () => {
  const serviceKinds = ['imap', 'imaps', 'pop3', 'pop3s', 'smtp', 'smtps', 'ssh', 'submission'];
  const meaning = 'Expected server-first greeting observed; command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested.';
  for (const kind of serviceKinds) {
    let exported = '';
    const serviceResult = result({ kind, address: `POISON_${kind}_ENDPOINT`, details: { verification_scope: 'server_greeting' } });
    const analysis = {
      verdict: 'healthy', findings: [], evidence: [], actions: [],
      coverage: {
        available: ['results[0].status', 'results[0].details.verification_scope'], missing: [], enrichment: [], provider_failures: [],
        limitations: [{ code: 'unsupported_details', result_index: 0, kind, signal: 'service_verification_scope', reason: 'POISON_SERVICE_REASON' }]
      }
    };
    const { dom, document } = setup(async () => response(JSON.stringify(report(`POISON_${kind}_ID`, { results: [serviceResult], analysis }))), { url: 'https://ui.example.test/?lang=en#diagnostics' });
    dom.window.Blob = class { constructor(parts) { exported = parts.join(''); } };
    dom.window.URL.createObjectURL = () => 'blob:human'; dom.window.URL.revokeObjectURL = () => {};
    dom.window.HTMLAnchorElement.prototype.click = () => {};
    submit(document); await flush();
    const visible = document.querySelector('#diagnostics-view').cloneNode(true);
    visible.querySelector('[data-analysis-section="raw"]')?.remove(); visible.querySelector('.secondary-results')?.remove();
    assert.match(visible.textContent, new RegExp(meaning.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), kind);
    assert.doesNotMatch(visible.textContent, /\bPASS\b|\bHealthy\b|response is normal|응답이 정상|POISON_/i, kind);
    document.querySelector('#download-human').click();
    assert.match(exported, new RegExp(meaning.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), kind);
    assert.doesNotMatch(exported, /\bPASS\b|\bHealthy\b|response is normal|응답이 정상|POISON_/i, kind);
    dom.window.close();
  }
});

test('producer presentation fixture is consumed exactly across all 36 DOM and Markdown scenarios', async t => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const {
    PRESENTATION_SEMANTIC_KEYS, FINDING_PRESENTATION_REGISTRY,
    EVIDENCE_SIGNAL_PRESENTATION_REGISTRY, COVERAGE_SIGNAL_PRESENTATION_REGISTRY, presentReport
  } = await import('./app.js');
  const greetingScope = 'Expected server-first greeting observed; command, authentication, STARTTLS, mailbox, and end-to-end service behavior were not tested.';
  const forbiddenOverclaim = /\bPASS\b|\bHealthy\b|response is normal|응답이 정상/i;

  assert.equal(contract.schema, 'presentation-contract-v1');
  assert.deepEqual(contract.semantic_keys, [...PRESENTATION_SEMANTIC_KEYS]);
  assert.deepEqual(Object.keys(contract).sort(), ['action_relationships', 'coverage_signals', 'evidence_signals', 'scenarios', 'schema', 'semantic_keys']);
  assert.equal(contract.semantic_keys.length, 6);
  assert.equal(contract.action_relationships.length, 26);
  assert.equal(contract.evidence_signals.length, 13);
  assert.equal(contract.coverage_signals.length, 24);
  assert.equal(contract.scenarios.length, 36);
  assert.deepEqual(Object.keys(FINDING_PRESENTATION_REGISTRY).sort(), contract.action_relationships.map(item => item.finding_presentation_key).sort());
  assert.deepEqual(Object.keys(EVIDENCE_SIGNAL_PRESENTATION_REGISTRY).sort(), contract.evidence_signals.map(item => item.signal).sort());
  assert.deepEqual(Object.keys(COVERAGE_SIGNAL_PRESENTATION_REGISTRY).sort(), [...contract.coverage_signals].sort());
  for (const fixture of contract.evidence_signals) {
    const local = EVIDENCE_SIGNAL_PRESENTATION_REGISTRY[fixture.signal];
    assert.deepEqual(
      { observed_shape: local.observedShape, expected_shape: local.expectedShape },
      { observed_shape: fixture.observed_shape, expected_shape: fixture.expected_shape },
      fixture.signal
    );
    assert.equal(typeof local.label, 'string', fixture.signal);
    assert.equal(typeof local.category, 'string', fixture.signal);
  }
  for (const signal of contract.coverage_signals) {
    assert.equal(typeof COVERAGE_SIGNAL_PRESENTATION_REGISTRY[signal].label, 'string', signal);
    assert.equal(typeof COVERAGE_SIGNAL_PRESENTATION_REGISTRY[signal].category, 'string', signal);
  }
  for (const relationship of contract.action_relationships) {
    assert.equal(FINDING_PRESENTATION_REGISTRY[relationship.finding_presentation_key].actionRelationship, relationship.key);
  }

  for (const scenario of contract.scenarios) await t.test(scenario.name, async () => {
    const { dom, document } = setup(undefined, { url: 'https://ui.example.test/?lang=en#diagnostics' });
    const markdown = presentReport(document, structuredClone(scenario.report));

    const root = document.querySelector('#analysis-report');
    const articles = [...root.querySelectorAll('[data-analysis-section="findings"] article')];
    assert.equal(articles.length, scenario.findings.length, scenario.name);
    for (const article of articles) {
      assert.deepEqual([...article.querySelectorAll('[data-semantic-key]')].map(node => node.dataset.semanticKey), ['cause', 'next_action'], scenario.name);
      article.querySelector('.finding-toggle').click();
    }
    const visible = document.querySelector('#diagnostics-view').cloneNode(true);
    visible.querySelector('[data-analysis-section="raw"] pre')?.remove();
    visible.querySelector('.secondary-results')?.remove();
    const visibleText = visible.textContent;
    const status = document.querySelector('#summary .status');
    const verdict = root.querySelector('.analysis-verdict');
    assert.ok(status.classList.contains(scenario.report.status), scenario.name);
    assert.ok(verdict.classList.contains(`verdict-${scenario.report.analysis.verdict}`), scenario.name);
    assert.match(markdown, /^Report status: /m, scenario.name);
    assert.match(markdown, /^Analysis verdict: /m, scenario.name);
    assert.doesNotMatch(visibleText, forbiddenOverclaim, scenario.name);
    assert.doesNotMatch(markdown, forbiddenOverclaim, scenario.name);
    assert.ok(document.querySelectorAll('*').length <= 1200, scenario.name);
    assert.equal(document.activeElement, document.querySelector('#analysis-title'), scenario.name);
    assert.match(root.querySelector('[data-analysis-section="raw"]').textContent, /raw.*contain.*target|원시.*대상/i, scenario.name);

    assert.equal(scenario.report.analysis.findings.length, scenario.findings.length, scenario.name);
    for (let index = 0; index < scenario.findings.length; index++) {
      const fixture = scenario.findings[index];
      const finding = scenario.report.analysis.findings[index];
      assert.equal(finding.code, fixture.code, scenario.name);
      assert.equal(articles[index].dataset.presentationKey, fixture.presentation_key, scenario.name);
      if (!articles[index].querySelector('.finding-panel')) articles[index].querySelector('.finding-toggle').click();
      assert.deepEqual([...articles[index].querySelectorAll('[data-semantic-key]')].map(node => node.dataset.semanticKey), ['cause', 'next_action', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation'], scenario.name);
      assert.equal(FINDING_PRESENTATION_REGISTRY[fixture.presentation_key].actionRelationship, fixture.action_relationship, scenario.name);
      const linked = finding.evidence_ids.map(id => scenario.report.analysis.evidence.find(item => item.id === id));
      assert.deepEqual(linked.map(item => item.signal), fixture.evidence.map(item => item.signal), scenario.name);
      for (let evidenceIndex = 0; evidenceIndex < fixture.evidence.length; evidenceIndex++) {
        const expected = fixture.evidence[evidenceIndex];
        const registry = EVIDENCE_SIGNAL_PRESENTATION_REGISTRY[expected.signal];
        assert.equal(registry.observedShape, expected.observed_shape, scenario.name);
        assert.equal(registry.expectedShape, expected.expected_shape, scenario.name);
      }
    }

    if (scenario.name === 'control.dns_only_healthy') {
      assert.doesNotMatch(visibleText, /greeting/i);
      assert.doesNotMatch(markdown, /greeting/i);
      assert.match(visibleText, /observed checks/i);
    }
    if (scenario.name.startsWith('control.greeting_healthy.')) {
      assert.equal(visibleText.match(new RegExp(greetingScope, 'g'))?.length, 1, scenario.name);
      assert.equal(document.body.textContent.match(new RegExp(greetingScope, 'g'))?.length, 2, scenario.name);
      assert.equal(markdown.match(new RegExp(greetingScope, 'g'))?.length, 2, scenario.name);
    }
    if (scenario.name === 'control.mixed_greeting_healthy_dns_failed') {
      assert.match(status.textContent, /degraded|requires attention/i);
      assert.match(verdict.textContent, new RegExp(lexLabel('verdict.attention', 'en')));
      assert.match(root.textContent, /require attention/i);
      assert.equal(visibleText.match(new RegExp(greetingScope, 'g'))?.length, 1);
      assert.equal(document.body.textContent.match(new RegExp(greetingScope, 'g'))?.length, 2);
      assert.equal(markdown.match(new RegExp(greetingScope, 'g'))?.length, 2);
      assert.doesNotMatch(status.textContent, /greeting/i);
      assert.doesNotMatch(verdict.textContent, /greeting/i);
    }
    if (scenario.name === 'finding.http_unexpected_status') {
      assert.match(visibleText, /Expected HTTP status: 200\./);
      assert.match(visibleText, /Observed HTTP status: 503\./);
      assert.match(markdown, /Expected HTTP status: 200\./);
      assert.match(markdown, /Observed HTTP status: 503\./);
    }
    if (scenario.name === 'finding.traceroute_unavailable') {
      for (const rendered of [visibleText, markdown]) {
        assert.match(rendered, /The bounded observations were insufficient for a conclusion\./);
        assert.match(rendered, /Traceroute capability was unavailable, so no route observation was established\./);
        assert.match(rendered, /Observed code: traceroute_unavailable\./);
        assert.match(rendered, /Restore the supported traceroute capability, then repeat the bounded check\./);
        assert.doesNotMatch(rendered, /unavailable\.example\.test|traceroute is unavailable|Install or repair the supported traceroute executable|startup capability probe/i);
      }
    }
    dom.window.close();
  });
});

test('unknown presentation signals fail closed without fallback or reflection', async t => {
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const base = contract.scenarios.find(scenario => scenario.name === 'finding.http_unexpected_status').report;
  for (const mutation of ['evidence', 'coverage-path', 'coverage-issue']) await t.test(mutation, async () => {
    const hostile = structuredClone(base);
    const canary = `HOSTILE_${mutation.toUpperCase().replace('-', '_')}_SIGNAL`;
    if (mutation === 'evidence') hostile.analysis.evidence[0].signal = canary;
    if (mutation === 'coverage-path') hostile.analysis.coverage.available[0] = `results[0].details.${canary}`;
    if (mutation === 'coverage-issue') hostile.analysis.coverage.limitations.push({ code: 'unsupported_details', result_index: 0, kind: 'http', signal: canary, reason: canary });
    const { app, document } = setup(async () => response(JSON.stringify(hostile)));
    await app.start('diagnostics');
    assert.equal(app.getState().diagnostics.phase, 'error', mutation);
    assert.equal(document.querySelector('#analysis-report').hidden, true, mutation);
    assert.equal(document.querySelector('#download-human').disabled, true, mutation);
    assert.equal(document.activeElement, document.querySelector('#request-alert'), mutation);
    assert.match(document.querySelector('#request-alert').textContent, /cannot be presented safely|표시할 수 없/i, mutation);
    assert.doesNotMatch(document.body.textContent, new RegExp(canary, 'i'), mutation);
  });
});

test('empty findings and the raw sharing warning use the selected language without claiming full service health', async () => {
  const { presentReport } = await import('./app.js');
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  for (const name of ['control.dns_only_healthy', 'control.greeting_healthy.ssh']) {
    const value = contract.scenarios.find(s => s.name === name).report;
    const exports = [];
    for (const lang of ['ko', 'en']) {
      const { document, app, dom } = setup(undefined, { url: `https://ui.example.test/?lang=${lang}` });
      try {
        exports.push(presentReport(document, value));
        const raw = document.querySelector('[data-analysis-section="raw"]');
        assert.match(raw.querySelector('p').textContent, lang === 'ko' ? /대상.*공유/ : /targets.*sharing/i);
        assert.match(raw.querySelector('summary').textContent, lang === 'ko' ? /원시/ : /raw/i);
        assert.deepEqual(JSON.parse(raw.querySelector('pre').textContent), value.results);
        assert.equal(raw.querySelector('details').open, false);
        assert.match(document.querySelector('#finding-list p').textContent, lang === 'ko' ? /검사 범위.*서비스 전체/ : /observed checks/i);
        assert.equal(document.querySelector('.analysis-verdict strong').textContent, lexLabel(`verdict.${value.analysis.verdict}`, lang));
      } finally { app.destroy(); dom.window.close(); }
    }
    assert.equal(exports[0], exports[1]);
  }
});

test('legacy analysis has usable evidence limits and next action on screen and human export', async () => {
  const { presentReport } = await import('./app.js');
  const { document, dom, app } = setup(undefined, { url: 'https://ui.example.test/?lang=en' });
  const markdown = presentReport(document, report('legacy-private-id'));
  const explanations = {
    evidence: 'No validated supporting evidence was linked.',
    coverage: 'Only bounded result status and counts can be summarized.',
    actions: 'Run the check against a producer that supplies the closed analysis contract.'
  };
  for (const [section, explanation] of Object.entries(explanations)) {
    assert.ok(document.querySelector(`[data-analysis-section="${section}"] p`)?.textContent.includes(explanation), section);
    assert.ok(markdown.includes(explanation), section);
  }
  assert.doesNotMatch(markdown, /legacy-private-id|example\.test/);
  app.destroy(); dom.window.close();
});

test('legacy report is ready but explicitly unsupported/inconclusive', async () => {
  const { document } = setup(); submit(document); await flush();
  assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'ready');
  assert.match(document.querySelector('#analysis-report').textContent, /자동 분석 불가|검사 범위 내 판정 불가/);
  for (const [key, message] of Object.entries({ findings: /자동 분석/, evidence: /근거/, actions: /다시 실행/, coverage: /상태와 건수/ })) {
    assert.match(document.querySelector(`[data-analysis-section="${key}"] p`).textContent, message);
  }
});

test('download is unavailable until ready and exports only the owned normalized report', async () => {
  const { dom, document } = setup(); let created = 0; let clicked = 0;
  dom.window.URL.createObjectURL = () => { created++; return 'blob:report'; };
  dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = () => { clicked++; };
  document.querySelector('#download').click();
  assert.equal(created, 0);
  submit(document); await flush();
  document.querySelector('#download').click();
  assert.equal(created, 1);
  assert.equal(clicked, 1);
});

test('untyped HTTP 401 uses the invalid-response alert without opening credential settings', async () => {
  const { document } = setup(async () => response('<html>secret proxy</html>', 401));
  submit(document); await flush();
  assert.equal(document.querySelector('#connection-settings').open, false);
  assert.equal(document.activeElement, document.querySelector('#request-alert'));
  assert.doesNotMatch(document.body.textContent, /secret proxy/);
  assert.equal(document.querySelector('#diagnostics-workspace').dataset.state, 'error');
});

test('cancelled diagnostics and topology explain missing completion and permit explicit restart', async () => {
  for (const purpose of ['diagnostics', 'topology']) {
    const { dom, app, document } = setup((_url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => reject(Object.assign(new Error('private-abort'), { name: 'AbortError' })));
    }), { url: `https://ui.example.test/#${purpose}` });
    // Focus recovery is meaningful only in the visible workspace.
    assert.equal(document.querySelector(`#${purpose}-view`).hidden, false);
    const pending = app.start(purpose); await flush(); app.cancel(purpose); await pending;
    assert.equal(app.getState()[purpose].phase, 'cancelled');
    for (const selector of [`#${purpose}-state-message`, '#request-live']) {
      assert.match(document.querySelector(selector).textContent, /완료된 진단 결과가 아니며.*다시 실행/);
    }
    const run = document.querySelector(purpose === 'diagnostics' ? '#run' : '#run-topology');
    assert.equal(run.disabled, false); assert.equal(document.activeElement, run);
    assert.equal(document.querySelector(purpose === 'diagnostics' ? '#download-human' : '#download-topology').disabled, true);
    assert.doesNotMatch(document.body.textContent, /private-abort/);
    app.destroy(); dom.window.close();
  }
});

test('request errors offer bounded recovery without automatic retries or server prose', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/api-error-contract.json', import.meta.url), 'utf8'));
  for (const fixture of contract.errors) {
    let posts = 0;
    const { dom, app, document } = setup(async () => { posts++; return response(fixture.body, fixture.status, { 'Retry-After': '30' }); }, { clock: () => 1000 });
    await app.start('diagnostics');
    const text = document.querySelector('#request-alert').textContent;
    assert.match(text, /다음 행동:/, fixture.key);
    if (fixture.retry_after) {
      assert.ok(Number.isFinite(app.getState().diagnostics.error.retryAt), fixture.key);
      assert.match(text, /30초 뒤/, fixture.key);
    }
    if (fixture.code === 'unauthorized') assert.match(text, /API 주소와 인증/, fixture.key);
    assert.doesNotMatch(text, /HOSTILE-SERVER-PROSE/);
    assert.equal(posts, 1, 'recovery advice must not automatically resubmit diagnostics');
    app.destroy(); dom.window.close();
  }
  const { dom, app, document } = setup(async () => { throw Object.assign(new Error('private-timeout'), { name: 'TimeoutError' }); });
  await app.start('diagnostics');
  assert.match(document.querySelector('#request-alert').textContent, /다음 행동:.*다시 실행/);
  assert.doesNotMatch(document.querySelector('#request-alert').textContent, /private-timeout/);
  app.destroy(); dom.window.close();
});

test('every exact producer API error fixture renders only local text with classification-owned focus', async () => {
  const contract = JSON.parse(await readFile(new URL('../testdata/api-error-contract.json', import.meta.url), 'utf8'));
  assert.equal(contract.errors.length, 16);
  for (const fixture of contract.errors) {
    const { dom, app, document } = setup(async () => response(
      fixture.body, fixture.status,
      { 'Retry-After': '30' }
    ));
    submit(document); await flush();
    const error = app.getState().diagnostics.error;
    assert.equal(error.code, fixture.code, fixture.key);
    assert.equal(error.message, fixture.message, fixture.key);
    assert.equal(error.retryable, fixture.retryable, fixture.key);
    assert.doesNotMatch(document.body.textContent, /HOSTILE-SERVER-PROSE/, fixture.key);
    assert.match(document.querySelector('#request-alert').textContent, new RegExp(fixture.message.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(document.querySelector('#request-alert').hidden, false, fixture.key);
    assert.equal(
      document.activeElement,
      fixture.code === 'unauthorized' ? document.querySelector('#bearer-token') : document.querySelector('#request-alert'),
      fixture.key
    );
    dom.window.close();
  }
});

test('unknown 401 code cannot trigger credential focus or reflect code, prose, or Retry-After', async () => {
  const canary = 'HOSTILE-UNKNOWN-CODE-AND-PROSE';
  const { app, document } = setup(async () => response(
    JSON.stringify({ error: { code: canary, message: canary } }), 401, { 'Retry-After': '30' }
  ));
  submit(document); await flush();
  const error = app.getState().diagnostics.error;
  assert.deepEqual(error, {
    kind: 'invalid-response', code: 'invalid_server_response', status: 401,
    message: 'The server returned an invalid error response.', retryable: false
  });
  assert.equal(document.activeElement, document.querySelector('#request-alert'));
  assert.equal(document.querySelector('#connection-settings').open, false);
  assert.doesNotMatch(document.body.textContent, /HOSTILE|Retry-After/);
});

test('topology request lane is independent and sends bounded traceroute payload', async () => {
  const requests = [];
  const topologyReport = report('topology', {
    results: [result({ kind: 'traceroute', address: 'one.example', details: {} })]
  });
  const { document, app } = setup(async (url, init) => {
    requests.push({ url, init, payload: JSON.parse(init.body) });
    return response(JSON.stringify(topologyReport));
  });
  document.querySelector('#topology-targets').value = 'one.example\none.example\ntwo.example';
  document.querySelector('#topology-attempts').value = '10';
  submit(document, '#topology-form'); await flush();
  assert.equal(requests[0].payload.targets.length, 2);
  assert.deepEqual(requests[0].payload.targets.map(target => target.attempts), [10, 10]);
  assert.equal(app.getState().topology.phase, 'ready');
  assert.equal(app.getState().diagnostics.phase, 'idle');
});

test('topology request asks for the compact topology representation', async () => {
  let payload;
  const { document } = setup(async (_url, init) => {
    payload = JSON.parse(init.body);
    return response(JSON.stringify(report('compact-request', { results: [] })));
  });
  submit(document, '#topology-form');
  await flush();
  assert.equal(payload.topology_mode, 'compact');
});

test('valid compact response progressively publishes through the model renderer without legacy SVG or Leaflet', async () => {
  const queue = []; const cancelled = new Set(); let nextID = 1; let leafletCalls = 0;
  const scheduler = {
    schedule(callback) { const id = nextID++; queue.push({ id, callback }); return id; },
    cancel(id) { cancelled.add(id); }
  };
  const compactReport = report('compact-render', {
    results: [compactTraceResult('one.example')], compact_topology: compactTopology()
  });
  const { dom, document } = setup(async () => response(JSON.stringify(compactReport)), {
    url: 'https://ui.example.test/#topology', scheduler,
    configureWindow(win) { win.L = { map() { leafletCalls++; throw new Error('Leaflet must not run'); } }; }
  });
  const root = document.querySelector('#topology-result');
  Object.defineProperty(root, 'innerHTML', { configurable: true, set() { throw new Error('legacy innerHTML topology path'); } });
  submit(document, '#topology-form'); await flush();
  assert.match(document.querySelector('#topology-render-status').textContent, /표시 0\//);
  while (queue.length) { const job = queue.shift(); if (!cancelled.has(job.id)) job.callback(); }
  assert.equal(root.querySelectorAll('svg').length, 0);
  assert.equal(root.querySelectorAll('.topology-node').length, 2);
  assert.equal(root.querySelectorAll('.topology-link').length, 1);
  assert.equal(root.querySelectorAll('.topology-route').length, 1);
  assert.equal(leafletCalls, 0);
  assert.match(document.querySelector('#topology-render-status').textContent, /표시 완료/);
  dom.window.close();
});

test('topology native view controls default to a visible accessible 2d graph and switch to 3d without fetching or rebuilding', async () => {
  const jobs = []; const cancelled = new Set(); let handle = 0; let fetches = 0;
  const context = { calls: [] };
  for (const name of ['setTransform', 'clearRect', 'fillRect', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'closePath', 'fill', 'arc', 'fillText']) context[name] = (...args) => context.calls.push([name, ...args]);
  const value = report('interactive-topology', { results: [compactTraceResult('one.example')], compact_topology: compactTopology() });
  const { dom, app, document } = setup(async () => { fetches++; return response(JSON.stringify(value)); }, {
    url: 'https://views.example/#topology',
    scheduler: { schedule(callback) { const id = ++handle; jobs.push({ id, callback }); return id; }, cancel(id) { cancelled.add(id); } },
    configureWindow(win) {
      Object.defineProperty(win, 'devicePixelRatio', { configurable: true, value: 2 });
      win.CanvasRenderingContext2D = function CanvasRenderingContext2D() {};
      win.HTMLCanvasElement.prototype.getContext = () => context;
    }
  });
  const drainDraws = () => { while (jobs.length) { const job = jobs.shift(); if (!cancelled.has(job.id)) job.callback(); } };

  const controls = document.querySelector('#topology-view-controls');
  assert.equal(controls.tagName, 'FIELDSET');
  assert.equal(document.querySelector('[name="topology-view-mode"][value="2d"]').checked, true);
  assert.equal(document.querySelector('[name="topology-view-mode"][value="3d"]').checked, false);
  assert.equal(document.querySelector('#topology-view-reset').tagName, 'BUTTON');
  assert.ok(document.querySelector('#topology-view-help').textContent.length <= 140);

  await app.start('topology'); drainDraws();
  const canvas = document.querySelector('#topology-result canvas.topology-canvas');
  assert.ok(canvas, 'default result contains a visual graph');
  assert.equal(canvas.dataset.mode, '2d');
  assert.equal(canvas.dataset.drawState, 'rendered');
  assert.ok(context.calls.some(call => call[0] === 'arc'), 'nodes are visibly drawn');
  assert.ok(context.calls.some(call => call[0] === 'lineTo'), 'directed links are visibly drawn');
  assert.equal(canvas.tabIndex, 0);
  assert.equal(canvas.getAttribute('role'), 'img');
  assert.equal(canvas.hasAttribute('aria-hidden'), false);
  assert.equal(canvas.getAttribute('aria-describedby'), 'topology-view-help topology-render-status');
  const canvasBefore = canvas; const nodesBefore = [...document.querySelectorAll('#topology-result .topology-node')]; const countBefore = document.querySelectorAll('*').length;

  canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  const threeD = document.querySelector('[name="topology-view-mode"][value="3d"]');
  context.calls.length = 0;
  threeD.checked = true;
  threeD.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const modeArcs = context.calls.filter(call => call[0] === 'arc');
  context.calls.length = 0;
  document.querySelector('#topology-view-reset').click();
  assert.deepEqual(modeArcs, context.calls.filter(call => call[0] === 'arc'), 'mode switch restores fit instead of inheriting pan');
  assert.equal(fetches, 1);
  assert.strictEqual(document.querySelector('#topology-result canvas'), canvasBefore);
  assert.deepEqual([...document.querySelectorAll('#topology-result .topology-node')], nodesBefore);
  assert.equal(document.querySelectorAll('*').length, countBefore);
  assert.equal(canvas.dataset.mode, '3d');
  assert.match(document.querySelector('#topology-view-status').textContent, /3D/);

  let filter = document.querySelector('[data-target-index="0"]');
  filter.checked = false;
  filter.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  drainDraws();
  assert.equal(fetches, 1);
  filter = document.querySelector('[data-target-index="0"]');
  filter.checked = true;
  filter.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  drainDraws();
  assert.equal(document.querySelector('#topology-result canvas').dataset.mode, '3d', 'filter redraw preserves mode');
  document.querySelector('#topology-label-address').value = '192.0.2.1';
  document.querySelector('#topology-label-name').value = 'Edge';
  document.querySelector('#topology-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  drainDraws();
  assert.equal(document.querySelector('#topology-result canvas').dataset.mode, '3d', 'label redraw preserves mode');
  assert.equal(fetches, 1);
  assert.ok(document.querySelectorAll('*').length <= 1200);
  app.destroy();
});

test('topology canvas pointer wheel keyboard reset resize and fullscreen redraw are bounded and stale owners become inert', async () => {
  const jobs = []; const cancelled = new Set(); let handle = 0; let resizeCallback; let disconnects = 0;
  const context = { calls: [] };
  for (const name of ['setTransform', 'clearRect', 'fillRect', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'closePath', 'fill', 'arc', 'fillText']) context[name] = (...args) => context.calls.push([name, ...args]);
  const scheduler = { schedule(callback) { const id = ++handle; jobs.push({ id, callback }); return id; }, cancel(id) { cancelled.add(id); } };
  const value = report('interactions', { results: [compactTraceResult('one.example')], compact_topology: compactTopology() });
  const { dom, app, document } = setup(async () => response(JSON.stringify(value)), {
    url: 'https://interactions.example/#topology', scheduler,
    configureWindow(win) {
      Object.defineProperty(win, 'devicePixelRatio', { configurable: true, value: 2 });
      win.CanvasRenderingContext2D = function CanvasRenderingContext2D() {};
      win.HTMLCanvasElement.prototype.getContext = () => context;
      win.ResizeObserver = class { constructor(callback) { resizeCallback = callback; } observe() {} disconnect() { disconnects++; } };
    }
  });
  const runAll = () => { while (jobs.length) { const job = jobs.shift(); if (!cancelled.has(job.id)) job.callback(); } };
  const root = document.querySelector('#topology-result');
  root.getBoundingClientRect = () => ({ width: 375, height: 250, top: 0, left: 0, right: 375, bottom: 250 });
  await app.start('topology'); runAll();
  const canvas = root.querySelector('canvas');
  canvas.getBoundingClientRect = () => ({ width: 375, height: 240, top: 0, left: 0, right: 375, bottom: 240 });
  canvas.setPointerCapture = () => {};
  resizeCallback?.([{ target: root }]); runAll();
  assert.equal(canvas.width, 750); assert.equal(canvas.height, 480); assert.equal(canvas.dataset.dpr, '2');

  const calls = () => context.calls.length;
  let before = calls();
  canvas.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
  const move = new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 35, clientY: 20, cancelable: true }); canvas.dispatchEvent(move);
  canvas.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 35, clientY: 20 }));
  assert.equal(move.defaultPrevented, true); assert.ok(calls() > before); assert.equal(canvas.dataset.mode, '2d');

  before = calls();
  const wheel = new dom.window.WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100 }); canvas.dispatchEvent(wheel);
  assert.equal(wheel.defaultPrevented, true); assert.ok(calls() > before);
  for (const key of ['ArrowRight', '+', 'Home']) {
    before = calls(); const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); canvas.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, key); assert.ok(calls() > before, key);
  }
  const unhandled = new dom.window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }); canvas.dispatchEvent(unhandled);
  assert.equal(unhandled.defaultPrevented, false);

  document.querySelector('[name="topology-view-mode"][value="3d"]').checked = true;
  document.querySelector('[name="topology-view-mode"][value="3d"]').dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  before = calls();
  canvas.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 10 }));
  canvas.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 30, clientY: 30, cancelable: true }));
  assert.ok(calls() > before); assert.equal(canvas.dataset.mode, '3d');
  document.querySelector('#topology-view-reset').click();
  assert.match(document.querySelector('#topology-view-status').textContent, /초기화|3D/);

  before = calls();
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: root });
  document.dispatchEvent(new dom.window.Event('fullscreenchange')); runAll();
  assert.ok(calls() > before, 'fullscreen schedules a measured redraw');
  const staleResize = resizeCallback;
  document.querySelector('[data-view-link="diagnostics"]').click();
  runAll();
  const afterNavigation = calls();
  staleResize?.([{ target: root }]); dom.window.dispatchEvent(new dom.window.Event('resize')); runAll();
  assert.equal(calls(), afterNavigation);
  assert.equal(disconnects, 1, 'navigation disconnects the topology ResizeObserver');
  app.destroy();
  const afterDestroy = calls(); staleResize?.([{ target: root }]); dom.window.dispatchEvent(new dom.window.Event('resize')); runAll();
  assert.equal(calls(), afterDestroy);
  assert.equal(disconnects, 1, 'destroy does not duplicate completed observer cleanup');
});

test('report without compact topology uses the bounded legacy adapter', async () => {
  const queue = [];
  const legacy = report('legacy-topology', { results: [result({
    kind: 'traceroute', address: 'legacy.example',
    details: { attempts: [{ attempt: 1, status: 'healthy', topology: {
      reached: true,
      nodes: [{ id: 'local', hop: 0, address: 'local', status: 'healthy' }, { id: 'hop', hop: 1, address: '192.0.2.8', status: 'healthy' }],
      links: [{ from: 'local', to: 'hop', status: 'healthy' }]
    } }] }
  })] });
  const { document } = setup(async () => response(JSON.stringify(legacy)), {
    url: 'https://ui.example.test/#topology',
    scheduler: { schedule(callback) { queue.push(callback); return callback; }, cancel() {} }
  });
  submit(document, '#topology-form'); await flush();
  while (queue.length) queue.shift()();
  assert.equal(document.querySelectorAll('#topology-result .topology-node').length, 2);
  assert.equal(document.querySelectorAll('#topology-result svg').length, 0);
  assert.match(document.querySelector('#topology-result-summary').textContent, /레거시 변환/);
  assert.ok(document.querySelectorAll('*').length <= 1200);
});

test('active topology and Geo views render lazily, unmount each other, and filters rerender only the active view', async () => {
  const jobs = []; const cancelled = new Set(); let id = 0;
  const scheduler = { schedule(callback) { const handle = ++id; jobs.push({ handle, callback }); return handle; }, cancel(handle) { cancelled.add(handle); } };
  const runAll = () => { while (jobs.length) { const job = jobs.shift(); if (!cancelled.has(job.handle)) job.callback(); } };
  const nodes = [
    { id: 'local', kind: 'local', address: 'local', status: 'healthy', hop_min: 0, hop_max: 0, observations: 2 },
    { id: 'a', kind: 'ip', address: '192.0.2.10', status: 'healthy', hop_min: 1, hop_max: 1, observations: 1, public_ip: true, geolocation: { latitude: 37.5, longitude: 127 } },
    { id: 'b', kind: 'ip', address: '198.51.100.20', status: 'healthy', hop_min: 1, hop_max: 1, observations: 1, public_ip: true, geolocation: { latitude: 35.6, longitude: 139.7 } }
  ];
  const links = [{ from: 'local', to: 'a', status: 'healthy', observations: 1 }, { from: 'local', to: 'b', status: 'healthy', observations: 1 }];
  const routes = [
    { result_index: 0, attempt: 1, status: 'healthy', reached: true, complete: true, node_ids: ['local', 'a'] },
    { result_index: 1, attempt: 1, status: 'healthy', reached: true, complete: true, node_ids: ['local', 'b'] }
  ];
  const value = report('views', {
    summary: { total: 2, passed: 2, failed: 0 },
    results: [compactTraceResult('a.example'), compactTraceResult('b.example')],
    compact_topology: compactTopology({
      nodes, links, routes,
      stats: { nodes: { total: 3, displayed: 3, omitted: 0 }, links: { total: 2, displayed: 2, omitted: 0 }, routes: { total: 2, displayed: 2, complete: 2, partial: 0, omitted: 0 }, node_observations: { total: 4, displayed: 4, omitted: 0 }, link_observations: { total: 2, displayed: 2, omitted: 0 } },
      result_stats: [0, 1].map(result_index => ({ result_index, routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 }, node_observations: { total: 2, displayed: 2, omitted: 0 }, link_observations: { total: 1, displayed: 1, omitted: 0 } })),
      geo: { eligible: 2, available: 2, included: 2, omitted: 0, unavailable: 0 }
    })
  });
  const { dom, document } = setup(async () => response(JSON.stringify(value)), {
    url: 'https://ui.example.test/#topology', scheduler,
    configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  submit(document, '#topology-form'); await flush();
  assert.equal(document.querySelector('#topology-workspace').getAttribute('aria-busy'), 'true');
  assert.equal(document.querySelector('#geo-map-result').childElementCount, 0);
  runAll();
  assert.equal(document.querySelector('#topology-workspace').getAttribute('aria-busy'), 'false');
  assert.equal(document.querySelectorAll('#topology-result .topology-route').length, 2);

  document.querySelector('[data-view-link="geo-map"]').click(); await flush(); runAll();
  assert.equal(document.querySelector('#topology-result').childElementCount, 0);
  assert.equal(document.querySelectorAll('#geo-map-result canvas').length, 1);
  const firstCanvas = document.querySelector('#geo-map-result canvas');
  assert.equal(firstCanvas.dataset.markers, '2');

  assert.equal(document.querySelector('#topology-target-filter').childElementCount, 0);
  const target = document.querySelector('#geo-target-filter [data-target-index="1"]');
  target.checked = false;
  target.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.equal(document.querySelector('#topology-result').childElementCount, 0);
  runAll();
  assert.equal(document.querySelector('#geo-map-result canvas').dataset.markers, '1');

  const queuedBeforeLabel = jobs.length;
  document.querySelector('#ip-label-address').value = '192.0.2.10';
  document.querySelector('#ip-label-name').value = 'Seoul edge';
  document.querySelector('#ip-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(jobs.length, queuedBeforeLabel);
  assert.equal(document.querySelector('#topology-result').childElementCount, 0);
  document.querySelector('[data-view-link="topology"]').click(); await flush(); runAll();
  assert.equal(document.querySelector('#geo-map-result').childElementCount, 0);
  assert.match(document.querySelector('#topology-result [data-label-address="192.0.2.10"]').textContent, /^Seoul edge\b/);
});

test('graph label form reports native Storage quota failure without publishing its draft', async t => {
  for (const mode of ['create', 'update']) await t.test(mode, async () => {
    const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure'; const queue = [];
    const before = mode === 'create' ? [] : [{ ip: '192.0.2.1', label: 'Old alias', note: 'Old note' }];
    const original = JSON.stringify(before);
    const topologyReport = report('quota-labels', { results: [compactTraceResult('quota.example')], compact_topology: compactTopology() });
    const { dom, app, document } = setup(async () => response(JSON.stringify(topologyReport)), {
      url: 'https://labels.example/#topology', storageQuota: key.length + original.length + pressureKey.length + 4096,
      scheduler: { schedule(callback) { queue.push(callback); return callback; }, cancel() {} },
      configureWindow(win) {
        win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096));
        win.HTMLCanvasElement.prototype.getContext = () => null;
      }
    });
    try {
      await app.start('topology'); drain(queue);
      const node = document.querySelector('#topology-result [data-label-address="192.0.2.1"]'); node.click();
      const graph = document.querySelector('#topology-result').innerHTML;
      const ownedBefore = structuredClone(app.getOwnedReport('topology'));
      const name = document.querySelector('#topology-label-name'); const note = document.querySelector('#topology-label-note');
      const remove = document.querySelector('#topology-label-delete');
      const draft = { ip: '192.0.2.1', label: 'New larger graph alias', note: 'New larger graph note' };
      name.value = draft.label; note.value = draft.note;
      document.querySelector('#topology-label-form').requestSubmit(); drain(queue);
      assert.equal(dom.window.localStorage.getItem(key), original);
      assert.match(document.querySelector('#topology-label-message').textContent, /저장.*실패/);
      assert.equal(document.querySelector('#topology-label-message').classList.contains('failure'), true);
      assert.equal(name.value, draft.label); assert.equal(note.value, draft.note);
      assert.equal(remove.hidden, mode === 'create');
      assert.equal(node.isConnected, true); assert.equal(document.querySelector('#topology-result').innerHTML, graph);
      assert.deepEqual(app.getOwnedReport('topology'), ownedBefore);
      dom.window.localStorage.removeItem(pressureKey);
      document.querySelector('#topology-label-form').requestSubmit(); drain(queue);
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [draft]);
      assert.match(document.querySelector('#topology-label-message').textContent, /저장하고/);
      assert.equal(remove.hidden, false);
      assert.match(document.querySelector('#topology-result [data-label-address="192.0.2.1"]').textContent, /New larger graph alias/);
      assert.deepEqual(app.getOwnedReport('topology'), ownedBefore);
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('graph label delete retains its editor and rendered alias after native Storage quota failure', async () => {
  const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure'; const queue = [];
  const before = [...labelRows(12).map(({ ip }) => ({ ip, label: 'x' })), { ip: '192.0.2.1', label: 'Old alias' }];
  const original = JSON.stringify(before); const expected = before.slice(0, -1).map(row => ({ ...row, note: '' }));
  assert.ok(JSON.stringify(expected).length > original.length);
  const topologyReport = report('quota-delete', { results: [compactTraceResult('quota.example')], compact_topology: compactTopology() });
  const { dom, app, document } = setup(async () => response(JSON.stringify(topologyReport)), {
    url: 'https://labels.example/#topology', storageQuota: key.length + original.length + pressureKey.length + 4096,
    scheduler: { schedule(callback) { queue.push(callback); return callback; }, cancel() {} },
    configureWindow(win) {
      win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096));
      win.HTMLCanvasElement.prototype.getContext = () => null;
    }
  });
  let reloaded;
  try {
    await app.start('topology'); drain(queue);
    const node = document.querySelector('#topology-result [data-label-address="192.0.2.1"]'); node.click();
    const graph = document.querySelector('#topology-result').innerHTML;
    const name = document.querySelector('#topology-label-name'); const note = document.querySelector('#topology-label-note');
    const remove = document.querySelector('#topology-label-delete'); note.value = 'unsaved note';
    remove.click(); drain(queue);
    assert.equal(dom.window.localStorage.getItem(key), original);
    assert.match(document.querySelector('#topology-label-message').textContent, /저장.*실패/);
    assert.equal(name.value, 'Old alias'); assert.equal(note.value, 'unsaved note'); assert.equal(remove.hidden, false);
    assert.equal(node.isConnected, true); assert.equal(document.querySelector('#topology-result').innerHTML, graph);
    // Reselecting reads authoritative memory, which must still retain the alias.
    node.click(); assert.equal(name.value, 'Old alias'); assert.equal(remove.hidden, false);
    dom.window.localStorage.removeItem(pressureKey);
    remove.click(); drain(queue);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), expected);
    assert.match(document.querySelector('#topology-label-message').textContent, /삭제했습니다/);
    assert.equal(name.value, ''); assert.equal(note.value, ''); assert.equal(remove.hidden, true);
    assert.doesNotMatch(document.querySelector('#topology-result [data-label-address="192.0.2.1"]').textContent, /Old alias/);
    app.destroy();
    reloaded = createApp({ document, window: dom.window, fetchImpl: async () => response(JSON.stringify(topologyReport)),
      scheduler: { schedule(callback) { queue.push(callback); return callback; }, cancel() {} } });
    await reloaded.start('topology'); drain(queue);
    document.querySelector('#topology-result [data-label-address="192.0.2.1"]').click();
    assert.equal(name.value, ''); assert.equal(remove.hidden, true);
  } finally { app.destroy(); reloaded?.destroy(); dom.window.close(); }
});

test('expanded and mapped label aliases rerender active topology with notes and rich semantics intact', async () => {
  const jobs = []; const cancelled = new Set(); let id = 0;
  const scheduler = { schedule(callback) { const handle = ++id; jobs.push({ handle, callback }); return handle; }, cancel(handle) { cancelled.add(handle); } };
  const runAll = () => { while (jobs.length) { const job = jobs.shift(); if (!cancelled.has(job.handle)) job.callback(); } };
  const topologyReport = report('label-aliases', {
    results: [compactTraceResult('v6.example')],
    compact_topology: compactTopology({
      nodes: [
        { id: 'n1', kind: 'local', address: 'local', status: 'healthy', hop_min: 0, hop_max: 0, observations: 1 },
        { id: 'n2', kind: 'ip', address: '2001:db8::1', status: 'degraded', hop_min: 1, hop_max: 2, observations: 7, latency_ms_avg: 12.5, public_ip: true,
          geolocation: { city: 'Seoul', country: 'KR', country_code: 'KR', latitude: 37.5, longitude: 127 }, asn: { number: 64500, organization: 'Example Transit' } },
        { id: 'n3', kind: 'ip', address: '192.0.2.1', status: 'healthy', hop_min: 3, hop_max: 3, observations: 1 }
      ],
      links: [{ from: 'n1', to: 'n2', status: 'degraded', observations: 1 }, { from: 'n2', to: 'n3', status: 'healthy', observations: 1 }],
      routes: [{ result_index: 0, attempt: 1, status: 'healthy', reached: true, complete: true, node_ids: ['n1', 'n2', 'n3'] }],
      stats: {
        nodes: { total: 3, displayed: 3, omitted: 0 }, links: { total: 2, displayed: 2, omitted: 0 },
        routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 },
        node_observations: { total: 3, displayed: 3, omitted: 0 }, link_observations: { total: 2, displayed: 2, omitted: 0 }
      },
      result_stats: [{ result_index: 0, routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 }, node_observations: { total: 3, displayed: 3, omitted: 0 }, link_observations: { total: 2, displayed: 2, omitted: 0 } }]
    })
  });
  const { dom, app, document } = setup(async () => response(JSON.stringify(topologyReport)), {
    url: 'https://labels.example/#topology', scheduler,
    configureWindow(win) {
      win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify([
        { ip: '2001:0DB8:0:0:0:0:0:1', label: 'old expanded', note: '' },
        { ip: '2001:db8::1', label: 'old compact wins', note: '' },
        { ip: '::ffff:192.0.2.1', label: 'old mapped', note: '' },
        { ip: '192.0.2.1', label: 'old IPv4 wins', note: '' }
      ]));
    }
  });
  assert.deepEqual(JSON.parse(dom.window.localStorage.getItem('checknetwork.ip-labels.v1')).map(row => row.ip), ['192.0.2.1', '2001:db8::1']);
  await app.start('topology'); runAll();
  assert.equal(app.getState().topology.phase, 'ready', document.querySelector('#request-alert').textContent);
  document.querySelector('#topology-label-address').value = '2001:0DB8:0:0:0:0:0:1';
  document.querySelector('#topology-label-name').value = 'Core v6';
  document.querySelector('#topology-label-note').value = 'Primary path';
  document.querySelector('#topology-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  runAll();

  const node = document.querySelector('#topology-result [data-node-id="n2"]');
  for (const surface of [node.textContent, node.title, node.getAttribute('aria-label'), node.dataset.detail]) {
    for (const value of ['Core v6', '2001:db8::1', 'Primary path', 'degraded', 'HOP 1–2', '7 observations', '12.5 ms', 'Seoul', 'KR', 'AS64500', 'Example Transit']) assert.match(surface, new RegExp(value));
  }

  document.querySelector('#ip-label-address').value = '::ffff:192.0.2.1';
  document.querySelector('#ip-label-name').value = 'Mapped alias';
  document.querySelector('#ip-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  runAll();
  assert.match(document.querySelector('#topology-result [data-label-address="192.0.2.1"]').textContent, /Mapped alias/);
});

test('render commit failure after network success exposes render-error and keeps explained raw download', async () => {
  const jobs = []; let id = 0; let downloaded = 0;
  const scheduler = { schedule(callback) { jobs.push({ id: ++id, callback }); return id; }, cancel() {} };
  const topologyReport = report('render-fault', {
    results: [compactTraceResult('fault.example')], compact_topology: compactTopology()
  });
  const { dom, app, document } = setup(async () => response(JSON.stringify(topologyReport)), { url: 'https://fault.example/#topology', scheduler });
  dom.window.URL.createObjectURL = () => 'blob:raw'; dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = () => { downloaded++; };
  await app.start('topology');
  const blocker = document.createElement('section');
  blocker.append(...Array.from({ length: 1200 }, () => document.createElement('i')));
  document.body.append(blocker);
  while (jobs.length) jobs.shift().callback();

  assert.equal(app.getState().topology.phase, 'ready', 'network result remains downloadable');
  assert.equal(document.querySelector('#topology-workspace').dataset.state, 'render-error');
  assert.equal(document.querySelector('#topology-workspace').getAttribute('aria-busy'), 'false');
  assert.match(document.querySelector('#topology-state-message').textContent, /표시.*오류|오류.*표시/);
  assert.match(document.querySelector('#topology-state-message').textContent, /원시.*JSON|JSON.*원시/);
  assert.doesNotMatch(document.querySelector('#topology-state-message').textContent, /화면 표시가 완료/);
  assert.equal(document.querySelector('#download-topology').disabled, false);
  document.querySelector('#download-topology').click();
  assert.equal(downloaded, 1);
});

test('nonrenderable topology exposes render-limited and explains the retained raw download', async () => {
  const topologyReport = report('render-limited', {
    results: [compactTraceResult('limited.example')], compact_topology: compactTopology()
  });
  const { app, document } = setup(async () => response(JSON.stringify(topologyReport)), { url: 'https://limited.example/#topology' });
  const blocker = document.createElement('section');
  blocker.append(...Array.from({ length: 1200 }, () => document.createElement('i')));
  document.body.append(blocker);
  await app.start('topology');

  assert.equal(document.querySelector('#topology-workspace').dataset.state, 'render-limited');
  assert.equal(document.querySelector('#topology-workspace').getAttribute('aria-busy'), 'false');
  assert.match(document.querySelector('#topology-state-message').textContent, /한도|제한/);
  assert.match(document.querySelector('#topology-state-message').textContent, /원시.*JSON|JSON.*원시/);
  assert.doesNotMatch(document.querySelector('#topology-state-message').textContent, /화면 표시가 완료/);
  assert.equal(document.querySelector('#download-topology').disabled, false);
});

test('unresponsive toggle preserves responsive tails and reports distinct presentation spans', async () => {
  const jobs = []; const cancelled = new Set(); let id = 0;
  const scheduler = {
    schedule(callback) { const handle = ++id; jobs.push({ handle, callback }); return handle; },
    cancel(handle) { cancelled.add(handle); }
  };
  const runAll = () => { while (jobs.length) { const job = jobs.shift(); if (!cancelled.has(job.handle)) job.callback(); } };
  const nodes = [
    { id: 'local', kind: 'local', address: 'local', status: 'healthy', hop_min: 0, hop_max: 0, observations: 1 },
    { id: 'known', kind: 'ip', address: '192.0.2.1', status: 'healthy', hop_min: 1, hop_max: 1, observations: 1 },
    { id: 'unknown', kind: 'unknown', status: 'unknown', hop_min: 2, hop_max: 2, observations: 1 },
    { id: 'tail', kind: 'ip', address: '192.0.2.3', status: 'healthy', hop_min: 3, hop_max: 3, observations: 1 }
  ];
  const links = nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id, status: node.status, observations: 1 }));
  const routes = [{ result_index: 0, attempt: 1, status: 'unreachable', reached: false, complete: true, node_ids: nodes.map(node => node.id) }];
  const stats = {
    nodes: { total: 4, displayed: 4, omitted: 0 }, links: { total: 3, displayed: 3, omitted: 0 },
    routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 },
    node_observations: { total: 4, displayed: 4, omitted: 0 }, link_observations: { total: 3, displayed: 3, omitted: 0 }
  };
  const topologyReport = report('unknown-filter', {
    status: 'unreachable', summary: { total: 1, passed: 0, failed: 1 },
    results: [compactTraceResult('unknown.example', {
      status: 'unreachable', errorCode: 'destination_unreached',
      attemptsReached: 0, attemptsUnreached: 1
    })],
    compact_topology: compactTopology({
      nodes, links, routes, stats,
      result_stats: [{ result_index: 0, routes: stats.routes, node_observations: stats.node_observations, link_observations: stats.link_observations }],
      geo: { eligible: 0, available: 0, included: 0, omitted: 0, unavailable: 0 }
    })
  });
  const { dom, app, document } = setup(async () => response(JSON.stringify(topologyReport)), { url: 'https://filter.example/#topology', scheduler });
  await app.start('topology');
  assert.match(document.querySelector('#topology-result-summary').textContent, /계획 중|pending/i);
  runAll();

  const toggle = document.querySelector('[data-toggle-unresponsive]');
  toggle.checked = false;
  toggle.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  assert.match(document.querySelector('#topology-result-summary').textContent, /계획 중|pending/i);
  runAll();

  assert.deepEqual([...document.querySelectorAll('#topology-result .topology-node')].map(node => node.dataset.nodeId), ['known', 'local', 'tail']);
  assert.deepEqual([...document.querySelectorAll('#topology-result .topology-link')].map(link => `${link.dataset.from}>${link.dataset.to}`), ['local>known']);
  assert.equal(document.querySelector('#topology-result .topology-route').dataset.complete, 'true');
  assert.match(document.querySelector('.topology-connector').textContent, /무응답 1홉 생략/);
  const summary = document.querySelector('#topology-result-summary').textContent;
  assert.match(summary, /노드 4\/4[^·]*생략 0/);
  assert.match(summary, /링크 3\/3[^·]*생략 0/);
});

test('max 500/499/20 summary reports the actual bounded plan and dynamic omissions', async () => {
  const jobs = []; const cancelled = new Set(); let handle = 0;
  const scheduler = { schedule(callback) { jobs.push({ handle: ++handle, callback }); return handle; }, cancel(id) { cancelled.add(id); } };
  const runAll = () => { while (jobs.length) { const job = jobs.shift(); if (!cancelled.has(job.handle)) job.callback(); } };
  const nodes = Array.from({ length: 500 }, (_, index) => ({
    id: `n${index}`, kind: index === 0 ? 'local' : 'ip', address: index === 0 ? 'local' : `198.18.${Math.floor(index / 256)}.${index % 256}`,
    status: 'healthy', hop_min: index % 30, hop_max: index % 30,
    observations: index > 0 && index % 25 === 0 && index < 500 ? 2 : 1
  }));
  const links = nodes.slice(1).map((node, index) => ({ from: nodes[index].id, to: node.id, status: 'healthy', observations: 1 }));
  const routes = Array.from({ length: 20 }, (_, result_index) => {
    const start = result_index * 25; const end = result_index === 19 ? 500 : start + 26;
    return { result_index, attempt: 1, status: 'healthy', reached: true, complete: true, node_ids: nodes.slice(start, end).map(node => node.id) };
  });
  const nodeObservations = routes.reduce((sum, route) => sum + route.node_ids.length, 0);
  const stats = {
    nodes: { total: 500, displayed: 500, omitted: 0 }, links: { total: 499, displayed: 499, omitted: 0 },
    routes: { total: 20, displayed: 20, complete: 20, partial: 0, omitted: 0 },
    node_observations: { total: nodeObservations, displayed: nodeObservations, omitted: 0 },
    link_observations: { total: 499, displayed: 499, omitted: 0 }
  };
  const results = routes.map((_route, index) => compactTraceResult(`target-${index}.example`));
  const value = report('max-plan', {
    summary: { total: 20, passed: 20, failed: 0 }, results,
    compact_topology: compactTopology({
      nodes, links, routes, stats,
      result_stats: routes.map(route => ({
        result_index: route.result_index,
        routes: { total: 1, displayed: 1, complete: 1, partial: 0, omitted: 0 },
        node_observations: { total: route.node_ids.length, displayed: route.node_ids.length, omitted: 0 },
        link_observations: { total: route.node_ids.length - 1, displayed: route.node_ids.length - 1, omitted: 0 }
      })),
      geo: { eligible: 0, available: 0, included: 0, omitted: 0, unavailable: 0 }
    })
  });
  const { app, document } = setup(async () => response(JSON.stringify(value)), { url: 'https://max.example/#topology', scheduler });
  await app.start('topology'); runAll();

  const displayed = {
    nodes: document.querySelectorAll('#topology-result .topology-node').length,
    links: document.querySelectorAll('#topology-result .topology-link').length,
    routes: document.querySelectorAll('#topology-result .topology-route').length
  };
  const summary = document.querySelector('#topology-result-summary').textContent;
  for (const [key, label, total] of [['nodes', '노드', 500], ['links', '링크', 499], ['routes', '경로', 20]]) {
    assert.match(summary, new RegExp(`${label} ${displayed[key]}/${total} \\(생략 ${total - displayed[key]}\\)`));
  }
  assert.ok(document.querySelectorAll('*').length <= 1200);
});

test('initial deep-link hash focuses the visible view h2', () => {
  const { document } = setup(undefined, { url: 'https://ui.example.test/#ip-labels' });
  assert.equal(document.querySelector('#ip-labels-view').hidden, false);
  assert.equal(document.activeElement, document.querySelector('#ip-labels-view h2'));
  assert.equal(document.activeElement.closest('[hidden]'), null);
});

test('starting a same-lane retry clears its stale assertive alert without clearing another lane owner', async () => {
  let calls = 0;
  const second = deferred();
  const { document } = setup(async () => {
    calls++;
    if (calls === 1) return response(JSON.stringify({ error: { code: 'server_busy', message: 'report capacity is temporarily unavailable' } }), 503);
    return second.promise;
  });
  submit(document); await flush();
  const alert = document.querySelector('#request-alert');
  assert.equal(alert.hidden, false);
  assert.equal(alert.dataset.purpose, 'diagnostics');
  submit(document); await flush();
  assert.equal(alert.hidden, true);
  assert.equal(alert.textContent, '');
  second.resolve(response(JSON.stringify(report('retry')))); await flush();
});

test('human export omits targets, producer prose, and report ID and uses a generic filename', async () => {
  let exported = ''; let filename = '';
  const sensitive = 'Private.Internal.Example';
  const humanAnalysis = fullAnalysis(`Visit PRIVATE.INTERNAL.EXAMPLE then internal.example`);
  humanAnalysis.actions[0].step = 'Resolve private.internal.example and INTERNAL.EXAMPLE';
  const { dom, document } = setup(async () => response(JSON.stringify(report(sensitive, {
    results: [result({ address: sensitive }), result({ address: 'internal.example' })],
    summary: { total: 2, passed: 2, failed: 0 }, analysis: humanAnalysis
  }))));
  dom.window.Blob = class { constructor(parts) { exported = parts.join(''); } };
  dom.window.URL.createObjectURL = () => 'blob:human'; dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = function () { filename = this.download; };
  submit(document); await flush(); document.querySelector('#download-human').click();
  assert.equal(filename, 'checknetwork-human-report.md');
  assert.doesNotMatch(exported, /private\.internal\.example|internal\.example/i);
  assert.doesNotMatch(exported, /Visit|Resolve/);
  assert.match(exported, /### 후보 원인 \[DNS 해석 실패\]/);
});

test('oversized responses use the selected language in both diagnostic error surfaces', async () => {
  for (const lang of ['en', 'ko']) {
    const { app, dom, document } = setup(async () => response('', 200, { 'Content-Length': String(8 * 1024 * 1024 + 1) }),
      { url: `https://ui.example.test/?lang=${lang}` });
    try {
      await app.start('diagnostics');
      assert.equal(app.getState().diagnostics.error.code, 'response_too_large');
      for (const selector of ['#request-alert', '#error']) {
        const message = document.querySelector(selector).textContent;
        assert.match(message, lang === 'en' ? /response.*(limit|too large)/i : /서버 응답.*크기/);
        if (lang === 'en') assert.doesNotMatch(message, /[가-힣]/);
      }
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('English diagnostics and Korean topology retain the correct language for shared announcements', async () => {
  const { app, dom, document } = setup(async () => { throw new TypeError('do not expose'); },
    { url: 'https://ui.example.test/?lang=en#topology' });
  const get = selector => document.querySelector(selector);
  try {
    assert.equal(get('#topology-view').hidden, false);
    const task = app.start('topology');
    assert.match(get('#request-live').textContent, /Route analysis started/);
    assert.equal(get('#request-live').closest('[lang]').lang, 'en');
    await task;
    for (const selector of ['#topology-error', '#request-alert']) {
      assert.match(get(selector).textContent, /Next step:/);
      assert.doesNotMatch(get(selector).textContent, /do not expose|[가-힣]/);
      assert.equal(get(selector).closest('[lang]').lang, 'en', selector);
    }
    get('#geo-map-view').requestFullscreen = undefined;
    get('#geo-map-fullscreen').click(); await flush();
    assert.match(get('#fullscreen-status').textContent, /지원하지/);
    assert.equal(get('#fullscreen-status').closest('[lang]').lang, 'ko');
    get('[data-view-link="diagnostics"]').click();
    get('#add-target').click();
    assert.match(get('#request-live').textContent, /checks/);
    assert.equal(get('#request-live').closest('[lang]').lang, 'en');
  } finally { app.destroy(); dom.window.close(); }
});

test('Content-Length rejects an oversized response before body allocation', async () => {
  let readerRequested = false;
  const oversized = {
    ok: true, status: 200,
    headers: { get: name => name.toLowerCase() === 'content-length' ? String(8 * 1024 * 1024 + 1) : null },
    body: { getReader() { readerRequested = true; throw new Error('must not read'); } }
  };
  const { document, app } = setup(async () => oversized);
  submit(document); await flush();
  assert.equal(readerRequested, false);
  assert.equal(app.getState().diagnostics.error.code, 'response_too_large');
});

test('streamed 8 MiB cap counts multibyte bytes and preserves size error when cancel fails', async () => {
  const encoder = new TextEncoder();
  const chunks = [encoder.encode('€'.repeat(2_796_202)), encoder.encode('€')];
  let reads = 0; let cancelled = 0;
  const streamed = {
    ok: true, status: 200, headers: { get: () => null },
    body: { getReader: () => ({
      async read() { return reads < chunks.length ? { value: chunks[reads++], done: false } : { done: true }; },
      async cancel() { cancelled++; throw new Error('cancel failed'); }
    }) }
  };
  const { document, app } = setup(async () => streamed);
  submit(document); await flush(); await flush();
  assert.equal(cancelled, 1);
  assert.equal(app.getState().diagnostics.error.code, 'response_too_large');
});

test('reflected bearer in structured error never enters state, DOM, or exports', async () => {
  const token = 'REFLECTED-super-secret';
  const { dom, document, app } = setup(async () => response(JSON.stringify({ error: { code: 'unauthorized', message: `bad Bearer ${token}` } }), 401));
  document.querySelector('#public-auth-enabled').checked = true;
  document.querySelector('#bearer-token').value = token;
  document.querySelector('#apply-bearer').click();
  submit(document); await flush();
  assert.doesNotMatch(JSON.stringify(app.getState()), new RegExp(token, 'i'));
  assert.doesNotMatch(document.body.textContent, new RegExp(token, 'i'));
  assert.equal(document.querySelector('#download').disabled, true);
  assert.equal(document.querySelector('#download-human').disabled, true);
  assert.equal(dom.window.localStorage.getItem('checknetwork.ip-labels.v1'), '[]');
  assert.equal(dom.window.localStorage.length, 1);
});

test('reflected bearer in a successful report is redacted from state, DOM, and JSON export', async () => {
  const token = 'SUCCESS-reflected-secret'; let exported = '';
  const reflected = report(token, { results: [result({ message: `server echoed ${token}`, details: { reflected: token } })] });
  const { dom, document, app } = setup(async () => response(JSON.stringify(reflected)));
  dom.window.Blob = class { constructor(parts) { exported = parts.join(''); } };
  dom.window.URL.createObjectURL = () => 'blob:report'; dom.window.URL.revokeObjectURL = () => {};
  dom.window.HTMLAnchorElement.prototype.click = () => {};
  document.querySelector('#public-auth-enabled').checked = true;
  document.querySelector('#bearer-token').value = token;
  document.querySelector('#apply-bearer').click();
  submit(document); await flush();
  document.querySelector('#download').click();
  const pattern = new RegExp(token, 'i');
  assert.doesNotMatch(JSON.stringify(app.getState()), pattern);
  assert.doesNotMatch(document.body.textContent, pattern);
  assert.doesNotMatch(exported, pattern);
});

test('credential reflection in a report property name is rejected without disclosure', async () => {
  const token = 'KEY-reflected-secret';
  const reflected = report('safe', { results: [result({ details: { [token]: 'safe' } })] });
  const { document, app } = setup(async () => response(JSON.stringify(reflected)));
  document.querySelector('#public-auth-enabled').checked = true;
  document.querySelector('#bearer-token').value = token;
  document.querySelector('#apply-bearer').click();
  submit(document); await flush();
  assert.equal(app.getState().diagnostics.phase, 'error');
  assert.doesNotMatch(JSON.stringify(app.getState()), new RegExp(token, 'i'));
  assert.doesNotMatch(document.body.textContent, new RegExp(token, 'i'));
});

test('shared fullscreen controller reports failures, tracks exit, and restores invoker focus', async () => {
  // Enter fullscreen from an actually published, visible topology report.
  const observed = report('fullscreen', { results: [compactTraceResult('example.test')], compact_topology: compactTopology() });
  const { dom, app, document } = setup(async () => response(JSON.stringify(observed)), {
    url: 'https://ui.example.test/#topology',
    configureWindow(win) { win.HTMLCanvasElement.prototype.getContext = () => null; }
  });
  await app.start('topology'); await flush();
  assert.equal(document.querySelector('#topology-view').hidden, false);
  const topologyButton = document.querySelector('#topology-fullscreen');
  const topologyTarget = document.querySelector('#topology-report-section');
  assert.equal(topologyTarget.hidden, false);
  assert.equal(topologyButton.getAttribute('aria-pressed'), 'false');
  topologyTarget.requestFullscreen = async () => { throw new Error('denied'); };
  topologyButton.click(); await flush();
  assert.match(document.querySelector('#fullscreen-status').textContent, /전체 화면.*못|실패/);
  assert.equal(topologyButton.getAttribute('aria-pressed'), 'false');

  topologyTarget.requestFullscreen = async () => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: topologyTarget });
    document.dispatchEvent(new dom.window.Event('fullscreenchange'));
  };
  topologyButton.focus(); topologyButton.click(); await flush();
  assert.equal(topologyButton.getAttribute('aria-pressed'), 'true');
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
  document.dispatchEvent(new dom.window.Event('fullscreenchange'));
  assert.equal(topologyButton.getAttribute('aria-pressed'), 'false');
  assert.equal(document.activeElement, topologyButton);

  const space = new dom.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
  topologyButton.dispatchEvent(space);
  assert.equal(space.defaultPrevented, false, 'native button Space behavior must remain browser-owned');
});

test('fullscreen controller announces unsupported API without throwing', async () => {
  const { document } = setup();
  document.querySelector('#geo-map-view').requestFullscreen = undefined;
  document.querySelector('#geo-map-fullscreen').click(); await flush();
  assert.match(document.querySelector('#fullscreen-status').textContent, /지원하지/);
});

test('deferred fullscreen rejection from destroyed app cannot alter recreated app status or focus', async () => {
  const dom = new JSDOM(markup, { url: 'https://fullscreen.example/#topology' });
  const document = dom.window.document;
  let rejectFullscreen;
  const oldApp = createApp({ document, window: dom.window, fetchImpl: async () => response(JSON.stringify(report('old'))) });
  document.querySelector('#topology-report-section').requestFullscreen = () => new Promise((_, reject) => { rejectFullscreen = reject; });
  document.querySelector('#topology-fullscreen').click();
  await flush();
  oldApp.destroy();

  const newApp = createApp({ document, window: dom.window, fetchImpl: async () => response(JSON.stringify(report('new'))) });
  document.querySelector('#topology-report-section').requestFullscreen = undefined;
  const newButton = document.querySelector('#topology-fullscreen');
  newButton.click(); await flush();
  newButton.focus();
  const statusBefore = document.querySelector('#fullscreen-status').textContent;
  const focusBefore = document.activeElement;

  rejectFullscreen(new Error('late denial'));
  await flush(); await flush();
  assert.equal(document.querySelector('#fullscreen-status').textContent, statusBefore);
  assert.equal(document.activeElement, focusBefore);
  assert.match(statusBefore, /지원하지/);
  newApp.destroy();
});

test('topology app delegation preserves native activation keys', () => {
  const { dom, document } = setup();
  const root = document.querySelector('#topology-result');
  const button = document.createElement('button'); button.type = 'button'; button.className = 'topology-node'; button.dataset.labelAddress = '203.0.113.10';
  root.append(button);
  for (const key of ['Enter', ' ']) {
    const event = new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    button.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false, key);
  }
});

test('healthy result status counts remain independent from warning findings on screen and export', async () => {
  const { presentReport } = await import('./app.js');
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  const reports = [contract.scenarios.find(s => s.name === 'finding.tls_certificate_expiring').report];
  for (const name of ['trace-observation-healthy-varied-paths-compact.json', 'trace-observation-healthy-varied-paths-full.json']) {
    reports.push(JSON.parse(await readFile(new URL(`../testdata/${name}`, import.meta.url), 'utf8')));
  }
  for (const value of reports) {
    const { document, dom, app } = setup(async () => response(JSON.stringify(value)));
    await app.start('diagnostics');
    const normalized = app.getOwnedReport('diagnostics');
    assert.equal(app.getState().diagnostics.phase, 'ready');
    assert.equal(normalized.analysis.verdict, 'attention');
    assert.ok(document.querySelector(`[data-presentation-key="finding.${normalized.analysis.findings[0].code}"]`));
    const markdown = presentReport(document, normalized);
    const metrics = new Map([...document.querySelectorAll('#summary dl > div')].map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent]));
    assert.equal(metrics.get(lexLabel('metric.passed', 'ko')), '1');
    assert.equal(metrics.get(lexLabel('metric.failed', 'ko')), '0');
    assert.match(markdown, /Result status: no issue reported: 1/);
    assert.match(markdown, /Result status: issue reported: 0/);
    for (const text of [document.querySelector('#analysis-report').textContent, markdown]) {
      assert.match(text, text === markdown ? /Result-status counts are independent of analysis findings; zero result-status issues does not mean zero warning findings/ : /검사 결과 건수와 분석 경고는 별개.*실패가 없어도 경고/);
      assert.doesNotMatch(text, /without reported attention|Checks requiring attention/);
    }
    assert.match(markdown, new RegExp(`finding\\.${normalized.analysis.findings[0].code}`));
    app.destroy(); dom.window.close();
  }
});

test('a failed check alone never establishes a network outage on screen or in the human report', async () => {
  const { presentReport } = await import('./app.js');
  const contract = JSON.parse(await readFile(new URL('../testdata/presentation-contract.json', import.meta.url), 'utf8'));
  for (const lang of ['ko', 'en']) {
    const { document, dom, app } = setup(undefined, { url: `https://ui.example.test/?lang=${lang}` });
    try {
      for (const code of ['http_unexpected_status', 'invalid_target', 'checker_capacity_unavailable', 'endpoint_connect_failed']) {
        const value = contract.scenarios.find(s => s.name === `finding.${code}`).report;
        assert.equal(value.status, 'unreachable');
        const markdown = presentReport(document, value);
        const headline = document.querySelector('#summary .status-line').textContent;
        const cards = document.querySelector('#results').textContent;
        assert.match(headline, lang === 'ko' ? /검사 범위 내.*실패/ : /no .*check passed/i);
        assert.doesNotMatch(headline + cards, /도달 불가|도달성|could not be reached|reachability/i);
        assert.match(document.querySelector('#summary .status').textContent, lang === 'ko' ? /단절.*판단할 수 없/ : /does not establish a network outage/i);
        assert.match(markdown, /unreachable.*does not establish a network outage/i);
        assert.equal(value.results[0].status, 'unreachable');
      }
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('result status counts do not confuse observed HTTP failure with incomplete measurement', async () => {
  const { presentReport } = await import('./app.js');
  const { document, dom, app } = setup();
  const value = report('http-attention', { status: 'unreachable', summary: { total: 1, passed: 0, failed: 1 },
    results: [result({ kind: 'http', address: 'https://example.test', status: 'unreachable', error_code: 'unexpected_status', details: { expected_status: 200, status_code: 503 } })] });
  const markdown = presentReport(document, value);
  const metrics = new Map([...document.querySelectorAll('#summary dl > div')].map(item => [item.querySelector('dt').textContent, item.querySelector('dd').textContent]));
  assert.equal(metrics.get(lexLabel('metric.passed', 'ko')), '0');
  assert.equal(metrics.get(lexLabel('metric.failed', 'ko')), '1');
  assert.match(markdown, /Result status: no issue reported: 0/);
  assert.match(markdown, /Result status: issue reported: 1/);
  assert.doesNotMatch(document.querySelector('#summary').textContent + markdown, /[Cc]ompleted observations|incomplete observations/);
  assert.equal(value.results[0].details.status_code, 503);
  app.destroy(); dom.window.close();
});

test('measurement interpretation survives safe screen and human export for analysis and legacy reports', async () => {
  const { presentReport } = await import('./app.js');
  for (const analysis of [undefined, fullAnalysis()]) {
    const { document, dom, app } = setup(undefined, { url: 'https://ui.example.test/?lang=en#diagnostics' });
    const value = report('private-vantage-report', { ...(analysis ? { analysis } : {}) });
    const markdown = presentReport(document, value);
    const safeHeader = document.querySelector('#summary').textContent + document.querySelector('[data-analysis-section="verdict"]').textContent;
    for (const text of [safeHeader, markdown]) {
      assert.match(text, /API server execution environment/);
      assert.match(text, /not this browser or phone/);
      assert.match(text, /observed.*measured facts/i);
      assert.match(text, /inferred.*interpretation/i);
      assert.match(text, /unavailable.*no observation established/i);
      assert.match(text, /Confidence describes evidence directness, not the likelihood of a cause/);
    }
    assert.doesNotMatch(markdown, /private-vantage-report|example\.test/);
    app.destroy(); dom.window.close();
  }
});

test('topology and Geo keep the server observation point inside their fullscreen regions', () => {
  const { document, dom, app } = setup();
  for (const selector of ['#topology-report-section #topology-color-legend', '#geo-map-view .section-description']) {
    assert.match(document.querySelector(selector).textContent, /관측 위치.*API 서버.*현재 브라우저.*기기.*아님/);
  }
  app.destroy(); dom.window.close();
});

test('compact vantage and coverage header precedes analysis and folded raw workspaces', async () => {
  const { document } = setup(async () => response(JSON.stringify(report('hierarchy', { analysis: fullAnalysis() }))));
  submit(document); await flush();
  const summary = document.querySelector('#summary');
  const analysisRoot = document.querySelector('#analysis-report');
  const rawCards = document.querySelector('.secondary-results');
  assert.match(summary.textContent, new RegExp(lexLabel('metric.observation_point', 'ko')));
  assert.match(summary.textContent, new RegExp(lexLabel('metric.coverage', 'ko')));
  // The canonical observation-scope sentence survives in the folded guide.
  assert.match(analysisRoot.textContent, /API 서버 실행 환경.*현재 브라우저나 휴대전화가 아닙니다/);
  assert.ok(summary.compareDocumentPosition(analysisRoot) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.ok(analysisRoot.compareDocumentPosition(rawCards) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(rawCards.open, false);
  assert.equal(analysisRoot.querySelector('[data-analysis-section="raw"] details').open, false);
});

test('IP-label table exposes an accessible caption and scoped headers', () => {
  const { document } = setup();
  const table = document.querySelector('.mapping-table');
  assert.ok(table.querySelector('caption') || table.getAttribute('aria-label') || table.getAttribute('aria-labelledby'));
  assert.deepEqual([...table.querySelectorAll('thead th')].map(th => th.getAttribute('scope')), ['col', 'col', 'col', 'col']);
});

test('Geo fullscreen includes persistent detail and paginated location controls', async () => {
 const {document,app,dom}=setup(undefined,{url:'https://ui.example.test/#geo-map'});
 const button=document.querySelector('#geo-map-fullscreen'),target=document.getElementById(button.getAttribute('aria-controls'));
 assert.ok(target.contains(document.querySelector('#geo-node-detail')),'fullscreen cannot hide the selected facts');
 assert.ok(target.contains(document.querySelector('#geo-page-next')));
 let entered=false;target.requestFullscreen=async()=>{entered=true;};button.click();await flush();assert.equal(entered,true);app.destroy();dom.window.close();
});

test('Geo app mounts existing facts in static readable detail and accessible selection controls', async () => {
 const queue=[];
 const value=report('geo-details',{results:[compactTraceResult('geo.example')],compact_topology:compactTopology()});
 const {document,app,dom}=setup(async()=>response(JSON.stringify(value)),{url:'https://ui.example.test/#topology',scheduler:{schedule(fn){queue.push(fn);return fn;},cancel(){}},configureWindow(win){win.HTMLCanvasElement.prototype.getContext=()=>null;}});
 await flush();await app.start('topology');drain(queue);
 document.querySelector('[data-view-link="geo-map"]').click();await flush();drain(queue);
 const detail=document.querySelector('#geo-node-detail');assert.ok(detail,'persistent detail exists in actual app');
 assert.match(detail.textContent,/192\.0\.2\.1/);assert.match(detail.textContent,/Seoul/);assert.match(detail.textContent,/시도 1/);
 assert.equal(document.querySelector('.topology-geo-list button').getAttribute('aria-pressed'),'true');
 for(const id of ['geo-node-previous','geo-node-next','geo-page-previous','geo-page-next'])assert.ok(document.getElementById(id));
 assert.ok(document.querySelectorAll('*').length<=1200);
 app.invalidate('topology');assert.doesNotMatch(detail.textContent,/192\.0\.2\.1/);assert.equal(document.querySelector('#geo-node-next').disabled,true);
 app.destroy();dom.window.close();
});

test('Geo and graph retain identity across switches, reset on reports and reconcile route filtering', async () => {
 const queue=[],value=report('selection',{results:[compactTraceResult('geo.example')],compact_topology:compactTopology()});
 const {document,app,dom}=setup(async()=>response(JSON.stringify(value)),{url:'https://ui.example.test/#topology',scheduler:{schedule(fn){queue.push(fn);return fn;},cancel(){}},configureWindow(win){win.CanvasRenderingContext2D=function(){};win.HTMLCanvasElement.prototype.getContext=()=>new Proxy({},{get:(o,k)=>o[k]??(()=>{}),set:(o,k,v)=>(o[k]=v,true)});}});
 const view=async name=>{document.querySelector(`[data-view-link="${name}"]`).click();await flush();drain(queue);};
 await flush();await app.start('topology');drain(queue);await view('geo-map');
 document.querySelector('.topology-geo-list button').click();await view('topology');
 assert.equal(document.querySelector('.topology-canvas').dataset.selectedNodeId,'n2');
 document.querySelector('.topology-canvas').dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));assert.equal(document.querySelector('#topology-label-address').value,'192.0.2.1');
 document.querySelector('#topology-label-name').value='selected alias';submit(document,'#topology-label-form');drain(queue);await view('geo-map');assert.match(document.querySelector('#geo-node-detail').textContent,/selected alias/);
 await view('topology');document.querySelector('[data-filter-action="none"]').click();drain(queue);await view('geo-map');assert.doesNotMatch(document.querySelector('#geo-node-detail').textContent,/192\.0\.2\.1|selected alias/);
 await view('topology');await app.start('topology');drain(queue);assert.equal(document.querySelector('.topology-canvas').dataset.selectedNodeId,'','new reports cannot inherit reused node IDs');
 app.destroy();dom.window.close();
});

test('Geo globe controls retain camera on view remount, reset it on fresh reports and never refetch on mode changes', async () => {
 const queue=[],calls=[],value=report('geo-globe',{results:[compactTraceResult('geo.example')],compact_topology:compactTopology()});
 const {document,app,dom}=setup(async url=>{calls.push(url);return response(JSON.stringify(value));},{url:'https://ui.example.test/#topology',
  scheduler:{schedule(fn){queue.push(fn);return fn;},cancel(){}},configureWindow(win){
   win.CanvasRenderingContext2D=function(){};
   win.HTMLCanvasElement.prototype.getContext=()=>new Proxy({
    createRadialGradient:()=>({addColorStop(){}}),getImageData:(x,y,w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4),width:w,height:h}),measureText:()=>({width:40})
   },{get:(o,k)=>o[k]??(()=>{}),set:(o,k,v)=>(o[k]=v,true)});
  }});
 try{
  const mode2d=document.querySelector('#geo-mode-2d'),mode3d=document.querySelector('#geo-mode-3d');
  assert.ok(mode2d&&mode3d,'actual app offers both projections');assert.equal(mode3d.disabled,true);
  const view=async name=>{document.querySelector(`[data-view-link="${name}"]`).click();await flush();drain(queue);};
  await flush();await app.start('topology');drain(queue);await view('geo-map');
  const canvas=document.querySelector('.topology-geo-canvas'),detail=document.querySelector('#geo-node-detail').textContent;
  mode3d.focus();mode3d.click();drain(queue);assert.equal(document.querySelector('.topology-geo-canvas'),canvas);
  assert.equal(canvas.dataset.projection,'3d');assert.equal(document.activeElement,mode3d);
  const initial=canvas.dataset.globeCenter;
  for(let i=0;i<12;i++)canvas.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowRight'}));drain(queue);
  const turned=canvas.dataset.globeCenter;assert.notEqual(turned,initial);
  await view('topology');assert.equal(mode3d.disabled,true);await view('geo-map');
  assert.equal(document.querySelector('.topology-geo-canvas').dataset.projection,'3d');
  assert.equal(document.querySelector('.topology-geo-canvas').dataset.globeCenter,turned);
  assert.equal(document.querySelector('#geo-node-detail').textContent,detail);assert.equal(calls.length,1);
  mode2d.click();drain(queue);mode3d.click();drain(queue);assert.equal(calls.length,1);
  assert.ok(document.querySelectorAll('*').length<=1200);
  await view('topology');await app.start('topology');drain(queue);await view('geo-map');
  assert.equal(document.querySelector('.topology-geo-canvas').dataset.projection,'3d');
  assert.equal(document.querySelector('.topology-geo-canvas').dataset.globeCenter,initial);
  assert.equal(calls.length,2);app.invalidate('topology');assert.equal(mode3d.disabled,true);
 }finally{app.destroy();dom.window.close();}
});

test('Canvas Geo view does not request or store unused tile credentials', () => {
  const { dom, document } = setup();
  assert.equal(document.querySelector('#carto-base-map-form'), null);
  assert.match(document.querySelector('.canvas-map-notice').textContent, /외부 타일.*credential/);
  assert.equal(dom.window.sessionStorage.getItem('checknetwork.carto-base-map.v1'), null);
});

test('Geo copy describes the bounded Canvas overview without promising interactive tiles', () => {
  const { document } = setup();
  const description = document.querySelector('#geo-map-view .section-description').textContent;
  assert.match(description, /Canvas|캔버스/);
  assert.match(description, /제한|bounded/i);
  assert.doesNotMatch(description, /확대.*이동|타일|interactive/i);
});

test('IP-label form remains wired with progressive pagination', async () => {
  const { dom, document } = setup(undefined, { url: 'https://labels.example/#ip-labels' });
  document.querySelector('#ip-label-address').value = '203.0.113.10';
  document.querySelector('#ip-label-name').value = 'Seoul edge';
  document.querySelector('#ip-label-form').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  assert.match(document.querySelector('#ip-label-rows').textContent, /203\.0\.113\.10/);
  assert.equal(document.querySelector('#ip-label-rows [data-field="label"]').value, 'Seoul edge');
});

test('responsive and accessibility contracts cover 320/375/400, focus, reduced motion, and wide component scroll', async () => {
  const css = await readFile(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(max-width:400px\)/);
  assert.match(css, /@media \(max-width:375px\)/);
  assert.match(css, /@media \(max-width:320px\)/);
  assert.match(css, /@media \(max-width:760px\)/);
  assert.match(css, /focus-visible/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /prefers-reduced-motion:reduce[^}]*\{[^}]*transition:none/s);
  assert.match(css, /\.topology-view-toolbar\s*\{[^}]*flex-wrap:wrap/s);
  assert.match(css, /\.topology-canvas\s*\{[^}]*width:100%[^}]*min-height:[^;}]+[^}]*aspect-ratio:/s);
  assert.match(css, /evidence-scroll[^}]*overflow-x:auto|overflow-x:auto[^}]*evidence-scroll/s);
  assert.match(css, /\.standalone-topology\s*\{[^}]*display:grid/s);
  assert.match(css, /\.standalone-topology\s+\.topology-node\s*\{/s);
  assert.match(css, /\.topology-geo-canvas\s*\{/s);
  assert.match(css, /\.standalone-topology\s+\[data-detail\]:(?:hover|focus)[^}]*::after/s);
  assert.match(css, /--observation-width/);
  assert.match(css, /--route-color/);
});

test('common prefix view: empty input keeps the intro state and hides results', async () => {
  const { document } = setup();
  document.querySelector('[data-view-link="common-prefix"]').click();
  assert.equal(document.querySelector('#diagnostics-view').hidden, true);
  assert.equal(document.querySelector('#common-prefix-view').hidden, false);
  const input = document.querySelector('#common-prefix-input');
  input.value = '   \n  ';
  document.querySelector('#common-prefix-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(document.querySelector('#common-prefix-empty').hidden, false);
  assert.equal(document.querySelector('#common-prefix-report-section').hidden, true);
});

test('common prefix view rejects input beyond the pre-split character limit', async () => {
  const { document } = setup();
  document.querySelector('[data-view-link="common-prefix"]').click();
  const input = document.querySelector('#common-prefix-input');
  assert.equal(input.maxLength, 8192);
  input.value = 'x'.repeat(8193); // DOM 속성 우회 값을 실행 경로에서도 거부해야 한다.
  document.querySelector('#common-prefix-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(document.querySelector('#common-prefix-report-section').hidden, true);
  assert.match(document.querySelector('#common-prefix-empty').textContent, /최대 8192자/);
  assert.equal(document.querySelector('#common-prefix-result').childElementCount, 0);
});

test('common prefix view renders per-family cards with correct CIDR and range', async () => {
  const { document } = setup();
  document.querySelector('[data-view-link="common-prefix"]').click();
  document.querySelector('#common-prefix-input').value = '192.168.0.5\n192.168.3.7,2001:db8::5;2001:db8::77';
  document.querySelector('#common-prefix-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  assert.equal(document.querySelector('#common-prefix-empty').hidden, true);
  assert.equal(document.querySelector('#common-prefix-report-section').hidden, false);

  const cards = [...document.querySelectorAll('#common-prefix-result .common-prefix-card')];
  assert.equal(cards.length, 2, 'v4 and v6 each produce one card');

  const v4Card = cards.find(card => card.querySelector('.common-v4'));
  const v6Card = cards.find(card => card.querySelector('.common-v6'));
  assert.ok(v4Card && v6Card);

  // v4: 192.168.0.5 vs 192.168.3.7 -> /22 network, range 192.168.0.0~192.168.3.255
  assert.match(v4Card.querySelector('[data-metric="cidr"]')?.textContent || v4Card.textContent, /192\.168\.0\.0\/22/);
  assert.match(v4Card.textContent, /192\.168\.0\.0 ~ 192\.168\.3\.255|192\.168\.0\.0\s*~\s*192\.168\.3\.255/);

  // v6: 2001:db8::5 vs 2001:db8::77 -> /121 network
  assert.match(v6Card.textContent, /2001:db8::\/121/);
});

test('common prefix view reports invalid addresses as skipped', async () => {
  const { document } = setup();
  document.querySelector('[data-view-link="common-prefix"]').click();
  document.querySelector('#common-prefix-input').value = 'not-an-ip\n999.999.1.1\n8.8.8.8';
  document.querySelector('#common-prefix-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  const summary = document.querySelector('#common-prefix-summary').textContent;
  assert.match(summary, /무효 주소 \d+개 제외/);
  // 유효한 8.8.8.8 하나만 남으므로 v4 단독 카드가 표시된다
  const aloneNote = document.querySelector('.common-prefix-card .common-prefix-note');
  assert.ok(aloneNote);
});

test('common prefix view re-renders without accumulating stale cards', async () => {
  const { document } = setup();
  document.querySelector('[data-view-link="common-prefix"]').click();
  const form = document.querySelector('#common-prefix-form');
  const submit = () => form.dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));

  document.querySelector('#common-prefix-input').value = '192.168.0.5\n192.168.3.7';
  submit(); await flush();
  const firstCount = document.querySelectorAll('#common-prefix-result .common-prefix-card').length;
  assert.equal(firstCount, 1);

  // 다른 family 조합으로 다시 렌더하면 카드가 교체되어 누적되지 않는다
  document.querySelector('#common-prefix-input').value = '2001:db8::5\n2001:db8::77';
  submit(); await flush();
  assert.equal(document.querySelectorAll('#common-prefix-result .common-prefix-card').length, 1);
});

test('symptom presets preselect contract check kinds without running a request', () => {
  let fetches = 0;
  const { document } = setup(async () => { fetches++; return response(JSON.stringify(report('preset'))); });
  const group = document.querySelector('#symptom-presets');
  assert.equal(group.getAttribute('role'), 'group');
  assert.match(group.getAttribute('aria-label'), new RegExp(lexLabel('symptom_presets', 'ko')));
  assert.match(group.textContent, new RegExp(lexLabel('symptom_presets', 'ko')));
  const buttons = [...group.querySelectorAll('button')];
  assert.deepEqual(buttons.map(b => b.dataset.symptom), ['website', 'mail', 'ssh', 'slow']);
  assert.ok(buttons.every(b => b.type === 'button' && b.textContent === lexLabel(`symptom.${b.dataset.symptom}`, 'ko')));
  buttons.find(b => b.dataset.symptom === 'mail').click();
  const rows = [...document.querySelectorAll('#targets .target-row')];
  assert.deepEqual(rows.map(r => r.querySelector('select').value), ['smtp', 'imap']);
  assert.equal(fetches, 0, 'a preset only fills the form; it must not run a check');
  // The English dictionary uses the same preset codes.
  const en = setup(async () => response(JSON.stringify(report('preset-en'))), { url: 'https://ui.example.test/?lang=en#diagnostics' });
  assert.deepEqual([...en.document.querySelectorAll('#symptom-presets button')].map(b => b.textContent), SYMPTOM_PRESETS.map(p => lexLabel(`symptom.${p.code}`, 'en')));
});

test('one host fills editable preset rows and only explicit diagnosis submits their current values', async () => {
  for (const [code, host, addresses] of [
    ['website', ' Portal.example.test ', ['https://Portal.example.test', 'http://Portal.example.test']],
    ['mail', 'mail.example.test', ['mail.example.test', 'mail.example.test']],
    ['ssh', '192.0.2.15', ['192.0.2.15']],
    ['slow', '2001:db8::7', ['2001:db8::7', 'http://[2001:db8::7]']]
  ]) {
    const requests = [];
    const { app, document, dom } = setup(async (_, options) => {
      requests.push(JSON.parse(options.body));
      return response(JSON.stringify(report('preset')));
    });
    try {
      const hostInput = document.querySelector('#preset-host');
      assert.ok(hostInput?.labels.length, 'a labelled single-host input is available');
      assert.equal(hostInput.form, null, 'Enter in the helper must never submit diagnostics');
      hostInput.value = host;
      document.querySelector(`[data-symptom="${code}"]`).click();
      const fields = [...document.querySelectorAll('#targets input:not(.expected)')];
      assert.deepEqual(fields.map(field => field.value), addresses);
      assert.equal(document.activeElement, fields[0]);
      assert.equal(hostInput.value, '', 'no stale host draft overrides subsequent edits');
      assert.equal(requests.length, 0);
      if (code === 'website') {
        fields[0].value += '/health';
        document.querySelector('#targets .expected').value = '204';
        document.querySelector('#check-form').requestSubmit();
        await flush();
        assert.deepEqual(requests, [{ targets: [
          { kind: 'https', address: 'https://Portal.example.test/health', expected_status: 204 },
          { kind: 'http', address: 'http://Portal.example.test', expected_status: 200 }
        ], timeout_ms: 5000 }]);
      }
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('invalid or unapplied preset hosts cannot change a report or submit the previous addresses', async () => {
  for (const lang of ['ko', 'en']) {
    let calls = 0;
    const { app, document, dom } = setup(async () => {
      calls++;
      return response(JSON.stringify(report('original')));
    }, { url: `https://ui.example.test/?lang=${lang}` });
    try {
      await app.start('diagnostics');
      const original = app.getOwnedReport('diagnostics');
      const row = document.querySelector('#targets .target-row');
      const input = document.querySelector('#preset-host');
      const help = document.querySelector('#preset-help');
      const hint = help.textContent;
      for (const value of ['https://example.test', 'a/b', 'a:443', 'a@b', 'a?b', 'a#b', 'a b', 'a..b', '-a.test',
        'a'.repeat(64) + '.test', '127.1', '0x7f000001', '01.2.3.4', '999.1.2.3', ':::', 'fe80::1%eth0', '[::1]:80']) {
        input.value = value;
        document.querySelector('[data-symptom="website"]').click();
        assert.equal(input.getAttribute('aria-invalid'), 'true', value);
        assert.equal(document.activeElement, input);
        assert.match(help.textContent, lang === 'ko' ? /포트/ : /port/);
        assert.equal(document.querySelector('#targets .target-row'), row);
        assert.equal(input.value, value);
      }
      input.value = 'fresh.example';
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      assert.equal(input.hasAttribute('aria-invalid'), false);
      assert.equal(help.textContent, hint);
      document.querySelector('#check-form').requestSubmit();
      assert.match(help.textContent, lang === 'ko' ? /증상을 선택.*지워/ : /choose.*clear/i);
      assert.equal(document.activeElement, input);
      assert.equal(app.getOwnedReport('diagnostics'), original);
      assert.equal(document.querySelector('#download').disabled, false);
      assert.equal(calls, 1);
      input.value = '';
      input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      document.querySelector('#check-form').requestSubmit();
      await flush();
      assert.equal(calls, 2);
    } finally { app.destroy(); dom.window.close(); }
  }
});

test('the landing page and a late diagnosis leave navigation and ongoing preset edits in control of focus', async () => {
  const pending = deferred();
  const { dom, document, app } = setup(() => pending.promise, { url: 'https://ui.example.test/' });
  try {
    assert.equal(document.activeElement === document.body, true, 'first Tab starts at the navigation');
    const task = app.start('diagnostics');
    const host = document.querySelector('#preset-host');
    host.focus();
    host.value = 'draft.example';
    host.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    pending.resolve(response(JSON.stringify(report('late'))));
    await task;
    assert.equal(app.getOwnedReport('diagnostics').id, 'late');
    assert.equal(document.activeElement === host, true, 'the arriving report must not interrupt editing');
    assert.equal(host.value, 'draft.example');
    document.querySelector('[data-view-link="topology"]').click();
    assert.equal(document.activeElement.id, 'topology-setup-title');
  } finally { app.destroy(); dom.window.close(); }
});

for (const status of [401, 429]) {
  test(`a late ${status} announces the error without interrupting a new preset draft`, async () => {
    const contract = JSON.parse(await readFile(new URL('../testdata/api-error-contract.json', import.meta.url), 'utf8'));
    const fixture = contract.errors.find(item => item.status === status);
    const pending = deferred();
    const { dom, document, app } = setup(() => pending.promise);
    try {
      const task = app.start('diagnostics');
      const host = document.querySelector('#preset-host');
      host.focus();
      host.value = 'draft.example';
      host.setSelectionRange(5, 5);
      host.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      pending.resolve(response(fixture.body, status, { 'Retry-After': '30' }));
      await task;
      const alert = document.querySelector('#request-alert');
      assert.equal(app.getState().diagnostics.error.code, fixture.code);
      assert.equal(alert.hidden, false);
      assert.ok(alert.textContent.includes(fixture.message));
      assert.equal(document.activeElement.id, host.id);
      assert.equal(host.selectionStart, 5);
      assert.equal(host.value, 'draft.example');
      assert.equal(document.querySelector('#connection-settings').open, false);
    } finally { app.destroy(); dom.window.close(); }
  });
}

test('preset replacement protects edits, running requests and the current report until confirmed', async () => {
  const pending = deferred();
  const prompts = [];
  let accepted = false, calls = 0, signal;
  const { dom, document, app } = setup((_, options) => {
    calls++; signal = options.signal;
    return pending.promise;
  }, { configureWindow(win) { win.confirm = message => { prompts.push(message); return accepted; }; } });
  try {
    const input = document.querySelector('#preset-host');
    const apply = document.querySelector('[data-symptom="mail"]');
    const address = document.querySelector('#targets input');
    address.value = 'edited.example';
    address.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    apply.click();
    assert.equal(prompts.length, 1);
    assert.equal(document.querySelector('#targets input'), address);
    const task = app.start('diagnostics');
    input.value = 'other.example';
    apply.click();
    assert.equal(signal.aborted, false);
    pending.resolve(response(JSON.stringify(report('protected'))));
    await task;
    apply.click();
    assert.equal(app.getOwnedReport('diagnostics').id, 'protected');
    assert.equal(document.querySelector('#download').disabled, false);
    assert.equal(address.value, 'edited.example');
    assert.equal(input.value, 'other.example');
    accepted = true;
    apply.click();
    assert.equal(prompts.length, 4);
    assert.ok(prompts.every(text => !text.includes('.example')));
    assert.equal(app.getOwnedReport('diagnostics'), null);
    assert.equal(document.querySelector('#download').disabled, true);
    assert.equal(document.querySelector('#targets input').value, 'other.example');
    assert.equal(calls, 1);
  } finally { app.destroy(); dom.window.close(); }
});

test('preset replacement at the element limit never leaves a partial set of checks', () => {
  const { document, app, dom } = setup();
  try {
    document.querySelector('[data-symptom="ssh"]').click();
    const original = document.querySelector('#targets .target-row');
    const room = MAX_DOCUMENT_ELEMENTS - document.querySelectorAll('*').length;
    const cost = 1 + original.querySelectorAll('*').length;
    const ballast = Array.from({ length: room - cost + 1 }, () => document.createElement('i'));
    document.body.append(...ballast);
    const button = document.querySelector('[data-symptom="website"]');
    button.click();
    assert.equal(document.querySelector('#targets .target-row') === original, true);
    assert.match(document.querySelector('#preset-help').textContent, /한도/);
    ballast[0].remove();
    button.click();
    assert.equal(document.querySelectorAll('#targets select').length, 2);
    assert.equal(document.querySelectorAll('*').length, MAX_DOCUMENT_ELEMENTS);
  } finally { app.destroy(); dom.window.close(); }
});

test('symptom preset markup seeds no language literal', async () => {
  const groupMarkup = markup.match(/<section id="symptom-presets"[^>]*>/)[0];
  assert.ok(groupMarkup.includes('role="group"'));
  assert.ok(!groupMarkup.includes('aria-label'), 'the group label is resolved at render time through the dictionary, not seeded in markup');
  assert.doesNotMatch(markup, /증상/);
});

test('common prefix view stays within the document element budget', async () => {
  const { document } = setup();
  document.querySelector('[data-view-link="common-prefix"]').click();
  document.querySelector('#common-prefix-input').value = [
    ...Array.from({ length: 32 }, (_, index) => `10.0.0.${index + 1}`),
    ...Array.from({ length: 32 }, (_, index) => `2001:db8::${(index + 1).toString(16)}`)
  ].join('\n');
  document.querySelector('#common-prefix-form').dispatchEvent(new document.defaultView.Event('submit', { bubbles: true, cancelable: true }));
  await flush();
  assert.ok(document.querySelectorAll('*').length <= 1200, `document elements ${document.querySelectorAll('*').length}`);
});

test('every text color clears WCAG AA against the surface that rule renders on', async () => {
  const css = await readFile(new URL('./styles.css', import.meta.url), 'utf8');
  const tokens = Object.fromEntries(css.match(/:root\s*\{([^{}]*)\}/)[1].split(';')
    .filter((entry) => entry.includes(':'))
    .map((entry) => {
      const [key, value] = entry.split(':');
      return [key.trim(), value.trim()];
    }));
  const hex = (value) => {
    const resolved = /^var\(--[a-z0-9-]+\)$/.test(value) ? tokens[value.slice(4, -1)] : value;
    return /^#[0-9a-f]{6}$/.test(resolved) ? resolved.slice(1) : null;
  };
  const luminance = (digits) => {
    const channels = [0, 2, 4].map((index) => parseInt(digits.slice(index, index + 2), 16) / 255);
    const linear = (channel) => channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    return 0.2126 * linear(channels[0]) + 0.7152 * linear(channels[1]) + 0.0722 * linear(channels[2]);
  };
  const contrast = (foreground, background) => {
    const values = [luminance(foreground), luminance(background)];
    return (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
  };
  // A rule resolves on the background it declares, otherwise on its container surface.
  const containerSurface = {
    'body': 'body', '.panel': '--panel', '.mapping-table th': '#10120f', '.mapping-table td': '#101210',
    '.common-prefix-card': '#101210',
    '.topology-color-legend': '#162014', '.ip-context-panel': '#101510', '.geo-target-legend': '#101510',
    '.geo-node-panel': '#101510', '.topology-geo-list button': '#101510',
    '.finding': '#191c17', '.standalone-topology .topology-node': '#111510', '.topology-link': '#0e1313',
    '.topology-route': '#101217', '.topology-inspector': '#101210', '.secondary-results': '#0b0d0b',
    '.connection-settings': '--panel', '.error': '#271412', '.request-alert': '#271412',
    'input': '#0f110f', 'textarea': '#0f110f', '.mapping-table textarea': '#10120f',
    '.target-filter-actions button': '#111410', '.target-toggles label': '#111410',
    '.unknown-node-toggle': '#111410', '.finding-toggle': '#161b14',
    '.topology-view-controls span': '#0d110d', '.common-family': '#0d0f0c', '.common-members li': '#0d0f0c',
    '.ip-context-controls button': '#1b251b', '.mapping-delete': '#271412', '.topology-node-tooltip': '#0b1729',
    '.common-prefix-skipped': '#101210', '.summary': '--panel',
    '.result': '--panel', 'h1': 'body', '.lead': 'body', '.section-description': '--panel',
    'dl div': '--panel', '.main-nav a': 'body'
  };
  const offenders = [];
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const name = match[1].trim();
    const block = match[2];
    if (name.includes('::')) continue;
    const foreground = hex(block.match(/(?:^|[;\s])color:(#[0-9a-f]{6})/)?.[1]);
    if (!foreground) continue;
    const surface = containerSurface[name];
    const background = hex(block.match(/(?:^|[;\s])background(?:-color)?:([^;]+)/)?.[1])
      || (surface ? hex(surface.startsWith('--') ? `var(${surface})` : surface) : hex('var(--panel)'));
    if (!background) continue;
    const bold = /font:\s*700|font-weight:700/.test(block);
    const size = Number(block.match(/font:(?:\d+ )?([\d.]+)px/)?.[1] || block.match(/font-size:([\d.]+)px/)?.[1] || 0);
    const required = size >= 18 || (bold && size >= 14) ? 3.0 : 4.5;
    const ratio = contrast(foreground, background);
    if (ratio < required) offenders.push(`${name}: #${foreground} on #${background} = ${ratio.toFixed(2)}, needs ${required}`);
  }
  assert.equal(offenders.length, 0, `text colors below AA:\n${offenders.join('\n')}`);
});

test('the presentation resolves radius, spacing, numeric alignment, and loading from one scale', async () => {
  const css = await readFile(new URL('./styles.css', import.meta.url), 'utf8');
  const root = css.match(/:root\s*\{([^{}]*)\}/)[1];
  const tokens = ['--page', '--surface', '--radius', '--radius-sm', '--space-2', '--space-3', '--space-4', '--text-3', '--ease'];
  for (const token of tokens) {
    assert.ok(root.includes(`${token}:`), `missing design token ${token}`);
    assert.ok(css.includes(`var(${token})`), `design token ${token} is declared but never consumed`);
  }
  assert.match(css, /\.panel\s*\{[^}]*border-radius:var\(--radius\)/s);
  assert.match(css, /input,select\s*\{[^}]*border-radius:var\(--radius-sm\)/s);
  assert.match(css, /font-variant-numeric:tabular-nums/s);
  assert.match(css, /@keyframes [a-z-]+loading/);
  assert.match(css, /\[data-state="loading"\][^}]*animation:/s);
  assert.match(css, /\.evidence-scroll\s*\{[^}]*scrollbar-color/s);
  assert.match(css, /\.ip-context-facts\s*\{[^}]*scrollbar-color/s);
});

test('every transition has a state that actually changes it', async () => {
  const css = await readFile(new URL('./styles.css', import.meta.url), 'utf8');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  const parts = (selector) => selector.split(',').map((part) => part.replace(/::[\w-]+$/, '').trim());
  const animated = rules.filter((match) => /transition:(?!\s*none)/.test(match[2])).flatMap((match) => parts(match[1]));
  const stateful = new Set(rules.flatMap((match) => match[1].split(',').map((part) => {
    const match2 = part.trim().match(/^(.*?)(?::hover|:focus(?:-visible|-within)?)$/);
    return match2 ? match2[1].trim() : null;
  }).filter(Boolean)));
  const dead = animated.filter((part) => !stateful.has(part));
  assert.ok(animated.length > 0, 'no transition rule was found at all');
  assert.deepEqual(dead, [], `transitions with no state that changes them: ${dead.join(', ')}`);
});
