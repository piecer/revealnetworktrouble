#!/usr/bin/env python3
"""Linux browser-command regressions; no browser, network, SDK or dependencies.

The real-process controls use only bounded Python workloads. Original creator
Popen handles are guarded before metadata, and a separate verifier receives
self-pidfds (or the creator's still-unreaped owner pidfd) before GO. Mechanism
exit observations precede rescue. Rescue never kills the cleanup owner, scans
/proc, signals a process group, or reacquires a numeric PID.
Run this file in a dedicated, sequential interpreter (not a threaded harness
with foreign waiters); the verifier temporarily becomes a child subreaper.

These tests do NOT model unretirable kernel tasks, owner SIGKILL or host loss.
Missing retirement bytes are tested as a pure protocol control, not by killing
a real owner with live descendants. Such a probe would need stronger independent
containment. The owner's own retirement can deliberately wait indefinitely.
"""
import array
from contextlib import contextmanager
import ctypes
import importlib.util
import json
import os
from pathlib import Path
import select
import signal
import socket
import subprocess
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve()
ADAPTER = HERE.with_name("run-browser-command.py")
OWNER = HERE.with_name("run-android-gradle.py")
BOUND = 20


def load_adapter():
    spec = importlib.util.spec_from_file_location("browser_command", ADAPTER)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    previous = sys.dont_write_bytecode
    try:
        sys.dont_write_bytecode = True
        spec.loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = previous
    return module


def handoff(fd, role):
    """A failed/withheld GO is bounded; no workload forks before its own GO."""
    with socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET) as channel:
        channel.settimeout(8)
        channel.connect("\0" + os.environ["BROWSER_TEST_SOCKET"])
        channel.sendmsg([role.encode("ascii")], [
            (socket.SOL_SOCKET, socket.SCM_RIGHTS, array.array("i", [fd]))])
        if channel.recv(1) != b"G":
            raise RuntimeError("fixture GO withheld")


def handoff_self(role):
    fd = os.pidfd_open(os.getpid())
    try:
        handoff(fd, role)
    finally:
        os.close(fd)


def wait_file(path, timeout=8):
    deadline = time.monotonic() + timeout
    while not path.exists():
        if time.monotonic() >= deadline:
            raise AssertionError("fixture barrier not reached: " + path.name)
        time.sleep(.01)


def workload(role, mode):
    # SIGALRM is independent of TERM and survives blocked fixture handshakes.
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    signal.alarm(BOUND)
    area = Path(os.environ["BROWSER_TEST_AREA"])
    stopped = False

    def term(*_):
        nonlocal stopped
        stopped = True

    signal.signal(signal.SIGTERM, term if role == "root" else signal.SIG_IGN)
    if role == "detached":
        os.setsid()
    handoff_self(role)
    (area / (role + ".ready")).touch()

    def spawn(next_role):
        child = subprocess.Popen([sys.executable, "-I", "-S", str(HERE),
                                  "--workload", next_role, mode])
        try:  # Protect the acquired creator handle BEFORE any metadata.
            wait_file(area / (next_role + ".transferred"))
        except BaseException:
            # No successful transfer: this original, unreaped child is ours.
            # Any of its admitted descendants have their own verifier pidfd.
            child.kill()
            child.wait()
            raise
        # The verifier now holds the child's original pidfd. Deliberately do
        # not clean it up on normal root exit: that is the product's job.
        return child

    if role == "root" and mode.startswith("exit-"):
        evidence = Path(os.environ["BROWSER_GATE_OUTPUT"])
        assert not evidence.exists(), "adapter precreated child evidence"
        evidence.mkdir()
        (evidence / "child.json").write_text('{"child": true}\n')
        print("workload stdout", flush=True)
        print("workload stderr", file=sys.stderr, flush=True)
        return int(mode.split("-", 1)[1])
    if role == "root":
        if mode == "late-fork":
            while not stopped:
                time.sleep(.01)
            (area / "late-fork-fired").touch()
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
        nested = spawn("nested")
        wait_file(area / "tree.ready")
        if mode == "root-first":
            return 17
        if mode != "late-fork":
            while not stopped:
                time.sleep(.01)
            return 0
        # Keep the creator Popen reachable until the product retires this root.
        assert nested.pid > 0
    elif role == "nested":
        detached = spawn("detached")
        wait_file(area / "detached.ready")
        (area / "tree.ready").touch()
        assert detached.pid > 0
    while True:
        time.sleep(.02)  # alarm bounds every deliberately stubborn workload


