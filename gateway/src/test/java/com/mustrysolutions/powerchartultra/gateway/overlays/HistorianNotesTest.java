package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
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
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

class HistorianNotesTest {

    static final TagRef FLOW = new TagRef("default", List.of("Line1", "Flow"));
    static final TagRef LEVEL = new TagRef("default", List.of("Line1", "Level"));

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
    void savedNotesComeBackPerPenInTimeOrder() {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store);
        notes.save(FLOW, "", 2000, null, " Pump swapped ");
        notes.save(LEVEL, null, 1000, 1500L, "Cleaning");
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
    void notesOutsideTheRangeAreLeftOutButOverlappingRangesStay() {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store);
        notes.save(FLOW, "", 100, 5000L, "Long run");
        notes.save(FLOW, "", 9000, null, "Later");
        JsonObject r = notes.query(List.of(FLOW), 3000, 4000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals("Long run", r.getAsJsonArray("items").get(0).getAsJsonObject().get("text").getAsString());
    }

    @Test
    void anIdReplacesAndDeleteRemoves() {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store);
        String id = notes.save(FLOW, "", 2000, null, "First");
        assertEquals(id, notes.save(FLOW, id, 2000, null, "Second"));
        assertEquals(1, store.stored.size());
        assertEquals("Second", store.stored.get(0).getData());
        notes.delete(FLOW, id, 2000);
        assertTrue(store.stored.isEmpty());
    }

    @Test
    void aHistorianWithoutNotesIsReportedAndTheOthersStillShow() {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store);
        notes.save(FLOW, "", 2000, null, "Kept");
        store.failOn = new UnsupportedOperationException("no annotations here");
        JsonObject r = notes.query(List.of(FLOW, LEVEL), 0, 10_000);
        assertEquals(1, r.getAsJsonArray("items").size());
        assertEquals(1, r.getAsJsonArray("failed").size());
    }

    @Test
    void badNotesAreRefused() {
        HistorianNotes notes = new HistorianNotes(new FakeStore());
        assertThrows(Errors.Invalid.class, () -> notes.save(FLOW, "", 1000, null, "  "));
        assertThrows(Errors.Invalid.class, () -> notes.save(FLOW, "", 1000, 900L, "x"));
        assertThrows(Errors.Invalid.class, () -> notes.save(FLOW, "nope", 1000, null, "x"));
        assertThrows(Errors.Invalid.class, () -> notes.save(FLOW, "", 1000, null, "x".repeat(1001)));
        assertEquals(36, notes.save(FLOW, UUID.randomUUID().toString(), 1000, null, "ok").length());
    }

    @Test
    void notesTakeTheirPlaceOnTheQueryThreadsAndAHistorianHoldingTooManyIsRefusedWithWhy() {
        FakeStore store = new FakeStore();
        com.mustrysolutions.powerchartultra.gateway.history.QueryThreads threads =
            new com.mustrysolutions.powerchartultra.gateway.history.QueryThreads(spare -> { });
        List<String> entered = new ArrayList<>();
        HistorianNotes notes = new HistorianNotes(store, (tag, deadline) -> {
            entered.add(tag.full());
            return threads.enter("Core", deadline);
        }, System.currentTimeMillis() + 60_000);
        notes.save(FLOW, "", 1_000, null, "Filter changed");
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
            () -> notes.save(FLOW, "", 2_000, null, "Another"));
    }

    @Test
    void aNoteIsHeldOnlyByItsOwnTagAtItsOwnTime() {
        FakeStore store = new FakeStore();
        HistorianNotes notes = new HistorianNotes(store);
        String id = notes.save(FLOW, null, 5_000, null, "Filter changed");
        assertTrue(notes.holds(FLOW, id, 5_000));
        assertFalse(notes.holds(LEVEL, id, 5_000), "another tag");
        assertFalse(notes.holds(FLOW, id, 6_000), "another time");
        assertFalse(notes.holds(FLOW, java.util.UUID.randomUUID().toString(), 5_000), "another note");
    }
}
