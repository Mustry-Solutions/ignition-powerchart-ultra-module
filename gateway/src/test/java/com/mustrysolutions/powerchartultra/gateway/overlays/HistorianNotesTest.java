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
    static final HistorianNotes.Guard ANY = () -> { };

    /** Keeps what was stored and answers queries from it, per path. */
    static class FakeStore implements HistorianNotes.Store {
        final List<Annotation> stored = new ArrayList<>();
        RuntimeException failOn;

        @Override
        public List<Annotation> query(QualifiedPath path, Date start, Date end) {
            if (failOn != null && path.toString().contains("Level")) {
                throw failOn;
            }
            return stored.stream().filter(a -> a.getPath().equals(path)).toList();
        }

        @Override
        public List<QualifiedValue> store(List<Annotation> annotations) {
            for (Annotation a : annotations) {
                stored.removeIf(x -> x.hasStorageId() && x.getStorageId().equals(a.getStorageId()));
                if (!a.isDeleted()) {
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
        notes.save(at(FLOW), "", null, 2000, null, " Pump swapped ", ANY);
        notes.save(at(LEVEL), null, null, 1000, 1500L, "Cleaning", ANY);
        JsonObject r = notes.query(List.of(FLOW, LEVEL), 0, 10_000);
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
        notes.save(at(FLOW), "", null, 100, 5000L, "Long run", ANY);
        notes.save(at(FLOW), "", null, 9000, null, "Later", ANY);
        JsonObject r = notes.query(List.of(FLOW), 3000, 4000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals("Long run", r.getAsJsonArray("items").get(0).getAsJsonObject().get("text").getAsString());
    }

    @Test
    void anIdReplacesAndDeleteRemoves() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.save(at(FLOW), "", null, 2000, null, "First", ANY);
        assertEquals(id, notes.save(at(FLOW), id, null, 2000, null, "Second", ANY));
        assertEquals(1, store.stored.size());
        assertEquals("Second", store.stored.get(0).getData());
        notes.delete(at(FLOW), id, 2000, ANY);
        assertTrue(store.stored.isEmpty());
    }

    @Test
    void aHistorianWithoutNotesIsReportedAndTheOthersStillShow() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        notes.save(at(FLOW), "", null, 2000, null, "Kept", ANY);
        store.failOn = new UnsupportedOperationException("no annotations here");
        JsonObject r = notes.query(List.of(FLOW, LEVEL), 0, 10_000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals(1, r.getAsJsonArray("failed").size());
    }

    @Test
    void badNotesAreRefused() throws Exception {
        HistorianNotes notes = new HistorianNotes(new FakeStore(), HistoryService.Threads.NONE, Long.MAX_VALUE);
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), "", null, 1000, null, "  ", ANY));
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), "", null, 1000, 900L, "x", ANY));
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), "nope", null, 1000, null, "x", ANY));
        assertThrows(Errors.Invalid.class, () -> notes.save(at(FLOW), "", null, 1000, null, "x".repeat(1001), ANY));
        assertEquals(36, notes.save(at(FLOW), UUID.randomUUID().toString(), null, 1000, null, "ok", ANY).length());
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
        notes.save(at(FLOW), "", null, 1_000, null, "Filter changed", ANY);
        assertEquals(1, notes.query(List.of(FLOW), 0, 10_000).getAsJsonArray("items").size());
        assertEquals(List.of(FLOW.full(), FLOW.full()), entered);
        // (Two reads of Core hang past their deadline: its notes are refused at once, and say why.)
        threads.enter("Core", System.currentTimeMillis() - 1);
        threads.enter("Core", System.currentTimeMillis() - 1);
        JsonObject out = notes.query(List.of(FLOW), 0, 10_000);
        assertEquals(0, out.getAsJsonArray("items").size());
        assertTrue(out.getAsJsonArray("failed").get(0).getAsJsonObject().get("message").getAsString()
            .contains("not answering"), out.toString());
        assertThrows(com.mustrysolutions.powerchartultra.gateway.history.HistoryService.Busy.class,
            () -> notes.save(at(FLOW), "", null, 2_000, null, "Another", ANY));
    }

    @Test
    void aNoteIsHeldOnlyByItsOwnTagAtItsOwnTime() throws Exception {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
        String id = notes.save(at(FLOW), null, null, 5_000, null, "Filter changed", ANY);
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
        String id = notes.save(at(FLOW), null, "batch", 5_000, null, "Batch 41", ANY);
        assertEquals("batch", notes.found(FLOW, id, 5_000).getType());
        assertEquals("batch", notes.query(List.of(FLOW), 0, 10_000).getAsJsonArray("items").get(0).getAsJsonObject()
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
        JsonObject r = new HistorianNotes(store, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW, LEVEL), 0, 1_000_000);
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
        JsonObject all = new HistorianNotes(exact, HistoryService.Threads.NONE, Long.MAX_VALUE).query(List.of(FLOW), 0, 1_000_000);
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
        assertThrows(HistoryService.TimedOut.class, () -> notes.query(List.of(FLOW, LEVEL), 0, 10_000));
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
        notes.save(onCore, null, null, 1_000, null, "Filter changed", () -> steps.add("allowed"));
        assertEquals(List.of("place Core", "allowed", "left"), steps);
        assertEquals(1, store.stored.size());
        steps.clear();
        String id = store.stored.get(0).getStorageId().toString();
        assertThrows(SecurityException.class, () -> notes.delete(onCore, id, 1_000, () -> {
            throw new SecurityException("not any more");
        }));
        assertEquals(List.of("place Core", "left"), steps);
        assertEquals(1, store.stored.size(), "nothing removed");
    }
}
