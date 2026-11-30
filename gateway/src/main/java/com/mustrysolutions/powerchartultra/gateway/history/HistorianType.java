package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Locale;

/**
 * What is known of a historian's aggregates, by its type (its profile type, as its configuration
 * names it). Only the TimescaleDB historian is known (read in its source, and checked on 8.3.6):
 *
 * <ul>
 *   <li>its share of good per slice (PctGood) is a percentage from 0 to 100, by sample: one good
 *       sample of a hundred gives 1.0;</li>
 *   <li>its Sum, Minimum, Maximum and Average of a slice of 5 minutes or more come from its
 *       rollups: whole 5-minute buckets (a slice under an hour) or whole hours, on UTC, each counted
 *       in the slice its start falls in, its slices starting at the read's start.</li>
 * </ul>
 *
 * <p>Any other historian: its share is read as a fraction, or as a percentage when above 1 (the
 * Core historian gives a fraction, weighed by time: 0.0099997 for one good sample of a hundred
 * stored evenly, checked on 8.3.6), and its aggregates are taken to be made of the slice's own
 * stored values. No historian's count or share of good decides which values a bar reads (see
 * {@link BarReader}).
 */
public final class HistorianType {

    /** A historian nothing is known of: a share weighed by time, read as a fraction or a percentage. */
    public static final HistorianType UNKNOWN = new HistorianType(false, 0, 0);

    /** The Mustry TimescaleDB historian ({@code timescaledb-historian}). */
    static final HistorianType TIMESCALEDB = new HistorianType(true, 300_000, 3_600_000);

    private final boolean percent;
    /** The rollups its aggregates of slices this long or longer come from (0: none). */
    private final long fine;
    private final long coarse;

    private HistorianType(boolean percent, long fine, long coarse) {
        this.percent = percent;
        this.fine = fine;
        this.coarse = coarse;
    }

    /** The type known by this name, else {@link #UNKNOWN}. */
    public static HistorianType of(String type) {
        return type != null && type.trim().toLowerCase(Locale.ROOT).equals("timescaledb-historian") ? TIMESCALEDB
            : UNKNOWN;
    }

    /** Its share of good as a fraction from 0 to 1; NaN stays NaN. */
    double fraction(double share) {
        return percent ? share / 100 : HistoryService.fraction(share);
    }

    /**
     * Whether its aggregates of slices this long, from {@code from}, are each made of what was stored
     * in the slice only: no rollup that reaches over a slice's edge. Always for a historian without
     * rollups, and for slices too short for them.
     */
    boolean aligned(long from, long slice) {
        if (fine == 0 || slice < fine) {
            return true;
        }
        long rollup = slice >= coarse ? coarse : fine;
        return Math.floorMod(from, rollup) == 0 && slice % rollup == 0;
    }

    /**
     * The longest slice that divides {@code slice} and is {@link #aligned} from {@code from} (so it
     * fits every period {@code slice} fits): {@code slice} itself when it is, else one of whole
     * 5-minute buckets, else one too short for any rollup.
     */
    long alignedSlice(long from, long slice) {
        if (aligned(from, slice)) {
            return slice;
        }
        if (Math.floorMod(from, fine) == 0) {
            for (long s = (coarse - 1) / fine * fine; s >= fine; s -= fine) {
                if (slice % s == 0) {
                    return s;
                }
            }
        }
        for (long s = Math.min(slice, fine - 1); s >= 1; s--) {
            if (slice % s == 0) {
                return s;
            }
        }
        return 1;
    }
}
