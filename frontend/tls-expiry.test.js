import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createApp, MAX_DOCUMENT_ELEMENTS } from './app.js';
import { tlsOrigin, parseTLSExpiry, TLS_SITE_KEY } from './state.js';

const markup = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const now = Date.parse('2031-06-01T12:00:00.000Z');
const day = 86400000;
const iso = ms => new Date(now + ms).toISOString();
const payload = results => JSON.stringify({ checked_at: iso(0), results });
const good = (address, ms) => ({ address, expires_at: iso(ms) });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function setup(t, fetchImpl, saved = null, lang = 'ko') {
  const { window } = new JSDOM(markup, { url: `https://ui.test/?lang=${lang}#tls-expiry` });
  const doc = window.document;
  const get = selector => doc.querySelector(selector);
  if (saved !== null) window.localStorage.setItem(TLS_SITE_KEY, saved);
  const app = createApp({ document: doc, window, fetchImpl });
  t.after(() => { app.destroy(); window.close(); });
  function add(text) { get('#tls-sites').value = text; get('#tls-add').click(); }
  return { app, window, doc, get, add, rows: () => [...doc.querySelectorAll('#tls-rows tr')] };
}

test('a predecessor cannot erase a successor TLS workspace on the same document', async t => {
  const ui = setup(t, () => {});
  ui.add('a.test');
  const next = createApp({ document: ui.doc, window: ui.window,
    fetchImpl: async () => new Response(payload([good('https://a.test', day)])) });
  t.after(() => next.destroy());
  const input = ui.get('#tls-sites');
  input.value = 'b.test';
  ui.app.destroy();
  assert.equal(ui.get('#tls-sites'), input, 'predecessor cleanup must leave the new form in place');
  assert.equal(input.value, 'b.test');
  ui.get('#tls-check').click(); await tick();
  assert.equal(ui.rows()[0].dataset.state, 'week');
  ui.get('#tls-add').click();
  assert.equal(ui.rows().length, 2);
  next.destroy();
  assert.equal(ui.get('#tls-expiry-view').childElementCount, 0);
});

test('replacing a TLS workspace retires old jobs and detached controls before they can publish', async t => {
  let release, signal, requests = 0;
  const ui = setup(t, (_, options) => new Promise(resolve => {
    requests++; signal = options.signal; release = resolve;
  }));
  ui.add('a.test');
  const oldCheck = ui.get('#tls-check'); oldCheck.click();
  const next = createApp({ document: ui.doc, window: ui.window, fetchImpl: () => {} });
  t.after(() => next.destroy());
  assert.ok(signal.aborted);
  release(new Response(payload([good('https://a.test', day)]))); await tick();
  assert.equal(ui.rows()[0].dataset.state, 'unchecked');
  oldCheck.disabled = false; oldCheck.click();
  assert.equal(requests, 1);
  ui.get('[data-view-link="diagnostics"]').click();
  ui.get('[data-view-link="tls-expiry"]').click(); await tick();
  ui.app.destroy();
  assert.equal(ui.rows().length, 1);
  next.destroy();
});

test('HTTPS origins remove paths and secrets, reject credentials, ambiguity and invalid ports', () => {
  assert.equal(tlsOrigin(' HTTPS://EXAMPLE.org:443/a?hidden#fragment '), 'https://example.org');
  assert.equal(tlsOrigin('BÜCHER.example:8443'), 'https://xn--bcher-kva.example:8443');
  assert.equal(tlsOrigin('[0:0:0:0:0:0:0:1]'), 'https://[::1]');
  for (const value of ['http://a', 'ftp://a', '//a', 'https:///a', 'https://@a', 'user:pw@a', 'bad host', 'a..b', 'a_b', '-bad', 'a:', 'a:65536', 'a:0', '127.1', '0x7f000001', 'https://a\\b', 'https://%65xample.org', 'https://[::ffff:7f00:1]']) {
    assert.throws(() => tlsOrigin(value), value);
  }
});

