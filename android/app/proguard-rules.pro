# JNI exports bind this class and its native method names, including in release.
-keep,allowoptimization class com.checknetwork.app.network.NativeTraceProbe {
    native <methods>;
}
