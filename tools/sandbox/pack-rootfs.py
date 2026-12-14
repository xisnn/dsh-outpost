"""Convert a trusted Alpine minirootfs tarball into a Rurea import ZIP and manifest."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import tarfile
import zipfile


def make_pack(archive, output, abi, version, extras=()):
    links = {}
    executables = []
    def write(pack, name, data):
        entry = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        entry.create_system = 3
        entry.external_attr = (0o40755 if name.endswith('/') else 0o100644) << 16
        pack.writestr(entry, data, zipfile.ZIP_DEFLATED)

    with tarfile.open(archive) as tar, zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as pack:
        for item in sorted(tar.getmembers(), key=lambda m: m.name):
            path = PurePosixPath(item.name)
            if path.is_absolute() or '..' in path.parts:
                raise ValueError(item.name)
            if not path.parts: continue
            name = str(path)
            if item.issym():
                links[name] = item.linkname
            elif item.isfile() or item.islnk():
                write(pack, 'rootfs/' + name, tar.extractfile(item).read())
                if item.mode & 0o111: executables.append(name)
            elif item.isdir():
                write(pack, 'rootfs/' + name + '/', b'')
            else:
                raise ValueError('unsupported archive entry: ' + name)
        for name, local in extras:
            write(pack, 'rootfs/' + name, Path(local).read_bytes())
            executables.append(name)
        write(pack, 'rootfs-executables.json', json.dumps(sorted(executables)))
        write(pack, 'rootfs-links.json', json.dumps(links, sort_keys=True))
    return dict(id='alpine', version=version, abi=abi, sha256=hashlib.sha256(output.read_bytes()).hexdigest(), sizeBytes=output.stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--abi', required=True, choices=['arm64-v8a', 'x86_64'])
    parser.add_argument('--version', required=True)
    args = parser.parse_args()
    print(json.dumps(make_pack(args.archive, args.output, args.abi, args.version)))
