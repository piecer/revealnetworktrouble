#define _GNU_SOURCE
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <time.h>

/* Only linked into the isolated host JNI regression library. */
int __real_setsockopt(int,int,int,const void *,socklen_t);
int __wrap_setsockopt(int fd,int level,int option,const void *value,socklen_t size) {
    struct timespec pause={.tv_sec=0,.tv_nsec=30000000};
    while(nanosleep(&pause,&pause)<0 && errno==EINTR) {}
    return __real_setsockopt(fd,level,option,value,size);
}
ssize_t __wrap_send(int fd,const void *data,size_t size,int flags) {
    (void)fd; (void)data; (void)size; (void)flags;
    fputs("FAIL: pre-send deadline JNI test attempted send\n",stderr);
    abort();
}
