package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.Date;

import com.inductiveautomation.ignition.common.model.values.QualityCode;
import org.junit.jupiter.api.Test;

/** Raw rows (path, value, quality, timestamp) as the chart gets them. */
class TallRowsTest {

    private static final QualityCode G = QualityCode.Good;
    private static final String[] COLUMNS = {"path", "value", "quality", "timestamp"};

    private static Series read(Object[][] rows, QualityCode[][] qualities) {
        Series out = new Series(Series.Mode.RAW);
        HistoryService.TallWriter w = new HistoryService.TallWriter(out, 100);
        w.initialize(COLUMNS, new Class<?>[] {String.class, Object.class, Integer.class, Date.class}, true, rows.length);
        for (int i = 0; i < rows.length; i++) {
            w.write(rows[i], qualities[i]);
        }
        return out;
    }

    @Test
    void theQualityColumnSaysHowAValueWasStored() {
        // (8.3: the column carries the quality, the cells are marked good.)
        Series out = read(new Object[][] {
            {"p", 1.0, QualityCode.Good.getCode(), new Date(0)},
            {"p", 2.0, QualityCode.Bad_Failure.getCode(), new Date(10)},
            {"p", 3.0, QualityCode.Uncertain.getCode(), new Date(20)}},
            new QualityCode[][] {{G, G, G, G}, {G, G, G, G}, {G, G, G, G}});
        assertEquals(Series.GOOD, out.quality(0));
        assertEquals(Series.BAD, out.quality(1));
        assertEquals(Series.UNCERTAIN, out.quality(2));
    }

    @Test
    void aValueWhoseOwnQualityIsWorseThanTheColumnIsTakenAtItsOwn() {
        // (2027: the column said good for a value stored bad; the value's own quality says bad.)
        Series out = read(new Object[][] {
            {"p", 1.0, QualityCode.Good.getCode(), new Date(0)},
            {"p", 2.0, QualityCode.Good.getCode(), new Date(10)},
            {"p", 3.0, QualityCode.Bad_Failure.getCode(), new Date(20)},
            {"p", 4.0, null, new Date(30)}},
            new QualityCode[][] {{G, G, G, G}, {G, QualityCode.Bad_Failure, G, G}, {G, G, G, G},
                {G, QualityCode.Uncertain, G, G}});
        assertEquals(Series.GOOD, out.quality(0));
        assertEquals(Series.BAD, out.quality(1));
        // (A cell marked good never makes the column's bad good.)
        assertEquals(Series.BAD, out.quality(2));
        assertEquals(Series.UNCERTAIN, out.quality(3));
    }
}
