# Android local topology — host integration record, 2026-11-30

This is a dated execution record, not a live test-inventory promise. The active scope and acceptance limitations are in [the topology plan](../PLAN-ANDROID-LOCAL-TOPOLOGY.md). No commit, push, release, installation or deployment is implied.

## Implemented path

Default local/no-API Activity → session → bounded Java orchestration → real rootless UDP JNI → strict report parser → native 2D graph and privacy-preserving human export. Full attempts and interrupted observations remain in raw JSON. Host IPv4/IPv6 loopback establishes actual transport execution; synthetic multi-hop fixtures establish projection/maximum-envelope properties, not physical Android router behavior.

## Reproduced findings and repairs

- Original maximum responsive IPv6 report exceeded the unchanged aggregate string budget: 1,004,007 characters versus 1,000,000. Shortened opaque non-origin node IDs retain attempt/TTL identity and linked facts. The unchanged diagnostic now contains 769,047 characters; stronger long-host/IPv6/scope/tuple cases contain 929,387. Exact comparison changes only intended IDs and generated root UUID. All 200 attempts, 6,200 attempt nodes and 6,000 links, plus representative duplication, remain.
- Narrow maximum-length route Reset previously placed endpoint centers at -90/450 for width360. Real viewport fit and a fit-aware zoom floor produce 25.161291/334.8387. Dense overview nodes still overlap; selection, zoom/pan and the inspector provide readable detail. Fit is not an all-label legibility claim.
- CI bypassed launcher locking/archival, and the old lock depended on TMPDIR. The stable checkout lock is now `android/.gradle/checknetwork-gate.lock`, independent of evidence paths and checkout aliases. CI uses the canonical launcher. Local-properties native-path discovery, mutation gates and archive-failure exit precedence are covered by permanent regressions.
- The old session test's unconditional traceroute-unavailable expectation failed on both variants. It now requires real native local success with all five attempts reached. The original explicit unsupported-injection coverage remains.
- Historical numerical test inventories in the live basic-probing plan broke the documentation contract. The original record was moved into [the dated archive](ANDROID-LOCAL-PROBES-2026-11-30.md), while the live document links the current topology scope. No documentation assertion was disabled.

Repair evidence:

- `/home/piecer/.hermes/cache/scratch/java-envelope-fix.0hi4vejt/REPORT.md`
- `/home/piecer/.hermes/cache/scratch/topology-fit-fix.b0bl0z6b/RESULT.md`
- `/home/piecer/.hermes/cache/scratch/native-build-repair-u5bie1k_/REPORT.md`

## Fresh parent integration

Evidence root: `/home/piecer/.hermes/cache/scratch/topology-final-integration-tdg68hyq/`.

- `make android-check GRADLE_FLAGS=--offline`: passed native CTest, 904 tests / 65 suites on each debug/release variant, strict fresh-result checks, lint and APK assembly. Zero test failures/errors/skips.
- `make test`, `make web-test-syntax`, `make vet`, `make build`, `git diff --check`: passed. Web inventory was 926; CI policy31; native discovery10; launcher8.
- Actual `scripts/ci-inner.sh` passed all gates with installed dependencies: uncached Go, Compose configuration, Web, syntax, uncached Go race, vet/build, Android bootstrap/environment, both complete Android variants, lint and assembly. It independently executed 904 tests / 65 suites per variant and archived results under its canonical lock. The outer dependency-installing `make ci` target and hosted CI were not run.
- Both actual gate sequences preserved their source manifest: 508 selected repository files, zero hash drift. `source-before.json`, `source-after.json` and `verification.json` bind the run. Later acceptance-document updates are not retroactively included in that manifest.
- `android-check.log`, `go-web-ci.log` and each Gradle `receipt.json` preserve executions. Synthetic launcher fault tests intentionally produce nonzero child receipts; their passing enclosing regression suite is distinct from actual product Gradle failures.
- Lint had no errors; warnings remain: debug44, release42. Gradle deprecation warnings remain.

The invocation reset inherited HUP disposition and used offline Go/npm/Gradle settings. Those flags are not a kernel-level network-isolation claim. No routed diagnostic target traffic or service deployment was performed.

## Packaged artifacts

Copies were taken while holding the canonical checkout lock and verified against the build outputs. Both have four ABIs (armeabi-v7a, arm64-v8a, x86, x86_64), intact ZIPs, 16-KB ZIP/ELF alignment and the exported JNI entrypoint. Package is `com.checknetwork.app`, minSdk26/targetSdk35. Debug signature verification passed; release remains unsigned.

- Debug: `/home/piecer/.hermes/cache/scratch/topology-final-integration-tdg68hyq/apks/app-debug.apk`
  - SHA-256 `8b52fbefb0666b694fc3776b2d0840b2a4ee2d71b4539ebfd9a660f1009af314`
  - 3,086,742 bytes.
