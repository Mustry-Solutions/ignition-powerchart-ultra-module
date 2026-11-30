package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import org.junit.jupiter.api.Test;

/** What a chart is sent of text values: each cut to a bounded size, two values never one. */
class SeriesTest {

    @Test
    void aShortTextGoesOutAsItIs() {
        String exact = "x".repeat(Series.MAX_CHART_TEXT);
        assertEquals(exact, Series.chartText(exact));
        assertEquals("Running", Series.chartText("Running"));
    }

    @Test
    void aLongTextIsCutWithItsLengthAndAChecksumOfTheWhole() {
        String a = "a".repeat(4096);
        String cut = Series.chartText(a);
        assertTrue(cut.startsWith("a".repeat(Series.MAX_CHART_TEXT) + "… (4096 characters, #"), cut);
        assertTrue(cut.length() < Series.MAX_CHART_TEXT + 40, cut);
        // (The same value cut the same way wherever it is read; another value past the cut, another text.)
        assertEquals(cut, Series.chartText("a".repeat(4096)));
        assertNotEquals(cut, Series.chartText("a".repeat(4095) + "b"));
        assertNotEquals(cut, Series.chartText("a".repeat(4097)));
    }

    @Test
    void aCutNeverSplitsACharacterOfTwoUnits() {
        // (An emoji of two UTF-16 units across the cut: left out whole.)
        String s = "x".repeat(Series.MAX_CHART_TEXT - 1) + "😀" + "y".repeat(10);
        String cut = Series.chartText(s);
        assertTrue(cut.startsWith("x".repeat(Series.MAX_CHART_TEXT - 1) + "…"), cut);
    }

    @Test
    void aChartsSeriesCutsItsTextAndAnExportsKeepsItWhole() {
        Series s = new Series(Series.Mode.RAW);
        String long1 = "Line stopped: ".repeat(100) + "jam";
        String long2 = "Line stopped: ".repeat(100) + "door";
        s.add(1, long1, Series.GOOD);
        s.add(2, long2, Series.GOOD);
        s.add(3, 4.5, Series.GOOD);
        JsonArray chart = s.toJson().getAsJsonArray("v");
        assertEquals(Series.chartText(long1), chart.get(0).getAsString());
        assertNotEquals(chart.get(0).getAsString(), chart.get(1).getAsString());
        assertEquals(4.5, chart.get(2).getAsDouble(), 0);
        JsonArray whole = s.toJson(Series.Text.WHOLE).getAsJsonArray("v");
        assertEquals(long1, whole.get(0).getAsString());
        assertEquals(long2, whole.get(1).getAsString());
        // (30,000 values of 4 KiB: a chart's answer of about 9 MB, not 120 MB.)
        Series big = new Series(Series.Mode.RAW);
        String k4 = "z".repeat(4096);
        for (int i = 0; i < 30_000; i++) {
            big.add(i, k4 + i, Series.GOOD);
        }
        assertTrue(big.toJson().toString().length() < 10_000_000);
    }
}
