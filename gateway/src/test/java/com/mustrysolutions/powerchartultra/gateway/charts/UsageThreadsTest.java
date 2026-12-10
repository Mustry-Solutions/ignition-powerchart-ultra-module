package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** The lists' open counts: one read of a chart table at a time, the others waiting for their turn. */
class UsageThreadsTest {

    private final ExecutorService pool = Executors.newFixedThreadPool(2);
    private final UsageThreads usage = new UsageThreads(pool);

    @AfterEach
    void stop() {
        pool.shutdownNow();
    }

    @Test
    void aSecondReadOfOneTableWaitsForItsTurnAndBothGetTheirCounts() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        CountDownLatch running = new CountDownLatch(1);
        Future<String> first = usage.submit("t", 1_000, () -> {
            running.countDown();
            release.await();
            return "first";
        });
        assertTrue(running.await(5, TimeUnit.SECONDS));
        List<Future<String>> second = new ArrayList<>();
        Thread waiter = new Thread(() -> {
            try {
                second.add(usage.submit("t", 5_000, () -> "second"));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        });
        waiter.start();
        // Another table's read is not held up meanwhile.
        assertEquals("other", usage.submit("u", 1_000, () -> "other").get(5, TimeUnit.SECONDS));
        assertEquals(2, waitForUsers("t", 2), "the second waits for the table's turn");
        release.countDown();
        waiter.join(5_000);
        assertEquals("first", first.get(5, TimeUnit.SECONDS));
        assertEquals("second", second.get(0).get(5, TimeUnit.SECONDS));
        assertEquals(0, waitForUsers("t", 0));
        assertEquals(0, usage.tables(), "no turn left behind");
    }

    @Test
    void aTurnThatDoesNotComeInTimeIsATimeoutAndLeavesNothingBehind() throws Exception {
        CountDownLatch release = new CountDownLatch(1);
        Future<String> first = usage.submit("t", 1_000, () -> {
            release.await();
            return "first";
        });
        assertThrows(TimeoutException.class, () -> usage.submit("t", 50, () -> "late"));
        assertEquals(1, usage.users("t"));
        release.countDown();
        first.get(5, TimeUnit.SECONDS);
        assertEquals(0, waitForUsers("t", 0));
        assertEquals(0, usage.tables());
    }

    @Test
    void aFullQueueRefusesAndGivesTheTurnBack() throws Exception {
        ThreadPoolExecutor tiny = new ThreadPoolExecutor(1, 1, 1, TimeUnit.SECONDS, new ArrayBlockingQueue<>(1));
        UsageThreads full = new UsageThreads(tiny);
        CountDownLatch release = new CountDownLatch(1);
        try {
            full.submit("a", 1_000, () -> release.await(5, TimeUnit.SECONDS));
            full.submit("b", 1_000, () -> "queued");
            assertThrows(RejectedExecutionException.class, () -> full.submit("c", 1_000, () -> "refused"));
            assertEquals(0, full.users("c"), "its turn given back");
            release.countDown();
        } finally {
            tiny.shutdownNow();
        }
    }

    @Test
    void aReadThatFailsGivesItsTurnBack() throws Exception {
        Future<String> failed = usage.submit("t", 1_000, () -> {
            throw new IllegalStateException("database down");
        });
        assertThrows(Exception.class, () -> failed.get(5, TimeUnit.SECONDS));
        assertEquals("next", usage.submit("t", 1_000, () -> "next").get(5, TimeUnit.SECONDS));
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
