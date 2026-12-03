#define _GNU_SOURCE
#include "trace_core.h"
#include <arpa/inet.h>
#include <errno.h>
#include <limits.h>
#include <linux/errqueue.h>
#include <netinet/icmp6.h>
#include <netinet/ip_icmp.h>
#include <string.h>
#include <poll.h>
#include <sys/random.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

static trace_observation empty_result(trace_status status, int error_number) {
    trace_observation result={0};
    result.status=status;
    result.rtt_nanos=-1;
    result.error_number=error_number;
    return result;
}
static socklen_t socket_address_size(int family) {
    return family==AF_INET ? (socklen_t)sizeof(struct sockaddr_in) : (socklen_t)sizeof(struct sockaddr_in6);
}
static const void *address_bytes(const struct sockaddr_storage *address) {
    if(address->ss_family==AF_INET) return &((const struct sockaddr_in *)address)->sin_addr;
    return &((const struct sockaddr_in6 *)address)->sin6_addr;
}
static bool same_address(const struct sockaddr_storage *left, const struct sockaddr_storage *right) {
    if(left->ss_family!=right->ss_family) return false;
    size_t length=left->ss_family==AF_INET ? 4u : 16u;
    if(memcmp(address_bytes(left),address_bytes(right),length)) return false;
    return left->ss_family!=AF_INET6 || ((const struct sockaddr_in6 *)left)->sin6_scope_id==((const struct sockaddr_in6 *)right)->sin6_scope_id;
}
static bool same_destination(const struct sockaddr_storage *left, const struct sockaddr_storage *right) {
    if(!same_address(left,right)) return false;
    if(left->ss_family==AF_INET) return ((const struct sockaddr_in *)left)->sin_port==((const struct sockaddr_in *)right)->sin_port;
    return ((const struct sockaddr_in6 *)left)->sin6_port==((const struct sockaddr_in6 *)right)->sin6_port;
}
static bool unicast_address(const struct sockaddr_storage *address) {
    if(address->ss_family==AF_INET) {
        uint32_t value=ntohl(((const struct sockaddr_in *)address)->sin_addr.s_addr);
        return value!=0 && value!=UINT32_MAX && !IN_MULTICAST(value);
    }
    if(address->ss_family==AF_INET6) {
        const struct sockaddr_in6 *a=(const void *)address;
        return !IN6_IS_ADDR_UNSPECIFIED(&a->sin6_addr) && !IN6_IS_ADDR_MULTICAST(&a->sin6_addr)
            && !IN6_IS_ADDR_V4MAPPED(&a->sin6_addr)
            && (!IN6_IS_ADDR_LINKLOCAL(&a->sin6_addr) || a->sin6_scope_id!=0);
    }
    return false;
}

