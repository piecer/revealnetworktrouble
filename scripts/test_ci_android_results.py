#!/usr/bin/env python3
"""Run the clean-archive Android gate with synthetic build results, without Git or Gradle."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class ArchiveAndroidResultsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="archive xml ", dir=os.environ.get("TMPDIR"))
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        (self.root / "scripts").mkdir()
        for name in ("ci-clean-archive.sh", "assert_android_test_results.py"):
            shutil.copy2(Path(__file__).with_name(name), self.root / "scripts" / name)

        # Only the surrounding build/provenance steps are doubles. Run the
        # original shell entrypoint, XML parser, variant checks and summary.
        self.stub("git", '''case "$1" in
    rev-parse) printf '%s\\n' "$REVISION" ;;
    status) ;;
    archive) tar -cf - scripts ;;
    *) exit 91 ;;
esac''')
        self.stub("go", "exit 92")
        self.stub("scripts/verify-release.sh", '[ "$1" = "$REVISION" ] && [ -s "$2" ]')
        self.stub("make", '''[ "$1" = ci-inner ]
output=${2#CI_EVIDENCE_DIR=}
printf '%s\\n' '{"Action":"pass","Test":"TestFixture"}' >"$output/go-test.json"
printf '%s\\n' '# tests 128' '# pass 128' '# fail 0' >"$output/web-test.tap"
mkdir -p android/app/build
cp -R "$RESULTS" android/app/build/test-results''')

    def stub(self, name, body):
        path = self.root / name
        path.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        path.chmod(0o755)

    def collection(self, variant, ordinary=133, *, declared=None, extra="", failures=0):
        folder = self.root / "results" / f"test{variant}UnitTest"
        folder.mkdir(parents=True, exist_ok=True)
        contract = f"com.checknetwork.app.{variant}NetworkSecurityContractTest"
        (folder / f"TEST-{contract}.xml").write_text(
            f'<testsuite name="{contract}" tests="1" failures="0" errors="0">\n'
            f'<testcase classname="{contract}" name="contract"/></testsuite>')
        tests = ordinary if declared is None else declared
        cases = ''.join(f'<testcase name="case{i}" classname="Ordinary"/>\n' for i in range(ordinary))
        (folder / "TEST-Ordinary.xml").write_text(
            f'<testsuite name="Ordinary" tests="{tests}" failures="{failures}" errors="0">\n'
            f'{cases}{extra}</testsuite>')

    def archive(self):
        revision = "a" * 40
        return subprocess.run(["sh", "scripts/ci-clean-archive.sh", revision], cwd=self.root,
                              env={"PATH": str(self.root) + os.pathsep + os.environ["PATH"],
                                   "TMPDIR": str(self.root), "REVISION": revision,
                                   "RESULTS": str(self.root / "results")},
                              capture_output=True, text=True, timeout=10)

    def rejected(self, reason):
        result = self.archive()
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn(reason, result.stderr)
        self.assertNotIn("clean archive verified", result.stdout)

    def test_exact_floor_uses_only_root_suite_evidence(self):
        self.collection("Debug", extra='<system-out>tests="999"</system-out>\n')
        self.collection("Release", extra='<testsuite name="nested" tests="999" errors="0" failures="0"/>\n')
        result = self.archive()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Android(debug=134 release=134)", result.stdout)

    def test_output_and_surplus_in_other_variant_cannot_cover_shortfall(self):
        for short, other in (("Debug", "Release"), ("Release", "Debug")):
            with self.subTest(short=short):
                self.collection(short, ordinary=132, extra='<system-out>tests="999"</system-out>\n')
                self.collection(other, ordinary=134)
                self.rejected(f"Android {short.lower()} test count contract failed: 133 (need >=134)")

    def test_ordinary_suite_declaration_must_match_even_above_floor(self):
        self.collection("Debug")
        for declared, actual in ((134, 133), (133, 134)):
            with self.subTest(declared=declared, actual=actual):
                self.collection("Release", ordinary=actual, declared=declared)
                self.rejected("testcase count mismatch")

    def test_nested_testcase_cannot_complete_an_ordinary_suite(self):
        self.collection("Debug", ordinary=132, declared=133,
                        extra='<system-out><testcase name="nested" classname="Ordinary"/></system-out>')
        self.collection("Release")
        self.rejected("testcase must be a direct child")

    def test_each_variant_must_pass_structural_validation(self):
        for failed in ("Debug", "Release"):
            with self.subTest(failed=failed):
                for variant in ("Debug", "Release"):
                    self.collection(variant, failures=int(variant == failed))
                self.rejected("reports failures or errors")

    def test_generic_total_cannot_replace_variant_contract(self):
        self.collection("Debug", ordinary=134)
        self.collection("Release")
        expected = "TEST-com.checknetwork.app.DebugNetworkSecurityContractTest.xml"
        (self.root / "results/testDebugUnitTest" / expected).unlink()
        self.rejected(f"Android debug collection requires exactly one {expected}")

    def test_renamed_suite_cannot_cover_shortfall(self):
        for short, other in (("Debug", "Release"), ("Release", "Debug")):
            self.collection(short, ordinary=132)
            self.collection(other)
            folder = self.root / "results" / f"test{short}UnitTest"
            name = f"com.checknetwork.app.{short}NetworkSecurityContractTest"
            contract = (folder / f"TEST-{name}.xml").read_text()
            for label, xml in (("copy", contract),
                               ("class only", contract.replace(f'<testsuite name="{name}"', '<testsuite name="Copy"')),
                               ("root only", contract.replace(f'classname="{name}"', 'classname="Copy"')),
                               ("ordinary", (folder / "TEST-Ordinary.xml").read_text())):
                with self.subTest(variant=short, label=label):
                    duplicate = folder / "TEST-copy.xml"
                    duplicate.write_text(xml)
                    try:
                        self.rejected("duplicate suite identity")
                    finally:
                        duplicate.unlink()


if __name__ == "__main__":
    unittest.main()
