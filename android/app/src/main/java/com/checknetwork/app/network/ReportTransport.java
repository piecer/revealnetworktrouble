package com.checknetwork.app.network;

import com.checknetwork.app.core.CheckKind;
import com.checknetwork.app.core.ContractLimits;
import com.checknetwork.app.core.Report;
import com.checknetwork.app.core.ReportParser;
import com.checknetwork.app.core.ReportRequest;
import com.checknetwork.app.core.TargetInput;
import java.io.IOException;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/** Bounded synchronous report transport. A Call may be executed once and cancelled from another thread. */
public final class ReportTransport {
    public static final int MAX_ERROR_BODY_BYTES = TransportResponseReader.MAX_ERROR_BODY_BYTES;
    public static final long DEADLINE_GRACE_MILLIS = 15_000L;
    public static final long MAX_DEADLINE_MILLIS = 315_000L;

    private static final Scheduler DEFAULT_SCHEDULER =
            TransportDeadlines.scheduler("report-transport-deadline");

    public interface ConnectionFactory { HttpURLConnection open(URL url) throws IOException; }
    public interface Clock extends OperationDeadline.Clock { Instant now(); }
    public interface Scheduler { Scheduled schedule(Runnable task, long delayMillis); }
    public interface Scheduled { void cancel(); }

    private final ApiConnectionConfig config;
    private final ConnectionFactory connections;
    private final Clock clock;
    private final Scheduler scheduler;
    private final OperationDeadline operationDeadline;

    public ReportTransport(ApiConnectionConfig config) {
        this(config, url -> (HttpURLConnection) url.openConnection(), TransportDeadlines.SYSTEM_CLOCK, DEFAULT_SCHEDULER);
    }

    public ReportTransport(ApiConnectionConfig config, Clock clock,
            OperationDeadline operationDeadline) {
        this(config, url -> (HttpURLConnection) url.openConnection(), clock, DEFAULT_SCHEDULER, operationDeadline);
    }

    public ReportTransport(ApiConnectionConfig config, ConnectionFactory connections, Clock clock, Scheduler scheduler) {
        this(config, connections, clock, scheduler, null, true);
    }

    public ReportTransport(ApiConnectionConfig config, ConnectionFactory connections, Clock clock,
            Scheduler scheduler, OperationDeadline operationDeadline) {
        this(config, connections, clock, scheduler,
                Objects.requireNonNull(operationDeadline, "operationDeadline"), false);
    }

    private ReportTransport(ApiConnectionConfig config, ConnectionFactory connections, Clock clock,
            Scheduler scheduler, OperationDeadline operationDeadline, boolean standalone) {
        this.config = Objects.requireNonNull(config, "config");
        this.connections = Objects.requireNonNull(connections, "connections");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.scheduler = Objects.requireNonNull(scheduler, "scheduler");
        this.operationDeadline = operationDeadline;
        if (!standalone && operationDeadline.clock() != clock)
            throw new IllegalArgumentException("operation deadline must use the transport clock");
    }

    public Call newCall(ReportRequest request) {
        return new Call(Objects.requireNonNull(request, "request"));
    }

    /** Parallel server work is bounded by the longest target, with traceroute attempts multiplying its timeout. */
    public static long deadlineMillis(ReportRequest request) {
        Objects.requireNonNull(request, "request");
        long longest = request.timeoutMs();
        int visited = 0;
        for (TargetInput target : request.targets()) {
            if (++visited > ContractLimits.MAX_TARGETS) return MAX_DEADLINE_MILLIS;
            if (target.kind() != CheckKind.TRACEROUTE) continue;
            int attempts = target.attempts() == null ? ContractLimits.DEFAULT_TRACEROUTE_ATTEMPTS : target.attempts();
            try {
                longest = Math.max(longest, Math.multiplyExact((long) request.timeoutMs(), (long) attempts));
            } catch (ArithmeticException overflow) {
                return MAX_DEADLINE_MILLIS;
            }
        }
        try {
            return Math.min(MAX_DEADLINE_MILLIS, Math.addExact(longest, DEADLINE_GRACE_MILLIS));
        } catch (ArithmeticException overflow) {
            return MAX_DEADLINE_MILLIS;
        }
    }

