// WEB-04, actual app + native SELECT keyboard focus. Frozen producer-fixture
// interception only: no Go/backend/provider/tile requests and no context query.
// Parent runs only after fresh WEB-02 integration and its owned RED admission:
// PLAYWRIGHT_PATH=/installed/playwright node frontend/geo-focus.browser.cjs NEW_OUTPUT
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const arg = process.argv[2];
assert.ok(arg, 'a NEW owned output directory is required');
const output = path.resolve(arg);
// Refuse existing output instead of overwriting another run's evidence.
fs.mkdirSync(output, { mode: 0o700 });
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const save = (name, data) => fs.writeFileSync(path.join(output, name), JSON.stringify(data, null, 2) + '\n');
const assets = ['index.html', 'styles.css', 'app.js', 'lexicon.js', 'common-prefix.js', 'state.js', 'topology-model.js', 'topology-presentation.js', 'topology-visualizer.js', 'topology-renderer.js', 'geo-map.js'];
const sourceBytes = Object.fromEntries(assets.map(name => [name, fs.readFileSync(path.join(__dirname, name))]));
const source = Object.fromEntries(assets.map(name => [name, hash(sourceBytes[name])]));
const fixturePath = path.join(__dirname, '../testdata/geo-details-rich-compact-report.json');
const fixtureBytes = fs.readFileSync(fixturePath), fixtureSHA256 = hash(fixtureBytes);
const fixture = JSON.parse(fixtureBytes.toString('utf8'));
const executable = process.env.GEO_FOCUS_CHROMIUM || chromium.executablePath();
const provenance = { kind: 'frozen Go producer fixture intercepted in browser; not live API/provider acceptance', frontend: __dirname, source, fixturePath, fixtureSHA256, harnessSHA256: hash(fs.readFileSync(__filename)) };
let server, browser, page, base, tempRoot;
const runs = [];
save('ownership.json', { pid: process.pid, output, ...provenance });