test('expiry uses exact server UTC time, includes both boundaries and fails closed on unbound rows', () => {
  const address = 'https://a.test';
  const parse = row => parseTLSExpiry(payload([row]), [address])[0];
  for (const [ms, state] of [[1, 'week'], [7 * day, 'week'], [7 * day + 1, 'month'], [30 * day, 'month'], [30 * day + 1, 'later']]) {
    assert.equal(parse(good(address, ms)).state, state);
  }
  assert.equal(parse({ ...good(address, 0), error_code: 'tls_certificate_expired' }).state, 'expired');
  assert.equal(parse({ ...good(address, day), error_code: 'tls_certificate_not_yet_valid' }).state, 'failed');
  for (const row of [{ address }, good(address, 0), good('https://b.test', day), { address, error_code: 'unknown' }, { ...good(address, day), error_code: 'tls_untrusted' }, { ...good(address, day), error_code: 'tls_certificate_expired' }, { address, expires_at: '2031-02-30T00:00:00.000Z' }, { ...good(address, day), raw: 'leak' }]) {
    assert.throws(() => parse(row));
  }
  assert.throws(() => parseTLSExpiry(payload([]), [address]));
  assert.throws(() => parseTLSExpiry(payload([good(address, day)]).replace('"address":', '"address":"x","address":'), [address]));
});

test('save normalized unique origins, reload without requests and persist individual removal', t => {
  let calls = 0;
  const a = setup(t, () => { calls++; });
  a.add('A.test\nhttps://a.test:443/path?CANARY\nb.test:8443');
  const saved = a.window.localStorage.getItem(TLS_SITE_KEY);
  assert.deepEqual(JSON.parse(saved), ['https://a.test', 'https://b.test:8443']);
  a.add('valid.test\nhttps://user:CANARY@test');
  assert.equal(a.rows().length, 2);
  assert.match(a.get('#tls-message').textContent, /2/);
  assert.doesNotMatch(a.get('#tls-message').textContent, /CANARY/);
  const b = setup(t, () => { calls++; }, saved, 'en');
  assert.equal(b.rows().length, 2);
  assert.match(b.get('#tls-expiry-view h2').textContent, /certificate/i);
  b.window.confirm = () => true;
  b.get('[data-tls-remove]').click();
  assert.deepEqual(JSON.parse(b.window.localStorage.getItem(TLS_SITE_KEY)), ['https://b.test:8443']);
  assert.equal(calls, 0);
});

test('sort by expiry, overlap week/month filters, single retry replaces previous success', async t => {
  const sites = ['later', 'week', 'expired', 'month', 'failed'].map(name => `https://${name}.test`);
  const calls = [];
  const ui = setup(t, async (url, opts) => {
    calls.push([url, opts]);
    return new Response(payload(calls.length === 1 ? [good(sites[0], 45 * day), good(sites[1], 7 * day),
      { ...good(sites[2], -day), error_code: 'tls_certificate_expired' }, good(sites[3], 30 * day),
      { address: sites[4], error_code: 'tls_untrusted' }] : [{ address: sites[1], error_code: 'connection_failed' }]));
  });
  ui.add(sites.join('\n'));
  ui.get('#tls-check').click(); await tick();
  assert.equal(calls[0][0], 'http://localhost:9090/api/v1/tls-expiry');
  assert.equal(calls[0][1].redirect, 'error');
  assert.deepEqual(JSON.parse(calls[0][1].body), { sites });
  assert.deepEqual(ui.rows().map(row => row.dataset.state), ['expired', 'week', 'month', 'later', 'failed']);
  assert.match(ui.rows()[1].textContent, /2031-06-08/);
  ui.get('[data-tls-filter="month"]').click();
  assert.equal(ui.rows().length, 2);
  ui.get('[data-tls-filter="week"]').click();
  assert.equal(ui.rows().length, 1);
  ui.get('[data-tls-retry]').click(); await tick();
  assert.deepEqual(JSON.parse(calls[1][1].body), { sites: [sites[1]] });
  ui.get('[data-tls-filter="failed"]').click();
  assert.equal(ui.rows().length, 2);
  assert.doesNotMatch(ui.get('#tls-rows').textContent, /2031-06-08/);
});

test('batching and pagination bound network and DOM; list limit is atomic', async t => {
  const sizes = [];
  const ui = setup(t, async (_, opts) => {
    const { sites } = JSON.parse(opts.body); sizes.push(sites.length);
    return new Response(payload(sites.map(address => good(address, day))));
  });
  const list = Array.from({ length: 100 }, (_, i) => `site${i}.test`);
  ui.add(list.join('\n')); ui.add('overflow.test');
  assert.equal(JSON.parse(ui.window.localStorage.getItem(TLS_SITE_KEY)).length, 100);
  ui.get('#tls-check').click(); await tick();
  assert.deepEqual(sizes, [20, 20, 20, 20, 20]);
  const all = new Set();
  for (let i = 0; i < 10; i++) {
    assert.ok(ui.doc.querySelectorAll('*').length <= MAX_DOCUMENT_ELEMENTS);
    for (const row of ui.rows()) all.add(row.querySelector('th').textContent);
    ui.get('#tls-next').click();
  }
  assert.equal(all.size, 100);
});

