package com.checknetwork.app.network;

import java.time.Instant;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

final class TransportDeadlines {
    private TransportDeadlines() { }

    static final ReportTransport.Clock SYSTEM_CLOCK = new ReportTransport.Clock() {
        @Override public long nanoTime() { return System.nanoTime(); }
        @Override public Instant now() { return Instant.now(); }
    };

    // Each transport keeps an independent scheduler and its original thread name.
    static ReportTransport.Scheduler scheduler(String name) {
        ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor(task -> {
            Thread thread = new Thread(task, name);
            thread.setDaemon(true);
            return thread;
        });
        return (task, delay) -> {
            ScheduledFuture<?> future = executor.schedule(task, delay, TimeUnit.MILLISECONDS);
            return () -> future.cancel(false);
        };
    }

    static void cancel(ReportTransport.Scheduled deadline) {
        if (deadline == null) return;
        try { deadline.cancel(); }
        catch (RuntimeException ignored) { }
    }
}
