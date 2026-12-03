# Pre-commit review and correction — 2026-12-03

This dated record extends, rather than rewrites, [the November host integration record](ANDROID-LOCAL-TOPOLOGY-2026-11-30.md). The user authorized reviewing the accumulated changes, committing on a separate branch and opening a PR. No merge, deployment or device installation is authorized by this record.

## Review scope and findings

The initial candidate contained 106 added/modified files and matched the preceding source-bound acceptance inventory. Three independent pre-commit reviews covered Android/native, DNS/HTTP/Web contracts, and build/CI/docs. The DNS/contract/Web review passed with scoped Go/race/Web execution. The other reviewers reproduced two P2 logic defects; neither reported a security finding. Initial broad parent gates passed, but were not used to waive the new findings.

1. **Unsent probe presented as an unknown hop.** The native deadline could expire during socket setup, before `send`, but returned the same TIMEOUT as a sent datagram with no reply. A delayed-setup production-core probe proved `status=3, sends=0`. Java then added a nonexistent unresponsive hop.
   - Appended internal `NOT_SENT` at ordinal9 without reordering existing native/Java values. Only the pre-send deadline branch uses it. Java marks an incomplete timeout without adding a node/link, preserving earlier observations and counters. Real sent-no-reply probes still produce unknown hops.
   - Added native zero-send/cleanup controls, real ten-field JNI roundtrip in an isolated host test library, wrapper mapping and full transport/parser regressions. The report schema, parser limits, JNI encoder and previous assertions remain intact.
   - Evidence: `/home/piecer/.hermes/cache/scratch/topology-presend-cycle1/RELEASE.md`. The unchanged original characterization now exits1 because it still asserts old TIMEOUT; its observed `status=9, sends=0` is interpreted explicitly, not mislabeled as a passing unchanged oracle.
2. **Launcher termination released custody before writers exited.** SIGTERM killed the launcher while an owned build child survived, allowing a second canonical invocation to enter and losing first-run archival.
   - Non-raising TERM/HUP/INT latches and an isolated per-command Linux subreaper retain cleanup authority across spawn, validation and archival. An unreaped leader anchors group signaling; detached descendants are handled only after kernel adoption. Both locks remain held until retirement acknowledgment and evidence completion.
   - Permanent tests cover both lock identities, a blocked second invocation, original/detached writers, outside sentinels, startup registration, failure precedence and archival signals. The controlled RED used original launcher bytes and identity-safe fixture backstops; unsafe rescue by a remembered reaped PGID was not reused.
   - Evidence: `/home/piecer/.hermes/cache/scratch/launcher-term-cycle1.hZWwb9/REPORT.md`. Synthetic final suite:17 methods,43 parameterized rows. These rows are not additional methods or real-JVM cancellation claims.

Linux/Python/C11/NDK/CMake prerequisites and launcher lifecycle limits were reconciled across current guides. Historical execution records remain unchanged.

## Fresh parent integration after correction

Evidence root: `/home/piecer/.hermes/cache/scratch/topology-pr-review-tc5nhm07/correction1/`.

- `make android-check GRADLE_FLAGS=--offline`: native CTest4/4, debug908 and release908 tests /65 suites each, zero failures/errors/skips, strict XML validation, lint and assembly.
- `make test`, `make web-test-syntax`, `make vet`, `make build`, then actual `scripts/ci-inner.sh`: all pass. This includes uncached Go test/race, Compose configuration, Web926, discovery11, launcher17, CI policy31 and a second full908-per-variant Android execution.
- The candidate's107 source files had zero drift across these runs. `source-before.json`, archived per-command receipts and `verification.json` bind the actual output. Subsequent documentation-only closeout is separately checked.
- This establishes normal real Gradle/JVM integration of the revised launcher. Catchable-signal lifecycle behavior is established by controlled owned writer fixtures, not by cancelling an actual production JVM build.
- All four ABIs, ZIP/ELF16KB alignment, JNI symbols, ZIP integrity and the debug signature were inspected on the fresh APKs. Debug SHA256: `c117bcd6add89d7b956fa05f29aa3dac9f70b97a1fcdc04426d6eb191d84ca20`; unsigned release: `11d88fb785b42e80d8e289fec3a9081550e8c7e18ef3981f420b3963c73b7fe4`. These supersede the preceding APK identities for this candidate.

The initial native/JNI independent review remains evidence for its original exact source. The changed core/header/wrapper in this correction require the fresh targeted controls above; the old large assertion count is not relabeled as a run of the new bytes. The original Android reviewer independently accepted the correction: canonical30/30 per variant, CTest4/4, actual delayed-setup JNI, and the unchanged original probe with an explicit external NOT_SENT assertion. Parent verified all15 released source hashes and the archived XML totals. Receipt: `/home/piecer/.hermes/cache/scratch/topology-presend-cycle1/independent-review/review-proof.json`. The original build reviewer also accepted the correction after a fresh17-method/43-subtest run: all12 controlled-writer cases retained both locks, blocked the successor, retired/reaped writers before rescue and preserved outside sentinels. Parent verifies the source hashes and structured receipt at `/home/piecer/.hermes/cache/scratch/launcher-rereview.Xgp8V1/review-short-tmp.json`. The first nested-TMPDIR fixture run exceeded the UNIX socket pathname limit and is retained separately; unchanged sources passed with the standard short scratch TMPDIR. Current guides document the Linux/procfs and catchable-signal limits. All three pre-commit review groups now pass; no blocking finding remains in this reviewed scope.

## Unchanged limitations

Physical Android/kernel/SELinux, routed Wi-Fi/mobile paths, minified device runtime and TalkBack remain unverified. Loopback and synthetic multi-hop are distinct evidence. No Geo/automatic diagnosis/native3D/pinch/aliases claim is added.

The launcher requires Linux procfs, waitid/WNOWAIT and subreaper support. TERM grace/KILL escalation does not promise a global retirement deadline if the kernel cannot reap a process. Missing retirement acknowledgment retains locks and requires reconciliation. SIGKILL, process crash, host loss and JVM lock-FD inheritance safety are not claimed. Do not delete locks or use global/name-based process killing to bypass custody.

The prior Web partial-CANCELLED/failed-prefix and Go never-started-timeout interpretation caveats remain separate; universal cross-runtime parity is not claimed. Full hosted security/release scanning and GitHub CI outcomes remain separate from the local gates reported here.
