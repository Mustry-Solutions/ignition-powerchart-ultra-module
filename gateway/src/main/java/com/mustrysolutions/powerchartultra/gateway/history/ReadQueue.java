package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayDeque;
import java.util.Deque;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

/**
 * The history reads of one Perspective session: at most {@link #RUNNING} of them on the
 * module's shared query threads at once, the rest waiting here in order. One session (a
 * dashboard of many charts, a chart with many pens and comparisons) so never takes every query
 * thread, and other sessions' reads keep going.
 */
public final class ReadQueue {

    /** Most reads of one session running at once. */
    public static final int RUNNING = 3;

    private final Executor pool;
    private final int max;
    private final Deque<Runnable> waiting = new ArrayDeque<>();
    private int running;
    /** Charts of the session using this queue (see {@link Sessions}). */
    private int users;

    public ReadQueue(Executor pool, int max) {
        this.pool = pool;
        this.max = Math.max(1, max);
    }

    /**
     * Runs the read when a place is free. A read the shared threads refuse (their queue is full)
     * is run with {@code refused} instead, at once, so its request is answered.
     */
    public void submit(Runnable read, Runnable refused) {
        synchronized (this) {
            if (running >= max) {
                waiting.add(() -> start(read, refused));
                return;
            }
            running++;
        }
        start(read, refused);
    }

    private void start(Runnable read, Runnable refused) {
        try {
            pool.execute(() -> {
                try {
                    read.run();
                } finally {
                    done();
                }
            });
        } catch (RejectedExecutionException e) {
            try {
                refused.run();
            } finally {
                done();
            }
        }
    }

    private void done() {
        Runnable next;
        synchronized (this) {
            next = waiting.poll();
            if (next == null) {
                running--;
                return;
            }
        }
        next.run();
    }

    /** Reads running and waiting, for tests. */
    synchronized int[] load() {
        return new int[] {running, waiting.size()};
    }

    /** The queues of the sessions with a chart open: one per session, gone with its last chart. */
    public static final class Sessions {
        private final Executor pool;
        private final Map<String, ReadQueue> queues = new ConcurrentHashMap<>();

        public Sessions(Executor pool) {
            this.pool = pool;
        }

        /** The session's queue, for a chart that starts; give it back with {@link #release}. */
        public ReadQueue acquire(String session) {
            return queues.compute(session, (k, q) -> {
                ReadQueue out = q == null ? new ReadQueue(pool, RUNNING) : q;
                synchronized (out) {
                    out.users++;
                }
                return out;
            });
        }

        /** A chart of the session shut down. */
        public void release(String session) {
            queues.computeIfPresent(session, (k, q) -> {
                synchronized (q) {
                    return --q.users <= 0 ? null : q;
                }
            });
        }

        int size() {
            return queues.size();
        }
    }
}
