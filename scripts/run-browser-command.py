#!/usr/bin/env python3
"""Linux adapter for one browser-gate command, using the existing build owner.

CLI (COMMAND is an argv vector, never shell text)::

    python3 -I -S scripts/run-browser-command.py \
        --output ABSENT_DIRECTORY --timeout SECONDS -- COMMAND ARG...

OUTPUT must be absolute, have an existing parent, and not already exist. It is
created exclusively. The child receives BROWSER_GATE_OUTPUT=OUTPUT/evidence;
that child-owned path is NOT precreated. Both command streams go to command.log.
started.json precedes native spawn; command.json follows terminal settlement.
Both use schema browser-command/v1. A started receipt is never a success.

The unchanged run-android-gradle.py --owned-command FD ARGV protocol is a single
R byte followed by ONE JSON {retired:true,code:int,error:null|string} object.
Its JSON object is the post-retirement ("D") acknowledgment, NOT a literal D
byte. Require its exact shape, the original owner's exit, and no adapter failure
for PASS. This adapter adds no descendant census, group killer, locks or archive
behavior. It never imports the owner's launcher or executes its Android path.

TERM/HUP/INT latch without raising, including across Popen's native-return to
Python-handle publication interval. Forward only after R, and only to the
original unreaped direct owner. No other thread/waiter may reap that owner.
SIGCHLD is reset before spawn to exclude inherited auto-reap policy. No SIGKILL
is ever sent to the owner; no process is reacquired by PID. Deadline expiry
requests cancellation but does not release custody or become success after a
zero exit. The deadline starts before output acquisition and includes owner
acquisition, observation, retirement, wait and log closure. Recheck it after
receipt serialization/close, immediately before publication; this cooperative
deadline is not a hard-real-time guarantee against arbitrary OS preemption.

This is NOT a finite guaranteed-cleanup or crash-safety claim: an unretirable
kernel task can keep the owner and this adapter waiting indefinitely. A dead
owner without its retirement acknowledgment causes an indefinite fail-closed
hold, with no terminal receipt. Owner SIGKILL, adapter SIGKILL, host loss and
foreign waiters are outside the guarantee and require operator reconciliation.
The output directory is invocation-private, not a hostile concurrent-writer
security boundary. Receipt storage failure rejects success but cannot promise a
readable terminal file on broken storage; cleanup is independent of diagnostics.
"""
import argparse
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import sys
import time
from typing import NoReturn

OWNER = Path(__file__).resolve().with_name("run-android-gradle.py")
SCHEMA = "browser-command/v1"
STOP_SIGNALS = (signal.SIGTERM, signal.SIGHUP, signal.SIGINT)
ACK_LIMIT = 4096
ERRORS = ("setup", "spawn", "metadata", "acknowledgment", "owner", "command",
          "timeout", "cancelled", "receipt")


class Cancellation:
    """Keep ordinary signals non-raising until all acquired custody is settled."""

    def __init__(self):
        self.signum = None
        self.previous = {}

    def stop(self, signum, _frame):
        if self.signum is None:
            self.signum = signum

    def __enter__(self):
        try:
            for signum in STOP_SIGNALS:
                self.previous[signum] = signal.signal(signum, self.stop)
            self.previous[signal.SIGCHLD] = signal.signal(signal.SIGCHLD, signal.SIG_DFL)
        except BaseException:
            self.__exit__()
            raise
        return self

    def __exit__(self, *_):
        for signum, handler in self.previous.items():
            signal.signal(signum, handler)


class Outcome:
    """Monotonic failure facts; bounded public categories, no exception text."""

    def __init__(self, deadline):
        self.deadline = deadline
        self.timed_out = False
        self.signum = None
        self.ready = False
        self.retired = False
        self.command_exit_code = None
        self.owner_exit_code = None
        self.first_failure = None
        self.first_exception = None
        self.errors = []
        self.stopping = False
        self.exited = False
        self.raw_ack = bytearray()
        self.ack_overflow = False

    def fail(self, category, exc=None):
        if category not in ERRORS:
            raise ValueError("unknown browser-command error category")
        if self.first_failure is None:
            self.first_failure = category
            self.first_exception = exc
        if category not in self.errors:
            self.errors.append(category)

    def observe(self, cancel):
        if cancel.signum is not None:
            self.signum = cancel.signum
            self.fail("cancelled")
        if time.monotonic() >= self.deadline:
            self.timed_out = True
            self.fail("timeout")

    def snapshot(self, started=False):
        # A real nonzero owner/command status is never replaced by a secondary
        # receipt/storage failure, even if it resembles a signal exit status.
        code = self.command_exit_code or self.owner_exit_code or 0
        if code < 0:
            code = 128 - code
        if not code and self.first_failure is not None:
            code = (124 if self.first_failure == "timeout" else
                    128 + self.signum if self.first_failure == "cancelled"
                    and self.signum is not None else 1)
        passed = (not started and self.ready and self.retired and
                  self.command_exit_code == 0 and self.owner_exit_code == 0 and
                  self.first_failure is None and not self.timed_out and self.signum is None)
        if not started and not passed and not code:
            code = 1
        return {"schema": SCHEMA, "phase": "started" if started else "finished",
                "passed": passed, "exit_code": None if started else code,
                "timed_out": self.timed_out, "cancelled": self.signum is not None,
                "ready": self.ready, "retired": self.retired,
                "command_exit_code": self.command_exit_code,
                "owner_exit_code": self.owner_exit_code, "signal": self.signum,
                "error": self.first_failure, "errors": list(self.errors)}


