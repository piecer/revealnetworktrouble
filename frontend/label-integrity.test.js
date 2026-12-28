import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { createApp, LABEL, NOTE, LABEL_FILE, LABEL_PAGE, MAX_DOCUMENT_ELEMENTS } from './app.js';

const markup = await readFile(new URL('./index.html', import.meta.url), 'utf8');
const response = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => null }, text: async () => body });
function setup(fetchImpl = async () => response('{}', 400), options = {}) {
  const { url = 'https://ui.example.test/#diagnostics', storageQuota, configureWindow, ...appOptions } = options;
  const dom = new JSDOM(markup, { url, ...(storageQuota === undefined ? {} : { storageQuota }) });
  configureWindow?.(dom.window);
  const app = createApp({ document: dom.window.document, window: dom.window, fetchImpl, ...appOptions });
  return { dom, app, document: dom.window.document };
}
async function flush() { await new Promise(resolve => setTimeout(resolve, 0)); }
function labelRows(count, offset = 0) {
  return Array.from({ length: count }, (_, index) => {
    const value = index + offset;
    return { ip: `10.${Math.floor(value / 65536)}.${Math.floor(value / 256) % 256}.${value % 256}`, label: `node-${value}`, note: `note-${value}` };
  });
}
function drain(queue) { while (queue.length) queue.shift()(); }

function labelTabs(t, rows = []) {
  const key = 'checknetwork.ip-labels.v1';
  const queue = [];
  const backing = new JSDOM('', { url: 'https://labels.example/' });
  const storage = backing.window.localStorage;
  storage.setItem(key, JSON.stringify(rows));
  t.after(() => backing.window.close());
  const open = () => {
    const { app, dom, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { Object.defineProperty(win, 'localStorage', { value: storage }); }
    });
    t.after(() => { app.destroy(); dom.window.close(); });
    drain(queue);
    const get = selector => document.querySelector(selector);
    return { get, win: dom.window, save(ip, label) {
      get('#ip-label-address').value = ip;
      get('#ip-label-name').value = label;
      get('#ip-label-form').requestSubmit(); drain(queue);
    } };
  };
  return { open, stored: () => JSON.parse(storage.getItem(key)) };
}

test('two tabs adding different IPs keep both labels after reload', t => {
  const { open, stored } = labelTabs(t);
  const a = open(), b = open();
  a.save('192.0.2.2', 'A'); b.save('192.0.2.1', 'B');
  assert.deepEqual(stored().map(row => row.label), ['B', 'A']);
  const reloaded = open();
  assert.equal(reloaded.get('[data-ip="192.0.2.2"] [data-field="label"]').value, 'A');
  assert.equal(reloaded.get('[data-ip="192.0.2.1"] [data-field="label"]').value, 'B');
});

test('label writes under a Web Lock recheck storage and editor ownership after waiting', async t => {
  const queued = [];
  const key = 'checknetwork.ip-labels.v1';
  const { dom, app, document } = setup(undefined, {
    configureWindow(win) {
      win.localStorage.setItem(key, '[]');
      Object.defineProperty(win.navigator, 'locks', { value: {
        request(name, options, callback) {
          assert.equal(name, key);
          return new Promise(resolve => queued.push(() => resolve(callback())));
        }
      } });
    }
  });
  t.after(() => { app.destroy(); dom.window.close(); });
  const save = ip => {
    document.querySelector('#ip-label-address').value = ip;
    document.querySelector('#ip-label-name').value = 'pending';
    document.querySelector('#ip-label-form').requestSubmit();
    assert.equal(queued.length, 1);
  };
  const stored = () => JSON.parse(dom.window.localStorage.getItem(key));
  save('192.0.2.1');
  assert.deepEqual(stored(), []);
  dom.window.localStorage.setItem(key, JSON.stringify(labelRows(1)));
  queued.shift()(); await flush();
  assert.deepEqual(stored().map(row => row.label), ['node-0', 'pending']);
  save('192.0.2.2');
  document.querySelector('#ip-label-name').value = 'unsubmitted';
  queued.shift()(); await flush();
  assert.equal(document.querySelector('#ip-label-name').value, 'unsubmitted');
  assert.equal(stored().length, 2);
  save('192.0.2.3');
  app.destroy(); queued.shift()(); await flush();
  assert.equal(stored().length, 2);
});

test('a multiline CSV note stays one record and survives a rename in the topology editor', async t => {
  const [row, other] = labelRows(2);
  const { open, stored } = labelTabs(t);
  const { get, save, win } = open();
  const file = get('#ip-label-import');
  const note = `First\n${other.ip},Backup`;
  const label = 'Main\nRouter';
  const csv = `ip,label,note\n${row.ip},"${label}","${note}"`;
  let finish;
  Object.defineProperty(file, 'files', { value: [{ name: 'labels.csv', size: csv.length,
    text: () => new Promise(resolve => { finish = resolve; }) }] });
  file.dispatchEvent(new win.Event('change'));
  save(other.ip, 'unrelated');
  finish(csv); await flush();
  assert.deepEqual(stored(), [{ ip: row.ip, label, note }, { ip: other.ip, label: 'unrelated', note: '' }]);
  const fresh = open();
  assert.equal(fresh.get('#ip-label-rows [data-field="label"]').value, label);
  assert.equal(fresh.get('#ip-label-rows [data-field="note"]').value, note);
  const address = fresh.get('#topology-label-address');
  address.value = row.ip;
  address.dispatchEvent(new fresh.win.Event('change'));
  fresh.get('#topology-label-note').value = note + '!';
  fresh.get('#topology-label-form').requestSubmit(); await flush();
  assert.deepEqual(stored()[0], { ip: row.ip, label, note: note + '!' });
  fresh.get('#topology-label-name').value = 'Renamed';
  fresh.get('#topology-label-form').requestSubmit(); await flush();
  assert.deepEqual(stored()[0], { ip: row.ip, label: 'Renamed', note: note + '!' });
});

test('a delayed import cannot undo a later save or deletion of the same label in this tab', async t => {
  for (const action of ['add', 'edit', 'delete']) await t.test(action, async t => {
    const [row, other] = labelRows(2);
    const { open, stored } = labelTabs(t, action === 'add' ? [] : [row]);
    const { get, save, win } = open();
    const file = get('#ip-label-import');
    let finish;
    const text = JSON.stringify([{ ...row, label: 'older' }, other]);
    Object.defineProperty(file, 'files', { value: [{ name: 'labels.json', size: text.length,
      text: () => new Promise(resolve => { finish = resolve; }) }] });
    file.dispatchEvent(new win.Event('change'));
    if (action === 'delete') get('#ip-label-rows .mapping-delete').click();
    else save(row.ip, 'newer');
    const latest = stored();
    assert.deepEqual(latest, action === 'delete' ? [] : [{ ...row, label: 'newer', note: '' }]);
    finish(text); await flush();
    assert.deepEqual(stored(), latest, 'no partial import or resurrection');
    assert.match(get('#ip-label-message').textContent, /변경/);
    assert.equal(get('#ip-label-import-retry').disabled, false);
    get('#ip-label-import-retry').click(); finish(text); await flush();
    assert.deepEqual(stored(), JSON.parse(text), 'explicit retry starts from the current labels');
  });
});

