#!/usr/bin/env python3
"""Build deterministic Alpine + Python 3 sandbox packs for both Android ABIs.

Inputs are an Alpine 3.21 minirootfs tarball and matching APK archives for
python3 and its runtime dependencies. APK files are ordinary tar.gz archives,
so no package manager or network is required during this step. Every input is
checked against builtin-packs.lock.json when a matching entry is present.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import tarfile
import tempfile
import zipfile
from pathlib import Path, PurePosixPath

LOCK_NAME = "builtin-packs.lock.json"
REQUIRED_APK_NAMES = {
    line.strip() for line in Path(__file__).with_name("builtin-apk-packages.txt").read_text().splitlines()
    if line.strip() and not line.lstrip().startswith("#")
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def safe_member(name: str) -> str:
    path = PurePosixPath(name)
    if path.parts in ((), (".",)):
        return ""
    if path.is_absolute() or ".." in path.parts:
        raise ValueError(f"unsafe archive member: {name}")
    return "/".join(path.parts)


def extract(archive: Path, root: Path, links: dict[str, str], executables: set[str]) -> None:
    with tarfile.open(archive, "r:*") as tar:
        for item in tar.getmembers():
            name = safe_member(item.name)
            if not name:
                continue
            target = root / name
            if item.isdir():
                target.mkdir(parents=True, exist_ok=True)
            elif item.issym():
                links[name] = item.linkname
                executables.discard(name)
            elif item.isfile() or item.islnk():
                target.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(item) as source, target.open("wb") as sink:
                    assert source is not None
                    sink.write(source.read())
                target.chmod(item.mode & 0o7777)
                if item.mode & 0o111:
                    executables.add(name)
                else:
                    executables.discard(name)
            else:
                raise ValueError(f"unsupported archive member: {name}")


def package_name(archive: Path) -> str | None:
    with tarfile.open(archive, "r:*") as tar:
        try:
            info = tar.getmember(".PKGINFO")
        except KeyError:
            return None
        content = tar.extractfile(info)
        if content is None:
            return None
        for line in content.read().decode("utf-8", "replace").splitlines():
            if line.startswith("pkgname = "):
                return line.split("=", 1)[1].strip()
    return None


def write_pack(root: Path, output: Path, abi: str, version: str, links: dict[str, str], tar_executables: set[str]) -> dict[str, object]:
    executables: set[str] = set()
    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in sorted(root.rglob("*"), key=lambda entry: entry.relative_to(root).as_posix()):
            relative = path.relative_to(root).as_posix()
            if path.is_symlink():
                links[relative] = os.readlink(path)
                continue
            if path.is_dir():
                name = "rootfs/" + relative + "/"
                data = b""
            elif path.is_file():
                name = "rootfs/" + relative
                data = path.read_bytes()
                if relative in tar_executables or (os.name != "nt" and (path.stat().st_mode & 0o111)):
                    executables.add(relative)
            else:
                raise ValueError(f"unsupported rootfs entry: {relative}")
            entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = (0o40755 if name.endswith("/") else 0o100644) << 16
            archive.writestr(entry, data)
        metadata = {
            "rootfs-executables.json": json.dumps(sorted(executables), separators=(",", ":")).encode(),
            "rootfs-links.json": json.dumps(dict(sorted(links.items())), separators=(",", ":")).encode(),
        }
        for name, data in metadata.items():
            entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    return {
        "id": "alpine-python3",
        "version": version,
        "abi": abi,
        "sha256": sha256(output),
        "sizeBytes": output.stat().st_size,
        "entrypoint": "/bin/sh",
        "rootfs": "rootfs",
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--abi", required=True, choices=("arm64-v8a", "x86_64"))
    parser.add_argument("--version", required=True)
    parser.add_argument("--alpine-tar", type=Path, required=True)
    parser.add_argument("--apk", type=Path, action="append", required=True)
    parser.add_argument("--guest-libc", type=Path, help="Optional Android-compatible x86_64 ld-musl built by guest-libc.sh")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--lock", type=Path, default=Path(__file__).with_name(LOCK_NAME))
    args = parser.parse_args()
    supplied_names = {path.name for path in args.apk}
    missing = sorted(REQUIRED_APK_NAMES - supplied_names)
    if missing:
        raise SystemExit("missing Python runtime APKs: " + ", ".join(missing))
    lock = json.loads(args.lock.read_text(encoding="utf-8-sig"))
    expected = lock.get(args.abi, {})
    for path in [args.alpine_tar, *args.apk]:
        expected_hash = expected.get(path.name)
        if expected_hash and sha256(path) != expected_hash:
            raise SystemExit(f"SHA-256 mismatch for {path.name}")
    with tempfile.TemporaryDirectory(prefix="rurea-alpine-") as work:
        root = Path(work) / "rootfs"
        root.mkdir()
        links: dict[str, str] = {}
        executables: set[str] = set()
        extract(args.alpine_tar, root, links, executables)
        package_names: list[str] = []
        for package in sorted(args.apk, key=lambda entry: entry.name):
            name = package_name(package)
            if name:
                package_names.append(name)
            extract(package, root, links, executables)
        world = root / "etc/apk/world"
        existing = world.read_text(encoding="utf-8").splitlines() if world.exists() else []
        world.parent.mkdir(parents=True, exist_ok=True)
        world.write_text("\n".join(sorted(set(existing + package_names))) + "\n", encoding="utf-8")
        for child in root.iterdir():
            if child.name.startswith("."):
                if child.is_dir():
                    import shutil
                    shutil.rmtree(child)
                else:
                    child.unlink()
        bridge = Path(__file__).with_name("rurea-bridge")
        if bridge.is_file():
            bridge_dst = root / "usr/local/bin/rurea-bridge"
            bridge_dst.parent.mkdir(parents=True, exist_ok=True)
            bridge_dst.write_bytes(bridge.read_bytes().replace(b"\r\n", b"\n"))
            executables.add("usr/local/bin/rurea-bridge")
        if args.guest_libc:
            libc_dst = root / ("lib/ld-musl-x86_64.so.1" if args.abi == "x86_64" else "lib/ld-musl-aarch64.so.1")
            libc_dst.parent.mkdir(parents=True, exist_ok=True)
            libc_dst.write_bytes(args.guest_libc.read_bytes())
            executables.add(libc_dst.relative_to(root).as_posix())
        manifest = write_pack(root, args.output, args.abi, args.version, links, executables)
    args.output.with_name("manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, sort_keys=True))


if __name__ == "__main__":
    main()
