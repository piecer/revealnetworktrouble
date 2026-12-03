#!/usr/bin/env python3
"""Synthetic installed-package controls, not native execution evidence."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
HELPER = ROOT / "scripts/android-native-tools.py"


class NativeToolDiscoveryTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="android-native-tools-", dir=os.environ.get("TMPDIR"))
        self.addCleanup(self.tmp.cleanup)
        self.home = Path(self.tmp.name)
        self.standard = self.home / "Android/Sdk"
        self.managed = self.home / ".local/share/checknetwork-android/sdk"
        self.env = dict(os.environ, HOME=str(self.home))
        for key in ("ANDROID_HOME", "ANDROID_SDK_ROOT", "ANDROID_NDK_HOME", "ANDROID_NDK_ROOT", "ANDROID_CMAKE_HOME"):
            self.env.pop(key, None)

    def package(self, sdk):
        ndk = sdk / "ndk/27.2.12479018"
        cmake = sdk / "cmake/3.22.1"
        files = {
            ndk / "source.properties": "Pkg.Revision = 27.2.12479018\n",
            ndk / "build/cmake/android.toolchain.cmake": "# synthetic fixture\n",
            ndk / "toolchains/llvm/prebuilt/linux-x86_64/bin/clang": "#!/bin/sh\nexit 0\n",
            cmake / "bin/cmake": "#!/bin/sh\nprintf 'cmake version 3.22.1-g37088a8\\n'\n",
            cmake / "bin/ctest": "#!/bin/sh\nexit 0\n",
            cmake / "bin/ninja": "#!/bin/sh\nexit 0\n",
        }
        for path, body in files.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(body)
            path.chmod(0o755)
        return {"ndk": str(ndk), "cmake": str(cmake)}

    def run_helper(self, *args, **env):
        return subprocess.run([sys.executable, str(HELPER), *args],
                              env=dict(self.env, **env), capture_output=True, text=True)

    def test_managed_discovery_with_platform_only_standard_sdk(self):
        expected = self.package(self.managed)
        self.standard.mkdir(parents=True)
        result = self.run_helper("--sdk", str(self.standard))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), expected)

    def test_standard_side_by_side_precedes_managed(self):
        self.package(self.managed)
        expected = self.package(self.standard)
        result = self.run_helper()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), expected)

    def test_missing_packages_fail_without_installing(self):
        result = self.run_helper()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing installed ndk 27.2.12479018", result.stderr)
        self.assertEqual(list(self.home.iterdir()), [])

    def test_explicit_invalid_and_empty_overrides_never_fall_back(self):
        self.package(self.managed)
        for key in ("ANDROID_NDK_HOME", "ANDROID_NDK_ROOT", "ANDROID_CMAKE_HOME"):
            for value in ("", str(self.home / "missing")):
                with self.subTest(key=key, value=value):
                    result = self.run_helper(**{key: value})
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(f"invalid {key}", result.stderr)

    def test_explicit_valid_overrides_win_and_conflicts_fail(self):
        self.package(self.managed)
        selected = self.package(self.home / "custom tools")
        result = self.run_helper(ANDROID_NDK_HOME=selected["ndk"], ANDROID_CMAKE_HOME=selected["cmake"])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), selected)
        result = self.run_helper(ANDROID_NDK_HOME=selected["ndk"],
                                 ANDROID_NDK_ROOT=str(self.managed / "ndk/27.2.12479018"))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("conflicting native overrides", result.stderr)

    def test_local_properties_explicit_paths_fail_closed(self):
        self.package(self.managed)
        for name in ("ndk", "cmake"):
            for value in ("", str(self.home / "missing")):
                result = self.run_helper("--" + name, value)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"invalid {name}.dir", result.stderr)

    def test_wrong_ndk_revision_and_missing_compiler_fail(self):
        selected = self.package(self.managed)
        ndk = Path(selected["ndk"])
        (ndk / "source.properties").write_text("Pkg.Revision = 28.0.0\n")
        result = self.run_helper(ANDROID_NDK_HOME=str(ndk))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("27.2.12479018", result.stderr)
        (ndk / "source.properties").write_text("Pkg.Revision = 27.2.12479018\n")
        (ndk / "toolchains/llvm/prebuilt/linux-x86_64/bin/clang").unlink()
        result = self.run_helper(ANDROID_NDK_HOME=str(ndk))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing NDK clang", result.stderr)

    def test_gradle_launcher_locks_and_archives_even_failed_tests(self):
        self.package(self.managed)
        checkout = self.home / "checkout"
        scripts = checkout / "scripts"
        scripts.mkdir(parents=True)
        for name in ("android-native-tools.py", "run-android-gradle.py"):
            shutil.copy2(ROOT / "scripts" / name, scripts / name)
        android = checkout / "android"
        android.mkdir()
        gradlew = android / "gradlew"
        gradlew.write_text(f"#!{sys.executable}\n" + '''import fcntl, os
from pathlib import Path
with open(os.environ["ANDROID_GRADLE_LOCK"], "a") as lock:
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        pass
    else:
        raise SystemExit("launcher did not hold shared lock")
expected = str(Path.home() / ".local/share/checknetwork-android/sdk/cmake/3.22.1/bin")
assert os.environ["PATH"].split(os.pathsep)[0] == expected
xml = Path("app/build/test-results/testDebugUnitTest/TEST-synthetic.xml")
xml.parent.mkdir(parents=True, exist_ok=True)
xml.write_text('<testsuite tests="1" failures="1"/>')
raise SystemExit(17)
''')
        gradlew.chmod(0o755)
        evidence = self.home / "receipts"
        lock_path = self.home / "gradle.lock"
        result = subprocess.run([sys.executable, str(scripts / "run-android-gradle.py"), "--offline", ":app:testDebugUnitTest"],
                                env=dict(self.env, CI_EVIDENCE_DIR=str(evidence), ANDROID_GRADLE_LOCK=str(lock_path)),
                                capture_output=True, text=True)
        self.assertEqual(result.returncode, 17, result.stderr + result.stdout)
        archives = list(evidence.glob("android-gradle-*/after/testDebugUnitTest/TEST-synthetic.xml"))
        self.assertEqual(len(archives), 1)
        self.assertEqual(archives[0].read_text(), '<testsuite tests="1" failures="1"/>')
        import fcntl
        with lock_path.open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_wrong_cmake_and_missing_ninja_fail(self):
        selected = self.package(self.managed)
        cmake = Path(selected["cmake"])
        (cmake / "bin/cmake").write_text("#!/bin/sh\nprintf 'cmake version 3.22.10\\n'\n")
        result = self.run_helper(ANDROID_CMAKE_HOME=str(cmake))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CMake 3.22.1 required", result.stderr)
        (cmake / "bin/ninja").unlink()
        result = self.run_helper(ANDROID_CMAKE_HOME=str(cmake))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("missing CMake package executable ninja", result.stderr)

    def test_properties_terminal_continuation_preserves_explicit_overrides(self):
        self.package(self.managed)
        selected = self.package(self.home / "explicit")
        properties = self.home / "eof.properties"
        for key in ("ndk", "cmake"):
            for ending in ("\\", "\\\n", "\\\r\n", "\\\r"):
                for value in ("", str(self.home / "missing")):
                    with self.subTest(key=key, ending=ending, value=value):
                        properties.write_bytes((key + ".dir=" + value + ending).encode("latin-1"))
                        result = self.run_helper("--local-properties", str(properties))
                        self.assertNotEqual(result.returncode, 0)
                        self.assertIn("invalid " + key + ".dir", result.stderr)
                with self.subTest(key=key, ending=ending, valid=True):
                    properties.write_bytes((key + ".dir=" + selected[key] + ending).encode("latin-1"))
                    result = self.run_helper("--local-properties", str(properties))
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual(json.loads(result.stdout)[key], selected[key])

    def test_properties_file_java_escapes_continuations_and_fail_closed(self):
        expected = self.package(self.home / "custom tools")
        properties = self.home / "owned.properties"
        ndk = expected["ndk"].replace(" ", r"\u0020")
        cmake = expected["cmake"].replace(" ", r"\ ")
        properties.write_text("# owned synthetic settings\nndk\\.dir : " + ndk +
                              "\ncmake.dir = \\\n  " + cmake + "\n", encoding="latin-1")
        result = self.run_helper("--local-properties", str(properties))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), expected)
        for key in ("ndk", "cmake"):
            for value in ("", str(self.home / "missing")):
                with self.subTest(key=key, value=value):
                    properties.write_text("\n".join(k + ".dir=" + (value if k == key else v) for k, v in expected.items()))
                    result = self.run_helper("--local-properties", str(properties))
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn("invalid " + key + ".dir", result.stderr)
        properties.write_text("ndk.dir=\\uXYZQ\n")
        result = self.run_helper("--local-properties", str(properties))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unicode escape", result.stderr)


if __name__ == "__main__":
    unittest.main()
