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

async function checkResultArrival(page) {
  const arrival = await page.evaluate(() => ({
    focus: document.activeElement.id,
    titleTop: document.querySelector('#analysis-title').getBoundingClientRect().top,
    verdictBottom: document.querySelector('.analysis-verdict strong').getBoundingClientRect().bottom,
    height: innerHeight
  }));
  assert.equal(arrival.focus, 'analysis-title');
  assert.ok(arrival.titleTop >= 0 && arrival.verdictBottom <= arrival.height, `result must arrive in view: ${JSON.stringify(arrival)}`);
}

async function checkConsole(page, width) {
  async function checkContrast() {
    const pairs = await page.evaluate(() => {
      const luminance = rgb => {
        const [r, g, b] = rgb.match(/\d+/g).map(channel => {
          const number = Number(channel) / 255;
          return number <= 0.04045 ? number / 12.92 : ((number + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return ['#run', '.main-nav a.active', '#add-target', '#target-count', '#preset-host', '#samples-help'].map(selector => {
        const el = document.querySelector(selector);
        let parent = el;
        while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement;
        const fg = luminance(getComputedStyle(el).color);
        const bg = luminance(getComputedStyle(parent).backgroundColor);
        return [selector, (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)];
      });
    });
    for (const [name, ratio] of pairs) assert.ok(ratio >= 4.5, `${name} contrast ${ratio}`);
  }
  const colors = () => page.evaluate(() => ['body', '#check-form', '#run'].map(selector =>
    getComputedStyle(document.querySelector(selector)).backgroundColor));
  const day = ['rgb(243, 246, 250)', 'rgb(255, 255, 255)', 'rgb(0, 111, 102)'];
  assert.deepEqual(await colors(), day, 'the default workspace should match the light console palette');
  await checkContrast();
  const nav = page.locator('.main-nav');
  const toggle = page.locator('#sidebar-toggle');
  const theme = page.locator('#theme-toggle');
  const preset = page.locator('#preset-host');
  await preset.fill('draft.example');
  if (width === 1440) {
    const before = await page.locator('#check-form').boundingBox();
    const sidebar = await nav.boundingBox();
    assert.ok(sidebar.x + sidebar.width < (await preset.boundingBox()).x);
    await toggle.press('Enter');
    assert.ok((await nav.boundingBox()).width < sidebar.width);
    assert.ok((await page.locator('#check-form').boundingBox()).width > before.width);
    assert.equal(await nav.getByRole('link', { name: '통합 진단' }).count(), 1);
    await toggle.press('Space');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  } else {
    assert.equal(await toggle.isVisible(), false);
  }
  await theme.press('Space');
  assert.equal(await preset.inputValue(), 'draft.example');
  assert.equal(await theme.getAttribute('aria-pressed'), 'true');
  const night = await colors();
  assert.deepEqual(night, ['rgb(10, 16, 28)', 'rgb(18, 28, 44)', 'rgb(119, 216, 179)']);
  await checkContrast();
  await page.reload();
  await page.locator('#theme-toggle[aria-pressed="true"]').waitFor();
  assert.deepEqual(await colors(), night);
  await theme.click();
  assert.deepEqual(await colors(), day);
}

async function checkSetupLayout(page, width, lang) {
  const original = page.viewportSize();
  const host = page.locator('#preset-host');
  for (const size of width === 375 ? [320, 375, 390, 480] : [621, 701, 768, 900, 1050, 1051, 1199, 1200, 1366]) {
    await page.setViewportSize({ width: size, height: size === 375 ? 812 : 768 });
    // Let Chromium apply the new media queries before measuring native fields.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layout = await page.evaluate(() => {
      window.scrollTo(0, 0);
      const nav = document.querySelector('.main-nav');
      const rows = [...document.querySelectorAll('#targets .target-row')];
      const context = document.createElement('canvas').getContext('2d');
      const fits = (field, text, arrow = 0) => {
        const css = getComputedStyle(field);
        context.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
        return field.clientWidth >= context.measureText(text).width + parseFloat(css.paddingLeft) + parseFloat(css.paddingRight) + arrow;
      };
      return {
        height: innerHeight,
        presetEnd: document.querySelector('#symptom-presets').getBoundingClientRect().right,
        checkStart: document.querySelector('#check-form').getBoundingClientRect().left,
        navFits: document.documentElement.scrollWidth <= innerWidth && nav.scrollWidth <= nav.clientWidth
          && [...nav.querySelectorAll('a')].every(link => link.offsetHeight >= 44 && link.scrollWidth <= link.clientWidth),
        repeatFits: fits(document.querySelector('#samples'), '10', 18) && fits(document.querySelector('#timeout'), '30000', 18)
          && document.querySelector('#check-form').scrollWidth <= document.querySelector('#check-form').clientWidth,
        runBottom: document.querySelector('#run').getBoundingClientRect().bottom,
        checksFit: rows.every(row => {
          const kind = row.querySelector('select'), address = row.querySelector('input');
          const status = row.querySelector('.expected');
          return [...kind.options].every(option => fits(kind, option.text, 18)) && fits(address, address.value)
            && (status.hidden || fits(status, '599', 18)) && row.scrollWidth <= row.clientWidth;
        }),
        removeEdges: rows.map(row => row.querySelector('button').getBoundingClientRect().right),
        expectation: document.querySelector('.expected:not([hidden])').labels[0]?.innerText,
        presetFits: fits(document.querySelector('#preset-host'), 'example.com') &&
          document.querySelector('#symptom-presets').scrollWidth <= document.querySelector('#symptom-presets').clientWidth,
        settingsFit: document.querySelector('.product-header').scrollWidth <= document.querySelector('.product-header').clientWidth
      };
    });
    const evidence = `${size}: ${JSON.stringify(layout)}`;
    assert.ok(layout.navFits && layout.settingsFit && layout.presetFits && layout.checksFit && layout.repeatFits, evidence);
    assert.equal(new Set(layout.removeEdges).size, 1, evidence);
    assert.match(layout.expectation, lang === 'ko' ? /기대 상태/ : /Expect/, evidence);
    if (size >= 1200) assert.ok(layout.presetEnd < layout.checkStart, `keep preset drafts separate from the submitted list: ${evidence}`);
    if (size === 375 || size >= 768) assert.ok(layout.runBottom <= layout.height, `default check action should fit the viewport: ${evidence}`);
    await host.fill('example.com');
    const label = await host.evaluate(field => {
      const caption = field.labels[0];
      const box = caption.getBoundingClientRect();
      const center = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return { text: caption.innerText, visible: caption.clientWidth >= caption.scrollWidth
        && box.height >= parseFloat(getComputedStyle(caption).fontSize) && caption.contains(center) };
    });
    assert.equal(label.text, lang === 'ko' ? '도메인 또는 IP' : 'Domain or IP');
    assert.ok(label.visible, `keep the host label visible after typing at ${size}/${lang}`);
    await host.clear();
  }
  if (width === 375) {
    await page.locator('#connection-settings summary').click();
    await page.locator('#apply-bearer').click(); // Empty draft: exercise feedback without storing a credential.
    for (const size of [320, 375, 621]) {
      await page.setViewportSize({ width: size, height: 768 });
      const settings = await page.locator('.connection-grid').evaluate(grid => {
        const css = getComputedStyle(grid);
        const available = grid.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        const fields = [...grid.querySelectorAll('#api-base-url, #bearer-token, #credential-status')];
        return fields.every(field => field.offsetWidth >= available - 1) && grid.scrollWidth <= grid.clientWidth
          && document.querySelector('.lead').getBoundingClientRect().bottom <= grid.parentElement.getBoundingClientRect().top;
      });
      assert.ok(settings, `open settings must use the full mobile column at ${size}/${lang}`);
    }
    await page.locator('#connection-settings summary').click();
  }
  await page.setViewportSize(original);
}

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
    let sampleRequests = 0;
    fixture = http.createServer((request, response) => {
      if (request.url === '/warning') response.statusCode = 503;
      if (request.url === '/repeat' && ++sampleRequests === 1) response.statusCode = 503;
      response.end('owned local TCP/HTTP fixture');
    });
    await new Promise((resolve, reject) => { fixture.once('error', reject); fixture.listen(0, '127.0.0.1', resolve); });
    const target = `127.0.0.1:${fixture.address().port}`;
    const base = await startAPI(); receipt.origin = base;
    for (const name of ['index.html', 'styles.css', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js', 'topology-model.js', 'topology-presentation.js', 'topology-renderer.js', 'topology-visualizer.js', 'geo-map.js']) {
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
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.viewLink), 'diagnostics');
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement.dataset.viewLink), 'topology');
      await page.locator('#connection-settings summary').focus();
      await page.keyboard.press('Tab');
      assert.ok(await page.locator('#preset-host').evaluate(input => input === document.activeElement && parseFloat(getComputedStyle(input).outlineWidth) >= 2),
        'keyboard focus on the first editable field needs a visible outline');
      await checkConsole(page, width);
      await checkSetupLayout(page, width, 'ko');
      while (await page.locator('#targets .target-row').count() > 1) await page.locator('#targets .target-row').last().locator('button').click();
      const row = page.locator('#targets .target-row').first();
      await row.locator('select').selectOption('tcp');
      await row.locator('input').first().fill(target);
      const reportResponse = page.waitForResponse(r => r.url() === `${base}/api/v1/reports?geo_details=1` && r.request().method() === 'POST');
      await page.locator('#run').click();
      const actual = await reportResponse;
      assert.equal(actual.status(), 200);
      const report = await actual.json();
      assert.equal(Object.hasOwn(actual.request().postDataJSON().targets[0], 'samples'), false);
      assert.equal(report.results[0].status, 'healthy');
      assert.equal(report.results[0].kind, 'tcp');
      await page.waitForFunction(() => document.querySelector('#diagnostics-workspace').dataset.state === 'ready');
      await checkResultArrival(page);
      for (const size of width === 375 ? [320, 375] : [768, 1440]) {
        await page.setViewportSize({ width: size, height: 1000 });
        const summary = await page.locator('#summary').evaluate(root => ({
          width: root.clientWidth, scrollWidth: root.scrollWidth,
          headline: root.querySelector('.status-line').clientWidth,
          observation: root.querySelector('dl > div:nth-child(5) dd').clientWidth
        }));
        assert.ok(summary.width >= summary.scrollWidth && summary.headline >= summary.width * 0.8 && summary.observation > 180,
          `readable result at ${size}: ${JSON.stringify(summary)}`);
      }
      receipt.cases.push({ width, view: 'diagnostics', source: 'real Go API + owned local TCP endpoint', status: report.results[0].status });
      await page.screenshot({ path: path.join(output, `diagnostics-${width}.png`), fullPage: true });
      const saved = page.waitForEvent('download');
      await page.locator('#download').click();
      const localFile = await (await saved).path();
      const runAdditional = async () => {
        const pending = page.waitForResponse(r => r.url() === `${base}/api/v1/reports?geo_details=1` && r.request().method() === 'POST');
        await page.locator('#run').click();
        const response = await pending;
        assert.equal(response.status(), 200);
        await page.waitForFunction(() => document.querySelector('#diagnostics-workspace').dataset.state === 'ready');
        return { sent: response.request().postDataJSON().targets[0], received: await response.json() };
      };
      await row.locator('select').selectOption('dns');
      await row.locator('input').first().fill('localhost');
      await page.locator('#extra-checks summary').click();
      await page.locator('#dns-record').selectOption('MX');
      const dns = await runAdditional();
      assert.equal(dns.sent.dns_record, 'MX');
      assert.deepEqual(dns.received.dns_records, [{ result_index: 0, record: 'MX', count: 0, outcome: 'not_configured' }]);
      assert.match(await page.locator('#analysis-report').innerText(), /MX.*미설정/);
      await page.locator('#dns-record').selectOption('');
      await row.locator('select').selectOption('tcp');
      await row.locator('input').first().fill(target);
      await page.locator('#compare-families').check();
      const tcp = await runAdditional();
      assert.equal(tcp.sent.compare_families, true);
      assert.equal(tcp.received.family_comparisons[0].ipv4.outcome, 'connected');
      assert.deepEqual(tcp.received.family_comparisons[0].ipv6, { outcome: 'absent' });
      assert.match(await page.locator('#analysis-report').innerText(), /IPv4.*IPv6.*주소 없음/);
      const beforeCompare = requests.length;
      await page.locator('#report-comparison summary').click();
      await page.locator('#compare-report').setInputFiles(localFile);
      await page.waitForFunction(() => document.querySelector('#comparison-result').textContent.includes('파일 → 현재'));
      const delta = await page.locator('#comparison-result').innerText();
      assert.match(delta, /TCP.*1 → 1.*ms → .*ms/);
      assert.ok(!delta.includes(target));
      assert.equal(requests.length, beforeCompare, 'comparing a download must not contact any server');
      await page.locator('#report-comparison summary').click();
      await page.locator('#extra-checks summary').click();
      const priorRequests = requests.length;
      await page.locator('#preset-host').fill('example.test');
      let dialogType;
      page.once('dialog', async dialog => { dialogType = dialog.type(); await dialog.dismiss(); });
      await page.locator('[data-symptom="website"]').click();
      assert.equal(dialogType, 'confirm');
      assert.equal(await row.locator('input').first().inputValue(), target);
      assert.ok(await page.locator('#download').isEnabled());
      await page.locator('#run').click();
      assert.equal(await page.evaluate(() => document.activeElement.id), 'preset-host');
      assert.equal(requests.length, priorRequests, 'a pending preset must not submit previous targets');
      // Exercise translated facts from a real HTTP observation, not a mocked report.
      for (const lang of ['ko', 'en']) {
        await page.setViewportSize({ width, height: width === 375 ? 667 : 900 });
        await page.goto(`${base}/?lang=${lang}`);
        assert.equal(await page.locator('html').getAttribute('lang'), lang);
        if (lang === 'en') await checkSetupLayout(page, width, lang);
        const previousRequests = requests.length;
        const host = page.locator('#preset-host');
        await host.fill('127.0.0.1');
        await host.press('Enter');
        await page.locator('[data-symptom="website"]').click();
        const addresses = page.locator('#targets input:not(.expected)');
        assert.deepEqual(await addresses.evaluateAll(inputs => inputs.map(i => i.value)), ['https://127.0.0.1', 'http://127.0.0.1']);
        assert.ok(await addresses.first().evaluate(input => input === document.activeElement));
        assert.equal(requests.length, previousRequests, 'preparing a preset is local only');
        await page.locator('#targets .icon-button').first().click();
        assert.ok(await page.locator('#targets .icon-button').isDisabled());
        const warningRow = page.locator('#targets .target-row').first();
        assert.equal(await warningRow.locator('select').inputValue(), 'http');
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
        await checkResultArrival(page);
        await page.setViewportSize({ width, height: 1000 });
        assert.doesNotMatch(await page.locator('#summary').textContent(), /도달 불가|도달하지 못|could not be reached|observation was unreachable/);
        const measurements = page.locator('.secondary-results > summary');
        await measurements.click();
        const chart = page.locator('#results .phase-chart');
        assert.ok(await chart.isVisible());
        assert.ok((await chart.locator('[data-phase="ttfb_ms"]').textContent()).endsWith(`${timing.ttfb_ms} ms`));
        assert.match(await chart.locator('[data-phase="dns_ms"]').textContent(), lang === 'ko' ? /미관측/ : /Not observed/);
        assert.ok(await chart.evaluate(el => el.scrollWidth <= el.clientWidth && [...el.children].every(c => c.scrollWidth <= c.clientWidth)));
        await measurements.click();
        assert.match(await finding.locator('[data-semantic-key="cause"]').textContent(), lang === 'ko' ? /관측한 HTTP 상태 코드/ : /observed HTTP status/);
        assert.match(await finding.locator('[data-semantic-key="next_action"]').textContent(), lang === 'ko' ? /기대 상태 코드를 확인/ : /configured status expectation/);
        const action = finding.locator('input[type="checkbox"]');
        const alignment = await action.evaluate(input => {
          const box = input.getBoundingClientRect();
          const label = input.labels[0].getBoundingClientRect();
          return { width: box.width, gap: label.left - box.right, offset: box.top - label.top };
        });
        assert.ok(alignment.width >= 18 && alignment.width <= 32 && alignment.gap >= 0 && alignment.gap <= 16 && Math.abs(alignment.offset) <= 12,
          `next step checkbox should sit beside its label at ${width}/${lang}: ${JSON.stringify(alignment)}`);
        await finding.locator('label').click();
        assert.ok(await action.isChecked());
        await finding.locator('.finding-toggle').click();
        assert.ok(await action.isChecked());
        assert.match(await finding.locator('[data-semantic-key="supporting_evidence"]').textContent(), lang === 'ko' ? /관측 HTTP 상태: 503/ : /Observed HTTP status: 503/);
        assert.match(await finding.locator('[data-semantic-key="coverage_limitation"]').textContent(), lang === 'ko' ? /종단 간 정상 여부/ : /end-to-end application health/);
        const evidence = await finding.locator('.evidence-scroll').evaluate(scroller => {
          const panel = scroller.closest('.finding-panel');
          const box = scroller.getBoundingClientRect();
          return { width: panel.clientWidth, content: panel.scrollWidth, right: box.right, edge: scroller.closest('article').getBoundingClientRect().right };
        });
        assert.ok(evidence.content <= evidence.width && evidence.right <= evidence.edge,
          `expanded evidence must fit the finding at ${width}/${lang}: ${JSON.stringify(evidence)}`);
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

        // Use the real form, API, checker and parser: 503 then two 200 responses.
        sampleRequests = 0;
        await page.setViewportSize({ width, height: width === 375 ? 667 : 900 });
        const endpoint = `${base}/api/v1/reports?geo_details=1`;
        const before = requests.filter(url => url === endpoint).length;
        const address = `http://${target}/repeat`;
        await warningRow.locator('input').first().fill(address);
        const samples = page.locator('#samples');
        await samples.fill('11');
        await page.locator('#run').click();
        assert.ok(await samples.evaluate(field => field.validity.rangeOverflow && field === document.activeElement));
        assert.equal(requests.filter(url => url === endpoint).length, before);
        const repeated = page.waitForResponse(r => r.url() === endpoint && r.request().method() === 'POST');
        // Capture the real pending layout synchronously, even on a fast loopback response.
        await page.locator('#check-form').evaluate(form => form.addEventListener('submit', () => {
          const run = form.querySelector('#run').getBoundingClientRect();
          const cancel = form.querySelector('#cancel-diagnostics').getBoundingClientRect();
          window.pendingLayout = { sameRow: Math.abs(run.top - cancel.top) <= 2 && cancel.left >= run.right,
            fits: cancel.width >= 44 && cancel.right <= form.getBoundingClientRect().right && form.scrollWidth <= form.clientWidth };
        }, { once: true }));
        await samples.fill('3');
        await samples.press('Enter');
        const reply = await repeated;
        assert.deepEqual(await page.evaluate(() => window.pendingLayout), { sameRow: true, fits: true });
        assert.equal(reply.status(), 200);
        assert.deepEqual(reply.request().postDataJSON(), { targets: [{ kind: 'http', address, expected_status: 200, samples: 3 }], timeout_ms: 5000 });
        const body = await reply.json();
        assert.equal(sampleRequests, 3);
        assert.equal(requests.filter(url => url === endpoint).length, before + 1);
        assert.equal(body.results[0].status, 'healthy');
        const stats = body.results[0].details.sample_stats;
        assert.deepEqual([stats.count, stats.successes, stats.failures, stats.success_rate], [3, 2, 1, 67]);
        assert.ok(body.analysis.findings.some(f => f.code === 'intermittent_connectivity'));
        await page.waitForFunction(() => ['ready', 'error'].includes(document.querySelector('#diagnostics-workspace').dataset.state));
        assert.equal(await page.locator('#diagnostics-workspace').getAttribute('data-state'), 'ready');
        await checkResultArrival(page);
        assert.match(await page.locator('#summary .status-line').innerText(), lang === 'ko' ? /반복.*실패/ : /failed/i);
        assert.match(await page.locator('#summary .status-line').innerText(), lang === 'ko' ? /3회 중 1회 실패/ : /1 of 3 repeat runs failed/);
        const row = page.locator('[data-analysis-section="samples"] li');
        const bar = await row.locator('strong').evaluate(el => {
          const style = getComputedStyle(el, '::after');
          return { rate: style.getPropertyValue('--success-rate'), height: parseFloat(style.height), paint: style.backgroundImage };
        });
        assert.equal(bar.rate, '67%');
        assert.ok(bar.height >= 4 && bar.paint.includes('67%'), `rate bar must reflect measured runs: ${JSON.stringify(bar)}`);
        const text = await row.innerText();
        assert.match(text, lang === 'ko' ? /성공률 67%.*성공 2회.*실패 1회/s : /67% success.*2 succeeded.*1 failed/s);
        assert.ok(text.includes(`p50 ${stats.p50_ms} ms`) && text.includes(`p95 ${stats.p95_ms} ms`));
        assert.ok(!text.includes(target));
        assert.ok(await row.evaluate(item => item.scrollWidth <= item.clientWidth && item.getBoundingClientRect().right <= innerWidth));
        await page.locator('.secondary-results summary').click();
        for (const size of width === 375 ? [320, 414, 700] : [768, width]) {
          await page.setViewportSize({ width: size, height: 768 });
          assert.ok(await page.locator('#results .result').evaluate(item => item.clientWidth > 0 && item.scrollWidth <= item.clientWidth
            && [...item.children].every(field => field.scrollWidth <= field.clientWidth + 1)), `measurement overflow at ${size}/${lang}`);
        }
        await page.setViewportSize({ width, height: width === 375 ? 667 : 900 });
      }
      await page.goto(base);
      // Topology/Geo below intentionally replay a producer fixture, never claim live path measurements.
      await page.route(`${base}/api/v1/reports?geo_details=1`, route => route.fulfill({ status: 200, contentType: 'application/json', body: topology }));
      await page.locator('[data-view-link="topology"]').click();
      if (width > 700) {
        const original = page.viewportSize();
        for (const size of [701, 768, 900]) {
          await page.setViewportSize({ width: size, height: original.height });
          await page.waitForFunction(expected => innerWidth === expected, size);
          assert.ok(await page.locator('.topology-inputs').evaluate(grid => grid.scrollWidth <= grid.clientWidth
            && document.querySelector('#run-topology').getBoundingClientRect().right <= innerWidth), `topology form overflow at ${size}`);
        }
        await page.setViewportSize(original);
      }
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
    // Focus the next draft in the submitting task, before the real 401 can arrive.
    const host = page.locator('#preset-host');
    await host.fill('127.0.0.1');
    await page.locator('[data-symptom="ssh"]').click();
    await page.locator('#targets select').selectOption('tcp');
    await page.locator('#targets input').first().fill(target);
    await page.evaluate(() => {
      document.querySelector('#check-form').addEventListener('submit', () => document.querySelector('#preset-host').focus(), { once: true });
    });
    const rejection = page.waitForResponse(r => r.url() === `${publicBase}/api/v1/reports?geo_details=1` && r.request().method() === 'POST');
    await page.locator('#run').click();
    assert.equal((await rejection).status(), 401);
    await page.locator('#request-alert').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'preset-host');
    await page.keyboard.type('draft.example');
    assert.equal(await host.inputValue(), 'draft.example');
    // Use the owned loopback fixture: public policy must reject it before a dial.
    // Exercise both the persisted origin and the real authenticated response.
    const expiryEndpoint = `${publicBase}/api/v1/tls-expiry`;
    const expiryCalls = [];
    page.on('request', request => {
      if (request.url() === expiryEndpoint) expiryCalls.push(request.postDataJSON());
    });
    await page.locator('[data-view-link="tls-expiry"]').click();
    await page.locator('#tls-sites').fill(`${target}\nhttps://${target}/discard?private`);
    await page.locator('#tls-add').click();
    await page.reload();
    await page.locator('#tls-rows [data-tls-retry]').waitFor();
    assert.equal(await page.locator('#tls-rows tr').count(), 1);
    assert.deepEqual(expiryCalls, [], 'saving and restoring a site must not check it');
    await page.locator('#connection-settings summary').click();
    await page.locator('#public-auth-enabled').check();
    await page.locator('#bearer-token').fill('test-only-embedded-key');
    await page.locator('#apply-bearer').click();
    const expiryResponse = page.waitForResponse(r => r.url() === expiryEndpoint);
    await page.locator('#tls-check').click();
    assert.deepEqual((await (await expiryResponse).json()).results,
      [{ address: `https://${target}`, error_code: 'network_policy_blocked' }]);
    assert.deepEqual(expiryCalls, [{ sites: [`https://${target}`] }]);
    await page.locator('#tls-rows [data-state="failed"]').waitFor();
    await page.locator('[data-tls-filter="month"]').click();
    assert.equal(await page.locator('#tls-rows tr').count(), 0, 'failed checks are not renewal dates');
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
