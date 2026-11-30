package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.List;

/** Tall rows into the tallies of the unsure slices they fall in; past {@code limit} rows, read through unkept. */
final class SettleWriter extends TallRows {
    private final List<WideWriter.Unsure> slices;
    final Tally[] tallies;
    private final long limit;
    long rows;
    volatile boolean over;

    SettleWriter(List<WideWriter.Unsure> slices, long limit) {
        this.slices = slices;
        this.limit = limit;
        this.tallies = new Tally[slices.size()];
        for (int i = 0; i < tallies.length; i++) {
            tallies[i] = new Tally();
        }
    }

    @Override
    boolean dropping() {
        return over || super.dropping();
    }

    @Override
    void point(long t, Object v, int q) {
        if (++rows > limit) {
            over = true;
            return;
        }
        int lo = 0;
        int hi = slices.size() - 1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            WideWriter.Unsure u = slices.get(mid);
            if (t < u.from()) {
                hi = mid - 1;
            } else if (t >= u.to()) {
                lo = mid + 1;
            } else {
                Tally x = tallies[mid];
                double d = Buckets.toDouble(v);
                if (q == Series.BAD || Double.isNaN(d)) {
                    x.bad++;
                    return;
                }
                if (q == Series.UNCERTAIN) {
                    x.uncertain++;
                } else {
                    x.good++;
                }
                x.sum += d;
                x.lo = x.lo == null ? d : Math.min(x.lo, d);
                x.hi = x.hi == null ? d : Math.max(x.hi, d);
                return;
            }
        }
    }

    /** A slice's stored values as read one by one: how many of each quality, and the good and uncertain ones' sum and range. */
    static final class Tally {
        long good;
        long uncertain;
        long bad;
        double sum;
        Double lo;
        Double hi;
    }
}
