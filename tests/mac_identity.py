"""Exercise the shipped Darwin syscall boundary against a fake process table."""
import os
import pathlib
import subprocess
import tempfile


source = (pathlib.Path(__file__).resolve().parents[1] / "native/mac.c").read_text()
# Compile the actual process adapter definitions, substituting the kernel ABI.
start = source.index("static uint64_t start_time(")
end = source.index("// The directory adapter", start)
abi = r'''
#include <assert.h>
#include <errno.h>
#include <stdint.h>
#include <limits.h>
#include <string.h>
#include <sys/types.h>
#define PROC_PIDTBSDINFO 1
#define PROC_PIDTASKALLINFO 2
#define PROC_FLAG_SYSTEM 1
#define RUSAGE_INFO_V2 1
#define CTL_KERN 1
#define KERN_PROCARGS2 2
#define KERN_SUCCESS 0
#define SZOMB 4
#define SSTOP 5
#define PRIO_PROCESS 1
struct proc_bsdinfo {
    uint64_t pbi_start_tvsec, pbi_start_tvusec;
    uint32_t pbi_pid, pbi_uid, pbi_ruid, pbi_flags, pbi_status;
    int pbi_nice;
    char pbi_name[32], pbi_comm[32];
};
struct proc_taskinfo {
    uint64_t pti_total_user, pti_total_system, pti_threadnum, pti_resident_size, pti_virtual_size, pti_numrunning;
};
struct proc_taskallinfo { struct proc_bsdinfo pbsd; struct proc_taskinfo ptinfo; };
struct rusage_info_v2 { uint64_t ri_diskio_bytesread, ri_diskio_byteswritten; };
typedef void *rusage_info_t;
typedef struct { uint32_t numer, denom; } mach_timebase_info_data_t;
static struct proc_bsdinfo current = { .pbi_pid=42, .pbi_start_tvsec=9, .pbi_start_tvusec=10, .pbi_uid=501, .pbi_ruid=501 };
static int signals, renices, queried, replaced_during_argv;
static int proc_pidinfo(pid_t pid, int mode, int arg, void *bytes, size_t cap) {
    (void)arg;
    if (mode!=PROC_PIDTBSDINFO || pid!=42 || cap!=sizeof current) return 0;
    memcpy(bytes,&current,cap);
    return (int)cap;
}
static uid_t geteuid(void) { return 501; }
static int kill(pid_t pid, int sig) { assert(pid==42 && sig==15); ++signals; return 0; }
static int setpriority(int mode, id_t pid, int nice) { assert(mode==PRIO_PROCESS && pid==42 && nice==-3); ++renices; return 0; }
static int sysctl(int *mib, unsigned count, void *out, size_t *len, void *newp, size_t newlen) {
    (void)newp; (void)newlen;
    assert(count==3 && mib[2]==42 && *len>=4);
    ++queried;
    if (replaced_during_argv) ++current.pbi_start_tvusec;
    memset(out,1,4);
    *len=4;
    return 0;
}
static int mach_timebase_info(mach_timebase_info_data_t *scale) { scale->numer=1; scale->denom=1; return 0; }
static int proc_pid_rusage(pid_t pid, int version, rusage_info_t *usage) { (void)pid; (void)version; (void)usage; return -1; }
'''
checks = r'''
int main(void) {
    uint64_t facts[7];
    assert(!hemovane_mac_target(42,facts,7));
    assert(facts[0]==42 && facts[1]==9000010 && facts[2]==501 && facts[3]==501);
    assert(!hemovane_mac_effect_v2(42,facts,7,15,0));
    assert(!hemovane_mac_effect_v2(42,facts,7,0,-3));
    current.pbi_start_tvusec++;
    assert(hemovane_mac_effect_v2(42,facts,7,15,0)==ESRCH);
    assert(hemovane_mac_effect_v2(42,facts,7,0,-3)==ESRCH);
    uint8_t bytes[8];
    assert(!hemovane_mac_argv_v2(42,facts[1],501,bytes,sizeof bytes));
    assert(queried==0);
    current.pbi_start_tvusec--;
    current.pbi_ruid=502;
    assert(hemovane_mac_effect_v2(42,facts,7,15,0)==ESRCH);
    current.pbi_ruid=501;
    current.pbi_status=SZOMB;
    assert(hemovane_mac_effect_v2(42,facts,7,15,0)==ESRCH);
    current.pbi_status=0;
    current.pbi_flags=PROC_FLAG_SYSTEM;
    assert(hemovane_mac_effect_v2(42,facts,7,15,0)==ESRCH);
    current.pbi_flags=0;
    assert(hemovane_mac_argv_v2(42,facts[1],501,bytes,sizeof bytes)==4);
    replaced_during_argv=1;
    assert(!hemovane_mac_argv_v2(42,facts[1],501,bytes,sizeof bytes));
    assert(queried==2 && signals==1 && renices==1);
}
'''
with tempfile.TemporaryDirectory(prefix="mac-identity-") as td:
    path = pathlib.Path(td)
    c = path / "fixture.c"
    c.write_text(abi + source[start:end] + checks)
    exe = path / "fixture"
    subprocess.run([os.environ.get("CC", "cc"), "-std=gnu11", "-Wall", "-Wextra", "-Werror", str(c), "-o", str(exe)], check=True)
    subprocess.run([str(exe)], check=True)
print("Darwin syscall fixture passed (only unchanged process witnesses reached signal/priority; replaced argv discarded)")
