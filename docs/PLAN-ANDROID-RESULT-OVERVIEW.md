# Android diagnostic result overview

Scope: reorganize the native on-device and remote-API report screen; no changes to probes, wire format, sharing or the route graph.

1. Lead with the observation point, one scoped conclusion, independent check counts, a representative observation and one relevant next check. Preserve missing measurements and analysis limitations. Use fixed Korean/English copy; never use producer descriptions or addresses for this summary.
2. Keep check-by-check results and finding evidence individually accessible through labeled, initially closed details. Leave route/geo/raw/share and owner retirement intact.
3. Verify the mounted Activity with producer reports (including attention with all checks passing), unavailable/interrupted local checks and narrow Korean/English layouts. Run the canonical Android host tests, lint and both APK builds. Host UI and loopback checks are not physical-device tests.

Verification: `make test`, `make build`, and `make android-check GRADLE_FLAGS=--offline` passed on the feature branch. Both Android unit suites completed without failures, errors or skips; exact totals are in the test XML. The real HTTP loopback check exposed the received 503, expected 200, and next check in the Activity. The 360dp Korean viewport test covers simultaneous greeting limitations and DNS failure; the 320dp English test covers 2× text. The scroll regression originally left the heading offscreen despite report focus; tests assert full on-screen bounds after publication and prevent a queued scroll from moving a replacement report. No installation or physical-device accessibility claim.

Review regressions: a timeout no longer erases a completed trace attempt; a wholly interrupted trace recommends retrying without assuming a route exists. Missing HTTP evidence is identified even without a linked finding. Scope details expose each distinct validated signal/reason category without exposing producer reasons or addresses.
