package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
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
import com.inductiveautomation.ignition.common.sqltags.history.annotations.AnnotationType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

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
    /** The session's user now; the requests here were sent by Alice. */
    private final AtomicReference<ChartUser> signedIn = new AtomicReference<>(ALICE);

    /** How long a read of a tag's historian takes. */
    private final java.util.concurrent.atomic.AtomicLong historianWait = new java.util.concurrent.atomic.AtomicLong();

    /** Tags the session may not read, by lower-case path. */
    private final java.util.Set<String> denied = java.util.concurrent.ConcurrentHashMap.newKeySet();

    private final OverlayRequests.Access access = new OverlayRequests.Access() {
        @Override
        public java.util.concurrent.CompletableFuture<java.util.Map<String, String>> unreadable(java.util.List<TagRef> tags, Clearance clearance) {
            java.util.Set<String> out = new java.util.HashSet<>();
            tags.stream().map(t -> t.full().toLowerCase(java.util.Locale.ROOT)).filter(denied::contains).forEach(out::add);
            return java.util.concurrent.CompletableFuture.completedFuture(
                com.mustrysolutions.powerchartultra.gateway.tags.Refusals.of(out));
        }

        @Override
        public Rules rules() {
            Rules r = rules.get();
            if (r == null) {
                throw new Errors.Refused("The chart's configuration changed while this was read.");
            }
            return r;
        }

        @Override
        public OverlayRequests.Writer writer() throws ChartException {
            // (As the gateway's authorization does: the request was sent by Alice, so only she writes.)
            ChartUser now = signedIn.get();
            now.requireSame(ALICE);
            return new OverlayRequests.Writer(permissions.get(), now);
        }

        @Override
        public String alarmJournal() {
            return journal.get();
        }

        @Override
        public String historian(TagRef tag, long deadline) {
            long wait = historianWait.get();
            if (wait > 0) {
                try {
                    Thread.sleep(wait);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            return historian.get();
        }

        @Override
        public boolean discrete(TagRef tag, long deadline) {
            return false;
        }

        @Override
        public long gapAfter(TagRef tag, long deadline) {
            return 0;
        }
    };

    private static Rules rules(List<String> roots, List<String> historians) {
        return new Rules(new PathRules(roots, historians), 7 * 86_400_000L, 7, 20, 1_000_000);
    }

    /** Alarms read from a journal that waits until {@code hold} opens. */
    private final AtomicReference<String> readFrom = new AtomicReference<>();

    /** The overlays with each request's deadline stamped as the gateway does when it arrives: {@code timeoutMs} after. */
    private record Timed(OverlayRequests o, long timeoutMs) {
        long due() {
            return System.currentTimeMillis() + timeoutMs;
        }

        java.util.concurrent.CompletableFuture<JsonObject> notes(OverlayRequests.Access a, List<String> paths, long start,
                long end) {
            return o.notes(a, paths, start, end, start, end, due());
        }

        java.util.concurrent.CompletableFuture<JsonObject> alarms(OverlayRequests.Access a, List<String> paths, long start,
                long end) throws Exception {
            return o.alarms(a, paths, start, end, due());
        }

        java.util.concurrent.CompletableFuture<JsonObject> saveNote(OverlayRequests.Access a, String path, String id,
                long noteTime, long time, long endTime, String text) throws Exception {
            return o.saveNote(a, path, id, noteTime, time, endTime, text, due()).thenApply(Committed::answer);
        }

        java.util.concurrent.CompletableFuture<JsonObject> deleteNote(OverlayRequests.Access a, String path, String id,
                long time) throws Exception {
            return o.deleteNote(a, path, id, time, due()).thenApply(Committed::answer);
        }
    }

    private Timed overlays(ReadQueue q, long timeoutMs) {
        return overlays(q, timeoutMs, slowStore);
    }

    private Timed overlays(ReadQueue q, long timeoutMs, HistorianNotes.Store notes) {
        return overlays(q, timeoutMs, notes, HistoryService.Threads.NONE);
    }

    private Timed overlays(ReadQueue q, long timeoutMs, HistorianNotes.Store notes,
            HistoryService.Threads threads) {
        HistoryRequests h = new HistoryRequests((c, d) -> null, q, timer, () -> false, (l, s, k, j) -> { });
        return new Timed(new OverlayRequests(h, new OverlayRequests.Readers() {
            @Override
            public HistorianNotes notes(long deadline) {
                return new HistorianNotes(notes, threads, deadline);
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
        }), timeoutMs);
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
    void notesAndAlarmsOutsideTheTimesAnyChartShowsAreRefusedBeforeAnythingIsQueued() {
        rules.set(new Rules(new PathRules(List.of("[default]Line1"), List.of()), Long.MAX_VALUE, null, 20, 1_000_000));
        Timed o = overlays(new ReadQueue(pool, 1), 10_000);
        long century = 100 * 365 * 86_400_000L;
        assertThrows(Errors.Invalid.class, () -> o.notes(access, List.of("[default]Line1/Flow"), NOW - century - 1, NOW));
        assertThrows(Errors.Invalid.class, () -> o.alarms(access, List.of("[default]Line1/Flow"), 1_000, NOW));
        assertEquals(0, queried.get());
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
        var out = overlays(new ReadQueue(pool, 1), 10_000).saveNote(access, "[default]Line1/Flow", "", 0, NOW, 0,
            "Filter changed");
        assertTrue(System.nanoTime() - before < TimeUnit.SECONDS.toNanos(1), "the caller is back at once");
        hold.countDown();
        assertTrue(out.get(5, TimeUnit.SECONDS).get("id").getAsString().length() > 10);
        assertEquals(1, stored.get());
    }

    @Test
    void aNoteWriteNotStartedByItsDeadlineNeverStarts() throws Exception {
        ReadQueue q = new ReadQueue(pool, 1);
        Timed o = overlays(q, 300);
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
        // (Never started, so never made: the plain timeout.)
        assertFalse(OverlayRequests.MAY_BE_DONE.equals(e.getCause().getMessage()));
        hold.countDown();
        Thread.sleep(200);
        assertEquals(0, stored.get());
    }

    @Test
    void aNoteStoreStillRunningAtItsDeadlineSaysItMayStillBeMadeAndWhereToLook() throws Exception {
        // (The historian's store has not returned by the deadline: the note may still be stored.)
        var out = overlays(new ReadQueue(pool, 1), 300).saveNote(access, "[default]Line1/Flow", "", 0, NOW, 0,
            "Filter changed");
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        assertEquals(OverlayRequests.MAY_BE_DONE, e.getCause().getMessage());
        assertEquals(1, stored.get());
        // (The browser's own words for a note write it stopped waiting for: errors.ts timeoutText.)
        assertEquals("The gateway did not answer in time: it may still have been made. Look at the notes list "
            + "before you try again.", OverlayRequests.MAY_BE_DONE);
        assertTrue(OverlayRequests.writes("notes.save") && OverlayRequests.writes("notes.delete"));
        assertFalse(OverlayRequests.writes("notes"));
    }

    @Test
    void aUserWhoMayNotNoteIsRefusedBeforeAnythingIsQueued() {
        permissions.set(new ChartPermissions("Administrator", List.of(), List.of(), List.of("Engineer")));
        assertThrows(ChartException.class, () -> overlays(new ReadQueue(pool, 1), 10_000).saveNote(access,
            "[default]Line1/Flow", "", 0, NOW, 0, "x"));
    }

    @Test
    void aNoteOutsideTheTimesAnyChartShowsIsRefusedBeforeAnythingIsQueued() {
        Timed o = overlays(new ReadQueue(pool, 1), 10_000);
        long earliest = ReadAuthorization.EARLIEST;
        long latest = ReadAuthorization.LATEST;
        for (long[] t : new long[][] {{earliest - 1, 0}, {latest + 1, 0}, {NOW, latest + 1}, {1, 0}}) {
            ChartException e = assertThrows(ChartException.class, () -> o.saveNote(access, "[default]Line1/Flow", "", 0,
                t[0], t[1], "x"));
            assertEquals(ChartException.Code.INVALID, e.code());
            assertTrue(e.getMessage().contains("outside the times"), e.getMessage());
        }
        assertEquals(0, stored.get());
        // (Its bounds themselves are times a chart shows.)
        assertTrue(OverlayRequests.withinTimes(earliest) && OverlayRequests.withinTimes(latest));
    }

    // ----- what changes while a request waits applies to it -----

    /** A note write queued behind a notes read that holds the only place. */
    private CompletableFuture<JsonObject> writeBehindARead() throws Exception {
        Timed o = overlays(new ReadQueue(pool, 1), 10_000);
        o.notes(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW);
        untilQueried(1);
        return o.saveNote(access, "[default]Line1/Flow", "", 0, NOW, 0, "Filter changed");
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
    void aNoteWriteThatWaitedWhileAnotherUserSignedInIsRefusedAsStaleAndWritesNothing() throws Exception {
        var write = writeBehindARead();
        // (Alice signs out and Bob signs in on the same station while her note waits.)
        signedIn.set(ChartUser.of("default", "bob", List.of("Operator")));
        hold.countDown();
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ChartException c && c.code() == ChartException.Code.STALE, e.toString());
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

    // ----- a note is changed only on the tag it is on -----

    /** Notes kept per tag, with a hook that runs at the next notes read and one after the next store. */
    private final class Notes extends HistorianNotesTest.FakeStore {
        Runnable onQuery;
        Runnable onStore;

        @Override
        public List<QualifiedValue> store(List<Annotation> annotations) {
            List<QualifiedValue> out = super.store(annotations);
            Runnable r = onStore;
            onStore = null;
            if (r != null) {
                r.run();
            }
            return out;
        }

        @Override
        public List<Annotation> query(QualifiedPath path, Date start, Date end) {
            Runnable r = onQuery;
            onQuery = null;
            if (r != null) {
                r.run();
            }
            return super.query(path, start, end).stream()
                .filter(a -> !a.getRangeStart().after(end) && !(a.getRangeEnd() == null ? a.getRangeStart() : a.getRangeEnd())
                    .before(start)).toList();
        }
    }

    private static final TagRef LEVEL = new TagRef("default", List.of("Line1", "Level"));

    /** A note on Line1/Level, stored at {@code NOW}: its id. */
    private static String levelNote(Notes store) throws Exception {
        return new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).add(HistorianNotesTest.at(LEVEL), null,
            NOW, null, "Level probe cleaned", HistorianNotesTest.SAME, HistorianNotesTest.ANY).id();
    }

    @Test
    void aNoteStoredWhileTheConfigurationChangesIsAnsweredAsStoredAndStoredOnce() throws Exception {
        Notes store = new Notes();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        // An add: the configuration is edited while the historian stores it.
        store.onStore = () -> rules.set(null);
        JsonObject added = o.saveNote(access, "[default]Line1/Level", "", 0, NOW, 0, "Filter changed")
            .get(5, TimeUnit.SECONDS);
        assertEquals(1, store.stored.size());
        assertEquals(store.stored.get(0).getStorageId().toString(), added.get("id").getAsString());
        rules.set(rules(List.of("[default]Line1"), List.of()));
        // A change of its text: the user signs out while it is stored.
        String id = added.get("id").getAsString();
        store.onStore = () -> signedIn.set(ChartUser.ANONYMOUS);
        assertEquals(id, o.saveNote(access, "[default]Line1/Level", id, NOW, NOW, 0, "Filter changed twice")
            .get(5, TimeUnit.SECONDS).get("id").getAsString());
        assertEquals("Filter changed twice", store.stored.get(0).getData());
        signedIn.set(ALICE);
        // A removal: the configuration is edited while it is made.
        store.onStore = () -> rules.set(null);
        o.deleteNote(access, "[default]Line1/Level", id, NOW).get(5, TimeUnit.SECONDS);
        assertEquals(0, store.stored.size());
    }

    @Test
    void aNoteIdOfAnotherTagIsNeitherChangedNorRemoved() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        // (Alice may note on Line1/Flow; the id she sends is the note of Line1/Level.)
        var change = o.saveNote(access, "[default]Line1/Flow", id, NOW, NOW, 0, "Mine now");
        var e = assertThrows(ExecutionException.class, () -> change.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ChartException c && c.code() == ChartException.Code.NOT_FOUND, e.toString());
        var remove = o.deleteNote(access, "[default]Line1/Flow", id, NOW);
        e = assertThrows(ExecutionException.class, () -> remove.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ChartException c && c.code() == ChartException.Code.NOT_FOUND, e.toString());
        assertEquals(1, store.stored.size());
        assertEquals("Level probe cleaned", store.stored.get(0).getData());
        assertEquals(HistoryService.qualified(LEVEL), store.stored.get(0).getPath());
    }

    @Test
    void aNoteIsChangedAndRemovedOnTheTagAndAtTheTimeItIsOn() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        // (Not at the time it is stored at: refused.)
        var wrongTime = o.saveNote(access, "[default]Line1/Level", id, NOW - 60_000, NOW, 0, "Moved");
        assertThrows(ExecutionException.class, () -> wrongTime.get(5, TimeUnit.SECONDS));
        assertEquals("Level probe cleaned", store.stored.get(0).getData());
        // (A change without the note's time is refused before anything is queued.)
        assertThrows(ChartException.class, () -> o.saveNote(access, "[default]Line1/Level", id, 0, NOW, 0, "x"));
        assertEquals(id, o.saveNote(access, "[default]Line1/Level", id, NOW, NOW, 0, "Cleaned once")
            .get(5, TimeUnit.SECONDS).get("id").getAsString());
        assertEquals("Cleaned once", store.stored.get(0).getData());
        // (Moved: the note under an id of its own, the one before removed.)
        String moved = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Cleaned twice")
            .get(5, TimeUnit.SECONDS).get("id").getAsString();
        assertEquals(1, store.stored.size());
        assertEquals("Cleaned twice", store.stored.get(0).getData());
        o.deleteNote(access, "[default]Line1/Level", moved, NOW + 1_000).get(5, TimeUnit.SECONDS);
        assertEquals(0, store.stored.size());
    }

    @Test
    void aNoteRoleTakenAwayWhileAMoveStoresItsNewNoteKeepsTheOldOneAndTheAnswerSaysSo() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        // (Only the Engineer role may note once the new note is stored; Alice is an Operator.)
        store.onStore = () -> permissions.set(new ChartPermissions("Administrator", List.of(), List.of(),
            List.of("Engineer")));
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        JsonObject out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        String moved = out.get("id").getAsString();
        assertTrue(out.get("incomplete").getAsString().contains("not complete"), out.toString());
        assertEquals(2, store.stored.size(), "the new note stored, the old one kept");
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(id)));
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(moved)));
    }

    @Test
    void anotherUserSignedInOnceAMoveStoresItsNewNoteKeepsTheOldOneAndTheAnswerSaysSo() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        // (A removal of a note Alice moved, refused once Bob signed in: the move is not complete.)
        store.onStore = () -> signedIn.set(ChartUser.of("default", "bob", List.of("Operator")));
        JsonObject out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertTrue(out.get("incomplete").getAsString().contains("signed in or out"), out.toString());
        assertEquals(2, store.stored.size(), "the new note stored, the old one kept");
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(id)));
    }

    @Test
    void aTagTheSessionMayNoLongerReadOnceAMoveStoresItsNewNoteKeepsTheOldOne() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        // (The tag's read permissions no longer let the session read it once the new note is stored.)
        store.onStore = () -> denied.add("[default]line1/level");
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        JsonObject out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        String moved = out.get("id").getAsString();
        assertTrue(out.get("incomplete").getAsString().contains("was not removed"), out.toString());
        assertTrue(out.get("incomplete").getAsString().contains("Reference"), out.toString());
        assertEquals(2, store.stored.size(), "the new note stored, the old one kept");
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(id)));
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(moved)));
    }

    @Test
    void aTagMovedToAnotherHistorianOnceAMoveStoresItsNewNoteKeepsTheOldOne() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core", "Timescale")));
        Notes store = new Notes();
        String id = levelNote(store);
        // (Both historians allowed; the tag's historian is another one once the new note is stored.)
        store.onStore = () -> historian.set("Timescale");
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        JsonObject out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertTrue(out.get("incomplete").getAsString().contains("historian of [default]Line1/Level changed"),
            out.toString());
        assertEquals(2, store.stored.size(), "the new note stored, the old one kept");
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(id)));
    }

    @Test
    void aMoveWhoseRequestRunsOutOfTimeOnceItsNewNoteIsStoredIsAnsweredWithItsId() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core")));
        Notes store = new Notes();
        String id = levelNote(store);
        // (The tag's historian, read again before the removal, answers only after the deadline.)
        store.onStore = () -> historianWait.set(1_500);
        Timed o = overlays(new ReadQueue(pool, 1), 500, store);
        JsonObject out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        // (Not a timeout: the success with the new note's id, the move said to be not known complete.)
        String moved = out.get("id").getAsString();
        assertFalse(moved.equals(id));
        assertTrue(out.get("incomplete").getAsString().contains("may not be complete"), out.toString());
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(moved)));
    }

    @Test
    void aMoveAskedAgainWhileItsOldNoteIsStillThereStoresNoThirdNote() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        // (The first time, the removal is refused: the move is not complete, both notes there.)
        store.onStore = () -> permissions.set(new ChartPermissions("Administrator", List.of(), List.of(),
            List.of("Engineer")));
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        JsonObject first = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertTrue(first.has("incomplete"), first.toString());
        assertEquals(2, store.stored.size());
        // Asked again once allowed: the note stored the first time is the one kept, the old one removed.
        permissions.set(ANYONE_NOTES);
        JsonObject again = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertFalse(again.has("incomplete"), again.toString());
        assertEquals(first.get("id").getAsString(), again.get("id").getAsString());
        assertEquals(1, store.stored.size());
        assertEquals(first.get("id").getAsString(), store.stored.get(0).getStorageId().toString());
    }

    @Test
    void aMoveWhoseAnswerWasLostIsAnsweredFromItsReplacementOnceTheHistorianNoLongerListsTheOldNote() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        JsonObject first = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertFalse(first.has("incomplete"), first.toString());
        // (The move is complete: the historian no longer lists the note at its old time.)
        assertTrue(store.stored.stream().noneMatch(a -> a.getStorageId().toString().equals(id)));
        // Its answer lost, the browser asks the same again: the replacement's id, not "not found", and
        // nothing more stored or removed.
        JsonObject again = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertFalse(again.has("incomplete"), again.toString());
        assertEquals(first.get("id").getAsString(), again.get("id").getAsString());
        assertEquals(first.get("type").getAsString(), again.get("type").getAsString());
        assertEquals(1, store.stored.size());
        // (Not the same move, from that note: refused as gone, nothing written.)
        var other = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 2_000, 0, "Moved");
        var e = assertThrows(ExecutionException.class, () -> other.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ChartException c && c.code() == ChartException.Code.NOT_FOUND, e.toString());
        assertEquals(1, store.stored.size());
    }

    @Test
    void aMoveWhosePermissionsAndHistorianStayRemovesTheOldNote() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core")));
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        JsonObject out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved")
            .get(5, TimeUnit.SECONDS);
        assertFalse(out.has("incomplete"), out.toString());
        assertEquals(1, store.stored.size());
        assertEquals(out.get("id").getAsString(), store.stored.get(0).getStorageId().toString());
    }

    @Test
    void aChangeKeepsATypeOfAScriptsOwnAndANoteBecomesARangeAsItIsNow() throws Exception {
        Notes store = new Notes();
        // (A script stored an annotation of its own type on the tag.)
        String id = java.util.UUID.randomUUID().toString();
        store.store(List.of(Annotation.newBuilder().path(HistoryService.qualified(LEVEL)).type("batch")
            .start(new Date(NOW)).data("Batch 41").storageId(java.util.UUID.fromString(id)).build()));
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        var out = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW, 0, "Batch 42").get(5, TimeUnit.SECONDS);
        assertEquals("batch", out.get("type").getAsString());
        assertEquals("batch", store.stored.get(0).getType());
        assertEquals("Batch 42", store.stored.get(0).getData());
        // (A note of the chart's own made a range: stored as a range.)
        String note = levelNote(store);
        out = o.saveNote(access, "[default]Line1/Level", note, NOW, NOW, NOW + 60_000, "Cleaning").get(5, TimeUnit.SECONDS);
        assertEquals(AnnotationType.RANGE.getType(), out.get("type").getAsString());
        // (Made a range, so moved: stored under the id the answer names, the note before removed.)
        String range = out.get("id").getAsString();
        assertEquals(AnnotationType.RANGE.getType(), store.stored.stream()
            .filter(a -> a.getStorageId().toString().equals(range)).findFirst().orElseThrow().getType());
        assertTrue(store.stored.stream().noneMatch(a -> a.getStorageId().toString().equals(note)));
    }

    @Test
    void aNoteWhoseTagMovesToAnotherHistorianWhileItIsLookedUpIsNotWritten() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core", "Timescale")));
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        store.onQuery = () -> historian.set("Timescale");
        var change = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW, 0, "Changed");
        var e = assertThrows(ExecutionException.class, () -> change.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ReadAuthorization.Moved, e.toString());
        assertEquals("Level probe cleaned", store.stored.get(0).getData());
    }

    @Test
    void aMoveWhoseTagIsNoLongerReadableOnceItsNoteIsReadAgainInItsTurnWritesNothing() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        // (While the move reads its note in its turn, the tag's read permissions are tightened.)
        store.onQuery = () -> denied.add("[default]line1/level");
        var move = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved");
        var e = assertThrows(ExecutionException.class, () -> move.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(1, store.stored.size(), "nothing stored, nothing removed");
        assertEquals(id, store.stored.get(0).getStorageId().toString());
        assertEquals("Level probe cleaned", store.stored.get(0).getData());
    }

    @Test
    void aMoveWhoseTagMovesToAnotherHistorianOnceItsNoteIsReadAgainInItsTurnWritesNothing() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core", "Timescale")));
        Notes store = new Notes();
        String id = levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        store.onQuery = () -> historian.set("Timescale");
        var move = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved");
        var e = assertThrows(ExecutionException.class, () -> move.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ReadAuthorization.Moved, e.toString());
        assertEquals(1, store.stored.size());
        assertEquals(id, store.stored.get(0).getStorageId().toString());
    }

    @Test
    void notesReadWhileTheirTagMovesToAnotherHistorianAreNotSent() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core", "Timescale")));
        Notes store = new Notes();
        levelNote(store);
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store);
        store.onQuery = () -> historian.set("Timescale");
        var out = o.notes(access, List.of("[default]Line1/Level"), NOW - 3_600_000, NOW + 1);
        var e = assertThrows(ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ReadAuthorization.Moved, e.toString());
        // (Read again, from the one historian it is on now: sent.)
        assertEquals(1, o.notes(access, List.of("[default]Line1/Level"), NOW - 3_600_000, NOW + 1)
            .get(5, TimeUnit.SECONDS).getAsJsonArray("items").size());
    }

    // ----- a note write takes its place first, then is allowed right before it writes -----

    /** Query threads whose place for a write waits for {@code during} first (a slow tag read, a full historian). */
    private static HistoryService.Threads waitingPlace(List<String> entered, Runnable during) {
        return new HistoryService.Threads() {
            @Override
            public AutoCloseable enter(TagRef tag, long deadline) {
                entered.add("read " + tag.full());
                return () -> { };
            }

            @Override
            public AutoCloseable enter(TagRef tag, String historian, long deadline) {
                entered.add("write " + historian);
                during.run();
                return () -> entered.add("left");
            }
        };
    }

    @Test
    void aNoteRoleTakenAwayWhileTheWriteWaitsForItsPlaceWritesNothing() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core")));
        Notes store = new Notes();
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store, waitingPlace(entered,
            () -> permissions.set(new ChartPermissions("Administrator", List.of(), List.of(), List.of("Engineer")))));
        var write = o.saveNote(access, "[default]Line1/Flow", "", 0, NOW, 0, "Filter changed");
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof ChartException c && c.code() == ChartException.Code.FORBIDDEN, e.toString());
        assertEquals(0, store.stored.size());
        // (Its place was taken by the historian the tag was allowed on, and given back.)
        assertEquals(List.of("write Core", "left"), entered);
    }

    @Test
    void aHistorianNoLongerAllowedWhileTheRemovalWaitsForItsPlaceRemovesNothing() throws Exception {
        rules.set(rules(List.of("[default]Line1"), List.of("Core")));
        Notes store = new Notes();
        String id = levelNote(store);
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store, waitingPlace(entered,
            () -> rules.set(rules(List.of("[default]Line1"), List.of("Timescale")))));
        var remove = o.deleteNote(access, "[default]Line1/Level", id, NOW);
        var e = assertThrows(ExecutionException.class, () -> remove.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(1, store.stored.size());
        assertEquals(List.of("read [default]Line1/Level", "write Core", "left"), entered);
    }

    @Test
    void aNoteWriteWhoseRequestAnsweredWhileItWaitedForItsPlaceNeverStarts() throws Exception {
        Notes store = new Notes();
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 300, store, waitingPlace(entered, () -> {
            try {
                Thread.sleep(600);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
            }
        }));
        var write = o.saveNote(access, "[default]Line1/Flow", "", 0, NOW, 0, "Filter changed");
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        long until = System.currentTimeMillis() + 2_000;
        while (!entered.contains("left") && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
        assertEquals(List.of("write null", "left"), entered);
        assertEquals(0, store.stored.size());
    }

    /**
     * With no historians named, a write's place is taken by the tag's historian as last read from it,
     * which may wait for a tag read: the tag's read permissions are tightened meanwhile, the session's
     * levels unchanged. Read again once the place is taken, so nothing is written.
     */
    private HistoryService.Threads tightenedWhileThePlaceWaits(List<String> entered) {
        return waitingPlace(entered, () -> {
            denied.add("[default]line1/flow");
            denied.add("[default]line1/level");
        });
    }

    @Test
    void aNoteWhoseTagIsTightenedWhileItsHistorianIsLookedUpForItsPlaceIsNotAdded() throws Exception {
        Notes store = new Notes();
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store, tightenedWhileThePlaceWaits(entered));
        var write = o.saveNote(access, "[default]Line1/Flow", "", 0, NOW, 0, "Filter changed");
        var e = assertThrows(ExecutionException.class, () -> write.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(0, store.stored.size());
        assertEquals(List.of("write null", "left"), entered);
    }

    @Test
    void aNoteWhoseTagIsTightenedWhileItsHistorianIsLookedUpForItsPlaceIsNotChanged() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store, tightenedWhileThePlaceWaits(entered));
        var change = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW, 0, "Changed");
        var e = assertThrows(ExecutionException.class, () -> change.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(1, store.stored.size());
        assertEquals("Level probe cleaned", store.stored.get(0).getData());
        // (The note read in its turn, then the write's place, then refused: nothing written.)
        assertEquals(List.of("read [default]Line1/Level", "write null", "left"), entered);
    }

    @Test
    void aNoteWhoseTagIsTightenedWhileItsHistorianIsLookedUpForItsPlaceIsNotMoved() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store, tightenedWhileThePlaceWaits(entered));
        var move = o.saveNote(access, "[default]Line1/Level", id, NOW, NOW + 1_000, 0, "Moved");
        var e = assertThrows(ExecutionException.class, () -> move.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(1, store.stored.size(), "nothing stored, nothing removed");
        assertEquals(id, store.stored.get(0).getStorageId().toString());
    }

    @Test
    void aNoteWhoseTagIsTightenedWhileItsHistorianIsLookedUpForItsPlaceIsNotRemoved() throws Exception {
        Notes store = new Notes();
        String id = levelNote(store);
        List<String> entered = new java.util.concurrent.CopyOnWriteArrayList<>();
        Timed o = overlays(new ReadQueue(pool, 1), 10_000, store, tightenedWhileThePlaceWaits(entered));
        var remove = o.deleteNote(access, "[default]Line1/Level", id, NOW);
        var e = assertThrows(ExecutionException.class, () -> remove.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
        assertEquals(1, store.stored.size());
        assertEquals(List.of("read [default]Line1/Level", "write null", "left"), entered);
    }

    @Test
    void notesAndAlarmsLeaveOutTagsTheSessionMayNotRead() throws Exception {
        denied.add("[default]line1/flow");
        hold.countDown();
        JsonObject notes = overlays(new ReadQueue(pool, 1), 10_000).notes(access, List.of("[default]Line1/Flow"),
            NOW - 3_600_000, NOW).get(5, TimeUnit.SECONDS);
        assertEquals(0, notes.getAsJsonArray("items").size());
        // (Its notes were never read.)
        assertEquals(0, queried.get());
        AtomicReference<List<TagRef>> asked = new AtomicReference<>();
        HistoryRequests h = new HistoryRequests((c, d) -> null, new ReadQueue(pool, 1), timer, () -> false,
            (l, s, k, j) -> { });
        new OverlayRequests(h, new OverlayRequests.Readers() {
            @Override
            public HistorianNotes notes(long deadline) {
                throw new UnsupportedOperationException();
            }

            @Override
            public JsonObject alarms(String j, List<TagRef> tags, long start, long end, long deadline) {
                asked.set(tags);
                return new JsonObject();
            }
        }).alarms(access, List.of("[default]Line1/Flow"), NOW - 3_600_000, NOW, System.currentTimeMillis() + 10_000)
            .get(5, TimeUnit.SECONDS);
        assertEquals(List.of(), asked.get());
    }
}
