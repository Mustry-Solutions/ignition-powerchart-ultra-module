package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmPeriods.JournalRead;
import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmPeriods.Row;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

class AlarmPeriodsTest {

    private static final TagRef TAG = new TagRef("default", List.of("Tank", "Level"));
    private static final long HOUR = 3_600_000L;
    private static final long DAY = 86_400_000L;
    private static final AlarmPeriods.Deadline NONE = () -> {};

    private static Row row(String id, long active, long ack, long clear) {
        return new Row(id, TAG, "High", "High level", "High", 3, active, ack, clear);
    }

    @Test
    void anAlarmActiveBeforeTheRangeAndStillActiveIsShown() {
        assertTrue(AlarmPeriods.overlaps(100, 0, 500, 600));
        assertTrue(AlarmPeriods.overlaps(100, 550, 500, 600));
    }

    @Test
    void alarmsOutsideTheRangeAreNot() {
        assertFalse(AlarmPeriods.overlaps(100, 400, 500, 600));
        assertFalse(AlarmPeriods.overlaps(700, 0, 500, 600));
        assertFalse(AlarmPeriods.overlaps(0, 0, 500, 600));
    }

    @Test
    void transitionsInSeparateRowsMakeOnePeriod() {
        // Active at 100 and cleared at 150, as two journal rows: not shaded through the range.
        var p = AlarmPeriods.assemble(List.of(row("e1", 100, 0, 0), row("e1", 0, 0, 150), row("e1", 0, 160, 0)),
            Set.of(), 120, 600, 120);
        assertEquals(1, p.size());
        assertEquals(100, p.get(0).active);
        assertEquals(150, p.get(0).clear);
        assertEquals(160, p.get(0).ack);
        assertTrue(AlarmPeriods.assemble(List.of(row("e1", 100, 0, 0), row("e1", 0, 0, 150)), Set.of(), 200, 600, 200).isEmpty());
    }

    @Test
    void anUnclearedEventFromBeforeTheRangeCountsOnlyWhileActive() {
        var rows = List.of(row("old", 50, 0, 0), row("now", 60, 0, 0));
        var p = AlarmPeriods.assemble(rows, Set.of("now"), 100, 600, 100);
        assertEquals(1, p.size());
        assertEquals(60, p.get(0).active);
        // Without the status, both are kept rather than guessed away.
        assertEquals(2, AlarmPeriods.assemble(rows, null, 100, 600, 100).size());
    }

    @Test
    void anAlarmActiveFromBeforeTheJournalReadIsKeptWithItsClear() {
        // Active two weeks before the range: only its clear (inside the range) was read.
        var p = AlarmPeriods.assemble(List.of(row("old", 0, 0, 550), row("old", 0, 560, 0)), Set.of(), 500, 600, 100);
        assertEquals(1, p.size());
        assertEquals(100, p.get(0).active);
        assertEquals(550, p.get(0).clear);
        // Cleared before the range: not shown.
        assertTrue(AlarmPeriods.assemble(List.of(row("old", 0, 0, 450)), Set.of(), 500, 600, 100).isEmpty());
    }

    @Test
    void eventsWithoutAClearThatAreNoLongerActiveAreLookedUpLater() {
        var rows = List.of(row("spans", 80, 0, 0), row("done", 90, 0, 0), row("done", 0, 0, 300), row("now", 95, 0, 0),
            row("after", 700, 0, 0));
        assertEquals(Set.of("spans"), AlarmPeriods.unclosed(rows, Set.of("now"), 600, 50));
        assertEquals(Set.of("spans", "now"), AlarmPeriods.unclosed(rows, null, 600, 50));
    }

    @Test
    void anEventReadWithOnlyItsAcknowledgementIsLookedUpLaterByTheSameRuleThatDrawsIt() {
        // Active before the journal was read (from 50), acknowledged at 400 in the range, not
        // active now: its clear came later, so it is looked up, and drawn from 50.
        var rows = List.of(row("acked", 0, 400, 0));
        assertEquals(Set.of("acked"), AlarmPeriods.unclosed(rows, Set.of(), 600, 50));
        var withClear = List.of(row("acked", 0, 400, 0), row("acked", 0, 0, 900));
        var p = AlarmPeriods.assemble(withClear, Set.of(), 300, 600, 50);
        assertEquals(1, p.size());
        assertEquals(50, p.get(0).active);
        assertEquals(400, p.get(0).ack);
        assertEquals(900, p.get(0).clear);
    }

