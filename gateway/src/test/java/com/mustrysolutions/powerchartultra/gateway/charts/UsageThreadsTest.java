package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** The lists' open counts: one read of a chart table at a time, another refused at once. */
class UsageThreadsTest {

    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final UsageThreads usage = new UsageThreads(pool);

    @AfterEach
    void stop() {
        pool.shutdownNow();
    }

    @Test
    void aSecondReadOfOneTableIsRefusedAtOnceWhileTheFirstHoldsItsTurn() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch running = new CountDownLatch(1);
        Future<String> first = usage.submit("t", () -> {
            running.countDown();
            release.await();
            return "first";
        });
        assertTrue(running.await(5, TimeUnit.SECONDS));
        // (Never waited for: the caller's thread is a shared work thread.)
        long before = System.nanoTime();
        assertThrows(RejectedExecutionException.class, () -> usage.submit("t", () -> "second"));
        assertTrue(System.nanoTime() - before < TimeUnit.SECONDS.toNanos(1), "refused at once");
        assertTrue(usage.busy("t"), "the first's still");
        // Another table's read is not held up meanwhile.
        assertEquals("other", usage.submit("u", () -> "other").get(5, TimeUnit.SECONDS));
        release.countDown();
        assertEquals("first", first.get(5, TimeUnit.SECONDS));
        assertFalse(waitWhileBusy("t"));
        assertEquals("next", usage.submit("t", () -> "next").get(5, TimeUnit.SECONDS));
        assertFalse(waitWhileBusy("t"));
        assertEquals(0, usage.databases(), "none left busy");
    }

    @Test
    void aReadThatMayWaitAsksAgainForATurnFreedSoonAndOneThatMayNotIsRefusedAtOnce() throws Exception {
        CountDownLatch running = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Future<String> first = usage.submit("t", () -> {
            running.countDown();
            release.await();
            return "first";
        });
        assertTrue(running.await(5, TimeUnit.SECONDS));
        java.util.function.Supplier<ChartException> over = () -> new ChartException(ChartException.Code.TIMEOUT, "over");
        // (A list's read and a chart's usage: never waited for.)
        assertThrows(RejectedExecutionException.class, () -> usage.inTurn("t", System::currentTimeMillis, 30_000, 0,
            ChartStore.Check.NONE, over, (budget, step, left) -> "list"));
        // (A clean-up's: its turn freed while it waits, it is read.)
        Thread freeing = new Thread(() -> {
            try {
                Thread.sleep(UsageThreads.TURN_WAIT_MS / 2);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            release.countDown();
        });
        freeing.start();
        java.util.concurrent.atomic.AtomicInteger steps = new java.util.concurrent.atomic.AtomicInteger();
        assertEquals("clean-up", usage.inTurn("t", System::currentTimeMillis, 30_000, UsageThreads.CLEAN_UP_WAITS,
            steps::incrementAndGet, over, (budget, step, left) -> {
                step.run();
                return "clean-up";
            }));
        assertEquals("first", first.get(5, TimeUnit.SECONDS));
        assertEquals(1, steps.get(), "the caller's check asked at its step");
        // (Held longer than its waits: refused, after them.)
        CountDownLatch hold = new CountDownLatch(1);
        CountDownLatch held = new CountDownLatch(1);
        assertFalse(waitWhileBusy("t"));
        Future<String> holding = usage.submit("t", () -> {
            held.countDown();
            hold.await();
            return "held";
        });
        assertTrue(held.await(5, TimeUnit.SECONDS));
        long before = System.nanoTime();
        assertThrows(RejectedExecutionException.class, () -> usage.inTurn("t", System::currentTimeMillis, 30_000,
            UsageThreads.CLEAN_UP_WAITS, ChartStore.Check.NONE, over, (budget, step, left) -> "late"));
        assertTrue(System.nanoTime() - before >= TimeUnit.MILLISECONDS.toNanos(UsageThreads.TURN_WAIT_MS
            * UsageThreads.CLEAN_UP_WAITS), "waited its waits");
        hold.countDown();
        assertEquals("held", holding.get(5, TimeUnit.SECONDS));
    }

    @Test
    void aReadPastItsBudgetDoesNothingMoreAndTheCallerIsToldSo() throws Exception {
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        CountDownLatch waiting = new CountDownLatch(1);
        CountDownLatch go = new CountDownLatch(1);
        java.util.concurrent.atomic.AtomicReference<Exception> after = new java.util.concurrent.atomic.AtomicReference<>();
        ChartException e = assertThrows(ChartException.class, () -> usage.inTurn("t", now::get, 50, 0,
            ChartStore.Check.NONE, () -> new ChartException(ChartException.Code.TIMEOUT, "over"),
            (budget, step, left) -> {
                waiting.countDown();
                go.await();
                try {
                    step.run();
                } catch (Exception x) {
                    after.set(x);
                }
                return "late";
            }));
        assertEquals("over", e.getMessage());
        go.countDown();
        assertTrue(waiting.await(5, TimeUnit.SECONDS));
        assertFalse(waitWhileBusy("t"));
        assertTrue(after.get() instanceof ChartException, "no step once the caller stopped waiting");
    }

    @Test
    void aFullQueueRefusesAndGivesTheTurnBack() throws Exception {
        ThreadPoolExecutor tiny = new ThreadPoolExecutor(1, 1, 1, TimeUnit.SECONDS, new ArrayBlockingQueue<>(1));
        UsageThreads full = new UsageThreads(tiny);
        CountDownLatch release = new CountDownLatch(1);
        try {
            full.submit("a", () -> release.await(5, TimeUnit.SECONDS));
            full.submit("b", () -> "queued");
            assertThrows(RejectedExecutionException.class, () -> full.submit("c", () -> "refused"));
            assertFalse(full.busy("c"), "free again");
            release.countDown();
        } finally {
            tiny.shutdownNow();
        }
    }

    @Test
    void aReadThatFailsGivesItsTurnBack() throws Exception {
        Future<String> failed = usage.submit("t", () -> {
            throw new IllegalStateException("database down");
        });
        assertThrows(Exception.class, () -> failed.get(5, TimeUnit.SECONDS));
        assertFalse(waitWhileBusy("t"), "free again");
        assertEquals("next", usage.submit("t", () -> "next").get(5, TimeUnit.SECONDS));
        assertFalse(waitWhileBusy("t"));
    }

    /** Whether {@code database} is still busy once it is free, or after 5 s. */
    @Test
    void aCheckWaitsForItsDatabasesTurnHoldsItWhileItRunsAndGivesItBack() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch running = new CountDownLatch(1);
        Future<String> first = usage.submit("t", () -> {
            running.countDown();
            release.await();
            return "first";
        });
        assertTrue(running.await(5, TimeUnit.SECONDS));
        CountDownLatch checking = new CountDownLatch(1);
        CountDownLatch endCheck = new CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean dropped = new java.util.concurrent.atomic.AtomicBoolean();
        assertTrue(usage.whenFree("t", () -> {
            checking.countDown();
            try {
                endCheck.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, () -> dropped.set(true)));
        assertFalse(checking.await(UsageThreads.TURN_WAIT_MS, TimeUnit.MILLISECONDS), "not beside the read");
        release.countDown();
        assertEquals("first", first.get(5, TimeUnit.SECONDS));
        assertTrue(checking.await(5, TimeUnit.SECONDS), "once the read ended");
        // (It holds the turn as the database's one read: another is refused at once, another database's read.)
        assertTrue(usage.busy("t"));
        assertThrows(RejectedExecutionException.class, () -> usage.submit("t", () -> "second"));
        assertEquals("other", usage.submit("u", () -> "other").get(5, TimeUnit.SECONDS));
        endCheck.countDown();
        assertFalse(waitWhileBusy("t"));
        assertFalse(dropped.get());
        assertEquals("next", usage.submit("t", () -> "next").get(5, TimeUnit.SECONDS));
        assertFalse(waitWhileBusy("t"));
        assertEquals(0, usage.databases(), "none left busy");
    }

    @Test
    void aCheckTheThreadsRefuseIsDroppedAndGivesTheTurnBackAndThereAreNoneWithoutThreads() throws Exception {
        ExecutorService stopped = Executors.newSingleThreadExecutor();
        stopped.shutdown();
        UsageThreads refusing = new UsageThreads(stopped);
        java.util.concurrent.atomic.AtomicBoolean ran = new java.util.concurrent.atomic.AtomicBoolean();
        java.util.concurrent.atomic.AtomicBoolean dropped = new java.util.concurrent.atomic.AtomicBoolean();
        assertTrue(refusing.whenFree("t", () -> ran.set(true), () -> dropped.set(true)));
        assertFalse(ran.get());
        assertTrue(dropped.get());
        assertFalse(refusing.busy("t"));
        dropped.set(false);
        assertFalse(UsageThreads.HERE.whenFree("t", () -> ran.set(true), () -> dropped.set(true)));
        assertFalse(ran.get());
        assertFalse(dropped.get());
    }

    private boolean waitWhileBusy(String database) throws InterruptedException {
        long until = System.currentTimeMillis() + 5_000;
        while (usage.busy(database) && System.currentTimeMillis() < until) {
            Thread.sleep(5);
        }
        return usage.busy(database);
    }
}
