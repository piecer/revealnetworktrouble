// Optional acceptance for the real embedded API binary; no production service is restarted.
// PLAYWRIGHT_PATH=/path/to/playwright make web-test-embedded-browser [BROWSER_OUTPUT_DIR=/path]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const binary = path.resolve(process.argv[2] || path.join(root, 'bin/checknetwork-api'));
const parent = process.argv[3] || os.tmpdir();
let output;
if (process.env.BROWSER_GATE_OUTPUT) {
  output = path.resolve(process.env.BROWSER_GATE_OUTPUT); fs.mkdirSync(output, { recursive: false });
} else {
  fs.mkdirSync(parent, { recursive: true }); output = fs.mkdtempSync(path.join(parent, 'checknetwork-embedded-'));
}
const receipt = { schema: 'checknetwork.embedded-browser.v1', passed: false, binary, binarySHA256: null,
  cases: [], localization: [], errors: [], output, browser: null, origin: null, source: {}, children: [],
  cleanup: { browserClosed: false, fixtureClosed: false, childrenClosed: false } };
const children = new Set();

async function startAPI(mode = 'trusted-local') {
  // Never inherit deployment overrides or real credentials into a disposable process.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('CHECKNETWORK_')));
  Object.assign(env, { CHECKNETWORK_ADDR: '127.0.0.1:0', CHECKNETWORK_WEB_UI: 'on', CHECKNETWORK_MODE: mode });
  if (mode === 'public') Object.assign(env, { CHECKNETWORK_API_KEY: 'test-only-embedded-key', CHECKNETWORK_RATE_LIMIT_PER_MINUTE: '100' });
  const child = spawn(binary, [], { env, cwd: output, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  child.done = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
  const log = fs.createWriteStream(path.join(output, `${mode}.log`), { flags: 'wx' });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  child.once('close', () => log.end());
  const lines = readline.createInterface({ input: child.stdout });
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${mode}: startup timeout`)), 15000);
      child.once('error', reject);
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`${mode}: exited before startup (${code})`)); });
      lines.on('line', line => {
        try {
          const record = JSON.parse(line);
          if (record.msg === 'server started') { clearTimeout(timer); resolve(`http://${record.address}`); }
        } catch { /* Non-startup logs are retained as evidence. */ }
      });
    });
  } finally { lines.close(); }
}

