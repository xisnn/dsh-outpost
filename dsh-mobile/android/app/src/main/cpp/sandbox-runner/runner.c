#define _GNU_SOURCE
#include "offline.h"
#include <android/api-level.h>
#include <dirent.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <pty.h>
#include <signal.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>

enum { SETUP_FAILED = 125, TIMEOUT = 124 };
static volatile sig_atomic_t stopped;
struct options {
    long timeout, nice, procs, file_mb;
    bool test, pty, readonly_guest;
    struct winsize size;
    const char *size_path;
    char **command;
};

static int failure(const char *what) {
    fprintf(stderr, "sandbox setup: %s (%s)\n", what, strerror(errno));
    return SETUP_FAILED;
}

static long number(const char *value, long minimum, long maximum) {
    char *end;
    if (!value || *value < '0' || *value > '9') return -1;
    errno = 0;
    long n = strtol(value, &end, 10);
    return errno || *end || n < minimum || n > maximum ? -1 : n;
}

static bool parse(int argc, char **argv, struct options *o) {
    if (argc == 2 && !strcmp(argv[1], "--self-test")) { o->test = o->pty = true; return true; }
    for (int i = 1; i < argc; i++) {
        const char *key = argv[i];
        if (!strcmp(key, "--pty")) { o->pty = true; continue; }
        if (!strcmp(key, "--readonly-guest")) { o->readonly_guest = true; continue; }
        if (++i == argc) return false;
        const char *v = argv[i];
        if (!strcmp(key, "--")) { o->command = argv + i; return true; }
        if (!strcmp(key, "--net")) {
            if (strcmp(v, "off")) return false;
        } else if (!strcmp(key, "--pty-cols") || !strcmp(key, "--pty-rows")) {
            long n = number(v, 1, 512);
            if (n < 0) return false;
            if (!strcmp(key, "--pty-cols")) o->size.ws_col = (unsigned short)n;
            else o->size.ws_row = (unsigned short)n;
        } else if (!strcmp(key, "--pty-size")) { o->size_path = v; }
        else if (!strcmp(key, "--timeout")) { if ((o->timeout = number(v, 1, 600)) < 0) return false; }
        else if (!strcmp(key, "--nice")) { if ((o->nice = number(v, 0, 19)) < 0) return false; }
        else if (!strcmp(key, "--max-procs")) { if ((o->procs = number(v, 1, 1024)) < 0) return false; }
        else if (!strcmp(key, "--max-file-mb")) { if ((o->file_mb = number(v, 1, 1024)) < 0) return false; }
        else return false;
    }
    return false;
}

static bool sibling(const char *dir, const char *name, const char *arg) {
    char path[PATH_MAX];
    struct stat st;
    int n = snprintf(path, sizeof(path), "%s/%s", dir, name);
    return n > 0 && (size_t)n < sizeof(path) && arg && strcmp(path, arg) == 0 &&
           lstat(path, &st) == 0 && S_ISREG(st.st_mode) && st.st_uid != getuid() &&
           access(path, X_OK) == 0 && access(path, W_OK) < 0 && errno == EACCES;
}

static bool trusted_command(const char *command) {
    char exe[PATH_MAX];
    ssize_t n = readlink("/proc/self/exe", exe, sizeof(exe) - 1);
    if (n <= 0 || (size_t)n == sizeof(exe) - 1) return false;
    exe[n] = 0;
    char *slash = strrchr(exe, '/');
    if (!slash || strcmp(slash + 1, "librurea_sandbox_runner.so")) return false;
    *slash = 0;
    return access(exe, W_OK) < 0 && errno == EACCES &&
           sibling(exe, "libproot.so", command) && sibling(exe, "libproot_loader.so", getenv("PROOT_LOADER"));
}

static int close_inherited_fds(int api) {
    if (api >= 34 && syscall(__NR_close_range, 3u, ~0u, 0u) == 0) return 0;
    DIR *dir = opendir("/proc/self/fd");
    if (!dir) return -1;
    struct dirent *entry;
    int saved = 0;
    for (;;) {
        errno = 0;
        entry = readdir(dir);
        if (!entry) { saved = errno; break; }
        int fd = (int)number(entry->d_name, 3, INT_MAX);
        if (fd >= 0 && fd != dirfd(dir) && close(fd) < 0 && errno != EINTR) { saved = errno; break; }
    }
    closedir(dir);
    errno = saved;
    return saved ? -1 : 0;
}

static int oom_adjust(const char *score) {
    int fd = open("/proc/self/oom_score_adj", O_WRONLY | O_CLOEXEC);
    if (fd < 0) return -1;
    ssize_t n = write(fd, score, strlen(score));
    close(fd);
    return n == (ssize_t)strlen(score) ? 0 : -1;
}

