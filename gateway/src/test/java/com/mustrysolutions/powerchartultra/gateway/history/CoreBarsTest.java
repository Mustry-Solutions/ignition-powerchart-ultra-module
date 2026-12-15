package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryParams;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Bars above the raw budget, and lines, on the Core historian, against a historian that aggregates an analog
 * tag as it does (8.3.6, measured with one value a second over 31 days): the Count of each slice
 * the read asks for, from its start, but the Sum, Minimum and Maximum in windows on whole
 * multiples of the slice's length since 1970 (UTC), the first cut short at the read's start and
 * the k-th window given in the k-th row (so the last one falls off). A day of bars in Brussels,
 * from 23:00 UTC, was summed over the hour to the next UTC midnight and then over UTC days.
 */
class CoreBarsTest {

    private static final long M = 60_000L;
    private static final long H = 3_600_000L;
    private static final long D = 24 * H;
    private static final TagRef TAG = new TagRef("default", List.of("Line1", "Flow"));
    private static final ZoneId BRUSSELS = ZoneId.of("Europe/Brussels");

    /** One value a minute: its time, the epoch minute as its value. */
    private final List<long[]> samples = new ArrayList<>();
    /** The aggregate reads asked for: start, end, slices. */
    private final List<long[]> aggregateReads = new CopyOnWriteArrayList<>();

    private void everyMinute(long from, long to) {
        for (long t = from; t < to; t += M) {
            samples.add(new long[] {t, t / M});
        }
    }