bool trace_decode_record(const struct msghdr *message, ssize_t payload_length,
                         const uint8_t *payload, const trace_expectation *expected,
                         trace_observation *result) {
    if(!message || !expected || !result || payload_length<0 || payload_length>TRACE_NONCE_BYTES
        || (payload_length>0 && !payload) || !message->msg_name || !message->msg_control
        || message->msg_controllen>TRACE_BUFFER_BYTES
        || !(message->msg_flags&MSG_ERRQUEUE) || (message->msg_flags&(MSG_CTRUNC|MSG_TRUNC))) return false;
    int family=expected->destination.ss_family;
    if(family!=AF_INET && family!=AF_INET6) return false;
    if(message->msg_namelen!=socket_address_size(family)) return false;
    struct sockaddr_storage destination={0};
    memcpy(&destination,message->msg_name,message->msg_namelen);
    if(!same_destination(&destination,&expected->destination)) return false;
    if(payload_length>0 && memcmp(payload,expected->nonce,(size_t)payload_length)) return false;

    struct sock_extended_err error={0};
    struct sockaddr_storage offender={0};
    size_t offset=0, offender_length=0;
    bool found=false;
    while(offset<message->msg_controllen) {
        size_t remaining=message->msg_controllen-offset;
        if(remaining<sizeof(struct cmsghdr)) return false;
        struct cmsghdr header;
        memcpy(&header,(const uint8_t *)message->msg_control+offset,sizeof(header));
        if(header.cmsg_len<CMSG_LEN(0) || header.cmsg_len>remaining) return false;
        bool ipv4_error=header.cmsg_level==IPPROTO_IP && header.cmsg_type==IP_RECVERR;
        bool ipv6_error=header.cmsg_level==IPPROTO_IPV6 && header.cmsg_type==IPV6_RECVERR;
        if(ipv4_error || ipv6_error) {
            if(found || (family==AF_INET)!=ipv4_error || header.cmsg_len<CMSG_LEN(sizeof(error))) return false;
            found=true;
            const uint8_t *data=(const uint8_t *)message->msg_control+offset+CMSG_LEN(0);
            memcpy(&error,data,sizeof(error));
            offender_length=header.cmsg_len-CMSG_LEN(sizeof(error));
            if(offender_length>=(size_t)socket_address_size(family)) memcpy(&offender,data+sizeof(error),socket_address_size(family));
        }
        size_t next=CMSG_ALIGN(header.cmsg_len);
        if(next>remaining) {
            if(header.cmsg_len!=remaining) return false;
            offset=message->msg_controllen;
        } else offset+=next;
    }
    if(!found || error.ee_errno==0 || error.ee_errno>4095) return false;
    trace_observation decoded=empty_result(TRACE_LOCAL_ERROR,(int)error.ee_errno);
    decoded.origin=error.ee_origin; decoded.type=error.ee_type; decoded.code=error.ee_code;
    decoded.quoted_bytes=(int)payload_length;
    if(error.ee_origin==SO_EE_ORIGIN_LOCAL) {
        if(error.ee_type!=0 || error.ee_code!=0) return false;
        *result=decoded;
        return true;
    }
    if(error.ee_origin!=(family==AF_INET?SO_EE_ORIGIN_ICMP:SO_EE_ORIGIN_ICMP6)
        || offender_length!=(size_t)socket_address_size(family) || offender.ss_family!=family || !unicast_address(&offender)) return false;
    bool ttl_expired=error.ee_type==(family==AF_INET?ICMP_TIME_EXCEEDED:ICMP6_TIME_EXCEEDED);
    bool unreachable=error.ee_type==(family==AF_INET?ICMP_DEST_UNREACH:ICMP6_DST_UNREACH);
    if(ttl_expired) {
        if(error.ee_code!=0 || error.ee_errno!=EHOSTUNREACH) return false;
        decoded.status=TRACE_HOP;
    } else if(unreachable) {
        if(error.ee_code>(family==AF_INET?15:7)) return false;
        bool no_port=error.ee_code==(family==AF_INET?ICMP_PORT_UNREACH:ICMP6_DST_UNREACH_NOPORT);
        if(no_port && error.ee_errno!=ECONNREFUSED) return false;
        decoded.status=no_port && same_address(&offender,&expected->destination)?TRACE_REACHED:TRACE_UNREACHABLE;
    } else if(family==AF_INET6 && error.ee_type==ICMP6_PACKET_TOO_BIG) {
        if(error.ee_code!=0 || error.ee_errno!=EMSGSIZE) return false;
        decoded.status=TRACE_UNREACHABLE;
    } else if(error.ee_type==(family==AF_INET?ICMP_PARAMETERPROB:ICMP6_PARAM_PROB)) {
        if(error.ee_code>2 || error.ee_errno!=EPROTO) return false;
        decoded.status=TRACE_UNREACHABLE;
    } else return false;
    decoded.correlation=payload_length==TRACE_NONCE_BYTES?TRACE_NONCE:TRACE_KERNEL_TUPLE;
    if(!inet_ntop(family,address_bytes(&offender),decoded.address,sizeof(decoded.address))) return false;
    if(family==AF_INET6) decoded.scope_id=((const struct sockaddr_in6 *)&offender)->sin6_scope_id;
    *result=decoded;
    return true;
}

static bool monotonic_nanos(int64_t *result) {
    struct timespec value;
    if(clock_gettime(CLOCK_MONOTONIC,&value)!=0) return false;
    *result=(int64_t)value.tv_sec*1000000000LL+value.tv_nsec;
    return true;
}
static bool cancelled_now(trace_cancel_fn callback, void *context) {
    return callback && callback(context);
}
static trace_observation syscall_error(int error_number) {
    trace_status status=(error_number==ENOPROTOOPT || error_number==EAFNOSUPPORT
                         || error_number==EPROTONOSUPPORT || error_number==ENOSYS)
                        ?TRACE_UNSUPPORTED:TRACE_LOCAL_ERROR;
    return empty_result(status,error_number);
}

