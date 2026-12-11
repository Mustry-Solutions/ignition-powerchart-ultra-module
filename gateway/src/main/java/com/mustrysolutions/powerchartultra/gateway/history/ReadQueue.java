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
import java.util.function.LongSupplier;

/**
 * The history reads of one Perspective session: at most {@link #READS_RUNNING} of them on the
 * module's shared query threads at once (so a chart's pens are read side by side), the rest
 * waiting here in order. One session (a dashboard of many charts, a chart with many pens and
 * comparisons) so never takes every query thread, and other sessions' reads keep going.
 *
 * <p>The same gate, over threads of their own, takes a session's other work that can block (saved
 * charts on the chart database, browsing and searching tags), so that work never waits behind
 * history reads, nor the requests every chart needs at once behind it; it too gives a place back at
 * its request's deadline.
 *
 * <p>A session's places are its allowance, not the threads: a read still running past its
 * request's deadline (a historian that never answers keeps the platform's read, which cannot be
 * cancelled) gives its place back at the deadline, so the session's next reads start, while
 * {@link QueryThreads} goes on counting the thread it holds and makes up for it with a spare one.
 * A historian that keeps hanging so has its new reads refused there, at once.
 *
 * <p>What waits is bounded: at most {@link #WAITING} reads per session and
 * {@link #WAITING_ALL} on the whole gateway; past that a read is refused at once (its request
 * answers "busy"). A read that is no longer wanted (its request was replaced by a newer one, or
 * reached its deadline) leaves the queue without running: it is dropped when the next read is
 * queued, and skipped when its turn comes, also when a thread takes it up from the shared threads'
 * own queue: a read past its deadline then is dropped, never run.
 */
public final class ReadQueue {

    /** Most work of one session running at once (saved charts, browse, search, tag info). */
    public static final int RUNNING = 3;
    /**
     * Most history reads of one session running at once: 6 of the 8 query threads, so the pens of
     * a chart are read side by side and two threads stay for the other sessions.
     */
    public static final int READS_RUNNING = 6;
    /** Most reads of one session waiting. */
    public static final int WAITING = 1000;
    /** Most reads waiting on the whole gateway, over every session. */
    public static final int WAITING_ALL = 10_000;

    /**
     * One read: {@code run} on a query thread, {@code refused} when there is no room, {@code dropped}
     * once it is no longer wanted; its place is given back at {@code deadline} if it still runs.
     */
    private record Read(Runnable run, Runnable refused, BooleanSupplier gone, Runnable dropped, long deadline) {}

    /** A place a running read holds, until it ends or its deadline, whichever comes first. */
    private static final class Place {
        final long deadline;
        boolean free;

        Place(long deadline) {
            this.deadline = deadline;
        }
    }

    /** The places of the reads running now. */
    private final List<Place> places = new ArrayList<>();
    private final LongSupplier clock;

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
    /** Told when the queue has nothing running or waiting, outside its lock (see {@link Sessions}). */
    private Runnable idle = () -> { };

    public ReadQueue(Executor pool, int max) {
        this(pool, max, WAITING, new AtomicInteger(), WAITING_ALL);
    }

    ReadQueue(Executor pool, int max, int maxWaiting, AtomicInteger waitingAll, int maxWaitingAll) {
        this(pool, max, maxWaiting, waitingAll, maxWaitingAll, System::currentTimeMillis);
    }

    ReadQueue(Executor pool, int max, int maxWaiting, AtomicInteger waitingAll, int maxWaitingAll,
            LongSupplier clock) {
        this.clock = clock;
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
        submit(read, refused, gone, dropped, Long.MAX_VALUE);
    }