test('stale edits, retries, deletions and imports cannot replace a newer IP label', async t => {
  const [row] = labelRows(1);
  const { open, stored } = labelTabs(t, [row]);
  const a = open(), b = open();
  const input = b.get('#ip-label-rows [data-field="note"]');
  const file = b.get('#ip-label-import');
  let finish;
  Object.defineProperty(file, 'files', { value: [{ name: 'labels.json', size: 128,
    text: () => new Promise(resolve => { finish = resolve; }) }] });
  file.dispatchEvent(new b.win.Event('change', { bubbles: true }));
  a.save(row.ip, 'newer');
  const check = () => {
    assert.deepEqual(stored(), [{ ip: row.ip, label: 'newer', note: '' }]);
    assert.match(b.get('#ip-label-message').textContent, /다른 탭/);
  };
  finish(JSON.stringify([row])); await flush(); check();
  assert.equal(b.get('#ip-label-import-retry').disabled, false);
  b.save(row.ip, 'unsaved'); check();
  assert.equal(b.get('#ip-label-name').value, 'unsaved');
  input.value = 'draft'; input.dispatchEvent(new b.win.Event('change', { bubbles: true })); check();
  b.get('#ip-label-edit-retry').click(); check();
  b.get('.mapping-delete:not(#topology-label-delete)').click(); check();
  assert.equal(input.value, 'draft');
  b.get('#topology-label-address').value = row.ip;
  b.get('#topology-label-delete').click();
  assert.match(b.get('#topology-label-message').textContent, /다른 탭/);
  check();
});

function queuedLabels(t) {
  const key = 'checknetwork.ip-labels.v1';
  const queue = [], locks = [];
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels',
    scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) {
      win.localStorage.setItem(key, JSON.stringify(labelRows(1)));
      Object.defineProperty(win.navigator, 'locks', { value: {
        request: (name, options, callback) => new Promise(resolve => locks.push(() => resolve(callback())))
      } });
    }
  });
  t.after(() => { app.destroy(); dom.window.close(); });
  drain(queue);
  const stored = () => JSON.parse(dom.window.localStorage.getItem(key));
  const release = async () => { locks.shift()(); await flush(); drain(queue); };
  return { dom, document, queue, locks, key, stored, release };
}

test('a queued form cannot submit or reset text edited after submission', async t => {
  for (const form of ['ip-label', 'topology-label']) for (const field of ['name', 'note']) {
    await t.test(`${form} ${field}`, async t => {
      const { document, stored, release } = queuedLabels(t);
      const initial = stored();
      const get = suffix => document.getElementById(`${form}-${suffix}`);
      get('address').value = initial[0].ip;
      get('name').value = 'submitted';
      get('form').requestSubmit();
      get(field).value = 'later draft';
      await release();
      assert.deepEqual(stored(), initial);
      assert.equal(get(field).value, 'later draft');
      get('form').requestSubmit(); await release();
      assert.equal(stored()[0][field === 'name' ? 'label' : field], 'later draft');
    });
  }
});

test('a queued whole-row save cannot retire a later table edit for the same IP', async t => {
  const { dom, document, stored, release } = queuedLabels(t);
  const [row] = stored();
  document.querySelector('#ip-label-address').value = row.ip;
  document.querySelector('#ip-label-name').value = 'manual';
  document.querySelector('#ip-label-form').requestSubmit();
  const note = document.querySelector('#ip-label-rows [data-field="note"]');
  note.value = 'later note';
  note.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  await release();
  assert.deepEqual(stored(), [{ ...row, label: 'manual', note: '' }]);
  await release();
  assert.deepEqual(stored(), [{ ...row, label: 'manual', note: 'later note' }]);
  assert.equal(document.querySelector('#ip-label-rows [data-field="note"]').value, 'later note');
});

test('a queued merge leaves the next focused field editable until its own change commits', async t => {
  const { dom, document, key, stored, release } = queuedLabels(t);
  const [row, other] = labelRows(2);
  dom.window.localStorage.setItem(key, JSON.stringify([row, other]));
  const label = document.querySelector('#ip-label-rows [data-field="label"]');
  label.value = 'new label';
  label.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  const note = document.querySelector('#ip-label-rows [data-field="note"]');
  note.focus(); note.value = 'still typing';
  note.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  await release();
  assert.deepEqual(stored(), [{ ...row, label: 'new label' }, other]);
  assert.equal(document.activeElement === note, true, 'must not replace the active input');
  assert.equal(note.value, 'still typing');
  note.value += '...';
  note.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  note.blur(); await release();
  assert.deepEqual(stored(), [{ ...row, label: 'new label', note: 'still typing...' }, other]);
  assert.equal(document.querySelectorAll('#ip-label-rows tr[data-ip]').length, 2);
});

test('a table edit waiting for another tab survives immediate navigation and remount', async t => {
  const { dom, document, queue, locks, key } = queuedLabels(t);
  const field = () => document.querySelector('#ip-label-rows [data-field="note"]');
  const original = field();
  original.value = 'queued edit';
  original.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  document.querySelector('[data-view-link="diagnostics"]').click();
  document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
  assert.equal(original.isConnected, false);
  assert.equal(locks.length, 1);
  locks.shift()(); await flush(); drain(queue);
  assert.equal(JSON.parse(dom.window.localStorage.getItem(key))[0].note, 'queued edit');
  assert.equal(field().value, 'queued edit');
});

test('native Storage quota preserves valid labels when optional-note normalization grows', async t => {
  const key = 'checknetwork.ip-labels.v1';
  const original = JSON.stringify([{ ip: '8.8.8.8', label: 'Existing alias' }]);
  const normalized = JSON.stringify([{ ip: '8.8.8.8', label: 'Existing alias', note: '' }]);
  for (const writable of [false, true]) await t.test(writable ? 'exact normalized fit' : 'only original bytes fit', () => {
    const queue = [];
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      storageQuota: key.length + (writable ? normalized.length : original.length),
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, original); }
    });
    let reloaded;
    try {
      drain(queue);
      assert.equal(dom.window.localStorage.getItem(key), writable ? normalized : original,
        'a normalization write failure must never replace valid persisted bytes with []');
      assert.equal(document.querySelector('#ip-label-rows [data-field="label"]').value, 'Existing alias');
      assert.equal(document.querySelector('#ip-label-rows [data-field="note"]').value, '');
      const message = document.querySelector('#ip-label-message').textContent;
      if (!writable) { assert.match(message, /저장.*실패/); assert.doesNotMatch(message, /정리했습니다|유효하지 않아/); }
      else assert.equal(message, '');
      app.destroy();
      reloaded = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } });
      drain(queue);
      assert.equal(document.querySelector('#ip-label-rows [data-field="label"]').value, 'Existing alias');
      assert.equal(dom.window.localStorage.getItem(key), writable ? normalized : original);
    } finally { app.destroy(); reloaded?.destroy(); dom.window.close(); }
  });
});

