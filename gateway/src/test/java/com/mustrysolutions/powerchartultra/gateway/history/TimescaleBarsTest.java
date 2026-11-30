package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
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
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryParams;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Bars on the TimescaleDB historian, against a historian that aggregates as it does (read in its
 * source): Count and PctGood (0 to 100) of each slice from the stored values, counting a sample as
 * good by {@code dataintegrity >= 192} (so Good_Unspecified, code 0, is not counted), Sum, Minimum,
 * Maximum and Average of a slice of 5 minutes or more from UTC rollups, each in the slice its start
 * falls in, and a rollup refreshed before a late value was stored does not hold it. Its counts and
 * shares decide nothing: within the budget every value is read raw, above it its aggregates are
 * read in slices its rollups fit.
 */
class TimescaleBarsTest {

    private static final long M = 60_000L;
    private static final long H = 3_600_000L;
    /** 2026-11-30 00:00 UTC. */
    private static final long DAY = 1_764_460_800_000L;
    private static final TagRef TAG = new TagRef("default", List.of("Line1", "Flow"));
    private static final int GOOD = QualityCode.Good.getCode();
    private static final int BAD = QualityCode.Bad.getCode();

    record Sample(long t, double v, int q, boolean late) {}

    private final List<Sample> samples = new ArrayList<>();
    /** The aggregate reads asked for: start, end, slices. */
    private final List<long[]> aggregateReads = new CopyOnWriteArrayList<>();
    /** The raw reads asked for: from, to. */
    private final List<long[]> rawReads = new CopyOnWriteArrayList<>();

    private void add(long t, double v, int q) {
        samples.add(new Sample(t, v, q, false));
    }

