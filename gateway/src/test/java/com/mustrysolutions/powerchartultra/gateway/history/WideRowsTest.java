package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.inductiveautomation.ignition.common.model.values.QualityCode;
import org.junit.jupiter.api.Test;

/** Aggregated rows (timestamp, avg, min, max, count, share of good) as the chart gets them. */
class WideRowsTest {

    private static final QualityCode G = QualityCode.Good;

    private static Object[] row(long t, Double avg, long count, double good) {
        return new Object[] {t, avg, avg, avg, count, good};
    }

    @Test
    void anEmptySliceWithNoGoodShareStartsAGap() {
        // (Core historian: the value held through the slice was bad, its share of good is 0, marked good.)
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE);
        w.write(row(0, 1.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(10, null, 0, 0.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(2, out.size());
        assertEquals(Series.BAD, out.quality(1));
    }

    @Test
    void aMeanBesideACountMarkedBadIsUnsureForItsStoredValuesToTell() {
        // (A count the historian does not vouch for: drawn uncertain and listed, never taken as empty or as full.)
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE, HistorianType.CORE, 10, Long.MAX_VALUE);
        w.write(row(0, 1.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(10, 2.0, 0, 1.0), new QualityCode[] {G, G, G, G, QualityCode.Bad, G});
        w.write(row(20, 3.0, 5, 1.0), new QualityCode[] {G, G, G, G, QualityCode.Uncertain, G});
        assertEquals(3, out.size());
        assertEquals(Series.GOOD, out.quality(0));
        assertEquals(Series.UNCERTAIN, out.quality(1));
        assertEquals(Series.UNCERTAIN, out.quality(2));
        assertEquals(2, w.unsure.size());
        assertEquals(10, w.unsure.get(0).from());
        // (A Core text count of "0": empty, as its count before a read says.)
        Object[] text = {30L, null, null, null, "0", 1.0};
        w.write(text, new QualityCode[] {G, G, G, G, G, G});
        assertEquals(3, out.size());
    }

    @Test
    void anEmptySliceWhoseShareIsItselfBadIsNoGap() {
        // (TimescaleDB historian: nothing stored, the share of good 0 marked Bad_Stale.)
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE);
        QualityCode stale = QualityCode.Bad_Stale;
        w.write(row(0, 1.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(10, null, 0, 0.0), new QualityCode[] {G, stale, stale, stale, G, stale});
        w.write(row(20, 2.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(2, out.size());
        assertEquals(Series.GOOD, out.quality(0));
        assertEquals(Series.GOOD, out.quality(1));
    }

    @Test
    void anEmptySliceWithNoShareGivenLeavesWhatWasHeldToTheStoredValues() {
        // (2027 Core historian: nothing stored, no share of good, marked Bad_Stale.)
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE);
        QualityCode stale = QualityCode.Bad_Stale;
        Object[] empty = {10L, null, null, null, 0L, null};
        w.write(row(0, 1.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(empty, new QualityCode[] {G, stale, stale, stale, G, stale});
        w.write(new Object[] {20L, null, null, null, 0L, null}, new QualityCode[] {G, stale, stale, stale, G, stale});
        assertEquals(1, out.size());
        // (Once: the first empty slice after stored values.)
        assertEquals(java.util.List.of(10L), w.held);
    }

    @Test
    void aSliceWithAnyGoodSampleIsDrawnUncertainAndOnlyAZeroShareIsAGap() {
        // (One good reading among 4,000 on the TimescaleDB historian's percentage: 0.025 %.)
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE, HistorianType.TIMESCALEDB, 10,
            Long.MAX_VALUE);
        w.write(row(0, 4.0, 4000, 0.025), new QualityCode[] {G, G, G, G, G, G});
        // (On the Core historian's time-weighted fraction: a good value held for a moment.)
        WideWriter core = new WideWriter(out, Long.MAX_VALUE, HistorianType.CORE, 10,
            Long.MAX_VALUE);
        core.write(row(10, 5.0, 4000, 0.0002), new QualityCode[] {G, G, G, G, G, G});
        // (A share of exactly 0: no good sample, a gap.)
        core.write(row(20, 6.0, 4000, 0.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(3, out.size());
        assertEquals(4.0, ((Number) out.value(0)).doubleValue(), 1e-9);
        assertEquals(Series.UNCERTAIN, out.quality(0));
        assertEquals(5.0, ((Number) out.value(1)).doubleValue(), 1e-9);
        assertEquals(Series.UNCERTAIN, out.quality(1));
        assertEquals(null, out.value(2));
        assertEquals(Series.BAD, out.quality(2));
    }

    @Test
    void aSecondOfABadValueInAnHourIsDrawnUncertainAndTheCoreHistoriansRoundingIsNot() {
        long hour = 3_600_000L;
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter core = new WideWriter(out, Long.MAX_VALUE, HistorianType.CORE, hour, Long.MAX_VALUE);
        // (An hour of only good values, as the Core historian gives it: 1 ms short.)
        core.write(row(0, 5.0, 3600, 0.99999972), new QualityCode[] {G, G, G, G, G, G});
        // (A bad value held for 1 s of the hour.)
        core.write(row(hour, 5.0, 3600, 1 - 1_000.0 / hour), new QualityCode[] {G, G, G, G, G, G});
        // (On a slice of a second, a millisecond short is rounding still; ten are not.)
        WideWriter fine = new WideWriter(out, Long.MAX_VALUE, HistorianType.CORE, 1_000, Long.MAX_VALUE);
        fine.write(row(2 * hour, 5.0, 10, 0.999), new QualityCode[] {G, G, G, G, G, G});
        fine.write(row(2 * hour + 1_000, 5.0, 10, 0.99), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(Series.GOOD, out.quality(0));
        assertEquals(Series.UNCERTAIN, out.quality(1));
        assertEquals(Series.GOOD, out.quality(2));
        assertEquals(Series.UNCERTAIN, out.quality(3));
        // (By sample, the TimescaleDB historian's: one bad sample in ten thousand falls short.)
        WideWriter tsdb = new WideWriter(out, Long.MAX_VALUE, HistorianType.TIMESCALEDB, hour, Long.MAX_VALUE);
        tsdb.write(row(3 * hour, 5.0, 9999, 99.99), new QualityCode[] {G, G, G, G, G, G});
        tsdb.write(row(4 * hour, 5.0, 10000, 100.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(Series.UNCERTAIN, out.quality(4));
        assertEquals(Series.GOOD, out.quality(5));
    }

    @Test
    void aShareTheHistorianMarksBadSaysNothingOfTheSlice() {
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE);
        w.write(row(0, 4.0, 5, 0.0), new QualityCode[] {G, G, G, G, G, QualityCode.Bad_Stale});
        assertEquals(1, out.size());
        assertEquals(4.0, ((Number) out.value(0)).doubleValue(), 1e-9);
        assertEquals(Series.GOOD, out.quality(0));
    }

    @Test
    void aRangeEndingInAHeldFaultStartsItsGapAtTheFaultAlsoWhenAnEmptySliceAfterItStartedOne() {
        // (Core historian, 8.3.6 as measured: the slice holding the fault is partly good, the
        // whole edge slice after it empty with a share of 0; the bad value was stored at 1,300.)
        Series out = new Series(Series.Mode.AGGREGATED);
        WideWriter w = new WideWriter(out, Long.MAX_VALUE, HistorianType.CORE, 1000,
            Long.MAX_VALUE);
        w.write(row(0, 3.5, 23, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(1000, 3.6, 22, 0.92), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(2000, 3.6, 0, 0.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(2000, out.time(2));
        HistoryService.endOnBad(0, out, new HistoryService.Point(1_300, null, Series.BAD));
        assertEquals(3, out.size());
        assertEquals(1_300, out.time(2));
        assertEquals(Series.BAD, out.quality(2));
        // (A last stored value that is good leaves the gap where the slices put it.)
        Series again = new Series(Series.Mode.AGGREGATED);
        again.add(0, 3.5, Series.GOOD);
        again.add(2000, null, Series.BAD);
        HistoryService.endOnBad(0, again, new HistoryService.Point(1_300, 4.0, Series.GOOD));
        assertEquals(2000, again.time(1));
    }

    // ----- bars from slices -----

    /** A slice row: start, sum, count, minimum, maximum, share of good. */
    private static Object[] slice(long t, double sum, long count, double min, double max, double good) {
        return new Object[] {t, sum, count, min, max, good};
    }

    private static final QualityCode[] ALL_GOOD = {G, G, G, G, G, G};

    @Test
    void slicesAreTakenAsTheyAreWhateverTheirShareOfGood() {
        // (Above the budget: a historian's sums may hold bad samples, said by the answer, not read raw.)
        long h = 3_600_000;
        PeriodBars bars = new PeriodBars(new long[] {0, 4 * h}, PeriodBars.Value.AVERAGE);
        BarReader.SliceWriter w = new BarReader.SliceWriter(bars);
        w.write(slice(0, 12, 2, 5, 7, 100.0), ALL_GOOD);
        w.write(slice(h, 113, 3, 3, 60, 66.67), ALL_GOOD);
        w.write(slice(2 * h, 0, 0, 0, 0, 0), ALL_GOOD);
        w.write(slice(3 * h, 20, 2, 10, 10, 100.0), ALL_GOOD);
        assertEquals(4, w.rows);
        assertEquals(1, w.empty);
        // (12 + 113 + 20) / 7.
        assertEquals(145.0 / 7, bars.barValue(0), 1e-9);
    }

    @Test
    void aSliceWhoseCountCannotBeReadLeavesItsPeriodOut() {
        PeriodBars bars = new PeriodBars(new long[] {0, 10, 20}, PeriodBars.Value.SUM);
        BarReader.SliceWriter w = new BarReader.SliceWriter(bars);
        w.write(new Object[] {0L, 5.0, null, 2.0, 3.0, null}, ALL_GOOD);
        w.write(slice(10, 5, 2, 2, 3, 1.0), ALL_GOOD);
        assertEquals(null, bars.barValue(0));
        assertEquals(5.0, bars.barValue(1), 1e-9);
    }

    @Test
    void aLongBarIsMadeFromSlicesTheHistorianCanSample() {
        // (One bar of a month, November 2025 in Brussels: 30 days, longer than the Core historian
        // samples by, so slices of 15 days.)
        java.time.ZoneId z = java.time.ZoneId.of("Europe/Brussels");
        long[] month = Periods.edges(1_762_000_000_000L, 1_762_000_000_000L + 86_400_000L, z, 1, Periods.Unit.MONTH, 10);
        assertEquals(15 * 86_400_000L, BarReader.sliceOf(month));
        long[] hours = Periods.edges(1_762_000_000_000L, 1_762_000_000_000L + 86_400_000L, z, 1, Periods.Unit.HOUR, 100);
        assertEquals(3_600_000L, BarReader.sliceOf(hours));
    }

    @Test
    void aMinimumAtBadQualityLeavesItsPeriodOutNotDrawnAsAFalseZero() {
        // (A good sum, but the minimum of 0 marked bad: no bar of minima for that period.)
        PeriodBars bars = new PeriodBars(new long[] {0, 10, 20}, PeriodBars.Value.MINIMUM);
        BarReader.SliceWriter w = new BarReader.SliceWriter(bars);
        w.write(slice(0, 50, 5, 0, 12, 100.0), new QualityCode[] {G, G, G, QualityCode.Bad, G, G});
        w.write(slice(10, 50, 5, 8, 12, 100.0), ALL_GOOD);
        assertEquals(null, bars.barValue(0));
        assertEquals(8.0, bars.barValue(1), 1e-9);
    }

    @Test
    void aMissingMaximumLeavesNoEndlessBar() {
        PeriodBars bars = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.MAXIMUM);
        BarReader.SliceWriter w = new BarReader.SliceWriter(bars);
        w.write(new Object[] {0L, 50.0, 5L, 1.0, null, 100.0}, ALL_GOOD);
        // (Nothing was added from the slice: no bar, never an infinite one.)
        assertEquals(null, bars.barValue(0));
        PeriodBars sums = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.MAXIMUM);
        sums.addSlice(0, 50, 5, Double.NaN, Double.NaN);
        assertEquals(null, sums.barValue(0));
    }

    @Test
    void aBarOfSumsNeedsOnlyAGoodSumAndOneOfCountsNoAggregateButTheCount() {
        QualityCode[] badExtremes = {G, G, G, QualityCode.Bad, QualityCode.Bad, G};
        PeriodBars sums = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.SUM);
        BarReader.SliceWriter w = new BarReader.SliceWriter(sums);
        w.write(slice(0, 50, 5, 0, 0, 100.0), badExtremes);
        assertEquals(50.0, sums.barValue(0), 1e-9);
        PeriodBars counts = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.COUNT);
        BarReader.SliceWriter c = new BarReader.SliceWriter(counts);
        c.write(new Object[] {0L, null, 5L, null, null, 100.0}, ALL_GOOD);
        assertEquals(5.0, counts.barValue(0), 1e-9);
        // A sum the historian marks bad: no bar (it was a failed read of every slice before).
        PeriodBars bad = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.AVERAGE);
        BarReader.SliceWriter b = new BarReader.SliceWriter(bad);
        b.write(slice(0, 50, 5, 1, 2, 100.0), new QualityCode[] {G, QualityCode.Bad, G, G, G, G});
        assertEquals(null, bad.barValue(0));
        assertEquals(null, b.failed);
    }
}