    @Test
    void anAlarmSpanningAPastRangeIsShownWithItsLaterClear() {
        // Active at 80, cleared at 1200 (after the range's end): active through the range.
        var p = AlarmPeriods.assemble(List.of(row("e1", 80, 0, 0), row("e1", 0, 0, 1200)), Set.of(), 100, 600, 100);
        assertEquals(1, p.size());
        assertEquals(1200, p.get(0).clear);
    }

    @Test
    void aClearedButUnacknowledgedStatusRowEndsTheJournalPeriod() {
        var p = AlarmPeriods.assemble(List.of(row("e1", 100, 0, 0), row("e1", 100, 0, 300)), Set.of(), 50, 600, 50);
        assertEquals(300, p.get(0).clear);
    }

    @Test
    void aCutKeepsTheNewestPeriods() {
        List<Row> rows = new ArrayList<>();
        for (int i = 0; i < AlarmPeriods.MAX_EVENTS + 5; i++) {
            rows.add(row("e" + i, 1000 + i, 0, 1000 + i + 1));
        }
        var all = AlarmPeriods.assemble(rows, Set.of(), 0, 1_000_000, 0);
        var kept = AlarmPeriods.newest(all);
        assertEquals(AlarmPeriods.MAX_EVENTS, kept.size());
        assertEquals(1005, kept.get(0).active);
        assertEquals(1000 + AlarmPeriods.MAX_EVENTS + 4, kept.get(kept.size() - 1).active);
    }

    @Test
    void onlyThePlatformsEventIdsAreAskedForById() {
        assertTrue(AlarmPeriods.askable(UUID.randomUUID().toString()));
        assertFalse(AlarmPeriods.askable("[default]Tank/Level@High@1000"));
        assertFalse(AlarmPeriods.askable("a-b-c-d-e"));
    }

    // ----- the journal as the platform answers it -----

    /**
     * A journal of single transitions, each row stamped with its transition's time, answered in
     * its own order (oldest first) and cut at MAX_ROWS rows as the platform's answer is; a read by
     * event id reads that event's rows only, as the database journals' SQL does.
     */
    private static final class FakeJournal {
        final List<Row> rows = new ArrayList<>();
        final List<long[]> reads = new ArrayList<>();
        final List<String> byId = new ArrayList<>();
        int rowsHandedOver;

        static long time(Row r) {
            return Math.max(r.active(), Math.max(r.ack(), r.clear()));
        }

        JournalRead read(Set<String> only, long from, long to) {
            reads.add(new long[] {from, to});
            List<Row> found = new ArrayList<>();
            int scanned = 0;
            boolean cut = false;
            for (Row r : rows) {
                if (time(r) < from || time(r) > to) {
                    continue;
                }
                if (++scanned > AlarmPeriods.MAX_ROWS) {
                    cut = true;
                    break;
                }
                rowsHandedOver++;
                if (only == null || only.contains(r.id())) {
                    found.add(r);
                }
            }
            return new JournalRead(from, found, new HashMap<>(), cut);
        }

        JournalRead event(String id, long from, long to) {
            byId.add(id);
            List<Row> found = new ArrayList<>();
            for (Row r : rows) {
                if (r.id().equals(id) && time(r) >= from && time(r) <= to) {
                    rowsHandedOver++;
                    found.add(r);
                }
            }
            return new JournalRead(from, found, new HashMap<>(), false);
        }

        AlarmPeriods.Journal window() {
            return (from, to) -> read(null, from, to);
        }

        AlarmPeriods.Clears clears() {
            return new AlarmPeriods.Clears() {
                @Override
                public JournalRead event(String id, Map<String, com.inductiveautomation.ignition.common.QualifiedPath> s,
                        long from, long to) {
                    return FakeJournal.this.event(id, from, to);
                }

                @Override
                public JournalRead read(Set<String> events,
                        Map<String, com.inductiveautomation.ignition.common.QualifiedPath> s, long from, long to) {
                    return FakeJournal.this.read(events, from, to);
                }
            };
        }
    }

    /** The live status: these events active now. */
    private static AlarmPeriods.Status status(Row... active) {
        return sourceOf -> new JournalRead(0, List.of(active), sourceOf, false);
    }

    private static List<AlarmPeriods.Period> periods(FakeJournal j, AlarmPeriods.Status st, long start, long end,
            long now) {
        return AlarmPeriods.read(j.window(), st, j.clears(), NONE, start, end, now).periods();
    }