(async () => {
 try {
  const scratch = process.env.TMPDIR;
  assert.ok(scratch && path.isAbsolute(scratch), 'set TMPDIR to the approved scratch directory before launch');
  tempRoot = fs.mkdtempSync(path.join(fs.realpathSync(scratch), 'gf-'));
  save('ownership.json', { pid: process.pid, output, tempRoot, executable, ...provenance });
  // Serve this invocation's immutable asset snapshot; no backend forwarding.
  server = http.createServer((req, res) => {
   const url = new URL(req.url, 'http://127.0.0.1');
   const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
   req.resume();
   if (req.method !== 'GET' || url.search || !assets.includes(name)) { res.writeHead(404);res.end();return; }
   res.writeHead(200, { 'Content-Type': name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html', 'Cache-Control': 'no-store' });
   res.end(sourceBytes[name]);
  });
  await new Promise((resolve, reject) => { server.once('error', reject);server.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  save('ownership.json', { pid: process.pid, output, tempRoot, base, executable, ...provenance });
  for (const name of assets) {
   const response = await fetch(`${base}/${name}`);
   assert.equal(response.status, 200);
   assert.deepEqual(Buffer.from(await response.arrayBuffer()), sourceBytes[name], `served source: ${name}`);
  }
  browser = await chromium.launch({ executablePath: executable, env: { ...process.env, TMPDIR: tempRoot } });
  for (const width of [1440, 375]) {
   page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
   page.setDefaultTimeout(10000);
   const errors = [], external = [], unexpected = [], posts = [], delivered = {}, checks = [], selections = [];
   const run = { width, errors, external, unexpected, posts, delivered, selections };
   runs.push(run);
   page.on('pageerror', error => errors.push(error.message));
   page.on('response', response => {
    const url = new URL(response.url()), name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (url.origin === base && assets.includes(name)) checks.push(response.body().then(bytes => ({ name, sha256: hash(bytes) }), error => ({ name, error: error.message })));
   });
   await page.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    if (request.method() === 'POST') posts.push({ url: request.url(), body: request.postData() });
    if (url.origin !== base) { external.push(request.url());return route.abort(); }
    if (request.method() === 'POST' && url.pathname === '/api/v1/reports' && url.search === '?geo_details=1') {
     return route.fulfill({ status: 200, contentType: 'application/json', body: fixtureBytes });
    }
    const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (request.method() === 'GET' && !url.search && assets.includes(name)) return route.continue();
    if (request.method() === 'GET' && url.pathname === '/favicon.ico') return route.fulfill({ status: 204, body: '' });
    // This includes /api/v1/ip-context: focus is never permission to query it.
    unexpected.push({ method: request.method(), url: request.url() });return route.abort();
   });
   await page.goto(base + '/#topology');
   await page.locator('#connection-settings summary').click();
   await page.locator('#api-base-url').fill(base);
   await page.locator('#connection-settings summary').click();
   const received = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/v1/reports');
   await page.locator('#run-topology').click();
   const response = await received;assert.equal(response.status(), 200);assert.deepEqual(await response.body(), fixtureBytes);
   await page.waitForFunction(() => document.querySelector('#topology-result').getAttribute('aria-busy') === 'false' && !!document.querySelector('.topology-canvas'));
   await page.locator('[data-view-link="geo-map"]').click();
   const ready = () => page.waitForFunction(() => document.querySelector('#geo-map-result').getAttribute('aria-busy') === 'false' && document.querySelector('.topology-geo-canvas')?.dataset.drawState === 'rendered');
   await ready();
   const select = page.locator('#geo-map-view [data-ip-context-select]');
   assert.equal(await select.evaluate(el => el.tagName), 'SELECT');
   assert.equal(await select.isDisabled(), false);
   await select.focus();
   for (const { key, address } of [{ key: 'Home', address: '1.1.1.1' }, { key: 'End', address: '9.9.9.9' }, { key: 'ArrowUp', address: '8.8.8.8' }, { key: 'ArrowUp', address: '2606:4700:4700::1111' }]) {
    assert.notEqual(await select.inputValue(), address, 'keyboard action must change the IP');
    assert.equal(await select.evaluate(el => document.activeElement === el), true);
    // Native keyboard operation; no selectOption, value assignment or refocus.
    await page.keyboard.press(key);await ready();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const observation = await page.evaluate(() => {
     const select = document.querySelector('#geo-map-view [data-ip-context-select]');
     return { value: select.value, activeTag: document.activeElement.tagName, activeIsCurrent: document.activeElement === select,
      address: document.querySelector('[data-ip-context-address]').textContent,
      nodeId: document.querySelector('.topology-geo-canvas').dataset.selectedNodeId,
      detail: document.querySelector('#geo-node-detail').textContent };
    });
    selections.push({ key, expectedAddress: address, ...observation });save('progress.json', { ...provenance, runs });
    const node = fixture.compact_topology.nodes.find(node => node.address === address);assert.ok(node);
    assert.equal(observation.value, address);assert.equal(observation.address, address);assert.equal(observation.nodeId, node.id);
    assert.ok(observation.detail.startsWith(address));
    assert.equal(posts.length, 1, 'selection never requests reports or IP context');
    assert.deepEqual(unexpected, []);assert.deepEqual(external, []);
    assert.equal(observation.activeTag, 'SELECT', 'Geo selection must not drop focus to BODY');
    assert.equal(observation.activeIsCurrent, true, 'current SELECT owns focus; replacement nodes are allowed');
    // Disabled pagination and hidden cancel leave the query as the next stop.
    // Tab only: never Enter/click the query or activate an external provider.
    await page.keyboard.press('Tab');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const queryFocused = await page.locator('#geo-map-view [data-ip-context-query]').evaluate(el => document.activeElement === el && !el.disabled);
    selections.at(-1).queryFocused = queryFocused;
    assert.equal(queryFocused, true, 'native Tab reaches the adjacent enabled query button');
    assert.equal(posts.length, 1);assert.deepEqual(unexpected, []);assert.deepEqual(external, []);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await select.evaluate(el => document.activeElement === el), true);
   }
   for (const check of await Promise.all(checks)) {
    assert.equal(check.error, undefined, `browser source response ${check.name}`);
    assert.equal(check.sha256, source[check.name], `browser source bytes ${check.name}`);delivered[check.name] = check.sha256;
   }
   assert.deepEqual(Object.keys(delivered).sort(), [...assets].sort(), 'the browser loaded the exact captured application assets');
   assert.deepEqual(posts.map(post => post.url), [base + '/api/v1/reports?geo_details=1']);
   assert.deepEqual(errors, []);assert.deepEqual(external, []);assert.deepEqual(unexpected, []);
   await page.screenshot({ path: path.join(output, `geo-select-focus-${width}.png`) });
   save('progress.json', { ...provenance, runs });await page.close();page = null;
  }
  for (const name of assets) assert.equal(hash(fs.readFileSync(path.join(__dirname, name))), source[name], `source changed during run: ${name}`);
  assert.equal(hash(fs.readFileSync(fixturePath)), fixtureSHA256);
  save('acceptance.json', { ...provenance, browser: browser.version(), executable, executableSHA256: hash(fs.readFileSync(executable)), runs });
 } catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  save('failure.json', { message: error.message, stack: error.stack, ...provenance, runs });throw error;
 } finally {
  try { await browser?.close(); }
  finally {
   if (server?.listening) { server.closeAllConnections();await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
   if (tempRoot && !browser?.isConnected()) fs.rmSync(tempRoot, { recursive: true, force: true });
   save('cleanup.json', { pid: process.pid, base, tempRoot, browserConnected: browser?.isConnected() ?? false, serverListening: server?.listening ?? false, tempRootExists: tempRoot ? fs.existsSync(tempRoot) : false });
  }
 }
 assert.equal(browser.isConnected(), false);assert.equal(server.listening, false);assert.equal(fs.existsSync(tempRoot), false);
 save('result.json', { verdict: 'PASS', ...provenance, runs });
 console.log('WEB-04 Geo native SELECT and Tab focus PASS; owned browser/server closed');
})().catch(error => { console.error(error);process.exitCode = 1; });
