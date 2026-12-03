# Android on-device probing

The original default-local DNS/TCP/HTTP(S)/server-greeting implementation and its verification history are preserved in [the dated implementation record](archive/ANDROID-LOCAL-PROBES-2026-11-30.md). Recorded test inventories describe that historical execution, not the current source tree.

The user's subsequent priority adds actual on-device route topology. The active contract, native/Java/UI ownership, resource bounds and acceptance status are in [Android local route topology](PLAN-ANDROID-LOCAL-TOPOLOGY.md). That extension supersedes the original traceroute exclusion; it does not add Geo enrichment, automatic root-cause analysis, an external API requirement or a root requirement.

Current usage and build prerequisites are maintained in [the Android guide](../android/README.md). Run the canonical gates for current test inventory. Host/Robolectric/native-loopback evidence, APK assembly and physical Android device acceptance remain distinct.
