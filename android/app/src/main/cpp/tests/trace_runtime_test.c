#define _GNU_SOURCE
#include "trace_core.h"
#include <arpa/inet.h>
#include <dirent.h>
#include <errno.h>
#include <linux/errqueue.h>
#include <netinet/ip_icmp.h>
#include <netinet/icmp6.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr,"FAIL %s:%d: %s\n",__FILE__,__LINE__,#x); exit(1); } } while (0)
int trace_decoder_tests(void);
static enum { REAL_IO, TUPLE_REPLY, BAD_QUEUE, LOCAL_REPLY, CANCEL_REPLY, LATE_REPLY, OPTION_DENIED, UNSUPPORTED_OPTION, CLOSE_INTERRUPTED, SETUP_DELAY, CALLBACK_DELAY } mode;
static int sends, receives, closes, max_poll, injected, failure_errno, callbacks;
static atomic_bool cancel_flag;
static int64_t mono(void) { struct timespec t; CHECK(!clock_gettime(CLOCK_MONOTONIC,&t)); return (int64_t)t.tv_sec*1000000000LL+t.tv_nsec; }
static void pause_ms(int ms) { struct timespec t={.tv_sec=ms/1000,.tv_nsec=(long)(ms%1000)*1000000L}; while(nanosleep(&t,&t)<0 && errno==EINTR) {} }
static bool is_cancelled(void *ctx) {
    if(mode==CALLBACK_DELAY && ++callbacks==2) pause_ms(30);
    return atomic_load_explicit((atomic_bool *)ctx,memory_order_relaxed);
}
ssize_t __real_send(int,const void *,size_t,int);
ssize_t __wrap_send(int fd,const void *p,size_t n,int flags) { ++sends; CHECK(n==TRACE_NONCE_BYTES); return __real_send(fd,p,n,flags); }
int __real_close(int);
int __wrap_close(int fd) { ++closes; int rc=__real_close(fd); if(mode==CLOSE_INTERRUPTED) { errno=EINTR; return -1; } return rc; }
int __real_setsockopt(int,int,int,const void *,socklen_t);
int __wrap_setsockopt(int fd,int level,int option,const void *value,socklen_t n) {
    if(mode==SETUP_DELAY) pause_ms(30);
    if(mode==OPTION_DENIED || mode==UNSUPPORTED_OPTION) { errno=mode==OPTION_DENIED?EACCES:ENOPROTOOPT; failure_errno=errno; return -1; }
    return __real_setsockopt(fd,level,option,value,n);
}
int __real_poll(struct pollfd *,nfds_t,int);
int __wrap_poll(struct pollfd *fds,nfds_t count,int wait) { CHECK(wait>=0 && wait<=TRACE_POLL_SLICE_MS); if(wait>max_poll) max_poll=wait; return __real_poll(fds,count,wait); }
ssize_t __real_recvmsg(int,struct msghdr *,int);
ssize_t __wrap_recvmsg(int fd,struct msghdr *message,int flags) {
    ++receives; CHECK((flags&(MSG_ERRQUEUE|MSG_DONTWAIT))==(MSG_ERRQUEUE|MSG_DONTWAIT));
    if(mode==BAD_QUEUE) { message->msg_flags=MSG_ERRQUEUE|MSG_CTRUNC; return 0; }
    if((mode==TUPLE_REPLY || mode==LOCAL_REPLY) && !injected++) {
        struct sockaddr_storage dest; socklen_t len=sizeof(dest); CHECK(!getpeername(fd,(struct sockaddr *)&dest,&len));
        CHECK(message->msg_namelen>=len); memcpy(message->msg_name,&dest,len); message->msg_namelen=len;
        size_t size=CMSG_SPACE(sizeof(struct sock_extended_err)+len); CHECK(message->msg_controllen>=size);
        memset(message->msg_control,0,size); message->msg_controllen=size; message->msg_flags=MSG_ERRQUEUE;
        struct cmsghdr *h=CMSG_FIRSTHDR(message); h->cmsg_len=CMSG_LEN(sizeof(struct sock_extended_err)+len);
        h->cmsg_level=dest.ss_family==AF_INET?IPPROTO_IP:IPPROTO_IPV6; h->cmsg_type=dest.ss_family==AF_INET?IP_RECVERR:IPV6_RECVERR;
        struct sock_extended_err e={.ee_origin=dest.ss_family==AF_INET?SO_EE_ORIGIN_ICMP:SO_EE_ORIGIN_ICMP6,.ee_type=dest.ss_family==AF_INET?ICMP_TIME_EXCEEDED:ICMP6_TIME_EXCEEDED,.ee_errno=EHOSTUNREACH};
        if(mode==LOCAL_REPLY) { e.ee_origin=SO_EE_ORIGIN_LOCAL; e.ee_type=0; e.ee_errno=ENETUNREACH; }
        memcpy(CMSG_DATA(h),&e,sizeof(e)); memcpy(CMSG_DATA(h)+sizeof(e),&dest,len);
        return 0;
    }
    ssize_t n=__real_recvmsg(fd,message,flags);
    if(n>=0 && mode==CANCEL_REPLY) atomic_store(&cancel_flag,true);
    if(n>=0 && mode==LATE_REPLY) pause_ms(120);
    return n;
}
static void reset(void) { mode=REAL_IO; sends=receives=closes=max_poll=injected=failure_errno=callbacks=0; atomic_store(&cancel_flag,false); }
static int fd_count(void) { DIR *d=opendir("/proc/self/fd"); CHECK(d); int count=0; while(readdir(d)) ++count; CHECK(!closedir(d)); return count; }
static int sink_socket(int family,int *port) {
    int fd=socket(family,SOCK_DGRAM|SOCK_CLOEXEC,0); CHECK(fd>=0);
    struct sockaddr_storage a={0}; socklen_t len;
    if(family==AF_INET) { struct sockaddr_in *p=(void *)&a; p->sin_family=AF_INET; p->sin_addr.s_addr=htonl(INADDR_LOOPBACK); len=sizeof(*p); }
    else { struct sockaddr_in6 *p=(void *)&a; p->sin6_family=AF_INET6; p->sin6_addr=in6addr_loopback; len=sizeof(*p); int one=1; CHECK(!setsockopt(fd,IPPROTO_IPV6,IPV6_V6ONLY,&one,sizeof(one))); }
    CHECK(!bind(fd,(struct sockaddr *)&a,len)); CHECK(!getsockname(fd,(struct sockaddr *)&a,&len));
    *port=ntohs(family==AF_INET?((struct sockaddr_in *)&a)->sin_port:((struct sockaddr_in6 *)&a)->sin6_port);
    return fd;
}
static trace_observation probe(int family,int port,int timeout) {
    uint8_t address[16]; CHECK(inet_pton(family,family==AF_INET?"127.0.0.1":"::1",address)==1);
    return trace_probe(address,family==AF_INET?4:16,port,1,timeout,is_cancelled,&cancel_flag);
}
static void *cancel_on_packet(void *context) {
    int fd=*(int *)context; struct pollfd p={.fd=fd,.events=POLLIN};
    CHECK(__real_poll(&p,1,1000)>0); uint8_t payload[32]; CHECK(recv(fd,payload,sizeof(payload),0)==TRACE_NONCE_BYTES);
    atomic_store(&cancel_flag,true); return NULL;
}
static void real_family(int family) {
    int before=fd_count(),port; reset(); int sink=sink_socket(family,&port); CHECK(!close(sink)); reset();
    trace_observation o=probe(family,port,250);
    CHECK(o.status==TRACE_REACHED && o.correlation==TRACE_NONCE && o.quoted_bytes==16 && o.rtt_nanos>=0);
    CHECK(strcmp(o.address,family==AF_INET?"127.0.0.1":"::1")==0); CHECK(sends==1 && closes==1);
    printf("real %s REACHED offender=%s origin=%d type=%d code=%d nonce=%d rtt_us=%lld\n",family==AF_INET?"IPv4":"IPv6",o.address,o.origin,o.type,o.code,o.quoted_bytes,(long long)(o.rtt_nanos/1000));
    sink=sink_socket(family,&port); reset(); int64_t start=mono(); o=probe(family,port,120);
    CHECK(o.status==TRACE_TIMEOUT && o.rtt_nanos==-1 && o.address[0]==0 && sends==1 && closes==1 && max_poll<=50);
    CHECK(mono()-start>=120000000LL);
    uint8_t packet[32]; CHECK(recv(sink,packet,sizeof(packet),MSG_DONTWAIT)==16);
    reset(); pthread_t thread; CHECK(!pthread_create(&thread,NULL,cancel_on_packet,&sink)); start=mono();
    o=probe(family,port,1000); CHECK(!pthread_join(thread,NULL));
    CHECK(o.status==TRACE_CANCELLED && sends==1 && closes==1); CHECK(mono()-start<750000000LL);
    printf("real %s cancellation_ms=%.3f max_poll_ms=%d\n",family==AF_INET?"IPv4":"IPv6",(mono()-start)/1e6,max_poll);
    reset(); atomic_store(&cancel_flag,true); o=probe(family,port,250); CHECK(o.status==TRACE_CANCELLED && sends==0 && closes==0);
    CHECK(recv(sink,packet,sizeof(packet),MSG_DONTWAIT)<0 && errno==EAGAIN);
    reset(); mode=TUPLE_REPLY; o=probe(family,port,250); CHECK(o.status==TRACE_HOP && o.correlation==TRACE_KERNEL_TUPLE && o.quoted_bytes==0 && closes==1);
    reset(); mode=LOCAL_REPLY; o=probe(family,port,250); CHECK(o.status==TRACE_LOCAL_ERROR && o.error_number==ENETUNREACH && o.address[0]==0 && o.rtt_nanos==-1);
    reset(); mode=BAD_QUEUE; o=probe(family,port,250); CHECK(o.status==TRACE_REJECTED_LIMIT && receives==TRACE_MAX_REJECTED && closes==1);
    reset(); mode=OPTION_DENIED; o=probe(family,port,250); CHECK(o.status==TRACE_LOCAL_ERROR && o.error_number==failure_errno && sends==0 && closes==1);
    reset(); mode=UNSUPPORTED_OPTION; o=probe(family,port,250); CHECK(o.status==TRACE_UNSUPPORTED && o.error_number==ENOPROTOOPT && sends==0 && closes==1);
    reset(); CHECK(!close(sink));
    reset(); mode=CANCEL_REPLY; o=probe(family,port,250); CHECK(o.status==TRACE_CANCELLED && o.address[0]==0 && closes==1);
    reset(); mode=LATE_REPLY; o=probe(family,port,80); CHECK(o.status==TRACE_TIMEOUT && o.address[0]==0 && closes==1);
    reset(); mode=CLOSE_INTERRUPTED; o=probe(family,port,250); CHECK(o.status==TRACE_REACHED && closes==1);
    reset(); CHECK(fd_count()==before);
}
static void presend_deadline(int family) {
    int before=fd_count(),port; reset(); int sink=sink_socket(family,&port);
    for(int callback=0;callback<2;callback++) {
        reset(); mode=callback?CALLBACK_DELAY:SETUP_DELAY;
        trace_observation o=probe(family,port,10);
        printf("presend family=%d delay=%s status=%d sends=%d closes=%d\n",
            family,callback?"callback":"setup",o.status,sends,closes);
        CHECK(sends==0 && receives==0 && closes==1);
        CHECK(o.status!=TRACE_TIMEOUT); /* TIMEOUT is reserved for a sent probe. */
        CHECK(o.status==TRACE_NOT_SENT && TRACE_NOT_SENT==9);
        CHECK(o.address[0]==0 && o.rtt_nanos==-1 && o.scope_id==0);
        CHECK(o.error_number==0 && o.origin==0 && o.type==0 && o.code==0);
        CHECK(o.correlation==TRACE_NONE && o.quoted_bytes==0);
        uint8_t packet[32];
        CHECK(recv(sink,packet,sizeof(packet),MSG_DONTWAIT)<0 && errno==EAGAIN);
    }
    reset(); CHECK(!close(sink)); CHECK(fd_count()==before);
}
static void admission(void) {
    reset(); uint8_t a[16]={127,0,0,1};
    CHECK(trace_probe(a,4,33434,0,100,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(a,4,33434,31,100,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(a,4,33434,1,0,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(a,4,33434,1,1001,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(a,4,53,1,100,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(a,4,65536,1,100,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(a,3,33434,1,100,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    CHECK(trace_probe(NULL,4,33434,1,100,is_cancelled,&cancel_flag).status==TRACE_INVALID);
    const char *ipv6[]={"::","fe80::1","ff02::1","::ffff:127.0.0.1"};
    for(unsigned i=0;i<sizeof(ipv6)/sizeof(*ipv6);i++) { CHECK(inet_pton(AF_INET6,ipv6[i],a)==1); CHECK(trace_probe(a,16,33434,1,100,is_cancelled,&cancel_flag).status==TRACE_INVALID); }
    CHECK(sends==0 && closes==0);
}
int main(void) {
    CHECK(geteuid()!=0); printf("unprivileged uid=%ld; live probes restricted to loopback\n",(long)geteuid());
    CHECK(trace_decoder_tests()==0); admission(); real_family(AF_INET); real_family(AF_INET6);
    presend_deadline(AF_INET); presend_deadline(AF_INET6);
    puts("trace_core_test: real loopback, injected queue bounds/errors, cancellation and fd cleanup PASS");
    return 0;
}
