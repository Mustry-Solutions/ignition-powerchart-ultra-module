package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/**
 * The threads the open counts of the chart lists are read on ({@link #THREADS}, a queue of {@link #QUEUE}),
 * the gateway hook's own pool, shut down with the module: so a list waits for its counts
 * {@link ChartList#USAGE_BUDGET_MS} at most whatever holds them (its turn, a connection the pool is slow to
 * give, the chart table's ownership read, a statement), and a read past that budget is left to end on its
 * own (its statements stop at their timeout). One database has at most one read on them at a time (queued
 * or running, by {@link ChartOpens#countingLane}: the database a chart table was reached on, its connection's
 * URL, catalog and schema, as the counting threads take turns): a further read of it, of any chart table
 * there, is refused ({@link #submit}), so one slow chart database holds one of these threads at most and one
 * work thread waiting for it, and never takes those of every other configuration's lists. A list's counts and
 * a chart's weeks are refused at once and go without counts this time (the browser asks again soon); the
 * clean-up list and a delete from it, which have seconds to spare, ask again {@link #CLEAN_UP_WAITS} times
 * {@link #TURN_WAIT_MS} apart before they are refused. The databases with a read on them are a set
 * ({@link #busy}): a read adds its database or is refused, and takes it out when it ends, ran, failed or was
 * never queued. Every read is made through {@link #inTurn}: its budget, its step and how long it waits for
 * its turn. A store's check of its tables that a clean-up found not ready ({@link #whenFree}) is one more read
 * of its database: it waits for that database's turn (the clean-up that asks holds it) and holds it while it
 * runs, so no other read of the database runs beside it, and a list's counts of a store being checked are
 * refused at once ({@link ChartStore#notBeingChecked}) rather than wait for the store's lock.
 */
public final class UsageThreads {

    /** Threads that read open counts, over the gateway. */
    public static final int THREADS = 2;
    /** Reads that wait for them, over the gateway; past it a list goes without counts. */
    public static final int QUEUE = 16;

    /**
     * How long a read that may wait for its database's turn ({@link #inTurn}) waits before it asks again: the
     * clean-up's, which has seconds to spare, so a list's short read holding the turn does not refuse it.
     */
    static final long TURN_WAIT_MS = 300;
    /** How often a clean-up read or delete waits {@link #TURN_WAIT_MS} for its database's turn. */
    static final int CLEAN_UP_WAITS = 2;
    /** No threads: a read made on the caller's thread (tests without the hook's threads). */
    static final UsageThreads HERE = new UsageThreads(null);

    /** The checks a read is handed ({@link #inTurn}), and the seconds its budget has left. */
    @FunctionalInterface
    interface Read<T> {
        /**
         * {@code budget}: whether the budget is left and the caller still waits; {@code step}: that and the
         * caller's own check, asked before each statement; {@code left}: whole seconds left, at least one.
         */
        T read(ChartStore.Check budget, ChartStore.Check step, IntSupplier left) throws Exception;
    }

    private final ExecutorService executor;
    /** The databases with a read queued or running on these threads, changed under {@link #lanes}. */
    private final Set<String> busy = ConcurrentHashMap.newKeySet();
    /** The lock of {@link #busy} and {@link #waiting}. */
    private final Object lanes = new Object();
    /** By database, the checks that start once its read ends ({@link #whenFree}), in the order they came. */
    private final Map<String, ArrayDeque<Runnable>> waiting = new HashMap<>();

    /** On {@code executor}, which its owner shuts down. */
    public UsageThreads(ExecutorService executor) {
        this.executor = executor;
    }

    /**
     * {@code read} of counts in database {@code database} ({@link ChartOpens#countingLane}) on these threads
     * when no other read of that database is on them. Throws {@link RejectedExecutionException} at once when
     * one is or the queue is full; whether to ask again, and how often, is {@link #inTurn}'s (its
     * {@code waits}). The database is free again when the read ends, whether it ran, failed or was never
     * queued.
     */
    <T> Future<T> submit(String database, Callable<T> read) {
        synchronized (lanes) {
            if (!busy.add(database)) {
                throw new RejectedExecutionException("The open counts of this chart database are being read already.");
            }
        }
        boolean queued = false;
        try {
            Future<T> f = executor.submit(() -> {
                try {
                    return read.call();
                } finally {
                    free(database);
                }
            });
            queued = true;
            return f;
        } finally {
            if (!queued) {
                free(database);
            }
        }
    }

