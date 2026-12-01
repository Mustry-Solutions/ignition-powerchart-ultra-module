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

import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/** The read side of the notes: the windows read and the notes of the answer. */
class NoteReadsTest {

    static final TagRef FLOW = HistorianNotesTest.FLOW;
    static final TagRef LEVEL = HistorianNotesTest.LEVEL;

    /** The notes of {@code store}, read as the gateway reads them, none started past {@code deadline}. */
    private static NoteReads reads(HistorianNotes.Store store, long deadline) {
        return new NoteReads((tag, from, to) -> store.query(HistoryService.qualified(tag), new Date(from), new Date(to)),
            deadline);
    }

    // ----- at most the newest notes, kept as they are read -----

    /** {@code n} point notes on a tag, one every {@code step} ms from {@code from}. */
    private static void notesOn(HistorianNotesTest.FakeStore store, TagRef tag, int n, long from, long step) {
        for (int i = 0; i < n; i++) {
            store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(tag)).type(AnnotationType.NOTE)
                .start(new Date(from + i * step)).data(tag.name() + " " + i).storageId(UUID.randomUUID()).build());
        }
    }

    @Test
    void theNewestNotesOverEveryTagAreKeptAndTheCutIsSaid() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        // (Flow's notes are the older ones, Level's the newer: 1,200 over both.)
        notesOn(store, FLOW, 700, 0, 10);
        notesOn(store, LEVEL, 500, 5_000, 10);
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW, LEVEL), 0, 1_000_000, 0, 1_000_000);
        var items = r.getAsJsonArray("items");
        assertEquals(NoteReads.MAX_NOTES, items.size());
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
        HistorianNotesTest.FakeStore exact = new HistorianNotesTest.FakeStore();
        notesOn(exact, FLOW, NoteReads.MAX_NOTES, 0, 10);
        JsonObject all = reads(exact, Long.MAX_VALUE).query(List.of(FLOW), 0, 1_000_000, 0, 1_000_000);
        assertEquals(NoteReads.MAX_NOTES, all.getAsJsonArray("items").size());
        assertFalse(all.get("truncated").getAsBoolean());
    }

    @Test
    void noTagIsReadOnceTheDeadlineHasPassed() throws Exception {
        List<String> asked = new ArrayList<>();
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore() {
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
        NoteReads notes = reads(store, System.currentTimeMillis() + 100);
        assertThrows(HistoryService.TimedOut.class, () -> notes.query(List.of(FLOW, LEVEL), 0, 10_000, 0, 10_000));
        assertEquals(1, asked.size(), "the second tag was never read");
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
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, YEAR, 0, YEAR);
        var items = r.getAsJsonArray("items");
        assertEquals(NoteReads.MAX_NOTES, items.size());
        assertTrue(r.get("truncated").getAsBoolean());
        // (The newest thousand: to the range's end, in time order.)
        assertEquals(YEAR, items.get(items.size() - 1).getAsJsonObject().get("time").getAsLong());
        assertEquals(YEAR - 999 * MIN, items.get(0).getAsJsonObject().get("time").getAsLong());
        // (A few thousand handed over, never the 525,600 of the year.)
        assertTrue(store.handed < 5 * NoteReads.MAX_NOTES, "handed " + store.handed);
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
        JsonObject r = reads(new Dense(FLOW, MIN, day), Long.MAX_VALUE).query(List.of(FLOW), 0, day, fs, fe);
        List<Long> t = times(r);
        assertEquals(NoteReads.MAX_NOTES, t.size());
        assertTrue(r.get("truncated").getAsBoolean());
        for (long m = fs; m <= fe; m += MIN) {
            assertTrue(t.contains(m), "the focus's note at " + m);
        }
        // (The rest the newest of the margin, from the range's end back.)
        assertEquals(day, (long) t.get(t.size() - 1));
        assertEquals(NoteReads.MAX_NOTES - 61, t.stream().filter(x -> x > fe).count());
        assertEquals(0, t.stream().filter(x -> x < fs).count());
        // Without a focus (the whole range), the newest as before: none of that hour.
        JsonObject whole = reads(new Dense(FLOW, MIN, day), Long.MAX_VALUE).query(List.of(FLOW), 0, day, 0, day);
        assertEquals(day - 999 * MIN, (long) times(whole).get(0));
        // A focus outside the range, or empty, is the whole range.
        assertEquals(times(whole), times(reads(new Dense(FLOW, MIN, day), Long.MAX_VALUE).query(List.of(FLOW), 0, day, day + MIN, day + 2 * MIN)));
        assertEquals(times(whole), times(reads(new Dense(FLOW, MIN, day), Long.MAX_VALUE).query(List.of(FLOW), 0, day, fe, fs)));
    }

    @Test
    void theMarginBeforeTheFocusFillsWhatTheMarginAfterItLeaves() throws Exception {
        // (The focus is the 23rd hour, 61 notes; after it 60, before it 1,320.)
        long day = 24 * 60 * MIN;
        long fs = 22 * 60 * MIN;
        long fe = 23 * 60 * MIN;
        JsonObject r = reads(new Dense(FLOW, MIN, day), Long.MAX_VALUE).query(List.of(FLOW), 0, day, fs, fe);
        List<Long> t = times(r);
        assertEquals(NoteReads.MAX_NOTES, t.size());
        assertTrue(r.get("truncated").getAsBoolean());
        assertEquals(60, t.stream().filter(x -> x > fe).count());
        assertEquals(61, t.stream().filter(x -> x >= fs && x <= fe).count());
        assertEquals(fs - (NoteReads.MAX_NOTES - 121) * MIN, (long) t.get(0));
    }

    @Test
    void aFocusWithMoreNotesThanTheAllowanceKeepsItsNewestAndNoneOfTheMargin() throws Exception {
        long day = 24 * 60 * MIN;
        // (The focus is the range's first 20 hours: 1,201 notes; the margin after it 239.)
        long fe = 20 * 60 * MIN;
        JsonObject r = reads(new Dense(FLOW, MIN, day), Long.MAX_VALUE).query(List.of(FLOW), 0, day, 0, fe);
        List<Long> t = times(r);
        assertEquals(NoteReads.MAX_NOTES, t.size());
        assertTrue(r.get("truncated").getAsBoolean());
        assertEquals(fe, (long) t.get(t.size() - 1));
        assertEquals(fe - 999 * MIN, (long) t.get(0));
    }

    @Test
    void aRangeNoteOverTheFocusAndItsMarginIsTheFocussOnceAndAFewMarginNotesAllShow() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        long hour = 60 * MIN;
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.RANGE)
            .start(new Date(hour)).end(new Date(5 * hour)).data("batch").storageId(UUID.randomUUID()).build());
        for (long h : new long[] {0, 2, 6}) {
            store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.NOTE)
                .start(new Date(h * hour)).data("n" + h).storageId(UUID.randomUUID()).build());
        }
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, 6 * hour, 2 * hour, 3 * hour);
        assertEquals(List.of(0L, hour, 2 * hour, 6 * hour), times(r));
        assertFalse(r.get("truncated").getAsBoolean());
    }

    @Test
    void aNoteOnAWindowsEdgeOrARangeOverSeveralWindowsIsKeptOnce() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        long hour = NoteReads.FIRST_WINDOW_MS;
        // (The first window is the range's last day: a note on its start is also in the next one.)
        long end = 10 * hour;
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.NOTE)
            .start(new Date(end - hour)).data("edge").storageId(UUID.randomUUID()).build());
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.RANGE)
            .start(new Date(hour)).end(new Date(end)).data("batch").storageId(UUID.randomUUID()).build());
        // (One without a storage id, as a script may store: known by what it holds.)
        store.stored.add(Annotation.newBuilder().path(HistoryService.qualified(FLOW)).type(AnnotationType.RANGE)
            .start(new Date(2 * hour)).end(new Date(end - hour)).data("no id").build());
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, end, 0, end);
        var items = r.getAsJsonArray("items");
        assertEquals(3, items.size(), r.toString());
        assertFalse(r.get("truncated").getAsBoolean());
    }

    @Test
    void aThousandNotesOverAYearAreAllShownAndNotSaidToBeCut() throws Exception {
        // (One every 8 hours and a bit: 1,000 over the year, the oldest at its start.)
        long step = YEAR / (NoteReads.MAX_NOTES - 1);
        Dense store = new Dense(FLOW, step, YEAR);
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, YEAR, 0, YEAR);
        assertEquals(NoteReads.MAX_NOTES, r.getAsJsonArray("items").size());
        assertFalse(r.get("truncated").getAsBoolean());
        assertEquals(0, store.windows.get(store.windows.size() - 1)[0], "read to the range's start");
        assertTrue(store.windows.size() < 20, store.windows.size() + " windows");
    }

    @Test
    void aSparseTagIsReadInFewWindowsThatGrow() throws Exception {
        Dense store = new Dense(FLOW, 30L * 24 * 60 * MIN, YEAR);
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, YEAR, 0, YEAR);
        assertEquals(13, r.getAsJsonArray("items").size(), r.toString());
        assertTrue(store.windows.size() <= 8, store.windows.size() + " windows");
    }

    @Test
    void aRangeOfADayOrLessIsOneReadPerTagAndAMonthAFew() throws Exception {
        // (A note every 20 minutes: 30 in ten hours, 2,160 in a month.)
        Dense store = new Dense(FLOW, 20 * MIN, YEAR);
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, 10 * 60 * MIN, 0, 10 * 60 * MIN);
        assertEquals(31, r.getAsJsonArray("items").size(), r.toString());
        assertEquals(1, store.windows.size(), "the whole range at once");
        assertEquals(0, store.windows.get(0)[0]);
        Dense sparse = new Dense(FLOW, 6 * 60 * MIN, YEAR);
        r = reads(sparse, Long.MAX_VALUE).query(List.of(FLOW), 0, 30 * 24 * 60 * MIN, 0, 30 * 24 * 60 * MIN);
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
        JsonObject r = reads(store, Long.MAX_VALUE).query(List.of(FLOW, LEVEL), 0, 24 * 60 * MIN, 0, 24 * 60 * MIN);
        assertEquals(1, store.windows.size());
        assertTrue(store.handed >= NoteReads.READ_BUDGET);
        assertEquals(NoteReads.MAX_NOTES, r.getAsJsonArray("items").size());
        assertTrue(r.get("truncated").getAsBoolean());
    }

    @Test
    void windowsGrowWhileTheyHoldFewAndShrinkOnceTheyHoldMany() {
        long h = NoteReads.FIRST_WINDOW_MS;
        assertEquals(4 * h, NoteReads.nextWindow(h, 0));
        assertEquals(2 * h, NoteReads.nextWindow(h, NoteReads.MAX_NOTES / 5));
        assertEquals(h, NoteReads.nextWindow(h, NoteReads.MAX_NOTES / 2));
        assertEquals(h / 2, NoteReads.nextWindow(h, NoteReads.MAX_NOTES + 1));
        assertEquals(NoteReads.MIN_WINDOW_MS, NoteReads.nextWindow(NoteReads.MIN_WINDOW_MS, 1_000_000));
    }

    // ----- what an answer carries of each note -----

    /** A point note on {@code tag} at {@code time} with {@code text}; {@code id} null: stored without one. */
    private static Annotation note(TagRef tag, long time, String text, UUID id) {
        Annotation.Builder b = Annotation.newBuilder().path(HistoryService.qualified(tag)).type(AnnotationType.NOTE)
            .start(new Date(time)).data(text);
        if (id != null) {
            b.storageId(id);
        }
        return b.build();
    }

    @Test
    void aNoteWithoutAStorageIdHasANullIdAndTwoOfThemStayTwo() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        UUID id = UUID.randomUUID();
        store.stored.add(note(FLOW, 1_000, "kept by id", id));
        store.stored.add(note(FLOW, 2_000, "a script's", null));
        store.stored.add(note(FLOW, 3_000, "another script's", null));
        var items = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items");
        assertEquals(3, items.size());
        assertEquals(id.toString(), items.get(0).getAsJsonObject().get("id").getAsString());
        for (int i = 1; i < 3; i++) {
            JsonObject o = items.get(i).getAsJsonObject();
            assertTrue(o.has("id"), "the field is there");
            assertTrue(o.get("id").isJsonNull(), "no id, never an empty one");
        }
    }

    @Test
    void aTextLongerThanAChartWritesIsCutAndSaidSo() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        String exact = "a".repeat(HistorianNotes.MAX_TEXT);
        // (A character of two halves across the cut is left out whole.)
        String split = "b".repeat(HistorianNotes.MAX_TEXT - 1) + "\uD83D\uDE00" + "c".repeat(5_000);
        store.stored.add(note(FLOW, 1_000, exact, UUID.randomUUID()));
        store.stored.add(note(FLOW, 2_000, "x".repeat(1_000_000), UUID.randomUUID()));
        store.stored.add(note(FLOW, 3_000, split, UUID.randomUUID()));
        var items = reads(store, Long.MAX_VALUE).query(List.of(FLOW), 0, 10_000, 0, 10_000).getAsJsonArray("items");
        JsonObject whole = items.get(0).getAsJsonObject();
        assertEquals(exact, whole.get("text").getAsString());
        assertFalse(whole.has("cut"));
        JsonObject longOne = items.get(1).getAsJsonObject();
        assertEquals("x".repeat(HistorianNotes.MAX_TEXT), longOne.get("text").getAsString());
        assertTrue(longOne.get("cut").getAsBoolean());
        JsonObject halves = items.get(2).getAsJsonObject();
        assertEquals("b".repeat(HistorianNotes.MAX_TEXT - 1), halves.get("text").getAsString());
        assertTrue(halves.get("cut").getAsBoolean());
    }

    @Test
    void anAnswerKeepsItsNewestNotesWithinItsTextBudget() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        // (Ten notes of 1,000 characters (and the type "note", 4 bytes) a second apart: room for three.)
        for (int i = 0; i < 10; i++) {
            store.stored.add(note(FLOW, (i + 1) * 1_000L, String.valueOf((char) ('a' + i)).repeat(5_000),
                UUID.randomUUID()));
        }
        long room = 3 * (HistorianNotes.MAX_TEXT + 4) + 10;
        NoteReads reads = new NoteReads((tag, from, to) -> store.query(HistoryService.qualified(tag), new Date(from),
            new Date(to)), Long.MAX_VALUE, room);
        JsonObject r = reads.query(List.of(FLOW), 0, 20_000, 0, 20_000);
        var items = r.getAsJsonArray("items");
        assertEquals(3, items.size());
        assertEquals(8_000, items.get(0).getAsJsonObject().get("time").getAsLong());
        assertEquals(10_000, items.get(2).getAsJsonObject().get("time").getAsLong());
        assertTrue(r.get("truncated").getAsBoolean());
        // (Multi-byte text counts by its bytes: a note of 1,000 three-byte characters takes three times the room.)
        assertEquals(3_000 + 4, NoteReads.size(note(FLOW, 0, "\u20AC".repeat(2_000), null)));
        assertEquals(4 + 4, NoteReads.size(note(FLOW, 0, "\uD83D\uDE00", null)));
    }

    @Test
    void theFocusFillsTheTextBudgetFirstAndNoMarginNoteComesWhenItDoesNotFitWhole() throws Exception {
        HistorianNotesTest.FakeStore store = new HistorianNotesTest.FakeStore();
        // (Focus [10 s, 20 s]: five notes; the margin after it: five newer ones.)
        for (int i = 0; i < 5; i++) {
            store.stored.add(note(FLOW, 11_000 + i * 1_000L, "f".repeat(100), UUID.randomUUID()));
            store.stored.add(note(FLOW, 21_000 + i * 1_000L, "m".repeat(100), UUID.randomUUID()));
        }
        long each = 100 + 4;
        // Room for the focus and two of the margin: the margin's newest two come too.
        JsonObject fits = new NoteReads((tag, from, to) -> store.query(HistoryService.qualified(tag), new Date(from),
            new Date(to)), Long.MAX_VALUE, 7 * each).query(List.of(FLOW), 0, 30_000, 10_000, 20_000);
        var items = fits.getAsJsonArray("items");
        assertEquals(7, items.size());
        assertEquals(11_000, items.get(0).getAsJsonObject().get("time").getAsLong());
        assertEquals(24_000, items.get(5).getAsJsonObject().get("time").getAsLong());
        assertTrue(fits.get("truncated").getAsBoolean());
        // Room for three of the focus: its newest three, none of the margin.
        JsonObject cut = new NoteReads((tag, from, to) -> store.query(HistoryService.qualified(tag), new Date(from),
            new Date(to)), Long.MAX_VALUE, 3 * each).query(List.of(FLOW), 0, 30_000, 10_000, 20_000);
        var some = cut.getAsJsonArray("items");
        assertEquals(3, some.size());
        for (var e : some) {
            assertEquals("f".repeat(100), e.getAsJsonObject().get("text").getAsString());
        }
        assertEquals(13_000, some.get(0).getAsJsonObject().get("time").getAsLong());
        assertTrue(cut.get("truncated").getAsBoolean());
    }
}
