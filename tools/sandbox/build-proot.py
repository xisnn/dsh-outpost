"""Build the pinned PRoot and freestanding loader. The source cache is reusable offline."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen

HERE = Path(__file__).resolve().parent
DEST = HERE.parents[1] / 'rurea-mobile/android/app/src/main/jniLibs'
PATCHES = ['exitkill', 'seccomp-trap-enosys', 'new-path-syscalls', 'link2symlink-fstat-nonfile', 'native-loader']


def sources(cache, target):
    for name, lock in json.loads((HERE / 'sources.json').read_text()).items():
        archive = cache / (name + '.tar.gz')
        if not archive.is_file():
            with urlopen(lock['url'], timeout=90) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() != lock['sha256']:
                raise ValueError(name + ' download digest mismatch')
            archive.write_bytes(data)
        if hashlib.sha256(archive.read_bytes()).hexdigest() != lock['sha256']:
            raise ValueError(name + ' source digest mismatch')
        with tarfile.open(archive) as source:
            for member in source:
                parts = member.name.split('/')[1:]
                if not parts or any(p in ('', '.', '..') for p in parts) or not member.isfile():
                    continue
                if name == 'proot' and parts[0] != 'src': continue
                if name == 'uthash' and parts[0] != 'include': continue
                if name == 'talloc' and '/'.join(parts) not in ('talloc.c', 'talloc.h'): continue
                out = target.joinpath(name, *parts)
                out.parent.mkdir(parents=True, exist_ok=True)
                out.write_bytes(source.extractfile(member).read())
    for patch in PATCHES:
        subprocess.run(['git', 'apply', '--whitespace=nowarn', str(HERE / 'patches' / (patch + '.patch'))],
                       cwd=target / 'proot', check=True)


def build(ndk, tree, abi, triple, address):
    system = platform.system()
    host = {'Linux':'linux-x86_64', 'Darwin':'darwin-x86_64', 'Windows':'windows-x86_64'}[system]
    tools = ndk / 'toolchains/llvm/prebuilt' / host / 'bin'
    suffix = '.exe' if system == 'Windows' else ''
    clang = str(tools / ('clang' + suffix))
    target = f'--target={triple}-linux-android28'
    src = tree / 'proot/src'
    obj = tree / abi
    obj.mkdir()
    flags = [target, '-Os', '-fPIE', '-fstack-protector-strong', '-ffile-prefix-map=' + str(tree) + '=/src', '-D_GNU_SOURCE',
             '-D_FILE_OFFSET_BITS=64', '-I' + str(src), '-I' + str(tree/'uthash/include'), '-I' + str(tree/'talloc'), '-I' + str(obj)]
    (obj / 'build.h').write_text('#define VERSION "5.4.0"\n#define HAVE_PROCESS_VM 1\n#define HAVE_SECCOMP_FILTER 1\n')
    shutil.copyfile(HERE/'replace.h', obj/'replace.h')
    common_link = ['-Wl,-z,noexecstack,-z,max-page-size=16384,--build-id=sha1,--strip-all']
    def compile_one(file):
        rel = file.relative_to(src)
        output = obj / ('_'.join(rel.parts) + '.o')
        subprocess.run([clang, *flags, '-std=gnu11', '-c', str(file), '-o', str(output)], check=True)
        return str(output)
    subprocess.run([clang, *flags, '-std=gnu11', '-c', str(tree/'talloc/talloc.c'), '-o', str(obj/'talloc.o')], check=True)
    subprocess.run([str(tools/('llvm-ar'+suffix)), 'rcsD', str(obj/'libtalloc.a'), str(obj/'talloc.o')], check=True)
    objects = (src/'GNUmakefile').read_text().split('OBJECTS +=', 1)[1].split('loader/loader-wrapped.o', 1)[0]
    files = [src / (name+'.c') for name in re.findall(r'([\w/]+)\.o', objects)]
    with ThreadPoolExecutor(max_workers=min(8, os.cpu_count() or 1)) as pool:
        built = list(pool.map(compile_one, files))
    output = DEST / abi
    output.mkdir(parents=True, exist_ok=True)
    subprocess.run([clang, target, '-pie', *common_link, '-Wl,-z,relro,-z,now', *built, str(obj/'libtalloc.a'), '-o', str(obj/'libproot.so')], check=True)
    subprocess.run([clang, target, '-Os', '-fPIC', '-ffreestanding', '-fno-stack-protector', '-nostdlib', '-static',
                    '-I' + str(src), '-Wl,-e,_start,-Ttext='+address, *common_link, str(src/'loader/loader.c'), str(src/'loader/assembly.S'),
                    '-o', str(obj/'libproot_loader.so')], check=True)
    for file in ('libproot.so', 'libproot_loader.so'): shutil.copyfile(obj/file, output/file)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument('ndk', type=Path)
    parser.add_argument('cache', type=Path, help='Directory for the three locked source archives')
    args = parser.parse_args()
    if 'Pkg.Revision = 27.1.12297006' not in (args.ndk / 'source.properties').read_text():
        parser.error('expected NDK 27.1.12297006')
    args.cache.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory() as work:
        tree = Path(work)
        sources(args.cache, tree)
        for abi, triple, address in [('arm64-v8a','aarch64','0x2000000000'), ('x86_64','x86_64','0x600000000000')]:
            build(args.ndk.resolve(), tree, abi, triple, address)
