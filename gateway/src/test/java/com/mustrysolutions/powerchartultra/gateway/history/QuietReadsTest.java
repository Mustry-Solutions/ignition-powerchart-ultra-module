package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;

import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryParams;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * A history read is never stopped from its writer (the platform logs that as "Error executing
 * historical tag read"): one past its limit drains, one given up drains and drops its rows or is
 * not started at all.
 */
class QuietReadsTest {

    private static final TagRef FLOW = new TagRef("default", List.of("Line1", "Flow"));
    private static final QualityCode[] GOOD = {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good};

    /** A historian as the platform runs one: rows on the caller's thread, a writer's exception logged. */
    private static final class FakeHistorian {
        final List<String> logged = new ArrayList<>();
        final AtomicInteger reads = new AtomicInteger();
        final AtomicInteger written = new AtomicInteger();
        /** Raw points every 1000 ms from 0; Count reads give this many. */
        int points = 10;
        /** Called after each row written (to give a read up while it runs). */
        Runnable afterRow = () -> {};

        TagHistoryManager manager() {
            return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
                (proxy, method, args) -> {
                    if (!method.getName().equals("queryHistory") || args.length != 2) {
                        throw new UnsupportedOperationException(method.getName());
                    }
                    reads.incrementAndGet();
                    TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                    StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                    try {
                        if (p.getAggregationMode() == AggregationMode.Count) {
                            w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, 1);
                            write(w, new Object[] {new Date(p.getStartDate().getTime()), (long) points},
                                new QualityCode[] {QualityCode.Good, QualityCode.Good});
                        } else {
                            w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                                new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, points);
                            for (int i = 0; i < points; i++) {
                                long t = i * 1000L;
                                if (t < p.getStartDate().getTime() || t > p.getEndDate().getTime()) {
                                    continue;
                                }
                                write(w, new Object[] {"Line1/Flow", (double) i, 192, new Date(t)}, GOOD);
                                afterRow.run();
                            }
                        }
                        w.finish();
                    } catch (Exception e) {
                        // (What the platform does with a writer that throws: logs the read as an error.)
                        logged.add("Error executing historical tag read: " + e);
                        w.finishWithError(e);
                    }
                    return null;
                });
        }

        private void write(StreamingDatasetWriter w, Object[] row, QualityCode[] q) throws Exception {
            w.write(row, q);
            written.incrementAndGet();
        }
    }

    private static HistoryService service(FakeHistorian h, BooleanSupplier cancelled) {
        return new HistoryService(h.manager(), cancelled);
    }

    @Test
    void aReadPastItsLimitIsReadThroughNotStopped() throws Exception {
        FakeHistorian h = new FakeHistorian();
        Series out = new Series(Series.Mode.RAW);
        assertFalse(service(h, () -> false).readRaw(FLOW, 0, 20_000, 3, out));
        assertEquals(3, out.size());
        assertEquals(10, h.written.get());
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aReadGivenUpBeforeItStartsIsNotStarted() {
        FakeHistorian h = new FakeHistorian();
        assertThrows(HistoryService.Superseded.class,
            () -> service(h, () -> true).query(FLOW, 0, 20_000, 100, 10, false, 0));
        assertEquals(0, h.reads.get());
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aReadGivenUpWhileItRunsDrainsKeepsNothingMoreAndStartsNoOther() {
        FakeHistorian h = new FakeHistorian();
        AtomicBoolean newer = new AtomicBoolean();
        AtomicInteger rows = new AtomicInteger();
        h.afterRow = () -> {
            if (rows.incrementAndGet() == 2) {
                newer.set(true);
            }
        };
        Series out = new Series(Series.Mode.RAW);
        HistoryService s = service(h, newer::get);
        assertThrows(HistoryService.Superseded.class, () -> s.readRaw(FLOW, 0, 20_000, 100, out));
        // Every row was taken from the platform; only those before the newer request were kept.
        assertEquals(10, h.written.get());
        assertEquals(2, out.size());
        int reads = h.reads.get();
        assertThrows(HistoryService.Superseded.class, () -> s.readRaw(FLOW, 0, 20_000, 100, new Series(Series.Mode.RAW)));
        assertEquals(reads, h.reads.get());
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aWholeQueryOfManyPointsNeverStopsARead() throws Exception {
        // (More points than wanted raw: counted, then aggregated or bucketed; nothing stopped.)
        FakeHistorian h = new FakeHistorian();
        h.points = 50;
        Series s = service(h, () -> false).query(FLOW, 0, 49_000, 100, 10, false, 0);
        assertTrue(s.size() > 0);
        assertEquals(List.of(), h.logged);
    }

    @Test
    void theLastPointBeforeATimeIsReadThroughKeepingOnlyIt() throws Exception {
        FakeHistorian h = new FakeHistorian();
        h.points = 30_000;
        HistoryService.Point p = service(h, () -> false).lastBefore(FLOW, 25_000);
        assertEquals(24_000, p.t());
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aRowAWriterCannotTakeFailsTheReadAfterItDrained() {
        // (The bars' slice writer with no sum for a slice: an error of ours, not the platform's.)
        Series out = new Series(Series.Mode.RAW);
        HistoryService.Writer w = new HistoryService.Writer() {
            @Override
            void row(Object[] row, QualityCode[] qualities) {
                throw new IllegalStateException("No sum for a slice with values.");
            }
        };
        w.write(new Object[] {0L, 1.0}, null);
        w.write(new Object[] {1L, 2.0}, null);
        assertTrue(w.failed instanceof IllegalStateException);
        assertEquals(0, out.size());
    }

    @Test
    void countsAsHistoriansGiveThem() {
        // (The Core historian: a text tag's count as text, a slice with nothing as no value, Bad_NotFound.)
        assertEquals(4L, HistoryService.countOf("4", QualityCode.Good));
        assertEquals(7L, HistoryService.countOf(7.0, QualityCode.Good));
        assertEquals(0L, HistoryService.countOf(null, QualityCode.Bad_NotFound));
        assertNull(HistoryService.countOf(null, QualityCode.Bad_TrialExpired));
        assertNull(HistoryService.countOf("many", QualityCode.Good));
        assertNull(HistoryService.countOf(null, QualityCode.Good));
    }

    @Test
    void anUncountedExportPageSpansWhatHeldAPage() {
        // (Cut off: the time that held a page. Under half a page: twice as long.)
        assertEquals(5_000, HistoryService.nextWindow(60_000, 10_000, 15_000, false, 100, 100));
        assertEquals(120_000, HistoryService.nextWindow(60_000, 0, 0, true, 10, 100));
        assertEquals(60_000, HistoryService.nextWindow(60_000, 0, 0, true, 80, 100));
    }

    @Test
    void onAHistorianThatCannotCountTheLastEarlierValueIsReadFromTheNewestEndNotAYearWhole() throws Exception {
        // (A point a minute for 200 days, then nothing for 60 days: the value before is in the
        // last step of the search, which once read all 335 days raw.)
        long day = 86_400_000L;
        long before = 1_700_000_000_000L;
        TestHistorian h = new TestHistorian().every(before - 300 * day, before - 60 * day, 60_000);
        h.counting = false;
        HistoryService.Point p = new HistoryService(h.manager()).lastBefore(FLOW, before);
        assertEquals(h.points.get(h.points.size() - 1).t(), p.t());
        // (At most the part that reached the values: a week of them, not 200 days.)
        assertTrue(h.rows.get() <= 7 * 1440 + 1, h.rows.get() + " rows read");
        assertEquals(List.of(), h.logged);
    }

    @Test
    void aTagsHistoryIsAskedForThroughItsTagProviderNeverAsAHistorian() {
        // (8.3.6, checked: histprov:Timescale:/tag:Plant/Flow reads the historian Timescale, also for a
        // tag of a tag provider named Timescale; prov:Timescale:/tag:Plant/Flow reads that provider's tag.)
        assertEquals("prov:Timescale:/tag:Plant/Flow",
            HistoryService.qualified(new TagRef("Timescale", List.of("Plant", "Flow"))).toString());
        assertEquals("prov:default:/tag:Line 1/Flow",
            HistoryService.qualified(new TagRef("default", List.of("Line 1", "Flow"))).toString());
    }
}