test('cancel, navigation and API changes drop late responses; no authentication fallback', async t => {
  const pending = [];
  const ui = setup(t, (_, opts) => new Promise(resolve => pending.push({ resolve, opts })));
  ui.add('a.test');
  const click = selector => ui.get(selector).click();
  click('#public-auth-enabled'); click('#tls-check'); await tick();
  assert.equal(pending.length, 0);
  ui.get('#bearer-token').value = 'test-only'; click('#apply-bearer');
  for (const action of [() => click('#tls-cancel'), () => click('[data-view-link="diagnostics"]'), () => ui.get('#api-base-url').dispatchEvent(new ui.window.Event('input'))]) {
    click('#tls-check'); await tick();
    const { resolve, opts } = pending.pop();
    assert.equal(opts.headers.Authorization, 'Bearer test-only');
    action(); assert.ok(opts.signal.aborted);
    resolve(new Response(payload([good('https://a.test', day)]))); await tick();
    click('[data-view-link="tls-expiry"]'); await tick();
    assert.equal(ui.rows()[0].dataset.state, 'unchecked');
  }
});

test('corrupt or concurrently modified storage and failed writes never silently replace the saved list', t => {
  for (const saved of ['["http://a"]', 'bad', null]) {
    const ui = setup(t, () => {}, saved);
    if (!saved) ui.window.localStorage.setItem(TLS_SITE_KEY, '["https://elsewhere.test"]');
    ui.add('new.test');
    assert.notEqual(ui.window.localStorage.getItem(TLS_SITE_KEY), '["https://new.test"]');
    assert.equal(ui.get('#tls-sites').value, 'new.test');
  }
  const ui = setup(t, () => {});
  ui.window.Storage.prototype.setItem = () => { throw new Error('quota'); };
  ui.add('new.test');
  assert.equal(ui.rows().length, 0);
  assert.equal(ui.get('#tls-sites').value, 'new.test');
  assert.match(ui.get('#tls-message').textContent, /저장/);
});

test('other tabs can remove TLS sites without leaving stale retries or losing the draft', async t => {
  const sites = ['https://a.test', 'https://b.test'];
  let signal, finish, calls = 0;
  const ui = setup(t, (_url, options) => {
    calls++; signal = options.signal;
    return new Promise(resolve => { finish = resolve; });
  }, JSON.stringify(sites));
  const { window, get } = ui;
  get('#tls-sites').value = 'draft.test';
  get('#tls-check').click();
  window.localStorage.setItem(TLS_SITE_KEY, JSON.stringify(sites.slice(1)));
  window.dispatchEvent(new window.StorageEvent('storage', { key: TLS_SITE_KEY, storageArea: window.localStorage }));
  assert.equal(signal.aborted, true);
  finish(new Response(payload(sites.map(address => good(address, day))))); await tick();
  assert.equal(ui.rows().length, 1);
  assert.equal(get('[data-tls-retry]').dataset.tlsRetry, sites[1]);
  assert.equal(ui.rows()[0].dataset.state, 'unchecked');
  assert.equal(get('#tls-sites').value, 'draft.test');
  window.localStorage.clear();
  get('[data-tls-retry]').click(); // before the storage event is delivered
  assert.equal(calls, 1);
  assert.equal(ui.rows().length, 0);
  assert.equal(get('#tls-check').disabled, true);
});

test('TLS checks revalidate storage before each later batch even if no storage event arrives', async t => {
  const sites = Array.from({ length: 21 }, (_, i) => `https://s${i}.test`);
  let calls = 0;
  const ui = setup(t, async (_url, options) => {
    calls++;
    ui.window.localStorage.setItem(TLS_SITE_KEY, JSON.stringify(sites.slice(0, 20)));
    return new Response(payload(JSON.parse(options.body).sites.map(address => good(address, day))));
  }, JSON.stringify(sites));
  ui.get('#tls-check').click(); await tick();
  assert.equal(calls, 1);
  assert.equal(ui.get('#tls-cancel').hidden, true);
  assert.match(ui.get('#tls-message').textContent, /다른 탭/);
});

