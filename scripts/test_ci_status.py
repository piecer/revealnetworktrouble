#!/usr/bin/env python3
"""Behavioral regression tests for the required GitHub check (stdlib only)."""
import itertools
import json
from pathlib import Path
import runpy
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
NAMES = ("QUICK", "SECURITY", "FULL", "MINGO", "ANDROID_PR", "BROWSER")
# Independent permitted complete configurations. A successful inactive gate is
# acceptable; only its event-designated skip is optional, never a missing result.
ALLOWED = {
    "true": {
        ("success", "success", "success", "success", "skipped", "success"),
        ("success", "success", "success", "success", "success", "success"),
    },
    "false": {
        ("success", "success", "skipped", "success", "success", "success"),
        ("success", "success", "success", "success", "success", "success"),
    },
}


class RequiredStatusTests(unittest.TestCase):
    def invoke_cli(self, env):
        # Do not inherit result variables: missing-input controls must be real.
        result = subprocess.run([sys.executable, str(ROOT / "scripts/ci-status.py")],
                                env=env, capture_output=True, text=True, timeout=10)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        payload = json.loads(result.stdout)
        self.assertEqual(payload, {
            "passed": result.returncode == 0,
            "full_required": env.get("FULL_REQUIRED"),
            "results": {name: env.get(name + "_RESULT", "") for name in NAMES},
        })
        return result.returncode

    def test_android_and_browser_results_are_required_and_fail_closed(self):
        for required in ("true", "false"):
            baseline = {
                "FULL_REQUIRED": required, "QUICK_RESULT": "success",
                "SECURITY_RESULT": "success", "MINGO_RESULT": "success",
                "FULL_RESULT": "success" if required == "true" else "skipped",
                "ANDROID_PR_RESULT": "skipped" if required == "true" else "success",
                "BROWSER_RESULT": "success",
            }
            for name in ("BROWSER_RESULT", "ANDROID_PR_RESULT"):
                for outcome in (None, "failure", "cancelled", "", "unknown", "skipped"):
                    if name == "ANDROID_PR_RESULT" and required == "true" and outcome == "skipped":
                        continue
                    with self.subTest(full_required=required, name=name, outcome=outcome):
                        env = dict(baseline)
                        if outcome is None:
                            env.pop(name)
                        else:
                            env[name] = outcome
                        self.assertEqual(self.invoke_cli(env), 1)

    def test_every_job_outcome_combination_is_fail_closed(self):
        # Exhaustively exercise the actual production predicate without starting
        # a Python interpreter for every row of the expanded six-job matrix.
        production = runpy.run_path(str(ROOT / "scripts/ci-status.py"))
        self.assertEqual(production["RESULT_NAMES"], NAMES)
        outcomes = ("success", "failure", "cancelled", "skipped", "", "unknown")
        for required in ("true", "false", "invalid", None):
            permitted = ALLOWED.get(required, set()) if required is not None else set()
            for values in itertools.product(outcomes, repeat=len(NAMES)):
                expected = values in permitted
                self.assertIs(production["assess"](required, dict(zip(NAMES, values))), expected,
                              (required, values))

    def test_cli_modes_missing_inputs_and_each_job_outcome(self):
        for required, configurations in ALLOWED.items():
            for values in configurations:
                baseline = {name + "_RESULT": value for name, value in zip(NAMES, values)}
                baseline["FULL_REQUIRED"] = required
                self.assertEqual(self.invoke_cli(baseline), 0)
                for key in baseline:
                    with self.subTest(mode=required, missing=key):
                        env = dict(baseline); env.pop(key)
                        self.assertEqual(self.invoke_cli(env), 1)
                for invalid_mode in ("", "invalid", "TRUE", "1"):
                    self.assertEqual(self.invoke_cli(dict(baseline, FULL_REQUIRED=invalid_mode)), 1)
                for name in NAMES:
                    for outcome in ("failure", "cancelled", "skipped", "", "unknown"):
                        with self.subTest(mode=required, name=name, outcome=outcome):
                            env = dict(baseline); env[name + "_RESULT"] = outcome
                            expected = tuple(env[key + "_RESULT"] for key in NAMES) in configurations
                            self.assertEqual(self.invoke_cli(env), 0 if expected else 1)


if __name__ == "__main__":
    unittest.main()