def driver(injection, args):
    """Instrument only adapter seams; the real isolated owner stays unchanged."""
    module = load_adapter()
    area = Path(os.environ["BROWSER_TEST_AREA"])
    native_spawn = module.subprocess.Popen

    def spawn(*a, **kw):
        child = native_spawn(*a, **kw)
        try:  # First instruction after acquisition, before pidfd/receipt work.
            fd = os.pidfd_open(child.pid)
            try:
                handoff(fd, "owner")
            finally:
                os.close(fd)
            if injection == "spawn-latch":
                # Native spawn returned, but product Popen has not yet returned
                # its handle. A raising signal handler would split acquisition.
                (area / "spawn-latch-fired").touch()
                os.kill(os.getpid(), signal.SIGTERM)
        except BaseException:
            # Do not kill an unready owner. These fixture workloads are bounded;
            # retain original creator custody until the real owner retires them.
            child.wait()
            raise
        return child

    module.subprocess.Popen = spawn
    if injection == "pre-ready":
        # This helper self-transfers before execing the unchanged owner. It has
        # no TERM handler: premature forwarding would kill it and fail the test.
        setattr(module, "OWNER", HERE)
    if injection == "spawn-failure":
        def refused(*_a, **_kw):
            (area / "spawn-fired").touch()
            raise OSError("synthetic owner spawn refusal")
        module.subprocess.Popen = refused
    if injection in ("metadata", "metadata-and-receipt", "settlement-delay"):
        original_observe = module._observe_exit
        primary = OSError("synthetic post-acquisition metadata failure")
        fired = False

        def observe(child):
            nonlocal fired
            if injection != "settlement-delay" and not fired:
                fired = True
                wait_file(area / "tree.ready")
                (area / "metadata-fired").touch()
                raise primary
            event = original_observe(child)
            if injection == "settlement-delay" and event is not None and not fired:
                fired = True
                (area / "settlement-fired").touch()
                # Delay AFTER independent WNOWAIT observation, while holding the
                # original owner. Its zero exit must not erase this deadline.
                time.sleep(float(args[args.index("--timeout") + 1]) + .05)
            return event

        setattr(module, "_observe_exit", observe)
        original_failure = module.Outcome.fail

        def failure(self, category, exc=None):
            original_failure(self, category, exc)
            if category == "metadata" and exc is primary:
                assert self.first_exception is primary
                (area / "primary-recorded").touch()
            if category == "receipt" and injection == "metadata-and-receipt":
                assert self.first_exception is primary
                assert self.first_failure == "metadata"
                (area / "primary-preserved").touch()

        module.Outcome.fail = failure
    if injection in ("receipt", "metadata-and-receipt"):
        original_write = module._write_json

        def write(path, report, **kw):
            if path.name == "command.json":
                (area / "receipt-fired").touch()
                raise OSError("synthetic terminal receipt failure")
            return original_write(path, report, **kw)

        setattr(module, "_write_json", write)
    if injection == "metadata-and-receipt":
        class BrokenDiagnostic:
            def write(self, _text):
                (area / "diagnostic-fired").touch()
                raise OSError("synthetic diagnostic failure")

            def flush(self):
                pass

        sys.stderr = BrokenDiagnostic()
    original_run = module.run_command

    def run(*a, **kw):
        report = original_run(*a, **kw)
        (area / "returned.json").write_text(json.dumps(report))
        return report

    setattr(module, "run_command", run)
    return module.main(args)


