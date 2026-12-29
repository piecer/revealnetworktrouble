import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const productionAssets = ['app.js', 'common-prefix.js', 'diagnostics.js', 'geo-map.js', 'index.html', 'ip-context-view.js', 'ip-labels.js', 'lexicon.js', 'state.js', 'styles.css', 'tls-inventory.js', 'topology-model.js', 'topology-presentation.js', 'topology-renderer.js', 'topology-visualizer.js', 'ui-helpers.js'];
const canonicalSemverERE = String.raw`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-((0|[1-9][0-9]*)|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(\.((0|[1-9][0-9]*)|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$`;
const validSemvers = ['0.1.0-dev', '1.0.0-alpha.1', '1.0.0+build.5', '1.0.0-0'];
const invalidSemvers = [
  'dev', 'v1.0.0', '01.0.0', '1.01.0', '1.0.01', '1.0.0-01',
  '1..0', '1.0.0-alpha..1', '1.0.0-', '1.0.0-alpha.', '1.0.0+build..1',
  '1.0.0-alpha_beta',
];

function grepAccepts(pattern, candidate) {
  return spawnSync('grep', ['-Eq', pattern], { input: `${candidate}\n`, encoding: 'utf8' }).status === 0;
}

test('API image build includes only the embedded production web inputs', async () => {
  const apiDockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  const ignore = await readFile(new URL('../.dockerignore', import.meta.url), 'utf8');
  const copies = apiDockerfile.split(/\r?\n/).filter(line => /^COPY frontend\//.test(line));
  const expected = ['embed.go', ...productionAssets].sort();
  const inputs = copies.flatMap(line => line.trim().split(/\s+/).slice(1, -1));
  assert.deepEqual(inputs.map(name => name.replace(/^frontend\//, '')).sort(), expected, 'API build must compile the same production assets, not tests/node_modules');
  for (const name of expected) assert.ok(ignore.split(/\r?\n/).includes(`!frontend/${name}`), `${name} must survive Docker context filtering`);
  assert.ok(ignore.split(/\r?\n/).includes('frontend/*'), 'non-production frontend files must remain excluded');
});

test('frontend and release SemVer EREs equal and execute the independent canonical corpus', async () => {
  const dockerfile = await readFile(new URL('./Dockerfile', import.meta.url), 'utf8');
  const releaseVerifier = await readFile(new URL('../scripts/verify-release.sh', import.meta.url), 'utf8');
  const dockerMatch = dockerfile.match(/grep -Eq '([^']+)'/);
  const releaseMatch = releaseVerifier.match(/^semver='([^']+)'$/m);
  assert.ok(dockerMatch, 'frontend/Dockerfile must contain one single-quoted grep ERE');
  assert.ok(releaseMatch, 'release verifier must contain its single-quoted SemVer ERE');
  for (const [owner, pattern] of [['frontend Dockerfile', dockerMatch[1]], ['release verifier', releaseMatch[1]]]) {
    for (const candidate of validSemvers) assert.equal(grepAccepts(pattern, candidate), true, `${owner} must accept ${candidate}`);
    for (const candidate of invalidSemvers) assert.equal(grepAccepts(pattern, candidate), false, `${owner} must reject ${candidate}`);
    assert.equal(pattern, canonicalSemverERE, `${owner} ERE must equal the independently specified strict SemVer 2 ERE`);
  }
  assert.equal(dockerMatch[1], releaseMatch[1], 'duplicated frontend/release SemVer EREs must remain byte-for-byte equal');
});

test('frontend image root materializes only production assets and keeps nginx config separate', async () => {
  const dockerfile = await readFile(new URL('./Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /RUN\s+rm\s+-rf\s+\/usr\/share\/nginx\/html\/\*/i, 'base-image HTML must be removed before production assets are copied');
  const copies = dockerfile.split(/\r?\n/).filter(line => /^COPY\s+/i.test(line));
  const assetCopies = copies.filter(line => /\/usr\/share\/nginx\/html\/?$/.test(line));
  const assetSources = assetCopies.flatMap(line => line.trim().split(/\s+/).slice(1, -1));
  assert.deepEqual([...assetSources].sort(), productionAssets);
  assert.equal(assetCopies.length, 1, 'the seven-file HTML root must use one explicit COPY');

  const configCopies = copies.filter(line => /\/etc\/nginx\/nginx\.conf$/.test(line));
  assert.deepEqual(configCopies, ['COPY nginx.conf /etc/nginx/nginx.conf']);
  assert.equal(copies.length, assetCopies.length + configCopies.length, 'only assets and nginx config may be copied');

  const root = await mkdtemp(join(tmpdir(), 'checknetwork-frontend-image-root-'));
  try {
    for (const source of assetSources) await cp(new URL(`./${source}`, import.meta.url), join(root, basename(source)), { recursive: true });
    assert.deepEqual((await readdir(root)).sort(), productionAssets);
    assert.deepEqual(
      await readFile(join(root, 'topology-visualizer.js')),
      await readFile(new URL('./topology-visualizer.js', import.meta.url)),
      'the production root must contain the canonical visualizer bytes'
    );
    for (const asset of productionAssets.filter(name => name.endsWith('.js'))) {
      const source = await readFile(join(root, asset), 'utf8');
      for (const match of source.matchAll(/\bfrom\s+['"]\.\/([^'"]+)['"]/g)) {
        assert.ok(productionAssets.includes(match[1]), `${asset} import ${match[1]} must resolve inside the production root`);
        assert.deepEqual(await readFile(join(root, match[1])), await readFile(new URL(`./${match[1]}`, import.meta.url)));
      }
    }
    assert.equal((await readdir(root)).some(name => name === 'node_modules' || name.includes('.test.') || name === 'package.json' || name === 'package-lock.json'), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('nginx uses a fixed small worker pool and serves the unchanged HTML root', async () => {
  const config = await readFile(new URL('./nginx.conf', import.meta.url), 'utf8');
  assert.match(config, /^worker_processes\s+2;/m);
  assert.match(config, /root\s+\/usr\/share\/nginx\/html;/);
  assert.match(config, /location\s+\/\s*\{/);
  assert.doesNotMatch(config, /proxy_pass/);
});

test('frontend release image is pinned, provenance-labelled, validated, and timestamp-normalized', async () => {
  const dockerfile = await readFile(new URL('./Dockerfile', import.meta.url), 'utf8');
  assert.match(dockerfile, /^FROM nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7$/m);
  assert.doesNotMatch(dockerfile, /^FROM\s+[^\s@]+:[^\s]+$/m, 'mutable bases are forbidden');
  for (const name of ['VERSION', 'REVISION', 'SOURCE_DATE_EPOCH']) {
    assert.match(dockerfile, new RegExp(`^ARG ${name}$`, 'm'));
  }
  assert.match(dockerfile, /revision must be 40 lowercase hexadecimal characters/);
  assert.match(dockerfile, /SOURCE_DATE_EPOCH.*non-empty decimal/s);
  assert.match(dockerfile, /org\.opencontainers\.image\.version="\$VERSION"/);
  assert.match(dockerfile, /org\.opencontainers\.image\.revision="\$REVISION"/);
  assert.match(dockerfile, /sha256sum.*sort/s, 'asset identity must be deterministic and sorted');
  assert.match(dockerfile, /touch\s+-d\s+"@\$SOURCE_DATE_EPOCH"/, 'copied-file mtimes must be normalized');
});

test('compose passes the exact development identity defaults to the frontend context', async () => {
  const compose = await readFile(new URL('../compose.yaml', import.meta.url), 'utf8');
  assert.match(compose, /web:\s*\n\s+build:\s*\n\s+context:\s*\.\/frontend/);
  for (const [name, value] of [
    ['VERSION', '${CHECKNETWORK_VERSION:-0.1.0-dev}'],
    ['REVISION', '${CHECKNETWORK_REVISION:-0000000000000000000000000000000000000000}'],
    ['SOURCE_DATE_EPOCH', '${SOURCE_DATE_EPOCH:-0}'],
  ]) {
    assert.ok(compose.includes(`${name}: ${value}`), `web build must pass ${name}`);
  }
});

test('release verifier exports two tagless Web archives and validates them offline', async () => {
  const script = await readFile(new URL('../scripts/verify-release.sh', import.meta.url), 'utf8');
  const ownership = await readFile(new URL('../scripts/release-resource-ownership.sh', import.meta.url), 'utf8');
  assert.match(script, /docker buildx build --no-cache --provenance=false/);
  assert.match(script, /docker buildx build --platform linux\/amd64 --no-cache --provenance=false/);
  assert.match(script, /SOURCE_DATE_EPOCH=0/);
  assert.match(script, /web-base-context/);
  assert.match(script, /--build-arg "SOURCE_DATE_EPOCH=\$source_date_epoch"/);
  assert.match(script, /--output=type=docker,dest="\$web_archive",rewrite-timestamp=true/);
  assert.match(script, /scripts\/verify_web_archive\.py/);
  assert.match(script, /nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7/);
  for (const forbidden of ['docker load', 'docker import', 'docker tag']) {
    assert.equal(script.includes(forbidden), false, `${forbidden} must never be used for a derived Web archive`);
  }
  assert.doesNotMatch(script, /docker image rm[^\n]*(web|nginx)/i);
  assert.match(ownership, /network_create_pending/);
  assert.match(ownership, /container_create_pending/);
  assert.match(ownership, /com\.checknetwork\.release\.nonce/);
  assert.match(ownership, /com\.checknetwork\.release\.owner/);
  assert.doesNotMatch(ownership, /docker (?:network|container) create[^\n]*\|\|\s*:/);
  assert.match(ownership, /web_error_is_conflict/);
  assert.match(ownership, /web_error_is_response_loss/);
  assert.match(ownership, /src=\$source_dir\/frontend\/topology-visualizer\.js,dst=\/usr\/share\/nginx\/html\/topology-visualizer\.js,readonly/);
  for (const asset of productionAssets) {
    assert.ok(script.includes(asset), `release verifier must require and byte-check ${asset}`);
  }
});

test('release Web probes use the nginx HTTP client with failure and time bounds', async () => {
  const script = await readFile(new URL('../scripts/verify-release.sh', import.meta.url), 'utf8');
  assert.ok(script.includes('docker exec "$web_container_id" curl --fail --silent --show-error --connect-timeout 1 --max-time 2 --output /dev/null http://127.0.0.1/'));
  assert.ok(script.includes('docker exec "$web_container_id" curl --fail --silent --show-error --connect-timeout 2 --max-time 5 "http://127.0.0.1/$asset"'));
  assert.doesNotMatch(script, /docker exec "\$web_container_id" wget/);
  assert.ok(script.includes('docker exec "$api_smoke_container_id" wget -qO- http://127.0.0.1:8080/readyz'), 'the separate Alpine API health command must remain supported');
});
