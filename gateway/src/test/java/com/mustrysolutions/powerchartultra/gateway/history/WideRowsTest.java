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
        HistoryService.WideWriter w = new HistoryService.WideWriter(out, Long.MAX_VALUE);
        w.write(row(0, 1.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(10, null, 0, 0.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(2, out.size());
        assertEquals(Series.BAD, out.quality(1));
    }

    @Test
    void anEmptySliceWhoseShareIsItselfBadIsNoGap() {
        // (TimescaleDB historian: nothing stored, the share of good 0 marked Bad_Stale.)
        Series out = new Series(Series.Mode.AGGREGATED);
        HistoryService.WideWriter w = new HistoryService.WideWriter(out, Long.MAX_VALUE);
        QualityCode stale = QualityCode.Bad_Stale;
        w.write(row(0, 1.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        w.write(row(10, null, 0, 0.0), new QualityCode[] {G, stale, stale, stale, G, stale});
        w.write(row(20, 2.0, 5, 1.0), new QualityCode[] {G, G, G, G, G, G});
        assertEquals(2, out.size());
        assertEquals(Series.GOOD, out.quality(0));
        assertEquals(Series.GOOD, out.quality(1));
    }

}
