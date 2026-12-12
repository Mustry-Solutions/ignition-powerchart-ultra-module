package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.GOOD;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.H;
import static com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.M;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.history.AggregatingHistorian.Kind;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.StoreRate;

/**
 * A line's provisional slices ({@link HistoryService#provisional}): handed over once before the whole
 * read of a line read aggregated, without the share of good (and without the Count where the
 * historian leaves a slice with nothing stored out), and the line answered the same as without them.
 */
class ProvisionalReadsTest {

    /** 2026-11-30 00:00 UTC. */
    private static final long DAY = 1_764_460_800_000L;
    private static final TagRef TAG = new TagRef("default", List.of("Line1", "Flow"));

    /** A read and what it handed over first. */
    private record Got(HistoryService.Read read, List<Series> early) {}

    private static Got read(AggregatingHistorian h, long from, long to, int rawLimit, long gapAfter, boolean wasAggregated,
            boolean discrete, HistorianType type) throws Exception {
        List<Series> early = new ArrayList<>();
        HistoryService.Read r = new HistoryService(h.manager()).provisional(early::add)
            .read(TAG, from, to, rawLimit, 24, discrete, gapAfter, type, wasAggregated);
        return new Got(r, early);
    }

    private static Got read(AggregatingHistorian h, long from, long to, int rawLimit, long gapAfter, boolean wasAggregated)
            throws Exception {
        return read(h, from, to, rawLimit, gapAfter, wasAggregated, false, h.type());
    }

    /** The same read without provisional slices. */
    private static HistoryService.Read plain(AggregatingHistorian h, long from, long to, int rawLimit, long gapAfter,
            boolean wasAggregated) throws Exception {
        return new HistoryService(h.manager()).read(TAG, from, to, rawLimit, 24, false, gapAfter, h.type(), wasAggregated);
    }

    @Test
    void aCountedPenReadAggregatedHandsOverItsQuickSlicesFirstAndAnswersAsWithoutThem() throws Exception {
        for (Kind kind : Kind.values()) {
            AggregatingHistorian h = new AggregatingHistorian(kind).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
            Got got = read(h, DAY + H, DAY + 25 * H, 1000, 0, false);
            HistoryService.Read without = plain(new AggregatingHistorian(kind).every(DAY, DAY + 26 * H, 10_000, 4, GOOD),
                DAY + H, DAY + 25 * H, 1000, 0, false);
            assertEquals(1, got.early().size(), kind.name());
            Series quick = got.early().get(0);
            assertEquals(Series.Mode.AGGREGATED, quick.mode());
            assertEquals(24, quick.size(), kind.name() + ": a point per slice");
            assertEquals(4.0, ((Number) quick.value(0)).doubleValue());
            assertEquals(without.series().toJson(), got.read().series().toJson(), kind.name());
            // (The quick read, then the whole one: the share of good only in the whole one.)
            assertEquals(2, h.aliasReads.size(), kind.name());
            assertFalse(h.aliasReads.get(0).contains("pctgood"));
            assertEquals(kind == Kind.CORE, h.aliasReads.get(0).contains("count"), kind.name()
                + ": the Count only where a slice with nothing stored has a row");
            assertTrue(h.aliasReads.get(1).contains("pctgood"));
        }
    }

