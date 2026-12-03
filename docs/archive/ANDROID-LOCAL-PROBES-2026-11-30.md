# Android on-device probing

## Scope and preserved work

User requested diagnostics without an external API configuration. Existing uncommitted roadmap/contract/SDK work is preserved. No commit, push, deployment, dependency upgrade, root requirement or background scanning is authorized by this change.

Default mode becomes **This device**. Existing remote API operation remains an explicit opt-in mode. An API URL, bearer, capabilities request or enrichment endpoint must never be required or contacted in local mode. Probes run only after the user presses Run, against the entered targets; no automatic network discovery or subnet scan.

## Product contract

- Native DNS resolution, TCP connect, HTTP/HTTPS status and TLS verification, plus bounded server-first greetings for SSH/SMTP/submission/SMTPS/IMAP/IMAPS/POP3/POP3S.
- Local traceroute returns explicit `traceroute_unavailable`, with no invented hops, successful reachability or automatic remote fallback. No ICMP/root/native traceroute support is claimed.
- Local DNS uses the device/system resolver. Private/LAN and loopback targets are legitimate explicit diagnostic inputs. No remote public-server SSRF policy is loosened.
- TLS uses platform trust and hostname verification. No trust-all, disabled hostname checks or insecure retry. HTTP is an explicitly selected cleartext diagnostic request, not a credentialed API transport. No authentication, cookies, proxy, redirect following, service commands or response-body download.
- HTTP measures status/header receipt only, not body completion or server internals. Raw target credentials are rejected. Header/greeting bytes are bounded and are not reflected in error messages.
- Actual observations are emitted as an existing parser-valid report, without fabricated analysis. Local raw JSON identifies `observation_point: android_device`; UI and human export identify this phone, never the API server. API-generated report formatting remains unchanged.
- Existing result rendering, cancellation, owner fencing, rotation retention and safe/raw sharing remain in use. Mode changes invalidate any active/ready owner and stale callbacks cannot publish. Process recreation restores the selected nonsecret mode/draft, not in-flight execution or credentials.
- Local enrichment/Geo/IP-context APIs are disabled; their absence is disclosed rather than populated with invented data.

## Executable resource policy

- At most the existing 20 targets; one attempt per supported target, sequential target execution.
- Per-target deadline is the selected 100–30000 ms, capped by the request's remaining 60000 ms total monotonic budget. Remaining targets after total exhaustion receive timeout outcomes without new I/O.
- Process-shared local execution capacity: at most two workers, no unbounded pending queue. Physical worker occupancy is retained through noncooperative completion; new activity/session instances cannot reset capacity.
- Process-shared system DNS capacity: at most two workers, no unbounded queue. Cancellation/timeouts do not release a still-running native resolver's physical slot. Address count cap 64; at most eight connection candidates with remaining-time allocation.
- One currently owned socket per sequential probe; cancellation and target deadline close it, including TLS and slow header/greeting paths. Late sockets are closed before use.
- HTTP headers at most 32768 bytes with bounded lines; greetings at most 4096 bytes. No response-body accumulation, redirect chains, subprocess or native helper invocation. Output must satisfy existing transport/parser limits.

## Implementation ownership

1. Local engine: new `network/LocalProbeTransport.java` and dedicated new engine tests/helpers only. Public seam: no-arg constructor; `newCall(ReportRequest)`; `Call.execute()` returning `LocalProbeTransport.Response` (`rawJson()`, `report()`); thread-safe `Call.cancel()`; checked `TransportException` for whole-call cancellation/invalid runtime execution.
2. Session/UI: DiagnosticsSession, MainActivity, mode layout and ko/en strings; local observation-aware presentation/export overloads; dedicated tests and minimal explicit-remote setup adjustments to existing tests. Preserve old export signatures and remote byte behavior.
3. Parent: integration, documentation, full gates and independent adversarial review. No overlapping file ownership.

## Acceptance

Write and observe failing behavior before each implementation slice. Exercise real loopback sockets through the native engine, including HTTP 200/503/redirect, invalid inputs, DNS, TCP refusal, TLS trust/hostname behavior, timeout, cancellation, oversized/slow headers and greetings, repeated cancellation and bounded admission. Exercise default blank-API Activity Run through the production session/engine into rendered results, not just a mocked transport. Verify explicit remote mode still calls capabilities/report, local mode performs zero such calls, input/mode changes and rotation fence stale completion, and sharing identifies the observation point.

Run canonical `make android-check` (both variants, lint, APK build), existing Go/Web gates affected by shared documentation/contracts, and independent review. Inspect actual APK artifacts. Physical-device/emulator execution is a separate acceptance level: host/Robolectric loopback evidence is not device radio/network proof. Preserve existing failures and report any unavailable device tooling honestly.

## Independent plan review constraints

The read-only architecture review found no redesign blocker and identified these acceptance obligations:

