#!/usr/bin/env python3
"""Offline source contracts for reviewed browser verification dependencies."""
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.66.1"
CHROMIUM_REVISION = "1260"
BROWSER_VERSION = "161.0.8219.4"
# Exact npm registry integrity values, verified independently of the lock writer.
INTEGRITIES = {
    "playwright": "sha512-dc9JMi1mUPTn0lNKkxLZQBFbFV3pU2xJjjCKx6mNi20ipII36WjWGsf+Yh/J7HrL5dxl4QtR3G892K/FLabMPw==",
    "playwright-core": "sha512-lP5efAl+gYWinAxY57w9Nmrx84KG5xTxwNkMp+wygEFVXHLLjSIoVqRqW0DgJlLcTdr4qOKjyiyMb3tLHxJBAg==",
}


class BrowserToolchainTests(unittest.TestCase):
    def test_node_range_matches_locked_dom_runtime(self):
        manifest = json.loads((ROOT / 'frontend/package.json').read_text())
        packages = json.loads((ROOT / 'frontend/package-lock.json').read_text())['packages']
        supported = '^22.22.2 || ^24.15.0 || >=26.0.0'
        for key in ('node_modules/jsdom', 'node_modules/w3c-xmlserializer', ''):
            with self.subTest(package=key):
                self.assertEqual(packages[key]['engines']['node'], supported)
        self.assertEqual(manifest['engines']['node'], supported)

    def test_canonical_syntax_inventory_covers_new_browser_paths(self):
        frontend = ROOT / 'frontend'
        scripts = json.loads((frontend / 'package.json').read_text())['scripts']
        self.assertEqual(scripts['test:syntax'], 'node check-syntax.cjs && npm run lint')
        modules = {p.name for p in frontend.iterdir() if p.suffix in ('.js', '.cjs', '.mjs') and p.is_file()}
        for name in ('label-storage.browser.cjs', 'expected-status.browser.cjs',
                     'report-budget.browser.cjs', 'geo-focus.browser.cjs', 'embedded-assets.cjs'):
            self.assertIn(name, modules)
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder)
            for name in modules:
                (target / name).touch()
            shutil.copyfile(frontend / 'check-syntax.cjs', target / 'check-syntax.cjs')
            extra = target / 'new path.browser.cjs'
            extra.touch()
            command = ['node', 'check-syntax.cjs']
            result = subprocess.run(command, cwd=target, capture_output=True, text=True, check=True)
            self.assertCountEqual(result.stdout.splitlines(), modules | {extra.name})
            extra.write_text('const =')
            result = subprocess.run(command, cwd=target, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(extra.name, result.stderr)

    def test_new_web_test_runs_without_manifest_edit(self):
        with tempfile.TemporaryDirectory() as folder:
            target = Path(folder)
            shutil.copyfile(ROOT / 'frontend/package.json', target / 'package.json')
            (target / 'added.test.js').write_text('throw Error("discovered-test-failure")')
            result = subprocess.run(['npm', 'test'], cwd=target, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn('discovered-test-failure', result.stdout + result.stderr)

    def test_reviewed_playwright_packages_are_exact_and_integrity_bound(self):
        manifest = json.loads((ROOT / "frontend/package.json").read_text())
        lock = json.loads((ROOT / "frontend/package-lock.json").read_text())
        self.assertEqual(manifest["devDependencies"].get("playwright"), VERSION)
        self.assertNotIn("playwright", manifest.get("dependencies", {}))
        self.assertEqual(lock["packages"][""]["devDependencies"].get("playwright"), VERSION)
        for name, integrity in INTEGRITIES.items():
            with self.subTest(package=name):
                key = "node_modules/" + name
                self.assertIn(key, lock["packages"])
                package = lock["packages"][key]
                self.assertEqual(package["version"], VERSION)
                self.assertEqual(package["integrity"], integrity)
                self.assertEqual(package["resolved"], f"https://registry.npmjs.org/{name}/-/{name}-{VERSION}.tgz")
                self.assertIs(package["dev"], True)
        self.assertEqual(lock["packages"]["node_modules/playwright"]["dependencies"]["playwright-core"], VERSION)

    def test_reviewed_chromium_receipt_identity(self):
        verifier = runpy.run_path(str(ROOT / "scripts/verify-browser-receipts.py"))
        self.assertEqual(verifier["BROWSER"], BROWSER_VERSION)

    def test_live_browser_install_documentation_matches_reviewed_toolchain(self):
        documentation = (ROOT / "docs/CI.md").read_text()
        self.assertIn(f"dev dependency `{VERSION}`", documentation)
        self.assertIn(f"Chromium/headless-shell revision `{CHROMIUM_REVISION}` (`{BROWSER_VERSION}`)", documentation)


if __name__ == "__main__":
    unittest.main()