class Custody:
    """Independent pidfd backstop; observation is not rescue credit."""

    def __init__(self, area):
        self.area = area
        self.handles = []
        self.pending = {}
        self.address = "browser-process-" + os.urandom(16).hex()
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_SEQPACKET)
        self.listener.bind("\0" + self.address)  # no TMPDIR pathname-length limit
        self.listener.listen(8)
        self.listener.settimeout(10)
        self.libc = ctypes.CDLL(None, use_errno=True)
        self.prior = ctypes.c_int()
        if self.libc.prctl(37, ctypes.byref(self.prior), 0, 0, 0) != 0:
            self.listener.close()
            raise OSError("cannot query fixture subreaper")
        if self.libc.prctl(36, 1, 0, 0, 0) != 0:
            self.listener.close()
            raise OSError("cannot establish fixture subreaper")

    def receive(self):
        channel = self.listener.accept()[0]
        try:
            channel.settimeout(8)
            data, ancillary, flags, _ = channel.recvmsg(64, socket.CMSG_SPACE(16))
            received = []
            for level, kind, value in ancillary:
                if level == socket.SOL_SOCKET and kind == socket.SCM_RIGHTS:
                    fds = array.array("i")
                    fds.frombytes(value[:len(value) - len(value) % fds.itemsize])
                    for fd in fds:
                        # Register FD custody BEFORE interpreting any metadata.
                        self.handles.append([fd, None])
                        received.append(self.handles[-1])
            if flags & (socket.MSG_CTRUNC | socket.MSG_TRUNC) or len(received) != 1:
                raise AssertionError("invalid fixture descriptor transfer")
            role = data.decode("ascii")
            received[0][1] = role
            if role not in ("owner", "root", "nested", "detached", "pre-ready"):
                raise AssertionError("unknown fixture role")
            if role in self.pending:
                raise AssertionError("duplicate pending role")
            self.pending[role] = channel
        except BaseException:
            channel.close()
            raise

    def take(self, expected, release=True):
        # Scheduling can let the root reach its gate before the creator offers
        # the owner handle. Store custody first; never assume connect ordering.
        while expected not in self.pending:
            self.receive()
        channel = self.pending.pop(expected)
        try:
            (self.area / (expected + ".transferred")).touch()
            if release:
                channel.sendall(b"G")
                channel.close()
                return None
            return channel
        except BaseException:
            channel.close()
            raise

    def exited(self, role, timeout=0):
        matches = [fd for fd, label in self.handles if label == role]
        if len(matches) != 1:
            raise AssertionError("missing/duplicate fixture role: " + role)
        return bool(select.select(matches, [], [], timeout)[0])

    def rescue(self):
        # No signal to the owner, or to a descriptor whose role was unvalidated.
        # All admitted workloads have a native alarm even if GO/metadata fails.
        try:
            for channel in self.pending.values():
                channel.close()  # revoke unissued GO; helper's alarm is bounded
            self.pending.clear()
            for fd, role in self.handles:
                if role in ("root", "nested", "detached"):
                    if not select.select([fd], [], [], 0)[0]:
                        try:
                            signal.pidfd_send_signal(fd, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
            for fd, _ in self.handles:
                # A kernel refusing retirement is not a finite-cleanup contract.
                # Keep custody, rather than killing the only subreaper owner.
                while not select.select([fd], [], [], BOUND + 10)[0]:
                    pass
                try:
                    os.waitid(os.P_PIDFD, fd, os.WEXITED)
                except ChildProcessError:
                    pass
            return any(role == "owner" for _, role in self.handles)
        finally:
            for fd, _ in self.handles:
                os.close(fd)
            self.listener.close()
            if self.libc.prctl(36, self.prior.value, 0, 0, 0) != 0:
                raise OSError("cannot restore fixture subreaper")


@unittest.skipUnless(sys.platform == "linux" and hasattr(os, "pidfd_open")
                     and hasattr(os, "P_PIDFD") and hasattr(signal, "pidfd_send_signal"),
                     "Linux original-pidfd custody is required")
class BrowserProcessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="browser-process-",
                                                 dir=os.environ.get("TMPDIR"))
        self.addCleanup(self.temp.cleanup)
        self.area = Path(self.temp.name)
        self.output = self.area / "output"

    @contextmanager
    def case(self, mode="exit-0", injection="none", timeout=12.0, missing=False):
        custody = Custody(self.area)
        process = None
        sentinel = None
        try:
            sentinel = subprocess.Popen([sys.executable, "-I", "-S", "-c",
                                         "import time; time.sleep(60)"],
                                        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:  # Immediate protection, before constructing command metadata.
                command = ([str(self.area / "missing-executable")] if missing else
                           [sys.executable, "-I", "-S", str(HERE), "--workload", "root", mode])
                env = dict(os.environ, BROWSER_TEST_SOCKET=custody.address,
                           BROWSER_TEST_AREA=str(self.area))
                args = [sys.executable, "-I", "-S", str(HERE), "--driver", injection,
                        "--output", str(self.output), "--timeout", str(timeout), "--", *command]
                process = subprocess.Popen(args, env=env, stdout=subprocess.DEVNULL,
                                           stderr=subprocess.DEVNULL)
                try:  # Immediate original-handle protection before any assertions.
                    if injection != "spawn-failure":
                        custody.take("owner")
                    yield process, custody, sentinel
                finally:
                    # First rescue workloads and observe owner exit. Only THEN is
                    # terminating a stuck adapter/driver safe; never kill owner.
                    owner_retired = custody.rescue()
                    if not owner_retired and injection != "spawn-failure":
                        # A failed fixture acquisition did not grant cleanup
                        # authority. The guarded driver waits its bounded owner;
                        # never forcibly kill it without independent exit proof.
                        process.wait()
                    if process.poll() is None:
                        process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()  # known retired tree, not a live owner
                        process.wait(timeout=5)
            finally:
                if sentinel.poll() is None:
                    sentinel.kill()  # this original direct child never forks
                sentinel.wait(timeout=5)
        finally:
            if process is None:
                custody.rescue()

    def report(self, returned=False):
        path = self.area / "returned.json" if returned else self.output / "command.json"
        return json.loads(path.read_text())

    def finished(self, process, custody, roles=("root",), code=None):
        process.wait(timeout=15)
        if code is not None:
            self.assertEqual(process.returncode, code)
        self.observe_retirement(custody, roles)
        report = self.report()
        self.assertEqual(report["schema"], "browser-command/v1")
        self.assertTrue(report["ready"])
        self.assertTrue(report["retired"])
        self.assertEqual(report["exit_code"], process.returncode)
        return report

    def observe_retirement(self, custody, roles=("root",)):
        # These observations occur BEFORE case() invokes any rescue action.
        self.assertTrue(custody.exited("owner"), "owner still live before rescue")
        for role in roles:
            self.assertTrue(custody.exited(role), role + " live before rescue")
        for fd, role in custody.handles:
            if role in ("owner", *roles):
                try:
                    event = os.waitid(os.P_PIDFD, fd, os.WEXITED | os.WNOHANG | os.WNOWAIT)
                except ChildProcessError:
                    pass
                else:
                    self.fail(f"owner left an adopted child before rescue: {role}: {event}")

    def test_success_exclusive_evidence_and_stdout_stderr_log(self):
        with self.case() as (process, custody, sentinel):
            started = json.loads((self.output / "started.json").read_text())
            self.assertFalse(started["passed"])
            self.assertIsNone(started["exit_code"])
            self.assertFalse(started["retired"])
            self.assertFalse((self.output / "evidence").exists())
            custody.take("root")
            report = self.finished(process, custody, code=0)
            self.assertTrue(report["passed"])
            self.assertIsNone(report["error"])
            self.assertEqual(report["owner_exit_code"], 0)
            self.assertIsNone(sentinel.poll())
            log = (self.output / "command.log").read_text()
            self.assertIn("workload stdout", log)
            self.assertIn("workload stderr", log)
            self.assertTrue((self.output / "evidence/child.json").exists())

    def test_existing_output_is_not_adopted_or_changed(self):
        self.output.mkdir()
        marker = self.output / "caller-owned"
        marker.write_text("untouched")
        module = load_adapter()
        result = module.main(["--output", str(self.output), "--timeout", "1", "--", "unused"])
        self.assertNotEqual(result, 0)
        self.assertEqual(sorted(p.name for p in self.output.iterdir()), ["caller-owned"])
        self.assertEqual(marker.read_text(), "untouched")

    def test_cli_rejects_nonfinite_deadlines_relative_output_and_missing_separator(self):
        module = load_adapter()
        for duration in ("0", "-1", "nan", "inf"):
            with self.subTest(duration=duration), self.assertRaises(SystemExit) as caught:
                module.main(["--output", str(self.output), "--timeout", duration, "--", "unused"])
            self.assertEqual(caught.exception.code, 2)
        for args in (["--output", "relative", "--timeout", "1", "--", "unused"],
                     ["--output", str(self.output), "--timeout", "1"],
                     ["--output", str(self.output), "--timeout", "1", "--"]):
            with self.subTest(args=args), self.assertRaises(SystemExit) as caught:
                module.main(args)
            self.assertEqual(caught.exception.code, 2)
        self.assertFalse(self.output.exists())

    def test_original_nonzero_status_survives_receipt_failure(self):
        with self.case(mode="exit-17", injection="receipt") as (process, custody, sentinel):
            custody.take("root")
            process.wait(timeout=15)
            self.assertEqual(process.returncode, 17)
            self.observe_retirement(custody)
            self.assertIsNone(sentinel.poll())
            self.assertTrue((self.area / "receipt-fired").exists())
            self.assertFalse((self.output / "command.json").exists())
            report = self.report(returned=True)
            self.assertFalse(report["passed"])
            self.assertEqual(report["command_exit_code"], 17)
            self.assertEqual(report["error"], "command")
            self.assertIn("receipt", report["errors"])

    def test_root_first_exit_retires_nested_and_detached_stubborn_children(self):
        with self.case(mode="root-first") as (process, custody, sentinel):
            for role in ("root", "nested", "detached"):
                custody.take(role)
            self.assertTrue(custody.exited("root", timeout=5))
            self.assertFalse(custody.exited("detached"))
            self.assertFalse((self.output / "command.json").exists())
            report = self.finished(process, custody, ("root", "nested", "detached"), code=17)
            self.assertFalse(report["passed"])
            self.assertEqual(report["command_exit_code"], 17)
            self.assertIsNone(sentinel.poll())

    def test_late_cancellation_preserves_original_nonzero_root_status(self):
        with self.case(mode="root-first") as (process, custody, sentinel):
            for role in ("root", "nested", "detached"):
                custody.take(role)
            self.assertTrue(custody.exited("root", timeout=5))
            self.assertFalse(custody.exited("detached"))
            process.send_signal(signal.SIGHUP)
            report = self.finished(process, custody, ("root", "nested", "detached"), code=17)
            self.assertTrue(report["cancelled"])
            self.assertEqual(report["command_exit_code"], 17)
            self.assertIsNone(sentinel.poll())

    def test_receipt_only_failure_rejects_otherwise_successful_command(self):
        with self.case(injection="receipt") as (process, custody, _):
            custody.take("root")
            process.wait(timeout=15)
            self.observe_retirement(custody)
            self.assertEqual(process.returncode, 1)
            self.assertTrue((self.area / "receipt-fired").exists())
            self.assertFalse((self.output / "command.json").exists())
            report = self.report(returned=True)
            self.assertEqual(report["command_exit_code"], 0)
            self.assertEqual(report["error"], "receipt")
            self.assertFalse(report["passed"])

    def test_cancellation_retires_late_fork_and_ignoring_descendants(self):
        for signum in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            with self.subTest(signum=signum):
                # A fresh fixture, not reused output or reused socket identity.
                with tempfile.TemporaryDirectory(dir=self.temp.name) as name:
                    old_area, old_output = self.area, self.output
                    self.area, self.output = Path(name), Path(name) / "output"
                    try:
                        with self.case(mode="late-fork") as (process, custody, sentinel):
                            custody.take("root")
                            wait_file(self.area / "root.ready")
                            process.send_signal(signum)
                            custody.take("nested")
                            custody.take("detached")
                            report = self.finished(process, custody, ("root", "nested", "detached"))
                            self.assertTrue((self.area / "late-fork-fired").exists())
                            self.assertTrue(report["cancelled"])
                            self.assertEqual(report["signal"], signum)
                            self.assertEqual(report["error"], "cancelled")
                            self.assertNotEqual(process.returncode, 0)
                            self.assertIsNone(sentinel.poll())
                    finally:
                        self.area, self.output = old_area, old_output

    def test_cancellation_before_ready_does_not_signal_unready_owner(self):
        with self.case(injection="pre-ready") as (process, custody, _):
            channel = custody.take("pre-ready", release=False)
            assert channel is not None
            try:
                process.send_signal(signal.SIGTERM)
                time.sleep(.15)
                self.assertFalse(custody.exited("owner"), "unready interpreter was signalled")
                self.assertFalse((self.output / "command.json").exists())
            finally:
                channel.sendall(b"G")
                channel.close()
            # R precedes owner command admission; either no root is spawned or
            # a root reaches its bounded pre-GO gate. Do not require that race.
            report = self.finished(process, custody, roles=())
            self.assertTrue(report["cancelled"])
            self.assertFalse(report["passed"])

    def test_signal_between_native_spawn_and_handle_return_is_latched(self):
        with self.case(injection="spawn-latch") as (process, custody, _):
            report = self.finished(process, custody, roles=())
            self.assertTrue((self.area / "spawn-latch-fired").exists())
            self.assertTrue(report["cancelled"])
            self.assertFalse(report["passed"])

    def test_owner_and_workload_spawn_failures_are_terminal_failures(self):
        with self.case(injection="spawn-failure") as (process, _, sentinel):
            process.wait(timeout=5)
            report = self.report()
            self.assertEqual(report["error"], "spawn")
            self.assertFalse(report["ready"])
            self.assertFalse(report["retired"])
            self.assertNotEqual(process.returncode, 0)
            self.assertIsNone(sentinel.poll())
        # New directory/socket, independent owner invocation.
        with tempfile.TemporaryDirectory(dir=self.temp.name) as name:
            self.area, self.output = Path(name), Path(name) / "output"
            with self.case(missing=True) as (process, custody, _):
                report = self.finished(process, custody, roles=())
                self.assertEqual(report["error"], "owner")
                self.assertFalse(report["passed"])
                self.assertNotEqual(process.returncode, 0)

    def test_post_acquisition_metadata_failure_preserves_primary_on_receipt_failure(self):
        with self.case(mode="tree", injection="metadata-and-receipt") as (process, custody, _):
            for role in ("root", "nested", "detached"):
                custody.take(role)
            process.wait(timeout=15)
            self.observe_retirement(custody, ("root", "nested", "detached"))
            self.assertNotEqual(process.returncode, 0)
            self.assertTrue((self.area / "metadata-fired").exists())
            self.assertTrue((self.area / "primary-recorded").exists())
            self.assertTrue((self.area / "primary-preserved").exists())
            self.assertTrue((self.area / "diagnostic-fired").exists())
            report = self.report(returned=True)
            self.assertEqual(report["error"], "metadata")
            self.assertIn("receipt", report["errors"])
            self.assertTrue(report["retired"])
            self.assertFalse(report["passed"])

    def test_metadata_failure_with_live_tree_still_publishes_failed_retirement(self):
        with self.case(mode="tree", injection="metadata") as (process, custody, sentinel):
            for role in ("root", "nested", "detached"):
                custody.take(role)
            report = self.finished(process, custody, ("root", "nested", "detached"))
            self.assertTrue((self.area / "metadata-fired").exists())
            self.assertTrue((self.area / "primary-recorded").exists())
            self.assertEqual(report["error"], "metadata")
            self.assertFalse(report["passed"])
            self.assertIsNone(sentinel.poll())

    def test_deadline_includes_owner_acquisition(self):
        with self.case(injection="pre-ready", timeout=2.0) as (process, custody, _):
            channel = custody.take("pre-ready", release=False)
            assert channel is not None
            try:
                time.sleep(2.1)
                self.assertFalse(custody.exited("owner"))
            finally:
                channel.sendall(b"G")
                channel.close()
            report = self.finished(process, custody, roles=())
            self.assertTrue(report["timed_out"])
            self.assertFalse(report["passed"])
            self.assertNotEqual(process.returncode, 0)

    def test_timeout_after_zero_owner_exit_during_settlement_cannot_pass(self):
        with self.case(injection="settlement-delay", timeout=2) as (process, custody, _):
            custody.take("root")
            report = self.finished(process, custody, code=124)
            self.assertTrue((self.area / "settlement-fired").exists())
            self.assertEqual(report["owner_exit_code"], 0)
            self.assertEqual(report["command_exit_code"], 0)
            self.assertTrue(report["timed_out"])
            self.assertFalse(report["passed"])

    def test_retirement_protocol_is_exact_and_bounded(self):
        module = load_adapter()
        valid = b'R{"retired": true, "code": 0, "error": null}'
        self.assertEqual(module._decode_ack(valid), {"retired": True, "code": 0, "error": None})
        invalid = (b"", b"R", b"D", b"RD", valid + b"x", b"RR" + valid[1:],
                   b'R{"retired":true,"retired":true,"code":0,"error":null}',
                   b'R{"retired":true,"code":false,"error":null}',
                   b'R{"retired":true,"code":0,"error":null,"extra":1}',
                   b'R{"retired":false,"code":0,"error":null}', b"R" + b"x" * 4096)
        for raw in invalid:
            with self.subTest(raw=raw[:80]):
                with self.assertRaises(ValueError):
                    module._decode_ack(raw)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--workload"]:
        raise SystemExit(workload(*sys.argv[2:]))
    if sys.argv[1:2] == ["--driver"]:
        raise SystemExit(driver(sys.argv[2], sys.argv[3:]))
    if sys.argv[1:2] == ["--owned-command"]:
        # Only the synthetic pre-R control uses this path. No workload exists
        # until the backstop admits exec of the real, unchanged owner CLI.
        signal.signal(signal.SIGALRM, signal.SIG_DFL)
        signal.alarm(BOUND)
        handoff_self("pre-ready")
        signal.alarm(0)
        os.execv(sys.executable, [sys.executable, "-I", "-S", str(OWNER), *sys.argv[1:]])
    unittest.main()
