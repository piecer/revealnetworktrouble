#define _POSIX_C_SOURCE 200809L
#include "trace_core.h"
#include <jni.h>
#include <errno.h>
#include <netinet/in.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* Host-test only: link unchanged trace_core.c and trace_jni.c with this file,
 * --wrap=trace_probe, --wrap=setsockopt, --wrap=send, --wrap=socket, --wrap=close.
 * Do not link trace_presend_jni_delay.c. NativeTraceProbe's JNI binding stays
 * production-owned. This is synthetic setup delay, but real core/JNI/send;
 * it is a new controlled reproduction, not attribution of a historical failure.
 * Only one synchronous test owner is supported; overlapping entries abort.
 * Non-40ms calls pass through without delay or accounting. Before reset, the
 * first 40ms call per family is selected; reset(0..3) selects the next N calls.
 * Counters: calls40, completed forcedDelays, NOT_SENTs, send calls, successful
 * sockets, single close calls. Never reacquire an fd or retry Linux close.
 */
trace_observation __real_trace_probe(const uint8_t *,size_t,int,int,int,trace_cancel_fn,void *);
int __real_socket(int,int,int);
int __real_setsockopt(int,int,int,const void *,socklen_t);
ssize_t __real_send(int,const void *,size_t,int);
int __real_close(int);

#define CHECK(c) do { if (!(c)) { \
    fprintf(stderr,"FAIL: trace successor control: %s\n",#c); abort(); \
} } while (0)
enum { CALLS, DELAYS, NOT_SENTS, SENDS, SOCKETS, CLOSES, COUNT };
enum { IDLE, PASSTHROUGH, CONTROLLED };
static atomic_bool busy=ATOMIC_VAR_INIT(false);
static jint counters[COUNT]; /* Accessed only while the owner holds busy. */
static int remaining=-1;
static unsigned default_families;
static _Thread_local int active, current_timeout, family, owned_fd=-1;
static _Thread_local bool force_delay, pause_done, socket_called, sent_ok;
static _Thread_local unsigned acquired, retired, sent;

static void bump(int index) {
    CHECK(counters[index]>=0 && counters[index]<INT32_MAX);
    ++counters[index];
}
static void clean(void) {
    CHECK(active==IDLE && current_timeout==0 && family==0 && owned_fd==-1);
    CHECK(!force_delay && !pause_done && !socket_called && !sent_ok);
    CHECK(acquired==0 && retired==0 && sent==0);
    CHECK(counters[SOCKETS]==counters[CLOSES]);
    CHECK(remaining>=-1 && remaining<=3 && default_families<=3);
}
static void enter(void) {
    CHECK(!atomic_exchange_explicit(&busy,true,memory_order_acquire));
    clean();
}
static void leave(void) {
    clean();
    atomic_store_explicit(&busy,false,memory_order_release);
}
static bool controlled(void) {
    CHECK(atomic_load_explicit(&busy,memory_order_relaxed));
    CHECK(active==PASSTHROUGH || active==CONTROLLED);
    if (active==PASSTHROUGH) {
        CHECK(current_timeout!=40 && family==0 && owned_fd==-1);
        CHECK(!force_delay && !pause_done && !socket_called && !sent_ok);
        CHECK(acquired==0 && retired==0 && sent==0);
        return false;
    }
    CHECK(current_timeout==40 && acquired<=1 && retired<=acquired && sent<=acquired);
    CHECK((owned_fd>=0)==(acquired>retired));
    CHECK(!pause_done || force_delay);
    CHECK(!sent_ok || sent==1);
    return true;
}

