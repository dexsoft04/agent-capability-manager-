#!/usr/bin/env python3
"""Build the offline ACM program archives from a reviewed core commit."""

import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import re
import struct
import subprocess
import tarfile
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
PROGRAM_FILE = re.compile(r"(?:bin/acm\.mjs|core/[\w-]+\.(?:mjs|py)|package\.json)")
PACKAGING_FILES = {
    "docs/prebuilt-install.md",
    *("packaging/prebuilt/" + name for name in (
        "acm", "acm_windows.go", "install.cmd", "install.mjs", "install.sh", "maintenance.ps1",
    )),
}
GO_VERSION = "go1.26.4"


def command(*args, env=None):
    return subprocess.check_output(args, cwd=ROOT, env=env)


def release_files(revision):
    archive = command("git", "archive", revision, "--", "bin/acm.mjs", "core", "package.json", *sorted(PACKAGING_FILES))
    with tarfile.open(fileobj=io.BytesIO(archive)) as source:
        files = {
            member.name: source.extractfile(member).read()
            for member in source
            if member.isfile() and (PROGRAM_FILE.fullmatch(member.name) or member.name in PACKAGING_FILES)
        }
    if not ({"bin/acm.mjs", "core/host.mjs", "package.json"} | PACKAGING_FILES) <= files.keys():
        raise ValueError("The selected revision does not contain the ACM program and packaging inputs")
    return files


def windows_launcher(source):
    env = {
        **os.environ, "GOOS": "windows", "GOARCH": "amd64", "GOAMD64": "v1",
        "CGO_ENABLED": "0", "GOPROXY": "off", "GOTOOLCHAIN": "local",
        "GOENV": "off", "GOEXPERIMENT": "", "GOWORK": "off", "GOFLAGS": "",
    }
    if command("go", "version", env=env).decode().split()[2] != GO_VERSION:
        raise ValueError(f"Use Go {GO_VERSION} for a reproducible Windows launcher")
    goroot = Path(os.fsdecode(command("go", "env", "GOROOT", env=env).strip()))
    with tempfile.TemporaryDirectory(prefix="acm-prebuilt-") as temp:
        launcher = Path(temp) / "acm_windows.go"
        launcher.write_bytes(source)
        output = Path(temp) / "acm.exe"
        command("go", "build", "-trimpath", "-buildvcs=false", "-ldflags=-s -w -buildid=",
                "-o", str(output), str(launcher), env=env)
        binary = output.read_bytes()
    pe_offset, = struct.unpack_from("<I", binary, 0x3c)
    signature, machine = struct.unpack_from("<4sH", binary, pe_offset)
    magic, = struct.unpack_from("<H", binary, pe_offset + 24)
    subsystem, = struct.unpack_from("<H", binary, pe_offset + 24 + 68)
    if binary[:2] != b"MZ" or (signature, machine, magic, subsystem) != (b"PE\0\0", 0x8664, 0x20b, 3):
        raise ValueError("The Windows launcher is not an x64 PE32+ console executable")
    return binary, (goroot / "LICENSE").read_bytes()


def tar_gz(destination, files):
    with destination.open("wb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0, compresslevel=9) as zipped:
            with tarfile.open(fileobj=zipped, mode="w|", format=tarfile.USTAR_FORMAT) as tar:
                for name, (data, mode) in sorted(files.items()):
                    entry = tarfile.TarInfo(name)
                    entry.mode = mode
                    entry.size = len(data)
                    tar.addfile(entry, io.BytesIO(data))


def zip_package(destination, files):
    with zipfile.ZipFile(destination, "w") as archive:
        for name, (data, mode) in sorted(files.items()):
            entry = zipfile.ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = (0o100000 | mode) << 16
            archive.writestr(entry, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)


def build(revision, output):
    revision = command("git", "rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    source = release_files(revision)
    program = {name: data for name, data in source.items() if PROGRAM_FILE.fullmatch(name)}
    version = json.loads(program["package.json"])["version"]
    epoch = os.environ.get("SOURCE_DATE_EPOCH")
    build_time = datetime.now(timezone.utc) if epoch is None else datetime.fromtimestamp(int(epoch), timezone.utc)
    build_date = build_time.date().isoformat()
    executable, go_license = windows_launcher(source["packaging/prebuilt/acm_windows.go"])
    output.mkdir(parents=True, exist_ok=True)
    packages = []
    for platform, name, arches in [
        ("linux", "acm-linux-x64", ["x64"]),
        ("darwin", "acm-macos-arm64-x64", ["arm64", "x64"]),
        ("win32", "acm-win10-x64", ["x64"]),
    ]:
        manifest = {
            "revision": revision, "version": version, "buildDate": build_date, "platform": platform, "arches": arches,
            "files": {file: hashlib.sha256(data).hexdigest() for file, data in sorted(program.items())},
        }
        files = {f"program/{file}": (data, 0o644) for file, data in program.items()}
        files["program/release.json"] = ((json.dumps(manifest, indent=2) + "\n").encode(), 0o644)
        files["README.md"] = (source["docs/prebuilt-install.md"], 0o644)
        files["install.mjs"] = (source["packaging/prebuilt/install.mjs"], 0o644)
        if platform == "win32":
            files["install.cmd"] = (source["packaging/prebuilt/install.cmd"].replace(b"\n", b"\r\n"), 0o644)
            files["maintenance.ps1"] = (source["packaging/prebuilt/maintenance.ps1"], 0o644)
            files["acm.exe"] = (executable, 0o755)
            files["GO-LICENSE.txt"] = (go_license, 0o644)
            extension, write_archive = ".zip", zip_package
        else:
            files["install.sh"] = (source["packaging/prebuilt/install.sh"], 0o755)
            files["acm"] = (source["packaging/prebuilt/acm"], 0o755)
            extension, write_archive = ".tar.gz", tar_gz
        package = output / (name + extension)
        write_archive(package, {f"{name}/{file}": content for file, content in files.items()})
        packages.append(package)
    (output / "SHA256SUMS").write_text("".join(
        f"{hashlib.sha256(package.read_bytes()).hexdigest()}  {package.name}\n"
        for package in packages
    ), encoding="ascii", newline="\n")
    print(f"Packaged {revision} in {output}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("revision", help="reviewed commit to package")
    parser.add_argument("output", type=Path, help="destination directory for packages and SHA256SUMS")
    args = parser.parse_args()
    build(args.revision, args.output)