    /**
     * As {@link #submit(Runnable, Runnable, BooleanSupplier, Runnable)}, for a read of a request
     * answered at {@code deadline}: still running then, it gives its place back (see the class).
     */
    public void submit(Runnable read, Runnable refused, BooleanSupplier gone, Runnable dropped, long deadline) {
        tick();
        Read r = new Read(read, refused, gone, dropped, deadline);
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

    /**
     * Drops the reads of the session no longer wanted, at once (a request was replaced, or reached
     * its deadline), and gives back the places of reads running past their deadline.
     */
    public void purge() {
        List<Read> left = new ArrayList<>();
        synchronized (this) {
            purge(left);
        }
        left.forEach(ReadQueue::drop);
        tick();
    }

    /** Gives back the places of the reads still running past their deadline: the next reads take them. */
    public void tick() {
        List<Place> late = new ArrayList<>();
        synchronized (this) {
            long now = clock.getAsLong();
            for (Iterator<Place> it = places.iterator(); it.hasNext();) {
                Place p = it.next();
                if (!p.free && p.deadline != Long.MAX_VALUE && now >= p.deadline) {
                    p.free = true;
                    it.remove();
                    late.add(p);
                }
            }
        }
        late.forEach(p -> done());
    }

    /** A running read's place comes free (the read ended, or its deadline came): once. */
    private void free(Place p) {
        synchronized (this) {
            if (p.free) {
                return;
            }
            p.free = true;
            places.remove(p);
        }
        done();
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
     * answered with {@code refused} and its place is free for the caller to pass on). A place that
     * {@link #tick} gave back meanwhile (its deadline came while the threads were asked) was passed
     * on there already: then true, so it is given back once only.
     */
    private boolean start(Read r) {
        Place place = new Place(r.deadline());
        synchronized (this) {
            places.add(place);
        }
        try {
            pool.execute(() -> {
                try {
                    // (The shared threads have a queue of their own: a read no longer wanted, or
                    // past its deadline, by the time a thread takes it up is dropped, never run.)
                    if (gone(r) || (r.deadline() != Long.MAX_VALUE && clock.getAsLong() >= r.deadline())) {
                        drop(r);
                    } else {
                        r.run().run();
                    }
                } finally {
                    free(place);
                }
            });
            return true;
        } catch (RejectedExecutionException e) {
            boolean ours;
            synchronized (this) {
                ours = !place.free;
                place.free = true;
                places.remove(place);
            }
            try {
                r.refused().run();
            } catch (RuntimeException ignored) {
                // (Answered as far as it can be.)
            }
            return !ours;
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
            if (next == null) {
                if (unoccupied()) {
                    idle.run();
                }
                return;
            }
            if (start(next)) {
                return;
            }
        }
    }

    /** Whether no place is taken and nothing waits. */
    private synchronized boolean unoccupied() {
        return running == 0 && waiting.isEmpty();
    }

    /** Reads running and waiting, for tests. */
    synchronized int[] load() {
        return new int[] {running, waiting.size()};
    }

    /**
     * The queues of the sessions with a chart open: one per session, gone once its last chart shut
     * down and none of its places is still taken. A read a chart left running (a historian that
     * hangs) keeps its place until it ends or its deadline gives it back, so a new chart of the
     * session takes the same queue and shares that allowance, never three more places.
     */
    public static final class Sessions {
        private final Executor pool;
        private final int running;
        private final LongSupplier clock;
        private final Map<String, ReadQueue> queues = new ConcurrentHashMap<>();
        private final AtomicInteger waitingAll = new AtomicInteger();

        /** The sessions' history reads on the query threads: {@link #READS_RUNNING} at once each. */
        public static Sessions reads(Executor queries) {
            return new Sessions(queries, READS_RUNNING);
        }

        /** The sessions' work on the work threads: {@link #RUNNING} at once each. */
        public static Sessions work(Executor work) {
            return new Sessions(work, RUNNING);
        }

        /** Queues that each run at most {@code running} at once on {@code pool}. */
        public Sessions(Executor pool, int running) {
            this(pool, running, System::currentTimeMillis);
        }

        Sessions(Executor pool, int running, LongSupplier clock) {
            this.pool = pool;
            this.running = running;
            this.clock = clock;
        }

        /** The session's queue, for a chart that starts; give it back with {@link #release}. */
        public ReadQueue acquire(String session) {
            return queues.compute(session, (k, q) -> {
                ReadQueue out = q;
                if (out == null) {
                    ReadQueue made = new ReadQueue(pool, running, WAITING, waitingAll, WAITING_ALL, clock);
                    made.idle = () -> forget(session, made);
                    out = made;
                }
                synchronized (out) {
                    out.users++;
                }
                return out;
            });
        }

        /**
         * A chart of the session shut down: the reads it left waiting (each no longer wanted once
         * the chart stopped) leave the queue at once, so they no longer count against the gateway's
         * waiting reads, then its use of the session's queue ends.
         */
        public void release(String session) {
            ReadQueue left = queues.get(session);
            if (left != null) {
                left.purge();
            }
            queues.computeIfPresent(session, (k, q) -> {
                synchronized (q) {
                    q.users--;
                }
                return unused(q) ? null : q;
            });
        }

        /** The session's queue came idle: gone when no chart uses it any more. */
        private void forget(String session, ReadQueue q) {
            queues.computeIfPresent(session, (k, cur) -> cur == q && unused(cur) ? null : cur);
        }

        /** No chart uses it, no place is taken and nothing waits. */
        private static boolean unused(ReadQueue q) {
            synchronized (q) {
                return q.users <= 0 && q.unoccupied();
            }
        }

        int size() {
            return queues.size();
        }

        /** Gives back the places of reads running past their deadline, in every session (now and then). */
        public void tick() {
            queues.values().forEach(ReadQueue::tick);
        }

        /** Reads waiting over every session, for tests. */
        int waiting() {
            return waitingAll.get();
        }
    }
}
