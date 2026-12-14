"""Build one on-demand pack using pinned distribution inputs and an offline Linux container."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tarfile
from tempfile import NamedTemporaryFile, TemporaryDirectory
from urllib.parse import urlsplit
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
make_pack = runpy.run_path(str(HERE / 'pack-rootfs.py'))['make_pack']


def fetch(row, cache):
    cache.mkdir(exist_ok=True, parents=True)
    path = cache / Path(urlsplit(row['url']).path).name
    if not path.exists():
        with NamedTemporaryFile(dir=cache, delete=False) as tmp:
            part = Path(tmp.name)
        try:
            with urlopen(row['url'], timeout=90) as response, part.open('wb') as output:
                shutil.copyfileobj(response, output)
            if digest(part) != row['sha256']:
                raise ValueError(f'Download digest mismatch for {path.name}')
            os.replace(part, path)
        finally:
            part.unlink(missing_ok=True)
    if digest(path) != row['sha256']:
        raise ValueError(f'Cache digest mismatch for {path.name}')
    return path


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def stage(rows, cache, destination):
    destination.mkdir()
    with ThreadPoolExecutor(5) as pool:
        for path in pool.map(lambda row: fetch(row, cache), rows):
            shutil.copyfile(path, destination / path.name)


def build(args, lock, stage_dir):
    target = lock['targets'][args.abi]
    host = lock['targets']['x86_64']
    arch = target['arch']
    shutil.copyfile(fetch(target['rootfs'], args.cache / arch), stage_dir / 'base.tar.gz')
    stage(target['packages'], args.cache / arch, stage_dir / 'packages')
    if arch == 'x86_64':
        compiler = json.loads((HERE / 'guest-build.lock.json').read_text())
        stage(compiler['packages'], args.cache / arch, stage_dir / 'compiler')
        stage(compiler['sources'], args.cache / 'src', stage_dir / 'src')
        patches = [Path(row['url']).name for row in compiler['sources'] if row['url'].endswith('.patch')]
        (stage_dir / 'patch-order').write_bytes(('\n'.join(patches) + '\n').encode())
        shutil.copyfile(HERE / 'guest-libc.sh', stage_dir / 'guest-libc.sh')
    mkdir = stage_dir / 'out'
    mkdir.mkdir()
    # Import the digest-verified host rootfs by content, so no floating image tag is required.
    image = subprocess.check_output(['docker', 'import', '--platform', 'linux/amd64', str(fetch(host['rootfs'], args.cache / 'x86_64'))], text=True).strip()
    try:
        script = '''set -eu
mkdir /target
tar xzf /build/base.tar.gz -C /target
apk --root /target --arch "$1" --no-network --no-scripts --repositories-file /dev/null add /build/packages/*.apk >/dev/null
if [ "$1" = x86_64 ]; then sh /build/guest-libc.sh; fi
rm -f /target/var/log/apk.log
tar cf /out/rootfs.tar -C /target .'''
        subprocess.run(['docker', 'run', '--rm', '--platform', 'linux/amd64', '--network', 'none',
                        '-v', f'{stage_dir}:/build:ro', '-v', f'{mkdir}:/out', image, '/bin/sh', '-c', script, 'build', arch], check=True)
    finally:
        subprocess.run(['docker', 'image', 'rm', image], stdout=subprocess.DEVNULL, check=True)
    archive = mkdir / 'rootfs.tar'
    with tarfile.open(archive) as tar:
        db = tar.extractfile('./lib/apk/db/installed').read().decode()
    licenses = []
    for package in db.strip().split('\n\n'):
        fields = dict(line.split(':', 1) for line in package.splitlines() if ':' in line)
        licenses.append({'name': fields['P'], 'version': fields['V'], 'license': fields['L']})
    licenses.sort(key=lambda item: item['name'])
    license_file = mkdir / 'licenses.json'
    license_file.write_bytes((json.dumps(licenses, ensure_ascii=False, indent=2) + '\n').encode())
    package = mkdir / f'rurea-practical-{arch}.zip'
    manifest = make_pack(archive, package, args.abi, lock['version'], [('usr/local/bin/rurea-bridge', HERE / 'rurea-bridge')])
    manifest['id'] = 'alpine-practical'
    if args.base_url:
        if urlsplit(args.base_url).scheme != 'https': raise ValueError('Expected an HTTPS distribution URL')
        manifest['downloadUrl'] = args.base_url.rstrip('/') + '/' + package.name
    (mkdir / 'manifest.json').write_bytes((json.dumps(manifest, indent=2) + '\n').encode())
    args.output.mkdir(parents=True, exist_ok=True)
    for file in (package, license_file, mkdir / 'manifest.json'):
        os.replace(file, args.output / file.name)
    print(json.dumps(manifest))


if __name__ == '__main__':
    lock = json.loads((HERE / 'practical.lock.json').read_text())
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--abi', required=True, choices=lock['targets'].keys())
    parser.add_argument('--cache', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--base-url', help='Optional HTTPS directory serving the generated ZIP')
    args = parser.parse_args()
    args.cache = args.cache.resolve()
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=args.output) as temporary:
        build(args, lock, Path(temporary))
