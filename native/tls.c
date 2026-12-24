// OpenSSL 3's public ABI. No dependency on its headers or libraries at build time.
#include <stdint.h>
#include <dlfcn.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <termios.h>
#include <unistd.h>
#include <arpa/inet.h>
#include <sys/socket.h>
#include <netinet/tcp.h>

typedef struct ssl_st SSL;
typedef struct ssl_ctx_st SSL_CTX;
typedef struct ssl_method_st SSL_METHOD;
typedef struct evp_pkey_st EVP_PKEY;
typedef int password_cb(char *, int, int, void *);
#define API(X) \
 X(const SSL_METHOD *, TLS_server_method, (void)) \
 X(SSL_CTX *, SSL_CTX_new, (const SSL_METHOD *)) \
 X(void, SSL_CTX_free, (SSL_CTX *)) \
 X(long, SSL_CTX_ctrl, (SSL_CTX *, int, long, void *)) \
 X(uint64_t, SSL_CTX_set_options, (SSL_CTX *, uint64_t)) \
 X(int, SSL_CTX_set_num_tickets, (SSL_CTX *, size_t)) \
 X(int, SSL_CTX_use_certificate_chain_file, (SSL_CTX *, const char *)) \
 X(EVP_PKEY *, PEM_read_PrivateKey, (FILE *, EVP_PKEY **, password_cb *, void *)) \
 X(void, EVP_PKEY_free, (EVP_PKEY *)) \
 X(int, SSL_CTX_use_PrivateKey, (SSL_CTX *, EVP_PKEY *)) \
 X(int, SSL_CTX_check_private_key, (const SSL_CTX *)) \
 X(SSL *, SSL_new, (SSL_CTX *)) \
 X(int, SSL_set_fd, (SSL *, int)) \
 X(void, SSL_set_accept_state, (SSL *)) \
 X(int, SSL_read, (SSL *, void *, int)) \
 X(int, SSL_write, (SSL *, const void *, int)) \
 X(int, SSL_get_error, (const SSL *, int)) \
 X(int, SSL_shutdown, (SSL *)) \
 X(void, SSL_free, (SSL *)) \
 X(void, ERR_clear_error, (void))
#define DECLARE(ret, name, args) static ret (*name) args;
API(DECLARE)
static SSL_CTX *ctx;
static void *lib;
static void (*old_pipe)(int);

void hemovane_tls_stop(void) {
    if (ctx) { SSL_CTX_free(ctx); ctx = NULL; }
    if (lib) { dlclose(lib); lib = NULL; signal(SIGPIPE, old_pipe); }
}

static int no_password(char *buf, int size, int writing, void *arg) {
    (void)buf; (void)size; (void)writing; (void)arg;
    return -1;
}

