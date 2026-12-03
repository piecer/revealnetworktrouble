#define _GNU_SOURCE
#include "trace_core.h"
#include <arpa/inet.h>
#include <errno.h>
#include <linux/errqueue.h>
#include <netinet/ip_icmp.h>
#include <netinet/icmp6.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #x); exit(1); } } while (0)
static unsigned checks;
#define EXPECT(x) do { CHECK(x); ++checks; } while (0)

typedef struct {
    trace_expectation expected;
    struct sockaddr_storage returned;
    union { struct cmsghdr align; uint8_t bytes[TRACE_BUFFER_BYTES]; } control;
    uint8_t payload[TRACE_BUFFER_BYTES];
    struct msghdr message;
} fixture;
static size_t address_size(int family) { return family == AF_INET ? sizeof(struct sockaddr_in) : sizeof(struct sockaddr_in6); }
static void set_ip(struct sockaddr_storage *address, int family, const char *ip, int port) {
    memset(address, 0, sizeof(*address));
    if (family == AF_INET) {
        struct sockaddr_in *a=(void *)address; a->sin_family=AF_INET; a->sin_port=htons((uint16_t)port);
        CHECK(inet_pton(AF_INET,ip,&a->sin_addr)==1);
    } else {
        struct sockaddr_in6 *a=(void *)address; a->sin6_family=AF_INET6; a->sin6_port=htons((uint16_t)port);
        CHECK(inet_pton(AF_INET6,ip,&a->sin6_addr)==1);
    }
}
static void set_error(fixture *f, int origin, int type, int code, int error_number, const char *offender) {
    int family=f->expected.destination.ss_family;
    memset(&f->control,0,sizeof(f->control));
    f->message.msg_controllen=CMSG_SPACE(sizeof(struct sock_extended_err)+address_size(family));
    struct cmsghdr *h=CMSG_FIRSTHDR(&f->message);
    h->cmsg_level=family==AF_INET ? IPPROTO_IP : IPPROTO_IPV6;
    h->cmsg_type=family==AF_INET ? IP_RECVERR : IPV6_RECVERR;
    h->cmsg_len=CMSG_LEN(sizeof(struct sock_extended_err)+address_size(family));
    struct sock_extended_err e={.ee_origin=(uint8_t)origin,.ee_type=(uint8_t)type,.ee_code=(uint8_t)code,.ee_errno=(uint32_t)error_number};
    memcpy(CMSG_DATA(h),&e,sizeof(e));
    struct sockaddr_storage a={0};
    if (offender) set_ip(&a,family,offender,0);
    memcpy(CMSG_DATA(h)+sizeof(e),&a,address_size(family));
}
static void init_fixture(fixture *f, int family) {
    memset(f,0,sizeof(*f));
    set_ip(&f->expected.destination,family,family==AF_INET ? "192.0.2.9" : "2001:db8::9",33434);
    f->returned=f->expected.destination;
    for(unsigned i=0;i<TRACE_NONCE_BYTES;i++) f->payload[i]=f->expected.nonce[i]=(uint8_t)(i+1);
    f->message.msg_name=&f->returned; f->message.msg_namelen=(socklen_t)address_size(family);
    f->message.msg_control=f->control.bytes; f->message.msg_flags=MSG_ERRQUEUE;
    set_error(f,family==AF_INET ? SO_EE_ORIGIN_ICMP : SO_EE_ORIGIN_ICMP6,
              family==AF_INET ? ICMP_TIME_EXCEEDED : ICMP6_TIME_EXCEEDED,0,EHOSTUNREACH,
              family==AF_INET ? "192.0.2.1" : "2001:db8::1");
}
static bool decode(fixture *f, ssize_t n, trace_observation *o) {
    return trace_decode_record(&f->message,n,f->payload,&f->expected,o);
}
static void test_quote_policy(int family) {
    fixture f; trace_observation o; init_fixture(&f,family);
    EXPECT(decode(&f,0,&o)); EXPECT(o.status==TRACE_HOP); EXPECT(o.correlation==TRACE_KERNEL_TUPLE); EXPECT(o.quoted_bytes==0);
    for(int n=1;n<=TRACE_NONCE_BYTES;n++) {
        EXPECT(decode(&f,n,&o)); EXPECT(o.correlation==(n==TRACE_NONCE_BYTES ? TRACE_NONCE : TRACE_KERNEL_TUPLE));
        f.payload[n-1]^=1; EXPECT(!decode(&f,n,&o)); f.payload[n-1]^=1;
    }
    EXPECT(!decode(&f,TRACE_NONCE_BYTES+1,&o)); /* only 16 payload bytes were sent */
    EXPECT(!decode(&f,-1,&o));
}
static void test_record_validation(int family) {
    fixture f; trace_observation o; init_fixture(&f,family);
    int flags[]={MSG_CTRUNC,MSG_TRUNC};
    for(unsigned i=0;i<sizeof(flags)/sizeof(*flags);i++) { f.message.msg_flags=MSG_ERRQUEUE|flags[i]; EXPECT(!decode(&f,16,&o)); }
    f.message.msg_flags=0; EXPECT(!decode(&f,16,&o)); f.message.msg_flags=MSG_ERRQUEUE;
    f.message.msg_namelen=1; EXPECT(!decode(&f,16,&o)); f.message.msg_namelen=(socklen_t)address_size(family);
    f.returned.ss_family=AF_UNSPEC; EXPECT(!decode(&f,16,&o)); f.returned=f.expected.destination;
    if(family==AF_INET) ((struct sockaddr_in *)&f.returned)->sin_port=htons(33435);
    else ((struct sockaddr_in6 *)&f.returned)->sin6_port=htons(33435);
    EXPECT(!decode(&f,16,&o)); f.returned=f.expected.destination;
    struct cmsghdr *h=CMSG_FIRSTHDR(&f.message); size_t saved=h->cmsg_len;
    h->cmsg_len=SIZE_MAX; EXPECT(!decode(&f,16,&o));
    h->cmsg_len=CMSG_LEN(0)-1; EXPECT(!decode(&f,16,&o));
    h->cmsg_len=CMSG_LEN(sizeof(struct sock_extended_err)); EXPECT(!decode(&f,16,&o)); h->cmsg_len=saved;
    h->cmsg_level=1234; EXPECT(!decode(&f,16,&o)); h->cmsg_level=family==AF_INET ? IPPROTO_IP : IPPROTO_IPV6;
    size_t space=CMSG_SPACE(sizeof(struct sock_extended_err)+address_size(family));
    memcpy(f.control.bytes+space,f.control.bytes,space); f.message.msg_controllen=space*2;
    EXPECT(!decode(&f,16,&o)); f.message.msg_controllen=space;
    struct sock_extended_err *e=(void *)CMSG_DATA(h);
    e->ee_origin=SO_EE_ORIGIN_ZEROCOPY; EXPECT(!decode(&f,16,&o)); e->ee_origin=family==AF_INET ? SO_EE_ORIGIN_ICMP : SO_EE_ORIGIN_ICMP6;
    e->ee_code=1; EXPECT(!decode(&f,16,&o)); e->ee_code=0; /* reassembly expiry != transit */
    e->ee_errno=ECONNREFUSED; EXPECT(!decode(&f,16,&o)); e->ee_errno=EHOSTUNREACH;
    struct sockaddr *offender=(void *)(CMSG_DATA(h)+sizeof(*e)); offender->sa_family=AF_UNSPEC; EXPECT(!decode(&f,16,&o));
    init_fixture(&f,family); h=CMSG_FIRSTHDR(&f.message);
    memset(f.control.bytes+CMSG_LEN(sizeof(struct sock_extended_err)),0,address_size(family));
    offender=(void *)(f.control.bytes+CMSG_LEN(sizeof(struct sock_extended_err))); offender->sa_family=(sa_family_t)family; EXPECT(!decode(&f,16,&o));
    EXPECT(!trace_decode_record(NULL,0,NULL,&f.expected,&o));
    init_fixture(&f,family); f.message.msg_control=NULL; EXPECT(!decode(&f,16,&o));
}
static void test_local_errors_and_arrival(int family) {
    fixture f; trace_observation o; init_fixture(&f,family);
    set_error(&f,SO_EE_ORIGIN_LOCAL,0,0,ENETUNREACH,NULL);
    EXPECT(decode(&f,0,&o)); EXPECT(o.status==TRACE_LOCAL_ERROR); EXPECT(o.error_number==ENETUNREACH); EXPECT(o.address[0]=='\0'); EXPECT(o.rtt_nanos==-1);
    set_error(&f,family==AF_INET?SO_EE_ORIGIN_ICMP:SO_EE_ORIGIN_ICMP6,
              family==AF_INET?ICMP_DEST_UNREACH:ICMP6_DST_UNREACH,
              family==AF_INET?ICMP_PORT_UNREACH:ICMP6_DST_UNREACH_NOPORT,ECONNREFUSED,
              family==AF_INET?"192.0.2.1":"2001:db8::1");
    EXPECT(decode(&f,16,&o)); EXPECT(o.status==TRACE_UNREACHABLE);
    set_error(&f,family==AF_INET?SO_EE_ORIGIN_ICMP:SO_EE_ORIGIN_ICMP6,
              family==AF_INET?ICMP_DEST_UNREACH:ICMP6_DST_UNREACH,
              family==AF_INET?ICMP_PORT_UNREACH:ICMP6_DST_UNREACH_NOPORT,ECONNREFUSED,
              family==AF_INET?"192.0.2.9":"2001:db8::9");
    EXPECT(decode(&f,0,&o)); EXPECT(o.status==TRACE_REACHED); EXPECT(o.correlation==TRACE_KERNEL_TUPLE);
    set_error(&f,family==AF_INET?SO_EE_ORIGIN_ICMP:SO_EE_ORIGIN_ICMP6,
              family==AF_INET?ICMP_DEST_UNREACH:ICMP6_PACKET_TOO_BIG,
              family==AF_INET?ICMP_FRAG_NEEDED:0,EMSGSIZE,
              family==AF_INET?"192.0.2.1":"2001:db8::1");
    EXPECT(decode(&f,0,&o)); EXPECT(o.status==TRACE_UNREACHABLE);
    set_error(&f,family==AF_INET?SO_EE_ORIGIN_ICMP:SO_EE_ORIGIN_ICMP6,
              family==AF_INET?ICMP_PARAMETERPROB:ICMP6_PARAM_PROB,0,EPROTO,
              family==AF_INET?"192.0.2.1":"2001:db8::1");
    EXPECT(decode(&f,0,&o)); EXPECT(o.status==TRACE_UNREACHABLE);
}
int trace_decoder_tests(void) {
    test_quote_policy(AF_INET); test_quote_policy(AF_INET6);
    test_record_validation(AF_INET); test_record_validation(AF_INET6);
    test_local_errors_and_arrival(AF_INET); test_local_errors_and_arrival(AF_INET6);
    printf("trace_core_test: %u checks PASS (synthetic decoder fixtures, not live routed hops)\n",checks);
    return 0;
}