test('native Storage quota keeps manual label saves pending until durable success', async t => {
  const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure';
  const existing = [{ ip: '8.8.8.8', label: 'Old alias', note: 'Old note' }];
  for (const mode of ['first create', 'create', 'update']) await t.test(mode, () => {
    const before = mode === 'first create' ? [] : existing;
    const original = JSON.stringify(before); const queue = [];
    const draft = { ip: mode === 'update' ? '8.8.8.8' : '9.9.9.9', label: 'New larger alias', note: 'New larger note' };
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      storageQuota: key.length + original.length + pressureKey.length + 4096,
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096)); }
    });
    let reloaded;
    try {
      drain(queue);
      const form = document.querySelector('#ip-label-form');
      for (const [id, value] of [['address', draft.ip], ['name', draft.label], ['note', draft.note]]) document.querySelector(`#ip-label-${id}`).value = value;
      form.requestSubmit(); drain(queue);
      assert.equal(dom.window.localStorage.getItem(key), original);
      assert.equal(dom.window.localStorage.getItem(pressureKey), 'x'.repeat(4096));
      assert.match(document.querySelector('#ip-label-message').textContent, /저장.*실패/);
      assert.doesNotMatch(document.querySelector('#ip-label-message').textContent, /저장했습니다/);
      for (const [id, value] of [['address', draft.ip], ['name', draft.label], ['note', draft.note]]) assert.equal(document.querySelector(`#ip-label-${id}`).value, value);
      document.querySelector('[data-view-link="diagnostics"]').click();
      document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
      assert.deepEqual([...document.querySelectorAll('#ip-label-rows tr[data-ip]')].map(row => ({
        ip: row.dataset.ip, label: row.querySelector('[data-field="label"]').value, note: row.querySelector('[data-field="note"]').value
      })), before, 'rerender must use committed memory, not the failed candidate');
      const reload = setup(undefined, { url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
        configureWindow(win) { win.localStorage.setItem(key, dom.window.localStorage.getItem(key)); } });
      try { drain(queue); assert.deepEqual(JSON.parse(reload.dom.window.localStorage.getItem(key)), before); }
      finally { reload.app.destroy(); reload.dom.window.close(); }
      dom.window.localStorage.removeItem(pressureKey);
      form.requestSubmit(); drain(queue);
      const expected = mode === 'create' ? [...before, draft] : [draft];
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), expected);
      assert.match(document.querySelector('#ip-label-message').textContent, /저장했습니다/);
      assert.equal(document.querySelector('#ip-label-name').value, '');
      app.destroy();
      reloaded = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } });
      drain(queue);
      assert.deepEqual([...document.querySelectorAll('#ip-label-rows tr[data-ip]')].map(row => row.querySelector('[data-field="label"]').value), expected.map(row => row.label));
    } finally { app.destroy(); reloaded?.destroy(); dom.window.close(); }
  });
});

test('native Storage quota preserves table edit drafts without mutating committed rows', async t => {
  const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure';
  for (const field of ['label', 'note']) await t.test(field, () => {
    const before = labelRows(2); const original = JSON.stringify(before); const queue = [];
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      storageQuota: key.length + original.length + pressureKey.length + 4096,
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096)); }
    });
    let reloaded;
    try {
      drain(queue);
      const row = document.querySelector('#ip-label-rows tr[data-ip]');
      const input = row.querySelector(`[data-field="${field}"]`); const draft = '  larger pending edit  ';
      input.value = draft;
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); drain(queue);
      assert.equal(dom.window.localStorage.getItem(key), original);
      assert.equal(input.value, draft, 'failed edits must not be trimmed or discarded');
      assert.equal(input.isConnected, true);
      assert.match(document.querySelector('#ip-label-message').textContent, /저장.*실패/);
      const address = document.querySelector('#topology-label-address'); address.value = before[0].ip;
      address.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(document.querySelector(`#topology-label-${field === 'label' ? 'name' : 'note'}`).value, before[0][field], 'other consumers see only committed values');
      dom.window.localStorage.removeItem(pressureKey);
      const other = document.querySelectorAll('#ip-label-rows tr[data-ip]')[1].querySelector('[data-field="note"]');
      other.value = 'unrelated successful edit'; other.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      const intermediate = [before[0], { ...before[1], note: other.value }];
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), intermediate, 'a later write must not leak a failed row mutation');
      assert.equal(input.value, draft);
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); drain(queue);
      const expected = [{ ...before[0], [field]: draft.trim() }, intermediate[1]];
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), expected);
      assert.equal(input.value, draft.trim());
      assert.doesNotMatch(document.querySelector('#ip-label-message').textContent, /실패/);
      app.destroy();
      reloaded = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } }); drain(queue);
      assert.equal(document.querySelector(`#ip-label-rows [data-field="${field}"]`).value, draft.trim());
    } finally { app.destroy(); reloaded?.destroy(); dom.window.close(); }
  });
});

test('failed table drafts survive pagination and unrelated committed mutations', async t => {
  const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure';
  for (const field of ['label', 'note']) await t.test(field, () => {
    const before = labelRows(150); const original = JSON.stringify(before); const queue = [];
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      storageQuota: key.length + original.length + pressureKey.length + 4096,
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096)); }
    });
    try {
      drain(queue);
      const draft = '  retained larger unsaved draft  ';
      const input = document.querySelector(`#ip-label-rows tr[data-ip="${before[0].ip}"] [data-field="${field}"]`);
      input.value = draft; input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(dom.window.localStorage.getItem(key), original);
      assert.equal(document.querySelector('#ip-label-next').disabled, false);
      document.querySelector('#ip-label-next').click(); drain(queue);
      document.querySelector('#ip-label-prev').click(); drain(queue);
      const current = () => document.querySelector(`#ip-label-rows tr[data-ip="${before[0].ip}"] [data-field="${field}"]`);
      assert.equal(current().value, draft, 'pagination must not erase a failed edit');
      dom.window.localStorage.removeItem(pressureKey);
      document.querySelector('#ip-label-address').value = '9.9.9.9';
      document.querySelector('#ip-label-name').value = 'Unrelated saved alias';
      document.querySelector('#ip-label-form').requestSubmit(); drain(queue);
      assert.equal(current().value, draft, 'an unrelated successful save must retain the pending draft');
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)).find(row => row.ip === before[0].ip), before[0]);
      document.querySelector('[data-view-link="diagnostics"]').click();
      document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
      assert.equal(current().value, draft, 'view remount must retain the pending draft');
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('native Storage quota rejects table deletion when retained normalization still cannot fit', async t => {
  const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure';
  for (const mode of ['delete button', 'empty label']) await t.test(mode, () => {
    const before = labelRows(12).map(({ ip }) => ({ ip, label: 'x' }));
    const original = JSON.stringify(before); const expected = before.slice(1).map(row => ({ ...row, note: '' }));
    assert.ok(JSON.stringify(expected).length > original.length, 'even deletion can grow a legacy normalized table');
    const queue = [];
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      storageQuota: key.length + original.length + pressureKey.length + 4096,
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096)); }
    });
    let reloaded;
    try {
      drain(queue);
      const row = document.querySelector('#ip-label-rows tr[data-ip]'); const input = row.querySelector('[data-field="label"]');
      const message = document.querySelector('#ip-label-message'); message.textContent = '';
      const remove = () => {
        if (mode === 'delete button') row.querySelector('.mapping-delete').click();
        else { input.value = ''; input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); }
        drain(queue);
      };
      remove();
      assert.equal(dom.window.localStorage.getItem(key), original);
      assert.equal(row.isConnected, true, 'a failed delete must retain its row and retry action');
      assert.deepEqual([...document.querySelectorAll('#ip-label-rows tr[data-ip]')].map(row => row.dataset.ip), before.map(row => row.ip));
      assert.equal(input.value, mode === 'empty label' ? '' : 'x');
      assert.match(message.textContent, /저장.*실패/);
      const address = document.querySelector('#topology-label-address'); address.value = before[0].ip;
      address.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(document.querySelector('#topology-label-name').value, 'x');
      dom.window.localStorage.removeItem(pressureKey);
      remove();
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), expected);
      assert.doesNotMatch(message.textContent, /실패/);
      assert.equal(document.activeElement?.classList.contains('mapping-delete'), true);
      app.destroy();
      reloaded = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } }); drain(queue);
      assert.deepEqual([...document.querySelectorAll('#ip-label-rows tr[data-ip]')].map(row => row.dataset.ip), expected.map(row => row.ip));
    } finally { app.destroy(); reloaded?.destroy(); dom.window.close(); }
  });
});

