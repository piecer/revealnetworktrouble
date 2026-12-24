import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as fs from 'node:fs';
import { existsSync } from 'node:fs';
import * as http from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

const sourceURL = new URL('./browser-gates.cjs', import.meta.url);
const source = await readFile(sourceURL, 'utf8');
const realRequire = createRequire(sourceURL);

test('embedded asset byte equivalence permits only the exact Go WithUI input rewrite', async () => {
  let expectedEmbeddedAsset;
  try { ({ expectedEmbeddedAsset } = realRequire('./embedded-assets.cjs')); }
  catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
  assert.equal(typeof expectedEmbeddedAsset, 'function', 'the exact embedded HTML byte boundary must exist');
  const standalone = 'id="api-base-url" type="url" value="http://localhost:9090"';
  const sameOrigin = 'id="api-base-url" type="url" value="" data-api-same-origin="true" readonly title="내장 UI는 현재 주소의 API에 연결합니다."';
  const go = await readFile(new URL('./embed.go', import.meta.url), 'utf8');
  assert.ok(go.includes('const standalone = `' + standalone + '`'));
  assert.ok(go.includes('const sameOrigin = `' + sameOrigin + '`'));
  const raw = Buffer.from('before🙂<input ' + standalone + '>after');
  const before = Buffer.from(raw);
  const served = Buffer.from('before🙂<input ' + sameOrigin + '>after');
  assert.deepEqual(expectedEmbeddedAsset('index.html', raw), served);
  assert.deepEqual(raw, before, 'borrowed source bytes are unchanged');
  assert.deepEqual(expectedEmbeddedAsset('app.js', raw), raw);
  assert.notDeepEqual(expectedEmbeddedAsset('index.html', raw), Buffer.concat([served, Buffer.from('tampered')]));
  for (const invalid of [Buffer.from('no marker'), Buffer.concat([raw, raw]), served]) {
    assert.throws(() => expectedEmbeddedAsset('index.html', invalid), /exactly one/);
  }
});

const fixtures = ['graph-first', 'route-visual', 'label-integrity', 'topology-empty', 'ip-context',
  'label-storage', 'expected-status', 'report-budget', 'geo-focus'];
const inventories = { browser: [...fixtures, 'cors-retry'], cors: ['cors-retry'],
  embedded: ['embedded-ui'], all: [...fixtures, 'cors-retry', 'embedded-ui'] };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const commandSuccess = () => ({ schema: 'browser-command/v1', phase: 'finished', passed: true,
  exit_code: 0, timed_out: false, cancelled: false, ready: true, retired: true,
  command_exit_code: 0, owner_exit_code: 0, signal: null, error: null, errors: [] });