    /** Returns the unspent, capped deadline without extending it when a monotonic clock regresses. */
    static long boundedDeadlineMillis(long startedNanos, long budgetMillis, long nowNanos) {
        long boundedBudget = Math.max(0L, Math.min(MAX_DEADLINE_MILLIS, budgetMillis));
        if (boundedBudget == 0L || nowNanos == startedNanos) return boundedBudget;
        long elapsedNanos = nowNanos - startedNanos;
        if (elapsedNanos < 0L) return nowNanos < startedNanos ? boundedBudget : 0L;
        long budgetNanos = TimeUnit.MILLISECONDS.toNanos(boundedBudget);
        if (elapsedNanos >= budgetNanos) return 0L;
        long remainingNanos = budgetNanos - elapsedNanos;
        return Math.min(boundedBudget, 1L + (remainingNanos - 1L) / 1_000_000L);
    }

    static int toSocketTimeoutMillis(long remainingMillis) {
        return (int) Math.max(1L, Math.min(Math.min(MAX_DEADLINE_MILLIS, Integer.MAX_VALUE), remainingMillis));
    }

    public final class Call {
        private enum Terminal { ACTIVE, SUCCESS, TIMEOUT, CANCELLED }

        private final ReportRequest request;
        private final AtomicReference<Terminal> terminal = new AtomicReference<>(Terminal.ACTIVE);
        private final AtomicReference<HttpURLConnection> connection = new AtomicReference<>();
        private final AtomicBoolean disconnected = new AtomicBoolean();
        private final AtomicBoolean started = new AtomicBoolean();
        private final AtomicReference<Long> remainingCeilingMillis = new AtomicReference<>(MAX_DEADLINE_MILLIS);

        private Call(ReportRequest request) { this.request = request; }

        public void cancel() { stop(Terminal.CANCELLED); }

        public Response execute() throws TransportException {
            if (!started.compareAndSet(false, true)) throw TransportException.of(TransportException.Kind.INVALID_RESPONSE);
            long startedNanos = clock.nanoTime();
            long budgetMillis = deadlineMillis(request);
            throwIfTerminal();
            remainingDeadlineOrThrow(startedNanos, budgetMillis);
            byte[] requestBytes = request.toJson().getBytes(StandardCharsets.UTF_8);
            if (requestBytes.length > ContractLimits.MAX_TRANSPORT_BYTES) throw TransportException.of(TransportException.Kind.RESPONSE_TOO_LARGE);
            throwIfTerminal();

            Scheduled deadline = null;
            try {
                remainingDeadlineOrThrow(startedNanos, budgetMillis);
                HttpURLConnection opened = connections.open(new URL(config.reportsEndpoint().toASCIIString() + "?geo_details=1"));
                connection.set(opened);
                if (terminal.get() != Terminal.ACTIVE) disconnectOnce();
                long remainingMillis = remainingDeadlineOrThrow(startedNanos, budgetMillis);
                deadline = scheduler.schedule(() -> stop(Terminal.TIMEOUT), remainingMillis);
                throwIfTerminal();
                int socketTimeoutMillis = toSocketTimeoutMillis(remainingDeadlineOrThrow(startedNanos, budgetMillis));
                configure(opened, requestBytes.length, socketTimeoutMillis);
                remainingDeadlineOrThrow(startedNanos, budgetMillis);
                OutputStream output = opened.getOutputStream();
                remainingDeadlineOrThrow(startedNanos, budgetMillis);
                output.write(requestBytes);
                remainingDeadlineOrThrow(startedNanos, budgetMillis);
                output.close();
                throwIfStoppedOrExpired(startedNanos, budgetMillis);

                remainingDeadlineOrThrow(startedNanos, budgetMillis);
                int status = opened.getResponseCode();
                throwIfStoppedOrExpired(startedNanos, budgetMillis);
                String raw = TransportResponseReader.read(opened, status, ContractLimits.MAX_TRANSPORT_BYTES,
                        clock, () -> remainingDeadlineOrThrow(startedNanos, budgetMillis));
                final Report report;
                try { report = ReportParser.parse(raw); }
                catch (RuntimeException malformed) { throw TransportException.of(TransportException.Kind.INVALID_RESPONSE); }
                throwIfStoppedOrExpired(startedNanos, budgetMillis);
                if (!terminal.compareAndSet(Terminal.ACTIVE, Terminal.SUCCESS)) throwIfTerminal();
                return new Response(raw, report);
            } catch (TransportException expected) {
                throw winnerOr(expected, startedNanos, budgetMillis);
            } catch (SocketTimeoutException timeout) {
                throw winnerOr(TransportException.of(TransportException.Kind.TIMEOUT), startedNanos, budgetMillis);
            } catch (IOException network) {
                throw winnerOr(TransportException.of(TransportException.Kind.NETWORK), startedNanos, budgetMillis);
            } finally {
                TransportDeadlines.cancel(deadline);
                disconnectOnce();
            }
        }

