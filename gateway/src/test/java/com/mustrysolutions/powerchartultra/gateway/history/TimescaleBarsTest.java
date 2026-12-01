package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.ZoneId;
import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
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

    private final AggregatingHistorian historian = new AggregatingHistorian(AggregatingHistorian.Kind.TIMESCALEDB);
    private final List<AggregatingHistorian.Sample> samples = historian.samples;
    /** The aggregate reads asked for: start, end, slices. */
    private final List<long[]> aggregateReads = historian.aggregateReads;
    /** The raw reads asked for: from, to. */
    private final List<long[]> rawReads = historian.rawReads;

    private void add(long t, double v, int q) {
        historian.add(t, v, q);
    }

    private JsonObject bars(long[] edges, PeriodBars.Value value) throws Exception {
        return bars(edges, value, 1_000_000);
    }

    private JsonObject bars(long[] edges, PeriodBars.Value value, long rawLimit) throws Exception {
        return new BarReader(new HistoryService(historian.manager()), BarReader.MEDIANS, HistorianType.TIMESCALEDB, rawLimit)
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
            samples.add(new AggregatingHistorian.Sample(DAY + i * M, 10, GOOD, i == 59));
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
    @Test
    void aRangeWithNothingStoredHasNoBarsRatherThanAFailure() throws Exception {
        // (It answers no Count row for a range with nothing stored: an empty range, not a Count it
        // cannot give, so no aggregate read is made and nothing is said to be missing.)
        add(DAY - 2 * H, 7, GOOD);
        add(DAY + 5 * H, 9, GOOD);
        for (PeriodBars.Value value : new PeriodBars.Value[] {PeriodBars.Value.SUM, PeriodBars.Value.AVERAGE,
            PeriodBars.Value.MEDIAN}) {
            JsonObject out = bars(new long[] {DAY, DAY + H, DAY + 2 * H}, value);
            assertEquals(0, out.getAsJsonArray("v").size(), out.toString());
            assertFalse(out.has("qualityMixed"), out.toString());
            assertFalse(out.has("incomplete"), out.toString());
        }
        assertEquals(0, aggregateReads.size());
    }

    @Test
    void noCountRowIsAnEmptyRangeOnlyOnAHistorianThatLeavesEmptySlicesOut() {
        HistoryService history = new HistoryService(historian.manager());
        add(DAY + 30 * 86_400_000L, 1, GOOD);
        // (Over 40 days, two slices of a count; the first holds nothing and has no row, which the
        // platform answers with no value and Bad_NotFound.)
        assertEquals(0, history.countPoints(TAG, DAY, DAY + H, HistorianType.TIMESCALEDB));
        assertEquals(1, history.countPoints(TAG, DAY, DAY + 40 * 86_400_000L, HistorianType.TIMESCALEDB));
        // Of a historian nothing is known of, that row is an empty slice, as the Core historian's
        // for a text tag: a count of 0, after which the range is read raw all the same.
        assertEquals(0, history.countPoints(TAG, DAY, DAY + H, HistorianType.UNKNOWN));
        assertEquals(0, history.countPoints(TAG, DAY, DAY + H));
        assertTrue(HistorianType.TIMESCALEDB.omitsEmptySlices());
        assertFalse(HistorianType.CORE.omitsEmptySlices());
        assertFalse(HistorianType.UNKNOWN.omitsEmptySlices());
    }
}
