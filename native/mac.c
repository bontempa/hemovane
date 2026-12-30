// Darwin supplies most counters directly. No helper commands, SMC or private frameworks.
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/ps/IOPowerSources.h>
#include <IOKit/ps/IOPSKeys.h>
#include <objc/message.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <libproc.h>
#include <limits.h>
#include <sys/sysctl.h>
#include <sys/mount.h>
#include <sys/resource.h>
#include <sys/proc.h>
#include <sys/socket.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <net/if_var.h>
#include <net/if_mib.h>
#include <sys/attr.h>
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

// Commit whole tab-separated records only, and never let a name inject a field.
typedef struct { char *s; size_t cap, used; } Rows;
static void row(Rows *r, const char *format, ...) __attribute__((format(printf,2,3)));
static void row(Rows *r, const char *format, ...) {
    va_list ap;
    va_start(ap, format);
    int n = vsnprintf(r->s + r->used, r->cap - r->used, format, ap);
    va_end(ap);
    if (n > 0 && (size_t)n < r->cap - r->used) r->used += n;
}
static char *clean(char *s) {
    for (char *p = s; *p; p++) if ((unsigned char)*p < 32) *p = ' ';
    return s;
}
static int sysval(const char *key, void *p, size_t n) {
    return sysctlbyname(key, p, &n, NULL, 0) == 0;
}
static void fact(Rows *r, const char *key, const char *name) {
    char value[256] = {0};
    if (sysval(key, value, sizeof(value)-1)) row(r, "%s\t%s\n", name, clean(value));
}
static void processors(Rows *r, int per_core) {
    mach_port_t host = mach_host_self();
    natural_t count;
    mach_msg_type_number_t n;
    processor_info_array_t raw;
    if (per_core && host_processor_info(host, PROCESSOR_CPU_LOAD_INFO, &count, &raw, &n) == KERN_SUCCESS) {
        processor_cpu_load_info_t cores = (processor_cpu_load_info_t)raw;
        for (natural_t i = 0; i < count; i++) {
            natural_t *t = cores[i].cpu_ticks;
            row(r,"core\t%u\t%u\t%u\t%u\n",t[CPU_STATE_USER],t[CPU_STATE_SYSTEM],t[CPU_STATE_NICE],t[CPU_STATE_IDLE]);
        }
        vm_deallocate(mach_task_self(), (vm_address_t)raw, n * sizeof(integer_t));
    } else {
        host_cpu_load_info_data_t all;
        n = HOST_CPU_LOAD_INFO_COUNT;
        if (host_statistics(host, HOST_CPU_LOAD_INFO, (host_info_t)&all, &n) == KERN_SUCCESS) {
            natural_t *t = all.cpu_ticks;
            row(r,"total\t%u\t%u\t%u\t%u\n",t[CPU_STATE_USER],t[CPU_STATE_SYSTEM],t[CPU_STATE_NICE],t[CPU_STATE_IDLE]);
        }
    }
    mach_port_deallocate(mach_task_self(), host);
}
static void memory(Rows *r, int ram, int swap) {
    vm_statistics64_data_t v = {0};
    mach_msg_type_number_t n = HOST_VM_INFO64_COUNT;
    mach_port_t host = mach_host_self();
    int ok = host_statistics64(host, HOST_VM_INFO64, (host_info64_t)&v, &n) == KERN_SUCCESS;
    mach_port_deallocate(mach_task_self(), host);
    uint64_t total, page = (uint64_t)getpagesize();
    if (ram && ok && sysval("hw.memsize", &total, sizeof total)) {
        row(r,"ram\t%llu\t%llu\t%u\t%u\t%u\t%u\t%u\t%u\t%u\t%u\n", total,page,
            v.internal_page_count,v.purgeable_count,v.wire_count,v.compressor_page_count,v.free_count,
            v.external_page_count,v.active_count,v.inactive_count);
        int level;
        if (sysval("kern.memorystatus_vm_pressure_level", &level, sizeof level)) row(r,"pressure\t%d\n",level);
    }
    if (swap) {
        struct xsw_usage x;
        if (sysval("vm.swapusage", &x, sizeof x)) row(r,"swap\t%llu\t%llu\n",x.xsu_total,x.xsu_avail);
        if (ok) row(r,"paging\t%llu\t%llu\t%llu\n",page,v.swapins,v.swapouts);
    }
}
static void addresses(Rows *r) {
    struct ifaddrs *head;
    if (getifaddrs(&head)) return;
    for (struct ifaddrs *p=head; p; p=p->ifa_next) {
        if (!p->ifa_addr) continue;
        int af=p->ifa_addr->sa_family;
        if (af != AF_INET && af != AF_INET6) continue;
        void *a = af == AF_INET ? (void *)&((struct sockaddr_in *)p->ifa_addr)->sin_addr :
                                 (void *)&((struct sockaddr_in6 *)p->ifa_addr)->sin6_addr;
        char text[INET6_ADDRSTRLEN];
        if (inet_ntop(af,a,text,sizeof text)) row(r,"ip\t%s\t%d\t%d\n",text,!!(p->ifa_flags&IFF_UP),!!(p->ifa_flags&IFF_LOOPBACK));
    }
    freeifaddrs(head);
}
static void network(Rows *r) {
    // NET_RT_IFLIST2 rounds and truncates totals to 32 bits for ordinary apps.
    // The interface MIB reports the full counters for all links in one request.
    int mib[] = {CTL_NET, PF_LINK, NETLINK_GENERIC, IFMIB_IFALLDATA, 0, IFDATA_GENERAL};
    size_t n = 0;
    if (sysctl(mib,6,NULL,&n,NULL,0) || !n || n > 1024*1024) return;
    struct ifmibdata *links = malloc(n);
    if (!links) return;
    if (!sysctl(mib,6,links,&n,NULL,0)) {
        for (size_t i=0; i<n/sizeof(*links); i++) {
            unsigned flags=links[i].ifmd_flags;
            char *name=links[i].ifmd_name;
            struct if_data64 d=links[i].ifmd_data;
            unsigned index=*name ? if_nametoindex(name) : 0;
            row(r,"net\t%s\t%llu\t%llu\t%d\t%llu\t%llu\t%llu\t%u\t%d\t%d\n",clean(name),d.ifi_ibytes,d.ifi_obytes,
                !!(flags & IFF_UP),d.ifi_baudrate,d.ifi_ierrors,d.ifi_oerrors,index,!!(flags & IFF_RUNNING),!!(flags & IFF_LOOPBACK));
        }
    }
    free(links);
}
static void mounts(Rows *r) {
    // MNT_NOWAIT uses cached numbers even for a disconnected network share.
    struct statfs *list;
    int count=getmntinfo(&list,MNT_NOWAIT);
    for (int i=0; i<count; i++) {
        struct statfs *m=&list[i];
        char *path=m->f_mntonname;
        uint64_t used=0;
        int volume=0;
        // APFS siblings share free space. Subtracting it charges every volume
        // for the whole container. Ask only local filesystems for volume usage.
#ifdef ATTR_VOL_SPACEUSED
        if ((m->f_flags & MNT_LOCAL) && !strcmp(m->f_fstypename,"apfs")) {
            struct attrlist attrs={.bitmapcount=ATTR_BIT_MAP_COUNT,.volattr=ATTR_VOL_INFO|ATTR_VOL_SPACEUSED};
            struct __attribute__((packed, aligned(4))) { uint32_t size; uint64_t bytes; } a={0};
            volume=-1;
            if (!getattrlist(path,&attrs,&a,sizeof a,0) && a.size==sizeof a) { used=a.bytes; volume=1; }
        }
#endif
        row(r,"fs\t%s\t%s\t%llu\t%llu\t%llu\t%d\t%s\t%u\t%d\t%d\t%llu\n",clean(path),clean(m->f_fstypename),
            m->f_blocks,m->f_bfree,m->f_bavail,!!(m->f_flags&MNT_RDONLY),clean(m->f_mntfromname),
            m->f_bsize,!!(m->f_flags&MNT_DONTBROWSE),volume,used);
    }
}
static int64_t number(CFDictionaryRef d, CFStringRef key) {
    CFTypeRef x = CFDictionaryGetValue(d,key);
    int64_t n;
    if (x && CFGetTypeID(x)==CFNumberGetTypeID() && CFNumberGetValue(x,kCFNumberSInt64Type,&n) && n>=0) return n;
    return -1;
}
static void devices(Rows *r, int gpu) {
    io_iterator_t it;
    CFMutableDictionaryRef match=IOServiceMatching(gpu ? "IOAccelerator" : "IOBlockStorageDriver");
    if (!match || IOServiceGetMatchingServices(MACH_PORT_NULL,match,&it)!=KERN_SUCCESS) return;
    io_object_t obj;
    while ((obj=IOIteratorNext(it))) {
        CFTypeRef d=IORegistryEntryCreateCFProperty(obj,gpu ? CFSTR("PerformanceStatistics") : CFSTR("Statistics"),NULL,0);
        io_name_t name;
        if (d && CFGetTypeID(d)==CFDictionaryGetTypeID() && IORegistryEntryGetName(obj,name)==KERN_SUCCESS) {
            if (gpu) {
                int64_t busy=number(d,CFSTR("Device Utilization %"));
                int64_t used=number(d,CFSTR("In use system memory"));
                row(r,"gpu\t%s\t%lld\t%lld\n",clean(name),busy,used);
            } else {
                int64_t in=number(d,CFSTR("Bytes (Read)")),out=number(d,CFSTR("Bytes (Write)"));
                int64_t reads=number(d,CFSTR("Operations (Read)")),writes=number(d,CFSTR("Operations (Write)"));
                int64_t rt=number(d,CFSTR("Total Time (Read)")),wt=number(d,CFSTR("Total Time (Write)"));
                uint64_t id;
                if (IORegistryEntryGetRegistryEntryID(obj,&id)==KERN_SUCCESS) {
                    CFTypeRef bsd=IORegistryEntrySearchCFProperty(obj,kIOServicePlane,CFSTR("BSD Name"),NULL,kIORegistryIterateRecursively);
                    char disk[128]="";
                    if (!bsd || CFGetTypeID(bsd)!=CFStringGetTypeID() || !CFStringGetCString(bsd,disk,sizeof disk,kCFStringEncodingUTF8))
                        disk[0]='\0';
                    if (bsd) CFRelease(bsd);
                    row(r,"disk\t%s\t%lld\t%lld\t%lld\t%lld\t%lld\t%lld\t%llu\t%.90s\n",clean(disk),in,out,reads,writes,rt,wt,id,clean(name));
                }
            }
        }
        if (d) CFRelease(d);
        IOObjectRelease(obj);
    }
    IOObjectRelease(it);
}
static void battery(Rows *r) {
    CFTypeRef info=IOPSCopyPowerSourcesInfo();
    if (!info) return;
    CFArrayRef list=IOPSCopyPowerSourcesList(info);
    if (list) {
        for (CFIndex i=0; i<CFArrayGetCount(list); i++) {
            CFDictionaryRef d=IOPSGetPowerSourceDescription(info,CFArrayGetValueAtIndex(list,i));
            if (!d) continue;
            int64_t now=number(d,CFSTR(kIOPSCurrentCapacityKey)),max=number(d,CFSTR(kIOPSMaxCapacityKey));
            CFTypeRef charging=CFDictionaryGetValue(d,CFSTR(kIOPSIsChargingKey));
            int state = charging && CFGetTypeID(charging)==CFBooleanGetTypeID() ? CFBooleanGetValue(charging) : -1;
            char name[256]="";
            CFTypeRef label=CFDictionaryGetValue(d,CFSTR(kIOPSNameKey));
            if (label && CFGetTypeID(label)==CFStringGetTypeID() && !CFStringGetCString(label,name,sizeof name,kCFStringEncodingUTF8)) name[0]='\0';
            row(r,"battery\t%s\t%lld\t%lld\t%d\n",clean(name),now,max,state);
        }
        CFRelease(list);
    }
    CFRelease(info);
}
// NSProcessInfo.thermalState is a category, never a temperature in degrees.
static void thermal(Rows *r) {
    id (*send)(id,SEL)=(id (*)(id,SEL))objc_msgSend;
    id pool=send((id)objc_getClass("NSAutoreleasePool"),sel_registerName("new"));
    id info=send((id)objc_getClass("NSProcessInfo"),sel_registerName("processInfo"));
    if (info) {
        long level=((long (*)(id,SEL))objc_msgSend)(info,sel_registerName("thermalState"));
        row(r,"thermal\t%ld\n",level);
    }
    ((void (*)(id,SEL))objc_msgSend)(pool,sel_registerName("drain"));
}

