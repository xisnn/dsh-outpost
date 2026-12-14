#pragma once

#include <errno.h>
#include <linux/android/binder.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <sys/ioctl.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__aarch64__)
#define RUNNER_ARCH AUDIT_ARCH_AARCH64
#elif defined(__x86_64__) && !defined(__ILP32__)
#define RUNNER_ARCH AUDIT_ARCH_X86_64
#else
#error Unsupported runner ABI
#endif

#define LOAD(field) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, field))
#define MATCH(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, yes, no)
#define RETURN(action) BPF_STMT(BPF_RET | BPF_K, action)

static int install_offline_filter(void) {
    struct sock_filter rules[] = {
        LOAD(arch), MATCH(RUNNER_ARCH, 1, 0), RETURN(SECCOMP_RET_KILL_PROCESS),
        LOAD(nr),
#if defined(__x86_64__)
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, __X32_SYSCALL_BIT, 0, 1), RETURN(SECCOMP_RET_KILL_PROCESS),
#endif
        MATCH(__NR_io_uring_setup, 0, 1), RETURN(SECCOMP_RET_ERRNO | ENOSYS),
        MATCH(__NR_io_uring_enter, 0, 1), RETURN(SECCOMP_RET_ERRNO | ENOSYS),
        MATCH(__NR_io_uring_register, 0, 1), RETURN(SECCOMP_RET_ERRNO | ENOSYS),
        MATCH(__NR_ioctl, 0, 4), LOAD(args[1]), MATCH(BINDER_WRITE_READ, 0, 1),
        RETURN(SECCOMP_RET_ERRNO | EACCES), RETURN(SECCOMP_RET_ALLOW),
        MATCH(__NR_socket, 0, 4), LOAD(args[0]), MATCH(AF_UNIX, 2, 0), MATCH(AF_NETLINK, 1, 0),
        RETURN(SECCOMP_RET_ERRNO | EACCES), RETURN(SECCOMP_RET_ALLOW),
    };
    struct sock_fprog program = {sizeof(rules) / sizeof(rules[0]), rules};
    return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program, 0L, 0L);
}

static int check_offline(void) {
    const int domains[] = {AF_INET, AF_INET6};
    const int types[] = {SOCK_STREAM, SOCK_DGRAM};
    for (size_t i = 0; i < 2; i++) {
        for (size_t j = 0; j < 2; j++) {
            int fd = socket(domains[i], types[j], 0);
            if (fd >= 0) { close(fd); return -1; }
            if (errno != EACCES) return -1;
        }
    }
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (fd < 0) return -1;
    return close(fd);
}

/* A skill run reads a private, non-writable copy of the guest filesystem.
 * The Android UID owns that copy. Keep it from changing inode metadata after
 * launch, including through file descriptors. The preceding architecture and
 * offline filter also applies to this filter and to every descendant. */
static int install_readonly_guest_filter(void) {
#define READ_ONLY(nr) MATCH(nr, 0, 1), RETURN(SECCOMP_RET_ERRNO | EROFS)
    struct sock_filter rules[] = {
        LOAD(nr),
#ifdef __NR_chmod
        READ_ONLY(__NR_chmod),
#endif
        READ_ONLY(__NR_fchmod), READ_ONLY(__NR_fchmodat),
        /* fchmodat2 is syscall 452 on both supported 64-bit ABIs. */
        READ_ONLY(452),
#ifdef __NR_chown
        READ_ONLY(__NR_chown), READ_ONLY(__NR_lchown),
#endif
        READ_ONLY(__NR_fchown), READ_ONLY(__NR_fchownat),
        READ_ONLY(__NR_setxattr), READ_ONLY(__NR_lsetxattr), READ_ONLY(__NR_fsetxattr),
        READ_ONLY(__NR_removexattr), READ_ONLY(__NR_lremovexattr), READ_ONLY(__NR_fremovexattr),
        READ_ONLY(__NR_utimensat),
#ifdef __NR_utime
        READ_ONLY(__NR_utime), READ_ONLY(__NR_utimes), READ_ONLY(__NR_futimesat),
#endif
#ifdef __NR_link
        READ_ONLY(__NR_link),
#endif
        READ_ONLY(__NR_linkat),
        RETURN(SECCOMP_RET_ALLOW),
    };
#undef READ_ONLY
    struct sock_fprog program = {sizeof(rules) / sizeof(rules[0]), rules};
    return prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &program, 0L, 0L);
}
