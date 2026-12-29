#!/usr/bin/env python3
"""Finite browser completion receipts (stdlib; no browser/process execution).

source_manifest(root, run_id) and validate_gate(gate, output, manifest, root)
only read their inputs; they never install, start/stop a process, or write evidence.

IMPORTANT: a valid receipt is NOT process success. Several legacy producers write
receipts in finally, before their last assertion/close. The caller MUST create a
fresh <run_id>/<gate>/evidence directory namespace, observe owner exit 0, and independently
prove retirement before accepting this verifier's result. A copied old receipt
with identical sources cannot authenticate execution. Directory/run identity and
source parity are necessary, not sufficient, custody checks. No fake cleanup or
run-id members are imposed on legacy JSON shapes.

CORS records browser closure; its Go-server closure belongs to the enclosing
whole-Go command and retirement acknowledgment. Embedded records both API-child
outcomes, served asset hashes and the binary hash. Neither replaces outer custody.
"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import struct
import sys
import zlib

SCHEMA = 'checknetwork.browser-source-manifest'
VERSION = 1
MAX_JSON_BYTES = 2 * 1024 * 1024
MAX_FILE_BYTES = 16 * 1024 * 1024
MAX_SOURCE_BYTES = 8 * 1024 * 1024
BROWSER = '161.0.8219.4'
ASSETS = ('index.html', 'styles.css', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js',
          'topology-model.js', 'topology-presentation.js', 'topology-renderer.js', 'topology-visualizer.js', 'geo-map.js')
GATES = ('graph-first', 'route-visual', 'label-integrity', 'topology-empty', 'ip-context',
         'label-storage', 'expected-status', 'report-budget', 'geo-focus', 'cors-retry', 'embedded-ui')
FIXTURES = (
    'android/app/src/test/resources/core/compact-traceroute-report.json',
    'testdata/traceroute-command-failure-compact-report.json',
    'testdata/compact-route-visual-report.json', 'testdata/topology-unavailable-http-report.json',
    'testdata/ip-context-corpus.json', 'testdata/geo-details-rich-compact-report.json',
    'testdata/maximum-analysis-report.json',
)
# Explicit source closure; no filesystem glob, dependency tree, or borrowed binary.
# ci-browser.sh and run-browser-command.py are parent/other-child-owned helpers.
SOURCE_PATHS = tuple(sorted(
    tuple('frontend/' + n for n in ASSETS)
    + tuple('frontend/' + n + '.browser.cjs' for n in GATES)
    + FIXTURES + (
        'frontend/rich-topology.browser.cjs', 'frontend/browser-gates.cjs',
        'frontend/package.json', 'frontend/package-lock.json', 'frontend/embed.go', 'frontend/embedded-assets.cjs',
        'frontend/dom.test.js', 'frontend/label-integrity.test.js',
        'backend/api/cors_retry_test.go', 'backend/api/server.go',
        'backend/diagnostic/analysis_test.go', 'go.mod', 'Makefile',
        '.github/workflows/ci.yml', '.github/workflows/release.yml',
        'scripts/ci-browser.sh', 'scripts/run-browser-command.py', 'scripts/run-android-gradle.py',
        'scripts/verify-browser-receipts.py', 'scripts/test_ci_browser_receipts.py',
    )
))
STORAGE_CASES = ('bootstrap-normalization-preserves-original', 'manual-failure-retains-input-and-retries',
                 'table-retained-value-explicit-retry', 'table-draft-survives-navigation-and-unrelated-save',
                 'imported-unicode-native-backspace-persists', 'unicode-draft-survives-native-quota-and-retry',
                 'concurrent-tabs-preserve-independent-labels', 'retained-file-explicit-retry')
STORAGE_SOURCES = ('app.js', 'index.html', 'label-integrity.test.js', 'dom.test.js', 'label-storage.browser.cjs')
EXPECTED_SOURCES = ('app.js', 'index.html', 'dom.test.js', 'expected-status.browser.cjs')
BUDGET_SOURCES = ASSETS + ('dom.test.js', 'report-budget.browser.cjs', '../testdata/maximum-analysis-report.json', '../backend/diagnostic/analysis_test.go')
ERROR_CODES = frozenset(('arguments', 'identity', 'shape', 'value', 'inventory', 'json', 'bounds',
                         'missing_file', 'unsafe_file', 'io', 'source_changed', 'hash_mismatch',
                         'png', 'output_exists'))


class ReceiptError(ValueError):
    def __init__(self, code):
        if code not in ERROR_CODES:
            raise ValueError('unregistered receipt error')
        self.code = code
        super().__init__(code)


def need(condition, code='value'):
    if not condition:
        raise ReceiptError(code)


def canonical_bytes(value):
    return (json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True, allow_nan=False) + '\n').encode('ascii')


def sha(data):
    return hashlib.sha256(data).hexdigest()


def same(actual, expected, code='value'):
    # JSON type-sensitive equality: True is not 1, nor False 0.
    need(canonical_bytes(actual) == canonical_bytes(expected), code)


def shape(value, keys):
    need(type(value) is dict and set(value) == set(keys.split() if isinstance(keys, str) else keys), 'shape')
    return value


def integer(value, low=0, high=1200):
    need(type(value) is int and low <= value <= high)
    return value


def number(value, low=0, high=1000000):
    need(type(value) in (int, float) and math.isfinite(value) and low <= value <= high)
    return value


def text(value, maximum=65536, nonempty=False):
    need(type(value) is str and (not nonempty or bool(value)) and len(value) <= maximum, 'shape')
    need(not any(0xD800 <= ord(c) <= 0xDFFF for c in value), 'json')
    return value


def digest(value):
    need(type(value) is str and re.fullmatch('[0-9a-f]{64}', value) is not None, 'shape')


def list_of(value, low=0, high=180):
    need(type(value) is list and low <= len(value) <= high, 'inventory')
    return value


def strict_json(raw):
    """Bound bytes, UTF-8, duplicate keys, finite numbers, depth and token count."""
    need(type(raw) is bytes and 0 < len(raw) <= MAX_JSON_BYTES, 'bounds')
    def pairs(items):
        result = {}
        for key, value in items:
            need(key not in result, 'json')
            result[key] = value
        return result
    def invalid_constant(_):
        raise ReceiptError('json')
    try:
        value = json.loads(raw.decode('utf-8', errors='strict'), object_pairs_hook=pairs, parse_constant=invalid_constant)
        remaining = 100000
        def bounded(item, depth=0):
            nonlocal remaining
            remaining -= 1
            need(remaining >= 0 and depth <= 40, 'bounds')
            if type(item) is dict:
                for key, child in item.items():
                    text(key, 1024); bounded(child, depth + 1)
            elif type(item) is list:
                need(len(item) <= 10000, 'bounds')
                for child in item: bounded(child, depth + 1)
            elif type(item) is str: text(item)
            elif type(item) is float: need(math.isfinite(item), 'json')
            elif type(item) is int: need(abs(item) <= 9007199254740991, 'bounds')
            else: need(item is None or type(item) is bool, 'json')
        bounded(value)
        return value
    except (UnicodeError, json.JSONDecodeError, RecursionError, OverflowError) as error:
        raise ReceiptError('json') from error
    except ValueError as error:
        if isinstance(error, ReceiptError): raise
        raise ReceiptError('json') from error


def directory(path):
    """Do not silently resolve symlinks or '..' at an ownership boundary."""
    need(isinstance(path, (str, os.PathLike)), 'unsafe_file')
    path = Path(path)
    need(path.is_absolute() and '..' not in path.parts, 'unsafe_file')
    try:
        for part in (path, *path.parents):
            need(stat.S_ISDIR(part.lstat().st_mode), 'unsafe_file')
    except FileNotFoundError as error:
        raise ReceiptError('missing_file') from error
    except OSError as error:
        raise ReceiptError('io') from error
    return path


def read_regular(base, relative, limit=MAX_FILE_BYTES):
    """Read an exact regular-file path, with no symlink components or FIFO wait."""
    rel = Path(relative)
    need(not rel.is_absolute() and str(rel) == relative and '..' not in rel.parts and '.' not in rel.parts, 'unsafe_file')
    base = directory(base)
    fd = None
    try:
        fd = os.open(base, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        for part in rel.parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=fd)
            os.close(fd); fd = child
        file_fd = os.open(rel.name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        with os.fdopen(file_fd, 'rb') as stream:
            before = os.fstat(stream.fileno())
            need(stat.S_ISREG(before.st_mode) and before.st_nlink == 1, 'unsafe_file')
            need(0 < before.st_size <= limit, 'bounds')
            data = stream.read(limit + 1)
            after = os.fstat(stream.fileno())
            need((before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns, before.st_ctime_ns) ==
                 (after.st_dev, after.st_ino, after.st_size, after.st_mtime_ns, after.st_ctime_ns), 'source_changed')
            need(len(data) == before.st_size and len(data) <= limit, 'bounds')
            return data
    except FileNotFoundError as error:
        raise ReceiptError('missing_file') from error
    except (IsADirectoryError, NotADirectoryError) as error:
        raise ReceiptError('unsafe_file') from error
    except OSError as error:
        raise ReceiptError('unsafe_file' if error.errno == 40 else 'io') from error
    finally:
        if fd is not None: os.close(fd)


def run_identity(run_id):
    need(type(run_id) is str and re.fullmatch('[0-9a-f]{32}', run_id) is not None, 'identity')


def source_manifest(root, run_id):
    """Return the closed source snapshot; caller writes it exclusively, once."""
    run_identity(run_id)
    root = directory(root)
    files = {name: sha(read_regular(root, name, MAX_SOURCE_BYTES)) for name in SOURCE_PATHS}
    # A snapshot may not blend two source revisions even before the gate starts.
    for name, expected in files.items():
        need(sha(read_regular(root, name, MAX_SOURCE_BYTES)) == expected, 'source_changed')
    return dict(schema=SCHEMA, version=VERSION, run_id=run_id, files=files)


def check_manifest(manifest, root):
    shape(manifest, 'schema version run_id files')
    same(manifest['schema'], SCHEMA, 'identity'); same(manifest['version'], VERSION, 'identity')
    run_identity(manifest['run_id']); shape(manifest['files'], SOURCE_PATHS)
    for value in manifest['files'].values(): digest(value)
    same(source_manifest(root, manifest['run_id']), manifest, 'source_changed')


def bound_hashes(value, names, manifest):
    shape(value, names)
    for name in names:
        key = name[3:] if name.startswith('../') else 'frontend/' + name
        digest(value[name]); same(value[name], manifest['files'][key], 'hash_mismatch')


def rows(value, keys, identity_keys, expected):
    list_of(value, len(expected), len(expected))
    seen = []
    for row in value:
        shape(row, keys)
        identity = [row[k] for k in identity_keys]
        need(any(canonical_bytes(identity) == canonical_bytes(list(e)) for e in expected), 'inventory')
        token = canonical_bytes(identity)
        need(token not in seen, 'inventory'); seen.append(token)
    return value


def png_header(data):
    """Bounded normal Chromium PNG framing/CRC checks; not a pixel oracle."""
    need(data.startswith(b'\x89PNG\r\n\x1a\n'), 'png')
    offset, chunks, saw_data, ended = 8, 0, False, False
    while offset < len(data):
        need(offset + 12 <= len(data) and chunks < 1024 and not ended, 'png')
        length = struct.unpack_from('>I', data, offset)[0]
        kind = data[offset + 4:offset + 8]
        end = offset + 12 + length
        need(length <= MAX_FILE_BYTES and end <= len(data), 'png')
        payload = data[offset + 8:offset + 8 + length]
        crc = struct.unpack_from('>I', data, offset + 8 + length)[0]
        need(zlib.crc32(kind + payload) == crc, 'png')
        if chunks == 0:
            need(kind == b'IHDR' and length == 13, 'png')
            width, height, depth, color, compression, filtering, interlace = struct.unpack('>IIBBBBB', payload)
            need(1 <= width <= 16384 and 1 <= height <= 32768 and width * height <= 134217728, 'png')
            need(depth == 8 and color in (2, 6) and compression == filtering == interlace == 0, 'png')
        else:
            need(kind in (b'IDAT', b'IEND', b'sRGB', b'gAMA', b'cHRM', b'pHYs', b'tEXt', b'iCCP'), 'png')
            if kind == b'IDAT': need(length > 0, 'png'); saw_data = True
            if kind == b'IEND': need(length == 0 and saw_data, 'png'); ended = True
        chunks += 1; offset = end
    need(ended and offset == len(data), 'png')


class Evidence:
    """Only the finite names explicitly requested by a gate enter its hash list."""
    def __init__(self, output):
        self.output = directory(output)
        self.artifacts = {}

    def read(self, name, limit=MAX_FILE_BYTES):
        raw = read_regular(self.output, name, limit)
        self.artifacts[name] = sha(raw)
        return raw

    def json(self, name):
        return strict_json(self.read(name, MAX_JSON_BYTES))

    def pngs(self, expected):
        need(len(expected) == len(set(expected)) and len(expected) <= 64, 'inventory')
        actual = set()
        folders = ('', 'interaction') if any(n.startswith('interaction/') for n in expected) else ('',)
        for folder in folders:
            target = directory(self.output / folder)
            with os.scandir(target) as entries:
                for count, entry in enumerate(entries, start=1):
                    need(count <= 128, 'bounds')
                    need(not entry.is_symlink(), 'unsafe_file')
                    need(entry.is_file(follow_symlinks=False) or (folder == '' and entry.name == 'interaction' and len(folders) == 2 and entry.is_dir(follow_symlinks=False)), 'unsafe_file')
                    need(entry.name not in ('failure.json', 'failure.png'), 'value')
                    if entry.name.endswith('.png'): actual.add((folder + '/' if folder else '') + entry.name)
        same(sorted(actual), sorted(expected), 'inventory')
        for name in sorted(expected): png_header(self.read(name))


def topology_payload(addresses, attempts):
    return dict(targets=[dict(kind='traceroute', address=a, attempts=attempts) for a in addresses], timeout_ms=5000, topology_mode='compact')


def graph_first(e, _manifest, _root):
    value = e.json('results.json'); shape(value, 'results failures'); same(value['failures'], [])
    expected = [(n, w, m) for n in ('fixture', 'linked-fixture') for w in (1440, 375) for m in ('2d', '3d')]
    keys = 'name width requests errors paintedLinks paintedNodes recordedNodes drawState semanticNodes mode colored canvas visible closed visibleCards count overflow first blankCanaryRejected'
    for row in rows(value['results'], keys, ('name', 'width', 'mode'), expected):
        same(row['requests'], 1); same(row['errors'], []); same(row['drawState'], 'rendered')
        for key in ('visible', 'closed', 'first', 'blankCanaryRejected'): same(row[key], True)
        same(row['overflow'], False); same(row['visibleCards'], 0)
        integer(row['count'], 1); integer(row['colored'], 101, 134217728)
        integer(row['paintedNodes'], 1, 1200); integer(row['recordedNodes'], row['paintedNodes'], 1200)
        integer(row['semanticNodes'], 1, 1200)
        integer(row['paintedLinks'], 0 if row['name'] == 'fixture' else 1, 10000)
        box = row['canvas']; shape(box, 'x y width height top right bottom left')
        for key in box: number(box[key], -32768, 32768)
        need(box['width'] > 200 and box['height'] >= 220)
        need(box['x'] == box['left'] and box['y'] == box['top'])
        need(abs(box['right'] - box['left'] - box['width']) < 0.01 and abs(box['bottom'] - box['top'] - box['height']) < 0.01)
    e.pngs([f'{n}-{w}-{m}.png' for n, w, m in expected])
    return len(expected)


def route_visual(e, manifest, _root):
    value = e.json('results.json'); shape(value, 'assets results'); bound_hashes(value['assets'], ASSETS, manifest)
    expected = [('producer-route-RTT', w, m) for w in (375, 1440) for m in ('2d', '3d')]
    for row in rows(value['results'], 'name width mode count requests nodes curves routeColors nodeColors bodySHA256 errors', ('name', 'width', 'mode'), expected):
        same(row['requests'], 1); same(row['errors'], []); integer(row['count'], 1)
        integer(row['nodes'], 2, 1200); integer(row['curves'], 1, 10000)
        same(row['bodySHA256'], manifest['files']['testdata/compact-route-visual-report.json'], 'hash_mismatch')
        for key, colors in (('routeColors', ['#c9ff46', '#67d5ff', '#ff72a5']), ('nodeColors', ['#94a3b8', '#52e0b1', '#c9ff46', '#ffb84d', '#ff7185'])):
            list_of(row[key], len(colors), len(colors)); need(all(type(c) is str for c in row[key]), 'shape')
            same(sorted(row[key]), sorted(colors))
    raw = e.read('density.jsonl', MAX_JSON_BYTES)
    lines = raw.splitlines(); need(len(lines) == len(expected) and raw.endswith(b'\n'), 'inventory')
    density = [strict_json(line) for line in lines]
    for row in rows(density, 'name width mode ordinaryLabels circleOverlaps glyphOverlaps glyphCircleOverlaps', ('name', 'width', 'mode'), expected):
        integer(row['ordinaryLabels'], 10 if row['width'] == 375 else 11, 1200)
        for key in ('circleOverlaps', 'glyphOverlaps', 'glyphCircleOverlaps'): same(row[key], 0)
    rich = e.json('interaction/results.json')
    for row in rows(rich, 'name width nodes curves count requests errors', ('name', 'width'), [('fixture', 1440), ('fixture', 375)]):
        integer(row['nodes'], 2, 1200); integer(row['curves'], 1, 10000); integer(row['count'], 1)
        same(row['requests'], 2); same(row['errors'], [])  # Includes the actual reload request.
    e.read('interaction.log', MAX_JSON_BYTES)
    pngs = [f'{n}-{w}-{m}{suffix}.png' for n, w, m in expected for suffix in ('', '-canvas')]
    pngs += [f'legend-{w}.png' for w in (375, 1440)]
    pngs += [f'interaction/fixture-{w}-{m}.png' for w in (1440, 375) for m in ('2d', '3d')]
    e.pngs(pngs)
    return len(expected) + len(rich)


def label_integrity(e, manifest, _root):
    value = e.json('results.json'); shape(value, 'assets pagination imports topology pass'); same(value['pass'], True)
    bound_hashes(value['assets'], ('index.html', 'app.js', 'lexicon.js', 'diagnostics.js', 'ip-context-view.js', 'ip-labels.js', 'tls-inventory.js', 'ui-helpers.js', 'common-prefix.js', 'state.js', 'topology-model.js'), manifest)
    expected = [(t, n) for t in (1, 4, 20) for n in (0, 100, 500)]
    for row in rows(value['pagination'], 'targets count pages peak maxChunk errors', ('targets', 'count'), expected):
        integer(row['pages'], max(1, (row['count'] + 99) // 100), max(1, row['count']))
        integer(row['peak'], 1); integer(row['maxChunk'], 1, 100); same(row['errors'], [])
    imports = [('low new at capacity', 0, 1), ('high new at capacity', 0, 1),
               ('CSV existing update at capacity', 1, 0), ('batch crossing capacity', 1, 1), ('update after 500 new keys', 1, 500)]
    for row in rows(value['imports'], 'name persisted message errors', ('name',), [(n,) for n, _, _ in imports]):
        _, accepted, omitted = next(x for x in imports if x[0] == row['name'])
        same(row['persisted'], 500); same(row['errors'], [])
        same(row['message'], f'{accepted}개 매핑을 가져왔습니다. 0개 행은 유효하지 않아 제외했고 {omitted}개 행은 한도를 초과하거나 중복되어 생략했습니다.')
    topology = [('LF', ['example.com']), ('CRLF', ['example.com']), ('blank mixed', ['example.com', 'other.example']),
                ('20 real', [f'target-{i}.example' for i in range(20)]), ('all blank', None), ('21 real', None)]
    for row in rows(value['topology'], 'name posts addresses', ('name',), [(n,) for n, _ in topology]):
        addresses = next(a for n, a in topology if n == row['name'])
        same(row['addresses'], addresses); same(row['posts'], 0 if addresses is None else 1)
    e.pngs(['labels-desktop.png', 'labels-mobile.png'])
    return len(expected) + len(imports) + len(topology)


def topology_empty(e, _manifest, _root):
    value = e.json('results.json')
    for row in rows(value, 'width requests elements overflow errors unavailable deselection reselection', ('width',), [(375,), (1440,)]):
        same(row['requests'], 1); integer(row['elements'], 1); same(row['overflow'], False); same(row['errors'], [])
        for key in ('unavailable', 'deselection', 'reselection'): same(row[key], True)
    e.pngs(['unavailable-375.png', 'unavailable-1440.png'])
    return len(value)


def executable_metadata(value):
    same(value['browser'], BROWSER)
    text(value['executable'], 4096, True); need(Path(value['executable']).is_absolute())
    digest(value['executableSHA256'])
    # Borrowed runtime binary is deliberately NOT opened or hashed here. The
    # separate pinned-toolchain/owner gate authenticates it; this is only syntax.


def ip_context(e, manifest, _root):
    value = e.json('result.json'); shape(value, 'verdict provenance browser executable executableSHA256 source runs')
    same(value['verdict'], 'PASS'); same(value['provenance'], 'controlled fixture replay via owned HTTP; not live Go API')
    executable_metadata(value); bound_hashes(value['source'], ASSETS, manifest)
    expected = [(375, 812), (667, 375), (760, 600), (1440, 900)]
    for row in rows(value['runs'], 'width height geometry noOverlay census posts accessibilityTreeAction', ('width', 'height'), expected):
        geometry = row['geometry']; shape(geometry, 'position overflow panelWidth identityVisible actionVisible touchHeight')
        text(geometry['position'], 32, True); need(geometry['position'] in ('static', 'relative'))
        same(geometry['overflow'], False); same(geometry['identityVisible'], True)
        need(type(geometry['actionVisible']) is bool); number(geometry['panelWidth'], 1, row['width']); number(geometry['touchHeight'], 40, row['height'])
        overlay = row['noOverlay']; shape(overlay, 'position separate outside')
        need(overlay['position'] in ('static', 'relative')); same(overlay['separate'], True); same(overlay['outside'], True)
        census = row['census']; shape(census, 'peak chunks'); integer(census['peak'], 1)
        for chunk in list_of(census['chunks'], 1, 1000): integer(chunk, 0, 100)
        same(row['posts'], [dict(path='/api/v1/reports', body=topology_payload(['8.8.8.8', '9.9.9.9', '208.67.222.222'], 2)),
                            dict(path='/api/v1/ip-context', body={'address': '1.1.1.1'}),
                            dict(path='/api/v1/ip-context', body={'address': '9.9.9.9'})])
        same(row['accessibilityTreeAction'], True)
    same(e.json('progress.json'), dict(source=value['source'], runs=value['runs']))
    same(e.json('cleanup.json'), dict(browserConnected=False, serverListening=False))
    e.pngs([f'{prefix}-{w}.png' for w, _ in expected for prefix in ('topology-controls', 'topology-facts', 'topology-fullscreen', 'geo-controls', 'geo-fullscreen')])
    return len(expected)


def label_storage(e, manifest, _root):
    value = e.json('results.json'); shape(value, 'passed cases errors provenance source_sha256 browser app_sha256')
    same(value['passed'], True); same(value['errors'], []); same(value['browser'], BROWSER)
    same(value['provenance'], 'actual app modules and native Chromium Storage; owned static origin, no API requests')
    bound_hashes(value['source_sha256'], STORAGE_SOURCES, manifest)
    same(value['app_sha256'], manifest['files']['frontend/app.js'], 'hash_mismatch')
    list_of(value['cases'], len(STORAGE_CASES), len(STORAGE_CASES))
    seen = []
    for row in value['cases']:
        need(type(row) is dict, 'shape')
        name = row.get('name'); text(name, 128); need(name in STORAGE_CASES and name not in seen, 'inventory'); seen.append(name)
        shape(row, 'name passed events' if name == 'retained-file-explicit-retry' else 'name passed')
        same(row['passed'], True)
        if name == 'retained-file-explicit-retry': same(row['events'], [{'trusted': True, 'count': 1}])
    same(e.json('unicode.json'), [{'ip': '8.8.8.8', 'label': '🙂' * 256, 'note': '🙂' * 1024}])
    same(e.json('retry.json'), [{'ip': '9.9.9.9', 'label': 'Imported alias', 'note': ''}])
    # Parent adds this success-only capture without changing the JSON schema.
    e.pngs(['success.png'])
    return len(STORAGE_CASES)


def expected_status(e, manifest, _root):
    value = e.json('results.json'); shape(value, 'passed cases errors source_sha256 provenance browser')
    same(value['passed'], True); same(value['errors'], []); same(value['browser'], BROWSER)
    same(value['provenance'], 'native Chromium constraints and actual app submit/fetch path; intercepted legacy fixture responses, not backend/network diagnostic acceptance')
    bound_hashes(value['source_sha256'], EXPECTED_SOURCES, manifest)
    cases = [(f'{m}:{a}:{i}:{n}',) for m in ('requestSubmit', 'button', 'enter') for i in ('99', '600') for n in ('dns', 'tcp') for a in ('http', 'https')]
    addresses = dict(dns='example.test', tcp='192.0.2.20:443', http='http://example.test/health', https='https://example.test/health')
    for row in rows(value['cases'], 'name passed requests native_validation_console', ('name',), cases):
        same(row['passed'], True)
        _, active, _, inactive = row['name'].split(':')
        requests = [dict(targets=[dict(kind=inactive, address=addresses[inactive])], timeout_ms=5000)]
        requests += [dict(targets=[dict(kind=active, address=addresses[active], expected_status=n)], timeout_ms=5000) for n in (200, 204)]
        same(row['requests'], requests)
        # Valid, focusable native controls must not log a console error. Failure
        # records with error/failure_state are intentionally not a success shape.
        same(row['native_validation_console'], [])
    e.pngs(['success.png'])
    return len(cases)


def budget_labels(pages):
    labels = ['startup'] + [f'admitted-{i}' for i in range(5, 21)] + [f'configured-{i}' for i in range(20)] + ['maximum-response']
    for i, page in enumerate(pages):
        labels += [f'evidence-{index}' for index in page]
        if i + 1 < len(pages): labels.append(f'page-{i + 2}')
    labels += [f'previous-{i}' for i in range(1, len(pages))] + ['collapsed']
    for view in ('topology', 'ip-labels'): labels += [view, f'return-{view}', f'retired-{view}']
    return labels + ['input-changed', 'recovered-owner', 'successor-pending', 'successor-ready', 'successor-retires-old-controls', 'cancelled', 'late-cancelled-delivery']


def report_budget(e, manifest, root):
    value = e.json('results.json')
    shape(value, 'passed scope all_finding_reachability finding_pages provenance requests checkpoints errors error_count download_events cleanup ownership source_sha256 browser screenshots exports served_assets failure_state')
    same(value['passed'], True); same(value['errors'], []); same(value['error_count'], 0); same(value['download_events'], 2); same(value['browser'], BROWSER)
    same(value['scope'], 'maximum form/report retention, complete finding-page evidence, public owner/export retirement')
    same(value['provenance'], 'actual application modules and native Chromium; unchanged committed producer bytes intercepted at fetch, not backend or external diagnostic acceptance')
    same(value['cleanup'], dict(browser_closed=True, server_closed=True)); bound_hashes(value['source_sha256'], BUDGET_SOURCES, manifest)
    owner = value['ownership']; shape(owner, 'source_root output server_host server_port borrowed_dependencies')
    same(owner['source_root'], str(root / 'frontend'), 'identity'); same(owner['output'], str(e.output), 'identity')
    same(owner['server_host'], '127.0.0.1'); integer(owner['server_port'], 1, 65535)
    same(owner['borrowed_dependencies'], 'read-only; no install or cleanup authority')
    fixture = strict_json(read_regular(root, 'testdata/maximum-analysis-report.json', MAX_JSON_BYTES))
    targets = [dict(kind=r['kind'], address=r['address'], expected_status=r['details']['expected_status']) for r in fixture['results']]
    need(len(targets) == 20 and len(fixture['analysis']['findings']) == 40)
    for row in rows(value['requests'], 'ordinal method path payload delivery', ('ordinal',), [(i,) for i in range(1, 5)]):
        ordinal = row['ordinal']; same(row['method'], 'POST'); same(row['path'], '/api/v1/reports?geo_details=1')
        same(row['payload'], dict(targets=targets, timeout_ms=5000 if ordinal == 1 else 6000))
        need(row['delivery'] in (('fixture-fulfilled', 'cancelled-before-fulfillment') if ordinal == 4 else ('fixture-fulfilled',)))
    pages = list_of(value['finding_pages'], 1, 40)
    for page in pages:
        for index in list_of(page, 1, 40): integer(index, 0, 39)
    same([index for page in pages for index in page], list(range(40)), 'inventory')
    same(value['all_finding_reachability'], dict(passed=True, findings=40, pages=len(pages)))
    labels = budget_labels(pages)
    keys = 'label state elements peak rows panels findings rawDisabled humanDisabled reportHidden message error blobCount'
    checkpoints = rows(value['checkpoints'], keys, ('label',), [(label,) for label in labels])
    same([row['label'] for row in checkpoints], labels, 'inventory')
    previous_peak, previous_blobs = 0, 0
    for row in checkpoints:
        integer(row['elements'], 1); integer(row['peak'], row['elements']); need(row['peak'] >= previous_peak); previous_peak = row['peak']
        integer(row['rows'], 1, 20); integer(row['panels'], 0, 1); integer(row['findings'], 0, 40)
        integer(row['blobCount'], previous_blobs, 2); previous_blobs = row['blobCount']
        text(row['message'], 500); same(row['error'], '')
        for key in ('rawDisabled', 'humanDisabled', 'reportHidden'): need(type(row[key]) is bool, 'shape')
        need(row['state'] in ('idle', 'ready', 'loading', 'cancelled'))
        label = row['label']
        if label == 'startup': same(row['rows'], 4)
        elif label.startswith('admitted-'): same(row['rows'], int(label.split('-')[1]))
        else: same(row['rows'], 20)
        retained = label in ('maximum-response', 'return-topology', 'return-ip-labels', 'recovered-owner', 'successor-ready') or label.startswith('previous-')
        if retained:
            same(row['state'], 'ready'); same(row['rawDisabled'], False); same(row['humanDisabled'], False); same(row['reportHidden'], False); integer(row['findings'], 1, 40)
        if label.startswith('evidence-'): same(row['panels'], 1)
        if label.startswith(('page-', 'retired-')) or label in ('collapsed', 'successor-retires-old-controls'): same(row['panels'], 0)
        if label in ('input-changed', 'successor-pending', 'cancelled', 'late-cancelled-delivery'):
            same(row['rawDisabled'], True); same(row['humanDisabled'], True); same(row['panels'], 0); same(row['blobCount'], 2)
        if label in ('cancelled', 'late-cancelled-delivery'): same(row['state'], 'cancelled')
        if label == 'successor-pending': same(row['state'], 'loading')
    same(previous_blobs, 2)
    final = value['failure_state']; shape(final, 'state elements peak error')
    same(final, {key: checkpoints[-1][key] for key in ('state', 'elements', 'peak', 'error')})
    list_of(value['served_assets'], len(ASSETS), len(ASSETS)); same(value['served_assets'], sorted('/' + n for n in ASSETS))
    screenshots = ['report-overview.png'] + (['finding-pagination.png'] if len(pages) > 1 else [])
    same(value['screenshots'], screenshots); e.pngs(screenshots)
    shape(value['exports'], 'raw human')
    artifacts = {'raw': 'checknetwork-maximum-analysis-report.json', 'human': 'checknetwork-human-report.md'}
    for name, filename in artifacts.items():
        record = value['exports'][name]; shape(record, 'sha256 bytes'); integer(record['bytes'], 1, 8 * 1024 * 1024); digest(record['sha256'])
        raw = e.read(filename, 8 * 1024 * 1024)
        same(len(raw), record['bytes']); same(sha(raw), record['sha256'], 'hash_mismatch')
        if name == 'raw':
            exported = strict_json(raw)
            same(exported['id'], fixture['id']); need(len(exported['results']) == 20)
            same([r['address'] for r in exported['results']], [r['address'] for r in fixture['results']])
            same([r['code'] for r in exported['analysis']['findings']], [r['code'] for r in fixture['analysis']['findings']])
        else:
            try: lines = raw.decode('utf-8', errors='strict').split('\n')
            except UnicodeError as error: raise ReceiptError('json') from error
            for key in ('cause', 'supporting_evidence', 'expectation', 'evidence_directness', 'coverage_limitation', 'next_action'):
                same([line for line in lines if line.startswith(f'### {key} [')], [f'### {key} [finding.{finding["code"]}]' for finding in fixture['analysis']['findings']])
    return len(checkpoints)


def geo_focus(e, manifest, root):
    value = e.json('result.json')
    provenance_keys = 'kind frontend source fixturePath fixtureSHA256 harnessSHA256'
    shape(value, 'verdict runs ' + provenance_keys); same(value['verdict'], 'PASS')
    same(value['kind'], 'frozen Go producer fixture intercepted in browser; not live API/provider acceptance')
    same(value['frontend'], str(root / 'frontend'), 'identity')
    same(value['fixturePath'], str(root / 'testdata/geo-details-rich-compact-report.json'), 'identity')
    bound_hashes(value['source'], ASSETS, manifest)
    same(value['fixtureSHA256'], manifest['files']['testdata/geo-details-rich-compact-report.json'], 'hash_mismatch')
    same(value['harnessSHA256'], manifest['files']['frontend/geo-focus.browser.cjs'], 'hash_mismatch')
    provenance = {key: value[key] for key in provenance_keys.split()}
    owner = e.json('ownership.json'); shape(owner, provenance_keys + ' pid output tempRoot base executable')
    same({key: owner[key] for key in provenance}, provenance)
    integer(owner['pid'], 1, 4194304); same(owner['output'], str(e.output), 'identity')
    for key in ('tempRoot', 'executable'): text(owner[key], 4096, True); need(Path(owner[key]).is_absolute())
    text(owner['base'], 128, True); need(re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})', owner['base']) is not None)
    integer(int(owner['base'].rsplit(':', 1)[1]), 1, 65535)
    same(e.json('cleanup.json'), dict(pid=owner['pid'], base=owner['base'], tempRoot=owner['tempRoot'], browserConnected=False, serverListening=False, tempRootExists=False))
    acceptance = e.json('acceptance.json'); shape(acceptance, provenance_keys + ' browser executable executableSHA256 runs')
    executable_metadata(acceptance); same(acceptance['executable'], owner['executable'])
    same({key: acceptance[key] for key in provenance}, provenance); same(acceptance['runs'], value['runs'])
    same(e.json('progress.json'), dict(**provenance, runs=value['runs']))
    fixture = strict_json(read_regular(root, 'testdata/geo-details-rich-compact-report.json', MAX_JSON_BYTES))
    nodes = {}
    need(type(fixture['compact_topology']['nodes']) is list, 'shape')
    for node in fixture['compact_topology']['nodes']:
        need(type(node) is dict, 'shape')
        nodes[node.get('address')] = node['id']
    # Independent hemisphere oracle uses only immutable producer coordinates,
    # never renderer-reported marker identities or made-up positions.
    locations = {node['address']: node['geolocation'] for node in fixture['compact_topology']['nodes']
                 if node.get('public_ip') is True and 'geolocation' in node}

    def center(point):
        list_of(point, 2, 2); number(point[0], -180, 180); number(point[1], -90, 90)

    def frame(item):
        shape(item, 'center zoom radius markers visibleMarkers visibleAddresses routeSamples surfacePixels geometryProjections selectedNodeId rasterSHA256')
        center(item['center']); number(item['zoom'], 0, 3); need(item['zoom'] >= .75)
        number(item['radius'], 0, 6144); need(item['radius'] > 0)
        same(item['markers'], len(locations)); integer(item['visibleMarkers'], 0, len(locations))
        integer(item['routeSamples'], 0, 1000 * 4 * 25)
        integer(item['surfacePixels'], 1, 384 * 384); integer(item['geometryProjections'], 0, 10000)
        text(item['selectedNodeId'], 128, True); need(item['selectedNodeId'] in nodes.values())
        digest(item['rasterSHA256'])
        lon, lat = map(math.radians, item['center'])
        visible = []
        for address, geo in locations.items():
            a, b = math.radians(geo['longitude']), math.radians(geo['latitude'])
            depth = math.sin(b) * math.sin(lat) + math.cos(b) * math.cos(lat) * math.cos(a - lon)
            if depth >= 0: visible.append(address)
        same(item['visibleAddresses'], sorted(visible)); same(item['visibleMarkers'], len(visible))
        # This frozen rich fixture has no directly connected located endpoints;
        # zero sampled arcs is valid, not evidence of a missing renderer.
        located_ids = {nodes[address] for address in locations}
        if not any(link['from'] in located_ids and link['to'] in located_ids for link in fixture['compact_topology']['links']):
            same(item['routeSamples'], 0)

    def selected(before, after, address):
        frame(before); frame(after)
        same(after['selectedNodeId'], nodes[address])
        same(before['zoom'], after['zoom']); same(before['radius'], after['radius'])
        if address in locations:
            need(address in after['visibleAddresses'])
        else:
            for field in ('center', 'markers', 'visibleMarkers', 'visibleAddresses'):
                same(after[field], before[field])

    def globe_contract(globe):
        shape(globe, 'sameCanvas controlsMatched planarBefore planarAfter before after raster reveals remount')
        same(globe['sameCanvas'], True); same(globe['controlsMatched'], True)
        for name in ('planarBefore', 'planarAfter'):
            shape(globe[name], 'center scale'); center(globe[name]['center']); number(globe[name]['scale'], 0, 100); need(globe[name]['scale'] > 0)
        same(globe['planarAfter'], globe['planarBefore'])
        frame(globe['before']); frame(globe['after']); same(globe['after'], globe['before'])
        raster = globe['raster']; shape(raster, 'samplePixels opaquePixels uniqueColors center corner planarSHA256 globeSHA256')
        same(raster['samplePixels'], 1024); same(raster['opaquePixels'], 1024); integer(raster['uniqueColors'], 8, 1024)
        for name in ('center', 'corner'):
            list_of(raster[name], 4, 4)
            for channel in raster[name]: integer(channel, 0, 255)
            same(raster[name][3], 255)
        need(raster['center'] != raster['corner'])
        digest(raster['planarSHA256']); same(raster['globeSHA256'], globe['after']['rasterSHA256'])
        need(raster['planarSHA256'] != raster['globeSHA256'])
        list_of(globe['reveals'], 2, 2)
        for reveal, (method, address) in zip(globe['reveals'], [('list', '9.9.9.9'), ('native-select', '8.8.8.8')]):
            shape(reveal, 'method address nodeId before after')
            same(reveal['method'], method); same(reveal['address'], address); same(reveal['nodeId'], nodes[address])
            selected(reveal['before'], reveal['after'], address)
            need(address not in reveal['before']['visibleAddresses'])
            need(reveal['before']['center'] != reveal['after']['center'])
            need(reveal['before']['rasterSHA256'] != reveal['after']['rasterSHA256'])

    def renderer_probe(probe):
        shape(probe, 'kind case projection width height rasterPixels frontVisible backVisible routeSamples surfacePixels geometryProjections changedPixels offChordPixels maxChordDistance backChangedPixels strokeBands markerInk paintCount frontHit frontHitCount backHit backHitCount frontBaselineSHA256 frontArcSHA256 backBaselineSHA256 backArcSHA256 limb cleanup')
        same(probe['kind'], 'synthetic shipped-renderer arc/occlusion probe; not API/provider acceptance')
        same(probe['case'], 'two-point-directed-front-back-limb-v3'); same(probe['projection'], '3d')
        same(probe['width'], 512); same(probe['height'], 384)
        integer(probe['rasterPixels'], 512 * 384, 512 * 384 * 4)
        same(probe['frontVisible'], 2); same(probe['backVisible'], 0); same(probe['routeSamples'], 25)
        integer(probe['surfacePixels'], 1, 384 * 384); integer(probe['geometryProjections'], 0, 10000)
        integer(probe['changedPixels'], 8, probe['rasterPixels']); integer(probe['offChordPixels'], 8, probe['changedPixels'])
        number(probe['maxChordDistance'], 8, 640); need(probe['maxChordDistance'] > 8)
        list_of(probe['strokeBands'], 2, 2)
        for count in probe['strokeBands']: integer(count, 8, probe['offChordPixels'])
        need(sum(probe['strokeBands']) <= probe['offChordPixels'])
        list_of(probe['markerInk'], 2, 2)
        for count in probe['markerInk']: integer(count, 4, 144)
        integer(probe['paintCount'], 9, 9)
        same(probe['backChangedPixels'], 0)
        same(probe['frontHit'], 'probe-b'); same(probe['frontHitCount'], 1)
        same(probe['backHit'], None); same(probe['backHitCount'], 0)
        for key in ('frontBaselineSHA256', 'frontArcSHA256', 'backBaselineSHA256', 'backArcSHA256'): digest(probe[key])
        need(probe['frontBaselineSHA256'] != probe['frontArcSHA256'])
        same(probe['backBaselineSHA256'], probe['backArcSHA256'])
        limb = probe['limb']; shape(limb, 'longitude roi samplePixels insidePixels outsidePixels visibleMarkers baselineSHA256 arcSHA256')
        same(limb['longitude'], 124.25); same(limb['roi'], [116, 112, 152, 132])
        integer(limb['samplePixels'], 720, 2880)
        need(limb['samplePixels'] * 512 * 384 == probe['rasterPixels'] * 720)
        integer(limb['insidePixels'], 0, 0); integer(limb['outsidePixels'], 1, limb['samplePixels'])
        same(limb['visibleMarkers'], 1)
        digest(limb['baselineSHA256']); digest(limb['arcSHA256']); need(limb['baselineSHA256'] != limb['arcSHA256'])
        same(probe['cleanup'], dict(canvasDetached=True, pendingFrames=0, lateSelections=0,
                                   positiveHit='probe-b', positiveHitCount=1, connectedAtRetirement=True))

    choices = [('Home', '1.1.1.1'), ('End', '9.9.9.9'), ('ArrowUp', '8.8.8.8'), ('ArrowUp', '2606:4700:4700::1111')]
    matrix = [(width, mode) for width in (1440, 375) for mode in ('2d', '3d')]
    for row in rows(value['runs'], 'width mode initialProjection errors external unexpected posts delivered selections globe probe', ('width', 'mode'), matrix):
        same(row['initialProjection'], '2d')
        if row['mode'] == '3d':
            globe_contract(row['globe']); renderer_probe(row['probe'])
        else:
            same(row['globe'], None); same(row['probe'], None)
        for key in ('errors', 'external', 'unexpected'): same(row[key], [])
        bound_hashes(row['delivered'], ASSETS, manifest)
        list_of(row['posts'], 1, 1); post = row['posts'][0]; shape(post, 'url body')
        same(post['url'], owner['base'] + '/api/v1/reports?geo_details=1'); text(post['body'], 4096)
        same(strict_json(post['body'].encode('utf-8')), topology_payload(['example.com', '1.1.1.1', 'google.com'], 5))
        list_of(row['selections'], len(choices), len(choices))
        previous = row['globe']['reveals'][-1]['after'] if row['mode'] == '3d' else None
        for observation, (key, address) in zip(row['selections'], choices):
            shape(observation, 'key expectedAddress value activeTag activeIsCurrent address nodeId detail queryFocused projection before after')
            same(observation['projection'], row['mode'])
            if row['mode'] == '3d':
                same(observation['before'], previous)
                selected(observation['before'], observation['after'], address)
                need(observation['before']['selectedNodeId'] != observation['after']['selectedNodeId'])
                previous = observation['after']
            else:
                same(observation['before'], None); same(observation['after'], None)
            same(observation['key'], key)
            for field in ('expectedAddress', 'value', 'address'): same(observation[field], address)
            same(observation['activeTag'], 'SELECT'); same(observation['activeIsCurrent'], True); same(observation['queryFocused'], True)
            same(observation['nodeId'], nodes[address]); text(observation['detail'], 16384, True); need(observation['detail'].startswith(address))
        if row['mode'] == '3d':
            retained = row['globe']['remount']; shape(retained, 'sameCanvas planar before after')
            same(retained['sameCanvas'], True); same(retained['planar'], row['globe']['planarBefore'])
            same(retained['before'], previous); same(retained['after'], previous)
    e.pngs([f'{prefix}-{width}.png' for width in (1440, 375) for prefix in ('geo-select-focus', 'geo-globe-focus')])
    return len(value['runs']) * len(choices)


def cors_retry(e, manifest, _root):
    value = e.json('results.json')
    shape(value, 'schema passed results deniedOriginBlocked errors browser source cleanup')
    same(value['schema'], 'checknetwork.cors-browser.v1'); same(value['passed'], True)
    same(value['deniedOriginBlocked'], True); same(value['errors'], []); same(value['browser'], BROWSER)
    same(value['cleanup'], dict(browserClosed=True)); bound_hashes(value['source'], ('state.js',), manifest)
    expected = [('draining', 503, 'server_draining', 'server is draining and temporarily unavailable'),
                ('rate', 429, 'rate_limited', 'per-client request limit exceeded')]
    list_of(value['results'], len(expected), len(expected))
    for row, (name, status, code, message) in zip(value['results'], expected):
        shape(row, 'name status retryAfter exposed parsed')
        same(row['name'], name); same(row['status'], status); same(row['exposed'], None)
        seconds = text(row['retryAfter'], 4, True)
        need(re.fullmatch('[1-9][0-9]{0,3}', seconds) is not None)
        integer(int(seconds), 1, 3600)
        same(row['parsed'], dict(ok=False, error=dict(kind='http', code=code, status=status,
             message=message, retryable=True, retryAt=1000 + int(seconds) * 1000)))
    e.pngs(['success.png'])
    return len(expected)


def embedded_ui(e, manifest, root):
    value = e.json('receipt.json')
    shape(value, 'schema passed binary binarySHA256 cases localization errors output browser origin source children cleanup')
    same(value['schema'], 'checknetwork.embedded-browser.v1'); same(value['passed'], True)
    same(value['errors'], []); same(value['browser'], BROWSER); same(value['output'], str(e.output), 'identity')
    same(value['binary'], str(root / 'bin/checknetwork-api'), 'identity')
    digest(value['binarySHA256'])
    same(value['binarySHA256'], sha(read_regular(root, 'bin/checknetwork-api')), 'hash_mismatch')
    shape(value['source'], ASSETS)
    standalone = b'id="api-base-url" type="url" value="http://localhost:9090"'
    same_origin = 'id="api-base-url" type="url" value="" data-api-same-origin="true" readonly title="내장 UI는 현재 주소의 API에 연결합니다."'.encode('utf-8')
    index = read_regular(root, 'frontend/index.html', MAX_SOURCE_BYTES)
    need(index.count(standalone) == 1, 'shape')
    for name in ASSETS:
        expected_hash = sha(index.replace(standalone, same_origin, 1)) if name == 'index.html' else manifest['files']['frontend/' + name]
        digest(value['source'][name]); same(value['source'][name], expected_hash, 'hash_mismatch')
    origin = text(value['origin'], 128, True)
    need(re.fullmatch(r'http://127\.0\.0\.1:([1-9][0-9]{0,4})', origin) is not None)
    integer(int(origin.rsplit(':', 1)[1]), 1, 65535)
    same(value['cleanup'], dict(browserClosed=True, fixtureClosed=True, childrenClosed=True))
    same(value['children'], [dict(code=0, signal=None, cleanupTimedOut=False) for _ in range(2)])
    expected = []
    for width in (1440, 375):
        expected.append(dict(width=width, view='diagnostics', source='real Go API + owned local TCP endpoint', status='healthy'))
        expected.extend(dict(width=width, view='topology-' + mode, source='producer fixture replay') for mode in ('2d', '3d'))
        expected.extend([dict(width=width, view='geo-map', source='producer fixture replay'),
                         dict(width=width, view='ip-labels', source='local browser UI'),
                         dict(width=width, view='common-prefix', source='local browser calculation')])
    expected.append(dict(view='public-mode', source='real API, public UI and preserved API Bearer auth', denied=401, allowed=200))
    same(value['cases'], expected, 'inventory')
    locales = [(w, lang) for w in (1440, 375) for lang in ('ko', 'en')]
    records = rows(value['localization'], 'width lang source stage_timing scrollWidth elements', ('width', 'lang'), locales)
    same([(row['width'], row['lang']) for row in records], locales, 'inventory')
    for row in records:
        same(row['source'], 'real Go API + owned HTTP 503 endpoint')
        integer(row['scrollWidth'], 1, row['width']); integer(row['elements'], 1, 1200)
        timing = row['stage_timing']
        need(type(timing) is dict and set(timing) in ({'ttfb_ms'}, {'ttfb_ms', 'connect_ms'}), 'shape')
        for measured in timing.values(): integer(measured, 0, 9007199254740991)
        report = e.json(f'http-503-{row["width"]}-{row["lang"]}.json')
        # These are selected facts from a full Go report, not a second API schema.
        # The browser has already consumed that report through its real parser.
        same(report['status'], 'unreachable'); same(report['summary'], dict(total=1, passed=0, failed=1))
        list_of(report['results'], 1, 1); result = report['results'][0]
        same(result['kind'], 'http'); same(result['status'], 'unreachable'); same(result['error_code'], 'unexpected_status')
        details = result['details']; same(details['status_code'], 503); same(details['expected_status'], 200)
        same(details['stage_timing'], timing)
        analysis = report['analysis']
        need(any(item['code'] == 'http_unexpected_status' for item in list_of(analysis['findings'], 1, 40)))
        coverage = analysis['coverage']
        need('results[0].details.stage_timing' in list_of(coverage['available']))
        for item in list_of(coverage['limitations']):
            need(type(item) is dict and type(item.get('signal')) is str, 'shape')
            need(item['signal'] != 'stage_timing')
    for name in ('trusted-local.log', 'public.log'): e.read(name)
    pngs = [f'{view}-{w}.png' for w in (1440, 375) for view in ('diagnostics', 'topology')]
    pngs += [f'finding-{w}-{lang}.png' for w, lang in locales]
    e.pngs(pngs)
    return len(expected) + len(locales)


VALIDATORS = {'graph-first': graph_first, 'route-visual': route_visual, 'label-integrity': label_integrity,
              'topology-empty': topology_empty, 'ip-context': ip_context, 'label-storage': label_storage,
              'expected-status': expected_status, 'report-budget': report_budget, 'geo-focus': geo_focus,
              'cors-retry': cors_retry, 'embedded-ui': embedded_ui}


def validate_gate(gate, output, manifest, root):
    """Return finite success JSON data or raise ReceiptError with a known code.

    Output must be the exact <run_id>/<gate>/evidence child of the owned command.
    Input hashes in legacy receipts are independently checked against the source
    snapshot, never merely compared with each other. Sources are checked before
    and after evidence decoding. This function does not certify process exit.
    """
    try:
        need(type(gate) is str and gate in GATES, 'arguments')
        root = directory(root); check_manifest(manifest, root)
        output = directory(output)
        need(output.name == 'evidence' and output.parent.name == gate and
             output.parent.parent.name == manifest['run_id'], 'identity')
        evidence = Evidence(output)
        count = VALIDATORS[gate](evidence, manifest, root)
        check_manifest(manifest, root)
        return dict(passed=True, gate=gate, run_id=manifest['run_id'], manifest_sha256=sha(canonical_bytes(manifest)),
                    cases=count, artifact_sha256=dict(sorted(evidence.artifacts.items())))
    except ReceiptError:
        raise
    except (KeyError, TypeError, ValueError, IndexError, OverflowError, RecursionError) as error:
        raise ReceiptError('shape') from error
    except OSError as error:
        raise ReceiptError('io') from error


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ReceiptError('arguments')


def main(argv=None):
    gate = None
    try:
        parser = Parser(add_help=False, allow_abbrev=False)
        commands = parser.add_subparsers(dest='command', required=True, parser_class=Parser)
        for name in ('snapshot', 'verify'):
            command = commands.add_parser(name, add_help=False, allow_abbrev=False)
            command.add_argument('--root', required=True)
            command.add_argument('--run-id', required=True)
            command.add_argument('--output', required=True)
            if name == 'verify':
                command.add_argument('--manifest', required=True)
                command.add_argument('--gate', required=True, choices=GATES)
        args = parser.parse_args(argv)
        run_identity(args.run_id)
        if args.command == 'snapshot':
            manifest = source_manifest(args.root, args.run_id)
            output = Path(args.output); need(output.is_absolute() and '..' not in output.parts, 'unsafe_file')
            directory(output.parent)
            try:
                fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            except FileExistsError as error: raise ReceiptError('output_exists') from error
            with os.fdopen(fd, 'wb') as stream:
                stream.write(canonical_bytes(manifest)); stream.flush(); os.fsync(stream.fileno())
            result = dict(passed=True, schema=SCHEMA, version=VERSION, run_id=args.run_id,
                          manifest_sha256=sha(canonical_bytes(manifest)))
        else:
            gate = args.gate
            path = Path(args.manifest)
            manifest = strict_json(read_regular(path.parent, path.name, MAX_JSON_BYTES))
            shape(manifest, 'schema version run_id files'); same(manifest['run_id'], args.run_id, 'identity')
            result = validate_gate(gate, args.output, manifest, args.root)
        print(canonical_bytes(result).decode('ascii'), end='')
        return 0
    except ReceiptError as error:
        result = dict(passed=False, gate=gate, error=error.code)
    except OSError:
        result = dict(passed=False, gate=gate, error='io')
    except (TypeError, ValueError, OverflowError, RecursionError):
        result = dict(passed=False, gate=gate, error='shape')
    print(canonical_bytes(result).decode('ascii'), end='')
    return 1


if __name__ == '__main__':
    sys.exit(main())
