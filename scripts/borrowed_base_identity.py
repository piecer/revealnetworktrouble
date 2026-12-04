#!/usr/bin/env python3
"""Resolve pinned borrowed-base IDs across classic and containerd image stores."""
import json
import subprocess
import sys

# Registry indexes stay pinned. Classic stores expose the selected config ID;
# containerd stores expose the index ID. Both identities describe linux/amd64.
BASES = (
    "alpine@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf",
    "nginx@sha256:6a3df739b6312289e87d70947d900669c1b3087474ece5814b9c01bbf2e6dde3",
)
CONFIG_IDS = {
    BASES[0]: "sha256:3ea06e4cb95e726ea6c6cc4377570ac4c4050d78710004cbd631ca809daf7e8e",
    BASES[1]: "sha256:f603a61590af41c726dca7900c169a4c4768f834e540170da73e295f6726ba9b",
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
