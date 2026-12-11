package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.Semaphore;

/**
 * The threads the open counts of the chart lists are read on ({@link #THREADS}, a queue of {@link #QUEUE}),
 * the gateway hook's own pool, shut down with the module: so a list waits for its counts
 * {@link ChartList#USAGE_BUDGET_MS} at most whatever holds them (its turn, a connection the pool is slow to
 * give, the chart table's ownership read, a statement), and a read past that budget is left to end on its
 * own (its statements stop at their timeout). One database holds at most {@link #PER_DATABASE} of them at a
 * time (queued or running on the threads, by {@link ChartOpens#countingLane}: the database a chart table was
 * reached on, its connection's URL, catalog and schema, as the counting threads take turns): a further read
 * of it, of any chart table there, is refused at once, never waited for, so one slow chart database holds one
 * of these threads at most and one work thread waiting for it, and never takes those of every other
 * configuration's lists; a list refused so goes without counts this time. A turn is a
 * semaphore per database kept while any read holds or waits for it and dropped with the last
 * ({@link Turn#users}), so none is left behind nor two kept for one database.
 */
public final class UsageThreads {

    /** Threads that read open counts, over the gateway. */
    public static final int THREADS = 2;
    /** Reads that wait for them, over the gateway; past it a list goes without counts. */
    public static final int QUEUE = 16;
    /** Reads of one database's counts on the threads at a time, queued or running there. */
    static final int PER_DATABASE = 1;

    private final ExecutorService executor;
    /** Each database's turn while any read holds or waits for it. */
    private final Map<String, Turn> turns = new ConcurrentHashMap<>();

    /** One database's turn: its permits, and how many reads hold or wait for it (changed only in the map's compute). */
    private static final class Turn {
        final Semaphore permits = new Semaphore(PER_DATABASE);
        int users;
    }

    /** On {@code executor}, which its owner shuts down. */
    public UsageThreads(ExecutorService executor) {
        this.executor = executor;
    }

    /**
     * {@code read} of counts in database {@code table} ({@link ChartOpens#countingLane}) on these threads when
     * it is that database's turn now. Throws {@link RejectedExecutionException} when another read of that
     * database holds its turn (never waited for: the caller's thread is a shared work thread) or the queue is
     * full. The turn is given back when the read ends, whether it ran, failed or was never queued.
     */
    <T> Future<T> submit(String table, Callable<T> read) {
        Turn turn = turns.compute(table, (k, t) -> {
            Turn held = t == null ? new Turn() : t;
            held.users++;
            return held;
        });
        boolean acquired = false;
        boolean queued = false;
        try {
            acquired = turn.permits.tryAcquire();
            if (!acquired) {
                throw new RejectedExecutionException("The open counts of this chart database are being read already.");
            }
            Future<T> f = executor.submit(() -> {
                try {
                    return read.call();
                } finally {
                    leave(table, turn, true);
                }
            });
            queued = true;
            return f;
        } finally {
            if (!queued) {
                leave(table, turn, acquired);
            }
        }
    }

    /** A read done with {@code table}'s turn: its permit given back when it held one, the turn dropped with its last user. */
    private void leave(String table, Turn turn, boolean held) {
        if (held) {
            turn.permits.release();
        }
        turns.computeIfPresent(table, (k, t) -> {
            if (t != turn) {
                return t;
            }
            t.users--;
            return t.users <= 0 ? null : t;
        });
    }

    /** How many reads of {@code table} hold or wait for its turn (tests). */
    int users(String table) {
        Turn t = turns.get(table);
        return t == null ? 0 : t.users;
    }

    /** How many tables have a turn kept (tests). */
    int tables() {
        return turns.size();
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
