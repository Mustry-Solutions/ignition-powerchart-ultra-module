package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertSame;

import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.StoreRate;

/** Where a pen has no data: the gap points a bound gives. */
class GapsTest {

    private static final long MIN = 60_000;
    private static final long DAY = 86_400_000;

    private static Series raw(long... times) {
        Series s = new Series(Series.Mode.RAW);
        for (long t : times) {
            s.add(t, 1.0, Series.GOOD);
        }
        return s;
    }

    @Test
    void aHoleLongerThanTheBoundIsAGap() {
        long g = StoreRate.gapAfter(MIN);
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
        long g = StoreRate.gapAfter(MIN);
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
        long g = StoreRate.gapAfter(MIN);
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
        long g = StoreRate.gapAfter(MIN);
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
        long g = StoreRate.gapAfter(MIN);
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
