package com.mustrysolutions.powerchartultra.gateway.history;

/**
 * Buckets raw points into one point per time slice with the slice's mean, minimum and
 * maximum, for when a historian cannot aggregate. Pure. Bad-quality points do not count
 * towards the values; a slice with only bad points is a bad-quality gap.
 *
 * <p>Text values (discrete pens) are not averaged: each slice keeps its last value, and
 * slices are only written when the value changes, so every state change stays visible as
 * long as there are fewer changes than slices.
 */
public final class Downsampler {

    private Downsampler() {
    }

    public static Series downsample(Series raw, long start, long end, int buckets) {
        if (buckets <= 0 || end <= start || raw.size() <= buckets) {
            return raw;
        }
        boolean numeric = true;
        for (int i = 0; i < raw.size(); i++) {
            Object v = raw.value(i);
            if (v != null && !(v instanceof Number) && !(v instanceof Boolean)) {
                numeric = false;
                break;
            }
        }
        return numeric ? numeric(raw, start, end, buckets) : discrete(raw, start, end, buckets);
    }

    private static int bucketOf(long t, long start, double width, int buckets) {
        int b = (int) Math.floor((t - start) / width);
        return Math.max(0, Math.min(buckets - 1, b));
    }

    private static Series numeric(Series raw, long start, long end, int buckets) {
        double width = (double) (end - start) / buckets;
        Series out = new Series(Series.Mode.AGGREGATED);
        int i = 0;
        // Points before the start (a bounding value) are kept as they are.
        while (i < raw.size() && raw.time(i) < start) {
            double d = toDouble(raw.value(i));
            out.add(raw.time(i), raw.value(i), d, d, raw.quality(i));
            i++;
        }
        int n = raw.size();
        while (i < n && raw.time(i) <= end) {
            int b = bucketOf(raw.time(i), start, width, buckets);
            double sum = 0;
            int count = 0;
            int bad = 0;
            int worst = Series.GOOD;
            double lo = Double.POSITIVE_INFINITY;
            double hi = Double.NEGATIVE_INFINITY;
            long firstT = raw.time(i);
            while (i < n && raw.time(i) <= end && bucketOf(raw.time(i), start, width, buckets) == b) {
                double d = toDouble(raw.value(i));
                if (raw.quality(i) == Series.BAD || Double.isNaN(d)) {
                    bad++;
                    worst = Series.BAD;
                } else {
                    sum += d;
                    count++;
                    lo = Math.min(lo, d);
                    hi = Math.max(hi, d);
                    if (raw.quality(i) == Series.UNCERTAIN && worst == Series.GOOD) {
                        worst = Series.UNCERTAIN;
                    }
                }
                i++;
            }
            long t = count + bad == 1 ? firstT : start + Math.round(b * width + width / 2);
            if (count == 0) {
                out.add(t, null, null, null, Series.BAD);
            } else {
                out.add(t, sum / count, lo, hi, bad > 0 && worst == Series.BAD ? Series.UNCERTAIN : worst);
            }
        }
        while (i < n) {
            double d = toDouble(raw.value(i));
            out.add(raw.time(i), raw.value(i), d, d, raw.quality(i));
            i++;
        }
        return out;
    }

    private static Series discrete(Series raw, long start, long end, int buckets) {
        double width = (double) (end - start) / buckets;
        Series out = new Series(Series.Mode.RAW);
        Object last = new Object();
        int lastQ = -1;
        int lastBucket = Integer.MIN_VALUE;
        for (int i = 0; i < raw.size(); i++) {
            Object v = raw.value(i);
            int q = raw.quality(i);
            boolean changed = !java.util.Objects.equals(v, last) || q != lastQ;
            if (!changed) {
                continue;
            }
            int b = raw.time(i) < start || raw.time(i) > end ? Integer.MIN_VALUE + i
                : bucketOf(raw.time(i), start, width, buckets);
            if (b == lastBucket && out.size() > 0) {
                // Several changes in one slice: the slice keeps the last one.
                out.replaceLast(raw.time(i), v, q);
            } else {
                out.add(raw.time(i), v, q);
            }
            last = v;
            lastQ = q;
            lastBucket = b;
        }
        return out;
    }

    static double toDouble(Object v) {
        if (v instanceof Number n) {
            return n.doubleValue();
        }
        if (v instanceof Boolean b) {
            return b ? 1 : 0;
        }
        return Double.NaN;
    }
}