    private TagHistoryManager historian() {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                long from = p.getStartDate().getTime();
                long to = p.getEndDate().getTime();
                if (p.getAliases() != null && p.getAliases().contains("sum")) {
                    aggregates(p, from, to, w);
                } else if (p.getAliases() != null && p.getAliases().contains("avg")) {
                    lineAggregates(p, from, to, w);
                } else if (p.getReturnFormat() == ReturnFormat.Wide) {
                    // (A count of the range: more than the budget, so the aggregates are read.)
                    w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, 1);
                    long n = samples.stream().filter(s -> s[0] >= from && s[0] <= to).count();
                    w.write(new Object[] {new Date(from), n}, new QualityCode[] {QualityCode.Good, QualityCode.Good});
                } else if (rawAllowed) {
                    // (A line's search for its last stored value: a few minutes before its end.)
                    w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                        new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, 0);
                    QualityCode[] q = {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good};
                    for (long[] s : samples) {
                        if (s[0] >= from && s[0] <= to) {
                            w.write(new Object[] {"Line1/Flow", (double) s[1], 192, new Date(s[0])}, q);
                        }
                    }
                } else {
                    throw new AssertionError("no raw read above the budget");
                }
                w.finish();
                return null;
            });
    }

    /** Whether raw reads are answered (a line looks up its last stored value); bars above the budget read none. */
    private boolean rawAllowed;

    /**
     * As the Core historian answers a line's mean, minimum, maximum, count and share of good per
     * slice of an analog tag: the mean, minimum and maximum in its windows on multiples of the
     * slice since 1970 (the first cut at the read's start, the k-th in the k-th row), the count and
     * the share of good in the read's own slices; an empty slice's count 0 beside numbers of no meaning.
     */
    private void lineAggregates(TagHistoryQueryParams p, long from, long to, StreamingDatasetWriter w) throws Exception {
        int n = p.getReturnSize();
        long slice = (to - from) / n;
        aggregateReads.add(new long[] {from, to, n});
        w.initialize(new String[] {"t_stamp", "avg", "min", "max", "count", "pctgood"}, null, true, n);
        long window = from;
        for (int k = 0; k < n; k++) {
            long b = from + k * slice;
            long end = Math.floorDiv(window, slice) * slice + slice;
            long count = 0;
            long inWindow = 0;
            double sum = 0;
            double lo = Double.NaN;
            double hi = Double.NaN;
            for (long[] s : samples) {
                if (s[0] >= b && s[0] < b + slice && s[0] <= to) {
                    count++;
                }
                if (s[0] >= window && s[0] < end && s[0] <= to) {
                    inWindow++;
                    sum += s[1];
                    lo = Double.isNaN(lo) ? s[1] : Math.min(lo, s[1]);
                    hi = Double.isNaN(hi) ? s[1] : Math.max(hi, s[1]);
                }
            }
            window = end;
            QualityCode[] q = new QualityCode[6];
            java.util.Arrays.fill(q, QualityCode.Good);
            if (inWindow == 0) {
                w.write(new Object[] {new Date(b), 507.5, 505.0, 510.0, count, 1.0}, q);
            } else {
                w.write(new Object[] {new Date(b), sum / inWindow, lo, hi, count, 1.0}, q);
            }
        }
    }

    /** As the Core historian answers sum, count, min, max per slice of an analog tag. */
    private void aggregates(TagHistoryQueryParams p, long from, long to, StreamingDatasetWriter w) throws Exception {
        int n = p.getReturnSize();
        long slice = (to - from) / n;
        aggregateReads.add(new long[] {from, to, n});
        w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max"}, null, true, n);
        long window = from;
        for (int k = 0; k < n; k++) {
            long b = from + k * slice;
            // (The k-th window on multiples of the slice since 1970, the first from the read's start.)
            long end = Math.floorDiv(window, slice) * slice + slice;
            long count = 0;
            double sum = 0;
            double lo = Double.NaN;
            double hi = Double.NaN;
            for (long[] s : samples) {
                if (s[0] >= b && s[0] < b + slice && s[0] <= to) {
                    count++;
                }
                if (s[0] >= window && s[0] < end && s[0] <= to) {
                    sum += s[1];
                    lo = Double.isNaN(lo) ? s[1] : Math.min(lo, s[1]);
                    hi = Double.isNaN(hi) ? s[1] : Math.max(hi, s[1]);
                }
            }
            window = end;
            QualityCode[] q = new QualityCode[5];
            java.util.Arrays.fill(q, QualityCode.Good);
            if (count == 0) {
                w.write(new Object[] {new Date(b), null, null, null, null},
                    new QualityCode[] {QualityCode.Good, QualityCode.Bad_NotFound, QualityCode.Bad_NotFound,
                        QualityCode.Bad_NotFound, QualityCode.Bad_NotFound});
            } else {
                w.write(new Object[] {new Date(b), sum, count, lo, hi}, q);
            }
        }
    }

    private JsonObject bars(long[] edges, PeriodBars.Value value) throws Exception {
        return new BarReader(new HistoryService(historian()), BarReader.MEDIANS, HistorianType.of("CoreHistorian"), 1)
            .bars(TAG, edges, value);
    }

    private static double bar(JsonObject out, int i) {
        return out.getAsJsonArray("v").get(i).getAsDouble();
    }

    /** The sum, minimum and maximum of the epoch minutes in [from, to), one a minute. */
    private static double[] expected(long from, long to) {
        long a = from / M;
        long b = to / M - 1;
        return new double[] {(a + b) * (b - a + 1) / 2.0, a, b};
    }

    private void assertDays(long[] edges, PeriodBars.Value value) throws Exception {
        JsonObject out = bars(edges, value);
        assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        for (int k = 0; k + 1 < edges.length; k++) {
            double[] e = expected(edges[k], edges[k + 1]);
            double want = switch (value) {
                case SUM -> e[0];
                case AVERAGE -> e[0] / ((edges[k + 1] - edges[k]) / M);
                case MINIMUM -> e[1];
                case MAXIMUM -> e[2];
                default -> throw new AssertionError(value);
            };
            assertEquals(want, bar(out, k), 1e-6, "bar " + k + ": " + out);
        }
    }

    @Test
    void aboveTheBudgetDaysInBrusselsEachHoldTheirOwnDay() throws Exception {
        // (Midnight in Brussels is 23:00 UTC in winter; three whole days and nothing else stored.)
        long[] edges = Periods.edges(1_793_401_200_000L, 1_793_401_200_000L + 3 * D, BRUSSELS, 1, Periods.Unit.DAY, 10);
        assertEquals(4, edges.length);
        everyMinute(edges[0], edges[3]);
        for (PeriodBars.Value v : new PeriodBars.Value[] {PeriodBars.Value.SUM, PeriodBars.Value.AVERAGE,
            PeriodBars.Value.MINIMUM, PeriodBars.Value.MAXIMUM}) {
            assertDays(edges, v);
        }
        // (Slices on whole UTC hours: an hour divides both the day and 23:00 UTC.)
        long[] read = aggregateReads.get(0);
        assertEquals(H, (read[1] - read[0]) / read[2]);
    }

    @Test
    void aboveTheBudgetTheDayStillOpenHoldsOnlyWhatWasStoredInIt() throws Exception {
        long[] edges = Periods.edges(1_793_401_200_000L, 1_793_401_200_000L + 2 * D, BRUSSELS, 1, Periods.Unit.DAY, 10);
        // (The second day has values until 06:47 only.)
        everyMinute(edges[0], edges[1] + 6 * H + 47 * M);
        JsonObject out = bars(edges, PeriodBars.Value.SUM);
        assertEquals(expected(edges[0], edges[1])[0], bar(out, 0), 1e-6, out.toString());
        assertEquals(expected(edges[1], edges[1] + 6 * H + 47 * M)[0], bar(out, 1), 1e-6, out.toString());
        assertEquals(24 * 60 + 6 * 60 + 47, out.getAsJsonArray("counts").get(0).getAsLong()
            + out.getAsJsonArray("counts").get(1).getAsLong());
    }

    @Test
    void aboveTheBudgetDaysInKolkataAndWeeksInBrusselsHoldTheirOwnPeriods() throws Exception {
        // (Kolkata, UTC+5:30: its days start at 18:30 UTC, on half hours.)
        long[] days = Periods.edges(1_793_401_200_000L, 1_793_401_200_000L + 2 * D, ZoneId.of("Asia/Kolkata"), 1,
            Periods.Unit.DAY, 10);
        everyMinute(days[0], days[days.length - 1]);
        assertDays(days, PeriodBars.Value.SUM);
        long[] read = aggregateReads.get(0);
        assertEquals(30 * M, (read[1] - read[0]) / read[2]);
        // Weeks from Monday 00:00 in Brussels (a Sunday 23:00 UTC; weeks since 1970 start on a Thursday).
        samples.clear();
        aggregateReads.clear();
        long[] weeks = Periods.edges(1_794_006_000_000L, 1_794_006_000_000L + 14 * D, BRUSSELS, 1, Periods.Unit.WEEK, 10);
        everyMinute(weeks[0], weeks[weeks.length - 1]);
        assertDays(weeks, PeriodBars.Value.SUM);
        assertDays(weeks, PeriodBars.Value.MAXIMUM);
    }

    // ----- lines -----

    /** A line of {@code buckets} slices over [from, to], read through its aggregates (the raw budget is 10). */
    private Series line(long from, long to, int buckets) throws Exception {
        rawAllowed = true;
        return new HistoryService(historian()).query(TAG, from, to, 10, buckets, false, 0,
            HistorianType.of("CoreHistorian"));
    }

    /** The slice of the line whose maximum is {@code value}: its time, or -1 when none. */
    private static long sliceWithMax(Series s, double value) {
        for (int i = 0; i < s.size(); i++) {
            if (s.max(i) != null && s.max(i) == value) {
                return s.time(i);
            }
        }
        return -1;
    }

    @Test
    void aLinesSpikeIsInTheSliceOfItsOwnTimeOnTheCoreHistorian() throws Exception {
        // Hourly slices of a range that starts at 00:30 UTC: the Core historian takes an analog
        // tag's mean, minimum and maximum in whole UTC hours, whatever the read's start.
        long day = 1_793_404_800_000L; // (a UTC midnight)
        long from = day + 30 * M;
        everyMinute(day, day + 2 * D);
        long spike = day + 5 * H + 10 * M;
        samples.add(new long[] {spike, 1_000_000_000L});
        samples.sort((a, b) -> Long.compare(a[0], b[0]));
        Series s = line(from, from + 24 * H, 24);
        long at = sliceWithMax(s, 1_000_000_000d);
        assertTrue(at >= 0, s.toJson().toString());
        // (Drawn in the slice that holds its time: from 05:00, never at 05:30 as a slice from the read's start.)
        assertEquals(day + 5 * H, at);
        // (Read on the historian's own hours: from 00:00, every row's count of the hour its aggregates are of.)
        long[] read = aggregateReads.get(0);
        assertEquals(day, read[0]);
        assertEquals(H, (read[1] - read[0]) / read[2]);
    }

    @Test
    void aLinesSpikeInItsLastPartialHourIsNotDroppedOnTheCoreHistorian() throws Exception {
        long day = 1_793_404_800_000L;
        long from = day + 30 * M;
        everyMinute(day, day + 2 * D);
        // (In the last half hour of the range: past the last whole window of a read from 00:30.)
        long spike = from + 24 * H - 15 * M;
        samples.add(new long[] {spike, 1_000_000_000L});
        samples.sort((a, b) -> Long.compare(a[0], b[0]));
        Series s = line(from, from + 24 * H, 24);
        assertEquals(day + 24 * H, sliceWithMax(s, 1_000_000_000d), s.toJson().toString());
        // (And the first slice, whole from 00:00, leads the line at or before the range's start.)
        assertTrue(s.time(0) <= from);
    }
}