static long uid_tasks(void) {
    DIR *proc = opendir("/proc");
    if (!proc) return -1;
    long total = 0;
    struct dirent *e;
    while ((e = readdir(proc))) {
        if (number(e->d_name, 1, INT_MAX) < 0) continue;
        struct stat st;
        if (fstatat(dirfd(proc), e->d_name, &st, AT_SYMLINK_NOFOLLOW) || st.st_uid != getuid()) continue;
        char path[96];
        snprintf(path, sizeof(path), "/proc/%ld/task", number(e->d_name, 1, INT_MAX));
        DIR *threads = opendir(path);
        if (!threads) continue;
        struct dirent *thread;
        while ((thread = readdir(threads))) if (number(thread->d_name, 1, INT_MAX) > 0) total++;
        closedir(threads);
    }
    closedir(proc);
    return total ? total : -1;
}

static int limit(int resource, rlim_t requested) {
    struct rlimit l;
    if (getrlimit(resource, &l) < 0) return -1;
    if (requested < l.rlim_cur) l.rlim_cur = requested;
    l.rlim_max = l.rlim_cur;
    return setrlimit(resource, &l);
}

static long long milliseconds(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static void pause_briefly(void) { struct timespec delay = {0, 20000000}; nanosleep(&delay, NULL); }
static void stop(int sig) { stopped = sig; }

static void resize_terminal(int master, int size_fd, struct winsize *current) {
    char buf[32], extra;
    ssize_t n = pread(size_fd, buf, sizeof(buf) - 1, 0);
    if (n <= 0 || (size_t)n >= sizeof(buf) - 1) return;
    buf[n] = 0;
    unsigned cols, rows;
    if (sscanf(buf, "%u %u %c", &cols, &rows, &extra) != 2 || !cols || cols > 512 || !rows || rows > 512) return;
    if (current->ws_col == cols && current->ws_row == rows) return;
    struct winsize next = {.ws_col = cols, .ws_row = rows};
    if (ioctl(master, TIOCSWINSZ, &next) == 0) *current = next;
}

struct buffer { char bytes[8192]; size_t used, offset; };

static void read_buffer(int fd, struct buffer *buf, bool *open) {
    ssize_t n = read(fd, buf->bytes, sizeof(buf->bytes));
    if (n > 0) { buf->used = (size_t)n; buf->offset = 0; }
    else if (n == 0 || (errno != EINTR && errno != EAGAIN)) *open = false;
}

static bool write_buffer(int fd, struct buffer *buf) {
    ssize_t n = write(fd, buf->bytes + buf->offset, buf->used);
    if (n < 0) return errno == EINTR || errno == EAGAIN;
    buf->used -= (size_t)n;
    buf->offset += (size_t)n;
    return true;
}

/* Keep both directions bounded. A stalled UI must not block the deadline or child reaper. */
static int supervise(pid_t child, const struct options *o, int master, int size_fd) {
    struct buffer input = {0}, output = {0};
    struct winsize size = o->size;
    long long deadline = milliseconds() + o->timeout * 1000, next_resize = 0;
    bool stdin_open = !o->test, master_open = master >= 0, eof_sent = false, exited = false;
    int result = SETUP_FAILED;
    for (;;) {
        if (!exited) {
            int status;
            pid_t p = waitpid(child, &status, WNOHANG);
            if (p == child) { result = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status); exited = true; }
            if (p < 0 && errno != EINTR) return SETUP_FAILED;
        }
        if (exited && (!master_open && !output.used)) return result;
        if (stopped) return 128 + stopped;
        long long now = milliseconds();
        if (now >= deadline) return TIMEOUT;
        if (master < 0) { pause_briefly(); continue; }
        if (size_fd >= 0 && now >= next_resize) { resize_terminal(master, size_fd, &size); next_resize = now + 200; }
        if (!stdin_open && !eof_sent && !input.used && !o->test) {
            input.bytes[0] = 4; input.used = 1; input.offset = 0; eof_sent = true;
        }
        struct pollfd fds[] = {
            {stdin_open && !input.used ? STDIN_FILENO : -1, POLLIN, 0},
            {master_open ? master : -1, (short)((output.used ? 0 : POLLIN) | (input.used ? POLLOUT : 0)), 0},
            {output.used ? STDOUT_FILENO : -1, POLLOUT, 0},
        };
        if (poll(fds, 3, 20) < 0) { if (errno == EINTR) continue; return SETUP_FAILED; }
        if (fds[0].revents) read_buffer(STDIN_FILENO, &input, &stdin_open);
        if (!output.used && (fds[1].revents & (POLLIN | POLLERR | POLLHUP))) read_buffer(master, &output, &master_open);
        if ((fds[1].revents & POLLOUT) && !write_buffer(master, &input)) master_open = false;
        if (fds[2].revents && !write_buffer(STDOUT_FILENO, &output)) return SETUP_FAILED;
        /* Descendants can hold the slave after the shell exits. Drain queued bytes and reap them. */
        if (exited && !output.used) {
            if (master_open) read_buffer(master, &output, &master_open);
            if (!output.used) return result;
        }
    }
}

/* Only signal our own unreaped children. The single-threaded supervisor owns
 * waitpid, so their PIDs remain reserved throughout each scan. A subreaper
 * adopts the next generation as soon as the previous generation exits. */
