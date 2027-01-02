'use strict';
const { chromium } = require('../frontend/node_modules/playwright');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const origin = process.argv[2];
const local = process.argv[3];
assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(origin, /^https:\/\/127\.0\.0\.1:\d+$/);
const generated = () => randomBytes(20).toString('hex');
const errors = [];
let step = 'launch';
const watch = page => {
  page.setDefaultTimeout(7500);
  page.on('pageerror', error => errors.push(error.name));
  page.on('dialog', dialog => dialog.accept());
  return page;
};
async function login(page, name, secret, path) {
  step = `login ${name} → ${path}`;
  await page.goto(origin + '/login');
  await page.fill('#name', name);
  await page.fill('#password', secret);
  await page.click('#login button:enabled');
  await page.waitForURL(origin + path);
  await page.waitForSelector('#logout:enabled');
}
async function api(page, path, data) {
  return page.evaluate(async ({ path, data }) => {
    const me = await (await fetch('/auth/me')).json();
    return (await fetch(path, { method: data ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json',
      'X-CheckNetwork': '1', 'X-CSRF-Token': me.csrf }, body: JSON.stringify(data) })).status;
  }, { path, data });
}
async function narrow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}
async function holdTargets(page, base, open, inspect) {
  const url = base + '/auth/targets';
  const held = Promise.withResolvers();
  await page.route(url, route => held.resolve(route), { times: 1 });
  await Promise.all([page.waitForRequest(url), open()]);
  const route = await held.promise;
  const response = await route.fetch();
  try {
    assert.equal(response.status(), 200);
    await inspect();
  } finally { await route.fulfill({ response }); }
}
async function withoutAssets(page, base, missing, open) {
  for (const path of missing) await page.route(base + path, route => route.abort(), { times: 1 });
  const failures = missing.map(path => page.waitForEvent('requestfailed', r => r.url() === base + path));
  await Promise.all([...failures, open()]);
}
async function hiddenWorkspace(page) {
  for (const selector of ['.console-sidebar', '.shell']) {
    const area = page.locator(selector);
    assert.ok(await area.isHidden());
    assert.ok(await area.evaluate(el => !!el.closest('[hidden][inert]')));
  }
}
async function recoverDeepLink(page, base) {
  const url = base + '/index.html?lang=en#ip-labels';
  const startup = page.locator('#console-startup');
  step = 'open IP labels';
  await page.goto(url);
  await page.waitForSelector('#ip-label-form');
  for (const path of ['/console.js', '/session.js', '/app.js']) {
    step = `${base === local ? 'local' : 'authenticated'} IP labels without ${path}`;
    await withoutAssets(page, base, [path], () => page.reload());
    const message = path === '/app.js' ? 'Console unavailable.' : 'Loading approved checks';
    await startup.getByRole('status').filter({ hasText: message }).waitFor();
    await hiddenWorkspace(page);
    assert.equal(page.url(), url);
    await startup.getByText('Reload', { exact: true }).click();
    await page.waitForSelector('.console-sidebar');
    assert.equal(page.url(), url);
    assert.ok(await page.isVisible('#ip-label-form'));
    assert.ok(await page.isHidden('#diagnostics-view'));
    assert.equal(await page.evaluate(() => performance.getEntriesByType('navigation')[0].type), 'reload');
  }
}
async function startup(page, base, lang) {
  await recoverDeepLink(page, base);
  const url = base + (lang === 'en' ? '/index.html?lang=en' : '/');
  const status = page.getByRole('status').filter({ hasText: lang === 'en' ? 'Loading approved checks' : '승인된 검사 목록을 불러오는 중' });
  const reload = page.getByRole('button', { name: lang === 'en' ? 'Reload' : '새로고침', exact: true });
  async function pending(recovery = reload) {
    assert.ok(await status.isVisible());
    await recovery.waitFor({ state: 'visible' });
    assert.equal(await page.locator('html').getAttribute('lang'), lang);
    await hiddenWorkspace(page);
  }
  step = `${lang} console without scripts`;
  await withoutAssets(page, base, ['/console.js', '/reload.js'], () => page.goto(url));
  await pending(page.locator('#console-startup').getByText(lang === 'en' ? /browser.*reload/i : /브라우저.*새로고침/));
  assert.equal(await page.locator('#console-startup a:visible, #console-startup button:visible').count(), 0);
  for (const missing of [['/console.js'], ['/session.js', '/styles.css', '/console.css']]) {
    step = `${lang} console without ${missing.join(', ')}`;
    await withoutAssets(page, base, missing, () => page.goto(url));
    await pending();
  }
  step = `${lang} console awaiting targets`;
  await holdTargets(page, base, () => reload.click(), pending);
  await page.waitForSelector('#run:enabled');
  assert.equal(page.url(), url);
  assert.ok(await status.isHidden() && await reload.isHidden());
  assert.ok(await page.isVisible('.console-sidebar'));
  assert.ok(await page.locator('#run').evaluate(el => !el.closest('[inert]')));
}
async function run() {
  const secret = require('node:fs').readFileSync(0, 'utf8');
  const temp = generated(), personal = generated();
  const browser = await chromium.launch();
  try {
    const opts = { ignoreHTTPSErrors: true, viewport: { width: 375, height: 812 } };
    const mobile = await browser.newContext(opts);
    const admin = watch(await mobile.newPage());
    step = 'local console without a session';
    const direct = watch(await admin.context().newPage());
    const calls = [];
    direct.on('request', request => calls.push(new URL(request.url()).pathname));
    await startup(direct, local, 'en');
    step = 'local console without a session';
    await direct.goto(local + '/');
    await direct.waitForSelector('#local-mode');
    assert.equal(direct.url(), local + '/');
    assert.equal(await direct.locator('#account-link, #logout, #login').count(), 0);
    assert.equal(await direct.inputValue('.target-row input'), '8.8.8.8');
    await narrow(direct);
    const [report] = await Promise.all([direct.waitForResponse(r => r.url().startsWith(local + '/api/v1/reports')), direct.click('#run')]);
    assert.equal(report.status(), 200);
    await direct.waitForSelector('#report-section:not([hidden])');
    assert.ok(calls.every(path => !path.startsWith('/auth/') || path === '/auth/targets'));
    assert.equal((await admin.context().cookies()).length, 0);
    assert.equal((await direct.request.get(local + '/auth/users')).status(), 403);
    assert.equal((await direct.request.get(local + '/account')).status(), 403);
    assert.equal((await direct.request.get(local + '/api/v1/health', { headers: { 'X-Forwarded-For': '127.0.0.1' } })).status(), 403);
    const workspace = await browser.newContext({ ...opts, viewport: { width: 1280, height: 850 }, colorScheme: 'dark' });
    const user = watch(await workspace.newPage());
    step = 'anonymous';
    await user.goto(origin + '/');
    assert.equal(user.url(), origin + '/login');
    assert.equal((await user.request.get(origin + '/api/v1/checks')).status(), 401);
    await user.fill('#name', 'owner'); await user.fill('#password', generated());
    await user.click('#login button:enabled'); await user.waitForSelector('#message:not(:empty)');
    await login(admin, 'owner', secret, '/');
    await direct.reload();
    await direct.waitForSelector('#local-mode');
    assert.equal((await direct.request.get(local + '/auth/audit')).status(), 403);
    assert.equal(await direct.locator('#account-link').count(), 0);
    await direct.close();
    await startup(admin, origin, 'ko');
    const other = watch(await browser.newPage(opts));
    await login(other, 'owner', secret, '/');
    step = 'session button while account targets pending';
    await narrow(admin);
    const endSession = admin.locator('#sessions button');
    await holdTargets(admin, origin, () => admin.click('#account-link'), async () => {
      assert.ok(await endSession.isVisible());
      assert.ok(await endSession.isDisabled());
    });
    await admin.waitForSelector('#create button:enabled');
    assert.ok(await endSession.isEnabled());
    await other.close();
    step = 'console and provisioning';
    assert.match(await admin.innerText('#audit'), /@local/);
    assert.match(await admin.innerText('#audit'), /@api/);
    assert.match(await admin.textContent('#supported'), /traceroute/);
    assert.equal(await admin.textContent('#targets'), 'dns · 8.8.8.8');
    await narrow(admin);
    await admin.fill('#new-name', 'reader'); await admin.selectOption('#new-role', 'viewer');
    await admin.fill('#temporary', temp); await admin.click('#create button');
    await admin.waitForSelector('#subject option[value="reader"]', { state: 'attached' });
    await login(user, 'reader', temp, '/account');
    step = 'temporary password';
    await user.waitForSelector('#change button:enabled');
    assert.equal(await api(user, '/api/v1/health'), 403);
    assert.ok(await user.isHidden('#self'));
    await user.fill('#current', temp); await user.fill('#next', personal); await user.fill('#confirm', personal);
    await user.click('#change button'); await user.waitForURL(origin + '/login');
    await login(user, 'reader', personal, '/account');
    step = 'viewer';
    await user.waitForSelector('#sessions:not(:empty)');
    await user.waitForSelector('#supported:not(:empty)', { state: 'attached' });
    assert.match(await user.textContent('#supported'), /dns/);
    assert.ok(await user.isHidden('#catalog'));
    assert.equal(await user.textContent('#targets'), '');
    assert.ok(await user.isHidden('#admin') && await user.isHidden('#console'));
    assert.equal(await api(user, '/api/v1/checks'), 200);
    assert.equal(await api(user, '/auth/users'), 403);
    assert.equal(await api(user, '/api/v1/reports', { targets: [{ kind: 'dns', address: '8.8.8.8' }] }), 403);
    step = 'stale revision and role change';
    await admin.selectOption('#subject', 'reader'); await admin.selectOption('#edit-role', 'operator');
    const edit = () => Promise.all([admin.waitForResponse(r => r.url() === origin + '/auth/update'), admin.click('#edit button[type=submit]')]);
    assert.equal((await edit())[0].status(), 409);
    await admin.click('#refresh:enabled'); await admin.waitForSelector('#edit button:enabled');
    await admin.selectOption('#subject', 'reader'); await admin.selectOption('#edit-role', 'operator');
    assert.equal((await edit())[0].status(), 200);
    assert.equal((await user.request.get(origin + '/auth/me')).status(), 401);
    await user.evaluate(() => window.dispatchEvent(new Event('focus')));
    await user.waitForURL(origin + '/login');
    await user.clock.install();
    await login(user, 'reader', personal, '/');
    step = 'operator diagnostics';
    assert.ok(await user.isHidden('#connection-settings'));
    assert.equal(await user.inputValue('.target-row input'), '8.8.8.8');
    const submit = () => Promise.all([user.waitForResponse(r => r.url().startsWith(origin + '/api/v1/reports')), user.click('#run')]);
    assert.equal((await submit())[0].status(), 200);
    await user.waitForSelector('#report-section:not([hidden])');
    await user.fill('.target-row input', 'unlisted.invalid');
    assert.equal((await submit())[0].status(), 403);
    await user.waitForSelector('#request-alert:not([hidden])');
    assert.match(await user.innerText('#request-alert'), /승인|approved/i);
    step = 'workspace isolation';
    await user.goto(origin + '/#ip-labels');
    await user.fill('#ip-label-address', '8.8.8.8'); await user.fill('#ip-label-name', 'workspace-only');
    await user.click('#ip-label-form button'); await user.waitForSelector('#ip-label-rows tr[data-ip]');
    assert.ok(await user.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0));
    const tab = watch(await user.context().newPage()); await tab.goto(origin + '/account');
    await tab.waitForSelector('#sessions:not(:empty)');
    step = 'server still active after the page idle estimate';
    // The sibling has renewed the real server session. Advance only the browser
    // clocks past the stale idle estimate, without replaying intermediate polls.
    await Promise.all([
      user.waitForResponse(r => r.url() === origin + '/auth/me' && r.status() === 200),
      user.clock.fastForward(30 * 60 * 1000 + 1000)
    ]);
    await user.waitForSelector('#ip-label-rows tr[data-ip]');
    assert.equal(await user.inputValue('#ip-label-rows [data-field="label"]'), 'workspace-only');
    assert.equal(user.url(), origin + '/#ip-labels');
    step = 'cross-tab logout';
    await tab.click('#logout');
    await Promise.all([user.waitForURL(origin + '/login'), tab.waitForURL(origin + '/login')]);
    await login(user, 'reader', personal, '/');
    await user.goto(origin + '/#ip-labels'); await user.waitForSelector('#ip-label-form');
    assert.equal(await user.locator('#ip-label-rows tr[data-ip]').count(), 0);
    step = 'audit and revocation';
    await admin.click('#refresh:enabled'); await admin.waitForSelector('#audit tr:has-text("reports.finish")');
    assert.doesNotMatch(await admin.innerText('#audit'), /8\.8\.8\.8|unlisted\.invalid/);
    await admin.selectOption('#subject', 'reader');
    await Promise.all([admin.waitForResponse(r => r.url() === origin + '/auth/revoke-all' && r.status() === 200), admin.click('#revoke')]);
    await user.evaluate(() => window.dispatchEvent(new Event('focus')));
    await user.waitForURL(origin + '/login');
    await admin.click('#logout'); await admin.waitForURL(origin + '/login');
    assert.deepEqual(errors, []);
    console.log('PASS: local console without login, HTTPS Bearer, mobile admin, forced password, viewer, operator, catalog, audit, cross-tab logout and revocation');
  } finally { await browser.close(); }
}
run().catch(error => {
  // Do not serialize Playwright call logs (they may contain form values).
  console.error('FAIL:', step, error.name, error.stack?.split('\n').filter(s => s.includes('browser.cjs:')).join(' '), errors);
  process.exitCode = 1;
});
