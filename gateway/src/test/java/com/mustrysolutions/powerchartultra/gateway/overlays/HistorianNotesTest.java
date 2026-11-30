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
                throw new SecurityException("not now");
            }
        };
    }

    /** Told nothing of a moved note's new id. */
    static final java.util.function.Consumer<String> NO_ONE = id -> { };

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
        notes.save(at(FLOW), null, null, 2000, null, " Pump swapped ", SAME, ANY, NO_ONE);
        notes.save(at(LEVEL), null, null, 1000, 1500L, "Cleaning", SAME, ANY, NO_ONE);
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
        notes.save(at(FLOW), null, null, 100, 5000L, "Long run", SAME, ANY, NO_ONE);
        notes.save(at(FLOW), null, null, 9000, null, "Later", SAME, ANY, NO_ONE);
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
            String id = notes.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
            // (Its text changed: the same note, its id kept.)
            assertEquals(id, notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 2000, null, "Second", SAME, ANY, NO_ONE).id());
            assertEquals(1, store.stored.size(), "upsert " + upsert);
            assertEquals("Second", store.stored.get(0).getData());
            assertEquals(1, notes.query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items").size());
            // (Moved, and made a range: one note, at its new time, under an id of its own.)
            String moved = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, 4000L, "Third", SAME, ANY, NO_ONE).id();
            assertFalse(moved.equals(id));
            assertEquals(1, store.stored.size(), "upsert " + upsert);
            assertEquals(3000, store.stored.get(0).getRangeStart().getTime());
            assertEquals(4000, store.stored.get(0).getRangeEnd().getTime());
            assertEquals("Third", store.stored.get(0).getData());
            assertNull(notes.found(FLOW, id, 2000));
            // (Its end changed only: moved too, as the Core historian's update would keep the old end.)
            String shorter = notes.save(at(FLOW), notes.found(FLOW, moved, 3000), null, 3000, 3500L, "Third", SAME, ANY, NO_ONE).id();
            assertEquals(1, store.stored.size());
            assertEquals(3500, store.stored.get(0).getRangeEnd().getTime());
            notes.delete(at(FLOW), shorter, 3000, ANY);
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
        String id = notes.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
        HistorianNotes.Saved moved = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, null, "Moved", SAME, ANY, NO_ONE);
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
        String id = notes.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
        HistorianNotes.Saved moved = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, null, "Moved", SAME,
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
        String id = notes.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
        List<String> told = new ArrayList<>();
        // (Told before the removal is asked: the removal refused here.)
        HistorianNotes.Saved moved = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, 3500L, "Moved", SAME,
            removalRefused(() -> assertEquals(1, told.size())), told::add);
        assertEquals(List.of(moved.id()), told);
        assertNotNull(moved.incomplete());
        assertEquals(2, store.stored.size());
        // Another text, or other times, is another note: not the one stored before.
        HistorianNotes.Saved other = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, 3500L, "Moved!", SAME,
            removalRefused(() -> { }), NO_ONE);
        assertFalse(other.id().equals(moved.id()));
        assertEquals(3, store.stored.size());
        store.stored.removeIf(a -> a.getStorageId().toString().equals(other.id()));
        // The same move again: nothing stored, only the old note removed.
        told.clear();
        HistorianNotes.Saved again = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, 3500L, " Moved ", SAME,
            ANY, told::add);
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
            .save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE);
        store.flush();
        store.stores.clear();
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
                .save(at(FLOW), was, null, 3000, null, "Moved", SAME, ANY, NO_ONE));
            assertTrue(store.inStore.await(5, java.util.concurrent.TimeUnit.SECONDS));
            var second = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .save(at(FLOW), was, null, 3000, null, " Moved ", SAME, ANY, NO_ONE));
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
    void aMoveAskedAgainFromAnotherSessionBeforeTheHistorianListsItsReplacementReusesIt() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        long[] now = {1_000_000};
        NoteMoves moves = new NoteMoves(() -> now[0]);
        // (The removal fails the first time: the move is not complete.)
        store.failRemoval = true;
        HistorianNotes.Saved first = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .save(at(FLOW), was, null, 3000, 3500L, "Moved", SAME, ANY, NO_ONE);
        assertNotNull(first.incomplete());
        // Asked again from another session while the historian still forwards the replacement: taken by
        // its id, not stored again; only the removal is made.
        store.failRemoval = false;
        now[0] += NoteMoves.RETRY_WINDOW_MS - 1;
        HistorianNotes.Saved again = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves)
            .save(at(FLOW), was, null, 3000, 3500L, "Moved", SAME, ANY, NO_ONE);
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
            HistoryService.Threads.NONE, Long.MAX_VALUE, moves).save(at(FLOW), still, null, 3000, 3500L, "Moved twice",
            SAME, ANY, NO_ONE));
        assertEquals(ChartException.Code.NOT_FOUND, gone.code());
        assertEquals(1, store.stores.size());
    }

    @Test
    void aNoteAtTheNewPlaceWithTheSameTextIsANoteOfItsOwnAndStaysBesideTheMovedOne() throws Exception {
        for (boolean upsert : new boolean[] {false, true}) {
            FakeStore store = new FakeStore();
            store.upsert = upsert;
            HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE,
                new NoteMoves(() -> 0));
            String moving = notes.save(at(FLOW), null, null, 2000, 2500L, "Pump swap", SAME, ANY, NO_ONE).id();
            // (Written there by someone else: a script, or another chart.)
            String there = notes.save(at(FLOW), null, null, 3000, 3500L, "Pump swap", SAME, ANY, NO_ONE).id();
            HistorianNotes.Saved moved = notes.save(at(FLOW), notes.found(FLOW, moving, 2000), null, 3000, 3500L,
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
                .save(plain, was, null, 3000, null, "Moved", SAME, ANY, NO_ONE));
            assertTrue(store.inStore.await(5, java.util.concurrent.TimeUnit.SECONDS));
            var second = two.submit(() -> new HistorianNotes(store, HistoryService.Threads.NONE, deadline, moves)
                .save(named, was, null, 4000, null, "Moved", SAME, ANY, NO_ONE));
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
    void aNoteRemovedOrGoneIsNotMovedAndNothingIsStored() throws Exception {
        Forwarding store = new Forwarding();
        Annotation was = listed(store);
        NoteMoves moves = new NoteMoves(System::currentTimeMillis);
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE, moves);
        // Removed through the gateway, the historian still listing it (its removal forwarded later).
        notes.delete(at(FLOW), was.getStorageId().toString(), 2000, ANY);
        assertNotNull(notes.found(FLOW, was.getStorageId().toString(), 2000));
        assertEquals(ChartException.Code.NOT_FOUND, assertThrows(ChartException.class,
            () -> notes.save(at(FLOW), was, null, 3000, null, "Moved", SAME, ANY, NO_ONE)).code());
        assertEquals(List.of(), store.stores);
        // Gone from its historian by another way (a script): read again in its turn, refused.
        FakeStore other = new FakeStore();
        HistorianNotes elsewhere = new HistorianNotes(other, HistoryService.Threads.NONE, Long.MAX_VALUE,
            new NoteMoves(() -> 0));
        String id = elsewhere.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
        Annotation found = elsewhere.found(FLOW, id, 2000);
        other.stored.clear();
        assertEquals(ChartException.Code.NOT_FOUND, assertThrows(ChartException.class,
            () -> elsewhere.save(at(FLOW), found, null, 3000, null, "Moved", SAME, ANY, NO_ONE)).code());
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
        HistorianNotes.Saved first = notes.save(at(FLOW), was, null, 3000, null, "Moved", SAME, ANY, NO_ONE);
        // Past the window, the replacement is looked up again: not listed yet, so another is stored.
        store.failRemoval = false;
        now[0] += NoteMoves.RETRY_WINDOW_MS + 1;
        HistorianNotes.Saved late = notes.save(at(FLOW), was, null, 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertFalse(late.id().equals(first.id()));
        // A replacement removed through the gateway is never taken again.
        String key = NoteMoves.key(com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.key(FLOW),
            was.getStorageId().toString());
        String type = HistorianNotes.typeKept(null, false);
        assertEquals(late.id(), moves.accepted(key, 3000, null, type, "Moved").id());
        store.flush();
        notes.delete(at(FLOW), late.id(), 3000, ANY);
        assertNull(moves.accepted(key, 3000, null, type, "Moved"));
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
                () -> notes.save(at(FLOW), was, null, 3000, null, "Moved", SAME, ANY, NO_ONE));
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
        String id = notes.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
        steps.clear();
        assertNull(notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, null, "Moved",
            t -> {
                steps.add("allowed again");
                return t;
            }, t -> steps.add("allowed"), NO_ONE).incomplete());
        // (Asked before each of the two writes: the tag read again, then the grant, nothing read between it
        // and the write.)
        assertEquals(List.of("allowed again", "place", "allowed", "allowed again", "allowed", "left"), steps);
        assertEquals(1, store.stored.size());
        // (Refused at the check: nothing written, neither the new note nor the removal.)
        Annotation was = store.stored.get(0);
        assertThrows(SecurityException.class, () -> notes.save(at(FLOW), was, null, 4000, null, "Again", SAME, t -> {
            throw new SecurityException("not any more");
        }, NO_ONE));
        assertEquals(1, store.stored.size());
        assertEquals("Moved", store.stored.get(0).getData());
    }

    @Test
    void aMoveRefusedAfterItsNewNoteIsStoredKeepsTheOldOneAndSaysTheMoveIsNotComplete() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
        // (Allowed for the store, the role gone before the removal.)
        int[] asked = {0};
        HistorianNotes.Saved moved = notes.save(at(FLOW), notes.found(FLOW, id, 2000), null, 3000, null, "Moved",
            SAME, t -> {
                if (asked[0]++ > 0) {
                    throw new SecurityException("You may not add or change notes here.");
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
            .save(at(FLOW), null, null, 2000, null, "First", SAME, ANY, NO_ONE).id();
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
        HistorianNotes.Saved moved = notes.save(at(FLOW), was, null, 3000, null, "Moved", SAME, ANY, NO_ONE);
        assertTrue(moved.incomplete().contains("not complete"), moved.incomplete());
        assertEquals(2, store.stored.size(), "the old note kept");
        assertTrue(store.stored.stream().anyMatch(a -> a.getStorageId().toString().equals(id)));
    }

    @Test
    void aHistorianWithoutNotesIsReportedAndTheOthersStillShow() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        notes.save(at(FLOW), null, null, 2000, null, "Kept", SAME, ANY, NO_ONE);
        store.failOn = new UnsupportedOperationException("no annotations here");
        JsonObject r = notes.query(List.of(FLOW, LEVEL), 0, 10_000, 0, 10_000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals(1, r.getAsJsonArray("failed").size());
    }

    @Test
    void badNotesAreRefused() throws Exception {
        HistorianNotes notes = new HistorianNotes(new FakeStore(), HistoryService.Threads.NONE, Long.MAX_VALUE);
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), null, null, 1000, null, "  ", SAME, ANY, NO_ONE));
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), null, null, 1000, 900L, "x", SAME, ANY, NO_ONE));
        Annotation noId = Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.NOTE)
            .start(new Date(1000)).data("x").build();
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), noId, null, 1000, null, "x", SAME, ANY, NO_ONE));
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), null, null, 1000, null, "x".repeat(1001), SAME, ANY, NO_ONE));
        assertEquals(36, notes.save(at(FLOW), null, null, 1000, null, "ok", SAME, ANY, NO_ONE).id().length());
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
        notes.save(at(FLOW), null, null, 1_000, null, "Filter changed", SAME, ANY, NO_ONE);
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
            () -> notes.save(at(FLOW), null, null, 2_000, null, "Another", SAME, ANY, NO_ONE));
    }

    @Test
    void aNoteIsHeldOnlyByItsOwnTagAtItsOwnTime() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.save(at(FLOW), null, null, 5_000, null, "Filter changed", SAME, ANY, NO_ONE).id();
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
        String id = notes.save(at(FLOW), null, "batch", 5_000, null, "Batch 41", SAME, ANY, NO_ONE).id();
        assertEquals("batch", notes.found(FLOW, id, 5_000).getType());
        assertEquals("batch", notes.query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items").get(0).getAsJsonObject()
            .get("type").getAsString());
    }

    // ----- at most the newest notes, kept as they are read -----

    /** {@code n} point notes on a tag, one every {@code step} ms from {@code from}. */
    private static void notesOn(FakeStore store, TagRef tag, int n, long from, long step) {
        for (int i = 0; i < n; i++) {
            store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(tag)).type(AnnotationType.NOTE)
                .start(new Date(from + i * step)).data(tag.name() + " " + i).storageId(UUID.randomUUID()).build());
        }
    }

    @Test
    void theNewestNotesOverEveryTagAreKeptAndTheCutIsSaid() throws Exception {
        FakeStore store = new FakeStore();
        // (Flow's notes are the older ones, Level's the newer: 1,200 over both.)
        notesOn(store, FLOW, 700, 0, 10);
        notesOn(store, LEVEL, 500, 5_000, 10);
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW, LEVEL), 0, 1_000_000, 0, 1_000_000);
        var items = r.getAsJsonArray("items");
        assertEquals(HistorianNotes.MAX_NOTES, items.size());
        assertTrue(r.get("truncated").getAsBoolean());
        // (The 200 oldest went: Flow's first 200, at 0 to 1,990 ms.)
        assertEquals(2_000, items.get(0).getAsJsonObject().get("time").getAsLong());
        assertEquals(5_000 + 499 * 10, items.get(items.size() - 1).getAsJsonObject().get("time").getAsLong());
        long last = -1;
        for (var e : items) {
            long t = e.getAsJsonObject().get("time").getAsLong();
            assertTrue(t >= last, "in time order");
            last = t;
        }
        // (Exactly as many as are kept: nothing cut.)
        FakeStore exact = new FakeStore();
        notesOn(exact, FLOW, HistorianNotes.MAX_NOTES, 0, 10);
        JsonObject all = new HistorianNotes(exact, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, 1_000_000, 0, 1_000_000);
        assertEquals(HistorianNotes.MAX_NOTES, all.getAsJsonArray("items").size());
        assertFalse(all.get("truncated").getAsBoolean());
    }

    @Test
    void noTagIsReadOnceTheDeadlineHasPassed() throws Exception {
        List<String> asked = new ArrayList<>();
        FakeStore store = new FakeStore() {
            @Override
            public List<Annotation> query(QualifiedPath path, Date start, Date end) {
                asked.add(path.toString());
                try {
                    Thread.sleep(150);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return super.query(path, start, end);
            }
        };
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, System.currentTimeMillis() + 100);
        assertThrows(HistoryService.TimedOut.class, () -> notes.query(List.of(FLOW, LEVEL), 0, 10_000, 0, 10_000));
        assertEquals(1, asked.size(), "the second tag was never read");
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
        notes.save(onCore, null, null, 1_000, null, "Filter changed", SAME, t -> steps.add("allowed"), NO_ONE);
        assertEquals(List.of("place Core", "allowed", "left"), steps);
        assertEquals(1, store.stored.size());
        steps.clear();
        String id = store.stored.get(0).getStorageId().toString();
        assertThrows(SecurityException.class, () -> notes.delete(onCore, id, 1_000, t -> {
            throw new SecurityException("not any more");
        }));
        assertEquals(List.of("place Core", "left"), steps);
        assertEquals(1, store.stored.size(), "nothing removed");
    }

    // ----- read in windows newest first: the platform hands over a whole list per read -----

    private static final long MIN = 60_000L;
    private static final long YEAR = 365L * 24 * 60 * MIN;

    /**
     * A historian with a note every {@code step} ms on {@code tag} from 0 to {@code until}, made as
     * they are asked for (a year of minute notes is 525,600), counting how many it hands over.
     */
    private static class Dense implements HistorianNotes.Store {
        final TagRef tag;
        final long step;
        final long until;
        final List<long[]> windows = new ArrayList<>();
        long handed;

        Dense(TagRef tag, long step, long until) {
            this.tag = tag;
            this.step = step;
            this.until = until;
        }

        @Override
        public List<Annotation> query(QualifiedPath path, Date start, Date end) {
            windows.add(new long[] {start.getTime(), end.getTime()});
            List<Annotation> out = new ArrayList<>();
            if (!path.equals(HistoryService.qualified(tag))) {
                return out;
            }
            long first = Math.max(0, (start.getTime() + step - 1) / step * step);
            for (long t = first; t <= Math.min(end.getTime(), until); t += step) {
                out.add(Annotation.newBuilder().path(path).type(AnnotationType.NOTE).start(new Date(t))
                    .data("n" + t).storageId(new UUID(0, t)).build());
            }
            handed += out.size();
            return out;
        }

        @Override
        public List<QualifiedValue> store(List<Annotation> annotations) {
            return List.of();
        }
    }

    @Test
    void aYearOfMinuteNotesIsReadNewestFirstInWindowsNotAsOneList() throws Exception {
        Dense store = new Dense(FLOW, MIN, YEAR);
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, YEAR, 0, YEAR);
        var items = r.getAsJsonArray("items");
        assertEquals(HistorianNotes.MAX_NOTES, items.size());
        assertTrue(r.get("truncated").getAsBoolean());
        // (The newest thousand: to the range's end, in time order.)
        assertEquals(YEAR, items.get(items.size() - 1).getAsJsonObject().get("time").getAsLong());
        assertEquals(YEAR - 999 * MIN, items.get(0).getAsJsonObject().get("time").getAsLong());
        // (A few thousand handed over, never the 525,600 of the year.)
        assertTrue(store.handed < 5 * HistorianNotes.MAX_NOTES, "handed " + store.handed);
        assertEquals(YEAR, store.windows.get(0)[1], "the newest window first");
        for (int i = 1; i < store.windows.size(); i++) {
            assertEquals(store.windows.get(i - 1)[0], store.windows.get(i)[1], "each window ends where the newer one starts");
        }
    }

    private static List<Long> times(JsonObject r) {
        List<Long> out = new ArrayList<>();
        r.getAsJsonArray("items").forEach(e -> out.add(e.getAsJsonObject().get("time").getAsLong()));
        return out;
    }

    @Test
    void theNotesOfTheFocusHaveTheAllowanceFirstAndTheMarginOnlyFillsWhatTheyLeave() throws Exception {
        // (A note a minute over a day: the focus is its third hour, 61 notes; the margin after it
        // holds 1,260.)
        long day = 24 * 60 * MIN;
        long fs = 2 * 60 * MIN;
        long fe = 3 * 60 * MIN;
        JsonObject r = new HistorianNotes(new Dense(FLOW, MIN, day), HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW), 0, day, fs, fe);
        List<Long> t = times(r);
        assertEquals(HistorianNotes.MAX_NOTES, t.size());
        assertTrue(r.get("truncated").getAsBoolean());
        for (long m = fs; m <= fe; m += MIN) {
            assertTrue(t.contains(m), "the focus's note at " + m);
        }
        // (The rest the newest of the margin, from the range's end back.)
        assertEquals(day, (long) t.get(t.size() - 1));
        assertEquals(HistorianNotes.MAX_NOTES - 61, t.stream().filter(x -> x > fe).count());
        assertEquals(0, t.stream().filter(x -> x < fs).count());
        // Without a focus (the whole range), the newest as before: none of that hour.
        JsonObject whole = new HistorianNotes(new Dense(FLOW, MIN, day), HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW), 0, day, 0, day);
        assertEquals(day - 999 * MIN, (long) times(whole).get(0));
        // A focus outside the range, or empty, is the whole range.
        assertEquals(times(whole), times(new HistorianNotes(new Dense(FLOW, MIN, day), HistoryService.Threads.NONE,
            Long.MAX_VALUE).query(List.of(FLOW), 0, day, day + MIN, day + 2 * MIN)));
        assertEquals(times(whole), times(new HistorianNotes(new Dense(FLOW, MIN, day), HistoryService.Threads.NONE,
            Long.MAX_VALUE).query(List.of(FLOW), 0, day, fe, fs)));
    }

    @Test
    void theMarginBeforeTheFocusFillsWhatTheMarginAfterItLeaves() throws Exception {
        // (The focus is the 23rd hour, 61 notes; after it 60, before it 1,320.)
        long day = 24 * 60 * MIN;
        long fs = 22 * 60 * MIN;
        long fe = 23 * 60 * MIN;
        JsonObject r = new HistorianNotes(new Dense(FLOW, MIN, day), HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW), 0, day, fs, fe);
        List<Long> t = times(r);
        assertEquals(HistorianNotes.MAX_NOTES, t.size());
        assertTrue(r.get("truncated").getAsBoolean());
        assertEquals(60, t.stream().filter(x -> x > fe).count());
        assertEquals(61, t.stream().filter(x -> x >= fs && x <= fe).count());
        assertEquals(fs - (HistorianNotes.MAX_NOTES - 121) * MIN, (long) t.get(0));
    }

    @Test
    void aFocusWithMoreNotesThanTheAllowanceKeepsItsNewestAndNoneOfTheMargin() throws Exception {
        long day = 24 * 60 * MIN;
        // (The focus is the range's first 20 hours: 1,201 notes; the margin after it 239.)
        long fe = 20 * 60 * MIN;
        JsonObject r = new HistorianNotes(new Dense(FLOW, MIN, day), HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW), 0, day, 0, fe);
        List<Long> t = times(r);
        assertEquals(HistorianNotes.MAX_NOTES, t.size());
        assertTrue(r.get("truncated").getAsBoolean());
        assertEquals(fe, (long) t.get(t.size() - 1));
        assertEquals(fe - 999 * MIN, (long) t.get(0));
    }

    @Test
    void aRangeNoteOverTheFocusAndItsMarginIsTheFocussOnceAndAFewMarginNotesAllShow() throws Exception {
        FakeStore store = new FakeStore();
        long hour = 60 * MIN;
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.RANGE)
            .start(new Date(hour)).end(new Date(5 * hour)).data("batch").storageId(UUID.randomUUID()).build());
        for (long h : new long[] {0, 2, 6}) {
            store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.NOTE)
                .start(new Date(h * hour)).data("n" + h).storageId(UUID.randomUUID()).build());
        }
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW), 0, 6 * hour, 2 * hour, 3 * hour);
        assertEquals(List.of(0L, hour, 2 * hour, 6 * hour), times(r));
        assertFalse(r.get("truncated").getAsBoolean());
    }

    @Test
    void aNoteOnAWindowsEdgeOrARangeOverSeveralWindowsIsKeptOnce() throws Exception {
        FakeStore store = new FakeStore();
        long hour = HistorianNotes.FIRST_WINDOW_MS;
        // (The first window is the range's last day: a note on its start is also in the next one.)
        long end = 10 * hour;
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.NOTE)
            .start(new Date(end - hour)).data("edge").storageId(UUID.randomUUID()).build());
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.RANGE)
            .start(new Date(hour)).end(new Date(end)).data("batch").storageId(UUID.randomUUID()).build());
        // (One without a storage id, as a script may store: known by what it holds.)
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.RANGE)
            .start(new Date(2 * hour)).end(new Date(end - hour)).data("no id").build());
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, end, 0, end);
        var items = r.getAsJsonArray("items");
        assertEquals(3, items.size(), r.toString());
        assertFalse(r.get("truncated").getAsBoolean());
    }

    @Test
    void aThousandNotesOverAYearAreAllShownAndNotSaidToBeCut() throws Exception {
        // (One every 8 hours and a bit: 1,000 over the year, the oldest at its start.)
        long step = YEAR / (HistorianNotes.MAX_NOTES - 1);
        Dense store = new Dense(FLOW, step, YEAR);
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, YEAR, 0, YEAR);
        assertEquals(HistorianNotes.MAX_NOTES, r.getAsJsonArray("items").size());
        assertFalse(r.get("truncated").getAsBoolean());
        assertEquals(0, store.windows.get(store.windows.size() - 1)[0], "read to the range's start");
        assertTrue(store.windows.size() < 20, store.windows.size() + " windows");
    }

    @Test
    void aSparseTagIsReadInFewWindowsThatGrow() throws Exception {
        Dense store = new Dense(FLOW, 30L * 24 * 60 * MIN, YEAR);
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, YEAR, 0, YEAR);
        assertEquals(13, r.getAsJsonArray("items").size(), r.toString());
        assertTrue(store.windows.size() <= 8, store.windows.size() + " windows");
    }

    @Test
    void aRangeOfADayOrLessIsOneReadPerTagAndAMonthAFew() throws Exception {
        // (A note every 20 minutes: 30 in ten hours, 2,160 in a month.)
        Dense store = new Dense(FLOW, 20 * MIN, YEAR);
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW), 0, 10 * 60 * MIN, 0, 10 * 60 * MIN);
        assertEquals(31, r.getAsJsonArray("items").size(), r.toString());
        assertEquals(1, store.windows.size(), "the whole range at once");
        assertEquals(0, store.windows.get(0)[0]);
        Dense sparse = new Dense(FLOW, 6 * 60 * MIN, YEAR);
        r = new HistorianNotes(sparse, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, 30 * 24 * 60 * MIN, 0, 30 * 24 * 60 * MIN);
        assertEquals(121, r.getAsJsonArray("items").size());
        assertTrue(sparse.windows.size() <= 4, sparse.windows.size() + " windows");
        assertEquals(24 * 60 * MIN, sparse.windows.get(0)[1] - sparse.windows.get(0)[0], "a day first");
    }

    @Test
    void theReadStopsOnceTheHistoriansHandedOverItsBudget() throws Exception {
        // (Flow's every second over a day: more in one window than the read takes. Level never read.)
        Dense store = new Dense(FLOW, 1_000, 24 * 60 * MIN) {
            @Override
            public List<Annotation> query(QualifiedPath path, Date start, Date end) {
                assertFalse(path.equals(HistoryService.qualified(LEVEL)), "Level is not read past the budget");
                return super.query(path, start, end);
            }
        };
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE)
            .query(List.of(FLOW, LEVEL), 0, 24 * 60 * MIN, 0, 24 * 60 * MIN);
        assertEquals(1, store.windows.size());
        assertTrue(store.handed >= HistorianNotes.READ_BUDGET);
        assertEquals(HistorianNotes.MAX_NOTES, r.getAsJsonArray("items").size());
        assertTrue(r.get("truncated").getAsBoolean());
    }

    @Test
    void windowsGrowWhileTheyHoldFewAndShrinkOnceTheyHoldMany() {
        long h = HistorianNotes.FIRST_WINDOW_MS;
        assertEquals(4 * h, HistorianNotes.nextWindow(h, 0));
        assertEquals(2 * h, HistorianNotes.nextWindow(h, HistorianNotes.MAX_NOTES / 5));
        assertEquals(h, HistorianNotes.nextWindow(h, HistorianNotes.MAX_NOTES / 2));
        assertEquals(h / 2, HistorianNotes.nextWindow(h, HistorianNotes.MAX_NOTES + 1));
        assertEquals(HistorianNotes.MIN_WINDOW_MS, HistorianNotes.nextWindow(HistorianNotes.MIN_WINDOW_MS, 1_000_000));
    }
}
