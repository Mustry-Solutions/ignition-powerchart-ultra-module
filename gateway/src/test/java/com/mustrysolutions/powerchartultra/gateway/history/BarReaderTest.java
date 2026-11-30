package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.lang.reflect.Proxy;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryParams;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/** Bars from the historian's slices: what an unknown count and an empty slice each mean. */
class BarReaderTest {

    private static final long H = 3_600_000L;
    private static final long T0 = 472_222L * H;
    private static final TagRef TAG = new TagRef("default", List.of("Line1", "Flow"));
    private static final QualityCode[] GOOD = {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good,
        QualityCode.Good, QualityCode.Good};

    /** The raw reads asked for, as [from, to]. */
    private final List<long[]> rawReads = new CopyOnWriteArrayList<>();

    /**
     * A historian whose slices are: [T0, T0+H) sum 10 of 2 values, [T0+H, T0+2H) values stored
     * (5 and 7) but no count it can give, [T0+2H, T0+3H) empty (no count, Bad_NotFound, as the Core
     * historian answers), [T0+3H, T0+4H) sum 4 of 1 value.
     */
    private TagHistoryManager historian() {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                long from = p.getStartDate().getTime();
                long to = p.getEndDate().getTime();
                if (p.getAliases() != null && p.getAliases().size() == 5) {
                    w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood"},
                        new Class<?>[] {Date.class, Double.class, Long.class, Double.class, Double.class, Double.class}, true, 4);
                    w.write(new Object[] {new Date(T0), 10.0, 2L, 4.0, 6.0, 100.0}, GOOD);
                    w.write(new Object[] {new Date(T0 + H), 12.0, null, 5.0, 7.0, 100.0}, new QualityCode[] {
                        QualityCode.Good, QualityCode.Good, QualityCode.Bad_Failure, QualityCode.Good, QualityCode.Good,
                        QualityCode.Good});
                    w.write(new Object[] {new Date(T0 + 2 * H), null, null, null, null, null}, new QualityCode[] {
                        QualityCode.Good, QualityCode.Bad_NotFound, QualityCode.Bad_NotFound, QualityCode.Bad_NotFound,
                        QualityCode.Bad_NotFound, QualityCode.Bad_NotFound});
                    w.write(new Object[] {new Date(T0 + 3 * H), 4.0, 1L, 4.0, 4.0, 100.0}, GOOD);
                } else {
                    rawReads.add(new long[] {from, to});
                    w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                        new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, 2);
                    for (long[] point : new long[][] {{T0 + H + 60_000, 5}, {T0 + H + 120_000, 7}}) {
                        if (point[0] >= from && point[0] <= to) {
                            w.write(new Object[] {"Line1/Flow", (double) point[1], 192, new Date(point[0])}, GOOD);
                        }
                    }
                }
                w.finish();
                return null;
            });
    }

    @Test
    void aSliceWhoseCountIsUnknownCannotBeBoundedAndLeavesItsPeriodOutWithWhy() throws Exception {
        // (Two bars: three hours, then one; slices of an hour fit both.)
        long[] edges = {T0, T0 + 3 * H, T0 + 4 * H};
        JsonObject out = new BarReader(new HistoryService(historian()), true).bars(TAG, edges, PeriodBars.Value.SUM);
        // (What a raw read of the second slice would go through cannot be counted: not read one by one.)
        assertEquals(0, rawReads.size(), out.toString());
        // (The first period would be the first slice's sum alone: no bar, rather than a part of one.)
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(T0 + 3 * H, out.getAsJsonArray("t").get(0).getAsLong(), out.toString());
        assertEquals(4.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
    }

    @Test
    void aCountIsZeroOnlyWhenTheHistorianSaysSo() {
        QualityCode[] notFound = {QualityCode.Good, QualityCode.Good, QualityCode.Bad_NotFound};
        QualityCode[] failed = {QualityCode.Good, QualityCode.Good, QualityCode.Bad_Failure};
        Object[] none = {new Date(T0), null, null, null, null, null};
        assertEquals(0, BarReader.SliceWriter.count(none, notFound));
        assertEquals(-1, BarReader.SliceWriter.count(none, failed));
        assertEquals(-1, BarReader.SliceWriter.count(none, null));
        assertEquals(0, BarReader.SliceWriter.count(new Object[] {new Date(T0), 0.0, 0L, null, null, null}, GOOD));
        assertEquals(-1, BarReader.SliceWriter.count(new Object[] {new Date(T0), 0.0, 0L, null, null, null}, failed));
        // (The Core historian's count of a String tag is text.)
        assertEquals(4, BarReader.SliceWriter.count(new Object[] {new Date(T0), null, "4", null, null, null}, GOOD));
        assertEquals(-1, BarReader.SliceWriter.count(new Object[] {new Date(T0), null, "many", null, null, null}, GOOD));
    }

    @Test
    void aMedianTakesItsRoomFromTheGatewaysBudgetAndGivesItBack() throws Exception {
        TestHistorian h = new TestHistorian().every(T0, T0 + H, 60_000);
        long[] edges = {T0, T0 + H + 1};
        // (Others hold nearly all of it: this median is refused at once, and says why.)
        BarReader.Budget full = new BarReader.Budget(500);
        HistoryService.Busy busy = org.junit.jupiter.api.Assertions.assertThrows(HistoryService.Busy.class,
            () -> new BarReader(new HistoryService(h.manager()), full).bars(TAG, edges, PeriodBars.Value.MEDIAN));
        org.junit.jupiter.api.Assertions.assertTrue(busy.getMessage().contains("Medians"), busy.getMessage());
        assertEquals(0, full.used());
        BarReader.Budget room = new BarReader.Budget(10_000);
        JsonObject out = new BarReader(new HistoryService(h.manager()), room).bars(TAG, edges, PeriodBars.Value.MEDIAN);
        assertEquals(61, out.getAsJsonArray("counts").get(0).getAsLong(), out.toString());
        assertEquals(0, room.used(), "given back");
    }

    @Test
    void aMedianOnAHistorianThatCannotCountKeepsUpToTheMedianLimit() throws Exception {
        // (Two hours a value a second: 7,201 values, more than the 999 an unknown count once allowed.)
        TestHistorian h = new TestHistorian().every(T0, T0 + 2 * H, 1_000);
        h.counting = false;
        long[] edges = {T0, T0 + 2 * H + 1};
        BarReader.Budget room = new BarReader.Budget(PeriodBars.MEDIAN_LIMIT);
        JsonObject out = new BarReader(new HistoryService(h.manager()), room).bars(TAG, edges, PeriodBars.Value.MEDIAN);
        assertEquals(7_201, out.getAsJsonArray("counts").get(0).getAsLong(), out.toString());
        assertEquals(0, room.used(), "given back");
    }

    @Test
    void anUnknownBarPeriodIsTheModulesOwnRefusal() {
        org.junit.jupiter.api.Assertions.assertThrows(com.mustrysolutions.powerchartultra.gateway.Errors.Invalid.class,
            () -> Periods.Unit.parse("fortnight"));
    }

    // ----- an aggregate only where the historian says per sample that no sample was bad -----

    /** The aggregate reads asked for. */
    private final List<long[]> sliceReads = new CopyOnWriteArrayList<>();

    /**
     * A historian whose two slices of an hour each hold good values 5 and 7, the second also a bad
     * 1000 between them (held a millisecond: a share of good weighed by time is all but whole).
     * Its sums count the bad value too; its share of good is {@code shareOfSecond} there.
     */
    private TagHistoryManager withABadSample(double shareOfSecond) {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                long from = p.getStartDate().getTime();
                long to = p.getEndDate().getTime();
                if (p.getAliases() != null && p.getAliases().size() == 5) {
                    sliceReads.add(new long[] {from, to});
                    w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood"},
                        new Class<?>[] {Date.class, Double.class, Long.class, Double.class, Double.class, Double.class}, true, 2);
                    w.write(new Object[] {new Date(T0), 12.0, 2L, 5.0, 7.0, 100.0}, GOOD);
                    w.write(new Object[] {new Date(T0 + H), 1012.0, 3L, 5.0, 1000.0, shareOfSecond}, GOOD);
                } else {
                    rawReads.add(new long[] {from, to});
                    w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                        new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, 6);
                    QualityCode[] bad = {QualityCode.Good, QualityCode.Good, QualityCode.Bad_Failure, QualityCode.Good};
                    for (long base : new long[] {T0, T0 + H}) {
                        for (long[] point : new long[][] {{base + 60_000, 5}, {base + 120_000, 7}}) {
                            if (point[0] >= from && point[0] < to) {
                                w.write(new Object[] {"Line1/Flow", (double) point[1], 192, new Date(point[0])}, GOOD);
                            }
                        }
                    }
                    long t = T0 + H + 90_000;
                    if (t >= from && t < to) {
                        w.write(new Object[] {"Line1/Flow", 1000.0, QualityCode.Bad_Failure.getCode(), new Date(t)}, bad);
                    }
                }
                w.finish();
                return null;
            });
    }

    @Test
    void onAHistorianWhoseShareOfGoodIsWeighedByTimeEveryBarIsReadRaw() throws Exception {
        long[] edges = {T0, T0 + H, T0 + 2 * H};
        // (A bad sample held a millisecond: a share of good weighed by time is all but whole.)
        JsonObject out = new BarReader(new HistoryService(withABadSample(0.99999)), false).bars(TAG, edges,
            PeriodBars.Value.SUM);
        assertEquals(0, sliceReads.size(), "no aggregate is asked for");
        assertEquals(12.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        assertEquals(12.0, out.getAsJsonArray("v").get(1).getAsDouble(), 1e-9, "the bad 1000 left out: " + out);
    }

    @Test
    void onAHistorianThatCountsItsShareOfGoodBySampleOnlyAWholeSliceIsTakenFromItsAggregates() throws Exception {
        long[] edges = {T0, T0 + H, T0 + 2 * H};
        // (One sample of three was bad: its share is 66.7, read raw. The first slice is whole: its sum.)
        JsonObject out = new BarReader(new HistoryService(withABadSample(66.7)), true).bars(TAG, edges,
            PeriodBars.Value.SUM);
        assertEquals(1, sliceReads.size());
        assertEquals(1, rawReads.size(), "only the slice with a bad sample is read raw");
        assertEquals(T0 + H, rawReads.get(0)[0]);
        assertEquals(12.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        assertEquals(12.0, out.getAsJsonArray("v").get(1).getAsDouble(), 1e-9, "the bad 1000 left out: " + out);
        // (Not quite whole is not whole.)
        rawReads.clear();
        out = new BarReader(new HistoryService(withABadSample(99.99999)), true).bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(1, rawReads.size());
        assertEquals(12.0, out.getAsJsonArray("v").get(1).getAsDouble(), 1e-9, out.toString());
    }

    @Test
    void theStretchesWithBadSamplesAreReadRawOnlyWithinThePensBudget() throws Exception {
        long[] edges = {T0, T0 + H, T0 + 2 * H};
        // (A count of 3 at a share of 66.7: at most 5 values to read in the second slice, 7 in all.)
        rawReads.clear();
        JsonObject out = new BarReader(new HistoryService(withABadSample(66.7)), BarReader.MEDIANS, true, 5)
            .bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(1, rawReads.size(), "within the budget: the stretch read raw");
        org.junit.jupiter.api.Assertions.assertFalse(out.has("qualityMixed"), out.toString());
        // (A budget of 4: the stretch alone is over it, and so is the whole range. Nothing is read
        // raw; the aggregates as they are, the bad 1000 in the second bar, said.)
        rawReads.clear();
        sliceReads.clear();
        out = new BarReader(new HistoryService(withABadSample(66.7)), BarReader.MEDIANS, true, 4)
            .bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(0, rawReads.size(), out.toString());
        assertEquals(2, sliceReads.size(), "the slices read again as they are");
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        assertEquals(1012.0, out.getAsJsonArray("v").get(1).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("incomplete"), out.toString());
    }

    @Test
    void theValuesInASliceAreItsCountOverItsShareOfGood() {
        assertEquals(3, BarReader.SliceWriter.stored(2, 0.667));
        assertEquals(2, BarReader.SliceWriter.stored(2, 1.0));
        assertEquals(1_000_000, BarReader.SliceWriter.stored(1, 0.000001));
        assertEquals(-1, BarReader.SliceWriter.stored(2, 0.0), "no good share: cannot be counted");
        assertEquals(-1, BarReader.SliceWriter.stored(2, Double.NaN));
        assertEquals(Long.MAX_VALUE, BarReader.plus(Long.MAX_VALUE - 1, 5));
    }

    @Test
    void oneLongStretchOfBadSamplesIsNotReadRawPastTheBudget() throws Exception {
        // (Two hours a value a second, one in a thousand bad: every slice is mixed, one stretch of
        // 7,201 values. A budget of 1,000: one stretch only, but too many values in it.)
        TestHistorian h = twoHoursEverySecond();
        h.aggregating = true;
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, true, 1_000)
            .bars(TAG, TWO_HOURS, PeriodBars.Value.SUM);
        assertEquals(0, h.reads.get(), "no value read one by one");
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        assertEquals(2, out.getAsJsonArray("v").size(), out.toString());
        // (Within the budget, the same stretch is read raw: its bad values left out.)
        TestHistorian within = twoHoursEverySecond();
        within.aggregating = true;
        out = new BarReader(new HistoryService(within.manager()), BarReader.MEDIANS, true, 10_000)
            .bars(TAG, TWO_HOURS, PeriodBars.Value.MINIMUM);
        assertEquals(1, within.reads.get());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("qualityMixed"), out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.getAsJsonArray("v").get(0).getAsDouble() > 0, out.toString());
    }

    @Test
    void aSliceWithoutTheAggregateItsBarNeedsLeavesItsPeriodOutAboveTheLimit() throws Exception {
        // (The historian's slices: the first hour has its sum, the second has values but no sum.)
        TagHistoryManager noSum = (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {TagHistoryManager.class}, (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                if (p.getAliases() != null && p.getAliases().size() == 5) {
                    sliceReads.add(new long[] {p.getStartDate().getTime(), p.getEndDate().getTime()});
                    w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood"},
                        new Class<?>[] {Date.class, Double.class, Long.class, Double.class, Double.class, Double.class}, true, 4);
                    w.write(new Object[] {new Date(T0), 10.0, 2L, 4.0, 6.0, 100.0}, GOOD);
                    w.write(new Object[] {new Date(T0 + H), null, 5L, 1.0, 9.0, 100.0}, GOOD);
                    w.write(new Object[] {new Date(T0 + 2 * H), 4.0, 1L, 4.0, 4.0, 100.0}, GOOD);
                    w.write(new Object[] {new Date(T0 + 3 * H), 6.0, 1L, 6.0, 6.0, 100.0}, GOOD);
                } else if (p.getColumnAggregationModes() == null || p.getColumnAggregationModes().size() <= 1) {
                    // (A Count of the range: more than the budget.)
                    w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, 1);
                    w.write(new Object[] {new Date(T0), 9L}, new QualityCode[] {QualityCode.Good, QualityCode.Good});
                } else {
                    throw new UnsupportedOperationException();
                }
                w.finish();
                return null;
            });
        // (Two bars of two hours; the budget of 1 value is below every count.)
        long[] edges = {T0, T0 + 2 * H, T0 + 4 * H};
        JsonObject out = new BarReader(new HistoryService(noSum), BarReader.MEDIANS, false, 1).bars(TAG, edges,
            PeriodBars.Value.SUM);
        // (The first period would be 10, the second slice's values missing from it: left out, said.)
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(T0 + 2 * H, out.getAsJsonArray("t").get(0).getAsLong());
        assertEquals(10.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        // (A maximum needs no sum: both periods have it.)
        out = new BarReader(new HistoryService(noSum), BarReader.MEDIANS, false, 1).bars(TAG, edges,
            PeriodBars.Value.MAXIMUM);
        assertEquals(2, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(9.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("incomplete"), out.toString());
    }

    @Test
    void onlyAHistorianKnownToCountItsShareOfGoodBySampleIsTrustedWithIt() {
        org.junit.jupiter.api.Assertions.assertTrue(HistorianType.of("timescaledb-historian").goodBySample());
        org.junit.jupiter.api.Assertions.assertFalse(HistorianType.of("CoreHistorian").goodBySample());
        org.junit.jupiter.api.Assertions.assertFalse(HistorianType.of("SqlHistorian").goodBySample());
        org.junit.jupiter.api.Assertions.assertFalse(HistorianType.of(null).goodBySample());
    }

    // ----- reading raw is bounded: above the limit the aggregates, said to maybe hold bad values -----

    /** Two hours, a value a second (7,201), one in every 1,000 bad (its value -1,000,000). */
    private static TestHistorian twoHoursEverySecond() {
        TestHistorian h = new TestHistorian().every(T0, T0 + 2 * H, 1_000);
        for (int i = 500; i < h.points.size(); i += 1_000) {
            TestHistorian.Point x = h.points.get(i);
            h.points.set(i, new TestHistorian.Point(x.t(), -1_000_000, QualityCode.Bad_Failure.getCode()));
        }
        return h;
    }

    private static final long[] TWO_HOURS = {T0, T0 + H, T0 + 2 * H};

    @Test
    void upToTheRawLimitEveryValueIsReadAndBadOnesAreLeftOut() throws Exception {
        TestHistorian h = twoHoursEverySecond();
        h.aggregating = true;
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, false, 10_000)
            .bars(TAG, TWO_HOURS, PeriodBars.Value.MINIMUM);
        assertEquals(1, h.reads.get());
        assertEquals(0, h.sliceReads.get());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("qualityMixed"), out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.getAsJsonArray("v").get(0).getAsDouble() > 0, out.toString());
    }

    @Test
    void aboveTheRawLimitTheBarsAreTheHistoriansAggregatesAndSaySoWithoutAnyRawRead() throws Exception {
        TestHistorian h = twoHoursEverySecond();
        h.aggregating = true;
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, false, 1_000)
            .bars(TAG, TWO_HOURS, PeriodBars.Value.MINIMUM);
        assertEquals(0, h.reads.get(), "no value read one by one");
        assertEquals(1, h.sliceReads.get());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        // (The historian's minimum holds the bad value: said, not hidden.)
        assertEquals(-1_000_000, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        assertEquals(2, out.getAsJsonArray("v").size(), out.toString());
    }

    @Test
    void aHistorianThatCannotCountIsTakenAsAboveTheLimit() throws Exception {
        TestHistorian h = twoHoursEverySecond();
        h.aggregating = true;
        h.counting = false;
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, false, 10_000)
            .bars(TAG, TWO_HOURS, PeriodBars.Value.SUM);
        assertEquals(0, h.reads.get());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
    }

    @Test
    void aboveTheRawLimitWithoutAggregatesTheBarsAreRefusedWithWhy() {
        TestHistorian h = twoHoursEverySecond();
        var e = org.junit.jupiter.api.Assertions.assertThrows(com.mustrysolutions.powerchartultra.gateway.Errors.Invalid.class,
            () -> new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, false, 1_000)
                .bars(TAG, TWO_HOURS, PeriodBars.Value.SUM));
        org.junit.jupiter.api.Assertions.assertTrue(e.getMessage().contains("7201"), e.getMessage());
        assertEquals(0, h.reads.get());
    }
}
