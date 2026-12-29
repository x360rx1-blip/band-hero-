#!/usr/bin/env python3
"""Pack the whole game into one self-contained executable.

    python3 tools/build-exe.py                # dist/BAND-HERO.exe (Windows x64)
    python3 tools/build-exe.py --host-test    # same payload, native binary for
                                              # local testing of the server

The launcher (tools/win-launcher/launcher.c) opens a server on 127.0.0.1 at a
free port, starts the default browser and serves the files that are appended to
the executable, so the player needs no Python, no Node and no unzipping.

A C cross compiler is required for the Windows build.  Any of these works:

    * zig cc -target x86_64-windows-gnu   (pip install ziglang)
    * x86_64-w64-mingw32-gcc

Payload layout (read by launcher.c):

    [executable][record][record]...[trailer]
    record  = u32 dataSize, u16 pathLen, path, data
    trailer = b"BANDHR01", u32 indexOffset, u32 recordCount,
              u32 payloadBytes, u32 reserved      (24 bytes)

Build the payload twice so the recorded indexOffset is the real position inside
the final executable: first the image, then the trailer.
"""

from __future__ import annotations

import argparse
import os
import shutil
import struct
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LAUNCHER = os.path.join(ROOT, "tools", "win-launcher", "launcher.c")

# Everything the browser asks for.  Licences are shipped too: the tracks are
# CC0 and the terms should travel with them.
PAYLOAD_PATHS = [
    "index.html",
    "css",
    "js",
    "vendor",
    "assets",
    "README.md",
]

SKIP_NAMES = {".DS_Store", "Thumbs.db", "desktop.ini"}
SKIP_SUFFIXES = (".exe", ".pdb", ".zip")

TRAILER_MAGIC = b"BANDHR01"
TRAILER_SIZE = 24


# --------------------------------------------------------------- collecting


def collect_files() -> list[tuple[str, str]]:
    """Return [(path inside the game, absolute path on disk)], sorted."""
    files: list[tuple[str, str]] = []
    for item in PAYLOAD_PATHS:
        full = os.path.join(ROOT, item)
        if os.path.isfile(full):
            files.append((item, full))
            continue
        if not os.path.isdir(full):
            print(f"  ! missing, skipped: {item}")
            continue
        for dirpath, dirnames, filenames in os.walk(full):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            for name in sorted(filenames):
                if name in SKIP_NAMES or name.startswith(".") or name.endswith(SKIP_SUFFIXES):
                    continue
                absolute = os.path.join(dirpath, name)
                relative = os.path.relpath(absolute, ROOT).replace(os.sep, "/")
                files.append((relative, absolute))
    return files


def build_payload(files: list[tuple[str, str]], index_offset: int) -> bytes:
    chunks: list[bytes] = []
    total = 0
    for relative, absolute in files:
        with open(absolute, "rb") as handle:
            data = handle.read()
        name = relative.encode("utf-8")
        if len(name) > 0xFFFF:
            raise SystemExit(f"path too long: {relative}")
        chunks.append(struct.pack("<IH", len(data), len(name)))
        chunks.append(name)
        chunks.append(data)
        total += 6 + len(name) + len(data)
    trailer = (
        TRAILER_MAGIC
        + struct.pack("<IIII", index_offset, len(files), total, 0)
    )
    if len(trailer) != TRAILER_SIZE:
        raise SystemExit("trailer size mismatch")
    return b"".join(chunks) + trailer


# --------------------------------------------------------------- compiling


def find_compiler() -> tuple[str, list[str], str]:
    """Return (label, command prefix, output extension)."""
    override = os.environ.get("ZIG")
    candidates: list[tuple[str, list[str]]] = []
    if override:
        candidates.append(("zig cc (ZIG)", [override, "cc"]))
    candidates.append(("zig cc", ["zig", "cc"]))
    candidates.append(("mingw", ["x86_64-w64-mingw32-gcc"]))

    for label, prefix in candidates:
        exe = prefix[0]
        if os.path.sep in exe:
            if os.path.isfile(exe):
                return label, prefix, ".exe"
            continue
        found = shutil.which(exe)
        if found:
            return label, [found] + prefix[1:], ".exe"

    # ziglang wheel on the current interpreter
    try:
        import ziglang  # type: ignore

        zig = os.path.join(os.path.dirname(ziglang.__file__), "zig")
        if os.path.isfile(zig):
            return "zig cc (ziglang wheel)", [zig, "cc"], ".exe"
    except Exception:
        pass

    raise SystemExit(
        "No Windows C compiler found. Install one of:\n"
        "  pip install ziglang\n"
        "  apt install gcc-mingw-w64-x86-64\n"
        "then run this script again."
    )


def compile_windows(destination: str) -> str:
    label, prefix, _ = find_compiler()
    command = prefix + [
        "-target",
        "x86_64-windows-gnu",
        "-O2",
        "-s",
        "-o",
        destination,
        LAUNCHER,
        "-lws2_32",
        "-lshell32",
        "-luser32",
        "-lgdi32",
        "-lole32",
        "-Wl,--subsystem,windows",  # desktop app: no console window
    ]
    print(f"  compiler: {label}")
    subprocess.run(command, check=True)
    return destination


def compile_host(destination: str) -> str:
    compiler = shutil.which("cc") or shutil.which("gcc")
    if not compiler:
        raise SystemExit("No native C compiler found for --host-test.")
    print(f"  compiler: {compiler} (native test build)")
    subprocess.run([compiler, "-O2", "-o", destination, LAUNCHER], check=True)
    return destination


# ------------------------------------------------------------------- main


def pack(image: str, files: list[tuple[str, str]], destination: str) -> int:
    with open(image, "rb") as handle:
        image_bytes = handle.read()
    payload = build_payload(files, len(image_bytes))
    os.makedirs(os.path.dirname(os.path.abspath(destination)) or ".", exist_ok=True)
    with open(destination, "wb") as handle:
        handle.write(image_bytes)
        handle.write(payload)
    return os.path.getsize(destination)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Build the single-file BAND HERO launcher.")
    parser.add_argument("--out", help="output path")
    parser.add_argument("--host-test", action="store_true", help="build a native binary with the same payload")
    args = parser.parse_args(argv)

    files = collect_files()
    payload_bytes = sum(os.path.getsize(path) for _, path in files)
    print(f"packing {len(files)} files, {payload_bytes / (1024 * 1024):.1f} MiB of content")

    if args.host_test:
        out = args.out or os.path.join(tempfile.gettempdir(), "band-hero-host-test")
    else:
        out = args.out or os.path.join(ROOT, "dist", "BAND-HERO.exe")

    with tempfile.TemporaryDirectory() as tmp:
        image = os.path.join(tmp, "launcher-image")
        if args.host_test:
            compile_host(image)
        else:
            compile_windows(image)
        size = pack(image, files, out)

    print(f"wrote {out} ({size / (1024 * 1024):.1f} MiB)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
