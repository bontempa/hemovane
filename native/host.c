// What hemovane needs from libc that Blood's standard library does not expose.
#define _GNU_SOURCE
#include <sys/resource.h>
#include <sys/syscall.h>
#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <sys/statvfs.h>
#include <unistd.h>

uint64_t hemovane_page_size(void) {
    long n = sysconf(_SC_PAGESIZE);
    return n > 0 ? (uint64_t)n : 4096;
}

uint64_t hemovane_clock_ticks(void) {
    long n = sysconf(_SC_CLK_TCK);
    return n > 0 ? (uint64_t)n : 100;
}

// Fills out[0..3] with total, used and available bytes. Returns 0, or -1 on any failure.
int32_t hemovane_fs_usage(const uint8_t *path, size_t path_len, uint64_t *out, size_t out_len) {
    char buf[4096];
    struct statvfs st;
    if (out_len < 3 || path_len == 0 || path_len >= sizeof buf) return -1;
    if (memchr(path, 0, path_len) != NULL) return -1;
    memcpy(buf, path, path_len);
    buf[path_len] = 0;
    int rc;
    do {
        rc = statvfs(buf, &st);
    } while (rc != 0 && errno == EINTR);
    if (rc != 0) return -1;
    uint64_t unit = st.f_frsize ? st.f_frsize : st.f_bsize;
    out[0] = (uint64_t)st.f_blocks * unit;
    out[1] = (uint64_t)(st.f_blocks - st.f_bfree) * unit;
    out[2] = (uint64_t)st.f_bavail * unit;
    return 0;
}
// Pin the signal target before checking its start time. Never fall back to kill(pid).
int32_t hemovane_pin(uint64_t pid) {
    int fd = syscall(SYS_pidfd_open, pid, 0);
    return fd < 0 ? -errno : fd;
}

void hemovane_release(int32_t fd) { close(fd); }

int32_t hemovane_signal(int32_t fd, int32_t sig) {
    return syscall(SYS_pidfd_send_signal, fd, sig, NULL, 0) ? errno : 0;
}

int32_t hemovane_priority(uint64_t pid, int64_t nice) {
    return setpriority(PRIO_PROCESS, (id_t)pid, (int)nice) ? errno : 0;
}

#include <sys/stat.h>
#include <fcntl.h>
#include <signal.h>

// Empty name: inspect the open descriptor itself. Otherwise only one child, no links.
// Answers 0, or an errno so that a file deleted meanwhile can be told from a refusal.
int32_t hemovane_check_stat(int32_t fd, const uint8_t *name, size_t len,
                            uint64_t *out, size_t count) {
    struct stat st;
    char part[256];
    if (count < 6 || len >= sizeof part) return -1;
    if (len) {
        if (memchr(name, 0, len) || memchr(name, '/', len)) return -1;
        memcpy(part, name, len);
        part[len] = 0;
        if (fstatat(fd, part, &st, AT_SYMLINK_NOFOLLOW)) return errno;
    } else if (fstat(fd, &st)) return -1;
    if (st.st_blocks < 0) return -1;
    out[0] = st.st_blocks;
    out[1] = st.st_uid;
    out[2] = st.st_dev;
    out[3] = st.st_ino;
    out[4] = st.st_nlink;
    out[5] = S_ISDIR(st.st_mode);
    return 0;
}

// Helper process only. Even a blocked libc resolver must have a deadline.
void hemovane_check_alarm(uint64_t seconds) {
    sigset_t set;
    sigemptyset(&set);
    sigaddset(&set, SIGALRM);
    signal(SIGALRM, SIG_DFL);
    sigprocmask(SIG_UNBLOCK, &set, NULL);
    alarm((unsigned)seconds);
}

// Fs.list materializes the whole directory before an entry budget can be applied.
int64_t hemovane_check_entries(int32_t fd, uint8_t *buf, size_t len) {
    return syscall(SYS_getdents64, fd, buf, len);
}
