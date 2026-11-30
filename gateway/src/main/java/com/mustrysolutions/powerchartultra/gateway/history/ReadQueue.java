package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

/**
 * The history reads of one Perspective session: at most {@link #RUNNING} of them on the
 * module's shared query threads at once, the rest waiting here in order. One session (a
 * dashboard of many charts, a chart with many pens and comparisons) so never takes every query
 * thread, and other sessions' reads keep going.
 *
 * <p>The same gate, over threads of their own, takes a session's other work that can block (saved
 * charts on the chart database, browsing and searching tags), so that work never waits behind
 * history reads, nor the requests every chart needs at once behind it.
 *
 * <p>What waits is bounded: at most {@link #WAITING} reads per session and
 * {@link #WAITING_ALL} on the whole gateway; past that a read is refused at once (its request
 * answers "busy"). A read that is no longer wanted (its request was replaced by a newer one, or
 * reached its deadline) leaves the queue without running: it is dropped when the next read is
 * queued, and skipped when its turn comes.
 */
public final class ReadQueue {

    /** Most reads of one session running at once. */
    public static final int RUNNING = 3;
    /** Most reads of one session waiting. */
    public static final int WAITING = 1000;
    /** Most reads waiting on the whole gateway, over every session. */
    public static final int WAITING_ALL = 10_000;

    /** One read: {@code run} on a query thread, {@code refused} when there is no room, {@code dropped} once it is no longer wanted. */
    private record Read(Runnable run, Runnable refused, BooleanSupplier gone, Runnable dropped) {}

    private final Executor pool;
    private final int max;
    private final int maxWaiting;
    /** Reads waiting over every session (shared by the session queues of one gateway). */
    private final AtomicInteger waitingAll;
    private final int maxWaitingAll;
    private final Deque<Read> waiting = new ArrayDeque<>();
    private int running;
    /** Charts of the session using this queue (see {@link Sessions}). */
    private int users;

    public ReadQueue(Executor pool, int max) {
        this(pool, max, WAITING, new AtomicInteger(), WAITING_ALL);
    }

    ReadQueue(Executor pool, int max, int maxWaiting, AtomicInteger waitingAll, int maxWaitingAll) {
        this.pool = pool;
        this.max = Math.max(1, max);
        this.maxWaiting = maxWaiting;
        this.waitingAll = waitingAll;
        this.maxWaitingAll = maxWaitingAll;
    }

    /**
     * Runs the read when a place is free. A read the shared threads refuse (their queue is full)
     * or that finds no room to wait is run with {@code refused} instead, at once, so its request
     * is answered.
     */
    public void submit(Runnable read, Runnable refused) {
        submit(read, refused, () -> false, () -> { });
    }

    /**
     * As {@link #submit(Runnable, Runnable)}, for a read that may stop being wanted while it
     * waits: once {@code gone} says so, it leaves the queue and {@code dropped} runs instead
     * (on whichever thread finds it), never the read.
     */
    public void submit(Runnable read, Runnable refused, BooleanSupplier gone, Runnable dropped) {
        Read r = new Read(read, refused, gone, dropped);
        List<Read> left = new ArrayList<>();
        boolean startNow = false;
        boolean full = false;
        synchronized (this) {
            if (running < max) {
                running++;
                startNow = true;
            } else {
                purge(left);
                if (waiting.size() >= maxWaiting || waitingAll.get() >= maxWaitingAll) {
                    full = true;
                } else {
                    waiting.add(r);
                    waitingAll.incrementAndGet();
                }
            }
        }
        left.forEach(ReadQueue::drop);
        if (full) {
            refused.run();
        } else if (startNow && !start(r)) {
            done();
        }
    }

    /** Takes the reads no longer wanted out of the queue (called holding the lock). */
    private void purge(List<Read> out) {
        for (Iterator<Read> it = waiting.iterator(); it.hasNext();) {
            Read r = it.next();
            if (gone(r)) {
                it.remove();
                waitingAll.decrementAndGet();
                out.add(r);
            }
        }
    }

    /** Drops the reads of the session no longer wanted, at once (a request was replaced). */
    public void purge() {
        List<Read> left = new ArrayList<>();
        synchronized (this) {
            purge(left);
        }
        left.forEach(ReadQueue::drop);
    }

    private static boolean gone(Read r) {
        try {
            return r.gone().getAsBoolean();
        } catch (RuntimeException e) {
            return false;
        }
    }

    private static void drop(Read r) {
        try {
            r.dropped().run();
        } catch (RuntimeException e) {
            // (A drop only answers its request; nothing more to do.)
        }
    }

    /**
     * Hands the read to the shared threads; false when they refuse it (then it has been
     * answered with {@code refused} and its place is free for the caller to pass on).
     */
    private boolean start(Read r) {
        try {
            pool.execute(() -> {
                try {
                    r.run().run();
                } finally {
                    done();
                }
            });
            return true;
        } catch (RejectedExecutionException e) {
            try {
                r.refused().run();
            } catch (RuntimeException ignored) {
                // (Answered as far as it can be.)
            }
            return false;
        }
    }

    /**
     * A place came free: the next wanted read takes it. A loop, not a call per read: reads the
     * threads refuse (after a shutdown, thousands) are answered one after another on this stack.
     */
    private void done() {
        while (true) {
            Read next = null;
            List<Read> left = new ArrayList<>();
            synchronized (this) {
                while (!waiting.isEmpty()) {
                    Read r = waiting.poll();
                    waitingAll.decrementAndGet();
                    if (gone(r)) {
                        left.add(r);
                    } else {
                        next = r;
                        break;
                    }
                }
                if (next == null) {
                    running--;
                }
            }
            left.forEach(ReadQueue::drop);
            if (next == null || start(next)) {
                return;
            }
        }
    }

    /** Reads running and waiting, for tests. */
    synchronized int[] load() {
        return new int[] {running, waiting.size()};
    }

    /** The queues of the sessions with a chart open: one per session, gone with its last chart. */
    public static final class Sessions {
        private final Executor pool;
        private final int running;
        private final Map<String, ReadQueue> queues = new ConcurrentHashMap<>();
        private final AtomicInteger waitingAll = new AtomicInteger();

        public Sessions(Executor pool) {
            this(pool, RUNNING);
        }

        /** Queues that each run at most {@code running} at once on {@code pool}. */
        public Sessions(Executor pool, int running) {
            this.pool = pool;
            this.running = running;
        }

        /** The session's queue, for a chart that starts; give it back with {@link #release}. */
        public ReadQueue acquire(String session) {
            return queues.compute(session, (k, q) -> {
                ReadQueue out = q == null ? new ReadQueue(pool, running, WAITING, waitingAll, WAITING_ALL) : q;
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

        /** Reads waiting over every session, for tests. */
        int waiting() {
            return waitingAll.get();
        }
    }
}
