package com.checknetwork.app.network;

import com.checknetwork.app.core.CheckCapabilities;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.util.Objects;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/** Bounded synchronous checks discovery transport. Calls are one-shot and externally cancellable. */
public final class CapabilitiesTransport {
    public static final int DEADLINE_MILLIS = 10_000;
    public static final int MAX_ERROR_BODY_BYTES = TransportResponseReader.MAX_ERROR_BODY_BYTES;
    private static final ReportTransport.Scheduler DEFAULT_SCHEDULER =
            TransportDeadlines.scheduler("capabilities-transport-deadline");

    private final ApiConnectionConfig config;
    private final ReportTransport.ConnectionFactory connections;
    private final ReportTransport.Clock clock;
    private final ReportTransport.Scheduler scheduler;
    private final OperationDeadline operationDeadline;

    public CapabilitiesTransport(ApiConnectionConfig config) {
        this(config, url -> (HttpURLConnection) url.openConnection(), TransportDeadlines.SYSTEM_CLOCK, DEFAULT_SCHEDULER);
    }

    public CapabilitiesTransport(ApiConnectionConfig config, ReportTransport.Clock clock,
            OperationDeadline operationDeadline) {
        this(config, url -> (HttpURLConnection) url.openConnection(), clock, DEFAULT_SCHEDULER, operationDeadline);
    }

    public CapabilitiesTransport(ApiConnectionConfig config, ReportTransport.ConnectionFactory connections,
            ReportTransport.Clock clock, ReportTransport.Scheduler scheduler) {
        this(config, connections, clock, scheduler, null, true);
    }

    public CapabilitiesTransport(ApiConnectionConfig config, ReportTransport.ConnectionFactory connections,
            ReportTransport.Clock clock, ReportTransport.Scheduler scheduler,
            OperationDeadline operationDeadline) {
        this(config, connections, clock, scheduler,
                Objects.requireNonNull(operationDeadline, "operationDeadline"), false);
    }

    private CapabilitiesTransport(ApiConnectionConfig config,
            ReportTransport.ConnectionFactory connections, ReportTransport.Clock clock,
            ReportTransport.Scheduler scheduler, OperationDeadline operationDeadline,
            boolean standalone) {
        this.config = Objects.requireNonNull(config, "config");
        this.connections = Objects.requireNonNull(connections, "connections");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.scheduler = Objects.requireNonNull(scheduler, "scheduler");
        this.operationDeadline = operationDeadline;
        if (!standalone && operationDeadline.clock() != clock)
            throw new IllegalArgumentException("operation deadline must use the transport clock");
    }

    public Call newCall() { return new Call(); }

    public final class Call {
        private enum Terminal { ACTIVE, SUCCESS, TIMEOUT, CANCELLED }
        private final AtomicReference<Terminal> terminal = new AtomicReference<>(Terminal.ACTIVE);
        private final AtomicReference<HttpURLConnection> connection = new AtomicReference<>();
        private final AtomicBoolean disconnected = new AtomicBoolean();
        private final AtomicBoolean started = new AtomicBoolean();
        private final AtomicLong remainingCeilingMillis = new AtomicLong(DEADLINE_MILLIS);

        public void cancel() { stop(Terminal.CANCELLED); }

        public CheckCapabilities execute() throws TransportException {
            if (!started.compareAndSet(false, true)) throw TransportException.of(TransportException.Kind.INVALID_RESPONSE);
            throwIfTerminal();
            long startedNanos = clock.nanoTime();
            ReportTransport.Scheduled deadline = null;
            try {
                long remainingMillis = remainingDeadlineOrThrow(startedNanos);
                deadline = scheduler.schedule(() -> stop(Terminal.TIMEOUT), remainingMillis);
                remainingDeadlineOrThrow(startedNanos);
                HttpURLConnection opened = connections.open(config.checksEndpoint().toURL());
                connection.set(opened);
                if (terminal.get() != Terminal.ACTIVE) disconnectOnce();
                int socketTimeoutMillis = ReportTransport.toSocketTimeoutMillis(
                        remainingDeadlineOrThrow(startedNanos));
                configure(opened, socketTimeoutMillis);
                remainingDeadlineOrThrow(startedNanos);
                int status = opened.getResponseCode();
                throwIfStoppedOrExpired(startedNanos);
                String json = TransportResponseReader.read(opened, status, CheckCapabilities.MAX_JSON_BYTES,
                        clock, () -> remainingDeadlineOrThrow(startedNanos));
                final CheckCapabilities capabilities;
                try { capabilities = CheckCapabilities.parse(json); }
                catch (RuntimeException malformed) { throw TransportException.of(TransportException.Kind.INVALID_RESPONSE); }
                throwIfStoppedOrExpired(startedNanos);
                if (!terminal.compareAndSet(Terminal.ACTIVE, Terminal.SUCCESS)) throwIfTerminal();
                return capabilities;
            } catch (TransportException expected) {
                throw winnerOr(expected, startedNanos);
            } catch (SocketTimeoutException timeout) {
                throw winnerOr(TransportException.of(TransportException.Kind.TIMEOUT), startedNanos);
            } catch (IOException network) {
                throw winnerOr(TransportException.of(TransportException.Kind.NETWORK), startedNanos);
            } finally {
                TransportDeadlines.cancel(deadline);
                disconnectOnce();
            }
        }

        private void configure(HttpURLConnection opened, int remainingMillis) throws IOException {
            opened.setConnectTimeout(remainingMillis);
            opened.setReadTimeout(remainingMillis);
            opened.setInstanceFollowRedirects(false);
            opened.setRequestMethod("GET");
            opened.setDoOutput(false);
            opened.setRequestProperty("Accept", "application/json");
            config.authorizationHeader().ifPresent(value -> opened.setRequestProperty("Authorization", value));
        }

        private long remainingDeadlineOrThrow(long start) throws TransportException {
            long remaining = remainingDeadlineMillis(start);
            if (remaining == 0L && terminal.compareAndSet(Terminal.ACTIVE, Terminal.TIMEOUT)) disconnectOnce();
            throwIfTerminal();
            return remaining;
        }

        private long remainingDeadlineMillis(long start) {
            long measured = ReportTransport.boundedDeadlineMillis(start, DEADLINE_MILLIS, clock.nanoTime());
            final long effective = operationDeadline == null ? measured
                    : Math.min(measured, operationDeadline.remainingMillis());
            return remainingCeilingMillis.updateAndGet(previous -> Math.min(previous, effective));
        }

        private void throwIfStoppedOrExpired(long start) throws TransportException {
            remainingDeadlineOrThrow(start);
        }

        private void throwIfTerminal() throws TransportException {
            Terminal state = terminal.get();
            if (state == Terminal.TIMEOUT) throw TransportException.of(TransportException.Kind.TIMEOUT);
            if (state == Terminal.CANCELLED) throw TransportException.of(TransportException.Kind.CANCELLED);
        }

        private TransportException winnerOr(TransportException fallback, long start) {
            if (remainingDeadlineMillis(start) == 0L
                    && terminal.compareAndSet(Terminal.ACTIVE, Terminal.TIMEOUT)) disconnectOnce();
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
}