    /**
     * {@code job} on these threads in {@code database}'s turn: at once when no read of it is on them, else as
     * soon as the one that is ends (also when it was never queued), holding the turn in its place. A job the
     * threads refuse (shut down, the queue full) runs {@code dropped} instead and gives the turn back. False,
     * nothing done, on {@link #HERE}.
     */
    boolean whenFree(String database, Runnable job, Runnable dropped) {
        if (executor == null) {
            return false;
        }
        Runnable start = () -> {
            try {
                executor.execute(() -> {
                    try {
                        job.run();
                    } finally {
                        free(database);
                    }
                });
            } catch (RejectedExecutionException e) {
                try {
                    dropped.run();
                } finally {
                    free(database);
                }
            }
        };
        synchronized (lanes) {
            if (!busy.add(database)) {
                waiting.computeIfAbsent(database, d -> new ArrayDeque<>()).add(start);
                return true;
            }
        }
        start.run();
        return true;
    }

    /** {@code database}'s turn handed to the job waiting for it ({@link #whenFree}), else given back. */
    private void free(String database) {
        Runnable next;
        synchronized (lanes) {
            ArrayDeque<Runnable> jobs = waiting.get(database);
            next = jobs == null ? null : jobs.poll();
            if (jobs != null && jobs.isEmpty()) {
                waiting.remove(database);
            }
            if (next == null) {
                busy.remove(database);
                return;
            }
        }
        next.run();
    }

    /**
     * {@code read} in {@code database}'s turn on these threads, waited for until {@code budgetMs} from now
     * (by {@code clock}) at most. The read is handed its checks ({@link Read}): past the budget, or once this
     * thread stopped waiting, they throw {@code over} and the read does nothing more; its step asks
     * {@code check} (the caller's: the request's deadline and grant, a list's statements) under the same
     * lock as the end of the wait, so no step goes on after it. While another read of the database holds its
     * turn, it asks again {@code waits} times, {@link #TURN_WAIT_MS} apart, within the budget; then (or with
     * the queue full, at once) {@link RejectedExecutionException}. Past the budget or interrupted:
     * {@code over}. A failure of the read is thrown as it is. On {@link #HERE}, made on this thread.
     */
    <T> T inTurn(String database, LongSupplier clock, long budgetMs, int waits, ChartStore.Check check,
            Supplier<ChartException> over, Read<T> read) throws Exception {
        long until = clock.getAsLong() + budgetMs;
        Object lock = new Object();
        boolean[] given = {false};
        ChartStore.Check budget = () -> {
            synchronized (lock) {
                if (given[0] || clock.getAsLong() >= until) {
                    throw over.get();
                }
            }
        };
        ChartStore.Check step = () -> {
            synchronized (lock) {
                if (given[0]) {
                    throw over.get();
                }
                check.run();
            }
            budget.run();
        };
        IntSupplier left = () -> (int) Math.max(1, Math.ceil((until - clock.getAsLong()) / 1000.0));
        Callable<T> task = () -> read.read(budget, step, left);
        try {
            if (executor == null) {
                return task.call();
            }
            Future<T> f = null;
            for (int tried = 0; f == null; tried++) {
                if (clock.getAsLong() >= until) {
                    throw over.get();
                }
                try {
                    f = submit(database, task);
                } catch (RejectedExecutionException e) {
                    if (tried >= waits) {
                        throw e;
                    }
                    // (A turn taken is waited for; a full queue, or a turn freed meanwhile, asked again at once.)
                    if (busy(database)) {
                        Thread.sleep(TURN_WAIT_MS);
                    }
                }
            }
            try {
                return f.get(Math.max(0, until - clock.getAsLong()), TimeUnit.MILLISECONDS);
            } catch (ExecutionException e) {
                throw e.getCause() instanceof Exception x ? x : e;
            } catch (TimeoutException e) {
                throw over.get();
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw over.get();
        } finally {
            synchronized (lock) {
                given[0] = true;
            }
        }
    }

    /** Whether a read of {@code database} is on the threads ({@link #inTurn} waits while one is; tests). */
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
