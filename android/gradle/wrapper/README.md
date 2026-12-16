# Gradle wrapper provenance

The checked-in wrapper selects Gradle **9.9.4** and the binary distribution. Its JAR and distribution checksum were independently compared with Gradle's version-specific official checksum endpoints. The JAR remains byte-identical to the previously pinned value. To regenerate the same pinned wrapper:

```sh
# Regenerate the complete wrapper with the independently verified distribution pin.
gradle wrapper --gradle-version 9.9.4 --distribution-type bin \
  --gradle-distribution-sha256-sum b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b
```

The wrapper JAR is intentionally committed. Do not add it to `.gitignore`, replace it from an untrusted build, or update only part of the wrapper. Regenerate all wrapper files together and review their diff when upgrading Gradle.

## Pinned checksums

| Artifact | SHA-256 |
| --- | --- |
| `gradle-wrapper.jar` | `621008afc4f5d59357fcf06ffa644dd5aade5e091bdc363742710445f73cdaf8` |
| `gradle-9.9.4-bin.zip` | `b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b` |

The distribution and wrapper JAR checksums are published at:
<https://services.gradle.org/distributions/gradle-9.9.4-bin.zip.sha256>
<https://services.gradle.org/distributions/gradle-9.9.4-wrapper.jar.sha256>

`gradle-wrapper.properties` pins the distribution checksum with `distributionSha256Sum`, so Gradle verifies a downloaded distribution before use. The repository-level verifier also pins the checked-in JAR, the distribution checksum, and the expected HTTPS distribution URL:

```sh
# Verify JAR, distribution checksum and expected URL before executing Gradle.
make android-wrapper-verify
```

To avoid Java Properties/awk interpretation differences, the verifier uses `od` to check every raw byte before line parsing or comment skipping, rejecting NUL and other control bytes. It accepts only printable ASCII with LF line endings: unique, unescaped keys matching `[A-Za-z][A-Za-z0-9_.-]*`, exactly one `=` per property line, and single-line values. Leading key whitespace, continuation lines (trailing `\`), raw control characters (including CR), and duplicate keys are rejected. Ordinary `#`/`!` comments and blank lines are allowed; the checked-in escaped HTTPS URL remains required.

When upgrading, obtain both checksums from Gradle's official endpoints, regenerate the wrapper, review the scripts/JAR/properties changes, and update this document, `android/README.md`, `scripts/verify-android-wrapper.sh`, and `scripts/test_ci_android_wrapper.py` in the same change. Validate the PR's merge with the current base branch as well as the branch alone, so an automated wrapper update cannot leave the independent verifier on the previous version.
