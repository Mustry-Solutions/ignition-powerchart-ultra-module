package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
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
        assertEquals(1, usage.users("t"), "its turn given back");
        // Another table's read is not held up meanwhile.
        assertEquals("other", usage.submit("u", () -> "other").get(5, TimeUnit.SECONDS));
        release.countDown();
        assertEquals("first", first.get(5, TimeUnit.SECONDS));
        assertEquals(0, waitForUsers("t", 0));
        assertEquals("next", usage.submit("t", () -> "next").get(5, TimeUnit.SECONDS));
        assertEquals(0, waitForUsers("t", 0));
        assertEquals(0, usage.tables(), "no turn left behind");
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
            assertEquals(0, full.users("c"), "its turn given back");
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
        assertEquals("next", usage.submit("t", () -> "next").get(5, TimeUnit.SECONDS));
        assertEquals(0, waitForUsers("t", 0));
    }

    /** The users of {@code table} once they are {@code n}, or after 5 s. */
    private int waitForUsers(String table, int n) throws InterruptedException {
        long until = System.currentTimeMillis() + 5_000;
        while (usage.users(table) != n && System.currentTimeMillis() < until) {
            Thread.sleep(5);
        }
        return usage.users(table);
    }
}
