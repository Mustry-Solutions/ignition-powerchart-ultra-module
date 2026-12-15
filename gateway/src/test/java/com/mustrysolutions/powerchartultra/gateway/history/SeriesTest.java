package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/** What a chart keeps and is sent of text values: each cut to a bounded size as it is read, two values never one. */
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
    void aChartsSeriesCutsItsTextAsItIsAddedAndAnExportsKeepsItWhole() {
        Series s = new Series(Series.Mode.RAW);
        String long1 = "Line stopped: ".repeat(100) + "jam";
        String long2 = "Line stopped: ".repeat(100) + "door";
        s.add(1, long1, Series.GOOD);
        s.add(2, long2, Series.GOOD);
        s.add(3, 4.5, Series.GOOD);
        s.add(4, "Running", Series.GOOD);
        // (Held cut: the series never keeps the whole text.)
        assertEquals(Series.chartText(long1), s.value(0).toString());
        assertEquals("Running", s.value(3));
        JsonArray chart = s.toJson().getAsJsonArray("v");
        assertEquals(Series.chartText(long1), chart.get(0).getAsString());
        assertNotEquals(chart.get(0).getAsString(), chart.get(1).getAsString());
        assertEquals(4.5, chart.get(2).getAsDouble(), 0);
        Series export = new Series(Series.Mode.RAW, Series.Text.WHOLE);
        export.add(1, long1, Series.GOOD);
        export.add(2, long2, Series.GOOD);
        assertEquals(long1, export.value(0));
        JsonArray whole = export.toJson().getAsJsonArray("v");
        assertEquals(long1, whole.get(0).getAsString());
        assertEquals(long2, whole.get(1).getAsString());
    }

    @Test
    void aCutTextIsNeverCutAgainAsItMovesFromOneChartSeriesToAnother() {
        Series s = new Series(Series.Mode.RAW);
        String report = "Batch report. ".repeat(500);
        s.add(1, report, Series.GOOD);
        s.replaceLast(1, s.value(0), Series.GOOD);
        Series copy = Gaps.mark(s, 0, 0, 10, null, true);
        assertEquals(Series.chartText(report), copy.value(0).toString());
        assertEquals(s.value(0), copy.value(0));
        assertEquals(Series.chartText(report), copy.toJson().getAsJsonArray("v").get(0).getAsString());
    }

    @Test
    void theMemoryAChartsSeriesHoldsPerValueIsBounded() {
        // (30,000 values of 64 KiB, about 3.7 GiB whole: each held as at most some 300 characters.)
        Series big = new Series(Series.Mode.RAW);
        String k64 = "z".repeat(64 * 1024);
        for (int i = 0; i < 30_000; i++) {
            big.add(i, k64 + i, Series.GOOD);
        }
        for (int i = 0; i < big.size(); i++) {
            assertTrue(big.value(i).toString().length() < Series.MAX_CHART_TEXT + 40);
        }
        assertTrue(big.toJson().toString().length() < 10_000_000);
    }

    @Test
    void aHistoryReadKeepsItsTextCutRawAndInSlices() throws Exception {
        String text = "Alarm text, long: ".repeat(400);
        TestHistorian h = new TestHistorian().every(0, 99_000, 1_000);
        h.valueOf = p -> text + p.t();
        TagRef tag = new TagRef("default", List.of("Line1", "Flow"));
        HistoryService history = new HistoryService(h.manager(), () -> false);
        // Raw, a line or a lane alike.
        Series raw = history.query(tag, 0, 99_000, 1_000, 10, true, 0, HistorianType.UNKNOWN);
        assertEquals(Series.Mode.RAW, raw.mode());
        assertTrue(raw.size() >= 100);
        for (int i = 0; i < raw.size(); i++) {
            assertTrue(raw.value(i).toString().length() < Series.MAX_CHART_TEXT + 40, raw.value(i).toString());
        }
        // More changes than read raw: a discrete pen kept per slice from every stored value, cut too.
        Series lane = history.query(tag, 0, 99_000, 10, 10, true, 0, HistorianType.UNKNOWN);
        assertTrue(lane.size() > 0);
        for (int i = 0; i < lane.size(); i++) {
            Object v = lane.value(i);
            assertTrue(v == null || v.toString().length() < Series.MAX_CHART_TEXT + 40, String.valueOf(v));
        }
        assertEquals(Series.chartText(text + 1000), raw.value(1).toString());
    }
}