(async () => {
  let browser, fixture, currentPage, failure;
  try {
    // Keep setup inside the receipt boundary, before any API resource exists.
    const { expectedEmbeddedAsset } = require('./embedded-assets.cjs');
    const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
    browser = await chromium.launch(); receipt.browser = browser.version();
    receipt.binarySHA256 = crypto.createHash('sha256').update(fs.readFileSync(binary)).digest('hex');
    fixture = http.createServer((request, response) => {
      if (request.url === '/warning') response.statusCode = 503;
      response.end('owned local TCP/HTTP fixture');
    });
    await new Promise((resolve, reject) => { fixture.once('error', reject); fixture.listen(0, '127.0.0.1', resolve); });
    const target = `127.0.0.1:${fixture.address().port}`;
    const base = await startAPI(); receipt.origin = base;
    for (const name of ['index.html', 'styles.css', 'app.js', 'lexicon.js', 'common-prefix.js', 'state.js', 'topology-model.js', 'topology-presentation.js', 'topology-renderer.js', 'topology-visualizer.js', 'geo-map.js']) {
      const expected = expectedEmbeddedAsset(name, fs.readFileSync(path.join(root, 'frontend', name)));
      const served = Buffer.from(await (await fetch(`${base}/${name}`)).arrayBuffer());
      assert.deepEqual(served, expected, `embedded asset bytes: ${name}`);
      receipt.source[name] = crypto.createHash('sha256').update(served).digest('hex');
    }
    const topology = fs.readFileSync(path.join(root, 'testdata/geo-details-rich-compact-report.json'), 'utf8');
    for (const width of [1440, 375]) {
      const page = currentPage = await browser.newPage({ viewport: { width, height: 1000 } });
      const errors = [], requests = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('request', request => requests.push(request.url()));
      await page.addInitScript(() => {
        window.cspViolations = [];
        document.addEventListener('securitypolicyviolation', event => window.cspViolations.push({ directive: event.effectiveDirective, blockedURI: event.blockedURI }));
      });
      const response = await page.goto(base);
      assert.equal(response.status(), 200);
      assert.match(response.headers()['content-security-policy'], /connect-src 'self'/);
      assert.equal(await page.locator('#api-base-url').inputValue(), base);
      assert.equal(await page.locator('#api-base-url').getAttribute('readonly'), '');
      while (await page.locator('#targets .target-row').count() > 1) await page.locator('#targets .target-row').last().locator('button').click();
      const row = page.locator('#targets .target-row').first();
      await row.locator('select').selectOption('tcp');
      await row.locator('input').first().fill(target);
      const reportResponse = page.waitForResponse(r => r.url() === `${base}/api/v1/reports?geo_details=1` && r.request().method() === 'POST');
      await page.locator('#run').click();
      const actual = await reportResponse;
      assert.equal(actual.status(), 200);
      const report = await actual.json();
      assert.equal(report.results[0].status, 'healthy');
      assert.equal(report.results[0].kind, 'tcp');
      await page.waitForFunction(() => document.querySelector('#diagnostics-workspace').dataset.state === 'ready');
      receipt.cases.push({ width, view: 'diagnostics', source: 'real Go API + owned local TCP endpoint', status: report.results[0].status });
      await page.screenshot({ path: path.join(output, `diagnostics-${width}.png`), fullPage: true });
      // Exercise translated facts from a real HTTP observation, not a mocked report.
      for (const lang of ['ko', 'en']) {
        await page.goto(`${base}/?lang=${lang}`);
        while (await page.locator('#targets .target-row').count() > 1) await page.locator('#targets .target-row').last().locator('button').click();
        const warningRow = page.locator('#targets .target-row').first();
        await warningRow.locator('select').selectOption('http');
        await warningRow.locator('input').first().fill(`http://${target}/warning`);
        const responsePromise = page.waitForResponse(r => r.url() === `${base}/api/v1/reports?geo_details=1` && r.request().method() === 'POST');
        await page.locator('#run').click();
        const warningResponse = await responsePromise;
        assert.equal(warningResponse.status(), 200);
        const warning = await warningResponse.json();
        assert.equal(warning.results[0].details.status_code, 503);
        const timing = warning.results[0].details.stage_timing;
        assert.ok(timing && Object.hasOwn(timing, 'ttfb_ms'), 'actual failed response preserves observed TTFB');
        for (const [phase, value] of Object.entries(timing)) {
          assert.ok(['connect_ms', 'ttfb_ms'].includes(phase), 'IP-literal plain HTTP must not invent DNS or TLS phases');
          assert.ok(Number.isInteger(value) && value >= 0, 'observed zero remains a valid timing');
        }
        fs.writeFileSync(path.join(output, `http-503-${width}-${lang}.json`), JSON.stringify(warning) + '\n');
        assert.ok(warning.analysis.coverage.available.includes('results[0].details.stage_timing'), 'failure timing is available evidence, not unsupported data');
        assert.ok(!warning.analysis.coverage.limitations.some(issue => issue.signal === 'stage_timing'), 'valid measured failure timing has no contract limitation');
        assert.ok(warning.analysis.findings.some(f => f.code === 'http_unexpected_status'));
        await page.waitForFunction(() => ['ready', 'error'].includes(document.querySelector('#diagnostics-workspace').dataset.state));
        assert.equal(await page.locator('#diagnostics-workspace').getAttribute('data-state'), 'ready', JSON.stringify({ result: warning.results[0], screen: await page.locator('#diagnostics-workspace').textContent() }));
        const finding = page.locator('[data-presentation-key="finding.http_unexpected_status"]');
        assert.match(await finding.locator('[data-semantic-key="cause"]').textContent(), lang === 'ko' ? /관측한 HTTP 상태 코드/ : /observed HTTP status/);
        assert.match(await finding.locator('[data-semantic-key="next_action"]').textContent(), lang === 'ko' ? /기대 상태 코드를 확인/ : /configured status expectation/);
        await finding.locator('.finding-toggle').click();
        assert.match(await finding.locator('[data-semantic-key="supporting_evidence"]').textContent(), lang === 'ko' ? /관측 HTTP 상태: 503/ : /Observed HTTP status: 503/);
        assert.match(await finding.locator('[data-semantic-key="coverage_limitation"]').textContent(), lang === 'ko' ? /종단 간 정상 여부/ : /end-to-end application health/);
        assert.match(await page.locator('#summary').textContent(), lang === 'ko' ? /API 서버 실행 환경/ : /API server execution environment/);
        const layout = await page.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth, elements: document.querySelectorAll('*').length }));
        assert.ok(layout.scrollWidth <= width, `localized result overflow at ${width}/${lang}`);
        assert.ok(layout.elements <= 1200, `localized document budget at ${width}/${lang}`);
        if (width <= 700) {
          const summaryLayout = await page.locator('#summary dl').evaluate(dl => ({
            width: dl.getBoundingClientRect().width,
            prose: [...dl.children].slice(4).map(item => {
              const box = item.querySelector('dd').getBoundingClientRect();
              return { width: box.width, height: box.height, right: box.right };
            })
          }));
          assert.equal(summaryLayout.prose.length, 2);
          for (const box of summaryLayout.prose) {
            assert.ok(box.width >= summaryLayout.width * 0.8, `mobile summary prose squeezed into a narrow column: ${JSON.stringify(summaryLayout)}`);
            assert.ok(box.height < 240 && box.right <= width, `mobile summary prose must remain readable: ${JSON.stringify(box)}`);
          }
        }
        receipt.localization.push({ width, lang, source: 'real Go API + owned HTTP 503 endpoint', stage_timing: timing, ...layout });
        await page.screenshot({ path: path.join(output, `finding-${width}-${lang}.png`), fullPage: true });
      }
      await page.goto(base);
      // Topology/Geo below intentionally replay a producer fixture, never claim live path measurements.
      await page.route(`${base}/api/v1/reports?geo_details=1`, route => route.fulfill({ status: 200, contentType: 'application/json', body: topology }));
      await page.locator('[data-view-link="topology"]').click();
      await page.locator('#topology-targets').fill('2606:4700:4700::1111');
      await page.locator('#topology-attempts').fill('2');
      await page.locator('#run-topology').click();
      await page.waitForFunction(() => document.querySelector('#topology-workspace').dataset.state === 'ready' && document.querySelector('canvas.topology-canvas')?.dataset.drawState === 'rendered');
      for (const mode of ['2d', '3d']) {
        await page.locator(`[name="topology-view-mode"][value="${mode}"]`).check();
        receipt.cases.push({ width, view: `topology-${mode}`, source: 'producer fixture replay' });
      }
      await page.screenshot({ path: path.join(output, `topology-${width}.png`), fullPage: true });
      await page.locator('[data-view-link="geo-map"]').click();
      await page.waitForFunction(() => Number(document.querySelector('.topology-geo-canvas')?.dataset.markers) > 0);
      receipt.cases.push({ width, view: 'geo-map', source: 'producer fixture replay' });
      await page.locator('[data-view-link="ip-labels"]').click();
      receipt.cases.push({ width, view: 'ip-labels', source: 'local browser UI' });
      await page.locator('[data-view-link="common-prefix"]').click();
      await page.locator('#common-prefix-input').fill('192.0.2.1\n192.0.2.129');
      await page.locator('#run-common-prefix').click();
      await page.locator('#common-prefix-report-section').waitFor({ state: 'visible' });
      receipt.cases.push({ width, view: 'common-prefix', source: 'local browser calculation' });
      const metric = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, width: innerWidth, elements: document.querySelectorAll('*').length, violations: window.cspViolations }));
      assert.ok(metric.scrollWidth <= width, `horizontal overflow at ${width}`);
      assert.ok(metric.elements <= 1200, `document budget at ${width}`);
      assert.deepEqual(metric.violations, [], 'normal operation must not violate CSP');
      assert.deepEqual(errors, [], 'no script errors');
      assert.ok(requests.every(url => new URL(url).origin === base), 'no third-party browser requests');
      // Deliberate probes verify the policy, separately from the normal-operation census.
      const blocked = await page.evaluate(async other => {
        window.inlineScriptRan = false;
        const script = document.createElement('script'); script.textContent = 'window.inlineScriptRan = true'; document.head.append(script);
        try { await fetch(other); return false; } catch { return !window.inlineScriptRan; }
      }, `http://${target}/blocked-by-csp`);
      assert.equal(blocked, true, 'CSP blocks inline scripts and cross-origin fetch');
      await page.waitForFunction(() => window.cspViolations.some(v => v.directive === 'connect-src') && window.cspViolations.some(v => v.directive === 'script-src-elem'));
      await page.close(); currentPage = null;
    }
    const publicBase = await startAPI('public');
    const page = currentPage = await browser.newPage();
    await page.goto(publicBase);
    assert.equal(await page.locator('#api-base-url').inputValue(), publicBase);
    const auth = await page.evaluate(async () => {
      const denied = await fetch('/api/v1/health');
      const allowed = await fetch('/api/v1/health', { headers: { Authorization: 'Bearer test-only-embedded-key' } });
      return { denied: denied.status, allowed: allowed.status };
    });
    assert.deepEqual(auth, { denied: 401, allowed: 200 });
    receipt.cases.push({ view: 'public-mode', source: 'real API, public UI and preserved API Bearer auth', ...auth });
    await page.close(); currentPage = null;
    assert.equal(receipt.cases.length, 13, 'all viewports/views plus public auth must execute');
    assert.equal(receipt.localization.length, 4, 'both languages at both viewport widths must execute');
    receipt.passed = true;
  } catch (error) {
    failure = error; receipt.errors.push('execution_failed');
    if (currentPage) await currentPage.screenshot({ path: path.join(output, 'failure.png') }).catch(() => { receipt.errors.push('screenshot_failed'); });
  } finally {
    // Start every finalizer before awaiting any: one failed/hung browser close
    // must not prevent stopping the fixture and the originally owned API handles.
    const recordFailure = (error, code) => { failure ||= error; receipt.errors.push(code); };
    const apiClose = [...children].map(async child => {
      let timer, cleanupTimedOut = false;
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
        timer = setTimeout(() => { cleanupTimedOut = true; child.kill('SIGKILL'); }, 5000);
        const result = await child.done; // KILL request is not a close acknowledgement.
        if (result.code !== 0 || cleanupTimedOut) recordFailure(new Error('owned API shutdown failed'), 'api_cleanup_failed');
        return { ...result, cleanupTimedOut };
      } catch (error) { recordFailure(error, 'api_cleanup_failed'); return { code: null, signal: null, cleanupTimedOut }; }
      finally { clearTimeout(timer); }
    });
    const browserClose = (async () => {
      try { if (browser) await browser.close(); receipt.cleanup.browserClosed = !browser || !browser.isConnected(); }
      catch (error) { recordFailure(error, 'browser_cleanup_failed'); }
    })();
    const fixtureClose = (async () => {
      try {
        if (fixture?.listening) { fixture.closeAllConnections(); await new Promise((resolve, reject) => fixture.close(error => error ? reject(error) : resolve())); }
        receipt.cleanup.fixtureClosed = !fixture?.listening;
      } catch (error) { recordFailure(error, 'fixture_cleanup_failed'); }
    })();
    receipt.children = await Promise.all(apiClose);
    receipt.cleanup.childrenClosed = receipt.children.every(result => result.code === 0 && result.cleanupTimedOut === false);
    await Promise.all([browserClose, fixtureClose]);
    receipt.passed = receipt.passed && receipt.errors.length === 0 && Object.values(receipt.cleanup).every(value => value === true);
    try { fs.writeFileSync(path.join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' }); }
    catch (error) { failure ||= error; }
  }
  if (failure) throw failure;
  assert.equal(receipt.passed, true, 'embedded browser completion failed');
  console.log(JSON.stringify(receipt, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
