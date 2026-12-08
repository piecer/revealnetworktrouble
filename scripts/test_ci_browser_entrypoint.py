#!/usr/bin/env python3
"""Canonical browser entrypoint controls; the fake Node is NOT browser acceptance."""
from pathlib import Path
import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class BrowserEntrypointTests(unittest.TestCase):
    def test_make_routes_every_browser_mode_through_one_canonical_launcher(self):
        body = (ROOT / 'Makefile').read_text()
        for target, prerequisites, mode in (
            ('web-test-browser', '', 'browser'),
            ('web-test-cors-browser', '', 'cors'),
            ('web-test-embedded-browser', ' build', 'embedded'),
            ('ci-browser', ' build', 'all'),
        ):
            with self.subTest(target=target):
                recipes = re.findall(r'^' + re.escape(target) + r':([^\n]*)\n((?:\t[^\n]*\n)*)', body, re.M)
                self.assertEqual(recipes, [(prerequisites, '\tsh scripts/ci-browser.sh ' + mode + '\n')])

    def launcher(self, temporary, args, *, overrides=None, status=0):
        root = Path(temporary) / 'checkout with spaces'
        (root / 'scripts').mkdir(parents=True, exist_ok=True)
        source = ROOT / 'scripts/ci-browser.sh'
        self.assertTrue(source.is_file(), 'canonical browser shell launcher is required')
        shutil.copyfile(source, root / 'scripts/ci-browser.sh')
        tools = Path(temporary) / 'controlled-tools'
        tools.mkdir(exist_ok=True)
        node = tools / 'node'
        node.write_text('#!/bin/sh\n# SYNTHETIC invocation recorder, never browser output.\nprintf "%s\\n" "$@" > "$PROBE_ARGS"\nexit "$PROBE_STATUS"\n')
        node.chmod(0o700)
        record = Path(temporary) / 'args.txt'
        env = {'PATH': str(tools) + os.pathsep + os.defpath,
               'TMPDIR': temporary, 'HOME': temporary, 'PROBE_ARGS': str(record),
               'PROBE_STATUS': str(status), 'CI_EVIDENCE_DIR': str(Path(temporary) / 'CI evidence')}
        env.update(overrides or {})
        result = subprocess.run(['sh', str(root / 'scripts/ci-browser.sh'), *args], env=env,
                                cwd=temporary, capture_output=True, timeout=10, check=False)
        return result, record

    def test_actual_shell_preserves_output_mode_and_child_failure(self):
        for args, mode, status in (([], 'all', 0), (['browser'], 'browser', 0),
                                   (['embedded'], 'embedded', 7), (['cors'], 'cors', 0)):
            with self.subTest(mode=mode), tempfile.TemporaryDirectory(prefix='browser-entry-') as temporary:
                output = str(Path(temporary) / 'explicit evidence')
                result, record = self.launcher(temporary, args, overrides={'BROWSER_OUTPUT_DIR': output}, status=status)
                self.assertEqual(result.returncode, status, result.stderr)
                self.assertEqual(record.read_text().splitlines(), ['frontend/browser-gates.cjs', output, mode])
        with tempfile.TemporaryDirectory(prefix='browser-entry-') as temporary:
            result, record = self.launcher(temporary, [])
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(record.read_text().splitlines()[1], str(Path(temporary) / 'CI evidence'))

    def test_preload_and_invalid_modes_fail_before_node_entry(self):
        cases = [([], {'NODE_OPTIONS': '--require=/must-not-execute.cjs'}),
                 ([], {'NODE_PATH': '/foreign-modules'}), (['unknown'], {}),
                 (['all', 'extra'], {}), ([''], {})]
        for args, overrides in cases:
            with self.subTest(args=args, override_names=list(overrides)), tempfile.TemporaryDirectory(prefix='browser-entry-') as temporary:
                result, record = self.launcher(temporary, args, overrides=overrides)
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(record.exists(), 'reject before any Node/preload execution')


if __name__ == '__main__':
    unittest.main()