def _write_json(path, report, refresh=None):
    """Do not expose partially written success JSON, or overwrite caller files.

    The staging file is deliberately retained on publication failure for
    diagnosis. A successful hard-link publication is the final fallible step;
    its invocation-owned staging link is retained too, rather than letting a
    later best-effort unlink failure contradict a published PASS. Consumers
    must read started.json/command.json, never the hidden staging names.
    """
    staging = path.with_name("." + path.name + ".pending")
    mode = "x"
    while True:
        with staging.open(mode, encoding="utf-8") as stream:
            json.dump(report, stream, sort_keys=True)
            stream.write("\n")
        # Timeout/cancellation facts can advance while writing or closing the
        # staging file. Rewrite only this invocation's staging file before the
        # final link; the monotonic outcome has finitely many transitions.
        current = refresh() if refresh is not None else report
        if current == report:
            break
        report, mode = current, "w"
    os.link(staging, path)


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate acknowledgment key")
        result[key] = value
    return result


def _decode_ack(raw):
    if not raw or len(raw) > ACK_LIMIT or raw[:1] != b"R":
        raise ValueError("invalid owner readiness acknowledgment")
    try:
        report = json.loads(raw[1:].decode("utf-8"), object_pairs_hook=_unique_object)
    except (ValueError, UnicodeError) as exc:
        raise ValueError("invalid owner retirement acknowledgment") from exc
    if (type(report) is not dict or set(report) != {"retired", "code", "error"}
            or report["retired"] is not True or type(report["code"]) is not int
            or not 0 <= report["code"] <= 255
            or not (report["error"] is None or
                    type(report["error"]) is str and len(report["error"]) <= 256)):
        raise ValueError("invalid owner retirement acknowledgment fields")
    return report


def _observe_exit(child):
    # Never poll()/wait() before the last possible signal: WNOWAIT keeps this
    # original child identity anchored even if it exited between observation
    # and signal. There are no foreign waiters in the isolated adapter.
    return os.waitid(os.P_PID, child.pid, os.WEXITED | os.WNOHANG | os.WNOWAIT)


def _read_ack(read_fd, outcome):
    while True:
        try:
            chunk = os.read(read_fd, 4096)
        except BlockingIOError:
            return
        if not chunk:
            return
        if len(outcome.raw_ack) + len(chunk) > ACK_LIMIT:
            outcome.ack_overflow = True
            outcome.fail("acknowledgment")
        if not outcome.ack_overflow:
            outcome.raw_ack.extend(chunk)
            if outcome.raw_ack[:1] == b"R":
                outcome.ready = True
            else:
                outcome.fail("acknowledgment")


def _hold() -> NoReturn:
    # No diagnostic can grant permission to leave this hold. In particular,
    # EOF, owner exit, timeout and successful kill(2) are not retirement proof.
    try:
        print("Browser command owner lost without retirement proof; custody held. "
              "Operator reconciliation required.", file=sys.stderr, flush=True)
    except Exception:
        pass
    while True:
        time.sleep(1)


