// Native Chromium constraint validation through the actual application form.
// API replies are explicit legacy fixtures; this gate sends no diagnostic traffic.
// PLAYWRIGHT_PATH=/path/to/playwright node frontend/expected-status.browser.cjs NEW_OUTPUT
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const root = __dirname;
const output = process.argv[2];
if (!output) throw new Error('a new evidence directory is required');
fs.mkdirSync(output, { recursive: false });
const files = ['app.js', 'index.html', 'dom.test.js', 'expected-status.browser.cjs'];
const hashes = () => Object.fromEntries(files.map(name => [name,
  crypto.createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')]));
const receipt = { passed: false, cases: [], errors: [], source_sha256: hashes(),
  provenance: 'native Chromium constraints and actual app submit/fetch path; intercepted legacy fixture responses, not backend/network diagnostic acceptance' };
const server = http.createServer((req, res) => {
  const name = new URL(req.url, 'http://owned-static').pathname;
  const file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name));
  if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404); res.end(); return;
  }
  res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
  res.end(fs.readFileSync(file));
});
const addresses = { dns: 'example.test', tcp: '192.0.2.20:443', http: 'http://example.test/health', https: 'https://example.test/health' };
function fixture(payload) {
  assert.equal(payload.targets.length, 1);
  const { kind, address, expected_status } = payload.targets[0];
  const details = kind === 'tcp' ? { local_address: '192.0.2.10:50000', remote_address: '192.0.2.20:443' }
    : ['http', 'https'].includes(kind) ? { expected_status, status_code: expected_status } : {};
  const started = '2026-09-01T12:00:00Z';
  return JSON.stringify({ id: 'native-form-fixture', status: 'healthy', started_at: started, duration_ms: 10,
    summary: { total: 1, passed: 1, failed: 0 },
    results: [{ kind, address, status: 'healthy', latency_ms: 4, started_at: started, details }] });
}
(async () => {
  let browser;
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const base = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({ headless: true }); receipt.browser = browser.version();
    for (const mode of ['requestSubmit', 'button', 'enter']) {
      for (const invalid of ['99', '600']) {
        for (const inactive of ['dns', 'tcp']) {
          for (const active of ['http', 'https']) {
            const record = { name: `${mode}:${active}:${invalid}:${inactive}`, passed: false, requests: [], native_validation_console: [] };
            receipt.cases.push(record);
            const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
            page.setDefaultTimeout(4000); page.setDefaultNavigationTimeout(5000);
            page.on('pageerror', error => receipt.errors.push(`${record.name}: ${error.message}`));
            page.on('console', message => {
              if (message.type() === 'error' && record.native_validation_console.length < 12) record.native_validation_console.push(message.text());
            });
            try {
              await page.route('**/api/**', async route => {
                try {
                  const request = route.request();
                  assert.equal(request.method(), 'POST');
                  assert.equal(new URL(request.url()).origin, base);
                  assert.equal(new URL(request.url()).pathname, '/api/v1/reports');
                  const payload = request.postDataJSON();
                  assert.ok(record.requests.length < 4, 'unexpected repeated submission');
                  record.requests.push(payload);
                  await route.fulfill({ status: 200, contentType: 'application/json', body: fixture(payload) });
                } catch (error) {
                  receipt.errors.push(`${record.name}: ${error.message}`);
                  await route.abort().catch(() => {});
                }
              });
              await page.goto(base + '/#diagnostics');
              await page.waitForSelector('#targets .target-row');
              await page.locator('#connection-settings summary').click();
              await page.locator('#api-base-url').fill(base);
              await page.locator('#connection-settings summary').click();
              while (await page.locator('#targets .target-row').count() > 1) await page.locator('#targets .target-row .icon-button').last().click();
              const row = page.locator('#targets .target-row');
              const expected = row.locator('.expected');
              const address = row.locator('input:not(.expected)');
              await page.evaluate(() => {
                window.nativeFormProbe = { submits: 0, invalid: [], events: [] };
                const form = document.querySelector('#check-form');
                form.addEventListener('submit', () => window.nativeFormProbe.submits++);
                form.addEventListener('invalid', event => window.nativeFormProbe.invalid.push({
                  expected: event.target.matches('.expected'), hidden: event.target.hidden, disabled: event.target.disabled
                }), true);
                for (const type of ['change', 'submit', 'focusout']) form.addEventListener(type, event => {
                  const probe = window.nativeFormProbe;
                  if (probe.events.length < 80) probe.events.push({ type, submits: probe.submits,
                    field: event.target.matches('.expected') ? 'expected' : event.target.matches('input:not(.expected)') ? 'address' : event.target.tagName,
                    state: document.querySelector('#diagnostics-workspace').dataset.state });
                });
              });
              const activate = async kind => { await row.locator('select').selectOption(kind); await address.fill(addresses[kind]); };
              const trigger = async () => {
                await page.evaluate(() => { window.nativeFormProbe.invalid = []; });
                if (mode === 'button') await page.locator('#run').click();
                else if (mode === 'enter') await address.press('Enter');
                else {
                  // Finish native editing before programmatic submission, as
                  // click/Enter do. A delayed blur/change after start triggers
                  // the app's input-owner invalidation instead.
                  await page.locator('#run').focus();
                  await page.evaluate(() => document.querySelector('#check-form').requestSubmit(document.querySelector('#run')));
                }
              };
              const probe = () => page.evaluate(() => ({ ...window.nativeFormProbe,
                focusedExpected: document.activeElement.matches('#targets .expected') }));
              const ready = () => page.waitForFunction(() => document.querySelector('#diagnostics-workspace').dataset.state === 'ready');
              const assertBlocked = async count => {
                const state = await probe();
                assert.equal(state.submits, count, 'native validation must stop the submit event');
                assert.deepEqual(state.invalid, [{ expected: true, hidden: false, disabled: false }]);
                assert.equal(state.focusedExpected, true, 'browser must focus the reactivated invalid field without manual focus');
                assert.equal(record.requests.length, count);
                assert.equal(await expected.inputValue(), invalid);
              };
              await activate(active); await expected.fill(invalid); await trigger(); await assertBlocked(0);
              await activate(inactive); await trigger();
              assert.equal((await probe()).submits, 1, 'inactive HTTP expectation must not block native submission');
              await ready();
              assert.deepEqual(record.requests, [{ targets: [{ kind: inactive, address: addresses[inactive] }], timeout_ms: 5000 }]);
              assert.equal(await expected.inputValue(), invalid);
              assert.deepEqual(await expected.evaluate(input => ({ hidden: input.hidden, disabled: input.disabled, validates: input.willValidate })),
                { hidden: true, disabled: true, validates: false });
              await activate(active); await trigger(); await assertBlocked(1);
              for (const value of [200, 204]) {
                const before = record.requests.length;
                await expected.fill(String(value)); await trigger();
                assert.equal((await probe()).submits, before + 1);
                await ready();
                assert.equal(record.requests.length, before + 1);
                assert.deepEqual(record.requests.at(-1), { targets: [{ kind: active, address: addresses[active], expected_status: value }], timeout_ms: 5000 });
                assert.deepEqual((await probe()).invalid, []);
              }
              if (mode === 'enter' && invalid === '600' && inactive === 'tcp' && active === 'https'
                  && receipt.cases.every(item => item === record || item.passed)) {
                await page.screenshot({ path: path.join(output, 'success.png'), fullPage: true });
              }
              record.passed = true;
            } catch (error) {
              record.error = String(error.stack || error);
              record.failure_state = await page.evaluate(() => ({
                state: document.querySelector('#diagnostics-workspace')?.dataset.state,
                message: document.querySelector('#diagnostics-state-message')?.textContent,
                error: document.querySelector('#error')?.textContent,
                alert: document.querySelector('#request-alert')?.textContent,
                probe: window.nativeFormProbe
              })).catch(() => null);
            }
            finally { await page.close(); }
          }
        }
      }
    }
    assert.deepEqual(hashes(), receipt.source_sha256, 'source changed during browser acceptance');
    receipt.passed = receipt.cases.length > 0 && receipt.cases.every(item => item.passed) && receipt.errors.length === 0;
  } finally {
    if (browser) await browser.close();
    if (server.listening) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(receipt, null, 2) + '\n');
  }
  assert.equal(receipt.passed, true, JSON.stringify(receipt.cases.filter(item => !item.passed)));
})().catch(error => { console.error(error); process.exitCode = 1; });
