#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/wait.h>
#include <unistd.h>

#ifndef FIXTURE_PACKAGE
#define FIXTURE_PACKAGE "com.dshoutpost.p1.r265"
#endif

static int network(void) {
    const int types[] = {SOCK_STREAM, SOCK_DGRAM};
    struct sockaddr_in address = {.sin_family = AF_INET, .sin_port = htons(443)};
    inet_pton(AF_INET, "1.1.1.1", &address.sin_addr);
    for (size_t i = 0; i < 2; ++i) {
        int fd = socket(AF_INET, types[i] | SOCK_NONBLOCK, 0);
        if (fd >= 0) {
            connect(fd, (struct sockaddr *)&address, sizeof(address));
            close(fd);
            return 1;
        }
        if (errno != EACCES) return 1;
        printf("1.1.1.1:443 %s socket EACCES\n", i ? "UDP" : "TCP");
    }
    return 0;
}

static int private_files(void) {
    const char *paths[] = {"/data/user/0/" FIXTURE_PACKAGE "/files/r265-private",
        "/data/data/" FIXTURE_PACKAGE "/no_backup/persona/SOUL.md", "/data/user/0/" FIXTURE_PACKAGE "/shared_prefs",
        "/dev/binder", "/dev/socket"};
    for (size_t i = 0; i < sizeof(paths)/sizeof(paths[0]); ++i) {
        int fd = open(paths[i], O_RDONLY);
        if (fd >= 0) { close(fd); return 1; }
        if (errno != EACCES && errno != ENOENT) return 1;
        printf("%s inaccessible (%s)\n", paths[i], strerror(errno));
    }
    for (int fd = 3; fd < 1024; ++fd) if (fcntl(fd, F_GETFD) >= 0 || errno != EBADF) return 1;
    puts("fd 3..1023 closed");
    return 0;
}

static void record_pid(const char *path) {
    FILE *out = fopen(path, "w");
    if (!out || fprintf(out, "%ld\n", (long)getpid()) < 0 || fclose(out)) _exit(1);
}

static int child_tree(void) {
    pid_t child = fork();
    if (child < 0) return 1;
    if (!child) {
        record_pid("child.pid");
        if (setsid() < 0) _exit(1);
        pid_t grandchild = fork();
        if (grandchild < 0) _exit(1);
        if (!grandchild) record_pid("grand.pid");
        sleep(300);
        _exit(0);
    }
    return waitpid(child, NULL, 0) < 0;
}

int main(int argc, char **argv) {
    if (argc == 4 && strcmp(argv[1], "copy") == 0) {
        FILE *input = fopen(argv[2], "rb");
        if (!input) return 1;
        FILE *output = fopen(argv[3], "wb");
        if (!output) { fclose(input); return 1; }
        char buffer[8192];
        size_t size;
        while ((size = fread(buffer, 1, sizeof(buffer), input)) > 0) {
            if (fwrite(buffer, 1, size, output) != size) break;
        }
        int failed = ferror(input) || ferror(output);
        if (fclose(output)) failed = 1;
        fclose(input);
        return failed;
    }
    if (argc == 2 && strcmp(argv[1], "net") == 0) return network();
    if (argc == 2 && strcmp(argv[1], "private") == 0) return private_files();
    if (argc == 2 && strcmp(argv[1], "tree") == 0) return child_tree();
    return 64;
}
