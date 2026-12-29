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
const assets = ['index.html', 'styles.css', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js', 'topology-model.js', 'topology-presentation.js', 'topology-visualizer.js', 'topology-renderer.js', 'geo-map.js'];
const sourceBytes = Object.fromEntries(assets.map(name => [name, fs.readFileSync(path.join(__dirname, name))]));
const source = Object.fromEntries(assets.map(name => [name, hash(sourceBytes[name])]));
const fixturePath = path.join(__dirname, '../testdata/geo-details-rich-compact-report.json');
const fixtureBytes = fs.readFileSync(fixturePath), fixtureSHA256 = hash(fixtureBytes);
const fixture = JSON.parse(fixtureBytes.toString('utf8'));
const located = fixture.compact_topology.nodes.filter(node => node.public_ip === true && node.geolocation &&
 Number.isFinite(node.geolocation.longitude) && Number.isFinite(node.geolocation.latitude));
const nodeFor = address => { const node = fixture.compact_topology.nodes.find(node => node.address === address);assert.ok(node);return node; };
// Do not synthesize locations, adjacent edges or arc measurements for this rich
// fixture: its two located nodes are separated by an unlocated hop.
assert.deepEqual(located.map(node => [node.address, node.geolocation.longitude, node.geolocation.latitude]),
 [['8.8.8.8', 0, 0], ['9.9.9.9', 127, 37.5]]);
const finite = value => { assert.equal(typeof value, 'string');assert.notEqual(value.trim(), '');const number = Number(value);assert.ok(Number.isFinite(number));return number; };
const center = value => { const result = value.split(',').map(finite);assert.equal(result.length, 2);assert.ok(Math.abs(result[0]) <= 180 && Math.abs(result[1]) <= 90);return result; };
const bounded = (value, low, high) => { const result = finite(value);assert.ok(Number.isInteger(result) && result >= low && result <= high);return result; };
const visibleAddresses = point => located.filter(node => {
 const radians = Math.PI / 180, lon = point[0] * radians, lat = point[1] * radians;
 const a = node.geolocation.longitude * radians, b = node.geolocation.latitude * radians;
 return Math.sin(b) * Math.sin(lat) + Math.cos(b) * Math.cos(lat) * Math.cos(a - lon) >= 0;
}).map(node => node.address).sort();
async function observeCanvas(page) {
 const observation = await page.locator('.topology-geo-canvas').evaluate(canvas => {
  // One bounded native raster read; only a 32x32 sample crosses the protocol.
  if (!(canvas.width > 0 && canvas.width <= 4096 && canvas.height > 0 && canvas.height <= 2048)) throw new Error('Canvas backing budget');
  const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const pixel = (x, y) => Array.from(pixels.slice((y * canvas.width + x) * 4, (y * canvas.width + x) * 4 + 4));
  const samples = [];
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) samples.push(pixel(
   Math.min(canvas.width - 1, Math.floor((x + .5) * canvas.width / 32)),
   Math.min(canvas.height - 1, Math.floor((y + .5) * canvas.height / 32))));
  const keys = ['projection', 'center', 'scale', 'globeCenter', 'globeZoom', 'globeRadius', 'markers', 'visibleMarkers',
   'routeSamples', 'surfacePixels', 'geometryProjections', 'selectedNodeId'];
  return { raw: Object.fromEntries(keys.map(key => [key, canvas.dataset[key]])), samples,
   center: pixel(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2)), corner: pixel(0, 0) };
 });
 const { samples } = observation;
 return { raw: observation.raw, raster: { samplePixels: samples.length, opaquePixels: samples.filter(pixel => pixel[3] === 255).length,
  uniqueColors: new Set(samples.map(pixel => pixel.join(','))).size, center: observation.center, corner: observation.corner,
  sha256: hash(Buffer.from(samples.flat())) } };
}
function globeFrame(observation) {
 const { raw, raster } = observation;assert.equal(raw.projection, '3d');
 const point = center(raw.globeCenter), zoom = finite(raw.globeZoom), radius = finite(raw.globeRadius);
 assert.ok(zoom >= .75 && zoom <= 3 && radius > 0 && radius <= 6144);
 const frame = { center: point, zoom, radius, markers: bounded(raw.markers, 0, 500),
  visibleMarkers: bounded(raw.visibleMarkers, 0, 500), visibleAddresses: visibleAddresses(point),
  routeSamples: bounded(raw.routeSamples, 0, 1000 * 4 * 25), surfacePixels: bounded(raw.surfacePixels, 1, 384 * 384),
  geometryProjections: bounded(raw.geometryProjections, 0, 10000), selectedNodeId: raw.selectedNodeId, rasterSHA256: raster.sha256 };
 assert.equal(frame.markers, located.length);assert.equal(frame.visibleMarkers, frame.visibleAddresses.length, 'actual visible mask matches independent hemisphere');
 assert.equal(frame.routeSamples, 0, 'unlocated hops must not become fabricated Geo route segments');
 assert.equal(raster.samplePixels, 1024);assert.equal(raster.opaquePixels, 1024);assert.ok(raster.uniqueColors >= 8, 'actual shaded globe raster is not blank');
 assert.notDeepEqual(raster.center, raster.corner, 'sphere center differs from exterior background');
 assert.ok(fixture.compact_topology.nodes.some(node => node.id === frame.selectedNodeId));
 return frame;
}
const cameraText = observation => ['globeCenter', 'globeZoom', 'globeRadius'].map(key => observation.raw[key]);
function assertSelection(before, after, address) {
 const a = globeFrame(before), b = globeFrame(after);assert.equal(b.selectedNodeId, nodeFor(address).id);
 assert.equal(b.zoom, a.zoom);assert.equal(b.radius, a.radius);
 if (located.some(node => node.address === address)) assert.ok(b.visibleAddresses.includes(address), 'located selection reveals its surface marker');
 else {
  assert.deepEqual(cameraText(after), cameraText(before), 'unlocated selection retains exact camera strings');
  for (const key of ['markers', 'visibleMarkers', 'visibleAddresses']) assert.deepEqual(b[key], a[key], 'unlocated selection never creates a marker');
 }
}
// Explicit synthetic component coverage is separate from the unchanged report
// fixture above. Seven scenes and two positive-hit redraws use the real shipped
// renderer and native Canvas pixels. The primary paint count is observed below.
async function syntheticRendererProbe(page) {
 return page.evaluate(async () => {
  const {mountGeoMap} = await import('./geo-map.js');
  const check = (condition, message) => { if (!condition) throw new Error(`synthetic globe probe: ${message}`); };
  const width = 512, height = 384, host = document.createElement('div');
  check(!document.querySelector('[data-geo-globe-probe]'), 'unique owned probe');
  host.dataset.geoGlobeProbe = 'synthetic';
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${width}px;height:${height}px;pointer-events:none`;
  const canvas = document.createElement('canvas'), detail = document.createElement('p');
  canvas.style.cssText = `display:block;width:${width}px;height:${height}px;min-width:${width}px;max-width:${width}px;border:0;padding:0`;
  host.append(canvas, detail);document.body.append(host);
  const markers = [{node_id:'probe-a', longitude:-55, latitude:15}, {node_id:'probe-b', longitude:55, latitude:15}];
  const nodes = [{id:'probe-none', address:'unlocated synthetic selection'},
   ...markers.map((marker, index) => ({id:marker.node_id, address:['192.0.2.10', '198.51.100.20'][index],
    public_ip:true, geolocation:{longitude:marker.longitude, latitude:marker.latitude}}))];
  const edge = {from:'probe-a', to:'probe-b'};
  const routes = [{result_index:0, attempt:1, address:'synthetic renderer probe', node_ids:['probe-a', 'probe-b']}];
  const inputBytes = JSON.stringify({markers, nodes, edge, routes});
  const pending = new Map(), selected = [];let sequence = 0, dispose = () => {}, controller, result, lateSelections;
  const context = canvas.getContext('2d'), setTransform = context.setTransform;let paintCount = 0, retirementPoint;
  let positiveRetirementHit, positiveRetirementHitCount, connectedAtRetirement;
  context.setTransform = function(...args) { check(++paintCount <= 9, 'bounded actual paints');return setTransform.apply(this, args); };
  const scheduler = {schedule:callback => { const id = ++sequence;pending.set(id, callback);return id; }, cancel:id => pending.delete(id)};
  const flush = () => { for (let round = 0; pending.size; round++) {
   check(round < 8, 'bounded scheduled work');const batch = [...pending];pending.clear();for (const [, callback] of batch) callback();
  } };
  const count = key => { const raw = canvas.dataset[key];check(typeof raw === 'string' && /^\d+$/.test(raw), `counter ${key}`);return Number(raw); };
  const retire = () => {
   try { dispose(); } finally { controller?.abort();dispose = () => {};controller = null; }
   check(pending.size === 0, 'retired pending work');
  };
  const tap = point => {
   const rect = canvas.getBoundingClientRect();
   for (const type of ['pointerdown', 'pointerup']) canvas.dispatchEvent(new PointerEvent(type,
    {bubbles:true, pointerId:7, isPrimary:true, button:0, clientX:rect.left + point.x, clientY:rect.top + point.y}));
   flush();
  };
  // Independent surface projection for the fixed camera/points. It is not a
  // call to the renderer's hit test or its route interpolation helper.
  const point = (marker, longitude, radius) => {
   const lon = (marker.longitude - longitude) * Math.PI / 180, lat = marker.latitude * Math.PI / 180;
   return {x:width / 2 + Math.sin(lon) * Math.cos(lat) * radius, y:height / 2 - Math.sin(lat) * radius,
    depth:Math.cos(lon) * Math.cos(lat)};
  };
  const render = (longitude, includeMarkers, includeEdge) => {
   retire();controller = new AbortController();
   dispose = mountGeoMap({canvas, geo:{markers:includeMarkers ? markers : [], segments:includeEdge ? [edge] : []},
    facts:{nodes, routes}, selectedNodeId:'probe-none', onSelect:id => selected.push(id), isActive:() => true,
    signal:controller.signal, win:window, scheduler, controls:{detail},
    viewState:{mode:'3d', globe:{longitude, latitude:0, zoom:1}, selectedNodeId:'probe-none'}});
   flush();selected.length = 0;
   check(canvas.dataset.projection === '3d' && canvas.dataset.drawState === 'rendered', 'actual 3D paint');
   check(canvas.width >= width && canvas.width <= width * 2 && canvas.height >= height && canvas.height <= height * 2, 'backing budget');
   check(canvas.dataset.globeCenter === `${longitude},0`, 'fixed camera retained');
   check(count('surfacePixels') > 0 && count('surfacePixels') <= 384 * 384 && count('geometryProjections') <= 10000, 'surface/geometry budget');
   check(count('routeSamples') === (includeEdge ? 25 : 0), 'one directed lane, bounded samples');
   const radius = Number(canvas.dataset.globeRadius);check(Number.isFinite(radius) && radius > 0, 'radius observed');
   return {pixels:canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data,
    backingWidth:canvas.width, radius, visible:count('visibleMarkers'), routeSamples:count('routeSamples'),
    surfacePixels:count('surfacePixels'), geometryProjections:count('geometryProjections')};
  };
  const sha = async pixels => [...new Uint8Array(await crypto.subtle.digest('SHA-256', pixels))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const difference = (baseline, painted, chord) => {
   check(baseline.pixels.length === painted.pixels.length, 'identical raster dimensions');
   let changedPixels = 0, offChordPixels = 0, maxChordDistance = 0;const strokeBands = [0, 0];
   const ratio = painted.backingWidth / width;
   for (let offset = 0; offset < painted.pixels.length; offset += 4) {
    if (painted.pixels[offset] === baseline.pixels[offset] && painted.pixels[offset + 1] === baseline.pixels[offset + 1] &&
        painted.pixels[offset + 2] === baseline.pixels[offset + 2] && painted.pixels[offset + 3] === baseline.pixels[offset + 3]) continue;
    changedPixels++;
    if (!chord) continue;
    const pixel = offset / 4, x = (pixel % painted.backingWidth + .5) / ratio, y = (Math.floor(pixel / painted.backingWidth) + .5) / ratio;
    const [a, b] = chord, dx = b.x - a.x, dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
    const distance = Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
    if (distance > 8) {
     offChordPixels++;
     // Distributed stroke ink, away from both endpoint disks and the midpoint
     // arrow. An arrow on its own or above a straight chord cannot satisfy this.
     if (t >= .2 && t <= .4) strokeBands[0]++;
     if (t >= .6 && t <= .8) strokeBands[1]++;
    }
    maxChordDistance = Math.max(maxChordDistance, distance);
   }
   return {changedPixels, offChordPixels, maxChordDistance, strokeBands};
  };
  try {
   const emptyFront = render(0, false, false), baseline = render(0, true, false), arc = render(0, true, true);
   check(baseline.visible === 2 && arc.visible === 2, 'both front markers visible');
   const chord = markers.map(marker => point(marker, 0, arc.radius));
   check(chord.every(point => point.depth > 0), 'front control');
   const markerRatio = baseline.backingWidth / width;
   const markerInk = chord.map(p => {
    let count = 0;
    for (let y = Math.ceil((p.y - 3) * markerRatio); y < Math.ceil((p.y + 3) * markerRatio); y++)
     for (let x = Math.ceil((p.x - 3) * markerRatio); x < Math.ceil((p.x + 3) * markerRatio); x++) {
      if (Math.hypot((x + .5) / markerRatio - p.x, (y + .5) / markerRatio - p.y) >= 3) continue;
      const offset = (y * baseline.backingWidth + x) * 4;
      // Independent literal target-0 palette; no route exists in this scene.
      if ([201, 255, 70, 255].every((channel, index) => baseline.pixels[offset + index] === channel) &&
          [0, 1, 2].some(index => baseline.pixels[offset + index] !== emptyFront.pixels[offset + index])) count++;
     }
    return count;
   });
   check(markerInk.every(count => count >= 4), 'positive marker-only raster ink');
   const ink = difference(baseline, arc, chord);
   check(ink.changedPixels >= 8 && ink.offChordPixels >= 8 && ink.maxChordDistance > 8 && ink.strokeBands.every(count => count >= 8), 'distributed curved stroke ink outside arrow/endpoints');
   tap(chord[1]);const frontHit = selected.at(-1) ?? null, frontHitCount = selected.length;
   check(frontHit === 'probe-b' && frontHitCount === 1, 'positive front marker pointer hit');
   const backBaseline = render(-180, false, false), back = render(-180, true, true);
   check(backBaseline.visible === 0 && back.visible === 0, 'back hemisphere mask');
   const hidden = point(markers[1], -180, back.radius);check(hidden.depth < 0, 'back control');
   const backChangedPixels = difference(backBaseline, back, null).changedPixels;
   check(backChangedPixels === 0, 'back routes and markers contribute no visible ink');
   tap(hidden);const backHit = selected.at(-1) ?? null, backHitCount = selected.length;
   check(backHit === null && backHitCount === 0 && canvas.dataset.selectedNodeId === 'probe-none', 'back marker cannot be hit through globe');
   const limbBaseline = render(124.25, true, false), limbArc = render(124.25, true, true);
   check(limbBaseline.visible === 1 && limbArc.visible === 1 && Math.abs(limbArc.radius - 142.08) < 1e-6, 'fixed limb footprint');
   // This fixed ROI contains the negative-depth mid-arc/arrow, not its front
   // stroke (below y=134) or surface markers (y>=155). Compare all paint, not
   // just centerlines: wide glows and arrow triangles must also be occluded.
   const limb = {longitude:124.25, roi:[116, 112, 152, 132], samplePixels:0, insidePixels:0, outsidePixels:0,
    visibleMarkers:limbArc.visible, baselineSHA256:await sha(limbBaseline.pixels), arcSHA256:await sha(limbArc.pixels)};
   const ratio = limbArc.backingWidth / width;
   for (let y = Math.ceil(112 * ratio); y < Math.ceil(132 * ratio); y++) for (let x = Math.ceil(116 * ratio); x < Math.ceil(152 * ratio); x++) {
    limb.samplePixels++;const offset = (y * limbArc.backingWidth + x) * 4;
    if ([0, 1, 2, 3].every(channel => limbArc.pixels[offset + channel] === limbBaseline.pixels[offset + channel])) continue;
    if (Math.hypot((x + .5) / ratio - width / 2, (y + .5) / ratio - height / 2) < limbArc.radius - 1) limb.insidePixels++;
    else limb.outsidePixels++;
   }
   check(limb.outsidePixels > 0 && limb.insidePixels === 0, 'rear limb arrow/stroke ink excluded from opaque disk');
   retirementPoint = point(markers[1], 124.25, limbArc.radius);check(retirementPoint.depth > 0, 'live retirement hit position');
   tap(retirementPoint);positiveRetirementHit = selected.at(-1) ?? null;positiveRetirementHitCount = selected.length;
   check(positiveRetirementHitCount === 1 && positiveRetirementHit === 'probe-b', 'positive hit immediately before retirement');
   result = {kind:'synthetic shipped-renderer arc/occlusion probe; not API/provider acceptance', case:'two-point-directed-front-back-limb-v3',
    projection:canvas.dataset.projection, width, height, rasterPixels:arc.pixels.length / 4, frontVisible:arc.visible, backVisible:back.visible,
    routeSamples:arc.routeSamples, surfacePixels:arc.surfacePixels, geometryProjections:arc.geometryProjections, ...ink, backChangedPixels,
    frontHit, frontHitCount, backHit, backHitCount, limb, markerInk,
    frontBaselineSHA256:await sha(baseline.pixels), frontArcSHA256:await sha(arc.pixels),
    backBaselineSHA256:await sha(backBaseline.pixels), backArcSHA256:await sha(back.pixels)};
  } finally {
   try {
    connectedAtRetirement = canvas.isConnected && host.isConnected;check(connectedAtRetirement, 'retirement while still connected');retire();
    const countBefore = selected.length;if (retirementPoint) tap(retirementPoint);lateSelections = selected.length - countBefore;
   } finally { delete context.setTransform;canvas.width = 0;canvas.height = 0;host.remove(); }
  }
  check(JSON.stringify({markers, nodes, edge, routes}) === inputBytes, 'synthetic inputs unchanged');
  result.paintCount = paintCount;check(paintCount === 9, 'all declared scene/selection paints observed');
  result.cleanup = {canvasDetached:!canvas.isConnected && !host.isConnected, pendingFrames:pending.size, lateSelections,
   positiveHit:positiveRetirementHit, positiveHitCount:positiveRetirementHitCount, connectedAtRetirement};
  check(result.cleanup.canvasDetached && !result.cleanup.pendingFrames && !lateSelections, 'owned probe cleanup');
  return result;
 });
}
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
  for (const width of [1440, 375]) for (const mode of ['2d', '3d']) {
   page = await browser.newPage({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
   page.setDefaultTimeout(10000);
   const errors = [], external = [], unexpected = [], posts = [], delivered = {}, checks = [], selections = [];
   let requestCount = 0;page.on('request', () => { requestCount++; });
   const run = { width, mode, initialProjection: null, errors, external, unexpected, posts, delivered, selections, globe: null, probe: null };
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
   const canvas = page.locator('.topology-geo-canvas');
   const flush = async () => { await ready();await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); };
   const modeControls = await Promise.all(['2d', '3d'].map(value => page.locator(`#geo-mode-${value}`).elementHandle()));
   assert.ok(modeControls.every(Boolean), 'static mode buttons exist');
   const controlsMatch = async expected => {
    const observed = await page.evaluate(buttons => ['2d', '3d'].map((value, index) => {
     const button = document.getElementById(`geo-mode-${value}`);
     return { mode: value, tag: button?.tagName, pressed: button?.getAttribute('aria-pressed'), disabled: button?.disabled, same:button === buttons[index] };
    }), modeControls);
    assert.deepEqual(observed, ['2d', '3d'].map(value => ({mode:value, tag:'BUTTON', pressed:String(value === expected), disabled:false, same:true})));
    return true;
   };
   const setMode = async expected => {
    const beforeRequests = requestCount;
    await page.locator(`#geo-mode-${expected}`).click();
    await page.waitForFunction(expected => document.querySelector('.topology-geo-canvas')?.dataset.projection === expected, expected);
    await flush();await controlsMatch(expected);
    assert.equal(requestCount, beforeRequests, 'projection switches perform no HTTP requests');
   };
   run.initialProjection = await canvas.evaluate(el => el.dataset.projection);
   assert.equal(run.initialProjection, '2d');await controlsMatch('2d');
   if (mode === '3d') {
    await page.locator(`.topology-geo-list button[data-node-id="${nodeFor('8.8.8.8').id}"]`).click();await flush();
    // Exercise both cameras before the roundtrip, not merely their defaults.
    const original = await canvas.elementHandle();assert.ok(original);
    const planeInitial = await observeCanvas(page);
    await canvas.focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('+');await flush();
    const plane = await observeCanvas(page);
    assert.notDeepEqual([plane.raw.center, plane.raw.scale], [planeInitial.raw.center, planeInitial.raw.scale]);
    const unchangedCanvas = async () => {
     const same = await original.evaluate(el => el === document.querySelector('.topology-geo-canvas'));
     assert.equal(same, true, 'mode switching preserves the existing Canvas');return same;
    };
    await setMode('3d');await unchangedCanvas();
    const globeInitial = await observeCanvas(page);
    await canvas.focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('+');await flush();
    const before = await observeCanvas(page);globeFrame(before);
    assert.notDeepEqual(cameraText(before), cameraText(globeInitial));
    assert.equal(before.raw.selectedNodeId, plane.raw.selectedNodeId);
    await setMode('2d');await unchangedCanvas();
    const planeAfter = await observeCanvas(page);
    assert.deepEqual([planeAfter.raw.center, planeAfter.raw.scale], [plane.raw.center, plane.raw.scale], 'independent planar camera retained');
    assert.equal(planeAfter.raw.selectedNodeId, before.raw.selectedNodeId);
    await setMode('3d');const sameCanvas = await unchangedCanvas();
    const after = await observeCanvas(page);
    assert.deepEqual(cameraText(after), cameraText(before), 'exact globe camera retained');
    assert.deepEqual(globeFrame(after), globeFrame(before), 'same selection, mask, raster and work after mode roundtrip');
    assert.notEqual(plane.raster.sha256, after.raster.sha256, '2D and 3D paint different rasters');
    const {sha256, ...raster} = after.raster;
    run.globe = { sameCanvas, controlsMatched: await controlsMatch('3d'),
     planarBefore: {center:center(plane.raw.center), scale:finite(plane.raw.scale)},
     planarAfter: {center:center(planeAfter.raw.center), scale:finite(planeAfter.raw.scale)},
     before:globeFrame(before), after:globeFrame(after),
     raster:{...raster, planarSHA256:plane.raster.sha256, globeSHA256:sha256}, reveals:[], remount:null };
    await original.dispose();
    // Native rotation only. Bound the search, never assign camera state or
    // manufacture marker positions in the page under test.
    const hide = async (address, other) => {
     await canvas.focus();
     for (let step = 0; step <= 36; step++) {
      const point = center(await canvas.evaluate(el => el.dataset.globeCenter));
      const visible = visibleAddresses(point);
      if (!visible.includes(address) && visible.includes(other)) return observeCanvas(page);
      assert.ok(step < 36, 'bounded native rotation must reach the hidden surface target');
      await page.keyboard.press('ArrowRight');await flush();
     }
    };
    for (const [method, address, other] of [['list', '9.9.9.9', '8.8.8.8'], ['native-select', '8.8.8.8', '9.9.9.9']]) {
     const hidden = await hide(address, other);
     if (method === 'list') await page.locator(`.topology-geo-list button[data-node-id="${nodeFor(address).id}"]`).click();
     else {
      assert.equal(await select.inputValue(), '9.9.9.9');await select.focus();await page.keyboard.press('ArrowUp');
     }
     await flush();const revealed = await observeCanvas(page);assertSelection(hidden, revealed, address);
     const a = globeFrame(hidden), b = globeFrame(revealed);
     assert.equal(a.visibleAddresses.includes(address), false);assert.equal(b.visibleAddresses.includes(address), true);
     assert.notDeepEqual(a.center, b.center);assert.notEqual(a.rasterSHA256, b.rasterSHA256);
     assert.equal(await select.inputValue(), address);
     run.globe.reveals.push({method, address, nodeId:nodeFor(address).id, before:a, after:b});
     assert.equal(posts.length, 1);assert.deepEqual(unexpected, []);assert.deepEqual(external, []);
    }
   }
   await select.focus();
   for (const { key, address } of [{ key: 'Home', address: '1.1.1.1' }, { key: 'End', address: '9.9.9.9' }, { key: 'ArrowUp', address: '8.8.8.8' }, { key: 'ArrowUp', address: '2606:4700:4700::1111' }]) {
    assert.notEqual(await select.inputValue(), address, 'keyboard action must change the IP');
    assert.equal(await select.evaluate(el => document.activeElement === el), true);
    const beforeRequests = requestCount;
    const before = mode === '3d' ? await observeCanvas(page) : null;
    // Native keyboard operation; no selectOption, value assignment or refocus.
    await page.keyboard.press(key);await ready();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const observation = await page.evaluate(() => {
     const select = document.querySelector('#geo-map-view [data-ip-context-select]');
     return { value: select.value, activeTag: document.activeElement.tagName, activeIsCurrent: document.activeElement === select,
      address: document.querySelector('[data-ip-context-address]').textContent,
      nodeId: document.querySelector('.topology-geo-canvas').dataset.selectedNodeId,
      projection: document.querySelector('.topology-geo-canvas').dataset.projection,
      detail: document.querySelector('#geo-node-detail').textContent };
    });
    const after = mode === '3d' ? await observeCanvas(page) : null;
    selections.push({ key, expectedAddress: address, ...observation, before:before ? globeFrame(before) : null, after:after ? globeFrame(after) : null });
    save('progress.json', { ...provenance, runs });
    assert.equal(observation.projection, mode);await controlsMatch(mode);
    if (mode === '3d') assertSelection(before, after, address);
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
    assert.equal(requestCount, beforeRequests, 'native selection and Tab perform no HTTP requests');
   }
   if (mode === '3d') {
    // All four native selection/Tab checks already completed without refocus.
    // Now prove even the inactive planar camera survived those remounts.
    const retained = await canvas.elementHandle();assert.ok(retained);
    const before = await observeCanvas(page);
    assert.deepEqual(globeFrame(before), selections.at(-1).after);
    await setMode('2d');const plane = await observeCanvas(page);
    assert.equal(await retained.evaluate(el => el === document.querySelector('.topology-geo-canvas')), true);
    assert.equal(plane.raw.selectedNodeId, before.raw.selectedNodeId);
    const planar = {center:center(plane.raw.center), scale:finite(plane.raw.scale)};
    assert.deepEqual(planar, run.globe.planarBefore, 'inactive 2D camera survives every selection remount');
    await setMode('3d');const after = await observeCanvas(page);
    const sameCanvas = await retained.evaluate(el => el === document.querySelector('.topology-geo-canvas'));
    assert.equal(sameCanvas, true);assert.deepEqual(cameraText(after), cameraText(before));
    assert.deepEqual(globeFrame(after), globeFrame(before));
    run.globe.remount = {sameCanvas, planar, before:globeFrame(before), after:globeFrame(after)};
    await retained.dispose();await select.focus();
    const beforeRequests = requestCount;
    run.probe = await syntheticRendererProbe(page);
    assert.equal(requestCount, beforeRequests, 'synthetic renderer probe uses the already-loaded shipped module');
    assert.deepEqual(globeFrame(await observeCanvas(page)), run.globe.remount.after, 'isolated synthetic probe leaves actual app untouched');
   }
   for (const check of await Promise.all(checks)) {
    assert.equal(check.error, undefined, `browser source response ${check.name}`);
    assert.equal(check.sha256, source[check.name], `browser source bytes ${check.name}`);delivered[check.name] = check.sha256;
   }
   assert.deepEqual(Object.keys(delivered).sort(), [...assets].sort(), 'the browser loaded the exact captured application assets');
   assert.deepEqual(posts.map(post => post.url), [base + '/api/v1/reports?geo_details=1']);
   assert.deepEqual(errors, []);assert.deepEqual(external, []);assert.deepEqual(unexpected, []);
   // Keep the original 2D selector-focus screenshots. The additional globe
   // images frame the map without moving focus away from the current SELECT.
   if (mode === '3d') await canvas.evaluate(el => el.scrollIntoView({block:'center'}));
   else await select.scrollIntoViewIfNeeded();
   assert.equal(await select.evaluate(el => document.activeElement === el), true);
   await page.screenshot({ path: path.join(output, `${mode === '3d' ? 'geo-globe-focus' : 'geo-select-focus'}-${width}.png`) });
   save('progress.json', { ...provenance, runs });
   await Promise.all(modeControls.map(button => button.dispose()));await page.close();page = null;
  }
  for (const name of assets) assert.equal(hash(fs.readFileSync(path.join(__dirname, name))), source[name], `source changed during run: ${name}`);
  assert.equal(hash(fs.readFileSync(fixturePath)), fixtureSHA256);
  assert.equal(hash(fs.readFileSync(__filename)), provenance.harnessSHA256, 'harness source changed during run');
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
 console.log('WEB-04 Geo 2D/3D native SELECT, Tab and camera retention PASS; owned browser/server closed');
})().catch(error => { console.error(error);process.exitCode = 1; });
