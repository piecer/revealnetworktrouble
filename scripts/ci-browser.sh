#!/bin/sh
# Installation is a separate, network-enabled step. This launcher never installs.
set -eu
if [ "$#" -gt 1 ]; then
    printf '%s\n' 'Expected at most one browser gate mode' >&2
    exit 2
fi
mode=${1-all}
case "$mode" in
    all|browser|cors|embedded) ;;
    *) printf '%s\n' 'Unknown browser gate mode' >&2; exit 2 ;;
esac
# Reject preload/module injection before Node can execute it. The JS caller
# separately checks browser-specific overrides and the locked local toolchain.
if [ -n "${NODE_OPTIONS-}" ] || [ -n "${NODE_PATH-}" ]; then
    printf '%s\n' 'Canonical browser gates reject Node runtime overrides' >&2
    exit 2
fi
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root"
exec node frontend/browser-gates.cjs "${BROWSER_OUTPUT_DIR:-${CI_EVIDENCE_DIR:-${TMPDIR:-/tmp}}}" "$mode"
