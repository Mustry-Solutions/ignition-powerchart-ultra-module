package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.GOOD;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.H;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.M;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;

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
            // (The TimescaleDB historian gives the value before as a bounding value of the range.)
            AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD);
            long from = DAY + H + 30_000;
            HistoryService.Read r = read(h, from, DAY + 2 * H + 30_000, 1000, 0, false);
            Series s = r.series();
            assertEquals(Series.Mode.RAW, s.mode());
            // (The value stored 30 s before the range, held into it, from the read of the range.)
            assertEquals(DAY + H, s.time(0), kind.name());
            // (And the one after it where the historian gives bounding values, as the range read alone had.)
            assertEquals(kind == Kind.CORE ? DAY + 2 * H : DAY + 2 * H + M, s.time(s.size() - 1));
            assertEquals(DAY + 2 * H, r.storedAt(), "the last value up to the end, from the same read");
            assertEquals(DAY + 2 * H, s.storedUntil());
            assertEquals(1, h.countReads.size(), "the count before the read");
            assertEquals(1, h.rawReads.size(), "one raw read: the range, on the Core historian the minute before it");
            assertEquals(kind == Kind.CORE ? from - HistoryService.NEAR_MS : from, h.rawReads.get(0)[0]);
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
        for (Kind kind : Kind.values()) {
            AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD);
            if (kind == Kind.TIMESCALEDB) {
                h.boundingValues();
            }
            HistoryService.Read r = read(h, DAY + H, DAY + 2 * H, 1000, 0, true);
            assertEquals(Series.Mode.RAW, r.series().mode(), kind.name());
            // (With the TimescaleDB historian's bounding values on either side, as read alone.)
            assertEquals(kind == Kind.TIMESCALEDB ? 63 : 61, r.series().size(), kind.name());
            assertEquals(0, h.countReads.size(), kind.name() + ": every slice counted at most rawLimit");
            assertEquals(1, h.aggregateReads.size());
        }
    }

    @Test
    void aGuessWhoseSliceCountsAreNotAllUsableIsCounted() throws Exception {
        // (Ignition 2027's Core historian marks the Count of a slice of only bad values Bad_Failure.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).ignition2027().every(DAY, DAY + 3 * H, M, 4, GOOD)
            .add(DAY + H + 30 * M + 1_000, 9, AggregatingHistorian.BAD);
        // (A slice of 2.5 minutes holding that bad value alone.)
        h.samples.removeIf(x -> x.t() >= DAY + H + 30 * M && x.t() < DAY + H + 33 * M && x.q() != AggregatingHistorian.BAD);
        HistoryService.Read r = read(h, DAY + H, DAY + 2 * H, 1000, 0, true);
        assertEquals(Series.Mode.RAW, r.series().mode());
        assertEquals(1, h.countReads.size(), "counted, as without the guess");
    }

    @Test
    void aDiscretePenIsNeverGuessedAndAValueAtTheStartNeedsNoValueBeforeIt() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD);
        HistoryService.Read r = new HistoryService(h.manager()).read(TAG, DAY + H, DAY + 2 * H, 1000, 24, true, 0, h.type(), true);
        assertEquals(1, h.countReads.size());
        assertTrue(h.aggregateReads.isEmpty());
        assertEquals(DAY + H, r.series().time(0), "the value at the start, kept as the range's");
        assertEquals(61, r.series().size());
        assertEquals(1, h.rawReads.size());
    }

    @Test
    void aGuessReadsWhatTheCountWouldHaveWhereTheEdgeSlicesHoldMoreThanTheRange() throws Exception {
        // (90 values in the range, one at its very end, 40 more in the 2 minutes before it, part of the
        // slice its start falls in on either historian: every slice holds more than 100, those inside
        // fewer. Counted, it is raw.)
        for (Kind kind : Kind.values()) {
            long from = DAY + H + 150_000;
            long to = DAY + 4 * H;
            AggregatingHistorian guessed = new AggregatingHistorian(kind);
            AggregatingHistorian counted = new AggregatingHistorian(kind);
            for (AggregatingHistorian h : List.of(guessed, counted)) {
                h.every(from - 120_000, from, 3_000, 2, GOOD);
                h.every(from, to, (to - from) / 89, 4, GOOD);
                h.add(to, 5, GOOD);
            }
            HistoryService.Read fast = read(guessed, from, to, 100, 0, true);
            HistoryService.Read slow = read(counted, from, to, 100, 0, false);
            assertEquals(Series.Mode.RAW, slow.series().mode(), kind.name());
            assertEquals(slow.series().toJson(), fast.series().toJson(), kind.name());
            assertEquals(slow.storedAt(), fast.storedAt());
            assertEquals(to, fast.storedAt());
        }
    }

    @Test
    void aBoundingValueBeforeTheReadTakesItsPlaceWithinTheLimitAndTheMinuteBeforeTheRangeDoesNot() {
        long from = 100_000;
        long readFrom = from - HistoryService.NEAR_MS;
        // (A historian that gives the bounding value before the read: as when the range was read alone.)
        HistoryService.TallWriter bounded = new HistoryService.TallWriter(new Series(Series.Mode.RAW), 5, from, readFrom);
        bounded.point(readFrom - 1, 1.0, GOOD);
        for (int i = 0; i < 5; i++) {
            bounded.point(from + i, 1.0, GOOD);
        }
        assertTrue(bounded.limited);
        // (Values of the minute before the range: none of the range's, only the last kept.)
        Series out = new Series(Series.Mode.RAW);
        HistoryService.TallWriter near = new HistoryService.TallWriter(out, 5, from, readFrom);
        near.point(from - 2_000, 1.0, GOOD);
        near.point(from - 1_000, 2.0, GOOD);
        for (int i = 0; i < 5; i++) {
            near.point(from + i, 1.0, GOOD);
        }
        assertFalse(near.limited);
        // (A historian that gives bounding values reads the range alone: each before it is one.)
        HistoryService.TallWriter bounds = new HistoryService.TallWriter(new Series(Series.Mode.RAW), 5, from, from);
        bounds.point(from - 1_000, 2.0, GOOD);
        for (int i = 0; i < 5; i++) {
            bounds.point(from + i, 1.0, GOOD);
        }
        assertTrue(bounds.limited);
        // (Past the limit, values before the read are read through, never kept.)
        HistoryService.TallWriter many = new HistoryService.TallWriter(new Series(Series.Mode.RAW), 5, from, readFrom);
        for (int i = 0; i < 1000; i++) {
            many.point(readFrom - 1000 + i, 1.0, GOOD);
        }
        assertTrue(many.limited);
        assertEquals(5, many.bounds.size());
        // (A bounding value before the read and values of the time before the range: the nearer kept after it.)
        Series range = new Series(Series.Mode.RAW);
        HistoryService.TallWriter both = new HistoryService.TallWriter(range, 5, from, readFrom);
        both.point(from, 3.0, GOOD);
        both.point(readFrom - 1_000, 1.0, GOOD);
        both.point(from - 1_000, 2.0, GOOD);
        Series drawn = both.withBounds(range);
        assertEquals(List.of(readFrom - 1_000, from - 1_000, from), List.of(drawn.time(0), drawn.time(1), drawn.time(2)));
        assertEquals(5, out.size());
        assertEquals(from - 1_000, near.before.t());
    }

    @Test
    void onlyAPenWithAStoreRateOrAnAggregatedLastReadIsGuessedTooLarge() {
        assertFalse(HistoryService.likelyMore(0, 24 * H, 1000, 0, false), "no store rate: counted");
        assertFalse(HistoryService.likelyMore(0, H, 1000, StoreRate.gapAfter(10_000), false), "360 values an hour");
        assertTrue(HistoryService.likelyMore(0, 24 * H, 1000, StoreRate.gapAfter(10_000), false));
        assertTrue(HistoryService.likelyMore(0, H, 1000, 0, true));
    }

    /** The series of a pen read with and without the browser's guess, which must be the same. */
    private static void assertSameWithTheGuess(java.util.function.Supplier<AggregatingHistorian> data, long from, long to,
            int rawLimit, int buckets, boolean apart, String what) throws Exception {
        assertSameWithTheGuess(data, data, from, to, rawLimit, buckets, apart, what);
    }

    /** As above, the counted read from {@code countedData}, the guessed one from {@code guessedData}. */
    private static void assertSameWithTheGuess(java.util.function.Supplier<AggregatingHistorian> countedData,
            java.util.function.Supplier<AggregatingHistorian> guessedData, long from, long to, int rawLimit, int buckets,
            boolean apart, String what) throws Exception {
        AggregatingHistorian a = countedData.get();
        AggregatingHistorian b = guessedData.get();
        if (apart) {
            a.shuffled();
            b.shuffled();
        }
        HistoryService.Read counted = new HistoryService(a.manager()).aggregatesApart(apart)
            .read(TAG, from, to, rawLimit, buckets, false, 0, a.type(), false);
        HistoryService.Read guessed = new HistoryService(b.manager()).aggregatesApart(apart)
            .read(TAG, from, to, rawLimit, buckets, false, 0, b.type(), true);
        Series c = counted.series();
        Series g = guessed.series();
        assertEquals(c.toJson(), g.toJson(), what);
        assertEquals(c.mode(), g.mode(), what);
        assertEquals(counted.bucketed(), guessed.bucketed(), what);
        assertEquals(counted.storedAt(), guessed.storedAt(), what);
        assertEquals(c.size(), g.size(), what);
        for (int i = 0; i < c.size(); i++) {
            assertEquals(c.time(i), g.time(i), what + " time " + i);
            assertEquals(c.value(i), g.value(i), what + " value " + i);
            assertEquals(c.quality(i), g.quality(i), what + " quality " + i);
        }
    }

    @Test
    void aGuessDrawsWhatTheCountDrawsWithAValueStoredAtTheEndOnTheSlicesGrid() throws Exception {
        // (A value a minute, the range's end on the slices' grid: the Core historian's count has
        // the value at the end, which no slice holds.)
        for (Kind kind : Kind.values()) {
            for (boolean apart : new boolean[] {false, true}) {
                for (int rawLimit = 58; rawLimit <= 63; rawLimit++) {
                    assertSameWithTheGuess(() -> new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD),
                        DAY + H, DAY + 2 * H, rawLimit, 24, apart, kind + " apart " + apart + " rawLimit " + rawLimit);
                }
            }
        }
    }

    @Test
    void aGuessDrawsWhatTheCountDrawsWithAValueStoredAtTheEndInsideTheLastSlice() throws Exception {
        // (Slices of 10 minutes, the last ending a millisecond after the range, with a value at
        // its end: inside the slices, left out by the TimescaleDB historian's count.)
        for (Kind kind : Kind.values()) {
            for (boolean apart : new boolean[] {false, true}) {
                for (int rawLimit = 58; rawLimit <= 63; rawLimit++) {
                    assertSameWithTheGuess(() -> new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD)
                        .add(DAY + 2 * H - 1, 5, GOOD), DAY + H, DAY + 2 * H - 1, rawLimit, 6, apart,
                        kind + " apart " + apart + " rawLimit " + rawLimit);
                }
            }
        }
    }

    @Test
    void aGuessDrawsWhatTheCountDrawsWithAValueStoredAtAnyEnd() throws Exception {
        // (A value a minute and one at the range's end, on the slices' grid or not, inside a
        // slice or on its edge: neither historian's count has the value at the end.)
        for (Kind kind : Kind.values()) {
            for (boolean apart : new boolean[] {false, true}) {
                for (int buckets : new int[] {6, 24, 60}) {
                    for (long off : new long[] {-30_000, -1, 0, 1, 30_000}) {
                        long to = DAY + 2 * H + off;
                        for (int rawLimit = 58; rawLimit <= 63; rawLimit++) {
                            assertSameWithTheGuess(() -> {
                                AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD);
                                return to % M == 0 ? h : h.add(to, 5, GOOD);
                            }, DAY + H, to, rawLimit, buckets, apart,
                                kind + " apart " + apart + " buckets " + buckets + " end " + off + " rawLimit " + rawLimit);
                        }
                    }
                }
            }
        }
    }

    @Test
    void aBoundingValueGivenAfterTheRowsStillTakesItsRoom() throws Exception {
        // (101 values in the range, its end's among them, which the count leaves out: with both
        // bounding values the read holds three more than allowed, whichever order they come in.)
        for (Kind kind : Kind.values()) {
            for (HistorianType type : new HistorianType[] {HistorianType.UNKNOWN, kind == Kind.CORE ? HistorianType.CORE
                    : HistorianType.TIMESCALEDB}) {
                Series first = new HistoryService(new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD)
                    .boundingValues().manager()).read(TAG, DAY + H, DAY + H + 100 * M, 100, 24, false, 0, type, false).series();
                Series last = new HistoryService(new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD)
                    .boundingValuesLast().manager()).read(TAG, DAY + H, DAY + H + 100 * M, 100, 24, false, 0, type, false).series();
                assertNotEquals(Series.Mode.RAW, last.mode(), kind + " " + type);
                assertEquals(first.toJson(), last.toJson(), kind + " " + type);
            }
        }
    }

    @Test
    void everyBoundingValueBeforeTheRangeTakesItsRoom() throws Exception {
        // (101 values in the range, its end's among them, none after it: with one bounding value
        // before it the read holds the two more a raw read takes, with two of them three more.)
        for (HistorianType type : new HistorianType[] {HistorianType.UNKNOWN, HistorianType.TIMESCALEDB}) {
            Series one = new HistoryService(new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + H + 100 * M + 1, M, 4, GOOD)
                .boundingValues().manager()).read(TAG, DAY + H, DAY + H + 100 * M, 100, 24, false, 0, type, false).series();
            Series two = new HistoryService(new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + H + 100 * M + 1, M, 4, GOOD)
                .boundingValuesTwice().manager()).read(TAG, DAY + H, DAY + H + 100 * M, 100, 24, false, 0, type, false).series();
            assertEquals(Series.Mode.RAW, one.mode(), type.toString());
            assertNotEquals(Series.Mode.RAW, two.mode(), type.toString());
        }
    }

    @Test
    void aGuessWhoseSimpleMeanFailsCountsOnlyTheReadOfTheAverage() throws Exception {
        // (60 values in the hour, under the raw limit: the rows the failed read wrote first are not
        // counted again beside the average's, so it is read raw as the count would have it.)
        for (Kind kind : Kind.values()) {
            AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD).failingSimpleMeanAfter(20);
            Series s = read(h, DAY + H, DAY + 2 * H, 100, 0, true).series();
            assertEquals(List.of(AggregationMode.SimpleAverage, AggregationMode.Average), h.means, kind.toString());
            assertEquals(Series.Mode.RAW, s.mode(), kind.toString());
        }
    }

    @Test
    void aGuessCountedAfterItsAggregatesReadsThemAgainWithWhatWasStoredMeanwhile() throws Exception {
        // (61 values in the hour, about the raw limit: its slices' counts leave it to the count, and
        // 50 more, stored meanwhile, make the count keep the aggregates, read again with them.)
        for (Kind kind : Kind.values()) {
            AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD)
                .afterFirstAggregateRead(a -> a.every(DAY + H + 30_000, DAY + H + 50 * M, M, 1000, GOOD));
            Series s = read(h, DAY + H, DAY + 2 * H, 60, 0, true).series();
            assertNotEquals(Series.Mode.RAW, s.mode(), kind.toString());
            double max = Double.NEGATIVE_INFINITY;
            for (int i = 0; i < s.size(); i++) {
                Double hi = s.max(i);
                max = Math.max(max, hi == null ? Double.NEGATIVE_INFINITY : hi);
            }
            assertEquals(1000.0, max, kind.toString());
        }
    }

    @Test
    void aRangeWhoseMinuteBeforeWillNotReadIsReadAlone() throws Exception {
        // (A value on the range's start: the range alone needs nothing before it, as before.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD)
            .failingRawReadsBefore(DAY + H);
        Series s = read(h, DAY + H, DAY + 2 * H, 1000, 0, false).series();
        assertEquals(Series.Mode.RAW, s.mode());
        assertEquals(DAY + H, s.time(0));
        assertEquals(61, s.size());
        assertTrue(h.rawReads.stream().anyMatch(x -> x[0] == DAY + H && x[1] == DAY + 2 * H), "the range alone");
    }

    @Test
    void everyBoundingValueBeforeTheRangeIsKept() throws Exception {
        // (As the range read alone kept them: a calculation over the points before it, a moving
        // average, sees each of them.)
        for (HistorianType type : new HistorianType[] {HistorianType.UNKNOWN, HistorianType.TIMESCALEDB}) {
            Series s = new HistoryService(new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + H + 50 * M + 1, M, 4, GOOD)
                .boundingValuesTwice().manager()).read(TAG, DAY + H, DAY + H + 50 * M, 100, 24, false, 0, type, false).series();
            assertEquals(Series.Mode.RAW, s.mode(), type.toString());
            int before = 0;
            for (int i = 0; i < s.size(); i++) {
                before += s.time(i) < DAY + H ? 1 : 0;
            }
            assertEquals(2, before, type.toString());
            assertEquals(DAY + H, s.time(2), type.toString());
        }
    }

    @Test
    void anAggregatedLineWhoseValueBeforeFailsThisTimeIsBucketed() throws Exception {
        // (The TimescaleDB historian gives no row for the empty slices at the start, so the value
        // before the range is looked up; that read fails once, as the old read fell back.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).add(DAY + H - 10 * M, 3, GOOD)
            .every(DAY + H + 30 * M, DAY + 2 * H, 10_000, 4, GOOD).failingRawReadsBy(DAY + H, 1);
        HistoryService.Read r = read(h, DAY + H, DAY + 2 * H, 50, 0, false);
        assertTrue(r.bucketed());
        assertEquals(DAY + H - 10 * M, r.series().time(0), "the value before, read again");
    }

    @Test
    void aGuessDrawsWhatTheCountDrawsWhenTheAggregatesFail() throws Exception {
        for (Kind kind : Kind.values()) {
            for (int rawLimit : new int[] {30, 100}) {
                assertSameWithTheGuess(() -> new AggregatingHistorian(kind).every(DAY, DAY + 3 * H, M, 4, GOOD)
                    .failingAggregateReads(), DAY + H, DAY + 2 * H, rawLimit, 24, false, kind + " rawLimit " + rawLimit);
            }
        }
    }

    @Test
    void aGuessDrawsWhatTheCountDrawsWhereASliceHasNoCountRow() throws Exception {
        // (Each aggregate read on its own, before 8.3.3: a time without a Count row is left out.)
        for (int rawLimit = 56; rawLimit <= 63; rawLimit++) {
            assertSameWithTheGuess(() -> new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD)
                .withhold("count", DAY + H + 30 * M), DAY + H, DAY + 2 * H, rawLimit, 24, true, "rawLimit " + rawLimit);
        }
    }

    @Test
    void aGuessWhoseAggregatesFailOnceReadsThemAgainOnceCounted() throws Exception {
        // (Its mean and the average after it fail, then the historian answers again.)
        assertSameWithTheGuess(() -> new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD),
            () -> new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD).failingAggregateReads(2),
            DAY + H, DAY + 2 * H, 30, 24, false, "after two failed reads");
    }

    @Test
    void aBoundingValueInTheMinuteBeforeTheRangeTakesItsPlaceWithinTheLimitWhereTheHistorianGivesThem() throws Exception {
        // (The TimescaleDB historian counts no bad value: 10 good and 2 bad in the range, one 30 s
        // before it and none before that. Read alone, that one was the range's bounding value.)
        java.util.function.IntFunction<AggregatingHistorian> data = bad -> {
            AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).boundingValues().add(DAY + H - 30_000, 1, GOOD);
            for (int i = 1; i <= 10; i++) {
                h.add(DAY + H + i * M, i, GOOD);
            }
            for (int i = 1; i <= bad; i++) {
                h.add(DAY + H + (10 + i) * M, 0, AggregatingHistorian.BAD);
            }
            return h;
        };
        assertEquals(Series.Mode.AGGREGATED, read(data.apply(2), DAY + H, DAY + H + 20 * M, 10, 0, false).series().mode());
        assertEquals(Series.Mode.RAW, read(data.apply(1), DAY + H, DAY + H + 20 * M, 10, 0, false).series().mode());
    }

    @Test
    void aGuessDrawsWhatTheCountDrawsWhenTheCountFails() throws Exception {
        // (102 values, all in slices of 4 minutes wholly inside the range: a raw read takes up to
        // two more than rawLimit when it cannot count.)
        for (int rawLimit = 97; rawLimit <= 104; rawLimit++) {
            assertSameWithTheGuess(() -> new AggregatingHistorian(Kind.CORE).every(DAY + H + M, DAY + H + 103 * M, M, 4, GOOD)
                .failingCountReads(), DAY + H, DAY + H + 104 * M, rawLimit, 26, false, "rawLimit " + rawLimit);
        }
    }

    @Test
    void aValueAtTheStartKeepsTheBoundingValueBeforeItWhereTheHistorianGivesThem() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).boundingValues()
            .add(DAY + H - 30_000, 0, AggregatingHistorian.BAD).every(DAY + H, DAY + H + 10 * M, M, 4, GOOD);
        Series s = read(h, DAY + H, DAY + H + 20 * M, 100, 0, false).series();
        assertEquals(Series.Mode.RAW, s.mode());
        assertEquals(DAY + H - 30_000, s.time(0), "as the range read alone gave it");
        assertEquals(Series.BAD, s.quality(0));
        assertEquals(DAY + H, s.time(1));
        // (On the Core historian, which gives none, the value at the start needs none before it.)
        AggregatingHistorian core = new AggregatingHistorian(Kind.CORE)
            .add(DAY + H - 30_000, 0, AggregatingHistorian.BAD).every(DAY + H, DAY + H + 10 * M, M, 4, GOOD);
        assertEquals(DAY + H, read(core, DAY + H, DAY + H + 20 * M, 100, 0, false).series().time(0));
    }

    @Test
    void whatIsStoredUpToTheEndIsSearchedForAYearBackFromTheEndOnly() throws Exception {
        long d = 86_400_000L;
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).add(DAY - 10 * d, 3, GOOD);
        HistoryService.Read r = read(h, DAY, DAY + 360 * d, 100, 0, false);
        assertEquals(DAY - 10 * d, r.series().time(0), "held into the range");
        assertEquals(0L, r.storedAt(), "more than a year before the end");
        AggregatingHistorian near = new AggregatingHistorian(Kind.CORE).add(DAY - 10 * d, 3, GOOD);
        assertEquals(DAY - 10 * d, read(near, DAY, DAY + 300 * d, 100, 0, false).storedAt());
    }

    @Test
    void aShortRangeReadsAsLongBeforeItAsItIs() throws Exception {
        // (A value every 10 ms: a 5 s range reads the 5 s before it, not the minute.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY + H - 2 * M, DAY + H + 10_000, 10, 4, GOOD);
        HistoryService.Read r = read(h, DAY + H, DAY + H + 5_000, 1000, 0, false);
        assertEquals(DAY + H - 5_000, h.rawReads.get(0)[0]);
        assertEquals(1, h.rawReads.size());
        assertEquals(DAY + H, r.series().time(0));
        assertEquals(501, r.series().size());
        assertTrue(h.rawRows.get() < 1_100, "" + h.rawRows.get());
    }

    @Test
    void aHistorianOfNoKnownTypeThatGivesBoundingValuesKeepsTheOneBeforeAValueAtTheStart() throws Exception {
        // (No historians named: its type is not read. A value before the read shows it gives them.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).boundingValues()
            .add(DAY + H - 2 * M, 1, GOOD).add(DAY + H - 30_000, 0, AggregatingHistorian.BAD)
            .every(DAY + H, DAY + H + 10 * M, M, 4, GOOD);
        Series s = new HistoryService(h.manager()).read(TAG, DAY + H, DAY + H + 20 * M, 100, 24, false, 0,
            HistorianType.UNKNOWN, false).series();
        assertEquals(DAY + H - 30_000, s.time(0));
        assertEquals(DAY + H, s.time(1));
    }

    @Test
    void aGuessTheSlicesReadRawWhoseRawReadIsTooLargeKeepsItsAggregates() throws Exception {
        // (The TimescaleDB historian counts no bad value: 900 good and 300 bad values, a raw limit of 1000.)
        java.util.function.Supplier<AggregatingHistorian> data = () -> {
            AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB);
            for (int i = 0; i < 1200; i++) {
                h.add(DAY + H + i * 3_000L, i, i % 4 == 3 ? AggregatingHistorian.BAD : GOOD);
            }
            return h;
        };
        assertSameWithTheGuess(data, DAY + H, DAY + 2 * H, 1000, 24, false, "too large raw");
        AggregatingHistorian h = data.get();
        HistoryService.Read r = read(h, DAY + H, DAY + 2 * H, 1000, 0, true);
        assertEquals(Series.Mode.AGGREGATED, r.series().mode());
        assertTrue(h.countReads.isEmpty(), "the slices' counts decided");
        // (The TimescaleDB historian gives the value before as a bounding value: the range alone.)
        assertTrue(h.rawReads.stream().anyMatch(x -> x[0] == DAY + H && x[1] == DAY + 2 * H), "read raw, given up");
        assertEquals(1, h.aggregateReads.size(), "its aggregates kept, not read again");
    }

    @Test
    void aShortRangeWithNothingInItSearchesOnFromWhereItsReadBegan() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).add(DAY + H - 30_000, 3, GOOD);
        Series s = read(h, DAY + H, DAY + H + 5_000, 1000, 0, false).series();
        assertEquals(DAY + H - 30_000, s.time(0));
        assertEquals(2, h.rawReads.size());
        assertEquals(DAY + H - 5_000, h.rawReads.get(0)[0]);
        assertEquals(DAY + H - 60_000, h.rawReads.get(1)[0]);
        assertEquals(DAY + H - 5_001, h.rawReads.get(1)[1]);
    }

    @Test
    void aHistorianOfNoKnownTypeIsCountedAndReadAsTheRangeAlone() throws Exception {
        // (Its slices, its Count and what it accepts are not known: the reads stay as they were.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD);
        HistoryService.Read r = new HistoryService(h.manager()).read(TAG, DAY + H, DAY + 2 * H, 1000, 24, false, 1_000,
            HistorianType.UNKNOWN, true);
        assertEquals(Series.Mode.RAW, r.series().mode());
        // (The range counted first, the guess not taken; and, as before, the minute before its end
        // counted before it is read for what it holds.)
        assertEquals(2, h.countReads.size(), "counted first, the guess not taken");
        assertEquals(DAY + 2 * H - HistoryService.NEAR_MS + 1, h.countReads.get(0)[0]);
        assertEquals(DAY + H, h.countReads.get(1)[0]);
        assertTrue(h.aggregateReads.isEmpty());
        assertTrue(h.rawReads.stream().anyMatch(x -> x[0] == DAY + H && x[1] == DAY + 2 * H), "the range alone");
        // (What it holds up to the end read first, before the data, as before.)
        assertEquals(DAY + 2 * H - HistoryService.NEAR_MS + 1, h.rawReads.get(0)[0], "what it holds, first");
        assertEquals(DAY + 2 * H, h.rawReads.get(0)[1]);
    }

    @Test
    void whatAHistorianOfNoKnownTypeHoldsIsReadAsBeforeWhateverItGivesAtTheEdges() throws Exception {
        // (Its value after the range stamped on the range's end, as a historian that interpolates
        // may give it: nothing was stored there.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + H + 30 * M, 10 * M, 4, GOOD)
            .add(DAY + 3 * H, 5, GOOD).boundingValuesOnEdges();
        HistoryService.Read r = new HistoryService(h.manager()).read(TAG, DAY + H, DAY + 2 * H, 1000, 24, false, 0,
            HistorianType.UNKNOWN, false);
        assertEquals(Series.Mode.RAW, r.series().mode());
        assertEquals(DAY + H + 20 * M, r.storedAt());
    }

    @Test
    void whatWasStoredBefore1970IsStoredAtItsOwnTime() throws Exception {
        // (A chart of February 1970 whose one value was stored on the last day of 1969.)
        long feb = 32 * 24 * H;
        for (Kind kind : Kind.values()) {
            AggregatingHistorian h = new AggregatingHistorian(kind).add(-24 * H, 3, GOOD);
            HistoryService.Read r = read(h, feb, feb + H, 1000, 0, false);
            assertEquals(-24 * H, r.series().time(0), kind.name());
            assertEquals(-24 * H, r.storedAt(), kind.name());
        }
    }

    @Test
    void whatIsStoredUpToTheEndIsTheLatestWhateverTheOrderOfTheRows() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).add(DAY + 2 * H - 1_000, 2, GOOD)
            .add(DAY + 2 * H - 2_000, 1, GOOD).add(DAY + H, 0, GOOD);
        assertEquals(DAY + 2 * H - 1_000, read(h, DAY + H, DAY + 2 * H, 1000, 0, false).storedAt());
    }
}