int __wrap_socket(int domain,int type,int protocol) {
    if (!controlled()) return __real_socket(domain,type,protocol);
    CHECK(!socket_called && acquired==0 && owned_fd==-1);
    CHECK((family==AF_INET || family==AF_INET6) && domain==family);
    CHECK(type==(SOCK_DGRAM|SOCK_NONBLOCK|SOCK_CLOEXEC) && protocol==IPPROTO_UDP);
    socket_called=true;
    int fd=__real_socket(domain,type,protocol), saved=errno;
    if (fd>=0) { owned_fd=fd; acquired=1; bump(SOCKETS); }
    errno=saved;
    return fd;
}
int __wrap_setsockopt(int fd,int level,int option,const void *value,socklen_t size) {
    if (!controlled()) return __real_setsockopt(fd,level,option,value,size);
    CHECK(owned_fd>=0 && fd==owned_fd && acquired==1 && retired==0 && sent==0);
    if (force_delay && !pause_done) {
        int saved=errno;
        struct timespec pause={.tv_sec=0,.tv_nsec=60000000};
        while (nanosleep(&pause,&pause)!=0) CHECK(errno==EINTR);
        pause_done=true;
        bump(DELAYS);
        errno=saved;
    }
    return __real_setsockopt(fd,level,option,value,size);
}
ssize_t __wrap_send(int fd,const void *data,size_t size,int flags) {
    if (!controlled()) return __real_send(fd,data,size,flags);
    CHECK(!force_delay && !pause_done); /* A delayed call must never send. */
    CHECK(owned_fd>=0 && fd==owned_fd && acquired==1 && retired==0 && sent==0);
    CHECK(data && size==TRACE_NONCE_BYTES && flags==MSG_DONTWAIT);
    sent=1;
    bump(SENDS);
    ssize_t result=__real_send(fd,data,size,flags);
    int saved=errno;
    sent_ok=result==(ssize_t)size;
    errno=saved;
    return result;
}
int __wrap_close(int fd) {
    if (!controlled()) return __real_close(fd);
    CHECK(owned_fd>=0 && fd==owned_fd && acquired==1 && retired==0);
    int result=__real_close(fd), saved=errno;
    /* Linux releases the descriptor even on EINTR: never retry or probe it. */
    CHECK(result==0 || (result==-1 && saved==EINTR));
    owned_fd=-1;
    retired=1;
    bump(CLOSES);
    errno=saved;
    return result;
}

trace_observation __wrap_trace_probe(const uint8_t *address,size_t length,
        int port,int ttl,int timeout_ms,trace_cancel_fn cancelled,void *context) {
    int saved=errno;
    enter();
    current_timeout=timeout_ms;
    active=timeout_ms==40 ? CONTROLLED : PASSTHROUGH;
    if (active==CONTROLLED) {
        bump(CALLS);
        family=length==4 ? AF_INET : length==16 ? AF_INET6 : AF_UNSPEC;
        unsigned bit=family==AF_INET ? 1u : family==AF_INET6 ? 2u : 0u;
        if (remaining<0) {
            force_delay=bit && !(default_families&bit);
            default_families|=bit;
        } else if (remaining>0) {
            force_delay=true;
            --remaining;
        }
    }
    errno=saved;
    trace_observation result=__real_trace_probe(address,length,port,ttl,timeout_ms,cancelled,context);
    saved=errno;
    if (controlled()) {
        CHECK(owned_fd==-1 && acquired==retired && counters[SOCKETS]==counters[CLOSES]);
        CHECK(!force_delay || sent==0);
        if (result.status==TRACE_NOT_SENT) {
            static const char empty_address[sizeof(result.address)]={0};
            CHECK(sent==0 && (!force_delay || pause_done));
            CHECK(!memcmp(result.address,empty_address,sizeof(result.address)));
            CHECK(result.scope_id==0 && result.rtt_nanos==-1 && result.error_number==0);
            CHECK(result.origin==0 && result.type==0 && result.code==0);
            CHECK(result.correlation==TRACE_NONE && result.quoted_bytes==0);
            bump(NOT_SENTS);
        }
        if (result.status==TRACE_TIMEOUT) CHECK(sent==1 && sent_ok);
        fprintf(stderr,"JNI_CONTROL timeout_ms=40 status=%d delayed=%d sends=%u sockets=%u closes=%u\n",
            result.status,pause_done,sent,acquired,retired);
        /* Actual early cancellation/setup errors and other unexpected statuses
         * propagate for Java rejection; never manufacture NOT_SENT or TIMEOUT. */
    }
    active=IDLE; current_timeout=0; family=0;
    force_delay=false; pause_done=false; socket_called=false; sent_ok=false;
    acquired=0; retired=0; sent=0;
    leave();
    errno=saved;
    return result;
}

JNIEXPORT void JNICALL
Java_TraceSuccessorControl_reset(JNIEnv *env,jclass owner,jint delayCalls) {
    int saved=errno;
    enter();
    CHECK(env && owner && delayCalls>=0 && delayCalls<=3);
    CHECK(!(*env)->ExceptionCheck(env));
    remaining=delayCalls;
    default_families=0;
    memset(counters,0,sizeof(counters));
    leave();
    errno=saved;
}
JNIEXPORT jintArray JNICALL
Java_TraceSuccessorControl_counts(JNIEnv *env,jclass owner) {
    int saved=errno;
    enter();
    CHECK(env && owner && !(*env)->ExceptionCheck(env));
    jintArray result=(*env)->NewIntArray(env,COUNT);
    if (result) {
        (*env)->SetIntArrayRegion(env,result,0,COUNT,counters);
        if ((*env)->ExceptionCheck(env)) result=NULL;
    }
    leave();
    errno=saved;
    return result;
}
