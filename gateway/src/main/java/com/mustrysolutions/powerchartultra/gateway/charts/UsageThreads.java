package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;

/**
 * The threads the open counts of the chart lists are read on ({@link #THREADS}, a queue of {@link #QUEUE}),
 * the gateway hook's own pool, shut down with the module: so a list waits for its counts
 * {@link ChartList#USAGE_BUDGET_MS} at most whatever holds them (its turn, a connection the pool is slow to
 * give, the chart table's ownership read, a statement), and a read past that budget is left to end on its
 * own (its statements stop at their timeout). One database has at most one read on them at a time (queued
 * or running, by {@link ChartOpens#countingLane}: the database a chart table was reached on, its connection's
 * URL, catalog and schema, as the counting threads take turns): a further read of it, of any chart table
 * there, is refused at once, never waited for, so one slow chart database holds one of these threads at most
 * and one work thread waiting for it, and never takes those of every other configuration's lists; a list
 * refused so goes without counts this time. The databases with a read on them are a set ({@link #busy}): a
 * read adds its database or is refused, and takes it out when it ends, ran, failed or was never queued.
 */
public final class UsageThreads {

    /** Threads that read open counts, over the gateway. */
    public static final int THREADS = 2;
    /** Reads that wait for them, over the gateway; past it a list goes without counts. */
    public static final int QUEUE = 16;

    private final ExecutorService executor;
    /** The databases with a read queued or running on these threads. */
    private final Set<String> busy = ConcurrentHashMap.newKeySet();

    /** On {@code executor}, which its owner shuts down. */
    public UsageThreads(ExecutorService executor) {
        this.executor = executor;
    }

    /**
     * {@code read} of counts in database {@code database} ({@link ChartOpens#countingLane}) on these threads
     * when no other read of that database is on them. Throws {@link RejectedExecutionException} when one is
     * (never waited for: the caller's thread is a shared work thread) or the queue is full. The database is
     * free again when the read ends, whether it ran, failed or was never queued.
     */
    <T> Future<T> submit(String database, Callable<T> read) {
        if (!busy.add(database)) {
            throw new RejectedExecutionException("The open counts of this chart database are being read already.");
        }
        boolean queued = false;
        try {
            Future<T> f = executor.submit(() -> {
                try {
                    return read.call();
                } finally {
                    busy.remove(database);
                }
            });
            queued = true;
            return f;
        } finally {
            if (!queued) {
                busy.remove(database);
            }
        }
    }

    /** Whether a read of {@code database} is on the threads (tests). */
    boolean busy(String database) {
        return busy.contains(database);
    }

    /** How many databases have a read on the threads (tests). */
    int databases() {
        return busy.size();
    }

    /** Threads of their own for tests, made once a test asks for them. */
    static UsageThreads forTests() {
        return ForTests.THREADS;
    }

    private static final class ForTests {
        static final UsageThreads THREADS = new UsageThreads(Executors.newFixedThreadPool(THREADS_FOR_TESTS, r -> {
            Thread t = new Thread(r, "PowerChartUltra-open-counts-test");
            t.setDaemon(true);
            return t;
        }));
    }

    private static final int THREADS_FOR_TESTS = 4;
}