        private void configure(HttpURLConnection opened, int requestLength, int remainingMillis) throws IOException {
            opened.setConnectTimeout(remainingMillis);
            opened.setReadTimeout(remainingMillis);
            opened.setInstanceFollowRedirects(false);
            opened.setRequestMethod("POST");
            opened.setDoOutput(true);
            opened.setFixedLengthStreamingMode(requestLength);
            opened.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            opened.setRequestProperty("Accept", "application/json");
            config.authorizationHeader().ifPresent(value -> opened.setRequestProperty("Authorization", value));
        }

        private long remainingDeadlineOrThrow(long start, long budgetMillis) throws TransportException {
            long measured = boundedDeadlineMillis(start, budgetMillis, clock.nanoTime());
            final long effective = operationDeadline == null ? measured
                    : Math.min(measured, operationDeadline.remainingMillis());
            long remaining = remainingCeilingMillis.updateAndGet(previous -> Math.min(previous, effective));
            if (remaining == 0L && terminal.compareAndSet(Terminal.ACTIVE, Terminal.TIMEOUT)) disconnectOnce();
            throwIfTerminal();
            return remaining;
        }

        private void throwIfStoppedOrExpired(long start, long budgetMillis) throws TransportException {
            remainingDeadlineOrThrow(start, budgetMillis);
        }

        private void throwIfTerminal() throws TransportException {
            Terminal state = terminal.get();
            if (state == Terminal.TIMEOUT) throw TransportException.of(TransportException.Kind.TIMEOUT);
            if (state == Terminal.CANCELLED) throw TransportException.of(TransportException.Kind.CANCELLED);
        }

        private TransportException winnerOr(TransportException fallback, long start, long budgetMillis) {
            long remaining = boundedDeadlineMillis(start, budgetMillis, clock.nanoTime());
            if (operationDeadline != null)
                remaining = Math.min(remaining, operationDeadline.remainingMillis());
            if (remaining == 0L && terminal.compareAndSet(Terminal.ACTIVE, Terminal.TIMEOUT)) disconnectOnce();
            Terminal state = terminal.get();
            if (state == Terminal.CANCELLED) return TransportException.of(TransportException.Kind.CANCELLED);
            if (state == Terminal.TIMEOUT) return TransportException.of(TransportException.Kind.TIMEOUT);
            return fallback;
        }

        private void stop(Terminal reason) {
            if (terminal.compareAndSet(Terminal.ACTIVE, reason)) disconnectOnce();
        }

        private void disconnectOnce() {
            HttpURLConnection current = connection.get();
            if (current == null || !disconnected.compareAndSet(false, true)) return;
            try { current.disconnect(); }
            catch (RuntimeException ignored) { }
        }
    }

    public static final class Response {
        private final String rawJson;
        private final Report report;
        private Response(String rawJson, Report report) { this.rawJson = rawJson; this.report = report; }
        public String rawJson() { return rawJson; }
        public Report report() { return report; }
        @Override public String toString() { return "Response{reportId='" + report.id() + "', bytes=" + rawJson.getBytes(StandardCharsets.UTF_8).length + "}"; }
    }
}
