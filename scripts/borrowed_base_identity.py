#!/usr/bin/env python3
"""Resolve pinned borrowed-base IDs across classic and containerd image stores."""
import json
import subprocess
import sys

# Registry indexes stay pinned. Classic stores expose the selected config ID;
# containerd stores expose the index ID. Both identities describe linux/amd64.
BASES = (
    "alpine@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e",
    "nginx@sha256:de707b1306d43065f013aa76e07e2730dc380dd813e45cfd4d36a3cd54fc195d",
)
CONFIG_IDS = {
    BASES[0]: "sha256:846446f1570e732233d3026bfa80b922f2b2dee4a2bc9f0bf57825171ef9bd49",
    BASES[1]: "sha256:6bbe1989cba451eb2e71e4519e93bb8855f580a1beda249c25dee9aa99cad268",
    "alpine@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc",
    "nginx@sha256:d7651a0bea498cc758e97b83fd83bfd43971169f4a5ef8009ccda1cec48813e7",
)
CONFIG_IDS = {
    BASES[0]: "sha256:444018b91268b305464e953ed17c2a36d0ef10f23f4a621e1f12a922272a73cd",
    BASES[1]: "sha256:55a13bb4bd5f1025f0378261f5d1099bbb6ab10fb2b92656e46ad667f426bdd2",
}


def validate_inspect(reference, info):
    if reference not in CONFIG_IDS:
        raise ValueError("unknown borrowed-base reference")
    if not isinstance(info, list) or len(info) != 1 or not isinstance(info[0], dict):
        raise ValueError("base inspect must contain exactly one image")
    image = info[0]
    digests = image.get("RepoDigests")
    accepted_ids = (reference.split("@", 1)[1], CONFIG_IDS[reference])
    if (image.get("Id") not in accepted_ids
            or image.get("Os") != "linux" or image.get("Architecture") != "amd64"
            or not isinstance(digests, list) or not all(isinstance(value, str) for value in digests)
            or reference not in digests):
        raise ValueError("base does not match the verifier's exact identity/platform: " + reference)
    return image["Id"]


def main():
    try:
        if len(sys.argv) != 2 or sys.argv[1] not in CONFIG_IDS:
            raise ValueError("exactly one known pinned borrowed-base reference is required")
        reference = sys.argv[1]
        info = json.loads(subprocess.check_output(["docker", "image", "inspect", reference], text=True))
        image_id = validate_inspect(reference, info)
    except (ValueError, OSError, subprocess.CalledProcessError) as exc:
        print("borrowed base identity rejected: " + str(exc), file=sys.stderr)
        return 1
    print(image_id)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
