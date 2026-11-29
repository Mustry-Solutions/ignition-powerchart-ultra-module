package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Date;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.annotations.HistorianNotes;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/** Notes and alarms are read on the session's queue, answered at the latest at their deadline. */
class OverlayRequestsTest {

    private static final long NOW = System.currentTimeMillis();

    private final ExecutorService pool = Executors.newFixedThreadPool(4);
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
    private final CountDownLatch hold = new CountDownLatch(1);
    private final AtomicInteger queried = new AtomicInteger();
    private final AtomicReference<Rules> rules = new AtomicReference<>(
        new Rules(new PathRules(List.of("[default]Line1"), List.of()), 7 * 86_400_000L, 7, 20, 1_000_000));

    @AfterEach
    void stop() {
        hold.countDown();
        pool.shutdownNow();
        timer.shutdownNow();
    }

    /** A historian whose notes read waits until {@code hold} opens. */
    private final HistorianNotes.Store slowStore = new HistorianNotes.Store() {
        @Override
        public List<Annotation> query(QualifiedPath path, Date start, Date end) {
            queried.incrementAndGet();
            try {
                hold.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return List.of();
        }

        @Override
        public List<QualifiedValue> store(List<Annotation> annotations) {
            return List.of();
        }
    };

    private final HistoryRequests.Access access = new HistoryRequests.Access() {
        @Override
        public Rules rules() {
            Rules r = rules.get();
            if (r == null) {
                throw new SecurityException("The chart's configuration changed while this was read.");
            }
            return r;
        }

        @Override
        public String historian(TagRef tag) {
            return "Core";
        }

        @Override
        public boolean discrete(TagRef tag) {
            return false;
        }

        @Override
        public long gapAfter(TagRef tag) {
            return 0;
        }
    };

    private OverlayRequests overlays(ReadQueue q, long timeoutMs) {
        HistoryRequests h = new HistoryRequests((c, d) -> null, q, timer, () -> false, (l, s, k, j) -> { }, timeoutMs);
        return new OverlayRequests(h, () -> new HistorianNotes(slowStore), () -> null);
    }

    @Test
    void notesAreReadOnTheQueueNotByTheCaller() throws Exception {
        ReadQueue q = new ReadQueue(pool, 1);
        long before = System.nanoTime();
        var out = overlays(q, 10_000).notes(access, List.of("[default]Line1/Flow", "[default]Line2/Flow"), NOW - 3_600_000, NOW);
        assertTrue(System.nanoTime() - before < TimeUnit.SECONDS.toNanos(1), "the caller is back at once");
        hold.countDown();
        JsonObject o = out.get(5, TimeUnit.SECONDS);
        assertEquals(0, o.getAsJsonArray("items").size());
        // (Only the allowed pen was read.)
        assertEquals(1, queried.get());
    }

    @Test
    void aSlowHistorianIsAnsweredAsTimedOutAtTheDeadline() {
        var out = overlays(new ReadQueue(pool, 1), 300).notes(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
    }

    @Test
    void notesReadWhileTheConfigurationChangedAreNotSent() throws Exception {
        var out = overlays(new ReadQueue(pool, 1), 10_000).notes(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        while (queried.get() == 0) {
            Thread.sleep(10);
        }
        rules.set(null);
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
    }

    @Test
    void alarmsWithoutAJournalSaySo() {
        assertThrows(ChartException.class, () -> overlays(new ReadQueue(pool, 1), 10_000)
            .alarms(access, "", List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW));
    }
}