trace_observation trace_probe(const uint8_t *address, size_t address_length,
                              int port, int ttl, int timeout_ms,
                              trace_cancel_fn cancelled, void *context) {
    trace_observation result=empty_result(TRACE_INVALID,0);
    if(!address || (address_length!=4 && address_length!=16) || port<1024 || port>65535
        || ttl<1 || ttl>TRACE_MAX_TTL || timeout_ms<1 || timeout_ms>TRACE_MAX_TIMEOUT_MS) return result;
    trace_expectation expected={0};
    int family=address_length==4?AF_INET:AF_INET6;
    if(family==AF_INET) {
        struct sockaddr_in *destination=(void *)&expected.destination;
        destination->sin_family=AF_INET; destination->sin_port=htons((uint16_t)port);
        memcpy(&destination->sin_addr,address,4);
    } else {
        struct sockaddr_in6 *destination=(void *)&expected.destination;
        destination->sin6_family=AF_INET6; destination->sin6_port=htons((uint16_t)port);
        memcpy(&destination->sin6_addr,address,16);
        /* No scope/interface-selection contract in this seam. */
        if(IN6_IS_ADDR_LINKLOCAL(&destination->sin6_addr) || IN6_IS_ADDR_SITELOCAL(&destination->sin6_addr)) return result;
    }
    if(!unicast_address(&expected.destination)) return result;
    if(cancelled_now(cancelled,context)) return empty_result(TRACE_CANCELLED,0);
    int64_t now;
    if(!monotonic_nanos(&now)) return syscall_error(errno);
    int64_t deadline=now+(int64_t)timeout_ms*1000000LL;
    /* API-26 Bionic lacks the API-28 getrandom wrapper. No weak fallback. */
    ssize_t entropy=syscall(SYS_getrandom,expected.nonce,sizeof(expected.nonce),GRND_NONBLOCK);
    if(entropy!=(ssize_t)sizeof(expected.nonce)) return syscall_error(entropy<0?errno:EIO);
    int fd=socket(family,SOCK_DGRAM|SOCK_NONBLOCK|SOCK_CLOEXEC,IPPROTO_UDP);
    if(fd<0) return syscall_error(errno);
    int one=1, level=family==AF_INET?IPPROTO_IP:IPPROTO_IPV6;
    if(family==AF_INET6 && setsockopt(fd,IPPROTO_IPV6,IPV6_V6ONLY,&one,sizeof(one))) goto failed;
    if(setsockopt(fd,level,family==AF_INET?IP_RECVERR:IPV6_RECVERR,&one,sizeof(one))) goto failed;
    if(setsockopt(fd,level,family==AF_INET?IP_TTL:IPV6_UNICAST_HOPS,&ttl,sizeof(ttl))) goto failed;
    /* Explicit ephemeral bind: no reuse flags, no dependence on autobind. */
    struct sockaddr_storage local={.ss_family=(sa_family_t)family};
    if(bind(fd,(const struct sockaddr *)&local,socket_address_size(family))) goto failed;
    if(connect(fd,(const struct sockaddr *)&expected.destination,socket_address_size(family))) goto failed;
    if(cancelled_now(cancelled,context)) { result=empty_result(TRACE_CANCELLED,0); goto finished; }
    if(!monotonic_nanos(&now)) goto failed;
    if(now>=deadline) { result=empty_result(TRACE_NOT_SENT,0); goto finished; }
    int64_t sent_at=now;
    ssize_t sent=send(fd,expected.nonce,sizeof(expected.nonce),MSG_DONTWAIT);
    if(sent!=(ssize_t)sizeof(expected.nonce)) { if(sent>=0) errno=EIO; goto failed; }
    unsigned rejected=0;
    for(;;) {
        if(cancelled_now(cancelled,context)) { result=empty_result(TRACE_CANCELLED,0); break; }
        if(!monotonic_nanos(&now)) goto failed;
        if(now>=deadline) { result=empty_result(TRACE_TIMEOUT,0); break; }
        uint8_t payload[TRACE_BUFFER_BYTES];
        union { struct cmsghdr alignment; uint8_t bytes[TRACE_BUFFER_BYTES]; } control;
        struct sockaddr_storage returned={0};
        struct iovec data={.iov_base=payload,.iov_len=sizeof(payload)};
        struct msghdr message={.msg_name=&returned,.msg_namelen=sizeof(returned),
            .msg_iov=&data,.msg_iovlen=1,.msg_control=control.bytes,.msg_controllen=sizeof(control.bytes)};
        ssize_t length=recvmsg(fd,&message,MSG_ERRQUEUE|MSG_DONTWAIT);
        if(length>=0) {
            trace_observation decoded;
            if(trace_decode_record(&message,length,payload,&expected,&decoded)) {
                /* Readiness cannot override cancellation or the original deadline. */
                if(cancelled_now(cancelled,context)) { result=empty_result(TRACE_CANCELLED,0); break; }
                if(!monotonic_nanos(&now)) goto failed;
                if(now>=deadline) { result=empty_result(TRACE_TIMEOUT,0); break; }
                if(decoded.status!=TRACE_LOCAL_ERROR) decoded.rtt_nanos=now-sent_at;
                result=decoded;
                break;
            }
            if(++rejected>=TRACE_MAX_REJECTED) { result=empty_result(TRACE_REJECTED_LIMIT,0); break; }
            continue;
        }
        if(errno==EINTR) continue;
        if(errno!=EAGAIN && errno!=EWOULDBLOCK) goto failed;
        if(!monotonic_nanos(&now)) goto failed;
        if(now>=deadline) { result=empty_result(TRACE_TIMEOUT,0); break; }
        int64_t remaining=deadline-now;
        int wait_ms=(int)((remaining+999999LL)/1000000LL);
        if(wait_ms>TRACE_POLL_SLICE_MS) wait_ms=TRACE_POLL_SLICE_MS;
        struct pollfd waiting={.fd=fd,.events=POLLERR};
        int ready=poll(&waiting,1,wait_ms);
        if(ready<0 && errno!=EINTR) goto failed;
        if(ready>0 && (waiting.revents&(POLLNVAL|POLLHUP))) { errno=EIO; goto failed; }
    }
    goto finished;
failed:
    result=syscall_error(errno);
finished:
    /* Only this frame owns fd. Never retry Linux close after EINTR: the fd
     * number may already have been reused by another worker. */
    (void)close(fd);
    if(cancelled_now(cancelled,context)) result=empty_result(TRACE_CANCELLED,0);
    return result;
}
