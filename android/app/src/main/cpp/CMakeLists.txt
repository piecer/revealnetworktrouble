cmake_minimum_required(VERSION 3.22.1)
project(checknetwork_trace LANGUAGES C)
set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)
option(CHECKNETWORK_HOST_TESTS "Build native and fresh-JVM host tests" OFF)
option(CHECKNETWORK_SANITIZERS "Instrument the native host test with ASan and UBSan" OFF)

add_library(checknetwork_trace SHARED trace_core.c trace_jni.c)
target_compile_options(checknetwork_trace PRIVATE -Wall -Wextra -Werror -fno-strict-aliasing -fvisibility=hidden)
target_link_options(checknetwork_trace PRIVATE -Wl,--no-undefined)
if(ANDROID)
    # Both 4-KB and 16-KB device page sizes; APK packaging is verified separately.
    target_link_options(checknetwork_trace PRIVATE -Wl,-z,max-page-size=16384)
else()
    find_package(Java 17 REQUIRED COMPONENTS Development Runtime)
    # CMake 3.22 FindJNI unconditionally requires jawt.h, absent from valid
    # headless JDKs. This library needs only JNI headers, not AWT or libjvm.
    if(DEFINED ENV{JAVA_HOME} AND NOT "$ENV{JAVA_HOME}" STREQUAL "")
        set(TRACE_JAVA_HOME "$ENV{JAVA_HOME}")
    else()
        get_filename_component(TRACE_JAVAC_REAL "${Java_JAVAC_EXECUTABLE}" REALPATH)
        get_filename_component(TRACE_JAVA_BIN "${TRACE_JAVAC_REAL}" DIRECTORY)
        get_filename_component(TRACE_JAVA_HOME "${TRACE_JAVA_BIN}" DIRECTORY)
    endif()
    find_path(TRACE_JNI_INCLUDE jni.h PATHS "${TRACE_JAVA_HOME}/include" NO_DEFAULT_PATH REQUIRED)
    find_path(TRACE_JNI_PLATFORM_INCLUDE jni_md.h PATHS "${TRACE_JAVA_HOME}/include/linux" NO_DEFAULT_PATH REQUIRED)
    target_include_directories(checknetwork_trace PRIVATE "${TRACE_JNI_INCLUDE}" "${TRACE_JNI_PLATFORM_INCLUDE}")
endif()

