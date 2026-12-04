package com.checknetwork.app;

import androidx.annotation.StringRes;

import com.checknetwork.app.core.Report;

/** Fixed overview copy: only a validated finding code can select the text. */
public final class ReportFindingCopy {
    private ReportFindingCopy() {}

    @StringRes
    public static int observation(Report.FindingCode code) {
        return switch (code) {
            case CHECKER_CAPACITY_UNAVAILABLE -> R.string.report_finding_checker_capacity_unavailable;
            case CHECKER_PANIC -> R.string.report_finding_checker_panic;
            case DNS_RESOLUTION_FAILED -> R.string.report_finding_dns_resolution_failed;
            case ENDPOINT_CONNECT_FAILED -> R.string.report_finding_endpoint_connect_failed;
            case EXECUTION_CANCELLED -> R.string.report_finding_execution_cancelled;
            case EXECUTION_TIMEOUT -> R.string.report_finding_execution_timeout;
            case HTTP_SLOW_SERVER_RESPONSE -> R.string.report_finding_http_slow_server_response;
            case HTTP_UNEXPECTED_STATUS -> R.string.report_finding_http_unexpected_status;
            case INTERMITTENT_CONNECTIVITY -> R.string.report_finding_intermittent_connectivity;
            case INVALID_TARGET -> R.string.report_finding_invalid_target;
            case LOCAL_RESOLVER_DIVERGENCE -> R.string.report_finding_local_resolver_divergence;
            case SERVICE_GREETING_UNVERIFIED -> R.string.report_finding_service_greeting_unverified;
            case TARGET_POLICY_BLOCKED -> R.string.report_finding_target_policy_blocked;
            case TLS_CERTIFICATE_EXPIRED -> R.string.report_finding_tls_certificate_expired;
            case TLS_CERTIFICATE_EXPIRING -> R.string.report_finding_tls_certificate_expiring;
            case TLS_CERTIFICATE_NOT_YET_VALID -> R.string.report_finding_tls_certificate_not_yet_valid;
            case TLS_DOWNGRADE -> R.string.report_finding_tls_downgrade;
            case TLS_HANDSHAKE_FAILED -> R.string.report_finding_tls_handshake_failed;
            case TLS_HOSTNAME_MISMATCH -> R.string.report_finding_tls_hostname_mismatch;
            case TLS_UNTRUSTED -> R.string.report_finding_tls_untrusted;
            case TRACEROUTE_EXECUTION_FAILED -> R.string.report_finding_traceroute_execution_failed;
            case TRACEROUTE_PARTIAL_REACHABILITY -> R.string.report_finding_traceroute_partial_reachability;
            case TRACEROUTE_PATH_DEGRADED -> R.string.report_finding_traceroute_path_degraded;
            case TRACEROUTE_PATH_UNSTABLE -> R.string.report_finding_traceroute_path_unstable;
            case TRACEROUTE_UNAVAILABLE -> R.string.report_finding_traceroute_unavailable;
            case TRACEROUTE_UNREACHABLE -> R.string.report_finding_traceroute_unreachable;
        };
    }

    @StringRes
    public static int nextCheck(Report.FindingCode code) {
        return switch (code) {
            case CHECKER_CAPACITY_UNAVAILABLE -> R.string.report_action_checker_capacity_unavailable;
            case CHECKER_PANIC -> R.string.report_action_checker_panic;
            case DNS_RESOLUTION_FAILED -> R.string.report_action_dns_resolution_failed;
            case ENDPOINT_CONNECT_FAILED -> R.string.report_action_endpoint_connect_failed;
            case EXECUTION_CANCELLED -> R.string.report_action_execution_cancelled;
            case EXECUTION_TIMEOUT -> R.string.report_action_execution_timeout;
            case HTTP_SLOW_SERVER_RESPONSE -> R.string.report_action_http_slow_server_response;
            case HTTP_UNEXPECTED_STATUS -> R.string.report_action_http_unexpected_status;
            case INTERMITTENT_CONNECTIVITY -> R.string.report_action_intermittent_connectivity;
            case INVALID_TARGET -> R.string.report_action_invalid_target;
            case LOCAL_RESOLVER_DIVERGENCE -> R.string.report_action_local_resolver_divergence;
            case SERVICE_GREETING_UNVERIFIED -> R.string.report_action_service_greeting_unverified;
            case TARGET_POLICY_BLOCKED -> R.string.report_action_target_policy_blocked;
            case TLS_CERTIFICATE_EXPIRED -> R.string.report_action_tls_certificate_expired;
            case TLS_CERTIFICATE_EXPIRING -> R.string.report_action_tls_certificate_expiring;
            case TLS_CERTIFICATE_NOT_YET_VALID -> R.string.report_action_tls_certificate_not_yet_valid;
            case TLS_DOWNGRADE -> R.string.report_action_tls_downgrade;
            case TLS_HANDSHAKE_FAILED -> R.string.report_action_tls_handshake_failed;
            case TLS_HOSTNAME_MISMATCH -> R.string.report_action_tls_hostname_mismatch;
            case TLS_UNTRUSTED -> R.string.report_action_tls_untrusted;
            case TRACEROUTE_EXECUTION_FAILED -> R.string.report_action_traceroute_execution_failed;
            case TRACEROUTE_PARTIAL_REACHABILITY -> R.string.report_action_traceroute_partial_reachability;
            case TRACEROUTE_PATH_DEGRADED -> R.string.report_action_traceroute_path_degraded;
            case TRACEROUTE_PATH_UNSTABLE -> R.string.report_action_traceroute_path_unstable;
            case TRACEROUTE_UNAVAILABLE -> R.string.report_action_traceroute_unavailable;
            case TRACEROUTE_UNREACHABLE -> R.string.report_action_traceroute_unreachable;
        };
    }
}
