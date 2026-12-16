pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        // Only CI stages this checksum-verified test dependency. Never use
        // the staging directory for plugins, other modules or other versions.
        System.getenv("CHECKNETWORK_ROBOLECTRIC_REPO")?.let { directory ->
            exclusiveContent {
                forRepository { maven { url = file(directory).toURI() } }
                filter { includeVersion("org.robolectric", "nativeruntime-dist-compat", "1.0.20") }
            }
        }
        google()
        mavenCentral()
    }
}

rootProject.name = "CheckNetwork"
include(":app")
