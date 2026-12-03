#!/usr/bin/env python3
"""Canonical Gradle launcher: installed native tools, shared lock, XML receipts."""
from contextlib import ExitStack
import ctypes
import fcntl
import json
import os
from pathlib import Path
import select
import shutil
import signal
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
STOP_SIGNALS = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
TERM_GRACE = 2.0


class Cancellation:
    """Latch, never raise: signals cannot split spawn from handle registration.

    Handlers stay installed through validation, archival and lock release. This
    is a Linux catchable-signal contract, NOT SIGKILL/crash safety. Neither JVM
    lock-FD inheritance nor survival of a killed cleanup owner is assumed.
    """

    def __init__(self):
        self.signum = None
        self.previous = {}

    def stop(self, signum, _frame):
        if self.signum is None:
            self.signum = signum

    def __enter__(self):
        for signum in STOP_SIGNALS:
            self.previous[signum] = signal.signal(signum, self.stop)
        return self

    def __exit__(self, *_):
        for signum, handler in self.previous.items():
            signal.signal(signum, handler)

    @property
    def code(self):
        return 128 + self.signum if self.signum is not None else 0


def owned_command(args, acknowledgment):
    """Child-exclusive Linux subreaper for ONE command, never a global daemon.

    This fresh interpreter has no foreign children, threads or waiters. Reset
    SIGCHLD before spawning (including inherited SIG_IGN/auto-reap policy).
    Only original unreaped child IDs grant signal authority. Orphaned JVMs
    remain our children even when they detach from the initial process group.
    """
    with Cancellation() as cancel:
        # Parent forwards cancellation only after this startup acknowledgment:
        # no signal can kill this interpreter before its cleanup handlers exist.
        os.write(acknowledgment, b"R")
        child = None
        error = None
        children_path = Path(f"/proc/self/task/{os.getpid()}/children")
        try:
            signal.signal(signal.SIGCHLD, signal.SIG_DFL)
            libc = ctypes.CDLL(None, use_errno=True)
            if libc.prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
                raise OSError(ctypes.get_errno(), "cannot establish build child ownership")
            children_path.read_text()  # fail before spawning if procfs is unavailable
            if cancel.signum is None:
                child = subprocess.Popen(args, start_new_session=True)
                while cancel.signum is None:
                    # WNOWAIT anchors the original PID/PGID until group cleanup
                    # finishes. Popen.poll()/wait() would revoke that authority.
                    if os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT):
                        break
                    time.sleep(.02)
        except OSError as exc:
            # Even worst-case JSON surrogate escaping fits in one PIPE_BUF.
            error = str(exc)[:256]
        finally:
            if child is not None:
                retire_command(child, children_path)
        # Only this post-retirement path grants the parent authority to unlock.
        # An unhandled cleanup error or owner crash produces NO acknowledgment.
        code = child.returncode if child is not None else 0
        if code <= 0:
            code = cancel.code or (code if code >= 0 else 128 - code)
        report = {"retired": True, "code": code, "error": error}
        os.write(acknowledgment, json.dumps(report).encode("utf-8"))
        return report


def retire_command(child, children_path):
    """TERM, bounded grace, KILL; reap the entire owned tree before returning.

    The original session leader is not reaped until our LAST group signal.
    Detached descendants are signalled only after kernel adoption as direct
    children, never by name, user, /proc census or a remembered reaped PGID.
    If the kernel cannot retire a killed process, retain custody (and locks),
    rather than turning a cleanup timeout into permission for another build.
    """
    def group_stop(signum):
        try:
            os.killpg(child.pid, signum)
        except ProcessLookupError:
            pass

    group_stop(signal.SIGTERM)
    deadline = time.monotonic() + TERM_GRACE
    while time.monotonic() < deadline:
        pids = [int(pid) for pid in children_path.read_text().split()]
        if all(os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)
               is not None for pid in pids):
            break
        time.sleep(.02)
    group_stop(signal.SIGKILL)  # leader is STILL unreaped, including on success
    child.wait()               # no further group signals after this point
    deadlines = {}
    while True:
        pids = [int(pid) for pid in children_path.read_text().split()]
        if not pids:
            # Confirm kernel retirement, not just an empty metadata snapshot.
            try:
                os.waitpid(-1, os.WNOHANG)
            except ChildProcessError:
                return
            continue
        for pid in pids:
            if os.waitid(os.P_PID, pid, os.WEXITED | os.WNOHANG | os.WNOWAIT):
                os.waitpid(pid, 0)
                deadlines.pop(pid, None)
                continue
            if pid not in deadlines:
                deadlines[pid] = time.monotonic() + TERM_GRACE
                os.kill(pid, signal.SIGTERM)
            elif time.monotonic() >= deadlines[pid]:
                os.kill(pid, signal.SIGKILL)
        time.sleep(.02)


