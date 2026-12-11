package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.GOOD;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.H;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.M;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.Kind;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.StoreRate;

/**
 * How many historian reads a pen's line takes ({@link HistoryService#read}): the value before the range
 * read with a raw range, no count first for a pen that surely has too many points, and the same
 * series either way.
 */
class PenReadsTest {

    /** 2026-11-30 00:00 UTC. */
    private static final long DAY = 1_764_460_800_000L;
    private static final TagRef TAG = new TagRef("default", List.of("Line1", "Flow"));

    private static HistoryService.Read read(AggregatingHistorian h, long from, long to, int rawLimit, long gapAfter,
            boolean wasAggregated) throws Exception {
        return new HistoryService(h.manager()).read(TAG, from, to, rawLimit, 24, false, gapAfter, h.type(), wasAggregated);
    }

    @Test
    void aRawPenIsCountedAndReadOnceWithTheValueBeforeItsRangeInTheSameRead() throws Exception {
        for (Kind kind : Kind.values()) {
            AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD);
            long from = DAY + H + 30_000;
            HistoryService.Read r = read(h, from, DAY + 2 * H + 30_000, 1000, 0, false);
            Series s = r.series();
            assertEquals(Series.Mode.RAW, s.mode());
            // (The value stored 30 s before the range, held into it, from the read of the range.)
            assertEquals(DAY + H, s.time(0), kind.name());
            assertEquals(DAY + 2 * H, s.time(s.size() - 1));
            assertEquals(DAY + 2 * H, r.storedAt(), "the last value up to the end, from the same read");
            assertEquals(DAY + 2 * H, s.storedUntil());
            assertEquals(1, h.countReads.size(), "the count before the read");
            assertEquals(1, h.rawReads.size(), "one raw read: the range and the minute before it");
            assertEquals(from - HistoryService.NEAR_MS, h.rawReads.get(0)[0]);
            assertTrue(h.aggregateReads.isEmpty());
        }
    }

    @Test
    void aValueBeforeTheRangeOlderThanAMinuteIsSearchedFromThereBack() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, 10 * M, 4, GOOD);
        long from = DAY + H + 5 * M;
        HistoryService.Read r = read(h, from, DAY + 2 * H, 1000, 0, false);
        assertEquals(DAY + H, r.series().time(0));
        assertEquals(DAY + 2 * H, r.storedAt());
        // (The range with its minute before, then the hour before that: the minute is not read twice.)
        assertEquals(2, h.rawReads.size());
        assertEquals(from - H, h.rawReads.get(1)[0]);
        assertEquals(from - HistoryService.NEAR_MS - 1, h.rawReads.get(1)[1]);
    }

    @Test
    void aRangeWithNothingStoredHoldsTheValueBeforeItAndSaysSo() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).add(DAY, 4, GOOD).add(DAY + 5 * H, 5, GOOD);
        HistoryService.Read r = read(h, DAY + H, DAY + 2 * H, 1000, 0, false);
        assertEquals(1, r.series().size());
        assertEquals(DAY, r.series().time(0));
        assertEquals(DAY, r.storedAt(), "what the historian holds up to the end: the value before the range");
    }

    @Test
    void aPenThatStoresTooOftenForRawIsReadAggregatedWithNoCountFirstAndDrawsTheSame() throws Exception {
        for (Kind kind : Kind.values()) {
            AggregatingHistorian guessed = new AggregatingHistorian(kind).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
            AggregatingHistorian counted = new AggregatingHistorian(kind).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
            long gapAfter = StoreRate.gapAfter(10_000);
            assertTrue(HistoryService.likelyMore(DAY + H, DAY + 25 * H, 1000, gapAfter, false));
            HistoryService.Read fast = read(guessed, DAY + H, DAY + 25 * H, 1000, gapAfter, false);
            HistoryService.Read slow = read(counted, DAY + H, DAY + 25 * H, 1000, 0, false);
            assertEquals(Series.Mode.AGGREGATED, fast.series().mode(), kind.name());
            assertEquals(slow.series().toJson(), fast.series().toJson(), kind.name());
            assertEquals(slow.storedAt(), fast.storedAt());
            assertEquals(0, guessed.countReads.size(), kind.name() + ": the slices' counts decided");
            assertEquals(1, counted.countReads.size() - guessed.countReads.size());
            assertEquals(1, guessed.aggregateReads.size());
        }
    }

    @Test
    void aPenGuessedTooLargeThatIsNotIsReadRawAfterAllWithNoCountFirst() throws Exception {
        // (Its last read was aggregated, over a range with more values than this one has.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD);
        HistoryService.Read r = read(h, DAY + H, DAY + 2 * H, 1000, 0, true);
        assertEquals(Series.Mode.RAW, r.series().mode());
        assertEquals(61, r.series().size());
        assertEquals(0, h.countReads.size(), "every slice counted at most rawLimit");
        assertEquals(1, h.aggregateReads.size());
    }

    @Test
    void onlyAPenWithAStoreRateOrAnAggregatedLastReadIsGuessedTooLarge() {
        assertFalse(HistoryService.likelyMore(0, 24 * H, 1000, 0, false), "no store rate: counted");
        assertFalse(HistoryService.likelyMore(0, H, 1000, StoreRate.gapAfter(10_000), false), "360 values an hour");
        assertTrue(HistoryService.likelyMore(0, 24 * H, 1000, StoreRate.gapAfter(10_000), false));
        assertTrue(HistoryService.likelyMore(0, H, 1000, 0, true));
    }
}
