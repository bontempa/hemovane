// Darwin supplies most counters directly. No helper commands, SMC or private frameworks.
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/ps/IOPowerSources.h>
#include <IOKit/ps/IOPSKeys.h>
#include <objc/message.h>
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <libproc.h>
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
        // File-backed and purgeable pages are cache, not app memory. Count
        // physical compressor pages, not their uncompressed equivalent.
        uint64_t app = v.internal_page_count > v.purgeable_count ? v.internal_page_count - v.purgeable_count : 0;
        row(r,"ram\t%llu\t%llu\t%llu\t%llu\t%llu\t%llu\t%llu\t%llu\n", total,
            page * app, page * v.wire_count, page * v.compressor_page_count, page * v.free_count,
            page * ((uint64_t)v.external_page_count + v.purgeable_count), page * v.active_count, page * v.inactive_count);
        int level;
        if (sysval("kern.memorystatus_vm_pressure_level", &level, sizeof level)) {
            if (level == 1 || level == 2 || level == 4)
                row(r,"pressure\t%s\n", level == 1 ? "normal" : level == 2 ? "warning" : "critical");
        }
    }
    if (swap) {
        struct xsw_usage x;
        if (sysval("vm.swapusage", &x, sizeof x)) row(r,"swap\t%llu\t%llu\n",x.xsu_total,x.xsu_avail);
        if (ok) row(r,"paging\t%llu\t%llu\n",page*v.swapins,page*v.swapouts);
    }
}
static void addresses(Rows *r) {
    struct ifaddrs *head;
    if (getifaddrs(&head)) return;
    for (struct ifaddrs *p=head; p; p=p->ifa_next) {
        if (!p->ifa_addr || (p->ifa_flags & IFF_LOOPBACK) || !(p->ifa_flags & IFF_UP)) continue;
        int af=p->ifa_addr->sa_family;
        if (af != AF_INET && af != AF_INET6) continue;
        void *a = af == AF_INET ? (void *)&((struct sockaddr_in *)p->ifa_addr)->sin_addr :
                                 (void *)&((struct sockaddr_in6 *)p->ifa_addr)->sin6_addr;
        char text[INET6_ADDRSTRLEN];
        if (inet_ntop(af,a,text,sizeof text)) row(r,"ip\t%s\n",text);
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
            if (!*name || (flags & IFF_LOOPBACK)) continue;
            struct if_data64 d=links[i].ifmd_data;
            unsigned index=if_nametoindex(name);
            if (!index) continue;
            row(r,"net\t%s\t%llu\t%llu\t%d\t%llu\t%llu\t%llu\t%u\n",clean(name),d.ifi_ibytes,d.ifi_obytes,
                !!(flags & IFF_UP) && !!(flags & IFF_RUNNING),d.ifi_baudrate,d.ifi_ierrors,d.ifi_oerrors,index);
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
        if (!m->f_blocks || !m->f_bsize || m->f_bfree > m->f_blocks || !strcmp(m->f_fstypename,"devfs") ||
            !strcmp(m->f_fstypename,"autofs")) continue;
        int data = !strcmp(path,"/System/Volumes/Data");
        if (!data && ((m->f_flags & MNT_DONTBROWSE) || !strncmp(path,"/System/Volumes/",16) ||
                      !strncmp(path,"/private/var/folders/",21))) continue;
        uint64_t unit=m->f_bsize, used=(m->f_blocks-m->f_bfree)*unit;
        // APFS siblings share free space. Subtracting it charges every volume
        // for the whole container. Ask only local filesystems for volume usage.
#ifdef ATTR_VOL_SPACEUSED
        if ((m->f_flags & MNT_LOCAL) && !strcmp(m->f_fstypename,"apfs")) {
            struct attrlist attrs={.bitmapcount=ATTR_BIT_MAP_COUNT,.volattr=ATTR_VOL_INFO|ATTR_VOL_SPACEUSED};
            struct __attribute__((packed, aligned(4))) { uint32_t size; uint64_t bytes; } a={0};
            if (getattrlist(path,&attrs,&a,sizeof a,0) || a.size!=sizeof a) continue;
            used=a.bytes;
        }
#endif
        row(r,"fs\t%s\t%s\t%llu\t%llu\t%llu\t%d\t%s\n",clean(path),clean(m->f_fstypename),
            m->f_blocks*unit,used,m->f_bavail*unit,!!(m->f_flags&MNT_RDONLY),clean(m->f_mntfromname));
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
                if (busy>=0 || used>=0) row(r,"gpu\t%s\t%lld\t%lld\n",clean(name),busy,used);
            } else {
                int64_t in=number(d,CFSTR("Bytes (Read)")),out=number(d,CFSTR("Bytes (Write)"));
                int64_t reads=number(d,CFSTR("Operations (Read)")),writes=number(d,CFSTR("Operations (Write)"));
                int64_t rt=number(d,CFSTR("Total Time (Read)")),wt=number(d,CFSTR("Total Time (Write)"));
                uint64_t id;
                if (in>=0 && out>=0 && IORegistryEntryGetRegistryEntryID(obj,&id)==KERN_SUCCESS) {
                    CFTypeRef bsd=IORegistryEntrySearchCFProperty(obj,kIOServicePlane,CFSTR("BSD Name"),NULL,kIORegistryIterateRecursively);
                    char disk[128];
                    if (!bsd || CFGetTypeID(bsd)!=CFStringGetTypeID() || !CFStringGetCString(bsd,disk,sizeof disk,kCFStringEncodingUTF8))
                        snprintf(disk,sizeof disk,"%.90s-%llu",name,id);
                    if (bsd) CFRelease(bsd);
                    row(r,"disk\t%s\t%lld\t%lld\t%lld\t%lld\t%lld\t%lld\t%llu\n",clean(disk),in,out,reads,writes,rt,wt,id);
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
            if (now<0 || max<=0 || !charging || CFGetTypeID(charging)!=CFBooleanGetTypeID()) continue;
            char name[256]="Battery";
            CFTypeRef label=CFDictionaryGetValue(d,CFSTR(kIOPSNameKey));
            if (label && CFGetTypeID(label)==CFStringGetTypeID() && !CFStringGetCString(label,name,sizeof name,kCFStringEncodingUTF8)) strcpy(name,"Battery");
            row(r,"battery\t%s\t%lld\t%lld\t%d\n",clean(name),now,max,CFBooleanGetValue(charging));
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
        const char *states[]={"nominal","fair","serious","critical"};
        if (level>=0 && level<4) row(r,"thermal\t%s\n",states[level]);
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
        if (getloadavg(load,3)==3) row(&r,"load\t%.2f %.2f %.2f\n",load[0],load[1],load[2]);
    }
    if (mask & 32) row(&r,"uptime\t%llu\n",clock_gettime_nsec_np(CLOCK_MONOTONIC)/1000000000ULL);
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

// argv follows the executable and padding. Never copy the environment after argc.
static size_t command(pid_t pid, uint8_t *out, size_t capacity) {
    int mib[]={CTL_KERN,KERN_PROCARGS2,pid}, argc;
    static char args[262144];
    size_t n=sizeof args;
    if (sysctl(mib,3,args,&n,NULL,0) || n<=sizeof argc) return 0;
    memcpy(&argc,args,sizeof argc);
    if (argc<=0) return 0;
    char *p=args+sizeof argc, *end=args+n;
    while (p<end && *p) p++;
    while (p<end && !*p) p++;
    char *start=p;
    while (p<end && argc>0 && (size_t)(p-start)<capacity) if (!*p++) argc--;
    size_t length=(size_t)(p-start);
    memcpy(out,start,length);
    return length;
}
static uint64_t start_time(const struct proc_bsdinfo *b) {
    return b->pbi_start_tvsec*1000000ULL+b->pbi_start_tvusec;
}
uint64_t hemovane_mac_process(uint64_t pid, uint64_t *o, size_t count, uint8_t *text, size_t cap) {
    if (!pid || pid>INT_MAX || count<12 || cap<64) return 0;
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
    o[8]=b->pbi_status==SZOMB ? 'Z' : b->pbi_status==SSTOP ? 'T' : t->pti_numrunning>0 ? 'R' : 'S';
    struct rusage_info_v2 usage;
    o[9]=proc_pid_rusage((pid_t)pid,RUSAGE_INFO_V2,(rusage_info_t *)&usage)==0;
    if (o[9]) { o[10]=usage.ri_diskio_bytesread; o[11]=usage.ri_diskio_byteswritten; }
    if (b->pbi_uid==geteuid()) len+=command((pid_t)pid,text+len,cap-len);
    return len;
}

// Darwin has no pidfd. Do not authorize an action using a cached identity.
int32_t hemovane_mac_action(uint64_t pid, uint64_t started, int32_t op, int64_t *result, size_t count) {
    if (pid<=1 || pid>INT_MAX || pid==(uint64_t)getpid() || !started || !count) return EPERM;
    uid_t uid=geteuid();
    struct proc_bsdinfo b;
    if (proc_pidinfo((pid_t)pid,PROC_PIDTBSDINFO,0,&b,sizeof b)!=sizeof b || b.pbi_pid!=pid ||
        start_time(&b)!=started || b.pbi_status==SZOMB) return ESRCH;
    if (uid<501 || b.pbi_uid!=uid || b.pbi_ruid!=uid || (b.pbi_flags & PROC_FLAG_SYSTEM)) return EPERM;
    if (!op) return 0;
    if (op==SIGTERM || op==SIGKILL) return kill((pid_t)pid,op) ? errno : 0;
    if (op!=1 && op!=-1) return EINVAL;
    *result=b.pbi_nice+op;
    if (*result < -20 || *result > 19) return ERANGE;
    return setpriority(PRIO_PROCESS,(id_t)pid,(int)*result) ? errno : 0;
}

// Helper only. openat pins each ancestor; do not follow links or cross mounts.
typedef struct { dev_t dev; int remaining; int64_t blocks; ino_t links[32768]; int used; } Walk;
static int walk_dir(Walk *w, int fd, int depth) {
    struct stat st;
    if (depth>256 || fstat(fd,&st) || st.st_dev!=w->dev || st.st_blocks<0 ||
        st.st_blocks>INT64_MAX/512-w->blocks) { close(fd); return -1; }
    w->blocks+=st.st_blocks;
    DIR *dir=fdopendir(fd);
    if (!dir) { close(fd); return -1; }
    int rc=-1;
    for (;;) {
        errno=0;
        struct dirent *e=readdir(dir);
        if (!e) { if (!errno) rc=0; break; }
        const char *name=e->d_name;
        if (!strcmp(name,".") || !strcmp(name,"..")) continue;
        if (--w->remaining<0) break;
        if (fstatat(fd,name,&st,AT_SYMLINK_NOFOLLOW)) { if (errno==ENOENT) continue; break; }
        if (st.st_dev!=w->dev) continue;
        if (S_ISDIR(st.st_mode)) {
            int next=openat(fd,name,O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK);
            if (next<0) { if (errno==ENOENT) continue; break; }
            if (walk_dir(w,next,depth+1)) break;
        } else {
            if (st.st_nlink>1) {
                if (!st.st_ino) break;
                unsigned i=st.st_ino%32768;
                while (w->links[i] && w->links[i]!=st.st_ino) i=(i+1)%32768;
                if (w->links[i]) continue;
                if (++w->used>20000) break;
                w->links[i]=st.st_ino;
            }
            if (st.st_blocks<0 || st.st_blocks>INT64_MAX/512-w->blocks) break;
            w->blocks+=st.st_blocks;
        }
    }
    closedir(dir);
    return rc;
}
int64_t hemovane_mac_folder(const uint8_t *path, size_t len) {
    char buf[PATH_MAX];
    if (!len || len>=sizeof buf || path[0]!='/' || memchr(path,0,len)) return -1;
    memcpy(buf,path,len); buf[len]=0;
    int flags=O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK;
    int fd=open("/",flags);
    char *p=buf,*name;
    while (fd>=0 && (name=strsep(&p,"/"))) {
        if (!*name) continue;
        int next=openat(fd,name,flags);
        close(fd); fd=next;
    }
    if (fd<0) return -1;
    struct stat st;
    if (fstat(fd,&st)) { close(fd); return -1; }
    Walk w={.dev=st.st_dev,.remaining=200000};
    return walk_dir(&w,fd,0) ? -1 : 512*w.blocks;
}