// Mask shared with mac.blood. A request for pids returns packed 32-bit values.
uint64_t hemovane_platform_read(uint64_t mask, uint8_t *buf, size_t cap) {
    if (!buf || !cap) return 0;
    if (mask == 4096) {
        if (cap > INT_MAX) return 0;
        int count=proc_listallpids(buf,(int)cap);
        return count > 0 && (size_t)count <= cap/sizeof(pid_t) ? count*sizeof(pid_t) : 0;
    }
    Rows r={(char *)buf,cap,0};
    if (mask & 1) processors(&r,mask & 2);
    if (mask & 12) memory(&r,mask & 4,mask & 8);
    if (mask & 16) {
        double load[3];
        uint64_t bits[3];
        if (getloadavg(load,3)==3) {
            memcpy(bits,load,sizeof bits);
            row(&r,"load\t%llu\t%llu\t%llu\n",bits[0],bits[1],bits[2]);
        }
    }
    if (mask & 32) row(&r,"uptime\t%llu\n",clock_gettime_nsec_np(CLOCK_MONOTONIC));
    if (mask & 64) {
        fact(&r,"kern.hostname","host"); fact(&r,"kern.osproductversion","os");
        fact(&r,"kern.osrelease","kernel"); fact(&r,"hw.machine","arch");
        fact(&r,"machdep.cpu.brand_string","name");
    }
    if (mask & 128) addresses(&r);
    if (mask & 256) network(&r);
    if (mask & 512) devices(&r,0);
    if (mask & 1024) mounts(&r);
    if (mask & 2048) { thermal(&r); battery(&r); }
    if (mask & 8192) devices(&r,1);
    return r.used;
}

