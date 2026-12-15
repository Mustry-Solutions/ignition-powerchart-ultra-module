package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.UUID;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.AnnotationType;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

class HistorianNotesTest {

    static final TagRef FLOW = new TagRef("default", List.of("Line1", "Flow"));
    static final TagRef LEVEL = new TagRef("default", List.of("Line1", "Level"));

    /** A tag as allowed with no historian named. */
    static Allowed at(TagRef tag) {
        return new Allowed(tag, null, Clearance.NONE);
    }

    /** A write that is always allowed. */
    static final HistorianNotes.Guard ANY = t -> { };

    /** The tag allowed again as it was. */
    static final HistorianNotes.Recheck SAME = t -> t;

    /** A move's store allowed, its removal refused, {@code before} run as it is asked. */
    static HistorianNotes.Guard removalRefused(Runnable before) {
        int[] asked = {0};
        return t -> {
            if (asked[0]++ > 0) {
                before.run();
                throw new Errors.Refused("not now");
            }
        };
    }

    /** Told nothing of a moved note's new id. */
    static final java.util.function.Consumer<HistorianNotes.Saved> NO_ONE = saved -> { };

    /** A note's id, as the browser sends it. */
    static String idOf(Annotation a) {
        return a.getStorageId().toString();
    }

    /** A note's stored time, as the browser sends it ({@code noteTime}). */
    static long timeOf(Annotation a) {
        return a.getRangeStart().getTime();
    }

    /**
     * Keeps what was stored and answers queries from it, per path, as the Core historian stores
     * (8.3.6, read in its module): a removal removes the note of its id; an annotation marked as
     * updated changes the type and text of the note of its id, never its times; any other is a new
     * note, also with the id of one kept. With {@code upsert}, as the TimescaleDB historian: any
     * annotation replaces the note of its id.
     */
    static class FakeStore implements HistorianNotes.Store {
        final List<Annotation> stored = new ArrayList<>();
        RuntimeException failOn;
        boolean upsert;

        @Override
        public List<Annotation> query(QualifiedPath path, Date start, Date end) {
            if (failOn != null && path.toString().contains("Level")) {
                throw failOn;
            }
            // (As a historian does: the notes that touch the range.)
            return stored.stream().filter(a -> a.getPath().equals(path)
                && a.getRangeStart().getTime() <= end.getTime()
                && (a.getRangeEnd() == null ? a.getRangeStart() : a.getRangeEnd()).getTime() >= start.getTime()).toList();
        }

        @Override
        public List<QualifiedValue> store(List<Annotation> annotations) {
            for (Annotation a : annotations) {
                java.util.function.Predicate<Annotation> same = x -> x.hasStorageId() && x.getStorageId().equals(a.getStorageId());
                if (a.isDeleted() || upsert) {
                    stored.removeIf(same);
                    if (!a.isDeleted()) {
                        stored.add(a);
                    }
                } else if (a.isUpdated()) {
                    stored.replaceAll(x -> same.test(x) ? Annotation.newBuilder().copy(x).type(a.getType()).data(a.getData())
                        .build() : x);
                } else {
                    stored.add(a);
                }
            }
            return List.of();
        }
    }

