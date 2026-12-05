#!/bin/sh
set -eu
# The build runs in the pinned x86_64 distribution, without a network interface.
apk --no-network --repositories-file /dev/null add /build/compiler/*.apk >/dev/null
mkdir /build-src
cd /build-src
tar xf /build/src/musl-1.2.5.tar.gz
cd musl-1.2.5
while read -r file; do patch -s -p1 < "/build/src/$file"; done < /build/patch-order
# Select musl's portable POSIX implementations for Android's supported x86_64 ABI.
# The platform and runtime continue to decide whether each operation is permitted.
sed -i '/#include "syscall_arch.h"/a\
#undef SYS_fork\n#undef SYS_dup2\n#undef SYS_pipe\n#undef SYS_stat\n#undef SYS_lstat\n#undef SYS_open\n#undef SYS_unlink\n#undef SYS_link\n#undef SYS_readlink\n#undef SYS_access\n#undef SYS_mkdir\n#undef SYS_rename\n#undef SYS_rmdir\n#undef SYS_poll' src/internal/syscall.h
rm src/process/x86_64/vfork.s
printf '1.2.5\n' > VERSION
LDFLAGS='-Wl,-soname,libc.musl-x86_64.so.1,-z,relro,-z,now' ./configure --prefix=/usr --syslibdir=/lib --disable-static >/dev/null
make -s -j4 lib/libc.so >/dev/null
strip --strip-unneeded lib/libc.so
cp lib/libc.so /target/lib/ld-musl-x86_64.so.1