test('native Storage quota retains failed import selection for a durable retry', async t => {
  const key = 'checknetwork.ip-labels.v1'; const pressureKey = 'quota-pressure';
  for (const format of ['json', 'csv']) await t.test(format, async () => {
    const before = labelRows(2); const original = JSON.stringify(before); const queue = [];
    const incoming = [{ ...before[0], label: 'imported edit', note: 'imported note' }, ...labelRows(1, 2)];
    const text = format === 'json' ? JSON.stringify(incoming) : 'ip,label,note\n' + incoming.map(row => `${row.ip},${row.label},${row.note}`).join('\n');
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      storageQuota: key.length + original.length + pressureKey.length + 4096,
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, original); win.localStorage.setItem(pressureKey, 'x'.repeat(4096)); }
    });
    let reloaded;
    try {
      drain(queue);
      const rows = [...document.querySelectorAll('#ip-label-rows tr[data-ip]')];
      const input = document.querySelector('#ip-label-import');
      const file = new dom.window.File([text], `labels.${format}`); file.text = async () => text;
      // jsdom has no native file picker/Blob.text. Model its selection/reset only;
      // quota enforcement and persistence remain the real native Storage object.
      let selection = [file]; let resets = 0;
      Object.defineProperty(input, 'files', { configurable: true, get: () => selection });
      Object.defineProperty(input, 'value', { configurable: true, get: () => selection.length ? `C:\\fakepath\\${file.name}` : '',
        set(value) { assert.equal(value, ''); resets++; selection = []; } });
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush(); drain(queue);
      assert.equal(dom.window.localStorage.getItem(key), original);
      assert.equal(resets, 0, 'failed import must not clear the file selection');
      assert.equal(input.files[0], file);
      assert.match(document.querySelector('#ip-label-message').textContent, /저장.*실패/);
      assert.doesNotMatch(document.querySelector('#ip-label-message').textContent, /가져왔습니다/);
      assert.deepEqual([...document.querySelectorAll('#ip-label-rows tr[data-ip]')], rows);
      const address = document.querySelector('#topology-label-address'); address.value = before[0].ip;
      address.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(document.querySelector('#topology-label-name').value, before[0].label);
      dom.window.localStorage.removeItem(pressureKey);
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush(); drain(queue);
      const expected = [incoming[0], before[1], incoming[1]];
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), expected);
      assert.equal(resets, 1); assert.equal(input.files.length, 0);
      assert.match(document.querySelector('#ip-label-message').textContent, /^2개 매핑을 가져왔습니다/);
      app.destroy();
      reloaded = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } }); drain(queue);
      assert.deepEqual([...document.querySelectorAll('#ip-label-rows tr[data-ip]')].map(row => row.querySelector('[data-field="label"]').value), expected.map(row => row.label));
    } finally { app.destroy(); reloaded?.destroy(); dom.window.close(); }
  });
});

test('import after storage recovers compares against the recovered map, not the unread fallback', async t => {
  const key = 'checknetwork.ip-labels.v1';
  const before = labelRows(2);
  let unavailable = true, storage;
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels',
    configureWindow(win) {
      storage = win.localStorage; storage.setItem(key, JSON.stringify(before));
      Object.defineProperty(win, 'localStorage', { get() {
        if (unavailable) throw new win.DOMException('blocked read', 'SecurityError');
        return storage;
      } });
    }
  });
  t.after(() => { app.destroy(); dom.window.close(); });
  const file = document.querySelector('#ip-label-import');
  const replacement = { ...before[0], label: 'replacement' };
  const text = JSON.stringify([replacement]);
  Object.defineProperty(file, 'files', { value: [{ name: 'labels.json', size: text.length, text: async () => text }] });
  file.dispatchEvent(new dom.window.Event('change')); await flush();
  assert.deepEqual(JSON.parse(storage.getItem(key)), before);
  unavailable = false;
  document.querySelector('#ip-label-import-retry').click(); await flush();
  assert.deepEqual(JSON.parse(storage.getItem(key)), [replacement, before[1]]);
  assert.equal(document.querySelectorAll('#ip-label-rows tr[data-ip]').length, 2);
  assert.equal(document.querySelector('#ip-label-import-retry').disabled, true);
});

