#include "trace_core.h"
#include <jni.h>
#include <inttypes.h>
#include <stdio.h>

typedef struct {
    JNIEnv *environment;
    jobject flag;
    jmethodID get;
} cancellation_context;

static bool java_cancelled(void *opaque) {
    cancellation_context *context=opaque;
    JNIEnv *env=context->environment;
    if((*env)->ExceptionCheck(env)) return true;
    jboolean value=(*env)->CallBooleanMethod(env,context->flag,context->get);
    return (*env)->ExceptionCheck(env) || value==JNI_TRUE;
}

static jobjectArray encode(JNIEnv *env, const trace_observation *result) {
    char values[10][32];
    (void)snprintf(values[0],sizeof(values[0]),"%d",(int)result->status);
    (void)snprintf(values[2],sizeof(values[2]),"%" PRIu32,result->scope_id);
    (void)snprintf(values[3],sizeof(values[3]),"%" PRId64,result->rtt_nanos);
    (void)snprintf(values[4],sizeof(values[4]),"%d",result->error_number);
    (void)snprintf(values[5],sizeof(values[5]),"%d",result->origin);
    (void)snprintf(values[6],sizeof(values[6]),"%d",result->type);
    (void)snprintf(values[7],sizeof(values[7]),"%d",result->code);
    (void)snprintf(values[8],sizeof(values[8]),"%d",(int)result->correlation);
    (void)snprintf(values[9],sizeof(values[9]),"%d",result->quoted_bytes);
    jclass strings=(*env)->FindClass(env,"java/lang/String");
    if(!strings) return NULL;
    jobjectArray output=(*env)->NewObjectArray(env,10,strings,NULL);
    (*env)->DeleteLocalRef(env,strings);
    if(!output) return NULL;
    for(jsize i=0;i<10;i++) {
        jstring value=(*env)->NewStringUTF(env,i==1?result->address:values[i]);
        if(!value) return NULL;
        (*env)->SetObjectArrayElement(env,output,i,value);
        (*env)->DeleteLocalRef(env,value);
        if((*env)->ExceptionCheck(env)) return NULL;
    }
    return output;
}

JNIEXPORT jobjectArray JNICALL
Java_com_checknetwork_app_network_NativeTraceProbe_nativeProbe(
        JNIEnv *env, jclass owner, jbyteArray numeric_address,
        jint port, jint ttl, jint timeout_ms, jobject cancelled) {
    (void)owner;
    trace_observation invalid={.status=TRACE_INVALID,.rtt_nanos=-1};
    if(!numeric_address || !cancelled) return encode(env,&invalid);
    jsize length=(*env)->GetArrayLength(env,numeric_address);
    if((*env)->ExceptionCheck(env)) return NULL;
    if(length!=4 && length!=16) return encode(env,&invalid);
    uint8_t address[16];
    (*env)->GetByteArrayRegion(env,numeric_address,0,length,(jbyte *)address);
    if((*env)->ExceptionCheck(env)) return NULL;
    jclass flag_class=(*env)->GetObjectClass(env,cancelled);
    if(!flag_class) return NULL;
    jmethodID get=(*env)->GetMethodID(env,flag_class,"get","()Z");
    (*env)->DeleteLocalRef(env,flag_class);
    if(!get) return NULL;
    cancellation_context context={.environment=env,.flag=cancelled,.get=get};
    trace_observation result=trace_probe(address,(size_t)length,port,ttl,timeout_ms,java_cancelled,&context);
    /* Preserve callback/VM exceptions after the native frame closes its fd. */
    if((*env)->ExceptionCheck(env)) return NULL;
    return encode(env,&result);
}