    // ----- the three transitions across the window read and the later read -----

    @Test
    void eachTransitionIsFoundWhereverItFallsAroundTheRange() {
        long start = 1_000_000_000_000L;
        long end = start + 8 * HOUR;
        long now = end + 10 * DAY;
        long before = start - AlarmPeriods.LOOKBACK_MS - DAY; // before the window: not read
        long in = start + HOUR; // in the window
        long later = end + 2 * DAY; // after the range: read by the later lookup
        long[][] cases = {
            // active, ack, clear: where the period is drawn (active, ack, clear)
            {in, in + 1, in + 2}, {in, in + 1, in + 2},
            {in, in + 1, later}, {in, in + 1, later},
            {in, later, later + 1}, {in, later, later + 1},
            {in, 0, later}, {in, 0, later},
            {before, in, later}, {-1, in, later},
            {before, in, in + 2}, {-1, in, in + 2},
            {before, before + 1, in + 2}, {-1, 0, in + 2},
            {before, later, later + 1}, {-1, later, later + 1},
        };
        for (boolean uuids : new boolean[] {true, false}) {
            for (int c = 0; c < cases.length; c += 2) {
                long[] at = cases[c];
                long[] drawn = cases[c + 1];
                String id = uuids ? UUID.randomUUID().toString() : "[default]Tank/Level@High@" + c;
                FakeJournal j = new FakeJournal();
                j.rows.add(row(id, at[0], 0, 0));
                j.rows.add(row(id, 0, at[1], 0));
                j.rows.add(row(id, 0, 0, at[2]));
                // (An event acknowledged only after the range, active from before the week read,
                // has nothing in the window: unknown here, as the journal holds nothing of it.)
                boolean unseen = at[0] == before && at[1] > end && at[2] > end;
                var p = periods(j, status(), start, end, now);
                String what = (uuids ? "by id " : "by window ") + java.util.Arrays.toString(at);
                if (unseen) {
                    assertTrue(p.isEmpty(), what);
                    continue;
                }
                assertEquals(1, p.size(), what);
                long from = start - AlarmPeriods.LOOKBACK_MS;
                assertEquals(drawn[0] == -1 ? from : drawn[0], p.get(0).active, what);
                assertEquals(drawn[1], p.get(0).ack, what);
                assertEquals(drawn[2], p.get(0).clear, what);
                if (uuids && at[2] > end) {
                    assertEquals(List.of(id), j.byId, what);
                }
            }
        }
    }

    @Test
    void anAlarmStillActiveFromBeforeTheWeekReadComesFromTheStatus() {
        long start = 1_000_000_000_000L;
        long end = start + 8 * HOUR;
        long active = start - AlarmPeriods.LOOKBACK_MS - DAY;
        FakeJournal j = new FakeJournal();
        j.rows.add(row("e", active, 0, 0));
        var p = periods(j, status(row("e", active, 0, 0)), start, end, end + DAY);
        assertEquals(1, p.size());
        assertEquals(active, p.get(0).active);
        assertEquals(0, p.get(0).clear);
    }

    // ----- the read budget -----

    @Test
    void theRangeIsReadInBoundedWindowsNewestFirst() {
        long start = 1_000_000_000_000L;
        long end = start + 31 * DAY;
        FakeJournal j = new FakeJournal();
        for (long t = start - AlarmPeriods.LOOKBACK_MS; t < end; t += HOUR) {
            j.rows.add(row("e" + t, t, 0, t + 1000));
        }
        AlarmPeriods.Gathered g = AlarmPeriods.gather(j.window(), status(), j.clears(), NONE, start, end, end);
        assertFalse(g.truncated());
        assertEquals(start - AlarmPeriods.LOOKBACK_MS, g.from());
        assertTrue(j.reads.size() <= AlarmPeriods.MAX_WINDOW_READS, "reads: " + j.reads.size());
        long reached = end;
        for (long[] r : j.reads) {
            assertEquals(reached, r[1], "newest first, each window ending where the one after it starts");
            assertTrue(r[1] - r[0] <= AlarmPeriods.MAX_WINDOW_MS);
            reached = r[0];
        }
        assertEquals(AlarmPeriods.FIRST_WINDOW_MS, j.reads.get(0)[1] - j.reads.get(0)[0]);
    }

