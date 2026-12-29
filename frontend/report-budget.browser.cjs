// WEB-02 maximum composition, actual app + native Chromium, fixture-only API.
// PLAYWRIGHT_PATH=/path/to/playwright node frontend/report-budget.browser.cjs NEW_OUTPUT
// Traverse every finding through the real page/evidence controls; never trim
// the producer fixture or retained exports to satisfy the document budget.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const root = fs.realpathSync(__dirname);
const outputArgument = process.argv[2];
if (!outputArgument) throw new Error('a new evidence directory is required');
const output = path.resolve(outputArgument);
fs.mkdirSync(output, { recursive: false }); // Never overwrite an earlier receipt.
const CAP = 1200;
const assetNames = ['index.html', 'styles.css', 'app.js', 'state.js', 'topology-model.js',
  'geo-map.js', 'topology-renderer.js', 'topology-visualizer.js', 'common-prefix.js',
  'topology-presentation.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js'];
const sourceNames = [...assetNames, 'dom.test.js', 'report-budget.browser.cjs',
  '../testdata/maximum-analysis-report.json', '../backend/diagnostic/analysis_test.go'];
const sha256 = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const hashes = () => Object.fromEntries(sourceNames.map(name => [name, sha256(fs.readFileSync(path.resolve(root, name)))]));
const receipt = {
  passed: false, scope: 'maximum form/report retention, complete finding-page evidence, public owner/export retirement',
  all_finding_reachability: 'PENDING', finding_pages: [],
  provenance: 'actual application modules and native Chromium; unchanged committed producer bytes intercepted at fetch, not backend or external diagnostic acceptance',
  requests: [], checkpoints: [], errors: [], error_count: 0, download_events: 0,
  cleanup: { browser_closed: false, server_closed: false },
  ownership: { source_root: root, output, server_host: '127.0.0.1', server_port: null, borrowed_dependencies: 'read-only; no install or cleanup authority' }
};
const recordError = error => {
  receipt.error_count++;
  if (receipt.errors.length < 20) receipt.errors.push(String(error.stack || error).slice(0, 4000));
};
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const successor = deferred(); const cancelled = deferred();
let browser; let context; let page; let server; let cancelRequested = false;
const routes = new Set();
(async () => {
  try {
    receipt.source_sha256 = hashes();
    const serialized = fs.readFileSync(path.resolve(root, '../testdata/maximum-analysis-report.json'), 'utf8');
    const maximum = JSON.parse(serialized); // Never edit or regenerate these bytes.
    assert.equal(maximum.results.length, 20); assert.equal(maximum.analysis.findings.length, 40);
    const targets = maximum.results.map(item => ({ kind: item.kind, address: item.address, expected_status: item.details.expected_status }));
    const assets = new Map(assetNames.map(name => ['/' + name, fs.readFileSync(path.join(root, name))]));
    const served = new Set();
    server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://owned-static');
      const name = url.pathname === '/' ? '/index.html' : url.pathname;
      if (req.method !== 'GET' || !assets.has(name)) { res.writeHead(404); res.end(); return; }
      served.add(name);
      res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html');
      res.setHeader('Cache-Control', 'no-store');
      res.end(assets.get(name));
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    receipt.ownership.server_port = server.address().port;
    const base = `http://127.0.0.1:${server.address().port}`;
    const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
    browser = await chromium.launch({ headless: true }); receipt.browser = browser.version();
    context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const task = (async () => {
        const request = route.request(); const url = new URL(request.url());
        let ordinal = 0;
        try {
          assert.equal(url.origin, base, 'all non-owned origins are blocked');
          if (url.pathname === '/api/v1/reports') {
            assert.equal(request.method(), 'POST'); assert.equal(url.search, '?geo_details=1');
            ordinal = receipt.requests.length + 1;
            assert.ok(ordinal <= 4, 'navigation/details/export must not refetch');
            const payload = request.postDataJSON();
            assert.deepEqual(payload, { targets, timeout_ms: ordinal === 1 ? 5000 : 6000 });
            const record = { ordinal, method: request.method(), path: url.pathname + url.search, payload, delivery: 'pending' };
            receipt.requests.push(record);
            if (ordinal === 3) await successor.promise;
            if (ordinal === 4) await cancelled.promise;
            await route.fulfill({ status: 200, contentType: 'application/json', body: serialized });
            record.delivery = 'fixture-fulfilled'; return;
          }
          if (url.pathname === '/favicon.ico') { await route.fulfill({ status: 204, body: '' }); return; }
          assert.equal(request.method(), 'GET');
          assert.ok(assets.has(url.pathname === '/' ? '/index.html' : url.pathname), 'only hash-bound static assets are served');
          await route.continue();
        } catch (error) {
          if (ordinal === 4 && cancelRequested && receipt.requests[3]) receipt.requests[3].delivery = 'cancelled-before-fulfillment';
          else recordError(error);
          await route.abort().catch(() => {});
        }
      })();
      routes.add(task); task.finally(() => routes.delete(task)); return task;
    });
    page = await context.newPage(); page.setDefaultTimeout(5000); page.setDefaultNavigationTimeout(5000);
    page.on('pageerror', recordError);
    page.on('download', () => { receipt.download_events++; });
    await page.goto(base + '/?lang=en#diagnostics');
    await page.waitForSelector('#targets .target-row');
    // Use a task turn after bootstrap; do not mask queued hidden-view mounts.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    const accepted = await page.evaluate(async serialized => {
      const { parseResponse } = await import('/state.js');
      const { MAX_DOCUMENT_ELEMENTS, MAX_TARGETS } = await import('/app.js');
      const parsed = parseResponse({ ok: true, status: 200 }, serialized);
      return { parsed, cap: MAX_DOCUMENT_ELEMENTS, maxTargets: MAX_TARGETS };
    }, serialized);
    assert.equal(accepted.cap, CAP); assert.equal(accepted.maxTargets, 20);
    assert.equal(accepted.parsed.ok, true, 'real strict parser must accept the unmodified producer bytes');
    await page.evaluate(() => {
      const probe = window.web02Budget = { peak: document.querySelectorAll('*').length, blobCount: 0, staleToggle: null };
      const sample = () => { probe.peak = Math.max(probe.peak, document.querySelectorAll('*').length); };
      // Observe the app's synchronous mount primitives without modifying their
      // arguments, result, constraints, owner state or retained document nodes.
      for (const [prototype, name] of [[Element.prototype, 'append'], [Element.prototype, 'replaceChildren'],
        [Node.prototype, 'appendChild'], [Node.prototype, 'insertBefore']]) {
        const original = prototype[name];
        prototype[name] = function (...args) { const result = original.apply(this, args); if (this.isConnected) sample(); return result; };
      }
      const create = URL.createObjectURL;
      URL.createObjectURL = function (...args) { probe.blobCount++; return create.apply(this, args); };
      new MutationObserver(sample).observe(document, { childList: true, subtree: true });
    });
    const checkpoint = async label => {
      const snapshot = await page.evaluate(() => ({
        state: document.querySelector('#diagnostics-workspace').dataset.state,
        elements: document.querySelectorAll('*').length, peak: window.web02Budget.peak,
        rows: document.querySelectorAll('#targets .target-row').length,
        panels: document.querySelectorAll('#analysis-report .finding-panel').length,
        findings: document.querySelectorAll('#analysis-report .finding-toggle').length,
        rawDisabled: document.querySelector('#download').disabled, humanDisabled: document.querySelector('#download-human').disabled,
        reportHidden: document.querySelector('#report-section').hidden,
        message: document.querySelector('#diagnostics-state-message').textContent.slice(0, 500),
        error: document.querySelector('#error').textContent.slice(0, 500), blobCount: window.web02Budget.blobCount
      }));
      assert.ok(receipt.checkpoints.length < 180, 'bounded evidence checkpoint inventory');
      receipt.checkpoints.push({ label, ...snapshot });
      assert.ok(snapshot.elements <= CAP && snapshot.peak <= CAP, `${label}: global DOM peak=${snapshot.peak}`);
      assert.equal(receipt.error_count, 0, 'no page/route errors');
      return snapshot;
    };
    const retained = async label => {
      const snapshot = await checkpoint(label);
      assert.equal(snapshot.state, 'ready', `valid report lost its owner: ${snapshot.error}`);
      assert.equal(snapshot.rows, 20); assert.equal(snapshot.rawDisabled, false); assert.equal(snapshot.humanDisabled, false);
      assert.equal(snapshot.reportHidden, false); assert.ok(snapshot.findings > 0, 'a usable finding page must remain');
    };
    const noExport = async label => {
      const before = await page.evaluate(() => window.web02Budget.blobCount);
      await page.evaluate(() => {
        for (const selector of ['#download', '#download-human']) document.querySelector(selector).dispatchEvent(new MouseEvent('click', { bubbles: true }));
        window.web02Budget.staleToggle?.click();
      });
      const snapshot = await checkpoint(label);
      assert.equal(snapshot.rawDisabled, true); assert.equal(snapshot.humanDisabled, true);
      assert.equal(snapshot.panels, 0); assert.equal(snapshot.blobCount, before, 'queued export events must not publish stale data');
    };
    const finishResponse = () => page.waitForFunction(() => ['ready', 'error'].includes(document.querySelector('#diagnostics-workspace').dataset.state));
    await checkpoint('startup');
    await page.locator('#connection-settings summary').click();
    await page.locator('#api-base-url').fill(base);
    await page.locator('#connection-settings summary').click();
    const rows = page.locator('#targets .target-row');
    for (let count = await rows.count(); count < 20; count++) {
      await page.locator('#add-target').click(); assert.equal(await rows.count(), count + 1);
      await checkpoint(`admitted-${count + 1}`);
    }
    assert.equal(await page.locator('#add-target').isDisabled(), true);
    for (const [index, target] of targets.entries()) {
      const row = rows.nth(index);
      await row.locator('select').selectOption(target.kind);
      await row.locator('input:not(.expected)').fill(target.address);
      await row.locator('.expected').fill(String(target.expected_status));
      assert.equal(await row.locator('.expected').isEnabled(), true);
      await checkpoint(`configured-${index}`);
    }
    assert.equal(await page.locator('#check-form').evaluate(form => form.checkValidity()), true);
    assert.equal(receipt.requests.length, 0);
    await page.locator('#run').click(); await finishResponse();
    assert.equal(receipt.requests.length, 1);
    await retained('maximum-response'); // Expected preimage RED: unsupported_presentation_contract.

    const seen = new Set();
    const firstCheckbox = page.locator('#finding-list .finding input[type="checkbox"]').first();
    const checkedID = await firstCheckbox.getAttribute('id'); await firstCheckbox.check();
    for (;;) {
      const mounted = await page.locator('#analysis-report .finding-toggle').evaluateAll(nodes => nodes.map(node => node.dataset.findingIndex));
      assert.ok(mounted.length > 0);
      assert.ok(receipt.finding_pages.length < maximum.analysis.findings.length, 'bounded page traversal');
      receipt.finding_pages.push(mounted.map(Number));
      let previous;
      for (const token of mounted) {
        const index = Number(token); assert.equal(seen.has(index), false, 'no duplicated finding range'); seen.add(index);
        const toggle = page.locator(`#analysis-report .finding-toggle[data-finding-index="${token}"]`);
        assert.equal(await toggle.evaluate(node => node.closest('article').dataset.presentationKey), `finding.${maximum.analysis.findings[index].code}`);
        await toggle.focus(); await toggle.press('Enter');
        const evidence = await toggle.evaluate(node => {
          const panel = document.getElementById(node.getAttribute('aria-controls'));
          return { expanded: node.getAttribute('aria-expanded'), focused: document.activeElement === node,
            id: panel?.id, connected: panel?.isConnected, rows: panel?.querySelectorAll('tbody tr').length,
            keys: [...node.closest('article').querySelectorAll('[data-semantic-key]')].map(item => item.dataset.semanticKey) };
        });
        assert.equal(evidence.expanded, 'true'); assert.equal(evidence.focused, true); assert.equal(evidence.connected, true);
        assert.ok(evidence.rows > 0); assert.deepEqual(evidence.keys,
          ['cause', 'next_action', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation']);
        if (previous) assert.equal(await page.locator('#' + previous).count(), 0);
        previous = evidence.id;
        assert.equal((await checkpoint(`evidence-${index}`)).panels, 1);
      }
      const next = page.locator('#finding-page-next');
      if (!(await next.count()) || await next.isDisabled()) {
        await page.locator('#analysis-report .finding-toggle[aria-expanded="true"]').click(); break;
      }
      assert.equal(await page.locator('#finding-page-previous').isDisabled(), receipt.finding_pages.length === 1);
      assert.equal(await page.locator('#finding-page-status').getAttribute('aria-live'), 'polite');
      await page.evaluate(() => { window.web02Budget.retiredPage = [document.querySelector('#finding-page-next'),
        document.querySelector('#finding-page-previous'), document.querySelector('#finding-list .finding-toggle')]; });
      await next.focus(); await next.press('Enter');
      assert.equal(await page.locator('#' + previous).count(), 0);
      assert.equal(await page.locator('#finding-list .finding-toggle').first().evaluate(node => document.activeElement === node), true);
      const stale = await page.evaluate(() => {
        const focused = document.activeElement, status = document.querySelector('#finding-page-status').textContent;
        for (const control of window.web02Budget.retiredPage) control.click();
        return { focused: document.activeElement === focused, samePage: document.querySelector('#finding-page-status').textContent === status };
      });
      assert.deepEqual(stale, { focused: true, samePage: true });
      assert.equal((await checkpoint(`page-${receipt.finding_pages.length + 1}`)).panels, 0);
    }
    assert.deepEqual([...seen].sort((a, b) => a - b), maximum.analysis.findings.map((_, index) => index));
    let backwards = 0;
    while (await page.locator('#finding-page-previous').count() && !(await page.locator('#finding-page-previous').isDisabled())) {
      assert.ok(++backwards < receipt.finding_pages.length, 'bounded backward traversal');
      await page.locator('#finding-page-previous').focus(); await page.locator('#finding-page-previous').press('Enter');
      assert.equal(await page.locator('#finding-list .finding-toggle').first().evaluate(node => document.activeElement === node), true);
      await retained(`previous-${backwards}`);
    }
    assert.equal(await page.locator('#' + checkedID).isChecked(), true, 'checklist state survives paging');
    receipt.all_finding_reachability = { passed: true, findings: seen.size, pages: receipt.finding_pages.length };
    assert.equal((await checkpoint('collapsed')).panels, 0);
    receipt.screenshots = ['report-overview.png'];
    await page.locator('#analysis-title').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(output, receipt.screenshots[0]), fullPage: false });
    if (await page.locator('#finding-page-next').count()) {
      receipt.screenshots.push('finding-pagination.png');
      await page.locator('#finding-page-next').scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, receipt.screenshots[1]), fullPage: false });
    }
    async function download(selector, filename) {
      const event = page.waitForEvent('download'); await page.locator(selector).click(); const item = await event;
      assert.equal(await item.failure(), null); assert.equal(item.suggestedFilename(), filename);
      const stream = await item.createReadStream(); assert.ok(stream);
      const chunks = []; let size = 0;
      for await (const chunk of stream) { size += chunk.length; assert.ok(size <= 8 * 1024 * 1024, 'bounded download'); chunks.push(chunk); }
      const bytes = Buffer.concat(chunks); fs.writeFileSync(path.join(output, filename), bytes, { flag: 'wx' });
      return { text: bytes.toString('utf8'), sha256: sha256(bytes), bytes: size };
    }
    const raw = await download('#download', `checknetwork-${maximum.id}.json`);
    assert.deepEqual(JSON.parse(raw.text), JSON.parse(JSON.stringify(accepted.parsed.report)));
    await page.locator('#report-comparison summary').click();
    await page.locator('#compare-report').setInputFiles({ name:'previous.json', mimeType:'application/json', buffer:Buffer.from(raw.text) });
    await page.waitForFunction(() => document.querySelector('#comparison-result').textContent.startsWith('File → current'));
    assert.ok(await page.locator('#comparison-result').evaluate(el => el.scrollWidth <= el.clientWidth));
    await page.locator('#report-comparison summary').click();
    const human = await download('#download-human', 'checknetwork-human-report.md');
    for (const key of ['cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action']) {
      assert.deepEqual(human.text.split('\n').filter(line => line.startsWith(`### ${key} [`)),
        maximum.analysis.findings.map(finding => `### ${key} [finding.${finding.code}]`));
    }
    receipt.exports = { raw: { sha256: raw.sha256, bytes: raw.bytes }, human: { sha256: human.sha256, bytes: human.bytes } };
    for (const view of ['topology', 'ip-labels']) {
      await page.evaluate(() => { window.web02Budget.staleToggle = document.querySelector('#analysis-report .finding-toggle'); });
      await page.locator(`[data-view-link="${view}"]`).click(); await checkpoint(view);
      assert.equal(await page.locator('#analysis-report .finding-toggle').count(), 0);
      await page.locator('[data-view-link="diagnostics"]').click(); await retained(`return-${view}`);
      await page.evaluate(() => window.web02Budget.staleToggle.click());
      assert.equal((await checkpoint(`retired-${view}`)).panels, 0);
    }
    assert.equal(receipt.requests.length, 1, 'details, downloads and navigation must not refetch');
    await page.evaluate(() => { window.web02Budget.staleToggle = document.querySelector('#analysis-report .finding-toggle'); });
    await page.locator('#timeout').fill('6000'); await noExport('input-changed');
    await page.locator('#run').click(); await finishResponse(); await retained('recovered-owner');
    assert.equal(receipt.requests.length, 2);
    await page.evaluate(() => { window.web02Budget.staleToggle = document.querySelector('#analysis-report .finding-toggle'); });
    const third = page.waitForRequest(request => new URL(request.url()).pathname === '/api/v1/reports');
    await page.locator('#run').click(); await third;
    assert.equal(await page.locator('#diagnostics-workspace').getAttribute('data-state'), 'loading');
    await noExport('successor-pending');
    successor.resolve(); await finishResponse(); await retained('successor-ready');
    assert.equal(receipt.requests.length, 3);
    await page.evaluate(() => window.web02Budget.staleToggle.click());
    assert.equal((await checkpoint('successor-retires-old-controls')).panels, 0);
    await page.evaluate(() => { window.web02Budget.staleToggle = document.querySelector('#analysis-report .finding-toggle'); });
    const fourth = page.waitForRequest(request => new URL(request.url()).pathname === '/api/v1/reports');
    await page.locator('#run').click(); await fourth;
    cancelRequested = true; await page.locator('#cancel-diagnostics').click(); await noExport('cancelled');
    cancelled.resolve(); await Promise.all([...routes]);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    await noExport('late-cancelled-delivery');
    assert.equal(await page.locator('#diagnostics-workspace').getAttribute('data-state'), 'cancelled');
    assert.equal(receipt.requests.length, 4); assert.equal(receipt.download_events, 2);
    receipt.served_assets = [...served].sort();
    assert.ok(served.has('/app.js') && served.has('/state.js'), 'actual app/parser modules must be served');
    receipt.passed = true;
  } catch (error) { recordError(error); }
  finally {
    // Only resources allocated by this invocation are closed. No process scans,
    // borrowed server termination, dependency deletion or fixture writes.
    successor.resolve(); cancelled.resolve();
    if (page) receipt.failure_state = await page.evaluate(() => ({
      state: document.querySelector('#diagnostics-workspace')?.dataset.state,
      elements: document.querySelectorAll('*').length, peak: window.web02Budget?.peak,
      error: document.querySelector('#error')?.textContent.slice(0, 500)
    })).catch(() => null);
    try {
      if (receipt.source_sha256) assert.deepEqual(hashes(), receipt.source_sha256, 'source changed during browser acceptance');
    } catch (error) { recordError(error); }
    try { if (context) await context.close(); } catch (error) { recordError(error); }
    try { if (browser) await browser.close(); receipt.cleanup.browser_closed = true; } catch (error) { recordError(error); }
    try {
      if (server?.listening) { server.closeAllConnections(); await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
      receipt.cleanup.server_closed = true;
    } catch (error) { recordError(error); }
    receipt.passed = receipt.passed && receipt.error_count === 0 && receipt.cleanup.browser_closed && receipt.cleanup.server_closed;
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
  }
  assert.equal(receipt.passed, true, `WEB-02 bounded-report browser acceptance failed; see ${path.join(output, 'results.json')}`);
})().catch(error => { console.error(String(error.stack || error).slice(0, 4000)); process.exitCode = 1; });
