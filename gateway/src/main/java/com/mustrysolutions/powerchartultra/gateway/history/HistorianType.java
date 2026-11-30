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
 * stored evenly, checked on 8.3.6), and its aggregates are read only in slices that start on a
 * whole multiple of their length since 1970 (UTC). The Core historian takes an analog tag's Sum,
 * Minimum, Maximum and SimpleAverage in such windows whatever the read's start (its Count, and a
 * discrete tag's aggregates, in the read's own slices, 8.3.6, measured): a slice so placed is the
 * same window either way. No historian's count or share of good decides which values a bar reads (see
 * {@link BarReader}).
 */
public final class HistorianType {

    /** A historian nothing is known of: a share as a fraction or a percentage, slices on multiples of their length. */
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
     * in the slice only: for a historian with rollups, no rollup that reaches over a slice's edge
     * (always for slices too short for them); for any other, slices on whole multiples of their
     * length since 1970.
     */
    boolean aligned(long from, long slice) {
        if (fine == 0) {
            return Math.floorMod(from, slice) == 0;
        }
        if (slice < fine) {
            return true;
        }
        long rollup = slice >= coarse ? coarse : fine;
        return Math.floorMod(from, rollup) == 0 && slice % rollup == 0;
    }

    /**
     * The longest slice that divides {@code slice} and is {@link #aligned} from {@code from} (so it
     * fits every period {@code slice} fits): {@code slice} itself when it is; for a historian with
     * rollups one of whole 5-minute buckets, else one too short for any rollup; for any other the
     * longest that divides both {@code slice} and the time {@code from} lies past a multiple of it
     * (an hour for days from 23:00 UTC, as in Brussels in winter; half an hour in Kolkata).
     */
    long alignedSlice(long from, long slice) {
        if (aligned(from, slice)) {
            return slice;
        }
        if (fine == 0) {
            return Periods.gcd(slice, Math.floorMod(from, slice));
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