static uint64_t start_time(const struct proc_bsdinfo *b) {
    return b->pbi_start_tvsec*1000000ULL+b->pbi_start_tvusec;
}
static int process_match(pid_t pid, uint64_t started, uint64_t uid) {
    struct proc_bsdinfo b;
    return proc_pidinfo(pid,PROC_PIDTBSDINFO,0,&b,sizeof b)==sizeof b && b.pbi_pid==(uint64_t)pid &&
        started && start_time(&b)==started && b.pbi_uid==uid && b.pbi_uid==geteuid();
}
uint64_t hemovane_mac_argv_v2(uint64_t pid, uint64_t started, uint64_t uid, uint8_t *bytes, size_t cap) {
    if (!pid || pid>INT_MAX || !process_match((pid_t)pid,started,uid)) return 0;
    int mib[]={CTL_KERN,KERN_PROCARGS2,(int)pid};
    size_t n=cap;
    if (sysctl(mib,3,bytes,&n,NULL,0) || n>cap) return 0;
    if (!process_match((pid_t)pid,started,uid)) return 0;
    return n;
}
uint64_t hemovane_mac_process_v2(uint64_t pid, uint64_t *o, size_t count, uint8_t *text, size_t cap) {
    if (!pid || pid>INT_MAX || count<13 || cap<64) return 0;
    struct proc_taskallinfo all;
    if (proc_pidinfo((pid_t)pid,PROC_PIDTASKALLINFO,0,&all,sizeof all)!=sizeof all) return 0;
    struct proc_bsdinfo *b=&all.pbsd;
    struct proc_taskinfo *t=&all.ptinfo;
    if (b->pbi_pid!=pid) return 0;
    size_t len=b->pbi_name[0] ? strnlen(b->pbi_name,sizeof b->pbi_name) : strnlen(b->pbi_comm,sizeof b->pbi_comm);
    memcpy(text,b->pbi_name[0] ? b->pbi_name : b->pbi_comm,len);
    static mach_timebase_info_data_t scale;
    if (!scale.denom && mach_timebase_info(&scale)!=KERN_SUCCESS) return 0;
    o[0]=len;
    o[1]=b->pbi_uid;
    o[2]=start_time(b);
    o[3]=(uint64_t)(((__uint128_t)t->pti_total_user+t->pti_total_system)*scale.numer/scale.denom/1000);
    o[4]=t->pti_threadnum;
    o[5]=t->pti_resident_size;
    o[6]=t->pti_virtual_size;
    o[7]=b->pbi_nice+20;
    o[8]=(b->pbi_status==SZOMB) | ((b->pbi_status==SSTOP)<<1);
    struct rusage_info_v2 usage;
    o[9]=proc_pid_rusage((pid_t)pid,RUSAGE_INFO_V2,(rusage_info_t *)&usage)==0;
    if (o[9]) { o[10]=usage.ri_diskio_bytesread; o[11]=usage.ri_diskio_byteswritten; }
    o[12]=t->pti_numrunning;
    return len;
}

