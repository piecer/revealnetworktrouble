import { parseTLSExpiry, savedTLSSites, tlsOrigin, TLS_SITE_KEY, TLS_SITE_LIMIT, TLS_BATCH_SIZE } from './state.js';
import { label as lexLabel } from './lexicon.js';
import { DOCUMENT as MAX_DOCUMENT_ELEMENTS } from './topology-model.js';
import { makeNode, readResponseText } from './ui-helpers.js';

const TLS_VIEW_OWNERS = new WeakMap();

// The inventory lives on this Web origin; observations belong to the current
// API configuration and are never written to storage or refreshed implicitly.
export function createTLSInventory({ doc, win, lang, connection, fetchImpl, setTimer, clearTimer, workspaceStorage }) {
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
      const raw = (workspaceStorage ?? win.localStorage).getItem(TLS_SITE_KEY);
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
      const storage = workspaceStorage ?? win.localStorage;
      storage.setItem(TLS_SITE_KEY, encoded);
      if (storage.getItem(TLS_SITE_KEY) !== encoded) throw new Error('storage');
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
        const batch = addresses.slice(done, done + (workspaceStorage ? 5 : TLS_BATCH_SIZE));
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
    if (workspaceStorage) get('#tls-help').textContent = lang === 'ko' ? '승인된 사이트를 한 줄에 하나씩 입력하세요. 목록은 이 페이지에서만 유지되며 요청당 최대 5개를 확인합니다.' : 'One approved site per line. Kept in this page only; up to 5 sites per request.';
    else win.addEventListener('storage', event => {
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
