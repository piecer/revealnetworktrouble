// Real Chromium native Storage/constraint event acceptance; no diagnostic traffic.
// PLAYWRIGHT_PATH=/path/to/playwright node frontend/label-storage.browser.cjs NEW_OUTPUT
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const root = __dirname;
const output = process.argv[2];
if (!output) throw new Error('a new evidence output directory is required');
fs.mkdirSync(output, { recursive: false });
const key = 'checknetwork.ip-labels.v1';
const ballast = 'checknetwork.test-only-quota-ballast';
const receipt = { passed: false, cases: [], errors: [], provenance: 'actual app modules and native Chromium Storage; owned static origin, no API requests' };
const sourcePaths = ['app.js', 'index.html', 'label-integrity.test.js', 'dom.test.js', 'label-storage.browser.cjs'];
const sourceHashes = () => Object.fromEntries(sourcePaths.map(name => [name,
  crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
receipt.source_sha256 = sourceHashes();
const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://local').pathname;
  if (name === '/seed') { res.setHeader('Content-Type', 'text/html'); res.end('<!doctype html><title>Owned storage seed</title>'); return; }
  const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
  if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
  res.end(fs.readFileSync(file));
});
(async () => {
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true });
    receipt.browser = browser.version();
    receipt.app_sha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, 'app.js'))).digest('hex');
    const existing = { ip: '8.8.8.8', label: 'Existing alias', note: '' };
    // Await the write queued by the preceding native event, including a failed
    // attempt where the stored value must stay unchanged.
    const settled = page => page.evaluate(key => navigator.locks.request(key, () => {}), key);
    async function pageFor(rows, beforeLoad) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      page.on('pageerror', error => receipt.errors.push(error.message));
      await page.route('**/api/**', route => { receipt.errors.push('unexpected API request'); return route.abort(); });
      await page.goto(base + '/seed');
      await page.evaluate(({ key, rows }) => localStorage.setItem(key, JSON.stringify(rows)), { key, rows });
      if (beforeLoad) await fillQuota(page);
      await page.goto(base + '/#ip-labels');
      await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
      await settled(page);
      return page;
    }
    async function fillQuota(page) {
      const result = await page.evaluate(ballast => {
        let low = 0, high = 8 * 1024 * 1024, quota = false;
        while (low < high) {
          const mid = Math.ceil((low + high) / 2);
          try { localStorage.setItem(ballast, 'x'.repeat(mid)); low = mid; }
          catch (error) { if (error.name !== 'QuotaExceededError') throw error; quota = true; high = mid - 1; }
        }
        localStorage.setItem(ballast, 'x'.repeat(low));
        return { quota, units: low };
      }, ballast);
      assert.equal(result.quota, true, 'must exercise native quota, not a mocked successful write');
      return result;
    }
    const stored = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), key);
    const freeQuota = page => page.evaluate(ballast => localStorage.removeItem(ballast), ballast);
    async function run(name, body) {
      const record = { name, passed: false }; receipt.cases.push(record);
      try { await body(record); record.passed = true; }
      catch (error) { record.error = String(error.stack || error); }
    }
    await run('bootstrap-normalization-preserves-original', async () => {
      const original = [{ ip: existing.ip, label: existing.label }];
      const page = await pageFor(original, true);
      try {
        assert.deepEqual(await stored(page), original);
        assert.match(await page.locator('#ip-label-message').innerText(), /저장에 실패/);
        assert.equal(await page.locator('#ip-label-rows tr[data-ip]').count(), 1);
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.deepEqual(await stored(page), original);
      } finally { await page.close(); }
    });
    await run('manual-failure-retains-input-and-retries', async () => {
      const page = await pageFor([existing]);
      try {
        await fillQuota(page);
        await page.locator('#ip-label-address').fill('9.9.9.9');
        await page.locator('#ip-label-name').fill('New alias');
        await page.locator('#ip-label-form button[type="submit"]').click();
        await settled(page);
        assert.match(await page.locator('#ip-label-message').innerText(), /저장에 실패/);
        assert.equal(await page.locator('#ip-label-name').inputValue(), 'New alias');
        assert.deepEqual(await stored(page), [existing]);
        await freeQuota(page);
        await page.locator('#ip-label-form button[type="submit"]').click();
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).length === 2, key);
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal((await stored(page)).length, 2);
      } finally { await page.close(); }
    });
    await run('table-retained-value-explicit-retry', async () => {
      const page = await pageFor([existing]);
      try {
        await fillQuota(page);
        const input = page.locator('#ip-label-rows [data-field="label"]').first();
        const updatedLabel = 'Updated alias requiring extra storage';
        assert.ok(updatedLabel.length > existing.label.length);
        await input.fill(updatedLabel); await input.press('Tab');
        await settled(page);
        assert.match(await page.locator('#ip-label-message').innerText(), /저장에 실패/);
        assert.equal(await input.inputValue(), updatedLabel);
        assert.deepEqual(await stored(page), [existing]);
        await freeQuota(page);
        assert.equal(await page.locator('#ip-label-edit-retry').count(), 1, 'failed table edits need an explicit retry action');
        await page.locator('#ip-label-edit-retry').click();
        await page.waitForFunction(({ key, label }) => JSON.parse(localStorage.getItem(key))[0].label === label,
          { key, label: updatedLabel }, { timeout: 3000 });
      } finally { await page.close(); }
    });
    await run('table-draft-survives-navigation-and-unrelated-save', async () => {
      const rows = Array.from({ length: 150 }, (_, index) => ({ ip: `10.0.0.${index}`, label: `Stored alias ${index}`, note: '' }));
      const page = await pageFor(rows);
      try {
        const field = page.locator('#ip-label-rows tr[data-ip="10.0.0.0"] [data-field="label"]');
        const draft = '  Retained longer unsaved label draft  ';
        await fillQuota(page);
        await field.fill(draft); await field.press('Tab');
        await settled(page);
        assert.match(await page.locator('#ip-label-message').innerText(), /저장에 실패/);
        assert.deepEqual(await stored(page), rows);
        await page.locator('#ip-label-next').click();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal(await field.count(), 0);
        await page.locator('#ip-label-prev').click();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal(await field.inputValue(), draft);
        await freeQuota(page);
        await page.locator('#ip-label-address').fill('9.9.9.9');
        await page.locator('#ip-label-name').fill('Unrelated committed alias');
        await page.locator('#ip-label-form button[type="submit"]').click();
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).some(row => row.ip === '9.9.9.9'), key);
        assert.equal((await stored(page)).find(row => row.ip === rows[0].ip).label, rows[0].label);
        await page.locator('[data-view-link="diagnostics"]').click();
        await page.locator('[data-view-link="ip-labels"]').click();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal(await field.inputValue(), draft);
        const retry = page.locator('#ip-label-edit-retry');
        await retry.focus(); await retry.press('Enter');
        await page.waitForFunction(({ key, label }) => JSON.parse(localStorage.getItem(key)).find(row => row.ip === '10.0.0.0').label === label,
          { key, label: draft.trim() });
        assert.equal(await page.evaluate(() => document.activeElement.id), 'ip-label-title');
        assert.equal((await stored(page)).length, rows.length + 1);
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal(await field.inputValue(), draft.trim());
        assert.equal(await retry.isDisabled(), true);
      } finally { await page.close(); }
    });
    await run('imported-unicode-native-backspace-persists', async () => {
      const page = await pageFor([]);
      try {
        const limits = await page.evaluate(async () => { const app = await import('/app.js'); return { label: app.LABEL, note: app.NOTE }; });
        const row = { ip: '8.8.8.8', label: '🙂'.repeat(limits.label), note: '🙂'.repeat(limits.note) };
        const file = path.resolve(output, 'unicode.json'); fs.writeFileSync(file, JSON.stringify([row]));
        const chooserPromise = page.waitForEvent('filechooser'); await page.locator('#ip-label-import').click();
        await (await chooserPromise).setFiles(file);
        await page.waitForFunction(() => document.querySelector('#ip-label-rows tr[data-ip]'));
        assert.deepEqual(await stored(page), [row]);
        for (const field of ['label', 'note']) {
          const input = page.locator(`#ip-label-rows [data-field="${field}"]`);
          await input.focus(); await input.press('Control+End'); await input.press('Backspace'); await input.press('Tab');
          const shorter = '🙂'.repeat(limits[field] - 1);
          assert.equal(await input.inputValue(), shorter, 'native Backspace must remove one Unicode character');
          await settled(page);
          assert.equal((await stored(page))[0][field], shorter, 'accepted imported Unicode must remain editable');
        }
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        for (const field of ['label', 'note']) assert.equal(await page.locator(`#ip-label-rows [data-field="${field}"]`).inputValue(), '🙂'.repeat(limits[field] - 1));
      } finally { await page.close(); }
    });
    await run('unicode-draft-survives-native-quota-and-retry', async () => {
      // A legacy optional-note record grows during normalization. Even deleting
      // one emoji still needs additional storage, so native quota can refuse it.
      const seed = await pageFor([]);
      const limit = await seed.evaluate(async () => (await import('/app.js')).LABEL); await seed.close();
      const original = [{ ip: '8.8.8.8', label: '🙂'.repeat(limit) }];
      const page = await pageFor(original, true);
      try {
        const input = page.locator('#ip-label-rows [data-field="label"]');
        await input.focus(); await input.press('Control+End'); await input.press('Backspace'); await input.press('Tab');
        const draft = '🙂'.repeat(limit - 1);
        assert.equal(await input.inputValue(), draft);
        await settled(page);
        assert.deepEqual(await stored(page), original);
        assert.match(await page.locator('#ip-label-message').innerText(), /저장.*실패/);
        await page.locator('[data-view-link="diagnostics"]').click();
        await page.locator('[data-view-link="ip-labels"]').click();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal(await input.inputValue(), draft);
        await freeQuota(page);
        const retry = page.locator('#ip-label-edit-retry'); await retry.focus(); await retry.press('Enter');
        await settled(page);
        assert.deepEqual(await stored(page), [{ ...original[0], label: draft, note: '' }]);
        assert.equal(await retry.isDisabled(), true);
      } finally { await page.close(); }
    });
    await run('concurrent-tabs-preserve-independent-labels', async () => {
      const context = await browser.newContext();
      try {
        await context.route('**/api/**', route => { receipt.errors.push('unexpected API request'); return route.abort(); });
        const pages = await Promise.all([context.newPage(), context.newPage()]);
        await Promise.all(pages.map(async (page, index) => {
          page.on('pageerror', error => receipt.errors.push(error.message));
          await page.goto(base + '/#ip-labels');
          await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
          await page.locator('#ip-label-address').fill(`192.0.2.${index + 1}`);
          await page.locator('#ip-label-name').fill(`tab-${index}`);
        }));
        // Hold both submissions at the same snapshot, then let them commit.
        const [first, second] = pages;
        const hold = () => first.evaluate(key => new Promise(ready => {
          navigator.locks.request(key, () => new Promise(release => { window.releaseLabels = release; ready(); }));
        }), key);
        const release = async () => {
          await first.evaluate(() => window.releaseLabels());
          await Promise.all(pages.map(settled));
        };
        await hold();
        await Promise.all(pages.map(page => page.locator('#ip-label-form button[type="submit"]').click()));
        assert.deepEqual(await stored(first), []);
        await release();
        for (const page of pages) {
          assert.match(await page.locator('#ip-label-message').innerText(), /저장했습니다/);
          await page.reload();
          await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
          assert.deepEqual((await stored(page)).map(row => row.label), ['tab-0', 'tab-1']);
          assert.equal(await page.locator('#ip-label-rows tr[data-ip]').count(), 2);
        }
        const row = second.locator('#ip-label-rows tr[data-ip="192.0.2.1"]');
        const note = row.locator('[data-field="note"]');
        const submit = async (page, ip, label) => {
          await page.locator('#ip-label-address').fill(ip);
          await page.locator('#ip-label-name').fill(label);
          await page.locator('#ip-label-form button[type="submit"]').click();
        };
        await hold();
        await submit(second, '192.0.2.1', 'replacement');
        const description = 'after submission\nsecond line';
        await note.fill(description); await note.press('Tab');
        await release();
        assert.deepEqual((await stored(second))[0], { ip: '192.0.2.1', label: 'replacement', note: description });

        await first.reload(); await settled(first);
        await submit(first, '192.0.2.3', 'third'); await settled(first);
        await hold();
        const label = row.locator('[data-field="label"]');
        await label.fill('merged'); await label.press('Tab');
        assert.ok(await note.evaluate(input => input === document.activeElement));
        // A textarea can receive keyboard focus with the caret at the start.
        await second.keyboard.press('Control+End');
        await second.keyboard.type('typing');
        const draft = await note.inputValue();
        assert.equal(draft, description + 'typing');
        await release();
        assert.ok(await note.evaluate(input => input === document.activeElement));
        assert.equal(await note.inputValue(), draft);
        await second.keyboard.type('!'); await second.keyboard.press('Tab'); await settled(second);
        const saved = await stored(second);
        assert.deepEqual(saved.map(item => item.label), ['merged', 'tab-1', 'third']);
        assert.equal(saved[0].note, draft + '!');
      } finally { await context.close(); }
    });
    await run('retained-file-explicit-retry', async record => {
      const page = await pageFor([existing]);
      try {
        const file = path.resolve(output, 'retry.json');
        fs.writeFileSync(file, JSON.stringify([{ ip: '9.9.9.9', label: 'Imported alias', note: '' }]));
        await page.evaluate(() => { window.importEvents = []; document.querySelector('#ip-label-import').addEventListener('change', event => window.importEvents.push({ trusted: event.isTrusted, count: event.target.files.length })); });
        await fillQuota(page);
        const choose = async () => {
          const chooserPromise = page.waitForEvent('filechooser');
          await page.locator('#ip-label-import').click();
          const chooser = await chooserPromise; await chooser.setFiles(file);
        };
        await choose();
        await page.waitForFunction(() => document.querySelector('#ip-label-message').textContent.includes('저장에 실패'));
        assert.deepEqual(await stored(page), [existing]);
        assert.equal(await page.locator('#ip-label-import').evaluate(input => input.files.length), 1);
        await freeQuota(page);
        assert.equal(await page.locator('#ip-label-import-retry').count(), 1, 'retained file needs an explicit retry action');
        await page.locator('#ip-label-import-retry').focus();
        await page.locator('#ip-label-import-retry').press('Enter');
        record.events = await page.evaluate(() => window.importEvents);
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).length === 2, key, { timeout: 3000 });
        assert.equal(await page.locator('#ip-label-import').evaluate(input => input.files.length), 0);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'ip-label-title');
        await page.reload();
        await page.waitForFunction(() => document.querySelector('#ip-labels-view').dataset.state === 'ready');
        assert.equal((await stored(page)).length, 2);
        if (receipt.cases.every(item => item === record || item.passed)) {
          await page.screenshot({ path: path.join(output, 'success.png'), fullPage: true });
        }
      } finally { await page.close(); }
    });
    assert.deepEqual(sourceHashes(), receipt.source_sha256, 'source must remain unchanged during browser acceptance');
    receipt.passed = receipt.cases.every(item => item.passed) && receipt.errors.length === 0;
  } finally {
    if (browser) await browser.close();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(receipt, null, 2) + '\n');
  }
  assert.equal(receipt.passed, true, JSON.stringify(receipt.cases));
})().catch(error => { console.error(error); process.exitCode = 1; });