test('storage read exceptions never clear unread labels and saving retries a safe load', async t => {
  const key = 'checknetwork.ip-labels.v1';
  for (const fault of ['getItem', 'localStorage getter']) await t.test(fault, () => {
    const before = labelRows(2); const original = JSON.stringify(before); const queue = [];
    let unavailable = true; let storage; let getItem; const writes = [];
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) {
        storage = win.localStorage; storage.setItem(key, original); storage.setItem('unrelated', 'keep');
        getItem = win.Storage.prototype.getItem; const setItem = win.Storage.prototype.setItem;
        win.Storage.prototype.setItem = function (name, value) { if (this === storage) writes.push(name); return setItem.call(this, name, value); };
        if (fault === 'getItem') win.Storage.prototype.getItem = function (name) {
          if (this === storage && unavailable) throw new win.DOMException('blocked read', 'SecurityError');
          return getItem.call(this, name);
        };
        else Object.defineProperty(win, 'localStorage', { configurable: true, get() {
          if (unavailable) throw new win.DOMException('blocked access', 'SecurityError'); return storage;
        } });
      }
    });
    try {
      drain(queue);
      assert.deepEqual(writes, [], 'an unread value must never be classified as corrupt and rewritten');
      assert.equal(getItem.call(storage, key), original);
      assert.match(document.querySelector('#ip-label-message').textContent, /읽.*실패/);
      const draft = { ip: '8.8.8.8', label: 'new after recovery', note: '' };
      document.querySelector('#ip-label-address').value = draft.ip; document.querySelector('#ip-label-name').value = draft.label;
      document.querySelector('#ip-label-form').requestSubmit(); drain(queue);
      assert.deepEqual(writes, []); assert.equal(getItem.call(storage, key), original);
      assert.match(document.querySelector('#ip-label-message').textContent, /저장.*실패/);
      assert.equal(document.querySelector('#ip-label-name').value, draft.label);
      unavailable = false;
      document.querySelector('#ip-label-form').requestSubmit(); drain(queue);
      assert.deepEqual(JSON.parse(storage.getItem(key)), [draft, ...before], 'recovery must merge against previously unread persisted keys in canonical IP order');
      assert.equal(storage.getItem('unrelated'), 'keep');
      assert.match(document.querySelector('#ip-label-message').textContent, /저장했습니다/);
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('storage exception controls preserve ordinary shrinking deletes and allow retry', async t => {
  const key = 'checknetwork.ip-labels.v1';
  for (const fault of ['setItem', 'localStorage getter']) for (const surface of ['table', 'graph']) await t.test(`${fault} / ${surface}`, () => {
    const before = labelRows(2); const original = JSON.stringify(before); const queue = [];
    let blocked = false; let storage;
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) {
        storage = win.localStorage; storage.setItem(key, original);
        if (fault === 'setItem') {
          const setItem = win.Storage.prototype.setItem;
          win.Storage.prototype.setItem = function (name, value) {
            if (this === storage && blocked) throw new win.DOMException('blocked write', 'SecurityError');
            return setItem.call(this, name, value);
          };
        } else Object.defineProperty(win, 'localStorage', { configurable: true, get() {
          if (blocked) throw new win.DOMException('blocked access', 'SecurityError'); return storage;
        } });
      }
    });
    try {
      drain(queue);
      const row = document.querySelector('#ip-label-rows tr[data-ip]');
      const address = document.querySelector('#topology-label-address'); address.value = before[0].ip;
      address.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      const button = surface === 'table' ? row.querySelector('.mapping-delete') : document.querySelector('#topology-label-delete');
      const message = document.querySelector(surface === 'table' ? '#ip-label-message' : '#topology-label-message');
      blocked = true; button.click(); drain(queue);
      assert.equal(storage.getItem(key), original); assert.equal(row.isConnected, true);
      assert.match(message.textContent, /저장.*실패/);
      assert.equal(document.querySelector('#topology-label-name').value, before[0].label);
      blocked = false; button.click(); drain(queue);
      assert.deepEqual(JSON.parse(storage.getItem(key)), before.slice(1));
      assert.match(message.textContent, /삭제했습니다/);
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('malformed stored-label controls remain distinct from persistence failure', async t => {
  for (const original of ['{bad json', '{"not":"rows"}']) await t.test(original, () => {
    const key = 'checknetwork.ip-labels.v1';
    const { dom, app, document } = setup(undefined, { url: 'https://labels.example/#ip-labels',
      configureWindow(win) { win.localStorage.setItem(key, original); } });
    try {
      assert.equal(dom.window.localStorage.getItem(key), '[]');
      assert.match(document.querySelector('#ip-label-message').textContent, /1개는 유효하지 않아/);
      assert.doesNotMatch(document.querySelector('#ip-label-message').textContent, /실패/);
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('label file imports preserve every existing key and account only for incoming omissions', async t => {
  const key = 'checknetwork.ip-labels.v1';
  const low = { ip: '1.1.1.1', label: 'new low', note: '' };
  const high = { ip: '192.0.2.1', label: 'new high', note: '' };
  const update = { ip: '10.0.1.243', label: 'updated existing', note: 'updated note' };
  const cases = [
    { name: 'low-sorting new key at capacity', count: 500, incoming: [low], accepted: [], omitted: 1 },
    { name: 'high-sorting new key at capacity', count: 500, incoming: [high], accepted: [], omitted: 1 },
    { name: 'existing key update at capacity', count: 500, incoming: [update], accepted: [update], omitted: 0 },
    { name: 'batch crossing capacity', count: 499, incoming: [high, low], accepted: [low], omitted: 1 },
    { name: 'duplicates and invalid rows', count: 500, incoming: [low, update, { ...update, label: 'last wins' }, { ip: 'not-an-ip', label: 'invalid' }], accepted: [{ ...update, label: 'last wins' }], omitted: 2, invalid: 1 },
    { name: 'existing update after 500 new keys', count: 500, incoming: [...labelRows(500).map(row => ({ ...row, ip: row.ip.replace(/^10\./, '1.') })), update], accepted: [update], omitted: 500 }
  ];
  for (const scenario of cases) await t.test(scenario.name, async () => {
    const existing = labelRows(scenario.count); const queue = [];
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels',
      scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) { win.localStorage.setItem(key, JSON.stringify(existing)); }
    });
    try {
      drain(queue);
      const text = JSON.stringify(scenario.incoming);
      const file = new dom.window.File([text], 'labels.json', { type: 'application/json' });
      // jsdom File lacks Blob.text; the native input/change and app parser remain real.
      file.text = async () => text;
      const input = document.querySelector('#ip-label-import');
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      await flush(); drain(queue);
      const persisted = JSON.parse(dom.window.localStorage.getItem(key));
      const actual = new Map(persisted.map(row => [row.ip, row]));
      const expected = new Map(existing.map(row => [row.ip, row]));
      for (const row of scenario.accepted) expected.set(row.ip, row);
      assert.deepEqual(actual, expected, 'the entire persisted keyset and values must match, not just its size');
      assert.equal(document.querySelector('#ip-label-message').textContent,
        `${scenario.accepted.length}개 매핑을 가져왔습니다. ${scenario.invalid || 0}개 행은 유효하지 않아 제외했고 ${scenario.omitted}개 행은 한도를 초과하거나 중복되어 생략했습니다.`);
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('label startup does not consume hidden DOM needed for 20 diagnostic targets', () => {
  const queue = [];
  const { dom, app, document } = setup(undefined, {
    scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(labelRows(500))); }
  });
  try {
    drain(queue); // Reproduce the real browser's completed startup microtasks.
    for (let index = 4; index < 20; index++) document.querySelector('#add-target').click();
    assert.equal(document.querySelector('#targets').children.length, 20, 'hidden labels must not block supported target admission');
    assert.equal(document.querySelector('#ip-label-rows').childElementCount, 0);
    document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
    assert.equal(document.querySelector('#ip-labels-view').dataset.state, 'ready');
    assert.ok(document.querySelectorAll('#ip-label-rows tr[data-ip]').length > 0);
    assert.ok(document.querySelectorAll('*').length <= 1200);
  } finally { app.destroy(); dom.window.close(); }
});

test('destroy releases complete and partial label DOM before cross-view recreation', async t => {
  for (const view of ['diagnostics', 'topology', 'geo-map']) for (const complete of [false, true]) {
    await t.test(`${view} after ${complete ? 'complete' : 'partial'} render`, () => {
      const queue = [];
      const { dom, app: first, document } = setup(undefined, {
        url: 'https://labels.example/#ip-labels',
        scheduleLabelRender(callback) { queue.push(callback); return callback; },
        configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(labelRows(500))); }
      });
      let second;
      try {
        if (complete) drain(queue);
        else while (!document.querySelector('#ip-label-rows').childElementCount) queue.shift()();
        assert.ok(document.querySelector('#ip-label-rows').childElementCount > 0);
        first.destroy();
        assert.equal(document.querySelector('#ip-label-rows').childElementCount, 0);
        assert.equal(document.querySelector('#ip-labels-view').getAttribute('aria-busy'), 'false');
        dom.window.history.replaceState(null, '', `#${view}`);
        second = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } });
        drain(queue); // Includes stale callbacks from the predecessor.
        assert.equal(document.querySelector('#ip-label-rows').childElementCount, 0);
        document.querySelector('[data-view-link="diagnostics"]').click();
        for (let index = 4; index < 20; index++) document.querySelector('#add-target').click();
        assert.equal(document.querySelector('#targets').children.length, 20);
        assert.ok(document.querySelectorAll('*').length <= 1200);
      } finally { first.destroy(); second?.destroy(); dom.window.close(); }
    });
  }
});

test('destroy never removes label DOM claimed by a successor', () => {
  const queue = [];
  const { dom, app: first, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels',
    scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) { win.localStorage.setItem('checknetwork.ip-labels.v1', JSON.stringify(labelRows(500))); }
  });
  let second;
  try {
    drain(queue);
    second = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } });
    drain(queue);
    const rows = [...document.querySelector('#ip-label-rows').children];
    assert.ok(rows.length > 0);
    const rowElements = rows[0].querySelectorAll('*').length + 1;
    const baseElements = document.querySelectorAll('*').length - rows.length * rowElements;
    assert.equal(rows.length, Math.min(LABEL_PAGE, Math.floor((MAX_DOCUMENT_ELEMENTS - baseElements) / rowElements)));
    assert.ok(document.querySelectorAll('*').length <= MAX_DOCUMENT_ELEMENTS);
    first.destroy(); drain(queue);
    assert.deepEqual([...document.querySelector('#ip-label-rows').children], rows);
    second.destroy();
    assert.equal(document.querySelector('#ip-label-rows').childElementCount, 0);
  } finally { first.destroy(); second?.destroy(); dom.window.close(); }
});

