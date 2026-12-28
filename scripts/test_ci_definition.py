#!/usr/bin/env python3
"""Repository-specific CI contracts; actionlint handles the workflow schema."""
from pathlib import Path
import hashlib
import json
import shlex
import re
import unittest
import os
import shutil
import tempfile
import subprocess
import sys
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


class PipelineDefinitionTests(unittest.TestCase):
    def test_release_builder_and_archive_contract_use_the_reviewed_ci_toolchain(self):
        # Keep the independently pinned image, compiler and offline contract together.
        version = "1.27.5"
        builder = "sha256:3e9fdd830830e9c6005d172aefd8a14aa1fd193c9975c6cb244b7810173f6d1a"
        required = {
            "Dockerfile": ("FROM golang@" + builder + " AS build", "/checknetwork-api: go" + version),
            ".github/actions/toolchain/action.yml": ("go-version: '" + version + "'",),
            "scripts/verify_api_archive.py": ('go_version="go' + version + '"',),
            "scripts/verify_api_archive_test.py": ('GO_VERSION = "go' + version + '"',),
            "cmd/checknetwork-api/release_lifecycle_fake_test.go": ('"go_version":"go' + version + '"',),
            "cmd/checknetwork-api/operations_contract_test.go": ('/checknetwork-api: go' + version,),
            "README.md": ("GOTOOLCHAIN=go" + version + " go run ./cmd/checknetwork-api",),
            "README.en.md": ("GOTOOLCHAIN=go" + version + " go run ./cmd/checknetwork-api",),
            "CONTRIBUTING.md": ("Go " + version,),
            "SECURITY.md": ("Go " + version,),
            "docs/CI.md": ("golang:" + version + "-trixie", builder),
            "docs/ARCHITECTURE.md": ("Go " + version,),
            "docs/OPERATIONS.md": ("Go `" + version + "`",),
            "docs/TESTING.md": ("Go " + version,),
        }
        for name, snippets in required.items():
            with self.subTest(path=name):
                body = (ROOT / name).read_text()
                for snippet in snippets:
                    self.assertIn(snippet, body)
        for name in ("README.md", "README.en.md"):
            for line in (ROOT / name).read_text().splitlines():
                if "go run ./cmd/checknetwork-api" in line:
                    self.assertIn("GOTOOLCHAIN=go" + version + " go run ./cmd/checknetwork-api", line)
        self.assertEqual(re.findall(r"^FROM (golang@sha256:[0-9a-f]{64}) AS build$", (ROOT / "Dockerfile").read_text(), re.M),
                         ["golang@" + builder])
        self.assertEqual(re.findall(r"^        go-version: '([^']+)'$", (ROOT / ".github/actions/toolchain/action.yml").read_text(), re.M),
                         [version])
        for name in ("README.md", "README.en.md", "CONTRIBUTING.md", "docs/CI.md"):
            exports = re.findall(r"^export GOTOOLCHAIN=([^\s]+)[ \t]*$", (ROOT / name).read_text(), re.M)
            self.assertTrue(exports, name)
            self.assertTrue(all(value == "go" + version for value in exports), name)

    def test_ci_policy_executes_the_archive_compiler_regression_suite(self):
        expanded = subprocess.run(["make", "--no-print-directory", "-n", "ci-policy"], cwd=ROOT,
                                  env={**os.environ, "MAKEFLAGS": "", "MAKEOVERRIDES": ""},
                                  capture_output=True, text=True, check=True)
        commands = [shlex.split(line) for line in expanded.stdout.splitlines() if line.strip()]
        marker = commands.index(["printf", r"CI_OK: ci-policy\n"])
        for component in ("api", "web"):
            required = ["PYTHONDONTWRITEBYTECODE=1", "python3", f"scripts/verify_{component}_archive_test.py", "-v"]
            self.assertIn(required, commands[:marker])

    def test_npm_lock_contains_reviewed_security_fixes(self):
        # Audit feeds may lag a vendor advisory; keep the reviewed floor explicit.
        packages = json.loads((ROOT / "frontend/package-lock.json").read_text())["packages"]
        for name, minimum in (("source-map-js", (1, 2, 2)), ("undici", (8, 12, 4))):
            # Removed transitive dependencies need no floor; every installed copy,
            # including nested npm trees, must still meet the reviewed minimum.
            suffix = "node_modules/" + name
            for path, package in packages.items():
                if path != suffix and not path.endswith("/" + suffix):
                    continue
                with self.subTest(package=path):
                    value = package["version"]
                    self.assertRegex(value, r"^[0-9]+\.[0-9]+\.[0-9]+$")
                    version = tuple(int(part) for part in value.split("."))
                    self.assertGreaterEqual(version, minimum, path)

    def test_workflows_are_read_only_pinned_and_keep_failure_evidence(self):
        workflows = [ROOT / ".github/workflows/ci.yml", ROOT / ".github/workflows/release.yml"]
        files = [*workflows, ROOT / ".github/actions/toolchain/action.yml"]
        for path in files:
            body = path.read_text()
            for ref in re.findall(r"uses: ([^\s#]+)", body):
                if not ref.startswith("./"):
                    self.assertRegex(ref, r"^[\w./-]+@[a-f0-9]{40}$")
            for forbidden in ("continue-on-error:", "pull_request_target:", "contents: write", "secrets: inherit"):
                self.assertNotIn(forbidden, body)
        for path in workflows:
            body = path.read_text()
            self.assertIn("contents: read", body)
            self.assertIn("persist-credentials: false", body)
            self.assertIn("if: always()", body)
            self.assertIn("if-no-files-found: error", body)
            self.assertIn("timeout-minutes:", body)
            self.assertNotIn("paths:", body)
        ci = workflows[0].read_text()
        for required in ("pull_request:", "merge_group:", "schedule:", "name: CI required",
                         "needs: [quick, full, security, min_go, android_pr, browser]", "make ci-quick ci-workflows", "make ci-security",
                         "FULL_REQUIRED: ${{ github.event_name != 'pull_request' }}",
                         "if: github.event_name != 'pull_request'", "python3 scripts/ci-status.py",
                         "go-version-file: go.mod", "MINGO_RESULT: ${{ needs.min_go.result }}",
                         "ANDROID_PR_RESULT: ${{ needs.android_pr.result }}", "BROWSER_RESULT: ${{ needs.browser.result }}"):
            self.assertIn(required, ci)
        # The shared toolchain must not fall below the version go.mod declares.
        declared = re.search(r"^go ([0-9.]+)", (ROOT / "go.mod").read_text(), re.M)
        toolchain_version = re.search(r"go-version: '([0-9.]+)'", files[2].read_text(), re.M)
        if declared is None or toolchain_version is None:
            self.fail("the go.mod minimum and the CI toolchain version must both be readable")
        def key(value):
            return tuple(int(part) for part in value.split("."))
        self.assertGreaterEqual(key(toolchain_version.group(1)), key(declared.group(1)),
                                "the CI toolchain must be at least the go.mod minimum")
        release = workflows[1].read_text()
        for required in ("python3 scripts/ci-release-ref.py", "make ci-clean-archive", "make verify-release-real",
                         "make release", 'REVISION="$REQUESTED_SHA"', "sha256sum -c SHA256SUMS"):
            self.assertIn(required, release)
        toolchain = files[2].read_text()
        self.assertIn("make release-vuln", release)
        for required in ("go-version: '1.27.5'", "node-version: '22.23.1'", "java-version: '17.0.21+9'",
                         "platforms;android-37.0 build-tools;36.0.0"):
            self.assertIn(required, toolchain)

    def test_android_uses_only_verified_temurin_release(self):
        action = (ROOT / '.github/actions/toolchain/action.yml').read_text()
        steps = re.split(r'^    - ', action, flags=re.M)[1:]
        fetches = [step for step in steps if 'id: temurin_archive' in step]
        installers = [step for step in steps if 'uses: actions/setup-java@' in step]
        self.assertEqual(len(fetches), 1, 'download the pinned JDK without Adoptium API discovery')
        self.assertEqual(len(installers), 1)
        fetch, install = fetches[0], installers[0]
        for step in (fetch, install):
            self.assertIn("if: inputs.android == 'true'\n", step)
        self.assertLess(steps.index(fetch), steps.index(install))
        self.assertIn('distribution: jdkfile', install)
        self.assertIn("java-version: '17.0.21+9'", install)
        self.assertIn('jdkFile: ${{ steps.temurin_archive.outputs.path }}', install)
        digest = '8b9b611d917e3dfd8419d3566b5949226f69b052fed7e109c1368add1dfe8711'
        url = ('https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.21%2B9/'
               'OpenJDK17U-jdk_x64_linux_hotspot_17.0.21_9.tar.gz')
        shell = fetch.split('      run: |\n', 1)[1]
        self.assertIn(url, shell)
        self.assertIn(digest, shell)
        # Run the actual shell offline. For the download failure the bytes still
        # match the test pin, so ignoring curl's exit would incorrectly publish.
        with tempfile.TemporaryDirectory(prefix='jdk test ') as directory:
            tmp = Path(directory)
            curl = tmp / 'curl'
            curl.write_text('#!/bin/bash\nset -eu\n[[ "$*" == *"$EXPECTED_URL"* ]]\n'
                            'while [[ "$1" != --output ]]; do shift; done\n'
                            'printf fixture > "$2"\nexit "$DOWNLOAD_EXIT"\n')
            curl.chmod(0o700)
            fixture = hashlib.sha256(b'fixture').hexdigest()
            for code, pin in [('0', digest), ('22', fixture), ('0', fixture)]:
                with self.subTest(download=code, pin=pin):
                    output = tmp / 'outputs'
                    output.write_text('')
                    env = dict(PATH=directory + os.pathsep + os.environ['PATH'], RUNNER_TEMP=directory,
                               DOWNLOAD_EXIT=code, EXPECTED_URL=url, GITHUB_OUTPUT=str(output))
                    result = subprocess.run(['bash', '-e', '-o', 'pipefail', '-c', shell.replace(digest, pin)],
                                            cwd=tmp, env=env, text=True, capture_output=True)
                    if code != '0' or pin != fixture:
                        self.assertNotEqual(result.returncode, 0)
                        self.assertEqual(output.read_text(), '')
                    else:
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertTrue(output.read_text().startswith('path='))
                        archive = Path(output.read_text().strip().removeprefix('path='))
                        self.assertEqual(archive.read_bytes(), b'fixture')

    def test_android_ci_caches_dependencies_without_bypassing_verification(self):
        action = (ROOT / '.github/actions/toolchain/action.yml').read_text()
        steps = re.split(r'^    - ', action, flags=re.M)[1:]
        caches = [step for step in steps if 'uses: actions/cache@' in step]
        self.assertEqual(len(caches), 1, 'share one dependency cache between Android PR and Full')
        cache = caches[0]
        self.assertIn("if: inputs.android == 'true' && github.workflow == 'CI'\n", cache)
        self.assertEqual(re.findall(r'^        ([\w-]+):', cache, re.M), ['path', 'key'])
        paths = cache.partition('        path: |\n')[2].partition('        key: ')[0]
        self.assertEqual([line.strip() for line in paths.splitlines()], [
            '~/.gradle/caches/modules-2/files-*',
            '~/.gradle/caches/modules-2/metadata-*',
            '~/.gradle/caches/modules-2/resources-*',
            '~/.m2/repository/org/robolectric/android-all-instrumented',
            '~/.cache/checknetwork/robolectric',
        ])
        self.assertIn("${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('android/**/*.gradle.kts', "
                      "'android/gradle.properties', 'android/gradle/wrapper/gradle-wrapper.properties') }}", cache)
        seed = [step for step in steps if 'run: bash scripts/ci-android-runtime.sh' in step]
        self.assertEqual(len(seed), 1)
        self.assertIn("if: inputs.android == 'true' && github.workflow == 'CI'\n", seed[0])
        self.assertLess(steps.index(cache), steps.index(seed[0]))

    def test_pr_jobs_use_canonical_gates(self):
        body = (ROOT / '.github/workflows/ci.yml').read_text()
        self.assertRegex(body, r'(?m)^name: CI$')
        pairs = re.findall(r'^  ([a-z_]+):\n(.*?)(?=^  [a-z_]+:|\Z)', body.split('\njobs:\n', 1)[1], re.M | re.S)
        jobs = dict(pairs)
        self.assertEqual(len(pairs), len(jobs), 'no duplicate jobs')
        for name in ('quick', 'full', 'android_pr', 'browser', 'required'):
            self.assertIn(name, jobs)
        # Full is intentionally skipped on PRs; Quick must run the real CLI gate.
        checks, upload = jobs['quick'].split('      - name: Preserve Quick evidence', 1)
        self.assertIn("        if: github.event_name == 'pull_request'\n"
                      '        run: make test-integration 2>&1 | tee "$CI_EVIDENCE_DIR/compose-config.log"\n', checks)
        self.assertIn('if: always()', upload)
        for job in ('full', 'android_pr'):
            self.assertIn("uses: ./.github/actions/toolchain\n        with:\n          android: 'true'", jobs[job])
            self.assertNotIn('cache-hit', jobs[job])
        android = jobs['android_pr']
        self.assertIn("if: github.event_name == 'pull_request'", android)
        browser = jobs['browser']
        self.assertNotRegex(browser, r'(?m)^    (?:needs|if):', 'browser cannot inherit Full skipping')
        for name, target in (('android_pr', 'android-check'), ('browser', 'ci-browser')):
            block = jobs[name]
            shells = re.findall(r'^        run: \|\n((?:          [^\n]*\n)*)', block, re.M)
            active = [line.strip() for shell in shells for line in shell.splitlines()
                      if line.strip() and not line.lstrip().startswith('#')]
            self.assertTrue(any(line.startswith('make ' + target + ' ') for line in active), target)
            self.assertIn('if: always()', block)
            self.assertIn('if-no-files-found: error', block)
        self.assertIn('make frontend-deps', browser)
        self.assertIn('node frontend/node_modules/playwright/cli.js install --with-deps chromium', browser)
        self.assertNotIn('npx', browser)
        self.assertIn('PLAYWRIGHT_BROWSERS_PATH', browser)
        self.assertIn('include-hidden-files: true', browser)
        self.assertIn("if: github.event_name != 'pull_request'", jobs['full'])

    def test_browser_install_preserves_cache_creation_failure(self):
        # Run the actual workflow shell with synthetic installers, not the SDK.
        workflow = (ROOT / '.github/workflows/ci.yml').read_text()
        step = workflow.split('      - name: Install locked browser tooling before verification\n', 1)[1]
        block = re.search(r'^        run: \|\n((?:          [^\n]*\n)*)', step, re.M)
        if block is None:
            self.fail('browser installer shell must be present')
        script = '\n'.join(line[10:] for line in block.group(1).splitlines()) + '\n'
        bash, mktemp = shutil.which('bash'), shutil.which('mktemp')
        if bash is None or mktemp is None:
            self.fail('bash and mktemp are required for workflow shell controls')
        shim = ('#!' + sys.executable + '\n'
                'import json, os, sys\nfrom pathlib import Path\n'
                'name = Path(sys.argv[0]).name\n'
                'with open(os.environ["TRACE"], "a") as stream:\n'
                '    stream.write(json.dumps([name, os.environ.get("PLAYWRIGHT_BROWSERS_PATH")]) + "\\n")\n'
                'if name == "mktemp":\n'
                '    if os.environ["FAIL_MKTEMP"] == "yes":\n'
                '        sys.exit(73)\n'
                '    os.execv(os.environ["REAL_MKTEMP"], ["mktemp", *sys.argv[1:]])\n')
        for fail in (True, False):
            with self.subTest(mktemp_fails=fail), tempfile.TemporaryDirectory(
                    prefix='ci-browser-cache-', dir=os.environ.get('TMPDIR')) as temporary:
                root = Path(temporary)
                tools = root / 'tools'; tools.mkdir()
                runner = root / 'runner temporary'; runner.mkdir()
                borrowed = root / 'prior cache'; borrowed.mkdir()
                marker = borrowed / 'keep'; marker.write_bytes(b'unchanged')
                for name in ('make', 'mktemp', 'node', 'go'):
                    executable = tools / name
                    executable.write_text(shim); executable.chmod(0o700)
                environment = root / 'github environment'; environment.write_bytes(b'PRESERVED=yes\n')
                trace = root / 'calls.jsonl'
                env = dict(PATH=str(tools) + os.pathsep + os.defpath, RUNNER_TEMP=str(runner),
                           CI_EVIDENCE_DIR=str(root / 'evidence'), GITHUB_ENV=str(environment),
                           TRACE=str(trace), REAL_MKTEMP=mktemp, FAIL_MKTEMP='yes' if fail else 'no',
                           PLAYWRIGHT_BROWSERS_PATH=str(borrowed))
                result = subprocess.run([bash, '--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script],
                                        env=env, capture_output=True, timeout=10, check=False)
                calls = [json.loads(line) for line in trace.read_text().splitlines()]
                self.assertEqual(marker.read_bytes(), b'unchanged')
                if fail:
                    self.assertEqual(result.returncode, 73, result.stderr)
                    self.assertEqual([row[0] for row in calls], ['make', 'mktemp'])
                    self.assertEqual(environment.read_bytes(), b'PRESERVED=yes\n')
                    self.assertEqual(list(runner.iterdir()), [])
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    self.assertEqual([row[0] for row in calls], ['make', 'mktemp', 'node', 'go'])
                    caches = list(runner.iterdir()); self.assertEqual(len(caches), 1)
                    self.assertTrue(caches[0].is_dir() and not caches[0].is_symlink())
                    self.assertEqual(calls[2][1], str(caches[0]))
                    self.assertEqual(calls[3][1], str(caches[0]))
                    self.assertEqual(environment.read_text(),
                                     'PRESERVED=yes\nPLAYWRIGHT_BROWSERS_PATH=' + str(caches[0]) + '\n')

    def test_workflow_result_environment_reaches_the_real_status_cli(self):
        # Synthetic job outcomes, but actual YAML bindings and actual CLI consumer.
        body = (ROOT / '.github/workflows/ci.yml').read_text().split('\n  required:\n', 1)[1]
        pairs = re.findall(r'^      ([A-Z_]+): \$\{\{ needs\.([a-z_]+)\.result \}\}$', body, re.M)
        for mode, inactive in (('true', 'android_pr'), ('false', 'full')):
            statuses = {job: 'success' for _, job in pairs}
            statuses[inactive] = 'skipped'
            env = {key: statuses[job] for key, job in pairs}
            env['FULL_REQUIRED'] = mode
            result = subprocess.run([sys.executable, '-I', '-S', str(ROOT / 'scripts/ci-status.py')],
                                    env=env, capture_output=True, timeout=5, check=False)
            self.assertEqual(result.returncode, 0, result.stdout)
            self.assertIs(json.loads(result.stdout)['passed'], True)
        self.assertEqual(dict(pairs), {'QUICK_RESULT': 'quick', 'SECURITY_RESULT': 'security',
                         'FULL_RESULT': 'full', 'MINGO_RESULT': 'min_go',
                         'ANDROID_PR_RESULT': 'android_pr', 'BROWSER_RESULT': 'browser'})

    def test_make_reuses_existing_gates_and_scanners_fail_closed(self):
        body = (ROOT / "Makefile").read_text()
        for target in ("ci-quick:", "ci-policy:", "ci-workflows:", "ci-security:", "security-test:",
                       "go-vuln:", "npm-audit:", "secret-scan:", "release-vuln:"):
            self.assertIn(target, body)
        for pinned in ("actionlint@v1.7.12", "govulncheck@v1.9.0", "gitleaks/v8@v8.30.1"):
            self.assertIn(pinned, body)
        self.assertIn("--audit-level=high", body)
        self.assertIn("--redact=100", body)
        self.assertIn("--log-opts=--all", body)
        self.assertNotIn("audit --omit=dev", body)
        self.assertNotIn("|| true", body)

    def test_android_native_build_pins_and_host_gate(self):
        gradle = (ROOT / "android/app/build.gradle.kts").read_text()
        make = (ROOT / "Makefile").read_text()
        toolchain = (ROOT / ".github/actions/toolchain/action.yml").read_text()
        for pin in ('ndkVersion = "27.2.12479018"', 'version = "3.22.1"',
                    '"armeabi-v7a", "arm64-v8a", "x86", "x86_64"',
                    '"-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON"',
                    '"-DCHECKNETWORK_HOST_TESTS=ON"', '"--no-tests=error"',
                    'tasks.withType<Test>().configureEach', '"java.library.path"',
                    'dependsOn(hostNativeTest)', 'minSdk = 26', 'targetSdk = 35',
                    'Automatic native-tool downloads are disabled.',
                    'nativeToolProbe.standardError.asText.get().trim()'):
            self.assertIn(pin, gradle)
        self.assertIn('ndk;27.2.12479018 cmake;3.22.1', toolchain)
        make_commands = {
            "android-native-test": "$(GRADLE_FLAGS) :app:hostNativeTest",
            "android-test": "--test-gate $(GRADLE_FLAGS) :app:testDebugUnitTest :app:testReleaseUnitTest",
            "android-lint": "$(GRADLE_FLAGS) :app:lintDebug :app:lintRelease",
            "android-assemble": "$(GRADLE_FLAGS) :app:assembleDebug :app:assembleRelease",
        }
        for target, arguments in make_commands.items():
            recipes = re.findall(r"^" + re.escape(target) + r":([^\n]*)\n((?:\t[^\n]*\n)*)", make, re.M)
            self.assertEqual(recipes, [(" android-wrapper-verify android-env",
                             "\tpython3 scripts/run-android-gradle.py " + arguments + "\n")], target)
        ci = (ROOT / "scripts/ci-inner.sh").read_text()
        active = [line for line in ci.splitlines() if line.strip() and not line.lstrip().startswith("#")]
        for target in ("android-test", "android-lint", "android-assemble"):
            arguments = make_commands[target].replace("$(GRADLE_FLAGS)", "${GRADLE_FLAGS:-}")
            routes = [line for line in active if line.startswith("run_gate " + target + " ")]
            self.assertEqual(routes, [f'run_gate {target} "$CI_EVIDENCE_DIR/{target}.log" '
                                      'python3 scripts/run-android-gradle.py ' + arguments])
        self.assertFalse(any("gradlew" in line or "rm -" in line or
                             "assert-android-test-results.sh" in line for line in active),
                         "CI must not invoke Gradle, delete or validate results outside the launcher lock")
        self.assertIn('android-check: android-native-test android-test android-lint android-assemble', make)
        self.assertIn('com.checknetwork.app.network.NativeTraceProbe',
                      (ROOT / "android/app/proguard-rules.pro").read_text())

    def test_android_unit_test_gates_match_the_agp9_task_model(self):
        # AGP 9 creates unit-test components only for the tested build type by
        # default, which removes testReleaseUnitTest. The gates intentionally run
        # and count both debug and release results, so the both-build-types
        # behavior must be pinned explicitly in gradle.properties.
        properties = (ROOT / "android/gradle.properties").read_text()
        self.assertIn("android.onlyEnableUnitTestForTheTestedBuildType=false", properties)
        for name in ("Makefile", "scripts/ci-inner.sh", "scripts/ci-clean-archive.sh"):
            body = (ROOT / name).read_text()
            for task in ("testDebugUnitTest", "testReleaseUnitTest"):
                self.assertIn(task, body)

    def test_native_policy_rejects_noop_recipe_and_direct_ci_mutations(self):
        with tempfile.TemporaryDirectory(prefix="android-policy-", dir=os.environ.get("TMPDIR")) as temporary:
            root = Path(temporary)
            for name in ("Makefile", "scripts/ci-inner.sh", "android/app/build.gradle.kts",
                         "android/app/proguard-rules.pro", ".github/actions/toolchain/action.yml"):
                target = root / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(ROOT / name, target)
            make = (root / "Makefile").read_text()
            ci = (root / "scripts/ci-inner.sh").read_text()
            native = "\tpython3 scripts/run-android-gradle.py $(GRADLE_FLAGS) :app:hostNativeTest"
            route = 'python3 scripts/run-android-gradle.py --test-gate ${GRADLE_FLAGS:-} :app:testDebugUnitTest :app:testReleaseUnitTest'
            self.assertEqual(make.count(native), 1)
            self.assertEqual(ci.count(route), 1)
            for case in ("native-noop", "ci-direct", "ci-unlocked-delete"):
                with self.subTest(case=case):
                    (root / "Makefile").write_text(make.replace(native, "\t@true\n# " + native) if case == "native-noop" else make)
                    mutant_ci = ci
                    if case == "ci-direct":
                        mutant_ci = ci.replace(route, "sh -c 'cd android && ./gradlew :app:testDebugUnitTest :app:testReleaseUnitTest'")
                    elif case == "ci-unlocked-delete":
                        mutant_ci = ci + "\nrm -rf android/app/build/test-results\n"
                    (root / "scripts/ci-inner.sh").write_text(mutant_ci)
                    with patch.dict(globals(), ROOT=root):
                        result = unittest.TestResult()
                        PipelineDefinitionTests("test_android_native_build_pins_and_host_gate").run(result)
                    self.assertEqual(result.testsRun, 1)
                    self.assertEqual(result.errors, [], "mutation must fail an assertion, not fixture setup")
                    self.assertFalse(result.wasSuccessful(), "policy accepted " + case)


if __name__ == "__main__":
    unittest.main()
