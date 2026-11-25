package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

class DownsamplerTest {

    @Test
    void fewPointsStayRaw() {
        Series raw = new Series(Series.Mode.RAW);
        raw.add(1, 1.0, Series.GOOD);
        raw.add(2, 2.0, Series.GOOD);
        assertSame(raw, Downsampler.downsample(raw, 0, 100, 10));
    }

    @Test
    void bucketsKeepTrueMinimumAndMaximum() {
        Series raw = new Series(Series.Mode.RAW);
        for (int i = 0; i < 1000; i++) {
            raw.add(i, i == 500 ? 99.0 : (double) (i % 10), Series.GOOD);
        }
        Series out = Downsampler.downsample(raw, 0, 1000, 10);
        assertEquals(Series.Mode.AGGREGATED, out.mode());
        assertEquals(10, out.size());
        double max = 0;
        for (int i = 0; i < out.size(); i++) {
            max = Math.max(max, out.max(i));
            assertEquals(0.0, out.min(i));
        }
        // The spike is never averaged away from the band.
        assertEquals(99.0, max);
        assertEquals(4.5, (double) out.value(1), 1e-9);
    }

    @Test
    void sliceWithOnlyBadPointsIsAGap() {
        Series raw = new Series(Series.Mode.RAW);
        for (int i = 0; i < 100; i++) {
            raw.add(i, (double) i, i < 50 ? Series.GOOD : Series.BAD);
        }
        Series out = Downsampler.downsample(raw, 0, 100, 2);
        assertEquals(2, out.size());
        assertEquals(Series.GOOD, out.quality(0));
        assertNull(out.value(1));
        assertEquals(Series.BAD, out.quality(1));
    }

    @Test
    void boundingValuesOutsideTheRangeArePassedThrough() {
        Series raw = new Series(Series.Mode.RAW);
        raw.add(-5, 7.0, Series.GOOD);
        for (int i = 0; i < 100; i++) {
            raw.add(i, 1.0, Series.GOOD);
        }
        raw.add(200, 8.0, Series.GOOD);
        Series out = Downsampler.downsample(raw, 0, 100, 4);
        assertEquals(-5, out.time(0));
        assertEquals(200, out.time(out.size() - 1));
        assertEquals(6, out.size());
    }

    @Test
    void textValuesKeepEveryChangeUpToOnePerSlice() {
        Series raw = new Series(Series.Mode.RAW);
        String[] states = {"Stopped", "Running"};
        for (int i = 0; i < 400; i++) {
            raw.add(i, states[(i / 100) % 2], Series.GOOD);
        }
        Series out = Downsampler.downsample(raw, 0, 400, 40);
        assertEquals(Series.Mode.RAW, out.mode());
        assertEquals(4, out.size());
        assertEquals("Stopped", out.value(0));
        assertEquals("Running", out.value(1));
        assertEquals(100, out.time(1));
        assertTrue(out.size() <= 40);
    }

    @Test
    void discreteNumbersAreNeverAveraged() {
        Series raw = new Series(Series.Mode.RAW);
        for (int i = 0; i < 1000; i++) {
            raw.add(i, (i / 3) % 2 == 0 ? 0 : 1, Series.GOOD);
        }
        Series out = Downsampler.downsample(raw, 0, 1000, 10, true);
        assertEquals(Series.Mode.RAW, out.mode());
        for (int i = 0; i < out.size(); i++) {
            Object v = out.value(i);
            assertTrue(v.equals(0) || v.equals(1), "state " + v);
        }
        // Every change is kept while there are not too many.
        assertEquals(334, out.size());
        assertTrue(!out.reduced());
    }