// BSD identity/ownership snapshot. Blood decides whether an action is permitted.
int32_t hemovane_mac_target(uint64_t pid, uint64_t *facts, size_t count) {
    if (pid==0 || pid>INT_MAX || count!=7) return EINVAL;
    struct proc_bsdinfo b;
    if (proc_pidinfo((pid_t)pid,PROC_PIDTBSDINFO,0,&b,sizeof b)!=sizeof b || b.pbi_pid!=pid) return ESRCH;
    facts[0]=pid;
    facts[1]=start_time(&b);
    facts[2]=b.pbi_uid;
    facts[3]=b.pbi_ruid;
    facts[4]=!!(b.pbi_flags&PROC_FLAG_SYSTEM);
    facts[5]=b.pbi_status==SZOMB;
    facts[6]=b.pbi_nice+20;
    return 0;
}

// Darwin has no pidfd. Re-read at the syscall boundary; a PID can still
// recycle in the final window between this comparison and kill/setpriority.
int32_t hemovane_mac_effect_v2(uint64_t pid, const uint64_t *observed, size_t count, int32_t sig, int64_t nice) {
    uint64_t now[7];
    if (count!=7) return EINVAL;
    if (hemovane_mac_target(pid,now,7) || memcmp(now,observed,sizeof now)) return ESRCH;
    if (sig) return kill((pid_t)pid,sig) ? errno : 0;
    return setpriority(PRIO_PROCESS,(id_t)pid,(int)nice) ? errno : 0;
}

