package com.mustrysolutions.powerchartultra.gateway.overlays;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Set;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmOverlay.Row;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

class AlarmOverlayTest {

    private static final TagRef TAG = new TagRef("default", List.of("Tank", "Level"));

    private static Row row(String id, long active, long ack, long clear) {
        return new Row(id, TAG, "High", "High level", "High", 3, active, ack, clear);
    }

    @Test
    void anAlarmActiveBeforeTheRangeAndStillActiveIsShown() {
        assertTrue(AlarmOverlay.overlaps(100, 0, 500, 600));
        assertTrue(AlarmOverlay.overlaps(100, 550, 500, 600));
    }

    @Test
    void alarmsOutsideTheRangeAreNot() {
        assertFalse(AlarmOverlay.overlaps(100, 400, 500, 600));
        assertFalse(AlarmOverlay.overlaps(700, 0, 500, 600));
        assertFalse(AlarmOverlay.overlaps(0, 0, 500, 600));
    }

    @Test
    void transitionsInSeparateRowsMakeOnePeriod() {
        // Active at 100 and cleared at 150, as two journal rows: not shaded through the range.
        var p = AlarmOverlay.assemble(List.of(row("e1", 100, 0, 0), row("e1", 0, 0, 150), row("e1", 0, 160, 0)),
            Set.of(), 120, 600, 120);
        assertEquals(1, p.size());
        assertEquals(100, p.get(0).active);
        assertEquals(150, p.get(0).clear);
        assertEquals(160, p.get(0).ack);
        assertTrue(AlarmOverlay.assemble(List.of(row("e1", 100, 0, 0), row("e1", 0, 0, 150)), Set.of(), 200, 600, 200).isEmpty());
    }

    @Test
    void anUnclearedEventFromBeforeTheRangeCountsOnlyWhileActive() {
        var rows = List.of(row("old", 50, 0, 0), row("now", 60, 0, 0));
        var p = AlarmOverlay.assemble(rows, Set.of("now"), 100, 600, 100);
        assertEquals(1, p.size());
        assertEquals(60, p.get(0).active);
        // Without the status, both are kept rather than guessed away.
        assertEquals(2, AlarmOverlay.assemble(rows, null, 100, 600, 100).size());
    }

    @Test
    void anAlarmActiveFromBeforeTheJournalReadIsKeptWithItsClear() {
        // Active two weeks before the range: only its clear (inside the range) was read.
        var p = AlarmOverlay.assemble(List.of(row("old", 0, 0, 550), row("old", 0, 560, 0)), Set.of(), 500, 600, 100);
        assertEquals(1, p.size());
        assertEquals(100, p.get(0).active);
        assertEquals(550, p.get(0).clear);
        // Cleared before the range: not shown.
        assertTrue(AlarmOverlay.assemble(List.of(row("old", 0, 0, 450)), Set.of(), 500, 600, 100).isEmpty());
    }

    @Test
    void eventsWithoutAClearThatAreNoLongerActiveAreLookedUpLater() {
        var rows = List.of(row("spans", 80, 0, 0), row("done", 90, 0, 0), row("done", 0, 0, 300), row("now", 95, 0, 0),
            row("after", 700, 0, 0));
        assertEquals(Set.of("spans"), AlarmOverlay.unclosed(rows, Set.of("now"), 600));
        assertEquals(Set.of("spans", "now"), AlarmOverlay.unclosed(rows, null, 600));
    }

    @Test
    void anAlarmSpanningAPastRangeIsShownWithItsLaterClear() {
        // Active at 80, cleared at 1200 (after the range's end): active through the range.
        var p = AlarmOverlay.assemble(List.of(row("e1", 80, 0, 0), row("e1", 0, 0, 1200)), Set.of(), 100, 600, 100);
        assertEquals(1, p.size());
        assertEquals(1200, p.get(0).clear);
    }

    @Test
    void aClearedButUnacknowledgedStatusRowEndsTheJournalPeriod() {
        var p = AlarmOverlay.assemble(List.of(row("e1", 100, 0, 0), row("e1", 100, 0, 300)), Set.of(), 50, 600, 50);
        assertEquals(300, p.get(0).clear);
    }

    @Test
    void aCutKeepsTheNewestPeriods() {
        List<AlarmOverlay.Row> rows = new java.util.ArrayList<>();
        for (int i = 0; i < AlarmOverlay.MAX_EVENTS + 5; i++) {
            rows.add(row("e" + i, 1000 + i, 0, 1000 + i + 1));
        }
        var all = AlarmOverlay.assemble(rows, Set.of(), 0, 1_000_000, 0);
        var kept = AlarmOverlay.newest(all);
        assertEquals(AlarmOverlay.MAX_EVENTS, kept.size());
        assertEquals(1005, kept.get(0).active);
        assertEquals(1000 + AlarmOverlay.MAX_EVENTS + 4, kept.get(kept.size() - 1).active);
    }

    @Test
    void pastTheJournalRowsReadTheNewestPeriodsAreKeptWhateverOrderTheJournalAnswersIn() {
        // A minute of alarms each second for 20 hours: more events than one read takes, the
        // journal answering oldest first (a cut keeps the oldest rows).
        long start = 1_000_000_000_000L;
        long end = start + 20 * 3_600_000L;
        List<Row> journal = new java.util.ArrayList<>();
        for (long t = start; t < end; t += 1000) {
            journal.add(row("e" + t, t, 0, t + 500));
        }
        List<long[]> reads = new java.util.ArrayList<>();
        AlarmOverlay.Journal j = (from, to) -> {
            reads.add(new long[] {from, to});
            List<Row> found = new java.util.ArrayList<>();
            boolean cut = false;
            for (Row r : journal) {
                if (r.active() >= from && r.active() <= to) {
                    if (found.size() >= AlarmOverlay.MAX_ROWS) {
                        cut = true;
                        break;
                    }
                    found.add(r);
                }
            }
            return new AlarmOverlay.JournalRead(from, found, java.util.Map.of(), cut);
        };
        AlarmOverlay.JournalRead read = AlarmOverlay.newest(j, start - AlarmOverlay.LOOKBACK_MS, end);
        assertTrue(read.truncated());
        assertTrue(reads.size() > 1);
        var kept = AlarmOverlay.newest(AlarmOverlay.assemble(read.rows(), Set.of(), start, end, read.from()));
        assertEquals(AlarmOverlay.MAX_EVENTS, kept.size());
        // (The newest alarm of the range is the last one kept: never the cut's own end.)
        assertEquals(end - 1000, kept.get(kept.size() - 1).active);
        // A window that fits is read once, whole.
        reads.clear();
        AlarmOverlay.JournalRead whole = AlarmOverlay.newest(j, end - 3_600_000L, end);
        assertFalse(whole.truncated());
        assertEquals(1, reads.size());
        assertEquals(3600, whole.rows().size());
    }
}