// Complete-caller VM controls, NOT browser or Python-owner acceptance. Only the
// child/Python protocol endpoints and fault seams are faked. Files, hashing, the
// owned HTTP listener, request bytes and final publication are real. The fake
// artifact is explicitly labelled; no legacy producer success fields are invented.
async function runWrapper(options = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'checknetwork-wrapper-test-'));
  const frontend = join(directory, 'frontend'), parent = join(directory, 'output');
  const logs = [], errors = [], children = [], servers = [], python = [], events = [], harnessErrors = [];
  let injected = false;
  const fakeProcess = new EventEmitter();
  Object.assign(fakeProcess, { argv: ['node', 'browser-gates.cjs', ...(options.args ?? [parent, ...(options.mode ? [options.mode] : [])])],
    execPath: process.execPath, env: { PATH: process.env.PATH, ...options.env }, exitCode: undefined });
  const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value) + '\n', { flag: 'wx' });
  function finish(child, code = 0, signal = null) {
    if (child.closed) return;
    child.exitCode = code; child.signalCode = signal; child.closed = true;
    child.emit('exit', code, signal); events.push('child-close:' + child.gate); child.emit('close', code, signal);
  }
  function get(base, pathname) {
    return new Promise((resolve, reject) => {
      http.get(base + pathname, response => {
        let body = ''; response.setEncoding('utf8'); response.on('data', chunk => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body })); response.on('error', reject);
      }).on('error', reject);
    });
  }
  function fakeSpawn(executable, args, settings) {
    assert.equal(executable, 'python3');
    assert.deepEqual(Array.from(args.slice(0, 3)), ['-I', '-S', join(directory, 'scripts/run-browser-command.py')]);
    assert.equal(settings.cwd, directory); assert.equal(settings.shell, false);
    assert.equal(settings.timeout, undefined, 'custodial helper must never receive a hard timeout');
    assert.equal(settings.killSignal, undefined);
    for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) assert.ok(fakeProcess.listenerCount(signal), 'latch precedes spawn');
    assert.equal(settings.env.PLAYWRIGHT_PATH, join(frontend, 'node_modules/playwright'));
    const target = args[args.indexOf('--output') + 1], gate = target.split('/').at(-1);
    assert.equal(existsSync(target), false, 'helper, not caller, exclusively acquires its output');
    const argv = Array.from(args.slice(args.indexOf('--') + 1));
    assert.equal(args[args.indexOf('--timeout') + 1], gate === 'embedded-ui' ? '180' : '120');
    if (gate === 'cors-retry') {
      assert.deepEqual(argv, ['go', 'test', './backend/api', '-run', '^TestCORSRetryAfterBrowser$', '-count=1', '-v']);
      assert.equal(settings.env.CHECKNETWORK_RUN_BROWSER_TESTS, '1');
    } else {
      assert.equal(argv[0], process.execPath); assert.equal(argv[1], join(frontend, gate + '.browser.cjs'));
      if (gate === 'embedded-ui') assert.deepEqual(argv.slice(2), [join(directory, 'bin/checknetwork-api')]);
      else if (gate === 'graph-first') {
        assert.match(argv[2], /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.deepEqual(argv.slice(3), [join(target, 'evidence')]);
      } else assert.deepEqual(argv.slice(2), [join(target, 'evidence')]);
    }
    const child = new EventEmitter();
    Object.assign(child, { gate, signals: [], closed: false, exitCode: null, signalCode: null });
    const fault = children.length === (options.failAt ?? 0);
    child.kill = signal => {
      assert.equal(signal, 'SIGTERM', 'only original-handle TERM is permitted');
      assert.equal(child.closed, false, 'never signal a retired child');
      child.signals.push(signal);
      // Delayed retirement, not kill() returning true, releases caller custody.
      setImmediate(() => finish(child)); return true;
    };
    children.push(child); events.push('spawn:' + gate);
    if (fault && options.cancelSignal) fakeProcess.emit(options.cancelSignal);
    queueMicrotask(async () => {
      try {
        fs.mkdirSync(target);
        fs.writeFileSync(join(target, 'command.log'), 'LABELLED FAKE command/owner endpoint\n');
        if (fault && options.spawnError) {
          child.emit('error', new Error('labelled spawn failure')); setImmediate(() => finish(child, -2)); return;
        }
        if (gate === 'graph-first' && !(fault && (options.cancelSignal || options.fdCloseError))) {
          assert.deepEqual(await get(argv[2], '/'), { status: 200, body: 'owned asset bytes\n' });
          assert.equal((await get(argv[2], '/package.json')).status, 404);
          assert.equal((await get(argv[2], '/not-allowed.js')).status, 404);
          events.push('asset-allowlist');
        }
        if (!(fault && options.missingCommand)) {
          const metadata = commandSuccess();
          if (fault && options.commandMutation) options.commandMutation(metadata);
          if (fault && options.commandRaw) fs.writeFileSync(join(target, 'command.json'), options.commandRaw(JSON.stringify(metadata)));
          else json(join(target, 'command.json'), metadata);
        }
        if (!(fault && options.missingReceipt)) {
          const evidence = join(target, 'evidence'); fs.mkdirSync(evidence);
          json(join(evidence, 'fake-control.json'), { kind: 'labelled VM receipt protocol control', passed: !options.negativeReceipt });
        }
        if (!(fault && options.cancelSignal)) finish(child, fault ? (options.exitCode ?? 0) : 0);
      } catch (error) { harnessErrors.push(error); child.emit('error', error); finish(child, 1); }
    });
    return child;
  }
  function fakePython(executable, args, settings) {
    assert.equal(executable, 'python3');
    assert.deepEqual(Array.from(args.slice(0, 3)), ['-I', '-S', join(directory, 'scripts/verify-browser-receipts.py')]);
    assert.ok(settings.timeout > 0 && settings.timeout <= 120000);
    assert.ok(settings.maxBuffer > 0 && settings.maxBuffer <= 2 * 1024 * 1024);
    assert.equal(settings.cwd, directory); assert.equal(settings.shell, false);
    python.push(Array.from(args));
    const value = flag => args[args.indexOf(flag) + 1], runId = value('--run-id');
    assert.match(runId, /^[0-9a-f]{32}$/); assert.equal(value('--root'), directory);
    if (args[3] === 'snapshot') {
      assert.deepEqual(Array.from(args.slice(4)), ['--root', directory, '--run-id', runId, '--output', join(parent, runId, 'source.json')]);
      const manifest = { schema: 'checknetwork.browser-source-manifest', version: 1, run_id: runId,
        files: { 'frontend/index.html': sha('owned asset bytes\n'),
          '.github/workflows/ci.yml': sha('labelled source snapshot protocol control\n') } };
      json(value('--output'), manifest);
      const result = { passed: true, schema: manifest.schema, version: 1, run_id: runId,
        manifest_sha256: sha(fs.readFileSync(value('--output'))) };
      if (options.snapshotMutation) options.snapshotMutation(result);
      return { status: options.snapshotExit ?? 0, signal: null, stdout: JSON.stringify(result) + '\n', stderr: '' };
    }
    assert.equal(args[3], 'verify');
    const gate = value('--gate'), evidence = join(parent, runId, gate, 'evidence');
    assert.deepEqual(Array.from(args.slice(4)), ['--root', directory, '--manifest', join(parent, runId, 'source.json'),
      '--run-id', runId, '--gate', gate, '--output', evidence]);
    assert.ok(children.at(-1).closed, 'verifier may only run after helper close');
    const file = join(evidence, 'fake-control.json');
    if (!existsSync(file) || !JSON.parse(fs.readFileSync(file, 'utf8')).passed || options.inventoryFailure) {
      return { status: 1, signal: null, stdout: JSON.stringify({ passed: false, gate, error: options.inventoryFailure ? 'inventory' : 'missing_file' }) + '\n', stderr: '' };
    }
    const receipt = { passed: true, gate, run_id: runId, manifest_sha256: sha(fs.readFileSync(value('--manifest'))),
      cases: 1, artifact_sha256: { 'fake-control.json': sha(fs.readFileSync(file)) } };
    if (children.length - 1 === (options.failAt ?? 0) && options.receiptMutation) options.receiptMutation(receipt);
    const raw = JSON.stringify(receipt) + '\n';
    return { status: options.verifierExit ?? 0, signal: null, stdout: options.verifierRaw ? options.verifierRaw(raw) : raw, stderr: '' };
  }
  const fakeFS = { ...fs,
    closeSync(fd) {
      fs.closeSync(fd);
      if (options.fdCloseError && children.length && !children.at(-1).closed && !injected) {
        injected = true; throw new Error('labelled post-spawn fd-close failure');
      }
    },
    writeFileSync(file, ...args) {
      if (String(file).endsWith('/results.json')) {
        assert.ok(children.every(child => child.closed), 'publication waits for every acquired child close');
        assert.ok(servers.every(server => !server.listening && server.closedCallback), 'publication follows owned server close callback');
        events.push('publish');
      }
      if (options.verifiedWriteError && String(file).endsWith('/verified.json')) { injected = true; throw new Error('labelled verified-write failure'); }
      return fs.writeFileSync(file, ...args);
    }
  };
  const fakeHTTP = { ...http, createServer(...args) {
    const server = http.createServer(...args); servers.push(server);
    const close = server.close.bind(server);
    server.close = callback => close(error => {
      server.closedCallback = true; events.push('server-closed');
      callback(options.closeError ? new Error('labelled close failure') : error);
    });
    if (options.listenError) server.listen = () => { throw new Error('labelled listen failure'); };
    if (options.addressError) server.address = () => { throw new Error('labelled address failure'); };
    return server;
  } };
  try {
    fs.mkdirSync(join(frontend, 'node_modules/playwright'), { recursive: true });
    fs.mkdirSync(join(frontend, 'node_modules/playwright-core'));
    const lock = JSON.parse(await readFile(new URL('./package-lock.json', import.meta.url), 'utf8'));
    json(join(frontend, 'package-lock.json'), lock);
    json(join(frontend, 'package.json'), { devDependencies: { playwright: '1.66.1' } });
    json(join(frontend, 'node_modules/.package-lock.json'), { lockfileVersion: 3, packages: lock.packages });
    for (const name of ['playwright', 'playwright-core']) json(join(frontend, 'node_modules', name, 'package.json'), {
      name, version: '1.66.1', ...(name === 'playwright' ? { dependencies: { 'playwright-core': '1.66.1' } } : {})
    });
    json(join(frontend, 'node_modules/playwright-core/browsers.json'), { browsers: ['chromium', 'chromium-headless-shell'].map(name => ({
      name, revision: '1260', browserVersion: '161.0.8219.4', installByDefault: true
    })) });
    fs.writeFileSync(join(frontend, 'index.html'), 'owned asset bytes\n');
    if (options.toolchainMutation) options.toolchainMutation(frontend);
    await vm.runInNewContext(source, {
      __dirname: frontend, process: fakeProcess, Buffer, URL, setImmediate,
      require: name => name === 'node:child_process' ? { spawn: fakeSpawn, spawnSync: fakePython }
        : name === 'node:fs' ? fakeFS : name === 'node:http' ? fakeHTTP : realRequire(name),
      console: { log: (...args) => logs.push(args.join(' ')), error: error => errors.push(String(error)) },
      setTimeout: () => { throw new Error('caller must not hard-timeout the custodian'); }, clearTimeout() {}
    }, { filename: sourceURL.pathname });
    assert.deepEqual(harnessErrors, [], 'the labelled fake endpoint itself must complete correctly');
    assert.ok(children.every(child => child.closed), 'no child custody released before terminal close');
    assert.ok(servers.every(server => !server.listening), 'real owned listener must be closed');
    assert.deepEqual(fakeProcess.eventNames(), [], 'invocation signal latches removed after retirement/publication');
    const runs = existsSync(parent) ? fs.readdirSync(parent) : [];
    const run = runs.length === 1 ? join(parent, runs[0]) : null;
    const result = run && existsSync(join(run, 'results.json')) ? JSON.parse(fs.readFileSync(join(run, 'results.json'), 'utf8')) : null;
    const verified = run ? fs.readdirSync(run).filter(name => existsSync(join(run, name, 'verified.json'))) : [];
    return { logs, errors, children, python, servers, events, injected, result, verified, runs,
      retained: run ? fs.readdirSync(run) : [], code: fakeProcess.exitCode ?? 0 };
  } finally {
    // Test rescue is never credited as mechanism closure: assertions above run first.
    for (const server of servers) { server.closeAllConnections(); if (server.listening) await new Promise(resolve => server.close(resolve)); }
    await rm(directory, { recursive: true, force: true });
  }
}

