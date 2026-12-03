#!/usr/bin/env python3
"""Resolve installed native tools only; never install or mutate an SDK."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys

NDK_VERSION = "27.2.12479018"
CMAKE_VERSION = "3.22.1"


def executable(path):
    return path.is_file() and os.access(path, os.X_OK)


def validate_ndk(path):
    metadata = path / "source.properties"
    if not metadata.is_file() or not re.search(
        r"^Pkg\.Revision\s*=\s*" + re.escape(NDK_VERSION) + r"\s*$",
        metadata.read_text(), re.M,
    ):
        raise ValueError(f"NDK {NDK_VERSION} source.properties required: {path}")
    if not (path / "build/cmake/android.toolchain.cmake").is_file():
        raise ValueError(f"missing NDK CMake toolchain: {path}")
    if not any(executable(p) for p in path.glob("toolchains/llvm/prebuilt/*/bin/clang")):
        raise ValueError(f"missing NDK clang: {path}")


def validate_cmake(path):
    for tool in ("cmake", "ctest", "ninja"):
        if not executable(path / "bin" / tool):
            raise ValueError(f"missing CMake package executable {tool}: {path}")
    version = subprocess.run([str(path / "bin/cmake"), "--version"],
                             check=True, capture_output=True, text=True, timeout=10)
    if not version.stdout.splitlines() or not re.fullmatch(
        r"cmake version " + re.escape(CMAKE_VERSION) + r"(?:-g[0-9a-f]+)?",
        version.stdout.splitlines()[0],
    ):
        raise ValueError(f"CMake {CMAKE_VERSION} required: {path}")


def read_local_properties(path):
    """Read the Java Properties syntax used by Gradle, without echoing contents."""
    path = Path(path)
    try:
        text = path.read_text(encoding="latin-1")
    except FileNotFoundError:
        return {}

    def unescape(value):
        def replace(match: re.Match[str]) -> str:
            escape = match.group(1)
            if escape.startswith("u"):
                if not re.fullmatch(r"u[0-9a-fA-F]{4}", escape):
                    raise ValueError("invalid local.properties unicode escape")
                return chr(int(escape[1:], 16))
            return {"t": "\t", "r": "\r", "n": "\n", "f": "\f"}.get(escape, escape)
        return re.sub(r"\\(u.{0,4}|.)", replace, value)

    properties = {}
    pending = ""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    # Java Properties retains a continued property at EOF, even without a
    # final newline. Flush it through the ordinary parser instead of losing
    # an explicit override and silently falling back to discovered packages.
    for raw in [*lines, ""]:
        line = pending + raw.lstrip(" \t\f")
        if not pending and (not line or line[0] in "#!"):
            continue
        slashes = len(line) - len(line.rstrip("\\"))
        if slashes % 2:
            pending = line[:-1]
            continue
        pending = ""
        split = 0
        while split < len(line) and line[split] not in "=: \t\f":
            split += 2 if line[split] == "\\" else 1
        key = unescape(line[:split])
        value = line[split:].lstrip(" \t\f")
        if value.startswith(("=", ":")):
            value = value[1:].lstrip(" \t\f")
        properties[key] = unescape(value)
    return properties


def resolve(sdk, ndk=None, cmake=None, local=None):
    local = local or {}
    sdk = local.get("sdk.dir", sdk)
    home = Path.home()
    roots = [Path(sdk)] if sdk else []
    roots += [home / "Android/Sdk", home / ".local/share/checknetwork-android/sdk"]
    result = {}
    for key, version, explicit, names, validate in (
        ("ndk", NDK_VERSION, ndk, ("ANDROID_NDK_HOME", "ANDROID_NDK_ROOT"), validate_ndk),
        ("cmake", CMAKE_VERSION, cmake, ("ANDROID_CMAKE_HOME",), validate_cmake),
    ):
        overrides = [(name, os.environ[name]) for name in names if name in os.environ]
        if explicit is not None:
            overrides.insert(0, (f"{key}.dir", explicit))
        if f"{key}.dir" in local:
            overrides.insert(0, (f"{key}.dir", local[f"{key}.dir"]))
        if overrides:
            selected = None
            for name, value in overrides:
                try:
                    if not value:
                        raise ValueError("empty override")
                    candidate = Path(value).absolute()
                    validate(candidate)
                    if selected is not None and selected.resolve() != candidate.resolve():
                        raise ValueError("conflicting native overrides")
                    selected = candidate
                except (ValueError, OSError, subprocess.SubprocessError) as exc:
                    raise ValueError(f"invalid {name}: {exc}") from exc
            result[key] = str(selected)
        else:
            failures = []
            for root in dict.fromkeys(roots):
                candidate = root / key / version
                try:
                    validate(candidate)
                    result[key] = str(candidate.absolute())
                    break
                except (ValueError, OSError, subprocess.SubprocessError) as exc:
                    failures.append(str(exc))
            else:
                raise ValueError(f"missing installed {key} {version}; " + "; ".join(failures))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", default=os.environ.get("ANDROID_HOME", os.environ.get("ANDROID_SDK_ROOT")))
    parser.add_argument("--ndk")
    parser.add_argument("--cmake")
    parser.add_argument("--local-properties", help="optional Gradle local.properties file")
    parser.add_argument("--field", choices=("ndk", "cmake"))
    args = parser.parse_args()
    try:
        local = read_local_properties(args.local_properties) if args.local_properties else {}
        paths = resolve(args.sdk, args.ndk, args.cmake, local)
    except (ValueError, OSError) as exc:
        parser.exit(1, f"Android native environment: {exc}\n")
    print(paths[args.field] if args.field else json.dumps(paths))


if __name__ == "__main__":
    main()