if(CHECKNETWORK_HOST_TESTS)
    if(ANDROID)
        message(FATAL_ERROR "CHECKNETWORK_HOST_TESTS requires a host toolchain")
    endif()
    enable_testing()
    find_package(Threads REQUIRED)
    find_package(Java 17 REQUIRED COMPONENTS Development Runtime)
    add_executable(trace_core_test trace_core.c tests/trace_core_test.c tests/trace_runtime_test.c)
    target_include_directories(trace_core_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR})
    target_compile_options(trace_core_test PRIVATE -Wall -Wextra -Werror -fno-strict-aliasing)
    target_link_libraries(trace_core_test PRIVATE Threads::Threads)
    target_link_options(trace_core_test PRIVATE
        -Wl,--wrap=send,--wrap=close,--wrap=setsockopt,--wrap=poll,--wrap=recvmsg)
    if(CHECKNETWORK_SANITIZERS)
        target_compile_options(trace_core_test PRIVATE -fsanitize=address,undefined -fno-omit-frame-pointer)
        target_link_options(trace_core_test PRIVATE -fsanitize=address,undefined)
    endif()
    add_test(NAME trace_core_test COMMAND trace_core_test)
    set_tests_properties(trace_core_test PROPERTIES TIMEOUT 20)

    set(JAVA_WRAPPER "${CMAKE_CURRENT_SOURCE_DIR}/../java/com/checknetwork/app/network/NativeTraceProbe.java")
    set(JAVA_SMOKE "${CMAKE_CURRENT_SOURCE_DIR}/tests/TraceJniSmoke.java")
    set(JAVA_CLASSES "${CMAKE_CURRENT_BINARY_DIR}/java-test-classes")
    set(JAVA_ADMISSION "${CMAKE_CURRENT_SOURCE_DIR}/tests/SuccessorAdmission.java")
    set(JAVA_POLICY "${CMAKE_CURRENT_SOURCE_DIR}/tests/SuccessorAdmissionTest.java")
    set(JAVA_CONTROL "${CMAKE_CURRENT_SOURCE_DIR}/tests/TraceSuccessorControl.java")
    set(JAVA_TEST_OUTPUTS "${JAVA_CLASSES}/TraceJniSmoke.class" "${JAVA_CLASSES}/SuccessorAdmission.class"
        "${JAVA_CLASSES}/SuccessorAdmissionTest.class" "${JAVA_CLASSES}/TraceSuccessorControl.class")
    add_custom_command(OUTPUT ${JAVA_TEST_OUTPUTS}
        COMMAND ${CMAKE_COMMAND} -E make_directory "${JAVA_CLASSES}"
        COMMAND ${Java_JAVAC_EXECUTABLE} --release 17 -d "${JAVA_CLASSES}"
            "${JAVA_WRAPPER}" "${JAVA_SMOKE}" "${JAVA_ADMISSION}" "${JAVA_POLICY}" "${JAVA_CONTROL}"
        DEPENDS "${JAVA_WRAPPER}" "${JAVA_SMOKE}" "${JAVA_ADMISSION}" "${JAVA_POLICY}" "${JAVA_CONTROL}"
        VERBATIM)
    add_custom_target(trace_jni_test_classes ALL DEPENDS ${JAVA_TEST_OUTPUTS})
    add_dependencies(trace_jni_test_classes checknetwork_trace)
    add_test(NAME trace_jni_loopback
        COMMAND ${Java_JAVA_EXECUTABLE} -Xcheck:jni "-Djava.library.path=$<TARGET_FILE_DIR:checknetwork_trace>"
            -cp "${JAVA_CLASSES}" TraceJniSmoke)
    add_test(NAME trace_jni_unavailable
        COMMAND ${Java_JAVA_EXECUTABLE} "-Djava.library.path=${CMAKE_CURRENT_BINARY_DIR}/no-native-library"
            -cp "${JAVA_CLASSES}" TraceJniSmoke unavailable)
    set_tests_properties(trace_jni_loopback trace_jni_unavailable PROPERTIES TIMEOUT 20)

    # Isolated test-only JNI library: exercise the production encoder and core
    # under a delayed setup without changing production hooks or sending traffic.
    add_library(trace_presend_test_jni SHARED trace_core.c trace_jni.c tests/trace_presend_jni_delay.c)
    target_include_directories(trace_presend_test_jni PRIVATE "${TRACE_JNI_INCLUDE}" "${TRACE_JNI_PLATFORM_INCLUDE}")
    target_compile_options(trace_presend_test_jni PRIVATE -Wall -Wextra -Werror -fno-strict-aliasing)
    target_link_options(trace_presend_test_jni PRIVATE -Wl,--no-undefined,--wrap=setsockopt,--wrap=send)
    set_target_properties(trace_presend_test_jni PROPERTIES OUTPUT_NAME checknetwork_trace
        LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/presend-test")
    add_test(NAME trace_jni_presend
        COMMAND ${Java_JAVA_EXECUTABLE} -Xcheck:jni "-Djava.library.path=$<TARGET_FILE_DIR:trace_presend_test_jni>"
            -cp "${JAVA_CLASSES}" TraceJniSmoke presend)
    set_tests_properties(trace_jni_presend PROPERTIES TIMEOUT 20)

    # Separate host-test library only; neither hooks nor fixture policy enter APKs.
    add_library(trace_successor_test_jni SHARED trace_core.c trace_jni.c tests/trace_successor_jni_control.c)
    target_include_directories(trace_successor_test_jni PRIVATE "${CMAKE_CURRENT_SOURCE_DIR}"
        "${TRACE_JNI_INCLUDE}" "${TRACE_JNI_PLATFORM_INCLUDE}")
    target_compile_options(trace_successor_test_jni PRIVATE -Wall -Wextra -Werror -fno-strict-aliasing)
    target_link_options(trace_successor_test_jni PRIVATE
        -Wl,--no-undefined,--wrap=trace_probe,--wrap=setsockopt,--wrap=send,--wrap=socket,--wrap=close)
    set_target_properties(trace_successor_test_jni PROPERTIES OUTPUT_NAME checknetwork_trace
        LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/successor-test")
    add_test(NAME trace_jni_successor_policy
        COMMAND ${Java_JAVA_EXECUTABLE} "-Djava.library.path=${CMAKE_CURRENT_BINARY_DIR}/no-native-library"
            -cp "${JAVA_CLASSES}" SuccessorAdmissionTest)
    add_test(NAME trace_jni_successor_delayed
        COMMAND ${Java_JAVA_EXECUTABLE} -Xcheck:jni "-Djava.library.path=$<TARGET_FILE_DIR:trace_successor_test_jni>"
            -cp "${JAVA_CLASSES}" TraceJniSmoke)
    foreach(mode recovery exhaustion)
        add_test(NAME trace_jni_successor_${mode}
            COMMAND ${Java_JAVA_EXECUTABLE} -Xcheck:jni "-Djava.library.path=$<TARGET_FILE_DIR:trace_successor_test_jni>"
                -cp "${JAVA_CLASSES}" TraceSuccessorControl ${mode})
    endforeach()
    set_tests_properties(trace_jni_successor_policy trace_jni_successor_delayed
        trace_jni_successor_recovery trace_jni_successor_exhaustion PROPERTIES TIMEOUT 20)
endif()
