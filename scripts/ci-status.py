#!/usr/bin/env python3
"""Reject failed, cancelled, missing, or unexpectedly skipped CI jobs."""
import json
import os

RESULT_NAMES = ("QUICK", "SECURITY", "FULL", "MINGO", "ANDROID_PR", "BROWSER")


def assess(full_required, results):
    # One validated mode bit chooses the complementary Android/Full requirement.
    # Inactive jobs must still report success or their explicitly allowed skip.
    return (full_required in ("true", "false")
            and all(results.get(name) == "success" for name in ("QUICK", "SECURITY", "MINGO", "BROWSER"))
            and (results.get("FULL") == "success"
                 or (full_required == "false" and results.get("FULL") == "skipped"))
            and (results.get("ANDROID_PR") == "success"
                 or (full_required == "true" and results.get("ANDROID_PR") == "skipped")))


def main():
    required = os.environ.get("FULL_REQUIRED")
    results = {name: os.environ.get(name + "_RESULT", "") for name in RESULT_NAMES}
    passed = assess(required, results)
    print(json.dumps({"passed": passed, "full_required": required, "results": results}))
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
