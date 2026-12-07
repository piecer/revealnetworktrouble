#!/usr/bin/env python3
"""Execute the CI selection shell against synthetic installed native packages."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
ACTION = ROOT / ".github/actions/toolchain/action.yml"
HELPER = ROOT / "scripts/android-native-tools.py"
STEP = "Select pinned Android native tools"


class AndroidCIEnvironmentTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="ci-android-env-", dir=os.environ.get("TMPDIR"))
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.sdk = self.home / "SDK with spaces"
        self.ndk = self.sdk / "ndk/27.2.12479018"
        self.cmake = self.sdk / "cmake/3.22.1"
        self.github_env = self.home / "github-env"
        self.github_env.write_text("EXISTING=retained\n")
        for version in ("27.2.12479018", "27.3.13750724"):
            ndk = self.sdk / "ndk" / version
            self.fixture_file(ndk / "source.properties", f"Pkg.Revision = {version}\n")
            self.fixture_file(ndk / "build/cmake/android.toolchain.cmake", "# synthetic package\n")
            self.fixture_file(ndk / "toolchains/llvm/prebuilt/linux-x86_64/bin/clang",
                              "#!/bin/sh\nexit 0\n", executable=True)
        self.fixture_file(self.cmake / "bin/cmake", "#!/bin/sh\nprintf 'cmake version 3.22.1\\n'\n",
                          executable=True)
        for tool in ("ctest", "ninja"):
            self.fixture_file(self.cmake / "bin" / tool, "#!/bin/sh\nexit 0\n", executable=True)
        self.env = {
            "PATH": os.defpath,
            "HOME": str(self.home),
            "ANDROID_HOME": str(self.sdk),
            "ANDROID_SDK_ROOT": str(self.sdk),
            "ANDROID_NDK_HOME": str(self.sdk / "ndk/27.3.13750724"),
            "ANDROID_NDK_ROOT": str(self.home / "other runner NDK"),
            "ANDROID_CMAKE_HOME": str(self.home / "other runner CMake"),
            "GITHUB_ENV": str(self.github_env),
        }

    def fixture_file(self, path, body, executable=False):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(body)
        path.chmod(0o755 if executable else 0o644)

    def selection_block(self):
        blocks = re.split(r"(?m)^    - ", ACTION.read_text())[1:]
        matches = [block for block in blocks if f"name: {STEP}\n" in block]
        self.assertLessEqual(len(matches), 1, "native selection step must be unique")
        return matches[0] if matches else ""

    def run_selection(self):
        block = self.selection_block()
        # Before the fix, setup installs packages but has no selection shell.
        script = textwrap.dedent(block.partition("      run: |\n")[2])
        return subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
                              cwd=ROOT, env=self.env, capture_output=True, text=True, timeout=15)

    def next_step_env(self):
        result = dict(self.env)
        for line in self.github_env.read_text().splitlines():
            key, value = line.split("=", 1)
            result[key] = value
        return result

    def run_helper(self, env):
        return subprocess.run([sys.executable, str(HELPER)], cwd=ROOT, env=env,
                              capture_output=True, text=True, timeout=15)

    def test_installed_pins_replace_conflicting_runner_defaults_for_the_next_step(self):
        before = self.run_helper(self.env)
        self.assertNotEqual(before.returncode, 0)
        self.assertIn("invalid ANDROID_NDK_HOME", before.stderr)
        selected = self.run_selection()
        self.assertEqual(selected.returncode, 0, selected.stdout + selected.stderr)
        after = self.run_helper(self.next_step_env())
        self.assertEqual(after.returncode, 0, after.stdout + after.stderr)
        self.assertEqual(json.loads(after.stdout), {"ndk": str(self.ndk), "cmake": str(self.cmake)})
        self.assertEqual(self.next_step_env()["ANDROID_NDK_HOME"], str(self.ndk))
        self.assertEqual(self.next_step_env()["ANDROID_NDK_ROOT"], str(self.ndk))
        self.assertEqual(self.next_step_env()["ANDROID_CMAKE_HOME"], str(self.cmake))
        self.assertEqual(self.next_step_env()["EXISTING"], "retained")
        # CI selection must not weaken the resolver for ordinary local callers.
        self.assertNotEqual(self.run_helper(self.env).returncode, 0)

    def assert_selection_fails_without_publishing(self, error):
        original = self.github_env.read_bytes()
        result = self.run_selection()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(error, result.stdout + result.stderr)
        self.assertEqual(self.github_env.read_bytes(), original)

    def test_missing_installed_ndk_does_not_publish_or_use_runner_default(self):
        (self.ndk / "source.properties").unlink()
        self.assert_selection_fails_without_publishing("invalid ANDROID_NDK_HOME")

    def test_wrong_installed_ndk_revision_does_not_publish(self):
        (self.ndk / "source.properties").write_text("Pkg.Revision = 27.3.13750724\n")
        self.assert_selection_fails_without_publishing("NDK 27.2.12479018")

    def test_incomplete_installed_cmake_does_not_publish(self):
        (self.cmake / "bin/ninja").unlink()
        self.assert_selection_fails_without_publishing("missing CMake package executable ninja")

    def test_wrong_installed_cmake_revision_does_not_publish(self):
        (self.cmake / "bin/cmake").write_text("#!/bin/sh\nprintf 'cmake version 3.22.10\\n'\n")
        self.assert_selection_fails_without_publishing("CMake 3.22.1 required")

    def test_missing_or_empty_sdk_root_does_not_publish(self):
        for missing in (True, False):
            with self.subTest(missing=missing):
                if missing:
                    self.env.pop("ANDROID_HOME", None)
                else:
                    self.env["ANDROID_HOME"] = ""
                self.assert_selection_fails_without_publishing("ANDROID_HOME")

    def test_selection_runs_only_after_android_installation_and_only_when_requested(self):
        action = ACTION.read_text()
        block = self.selection_block()
        self.assertIn("if: inputs.android == 'true'\n", block)
        self.assertIn("shell: bash\n", block)
        self.assertIn("      run: |\n", block)
        self.assertLess(action.index("uses: android-actions/setup-android@"), action.index(f"name: {STEP}"))
        self.assertIn("ndk;27.2.12479018 cmake;3.22.1", action)


if __name__ == "__main__":
    unittest.main()