    @Test
    void aBadValueStoredOnceAndHeldBreaksTheLineUntilTheNextGoodOne() {
        // Good every 10 until 300, then one bad sample at 305 and nothing until 700.
        Buckets b = new Buckets(0, 1000, 10, false);
        for (long t = 0; t <= 300; t += 10) {
            b.add(t, 5.0, Series.GOOD);
        }
        b.add(305, 0.0, Series.BAD);
        for (long t = 700; t <= 1000; t += 10) {
            b.add(t, 6.0, Series.GOOD);
        }
        Series out = b.result();
        int badAt = -1;
        for (int i = 0; i < out.size(); i++) {
            if (out.quality(i) == Series.BAD) {
                badAt = i;
                break;
            }
        }
        assertTrue(badAt > 0, "a bad point marks the start of the gap");
        assertTrue(out.time(badAt) >= 305 && out.time(badAt) < 400);
        // The next point is the first good one after recovery, so nothing is drawn between.
        assertTrue(out.time(badAt + 1) >= 700);
        assertEquals(Series.GOOD, out.quality(badAt + 1));
        for (int i = 1; i < out.size(); i++) {
            assertTrue(out.time(i) > out.time(i - 1));
        }
    }

    @Test
    void aPulseInsideOneSliceIsKept() {
        Buckets b = new Buckets(100, 200, 1, true);
        b.add(50, "Off", Series.GOOD);
        b.add(120, "On", Series.GOOD);
        b.add(130, "Off", Series.GOOD);
        Series out = b.result();
        assertEquals(3, out.size());
        assertEquals("On", out.value(1));
        assertEquals("Off", out.value(2));
    }

    @Test
    void tooManyChangesAreReducedPerSliceAndSaySo() {
        Buckets b = new Buckets(0, 1_000_000, 100, true);
        for (int t = 0; t < 100_000; t++) {
            b.add(t * 10L, t % 2 == 0, Series.GOOD);
        }
        Series out = b.result();
        assertTrue(out.reduced());
        assertTrue(out.size() <= 200);
        // Each slice still shows that both states occurred.
        assertEquals(true, out.value(0));
        assertEquals(false, out.value(1));
    }

    @Test
    void integersBeyondDoublePrecisionAlsoGoAsText() {
        Series s = new Series(Series.Mode.RAW);
        s.add(1, 9007199254740993L, Series.GOOD);
        s.add(2, 5L, Series.GOOD);
        var json = s.toJson();
        assertEquals("9007199254740993", json.getAsJsonObject("exact").get("0").getAsString());
        assertNull(json.getAsJsonObject("exact").get("1"));
        // An ordinary decimal stays a number; one a double cannot hold goes as text too.
        Series d = new Series(Series.Mode.RAW);
        d.add(1, new java.math.BigDecimal("-1.5"), Series.GOOD);
        d.add(2, new java.math.BigDecimal("0.12345678901234567890"), Series.GOOD);
        var dj = d.toJson();
        assertNull(dj.getAsJsonObject("exact").get("0"));
        assertEquals("0.12345678901234567890", dj.getAsJsonObject("exact").get("1").getAsString());
    }

    @Test
    void streamingKeepsOnlyTheNearestBoundingValues() {
        Buckets b = new Buckets(100, 200, 4, false);
        b.add(10, 1.0, Series.GOOD);
        b.add(50, 2.0, Series.GOOD);
        for (int t = 100; t <= 200; t++) {
            b.add(t, 5.0, Series.GOOD);
        }
        b.add(300, 7.0, Series.GOOD);
        b.add(400, 8.0, Series.GOOD);
        Series out = b.result();
        assertEquals(50, out.time(0));
        assertEquals(300, out.time(out.size() - 1));
        assertEquals(6, out.size());
    }

    @Test
    void negativeValuesKeepTheirBand() {
        Series raw = new Series(Series.Mode.RAW);
        for (int i = 0; i < 100; i++) {
            raw.add(i, -10.0 + (i % 6), Series.GOOD);
        }
        Series out = Downsampler.downsample(raw, 0, 100, 5);
        assertEquals(-10.0, out.min(0));
        assertEquals(-5.0, out.max(0));
    }
}
