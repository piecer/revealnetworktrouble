#!/usr/bin/env python3
"""Offline source contracts for reviewed browser verification dependencies."""
import json
from pathlib import Path
import runpy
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
    def test_canonical_syntax_inventory_covers_new_browser_paths(self):
        command = json.loads((ROOT / 'frontend/package.json').read_text())['scripts']['test:syntax']
        modules = [p.name for p in (ROOT / 'frontend').iterdir() if p.suffix in ('.js', '.cjs') and p.is_file()]
        self.assertCountEqual(command.split(' && '), ['node --check ' + name for name in modules])
        for name in ('label-storage.browser.cjs', 'expected-status.browser.cjs',
                     'report-budget.browser.cjs', 'geo-focus.browser.cjs', 'embedded-assets.cjs'):
            with self.subTest(path=name):
                self.assertIn('node --check ' + name, command)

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