- Unsigned release: `/home/piecer/.hermes/cache/scratch/topology-final-integration-tdg68hyq/apks/app-release-unsigned.apk`
  - SHA-256 `5c23ea68d4c8fb10d7894cbaac9d874fd46f750095c2ceb84c9fb761448ee32d`
  - 427,156 bytes.

These are dirty-checkout host-built artifacts, not clean-commit/reproducible-release or physical-device runtime evidence.

## Final property-parser repair and parent replay

Independent Java Properties comparison confirmed that an odd terminal backslash without a newline dropped an explicit native-path override in Python and permitted fallback discovery. The original failing differential fixtures remain in `/home/piecer/.hermes/cache/scratch/native-build-revalidate.667C48Pp/`. Parent added a permanent regression spanning NDK/CMake, invalid/empty/valid overrides and EOF/LF/CRLF/CR endings. It first failed six subcases, then passed after flushing a terminal continuation through the existing parser. No SDK or user configuration was edited.

Final helper SHA-256: `f126168e5a860c6d4a687b42661018767cf980b48bbc1c10ebbbd675bfbb06a4`; final discovery-test SHA-256: `e9e82ba685c806e7195951ed7e4810c8dd0198b6086e6f06b5d8f1dc9e225b71`.

Fresh parent canonical and actual CI-inner runs after this last code edit both passed. Evidence: `/home/piecer/.hermes/cache/scratch/topology-final-integration-tdg68hyq/post-eof/`. Each again executed 904 tests / 65 suites per Android variant with zero failures/errors/skips; Web926, discovery11, launcher8 and CI policy31 passed, together with uncached Go race, lint and build. The 508-file source inventory had zero drift across these final runs; the only changes from the preceding integration source were the helper and its regression file. Both resulting APKs are byte-identical to the previously inspected archived artifacts, verified under the checkout lock. `post-eof/verification.json` records exact XML paths and APK bindings.

## Remaining acceptance boundaries

The original Java reviewer independently accepted the maximum-envelope repair at exact source hash `bc47affea6fe5838646b43179f6e8caaa851cf1f5701b4bcdf67bbee53a717b9`. Fresh unchanged-original plus permanent regressions passed 6/6 per variant, with complete raw-fact equivalence after only ID/UUID normalization. All 14 repair-scope artifacts also passed Web parsing and Go semantic checks. Parent independently verified the live hash and archived XML counts. Evidence: `/home/piecer/.hermes/cache/scratch/java-envelope-independent-recheck.i87oen30/REVIEW.md`.

The original UI reviewer independently accepted Reset-to-fit at exact View hash `72781e4ecdc097c3f867b8ebcb5f567aac4b96a1402d2709a960033783e92d0f`: fresh focused34/34 and original independent6/6 per variant, including real JNI graph/share/rotation and the unchanged Reset assertion. Parent verified the live hash and archived XML counts. Fresh images confirm endpoint containment while retaining the dense-overview limitation. Evidence: `/home/piecer/.hermes/cache/scratch/topology-fit-independent-acceptance.rldbds_e/REVIEW.md`.

The original build reviewer's first executable revalidation was blocked by an execution-approval timeout: its combined source-binding/regression command did not run. That historical nonexecution is preserved in `/home/piecer/.hermes/cache/delegation/live/deleg_dbc951ec/task-0.log`. The user subsequently explicitly approved resuming the bounded source-hash and owned-scratch lock/CI/property-parsing controls. Parent preparation then actually verified all 15 repair-manifest hashes and freshly passed the 18 discovery/launcher regressions before returning the remaining checks to the original reviewer. This superseded the approval blocker for that scope only. The continuation-at-EOF edge was subsequently reproduced and repaired as recorded above. The earlier independent native core/JNI review remains hash-bound and separate.

Final independent build/CI acceptance is now recorded in `/home/piecer/.hermes/cache/scratch/native-eof-recheck.GdeghQMM/REVIEW.md`. The unchanged Java differential harness passes all five original cases with zero mismatches; all invalid/empty overrides are rejected. The new permanent regression passes its 24 subcases. All 15 scoped source hashes bind the final candidate, with the other 13 unchanged; preceding independently passing lock/CI controls are retained as inherited, source-bound evidence rather than relabeled as fresh execution. Parent verified the final manifest and structured receipt. Together with the final parent replay, all requested host implementation/integration review blockers are closed.

A fresh bounded adb query again returned exit124. Neither SDK has an emulator executable; no AVD configuration was found. This is a tooling blocker, not proof that no device is connected. Android kernel/SELinux, actual transit routers, Wi-Fi/mobile networks, minified device runtime and TalkBack remain unverified. Geo, automatic cause analysis, native 3D, pinch and aliases are not claimed.

Known cross-consumer caveats remain: Web rejects injected cancelled-partial reports and can label failed prefixes complete in its legacy adapter; Go analysis flags never-started trace timeout results without counters. Android local presentation does not invoke those consumers. The repaired maximum-envelope outputs pass both Android and Web parsing, but universal cross-runtime parity is not claimed.
