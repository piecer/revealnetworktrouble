// Run through make web-test-cors-browser: real Go handlers, no intercepted API traffic.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const output = process.env.BROWSER_GATE_OUTPUT
  ? path.resolve(process.env.BROWSER_GATE_OUTPUT) : fs.mkdtempSync(path.join(os.tmpdir(), 'checknetwork-cors-'));
if (process.env.BROWSER_GATE_OUTPUT) fs.mkdirSync(output, { recursive: false });
const receipt = { schema: 'checknetwork.cors-browser.v1', passed: false, results: [], deniedOriginBlocked: false,
  errors: [], browser: null, source: {}, cleanup: { browserClosed: false } };
(async () => {
  let browser, page, watchdog, failure, timedOut = false;
  try {
    const urls = JSON.parse(process.argv[2]);
    const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
    receipt.source['state.js'] = crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname, 'state.js'))).digest('hex');
    watchdog = setTimeout(() => {
      timedOut = true; receipt.errors.push('watchdog_timeout');
      void browser?.close().catch(() => {});
    }, 50000);
    browser = await chromium.launch({ headless: true });
    receipt.browser = browser.version();
    page = await browser.newPage();
    const errors = []; page.on('pageerror', error => { errors.push(error.message); if (receipt.errors.length < 8) receipt.errors.push('page_error'); });
    await page.goto(urls.ui);
    const results = await page.evaluate(async urls => {
      const { parseResponse } = await import('/state.js');
      const post = api => fetch(api + '/api/v1/reports', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer cors-test-key' }, body: '{}'
      });
      // Consume the public handler's single request allowance before checking 429.
      const warmup = await post(urls.rate); await warmup.text();
      const results = [];
      for (const name of ['draining', 'rate']) {
        const response = await post(urls[name]);
        results.push({ name, status: response.status, retryAfter: response.headers.get('Retry-After'),
          exposed: response.headers.get('Access-Control-Expose-Headers'),
          parsed: parseResponse(response, await response.text(), 1000) });
      }
      return results;
    }, urls);
    receipt.results = results;
    for (const result of results) {
      assert.equal(result.status, result.name === 'draining' ? 503 : 429);
      assert.match(result.retryAfter, /^[1-9][0-9]*$/, 'native fetch must expose Retry-After');
      assert.equal(result.parsed.error.code, result.name === 'draining' ? 'server_draining' : 'rate_limited');
      assert.equal(result.parsed.error.retryable, true);
      assert.equal(result.parsed.error.retryAt, 1000 + Number(result.retryAfter) * 1000);
      // Exposing Retry-After must not turn into a wildcard header policy.
      assert.equal(result.exposed, null);
    }
    assert.deepEqual(errors, []);
    await page.goto(urls.denied);
    const blocked = await page.evaluate(async api => {
      try { await fetch(api + '/api/v1/reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); return false; }
      catch (error) { return error instanceof TypeError; }
    }, urls.draining);
    assert.equal(blocked, true, 'a disallowed second origin must remain blocked');
    receipt.deniedOriginBlocked = blocked;
    await page.screenshot({ path: path.join(output, 'success.png') });
    receipt.passed = true;
  } catch (error) {
    failure = error; receipt.errors.push('execution_failed');
    if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => { receipt.errors.push('screenshot_failed'); });
  } finally {
    clearTimeout(watchdog);
    try { if (browser) await browser.close(); }
    catch (error) { receipt.errors.push('browser_cleanup_failed'); failure ||= error; }
    receipt.cleanup.browserClosed = !browser || !browser.isConnected();
    receipt.passed = receipt.passed && !timedOut && receipt.errors.length === 0 && receipt.cleanup.browserClosed;
    try { fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { failure ||= error; }
  }
  if (failure) throw failure;
  assert.equal(receipt.passed, true, 'CORS browser completion failed');
  console.log(JSON.stringify(receipt));
})().catch(error => { console.error(error); process.exitCode = 1; });