    @Test
    void aChatteringAlarmNeverHasMoreThanOneWindowLoadedAndTheNewestAreKept() {
        // An alarm each second for 20 hours: more rows than are kept. The journal answers oldest
        // first, so a cut keeps a window's oldest rows; the windows read are newest first.
        long start = 1_000_000_000_000L;
        long end = start + 20 * HOUR;
        FakeJournal j = new FakeJournal();
        for (long t = start; t < end; t += 1000) {
            j.rows.add(row("e" + t, t, 0, t + 500));
        }
        AlarmPeriods.Result r = AlarmPeriods.read(j.window(), status(), j.clears(), NONE, start, end, end);
        assertTrue(r.truncated());
        assertEquals(AlarmPeriods.MAX_EVENTS, r.periods().size());
        // (The newest alarm of the range is the last one kept: never the cut's own end.)
        assertEquals(end - 1000, r.periods().get(r.periods().size() - 1).active);
        // No window held more than one read's rows, and the rows handed over stay near the budget.
        for (long[] w : j.reads) {
            assertTrue(w[1] - w[0] <= 2 * HOUR, "window " + (w[1] - w[0]));
        }
        assertTrue(j.rowsHandedOver <= AlarmPeriods.MAX_ROWS + 2 * 7_200 + 2, "rows " + j.rowsHandedOver);
    }

    @Test
    void aWindowCutAtTheRowLimitIsReadAgainAtHalfItsLength() {
        long end = 1_000_000_000_000L;
        long from = end - 2 * HOUR;
        // 60,000 rows in the last hour: the first window (an hour) is cut, its later half read.
        FakeJournal j = new FakeJournal();
        for (int i = 0; i < 60_000; i++) {
            j.rows.add(row("e" + i, end - HOUR + i * 60L, 0, 0));
        }
        JournalRead r = AlarmPeriods.windows(j.window(), NONE, from, end);
        assertEquals(end - HOUR / 2, j.reads.get(1)[0]);
        assertEquals(end, j.reads.get(1)[1]);
        assertTrue(r.rows().size() <= AlarmPeriods.MAX_ROWS);
        assertTrue(r.truncated());
    }

    @Test
    void alarmsChatteringAfterAPastRangeNeverTakeTheRangesOwnAlarmsPlace() {
        long start = 1_000_000_000_000L;
        long end = start + HOUR;
        long now = end + 10 * DAY;
        for (boolean uuids : new boolean[] {true, false}) {
            String quiet = uuids ? UUID.randomUUID().toString() : "quiet";
            String spans = uuids ? UUID.randomUUID().toString() : "spans";
            FakeJournal j = new FakeJournal();
            // A quiet hour: one alarm, active and cleared in it; another active in it, cleared 3 days on.
            j.rows.add(row(quiet, start + 600_000, 0, 0));
            j.rows.add(row(quiet, 0, 0, start + 1_200_000));
            j.rows.add(row(spans, start + 1_800_000, 0, 0));
            // Then an alarm on the same tag chattering 60,000 times over the next 3 days ...
            for (int i = 0; i < 60_000; i++) {
                j.rows.add(row("c" + i, end + 1 + i * 4_000L, 0, 0));
            }
            // ... and the clear of the one spanning the range among them, at the end of it.
            j.rows.add(row(spans, 0, 0, end + 3 * DAY));
            AlarmPeriods.Gathered g = AlarmPeriods.gather(j.window(), status(), j.clears(), NONE, start, end, now);
            var periods = AlarmPeriods.assemble(g.rows(), g.activeNow(), start, end, g.from());
            assertEquals(2, periods.size(), periods.toString());
            assertEquals(start + 600_000, periods.get(0).active);
            assertEquals(start + 1_200_000, periods.get(0).clear);
            assertEquals(start + 1_800_000, periods.get(1).active);
            assertEquals(end + 3 * DAY, periods.get(1).clear);
            // (The range's own windows end at its end; the later clear is found whatever the chatter.)
            assertEquals(end, j.reads.get(0)[1], "the window ends at the range's end");
            assertFalse(g.truncated());
            if (uuids) {
                // Asked for by its id: none of the chatter is handed over.
                assertEquals(List.of(spans), j.byId);
                assertTrue(j.rowsHandedOver < 10, "rows " + j.rowsHandedOver);
            } else {
                assertTrue(j.reads.size() <= AlarmPeriods.MAX_WINDOW_READS + AlarmPeriods.MAX_LATER_READS);
                for (long[] w : j.reads) {
                    assertTrue(w[1] - w[0] <= AlarmPeriods.MAX_WINDOW_MS);
                }
            }
        }
    }