test('label pagination remains reachable and editable across supported target and label counts', async t => {
  for (const targets of [1, 4, 20]) for (const count of [0, 100, 500]) {
    await t.test(`${targets} targets / ${count} labels`, () => {
      const queue = []; const chunks = []; let peak = 0;
      const key = 'checknetwork.ip-labels.v1';
      const seeded = labelRows(count);
      const { dom, app, document } = setup(undefined, {
        scheduleLabelRender(callback) { queue.push(callback); return callback; },
        configureWindow(win) {
          win.localStorage.setItem(key, JSON.stringify(seeded));
          const append = win.Element.prototype.append;
          win.Element.prototype.append = function (...nodes) {
            if (this.id === 'ip-label-rows') {
              const cost = nodes.reduce((sum, node) => sum + (node.nodeType === 1 ? 1 : 0) + (node.querySelectorAll?.('*').length || 0), 0);
              chunks.push(cost);
              assert.ok(cost <= 100, `chunk ${cost} exceeds 100 elements`);
              assert.ok(win.document.querySelectorAll('*').length + cost <= 1200);
            }
            return append.apply(this, nodes);
          };
        }
      });
      const observe = () => {
        peak = Math.max(peak, document.querySelectorAll('*').length);
        assert.ok(peak <= 1200, `document peak ${peak}`);
      };
      const drainObserved = () => { while (queue.length) { queue.shift()(); observe(); } };
      const pageRows = () => [...document.querySelectorAll('#ip-label-rows tr[data-ip]')];
      const ready = () => {
        drainObserved(); observe();
        assert.equal(document.querySelector('#ip-labels-view').dataset.state, 'ready');
        assert.equal(document.querySelector('#ip-labels-view').getAttribute('aria-busy'), 'false');
        assert.ok(pageRows().length <= 100);
        if (count) assert.ok(pageRows().length > 0, 'a supported nonempty table must remain usable');
      };
      try {
        drainObserved(); // Complete initial microtasks before configuring the form.
        while (document.querySelector('#targets').children.length > targets) document.querySelector('#targets .icon-button').click();
        while (document.querySelector('#targets').children.length < targets) document.querySelector('#add-target').click();
        assert.equal(document.querySelector('#targets').children.length, targets);
        document.querySelector('[data-view-link="ip-labels"]').click(); ready();
        const pages = []; const statuses = [];
        for (let guard = 0; ; guard++) {
          assert.ok(guard < 500, 'pagination must terminate');
          pages.push(pageRows().map(row => row.dataset.ip));
          statuses.push(document.querySelector('#ip-label-page-status').textContent);
          if (document.querySelector('#ip-label-next').disabled) break;
          const next = document.querySelector('#ip-label-next'); next.focus(); next.click(); ready();
          assert.equal(document.activeElement, next);
        }
        assert.deepEqual(pages.flat(), seeded.map(row => row.ip), 'all labels reached exactly once in deterministic order');
        for (let index = pages.length - 1; index >= 0; index--) {
          assert.deepEqual(pageRows().map(row => row.dataset.ip), pages[index]);
          assert.equal(document.querySelector('#ip-label-page-status').textContent, statuses[index]);
          if (index) { document.querySelector('#ip-label-prev').click(); ready(); }
        }
        assert.equal(document.querySelector('#ip-label-prev').disabled, true);
        // Edit and delete on the last page, including a possibly short page.
        while (!document.querySelector('#ip-label-next').disabled) { document.querySelector('#ip-label-next').click(); ready(); }
        if (count) {
          const row = pageRows().at(-1); const ip = row.dataset.ip;
          for (const field of ['label', 'note']) {
            const input = row.querySelector(`[data-field="${field}"]`); input.value = `edited ${field}`;
            input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
          }
          const edited = JSON.parse(dom.window.localStorage.getItem(key)).find(value => value.ip === ip);
          assert.deepEqual(edited, { ip, label: 'edited label', note: 'edited note' });
          row.querySelector('.mapping-delete').click(); ready();
          assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), seeded.filter(value => value.ip !== ip));
          assert.equal(document.activeElement?.classList.contains('mapping-delete'), true);
        } else {
          assert.match(document.querySelector('#ip-label-rows').textContent, /등록된 IP 라벨이 없습니다/);
          assert.equal(document.querySelector('#ip-label-next').disabled, true);
        }
        t.diagnostic(`${targets} targets / ${count} labels: pages=${pages.length}, peak=${peak}, maxChunk=${Math.max(...chunks)}`);
      } finally { app.destroy(); dom.window.close(); }
    });
  }
});

test('topology textarea ignores blank separators before real-target admission', async t => {
  const twenty = Array.from({ length: 20 }, (_, index) => `target-${index}.example`);
  const cases = [
    { name: 'terminal LF', text: 'example.com\n', addresses: ['example.com'] },
    { name: 'terminal CRLF', text: 'example.com\r\n', addresses: ['example.com'] },
    { name: 'whitespace blank lines', text: '\n  \t\n example.com \n \t\n', addresses: ['example.com'] },
    { name: 'commas and newlines', text: ', example.com,\r\n, other.example,,\n', addresses: ['example.com', 'other.example'] },
    { name: 'deduplicate real addresses', text: 'example.com,\nexample.com,\n', addresses: ['example.com'] },
    { name: '20 real targets with many blanks', text: `${twenty.join(',\r\n, \n')}\n`, addresses: twenty },
    { name: '21 real targets', text: `${[...twenty, 'extra.example'].join('\n')}\n`, addresses: null },
    { name: '21 duplicate real targets still exceed admission', text: `${Array(21).fill('example.com').join(',\n')},`, addresses: null },
    { name: 'only blank separators', text: ',\r\n, \t\n,', addresses: null },
    { name: 'empty input', text: '', addresses: null },
    { name: 'oversized address is not weakened', text: `${'x'.repeat(4097)}\n`, addresses: null }
  ];
  for (const scenario of cases) await t.test(scenario.name, async () => {
    const posts = [];
    const { dom, app, document } = setup(async (_url, init) => {
      posts.push(JSON.parse(init.body));
      return response('{}', 400);
    }, { url: 'https://topology.example/#topology' });
    try {
      const textarea = document.querySelector('#topology-targets'); textarea.value = scenario.text;
      textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      // Native submit button exercises the real form handler and request builder.
      document.querySelector('#run-topology').click(); await flush();
      assert.equal(posts.length, scenario.addresses ? 1 : 0, 'only admitted real targets may cause a POST');
      if (scenario.addresses) {
        assert.deepEqual(posts[0].targets.map(target => target.address), scenario.addresses);
        assert.ok(posts[0].targets.every(target => target.kind === 'traceroute'));
        assert.equal(posts[0].topology_mode, 'compact');
      } else if (scenario.text) {
        assert.match(document.querySelector('#topology-error').textContent, /invalid topology address|exceeds limit 20/);
      }
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('explicit edit retry atomically merges only retained fields into current committed rows', () => {
  const key = 'checknetwork.ip-labels.v1'; const before = labelRows(150); const queue = [];
  let blocked = false; let writes = 0;
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) {
      win.localStorage.setItem(key, JSON.stringify(before));
      const setItem = win.Storage.prototype.setItem;
      win.Storage.prototype.setItem = function (name, value) {
        if (name === key) { writes++; if (blocked) throw new win.DOMException('blocked write', 'SecurityError'); }
        return setItem.call(this, name, value);
      };
    }
  });
  try {
    drain(queue);
    const retry = document.querySelector('#ip-label-edit-retry');
    assert.ok(retry); assert.equal(retry.tagName, 'BUTTON'); assert.equal(retry.type, 'button');
    const input = (index, field) => document.querySelector(`#ip-label-rows tr[data-ip="${before[index].ip}"] [data-field="${field}"]`);
    const change = (index, field, value) => { input(index, field).value = value; input(index, field).dispatchEvent(new dom.window.Event('change', { bubbles: true })); };
    blocked = true;
    change(0, 'label', '  failed label  '); change(0, 'note', '  failed note  '); change(1, 'label', '  other failed label  ');
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), before);
    const failedWrites = writes; retry.click();
    assert.equal(writes, failedWrites + 1, 'one transaction covers the whole draft set');
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), before);
    assert.equal(input(0, 'label').value, '  failed label  ');
    blocked = false;
    change(0, 'note', 'new committed note'); // Retire only the note draft, not the label draft.
    document.querySelector('#ip-label-next').click(); drain(queue);
    document.querySelector('#ip-label-prev').click(); drain(queue);
    assert.equal(input(0, 'label').value, '  failed label  ');
    assert.equal(input(0, 'note').value, 'new committed note');
    const committed = [...before]; committed[0] = { ...before[0], note: 'new committed note' };
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), committed);
    const successfulWrites = writes; retry.focus(); retry.click(); drain(queue);
    assert.equal(writes, successfulWrites + 1);
    committed[0] = { ...committed[0], label: 'failed label' }; committed[1] = { ...before[1], label: 'other failed label' };
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), committed);
    assert.equal(input(0, 'label').value, 'failed label');
    assert.equal(retry.disabled, true);
    assert.equal(document.activeElement, document.querySelector('#ip-label-title'));
    assert.ok(document.querySelectorAll('*').length <= MAX_DOCUMENT_ELEMENTS);
  } finally { app.destroy(); dom.window.close(); }
});

