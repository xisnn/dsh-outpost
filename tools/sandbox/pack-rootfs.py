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
    with tarfile.open(archive) as tar, zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as pack:
        for item in tar:
            path = PurePosixPath(item.name)
            if path.is_absolute() or '..' in path.parts:
                raise ValueError(item.name)
            if not path.parts: continue
            name = str(path)
            if item.issym():
                links[name] = item.linkname
            elif item.isfile() or item.islnk():
                pack.writestr('rootfs/' + name, tar.extractfile(item).read())
                if item.mode & 0o111: executables.append(name)
            elif item.isdir():
                pack.writestr('rootfs/' + name + '/', b'')
            else:
                raise ValueError('unsupported archive entry: ' + name)
        for name, local in extras:
            pack.write(local, 'rootfs/' + name)
            executables.append(name)
        pack.writestr('rootfs-executables.json', json.dumps(executables))
        pack.writestr('rootfs-links.json', json.dumps(links))
    return dict(id='alpine', version=version, abi=abi, sha256=hashlib.sha256(output.read_bytes()).hexdigest(), sizeBytes=output.stat().st_size)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--abi', required=True, choices=['arm64-v8a', 'x86_64'])
    parser.add_argument('--version', required=True)
    args = parser.parse_args()
    print(json.dumps(make_pack(args.archive, args.output, args.abi, args.version)))