    @Test
    void laterClearsAreReadEarliestFirstAndSayWhenTheyRanOut() {
        long end = 1_000_000_000_000L;
        FakeJournal j = new FakeJournal();
        for (int i = 0; i < 200_000; i++) {
            j.rows.add(row("c" + i, end + 1 + i * 1_000L, 0, 0));
        }
        // (Never cleared within reach: the reads run out, and the answer says it is cut.)
        JournalRead r = AlarmPeriods.clearsAfter(j.clears(), NONE, Set.of("lost"), new HashMap<>(), end,
            end + 90 * DAY);
        assertTrue(r.truncated());
        assertEquals(AlarmPeriods.MAX_LATER_READS, j.reads.size());
        long reached = end;
        for (long[] w : j.reads) {
            assertTrue(w[0] >= reached, "earliest first");
            reached = w[0];
        }
        // A clear found ends the reads at once.
        FakeJournal k = new FakeJournal();
        k.rows.add(row("e", 0, 0, end + 5_000));
        JournalRead found = AlarmPeriods.clearsAfter(k.clears(), NONE, Set.of("e"), new HashMap<>(), end,
            end + 90 * DAY);
        assertFalse(found.truncated());
        assertEquals(1, k.reads.size());
        assertEquals(end + 5_000, found.rows().get(0).clear());
    }

    @Test
    void moreOpenEventsThanAreAskedForByIdAreReadByWindow() {
        long end = 1_000_000_000_000L;
        FakeJournal j = new FakeJournal();
        Set<String> open = new java.util.LinkedHashSet<>();
        for (int i = 0; i <= AlarmPeriods.MAX_EVENT_READS; i++) {
            String id = UUID.randomUUID().toString();
            open.add(id);
            j.rows.add(row(id, 0, 0, end + (i + 1) * 60_000L));
        }
        JournalRead r = AlarmPeriods.clearsAfter(j.clears(), NONE, open, new HashMap<>(), end, end + 90 * DAY);
        assertTrue(j.byId.isEmpty());
        assertEquals(1, j.reads.size());
        assertEquals(open.size(), r.rows().size());
        assertFalse(r.truncated());
        // As many as are asked for by id: no window read at all.
        FakeJournal k = new FakeJournal();
        Set<String> few = Set.copyOf(new ArrayList<>(open).subList(0, AlarmPeriods.MAX_EVENT_READS));
        k.rows.addAll(j.rows);
        AlarmPeriods.clearsAfter(k.clears(), NONE, few, new HashMap<>(), end, end + 90 * DAY);
        assertEquals(AlarmPeriods.MAX_EVENT_READS, k.byId.size());
        assertTrue(k.reads.isEmpty());
    }

    @Test
    void noReadStartsPastTheDeadline() {
        long start = 1_000_000_000_000L;
        long end = start + 8 * HOUR;
        FakeJournal j = new FakeJournal();
        j.rows.add(row("e", start, 0, 0));
        int[] checks = {0};
        AlarmPeriods.Deadline due = () -> {
            if (++checks[0] > 3) {
                throw new IllegalStateException("past the deadline");
            }
        };
        assertThrows(IllegalStateException.class,
            () -> AlarmPeriods.gather(j.window(), status(), j.clears(), due, start, end, end + DAY));
        assertEquals(3, j.reads.size());
        // Every read, the status's and the later clears' too, is preceded by a check.
        int[] asked = {0};
        int[] reads = {0};
        AlarmPeriods.Deadline count = () -> asked[0]++;
        FakeJournal k = new FakeJournal();
        k.rows.add(row(UUID.randomUUID().toString(), start, 0, 0));
        AlarmPeriods.gather((f, t) -> {
            reads[0]++;
            return k.read(null, f, t);
        }, sourceOf -> {
            reads[0]++;
            return new JournalRead(0, List.of(), sourceOf, false);
        }, new AlarmPeriods.Clears() {
            @Override
            public JournalRead event(String id, Map<String, com.inductiveautomation.ignition.common.QualifiedPath> s,
                    long from, long to) {
                reads[0]++;
                return k.event(id, from, to);
            }

            @Override
            public JournalRead read(Set<String> events,
                    Map<String, com.inductiveautomation.ignition.common.QualifiedPath> s, long from, long to) {
                reads[0]++;
                return k.read(events, from, to);
            }
        }, count, start, end, end + DAY);
        assertEquals(reads[0], asked[0]);
        assertEquals(1, k.byId.size());
    }
}
