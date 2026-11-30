package com.mustrysolutions.powerchartultra.gateway.perspective;

import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;

/**
 * The requests of a session that run to their end on a work thread and can block on the chart
 * database, a user source or a tag provider (saved charts, share roles, browse, search, tag info,
 * export starts), on the session's work queue with the request's deadline. Each is answered once:
 * by its run, or at its deadline with a timeout while the run still goes on, its place on the queue
 * given back then, so a call that never ends holds none of the session's places past it and the
 * session's next requests start. What the run answers after that is not sent.
 */
final class WorkRequests {

    static final String BUSY = "The gateway is busy. Try again in a moment.";
    static final String LATE = "The gateway did not finish this request in time. Try again in a moment.";

    /** Where a request's answer goes. */
    interface Reply {
        void ok(JsonObject data);

        void error(String code, String message);
    }

    /** A reply sent once, whichever comes first; then {@code answered} runs. */
    static final class Once implements Reply {
        private final Reply to;
        private final AtomicBoolean done = new AtomicBoolean();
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
        public void ok(JsonObject data) {
            if (first()) {
                to.ok(data);
            }
        }

        @Override
        public void error(String code, String message) {
            if (first()) {
                to.error(code, message);
            }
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

    /**
     * Runs {@code run} on the queue, answered at {@code deadline} at the latest. Refused at once
     * when the queue has no room (busy); once {@code gone} says so before it starts it never runs,
     * and {@code dropped} says why (or nothing).
     */
    void submit(long deadline, Reply to, Consumer<Reply> run, BooleanSupplier gone, Consumer<Reply> dropped) {
        Once once = new Once(to);
        // (A millisecond past it: the queue gives back the places whose deadline has come.)
        long wait = Math.max(0, deadline - clock.getAsLong()) + 1;
        try {
            ScheduledFuture<?> timer = scheduler.schedule(() -> {
                once.error("timeout", LATE);
                queue.tick();
            }, wait, TimeUnit.MILLISECONDS);
            once.answered = () -> timer.cancel(false);
        } catch (RejectedExecutionException e) {
            // (The module is stopping: the queue's own deadline still gives the place back.)
        }
        queue.submit(() -> run.accept(once), () -> once.error("busy", BUSY),
            () -> gone.getAsBoolean() || clock.getAsLong() >= deadline, () -> dropped.accept(once), deadline);
    }
}