test('explicit full-row replacement and deletion retire drafts without resurrecting a deleted key', async () => {
  const key = 'checknetwork.ip-labels.v1'; const before = labelRows(6); const queue = [];
  let blocked = false;
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) {
      win.localStorage.setItem(key, JSON.stringify(before));
      const setItem = win.Storage.prototype.setItem;
      win.Storage.prototype.setItem = function (name, value) {
        if (name === key && blocked) throw new win.DOMException('blocked write', 'SecurityError');
        return setItem.call(this, name, value);
      };
    }
  });
  try {
    drain(queue); blocked = true;
    for (const row of document.querySelectorAll('#ip-label-rows tr[data-ip]')) {
      const input = row.querySelector('[data-field="label"]'); input.value = '  pending old label  ';
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    }
    blocked = false;
    document.querySelector('#ip-label-address').value = before[0].ip;
    document.querySelector('#ip-label-name').value = 'explicit replacement';
    document.querySelector('#ip-label-form').requestSubmit(); drain(queue);
    document.querySelector(`#ip-label-rows tr[data-ip="${before[1].ip}"] .mapping-delete`).click(); drain(queue);
    const address = document.querySelector('#topology-label-address'); address.value = before[2].ip;
    address.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    document.querySelector('#topology-label-delete').click(); drain(queue);
    address.value = before[3].ip; address.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    document.querySelector('#topology-label-name').value = 'explicit graph replacement';
    document.querySelector('#topology-label-form').requestSubmit(); drain(queue);
    const imported = { ...before[4], label: 'explicit import replacement' }; const text = JSON.stringify([imported]);
    const file = new dom.window.File([text], 'replacement.json'); file.text = async () => text;
    const input = document.querySelector('#ip-label-import'); Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush(); drain(queue);
    document.querySelector('#ip-label-edit-retry').click(); drain(queue);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [
      { ...before[0], label: 'explicit replacement', note: '' }, { ...before[3], label: 'explicit graph replacement' },
      imported, { ...before[5], label: 'pending old label' }
    ]);
  } finally { app.destroy(); dom.window.close(); }
});

test('failed table drafts preserve admitted raw whitespace and reject values beyond code-point field bounds', () => {
  const key = 'checknetwork.ip-labels.v1'; const before = labelRows(1); const queue = [];
  let blocked = false; let writes = 0;
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) {
      win.localStorage.setItem(key, JSON.stringify(before));
      const setItem = win.Storage.prototype.setItem;
      win.Storage.prototype.setItem = function (name, value) {
        if (name === key) { writes++; if (blocked) throw new win.DOMException('blocked write', 'SecurityError'); }
        return setItem.call(this, name, value);
      };
    }
  });
  try {
    drain(queue); blocked = true;
    for (const [field, limit] of [['label', LABEL], ['note', NOTE]]) {
      const input = document.querySelector(`#ip-label-rows [data-field="${field}"]`);
      input.value = ' ' + 'x'.repeat(limit - 2) + ' ';
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      const count = writes;
      input.value = 'y'.repeat(limit + 1); input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(writes, count, 'reject oversized raw drafts before persistence or retention');
    }
    document.querySelector('[data-view-link="diagnostics"]').click();
    document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
    for (const [field, limit] of [['label', LABEL], ['note', NOTE]]) {
      assert.equal(document.querySelector(`#ip-label-rows [data-field="${field}"]`).value, ' ' + 'x'.repeat(limit - 2) + ' ');
    }
    blocked = false; document.querySelector('#ip-label-edit-retry').click(); drain(queue);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [{ ...before[0], label: 'x'.repeat(LABEL - 2), note: 'x'.repeat(NOTE - 2) }]);
  } finally { app.destroy(); dom.window.close(); }
});

test('imported Unicode table fields retain their code-point contract through save failure and retry', async t => {
  for (const [field, limit] of [['label', LABEL], ['note', NOTE]]) await t.test(field, async () => {
    const key = 'checknetwork.ip-labels.v1'; const queue = [];
    let blocked = false; let refused = 0;
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) {
        const setItem = win.Storage.prototype.setItem;
        win.Storage.prototype.setItem = function (name, value) {
          if (name === key && blocked) { refused++; throw new win.DOMException('blocked write', 'SecurityError'); }
          return setItem.call(this, name, value);
        };
      }
    });
    try {
      const original = { ip: '8.8.8.8', label: 'Imported alias', note: '', [field]: '🙂'.repeat(limit) };
      const text = JSON.stringify([original]); const file = new dom.window.File([text], 'unicode.json');
      file.text = async () => text;
      const input = document.querySelector('#ip-label-import');
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush(); drain(queue);
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [original]);
      const selector = `#ip-label-rows [data-field="${field}"]`;
      const shorter = '🙂'.repeat(limit - 1);
      document.querySelector(selector).value = shorter;
      document.querySelector(selector).dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(JSON.parse(dom.window.localStorage.getItem(key))[0][field], shorter, 'editing accepted Unicode must not impose a narrower UTF-16 limit');
      blocked = true;
      const draft = '🙂'.repeat(limit - 2);
      document.querySelector(selector).value = draft;
      document.querySelector(selector).dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      assert.equal(refused, 1, 'the admitted Unicode edit must reach persistence');
      assert.match(document.querySelector('#ip-label-message').textContent, /저장.*실패/);
      assert.equal(JSON.parse(dom.window.localStorage.getItem(key))[0][field], shorter);
      document.querySelector('[data-view-link="diagnostics"]').click();
      document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
      assert.equal(document.querySelector(selector).value, draft);
      assert.equal(document.querySelector('#ip-label-edit-retry').disabled, false);
      blocked = false; document.querySelector('#ip-label-edit-retry').click(); drain(queue);
      assert.equal(JSON.parse(dom.window.localStorage.getItem(key))[0][field], draft);
      assert.equal(document.querySelector('#ip-label-edit-retry').disabled, true);
    } finally { app.destroy(); dom.window.close(); }
  });
});

test('explicit import retry reuses one bounded file without a synthetic change and blocks reentrant reads', async () => {
  const key = 'checknetwork.ip-labels.v1'; const before = labelRows(1); const queue = [];
  let blocked = false;
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) {
      win.localStorage.setItem(key, JSON.stringify(before)); const setItem = win.Storage.prototype.setItem;
      win.Storage.prototype.setItem = function (name, value) {
        if (name === key && blocked) throw new win.DOMException('blocked write', 'SecurityError');
        return setItem.call(this, name, value);
      };
    }
  });
  try {
    drain(queue); blocked = true;
    const input = document.querySelector('#ip-label-import'); const retry = document.querySelector('#ip-label-import-retry');
    assert.ok(retry); assert.equal(retry.tagName, 'BUTTON'); assert.equal(retry.type, 'button');
    const incoming = labelRows(1, 1); const text = JSON.stringify(incoming);
    const file = new dom.window.File([text], 'labels.json');
    let reads = 0; let release; let changes = 0; let resets = 0; let selection = [file];
    file.text = () => {
      reads++;
      // Dispatch bypasses native disabled-button behavior to exercise the owner lock.
      retry.dispatchEvent(new dom.window.Event('click'));
      return reads === 1 ? Promise.resolve(text) : new Promise(resolve => { release = resolve; });
    };
    Object.defineProperty(input, 'files', { configurable: true, get: () => selection });
    Object.defineProperty(input, 'value', { configurable: true, get: () => selection.length ? 'selected' : '', set(value) { assert.equal(value, ''); resets++; selection = []; } });
    input.addEventListener('change', () => changes++);
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush(); drain(queue);
    assert.equal(reads, 1); assert.equal(resets, 0); assert.equal(retry.disabled, false);
    blocked = false; retry.focus(); retry.click(); retry.dispatchEvent(new dom.window.Event('click'));
    assert.equal(reads, 2); assert.equal(retry.disabled, true);
    // A save while the retry reads the file must not be overwritten by an old snapshot.
    document.querySelector('#ip-label-address').value = '9.9.9.9'; document.querySelector('#ip-label-name').value = 'concurrent save';
    document.querySelector('#ip-label-form').requestSubmit(); drain(queue);
    release(text); await flush(); drain(queue);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [{ ip: '9.9.9.9', label: 'concurrent save', note: '' }, ...before, ...incoming]);
    assert.equal(reads, 2); assert.equal(changes, 1); assert.equal(resets, 1); assert.equal(retry.disabled, true);
  } finally { app.destroy(); dom.window.close(); }
});

