// Canonical optional browser caller. No installer or direct browser/process-tree
// killer lives here: run-browser-command.py owns each command through retirement.
// CLI: node frontend/browser-gates.cjs OUTPUT_PARENT [browser|embedded|cors|all]
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { randomBytes, createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');

const assets = new Set(['index.html', 'styles.css', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js', 'topology-model.js', 'topology-renderer.js', 'topology-presentation.js', 'topology-visualizer.js', 'geo-map.js']);
const fixtures = ['graph-first', 'route-visual', 'label-integrity', 'topology-empty', 'ip-context',
  'label-storage', 'expected-status', 'report-budget', 'geo-focus'];
const modes = { browser: [...fixtures, 'cors-retry'], embedded: ['embedded-ui'], cors: ['cors-retry'],
  all: [...fixtures, 'cors-retry', 'embedded-ui'] };
const JSON_LIMIT = 2 * 1024 * 1024, COMMAND_LIMIT = 8192, VERIFIER_LIMIT = 65536;
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function shape(value, keys) {
  assert.ok(object(value), 'receipt must be an object');
  assert.deepEqual(Object.keys(value).sort(), keys.split(' ').sort(), 'closed receipt shape');
}

// JSON.parse alone silently accepts duplicate keys. Scan the already-valid JSON
// token stream too, comparing decoded object keys (including escaped duplicates).
function strictJSON(raw, limit) {
  const bytes = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  assert.ok(bytes.length > 0 && bytes.length <= limit, 'JSON byte bound');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const value = JSON.parse(text), stack = [];
  const tokens = /"(?:\\[\s\S]|[^"\\])*"|[{}\[\]]/g, colon = /[ \t\r\n]*:/y;
  let token, count = 0;
  while ((token = tokens.exec(text)) !== null) {
    assert.ok(++count <= 100000, 'JSON token bound');
    const spelling = token[0];
    if (spelling === '{' || spelling === '[') {
      stack.push(spelling === '{' ? new Set() : null);
      assert.ok(stack.length <= 40, 'JSON depth bound');
    } else if (spelling === '}' || spelling === ']') stack.pop();
    else {
      colon.lastIndex = tokens.lastIndex;
      if (colon.test(text)) {
        const key = JSON.parse(spelling), keys = stack.at(-1);
        assert.ok(keys && !keys.has(key), 'duplicate JSON key'); keys.add(key);
      }
    }
  }
  return value;
}

function readBounded(file, limit = JSON_LIMIT) {
  // command.json legitimately has its owner's retained staging hard link. Do not
  // impose the producer-artifact verifier's nlink=1 rule on command metadata.
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const before = fs.fstatSync(fd);
    assert.ok(before.isFile() && before.size > 0 && before.size <= limit, 'bounded regular file required');
    const bytes = Buffer.alloc(before.size + 1);
    let length = 0, count;
    while (length < bytes.length && (count = fs.readSync(fd, bytes, length, bytes.length - length, null)) > 0) length += count;
    const after = fs.fstatSync(fd);
    assert.ok(length === before.size && after.size === before.size && after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs,
      'file changed during read');
    return bytes.subarray(0, length);
  } finally { fs.closeSync(fd); }
}
const readJSON = file => strictJSON(readBounded(file), JSON_LIMIT);
const writeJSON = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });

function preflight(frontend) {
  for (const key of Object.keys(process.env)) {
    assert.ok(!['PLAYWRIGHT_PATH', 'IP_CONTEXT_CHROMIUM', 'NODE_OPTIONS', 'NODE_PATH', 'PWDEBUG'].includes(key) && !key.startsWith('PW_TEST_'),
      `canonical browser caller refuses environment override: ${key}`);
  }
  const modules = path.join(frontend, 'node_modules');
  for (const directory of [modules, path.join(modules, 'playwright'), path.join(modules, 'playwright-core')]) {
    assert.equal(fs.realpathSync(directory), directory, 'locked local package directory required');
  }
  const pkg = readJSON(path.join(frontend, 'package.json'));
  const lock = readJSON(path.join(frontend, 'package-lock.json'));
  const reviewedVersion = '1.66.1';
  assert.equal(pkg.devDependencies?.playwright, reviewedVersion, 'exact Playwright package pin required');
  assert.equal(lock.lockfileVersion, 3);
  assert.equal(lock.packages?.['']?.devDependencies?.playwright, reviewedVersion);
  let installedLock;
  try { installedLock = readJSON(path.join(modules, '.package-lock.json')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (installedLock) assert.equal(installedLock.lockfileVersion, 3);
  for (const name of ['playwright', 'playwright-core']) {
    const key = 'node_modules/' + name, pinned = lock.packages?.[key];
    const installed = readJSON(path.join(modules, name, 'package.json'));
    assert.equal(pinned?.version, reviewedVersion, 'exact lock version required');
    assert.ok(typeof pinned.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(pinned.integrity), 'lock integrity required');
    assert.equal(installed.name, name); assert.equal(installed.version, pinned.version);
    if (name === 'playwright') {
      assert.equal(pinned.dependencies?.['playwright-core'], reviewedVersion);
      assert.equal(installed.dependencies?.['playwright-core'], reviewedVersion);
    }
    if (Object.hasOwn(installed, '_integrity')) assert.equal(installed._integrity, pinned.integrity);
    if (Object.hasOwn(installed, 'integrity')) assert.equal(installed.integrity, pinned.integrity);
    if (installedLock) {
      assert.equal(installedLock.packages?.[key]?.version, pinned.version);
      assert.equal(installedLock.packages?.[key]?.integrity, pinned.integrity);
    }
  }
  const browsers = readJSON(path.join(modules, 'playwright-core/browsers.json')).browsers;
  assert.ok(Array.isArray(browsers) && browsers.length <= 32);
  for (const name of ['chromium', 'chromium-headless-shell']) {
    const matches = browsers.filter(browser => browser?.name === name);
    assert.equal(matches.length, 1, 'exact Chromium inventory required');
    assert.equal(matches[0].revision, '1260'); assert.equal(matches[0].browserVersion, '161.0.8219.4');
    assert.equal(matches[0].installByDefault, true);
    assert.ok(!Object.hasOwn(matches[0], 'revisionOverrides') || Object.keys(matches[0].revisionOverrides).length === 0,
      'Chromium revision overrides are not canonical');
  }
  // Metadata consistency is NOT upstream authenticity. Canonical CI separately
  // npm-ci installs the committed exact lock; standalone producer overrides stay
  // supported outside this caller. Never load caller-selected Playwright code.
  return path.join(modules, 'playwright');
}

function ownerPassed(raw) {
  const value = strictJSON(raw, COMMAND_LIMIT);
  shape(value, 'schema phase passed exit_code timed_out cancelled ready retired command_exit_code owner_exit_code signal error errors');
  assert.equal(value.schema, 'browser-command/v1'); assert.equal(value.phase, 'finished');
  for (const key of ['passed', 'ready', 'retired']) assert.equal(value[key], true, `owner ${key}`);
  for (const key of ['timed_out', 'cancelled']) assert.equal(value[key], false, `owner ${key}`);
  for (const key of ['exit_code', 'command_exit_code', 'owner_exit_code']) assert.equal(value[key], 0, `owner ${key}`);
  assert.equal(value.signal, null); assert.equal(value.error, null); assert.deepEqual(value.errors, []);
}

function hashMap(value, maximum) {
  assert.ok(object(value), 'digest map required');
  const names = Object.keys(value);
  assert.ok(names.length > 0 && names.length <= maximum, 'nonempty bounded digest inventory');
  for (const name of names) {
    assert.ok(/^[A-Za-z0-9._-][A-Za-z0-9._/-]{0,255}$/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..'), 'unsafe digest path');
    assert.ok(digest(value[name]), 'invalid artifact digest');
  }
}

async function main() {
  let active = null, cancelled = null, server = null, serverFailure = null;
  let output = null, summary = null, failure = null;
  const fail = error => { failure ||= error; };
  function forward(state) {
    if (!state?.child || state.closed || state.exited || state.stopping) return;
    state.stopping = true;
    try {
      if (!state.child.kill('SIGTERM')) state.failure ||= new Error('custodial helper TERM was not delivered');
    } catch (error) { state.failure ||= error; }
  }
  const handlers = ['SIGTERM', 'SIGHUP', 'SIGINT'].map(signal => [signal, () => {
    cancelled ||= signal; forward(active); // Nonraising latch, including inside spawn acquisition.
  }]);
  function check() {
    if (cancelled) throw new Error(`browser run cancelled: ${cancelled}`);
    if (serverFailure) throw serverFailure;
  }
  async function checkpoint() { await new Promise(resolve => setImmediate(resolve)); check(); }

  // No JS deadline may kill this custodian. Its own deadline is cooperative;
  // unretirable descendants can keep its fail-closed hold alive indefinitely.
  async function command(root, gate, argv, env) {
    let fd = null;
    const state = { child: null, closed: false, exited: false, stopping: false, failure: null, code: null, signal: null };
    let settle;
    const closed = new Promise(resolve => { settle = resolve; });
    try {
      check();
      fd = fs.openSync(path.join(output, gate + '.owner.log'), 'wx', 0o600);
      active = state;
      state.child = spawn('python3', ['-I', '-S', path.join(root, 'scripts/run-browser-command.py'),
        '--output', path.join(output, gate), '--timeout', gate === 'embedded-ui' ? '180' : '120', '--', ...argv],
      { cwd: root, env, shell: false, stdio: ['ignore', fd, fd] });
      state.child.once('error', error => { state.failure ||= error; });
      state.child.once('exit', () => { state.exited = true; });
      state.child.once('close', (code, signal) => {
        state.closed = true; state.code = code; state.signal = signal; settle();
      });
      if (cancelled || serverFailure) forward(state);
      const closing = fd; fd = null; fs.closeSync(closing);
      await closed;
    } catch (error) { state.failure ||= error; }
    finally {
      // A log/FD failure after spawn must not release the original child guard.
      if (state.child && !state.closed) { forward(state); await closed; }
      if (fd !== null) {
        try { fs.closeSync(fd); } catch (error) { state.failure ||= error; }
      }
      active = null;
    }
    if (state.failure) throw state.failure;
    check();
    assert.equal(state.code, 0, `${gate} helper failed (${state.signal || state.code})`);
    assert.equal(state.signal, null, `${gate} helper signal`);
    ownerPassed(readBounded(path.join(output, gate, 'command.json'), COMMAND_LIMIT));
  }

  function python(root, args, logBase) {
    check();
    const result = spawnSync('python3', ['-I', '-S', path.join(root, 'scripts/verify-browser-receipts.py'), ...args],
      { cwd: root, env: process.env, shell: false, timeout: 120000, maxBuffer: VERIFIER_LIMIT, stdio: ['ignore', 'pipe', 'pipe'] });
    // These pure stdlib calls have no descendants. Retain malformed/negative
    // stdout and stderr too; neither a diagnostic nor exit zero is a receipt.
    fs.writeFileSync(logBase + '.stdout.log', result.stdout ?? '', { flag: 'wx', mode: 0o600 });
    fs.writeFileSync(logBase + '.stderr.log', result.stderr ?? '', { flag: 'wx', mode: 0o600 });
    writeJSON(logBase + '.status.json', { code: result.status, signal: result.signal, error: result.error ? String(result.error).slice(0, 2048) : null });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, `${args[0]} verifier failed; evidence: ${logBase}.stdout.log`);
    assert.equal(result.signal, null);
    return strictJSON(result.stdout, VERIFIER_LIMIT);
  }

  try {
    // Installed before every possible child acquisition, including pure Python.
    for (const [signal, handler] of handlers) process.on(signal, handler);
    const args = process.argv.slice(2), mode = args[1] ?? 'browser';
    assert.ok(args.length >= 1 && args.length <= 2 && args[0] && Object.hasOwn(modes, mode),
      'Usage: node frontend/browser-gates.cjs OUTPUT_PARENT [browser|embedded|cors|all]');
    const root = fs.realpathSync(path.resolve(__dirname, '..')), frontend = path.join(root, 'frontend');
    const parent = path.resolve(args[0]); fs.mkdirSync(parent, { recursive: true });
    const runId = randomBytes(16).toString('hex');
    const candidate = path.join(fs.realpathSync(parent), runId);
    fs.mkdirSync(candidate, { mode: 0o700 }); // Collision is refusal, never adoption or deletion.
    output = candidate;
    summary = { schema: 'checknetwork.browser-gates.v1', run_id: runId, mode, manifest_sha256: null,
      results: modes[mode].map(gate => ({ gate, status: 'not-run', verified: null })), passed: false, error: null };
    const playwright = preflight(frontend);
    const manifestPath = path.join(output, 'source.json');
    const snapshot = python(root, ['snapshot', '--root', root, '--run-id', runId, '--output', manifestPath], path.join(output, 'snapshot'));
    shape(snapshot, 'passed schema version run_id manifest_sha256');
    assert.equal(snapshot.passed, true); assert.equal(snapshot.schema, 'checknetwork.browser-source-manifest');
    assert.equal(snapshot.version, 1); assert.equal(snapshot.run_id, runId);
    const raw = readBounded(manifestPath), manifest = strictJSON(raw, JSON_LIMIT);
    shape(manifest, 'schema version run_id files');
    assert.equal(manifest.schema, snapshot.schema); assert.equal(manifest.version, 1); assert.equal(manifest.run_id, runId);
    hashMap(manifest.files, 512);
    const manifestHash = sha(raw);
    assert.equal(snapshot.manifest_sha256, manifestHash, 'snapshot hash mismatch');
    summary.manifest_sha256 = manifestHash;
    await checkpoint();

    let base;
    if (modes[mode].includes('graph-first')) {
      const serverError = error => { serverFailure ||= error; forward(active); };
      server = http.createServer((req, res) => {
        try {
          const name = new URL(req.url, 'http://local').pathname.slice(1) || 'index.html';
          if (!assets.has(name)) { res.writeHead(404); res.end(); return; }
          res.setHeader('Content-Type', name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html');
          res.end(fs.readFileSync(path.join(frontend, name)));
        } catch (error) {
          serverError(error);
          try { res.writeHead(500); res.end(); } catch { res.destroy(); }
        }
      });
      server.on('error', serverError);
      await new Promise((resolve, reject) => {
        server.once('error', reject); server.listen(0, '127.0.0.1', resolve);
      });
      check(); base = `http://127.0.0.1:${server.address().port}`;
    }
    for (const row of summary.results) {
      try {
        await checkpoint(); row.status = 'running';
        const gate = row.gate, evidence = path.join(output, gate, 'evidence');
        const argv = gate === 'cors-retry' ? ['go', 'test', './backend/api', '-run', '^TestCORSRetryAfterBrowser$', '-count=1', '-v']
          : [process.execPath, path.join(frontend, gate + '.browser.cjs'),
            ...(gate === 'embedded-ui' ? [path.join(root, 'bin/checknetwork-api')] : gate === 'graph-first' ? [base, evidence] : [evidence])];
        const env = { ...process.env, PLAYWRIGHT_PATH: playwright };
        if (gate === 'cors-retry') env.CHECKNETWORK_RUN_BROWSER_TESTS = '1';
        await command(root, gate, argv, env);
        await checkpoint();
        const verified = python(root, ['verify', '--root', root, '--manifest', manifestPath, '--run-id', runId,
          '--gate', gate, '--output', evidence], path.join(output, gate, 'verify'));
        shape(verified, 'passed gate run_id manifest_sha256 cases artifact_sha256');
        assert.equal(verified.passed, true); assert.equal(verified.gate, gate); assert.equal(verified.run_id, runId);
        assert.equal(verified.manifest_sha256, manifestHash);
        assert.ok(Number.isSafeInteger(verified.cases) && verified.cases > 0 && verified.cases <= 10000, 'bounded positive case count');
        hashMap(verified.artifact_sha256, 128);
        await checkpoint();
        writeJSON(path.join(output, gate, 'verified.json'), verified);
        row.verified = verified; row.status = 'passed';
      } catch (error) { row.status = 'failed'; throw error; }
    }
  } catch (error) { fail(error); }
  finally {
    if (server) {
      try { server.closeAllConnections(); } catch (error) { fail(error); }
      try {
        await new Promise((resolve, reject) => server.close(error => {
          if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error); else resolve();
        }));
      } catch (error) { fail(error); }
    }
    try { await checkpoint(); } catch (error) { fail(error); }
    try {
      if (summary) {
        if (!failure) {
          assert.deepEqual(summary.results.map(row => row.gate), modes[summary.mode], 'exact selected inventory');
          assert.ok(summary.results.every(row => row.status === 'passed' && row.verified?.passed === true), 'incomplete browser run');
        }
        summary.passed = !failure;
        summary.error = failure ? String(failure).slice(0, 2048) : null;
        writeJSON(path.join(output, 'results.json'), summary);
      }
    } catch (error) { fail(error); }
    finally { for (const [signal, handler] of handlers) process.removeListener(signal, handler); }
  }
  if (output) console.log(`Browser evidence: ${output}`);
  if (failure) throw failure;
  console.log(`Browser gates: PASS; ${output}`);
}

main().catch(error => { console.error(error); process.exitCode = 1; });
