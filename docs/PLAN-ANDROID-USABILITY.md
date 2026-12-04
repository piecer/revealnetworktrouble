# Android form usability improvements

Status: implemented and independently reviewed; current-main host Android integration passes. Physical-device acceptance remains open. The authorized follow-up publication is recorded separately from the original implementation below.

## Goal
Make check selection and target entry easier in the existing native Android app, without replacing diagnostics, changing wire contracts, saving credentials, or silently rewriting user addresses.

## Observed starting points
- A dropdown mixes 13 check kinds with little guidance.
- Target examples disappear as soon as text is entered; inputs lack deliberate IME navigation.
- Validation errors are presented away from the offending field.
- New targets do not explicitly receive focus; removing a target at the limit does not explicitly restore Add availability.

## Ordered implementation
1. Readable, labeled check-selection dialog with descriptive localized choices and persistent kind-specific input guidance; preserve all kinds and existing semantic selection.
2. Single-line address entry, explicit Next/Done navigation through visible applicable fields, focus newly added target, accessible clear action and meaningful remove affordance. Never submit a network request merely from an IME navigation action.
3. Localized field-specific validation and focus/scroll to the first invalid field. Preserve exact input and all strict request validation, inactive drafts, owner fencing, rotation, local/remote provenance and cancellation.

## Acceptance
- Behavioral RED→GREEN tests through actual Activity widgets, both debug/release.
- Actual dialog selection, applicable-field traversal, add/remove limit recovery, no implicit request, invalid-input focus, draft retention and retired-view authority.
- Narrow-screen/large-text layout checks, Korean/English resources, native rendered screenshot where supported; explicitly distinguish host rendering from physical-device/IME/TalkBack acceptance.
- Existing Android full unit suite, lint and debug/release assembly through the internally locked canonical launcher; no outer flock.
- Independent review against final source and fresh test evidence.
- The original implementation excluded external probing, device installation, credential persistence, backend/wire changes, commit and PR update. Follow-up Git publication is separately authorized; device installation and live probing remain outside scope.

## Original implementation verification (historical)
- Descriptive native selection dialog, persistent input help, visible-field IME navigation, field-local errors, clear/remove controls and raw draft preservation implemented in the existing Activity.
- Initial full run caught four release-only ReportRecreationActivityTest failures: static config prevalidation bypassed the existing connection-config factory. Preserve `/home/piecer/.hermes/cache/scratch/form-usability-full-gate.log` as failure evidence.
- Correction constructs the config exactly once through that factory, reuses its result and fences both success and exceptions by owner/generation. Existing policy and historical tests are unchanged. Exact closed local constructor messages map to localized field errors without a second factory call.
- Fresh full `make android-check GRADLE_FLAGS=--offline`: native CTest and both debug/release unit suites pass with no failures/errors/skips; lint and both APK builds successful. Exact test counts are retained in the archived XML, not asserted by this live plan. Gradle deprecation/lint warnings are not claimed absent.
- Full command log: `/home/piecer/.hermes/cache/scratch/form-usability-final-gate.log`; full unit XML: `form-usability-final-gate/android-gradle-o5lk91a4/after/` under the same scratch directory. Other launcher steps archive existing XML too; they are not additional test executions.
- Parent-bound 159-source manifest, receipts and APK hashes: `/home/piecer/.hermes/cache/scratch/form-usability-final-gate/verified-source-and-gates.json`.
- Host native Canvas checks cover Korean/English, 320/360dp and 2x text. Captures are mounted row/dialog images, not physical-device screenshots.
- Independent final review accepted the correction, verified the parent-executed full unit archive and unchanged historical tests, and freshly reran IME/focus/privacy/draft probes on both variants. All source hashes and both APK hashes matched before/after review. Parent verified those bindings and both fresh probe XML files at `/home/piecer/.hermes/cache/scratch/form-review-2qwzum7i/android-gradle-y81y7kqz/after/`. No remaining blocker was found within the reviewed host scope.
- Physical-device keyboards, TalkBack, installation and end-to-end device acceptance remain unverified. Release APK is unsigned; debug APK is available under `android/app/build/outputs/apk/debug/app-debug.apk`.

## Current-main follow-up integration
- Revalidated on main `76717e7c09c96fceace34fa6e8a2aa38ae6020fd`, with Gradle 9.9.3 and Android Gradle Plugin 9.5.3. The historical receipts above do not establish acceptance for this newer source/toolchain.
- Fresh independent source review passed the form changes, including the current result-overview integration, single config-factory admission, retired callbacks, raw drafts and credential exclusion. The reviewer inspected source; the parent executed the canonical gates.
- Final `make android-check` passes native CTest, the full debug/release unit suites without failures/errors/skips, both lint variants and both APK builds. This is the combined form/comparison candidate after the comparison literal-parser fix. Exact test inventory is retained in the archived XML, not asserted by this live plan.
- Source/APK binding and all four launcher receipts: `/home/piecer/.hermes/cache/scratch/android-followup-e2wyz3h3/android-verification-final.json`. Full unit XML: `final-full/android-gradle-05jgi0gw/after/` beneath that evidence root; full log: `android-check-final.log`.
- Fresh Korean/English narrow-width and large-font host Canvas captures were inspected. These prove host rendering and contract behavior, not physical keyboards, TalkBack or device installation.