- Observation authority is the captured execution mode, never a remote JSON marker. A remote response carrying `observation_point: android_device` must still render/export as remote. Switching remote to local must retire IP-context and credentials from execution, not just hide their controls.
- Configure endpoint identification (`HTTPS`) with the original host before the TLS handshake. Verify trusted matching, trusted wrong-host, untrusted and IP-SAN cases, with zero application bytes before successful verification. Host JVM TLS and actual Android TLS providers remain different evidence levels.
- Cancel/deadline must close the underlying raw socket before potentially blocking TLS close work. A previous target's delayed watchdog cannot close a successor's socket. Process-level physical resolver/execution occupancy survives replacement Activity/session owners.
- Parser-compatible `traceroute_unavailable` is not proof of an unreachable destination. Its local visible result and human export must say that traceroute is unavailable and reachability was not tested.
- Raw-socket cleartext HTTP is an intentional explicit local diagnostic exception, not relaxation of remote API HTTPS policy. Existing debug user-CA trust and release system-CA policy remain unchanged.

Device preflight: both available SDK roots lack an emulator executable and AVD configuration. The existing adb devices query timed out (including a bounded retry). Do not claim no connected devices or successful physical-device validation from that result.

## Integration review history

- HTTP informational responses now share the original header-byte/line budget and target deadline. At most eight non-101 interim responses are accepted before a final status; 101 is terminal without reading upgraded data. The eight new real-loopback regressions first failed, then passed with all existing engine tests on both variants.
- Local capacity exhaustion and checker failure are displayed/exported as unavailable probes with destinations not tested. All-unobserved reports do not claim network unreachability; legacy remote formatting remains unchanged.
- Initial full Android testing found a cross-class FileProvider fixture-cache leak in the new real raw-share test. Preserve the unchanged existing provider test and exact ContentResolver byte assertions while isolating the new fixture. Preliminary lint and debug/release APK assembly passed; this is not a final full-gate result.
- Independent lifecycle review reproduced retired Activity Run/Cancel authority after rotation, including a real remote API request mislabeled as device observation. This blocks acceptance. Repair must reject retired action entry points and bind provenance to captured execution ownership, then rerun the original external probes and fresh canonical gates.
- Independent engine review reproduced an oversized SSH identification being marked healthy. The corrected engine enforces 255 bytes including CRLF; 41 focused tests per variant pass. The original unchanged 14 adversarial tests then passed independently on both variants against engine SHA-256 `cdb9b0113acc518ed519741b2259a9a0d69a7650791295a1dddc024601459295`. Evidence: `/home/piecer/.hermes/cache/scratch/native-engine-review.PMKzpUDe/ssh-fix-{summary,receipt}.json` and archived variant XML. This closes the scoped engine blocker, not the lifecycle/full-gate/device obligations above.

## Final host acceptance — 2026-11-30

The integration blockers above are closed. Retired Activity actions now require the current retained action owner and valid lifecycle authority, including reentrant config creation and sharing callbacks. Session provenance/config is captured against the execution owner before LOADING delivery, survives synchronous completion and rotation, and is not inferred from a checkbox or remote JSON marker. Credential-bearing execution config is released on cancellation, invalidation, error and destruction.

- Fresh parent `make android-check`: **848 tests / 55 suites on each debug/release variant**, zero failures/errors/skips; strict result-collection verification, lint and both APK builds passed. Source hashes were unchanged across execution. Evidence: `/home/piecer/.hermes/cache/scratch/checknetwork-local-final-6HM5A5/` (canonical log, source receipt, archived full XML).
- Independent lifecycle acceptance: **172 tests / 17 suites on each variant**, zero failures/errors/skips, including the original unchanged three retired-owner probes, 15 lifecycle regressions, production local-loopback tests and unchanged raw-provider tests. The original failures are preserved; this is a fresh independent live-tree rerun. Evidence: `/home/piecer/.hermes/cache/scratch/local-mode-authority-acceptance.lyyvlrgd/`.
- Independent engine acceptance: original unchanged **14 adversarial tests on each variant**, all passed; no remaining executable blocker in the reviewed engine scope. See the SSH-fix receipt above.
- Fresh parent `make test`, `make web-test-syntax`, `make vet`, `make build` and `git diff --check` exited zero. These are separate from the Android gates and do not imply completion of all P1/P2/P3 roadmap work.
- APK inspection confirmed package `com.checknetwork.app`, launchable `MainActivity`, target SDK 35 and INTERNET permission. Both ZIP integrity checks passed; debug signature verification passed and its DEX includes the local engine. Debug SHA-256: `ab6c17fbccc8b4bc16d67a86693cc8fef17056d9f5b81f646682b50ad049b6b9`; unsigned release SHA-256: `7170ae035e1c7d2b3a06e9bf45bd3df78d89e8e169f93b8b1cee46212b1548df`.
- Lint has zero errors, with 35 debug / 33 release warnings; Gradle deprecation warnings remain. Release assembly is unsigned, not a published/install-verified release.

Host implementation and reviewed integration are accepted. Physical Android execution, Android-provider TLS behavior, Wi-Fi/mobile-radio behavior and minified APK runtime remain unverified: the earlier bounded adb queries timed out and no emulator/AVD was available. No installation, commit, push or deployment was performed for this local-probing change. Local traceroute, Geo enrichment and automatic root-cause analysis remain explicitly unsupported rather than synthesized.