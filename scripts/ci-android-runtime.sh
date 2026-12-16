#!/usr/bin/env bash
# Stage just the large test runtime in a fresh Maven repository. Never expose
# other files from the cache, or let Gradle consume unverified downloads.
set -euo pipefail

version=1.0.20
module=nativeruntime-dist-compat
path="org/robolectric/$module/$version"
cache="${HOME:?}/.cache/checknetwork/robolectric"
repo=$(mktemp -d "${RUNNER_TEMP:?}/checknetwork-robolectric.XXXXXXXX")
mkdir -p "$repo/$path" "$cache"

fetch() {
    curl --disable --silent --show-error --proto '=https' --connect-timeout 15 \
        --max-time 120 --max-filesize 165000000 --output "$1" --write-out '%{http_code}' "$2"
}

stage() {
    local file="$module-$version.$1" digest=$2 status
    local target="$repo/$path/$file"
    if [[ -f "$cache/$file" ]]; then
        cp "$cache/$file" "$target"
    else
        status=$(fetch "$target" "https://repo.maven.apache.org/maven2/$path/$file")
        if [[ $status == 429 ]]; then
            printf 'Maven Central limited %s; trying the Google mirror once.\n' "$file" >&2
            status=$(fetch "$target" "https://maven-central.storage-download.googleapis.com/maven2/$path/$file")
        fi
        if [[ $status != 200 ]]; then
            printf '%s: HTTP %s\n' "$file" "$status" >&2
            exit 1
        fi
    fi
    printf '%s  %s\n' "$digest" "$target" | sha256sum --check -
    if [[ ! -f "$cache/$file" ]]; then
        cp "$target" "$cache/$file"
    fi
}

stage pom 6ed047e73f94de759b41f00a731f3f21a627881561262f74110a59273b238362
stage jar f25c88ce3a02c5f88cf2fb474c2e9c220ec5fa7ba3ac3deeef3d6d26d7861385
printf 'CHECKNETWORK_ROBOLECTRIC_REPO=%s\n' "$repo" >> "${GITHUB_ENV:?}"
