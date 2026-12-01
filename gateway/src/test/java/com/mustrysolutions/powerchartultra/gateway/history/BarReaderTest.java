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
                if (count(p, w, 5)) {
                    return null;
                }
                if (p.getAliases() != null && p.getAliases().contains("sum")) {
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

    /** A Count of the whole range ({@code n}) when that is what is asked: then true, answered. */
    private static boolean count(TagHistoryQueryParams p, StreamingDatasetWriter w, long n) throws Exception {
        if (p.getAggregationMode() != com.inductiveautomation.ignition.common.sqltags.history.AggregationMode.Count
                || (p.getColumnAggregationModes() != null && p.getColumnAggregationModes().size() > 1)) {
            return false;
        }
        w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, 1);
        w.write(new Object[] {p.getStartDate(), n}, new QualityCode[] {QualityCode.Good, QualityCode.Good});
        w.finish();
        return true;
    }

    @Test
    void aboveTheBudgetASliceWhoseCountIsUnknownLeavesItsPeriodOutWithWhy() throws Exception {
        // (Two bars: three hours, then one; slices of an hour fit both. Five values, a budget of one.)
        long[] edges = {T0, T0 + 3 * H, T0 + 4 * H};
        JsonObject out = new BarReader(new HistoryService(historian()), BarReader.MEDIANS, HistorianType.UNKNOWN, 1)
            .bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(0, rawReads.size(), out.toString());
        // (The first period would be the first slice's sum alone: no bar, rather than a part of one.)
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(T0 + 3 * H, out.getAsJsonArray("t").get(0).getAsLong(), out.toString());
        assertEquals(4.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
    }

    @Test
    void aPositiveCountMarkedBadLeavesItsPeriodOutAsIncomplete() throws Exception {
        // (A sum of 5 values over a count of 5 the historian marks bad: no mean of it, no count bar.)
        QualityCode[] badCount = {QualityCode.Good, QualityCode.Good, QualityCode.Bad, QualityCode.Good,
            QualityCode.Good, QualityCode.Good};
        for (PeriodBars.Value value : List.of(PeriodBars.Value.AVERAGE, PeriodBars.Value.COUNT, PeriodBars.Value.SUM)) {
            PeriodBars bars = new PeriodBars(new long[] {T0, T0 + H, T0 + 2 * H}, value);
            BarReader.SliceWriter w = new BarReader.SliceWriter(bars);
            w.write(new Object[] {new Date(T0), 50.0, 5L, 1.0, 19.0, 100.0}, badCount);
            w.write(new Object[] {new Date(T0 + H), 8.0, 2L, 3.0, 5.0, 100.0}, GOOD);
            JsonObject out = bars.toJson();
            assertEquals(1, out.getAsJsonArray("v").size(), value + " " + out);
            assertEquals(T0 + H, out.getAsJsonArray("t").get(0).getAsLong(), value + " " + out);
            org.junit.jupiter.api.Assertions.assertTrue(out.has("incomplete"), value + " " + out);
        }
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
    void aMedianOnAHistorianThatUndercountsIsMadeWithinTheRealLimit() throws Exception {
        // (Its Count says 0 of the 3,601 values stored in an hour, as the TimescaleDB historian's
        // leaves Good_Unspecified out: the room grows with the rows, the gateway's budget kept.)
        TestHistorian h = new TestHistorian().every(T0, T0 + H, 1_000);
        h.counted = n -> 0;
        long[] edges = {T0, T0 + H + 1};
        BarReader.Budget room = new BarReader.Budget(BarReader.MEDIAN_BUDGET);
        JsonObject out = new BarReader(new HistoryService(h.manager()), room).bars(TAG, edges, PeriodBars.Value.MEDIAN);
        assertEquals(3_601, out.getAsJsonArray("counts").get(0).getAsLong(), out.toString());
        assertEquals(0, room.used(), "given back");
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aMedianCountsEveryRowAgainstItsLimitAndIsRefusedOnlyAboveIt() throws Exception {
        TestHistorian h = new TestHistorian().every(T0, T0 + 2 * H, 1_000);
        h.counted = n -> 0;
        long[] edges = {T0, T0 + 2 * H + 1};
        BarReader.Budget room = new BarReader.Budget(BarReader.MEDIAN_BUDGET);
        // (A limit of 7,201: exactly what is stored is made.)
        assertEquals(7_201, new BarReader(new HistoryService(h.manager()), room, HistorianType.UNKNOWN, 7_201)
            .bars(TAG, edges, PeriodBars.Value.MEDIAN).getAsJsonArray("counts").get(0).getAsLong());
        // (One less: refused after the read, drained, never stopped.)
        com.mustrysolutions.powerchartultra.gateway.Errors.Invalid e = org.junit.jupiter.api.Assertions.assertThrows(
            com.mustrysolutions.powerchartultra.gateway.Errors.Invalid.class,
            () -> new BarReader(new HistoryService(h.manager()), room, HistorianType.UNKNOWN, 7_200)
                .bars(TAG, edges, PeriodBars.Value.MEDIAN));
        assertEquals("A median reads every stored value, and this range holds more than 7200: pick a shorter range or "
            + "another value per bar.", e.getMessage());
        assertEquals(0, room.used(), "given back");
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aMedianWhoseRowsFindNoRoomLeftIsBusyAndGivesItsRoomBack() throws Exception {
        TestHistorian h = new TestHistorian().every(T0, T0 + H, 1_000);
        h.counted = n -> 0;
        long[] edges = {T0, T0 + H + 1};
        // (Room for 1,500 values over the gateway: the first 1,000 taken at once, then row by row.)
        BarReader.Budget budget = new BarReader.Budget(1_500);
        HistoryService.Busy busy = org.junit.jupiter.api.Assertions.assertThrows(HistoryService.Busy.class,
            () -> new BarReader(new HistoryService(h.manager()), budget).bars(TAG, edges, PeriodBars.Value.MEDIAN));
        org.junit.jupiter.api.Assertions.assertTrue(busy.getMessage().contains("Medians"), busy.getMessage());
        assertEquals(0, budget.used());
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aMediansRoomGrowsInPartsUpToItsLimitOnly() {
        BarReader.Budget budget = new BarReader.Budget(1_000_000);
        try (BarReader.Room room = new BarReader.Room(budget, 250_000)) {
            org.junit.jupiter.api.Assertions.assertTrue(room.cover(10));
            assertEquals(BarReader.MEDIAN_GROWTH, room.held());
            org.junit.jupiter.api.Assertions.assertTrue(room.cover(BarReader.MEDIAN_GROWTH + 1));
            assertEquals(2 * BarReader.MEDIAN_GROWTH, room.held());
            org.junit.jupiter.api.Assertions.assertTrue(room.cover(250_000));
            assertEquals(250_000, room.held());
            org.junit.jupiter.api.Assertions.assertFalse(room.cover(250_001));
            assertEquals(250_000, budget.used());
        }
        assertEquals(0, budget.used());
    }

    @Test
    void anUnknownBarPeriodIsTheModulesOwnRefusal() {
        org.junit.jupiter.api.Assertions.assertThrows(com.mustrysolutions.powerchartultra.gateway.Errors.Invalid.class,
            () -> Periods.Unit.parse("fortnight"));
    }

    // ----- no historian's count or share of good decides what is read -----

    /** The aggregate reads asked for. */
    private final List<long[]> sliceReads = new CopyOnWriteArrayList<>();

    /**
     * A historian whose two slices of an hour each hold good values 5 and 7, the second also a bad
     * 1000 between them. Its sums count the bad value too; its share of good is {@code shareOfSecond}
     * there, and its Count of the range {@code counted}.
     */
    private TagHistoryManager withABadSample(double shareOfSecond, long counted) {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                long from = p.getStartDate().getTime();
                long to = p.getEndDate().getTime();
                if (count(p, w, counted)) {
                    return null;
                }
                if (p.getAliases() != null && p.getAliases().contains("sum")) {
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
    void onEveryHistorianEveryBarWithinTheBudgetIsReadRawWhateverItsShareOfGoodSays() throws Exception {
        long[] edges = {T0, T0 + H, T0 + 2 * H};
        // (Its share of good says every sample is good, and its count leaves the bad one out, as the
        // TimescaleDB historian's may: neither decides, every value is read and the bad 1000 left out.)
        for (HistorianType type : new HistorianType[] {HistorianType.UNKNOWN, HistorianType.TIMESCALEDB}) {
            rawReads.clear();
            sliceReads.clear();
            JsonObject out = new BarReader(new HistoryService(withABadSample(100.0, 4)), BarReader.MEDIANS, type, 5)
                .bars(TAG, edges, PeriodBars.Value.SUM);
            assertEquals(0, sliceReads.size(), "no aggregate is asked for");
            assertEquals(1, rawReads.size());
            assertEquals(12.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
            assertEquals(12.0, out.getAsJsonArray("v").get(1).getAsDouble(), 1e-9, "the bad 1000 left out: " + out);
            org.junit.jupiter.api.Assertions.assertFalse(out.has("qualityMixed"), out.toString());
        }
    }

    @Test
    void aboveTheBudgetTheAggregatesAreTakenAsTheyAreAndSaidToMaybeHoldBadValues() throws Exception {
        long[] edges = {T0, T0 + H, T0 + 2 * H};
        // (Five values counted, a budget of four: nothing read raw, also on the TimescaleDB historian
        // whose share says the first slice is whole.)
        JsonObject out = new BarReader(new HistoryService(withABadSample(66.7, 5)), BarReader.MEDIANS,
            HistorianType.TIMESCALEDB, 4).bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(0, rawReads.size(), out.toString());
        assertEquals(1, sliceReads.size());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        assertEquals(12.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        assertEquals(1012.0, out.getAsJsonArray("v").get(1).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("incomplete"), out.toString());
    }

    @Test
    void aSliceWithoutTheAggregateItsBarNeedsLeavesItsPeriodOutAboveTheLimit() throws Exception {
        // (The historian's slices: the first hour has its sum, the second has values but no sum.)
        TagHistoryManager noSum = (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {TagHistoryManager.class}, (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                if (p.getAliases() != null && p.getAliases().contains("sum")) {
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
        JsonObject out = new BarReader(new HistoryService(noSum), BarReader.MEDIANS, HistorianType.UNKNOWN, 1).bars(TAG, edges,
            PeriodBars.Value.SUM);
        // (The first period would be 10, the second slice's values missing from it: left out, said.)
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(T0 + 2 * H, out.getAsJsonArray("t").get(0).getAsLong());
        assertEquals(10.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        // (A maximum needs no sum: both periods have it.)
        out = new BarReader(new HistoryService(noSum), BarReader.MEDIANS, HistorianType.UNKNOWN, 1).bars(TAG, edges,
            PeriodBars.Value.MAXIMUM);
        assertEquals(2, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(9.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("incomplete"), out.toString());
    }

    // ----- a planned slice the historian gave no row for -----

    /**
     * A historian whose aggregate reads give a row of sum 1, count 1 for each slice asked for that
     * starts before {@code until}, except the slice starting at {@code skipped}; nine values counted.
     */
    private TagHistoryManager slicesExcept(long skipped, long until) {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                if (count(p, w, 9)) {
                    return null;
                }
                long from = p.getStartDate().getTime();
                long to = p.getEndDate().getTime();
                int n = p.getReturnSize();
                long slice = (to - from) / n;
                sliceReads.add(new long[] {from, to, slice});
                w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max"},
                    new Class<?>[] {Date.class, Double.class, Long.class, Double.class, Double.class}, true, n);
                for (int k = 0; k < n; k++) {
                    long t = from + k * slice;
                    if (t != skipped && t < until) {
                        w.write(new Object[] {new Date(t), 1.0, 1L, 1.0, 1.0}, GOOD);
                    }
                }
                w.finish();
                return null;
            });
    }

    @Test
    void aSliceTheHistorianGaveNoRowForLeavesItsPeriodOutUnlessItLeavesEmptySlicesOut() throws Exception {
        // (Two days; on an unknown historian read in slices of two hours, the TimescaleDB one in days.)
        long day = 24 * H;
        long[] edges = {T0, T0 + day, T0 + 2 * day};
        JsonObject out = new BarReader(new HistoryService(slicesExcept(T0 + 4 * H, Long.MAX_VALUE)), BarReader.MEDIANS,
            HistorianType.UNKNOWN, 1).bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(2 * H, sliceReads.get(0)[2], "slices of two hours");
        // (The first day would be the sum of 11 of its 12 slices: no bar, said.)
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(T0 + day, out.getAsJsonArray("t").get(0).getAsLong(), out.toString());
        assertEquals(12.0, out.getAsJsonArray("v").get(0).getAsDouble(), 1e-9, out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        // (The Core historian answers every slice, an empty one too: one missing is as unsure.)
        sliceReads.clear();
        out = new BarReader(new HistoryService(slicesExcept(T0 + 4 * H, Long.MAX_VALUE)), BarReader.MEDIANS,
            HistorianType.CORE, 1).bars(TAG, edges, PeriodBars.Value.SUM);
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        // (The TimescaleDB historian leaves a slice with nothing stored out: an empty day, no bar, not unsure.)
        sliceReads.clear();
        out = new BarReader(new HistoryService(slicesExcept(T0, Long.MAX_VALUE)), BarReader.MEDIANS,
            HistorianType.TIMESCALEDB, 1).bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(day, sliceReads.get(0)[2], "slices of a day");
        assertEquals(1, out.getAsJsonArray("v").size(), out.toString());
        assertEquals(T0 + day, out.getAsJsonArray("t").get(0).getAsLong(), out.toString());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("incomplete"), out.toString());
    }

    @Test
    void aSinglePeriodWithheldForASliceTheHistorianGaveNoRowForIsAnEmptyIncompleteAnswer() throws Exception {
        // (One day read in slices of two hours; the historian gives no row for one of them.)
        long[] edges = {T0, T0 + 24 * H};
        JsonObject out = new BarReader(new HistoryService(slicesExcept(T0 + 4 * H, Long.MAX_VALUE)), BarReader.MEDIANS,
            HistorianType.UNKNOWN, 1).bars(TAG, edges, PeriodBars.Value.SUM);
        // (No bar rather than the sum of 11 of its 12 slices, and said so: not "gives no sums".)
        assertEquals(0, out.getAsJsonArray("v").size(), out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), out.toString());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
    }

    /** A historian of five values in [T0, T0+H) whose one slice is this row, with these qualities. */
    private TagHistoryManager oneSlice(Object[] row, QualityCode[] qualities) {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                if (count(p, w, 5)) {
                    return null;
                }
                if (p.getAliases() == null || !p.getAliases().contains("sum")) {
                    throw new AssertionError("Above the budget: no raw read.");
                }
                w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood"},
                    new Class<?>[] {Date.class, Double.class, Long.class, Double.class, Double.class, Double.class}, true, 1);
                w.write(row, qualities);
                w.finish();
                return null;
            });
    }

    @Test
    void aSinglePeriodAboveTheBudgetWithASumAndAnUncertainCountIsAnEmptyIncompleteAnswer() throws Exception {
        // (One bar of an hour, five values over a budget of one; its Sum is there, its Count uncertain.)
        QualityCode[] uncertainCount = {QualityCode.Good, QualityCode.Good, QualityCode.Uncertain, QualityCode.Good,
            QualityCode.Good, QualityCode.Good};
        for (PeriodBars.Value value : List.of(PeriodBars.Value.SUM, PeriodBars.Value.AVERAGE, PeriodBars.Value.COUNT)) {
            JsonObject out = new BarReader(new HistoryService(oneSlice(new Object[] {new Date(T0), 50.0, 5L, 1.0, 19.0,
                100.0}, uncertainCount)), BarReader.MEDIANS, HistorianType.UNKNOWN, 1)
                .bars(TAG, new long[] {T0, T0 + H}, value);
            // (Withheld, and said so: not "gives no sums".)
            assertEquals(0, out.getAsJsonArray("v").size(), value + " " + out);
            org.junit.jupiter.api.Assertions.assertTrue(out.get("incomplete").getAsBoolean(), value + " " + out);
            org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), value + " " + out);
        }
    }

    @Test
    void aReadThatSucceedsWithoutAnyAggregateGivesNoSums() {
        // (Its one row holds neither a count nor an aggregate: the historian gives none for these bars.)
        QualityCode[] none = {QualityCode.Good, QualityCode.Bad_Failure, QualityCode.Bad_Failure, QualityCode.Bad_Failure,
            QualityCode.Bad_Failure, QualityCode.Bad_Failure};
        var e = org.junit.jupiter.api.Assertions.assertThrows(com.mustrysolutions.powerchartultra.gateway.Errors.Invalid.class,
            () -> new BarReader(new HistoryService(oneSlice(new Object[] {new Date(T0), null, null, null, null, null},
                none)), BarReader.MEDIANS, HistorianType.UNKNOWN, 1).bars(TAG, new long[] {T0, T0 + H}, PeriodBars.Value.SUM));
        org.junit.jupiter.api.Assertions.assertTrue(e.getMessage().contains("gives no sums"), e.getMessage());
    }

    @Test
    void aSliceStartingAfterNowIsNoSliceMissed() throws Exception {
        // (Four hourly bars from two hours ago: the slice still to come has no row.)
        long now = System.currentTimeMillis();
        long from = Math.floorDiv(now, H) * H - 2 * H;
        long[] edges = {from, from + H, from + 2 * H, from + 3 * H, from + 4 * H};
        JsonObject out = new BarReader(new HistoryService(slicesExcept(-1, now)), BarReader.MEDIANS,
            HistorianType.UNKNOWN, 1).bars(TAG, edges, PeriodBars.Value.SUM);
        assertEquals(H, sliceReads.get(0)[2], "slices of an hour");
        assertEquals(3, out.getAsJsonArray("v").size(), out.toString());
        org.junit.jupiter.api.Assertions.assertFalse(out.has("incomplete"), out.toString());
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
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, HistorianType.UNKNOWN, 10_000)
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
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, HistorianType.UNKNOWN, 1_000)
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
        JsonObject out = new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, HistorianType.UNKNOWN, 10_000)
            .bars(TAG, TWO_HOURS, PeriodBars.Value.SUM);
        assertEquals(0, h.reads.get());
        org.junit.jupiter.api.Assertions.assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
    }

    @Test
    void aboveTheRawLimitAHistorianWithoutAggregatesFailsWithItsOwnError() {
        // (Its aggregate read fails: that failure goes out as it is, under a reference, never taken
        // for a historian that gives no sums.)
        TestHistorian h = twoHoursEverySecond();
        var e = org.junit.jupiter.api.Assertions.assertThrows(UnsupportedOperationException.class,
            () -> new BarReader(new HistoryService(h.manager()), BarReader.MEDIANS, HistorianType.UNKNOWN, 1_000)
                .bars(TAG, TWO_HOURS, PeriodBars.Value.SUM));
        org.junit.jupiter.api.Assertions.assertTrue(e.getMessage().contains("No aggregates"), e.getMessage());
        assertEquals(0, h.reads.get());
    }
}
