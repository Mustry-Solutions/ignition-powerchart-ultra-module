package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Objects;

/**
 * Streams raw points into one point per time slice, without keeping the raw points: the
 * fallback for historians that cannot aggregate, at any range. Pure.
 *
 * <p>Numeric pens get each slice's mean, minimum and maximum; bad-quality points do not
 * count towards the values, and a slice with only bad points is a gap. Discrete pens
 * (booleans, states, text) are never averaged: a slice keeps its last value, and points
 * are written only where the value changes. Points outside [start, end] are bounding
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

    private final Series discreteOut = new Series(Series.Mode.RAW);
    private Object lastValue = new Object();
    private int lastQuality = -1;
    private int lastBucket = Integer.MIN_VALUE;

    private boolean hasBefore;
    private long beforeT;
    private Object beforeV;
    private int beforeQ;
    private boolean hasAfter;
    private long afterT;
    private Object afterV;
    private int afterQ;
    private boolean sawText;

    public Buckets(long start, long end, int buckets, boolean discrete) {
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
        java.util.Arrays.fill(lo, Double.POSITIVE_INFINITY);
        java.util.Arrays.fill(hi, Double.NEGATIVE_INFINITY);
    }

    private int bucketOf(long t) {
        int b = (int) Math.floor((t - start) / width);
        return Math.max(0, Math.min(n - 1, b));
    }

    /** Points must come in time order. */
    public void add(long t, Object value, int quality) {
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
        addDiscrete(t, value, quality, b);
        double d = toDouble(value);
        if (count[b] + bad[b] == 0) {
            onlyTime[b] = t;
        }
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
        if (b == lastBucket && discreteOut.size() > 0) {
            discreteOut.replaceLast(t, v, q);
        } else {
            discreteOut.add(t, v, q);
        }
        lastValue = v;
        lastQuality = q;
        lastBucket = b;
    }

    public Series result() {
        if (discrete || sawText) {
            Series out = new Series(Series.Mode.RAW);
            if (hasBefore) {
                out.add(beforeT, beforeV, beforeQ);
            }
            for (int i = 0; i < discreteOut.size(); i++) {
                if (i == 0 && hasBefore && Objects.equals(discreteOut.value(0), beforeV)
                        && discreteOut.quality(0) == beforeQ) {
                    continue;
                }
                out.add(discreteOut.time(i), discreteOut.value(i), discreteOut.quality(i));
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
