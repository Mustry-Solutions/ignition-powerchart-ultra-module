package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The threads the open counts of the chart lists are read on ({@link #THREADS}, a queue of {@link #QUEUE}),
 * the gateway hook's own pool, shut down with the module: so a list waits for its counts
 * {@link ChartList#USAGE_BUDGET_MS} at most whatever holds them (a connection the pool is slow to give, the
 * chart table's ownership read, a statement), and a read past that budget is left to end on its own (its
 * statements stop at their timeout). One chart table holds at most {@link #PER_TABLE} of them at a time
 * (running or waiting, by {@link ChartOpens#usageTable}): a further read of it is refused at once, so one
 * slow chart database never takes the threads of every other configuration's lists.
 */
public final class UsageThreads {

    /** Threads that read open counts, over the gateway. */
    public static final int THREADS = 2;
    /** Reads that wait for them, over the gateway; past it a list goes without counts. */
    public static final int QUEUE = 16;
    /** Reads of one chart table's counts at a time, running or waiting. */
    static final int PER_TABLE = 1;

    private final ExecutorService executor;
    private final Map<String, AtomicInteger> taken = new ConcurrentHashMap<>();

    /** On {@code executor}, which its owner shuts down. */
    public UsageThreads(ExecutorService executor) {
        this.executor = executor;
    }

    /**
     * {@code read} of {@code table}'s counts on these threads. Throws {@link RejectedExecutionException}
     * when the table already holds its {@link #PER_TABLE} or the queue is full.
     */
    <T> Future<T> submit(String table, Callable<T> read) {
        AtomicInteger n = taken.computeIfAbsent(table, k -> new AtomicInteger());
        if (n.incrementAndGet() > PER_TABLE) {
            release(table, n);
            throw new RejectedExecutionException("The open counts of " + table + " are being read already.");
        }
        try {
            return executor.submit(() -> {
                try {
                    return read.call();
                } finally {
                    release(table, n);
                }
            });
        } catch (RuntimeException e) {
            release(table, n);
            throw e;
        }
    }

    private void release(String table, AtomicInteger n) {
        if (n.decrementAndGet() <= 0) {
            taken.remove(table, n);
        }
    }

    /** How many reads of {@code table} are running or waiting (tests). */
    int taken(String table) {
        AtomicInteger n = taken.get(table);
        return n == null ? 0 : n.get();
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
