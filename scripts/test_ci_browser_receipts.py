#!/usr/bin/env python3
"""SYNTHETIC parser controls, NOT browser/runtime acceptance.

Every positive constructor below is an explicit finite source-derived producer
shape. Temporary source trees, binary bytes, HTTP reports, logs and PNG pixels
are SYNTHETIC, not execution evidence; committed producer fixture bytes are
copied unchanged. The parent, not this source-only author, runs RED tests.

Namespace fixture rebind: the actual command owner allocates <run_id>/<gate>
and exports its absent evidence child. All receipts now live immediately at
<run_id>/<gate>/evidence; flattened legacy fixtures must no longer pass.
"""
import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import zlib

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("browser_receipts", ROOT / "scripts/verify-browser-receipts.py")
assert spec is not None and spec.loader is not None
v = importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
RUN = "0123456789abcdef0123456789abcdef"
BROWSER = "161.0.8219.4"
ASSETS = ('index.html', 'styles.css', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js',
          'topology-model.js', 'topology-presentation.js', 'topology-renderer.js', 'topology-visualizer.js', 'geo-map.js')
STORAGE_CASES = ('bootstrap-normalization-preserves-original', 'manual-failure-retains-input-and-retries',
                 'table-retained-value-explicit-retry', 'table-draft-survives-navigation-and-unrelated-save',
                 'imported-unicode-native-backspace-persists', 'unicode-draft-survives-native-quota-and-retry',
                 'concurrent-tabs-preserve-independent-labels', 'retained-file-explicit-retry')
PRIMARY = {'ip-context': 'result.json', 'geo-focus': 'result.json', 'embedded-ui': 'receipt.json'}
GATES = ('graph-first', 'route-visual', 'label-integrity', 'topology-empty', 'ip-context',
         'label-storage', 'expected-status', 'report-budget', 'geo-focus')
CURRENT_PRODUCERS = ('cors-retry', 'embedded-ui')
ALL_GATES = GATES + CURRENT_PRODUCERS
CUSTODY_RUNTIME = 'scripts/run-android-gradle.py'
EMBEDDED_PNGS = tuple(f'{view}-{width}.png' for width in (1440, 375) for view in ('diagnostics', 'topology')) + tuple(
    f'finding-{width}-{lang}.png' for width in (1440, 375) for lang in ('ko', 'en'))
EMBEDDED_REPORTS = tuple(f'http-503-{width}-{lang}.json' for width in (1440, 375) for lang in ('ko', 'en'))
EMBEDDED_LOGS = ('trusted-local.log', 'public.log')
SYNTHETIC_BINARY = b'SYNTHETIC checknetwork-api hash control; NOT an executable or a build result\n'
STANDALONE_INPUT = b'id="api-base-url" type="url" value="http://localhost:9090"'
EMBEDDED_INPUT = 'id="api-base-url" type="url" value="" data-api-same-origin="true" readonly title="내장 UI는 현재 주소의 API에 연결합니다."'.encode('utf-8')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def synthetic_png():
    """A real 1x1 PNG encoding explicitly synthetic pixels, never a screenshot."""
    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(b'\x00\x00\x00\x00')) + chunk(b'IEND', b''))


def topology_payload(addresses, attempts):
    return {'targets': [{'kind': 'traceroute', 'address': a, 'attempts': attempts} for a in addresses],
            'timeout_ms': 5000, 'topology_mode': 'compact'}


