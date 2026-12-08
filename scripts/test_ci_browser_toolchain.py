#!/usr/bin/env python3
"""Offline source contracts for reviewed browser verification dependencies."""
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.64.1"
# Exact npm registry integrity values, verified independently of the lock writer.
INTEGRITIES = {
    "playwright": "sha512-HCrVhHr5QQuwYoswEUGTb7gGp522yflbv/ST8nF4sFWGuLjQCt17Q/EubpGGSNKYn1tsTCPZxqHhHCfVURu7UA==",
    "playwright-core": "sha512-BC4s8y6SEVA6Q1rSxZTto8hI1KUI3xXlHGZgvGqP4IqPdI/a6FX9H29IDNz7vKo9l21b6LfYosScPL6M3xxyDQ==",
}


class BrowserToolchainTests(unittest.TestCase):
    def test_canonical_syntax_inventory_covers_new_browser_paths(self):
        command = json.loads((ROOT / 'frontend/package.json').read_text())['scripts']['test:syntax']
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


if __name__ == "__main__":
    unittest.main()
