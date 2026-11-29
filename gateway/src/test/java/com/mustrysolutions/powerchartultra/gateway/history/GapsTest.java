package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;

import org.junit.jupiter.api.Test;

/** Where a pen has no data: the bound from the tag's history settings, and the gap points it gives. */
class GapsTest {

    private static final long MIN = 60_000;
    private static final long DAY = 86_400_000;

    @Test
    void aPeriodicTagWithoutDeadbandStoresEverySample() {
        // (As Ignition 8.3 does: Periodic with a deadband of 0 stores an unchanged value every sample.)
        assertEquals(MIN, Gaps.bound("Periodic", 1, "MIN", 0.0, 0, "HOUR", 1, "SEC"));
        assertEquals(2 * MIN, Gaps.gapAfter(MIN));
    }

    @Test
    void aDeadbandOrOnChangeGivesNoBound() {
        // (The default deadband, 0.01: an unchanged value is stored once, then held.)
        assertEquals(0, Gaps.bound("Periodic", 1, "MIN", 0.01, 0, "HOUR", 1, "SEC"));
        assertEquals(0, Gaps.bound("OnChange", 0, "SEC", 0.0, 0, "HOUR", 1, "SEC"));
        assertEquals(0, Gaps.bound(null, null, null, null, null, null, null, null));
        assertEquals(0, Gaps.gapAfter(0));
    }

    @Test
    void maxTimeBetweenSamplesIsABound() {
        assertEquals(5_000, Gaps.bound("OnChange", 0, "SEC", 0.01, 5, "SEC", 1, "SEC"));
        // (Both: the shorter.)
        assertEquals(30_000, Gaps.bound("Periodic", 30, "SEC", 0, 1, "HOUR", 1, "SEC"));
        assertEquals(30_000, Gaps.bound("Periodic", 1, "HOUR", 0, 30, "SEC", 1, "SEC"));
        // (Never less than the minimum time between samples.)
        assertEquals(10_000, Gaps.bound("OnChange", 0, "SEC", 0.01, 5, "SEC", 10, "SEC"));
    }

    @Test
    void aShortBoundKeepsTenSecondsOfMargin() {
        assertEquals(12_000, Gaps.gapAfter(2_000));
    }

    private static Series raw(long... times) {
        Series s = new Series(Series.Mode.RAW);
        for (long t : times) {
            s.add(t, 1.0, Series.GOOD);
        }
        return s;
    }

    @Test
    void aHoleLongerThanTheBoundIsAGap() {
        long g = Gaps.gapAfter(MIN);
        Series s = raw(0, MIN, 2 * MIN, 2 * MIN + 2 * DAY, 3 * MIN + 2 * DAY);
        Series out = Gaps.mark(s, g, 0, 3 * MIN + 2 * DAY, 3 * MIN + 2 * DAY);
        assertEquals(6, out.size());
        assertEquals(2 * MIN + g, out.time(3));
        assertNull(out.value(3));
        assertEquals(Series.GAP, out.quality(3));
        assertEquals(g, out.gapAfter());
        assertEquals(Series.GOOD, out.quality(4));
    }

    @Test
    void regularSpacingAndFlatDataWithoutABoundHaveNoGap() {
        long g = Gaps.gapAfter(MIN);
        // (A sample a little late is no gap.)
        Series s = raw(0, MIN, 2 * MIN + 5_000, 3 * MIN);
        assertEquals(4, Gaps.mark(s, g, 0, 3 * MIN, 3 * MIN).size());
        // (A tag that stores on change: two days without a change is the value holding.)
        Series flat = raw(0, 2 * DAY);
        assertSame(flat, Gaps.mark(flat, 0, 0, 2 * DAY, 2 * DAY));
        assertEquals(2, flat.size());
    }

    @Test
    void aBadValueIsABreakAlready() {
        Series s = new Series(Series.Mode.RAW);
        s.add(0, null, Series.BAD);
        s.add(DAY, 1.0, Series.GOOD);
        assertEquals(2, Gaps.mark(s, 2 * MIN, 0, DAY, DAY).size());
    }

    @Test
    void emptySlicesAreAGapOnlyWhenSurelyLongerThanTheBound() {
        long g = Gaps.gapAfter(MIN);
        long w = 40 * MIN;
        Series s = new Series(Series.Mode.AGGREGATED);
        // (Slices at their start: one empty slice of 40 minutes is a gap of at least 40 minutes.)
        s.add(0, 1.0, 1.0, 1.0, Series.GOOD);
        s.add(w, 1.0, 1.0, 1.0, Series.GOOD);
        s.add(3 * w, 1.0, 1.0, 1.0, Series.GOOD);
        Series out = Gaps.mark(s, g, w, 3 * w + w, 3 * w + w - 1);
        assertEquals(4, out.size());
        assertEquals(Series.GAP, out.quality(2));
        assertEquals(w + w + g, out.time(2));
        // (With a bound longer than the slices, the same empty slice is no gap.)
        assertEquals(3, Gaps.mark(s, 2 * DAY, w, 4 * w, 4 * w - 1).size());
    }

    @Test
    void nothingStoredBeforeTheEndEndsTheLine() {
        long g = Gaps.gapAfter(MIN);
        Series s = raw(0, MIN);
        // (A day after the last value: the line stops a gap's length after it.)
        Series out = Gaps.mark(s, g, 0, DAY, MIN);
        assertEquals(3, out.size());
        assertEquals(MIN + g, out.time(2));
        assertEquals(Series.GAP, out.quality(2));
        // (Within a minute of store and forward catching up: no gap yet.)
        assertEquals(2, Gaps.mark(raw(0, MIN), g, 0, MIN + g + 30_000, MIN).size());
    }

    @Test
    void aRangeInsideAGapHasOnlyTheValueBeforeItAndTheGap() {
        long g = Gaps.gapAfter(MIN);
        // (The value before the range, then nothing up to the end.)
        Series out = Gaps.mark(raw(0), g, 0, DAY, 0L);
        assertEquals(2, out.size());
        assertEquals(g, out.time(1));
        assertEquals(Series.GAP, out.quality(1));
    }

    @Test
    void theGapGoesToTheBrowserWithTheSeries() {
        Series out = Gaps.mark(raw(0, MIN), 2 * MIN, 0, MIN, MIN);
        assertEquals(2 * MIN, out.toJson().get("gap").getAsLong());
        assertEquals(Series.GAP, Gaps.mark(raw(0), 2 * MIN, 0, DAY, 0L).toJson().getAsJsonArray("q").get(1).getAsInt());
    }
}