static void signal_children(int sig, int api) {
    DIR *proc = opendir("/proc");
    if (!proc) return;
    struct dirent *e;
    while ((e = readdir(proc))) {
        pid_t pid = (pid_t)number(e->d_name, 1, INT_MAX);
        siginfo_t info = {0};
        if (pid < 1 || waitid(P_PID, pid, &info, WEXITED | WNOHANG | WNOWAIT) || info.si_pid) continue;
        if (api >= 31) {
            int fd = (int)syscall(__NR_pidfd_open, pid, 0);
            if (fd >= 0) {
                int sent = (int)syscall(__NR_pidfd_send_signal, fd, sig, NULL, 0);
                close(fd);
                if (sent == 0) continue;
            }
        }
        if (kill(pid, SIGSTOP) == 0) {
            kill(pid, sig);
            if (sig != SIGKILL) kill(pid, SIGCONT);
        }
    }
    closedir(proc);
}

static int run_child(const struct options *o, pid_t owner, int api) {
    signal(SIGTERM, SIG_DFL);
    signal(SIGINT, SIG_DFL);
    if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != owner) return failure("parent");
    if (close_inherited_fds(api)) return failure("file descriptors");
    if (oom_adjust("1000")) return failure("child oom_score_adj");
    long tasks = uid_tasks();
    if (tasks < 0 || limit(RLIMIT_NPROC, tasks + o->procs) || limit(RLIMIT_FSIZE, (rlim_t)o->file_mb << 20)) return failure("resource limits");
    if (setpriority(PRIO_PROCESS, 0, o->nice)) return failure("priority");
    if (prctl(PR_SET_NO_NEW_PRIVS, 1L, 0L, 0L, 0L)) return failure("no_new_privs");
    if (install_offline_filter() || check_offline()) return failure("sandbox policy");
    if (o->readonly_guest && install_readonly_guest_filter()) return failure("read-only guest policy");
    if (o->test) {
        struct winsize actual;
        if (!isatty(0) || !isatty(1) || tcgetpgrp(0) != getpgrp() || ioctl(0, TIOCGWINSZ, &actual) ||
            actual.ws_col != o->size.ws_col || actual.ws_row != o->size.ws_row) return failure("pty self-test");
        puts("seccomp ok\npty ok"); fflush(stdout); return 0;
    }
    execv(o->command[0], o->command);
    return failure("exec");
}

int main(int argc, char **argv) {
    struct options o = {.timeout = 30, .nice = 10, .procs = 32, .file_mb = 64, .size = {.ws_col = 80, .ws_row = 24}};
    if (!parse(argc, argv, &o)) return 64;
    if (!o.test && !trusted_command(o.command[0])) return failure("native executable or loader");
    pid_t parent = getppid(), owner = getpid();
    struct sigaction sa = {.sa_handler = stop};
    sigemptyset(&sa.sa_mask);
    if (sigaction(SIGTERM, &sa, NULL) || sigaction(SIGINT, &sa, NULL) || signal(SIGCHLD, SIG_DFL) == SIG_ERR ||
        prctl(PR_SET_PDEATHSIG, SIGTERM) || getppid() != parent || setsid() < 0 ||
        prctl(PR_SET_CHILD_SUBREAPER, 1L, 0L, 0L, 0L)) return failure("supervisor");
    if (oom_adjust("900")) return failure("supervisor oom_score_adj");
    int api = android_get_device_api_level();
    if (close_inherited_fds(api)) return failure("supervisor descriptors");
    int master = -1, size_fd = -1;
    if (o.size_path) {
        struct stat st;
        size_fd = open(o.size_path, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW);
        if (!o.pty || size_fd < 0 || fstat(size_fd, &st) || !S_ISREG(st.st_mode) || st.st_uid != getuid()) return failure("pty-size");
    }
    pid_t child = o.pty ? forkpty(&master, NULL, NULL, &o.size) : fork();
    if (child < 0) return failure("fork");
    if (!child) _exit(run_child(&o, owner, api));
    int result;
    if (master >= 0 && (fcntl(master, F_SETFL, O_NONBLOCK) ||
        fcntl(STDOUT_FILENO, F_SETFL, fcntl(STDOUT_FILENO, F_GETFL) | O_NONBLOCK) || signal(SIGPIPE, SIG_IGN) == SIG_ERR))
        result = failure("pty relay");
    else result = supervise(child, &o, master, size_fd);
    if (master >= 0) close(master);
    if (size_fd >= 0) close(size_fd);
    long long grace = milliseconds() + 400;
    for (;;) {
        pid_t p = waitpid(-1, NULL, WNOHANG);
        if (p > 0 || (p < 0 && errno == EINTR)) continue;
        if (p < 0 && errno == ECHILD) break;
        if (p < 0) return failure("waitpid");
        signal_children(milliseconds() < grace ? SIGTERM : SIGKILL, api);
        pause_briefly();
    }
    if (o.test && !result) puts("runner ok");
    return result;
}
