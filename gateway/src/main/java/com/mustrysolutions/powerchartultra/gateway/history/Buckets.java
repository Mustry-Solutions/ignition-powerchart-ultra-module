package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Arrays;
import java.util.Objects;

/**
 * Streams raw points into one point per time slice, without keeping the raw points: the
 * fallback for historians that cannot aggregate, at any range. Pure.
 *
 * <p>Numeric pens get each slice's mean, minimum and maximum; bad-quality points do not
 * count towards the values, and a slice with only bad points is a gap. Discrete pens
 * (booleans, states, text) are never averaged: every change is kept, up to
 * {@link #MAX_CHANGES}; beyond that each slice keeps its first change and the value it
 * ends on, and the series says it was reduced. Points outside [start, end] are bounding
 * values: the last one before the start and the first one after the end are kept as they
 * are.
 */
public final class Buckets {

    private final long start;
    private final long end;
    private final int n;
    private final double width;
    private final boolean discrete;

    private final double[] sum;
    private final int[] count;
    private final int[] bad;
    private final int[] worst;
    private final double[] lo;
    private final double[] hi;
    private final long[] onlyTime;
    /** Time and quality of each slice's last point: a slice that ends on a bad value breaks the line. */
    private final long[] lastT;
    private final int[] lastQ;

    /** Most changes of a discrete pen sent as they are; beyond, each slice keeps two. */
    static final int MAX_CHANGES = 20_000;

    /** Every change, while there are at most MAX_CHANGES. */
    private Series changes = new Series(Series.Mode.RAW);
    /** Per slice: the first change and the value it ends on. */
    private final Series perSlice = new Series(Series.Mode.RAW);
    private Object lastValue = new Object();
    private int lastQuality = -1;
    private int lastBucket = Integer.MIN_VALUE;
    private int inBucket;
    private boolean collapsed;

    private boolean hasBefore;
    private long beforeT;
    private Object beforeV;
    private int beforeQ;
    private boolean hasAfter;
    private long afterT;
    private Object afterV;
    private int afterQ;
    private boolean sawText;

    /** The time and whether the last stored value so far is a value held (for gaps). */
    private long prevT = Long.MIN_VALUE;
    private boolean prevHolds;
    private final long gapAfter;

    public Buckets(long start, long end, int buckets, boolean discrete) {
        this(start, end, buckets, discrete, 0);
    }

    public Buckets(long start, long end, int buckets, boolean discrete, long gapAfter) {
        this.gapAfter = gapAfter;
        this.start = start;
        this.end = end;
        this.n = Math.max(1, buckets);
        this.width = (double) Math.max(1, end - start) / n;
        this.discrete = discrete;
        this.sum = new double[n];
        this.count = new int[n];
        this.bad = new int[n];
        this.worst = new int[n];
        this.lo = new double[n];
        this.hi = new double[n];
        this.onlyTime = new long[n];
        this.lastT = new long[n];
        this.lastQ = new int[n];
        Arrays.fill(lo, Double.POSITIVE_INFINITY);
        Arrays.fill(hi, Double.NEGATIVE_INFINITY);
    }

    private int bucketOf(long t) {
        int b = (int) Math.floor((t - start) / width);
        return Math.max(0, Math.min(n - 1, b));
    }

    /** Points must come in time order. A long text value is kept cut, as a chart is sent it ({@link Series#chartValue}). */
    public void add(long t, Object v, int quality) {
        Object value = Series.chartValue(v);
        long prev = prevT;
        boolean held = prevHolds;
        prevT = t;
        prevHolds = value != null && quality != Series.BAD && quality != Series.GAP;
        if (t < start) {
            hasBefore = true;
            beforeT = t;
            beforeV = value;
            beforeQ = quality;
            return;
        }
        if (t > end) {
            if (!hasAfter) {
                hasAfter = true;
                afterT = t;
                afterV = value;
                afterQ = quality;
            }
            return;
        }
        if (value != null && !(value instanceof Number) && !(value instanceof Boolean)) {
            sawText = true;
        }
        int b = bucketOf(t);
        if (gapAfter > 0 && held && prev != Long.MIN_VALUE && t - prev > gapAfter) {
            gap(prev + gapAfter);
        }
        addDiscrete(t, value, quality, b);
        double d = toDouble(value);
        if (count[b] + bad[b] == 0) {
            onlyTime[b] = t;
        }
        lastT[b] = t;
        lastQ[b] = quality == Series.BAD || Double.isNaN(d) ? Series.BAD : quality;
        if (quality == Series.BAD || Double.isNaN(d)) {
            bad[b]++;
            worst[b] = Series.BAD;
        } else {
            sum[b] += d;
            count[b]++;
            lo[b] = Math.min(lo[b], d);
            hi[b] = Math.max(hi[b], d);
            if (quality == Series.UNCERTAIN && worst[b] == Series.GOOD) {
                worst[b] = Series.UNCERTAIN;
            }
        }
    }

