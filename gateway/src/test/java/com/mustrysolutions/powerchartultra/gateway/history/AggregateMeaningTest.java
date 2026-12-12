package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.BAD;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.GOOD;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.GOOD_UNSPECIFIED;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.H;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.M;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.ZoneId;
import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.Version;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.Kind;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * What a historian's aggregates mean (see {@link HistorianType}), for lines and bars alike, on
 * historians that aggregate as the TimescaleDB and the Core historian do: a zero count, the Count
 * beside a Sum, and the rows a raw read really gets.
 */
class AggregateMeaningTest {

    /** 2026-11-30 00:00 UTC. */
    private static final long DAY = 1_764_460_800_000L;
    private static final TagRef TAG = new TagRef("default", List.of("Line1", "Flow"));

    private static Series line(AggregatingHistorian h, long from, long to, int slices) throws Exception {
        return new HistoryService(h.manager()).readAggregated(TAG, from, to, slices, h.type());
    }

    // ----- lines -----

    /** A line read of [DAY, DAY + 10 h] in 10 slices of an hour, as a chart reads it (more values than drawn raw). */
    private static Series tenHours(AggregatingHistorian h) throws Exception {
        return new HistoryService(h.manager()).read(TAG, DAY, DAY + 10 * H, 50, 10, false, 0, h.type()).series();
    }

