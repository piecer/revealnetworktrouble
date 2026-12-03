# Rootless UDP traceroute transport

The public seam is exactly `NativeTraceProbe.probe(InetAddress, int port, int ttl,
int timeoutMs, AtomicBoolean)`. The returned public immutable `Observation` record
and enums match `docs/PLAN-ANDROID-LOCAL-TOPOLOGY.md`. Absent addresses are `""` and
absent RTTs are `-1`. JNI exchanges a bounded ten-element string array; it does not
reflectively construct application records/enums. Keep the native class/method
name through R8. Library name: `checknetwork_trace`.

One synchronous invocation owns one nonblocking UDP socket and sends one 16-byte
nonce. It explicitly binds a wildcard ephemeral port before connect. Cancellation
only changes the Java AtomicBoolean; the worker checks it around <=50-ms polls
and closes its own descriptor once. No fd handle escapes to Java. Pending JNI
exceptions are preserved after cleanup. Native bounds are TTL 1..30, timeout
1..1000 ms (the Java trace orchestrator caps waits at 250 ms), 512-byte buffers,
and eight rejected error records. There is no DNS, raw socket, subprocess or
remote API in this transport.

Zero-payload ICMP quotations are valid: exact kernel-selected socket/destination,
port and metadata correlation yields `KERNEL_TUPLE`; every present nonce byte must
match and only a full nonce yields `NONCE`. This is correlation, not authentication.
The offender is read from the error ancillary record, not `msg_name`. Local errors
never produce hops; port-unreachable only establishes arrival from the selected
destination. Scoped IPv6 destinations are deliberately rejected until a network/
interface selection contract exists; returned IPv6 offender scopes are retained.

## Host tests

```sh
JAVA_HOME=/path/to/jdk17 cmake -S android/app/src/main/cpp -B /owned/scratch/native \
  -DCHECKNETWORK_HOST_TESTS=ON -DCMAKE_BUILD_TYPE=Debug
cmake --build /owned/scratch/native --parallel
ctest --test-dir /owned/scratch/native --output-on-failure
```

Add `-DCHECKNETWORK_SANITIZERS=ON` for ASan/UBSan on the C test. The JNI library is
not sanitizer-preloaded into the JVM; the fresh-JVM test uses `-Xcheck:jni`.
CMake 3.22's FindJNI requires AWT even for headless JDKs, so host discovery resolves
the actual JNI headers from JAVA_HOME (or the resolved javac installation) without
requiring AWT/libjvm linkage.

CTest builds `libchecknetwork_trace.so` and `trace_core_test`, then tests:
- synthetic IPv4/IPv6 metadata/length/origin/quote/arrival validation;
- actual unprivileged IPv4/IPv6 loopback port-unreachable, silent sink timeout,
  cancellation after packet delivery and descriptor retirement;
- link-time syscall controls for malformed-queue limits, option denial,
  unsupported options, local errors, cancellation/deadline after readiness and
  interrupted close without retry;
- fresh-JVM Java -> JNI -> same production core loopback/cancellation;
- a separate fresh JVM with no native library, returning typed UNSUPPORTED.

Synthetic fixture addresses are documentation addresses and are never transmitted
to. All live tests send only to loopback. Tests refuse uid 0 rather than treating
root execution as rootless proof. Tests do not establish Android-device policy or
real transit-router behavior.

`NativeTraceProbeTest` uses Robolectric SDK 35, matching the Activity/engine tests.
Do not load this same .so from a plain JUnit application classloader in the same
JVM: native libraries have JVM classloader ownership. The standalone CTest Java
smoke intentionally runs in fresh JVMs. The build owner supplies java.library.path
for both Gradle unit-test tasks. Shared Gradle runs must hold the agreed flock and
archive XML before releasing it.

The production policy was first tested against the earlier strict-nonce spike:
both decoder and actual probe-loop controls failed on zero-quote HOP admission,
then passed with this implementation. JNI loopback first failed with typed
UNSUPPORTED when no library existed and passed with the real shared library.