    @Test
    void aGuessOnTheCoreHistorianIsDecidedByTheQuickSlicesCounts() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        long gapAfter = StoreRate.gapAfter(10_000);
        Got got = read(h, DAY + H, DAY + 25 * H, 1000, gapAfter, false);
        HistoryService.Read without = plain(new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD),
            DAY + H, DAY + 25 * H, 1000, gapAfter, false);
        assertEquals(1, got.early().size());
        assertEquals(without.series().toJson(), got.read().series().toJson());
        assertEquals(0, h.countReads.size(), "its slices' counts decided");
        assertEquals(2, h.aliasReads.size(), "the quick read and the whole one");
    }

    @Test
    void aGuessOnTheTimescaleHistorianReadsNoQuickSlicesTheWholeReadsCountsDeciding() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        long gapAfter = StoreRate.gapAfter(10_000);
        Got got = read(h, DAY + H, DAY + 25 * H, 1000, gapAfter, false);
        HistoryService.Read without = plain(new AggregatingHistorian(Kind.TIMESCALEDB).every(DAY, DAY + 26 * H, 10_000, 4, GOOD),
            DAY + H, DAY + 25 * H, 1000, gapAfter, false);
        // (Its quick slices carry no Count: they could not decide, and would come only as the whole read starts.)
        assertTrue(got.early().isEmpty());
        assertEquals(without.series().toJson(), got.read().series().toJson());
        assertEquals(1, h.aliasReads.size(), "the whole read alone: " + h.aliasReads);
        assertEquals(0, h.countReads.size());
    }

    @Test
    void aGuessOnTheCoreHistorianInBetweenIsCountedAndHandsOverTheSlicesItReadOnce() throws Exception {
        // (8,640 values in the range and over every slice: too few to keep the aggregates by the
        // slices' counts alone, too many to read raw, so it is counted.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        Got got = read(h, DAY + H, DAY + 25 * H, 8_639, 0, true);
        HistoryService.Read without = plain(new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD),
            DAY + H, DAY + 25 * H, 8_639, 0, true);
        assertEquals(Series.Mode.AGGREGATED, got.read().series().mode());
        assertEquals(1, got.early().size());
        assertEquals(without.series().toJson(), got.read().series().toJson());
        assertEquals(1, h.countReads.size(), "counted");
        assertEquals(2, h.aliasReads.size(), "the quick read once, and the whole one: " + h.aliasReads);
    }

    @Test
    void aQuickReadThatFailedOnAGuessIsNotMadeAgain() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD)
            .failingAggregateReads(2);
        Got got = read(h, DAY + H, DAY + 25 * H, 8_639, 0, true);
        assertEquals(Series.Mode.AGGREGATED, got.read().series().mode());
        assertTrue(got.early().isEmpty());
        // (Its simple mean and its own average failed; then the guess's wide read and, once counted, the whole one.)
        assertEquals(4, h.aliasReads.size(), "" + h.aliasReads);
    }

    @Test
    void aGatewayThatReadsAggregatesApartReadsNoQuickSlices() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        List<Series> early = new ArrayList<>();
        HistoryService.Read r = new HistoryService(h.manager()).aggregatesApart(true).provisional(early::add)
            .read(TAG, DAY + H, DAY + 25 * H, 1000, 24, false, 0, h.type(), false);
        assertEquals(Series.Mode.AGGREGATED, r.series().mode());
        assertTrue(early.isEmpty());
        AggregatingHistorian alone = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        new HistoryService(alone.manager()).aggregatesApart(true).read(TAG, DAY + H, DAY + 25 * H, 1000, 24, false, 0, alone.type(), false);
        assertEquals(alone.aliasReads, h.aliasReads, "the reads made without provisional slices, no more");
    }

    @Test
    void aGuessThatIsReadRawAfterAllHandsOverNothing() throws Exception {
        // (Its last read was aggregated, over a range with more values than this one has.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD);
        Got got = read(h, DAY + H, DAY + 2 * H, 1000, 0, true);
        assertEquals(Series.Mode.RAW, got.read().series().mode());
        assertTrue(got.early().isEmpty());
        assertEquals(1, h.aliasReads.size(), "the quick read alone: no whole aggregated read");
        assertEquals(0, h.countReads.size());
    }

    @Test
    void aRawADiscreteOrAPenOfAHistorianOfNoKnownTypeHandsOverNothing() throws Exception {
        AggregatingHistorian raw = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 3 * H, M, 4, GOOD);
        assertTrue(read(raw, DAY + H, DAY + 2 * H, 1000, 0, false).early().isEmpty());
        AggregatingHistorian discrete = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        assertTrue(read(discrete, DAY + H, DAY + 25 * H, 1000, 0, false, true, discrete.type()).early().isEmpty());
        AggregatingHistorian unknown = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD);
        Got got = read(unknown, DAY + H, DAY + 25 * H, 1000, 0, false, false, HistorianType.UNKNOWN);
        assertTrue(got.early().isEmpty());
        assertEquals(Series.Mode.AGGREGATED, got.read().series().mode());
    }

    @Test
    void theCoreHistoriansEmptySlicesAreLeftOutNotDrawnWithItsNumbersOfNoMeaning() throws Exception {
        // (Nothing stored from 08:00 to 14:00: the Core historian gives Count 0 beside 507.5 there.)
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 8 * H, 10_000, 4, GOOD)
            .every(DAY + 14 * H, DAY + 26 * H, 10_000, 4, GOOD);
        Got got = read(h, DAY + H, DAY + 25 * H, 1000, 0, false);
        Series quick = got.early().get(0);
        for (int i = 0; i < quick.size(); i++) {
            Object v = quick.value(i);
            assertTrue(v == null || ((Number) v).doubleValue() == 4.0, "slice " + i + ": " + v);
            assertFalse(quick.time(i) >= DAY + 8 * H && quick.time(i) < DAY + 14 * H - H && v != null,
                "no point in a slice with nothing stored: " + quick.time(i));
        }
    }

    @Test
    void aQuickReadThatFailsHandsOverNothingAndTheLineIsReadAsBefore() throws Exception {
        AggregatingHistorian h = new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD)
            .failingAggregateReads(2);
        Got got = read(h, DAY + H, DAY + 25 * H, 1000, 0, false);
        HistoryService.Read without = plain(new AggregatingHistorian(Kind.CORE).every(DAY, DAY + 26 * H, 10_000, 4, GOOD),
            DAY + H, DAY + 25 * H, 1000, 0, false);
        assertTrue(got.early().isEmpty());
        assertEquals(without.series().toJson(), got.read().series().toJson());
        // (Its simple mean, then its own average, both failed; then the whole read.)
        assertEquals(3, h.aliasReads.size());
    }

    @Test
    void aMeanTheHistorianMarksBadIsAGap() throws Exception {
        QuickWriterProbe probe = new QuickWriterProbe();
        assertNull(probe.badMeanValue());
    }

    /** A row of a mean marked bad through the writer itself. */
    private static final class QuickWriterProbe {
        Object badMeanValue() {
            Series out = new Series(Series.Mode.AGGREGATED);
            QuickWriter w = new QuickWriter(out, HistorianType.CORE, 60_000, Long.MAX_VALUE, true);
            com.inductiveautomation.ignition.common.model.values.QualityCode good =
                com.inductiveautomation.ignition.common.model.values.QualityCode.Good;
            com.inductiveautomation.ignition.common.model.values.QualityCode bad =
                com.inductiveautomation.ignition.common.model.values.QualityCode.Bad;
            w.row(new Object[] {new java.util.Date(DAY), 4.0, 4.0, 4.0, 3L},
                new com.inductiveautomation.ignition.common.model.values.QualityCode[] {good, bad, good, good, good});
            assertEquals(1, out.size());
            assertEquals(Series.BAD, out.quality(0));
            return out.value(0);
        }
    }
}