class SyntheticReceipts(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='synthetic-browser-receipts-')
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name) / 'repo'
        self.root.mkdir()
        # The independently required custody path must exist even before the
        # verifier adds it to its explicit inventory. Never walk node_modules.
        for name in sorted(set(v.SOURCE_PATHS) | {CUSTODY_RUNTIME}):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            # The source snapshot tests do not pretend these stand-ins execute.
            path.write_bytes(('SYNTHETIC SOURCE CONTROL: ' + name + '\n').encode())
        for name in v.FIXTURES:
            shutil.copyfile(ROOT / name, self.root / name)
        # WithUI deliberately changes this one input in the served HTML.
        (self.root / 'frontend/index.html').write_bytes(b'<!doctype html><input ' + STANDALONE_INPUT + b'>')
        self.fixture_before = {p: (ROOT / p).read_bytes() for p in v.FIXTURES}
        self.addCleanup(self.assert_fixtures_unchanged)
        self.manifest = v.source_manifest(self.root, RUN)
        self.outbase = Path(self.temp.name) / RUN
        self.outbase.mkdir()

    def assert_fixtures_unchanged(self):
        for name, before in self.fixture_before.items():
            self.assertEqual((ROOT / name).read_bytes(), before, name)

    def hashes(self, names=ASSETS):
        return {name: self.manifest['files'][str(Path('frontend') / name) if not name.startswith('../') else name[3:]] for name in names}

    def save(self, out, name, data):
        path = out / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, ensure_ascii=False) + '\n', encoding='utf-8')

    def pngs(self, out, names):
        for name in names:
            path = out / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(synthetic_png())

    def fixture(self, gate):
        """Declared synthetic valid receipt constructor for each supported gate."""
        owner = self.outbase / gate
        owner.mkdir(exist_ok=True)
        out = owner / 'evidence'
        if out.exists():
            shutil.rmtree(out)
        out.mkdir()
        result, pngs = getattr(self, 'make_' + gate.replace('-', '_'))(out)
        self.save(out, PRIMARY.get(gate, 'results.json'), result)
        self.pngs(out, pngs)
        return out

    def make_graph_first(self, out):
        rows, pngs = [], []
        for name in ('fixture', 'linked-fixture'):
            for width in (1440, 375):
                for mode in ('2d', '3d'):
                    rows.append(dict(name=name, width=width, mode=mode, requests=1, errors=[], paintedLinks=1,
                                     paintedNodes=2, recordedNodes=2, drawState='rendered', semanticNodes=2, colored=101,
                                     canvas=dict(x=0, y=0, width=300, height=220, top=0, right=300, bottom=220, left=0),
                                     visible=True, closed=True, visibleCards=0, count=500, overflow=False,
                                     first=True, blankCanaryRejected=True))
                    pngs.append(f'{name}-{width}-{mode}.png')
        return {'results': rows, 'failures': []}, pngs

    def make_route_visual(self, out):
        rows, density, rich, pngs = [], [], [], []
        for width in (375, 1440):
            for mode in ('2d', '3d'):
                row = dict(name='producer-route-RTT', width=width, mode=mode, count=500, requests=1,
                           nodes=12, curves=12, routeColors=['#c9ff46', '#67d5ff', '#ff72a5'],
                           nodeColors=['#94a3b8', '#52e0b1', '#c9ff46', '#ffb84d', '#ff7185'],
                           bodySHA256=self.manifest['files']['testdata/compact-route-visual-report.json'], errors=[])
                rows.append(row)
                density.append(dict(name=row['name'], width=width, mode=mode, ordinaryLabels=11,
                                    circleOverlaps=0, glyphOverlaps=0, glyphCircleOverlaps=0))
                pngs.extend([f'producer-route-RTT-{width}-{mode}.png', f'producer-route-RTT-{width}-{mode}-canvas.png',
                             f'interaction/fixture-{width}-{mode}.png'])
            pngs.append(f'legend-{width}.png')
            rich.append(dict(name='fixture', width=width, nodes=3, curves=2, count=500, requests=2, errors=[]))
        (out / 'density.jsonl').write_text(''.join(json.dumps(r) + '\n' for r in density))
        self.save(out, 'interaction/results.json', rich)
        (out / 'interaction.log').write_text('SYNTHETIC nested process log; not execution proof\n')
        return {'assets': self.hashes(), 'results': rows}, pngs

    def make_label_integrity(self, out):
        pagination = [dict(targets=t, count=n, pages=max(1, (n + 49) // 50), peak=1000,
                           maxChunk=2 if n == 0 else 90, errors=[])
                      for t in (1, 4, 20) for n in (0, 100, 500)]
        specs = [('low new at capacity', 0, 1), ('high new at capacity', 0, 1),
                 ('CSV existing update at capacity', 1, 0), ('batch crossing capacity', 1, 1),
                 ('update after 500 new keys', 1, 500)]
        imports = [dict(name=name, persisted=500, message=f'{accepted}개 매핑을 가져왔습니다. 0개 행은 유효하지 않아 제외했고 {omitted}개 행은 한도를 초과하거나 중복되어 생략했습니다.', errors=[])
                   for name, accepted, omitted in specs]
        topo = [('LF', ['example.com']), ('CRLF', ['example.com']), ('blank mixed', ['example.com', 'other.example']),
                ('20 real', [f'target-{n}.example' for n in range(20)]), ('all blank', None), ('21 real', None)]
        return dict(assets=self.hashes(('index.html', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js', 'topology-model.js')),
                    pagination=pagination, imports=imports,
                    topology=[dict(name=n, posts=0 if a is None else 1, addresses=a) for n, a in topo]) | {'pass': True}, ['labels-desktop.png', 'labels-mobile.png']

    def make_topology_empty(self, out):
        return [dict(width=w, requests=1, elements=500, overflow=False, errors=[], unavailable=True,
                     deselection=True, reselection=True) for w in (375, 1440)], ['unavailable-375.png', 'unavailable-1440.png']

    def make_ip_context(self, out):
        runs, pngs = [], []
        for w, h in ((375, 812), (667, 375), (760, 600), (1440, 900)):
            runs.append(dict(width=w, height=h,
                             geometry=dict(position='static', overflow=False, panelWidth=300,
                                           identityVisible=True, actionVisible=True, touchHeight=40),
                             noOverlay=dict(position='static', separate=True, outside=True),
                             census=dict(peak=900, chunks=[20]),
                             posts=[dict(path='/api/v1/reports', body=topology_payload(['8.8.8.8', '9.9.9.9', '208.67.222.222'], 2)),
                                    dict(path='/api/v1/ip-context', body={'address': '1.1.1.1'}),
                                    dict(path='/api/v1/ip-context', body={'address': '9.9.9.9'})],
                             accessibilityTreeAction=True))
            pngs.extend(f'{prefix}-{w}.png' for prefix in ('topology-controls', 'topology-facts', 'topology-fullscreen', 'geo-controls', 'geo-fullscreen'))
        result = dict(verdict='PASS', provenance='controlled fixture replay via owned HTTP; not live Go API', browser=BROWSER,
                      executable='/synthetic/read-only/chromium', executableSHA256='a' * 64, source=self.hashes(), runs=runs)
        self.save(out, 'progress.json', {'source': result['source'], 'runs': runs})
        self.save(out, 'cleanup.json', {'browserConnected': False, 'serverListening': False})
        return result, pngs

    def make_label_storage(self, out):
        cases: list[dict] = [dict(name=n, passed=True) for n in STORAGE_CASES]
        cases[-1]['events'] = [{'trusted': True, 'count': 1}]
        self.save(out, 'unicode.json', [{'ip': '8.8.8.8', 'label': '🙂' * 256, 'note': '🙂' * 1024}])
        self.save(out, 'retry.json', [{'ip': '9.9.9.9', 'label': 'Imported alias', 'note': ''}])
        return dict(passed=True, cases=cases, errors=[], browser=BROWSER, app_sha256=self.hashes(('app.js',))['app.js'],
                    source_sha256=self.hashes(('app.js', 'index.html', 'label-integrity.test.js', 'dom.test.js', 'label-storage.browser.cjs')),
                    provenance='actual app modules and native Chromium Storage; owned static origin, no API requests'), ['success.png']

    def make_expected_status(self, out):
        addresses = {'dns': 'example.test', 'tcp': '192.0.2.20:443', 'http': 'http://example.test/health', 'https': 'https://example.test/health'}
        rows = []
        for mode in ('requestSubmit', 'button', 'enter'):
            for invalid in ('99', '600'):
                for inactive in ('dns', 'tcp'):
                    for active in ('http', 'https'):
                        rows.append(dict(name=f'{mode}:{active}:{invalid}:{inactive}', passed=True,
                                         requests=[dict(targets=[dict(kind=inactive, address=addresses[inactive])], timeout_ms=5000)] +
                                         [dict(targets=[dict(kind=active, address=addresses[active], expected_status=s)], timeout_ms=5000) for s in (200, 204)],
                                         native_validation_console=[]))
        return dict(passed=True, cases=rows, errors=[], browser=BROWSER,
                    source_sha256=self.hashes(('app.js', 'index.html', 'dom.test.js', 'expected-status.browser.cjs')),
                    provenance='native Chromium constraints and actual app submit/fetch path; intercepted legacy fixture responses, not backend/network diagnostic acceptance'), ['success.png']

    def make_report_budget(self, out):
        fixture = json.loads((self.root / 'testdata/maximum-analysis-report.json').read_bytes())
        targets = [dict(kind=r['kind'], address=r['address'], expected_status=r['details']['expected_status']) for r in fixture['results']]
        pages = [list(range(28)), list(range(28, 40))]
        labels = ['startup'] + [f'admitted-{i}' for i in range(5, 21)] + [f'configured-{i}' for i in range(20)] + ['maximum-response']
        labels += [f'evidence-{i}' for i in range(28)] + ['page-2'] + [f'evidence-{i}' for i in range(28, 40)]
        labels += ['previous-1', 'collapsed', 'topology', 'return-topology', 'retired-topology', 'ip-labels', 'return-ip-labels', 'retired-ip-labels',
                   'input-changed', 'recovered-owner', 'successor-pending', 'successor-ready', 'successor-retires-old-controls', 'cancelled', 'late-cancelled-delivery']
        checkpoints = []
        for label in labels:
            initial = label == 'startup' or label.startswith(('admitted-', 'configured-'))
            retired = initial or label in ('input-changed', 'successor-pending', 'cancelled', 'late-cancelled-delivery')
            state = 'idle' if initial or label == 'input-changed' else 'cancelled' if label in ('cancelled', 'late-cancelled-delivery') else 'loading' if label == 'successor-pending' else 'ready'
            row_count = 4 if label == 'startup' else int(label.split('-')[1]) if label.startswith('admitted-') else 20
            checkpoints.append(dict(label=label, state=state, elements=800, peak=1000, rows=row_count,
                                    panels=1 if label.startswith('evidence-') else 0, findings=0 if retired or label in ('topology', 'ip-labels') else 28,
                                    rawDisabled=retired, humanDisabled=retired, reportHidden=retired, message='', error='',
                                    blobCount=2 if labels.index(label) >= labels.index('topology') else 0))
        raw = json.dumps(fixture).encode()
        human = '\n'.join(f'### {key} [finding.{f["code"]}]' for f in fixture['analysis']['findings']
                          for key in ('cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action')).encode()
        (out / 'checknetwork-maximum-analysis-report.json').write_bytes(raw)
        (out / 'checknetwork-human-report.md').write_bytes(human)
        sources = ASSETS + ('dom.test.js', 'report-budget.browser.cjs', '../testdata/maximum-analysis-report.json', '../backend/diagnostic/analysis_test.go')
        result = dict(passed=True, scope='maximum form/report retention, complete finding-page evidence, public owner/export retirement',
                      all_finding_reachability=dict(passed=True, findings=40, pages=2), finding_pages=pages,
                      provenance='actual application modules and native Chromium; unchanged committed producer bytes intercepted at fetch, not backend or external diagnostic acceptance',
                      requests=[dict(ordinal=i, method='POST', path='/api/v1/reports?geo_details=1', payload=dict(targets=targets, timeout_ms=5000 if i == 1 else 6000),
                                     delivery='fixture-fulfilled') for i in range(1, 5)], checkpoints=checkpoints, errors=[], error_count=0, download_events=2,
                      cleanup=dict(browser_closed=True, server_closed=True),
                      ownership=dict(source_root=str(self.root / 'frontend'), output=str(out), server_host='127.0.0.1', server_port=12345,
                                     borrowed_dependencies='read-only; no install or cleanup authority'), source_sha256=self.hashes(sources), browser=BROWSER,
                      screenshots=['report-overview.png', 'finding-pagination.png'],
                      exports=dict(raw=dict(sha256=digest(raw), bytes=len(raw)), human=dict(sha256=digest(human), bytes=len(human))),
                      served_assets=sorted('/' + n for n in ASSETS), failure_state=dict(state='cancelled', elements=800, peak=1000, error=''))
        return result, result['screenshots']

    def synthetic_geo_frame(self, center, selected) -> dict:
        """Explicit SYNTHETIC globe observation, never renderer evidence."""
        import math
        fixture = json.loads((self.root / 'testdata/geo-details-rich-compact-report.json').read_bytes())
        visible = []
        for node in fixture['compact_topology']['nodes']:
            geo = node.get('geolocation')
            if not geo: continue
            lon, lat = map(math.radians, center)
            a, b = math.radians(geo['longitude']), math.radians(geo['latitude'])
            if math.sin(b) * math.sin(lat) + math.cos(b) * math.cos(lat) * math.cos(a - lon) >= 0:
                visible.append(node['address'])
        return dict(center=center, zoom=1.4, radius=180, markers=2, visibleMarkers=len(visible),
                    visibleAddresses=sorted(visible), routeSamples=0, surfacePixels=147456, geometryProjections=5143,
                    selectedNodeId=selected, rasterSHA256=digest(('SYNTHETIC pixels ' + repr((center, selected))).encode()))

    def make_geo_focus(self, out):
        fixture = json.loads((self.root / 'testdata/geo-details-rich-compact-report.json').read_bytes())
        node_ids = {n.get('address'): n['id'] for n in fixture['compact_topology']['nodes']}
        provenance = dict(kind='frozen Go producer fixture intercepted in browser; not live API/provider acceptance',
                          frontend=str(self.root / 'frontend'), source=self.hashes(),
                          fixturePath=str(self.root / 'testdata/geo-details-rich-compact-report.json'),
                          fixtureSHA256=self.manifest['files']['testdata/geo-details-rich-compact-report.json'],
                          harnessSHA256=self.manifest['files']['frontend/geo-focus.browser.cjs'])
        base = 'http://127.0.0.1:12345'
        runs = []
        for width, mode in ((width, mode) for width in (1440, 375) for mode in ('2d', '3d')):
            selections: list[dict] = [dict(key=key, expectedAddress=a, value=a, activeTag='SELECT', activeIsCurrent=True,
                               address=a, nodeId=node_ids[a], detail=a + '\nSYNTHETIC DETAIL CONTROL', queryFocused=True, projection=mode)
                          for key, a in [('Home', '1.1.1.1'), ('End', '9.9.9.9'), ('ArrowUp', '8.8.8.8'), ('ArrowUp', '2606:4700:4700::1111')]]
            globe = None
            previous = self.synthetic_geo_frame([0, 0], node_ids['8.8.8.8'])
            for selection in selections:
                selection['before'] = copy.deepcopy(previous) if mode == '3d' else None
                address = selection['address']
                center = {'8.8.8.8': [0, 0], '9.9.9.9': [127, 37.5]}.get(address, previous['center'])
                previous = self.synthetic_geo_frame(center, node_ids[address])
                selection['after'] = copy.deepcopy(previous) if mode == '3d' else None
            if mode == '3d':
                before = self.synthetic_geo_frame([20, 0], node_ids['8.8.8.8'])
                hidden = self.synthetic_geo_frame([127, 37.5], node_ids['9.9.9.9'])
                globe = dict(sameCanvas=True, controlsMatched=True,
                             planarBefore=dict(center=[68, 18], scale=2), planarAfter=dict(center=[68, 18], scale=2),
                             before=before, after=copy.deepcopy(before),
                             raster=dict(samplePixels=1024, opaquePixels=1024, uniqueColors=128,
                                         center=[40, 80, 100, 255], corner=[2, 6, 10, 255],
                                         planarSHA256='a' * 64, globeSHA256=before['rasterSHA256']),
                             reveals=[dict(method='list', address='9.9.9.9', nodeId=node_ids['9.9.9.9'],
                                           before=copy.deepcopy(before), after=hidden),
                                      dict(method='native-select', address='8.8.8.8', nodeId=node_ids['8.8.8.8'],
                                           before=copy.deepcopy(hidden), after=self.synthetic_geo_frame([0, 0], node_ids['8.8.8.8']))],
                             remount=dict(sameCanvas=True, planar=dict(center=[68, 18], scale=2),
                                          before=copy.deepcopy(previous), after=copy.deepcopy(previous)))
            probe = None if mode == '2d' else dict(
                kind='synthetic shipped-renderer arc/occlusion probe; not API/provider acceptance',
                case='two-point-directed-front-back-limb-v3', projection='3d', width=512, height=384,
                rasterPixels=512 * 384, frontVisible=2, backVisible=0, routeSamples=25,
                surfacePixels=384 * 384, geometryProjections=5143, changedPixels=800,
                offChordPixels=400, maxChordDistance=40, backChangedPixels=0, strokeBands=[100, 100], markerInk=[28, 28], paintCount=9,
                frontHit='probe-b', frontHitCount=1, backHit=None, backHitCount=0,
                frontBaselineSHA256='a' * 64, frontArcSHA256='b' * 64,
                backBaselineSHA256='c' * 64, backArcSHA256='c' * 64,
                limb=dict(longitude=124.25, roi=[116, 112, 152, 132], samplePixels=720,
                          insidePixels=0, outsidePixels=143, visibleMarkers=1,
                          baselineSHA256='d' * 64, arcSHA256='e' * 64),
                cleanup=dict(canvasDetached=True, pendingFrames=0, lateSelections=0,
                             positiveHit='probe-b', positiveHitCount=1, connectedAtRetirement=True))
            runs.append(dict(width=width, mode=mode, initialProjection='2d', globe=globe, probe=probe, errors=[], external=[], unexpected=[], posts=[dict(url=base + '/api/v1/reports?geo_details=1',
                             body=json.dumps(topology_payload(['example.com', '1.1.1.1', 'google.com'], 5)))], delivered=self.hashes(), selections=selections))
        self.save(out, 'ownership.json', dict(pid=123, output=str(out), tempRoot='/synthetic/gf-retired', base=base,
                                            executable='/synthetic/chromium', **provenance))
        self.save(out, 'cleanup.json', dict(pid=123, base=base, tempRoot='/synthetic/gf-retired', browserConnected=False,
                                          serverListening=False, tempRootExists=False))
        self.save(out, 'acceptance.json', dict(**provenance, browser=BROWSER, executable='/synthetic/chromium', executableSHA256='a' * 64, runs=runs))
        self.save(out, 'progress.json', dict(**provenance, runs=runs))
        return dict(verdict='PASS', **provenance, runs=runs), [
            f'{prefix}-{width}.png' for width in (1440, 375) for prefix in ('geo-select-focus', 'geo-globe-focus')]

    def save_geo_triplet(self, out, value):
        """Mutate all agreeing receipt copies; do not test only copy mismatch."""
        self.save(out, 'result.json', value)
        for name in ('progress.json', 'acceptance.json'):
            companion = json.loads((out / name).read_bytes())
            companion['runs'] = copy.deepcopy(value['runs'])
            self.save(out, name, companion)

    def test_geo_focus_four_mode_width_rows(self):
        out = self.fixture('geo-focus')
        result = v.validate_gate('geo-focus', out, self.manifest, self.root)
        self.assertEqual(result['cases'], 16)
        self.assertEqual({name for name in result['artifact_sha256'] if name.endswith('.png')}, {
            f'{prefix}-{width}.png' for width in (1440, 375) for prefix in ('geo-select-focus', 'geo-globe-focus')})

    def test_geo_focus_consistent_triplet_matrix_mutations(self):
        v.validate_gate('geo-focus', self.fixture('geo-focus'), self.manifest, self.root)
        for mutation in ('absent-3d', 'duplicate-row', 'wrong-observed-mode', 'wrong-default', 'missing-globe-1440', 'missing-globe-375'):
            with self.subTest(mutation=mutation):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                if mutation == 'absent-3d': value['runs'] = [row for row in value['runs'] if row['mode'] == '2d']
                elif mutation == 'duplicate-row': value['runs'][-1] = copy.deepcopy(value['runs'][1])
                elif mutation == 'wrong-observed-mode': value['runs'][1]['selections'][0]['projection'] = '2d'
                elif mutation == 'wrong-default': value['runs'][1]['initialProjection'] = '3d'
                else: (out / f'geo-globe-focus-{mutation.rsplit("-", 1)[-1]}.png').unlink()
                self.save_geo_triplet(out, value)
                self.reject('geo-focus', out)

    def test_geo_focus_globe_consistent_triplet_assertions(self):
        v.validate_gate('geo-focus', self.fixture('geo-focus'), self.manifest, self.root)
        mutations = [
            (('globe',), None), (('globe', 'sameCanvas'), False), (('globe', 'controlsMatched'), False),
            (('globe', 'planarAfter', 'scale'), 3), (('globe', 'after', 'zoom'), 1.5),
            (('globe', 'after', 'selectedNodeId'), 'n000003'),
            (('globe', 'raster', 'uniqueColors'), 1), (('globe', 'raster', 'opaquePixels'), 0),
            (('globe', 'raster', 'samplePixels'), 1025), (('globe', 'raster', 'center'), [2, 6, 10, 255]),
            (('globe', 'raster', 'globeSHA256'), 'a' * 64),
            (('globe', 'reveals'), []), (('globe', 'reveals', 1, 'method'), 'list'),
            (('globe', 'reveals', 0, 'before', 'visibleAddresses'), ['8.8.8.8', '9.9.9.9']),
            (('globe', 'reveals', 0, 'after', 'selectedNodeId'), 'n000002'),
            (('selections', 0, 'after', 'center'), [1, 0]),
            (('selections', 0, 'after', 'markers'), 3),
            (('selections', 1, 'after', 'visibleMarkers'), 0),
            (('selections', 1, 'after', 'routeSamples'), 100001),
            (('selections', 1, 'after', 'surfacePixels'), 147457),
            (('selections', 1, 'after', 'geometryProjections'), 10001),
            (('selections', 1, 'after', 'zoom'), True),
            (('selections', 1, 'after', 'radius'), 0),
            (('selections', 1, 'after', 'rasterSHA256'), 'invalid'),
            (('selections', 1, 'after', 'visibleAddresses'), ['9.9.9.9', '9.9.9.9']),
            (('selections', 2, 'activeIsCurrent'), False), (('selections', 3, 'queryFocused'), False),
        ]
        for path, bad in mutations:
            with self.subTest(path=path, bad=bad):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                target = value['runs'][1]
                for key in path[:-1]: target = target[key]
                target[path[-1]] = copy.deepcopy(bad)
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)
        for mutation in ('unknown-globe-key', 'unknown-frame-key', 'planar-globe', 'missing-before', 'visible-not-hidden'):
            with self.subTest(mutation=mutation):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus'); row = value['runs'][1]
                if mutation == 'unknown-globe-key': row['globe']['extra'] = True
                elif mutation == 'unknown-frame-key': row['selections'][0]['after']['extra'] = True
                elif mutation == 'planar-globe': value['runs'][0]['globe'] = copy.deepcopy(row['globe'])
                elif mutation == 'missing-before': del row['selections'][0]['before']
                else: row['globe']['reveals'][0]['before'] = copy.deepcopy(row['globe']['reveals'][0]['after'])
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)

    def test_geo_focus_post_selection_camera_retention(self):
        v.validate_gate('geo-focus', self.fixture('geo-focus'), self.manifest, self.root)
        for mutation in ('missing', 'planar-reset', 'globe-reset', 'new-canvas', 'foreign-selection'):
            with self.subTest(mutation=mutation):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                globe = value['runs'][1]['globe']
                if mutation == 'missing': del globe['remount']
                elif mutation == 'planar-reset': globe['remount']['planar']['center'] = [0, 0]
                elif mutation == 'globe-reset': globe['remount']['after']['zoom'] = 1
                elif mutation == 'new-canvas': globe['remount']['sameCanvas'] = False
                else: globe['remount']['before']['selectedNodeId'] = 'n000002'
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)

    def test_geo_focus_limb_paint_contract(self):
        v.validate_gate('geo-focus', self.fixture('geo-focus'), self.manifest, self.root)
        for key, bad in [('insidePixels', 1), ('insidePixels', False), ('insidePixels', -1),
                         ('outsidePixels', 0), ('outsidePixels', 721), ('samplePixels', 719),
                         ('samplePixels', 2881), ('visibleMarkers', 0), ('longitude', 0),
                         ('roi', [0, 0, 512, 384]), ('arcSHA256', 'd' * 64), ('extra', True),
                         ('missing', None)]:
            with self.subTest(key=key, bad=bad):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                probe = value['runs'][1]['probe']
                if key == 'missing': del probe['limb']
                else: probe['limb'][key] = bad
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)

    def test_geo_focus_synthetic_renderer_probe_required(self):
        v.validate_gate('geo-focus', self.fixture('geo-focus'), self.manifest, self.root)
        mutations = [('kind', 'live API acceptance'), ('case', 'two-point-directed-front-back-v1'),
                     ('case', 'two-point-directed-front-back-limb-v2'), ('strokeBands', [0, 100]),
                     ('strokeBands', [100, 0]), ('strokeBands', [400, 400]), ('markerInk', [0, 28]),
                     ('markerInk', [28, 0]), ('markerInk', [True, 28]), ('paintCount', 8), ('paintCount', 10),
                     ('projection', '2d'), ('frontVisible', 0), ('backVisible', 1),
                     ('routeSamples', 0), ('routeSamples', 100001), ('surfacePixels', 147457),
                     ('geometryProjections', 10001), ('changedPixels', 0), ('offChordPixels', 0),
                     ('offChordPixels', 801), ('maxChordDistance', 2), ('backChangedPixels', 1),
                     ('frontHit', None), ('frontHitCount', 0), ('backHit', 'probe-b'), ('backHitCount', 1),
                     ('frontArcSHA256', 'a' * 64), ('backArcSHA256', 'd' * 64),
                     ('rasterPixels', 512 * 384 * 4 + 1), ('cleanup', dict(canvasDetached=False, pendingFrames=0, lateSelections=0))]
        for key, bad in mutations:
            with self.subTest(key=key, bad=bad):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                value['runs'][1]['probe'][key] = bad
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)
        for key, bad in [('positiveHit', None), ('positiveHitCount', 0), ('connectedAtRetirement', False), ('lateSelections', 1)]:
            with self.subTest(cleanup=key):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                value['runs'][1]['probe']['cleanup'][key] = bad
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)
        for mutation in ('missing', 'unknown', 'planar-probe'):
            with self.subTest(mutation=mutation):
                out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
                if mutation == 'missing': del value['runs'][1]['probe']
                elif mutation == 'unknown': value['runs'][1]['probe']['extra'] = True
                else: value['runs'][0]['probe'] = copy.deepcopy(value['runs'][1]['probe'])
                self.save_geo_triplet(out, value); self.reject('geo-focus', out)

    def make_cors_retry(self, out):
        """SYNTHETIC cors-retry.browser.cjs/state.js success shape, not CORS execution."""
        rows = []
        # state.js API_ERROR_REGISTRY + parseResponse(..., 1000) determine the
        # messages, kind, retryability and deadline; retryAfter is an observation.
        for name, status, code, message, seconds in (
            ('draining', 503, 'server_draining', 'server is draining and temporarily unavailable', 1),
            ('rate', 429, 'rate_limited', 'per-client request limit exceeded', 60),
        ):
            rows.append(dict(name=name, status=status, retryAfter=str(seconds), exposed=None,
                             parsed=dict(ok=False, error=dict(kind='http', code=code, status=status,
                                         message=message, retryable=True, retryAt=1000 + seconds * 1000))))
        # Go handlers close in the outer whole-Go owner. No invented goClosed,
        # serverClosed, run_id or child-exit field belongs in this producer JSON.
        return dict(schema='checknetwork.cors-browser.v1', passed=True, results=rows,
                    deniedOriginBlocked=True, errors=[], browser=BROWSER,
                    source=self.hashes(('state.js',)), cleanup=dict(browserClosed=True)), ['success.png']

    def synthetic_http_warning(self, timing, ordinal):
        """SYNTHETIC full report, derived from the HTTP timing producer contract.

        Preserve the real unexpected_status/http_unexpected_status distinction,
        referenced finding/evidence/action structure and measured timing coverage.
        This is not a captured API response and is never submitted to an endpoint.
        """
        address = 'http://127.0.0.1:23456/warning'
        started = '2026-09-02T00:00:00Z'
        return dict(
            id='ab' * 11 + f'{ordinal:02x}', status='unreachable', started_at=started, duration_ms=10,
            summary=dict(total=1, passed=0, failed=1),
            results=[dict(kind='http', address=address, status='unreachable', latency_ms=1,
                          started_at=started, error_code='unexpected_status',
                          message='service returned an unexpected HTTP status',
                          details=dict(content_type='text/plain; charset=utf-8', expected_status=200,
                                       protocol='HTTP/1.1', stage_timing=copy.deepcopy(timing), status_code=503))],
            analysis=dict(
                verdict='attention',
                findings=[dict(id='f-001', code='http_unexpected_status', severity='warning', category='application',
                               title='Application returned an unexpected status',
                               summary='The observed HTTP status differs from the configured expectation.',
                               confidence='direct', evidence_ids=['e-001'], action_ids=['a-001'])],
                evidence=[dict(id='e-001', result_index=0, kind='http', address=address,
                               signal='http.status_code', observed='503', expected='200', provenance='details')],
                actions=[dict(id='a-001', title='Verify the application response',
                              step='Request the same URL and verify the health endpoint, routing, and configured expected status.',
                              expected_result='The endpoint returns the configured expected HTTP status.',
                              escalation_condition='Escalate to the application owner if the response remains unexpected after route and expectation configuration are verified.')],
                coverage=dict(available=['results[0].details.http_status', 'results[0].details.stage_timing',
                                         'results[0].error_code', 'results[0].status'],
                              missing=[], provider_failures=[], limitations=[])))

    def make_embedded_ui(self, out):
        """SYNTHETIC embedded-ui.browser.cjs receipt and finite artifact inventory."""
        binary = self.root / 'bin/checknetwork-api'
        binary.parent.mkdir(exist_ok=True)
        binary.write_bytes(SYNTHETIC_BINARY)  # Hash-only non-executable bytes; never spawn this path.
        cases, localization = [], []
        for width in (1440, 375):
            cases.append(dict(width=width, view='diagnostics', source='real Go API + owned local TCP endpoint', status='healthy'))
            for mode in ('2d', '3d'):
                cases.append(dict(width=width, view='topology-' + mode, source='producer fixture replay'))
            cases.extend([dict(width=width, view='geo-map', source='producer fixture replay'),
                          dict(width=width, view='ip-labels', source='local browser UI'),
                          dict(width=width, view='common-prefix', source='local browser calculation')])
            for lang in ('ko', 'en'):
                # Actual producer allows measured zero and an absent connect
                # phase, but requires ttfb and never invents DNS/TLS for plain IP HTTP.
                timing = {'ttfb_ms': 0 if lang == 'ko' else 1}
                if width == 1440:
                    timing['connect_ms'] = 0
                localization.append(dict(width=width, lang=lang, source='real Go API + owned HTTP 503 endpoint',
                                         stage_timing=timing, scrollWidth=width, elements=800))
                self.save(out, f'http-503-{width}-{lang}.json', self.synthetic_http_warning(timing, len(localization)))
        cases.append(dict(view='public-mode', source='real API, public UI and preserved API Bearer auth', denied=401, allowed=200))
        for name in EMBEDDED_LOGS:
            (out / name).write_text('SYNTHETIC API child log, not a process execution witness\n', encoding='utf-8')
        served = self.hashes()
        raw_index = (self.root / 'frontend/index.html').read_bytes()
        served['index.html'] = digest(raw_index.replace(STANDALONE_INPUT, EMBEDDED_INPUT, 1))
        return dict(schema='checknetwork.embedded-browser.v1', passed=True, binary=str(binary),
                    binarySHA256=digest(SYNTHETIC_BINARY), cases=cases, localization=localization,
                    errors=[], output=str(out), browser=BROWSER, origin='http://127.0.0.1:12345',
                    source=served, children=[dict(code=0, signal=None, cleanupTimedOut=False) for _ in range(2)],
                    cleanup=dict(browserClosed=True, fixtureClosed=True, childrenClosed=True)), EMBEDDED_PNGS

    def read_primary(self, out, gate):
        return json.loads((out / PRIMARY.get(gate, 'results.json')).read_bytes())

    def reject(self, gate, out, manifest=None):
        with self.assertRaises(v.ReceiptError):
            v.validate_gate(gate, out, self.manifest if manifest is None else manifest, self.root)

    def assert_current_positive(self, gate, out):
        """A mutation control is meaningful only after the unmodified bytes pass."""
        result = v.validate_gate(gate, out, self.manifest, self.root)
        self.assertIs(result['passed'], True)
        self.assertEqual(result['gate'], gate)
        self.assertEqual(result['run_id'], RUN)
        expected = ({'results.json', 'success.png'} if gate == 'cors-retry' else
                    {'receipt.json', *EMBEDDED_PNGS, *EMBEDDED_REPORTS, *EMBEDDED_LOGS})
        self.assertEqual(set(result['artifact_sha256']), expected)
        for name in expected:
            self.assertEqual(result['artifact_sha256'][name], digest((out / name).read_bytes()), name)
        return result

    def reject_receipt_mutations(self, gate, mutations):
        # Do not let the old blanket producer_handoff_pending/identity rejection
        # make an entire negative matrix appear green without a usable contract.
        self.assert_current_positive(gate, self.fixture(gate))
        for path, bad in mutations:
            with self.subTest(gate=gate, path=path, bad=bad):
                out = self.fixture(gate)
                value = self.read_primary(out, gate)
                target = value
                for key in path[:-1]:
                    target = target[key]
                target[path[-1]] = copy.deepcopy(bad)
                self.save(out, PRIMARY.get(gate, 'results.json'), value)
                self.reject(gate, out)

    def test_all_declared_synthetic_positive_controls(self):
        for gate in ALL_GATES:
            with self.subTest(gate=gate):
                out = self.fixture(gate)
                result = v.validate_gate(gate, out, self.manifest, self.root)
                self.assertIs(result['passed'], True)
                self.assertEqual(result['gate'], gate)
                self.assertEqual(result['run_id'], RUN)
                self.assertTrue(result['artifact_sha256'])
                for name, sha in result['artifact_sha256'].items():
                    self.assertEqual(sha, digest((out / name).read_bytes()))

    def test_each_gate_missing_and_malformed_receipt_and_png(self):
        for gate in ALL_GATES:
            for mutation in ('missing-receipt', 'empty-receipt', 'bad-utf8', 'scalar', 'duplicate-key', 'nonfinite', 'empty-png', 'truncated-png', 'missing-png', 'extra-png'):
                with self.subTest(gate=gate, mutation=mutation):
                    out = self.fixture(gate)
                    receipt = out / PRIMARY.get(gate, 'results.json')
                    png = next(out.glob('*.png'))
                    if mutation == 'missing-receipt': receipt.unlink()
                    elif mutation == 'empty-receipt': receipt.write_bytes(b'')
                    elif mutation == 'bad-utf8': receipt.write_bytes(b'\xff')
                    elif mutation == 'scalar': receipt.write_bytes(b'true')
                    elif mutation == 'duplicate-key': receipt.write_bytes(b'{"passed":true,"passed":true}')
                    elif mutation == 'nonfinite': receipt.write_bytes(b'{"passed":NaN}')
                    elif mutation == 'empty-png': png.write_bytes(b'')
                    elif mutation == 'truncated-png': png.write_bytes(synthetic_png()[:33])
                    elif mutation == 'missing-png': png.unlink()
                    else: (out / 'failure.png').write_bytes(synthetic_png())
                    self.reject(gate, out)

    def test_each_gate_omission_duplicate_unknown_and_negative(self):
        inventory = {'graph-first': 'results', 'route-visual': 'results', 'label-integrity': 'pagination',
                     'topology-empty': None, 'ip-context': 'runs', 'label-storage': 'cases',
                     'expected-status': 'cases', 'report-budget': 'checkpoints', 'geo-focus': 'runs'}
        numeric = {'graph-first': 'requests', 'route-visual': 'requests', 'label-integrity': 'pages',
                   'topology-empty': 'requests', 'ip-context': 'width', 'report-budget': 'rows', 'geo-focus': 'width'}
        for gate in GATES:
            for kind in ('omit', 'duplicate', 'unknown', 'negative', 'bool-as-int'):
                with self.subTest(gate=gate, kind=kind):
                    out = self.fixture(gate); value = self.read_primary(out, gate)
                    rows = value if inventory[gate] is None else value[inventory[gate]]
                    if kind == 'omit': rows.pop()
                    elif kind == 'duplicate': rows[-1] = copy.deepcopy(rows[0])
                    elif kind == 'unknown': rows[0]['unrecognized'] = True
                    elif gate in numeric: rows[0][numeric[gate]] = -1 if kind == 'negative' else True
                    elif kind == 'negative': rows[0]['passed'] = False
                    elif gate == 'label-storage': rows[-1]['events'][0]['count'] = True
                    else: rows[0]['requests'][0]['timeout_ms'] = True
                    self.save(out, PRIMARY.get(gate, 'results.json'), value)
                    self.reject(gate, out)

    def test_source_manifest_mutations_and_missing_unsafe_files(self):
        out = self.fixture('graph-first')
        for name in v.SOURCE_PATHS:
            with self.subTest(path=name):
                path = self.root / name; before = path.read_bytes()
                path.write_bytes(before + b'changed')
                self.reject('graph-first', out)
                path.write_bytes(before)
        target = self.root / 'frontend/app.js'; before = target.read_bytes(); target.unlink()
        with self.assertRaises(v.ReceiptError): v.source_manifest(self.root, RUN)
        target.symlink_to(ROOT / 'frontend/app.js')
        with self.assertRaises(v.ReceiptError): v.source_manifest(self.root, RUN)
        target.unlink(); target.write_bytes(before)
        target.unlink(); os.mkfifo(target)
        with self.assertRaises(v.ReceiptError): v.source_manifest(self.root, RUN)

    def test_manifest_closed_types_and_stale_identity(self):
        out = self.fixture('graph-first')
        for key, bad in [('version', True), ('version', 2), ('schema', 'foreign'), ('run_id', 'a' * 32), ('run_id', RUN + '\n')]:
            changed = copy.deepcopy(self.manifest); changed[key] = bad
            self.reject('graph-first', out, changed)
        for kind in ('missing', 'extra', 'bad-hash'):
            changed = copy.deepcopy(self.manifest)
            if kind == 'missing': del changed['files']['frontend/app.js']
            elif kind == 'extra': changed['files']['../outside'] = 'a' * 64
            else: changed['files']['frontend/app.js'] = True
            self.reject('graph-first', out, changed)
        changed = copy.deepcopy(self.manifest); changed['extra'] = 1
        self.reject('graph-first', out, changed)
        other = out.parent.with_name('wrong-gate'); out.parent.rename(other)
        self.reject('graph-first', other / 'evidence')

    def test_borrowed_node_modules_are_never_hashed(self):
        (self.root / 'frontend/node_modules').symlink_to('/definitely/absent/borrowed', target_is_directory=True)
        self.assertEqual(v.source_manifest(self.root, RUN), self.manifest)

    def test_nested_rich_and_density_are_mandatory_unique(self):
        for name in ('interaction/results.json', 'interaction/fixture-375-2d.png', 'interaction.log', 'density.jsonl'):
            out = self.fixture('route-visual'); (out / name).unlink(); self.reject('route-visual', out)
        out = self.fixture('route-visual'); path = out / 'density.jsonl'; lines = path.read_text().splitlines()
        path.write_text('\n'.join(lines[:-1] + [lines[0]]) + '\n'); self.reject('route-visual', out)
        out = self.fixture('route-visual'); rows = self.read_primary(out, 'route-visual'); rows['results'][0]['mode'] = 'captured'
        self.save(out, 'results.json', rows); self.reject('route-visual', out)

    def test_source_and_input_digest_independently_bound(self):
        for gate in ('route-visual', 'label-integrity', 'ip-context', 'label-storage', 'expected-status', 'report-budget', 'geo-focus'):
            out = self.fixture(gate); value = self.read_primary(out, gate)
            field = 'assets' if gate in ('route-visual', 'label-integrity') else 'source' if gate in ('ip-context', 'geo-focus') else 'source_sha256'
            value[field]['app.js'] = 'a' * 64
            self.save(out, PRIMARY.get(gate, 'results.json'), value); self.reject(gate, out)
        out = self.fixture('route-visual'); value = self.read_primary(out, 'route-visual')
        value['results'][0]['bodySHA256'] = 'a' * 64; self.save(out, 'results.json', value); self.reject('route-visual', out)
        out = self.fixture('geo-focus'); value = self.read_primary(out, 'geo-focus')
        value['fixtureSHA256'] = 'a' * 64; self.save(out, 'result.json', value); self.reject('geo-focus', out)

    def test_label_integrity_binds_the_label_limits_source(self):
        gate = 'label-integrity'
        out = self.fixture(gate)
        self.assertTrue(v.validate_gate(gate, out, self.manifest, self.root)['passed'])
        value = self.read_primary(out, gate)
        value['assets']['topology-model.js'] = 'a' * 64
        self.save(out, 'results.json', value)
        self.reject(gate, out)
        del value['assets']['topology-model.js']
        self.save(out, 'results.json', value)
        self.reject(gate, out)

    def test_strict_decoder_controls(self):
        for raw in (b'{"x":1,"x":2}', b'{"x":NaN}', b'{"x":Infinity}', b'{"x":1e999}', b'\xff', b'\xef\xbb\xbf{}', b'{"x":"\\ud800"}', b'[' * 100 + b'0' + b']' * 100,
                    b' ' * (v.MAX_JSON_BYTES + 1)):
            with self.subTest(raw=raw[:40]):
                with self.assertRaises(v.ReceiptError): v.strict_json(raw)

    def test_source_parity_is_rechecked_after_artifacts(self):
        out = self.fixture('graph-first')
        original_read = v.read_regular
        changed = False
        def mutate_after_artifact(base, name, limit=v.MAX_FILE_BYTES):
            nonlocal changed
            result = original_read(base, name, limit)
            if Path(base) == out and name.endswith('.png') and not changed:
                changed = True
                source = self.root / 'frontend/app.js'
                source.write_bytes(source.read_bytes() + b'SYNTHETIC concurrent-source mutation')
            return result
        with patch.object(v, 'read_regular', side_effect=mutate_after_artifact):
            with self.assertRaises(v.ReceiptError) as error:
                v.validate_gate('graph-first', out, self.manifest, self.root)
        self.assertEqual(error.exception.code, 'source_changed')
        self.assertTrue(changed)

    def test_each_gate_rejects_unknown_top_level_and_stale_directory(self):
        for gate in ALL_GATES:
            with self.subTest(gate=gate):
                out = self.fixture(gate)
                value = self.read_primary(out, gate)
                if type(value) is dict:
                    value['cleanup_proved_by_receipt_alone'] = True
                else:
                    value = {'results': value, 'passed': True}
                self.save(out, PRIMARY.get(gate, 'results.json'), value)
                self.reject(gate, out)
                out = self.fixture(gate)
                stale = Path(self.temp.name) / ('f' * 32) / gate / 'evidence'
                stale.parent.mkdir(parents=True, exist_ok=True)
                out.rename(stale)
                self.reject(gate, stale)

    def test_specific_negative_semantics_not_just_shape(self):
        changes = {
            'graph-first': lambda x: x['results'][0].update(blankCanaryRejected=False),
            'route-visual': lambda x: x['results'][0].update(mode='3D'),
            'label-integrity': lambda x: x.update({'pass': False}),
            'topology-empty': lambda x: x[0].update(unavailable=False),
            'ip-context': lambda x: x.update(provenance='real Go API/CORS/verified local TLS providers; no API interception'),
            'label-storage': lambda x: x['cases'][-1]['events'][0].update(trusted=False),
            'expected-status': lambda x: x['cases'][0]['requests'][0]['targets'][0].update(expected_status=99),
            'report-budget': lambda x: x['cleanup'].update(browser_closed=False),
            'geo-focus': lambda x: x['runs'][0]['selections'][0].update(queryFocused=False),
        }
        for gate, change in changes.items():
            out = self.fixture(gate); value = self.read_primary(out, gate)
            change(value); self.save(out, PRIMARY.get(gate, 'results.json'), value)
            self.reject(gate, out)

    def test_png_crc_dimensions_and_symlink_controls(self):
        out = self.fixture('graph-first')
        png = next(out.glob('*.png'))
        original = png.read_bytes()
        changed = bytearray(original); changed[-1] ^= 1; png.write_bytes(changed)
        self.reject('graph-first', out)
        changed = bytearray(original)
        changed[16:20] = struct.pack('>I', 0)
        changed[29:33] = struct.pack('>I', zlib.crc32(changed[12:29]))
        png.write_bytes(changed); self.reject('graph-first', out)
        png.unlink(); png.symlink_to(ROOT / 'frontend/index.html'); self.reject('graph-first', out)
        out = self.fixture('route-visual')
        shutil.rmtree(out / 'interaction')
        (out / 'interaction').symlink_to(ROOT / 'frontend', target_is_directory=True)
        self.reject('route-visual', out)

    def test_manifest_missing_source_duplicate_keys_and_nonfinite_cli(self):
        script = ROOT / 'scripts/verify-browser-receipts.py'
        out = self.fixture('graph-first')
        path = Path(self.temp.name) / 'bad-manifest.json'
        for raw in (b'{"run_id":"x","run_id":"x"}', b'{"version":NaN}', b'\xff'):
            path.write_bytes(raw)
            proc = subprocess.run([sys.executable, '-B', str(script), 'verify', '--root', str(self.root),
                                   '--manifest', str(path), '--run-id', RUN, '--gate', 'graph-first', '--output', str(out)],
                                  capture_output=True, timeout=20, check=False)
            self.assertNotEqual(proc.returncode, 0)
            reply = json.loads(proc.stdout)
            self.assertIs(reply['passed'], False)
            self.assertIn(reply['error'], v.ERROR_CODES)
            self.assertEqual(proc.stderr, b'')

    def test_current_producers_missing_and_malformed_real_receipts(self):
        for gate in CURRENT_PRODUCERS:
            with self.subTest(gate=gate):
                self.assert_current_positive(gate, self.fixture(gate))
                for raw in (None, b'', b'\xff', b'true', b'{"passed":true}',
                            b'{"passed":true,"passed":true}', b'{"passed":NaN}'):
                    with self.subTest(raw=raw):
                        out = self.fixture(gate)
                        path = out / PRIMARY.get(gate, 'results.json')
                        if raw is None:
                            path.unlink()
                        else:
                            path.write_bytes(raw)
                        with self.assertRaises(v.ReceiptError) as error:
                            v.validate_gate(gate, out, self.manifest, self.root)
                        self.assertNotIn(error.exception.code, ('producer_handoff_pending', 'identity'))
                for field in self.read_primary(self.fixture(gate), gate):
                    with self.subTest(missing_field=field):
                        out = self.fixture(gate); value = self.read_primary(out, gate)
                        del value[field]
                        self.save(out, PRIMARY.get(gate, 'results.json'), value)
                        self.reject(gate, out)

    def test_cors_synthetic_positive_retry_deadlines_follow_parser_not_fixed_seconds(self):
        # parseRetryAfter in state.js admits canonical integer seconds 1..3600.
        # Native Go currently observed 1/60; those observations are not constants
        # in the consumer. Both supported endpoints bind retryAt to the header.
        for seconds in (1, 2, 59, 60, 3600):
            with self.subTest(seconds=seconds):
                out = self.fixture('cors-retry'); value = self.read_primary(out, 'cors-retry')
                for row in value['results']:
                    row['retryAfter'] = str(seconds)
                    row['parsed']['error']['retryAt'] = 1000 + seconds * 1000
                self.save(out, 'results.json', value)
                self.assert_current_positive('cors-retry', out)

    def test_cors_wrong_outcome_cleanup_browser_and_closed_parsed_shape(self):
        mutations = [
            (('schema',), 'checknetwork.cors-browser.v2'), (('passed',), False), (('passed',), 1),
            (('deniedOriginBlocked',), False), (('deniedOriginBlocked',), 1), (('errors',), ['execution_failed']),
            (('browser',), '160.0.8195.19'), (('browser',), '159.0.8154.6'), (('browser',), '155.0.0.0'),
            (('cleanup', 'browserClosed'), False), (('cleanup', 'browserClosed'), 1),
            (('cleanup', 'goClosed'), True), (('cleanup', 'serverClosed'), True), (('run_id',), RUN),
            (('results', 0, 'name'), 'unknown'), (('results', 0, 'status'), 200),
            (('results', 0, 'exposed'), 'Retry-After'), (('results', 0, 'parsed', 'ok'), True),
            (('results', 0, 'parsed', 'ok'), 0), (('results', 0, 'parsed', 'report'), None),
        ]
        for index in (0, 1):
            prefix = ('results', index, 'parsed', 'error')
            mutations += [(prefix + (key,), bad) for key, bad in (
                ('kind', 'network'), ('code', 'server_busy'), ('status', 200), ('message', 'wrong message'),
                ('retryable', False), ('retryable', 1), ('retryAt', 1000), ('retryAt', True), ('extra', None))]
            mutations += [(('results', index, 'retryAfter'), bad) for bad in (
                None, 1, True, '0', '01', '-1', '1.0', ' 1', '1\n', '3601', '99999')]
        self.reject_receipt_mutations('cors-retry', mutations)

    def test_current_producer_case_inventories_are_complete_and_unique(self):
        for gate, fields in (('cors-retry', ('results',)), ('embedded-ui', ('cases', 'localization'))):
            with self.subTest(gate=gate):
                self.assert_current_positive(gate, self.fixture(gate))
                for field in fields:
                    for mutation in ('omitted', 'duplicate', 'extra', 'unknown-member', 'missing-member'):
                        with self.subTest(field=field, mutation=mutation):
                            out = self.fixture(gate); value = self.read_primary(out, gate); rows = value[field]
                            if mutation == 'omitted': rows.pop()
                            elif mutation == 'duplicate': rows[-1] = copy.deepcopy(rows[0])
                            elif mutation == 'extra': rows.append(copy.deepcopy(rows[0]))
                            elif mutation == 'unknown-member': rows[0]['unrecognized'] = True
                            else: del rows[0][next(iter(rows[0]))]
                            self.save(out, PRIMARY.get(gate, 'results.json'), value)
                            self.reject(gate, out)

    def test_embedded_synthetic_positive_full_inventory_and_observed_zero(self):
        out = self.fixture('embedded-ui')
        result = self.assert_current_positive('embedded-ui', out)
        value = self.read_primary(out, 'embedded-ui')
        self.assertEqual(len(value['cases']), 13)
        self.assertEqual(len(value['localization']), 4)
        self.assertEqual(len(EMBEDDED_PNGS), 8)
        self.assertEqual(len(EMBEDDED_REPORTS), 4)
        self.assertEqual(len(EMBEDDED_LOGS), 2)
        self.assertEqual(value['binary'], str(self.root / 'bin/checknetwork-api'))
        self.assertEqual(value['binarySHA256'], digest(SYNTHETIC_BINARY))
        self.assertEqual(len(result['artifact_sha256']), 15)
        for row in value['localization']:
            report = json.loads((out / f'http-503-{row["width"]}-{row["lang"]}.json').read_bytes())
            self.assertEqual(row['stage_timing'], report['results'][0]['details']['stage_timing'])
        self.assertEqual(value['localization'][0]['stage_timing'], {'connect_ms': 0, 'ttfb_ms': 0})
        self.assertEqual(value['localization'][2]['stage_timing'], {'ttfb_ms': 0})

    def test_embedded_served_index_is_bound_to_exact_withui_rewrite(self):
        out = self.fixture('embedded-ui')
        self.assert_current_positive('embedded-ui', out)
        value = self.read_primary(out, 'embedded-ui')
        self.assertNotEqual(value['source']['index.html'], self.manifest['files']['frontend/index.html'])
        value['source']['index.html'] = self.manifest['files']['frontend/index.html']
        self.save(out, 'receipt.json', value)
        self.reject('embedded-ui', out)

    def test_embedded_invalid_cleanup_children_browser_and_outcomes(self):
        mutations = [
            (('schema',), 'checknetwork.embedded-browser.v2'), (('passed',), False), (('passed',), 1),
            (('browser',), '160.0.8195.19'), (('browser',), '159.0.8154.6'), (('browser',), '155.0.0.0'),
            (('errors',), ['api_cleanup_failed']), (('run_id',), RUN),
            (('output',), str(self.outbase / 'embedded-ui')), (('origin',), 'https://example.test'),
            (('origin',), 'http://127.0.0.1:0'), (('origin',), 'http://127.0.0.1:65536'),
            (('cases', 0, 'status'), 'unreachable'), (('cases', 0, 'source'), 'producer fixture replay'),
            (('cases', 1, 'view'), 'topology-4d'), (('cases', 1, 'source'), 'real Go API'),
            (('cases', 12, 'denied'), 200), (('cases', 12, 'allowed'), 401),
            (('localization', 0, 'lang'), 'fr'), (('localization', 0, 'source'), 'producer fixture replay'),
            (('localization', 0, 'scrollWidth'), 1441), (('localization', 0, 'elements'), 1201),
            (('localization', 0, 'elements'), True), (('children',), []),
            (('children',), [dict(code=0, signal=None, cleanupTimedOut=False)]),
            (('children',), [dict(code=0, signal=None, cleanupTimedOut=False) for _ in range(3)]),
        ]
        for field in ('browserClosed', 'fixtureClosed', 'childrenClosed'):
            mutations += [(('cleanup', field), bad) for bad in (False, 1, None)]
        for index in (0, 1):
            mutations += [(('children', index, key), bad) for key, bad in (
                ('code', 1), ('code', None), ('code', False), ('signal', 'SIGTERM'), ('signal', 'SIGKILL'),
                ('cleanupTimedOut', True), ('cleanupTimedOut', 0), ('extra', True))]
        self.reject_receipt_mutations('embedded-ui', mutations)

    def test_current_producer_sources_bind_every_served_asset(self):
        for gate, names in (('cors-retry', ('state.js',)), ('embedded-ui', ASSETS)):
            with self.subTest(gate=gate):
                self.assert_current_positive(gate, self.fixture(gate))
                for name in names:
                    for mutation in ('missing', 'wrong-hash', 'malformed-hash'):
                        with self.subTest(asset=name, mutation=mutation):
                            out = self.fixture(gate); value = self.read_primary(out, gate)
                            if mutation == 'missing': del value['source'][name]
                            else: value['source'][name] = 'f' * 64 if mutation == 'wrong-hash' else True
                            self.save(out, PRIMARY.get(gate, 'results.json'), value)
                            self.reject(gate, out)
                out = self.fixture(gate); value = self.read_primary(out, gate)
                value['source']['node_modules/borrowed.js'] = 'a' * 64
                self.save(out, PRIMARY.get(gate, 'results.json'), value)
                self.reject(gate, out)

    def test_embedded_binary_is_exact_owned_path_and_matching_bounded_bytes(self):
        self.assert_current_positive('embedded-ui', self.fixture('embedded-ui'))
        binary = self.root / 'bin/checknetwork-api'
        alias = self.root / 'bin/another-api'
        alias.write_bytes(SYNTHETIC_BINARY)
        for field, bad in (('binary', str(alias)), ('binary', 'bin/checknetwork-api'),
                           ('binary', str(self.root / 'bin/../bin/checknetwork-api')),
                           ('binarySHA256', 'a' * 64), ('binarySHA256', True)):
            with self.subTest(field=field, bad=bad):
                out = self.fixture('embedded-ui'); value = self.read_primary(out, 'embedded-ui')
                value[field] = bad
                self.save(out, 'receipt.json', value)
                self.reject('embedded-ui', out)
        for mutation in ('missing', 'changed', 'empty', 'oversized', 'symlink', 'hardlink', 'fifo', 'directory'):
            with self.subTest(mutation=mutation):
                out = self.fixture('embedded-ui')
                binary.unlink()
                try:
                    if mutation == 'changed': binary.write_bytes(SYNTHETIC_BINARY + b'changed')
                    elif mutation == 'empty': binary.write_bytes(b'')
                    elif mutation == 'oversized':
                        with binary.open('wb') as stream: stream.truncate(v.MAX_FILE_BYTES + 1)
                    elif mutation == 'symlink': binary.symlink_to(alias)
                    elif mutation == 'hardlink': os.link(alias, binary)
                    elif mutation == 'fifo': os.mkfifo(binary)
                    elif mutation == 'directory': binary.mkdir()
                    if mutation in ('empty', 'oversized'):
                        # A matching hash must not bypass regular-file bounds.
                        value = self.read_primary(out, 'embedded-ui')
                        value['binarySHA256'] = digest(binary.read_bytes())
                        self.save(out, 'receipt.json', value)
                    self.reject('embedded-ui', out)
                finally:
                    if binary.is_dir() and not binary.is_symlink(): binary.rmdir()
                    elif binary.exists() or binary.is_symlink(): binary.unlink()
                    binary.write_bytes(SYNTHETIC_BINARY)

    def test_current_producer_required_artifacts_missing_empty_and_bounded(self):
        for gate, names in (('cors-retry', ('results.json', 'success.png')),
                            ('embedded-ui', ('receipt.json', *EMBEDDED_PNGS, *EMBEDDED_REPORTS, *EMBEDDED_LOGS))):
            with self.subTest(gate=gate):
                self.assert_current_positive(gate, self.fixture(gate))
                for name in names:
                    for mutation in ('missing', 'empty', 'oversized', 'symlink'):
                        with self.subTest(artifact=name, mutation=mutation):
                            out = self.fixture(gate); path = out / name
                            path.unlink()
                            if mutation == 'empty': path.write_bytes(b'')
                            elif mutation == 'oversized':
                                limit = v.MAX_JSON_BYTES if name.endswith('.json') else v.MAX_FILE_BYTES
                                with path.open('wb') as stream: stream.truncate(limit + 1)
                            elif mutation == 'symlink': path.symlink_to(self.root / 'frontend/app.js')
                            self.reject(gate, out)

    def test_embedded_report_outcomes_coverage_and_timing_bound_to_localization(self):
        self.assert_current_positive('embedded-ui', self.fixture('embedded-ui'))
        mutations = [
            (('status',), 'healthy'), (('summary', 'failed'), 0), (('results',), []),
            (('results', 0, 'kind'), 'tcp'), (('results', 0, 'status'), 'healthy'),
            (('results', 0, 'error_code'), 'timeout'), (('results', 0, 'details', 'status_code'), 200),
            (('results', 0, 'details', 'expected_status'), 503),
            (('analysis', 'findings'), []), (('analysis', 'findings', 0, 'code'), 'endpoint_connect_failed'),
            (('analysis', 'coverage', 'available'), []),
            (('analysis', 'coverage', 'limitations'), [dict(code='unsupported_details', result_index=0,
                                                         kind='http', signal='stage_timing', reason='SYNTHETIC invalid timing')]),
            (('results', 0, 'details', 'stage_timing', 'ttfb_ms'), 99),
        ]
        for name in EMBEDDED_REPORTS:
            for keys, bad in mutations:
                with self.subTest(artifact=name, keys=keys, bad=bad):
                    out = self.fixture('embedded-ui')
                    report = json.loads((out / name).read_bytes()); target = report
                    for key in keys[:-1]: target = target[key]
                    target[keys[-1]] = copy.deepcopy(bad)
                    self.save(out, name, report)
                    self.reject('embedded-ui', out)
            for bad in ({}, {'connect_ms': 0}, {'ttfb_ms': -1}, {'ttfb_ms': True}, {'ttfb_ms': 0.5},
                        {'ttfb_ms': 0, 'dns_ms': 0}, {'ttfb_ms': 0, 'tls_ms': 0}):
                # Matching copies must not launder an impossible phase block.
                with self.subTest(artifact=name, invalid_matching_timing=bad):
                    out = self.fixture('embedded-ui'); value = self.read_primary(out, 'embedded-ui')
                    report = json.loads((out / name).read_bytes())
                    index = EMBEDDED_REPORTS.index(name)
                    value['localization'][index]['stage_timing'] = copy.deepcopy(bad)
                    report['results'][0]['details']['stage_timing'] = copy.deepcopy(bad)
                    self.save(out, 'receipt.json', value); self.save(out, name, report)
                    self.reject('embedded-ui', out)

    def test_malformed_report_coverage_is_a_finite_cli_rejection(self):
        manifest = Path(self.temp.name) / 'manifest.json'
        manifest.write_bytes(v.canonical_bytes(self.manifest))
        for bad in (None, 1, 'not-an-object', {}, {'signal': True}):
            with self.subTest(limitation=bad):
                out = self.fixture('embedded-ui')
                self.assert_current_positive('embedded-ui', out)
                name = EMBEDDED_REPORTS[0]
                report = json.loads((out / name).read_bytes())
                report['analysis']['coverage']['limitations'] = [bad]
                self.save(out, name, report)
                result = subprocess.run([sys.executable, '-I', '-S', str(ROOT / 'scripts/verify-browser-receipts.py'),
                                         'verify', '--root', str(self.root), '--manifest', str(manifest),
                                         '--run-id', RUN, '--gate', 'embedded-ui', '--output', str(out)],
                                        capture_output=True, timeout=10, check=False)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stderr, b'', 'malformed JSON members must yield a bounded rejection, not a traceback')
                self.assertEqual(json.loads(result.stdout), {'passed': False, 'gate': 'embedded-ui', 'error': 'shape'})

    def test_malformed_source_fixture_member_is_a_typed_rejection(self):
        out = self.fixture('geo-focus')
        fixture_path = self.root / 'testdata/geo-details-rich-compact-report.json'
        fixture = json.loads(fixture_path.read_bytes())
        fixture['compact_topology']['nodes'] = [None]
        fixture_path.write_text(json.dumps(fixture))
        self.manifest = v.source_manifest(self.root, RUN)
        for name in ('result.json', 'ownership.json', 'acceptance.json', 'progress.json'):
            value = json.loads((out / name).read_bytes())
            value['fixtureSHA256'] = self.manifest['files']['testdata/geo-details-rich-compact-report.json']
            self.save(out, name, value)
        with self.assertRaises(v.ReceiptError) as error:
            v.validate_gate('geo-focus', out, self.manifest, self.root)
        self.assertEqual(error.exception.code, 'shape')

    def test_declared_source_inventory_exists_in_the_actual_checkout(self):
        # Synthetic source stand-ins must not conceal an invented source path.
        actual = v.source_manifest(ROOT, RUN)
        self.assertEqual(set(actual['files']), set(v.SOURCE_PATHS))
        for name, expected in actual['files'].items():
            self.assertEqual(expected, digest((ROOT / name).read_bytes()), name)

    def test_source_inventory_includes_actual_android_custody_runtime(self):
        self.assertIn(CUSTODY_RUNTIME, v.SOURCE_PATHS)
        self.assertIn(CUSTODY_RUNTIME, self.manifest['files'])
        path = self.root / CUSTODY_RUNTIME
        self.assertEqual(self.manifest['files'][CUSTODY_RUNTIME], digest(path.read_bytes()))
        path.write_bytes(path.read_bytes() + b'SYNTHETIC custody runtime changed\n')
        changed = v.source_manifest(self.root, RUN)
        self.assertNotEqual(changed['files'][CUSTODY_RUNTIME], self.manifest['files'][CUSTODY_RUNTIME])
        path.unlink()
        with self.assertRaises(v.ReceiptError): v.source_manifest(self.root, RUN)

    def test_namespace_requires_exact_run_gate_evidence_without_identity_relaxation(self):
        for mutation in ('wrong-leaf', 'wrong-gate', 'stale-run', 'interposed-directory', 'flattened'):
            with self.subTest(mutation=mutation):
                out = self.fixture('graph-first')
                if mutation == 'flattened':
                    # This old layout currently passes, so this is an independent
                    # RED unsafe-acceptance check, not only a positive false refusal.
                    for child in out.iterdir(): child.rename(out.parent / child.name)
                    out.rmdir(); target = out.parent
                else:
                    target = {
                        'wrong-leaf': out.with_name('captures'),
                        'wrong-gate': self.outbase / 'wrong-gate' / 'evidence',
                        'stale-run': Path(self.temp.name) / ('e' * 32) / 'graph-first' / 'evidence',
                        'interposed-directory': self.outbase / 'foreign' / 'graph-first' / 'evidence',
                    }[mutation]
                    target.parent.mkdir(parents=True, exist_ok=True)
                    out.rename(target)
                try:
                    with self.assertRaises(v.ReceiptError) as error:
                        v.validate_gate('graph-first', target, self.manifest, self.root)
                    self.assertEqual(error.exception.code, 'identity')
                finally:
                    # In particular, do not leave wrong-leaf/captures behind to
                    # make the flattened control fail for an unrelated directory.
                    shutil.rmtree(target)

    def test_cli_snapshot_exclusive_verify_binding_and_failures(self):
        script = ROOT / 'scripts/verify-browser-receipts.py'
        manifest_file = Path(self.temp.name) / 'snapshot.json'
        def cli(*args):
            proc = subprocess.run([sys.executable, '-B', str(script), *args], capture_output=True, timeout=20, check=False)
            self.assertEqual(proc.stderr, b'')
            self.assertLess(len(proc.stdout), 65536)
            return proc.returncode, json.loads(proc.stdout)
        args = ['snapshot', '--root', str(self.root), '--run-id', RUN, '--output', str(manifest_file)]
        code, result = cli(*args); self.assertEqual(code, 0); self.assertIs(result['passed'], True)
        original = manifest_file.read_bytes()
        code, result = cli(*args); self.assertNotEqual(code, 0); self.assertEqual(result['error'], 'output_exists')
        self.assertEqual(manifest_file.read_bytes(), original)
        for gate in ('graph-first', *CURRENT_PRODUCERS):
            with self.subTest(gate=gate):
                out = self.fixture(gate)
                self.assertEqual(out.relative_to(Path(self.temp.name)).parts, (RUN, gate, 'evidence'))
                args = ['verify', '--root', str(self.root), '--manifest', str(manifest_file), '--run-id', RUN, '--gate', gate, '--output', str(out)]
                code, result = cli(*args); self.assertEqual(code, 0)
                self.assertEqual(result['gate'], gate)
                self.assertEqual(result['run_id'], RUN)
                self.assertEqual(result['manifest_sha256'], digest(v.canonical_bytes(self.manifest)))
                args[args.index('--run-id') + 1] = 'f' * 32
                code, result = cli(*args); self.assertNotEqual(code, 0); self.assertEqual(result['error'], 'identity')
        code, result = cli('verify'); self.assertNotEqual(code, 0); self.assertEqual(result['error'], 'arguments')


if __name__ == '__main__':
    unittest.main()