    private void addDiscrete(long t, Object v, int q, int b) {
        boolean changed = !Objects.equals(v, lastValue) || q != lastQuality;
        if (!changed) {
            return;
        }
        if (changes != null) {
            changes.add(t, v, q);
            if (changes.size() > MAX_CHANGES) {
                changes = null; // too many to send: the per-slice reduction is used
            }
        }
        if (b != lastBucket) {
            inBucket = 0;
        }
        if (inBucket < 2) {
            perSlice.add(t, v, q);
        } else {
            perSlice.replaceLast(t, v, q);
            collapsed = true;
        }
        inBucket++;
        lastValue = v;
        lastQuality = q;
        lastBucket = b;
    }

    /** Nothing was stored for longer than the tag stores at most: a gap point, never reduced away. */
    private void gap(long t) {
        if (changes != null) {
            changes.add(t, null, Series.GAP);
            if (changes.size() > MAX_CHANGES) {
                changes = null;
            }
        }
        perSlice.add(t, null, Series.GAP);
        // (The value after the gap is a change, and the first of its slice: it is kept.)
        lastValue = new Object();
        lastQuality = Series.GAP;
        lastBucket = Integer.MIN_VALUE;
    }

    public Series result() {
        if (discrete || sawText) {
            Series out = new Series(Series.Mode.RAW);
            Series kept = changes != null ? changes : perSlice;
            if (changes == null && collapsed) {
                out.markReduced();
            }
            if (hasBefore) {
                out.add(beforeT, beforeV, beforeQ);
            }
            for (int i = 0; i < kept.size(); i++) {
                if (i == 0 && hasBefore && Objects.equals(kept.value(0), beforeV)
                        && kept.quality(0) == beforeQ) {
                    continue;
                }
                out.add(kept.time(i), kept.value(i), kept.quality(i));
            }
            if (hasAfter) {
                out.add(afterT, afterV, afterQ);
            }
            return out;
        }
        Series out = new Series(Series.Mode.AGGREGATED);
        if (hasBefore) {
            double d = toDouble(beforeV);
            out.add(beforeT, beforeV, Double.isNaN(d) ? null : d, Double.isNaN(d) ? null : d, beforeQ);
        }
        for (int b = 0; b < n; b++) {
            int total = count[b] + bad[b];
            if (total == 0) {
                continue;
            }
            long t = total == 1 ? onlyTime[b] : start + Math.round(b * width + width / 2);
            if (count[b] == 0) {
                out.add(t, null, null, null, Series.BAD);
            } else {
                int q = bad[b] > 0 ? Series.UNCERTAIN : worst[b];
                out.add(t, sum[b] / count[b], lo[b], hi[b], q);
                if (lastQ[b] == Series.BAD) {
                    // The value went bad in this slice and was held: the gap starts here and
                    // runs to the next good value, even across slices with nothing stored.
                    out.add(Math.max(t + 1, lastT[b]), null, null, null, Series.BAD);
                }
            }
        }
        if (hasAfter) {
            double d = toDouble(afterV);
            out.add(afterT, afterV, Double.isNaN(d) ? null : d, Double.isNaN(d) ? null : d, afterQ);
        }
        return out;
    }

    static double toDouble(Object v) {
        if (v instanceof Number num) {
            return num.doubleValue();
        }
        if (v instanceof Boolean b) {
            return b ? 1 : 0;
        }
        return Double.NaN;
    }
}
