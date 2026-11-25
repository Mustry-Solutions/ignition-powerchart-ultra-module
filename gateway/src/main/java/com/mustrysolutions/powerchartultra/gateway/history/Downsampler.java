package com.mustrysolutions.powerchartultra.gateway.history;

/**
 * Buckets a series already in memory into one point per time slice (see {@link Buckets}).
 * Pure.
 */
public final class Downsampler {

    private Downsampler() {
    }

    public static Series downsample(Series raw, long start, long end, int buckets) {
        return downsample(raw, start, end, buckets, false);
    }

    public static Series downsample(Series raw, long start, long end, int buckets, boolean discrete) {
        if (buckets <= 0 || end <= start || raw.size() <= buckets) {
            return raw;
        }
        Buckets b = new Buckets(start, end, buckets, discrete);
        for (int i = 0; i < raw.size(); i++) {
            b.add(raw.time(i), raw.value(i), raw.quality(i));
        }
        Series out = b.result();
        if (raw.truncated()) {
            out.markTruncated();
        }
        return out;
    }
}