    @Test
    void savedNotesComeBackPerPenInTimeOrder() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        notes.add(at(FLOW), null, 2000, null, " Pump swapped ", SAME, ANY);
        notes.add(at(LEVEL), null, 1000, 1500L, "Cleaning", SAME, ANY);
        JsonObject r = notes.query(List.of(FLOW, LEVEL), 0, 10_000, 0, 10_000);
        assertEquals(2, r.getAsJsonArray("items").size());
        JsonObject first = r.getAsJsonArray("items").get(0).getAsJsonObject();
        assertEquals("[default]Line1/Level", first.get("path").getAsString());
        assertEquals(1500, first.get("endTime").getAsLong());
        assertEquals(AnnotationType.RANGE.getType(), first.get("type").getAsString());
        JsonObject second = r.getAsJsonArray("items").get(1).getAsJsonObject();
        assertEquals("Pump swapped", second.get("text").getAsString());
        assertFalse(second.has("endTime"));
    }

    @Test
    void notesOutsideTheRangeAreLeftOutButOverlappingRangesStay() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        notes.add(at(FLOW), null, 100, 5000L, "Long run", SAME, ANY);
        notes.add(at(FLOW), null, 9000, null, "Later", SAME, ANY);
        JsonObject r = notes.query(List.of(FLOW), 3000, 4000, 3000, 4000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals("Long run", r.getAsJsonArray("items").get(0).getAsJsonObject().get("text").getAsString());
    }

    @Test
    void aChangedNoteReplacesTheOneBeforeOnTheCoreAndTheTimescaleHistorianAlikeAndDeleteRemoves() throws Exception {
        for (boolean upsert : new boolean[] {false, true}) {
            FakeStore store = new FakeStore();
            store.upsert = upsert;
            HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
            String id = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
            // (Its text changed: the same note, its id kept.)
            assertEquals(id, notes.change(at(FLOW), id, 2000, 2000, null, "Second", SAME, ANY, NO_ONE).id());
            assertEquals(1, store.stored.size(), "upsert " + upsert);
            assertEquals("Second", store.stored.get(0).getData());
            assertEquals(1, notes.query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items").size());
            // (Moved, and made a range: one note, at its new time, under an id of its own.)
            String moved = notes.change(at(FLOW), id, 2000, 3000, 4000L, "Third", SAME, ANY, NO_ONE).id();
            assertFalse(moved.equals(id));
            assertEquals(1, store.stored.size(), "upsert " + upsert);
            assertEquals(3000, store.stored.get(0).getRangeStart().getTime());
            assertEquals(4000, store.stored.get(0).getRangeEnd().getTime());
            assertEquals("Third", store.stored.get(0).getData());
            assertNull(notes.found(FLOW, id, 2000));
            // (Its end changed only: moved too, as the Core historian's update would keep the old end.)
            String shorter = notes.change(at(FLOW), moved, 3000, 3000, 3500L, "Third", SAME, ANY, NO_ONE).id();
            assertEquals(1, store.stored.size());
            assertEquals(3500, store.stored.get(0).getRangeEnd().getTime());
            notes.delete(at(FLOW), shorter, 3000, SAME, ANY);
            assertTrue(store.stored.isEmpty());
        }
    }

    @Test
    void aMovedNoteWhoseOldOneCannotBeRemovedSaysSoAndIsNeverLost() throws Exception {
        FakeStore store = new FakeStore() {
            @Override
            public List<QualifiedValue> store(List<Annotation> annotations) {
                if (annotations.get(0).isDeleted()) {
                    return List.of(new com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue(null,
                        com.inductiveautomation.ignition.common.model.values.QualityCode.Bad_Failure));
                }
                return super.store(annotations);
            }
        };
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        HistorianNotes.Saved moved = notes.change(at(FLOW), id, 2000, 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertNotNull(moved.incomplete());
        assertTrue(moved.incomplete().contains("could not be removed"), moved.incomplete());
        assertTrue(moved.incomplete().contains("stored at its new time"), moved.incomplete());
        assertFalse(moved.id().equals(id));
        assertEquals(2, store.stored.size(), "both kept, none lost");
    }

    @Test
    void aMovedNoteWhoseRemovalThrowsKeepsItsNewIdAndSaysTheMoveIsNotComplete() throws Exception {
        FakeStore store = new FakeStore() {
            @Override
            public List<QualifiedValue> store(List<Annotation> annotations) {
                if (annotations.get(0).isDeleted()) {
                    throw new IllegalStateException("connection to historian db-7 lost");
                }
                return super.store(annotations);
            }
        };
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        HistorianNotes.Saved moved = notes.change(at(FLOW), id, 2000, 3000, null, "Moved", SAME,
            ANY, NO_ONE);
        // (A success that says the move is not complete, the new note's id kept: a retry moves that one.)
        assertFalse(moved.id().equals(id));
        assertNotNull(notes.found(FLOW, moved.id(), 3000));
        assertTrue(moved.incomplete().contains("could not be removed"), moved.incomplete());
        assertTrue(moved.incomplete().contains("reference"), moved.incomplete());
        assertFalse(moved.incomplete().contains("db-7"), "the historian's own text stays in the log");
        assertEquals(2, store.stored.size(), "both kept, none lost");
    }

    @Test
    void aMoveTellsItsNewIdOnceStoredAndAMoveAskedAgainReusesTheNoteStoredBefore() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        List<String> told = new ArrayList<>();
        // (Told before the removal is asked: the removal refused here.)
        HistorianNotes.Saved moved = notes.change(at(FLOW), id, 2000, 3000, 3500L, "Moved", SAME,
            removalRefused(() -> assertEquals(1, told.size())), saved -> told.add(saved.id()));
        assertEquals(List.of(moved.id()), told);
        assertNotNull(moved.incomplete());
        assertEquals(2, store.stored.size());
        // Another text, or other times, is another note: not the one stored before.
        HistorianNotes.Saved other = notes.change(at(FLOW), id, 2000, 3000, 3500L, "Moved!", SAME,
            removalRefused(() -> { }), NO_ONE);
        assertFalse(other.id().equals(moved.id()));
        assertEquals(3, store.stored.size());
        store.stored.removeIf(a -> a.getStorageId().toString().equals(other.id()));
        // The same move again: nothing stored, only the old note removed.
        told.clear();
        HistorianNotes.Saved again = notes.change(at(FLOW), id, 2000, 3000, 3500L, " Moved ", SAME,
            ANY, saved -> told.add(saved.id()));
        assertNull(again.incomplete());
        assertEquals(moved.id(), again.id());
        assertEquals(List.of(moved.id()), told);
        assertEquals(1, store.stored.size());
        assertEquals(moved.id(), store.stored.get(0).getStorageId().toString());
    }

    /**
     * As the Core historian with store and forward: a note it was handed is listed only once
     * {@link #flush} is called, its removal too.
     */
    static class Forwarding extends FakeStore {
        final List<Annotation> pending = new ArrayList<>();
        /** Stores (not removals) made, in order. */
        final List<String> stores = new ArrayList<>();
        /** Waits in a store until opened. */
        java.util.concurrent.CountDownLatch gate = new java.util.concurrent.CountDownLatch(0);
        java.util.concurrent.CountDownLatch inStore = new java.util.concurrent.CountDownLatch(1);
        boolean failRemoval;

        @Override
        public synchronized List<QualifiedValue> store(List<Annotation> annotations) {
            Annotation a = annotations.get(0);
            if (a.isDeleted() && failRemoval) {
                throw new IllegalStateException("historian down");
            }
            if (!a.isDeleted()) {
                stores.add(a.getStorageId().toString());
                inStore.countDown();
                try {
                    gate.await(10, java.util.concurrent.TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            pending.addAll(annotations);
            return List.of();
        }

        synchronized void flush() {
            super.store(List.copyOf(pending));
            pending.clear();
        }

        @Override
        public synchronized List<Annotation> query(QualifiedPath path, Date start, Date end) {
            return super.query(path, start, end);
        }
    }

    /** A note at 2000 on Flow, listed already: as it was found. */
    private static Annotation listed(Forwarding store) throws Exception {
        new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, new NoteMoves(() -> 0))
            .add(at(FLOW), null, 2000, null, "First", SAME, ANY);
        store.flush();
        store.stores.clear();
        // (That add went through the store too: a test waits for a store of its own.)
        store.inStore = new java.util.concurrent.CountDownLatch(1);
        return store.stored.get(0);
    }

    @Test
    void twoMovesOfOneNoteAtOnceStoreOneReplacement() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        store.gate = new java.util.concurrent.CountDownLatch(1);
        long deadline = System.currentTimeMillis() + 10_000;
        java.util.concurrent.ExecutorService two = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            // (Two sessions, each with its own notes: the first is storing its replacement when the second asks.)
            var first = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(at(FLOW), idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE));
            assertTrue(store.inStore.await(5, java.util.concurrent.TimeUnit.SECONDS));
            var second = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(at(FLOW), idOf(was), timeOf(was), 3000, null, " Moved ", SAME, ANY, NO_ONE));
            Thread.sleep(200);
            assertEquals(1, store.stores.size(), "the second waits for the first");
            store.gate.countDown();
            HistorianNotes.Saved a = first.get(5, java.util.concurrent.TimeUnit.SECONDS);
            HistorianNotes.Saved b = second.get(5, java.util.concurrent.TimeUnit.SECONDS);
            // One replacement, which both answers name; the historian has not listed it yet for the second.
            assertEquals(1, store.stores.size(), store.stores.toString());
            assertEquals(a.id(), b.id());
            assertNull(a.incomplete());
            assertNull(b.incomplete());
            store.flush();
            assertEquals(1, store.stored.size());
            assertEquals(a.id(), store.stored.get(0).getStorageId().toString());
            assertEquals(0, moves.underWay());
        } finally {
            two.shutdownNow();
        }
    }

    @Test
    void aMoveAskedAgainFromAnotherSessionReusesItsReplacementAndRemovesTheOldOneOnlyOnceItIsListed() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        long[] now = {1_000_000};
        NoteMoves moves = new NoteMoves(() -> now[0]);
        // (The removal fails the first time: the move is not complete.)
        store.failRemoval = true;
        HistorianNotes.Saved first = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .change(at(FLOW), idOf(was), timeOf(was), 3000, 3500L, "Moved", SAME, ANY, NO_ONE);
        assertNotNull(first.incomplete());
        // Asked again from another session while the historian still forwards the replacement: taken by
        // its id, not stored again, but the old note is kept while the replacement is not listed.
        store.failRemoval = false;
        now[0] += NoteMoves.RETRY_WINDOW_MS / 2;
        HistorianNotes.Saved early = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .change(at(FLOW), idOf(was), timeOf(was), 3000, 3500L, "Moved", SAME, ANY, NO_ONE);
        assertEquals(first.id(), early.id());
        assertEquals(HistorianNotes.KEPT, early.incomplete());
        assertEquals(List.of(first.id()), store.stores);
        assertTrue(store.pending.stream().noneMatch(Annotation::isDeleted), "nothing removed");
        // Once listed, the same again: only the removal is made.
        store.flush();
        now[0] += NoteMoves.RETRY_WINDOW_MS / 2 - 1;
        HistorianNotes.Saved again = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .change(at(FLOW), idOf(was), timeOf(was), 3000, 3500L, "Moved", SAME, ANY, NO_ONE);
        assertEquals(first.id(), again.id());
        assertNull(again.incomplete());
        assertEquals(List.of(first.id()), store.stores);
        store.flush();
        assertEquals(1, store.stored.size());
        assertEquals(first.id(), store.stored.get(0).getStorageId().toString());
        // (Another move of the note it took away is refused as gone, though the historian may list it
        // still: nothing stored.)
        Annotation still = was;
        ChartException gone = assertThrows(ChartException.class, () -> new HistorianNotes(store,
            HistoryService.Threads.NONE, Long.MAX_VALUE, moves).change(at(FLOW), idOf(still), timeOf(still), 3000, 3500L, "Moved twice",
            SAME, ANY, NO_ONE));
        assertEquals(ChartException.Code.NOT_FOUND, gone.code());
        assertEquals(1, store.stores.size());
    }

    /** Waits in the first read of the notes at {@code time} until opened. */
    static class GatedRead extends FakeStore {
        final java.util.concurrent.CountDownLatch inRead = new java.util.concurrent.CountDownLatch(1);
        final java.util.concurrent.CountDownLatch open = new java.util.concurrent.CountDownLatch(1);
        final long time;
        private boolean gated;

        GatedRead(long time) {
            this.time = time;
        }

        @Override
        public List<Annotation> query(QualifiedPath path, Date start, Date end) {
            boolean wait;
            synchronized (this) {
                wait = !gated && start.getTime() == time - 1;
                gated |= wait;
            }
            if (wait) {
                inRead.countDown();
                try {
                    open.await(10, java.util.concurrent.TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            synchronized (this) {
                return super.query(path, start, end);
            }
        }

        @Override
        public synchronized List<QualifiedValue> store(List<Annotation> annotations) {
            return super.store(annotations);
        }
    }

    /** A note at 2000 on Flow moved to 3000 with its removal refused: the move not complete. */
    private static HistorianNotes.Saved movedNotRemoved(FakeStore store, NoteMoves moves, String[] wasId)
            throws Exception {
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves);
        wasId[0] = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        HistorianNotes.Saved first = notes.change(at(FLOW), wasId[0], 2000, 3000, null, "Moved", SAME,
            removalRefused(() -> { }), NO_ONE);
        assertNotNull(first.incomplete());
        assertEquals(2, store.stored.size());
        return first;
    }

    @Test
    void aMoveAskedAgainWhileAnotherSessionRemovesItsReplacementNeverLosesTheNote() throws Exception {
        GatedRead store = new GatedRead(3000);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        String[] was = {null};
        HistorianNotes.Saved first = movedNotRemoved(store, moves, was);
        long deadline = System.currentTimeMillis() + 10_000;
        java.util.concurrent.ExecutorService two = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            // (Another session removes the replacement: it reads it again in its turn, held there.)
            var removal = two.submit(() -> {
                new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves).delete(at(FLOW), first.id(),
                    3000, SAME, ANY);
                return null;
            });
            assertTrue(store.inRead.await(5, java.util.concurrent.TimeUnit.SECONDS));
            // The move asked again meanwhile waits for it, then no longer takes the replacement removed
            // through the gateway: it moves the note anew.
            var retry = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(at(FLOW), was[0], 2000, 3000, null, "Moved", SAME, ANY, NO_ONE));
            Thread.sleep(200);
            assertFalse(retry.isDone(), "the retry waits for the removal of its replacement");
            store.open.countDown();
            removal.get(5, java.util.concurrent.TimeUnit.SECONDS);
            HistorianNotes.Saved again = retry.get(5, java.util.concurrent.TimeUnit.SECONDS);
            assertNull(again.incomplete());
            assertFalse(again.id().equals(first.id()));
            // One note, at its new time: never lost.
            assertEquals(List.of(again.id()), store.stored.stream().map(HistorianNotesTest::idOf).toList());
            assertEquals(3000, timeOf(store.stored.get(0)));
            assertEquals(0, moves.underWay());
        } finally {
            two.shutdownNow();
        }
    }

    /** A note's text replaced in the historian, as a script or another tool would (its id and times kept). */
    private static void writtenElsewhere(FakeStore store, String id, String text) {
        store.stored.replaceAll(x -> idOf(x).equals(id) ? Annotation.newBuilder().copy(x).data(text).build() : x);
    }

    @Test
    void aNoteLongerThanAChartEditsIsNeitherChangedNorRemoved() throws Exception {
        String longText = "x".repeat(HistorianNotes.MAX_TEXT + 1);
        for (boolean upsert : new boolean[] {false, true}) {
            FakeStore store = new FakeStore();
            store.upsert = upsert;
            HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
            String id = notes.add(at(FLOW), null, 2000, null, "Short", SAME, ANY).id();
            // (A script makes it longer after the chart read it, so the chart's editor shows the short text.)
            writtenElsewhere(store, id, longText);
            // A text edit, a move and a removal are refused, nothing written.
            for (long to : new long[] {2000, 3000}) {
                var e = assertThrows(Errors.Invalid.class,
                    () -> notes.change(at(FLOW), id, 2000, to, null, "Edited", SAME, ANY, NO_ONE));
                assertEquals(HistorianNotes.TOO_LONG, e.getMessage());
            }
            assertEquals(HistorianNotes.TOO_LONG, assertThrows(Errors.Invalid.class,
                () -> notes.delete(at(FLOW), id, 2000, SAME, ANY)).getMessage());
            assertEquals(1, store.stored.size(), "upsert " + upsert);
            assertEquals(longText, store.stored.get(0).getData());
            // (Exactly the most a chart edits: changed as before.)
            writtenElsewhere(store, id, "y".repeat(HistorianNotes.MAX_TEXT));
            notes.change(at(FLOW), id, 2000, 2000, null, "Edited", SAME, ANY, NO_ONE);
            assertEquals("Edited", store.stored.get(0).getData());
        }
    }

    @Test
    void aMoveAskedAgainKeepsTheOldNoteWhenItsTextGrewPastWhatAChartEdits() throws Exception {
        FakeStore store = new FakeStore();
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        String[] was = {null};
        HistorianNotes.Saved first = movedNotRemoved(store, moves, was);
        // (Made longer elsewhere between the move and its retry.)
        String longText = "z".repeat(HistorianNotes.MAX_TEXT + 1);
        writtenElsewhere(store, was[0], longText);
        HistorianNotes.Saved again = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .change(at(FLOW), was[0], 2000, 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertEquals(first.id(), again.id());
        assertEquals(HistorianNotes.LONG_KEPT, again.incomplete());
        // Both notes kept, the longer one as it was.
        assertEquals(2, store.stored.size());
        assertEquals(longText, store.stored.stream().filter(a -> idOf(a).equals(was[0])).findFirst().orElseThrow()
            .getData());
    }

    @Test
    void aMoveAskedAgainWhoseReplacementIsNoLongerListedKeepsTheOldNote() throws Exception {
        FakeStore store = new FakeStore();
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        String[] was = {null};
        HistorianNotes.Saved first = movedNotRemoved(store, moves, was);
        // (The replacement removed outside this gateway: by a script, or through another gateway.)
        store.stored.removeIf(a -> idOf(a).equals(first.id()));
        HistorianNotes.Saved again = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .change(at(FLOW), was[0], 2000, 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertEquals(first.id(), again.id());
        assertEquals(HistorianNotes.KEPT, again.incomplete());
        assertEquals(List.of(was[0]), store.stored.stream().map(HistorianNotesTest::idOf).toList());
    }

    @Test
    void aReplacementIsNotRemovedWhileAMoveAskedAgainRemovesItsOriginal() throws Exception {
        GatedRead store = new GatedRead(3000);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        String[] was = {null};
        HistorianNotes.Saved first = movedNotRemoved(store, moves, was);
        long deadline = System.currentTimeMillis() + 10_000;
        java.util.concurrent.ExecutorService two = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            // (The move asked again reads its replacement again in its turns, held there.)
            var retry = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(at(FLOW), was[0], 2000, 3000, null, "Moved", SAME, ANY, NO_ONE));
            assertTrue(store.inRead.await(5, java.util.concurrent.TimeUnit.SECONDS));
            var removal = two.submit(() -> {
                new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves).delete(at(FLOW), first.id(),
                    3000, SAME, ANY);
                return null;
            });
            Thread.sleep(200);
            assertFalse(removal.isDone(), "the removal of the replacement waits for the move");
            assertEquals(2, store.stored.size());
            store.open.countDown();
            assertNull(retry.get(5, java.util.concurrent.TimeUnit.SECONDS).incomplete());
            removal.get(5, java.util.concurrent.TimeUnit.SECONDS);
            assertTrue(store.stored.isEmpty());
            assertEquals(0, moves.underWay());
        } finally {
            two.shutdownNow();
        }
    }

    @Test
    void aChangeTakesItsTurnsInOneOrderSoTwoNeverWaitForOneAnother() throws Exception {
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        String tag = com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.key(FLOW);
        String a = NoteMoves.key(tag, new UUID(0, 1).toString());
        String b = NoteMoves.key(tag, new UUID(0, 2).toString());
        moves.accept(a, 2000, new UUID(0, 2).toString(), "note", 3000, null, "Moved");
        long deadline = System.currentTimeMillis() + 5_000;
        java.util.concurrent.ExecutorService two = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            // (A removal of the replacement takes b then its original a; a move asked again takes a and b:
            // both in one order.)
            for (int i = 0; i < 200; i++) {
                var x = two.submit(() -> {
                    moves.enter(b, deadline).close();
                    return null;
                });
                var y = two.submit(() -> {
                    moves.enter(a, () -> b, deadline).close();
                    return null;
                });
                x.get(5, java.util.concurrent.TimeUnit.SECONDS);
                y.get(5, java.util.concurrent.TimeUnit.SECONDS);
            }
            try (AutoCloseable held = moves.enter(a, deadline)) {
                // The replacement's removal waits for its original's turn.
                assertThrows(HistoryService.TimedOut.class, () -> moves.enter(b, System.currentTimeMillis() + 100));
            }
            assertEquals(0, moves.underWay());
        } finally {
            two.shutdownNow();
        }
    }

    @Test
    void aNoteAtTheNewPlaceWithTheSameTextIsANoteOfItsOwnAndStaysBesideTheMovedOne() throws Exception {
        for (boolean upsert : new boolean[] {false, true}) {
            FakeStore store = new FakeStore();
            store.upsert = upsert;
            HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE,
                new NoteMoves(() -> 0));
            String moving = notes.add(at(FLOW), null, 2000, 2500L, "Pump swap", SAME, ANY).id();
            // (Written there by someone else: a script, or another chart.)
            String there = notes.add(at(FLOW), null, 3000, 3500L, "Pump swap", SAME, ANY).id();
            HistorianNotes.Saved moved = notes.change(at(FLOW), moving, 2000, 3000, 3500L,
                "Pump swap", SAME, ANY, NO_ONE);
            assertNull(moved.incomplete());
            assertFalse(moved.id().equals(there), "stored as a note of its own");
            assertNull(notes.found(FLOW, moving, 2000));
            assertNotNull(notes.found(FLOW, there, 3000), "the note that was there stays");
            assertNotNull(notes.found(FLOW, moved.id(), 3000));
            assertEquals(2, store.stored.size());
        }
    }

    @Test
    void twoMovesOfOneNoteToOtherTimesThroughTwoConfigurationsStoreOneReplacement() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        store.gate = new java.util.concurrent.CountDownLatch(1);
        long deadline = System.currentTimeMillis() + 10_000;
        // (One configuration names no historians, the other names the tag's: one note, one lock.)
        Allowed plain = at(FLOW);
        Allowed named = new Allowed(FLOW, "Core", Clearance.NONE);
        java.util.concurrent.ExecutorService two = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var first = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(plain, idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE));
            assertTrue(store.inStore.await(5, java.util.concurrent.TimeUnit.SECONDS));
            var second = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(named, idOf(was), timeOf(was), 4000, null, "Moved", SAME, ANY, NO_ONE));
            Thread.sleep(200);
            assertEquals(1, store.stores.size(), "the second waits for the first");
            assertEquals(1, moves.underWay(), "both wait on the one note");
            store.gate.countDown();
            HistorianNotes.Saved a = first.get(5, java.util.concurrent.TimeUnit.SECONDS);
            assertNull(a.incomplete());
            // (The historian still lists the note at 2000: its removal is being forwarded. The second
            // move finds it taken away all the same.)
            var e = assertThrows(java.util.concurrent.ExecutionException.class,
                () -> second.get(5, java.util.concurrent.TimeUnit.SECONDS));
            assertEquals(ChartException.Code.NOT_FOUND, ((ChartException) e.getCause()).code());
            assertEquals(HistorianNotes.GONE, e.getCause().getMessage());
            assertEquals(List.of(a.id()), store.stores);
            store.flush();
            assertEquals(1, store.stored.size());
            assertEquals(a.id(), store.stored.get(0).getStorageId().toString());
            assertEquals(3000, store.stored.get(0).getRangeStart().getTime());
        } finally {
            two.shutdownNow();
        }
    }

    @Test
    void aTextEditRacingAMoveCannotBringTheOldNoteBackOnUpsertStorage() throws Exception {
        java.util.concurrent.CountDownLatch inMove = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch moveGate = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch removed = new java.util.concurrent.CountDownLatch(1);
        // (As the TimescaleDB historian: every annotation replaces the note of its id. The move's new
        // note waits at its store; an edit's write would wait until the move's removal is made, as a
        // write that raced it would land.)
        FakeStore store = new FakeStore() {
            @Override
            public List<QualifiedValue> store(List<Annotation> annotations) {
                Annotation a = annotations.get(0);
                try {
                    if (a.isUpdated()) {
                        removed.await(2, java.util.concurrent.TimeUnit.SECONDS);
                    } else if (!a.isDeleted() && a.getRangeStart().getTime() == 3000) {
                        inMove.countDown();
                        moveGate.await(10, java.util.concurrent.TimeUnit.SECONDS);
                    }
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                synchronized (this) {
                    List<QualifiedValue> out = super.store(annotations);
                    if (a.isDeleted()) {
                        removed.countDown();
                    }
                    return out;
                }
            }

            @Override
            public synchronized List<Annotation> query(QualifiedPath path, Date start, Date end) {
                return super.query(path, start, end);
            }
        };
        store.upsert = true;
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        long deadline = System.currentTimeMillis() + 10_000;
        String id = new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
            .add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        java.util.concurrent.ExecutorService two = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var move = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(at(FLOW), id, 2000, 3000, null, "Moved", SAME, ANY, NO_ONE));
            assertTrue(inMove.await(5, java.util.concurrent.TimeUnit.SECONDS));
            // (Another chart corrects the note's text while the move is storing its replacement.)
            var edit = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .change(at(FLOW), id, 2000, 2000, null, "Corrected", SAME, ANY, NO_ONE));
            Thread.sleep(200);
            assertFalse(edit.isDone(), "the edit waits for the move");
            moveGate.countDown();
            HistorianNotes.Saved moved = move.get(5, java.util.concurrent.TimeUnit.SECONDS);
            assertNull(moved.incomplete());
            var e = assertThrows(java.util.concurrent.ExecutionException.class,
                () -> edit.get(5, java.util.concurrent.TimeUnit.SECONDS));
            assertEquals(ChartException.Code.NOT_FOUND, ((ChartException) e.getCause()).code());
            // (One note, the moved one: the old id never written back.)
            assertEquals(1, store.stored.size(), store.stored.toString());
            assertEquals(moved.id(), store.stored.get(0).getStorageId().toString());
            assertTrue(store.stored.stream().noneMatch(a -> a.getStorageId().toString().equals(id)));
            assertEquals(0, moves.underWay());
        } finally {
            two.shutdownNow();
        }
    }

    @Test
    void aNoteRemovedOrGoneIsNotMovedAndNothingIsStored() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves);
        // Removed through the gateway, the historian still listing it (its removal forwarded later).
        notes.delete(at(FLOW), was.getStorageId().toString(), 2000, SAME, ANY);
        assertNotNull(notes.found(FLOW, was.getStorageId().toString(), 2000));
        assertEquals(ChartException.Code.NOT_FOUND, assertThrows(ChartException.class,
            () -> notes.change(at(FLOW), idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE)).code());
        // (Nor is its text changed, nor is it removed again.)
        assertEquals(HistorianNotes.GONE, assertThrows(ChartException.class,
            () -> notes.change(at(FLOW), idOf(was), timeOf(was), 2000, null, "Changed", SAME, ANY, NO_ONE)).getMessage());
        assertEquals(HistorianNotes.GONE, assertThrows(ChartException.class,
            () -> notes.delete(at(FLOW), idOf(was), 2000, SAME, ANY)).getMessage());
        assertEquals(List.of(), store.stores);
        // Gone from its historian by another way (a script): read again in its turn, refused.
        FakeStore other = new FakeStore();
        HistorianNotes elsewhere = new HistorianNotes(other, HistoryService.Threads.NONE, Long.MAX_VALUE,
            new NoteMoves(() -> 0));
        String id = elsewhere.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        Annotation found = elsewhere.found(FLOW, id, 2000);
        other.stored.clear();
        assertEquals(ChartException.Code.NOT_FOUND, assertThrows(ChartException.class,
            () -> elsewhere.change(at(FLOW), idOf(found), timeOf(found), 3000, null, "Moved", SAME, ANY, NO_ONE)).code());
        assertTrue(other.stored.isEmpty());
    }

    @Test
    void aReplacementIsKeptForTheRetryWindowOnlyAndNotOnceItIsRemoved() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        long[] now = {1_000_000};
        NoteMoves moves = new NoteMoves(() -> now[0]);
        store.failRemoval = true;
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves);
        HistorianNotes.Saved first = notes.change(at(FLOW), idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE);
        // Past the window, the replacement is looked up again: not listed yet, so another is stored.
        store.failRemoval = false;
        now[0] += NoteMoves.RETRY_WINDOW_MS + 1;
        HistorianNotes.Saved late = notes.change(at(FLOW), idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertFalse(late.id().equals(first.id()));
        // A replacement removed through the gateway is never taken again.
        String key = NoteMoves.key(com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.key(FLOW),
            was.getStorageId().toString());
        assertEquals(late.id(), moves.accepted(key, 2000, 3000, null, "Moved").id());
        assertEquals(HistorianNotes.typeKept(null, false), moves.accepted(key, 2000, 3000, null, "Moved").type());
        store.flush();
        notes.delete(at(FLOW), late.id(), 3000, SAME, ANY);
        assertNull(moves.accepted(key, 2000, 3000, null, "Moved"));
    }

    @Test
    void aMoveThatCannotGoBeforeItsDeadlineWritesNothing() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        String key = NoteMoves.key(com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.key(FLOW),
            was.getStorageId().toString());
        try (AutoCloseable other = moves.enter(key, Long.MAX_VALUE)) {
            HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE,
                System.currentTimeMillis() + 300, moves);
            assertThrows(HistoryService.TimedOut.class,
                () -> notes.change(at(FLOW), idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE));
        }
        assertEquals(List.of(), store.stores);
        assertEquals(0, moves.underWay());
    }

    @Test
    void aMoveIsTwoWritesInOnePlaceAfterOneCheck() throws Exception {
        FakeStore store = new FakeStore();
        List<String> steps = new ArrayList<>();
        HistoryService.Threads threads = new HistoryService.Threads() {
            @Override
            public AutoCloseable enter(TagRef tag, long deadline) {
                return () -> { };
            }

            @Override
            public AutoCloseable enter(TagRef tag, String historian, long deadline) {
                steps.add("place");
                return () -> steps.add("left");
            }
        };
        HistorianNotes notes = new HistorianNotes(store, threads, System.currentTimeMillis() + 60_000);
        String id = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        steps.clear();
        assertNull(notes.change(at(FLOW), id, 2000, 3000, null, "Moved",
            t -> {
                steps.add("allowed again");
                return t;
            }, t -> steps.add("allowed"), NO_ONE).incomplete());
        // (Asked before each of the two writes, in their one place: the tag read again, then the grant,
        // nothing read between it and the write.)
        assertEquals(List.of("place", "allowed again", "allowed", "allowed again", "allowed", "left"), steps);
        assertEquals(1, store.stored.size());
        // (Refused at the check: nothing written, neither the new note nor the removal.)
        Annotation was = store.stored.get(0);
        assertThrows(SecurityException.class, () -> notes.change(at(FLOW), idOf(was), timeOf(was), 4000, null, "Again", SAME, t -> {
            throw new Errors.Refused("not any more");
        }, NO_ONE));
        assertEquals(1, store.stored.size());
        assertEquals("Moved", store.stored.get(0).getData());
    }

    @Test
    void aMoveRefusedAfterItsNewNoteIsStoredKeepsTheOldOneAndSaysTheMoveIsNotComplete() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        // (Allowed for the store, the role gone before the removal.)
        int[] asked = {0};
        HistorianNotes.Saved moved = notes.change(at(FLOW), id, 2000, 3000, null, "Moved",
            SAME, t -> {
                if (asked[0]++ > 0) {
                    throw new Errors.Refused("You may not add or change notes here.");
                }
            }, NO_ONE);
        assertEquals(2, asked[0]);
        assertTrue(moved.incomplete().contains("not complete"), moved.incomplete());
        assertTrue(moved.incomplete().contains("You may not add or change notes here."), moved.incomplete());
        assertTrue(moved.incomplete().matches(".*\\(Reference [a-z0-9]{8}\\.\\)$"), "logged: " + moved.incomplete());
        assertEquals(2, store.stored.size(), "the new note stored, the old one kept");
        assertNotNull(notes.found(FLOW, id, 2000), "the original stays");
        assertNotNull(notes.found(FLOW, moved.id(), 3000));
    }

    @Test
    void aMoveWhoseDeadlinePassesAfterItsNewNoteIsStoredKeepsTheOldOne() throws Exception {
        FakeStore setup = new FakeStore();
        String id = new HistorianNotes(setup, HistoryService.Threads.NONE, Long.MAX_VALUE)
            .add(at(FLOW), null, 2000, null, "First", SAME, ANY).id();
        Annotation was = setup.stored.get(0);
        long deadline = System.currentTimeMillis() + 200;
        FakeStore store = new FakeStore() {
            @Override
            public List<QualifiedValue> store(List<Annotation> annotations) {
                List<QualifiedValue> out = super.store(annotations);
                // (A slow store: the request has answered by the time it returns.)
                while (System.currentTimeMillis() <= deadline) {
                    Thread.onSpinWait();
                }
                return out;
            }
        };
        store.stored.add(was);
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, deadline);
        HistorianNotes.Saved moved = notes.change(at(FLOW), idOf(was), timeOf(was), 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertTrue(moved.incomplete().contains("not complete"), moved.incomplete());
        assertEquals(2, store.stored.size(), "the old note kept");
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(id)));
    }

    @Test
    void aHistorianWithoutNotesIsReportedAndTheOthersStillShow() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        notes.add(at(FLOW), null, 2000, null, "Kept", SAME, ANY);
        store.failOn = new UnsupportedOperationException("no annotations here");
        JsonObject r = notes.query(List.of(FLOW, LEVEL), 0, 10_000, 0, 10_000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals(1, r.getAsJsonArray("failed").size());
    }

    @Test
    void badNotesAreRefused() throws Exception {
        HistorianNotes notes = new HistorianNotes(new FakeStore(), HistoryService.Threads.NONE, Long.MAX_VALUE);
        assertThrows(Errors.Invalid.class, () -> notes.add(at(FLOW), null, 1000, null, "  ", SAME, ANY));
        assertThrows(Errors.Invalid.class, () -> notes.add(at(FLOW), null, 1000, 900L, "x", SAME, ANY));
        assertThrows(Errors.Invalid.class, () -> notes.change(at(FLOW), "not a note id", 1000, 1000, null, "x", SAME, ANY,
            NO_ONE));
        assertThrows(Errors.Invalid.class, () -> notes.delete(at(FLOW), "not a note id", 1000, SAME, ANY));
        assertThrows(Errors.Invalid.class, () -> notes.add(at(FLOW), null, 1000, null, "x".repeat(1001), SAME, ANY));
        assertEquals(36, notes.add(at(FLOW), null, 1000, null, "ok", SAME, ANY).id().length());
    }

    @Test
    void notesTakeTheirPlaceOnTheQueryThreadsAndAHistorianHoldingTooManyIsRefusedWithWhy() throws Exception {
        FakeStore store = new FakeStore();
        com.mustrysolutions.powerchartultra.gateway.history.QueryThreads threads =
            new com.mustrysolutions.powerchartultra.gateway.history.QueryThreads(spare -> { });
        List<String> entered = new ArrayList<>();
        HistorianNotes notes = new HistorianNotes(store, (tag, deadline) -> {
            entered.add(tag.full());
            return threads.enter("Core", deadline);
        }, System.currentTimeMillis() + 60_000);
        notes.add(at(FLOW), null, 1_000, null, "Filter changed", SAME, ANY);
        assertEquals(1, notes.query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items").size());
        assertEquals(List.of(FLOW.full(), FLOW.full()), entered);
        // (Two reads of Core hang past their deadline: its notes are refused at once, and say why.)
        threads.enter("Core", System.currentTimeMillis() - 1);
        threads.enter("Core", System.currentTimeMillis() - 1);
        JsonObject out = notes.query(List.of(FLOW), 0, 10_000, 0, 10_000);
        assertEquals(0, out.getAsJsonArray("items").size());
        assertTrue(out.getAsJsonArray("failed").get(0).getAsJsonObject().get("message").getAsString()
            .contains("not answering"), out.toString());
        assertThrows(com.mustrysolutions.powerchartultra.gateway.history.HistoryService.Busy.class,
            () -> notes.add(at(FLOW), null, 2_000, null, "Another", SAME, ANY));
    }

    @Test
    void aNoteIsHeldOnlyByItsOwnTagAtItsOwnTime() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.add(at(FLOW), null, 5_000, null, "Filter changed", SAME, ANY).id();
        assertNotNull(notes.found(FLOW, id, 5_000));
        assertNull(notes.found(LEVEL, id, 5_000), "another tag");
        assertNull(notes.found(FLOW, id, 6_000), "another time");
        assertNull(notes.found(FLOW, java.util.UUID.randomUUID().toString(), 5_000), "another note");
    }

    @Test
    void aNoteKeepsATypeOfItsOwnAndIsOtherwiseANoteOrARangeAsItIsNow() throws Exception {
        assertEquals("batch", HistorianNotes.typeKept(" batch ", false));
        assertEquals("batch", HistorianNotes.typeKept("batch", true));
        assertEquals(AnnotationType.RANGE.getType(), HistorianNotes.typeKept(AnnotationType.NOTE.getType(), true));
        assertEquals(AnnotationType.NOTE.getType(), HistorianNotes.typeKept("RANGE", false));
        assertEquals(AnnotationType.NOTE.getType(), HistorianNotes.typeKept(null, false));
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.add(at(FLOW), "batch", 5_000, null, "Batch 41", SAME, ANY).id();
        assertEquals("batch", notes.found(FLOW, id, 5_000).getType());
        assertEquals("batch", notes.query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items").get(0).getAsJsonObject()
            .get("type").getAsString());
    }

    @Test
    void aNoteIsWrittenInItsHistoriansPlaceAndOnlyOnceTheGuardAllowsIt() throws Exception {
        FakeStore store = new FakeStore();
        List<String> steps = new ArrayList<>();
        HistoryService.Threads threads = new HistoryService.Threads() {
            @Override
            public AutoCloseable enter(TagRef tag, long deadline) {
                steps.add("place by tag");
                return () -> steps.add("left");
            }

            @Override
            public AutoCloseable enter(TagRef tag, String historian, long deadline) {
                steps.add("place " + historian);
                return () -> steps.add("left");
            }
        };
        HistorianNotes notes = new HistorianNotes(store, threads, System.currentTimeMillis() + 60_000);
        Allowed onCore = new Allowed(FLOW, "Core", Clearance.NONE);
        notes.add(onCore, null, 1_000, null, "Filter changed", t -> {
            steps.add("allowed again");
            return t;
        }, t -> steps.add("allowed"));
        // (Its place first, then the tag read again, then the grant: nothing read between it and the write.)
        assertEquals(List.of("place Core", "allowed again", "allowed", "left"), steps);
        assertEquals(1, store.stored.size());
        steps.clear();
        String id = store.stored.get(0).getStorageId().toString();
        assertThrows(SecurityException.class, () -> notes.delete(onCore, id, 1_000, SAME, t -> {
            throw new Errors.Refused("not any more");
        }));
        // (The note read again in its turn, by its tag; then the write's place, refused there.)
        assertEquals(List.of("place by tag", "left", "place Core", "left"), steps);
        assertEquals(1, store.stored.size(), "nothing removed");
    }
}