def _settle(child, read_fd, outcome, cancel):
    """Keep the original owner until validated acknowledgment AND creator reap.

    Ordinary observer/metadata failures request cleanup, but do not skip it.
    A one-shot failed observer is retried without reacquiring any process ID.
    Persistent inability to establish custody/retirement remains fail closed.
    """
    while not outcome.retired:
        try:
            outcome.observe(cancel)
            _read_ack(read_fd, outcome)
            if not outcome.exited:
                try:
                    outcome.exited = _observe_exit(child) is not None
                except ChildProcessError as exc:
                    outcome.fail("owner", exc)
                    _hold()  # custody revoked: NEVER signal/reacquire that PID
            if outcome.exited:
                # Owner writes before exiting; all its bytes are now available.
                # Do not depend on EOF if a parent-side close had an error.
                _read_ack(read_fd, outcome)
                try:
                    if outcome.ack_overflow:
                        raise ValueError("oversized owner acknowledgment")
                    report = _decode_ack(outcome.raw_ack)
                except ValueError as exc:
                    outcome.fail("acknowledgment", exc)
                    _hold()
                outcome.owner_exit_code = child.wait()
                outcome.retired = True
                if report["error"] is not None:
                    outcome.fail("owner")
                else:
                    outcome.command_exit_code = report["code"]
                    if report["code"]:
                        outcome.fail("command")
                expected = 1 if report["error"] is not None else report["code"]
                if outcome.owner_exit_code != expected:
                    outcome.fail("owner")
                # Settlement may cross the original deadline, even on exit 0.
                outcome.observe(cancel)
            elif outcome.ready and outcome.first_failure is not None and not outcome.stopping:
                # Original direct child remains unreaped. Never SIGKILL owner.
                os.kill(child.pid, cancel.signum or signal.SIGTERM)
                outcome.stopping = True
        except Exception as exc:
            outcome.fail("metadata", exc)
        if not outcome.retired:
            time.sleep(.02)


def _close(fd, outcome):
    if fd is not None:
        try:
            os.close(fd)
        except Exception as exc:
            # Do not retry a close: the numeric FD might already be reusable.
            outcome.fail("metadata", exc)


def run_command(output, timeout, command, cancel):
    outcome = Outcome(time.monotonic() + timeout)
    created = False
    log = None
    read_fd = write_fd = None
    child = None
    try:
        output.mkdir(mode=0o700)  # exclusive acquisition; no exists()/mkdir race
        created = True
        log = (output / "command.log").open("xb", buffering=0)
        env = dict(os.environ)
        env["BROWSER_GATE_OUTPUT"] = str(output / "evidence")
        _write_json(output / "started.json", outcome.snapshot(started=True))
        outcome.observe(cancel)
        if outcome.first_failure is None:
            read_fd, write_fd = os.pipe()
            os.set_blocking(read_fd, False)
            try:
                child = subprocess.Popen(
                    [sys.executable, "-I", "-S", str(OWNER), "--owned-command", str(write_fd), *command],
                    pass_fds=(write_fd,), start_new_session=True,
                    stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, env=env)
            except Exception as exc:
                outcome.fail("spawn", exc)
            else:
                try:  # Already guarded by the outer finally before acquisition.
                    closing, write_fd = write_fd, None
                    _close(closing, outcome)
                    _settle(child, read_fd, outcome, cancel)
                except Exception as exc:
                    outcome.fail("metadata", exc)
    except Exception as exc:
        outcome.fail("metadata" if child is not None else "setup", exc)
    finally:
        # Nothing diagnostic, including a failed receipt, can bypass custody.
        # No call below reacquires a child, scans /proc, or kills a process group.
        if child is not None and not outcome.retired:
            _settle(child, read_fd, outcome, cancel)
        _close(read_fd, outcome)
        _close(write_fd, outcome)
        if log is not None:
            try:
                log.close()
            except Exception as exc:
                outcome.fail("metadata", exc)

    def refresh():
        try:
            outcome.observe(cancel)
        except Exception as exc:
            outcome.fail("metadata", exc)
        return outcome.snapshot()

    report = refresh()
    if created:
        try:
            _write_json(output / "command.json", report, refresh=refresh)
        except Exception as exc:
            outcome.fail("receipt", exc)
    report = outcome.snapshot()
    if not report["passed"]:
        try:
            print("Browser command failed: " + (report["error"] or "owner"),
                  file=sys.stderr, flush=True)
        except Exception:
            pass  # diagnostic failure cannot replace the first failure/status
    return report


def _seconds(text):
    try:
        value = float(text)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("timeout must be a positive finite number") from exc
    if not math.isfinite(value) or value <= 0:
        raise argparse.ArgumentTypeError("timeout must be a positive finite number")
    return value


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--timeout", type=_seconds, required=True)
    if "--" not in args:
        parser.error("a literal -- followed by COMMAND ARG... is required")
    split = args.index("--")
    options = parser.parse_args(args[:split])
    command = args[split + 1:]
    if not command or not command[0]:
        parser.error("COMMAND is required")
    if not options.output.is_absolute():
        parser.error("--output must be an absolute absent directory")
    if sys.platform != "linux":
        parser.error("Linux child-exclusive ownership is required")
    with Cancellation() as cancel:
        return run_command(options.output, options.timeout, command, cancel)["exit_code"]


if __name__ == "__main__":
    sys.exit(main())