// The directory adapter opens/pins one component, and returns raw entry bytes.
int32_t hemovane_mac_dir_open(int32_t parent, const uint8_t *name, size_t len) {
    int flags=O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK;
    int fd;
    if (parent==-1 && !len) fd=open("/",flags);
    else {
        char part[NAME_MAX+1];
        if (parent<0 || !len || len>=sizeof part || memchr(name,0,len) || memchr(name,'/',len)) return -EINVAL;
        memcpy(part,name,len); part[len]=0;
        fd=openat(parent,part,flags);
    }
    return fd<0 ? -errno : fd;
}
void hemovane_mac_dir_close(int32_t fd) { close(fd); }
uint64_t hemovane_mac_dir_begin(int32_t fd) {
    int copy=fcntl(fd,F_DUPFD_CLOEXEC,0);
    if (copy<0) return 0;
    DIR *dir=fdopendir(copy);
    if (!dir) close(copy);
    return (uintptr_t)dir;
}
int64_t hemovane_mac_dir_next(uint64_t handle, uint8_t *name, size_t cap) {
    errno=0;
    struct dirent *entry=readdir((DIR *)(uintptr_t)handle);
    if (!entry) return errno ? -1 : 0;
    if (!entry->d_namlen || entry->d_namlen>cap) return -1;
    memcpy(name,entry->d_name,entry->d_namlen);
    return entry->d_namlen;
}
void hemovane_mac_dir_end(uint64_t handle) { closedir((DIR *)(uintptr_t)handle); }