def run_owned(args, cancel, **kwargs):
    """Keep a registered command owner until it acknowledges full retirement."""
    child = None
    read_fd, write_fd = os.pipe()
    try:
        if cancel.signum is not None:
            return cancel.code
        # No sitecustomize/user hooks may create foreign children in this owner.
        child = subprocess.Popen([sys.executable, "-I", "-S", str(Path(__file__).resolve()),
                                  "--owned-command", str(write_fd), *args],
                                 pass_fds=(write_fd,), start_new_session=True, **kwargs)
        os.close(write_fd)
        write_fd = None
        ready = False
        stopping = False
        while child.poll() is None:
            if not ready and select.select([read_fd], [], [], .02)[0]:
                ready = os.read(read_fd, 1) == b"R"
            if ready and cancel.signum is not None and not stopping:
                child.send_signal(cancel.signum)
                stopping = True
            time.sleep(.02)
        # A quick failed spawn can finish before the parent's first poll.
        if not ready:
            ready = os.read(read_fd, 1) == b"R"
        try:
            report = json.loads(os.read(read_fd, 4096)) if ready else None
        except (ValueError, UnicodeError):
            report = None
        if not isinstance(report, dict) or report.get("retired") is not True:
            # No safe adoption/recovery authority remains. Do not turn a dead
            # owner into permission for overlapping writers. Operator recovery
            # is required; killing this launcher remains explicitly unsupported.
            try:
                print("Build owner lost without retirement acknowledgment; locks retained. "
                      "Do not start another build until owned writers are reconciled.",
                      file=sys.stderr, flush=True)
            except OSError:
                pass  # Diagnostic storage cannot authorize releasing these locks.
            while True:
                time.sleep(1)
        if report["error"] is not None:
            raise OSError(report["error"])
        return report["code"] or cancel.code
    finally:
        try:
            if child is not None and child.poll() is None:
                child.send_signal(signal.SIGTERM)
                # Never KILL this subreaper; it must retire detached JVM writers.
                child.wait()
        finally:
            os.close(read_fd)
            if write_fd is not None:
                os.close(write_fd)


def archive_xml(destination):
    for source in (ROOT / "android/app/build/test-results").glob("**/*.xml"):
        relative = source.relative_to(ROOT / "android/app/build/test-results")
        target = destination / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, target)


def main():
    with Cancellation() as cancel:
        return launch(cancel)


def launch(cancel):
    args = sys.argv[1:]
    test_gate = "--test-gate" in args
    if test_gate:
        args.remove("--test-gate")
    native = json.loads(subprocess.check_output(
        [sys.executable, str(ROOT / "scripts/android-native-tools.py"),
         "--local-properties", str(ROOT / "android/local.properties")],
        cwd=ROOT / "android", text=True))
    env = dict(os.environ)
    env["PATH"] = str(Path(native["cmake"]) / "bin") + os.pathsep + env.get("PATH", "")
    scratch = Path(tempfile.gettempdir())
    # ROOT is realpath-normalized. Scratch/evidence locations and caller aliases
    # must never change the resource identity. Never unlink this lock file.
    lock_path = ROOT / "android/.gradle/checknetwork-gate.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    extra_lock = env.get("ANDROID_GRADLE_LOCK")
    if extra_lock is not None and not extra_lock:
        raise ValueError("ANDROID_GRADLE_LOCK must not be empty")
    evidence_root = Path(env.get("CI_EVIDENCE_DIR", str(scratch)))
    evidence_root.mkdir(parents=True, exist_ok=True)
    with ExitStack() as locks:
        lock = locks.enter_context(lock_path.open("a"))
        fcntl.flock(lock, fcntl.LOCK_EX)
        # Compatibility with manual callers: an override is an ADDITIONAL lock,
        # never a way to opt out of checkout serialization. Do not outer-flock
        # either lock when invoking this internally locked launcher.
        if extra_lock is not None and Path(extra_lock).resolve() != lock_path.resolve():
            extra = locks.enter_context(Path(extra_lock).open("a"))
            if not os.path.samestat(os.fstat(extra.fileno()), os.fstat(lock.fileno())):
                fcntl.flock(extra, fcntl.LOCK_EX)
        evidence = Path(tempfile.mkdtemp(prefix="android-gradle-", dir=evidence_root))
        receipt = {"gradle_exit": None, "validation_exit": None, "exit_code": 1,
                   "before_archived": False, "after_archived": False, "errors": []}
        code = 1
        try:
            archive_xml(evidence / "before")
            receipt["before_archived"] = True
            if test_gate:
                for variant in ("testDebugUnitTest", "testReleaseUnitTest"):
                    results = ROOT / "android/app/build/test-results" / variant
                    if results.exists():
                        shutil.rmtree(results)
            code = run_owned([str(ROOT / "android/gradlew"), "--no-daemon", "--console=plain", *args],
                             cancel, cwd=ROOT / "android", env=env)
            receipt["gradle_exit"] = code
            if code == 0 and test_gate and cancel.signum is None:
                code = run_owned([str(ROOT / "scripts/assert-android-test-results.sh"),
                                  "android/app/build/test-results/testDebugUnitTest",
                                  "android/app/build/test-results/testReleaseUnitTest"], cancel, cwd=ROOT)
                receipt["validation_exit"] = code
        except OSError as exc:
            receipt["errors"].append(str(exc))
            code = code or 1
        finally:
            try:
                archive_xml(evidence / "after")
                receipt["after_archived"] = True
            except OSError as exc:
                receipt["errors"].append(f"after archive: {exc}")
                code = code or cancel.code or 1
            code = code or cancel.code
            receipt["signal"] = cancel.signum
            receipt["exit_code"] = code
            try:
                (evidence / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
            except OSError as exc:
                receipt["errors"].append(f"receipt: {exc}")
                code = code or 1
                receipt["exit_code"] = code
            # Also record the original Gradle status in the log if storage failed.
            print("Android Gradle receipt: " + json.dumps(receipt), flush=True)
            print(f"Android Gradle XML evidence (archive attempted before unlock): {evidence}", flush=True)
        return code


if __name__ == "__main__":
    if sys.argv[1:2] == ["--owned-command"]:
        acknowledgment = int(sys.argv[2])
        report = owned_command(sys.argv[3:], acknowledgment)
        os.close(acknowledgment)
        sys.exit(1 if report["error"] is not None else report["code"])
    sys.exit(main())
