#!/usr/bin/env python3
"""Executable launcher/CI controls with owned synthetic SDK and Gradle children."""
import array
import ctypes
import fcntl
import signal
import socket
import time
import importlib.util
import json
import os
from pathlib import Path
import selectors
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import test_android_native_tools as fixtures

ROOT = Path(__file__).resolve().parents[1]


def load_launcher(path):
    spec = importlib.util.spec_from_file_location("launcher_control", path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class GradleLauncherTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="android-launcher-", dir=os.environ.get("TMPDIR"))
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        self.repo = self.base / "checkout"
        self.scripts = self.repo / "scripts"
        self.scripts.mkdir(parents=True)
        (self.repo / "android").mkdir()
        for name in ("run-android-gradle.py", "android-native-tools.py", "ci-inner.sh",
                     "assert-android-test-results.sh", "assert_android_test_results.py"):
            shutil.copy2(ROOT / "scripts" / name, self.scripts / name)
        self.home = self.base / "home"
        self.packages = fixtures.NativeToolDiscoveryTests().package(self.home / ".local/share/checknetwork-android/sdk")
        self.evidence = self.base / "evidence"
        self.env = dict(os.environ, HOME=str(self.home), TMPDIR=str(self.base),
                        CI_EVIDENCE_DIR=str(self.evidence), PYTHONDONTWRITEBYTECODE="1")
        for key in ("ANDROID_HOME", "ANDROID_SDK_ROOT", "ANDROID_NDK_HOME", "ANDROID_NDK_ROOT",
                    "ANDROID_CMAKE_HOME", "ANDROID_GRADLE_LOCK"):
            self.env.pop(key, None)
        self.launch = [sys.executable, str(self.scripts / "run-android-gradle.py")]
        self.lock = self.repo / "android/.gradle/checknetwork-gate.lock"
        self.results = self.repo / "android/app/build/test-results"

    def stub(self, body):
        path = self.repo / "android/gradlew"
        path.write_text(f"#!{sys.executable}\n" + body)
        path.chmod(0o755)

    def begin(self, args=(), env=None, command=None):
        child = subprocess.Popen(command or [*self.launch, *args], cwd=self.repo,
                                 env=env or self.env, stdin=subprocess.PIPE,
                                 stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        def cleanup():
            if child.poll() is None:
                child.kill()
            child.communicate(timeout=10)
        self.addCleanup(cleanup)
        return child

    def ready(self, child, timeout=10.0):
        with selectors.DefaultSelector() as selector:
            selector.register(child.stdout, selectors.EVENT_READ)
            if not selector.select(timeout):
                return False
        line = child.stdout.readline()
        self.assertEqual(line, "READY\n")
        return True

    def finish(self, child, code=0):
        out, err = child.communicate("\n", timeout=20)
        self.assertEqual(child.returncode, code, out + err)
        return out, err

    def test_stable_checkout_lock_across_tempdirs_aliases_and_overrides(self):
        self.stub('import sys\nprint("READY", flush=True)\nassert sys.stdin.readline() == "\\n"\n')
        alias = self.base / "alias"
        alias.symlink_to(self.repo, target_is_directory=True)
        for case in ("same-tmpdir", "different-tmpdir", "checkout-alias", "different-overrides"):
            with self.subTest(case=case):
                tmp = self.base / case
                tmp.mkdir()
                env_a = dict(self.env)
                env_b = dict(self.env, TMPDIR=str(tmp) if case != "same-tmpdir" else self.env["TMPDIR"])
                if case == "different-overrides":
                    env_a["ANDROID_GRADLE_LOCK"] = str(self.base / "extra-a.lock")
                    env_b["ANDROID_GRADLE_LOCK"] = str(self.base / "extra-b.lock")
                a = self.begin(env=env_a)
                self.assertTrue(self.ready(a))
                command = [sys.executable, str(alias / "scripts/run-android-gradle.py")] if case == "checkout-alias" else None
                b = self.begin(env=env_b, command=command)
                self.assertFalse(self.ready(b, 0.4), "second Gradle entered before checkout lock released")
                self.finish(a)
                self.assertTrue(self.ready(b))
                self.finish(b)
        with self.lock.open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def seed(self):
        for variant in ("testDebugUnitTest", "testReleaseUnitTest"):
            path = self.results / variant / "TEST-previous.xml"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('<testsuite name="previous"/>')

    def result_stub(self):
        self.stub('''import os, sys
from pathlib import Path
root = Path("app/build/test-results")
if any("UnitTest" in arg for arg in sys.argv):
    assert not (root / "testDebugUnitTest").exists()
    assert not (root / "testReleaseUnitTest").exists()
    mode = os.environ.get("RESULT_MODE", "success")
    variants = [] if mode == "empty" else ["testDebugUnitTest"] if mode == "missingrelease" else ["testDebugUnitTest", "testReleaseUnitTest"]
    for variant in variants:
        cls = "com.checknetwork.app." + ("Debug" if variant == "testDebugUnitTest" else "Release") + "NetworkSecurityContractTest"
        xml = root / variant / ("TEST-" + cls + ".xml")
        xml.parent.mkdir(parents=True, exist_ok=True)
        xml.write_text('<testsuite name="'+cls+'" tests="1" failures="0" errors="0"><testcase classname="'+cls+'" name="fresh"/></testsuite>')
raise SystemExit(int(os.environ.get("GRADLE_EXIT", "0")))
''')

    def prepare_ci(self):
        self.seed()
        self.result_stub()
        bin_dir = self.base / "bin"
        bin_dir.mkdir()
        for name in ("go", "npm", "make"):
            path = bin_dir / name
            path.write_text("#!/bin/sh\nexit 0\n")
            path.chmod(0o755)
        for name in ("verify-android-wrapper.sh", "test-android-env-bootstrap.sh", "verify-android-env.sh"):
            path = self.scripts / name
            path.write_text("#!/bin/sh\n" + ('touch preflight-reached\n' if name == "verify-android-env.sh" else '') + "exit 0\n")
            path.chmod(0o755)
        return dict(self.env, PATH=str(bin_dir) + os.pathsep + self.env["PATH"])

    def test_ci_entry_blocks_before_deletion_and_retains_evidence(self):
        env = self.prepare_ci()
        self.lock.parent.mkdir(parents=True)
        with self.lock.open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            child = self.begin(command=["sh", str(self.scripts / "ci-inner.sh")], env=env)
            with self.assertRaises(subprocess.TimeoutExpired, msg="CI bypassed held checkout lock"):
                child.communicate(timeout=1)
            self.assertTrue((self.repo / "preflight-reached").exists())
            self.assertEqual(len(list(self.results.glob("*/TEST-previous.xml"))), 2)
            self.assertEqual(list(self.evidence.glob("android-gradle-*")), [])
        out, err = child.communicate(timeout=20)
        self.assertEqual(child.returncode, 0, out + err)
        before = list(self.evidence.glob("android-gradle-*/before/*/TEST-previous.xml"))
        self.assertEqual(len(before), 2)
        self.assertTrue(all('previous' in path.read_text() for path in before))
        self.assertTrue(list(self.evidence.glob("android-gradle-*/after/*/TEST-*.xml")))

    def test_ci_default_evidence_is_exported_and_retained(self):
        env = self.prepare_ci()
        env.pop("CI_EVIDENCE_DIR")
        child = self.begin(command=["sh", str(self.scripts / "ci-inner.sh")], env=env)
        self.finish(child)
        roots = list(self.base.glob("checknetwork-ci-inner.*"))
        self.assertEqual(len(roots), 1, "CI removed its own failure/success evidence")
        self.assertEqual(len(list(roots[0].glob("android-gradle-*"))), 3)

    def test_test_gate_controls_archive_before_and_after_under_lock(self):
        self.result_stub()
        module = load_launcher(self.scripts / "run-android-gradle.py")
        original_copy = shutil.copy2
        copies = []
        def checked_copy(src, dst, *args, **kwargs):
            with self.lock.open("a") as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            copies.append(Path(dst))
            return original_copy(src, dst, *args, **kwargs)
        for mode, gradle_code, expected in (("success", 0, 0), ("empty", 0, 1),
                                            ("missingrelease", 0, 1), ("success", 17, 17)):
            with self.subTest(mode=mode, gradle_code=gradle_code):
                shutil.rmtree(self.results, ignore_errors=True)
                self.seed()
                root = self.evidence / (mode + str(gradle_code))
                env = dict(self.env, RESULT_MODE=mode, GRADLE_EXIT=str(gradle_code), CI_EVIDENCE_DIR=str(root))
                with patch.dict(os.environ, env, clear=True), patch.object(sys, "argv", [*self.launch[1:], "--test-gate", ":app:testDebugUnitTest", ":app:testReleaseUnitTest"]), patch.object(module.shutil, "copy2", side_effect=checked_copy):
                    code = module.main()
                self.assertEqual(code, expected)
                archives = list(root.glob("android-gradle-*"))
                self.assertEqual(len(archives), 1)
                before = list((archives[0] / "before").glob("**/*.xml"))
                after = list((archives[0] / "after").glob("**/*.xml"))
                self.assertEqual(len(before), 2)
                self.assertTrue(all("previous" in p.read_text() for p in before))
                self.assertEqual(len(after), 0 if mode == "empty" else 1 if mode == "missingrelease" else 2)
                self.assertTrue(all("fresh" in p.read_text() for p in after))
                with self.lock.open("a") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.assertTrue(any("before" in path.parts for path in copies))
        self.assertTrue(any("after" in path.parts for path in copies))

    def test_archival_failure_preserves_gradle_exit_and_records_receipt(self):
        self.result_stub()
        module = load_launcher(self.scripts / "run-android-gradle.py")
        original_archive = module.archive_xml
        for stage, gradle_code in (("before", 0), ("after", 17), ("after", 0)):
            with self.subTest(stage=stage, gradle_code=gradle_code):
                shutil.rmtree(self.results, ignore_errors=True)
                self.seed()
                root = self.evidence / (stage + str(gradle_code))
                env = dict(self.env, GRADLE_EXIT=str(gradle_code), CI_EVIDENCE_DIR=str(root))
                fired = []
                def archive(destination, *, stage=stage, fired=fired):
                    if destination.name == stage:
                        fired.append(stage)
                        raise OSError("synthetic archive storage failure")
                    return original_archive(destination)
                with patch.dict(os.environ, env, clear=True), patch.object(sys, "argv", [*self.launch[1:], "--test-gate", ":app:testDebugUnitTest", ":app:testReleaseUnitTest"]), patch.object(module, "archive_xml", side_effect=archive):
                    code = module.main()
                self.assertEqual(fired, [stage])
                self.assertEqual(code, 17 if gradle_code == 17 else 1)
                receipts = list(root.glob("android-gradle-*/receipt.json"))
                self.assertEqual(len(receipts), 1)
                receipt = json.loads(receipts[0].read_text())
                self.assertEqual(receipt["gradle_exit"], None if stage == "before" else gradle_code)
                self.assertEqual(receipt["exit_code"], code)
                self.assertIn("synthetic archive storage failure", str(receipt["errors"]))
                if stage == "before":
                    self.assertEqual(len(list(self.results.glob("*/TEST-previous.xml"))), 2)
                with self.lock.open("a") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_local_properties_native_paths_match_launcher_and_make_preflight(self):
        tools = self.base / "custom native tools"
        shutil.move(str(self.home / ".local/share/checknetwork-android/sdk"), tools)
        paths = {"ndk": tools / "ndk/27.2.12479018", "cmake": tools / "cmake/3.22.1"}
        shutil.copy2(ROOT / "Makefile", self.repo / "Makefile")
        shutil.copy2(ROOT / "scripts/verify-android-env.sh", self.scripts / "verify-android-env.sh")
        jdk = self.base / "jdk"
        java = jdk / "bin/java"
        java.parent.mkdir(parents=True)
        java.write_text('#!/bin/sh\nprintf \'openjdk version "17.0.99"\\n\' >&2\n')
        java.chmod(0o755)
        sdk = self.base / "platform-sdk"
        jar = sdk / "platforms/android-37.0/android.jar"
        jar.parent.mkdir(parents=True)
        jar.touch()
        aapt = sdk / "build-tools/36.0.0/aapt2"
        aapt.parent.mkdir(parents=True)
        aapt.write_text('#!/bin/sh\nexit 0\n')
        aapt.chmod(0o755)
        env = dict(self.env, JAVA_HOME=str(jdk), ANDROID_HOME=str(sdk))
        entered = self.base / "gradle-entered"
        self.stub('import os\nfrom pathlib import Path\n' +
                  f'assert os.environ["PATH"].split(os.pathsep)[0] == {str(paths["cmake"] / "bin")!r}\n' +
                  f'Path({str(entered)!r}).touch()\n')
        properties = self.repo / "android/local.properties"
        for case in ("valid", "empty", "invalid", "conflicting"):
            with self.subTest(case=case):
                ndk = str(paths["ndk"])
                if case == "empty":
                    ndk = ""
                if case == "invalid":
                    ndk = str(self.base / "missing")
                properties.write_text("ndk.dir=" + ndk + "\ncmake.dir=" + str(paths["cmake"]) + "\n")
                case_env = dict(env)
                if case == "conflicting":
                    other = fixtures.NativeToolDiscoveryTests().package(self.base / "other")
                    case_env["ANDROID_NDK_HOME"] = other["ndk"]
                for command in (self.launch + ["--offline", ":app:hostNativeTest"],
                                ["make", "--no-print-directory", "android-env"]):
                    entered.unlink(missing_ok=True)
                    result = subprocess.run(command, cwd=self.repo, env=case_env, capture_output=True, text=True, timeout=20)
                    if case == "valid":
                        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
                    else:
                        self.assertNotEqual(result.returncode, 0, result.stdout)
                        self.assertFalse(entered.exists())
                        self.assertIn("invalid", result.stderr)

    def test_archive_failure_exit_codes_through_executable_entrypoint(self):
        self.result_stub()
        driver = self.base / "fault-driver.py"
        driver.write_text('''import importlib.util, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location("launcher", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sys.argv = sys.argv[1:]
original = module.archive_xml
def archive(destination):
    if destination.name == "after":
        Path(os.environ["FAULT_FIRED"]).touch()
        raise OSError("synthetic executable archive failure")
    return original(destination)
module.archive_xml = archive
sys.exit(module.main())
''')
        for status in (17, 0):
            with self.subTest(gradle_exit=status):
                shutil.rmtree(self.results, ignore_errors=True)
                self.seed()
                root = self.evidence / str(status)
                fired = self.base / ("fired-" + str(status))
                result = subprocess.run([sys.executable, str(driver), *self.launch[1:], "--test-gate",
                                         ":app:testDebugUnitTest", ":app:testReleaseUnitTest"],
                                        env=dict(self.env, GRADLE_EXIT=str(status), CI_EVIDENCE_DIR=str(root),
                                                 FAULT_FIRED=str(fired)), capture_output=True, text=True, timeout=20)
                self.assertTrue(fired.exists())
                self.assertEqual(result.returncode, status or 1, result.stderr + result.stdout)
                receipts = list(root.glob("android-gradle-*/receipt.json"))
                self.assertEqual(len(receipts), 1)
                receipt = json.loads(receipts[0].read_text())
                self.assertEqual(receipt["gradle_exit"], status)
                self.assertEqual(receipt["exit_code"], status or 1)
                self.assertFalse(receipt["after_archived"])

    def test_signal_during_archive_preserves_prior_failure_and_locks(self):
        self.result_stub()
        driver = self.base / 'archive-signal-driver.py'
        driver.write_text('''import fcntl, importlib.util, json, os, signal, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('launcher', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sys.argv = sys.argv[1:]
original = module.archive_xml
def archive(destination):
    if destination.name == 'after':
        for path in (module.ROOT / 'android/.gradle/checknetwork-gate.lock', Path(os.environ['ANDROID_GRADLE_LOCK'])):
            with path.open('a') as lock:
                try:
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    pass
                else:
                    raise AssertionError('archival outside lock')
        Path(os.environ['FIRED']).touch()
        os.kill(os.getpid(), int(os.environ['TEST_SIGNAL']))
        if os.environ['ARCHIVE_FAIL'] == '1':
            raise OSError('synthetic archive after signal')
    return original(destination)
module.archive_xml = archive
sys.exit(module.main())
''')
        for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            for status in (0, 17):
                for fail in (False, True):
                    with self.subTest(signal=signum, prior=status, archive_failure=fail):
                        root = self.base / f'archive-{signum}-{status}-{fail}'
                        root.mkdir()
                        fired = root / 'fired'
                        env = dict(self.env, CI_EVIDENCE_DIR=str(root / 'evidence'),
                                   ANDROID_GRADLE_LOCK=str(root / 'compat.lock'),
                                   GRADLE_EXIT=str(status), TEST_SIGNAL=str(int(signum)),
                                   ARCHIVE_FAIL=str(int(fail)), FIRED=str(fired))
                        result = subprocess.run([sys.executable, str(driver), *self.launch[1:]],
                                                env=env, capture_output=True, text=True, timeout=10)
                        self.assertTrue(fired.exists())
                        self.assertEqual(result.returncode, status or 128 + signum, result.stderr + result.stdout)
                        paths = list((root / 'evidence').glob('*/receipt.json'))
                        self.assertEqual(len(paths), 1)
                        receipt = json.loads(paths[0].read_text())
                        self.assertEqual(receipt.get('signal'), signum)
                        self.assertEqual(receipt['gradle_exit'], status)
                        self.assertEqual(receipt['exit_code'], status or 128 + signum)
                        self.assertEqual(receipt['after_archived'], not fail)
                        self.assertEqual(bool(receipt['errors']), fail)

    def test_spawn_failure_still_archives_and_releases_locks(self):
        self.seed()
        # Missing executable: real OS spawn failure, not a fake child status.
        result = subprocess.run(self.launch, env=self.env, capture_output=True, text=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        paths = list(self.evidence.glob('*/receipt.json'))
        self.assertEqual(len(paths), 1)
        receipt = json.loads(paths[0].read_text())
        self.assertTrue(receipt['before_archived'])
        self.assertTrue(receipt['after_archived'])
        self.assertNotEqual(receipt['exit_code'], 0)
        self.assertIsNone(receipt['gradle_exit'])
        self.assertTrue(receipt['errors'], 'OS spawn failure must remain in the receipt')
        with self.lock.open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_command_owner_does_not_import_caller_startup_hooks(self):
        self.stub('raise SystemExit(0)\n')
        hooks = self.base / 'startup-hooks'
        hooks.mkdir()
        marker = self.base / 'foreign-startup-reached'
        (hooks / 'sitecustomize.py').write_text(
            "import os, sys\nfrom pathlib import Path\n"
            "if '--owned-command' in sys.argv:\n"
            "    Path(os.environ['FOREIGN_STARTUP_MARKER']).touch()\n")
        result = subprocess.run(self.launch, env=dict(self.env, PYTHONPATH=str(hooks),
                                FOREIGN_STARTUP_MARKER=str(marker)), capture_output=True,
                                text=True, timeout=10)
        self.assertEqual(result.returncode, 0, result.stderr + result.stdout)
        self.assertFalse(marker.exists(), 'exclusive owner imported caller startup effects')

    def test_missing_retirement_ack_retains_locks_fail_closed(self):
        self.stub('raise SystemExit(0)\n')
        driver = self.base / 'owner-crash-driver.py'
        fired = self.base / 'owner-crash-fired'
        driver.write_text('''import importlib.util, os, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('launcher', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sys.argv = sys.argv[1:]
original = module.subprocess.Popen
def spawn(args, *a, **kw):
    if '--owned-command' in args:
        Path(os.environ['FIRED']).touch()
        # No workload is created in this synthetic owner-crash control, so
        # forcibly retiring the blocked launcher in the fixture is safe.
        args = [sys.executable, '-c', 'raise SystemExit(3)']
    return original(args, *a, **kw)
module.subprocess.Popen = spawn
class BrokenDiagnostic:
    def write(self, _text):
        Path(os.environ['FIRED'] + '.diagnostic').touch()
        raise OSError('synthetic diagnostic storage failure')
    def flush(self):
        pass
sys.stderr = BrokenDiagnostic()
sys.exit(module.main())
''')
        env = dict(self.env, FIRED=str(fired), ANDROID_GRADLE_LOCK=str(self.base / 'compat.lock'))
        child = self.begin(command=[sys.executable, str(driver), *self.launch[1:]], env=env)
        with self.assertRaises(subprocess.TimeoutExpired):
            child.communicate(timeout=1)
        self.assertTrue(fired.exists())
        self.assertTrue(Path(str(fired) + '.diagnostic').exists())
        for path in (self.lock, self.base / 'compat.lock'):
            with path.open('a') as lock:
                with self.assertRaises(BlockingIOError):
                    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        self.assertFalse(list(self.evidence.glob('*/receipt.json')))

    def test_signal_retires_owned_writers_before_unlock_and_receipt(self):
        for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            with self.subTest(signal=signum):
                self.signal_case(signum)

    def test_signal_at_spawn_registration_retires_before_unlock(self):
        for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            with self.subTest(signal=signum):
                self.signal_case(signum, phase='spawn')

    def test_signal_after_failed_root_preserves_failure_while_retiring_daemon(self):
        for signum, status in ((signal.SIGTERM, 17), (signal.SIGHUP, 143)):
            with self.subTest(signal=signum, status=status):
                self.signal_case(signum, phase='completed-failure', first_status=status)

    def test_stubborn_owned_process_group_is_killed_before_unlock(self):
        self.signal_case(signal.SIGTERM, phase='group')

    def test_signal_during_validation_retires_before_unlock(self):
        for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            with self.subTest(signal=signum):
                self.signal_case(signum, phase='validation')

    def signal_case(self, signum, phase='build', first_status=17):
        # An independent backstop receives ORIGINAL self-pidfds, not PID-name
        # lookups. The fixture is a subreaper only to retire failed-RED orphans.
        libc = ctypes.CDLL(None, use_errno=True)
        prior = ctypes.c_int()
        self.assertEqual(libc.prctl(37, ctypes.byref(prior), 0, 0, 0), 0)
        self.assertEqual(libc.prctl(36, 1, 0, 0, 0), 0)
        area = self.base / str(signum)
        area.mkdir()
        endpoint = area / 'custody.sock'
        listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        processes, handles = [], []
        try:
            listener.bind(str(endpoint))
            listener.listen(4)
            listener.settimeout(8)
            self.seed()
            self.stub('''import array, os, signal, socket, subprocess, sys, time
from pathlib import Path
area = Path(os.environ['SIGNAL_AREA'])
def custody(role):
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as channel:
        channel.connect(str(area / 'custody.sock'))
        fd = os.pidfd_open(os.getpid())
        try:
            channel.sendmsg([f'{role} {os.getpid()}'.encode()], [(socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array('i', [fd]))])
        finally:
            os.close(fd)
        assert channel.recv(1) == b'G'
if os.environ.get('SECOND'):
    (area / 'second-entered').touch()
    raise SystemExit(0)
if '--descendant' in sys.argv:
    if os.environ['TEST_PHASE'] != 'group':
        os.setsid()  # Model a detached single-use daemon, not only a shared PGID.
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    custody('descendant')
    xml = Path(os.environ['SIGNAL_RESULTS']) / 'testDebugUnitTest/TEST-signal.xml'
    xml.parent.mkdir(parents=True, exist_ok=True)
    xml.write_text('<testsuite name="owned-writer"/>')
    (area / 'descendant-ready').touch()
    while True:
        (area / 'descendant-writing').write_text(str(time.monotonic()))
        time.sleep(.02)
stop = False
def term(*_):
    global stop
    stop = True
signal.signal(signal.SIGTERM, term)
custody('writer')
(area / 'writer-ready').touch()
while not stop and not (area / 'make-descendant').exists():
    time.sleep(.01)
# Deliberately fork AFTER shutdown starts (or after RED fallback trigger).
# Preserve ignore through exec, so group TERM cannot kill the descendant in
# its interpreter-startup interval before it establishes its own session.
signal.signal(signal.SIGTERM, signal.SIG_IGN)
child = subprocess.Popen([sys.executable, __file__, '--descendant'])
while not (area / 'descendant-ready').exists():
    time.sleep(.01)
if os.environ['TEST_PHASE'] == 'completed-failure':
    raise SystemExit(int(os.environ['FIRST_STATUS']))
while not (area / 'release-writer').exists():
    time.sleep(.01)
raise SystemExit(0)
''')
            command = self.launch
            if phase == 'validation':
                shutil.copy2(self.repo / 'android/gradlew', self.scripts / 'assert-android-test-results.sh')
                self.stub('raise SystemExit(0)\n')
                command = [*self.launch, '--test-gate']
            if phase == 'spawn':
                driver = area / 'spawn-driver.py'
                driver.write_text('''import importlib.util, os, signal, sys, time
from pathlib import Path
spec = importlib.util.spec_from_file_location('launcher', sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
sys.argv = sys.argv[1:]
original = module.subprocess.Popen
def spawn(args, *a, **kw):
    child = original(args, *a, **kw)
    if '--owned-command' in args or str(args[0]).endswith('/gradlew'):
        area = Path(os.environ['SIGNAL_AREA'])
        # Real native spawn succeeded, but no handle returned to the caller yet.
        while not (area / 'writer-ready').exists():
            time.sleep(.01)
        (area / 'boundary-fired').touch()
        os.kill(os.getpid(), int(os.environ['TEST_SIGNAL']))
    return child
module.subprocess.Popen = spawn
sys.exit(module.main())
''')
                command = [sys.executable, str(driver), *self.launch[1:]]
            env = dict(self.env, SIGNAL_AREA=str(area), TEST_PHASE=phase, CI_EVIDENCE_DIR=str(area / 'evidence'),
                       SIGNAL_RESULTS=str(self.results), FIRST_STATUS=str(first_status), TEST_SIGNAL=str(int(signum)),
                       ANDROID_GRADLE_LOCK=str(area / 'compat.lock'))
            sentinel = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
            processes.append(sentinel)
            first = subprocess.Popen(command, env=env, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, start_new_session=True)
            processes.append(first)

            def take_handle(expected):
                with listener.accept()[0] as channel:
                    data, ancillary, _, _ = channel.recvmsg(128, socket.CMSG_SPACE(4))
                    fds = array.array('i')
                    for level, kind, value in ancillary:
                        if level == socket.SOL_SOCKET and kind == socket.SCM_RIGHTS:
                            fds.frombytes(value[:len(value) - len(value) % fds.itemsize])
                    # Register before assertions or GO: even a bad receipt is owned.
                    handles.extend((fd, int(data.split()[1])) for fd in fds)
                    self.assertEqual(len(fds), 1)
                    self.assertEqual(data.split()[0].decode(), expected)
                    channel.sendall(b'G')

            def wait_file(path):
                until = time.monotonic() + 8
                while not path.exists() and time.monotonic() < until:
                    time.sleep(.01)
                self.assertTrue(path.exists(), str(path))

            take_handle('writer')
            wait_file(area / 'writer-ready')
            if phase == 'spawn':
                wait_file(area / 'boundary-fired')
            elif phase != 'completed-failure':
                first.send_signal(signum)
            # On the unchanged launcher there is no forwarding. Still acquire
            # and contain the delayed descendant so the RED never leaks it.
            (area / 'make-descendant').touch()
            take_handle('descendant')
            wait_file(area / 'descendant-ready')
            if phase == 'completed-failure':
                with selectors.DefaultSelector() as ready:
                    ready.register(handles[0][0], selectors.EVENT_READ)
                    self.assertTrue(ready.select(5), 'first root never exited')
                first.send_signal(signum)
            second_command = [*self.launch, '--test-gate'] if phase == 'validation' else self.launch
            second = subprocess.Popen(second_command, env=dict(env, SECOND='1'),
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            processes.append(second)
            time.sleep(.25)
            blocked = not (area / 'second-entered').exists()
            lock_held = []
            for path in (self.lock, area / 'compat.lock'):
                with path.open('a') as lock:
                    try:
                        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                        lock_held.append(False)
                    except BlockingIOError:
                        lock_held.append(True)
            early_receipts = list((area / 'evidence').glob('*/receipt.json'))
            if phase != 'group':
                (area / 'release-writer').touch()
            first.wait(timeout=10)
            second.wait(timeout=10)
            with selectors.DefaultSelector() as ready:
                for fd, _ in handles:
                    ready.register(fd, selectors.EVENT_READ)
                retired = len(ready.select(0)) == len(handles)
            receipts = [json.loads(p.read_text()) for p in (area / 'evidence').glob('*/receipt.json')]
            observations = getattr(self, 'signal_observations', [])
            self.signal_observations = observations
            observations.append({'phase': phase, 'signal': int(signum), 'blocked': blocked,
                                 'locks_held': lock_held, 'early_receipts': len(early_receipts),
                                 'retired_before_rescue': retired,
                                 'reaped_before_rescue': all(not Path(f'/proc/{pid}').exists() for _, pid in handles),
                                 'sentinel_alive': sentinel.poll() is None,
                                 'first_exit': first.returncode, 'second_exit': second.returncode,
                                 'receipts': receipts})
            self.assertTrue(blocked, 'second invocation entered while first owned writers survived')
            self.assertEqual(lock_held, [True, True], 'canonical/compat lock released before retirement')
            self.assertEqual(early_receipts, [], 'receipt published before quiescence')
            self.assertTrue(retired, 'owned writer/daemon alive before fixture rescue')
            self.assertTrue(all(not Path(f'/proc/{pid}').exists() for _, pid in handles), 'writers not reaped')
            self.assertIsNone(sentinel.poll(), 'outside sentinel was touched')
            self.assertEqual(first.returncode, first_status if phase == 'completed-failure' else 128 + signum)
            self.assertEqual(second.returncode, 0)
            self.assertEqual(len(receipts), 2)
            failed = [r for r in receipts if r['exit_code'] != 0]
            self.assertEqual(len(failed), 1)
            self.assertEqual(failed[0]['signal'], signum)
            self.assertTrue(failed[0]['after_archived'])
            archived = [p.parent for p in (area / 'evidence').glob('*/receipt.json')
                        if json.loads(p.read_text())['exit_code'] != 0][0]
            self.assertEqual((archived / 'after/testDebugUnitTest/TEST-signal.xml').read_text(),
                             '<testsuite name="owned-writer"/>')
            self.assertEqual(len(list((archived / 'before').glob('*/TEST-previous.xml'))), 2)
        finally:
            # Backstop signals ONLY self-transferred pidfds or original Popen
            # children. Never signal a possibly reaped PGID or a scanned PID.
            for fd, _ in handles:
                try:
                    signal.pidfd_send_signal(fd, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            for process in reversed(processes):
                if process.poll() is None:
                    process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=8)
            for fd, pid in handles:
                try:
                    os.waitpid(pid, 0)
                except ChildProcessError:
                    pass
                os.close(fd)
            listener.close()
            self.assertEqual(libc.prctl(36, prior.value, 0, 0, 0), 0)

    def test_empty_lock_override_fails_and_canonical_alias_does_not_deadlock(self):
        self.stub("raise SystemExit(0)\n")
        self.lock.parent.mkdir(parents=True)
        self.lock.touch()
        alias = self.base / "lock-alias"
        alias.symlink_to(self.lock)
        hardlink = self.base / "lock-hardlink"
        os.link(self.lock, hardlink)
        for value, expected in (("", 1), (str(alias), 0), (str(hardlink), 0)):
            with self.subTest(value=value):
                result = subprocess.run(self.launch, env=dict(self.env, ANDROID_GRADLE_LOCK=value),
                                        capture_output=True, text=True, timeout=10)
                self.assertEqual(result.returncode, expected, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
