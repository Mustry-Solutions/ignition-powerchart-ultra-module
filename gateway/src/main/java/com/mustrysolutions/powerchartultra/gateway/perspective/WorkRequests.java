package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;

/**
 * The requests of a session that run to their end on a work thread and can block on the chart
 * database, a user source or a tag provider (saved charts, share roles, browse, search, tag info,
 * export starts), on the session's work queue with the request's deadline. Each is answered once:
 * by its run, or at its deadline with a timeout while the run still goes on, its place on the queue
 * given back then, so a call that never ends holds none of the session's places past it and the
 * session's next requests start. What the run answers after that is not sent.
 *
 * <p>A write records its acknowledgement the moment it is made ({@link Reply#committed}): from then
 * on its request is answered with it, or with the write's own fuller answer, never with a failure or
 * the deadline's timeout.
 */
final class WorkRequests {

    static final String BUSY = "The gateway is busy. Try again in a moment.";
    static final String LATE = "The gateway did not finish this request in time. Try again in a moment.";

    /** Where a request's answer goes. */
    interface Reply {
        /**
         * A read's answer: protected data, sent only while the request may still see it. Whether it
         * went out now (false: the request was answered already, at its deadline say, or nothing is
         * said any more).
         */
        boolean ok(JsonObject data);

        void error(String code, String message);

        /** As above, with what the browser is told beside the message ({@code detail}; null: nothing). */
        default void error(String code, String message, JsonObject detail) {
            error(code, message);
        }

        /** A write's answer, once it was made: sent as it is. */
        void written(Committed answer);

        /**
         * The write was made: from now on its request is answered with {@code ack} should anything
         * fail or its deadline come before {@link #written}. (Nothing to record for a reply that is
         * answered at once.)
         */
        default void committed(Committed ack) {
        }
    }

    /**
     * A reply sent once, whichever comes first; then {@code answered} runs. Once a write was made
     * ({@link #committed}), a failure or the deadline answers with its acknowledgement.
     */
    static final class Once implements Reply {
        private final Reply to;
        private final AtomicBoolean done = new AtomicBoolean();
        private final AtomicReference<Committed> made = new AtomicReference<>();
        private volatile Runnable answered = () -> { };

        Once(Reply to) {
            this.to = to;
        }

        private boolean first() {
            if (!done.compareAndSet(false, true)) {
                return false;
            }
            answered.run();
            return true;
        }

        @Override
        public boolean ok(JsonObject data) {
            return first() && to.ok(data);
        }

        @Override
        public void error(String code, String message) {
            error(code, message, null);
        }

        @Override
        public void error(String code, String message, JsonObject detail) {
            Committed ack = made.get();
            if (ack != null) {
                written(ack);
            } else if (first()) {
                to.error(code, message, detail);
            }
        }

        @Override
        public void written(Committed answer) {
            if (first()) {
                to.written(answer);
            }
        }

        @Override
        public void committed(Committed ack) {
            made.compareAndSet(null, ack);
        }

        boolean answered() {
            return done.get();
        }
    }

    private final ReadQueue queue;
    private final ScheduledExecutorService scheduler;
    private final LongSupplier clock;

    WorkRequests(ReadQueue queue, ScheduledExecutorService scheduler, LongSupplier clock) {
        this.queue = queue;
        this.scheduler = scheduler;
        this.clock = clock;
    }

    /** As below, its deadline's answer {@link #LATE}. */
    void submit(long deadline, Reply to, Consumer<Reply> run, BooleanSupplier gone, Consumer<Reply> dropped) {
        submit(deadline, LATE, to, run, gone, dropped);
    }

    /**
     * Runs {@code run} on the queue, answered at {@code deadline} at the latest, with a timeout that
     * says {@code late} once the run has started ({@link #LATE} while it has not: it then never starts,
     * and so a write in it never begins past its deadline). Refused at once when the queue has no room
     * (busy); once {@code gone} says so before it starts it never runs, and {@code dropped} says why
     * (or nothing). A write the run recorded as made ({@link Reply#committed}) is answered with its
     * acknowledgement at the deadline, not {@code late}.
     */
    void submit(long deadline, String late, Reply to, Consumer<Reply> run, BooleanSupplier gone,
            Consumer<Reply> dropped) {
        Once once = new Once(to);
        AtomicBoolean started = new AtomicBoolean();
        // (A millisecond past it: the queue gives back the places whose deadline has come.)
        long wait = Math.max(0, deadline - clock.getAsLong()) + 1;
        try {
            ScheduledFuture<?> timer = scheduler.schedule(() -> {
                once.error("timeout", started.get() ? late : LATE);
                queue.tick();
            }, wait, TimeUnit.MILLISECONDS);
            once.answered = () -> timer.cancel(false);
        } catch (RejectedExecutionException e) {
            // (The module is stopping: the queue's own deadline still gives the place back.)
        }
        queue.submit(() -> {
            started.set(true);
            run.accept(once);
        }, () -> once.error("busy", BUSY),
            () -> gone.getAsBoolean() || clock.getAsLong() >= deadline, () -> dropped.accept(once), deadline);
    }
}