test('IP context gate delegates default executable selection to its matching Playwright package', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'checknetwork-launch-test-'));
  const optionsFile = join(directory, 'launch-options.json');
  const probe = join(directory, 'playwright-probe.cjs');
  await writeFile(probe, `// Stop after recording the real harness launch boundary; no UI verdict is simulated.
const fs = require('node:fs');
module.exports.chromium = { executablePath: () => '/matching-package/browser', launch: async options => {
  fs.writeFileSync(${JSON.stringify(optionsFile)}, JSON.stringify(options ?? {}));
  throw new Error('launch-boundary-probe');
} };
`);
  try {
    for (const override of [undefined, '/explicit-browser-path']) {
      const env = { ...process.env, PLAYWRIGHT_PATH: probe };
      delete env.IP_CONTEXT_CHROMIUM;
      if (override) env.IP_CONTEXT_CHROMIUM = override;
      const output = join(directory, override ? 'override' : 'default');
      const child = spawnSync(process.execPath, [new URL('./ip-context.browser.cjs', import.meta.url).pathname, output], { env, encoding: 'utf8', timeout: 10000 });
      assert.equal(child.status, 1, child.stderr);
      assert.match(JSON.parse(await readFile(join(output, 'failure.json'), 'utf8')).message, /launch-boundary-probe/);
      const options = JSON.parse(await readFile(optionsFile, 'utf8'));
      assert.deepEqual(options, { executablePath: override ?? '/matching-package/browser' });
      assert.deepEqual(JSON.parse(await readFile(join(output, 'cleanup.json'), 'utf8')), { browserConnected: false, serverListening: false });
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// The predecessor's contradictory "normal zero => old five PASS" control is
// deliberately rebound to full positive protocol evidence, not silently kept.
// The original zero-without-receipts RED is retained by the parent unchanged.
for (const mode of [undefined, 'browser', 'cors', 'embedded', 'all']) {
  test(`canonical browser caller accepts full positive evidence: ${mode ?? 'default'}`, async () => {
    const result = await runWrapper({ mode });
    const expected = inventories[mode ?? 'browser'];
    assert.equal(result.code, 0, result.errors.join('\n'));
    assert.deepEqual(result.children.map(child => child.gate), expected);
    assert.deepEqual(result.result.results.map(row => row.gate), expected);
    assert.equal(result.result.mode, mode ?? 'browser'); assert.equal(result.result.passed, true);
    assert.ok(result.result.results.every(row => row.status === 'passed' && row.verified.passed));
    assert.equal(result.verified.length, expected.length);
    assert.ok(result.children.every(child => child.signals.length === 0));
    assert.equal(result.servers.length, expected.includes('graph-first') ? 1 : 0);
    assert.match(result.runs[0], /^[0-9a-f]{32}$/);
    assert.ok(result.retained.includes('source.json'));
    assert.equal(result.python.length, expected.length + 1);
    assert.deepEqual(result.errors, []);
  });
}

function rejected(result, acquired = 1) {
  assert.equal(result.code, 1, 'a failed protocol obligation must reject the whole run');
  assert.equal(result.children.length, acquired, 'never continue after a failed gate');
  assert.equal(result.result?.passed, false);
  assert.equal(result.verified.length, 0);
  assert.equal(result.logs.some(line => line.includes(': PASS;')), false);
  assert.ok(result.retained.includes('source.json'), 'failure evidence is retained before test cleanup');
  assert.deepEqual(result.result.results.map(row => row.gate), inventories.browser);
}

for (const [name, options] of [
  ['zero exit without any command receipt', { missingCommand: true }],
  ['zero exit without completion receipts', { missingReceipt: true }],
  ['negative producer receipt', { negativeReceipt: true }],
  ['wrong producer inventory', { inventoryFailure: true }],
  ['nonzero helper exit with positive metadata', { exitCode: 7 }],
  ['spawn error followed by close', { spawnError: true }],
  ['verifier nonzero with positive stdout', { verifierExit: 1 }]
]) {
  test(`canonical browser caller rejects ${name}`, async () => rejected(await runWrapper(options)));
}

for (const [key, value] of [
  ['schema', 'browser-command/v0'], ['phase', 'started'], ['passed', false], ['passed', 1],
  ['exit_code', 1], ['ready', false], ['retired', false], ['timed_out', true], ['cancelled', true],
  ['command_exit_code', 7], ['owner_exit_code', 7], ['owner_exit_code', '0'],
  ['signal', 15], ['error', 'metadata'], ['errors', ['receipt']], ['unexpected', true]
]) {
  test(`canonical browser caller rejects owner metadata ${key}=${JSON.stringify(value)}`, async () => {
    const result = await runWrapper({ commandMutation: receipt => { receipt[key] = value; } });
    rejected(result);
    assert.equal(result.python.length, 1, 'owner refusal precedes the receipt verifier');
    assert.deepEqual(result.children[0].signals, [], 'retired helper is never reacquired or signalled');
  });
}

test('canonical browser caller rejects a missing owner metadata field', async () => {
  rejected(await runWrapper({ commandMutation: receipt => { delete receipt.retired; } }));
});

for (const [name, raw] of [
  ['duplicate command field', text => '{"passed":false,' + text.slice(1)],
  ['escaped duplicate command field', text => '{"\\u0070assed":false,' + text.slice(1)],
  ['malformed command JSON', () => '{'],
  ['oversized command metadata', () => ' '.repeat(8193)],
  ['duplicate verifier field', text => '{"gate":"foreign",' + text.slice(1)],
  ['duplicate artifact digest', text => text.replace('"artifact_sha256":{', '"artifact_sha256":{"fake-control.json":"' + '0'.repeat(64) + '",')],
  ['malformed verifier JSON', () => '{} trailing'],
  ['oversized verifier stdout', () => ' '.repeat(65537)]
]) {
  test(`canonical browser caller rejects ${name}`, async () => {
    rejected(await runWrapper(name.includes('command') ? { commandRaw: raw } : { verifierRaw: raw }));
  });
}

for (const [name, mutation] of [
  ['negative passed', receipt => { receipt.passed = false; }],
  ['wrong gate', receipt => { receipt.gate = 'embedded-ui'; }],
  ['wrong run', receipt => { receipt.run_id = '0'.repeat(32); }],
  ['wrong source hash', receipt => { receipt.manifest_sha256 = '0'.repeat(64); }],
  ['missing gate', receipt => { delete receipt.gate; }],
  ['unknown inventory field', receipt => { receipt.inventory = []; }],
  ['zero cases', receipt => { receipt.cases = 0; }],
  ['unbounded cases', receipt => { receipt.cases = 10001; }],
  ['string cases', receipt => { receipt.cases = '1'; }],
  ['empty artifacts', receipt => { receipt.artifact_sha256 = {}; }],
  ['invalid digest', receipt => { receipt.artifact_sha256['fake-control.json'] = 'not-a-hash'; }],
  ['unsafe artifact path', receipt => { receipt.artifact_sha256 = { '../borrowed': '0'.repeat(64) }; }]
]) {
  test(`canonical browser caller rejects verifier ${name}`, async () => rejected(await runWrapper({ receiptMutation: mutation })));
}

for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT']) {
  test(`canonical browser caller latches ${signal} during child acquisition and awaits close`, async () => {
    const result = await runWrapper({ cancelSignal: signal }); rejected(result);
    assert.deepEqual(result.children[0].signals, ['SIGTERM']);
    assert.ok(result.events.indexOf('child-close:graph-first') < result.events.indexOf('publish'));
  });
}

for (const [name, options] of [
  ['post-spawn log-fd close', { fdCloseError: true }],
  ['verified receipt write', { verifiedWriteError: true }]
]) {
  test(`canonical browser caller preserves custody on ${name} failure`, async () => {
    const result = await runWrapper(options); rejected(result);
    assert.equal(result.injected, true, 'fault seam must fire');
    if (options.fdCloseError) assert.deepEqual(result.children[0].signals, ['SIGTERM']);
  });
}

for (const options of [{ listenError: true }, { addressError: true }]) {
  test(`canonical browser caller closes owned server on setup error ${JSON.stringify(options)}`, async () => {
    rejected(await runWrapper(options), 0);
  });
}

test('canonical browser caller cannot publish success when server closure fails', async () => {
  const result = await runWrapper({ closeError: true });
  assert.equal(result.code, 1); assert.equal(result.result.passed, false);
  assert.equal(result.children.length, inventories.browser.length);
});

test('canonical browser caller stops after the first failed receipt and retains prior verification', async () => {
  const result = await runWrapper({ failAt: 1, missingReceipt: true });
  assert.equal(result.code, 1); assert.equal(result.result.passed, false);
  assert.deepEqual(result.children.map(child => child.gate), ['graph-first', 'route-visual']);
  assert.deepEqual(result.verified, ['graph-first']);
  assert.deepEqual(result.result.results.map(row => row.status), ['passed', 'failed', ...Array(8).fill('not-run')]);
});

for (const name of ['PLAYWRIGHT_PATH', 'IP_CONTEXT_CHROMIUM', 'NODE_OPTIONS', 'NODE_PATH', 'PWDEBUG', 'PW_TEST_FOO']) {
  for (const value of ['', '/untrusted']) {
    test(`canonical browser caller refuses override ${name}=${JSON.stringify(value)}`, async () => {
      const result = await runWrapper({ env: { [name]: value } });
      assert.equal(result.code, 1); assert.equal(result.children.length, 0); assert.equal(result.python.length, 0);
      assert.match(result.errors.join('\n'), /override/);
    });
  }
}

for (const args of [[], ['out', 'invalid'], ['out', 'all', 'extra'], ['', 'browser'], ['out', 'toString']]) {
  test(`canonical browser caller rejects closed CLI ${JSON.stringify(args)}`, async () => {
    const result = await runWrapper({ args });
    assert.equal(result.code, 1); assert.equal(result.children.length, 0); assert.equal(result.python.length, 0);
    assert.match(result.errors.join('\n'), /usage/i);
  });
}

function mutateJSON(frontend, relative, mutation) {
  const file = join(frontend, relative), value = JSON.parse(fs.readFileSync(file, 'utf8'));
  mutation(value); fs.writeFileSync(file, JSON.stringify(value));
}
for (const [name, relative, mutation] of [
  ['unpinned package', 'package.json', value => { value.devDependencies.playwright = '^1.66.1'; }],
  ['previous package pin', 'package.json', value => { value.devDependencies.playwright = '1.66.0'; }],
  ['legacy package pin', 'package.json', value => { value.devDependencies.playwright = '1.65.2'; }],
  ['older package pin', 'package.json', value => { value.devDependencies.playwright = '1.64.1'; }],
  ['wrong lock version', 'package-lock.json', value => { value.packages['node_modules/playwright'].version = '1.64.0'; }],
  ['missing integrity', 'package-lock.json', value => { delete value.packages['node_modules/playwright-core'].integrity; }],
  ['installed version drift', 'node_modules/playwright-core/package.json', value => { value.version = '1.64.0'; }],
  ['installed dependency drift', 'node_modules/playwright/package.json', value => { value.dependencies['playwright-core'] = '^1.66.1'; }],
  ['installed integrity drift', 'node_modules/playwright/package.json', value => { value._integrity = 'sha512-foreign'; }],
  ['hidden-lock integrity drift', 'node_modules/.package-lock.json', value => { value.packages['node_modules/playwright'].integrity = 'sha512-foreign'; }],
  ['hidden-lock version drift', 'node_modules/.package-lock.json', value => { value.packages['node_modules/playwright-core'].version = '1.64.0'; }],
  ['wrong Chromium revision', 'node_modules/playwright-core/browsers.json', value => { value.browsers[0].revision = '1247'; }],
  ['previous Chromium revision', 'node_modules/playwright-core/browsers.json', value => { value.browsers[0].revision = '1259'; }],
  ['legacy Chromium revision', 'node_modules/playwright-core/browsers.json', value => { value.browsers[0].revision = '1255'; }],
  ['previous headless version', 'node_modules/playwright-core/browsers.json', value => { value.browsers[1].browserVersion = '160.0.8195.19'; }],
  ['legacy headless version', 'node_modules/playwright-core/browsers.json', value => { value.browsers[1].browserVersion = '159.0.8154.6'; }],
  ['older Chromium revision', 'node_modules/playwright-core/browsers.json', value => { value.browsers[0].revision = '1248'; }],
  ['older headless version', 'node_modules/playwright-core/browsers.json', value => { value.browsers[1].browserVersion = '156.0.8078.4'; }],
  ['wrong headless version', 'node_modules/playwright-core/browsers.json', value => { value.browsers[1].browserVersion = '155.0'; }],
  ['duplicate Chromium', 'node_modules/playwright-core/browsers.json', value => { value.browsers.push(value.browsers[0]); }],
  ['missing headless', 'node_modules/playwright-core/browsers.json', value => { value.browsers.pop(); }]
]) {
  test(`canonical browser caller preflight rejects ${name}`, async () => {
    const result = await runWrapper({ toolchainMutation: frontend => mutateJSON(frontend, relative, mutation) });
    assert.equal(result.code, 1); assert.equal(result.children.length, 0); assert.equal(result.python.length, 0);
  });
}

test('canonical browser caller checks installed metadata when available, without requiring npm private fields', async () => {
  const result = await runWrapper({ mode: 'cors', toolchainMutation: frontend => fs.unlinkSync(join(frontend, 'node_modules/.package-lock.json')) });
  assert.equal(result.code, 0, result.errors.join('\n'));
});

test('canonical browser caller rejects mismatched snapshot identity before any gate', async () => {
  rejected(await runWrapper({ snapshotMutation: receipt => { receipt.manifest_sha256 = '0'.repeat(64); } }), 0);
});

test('canonical browser caller rejects nonzero snapshot even with positive stdout', async () => {
  rejected(await runWrapper({ snapshotExit: 1 }), 0);
});

for (const name of ['cors-retry', 'embedded-ui']) {
  test(`${name} preserves failed browser-launch evidence`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'checknetwork-browser-launch-failure-'));
    const output = join(directory, 'evidence');
    const probe = join(directory, 'playwright-probe.cjs');
    await writeFile(probe, '// Deliberate launch-boundary failure; no browser verdict is simulated.\nmodule.exports.chromium = {launch: async () => {throw new Error("launch-boundary-probe");}};\n');
    try {
      const args = name === 'cors-retry' ? ['{}'] : [join(directory, 'never-started-api'), join(directory, 'legacy-parent')];
      const child = spawnSync(process.execPath, [new URL(`./${name}.browser.cjs`, import.meta.url).pathname, ...args], {
        env: { ...process.env, PLAYWRIGHT_PATH: probe, BROWSER_GATE_OUTPUT: output }, encoding: 'utf8', timeout: 10000
      });
      assert.equal(child.status, 1, child.stderr);
      assert.match(child.stderr, /launch-boundary-probe/);
      const receipt = join(output, name === 'cors-retry' ? 'results.json' : 'receipt.json');
      assert.equal(existsSync(receipt), true, 'setup failure must retain a completion failure receipt');
      assert.equal(JSON.parse(await readFile(receipt, 'utf8')).passed, false);
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
}
