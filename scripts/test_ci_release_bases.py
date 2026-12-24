#!/usr/bin/env python3
"""Cold-runner base preparation must match the unchanged release verifier."""
import importlib.util
import json
from pathlib import Path
import subprocess
import unittest
from unittest.mock import Mock

import borrowed_base_identity
import verify_api_archive
import verify_web_archive

ROOT = Path(__file__).resolve().parents[1]


def module():
    spec = importlib.util.spec_from_file_location("prepare_bases", ROOT / "scripts/prepare-release-bases.py")
    assert spec is not None and spec.loader is not None
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


def image(ref):
    return {"Id": ref.split("@", 1)[1], "Os": "linux", "Architecture": "amd64", "RepoDigests": [ref]}


class ReleaseBaseTests(unittest.TestCase):
    def test_alpine_build_and_release_consumers_share_the_audited_pin(self):
        # Keep this oracle independent of the producer's constants so updating
        # only Dockerfile (or only the identity helper) cannot hide pin drift.
        reference = "alpine@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e"
        config_id = "sha256:846446f1570e732233d3026bfa80b922f2b2dee4a2bc9f0bf57825171ef9bd49"
        mod = module()
        for consumer, actual, expected in (
                ("prepared reference", mod.BASES[0], reference),
                ("borrowed reference", borrowed_base_identity.BASES[0], reference),
                ("classic config", borrowed_base_identity.CONFIG_IDS.get(reference), config_id),
                ("archive index", verify_api_archive.PINNED_ALPINE_IMAGE_DIGEST, reference.split("@", 1)[1])):
            with self.subTest(consumer=consumer):
                self.assertEqual(actual, expected)
        dockerfile = (ROOT / "Dockerfile").read_text().splitlines()
        self.assertEqual([line for line in dockerfile if line.startswith("FROM alpine")],
                         ["FROM " + reference + " AS traceroute", "FROM " + reference])
        for name, required in (
                ("scripts/verify-release.sh", "api_base=" + reference),
                ("scripts/verify-release-resource-ownership-real-test.sh", "base=" + reference),
                ("cmd/checknetwork-api/operations_contract_test.go",
                 'const alpineDigest = "' + reference.split("@", 1)[1] + '"'),
                ("cmd/checknetwork-api/operations_contract_test.go", "ARGS=image inspect " + reference),
                ("cmd/checknetwork-api/release_lifecycle_fake_test.go", 'if ref == "' + reference + '":'),
                ("cmd/checknetwork-api/release_lifecycle_fake_test.go", 'image_id = "' + config_id + '"')):
            with self.subTest(path=name, required=required):
                self.assertTrue(required in (ROOT / name).read_text(), name + ": Alpine pin drift")
        for image_id in (reference.split("@", 1)[1], config_id):
            with self.subTest(store_id=image_id):
                inspected = image(reference)
                inspected["Id"] = image_id
                try:
                    receipts = mod.prepare(Mock(side_effect=[
                        "", json.dumps([inspected]), "", json.dumps([image(mod.BASES[1])]),
                    ]))
                except ValueError as exc:
                    self.fail("Audited Alpine identity must be accepted: " + str(exc))
                self.assertEqual(receipts[0], {"reference": reference, "id": image_id, "platform": "linux/amd64"})

    def test_nginx_build_and_release_consumers_share_the_pinned_base(self):
        mod = module()
        reference = "nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7"
        self.assertEqual(mod.BASES[1], reference)
        self.assertEqual(verify_web_archive.PINNED_NGINX_CONFIG_DIGEST,
                         "sha256:55a13bb4bd5f1025f0378261f5d1099bbb6ab10fb2b92656e46ad667f426bdd2")
        for name in ("frontend/Dockerfile", "scripts/verify_web_archive_real_test.sh",
                     "scripts/verify-release.sh"):
            with self.subTest(path=name):
                self.assertIn("FROM " + reference, (ROOT / name).read_text())
        self.assertIn("web_base=" + reference, (ROOT / "scripts/verify-release.sh").read_text())
        inspected = image(reference)
        inspected["Id"] = verify_web_archive.PINNED_NGINX_CONFIG_DIGEST
        receipts = mod.prepare(Mock(side_effect=[
            "", json.dumps([image(mod.BASES[0])]), "", json.dumps([inspected]),
        ]))
        self.assertEqual(receipts[1]["id"], verify_web_archive.PINNED_NGINX_CONFIG_DIGEST)

    def test_classic_config_ids_are_accepted_without_reinterpreting_the_index_pin(self):
        mod = module()
        # These config IDs are the linux/amd64 descriptors of the pinned indexes.
        config_ids = (
            "sha256:846446f1570e732233d3026bfa80b922f2b2dee4a2bc9f0bf57825171ef9bd49",
            "sha256:6bbe1989cba451eb2e71e4519e93bb8855f580a1beda249c25dee9aa99cad268",
            "sha256:444018b91268b305464e953ed17c2a36d0ef10f23f4a621e1f12a922272a73cd",
            "sha256:55a13bb4bd5f1025f0378261f5d1099bbb6ab10fb2b92656e46ad667f426bdd2",
        )
        values = []
        for ref, config_id in zip(mod.BASES, config_ids):
            inspected = image(ref)
            inspected["Id"] = config_id
            values.extend(("", json.dumps([inspected])))
        call = Mock(side_effect=values)
        try:
            receipts = mod.prepare(call)
        except ValueError as exc:
            self.fail("Known pinned classic config IDs must be accepted: " + str(exc))
        self.assertEqual([receipt["id"] for receipt in receipts], list(config_ids))
        self.assertEqual([receipt["reference"] for receipt in receipts], list(mod.BASES))

    def test_prepare_pulls_exact_bases_then_verifies_each_identity(self):
        mod = module()
        values = []
        for ref in mod.BASES:
            values.extend(("", json.dumps([image(ref)])))
        call = Mock(side_effect=values)
        receipt = mod.prepare(call)
        self.assertEqual(len(receipt), 2)
        self.assertEqual([x.args for x in call.call_args_list],
                         [args for ref in mod.BASES for args in
                          (("pull", "--platform", "linux/amd64", ref), ("image", "inspect", ref))])
        verifier = (ROOT / "scripts/verify-release.sh").read_text()
        for ref in mod.BASES:
            self.assertIn(ref, verifier)

    def test_wrong_identity_platform_digest_or_shape_is_rejected(self):
        mod = module()
        for field, value in (("Id", "sha256:" + "0" * 64), ("Os", "windows"),
                             ("Architecture", "arm64"), ("RepoDigests", [])):
            with self.subTest(field=field):
                wrong = image(mod.BASES[0])
                wrong[field] = value
                call = Mock(side_effect=["", json.dumps([wrong])])
                with self.assertRaises(ValueError):
                    mod.prepare(call)
                self.assertEqual(call.call_count, 2)
        for malformed in ("bad json", "[]", "{}", "[{}, {}]"):
            with self.subTest(malformed=malformed):
                with self.assertRaises(ValueError):
                    mod.prepare(Mock(side_effect=["", malformed]))

    def test_classic_identity_cannot_bypass_reference_platform_or_shape_checks(self):
        mod = module()
        config_ids = (
            "sha256:846446f1570e732233d3026bfa80b922f2b2dee4a2bc9f0bf57825171ef9bd49",
            "sha256:6bbe1989cba451eb2e71e4519e93bb8855f580a1beda249c25dee9aa99cad268",
            "sha256:444018b91268b305464e953ed17c2a36d0ef10f23f4a621e1f12a922272a73cd",
            "sha256:55a13bb4bd5f1025f0378261f5d1099bbb6ab10fb2b92656e46ad667f426bdd2",
        )
        for index, ref in enumerate(mod.BASES):
            for field, value in (
                    ("Id", config_ids[1 - index]), ("Os", "windows"),
                    ("Architecture", "arm64"), ("RepoDigests", []),
                    ("RepoDigests", [ref.replace("@", "-impostor@")]),
                    ("RepoDigests", ref), ("RepoDigests", [ref, None])):
                with self.subTest(reference=ref, field=field, value=value):
                    inspected = image(ref)
                    inspected["Id"] = config_ids[index]
                    inspected[field] = value
                    with self.assertRaises(ValueError):
                        mod.prepare(Mock(side_effect=["", json.dumps([inspected])]))

    def test_pull_errors_are_not_suppressed(self):
        mod = module()
        call = Mock(side_effect=subprocess.CalledProcessError(125, ["docker", "pull"]))
        with self.assertRaises(subprocess.CalledProcessError):
            mod.prepare(call)
        self.assertEqual(call.call_count, 1)

    def test_workflow_prepares_before_any_verifier_inventory_baseline(self):
        body = (ROOT / ".github/workflows/release.yml").read_text()
        self.assertLess(body.index("make release-bases"), body.index("make ci-clean-archive"))
        self.assertLess(body.index("make release-bases"), body.index("make verify-release-real"))
        self.assertIn("release-bases:", (ROOT / "Makefile").read_text())


if __name__ == "__main__":
    unittest.main()
