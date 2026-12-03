import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    id("com.android.application")
}

// JNI compilation and the test runtime deliberately use the same pinned JDK.
check(JavaVersion.current() == JavaVersion.VERSION_17) {
    "Android native builds and host tests require JDK 17 (set JAVA_HOME)."
}

// One installed-only resolver is shared by Make and direct Gradle. Respect local
// native overrides without writing local.properties or changing either SDK.
val localTools = Properties().apply {
    val propertiesFile = rootProject.file("local.properties")
    if (propertiesFile.isFile) propertiesFile.inputStream().use { load(it) }
}
val nativeToolArguments = mutableListOf(
    "python3", rootProject.file("../scripts/android-native-tools.py").absolutePath
)
localTools.getProperty("sdk.dir")?.let { nativeToolArguments.addAll(listOf("--sdk", it)) }
localTools.getProperty("ndk.dir")?.let { nativeToolArguments.addAll(listOf("--ndk", it)) }
localTools.getProperty("cmake.dir")?.let { nativeToolArguments.addAll(listOf("--cmake", it)) }
val nativeToolProbe = providers.exec {
    commandLine(nativeToolArguments)
    isIgnoreExitValue = true
}
check(nativeToolProbe.result.get().exitValue == 0) {
    nativeToolProbe.standardError.asText.get().trim()
}
val nativeTools = JsonSlurper().parseText(nativeToolProbe.standardOutput.asText.get()) as Map<*, *>
val nativeNdk = nativeTools["ndk"].toString()
val nativeCmake = file(nativeTools["cmake"].toString())
// AGP's public CMake locator accepts SDK side-by-side, local.properties or PATH.
// The canonical launcher exposes the discovered package on PATH. Direct host
// tests need no PATH change; direct APK builds must never auto-install a second
// CMake merely because the already-installed package lives in the managed SDK.
val selectedSdk = localTools.getProperty("sdk.dir")
    ?: providers.environmentVariable("ANDROID_HOME").orNull
    ?: providers.environmentVariable("ANDROID_SDK_ROOT").orNull
val cmakeOnPath = providers.environmentVariable("PATH").orElse("").get()
    .split(File.pathSeparator).filter { it.isNotEmpty() }
    .any { file(it).canonicalFile == nativeCmake.resolve("bin").canonicalFile }
gradle.taskGraph.whenReady {
    if (allTasks.any { it.name.startsWith("configureCMake") }) {
        check(localTools.containsKey("cmake.dir") || cmakeOnPath ||
            (selectedSdk != null && file("$selectedSdk/cmake/3.22.1").canonicalFile == nativeCmake.canonicalFile)) {
            "Installed CMake 3.22.1 is outside the selected SDK and PATH. " +
                "Use make android-assemble, or prepend ${nativeCmake.resolve("bin")} to PATH. " +
                "Automatic native-tool downloads are disabled."
        }
    }
}
val hostNativeDirectory = layout.buildDirectory.dir("native-host")
val hostNativeConfigure = tasks.register<Exec>("hostNativeConfigure") {
    environment("JAVA_HOME", System.getProperty("java.home"))
    commandLine(nativeCmake.resolve("bin/cmake"), "-S", file("src/main/cpp"),
        "-B", hostNativeDirectory.get().asFile, "-G", "Ninja",
        "-DCMAKE_MAKE_PROGRAM=${nativeCmake.resolve("bin/ninja")}",
        "-DCMAKE_BUILD_TYPE=Debug", "-DCHECKNETWORK_HOST_TESTS=ON")
}
val hostNativeBuild = tasks.register<Exec>("hostNativeBuild") {
    dependsOn(hostNativeConfigure)
    commandLine(nativeCmake.resolve("bin/cmake"), "--build", hostNativeDirectory.get().asFile)
}
val hostNativeTest = tasks.register<Exec>("hostNativeTest") {
    group = "verification"
    description = "Build real host JNI and run native CTest controls."
    dependsOn(hostNativeBuild)
    commandLine(nativeCmake.resolve("bin/ctest"), "--test-dir", hostNativeDirectory.get().asFile,
        "--output-on-failure", "--no-tests=error")
}
tasks.withType<Test>().configureEach {
    dependsOn(hostNativeTest)
    systemProperty("java.library.path", hostNativeDirectory.get().asFile.absolutePath)
}

android {
    namespace = "com.checknetwork.app"
    compileSdk = 37
    buildToolsVersion = "36.0.0"
    ndkVersion = "27.2.12479018"
    ndkPath = nativeNdk
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }

    defaultConfig {
        applicationId = "com.checknetwork.app"
        minSdk = 26
        targetSdk = 35
        ndk {
            abiFilters += listOf("armeabi-v7a", "arm64-v8a", "x86", "x86_64")
        }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON",
                    "-DCMAKE_MAKE_PROGRAM=${nativeCmake.resolve("bin/ninja")}")
            }
        }
        versionCode = 1
        // Keep the public app version aligned with the API/release source version.
        versionName = providers.fileContents(
            rootProject.layout.projectDirectory.file("../VERSION")
        ).asText.get().trim()
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.isReturnDefaultValues = false
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        htmlReport = true
        xmlReport = true
    }
}

dependencies {
    implementation("androidx.core:core:1.19.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.robolectric:robolectric:4.18.1")
}
