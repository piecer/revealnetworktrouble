#ifndef CHECKNETWORK_TRACE_CORE_H
#define CHECKNETWORK_TRACE_CORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <sys/socket.h>

#define TRACE_NONCE_BYTES 16
#define TRACE_BUFFER_BYTES 512
#define TRACE_MAX_TTL 30
#define TRACE_MAX_TIMEOUT_MS 1000
#define TRACE_MAX_REJECTED 8
#define TRACE_POLL_SLICE_MS 50

typedef enum {
    TRACE_HOP, TRACE_REACHED, TRACE_UNREACHABLE, TRACE_TIMEOUT, TRACE_CANCELLED,
    TRACE_INVALID, TRACE_UNSUPPORTED, TRACE_LOCAL_ERROR, TRACE_REJECTED_LIMIT,
    /* Deadline expired before send; no network silence was observed.
     * Append only: these ordinals cross the JNI seam. */
    TRACE_NOT_SENT
} trace_status;
typedef enum { TRACE_NONE, TRACE_KERNEL_TUPLE, TRACE_NONCE } trace_correlation;
typedef struct {
    trace_status status;
    char address[46];
    uint32_t scope_id;
    int64_t rtt_nanos;
    int error_number, origin, type, code;
    trace_correlation correlation;
    int quoted_bytes;
} trace_observation;
typedef bool (*trace_cancel_fn)(void *context);

typedef struct {
    struct sockaddr_storage destination;
    uint8_t nonce[TRACE_NONCE_BYTES];
} trace_expectation;

/* False means reject the record. No output from rejected records is published.
 * Zero payload length is a valid minimum UDP quotation, not EOF. */
bool trace_decode_record(const struct msghdr *message, ssize_t payload_length,
                         const uint8_t *payload, const trace_expectation *expected,
                         trace_observation *result);

/* Synchronous, one datagram/socket, numeric bytes only. Caller never owns an fd.
 * The nonblocking cancellation callback runs on this same worker thread. */
trace_observation trace_probe(const uint8_t *address, size_t address_length,
                              int port, int ttl, int timeout_ms,
                              trace_cancel_fn cancelled, void *context);
#endif
