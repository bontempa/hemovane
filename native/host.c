// The three facts bloodgauge needs from libc that Blood's standard library does not expose.
#include <errno.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <sys/statvfs.h>
#include <unistd.h>

uint64_t bloodgauge_page_size(void) {
    long n = sysconf(_SC_PAGESIZE);
    return n > 0 ? (uint64_t)n : 4096;
}

uint64_t bloodgauge_clock_ticks(void) {
    long n = sysconf(_SC_CLK_TCK);
    return n > 0 ? (uint64_t)n : 100;
}

// Fills out[0..3] with total, used and available bytes. Returns 0, or -1 on any failure.
int32_t bloodgauge_fs_usage(const uint8_t *path, size_t path_len, uint64_t *out, size_t out_len) {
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