int32_t hemovane_tls_start(const uint8_t *cert, size_t n, const uint8_t *key, size_t m) {
    char a[4096], b[4096];
    if (!n || !m || n >= sizeof a || m >= sizeof b || memchr(cert,0,n) || memchr(key,0,m)) return 2;
    memcpy(a,cert,n); a[n]=0; memcpy(b,key,m); b[m]=0;
#ifdef __APPLE__
    lib = dlopen("libssl.3.dylib", RTLD_NOW | RTLD_LOCAL);
#else
    lib = dlopen("libssl.so.3", RTLD_NOW | RTLD_LOCAL);
#endif
    if (!lib) return 1;
    old_pipe = signal(SIGPIPE, SIG_IGN);
#define LOAD(ret, name, args) if (!(name = (ret (*) args)dlsym(lib, #name))) return 1;
    API(LOAD)
    ctx = SSL_CTX_new(TLS_server_method());
    // Minimum TLS 1.2, no session cache, no tickets or renegotiation. Release idle buffers.
    if (!ctx || !SSL_CTX_ctrl(ctx, 123, 0x303, NULL) || !SSL_CTX_set_num_tickets(ctx, 0)) return 1;
    SSL_CTX_ctrl(ctx, 44, 0, NULL);
    SSL_CTX_ctrl(ctx, 33, 16 | 2, NULL);
    SSL_CTX_set_options(ctx, (1ULL << 14) | (1ULL << 30));
    if (!SSL_CTX_use_certificate_chain_file(ctx, a)) return 2;
    int fd = open(b, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (fd < 0) return 3;
    struct stat st;
    FILE *file;
    if (fstat(fd, &st) || !S_ISREG(st.st_mode) || (st.st_mode & 077) || st.st_size > 65536 || !(file=fdopen(fd,"r"))) {
        close(fd); return 3;
    }
    EVP_PKEY *pk = PEM_read_PrivateKey(file, NULL, no_password, NULL);
    fclose(file);
    if (!pk) return 4;
    int ok = SSL_CTX_use_PrivateKey(ctx, pk) && SSL_CTX_check_private_key(ctx);
    EVP_PKEY_free(pk);
    return ok ? 0 : 4;
}

uint64_t hemovane_tls_attach(int32_t fd) {
    // Let close_notify follow the answer without waiting for a delayed ACK.
    int one = 1;
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
    SSL *s = SSL_new(ctx);
    if (!s || !SSL_set_fd(s, fd)) { SSL_free(s); return 0; }
    SSL_set_accept_state(s);
    return (uintptr_t)s;
}

// Positive count, -1 for read interest, -2 for write interest, zero to close.
static int result(SSL *s, int n) {
    if (n > 0) return n;
    int error = SSL_get_error(s, n);
    return error == 2 ? -1 : error == 3 ? -2 : 0;
}
int32_t hemovane_tls_read(uint64_t id, uint8_t *data, size_t n) {
    SSL *s = (SSL *)(uintptr_t)id;
    ERR_clear_error();
    return result(s, SSL_read(s, data, (int)n));
}
int32_t hemovane_tls_write(uint64_t id, const uint8_t *data, size_t n) {
    SSL *s = (SSL *)(uintptr_t)id;
    ERR_clear_error();
    return result(s, SSL_write(s, data, n > 16384 ? 16384 : (int)n));
}
int32_t hemovane_tls_finish(uint64_t id) {
    SSL *s = (SSL *)(uintptr_t)id;
    ERR_clear_error();
    int n = SSL_shutdown(s);
    return n < 0 ? result(s,n) : 0; // close_notify sent; no need to wait for a reply
}
void hemovane_tls_release(uint64_t id) { if (id) SSL_free((SSL *)(uintptr_t)id); }

uint64_t hemovane_address(int32_t fd, uint8_t *out, size_t cap) {
    struct sockaddr_storage addr;
    socklen_t n = sizeof addr;
    if (getpeername(fd,(struct sockaddr *)&addr,&n)) return 0;
    const void *p = addr.ss_family == AF_INET ? (void *)&((struct sockaddr_in *)&addr)->sin_addr :
                                              (void *)&((struct sockaddr_in6 *)&addr)->sin6_addr;
    return inet_ntop(addr.ss_family,p,(char *)out,cap) ? strlen((char *)out) : 0;
}

int32_t hemovane_macos(void) {
#ifdef __APPLE__
    return 1;
#else
    return 0;
#endif
}

// Read the terminal, never stdin: stdout can safely be redirected to a private file.
uint64_t hemovane_prompt(const uint8_t *label, size_t len, uint8_t *data, size_t n) {
    int fd = open("/dev/tty",O_RDWR | O_CLOEXEC);
    if (fd < 0) return 0;
    struct termios prev, hidden;
    sigset_t all, saved;
    sigfillset(&all);
    sigprocmask(SIG_BLOCK,&all,&saved);
    ssize_t got = 0;
    if (!tcgetattr(fd,&prev)) {
        hidden = prev;
        hidden.c_lflag &= ~(ECHO | ISIG);
        hidden.c_cc[VEOL] = 3; // Ctrl-C ends the read without a newline: cancel and restore.
        if (!tcsetattr(fd,TCSAFLUSH,&hidden)) {
            if (write(fd,label,len) == (ssize_t)len) {
                ssize_t k = read(fd,data,n);
                if (write(fd,"\n",1) == 1 && k >= 2 && data[k-1] == '\n') got = k-1;
            }
            tcsetattr(fd,TCSAFLUSH,&prev);
        }
    }
    close(fd);
    sigprocmask(SIG_SETMASK,&saved,NULL);
    return got;
}