test('a broken or rate-limited batch never hides an earlier batch or triggers automatic retries', async t => {
  for (const failure of [new Response('CANARY', { status: 429 }), new Response('CANARY'), new Response('x'.repeat(16385))]) {
    let calls = 0;
    const ui = setup(t, async (_, opts) => {
      if (++calls > 1) return failure;
      return new Response(payload(JSON.parse(opts.body).sites.map(address => good(address, day))));
    });
    ui.add(Array.from({ length: 41 }, (_, i) => `site${i}.test`).join('\n'));
    ui.get('#tls-check').click(); await tick();
    assert.equal(calls, 2);
    assert.equal(ui.get('[data-tls-filter="week"] strong').textContent, '20');
    assert.equal(ui.get('[data-tls-filter="unchecked"] strong').textContent, '21');
    assert.doesNotMatch(ui.get('#tls-expiry-view').textContent, /CANARY/);
    assert.match(ui.get('#tls-message').textContent, /20 \/ 41/);
    assert.ok(!ui.get('#tls-check').disabled);
  }
});

test('a partial refresh preserves the last checked time and warning for every unrefreshed site', async t => {
  const sites = Array.from({ length: 41 }, (_, i) => `https://site${i}.test`);
  const calls = [];
  const ui = setup(t, async (_, opts) => {
    const batch = JSON.parse(opts.body).sites;
    calls.push(batch);
    if (calls.length <= 3) return new Response(payload(batch.map(site => good(site, site === sites[40] ? day : 50 * day))));
    if (calls.length === 5) return new Response('', { status: 429 });
    return new Response(JSON.stringify({ checked_at: iso(day), results: batch.map(site => good(site, 10 * day)) }));
  }, JSON.stringify(sites));
  const count = key => ui.get(`[data-tls-filter="${key}"] strong`).textContent;
  ui.get('#tls-check').click(); await tick();
  assert.equal(count('week'), '1');
  ui.get('#tls-check').click(); await tick();
  assert.equal(calls.length, 5);
  assert.match(ui.get('#tls-message').textContent, /20 \/ 41/);
  assert.equal(count('week'), '1');
  assert.equal(count('month'), '21');
  assert.equal(count('unchecked'), '0');
  const [last, refreshed] = ui.rows();
  assert.match(last.textContent, /site40\.test/);
  assert.match(last.cells[2].textContent, /2031-06-02 12:00:00/);
  assert.match(last.cells[3].textContent, /이전 결과.*2031-06-01 12:00:00/);
  assert.equal(refreshed.cells[3].textContent, '2031-06-02 12:00:00');
  last.querySelector('[data-tls-retry]').click(); await tick();
  assert.deepEqual(calls[5], [sites[40]]);
  assert.equal(count('week'), '0');
  ui.get('[data-tls-filter="month"]').click();
  ui.get('#tls-next').click(); ui.get('#tls-next').click();
  assert.equal(ui.rows()[0].cells[0].textContent, 'site40.test');
  assert.equal(ui.rows()[0].cells[3].textContent, '2031-06-02 12:00:00');
});

test('cancel preserves previous TLS evidence but a connection change clears it', async t => {
  let finish, calls = 0;
  const site = 'https://renew.test';
  const ui = setup(t, () => ++calls === 1 ? Promise.resolve(new Response(payload([good(site, day)])))
    : new Promise(resolve => { finish = resolve; }), JSON.stringify([site]), 'en');
  ui.get('#tls-check').click(); await tick();
  ui.get('#tls-check').click();
  assert.match(ui.rows()[0].cells[3].textContent, /Previous result/);
  ui.get('#tls-cancel').click();
  finish(new Response(payload([good(site, 60 * day)]))); await tick();
  ui.get('[data-view-link="diagnostics"]').click(); ui.get('[data-view-link="tls-expiry"]').click();
  assert.equal(ui.rows()[0].dataset.state, 'week');
  assert.match(ui.rows()[0].cells[3].textContent, /Previous result.*2031-06-01/);
  ui.get('#api-base-url').dispatchEvent(new ui.window.Event('input'));
  assert.equal(ui.rows()[0].dataset.state, 'unchecked');
  assert.doesNotMatch(ui.get('#tls-rows').textContent, /Previous result|2031/);
  assert.equal(calls, 2);
});
