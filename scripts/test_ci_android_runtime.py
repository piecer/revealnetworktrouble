#!/usr/bin/env python3
"""Offline controls for the CI-only Robolectric download and checksum boundary."""
import hashlib
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / 'scripts/ci-android-runtime.sh'


class AndroidRuntimeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix='runtime with spaces ')
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / 'github-env'
        self.output.write_text('KEEP=yes\n')
        self.trace = self.root / 'calls'
        self.env = dict(HOME=str(self.root), PATH=str(self.root) + os.pathsep + os.defpath,
                        GITHUB_ENV=str(self.output), RUNNER_TEMP=str(self.root), TRACE=str(self.trace))
        # Only replace the download and substitute test payload digests. Run real sha256sum.
        curl = self.root / 'curl'
        curl.write_text('''#!/bin/bash
set -eu
url=${!#}
echo "$url" >> "$TRACE"
while [[ $1 != --output ]]; do shift; done
code=$CENTRAL
if [[ $url == https://maven-central.storage-download.googleapis.com/* ]]; then code=$MIRROR; fi
printf '%s' "${url##*.}$CORRUPT" > "$2"
printf '%s' "$code"
''')
        curl.chmod(0o700)

    def seed(self, central='200', mirror='200', corrupt=''):
        self.assertTrue(SCRIPT.is_file(), 'missing CI runtime preparation')
        script = SCRIPT.read_text()
        for extension, digest in [('pom', '6ed047e73f94de759b41f00a731f3f21a627881561262f74110a59273b238362'),
                                  ('jar', 'f25c88ce3a02c5f88cf2fb474c2e9c220ec5fa7ba3ac3deeef3d6d26d7861385')]:
            self.assertEqual(script.count(digest), 1)
            script = script.replace(digest, hashlib.sha256(extension.encode()).hexdigest())
        return subprocess.run(['bash', '-c', script], capture_output=True, text=True, timeout=10,
                              env=dict(self.env, CENTRAL=central, MIRROR=mirror, CORRUPT=corrupt))

    def test_rate_limit_falls_back_once_and_warm_run_uses_checked_files(self):
        first = self.seed('429')
        self.assertEqual(first.returncode, 0, first.stderr)
        calls = self.trace.read_text().splitlines()
        for ext in ('jar', 'pom'):
            path = f'org/robolectric/nativeruntime-dist-compat/1.0.20/nativeruntime-dist-compat-1.0.20.{ext}'
            self.assertEqual([url for url in calls if url.endswith('.' + ext)], [
                'https://repo.maven.apache.org/maven2/' + path,
                'https://maven-central.storage-download.googleapis.com/maven2/' + path,
            ])
            repo = Path(self.output.read_text().split('CHECKNETWORK_ROBOLECTRIC_REPO=')[1].strip())
            self.assertEqual((repo / path).read_text(), ext)
        self.assertEqual(len(calls), 4)
        warm = self.seed('500')
        self.assertEqual(warm.returncode, 0, warm.stderr)
        self.assertEqual(self.trace.read_text().splitlines(), calls)
        cache = self.root / '.cache/checknetwork/robolectric'
        next(cache.rglob('*.jar')).write_bytes(b'corrupt')
        before = self.output.read_bytes()
        self.assertNotEqual(self.seed().returncode, 0)
        self.assertEqual(self.output.read_bytes(), before)

    def test_failure_does_not_publish_or_retry_unrelated_errors(self):
        for status, fallback, corrupt, count in [('403', '200', '', 1), ('429', '429', '', 2),
                                                  ('200', '200', 'bad', 1), ('429', '200', 'bad', 2)]:
            with self.subTest(status=status, fallback=fallback, corrupt=corrupt):
                self.trace.write_text('')
                self.assertNotEqual(self.seed(status, fallback, corrupt).returncode, 0)
                self.assertEqual(self.output.read_text(), 'KEEP=yes\n')
                self.assertEqual(len(self.trace.read_text().splitlines()), count)


if __name__ == '__main__':
    unittest.main()
