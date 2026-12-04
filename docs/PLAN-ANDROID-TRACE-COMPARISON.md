# Android traceroute comparison

Status: implemented; current-main host Android integration and independent review pass after the literal-address correction below. Form usability is included in the authorized follow-up publication. Physical-device and live routed-network acceptance remain open.

## User-facing goal
Combine targets and repeated traceroute attempts from the current report in one readable graph, while keeping every original attempt inspectable. This is not cross-run history and does not add network probes.

## Existing behavior and reason
The report model retains all attempts, but the Canvas places every route in a separate lane. Default aggregate projection includes only completed attempts; when none complete the view picks a single observed prefix. Excluding failed attempts protects completed-route semantics, but hiding the other observed prefixes and duplicating shared hops limits comparison.

## Required changes
- Default comparison visibly combines available observations across targets/attempts. Identify completed, interrupted and no-observation routes separately; never promote partial paths into completed statistics or claim destination reached.
- Share display nodes only for defensibly matching observed addresses at the same TTL within this report; repeated addresses at different TTLs and unknown hops must remain distinct. This is an observed-address grouping, not proof of physical router identity.
- Preserve raw report, route/attempt identity, RTT per observation, existing strict parser/wire fields, and existing completed-only model projection contract. A shared node must expose its contributing observations, not silently select one RTT.
- Show shared path branches/rejoins and meaningful route distinction; preserve graph zoom/pan/node interaction, inferred gap markers, consecutive Unknown folding and responsive tails when Unknown is hidden.
- Offer clear combined/individual selection and explicit inclusion/filtering of interrupted observations; retain every route in the catalog including empty/unavailable attempts.
- Keep hard bounded graph rendering and truthful displayed/omitted coverage; prove no dangling edges and fair prefixes on maximum input.

## Acceptance
Behavioral RED→GREEN model/View tests on both Android variants; existing tests unchanged unless an intentionally superseded UI expectation is explicitly explained. Parser-valid multi-target/multi-attempt fixtures for shared prefix, divergence/rejoin, duplicate IP at different TTLs, all-partial and mixed outcomes, unknown gaps and maximum bounds. Real native Canvas inspection at narrow width plus actual Activity publication/retirement behavior. Preserve exact previous usability sources. Full canonical Android unit/lint/APK gate and independent final review. Fixture topology proof is distinct from real Android/transit-network acceptance; no external probing or device installation.

## Original implementation and verification (historical)
- Comparison groups valid numeric observed IP addresses at an exact matching TTL, including equivalent IPv6/mapped IPv4 spellings. Symbolic source labels, Unknowns and ambiguous compact TTL ranges remain occurrence-scoped.
- Default comparison includes interrupted observations, with a visible toggle and explicit outcome counts. Shared nodes retain per-observation RTT, contribution selection and route-colored curves. Original completed-only projection and raw report facts remain unchanged.
- Native host Canvas captures show branching/rejoining paths, shared-node RTT ranges and distinct interrupted/inferred strokes. Mounted Activity fixture publication, rotation retirement and cancelled detached publication are exercised. These are fixture/host results, not Android-device or transit-route evidence.
- Full canonical `make android-check GRADLE_FLAGS=--offline` passed native CTest, both unit variants, lint and both APK builds. Exact counts live in archived XML rather than this live plan. Warnings are not claimed absent.
- Full log: `/home/piecer/.hermes/cache/scratch/trace-comparison-full-gate.log`; actual full unit archive: `/home/piecer/.hermes/cache/scratch/trace-comparison-full-gate/android-gradle-lveswza8/after/`.
- Source/APK binding and launcher receipts: `/home/piecer/.hermes/cache/scratch/trace-comparison-full-gate/verified-source-and-gates.json`. Prior usability sources and historical tests are preserved; only the owned existing topology model/View differ from that earlier acceptance.
- Behavioral RED/GREEN and screenshot evidence: `/home/piecer/.hermes/cache/scratch/trace-comparison-evidence/source-and-evidence-manifest.json`. An initial unchanged native JNI prerequisite failure and fixture-construction failures are retained separately, not represented as behavioral RED success.
- Independent final review accepted the exact sources, reran historical topology cases plus independent parser/producer/selection probes, and verified route recovery after filtering the combined view empty. Parent checked fresh XML counts, distinct test identities, current source hashes and APK hashes. Evidence: `/home/piecer/.hermes/cache/scratch/trace-comparison-independent-review/review-verdict.json` and sibling `REVIEW.md`.
- Maximum-envelope individual-route recovery is verified; simultaneous visual distinguishability of every curve is not claimed. No physical-device/OEM accessibility or live routed-network acceptance is claimed.

## Current-main follow-up integration
- Revalidated on main `76717e7c09c96fceace34fa6e8a2aa38ae6020fd`, with Gradle 9.9.3 and Android Gradle Plugin 9.5.3. Historical source/APK receipts above are retained, not substituted for current acceptance.
- Fresh independent review found that a character whitelist before `InetAddress.getByName` still permits Android resolver fallback for malformed IPv6. Comparison identity now uses bounded pure-byte parsing through the unchanged `GeoAddressPolicy.parse`, local case normalization, strict embedded IPv4 conversion and exact IPv4-mapped normalization. Invalid labels stay occurrence-scoped; raw observations and public-Geo admission remain unchanged.
- `TopologyComparisonLiteralAddressTest` adds literal-parsing and no-network dependency regressions. Before correction, both variants failed on the resolver dependency and invalid embedded-IPv4 grouping; after correction, the focused topology/Geo suites passed. Exact inventory and outcomes remain in the archived XML and parent readback: `literal-fix-dgtqgk7i/` and `literal-fix-parent-verification.json` under `/home/piecer/.hermes/cache/scratch/android-followup-e2wyz3h3/`.
- Independent re-review closed the resolver finding. Compiled-class no-network dependency checks and host semantic tests are not physical Android StrictMode or intercepted DNS measurements.
- Final parent-executed `make android-check` passes native CTest, the full debug/release unit suites without failures/errors/skips, both lint variants and both APK builds. Source/APK hashes, exact unit inventory and all launcher receipts are bound in `android-verification-final.json`; full log: `android-check-final.log` under the same evidence root.
- Fresh host-native captures preserve visible branching/rejoining curves, shared-node RTT sectors and contribution controls. Physical-device/OEM accessibility, external transit routes and simultaneous legibility of every maximum-envelope curve are still not claimed.