test('import replacement and destruction fence pending retry completion and oversized file retention', async t => {
  for (const action of ['replacement', 'oversized replacement', 'destroy', 'successor']) await t.test(action, async () => {
    const key = 'checknetwork.ip-labels.v1'; const before = labelRows(1); const queue = [];
    let blocked = false;
    const { dom, app, document } = setup(undefined, {
      url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
      configureWindow(win) {
        win.localStorage.setItem(key, JSON.stringify(before)); const setItem = win.Storage.prototype.setItem;
        win.Storage.prototype.setItem = function (name, value) {
          if (name === key && blocked) throw new win.DOMException('blocked write', 'SecurityError');
          return setItem.call(this, name, value);
        };
      }
    });
    let successor;
    try {
      drain(queue); blocked = true;
      const input = document.querySelector('#ip-label-import'); const retry = document.querySelector('#ip-label-import-retry');
      const staleText = JSON.stringify(labelRows(1, 1)); const stale = new dom.window.File([staleText], 'old.json');
      let reads = 0; let release; let selection = [stale]; let resets = 0;
      stale.text = () => ++reads === 1 ? Promise.resolve(staleText) : new Promise(resolve => { release = resolve; });
      Object.defineProperty(input, 'files', { configurable: true, get: () => selection });
      Object.defineProperty(input, 'value', { configurable: true, get: () => selection.length ? 'selected' : '', set(value) { assert.equal(value, ''); resets++; selection = []; } });
      input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush();
      blocked = false; retry.click(); assert.equal(reads, 2);
      const fresh = labelRows(1, 2); const freshText = JSON.stringify(fresh);
      if (action === 'destroy' || action === 'successor') {
        if (action === 'destroy') app.destroy();
        successor = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } });
      } else {
        const file = new dom.window.File([action === 'replacement' ? freshText : 'x'.repeat(LABEL_FILE + 1)], 'new.json');
        file.text = async () => { assert.equal(action, 'replacement', 'oversized files are rejected before text()'); return freshText; };
        selection = [file]; input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush();
      }
      drain(queue);
      const message = document.querySelector('#ip-label-message').textContent; const beforeResets = resets;
      release(staleText); await flush(); drain(queue);
      assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), action === 'replacement' ? [...before, ...fresh] : before);
      assert.equal(document.querySelector('#ip-label-message').textContent, message);
      assert.equal(resets, beforeResets, 'stale completion must not clear a successor selection');
      assert.equal(retry.disabled, true);
    } finally { app.destroy(); successor?.destroy(); dom.window.close(); }
  });
});

test('a post-commit render exception reports persisted truth and retires successful import retry state', async () => {
  const key = 'checknetwork.ip-labels.v1'; const before = labelRows(1); const queue = []; let failRender = false;
  const { dom, app, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels',
    scheduleLabelRender(callback) { if (failRender) throw new Error('render fault'); queue.push(callback); return callback; },
    configureWindow(win) { win.localStorage.setItem(key, JSON.stringify(before)); }
  });
  try {
    drain(queue);
    const incoming = labelRows(1, 1); const text = JSON.stringify(incoming); const file = new dom.window.File([text], 'labels.json'); file.text = async () => text;
    const input = document.querySelector('#ip-label-import'); let selection = [file]; let resets = 0;
    Object.defineProperty(input, 'files', { configurable: true, get: () => selection });
    Object.defineProperty(input, 'value', { configurable: true, get: () => selection.length ? 'selected' : '', set(value) { assert.equal(value, ''); resets++; selection = []; } });
    failRender = true; input.dispatchEvent(new dom.window.Event('change', { bubbles: true })); await flush();
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [...before, ...incoming]);
    assert.equal(resets, 1); assert.equal(document.querySelector('#ip-label-import-retry').disabled, true);
    assert.match(document.querySelector('#ip-label-message').textContent, /저장.*화면/);
    assert.doesNotMatch(document.querySelector('#ip-label-message').textContent, /라벨 저장에 실패|파일을 가져오지 못/);
    failRender = false;
    document.querySelector('[data-view-link="diagnostics"]').click(); document.querySelector('[data-view-link="ip-labels"]').click(); drain(queue);
    assert.equal(document.querySelectorAll('#ip-label-rows tr[data-ip]').length, 2);
  } finally { app.destroy(); dom.window.close(); }
});

test('failed table drafts and retry controls are retired by their owner only', () => {
  const key = 'checknetwork.ip-labels.v1'; const before = labelRows(1); const queue = [];
  let blocked = false;
  const { dom, app: first, document } = setup(undefined, {
    url: 'https://labels.example/#ip-labels', scheduleLabelRender(callback) { queue.push(callback); return callback; },
    configureWindow(win) {
      win.localStorage.setItem(key, JSON.stringify(before)); const setItem = win.Storage.prototype.setItem;
      win.Storage.prototype.setItem = function (name, value) {
        if (name === key && blocked) throw new win.DOMException('blocked write', 'SecurityError');
        return setItem.call(this, name, value);
      };
    }
  });
  let second; let third;
  try {
    drain(queue); blocked = true;
    const oldInput = document.querySelector('#ip-label-rows [data-field="label"]'); oldInput.value = 'old owner draft';
    oldInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    second = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } }); drain(queue);
    const retry = document.querySelector('#ip-label-edit-retry'); assert.equal(retry.disabled, true);
    assert.equal(document.querySelector('#ip-label-rows [data-field="label"]').value, before[0].label);
    const note = document.querySelector('#ip-label-rows [data-field="note"]'); note.value = 'new owner draft';
    note.dispatchEvent(new dom.window.Event('change', { bubbles: true })); assert.equal(retry.disabled, false);
    first.destroy(); drain(queue); assert.equal(retry.disabled, false, 'destroying a predecessor must not disable successor actions');
    blocked = false; oldInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    retry.click(); drain(queue);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [{ ...before[0], note: 'new owner draft' }]);
    blocked = true; const input = document.querySelector('#ip-label-rows [data-field="label"]'); input.value = '';
    input.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    assert.equal(retry.disabled, false);
    second.destroy(); blocked = false;
    third = createApp({ document, window: dom.window, scheduleLabelRender(callback) { queue.push(callback); return callback; } }); drain(queue);
    retry.dispatchEvent(new dom.window.Event('click'));
    assert.equal(retry.disabled, true);
    assert.deepEqual(JSON.parse(dom.window.localStorage.getItem(key)), [{ ...before[0], note: 'new owner draft' }]);
  } finally { first.destroy(); second?.destroy(); third?.destroy(); dom.window.close(); }
});