    private static boolean good(Sample s) {
        return s.q() >= 192;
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
                } else if (p.getReturnFormat() == com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat.Wide) {
                    // (A count of the stored values: every good one, as its Count gives.)
                    w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, 1);
                    long n = samples.stream().filter(s -> s.t() >= from && s.t() <= to && good(s)).count();
                    w.write(new Object[] {new Date(from), n}, new QualityCode[] {QualityCode.Good, QualityCode.Good});
                } else {
                    rawReads.add(new long[] {from, to});
                    w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                        new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, 2);
                    for (Sample s : samples) {
                        if (s.t() >= from && s.t() <= to) {
                            w.write(new Object[] {"Line1/Flow", s.v(), s.q(), new Date(s.t())},
                                new QualityCode[] {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good});
                        }
                    }
                }
                w.finish();
                return null;
            });
    }

    /** As the TimescaleDB historian answers sum, count, min, max, pctgood (and avg) per slice. */
    private void aggregates(TagHistoryQueryParams p, long from, long to, StreamingDatasetWriter w) throws Exception {
        int n = p.getReturnSize();
        long slice = (to - from) / n;
        aggregateReads.add(new long[] {from, to, n});
        long rollup = slice >= H ? H : slice >= 5 * M ? 5 * M : 0;
        boolean avg = p.getAliases().contains("avg");
        w.initialize(avg ? new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood", "avg"}
            : new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood"}, null, true, n);
        for (long b = from; b <= to; b += slice) {
            long end = b + slice;
            int all = 0;
            int ok = 0;
            double sum = 0;
            double lo = Double.NaN;
            double hi = Double.NaN;
            int inSum = 0;
            for (Sample s : samples) {
                if (s.t() >= b && s.t() < end && s.t() <= to) {
                    all++;
                    ok += good(s) ? 1 : 0;
                }
                // (From the stored values, or from the rollups whose start falls in this slice.)
                long at = rollup == 0 ? s.t() : Math.floorDiv(s.t(), rollup) * rollup;
                boolean inRollup = rollup == 0 || !s.late();
                if (at >= b && at < end && at >= from && at <= to && inRollup) {
                    sum += s.v();
                    inSum++;
                    lo = Double.isNaN(lo) ? s.v() : Math.min(lo, s.v());
                    hi = Double.isNaN(hi) ? s.v() : Math.max(hi, s.v());
                }
            }
            if (all == 0 && inSum == 0) {
                continue;
            }
            Object pct = all == 0 ? null : 100.0 * ok / all;
            List<Object> row = new ArrayList<>(List.of(new Date(b), sum, (long) ok, lo, hi));
            row.add(pct);
            if (avg) {
                row.add(inSum == 0 ? null : sum / inSum);
            }
            QualityCode[] q = new QualityCode[row.size()];
            java.util.Arrays.fill(q, QualityCode.Good);
            w.write(row.toArray(), q);
        }
    }

    private JsonObject bars(long[] edges, PeriodBars.Value value) throws Exception {
        return bars(edges, value, 1_000_000);
    }

    private JsonObject bars(long[] edges, PeriodBars.Value value, long rawLimit) throws Exception {
        return new BarReader(new HistoryService(historian()), BarReader.MEDIANS, HistorianType.TIMESCALEDB, rawLimit)
            .bars(TAG, edges, value);
    }

    private static double bar(JsonObject out, int i) {
        return out.getAsJsonArray("v").get(i).getAsDouble();
    }

    @Test
    void anHourOfGoodUnspecifiedSamplesItsCountLeavesOutHasItsBar() throws Exception {
        // (Code 0 is Good in 8.3.6; the historian's Count and share leave it out, so it would say
        // the hour is empty. Read raw: every one is in the bar.)
        for (int i = 0; i < 60; i++) {
            add(DAY + i * M, 2, QualityCode.Good_Unspecified.getCode());
        }
        JsonObject out = bars(new long[] {DAY, DAY + H}, PeriodBars.Value.SUM);
        assertEquals(1, rawReads.size(), out.toString());
        assertEquals(0, aggregateReads.size(), out.toString());
        assertEquals(120.0, bar(out, 0), 1e-9, out.toString());
        assertFalse(out.has("qualityMixed"), out.toString());
    }

    @Test
    void aSliceWithOneGoodSampleInAHundredIsReadRaw() throws Exception {
        add(DAY, 5, GOOD);
        for (int i = 1; i < 100; i++) {
            add(DAY + i * 2_000L, 1000, BAD);
        }
        JsonObject out = bars(new long[] {DAY, DAY + 4 * M}, PeriodBars.Value.SUM);
        assertEquals(1, rawReads.size(), out.toString());
        assertEquals(5.0, bar(out, 0), 1e-9, out.toString());
    }

    @Test
    void aSliceWhoseSamplesAreAllGoodIsReadRawToo() throws Exception {
        for (int i = 0; i < 60; i++) {
            add(DAY + i * M, i, GOOD);
        }
        JsonObject out = bars(new long[] {DAY, DAY + H}, PeriodBars.Value.SUM);
        assertEquals(1, rawReads.size(), out.toString());
        assertEquals(0, aggregateReads.size(), out.toString());
        assertEquals(1770.0, bar(out, 0), 1e-9, out.toString());
        assertFalse(out.has("qualityMixed"), out.toString());
    }

    @Test
    void aValueStoredAfterItsRollupWasRefreshedIsInItsBar() throws Exception {
        for (int i = 0; i < 60; i++) {
            samples.add(new Sample(DAY + i * M, 10, GOOD, i == 59));
        }
        JsonObject out = bars(new long[] {DAY, DAY + H, DAY + 2 * H}, PeriodBars.Value.SUM);
        assertEquals(1, rawReads.size(), out.toString());
        assertEquals(600.0, bar(out, 0), 1e-9, out.toString());
    }

    @Test
    void aboveTheBudgetOnAChartInKolkataHourlyBarsAreReadInSlicesItsRollupsFit() throws Exception {
        // (Kolkata is UTC+5:30: its hours start at half past a UTC hour, where no hourly rollup does.)
        ZoneId kolkata = ZoneId.of("Asia/Kolkata");
        long[] edges = Periods.edges(DAY + H / 2, DAY + 3 * H / 2, kolkata, 1, Periods.Unit.HOUR, 10);
        assertEquals(DAY + H / 2, edges[0]);
        // A value at 00:45 UTC belongs to the hour from 00:30, one at 01:45 to the next.
        add(DAY + 45 * M, 3, GOOD);
        add(DAY + 105 * M, 1000, GOOD);
        JsonObject out = bars(new long[] {DAY + H / 2, DAY + 3 * H / 2}, PeriodBars.Value.SUM, 0);
        assertEquals(3.0, bar(out, 0), 1e-9, out.toString());
        assertEquals(0, rawReads.size(), out.toString());
        assertTrue(out.get("qualityMixed").getAsBoolean(), out.toString());
        // (Half hours: whole 5-minute rollups, from a time they start at.)
        assertEquals(2, aggregateReads.get(0)[2]);
    }

    @Test
    void aboveTheBudgetADayOfBarsInKolkataSumsEveryValueOfItsOwnDay() throws Exception {
        ZoneId kolkata = ZoneId.of("Asia/Kolkata");
        long from = DAY - 5 * H - H / 2;
        long[] edges = Periods.edges(from, from + 2 * 24 * H, kolkata, 1, Periods.Unit.DAY, 10);
        assertEquals(3, edges.length);
        // (The last value of the first day, a quarter past its last UTC hour's start, and the first of the next.)
        add(edges[1] - 15 * M, 2, GOOD);
        add(edges[1] + 15 * M, 40, GOOD);
        JsonObject out = bars(edges, PeriodBars.Value.SUM, 1);
        assertEquals(2.0, bar(out, 0), 1e-9, out.toString());
        assertEquals(40.0, bar(out, 1), 1e-9, out.toString());
        assertEquals(0, rawReads.size(), out.toString());
        long slice = (aggregateReads.get(0)[1] - aggregateReads.get(0)[0]) / aggregateReads.get(0)[2];
        assertTrue(slice < H && slice % (5 * M) == 0, "slice " + slice);
    }
}