    @Test
    void aRangeEndingDuringAFaultStoredAfterAGoodValueEndsOnBadAtTheFault() throws Exception {
        // (Ignition 2027's Core historian: the last slice's one stored value is the fault's bad
        // sample after a good value held into it, its aggregates marked Bad_Failure, a gap at the
        // slice's start.)
        long fault = DAY + 9 * H + 45_000;
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).ignition2027()
            .every(DAY - H, DAY + 9 * H, M, 4, GOOD).add(fault, 0, BAD);
        Series s = tenHours(h);
        int k = s.size() - 1;
        assertEquals(fault, s.time(k));
        assertEquals(Series.BAD, s.quality(k));
        assertNull(s.value(k));
        assertEquals(Series.GOOD, s.quality(k - 1));
        // (A fault of several bad values starts at the first of them; with a share by sample, a
        // gap for the share of 0 alone, the same.)
        AggregatingHistorian twice = new AggregatingHistorian(Kind.CORE).ignition2027()
            .every(DAY - H, DAY + 9 * H, M, 4, GOOD).add(fault, 0, BAD).add(fault + 10 * M, 0, BAD);
        Series t = tenHours(twice);
        assertEquals(fault, t.time(t.size() - 1));
        Series bySample = tenHours(new AggregatingHistorian(Kind.CORE).every(DAY - H, DAY + 9 * H, M, 4, GOOD)
            .add(fault, 0, BAD));
        assertEquals(fault, bySample.time(bySample.size() - 1));
    }

    @Test
    void aRangeEndingDuringAFaultAlreadyHeldAtItsLastSliceKeepsTheGapAtTheSlice() throws Exception {
        // (Bad from before the last slice: the gap starts at the slice, as on Ignition 8.3.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).ignition2027()
            .every(DAY - H, DAY + 9 * H - 10 * M, M, 4, GOOD)
            .add(DAY + 9 * H - 10 * M, 0, BAD).add(DAY + 9 * H + 45_000, 0, BAD);
        Series s = tenHours(h);
        int k = s.size() - 1;
        assertEquals(DAY + 9 * H, s.time(k));
        assertEquals(Series.BAD, s.quality(k));
        // (A slice of good values and the bad one stored in it ends on bad, at the fault, as before.)
        AggregatingHistorian mixed = new AggregatingHistorian(Kind.CORE).every(DAY - H, DAY + 9 * H + 30 * M, M, 4, GOOD)
            .add(DAY + 9 * H + 30 * M, 0, BAD);
        Series m = tenHours(mixed);
        assertEquals(DAY + 9 * H + 30 * M, m.time(m.size() - 1));
        assertEquals(Series.BAD, m.quality(m.size() - 1));
        assertEquals(DAY + 9 * H, m.time(m.size() - 2));
    }

    @Test
    void onTheTimescaleDbHistorianAFaultInTheLastSliceIsToldByItsStoredValuesAsBefore() throws Exception {
        // (Its Count leaves the bad sample out: the slice is settled from its stored values, a gap at
        // the slice, never read for where the fault began.)
        long fault = DAY + 9 * H + 45_000;
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY - H, DAY + 9 * H, M, 4, GOOD)
            .add(fault, 0, BAD);
        Series s = tenHours(h);
        int k = s.size() - 1;
        assertEquals(DAY + 9 * H, s.time(k));
        assertEquals(Series.BAD, s.quality(k));
    }

    @Test
    void onTheTimescaleDbHistorianAWindowWithNoCountRowHasNothingStoredAndIsNotReadRaw() throws Exception {
        // (Nothing stored in the year before: the nearest window read raw, as a Count would cost as
        // much, then one Count per window, no raw read.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + H, M, 4, GOOD);
        assertNull(new HistoryService(h.manager()).lastBefore(TAG, DAY, h.type()));
        assertEquals(HistoryService.PRIOR_WINDOWS.length - 1, h.countReads.size());
        assertEquals(1, h.rawReads.size());
        assertEquals(DAY - HistoryService.NEAR_MS, h.rawReads.get(0)[0]);
        // (Where its type is not known, a Count of 0 may leave values out: each window read raw.)
        AggregatingHistorian unknown = new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + H, M, 4, GOOD);
        assertNull(new HistoryService(unknown.manager()).lastBefore(TAG, DAY, HistorianType.UNKNOWN));
        assertEquals(HistoryService.PRIOR_WINDOWS.length, unknown.rawReads.size());
        // (Each counted first, the nearest too, as before: such a historian may refuse a read of many rows.)
        assertEquals(HistoryService.PRIOR_WINDOWS.length, unknown.countReads.size());
        // (A tag with no history at all: its range read raw once with its bounding values, then the
        // value before it searched as above, nothing before or after it.)
        AggregatingHistorian none = new AggregatingHistorian(Kind.TIMESCALEDB).boundingValues();
        Series s = new HistoryService(none.manager()).query(TAG, DAY, DAY + H, 100, 10, false, 0, none.type());
        assertEquals(0, s.size());
        assertEquals(2, none.rawReads.size());
        assertEquals(DAY, none.rawReads.get(0)[0], "the range alone");
    }

    @Test
    void onTheTimescaleDbHistorianAValueStoredOnAWindowsLastMillisecondIsFound() throws Exception {
        // (Its Count leaves a value stored at the read's end out, and answers the slice it gave no row
        // for with no value: the one value, at a range's end, is still what the range holds up to it.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).add(DAY, 42, GOOD);
        HistoryService.Point p = new HistoryService(h.manager()).lastBefore(TAG, DAY + 1, h.type());
        assertEquals(DAY, p.t());
        assertEquals(42.0, ((Number) p.v()).doubleValue(), 1e-9);
        assertEquals(1, h.rawReads.size(), "its first window read raw once");
        assertEquals(0, h.countReads.size(), "and not counted first");
        // (And a value one millisecond later is not before DAY + 1: nothing is, and only the nearest
        // window read raw.)
        AggregatingHistorian later = new AggregatingHistorian(Kind.TIMESCALEDB).add(DAY + 1, 42, GOOD);
        assertNull(new HistoryService(later.manager()).lastBefore(TAG, DAY + 1, later.type()));
        assertEquals(1, later.rawReads.size());
        assertEquals(HistoryService.PRIOR_WINDOWS.length - 1, later.countReads.size());
    }

    @Test
    void onTheTimescaleDbHistorianAWindowOfOnlyBadValuesHasACountRowOfZeroAndIsReadRaw() throws Exception {
        // (Count 0 for bad samples, but a row: the bad value before the range is found.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).add(DAY - 2 * H, 7, BAD);
        HistoryService.Point p = new HistoryService(h.manager()).lastBefore(TAG, DAY, h.type());
        assertEquals(DAY - 2 * H, p.t());
        assertEquals(Series.BAD, p.q());
        assertTrue(h.rawReads.size() >= 1);
    }

    @Test
    void onTheTimescaleDbHistorianASliceOfGoodCodesItsCountLeavesOutIsDrawnFromItsValues() throws Exception {
        // (Good_Unspecified, code 0: its Count and share leave it out, so they say 0 and 0 %.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + H, M, 4, GOOD)
            .every(DAY + H, DAY + 2 * H, M, 6, GOOD_UNSPECIFIED)
            .every(DAY + 2 * H, DAY + 3 * H, M, 8, GOOD);
        Series s = line(h, DAY, DAY + 3 * H, 3);
        assertEquals(3, s.size(), "never dropped as empty");
        assertEquals(6.0, ((Number) s.value(1)).doubleValue(), 1e-9);
        assertEquals(Series.GOOD, s.quality(1), "its stored values are good");
        // (Told by one raw read of that hour only.)
        assertEquals(1, h.rawReads.size());
        assertEquals(DAY + H, h.rawReads.get(0)[0]);
    }

    @Test
    void onTheTimescaleDbHistorianASliceOfOnlyBadValuesIsAGapNotItsBadNumbers() throws Exception {
        // (Count 0 beside a Sum of the bad values, as measured on 8.3.6.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + H, M, 4, GOOD)
            .every(DAY + H, DAY + 2 * H, M, -1_000_000, BAD)
            .every(DAY + 2 * H, DAY + 3 * H, M, 8, GOOD);
        Series s = line(h, DAY, DAY + 3 * H, 3);
        assertEquals(3, s.size());
        assertNull(s.value(1), "no point at the bad value");
        assertEquals(Series.BAD, s.quality(1));
        assertNull(s.min(1));
    }

    @Test
    void aSliceOfGoodAndBadValuesTheCountLeavesOutIsUncertainFromItsGoodOnes() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + 30 * M, M, 5, GOOD_UNSPECIFIED)
            .every(DAY + 30 * M, DAY + H, M, 1000, BAD);
        Series s = line(h, DAY, DAY + H, 1);
        assertEquals(1, s.size());
        assertEquals(5.0, ((Number) s.value(0)).doubleValue(), 1e-9);
        assertEquals(5.0, s.max(0), 1e-9, "the bad 1000 left out");
        assertEquals(Series.UNCERTAIN, s.quality(0));
    }

    @Test
    void anUnsureSliceBeyondTheBudgetIsDrawnUncertainNeverDropped() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + H, M, 6, GOOD_UNSPECIFIED);
        HistoryService history = new HistoryService(h.manager());
        Series agg = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(agg, Long.MAX_VALUE, HistorianType.TIMESCALEDB, H, Long.MAX_VALUE);
        history.run(TAG, aggregateParams(DAY, DAY + H), w);
        assertEquals(1, w.unsure.size());
        // (Ten values allowed, sixty stored: not told, so as the aggregates say, uncertain.)
        Series s = history.settle(TAG, agg, w.unsure, new HistoryService.RowBudget(10));
        assertEquals(1, s.size());
        assertEquals(6.0, ((Number) s.value(0)).doubleValue(), 1e-9);
        assertEquals(Series.UNCERTAIN, s.quality(0));
        assertEquals(60, h.rawRows.get(), "read through, never stopped");
    }

    @Test
    void onTheCoreHistorianAZeroCountIsAnEmptySliceWhateverNumbersComeBeside() throws Exception {
        // (Its empty slice gives Count 0 beside a Sum of 5075 and the like, measured on 8.3.6.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE)
            .every(DAY, DAY + H, M, 4, GOOD)
            .every(DAY + 2 * H, DAY + 3 * H, M, 8, GOOD);
        Series s = line(h, DAY, DAY + 3 * H, 3);
        assertEquals(2, s.size(), "the empty hour left out");
        assertEquals(DAY + 2 * H, s.time(1));
        assertEquals(0, h.rawReads.size(), "nothing to tell");
    }

    @Test
    void onTheCoreHistorianASecondOfABadValueInAGoodHourIsDrawnUncertain() throws Exception {
        // (A value a second for three hours; one of them bad, in the second hour.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, 1_000, 4, GOOD);
        h.add(DAY + H + 30 * M + 500, 4, BAD);
        Series s = line(h, DAY, DAY + 3 * H, 3);
        assertEquals(3, s.size());
        assertEquals(Series.GOOD, s.quality(0));
        assertEquals(Series.UNCERTAIN, s.quality(1), "a share of good of 0.99972 is a second short of the hour");
        assertEquals(Series.GOOD, s.quality(2));
    }

    @Test
    void anUnknownHistoriansZeroCountBesideANumberIsToldByItsValues() throws Exception {
        // (A historian nothing is known of, answering as the Core historian does: the empty hour's
        // numbers mean nothing, its stored values say so.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE)
            .every(DAY, DAY + H, M, 4, GOOD)
            .every(DAY + 2 * H, DAY + 3 * H, M, 8, GOOD);
        Series s = new HistoryService(h.manager()).readAggregated(TAG, DAY, DAY + 3 * H, 3, HistorianType.UNKNOWN);
        assertEquals(2, s.size(), "no point at 507.5");
        assertEquals(1, h.rawReads.size());
    }

    private static com.inductiveautomation.ignition.common.sqltags.history.BasicTagHistoryQueryParams aggregateParams(
            long from, long to) {
        var p = HistoryService.qualified(TAG);
        return com.inductiveautomation.ignition.common.sqltags.history.BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(p, p, p, p, p))
            .aliases(List.of("avg", "min", "max", "count", "pctgood"))
            .startDate(new java.util.Date(from))
            .endDate(new java.util.Date(to))
            .returnSize(1)
            .returnFormat(com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat.Wide)
            .build();
    }

    // ----- a gateway that gives the columns of a read of several aggregates in an order of its own (8.3.0) -----

    /** A day of which only the last two hours have values, a minute apart, each its own. */
    private static AggregatingHistorian lastTwoHours() {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE);
        for (long t = DAY + 22 * H; t < DAY + 24 * H; t += M) {
            h.add(t, 100 + (t / M) % 37, GOOD);
        }
        return h;
    }

    private static void assertSameLine(Series expected, Series actual) {
        assertEquals(expected.size(), actual.size());
        for (int i = 0; i < expected.size(); i++) {
            assertEquals(expected.time(i), actual.time(i));
            assertEquals(expected.value(i), actual.value(i));
            assertEquals(expected.min(i), actual.min(i));
            assertEquals(expected.max(i), actual.max(i));
            assertEquals(expected.quality(i), actual.quality(i));
        }
    }

    @Test
    void whereTheGatewayOrdersTheColumnsItsOwnWayALineReadsEachAggregateOnItsOwn() throws Exception {
        Series expected = line(lastTwoHours(), DAY, DAY + 24 * H, 24);
        assertEquals(2, expected.size());
        // (Read together, the empty slices' Count is taken from another column: each one a gap, as on 8.3.0.)
        AggregatingHistorian shuffled = lastTwoHours().shuffled();
        Series wrong = new HistoryService(shuffled.manager()).readAggregated(TAG, DAY, DAY + 24 * H, 24, shuffled.type());
        assertTrue(wrong.size() > expected.size(), "" + wrong.size());
        AggregatingHistorian apart = lastTwoHours().shuffled();
        Series s = new HistoryService(apart.manager()).aggregatesApart(true)
            .readAggregated(TAG, DAY, DAY + 24 * H, 24, apart.type());
        assertSameLine(expected, s);
        assertEquals(5, apart.aggregateReads.size());
    }

    @Test
    void whereTheGatewayOrdersTheColumnsItsOwnWayAnEmptySliceIsAGapOnlyWhenABadValueWasHeldThrough() throws Exception {
        // Good values a minute apart for ten hours, but a bad one at 4:30 and nothing until 6:00,
        // and nothing from 8:00 to 9:00 after a good one: 8.3.0 gives no share of good for an
        // empty slice read alone, so what was held is read from the stored values before it.
        java.util.function.Supplier<AggregatingHistorian> day = () -> {
            AggregatingHistorian h = new AggregatingHistorian(Kind.CORE);
            for (long t = DAY; t < DAY + 10 * H; t += M) {
                if (t < DAY + 4 * H + 30 * M || t >= DAY + 6 * H && (t < DAY + 8 * H || t >= DAY + 9 * H)) {
                    h.add(t, 100 + (t / M) % 37, GOOD);
                }
            }
            return h.add(DAY + 4 * H + 30 * M, 0, BAD);
        };
        Series expected = line(day.get(), DAY, DAY + 10 * H, 10);
        assertEquals(Series.BAD, expected.quality(5));
        assertEquals(DAY + 5 * H, expected.time(5));
        AggregatingHistorian apart = day.get().shuffled();
        Series s = new HistoryService(apart.manager()).aggregatesApart(true)
            .readAggregated(TAG, DAY, DAY + 10 * H, 10, apart.type());
        assertSameLine(expected, s);
        // (The two runs of empty slices: the slice before each read from its end, a minute first,
        // then twice as long each time, until a part holds a value: 7:59 at once, 4:30 in the fifth.)
        assertEquals(6, apart.rawReads.size());
        assertEquals(List.of(DAY + 8 * H - M, DAY + 8 * H - 1), List.of(apart.rawReads.get(0)[0], apart.rawReads.get(0)[1]));
    }

    @Test
    void whatWasHeldIsReadForTheNewestEmptySlicesFirstAndForAtMostSettleReadsOfThem() throws Exception {
        // Sixty hours of one good and then one bad value, each followed by an hour with nothing stored.
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).shuffled();
        for (int k = 0; k < 60; k++) {
            h.add(DAY + 2 * k * H, 100, GOOD).add(DAY + 2 * k * H + 30 * M, 0, BAD);
        }
        Series s = new HistoryService(h.manager()).aggregatesApart(true).readAggregated(TAG, DAY, DAY + 120 * H, 120, h.type());
        java.util.Set<Long> gaps = new java.util.TreeSet<>();
        for (int i = 0; i < s.size(); i++) {
            if (s.quality(i) == Series.BAD) {
                gaps.add(s.time(i));
            }
        }
        java.util.Set<Long> newest = new java.util.TreeSet<>();
        for (int k = 60 - HistoryService.SETTLE_READS; k < 60; k++) {
            newest.add(DAY + (2 * k + 1) * H);
        }
        assertEquals(newest, gaps);
    }

    @Test
    void whereWhatWasHeldCannotBeReadTheLineRunsOnAndThePenIsNotReadAgain() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).shuffled().failingRawReads()
            .add(DAY, 100, GOOD).add(DAY + 30 * M, 0, BAD).add(DAY + 2 * H, 100, GOOD);
        Series s = new HistoryService(h.manager()).aggregatesApart(true).readAggregated(TAG, DAY, DAY + 3 * H, 3, h.type());
        assertEquals(2, s.size());
        assertEquals(DAY + 2 * H, s.time(1));
        assertEquals(1, h.rawReads.size());
        // (Not taken for a historian without the plain mean: its aggregates read once.)
        assertEquals(5, h.aggregateReads.size());
    }

    @Test
    void readApartATimeTheCountHasNoRowForIsLeftOutAndAMissingShareIsNoGap() throws Exception {
        java.util.function.Supplier<AggregatingHistorian> day = () -> new AggregatingHistorian(Kind.CORE)
            .every(DAY, DAY + 10 * H, M, 100, GOOD);
        Series expected = line(day.get(), DAY, DAY + 10 * H, 10);
        assertEquals(10, expected.size());
        AggregatingHistorian apart = day.get().shuffled().withhold("count", DAY + 3 * H).withhold("pctgood", DAY + 5 * H);
        Series s = new HistoryService(apart.manager()).aggregatesApart(true)
            .readAggregated(TAG, DAY, DAY + 10 * H, 10, apart.type());
        assertEquals(9, s.size());
        for (int i = 0, j = 0; i < expected.size(); i++) {
            if (expected.time(i) == DAY + 3 * H) {
                continue;
            }
            assertEquals(expected.time(i), s.time(j));
            assertEquals(expected.value(i), s.value(j));
            assertEquals(expected.quality(i), s.quality(j));
            j++;
        }
    }

    @Test
    void eachAggregateIsReadApartBefore833AndWhenTheVersionIsNotKnown() {
        assertTrue(HistoryService.aggregatesApart(new Version(8, 3, 0, 2025091510)));
        assertTrue(HistoryService.aggregatesApart(new Version(8, 3, 2, 0)));
        assertFalse(HistoryService.aggregatesApart(new Version(8, 3, 3, 0)));
        assertFalse(HistoryService.aggregatesApart(new Version(8, 3, 6, 0)));
        assertFalse(HistoryService.aggregatesApart(new Version(8, 4, 0, 0)));
        assertTrue(HistoryService.aggregatesApart(null));
        assertTrue(HistoryService.aggregatesApart(new Version()));
    }

    @Test
    void whereTheGatewayOrdersTheColumnsItsOwnWayBarsReadEachAggregateOnTheirOwn() throws Exception {
        long[] edges = {DAY + 20 * H, DAY + 22 * H, DAY + 23 * H, DAY + 24 * H};
        for (PeriodBars.Value value : List.of(PeriodBars.Value.SUM, PeriodBars.Value.AVERAGE, PeriodBars.Value.MAXIMUM)) {
            JsonObject expected = bars(lastTwoHours(), edges, value, 0);
            AggregatingHistorian apart = lastTwoHours().shuffled();
            JsonObject out = new BarReader(new HistoryService(apart.manager()).aggregatesApart(true), BarReader.MEDIANS,
                apart.type(), 0).bars(TAG, edges, value);
            assertEquals(expected, out, value.toString());
            assertEquals(4, apart.aggregateReads.size(), value.toString());
        }
    }

    // ----- bars above the raw budget -----

    private static JsonObject bars(AggregatingHistorian h, long[] edges, PeriodBars.Value value, long rawLimit)
            throws Exception {
        return new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, h.type(), rawLimit).bars(TAG, edges, value);
    }

    private static double bar(JsonObject out, int i) {
        return out.getAsJsonArray("v").get(i).getAsDouble();
    }

    @Test
    void onTheTimescaleDbHistorianAnAverageIsItsOwnAverageOfAWholePeriod() throws Exception {
        // (Two readings of 10, one counted: Sum over Count would say 20.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .add(DAY + M, 10, GOOD).add(DAY + 2 * M, 10, GOOD_UNSPECIFIED)
            .add(DAY + H + M, 3, GOOD);
        JsonObject out = bars(h, new long[] {DAY, DAY + H, DAY + 2 * H}, PeriodBars.Value.AVERAGE, 0);
        assertEquals(0, h.rawReads.size(), out.toString());
        assertEquals(10.0, bar(out, 0), 1e-9, out.toString());
        assertEquals(3.0, bar(out, 1), 1e-9, out.toString());
        assertTrue(out.get("qualityMixed").getAsBoolean());
        assertFalse(out.has("incomplete"), out.toString());
    }

    @Test
    void onTheTimescaleDbHistorianAnAverageOfSeveralSlicesHasNoBarRatherThanAWrongOne() throws Exception {
        // (A day in Kolkata is read in 45-minute slices its rollups fit: no common denominator.)
        ZoneId kolkata = ZoneId.of("Asia/Kolkata");
        long from = DAY - 5 * H - H / 2;
        long[] edges = Periods.edges(from, from + 24 * H, kolkata, 1, Periods.Unit.DAY, 10);
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(edges[0], edges[1], 30 * M, 10, GOOD);
        JsonObject out = bars(h, edges, PeriodBars.Value.AVERAGE, 0);
        assertEquals(0, out.getAsJsonArray("v").size(), out.toString());
        assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        // (Its sums do combine.)
        out = bars(h, edges, PeriodBars.Value.SUM, 0);
        assertEquals(480.0, bar(out, 0), 1e-9, out.toString());
    }

    @Test
    void onTheCoreHistorianAnAverageIsSumOverCountOfEverySlice() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE)
            .every(DAY, DAY + H, 30 * M, 10, GOOD)
            .every(DAY + H, DAY + 2 * H, 30 * M, 40, GOOD)
            .every(DAY + 2 * H, DAY + 5 * H, 30 * M, 1, GOOD);
        // (Bars of two and three hours: read in hourly slices, combined by their sums and counts.)
        JsonObject out = bars(h, new long[] {DAY, DAY + 2 * H, DAY + 5 * H}, PeriodBars.Value.AVERAGE, 0);
        assertEquals(1, h.aggregateReads.size());
        assertEquals(5, h.aggregateReads.get(0)[2], "hourly slices");
        assertEquals(25.0, bar(out, 0), 1e-9, out.toString());
        assertEquals(1.0, bar(out, 1), 1e-9, out.toString());
        assertFalse(out.has("incomplete"), out.toString());
    }

    @Test
    void onTheTimescaleDbHistorianAZeroCountBesideASumLeavesItsPeriodOutNotAPartialTotal() throws Exception {
        // (The first bar's second hour holds only values its Count leaves out.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + H, 30 * M, 10, GOOD)
            .every(DAY + H, DAY + 2 * H, 30 * M, 40, BAD)
            .every(DAY + 2 * H, DAY + 5 * H, 30 * M, 1, GOOD);
        // (Bars of two and three hours: hourly slices.)
        JsonObject out = bars(h, new long[] {DAY, DAY + 2 * H, DAY + 5 * H}, PeriodBars.Value.SUM, 0);
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(DAY + 2 * H, out.getAsJsonArray("t").get(0).getAsLong(), out.toString());
        assertEquals(6.0, bar(out, 0), 1e-9, out.toString());
        assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
    }

    @Test
    void onTheCoreHistorianAnEmptySlicesNumbersAreNoPartOfABar() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE)
            .every(DAY, DAY + H, 30 * M, 10, GOOD)
            .every(DAY + 2 * H, DAY + 3 * H, 30 * M, 1, GOOD);
        JsonObject out = bars(h, new long[] {DAY, DAY + 3 * H}, PeriodBars.Value.SUM, 0);
        assertEquals(22.0, bar(out, 0), 1e-9, out.toString());
        assertFalse(out.has("incomplete"), out.toString());
    }

    // ----- the raw budget kept by the rows read -----

    @Test
    void aRawBarReadThatGetsMoreRowsThanItsCountSaidFallsBackToTheAggregates() throws Exception {
        // (The TimescaleDB historian counts none of these Good_Unspecified values: within the budget by its Count.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + 2 * H, M, 2, GOOD_UNSPECIFIED);
        JsonObject out = bars(h, new long[] {DAY, DAY + H, DAY + 2 * H}, PeriodBars.Value.MAXIMUM, 50);
        assertEquals(1, h.rawReads.size());
        assertEquals(120, h.rawRows.get(), "read through to its end, never stopped");
        assertEquals(1, h.aggregateReads.size(), "then the aggregates");
        assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        // (Their zero counts beside numbers: values its Count left out, so no bar rather than a part of one.)
        assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        assertEquals(0, out.getAsJsonArray("v").size(), out.toString());
    }

    @Test
    void aRawBarReadWithinTheBudgetKeepsEveryValue() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB)
            .every(DAY, DAY + 2 * H, M, 2, GOOD_UNSPECIFIED);
        JsonObject out = bars(h, new long[] {DAY, DAY + H, DAY + 2 * H}, PeriodBars.Value.SUM, 120);
        assertEquals(0, h.aggregateReads.size());
        assertEquals(120.0, bar(out, 0), 1e-9, out.toString());
        assertFalse(out.has("qualityMixed"), out.toString());
    }

    @Test
    void aBarWriterPastItsLimitKeepsNothingMoreAndDrainsQuietly() {
        PeriodBars bars = new PeriodBars(new long[] {0, 1_000}, PeriodBars.Value.COUNT);
        BarReader.BarWriter w = new BarReader.BarWriter(bars, 2);
        com.inductiveautomation.ignition.common.model.values.QualityCode[] q = {
            com.inductiveautomation.ignition.common.model.values.QualityCode.Good,
            com.inductiveautomation.ignition.common.model.values.QualityCode.Good,
            com.inductiveautomation.ignition.common.model.values.QualityCode.Good,
            com.inductiveautomation.ignition.common.model.values.QualityCode.Good};
        // (Bad rows count too: the budget is of rows read, whatever their quality.)
        w.write(new Object[] {"p", 1.0, BAD, 1L}, q);
        w.write(new Object[] {"p", 1.0, GOOD, 2L}, q);
        assertFalse(w.over);
        w.write(new Object[] {"p", 1.0, GOOD, 3L}, q);
        w.write(new Object[] {"p", 1.0, GOOD, 4L}, q);
        assertTrue(w.over);
        assertNull(w.failed, "nothing thrown to the platform");
        assertEquals(3, w.rows, "past the limit, rows are no longer even decoded");
    }

    // ----- failures of the aggregate read -----

    @Test
    void aFailedAggregateReadFailsAsItIsAndNoSumsIsSaidOnlyOfAReadThatGaveNone() {
        // (A historian whose aggregate read fails: its own failure, not "gives no sums".)
        TestHistorian failing = new TestHistorian().every(DAY, DAY + 2 * H, 1_000);
        failing.aggregating = true;
        failing.fails = p -> p.getAliases() != null && p.getAliases().contains("sum");
        Exception e = assertThrows(Exception.class, () -> new BarReader(new HistoryService(failing.manager()),
            BarReader.MEDIANS, HistorianType.UNKNOWN, 10).bars(TAG, new long[] {DAY, DAY + H}, PeriodBars.Value.SUM));
        assertFalse(e instanceof Errors.Invalid, e.toString());
        assertTrue(e.getMessage().contains("failed this read"), e.getMessage());
        // (One that cannot count and answers the aggregates with no slices at all: refused with why.)
        com.inductiveautomation.ignition.gateway.historian.TagHistoryManager none =
            (com.inductiveautomation.ignition.gateway.historian.TagHistoryManager) java.lang.reflect.Proxy.newProxyInstance(
                getClass().getClassLoader(),
                new Class<?>[] {com.inductiveautomation.ignition.gateway.historian.TagHistoryManager.class},
                (proxy, method, args) -> {
                    var w = (com.inductiveautomation.ignition.common.StreamingDatasetWriter) args[1];
                    w.initialize(new String[] {"t_stamp", "count"}, null, true, 0);
                    w.finish();
                    return null;
                });
        Errors.Invalid why = assertThrows(Errors.Invalid.class, () -> new BarReader(new HistoryService(none),
            BarReader.MEDIANS, HistorianType.UNKNOWN, 10).bars(TAG, new long[] {DAY, DAY + H}, PeriodBars.Value.SUM));
        assertTrue(why.getMessage().contains("gives no sums"), why.getMessage());
    }
}
