package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Date;

import com.inductiveautomation.ignition.common.model.values.QualityCode;
import org.junit.jupiter.api.Test;

/** A slice's Count read one way: the count before a raw read, a line's slices and bars agree. */
class SliceCountTest {

    private static final QualityCode G = QualityCode.Good;

    @Test
    void countsAsHistoriansGiveThem() {
        assertEquals(7, SliceCount.of(7L, G));
        assertEquals(7, SliceCount.of(7.0, G));
        assertEquals(7, SliceCount.of(7L, null));
        // (The Core historian: a text tag's count as text, a slice with nothing as no value, Bad_NotFound.)
        assertEquals(4, SliceCount.of("4", G));
        assertEquals(SliceCount.EMPTY, SliceCount.of(null, QualityCode.Bad_NotFound));
        assertEquals(SliceCount.EMPTY, SliceCount.of(0L, G));
        assertEquals(SliceCount.EMPTY, SliceCount.of("0", G));
    }

    @Test
    void aCountTheHistorianDoesNotVouchForIsNone() {
        // (Marked bad or uncertain, positive or zero: no count, so no bar of it and no empty slice either.)
        for (QualityCode q : new QualityCode[] {QualityCode.Bad, QualityCode.Bad_Failure, QualityCode.Bad_Stale,
                QualityCode.Uncertain, QualityCode.Error}) {
            assertEquals(SliceCount.UNUSABLE, SliceCount.of(5L, q), q.toString());
            assertEquals(SliceCount.UNUSABLE, SliceCount.of(0L, q), q.toString());
        }
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(5L, QualityCode.Bad_NotFound));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(null, G));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(null, null));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(null, QualityCode.Bad_TrialExpired));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of("many", G));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(-1L, G));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(Double.NaN, G));
        assertEquals(SliceCount.UNUSABLE, SliceCount.of(new Object[] {0L}, null, 1));
    }

    @Test
    void theCountBeforeAReadAndTheBarsAgree() {
        // (A positive count marked bad: the count before the read is unknown, and its period has no bar.)
        QualityCode[] bad = {G, G, QualityCode.Bad, G, G, G};
        CountWriter cw = new CountWriter();
        cw.write(new Object[] {new Date(0), 5L}, new QualityCode[] {G, QualityCode.Bad});
        assertTrue(cw.unknown);
        PeriodBars counts = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.COUNT);
        BarReader.SliceWriter w = new BarReader.SliceWriter(counts);
        w.write(new Object[] {0L, 50.0, 5L, 1.0, 9.0, 100.0}, bad);
        assertEquals(null, counts.barValue(0));
        PeriodBars sums = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.SUM);
        BarReader.SliceWriter s = new BarReader.SliceWriter(sums);
        s.write(new Object[] {0L, 50.0, 5L, 1.0, 9.0, 100.0}, bad);
        assertEquals(null, sums.barValue(0));
        // (A text count of a String tag: counted in both.)
        CountWriter text = new CountWriter();
        text.write(new Object[] {new Date(0), "4"}, new QualityCode[] {G, G});
        assertEquals(4, text.total);
        PeriodBars textBars = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.COUNT);
        BarReader.SliceWriter t = new BarReader.SliceWriter(textBars);
        t.write(new Object[] {0L, null, "4", null, null, null}, new QualityCode[] {G, G, G, G, G, G});
        assertEquals(4.0, textBars.barValue(0), 1e-9);
    }
}
