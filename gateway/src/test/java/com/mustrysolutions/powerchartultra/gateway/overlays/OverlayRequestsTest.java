package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Date;
import java.util.List;
import java.util.concurrent.CompletableFuture;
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

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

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
            stored.incrementAndGet();
            try {
                hold.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return List.of();
        }
    };

    private final AtomicInteger stored = new AtomicInteger();
    private static final ChartPermissions ANYONE_NOTES = new ChartPermissions("Administrator", List.of(), List.of(),
        List.of());
    private static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));

    /** Who writes, the journal and each tag's historian as the configuration and tags say now. */
    private final AtomicReference<ChartPermissions> permissions = new AtomicReference<>(ANYONE_NOTES);
    private final AtomicReference<String> journal = new AtomicReference<>("Journal");
    private final AtomicReference<String> historian = new AtomicReference<>("Core");

    private final OverlayRequests.Access access = new OverlayRequests.Access() {
        @Override
        public Rules rules() {
            Rules r = rules.get();
            if (r == null) {
                throw new SecurityException("The chart's configuration changed while this was read.");
            }
            return r;
        }

        @Override
        public OverlayRequests.Writer writer() {
            return new OverlayRequests.Writer(permissions.get(), ALICE);
        }

        @Override
        public String alarmJournal() {
            return journal.get();
        }

        @Override
        public String historian(TagRef tag) {
            return historian.get();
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

    private static Rules rules(List<String> roots, List<String> historians) {
        return new Rules(new PathRules(roots, historians), 7 * 86_400_000L, 7, 20, 1_000_000);
    }

    /** Alarms read from a journal that waits until {@code hold} opens. */
    private final AtomicReference<String> readFrom = new AtomicReference<>();

    private OverlayRequests overlays(ReadQueue q, long timeoutMs) {
        HistoryRequests h = new HistoryRequests((c, d) -> null, q, timer, () -> false, (l, s, k, j) -> { }, timeoutMs);
        return new OverlayRequests(h, new OverlayRequests.Readers() {
            @Override
            public HistorianNotes notes(long deadline) {
                return new HistorianNotes(slowStore);
            }

            @Override
            public JsonObject alarms(String j, List<TagRef> tags, long start, long end, long deadline) {
                readFrom.set(j);
                queried.incrementAndGet();
                try {
                    hold.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return new JsonObject();
            }
        });
    }

    /** Waits until the store or journal has been asked {@code n} times. */
    private void untilQueried(int n) throws InterruptedException {
        long until = System.currentTimeMillis() + 5_000;
        while (queried.get() < n && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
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
        journal.set("");
        assertThrows(ChartException.class, () -> overlays(new ReadQueue(pool, 1), 10_000)
            .alarms(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW));
    }

    @Test
    void aNoteIsWrittenOnTheQueueNotByTheCaller() throws Exception {
        long before = System.nanoTime();
        var out = overlays(new ReadQueue(pool, 1), 10_000).saveNote(access, "[default]Line1/Flow", "", NOW, 0,
            "Filter changed");
        assertTrue(System.nanoTime() - before < TimeUnit.SECONDS.toNanos(1), "the caller is back at once");
        hold.countDown();
        assertTrue(out.get(5, TimeUnit.SECONDS).get("id").getAsString().length() > 10);
        assertEquals(1, stored.get());
    }

    @Test
    void aNoteWriteNotStartedByItsDeadlineNeverStarts() throws Exception {
        ReadQueue q = new ReadQueue(pool, 1);
        OverlayRequests o = overlays(q, 300);
        // (Something without a deadline holds the only place; the write waits behind it past its
        // deadline. A read past its own deadline would give its place back.)
        q.submit(() -> {
            try {
                hold.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, () -> { });
        var write = o.deleteNote(access, "[default]Line1/Flow", java.util.UUID.randomUUID().toString(), NOW);
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        hold.countDown();
        Thread.sleep(200);
        assertEquals(0, stored.get());
    }

    @Test
    void aUserWhoMayNotNoteIsRefusedBeforeAnythingIsQueued() {
        permissions.set(new ChartPermissions("Administrator", List.of(), List.of(), List.of("Engineer")));
        assertThrows(ChartException.class, () -> overlays(new ReadQueue(pool, 1), 10_000).saveNote(access,
            "[default]Line1/Flow", "", NOW, 0, "x"));
    }

    // ----- what changes while a request waits applies to it -----

    /** A note write queued behind a notes read that holds the only place. */
    private CompletableFuture<JsonObject> writeBehindARead() throws Exception {
        OverlayRequests o = overlays(new ReadQueue(pool, 1), 10_000);
        o.notes(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        untilQueried(1);
        return o.saveNote(access, "[default]Line1/Flow", "", NOW, 0, "Filter changed");
    }

    @Test
    void aNoteRoleTakenAwayWhileTheWriteWaitedWritesNothing() throws Exception {
        var write = writeBehindARead();
        // (Only the Engineer role may note now; Alice is an Operator.)
        permissions.set(new ChartPermissions("Administrator", List.of(), List.of(), List.of("Engineer")));
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ChartException c && c.code() == ChartException.Code.FORBIDDEN, e.toString());
        assertEquals(0, stored.get());
    }

    @Test
    void aBrowseRootRemovedWhileTheWriteWaitedWritesNothing() throws Exception {
        var write = writeBehindARead();
        rules.set(rules(List.of("[default]Line2"), List.of()));
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(0, stored.get());
    }

    @Test
    void aHistorianNoLongerAllowedWhileTheWriteWaitedWritesNothing() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core")));
        var write = writeBehindARead();
        rules.set(rules(List.of("[default]Line1"), List.of("Timescale")));
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(0, stored.get());
    }

    @Test
    void notesOfAHistorianNoLongerAllowedWhenTheReadEndsAreNotSent() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core")));
        var out = overlays(new ReadQueue(pool, 1), 10_000).notes(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        untilQueried(1);
        rules.set(rules(List.of("[default]Line1"), List.of("Timescale")));
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
    }

    @Test
    void alarmsAreReadFromTheJournalNamedWhenTheirTurnComesAndNotSentWhenItChanged() throws Exception {
        var out = overlays(new ReadQueue(pool, 1), 10_000).alarms(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        untilQueried(1);
        assertEquals("Journal", readFrom.get());
        journal.set("Other");
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
    }

    @Test
    void alarmsOfATagOutsideTheRootsNowAreNotSent() throws Exception {
        var out = overlays(new ReadQueue(pool, 1), 10_000).alarms(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        untilQueried(1);
        rules.set(rules(List.of("[default]Line2"), List.of()));
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
    }
}
