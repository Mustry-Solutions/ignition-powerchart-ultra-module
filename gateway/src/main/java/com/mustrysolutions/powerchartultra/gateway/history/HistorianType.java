package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Locale;

/**
 * What is known of a historian's aggregates, by its type (its profile type, as its configuration
 * names it): the one place the gateway keeps what a historian's Count, a zero count, its share of
 * good and its average mean, and the slices its aggregates fit. Two are known (read in their
 * source or measured, 8.3.6):
 *
 * <ul>
 *   <li>The Mustry TimescaleDB historian ({@code timescaledb-historian}). Its Count and share of
 *       good (PctGood, a percentage from 0 to 100, by sample: one good sample of a hundred gives
 *       1.0) take a sample as good by its full quality code, {@code dataintegrity >= 192}: they
 *       leave out Good_Unspecified (code 0) and the other Good codes below 192 as well as every bad
 *       sample, and count an uncertain one. Its Sum, Minimum, Maximum and Average take every stored
 *       number, whatever its quality. So a zero count with a number beside it is values its Count
 *       left out, of a quality the aggregates cannot tell, and its Sum divided by its Count is no
 *       mean (two readings of 10, one counted, would give 20). Its Sum, Minimum, Maximum and
 *       Average of a slice of 5 minutes or more come from its rollups: whole 5-minute buckets (a
 *       slice under an hour) or whole hours, on UTC, each counted in the slice its start falls in,
 *       its slices starting at the read's start. A slice with nothing stored has no row at all, so
 *       a range with nothing stored has no Count row: an empty range, not a Count it cannot give.</li>
 *   <li>The Core historian ({@code CoreHistorian}). Its Count counts every stored sample, bad
 *       ones too, as its Sum, Minimum and Maximum take them: a zero count is a slice with nothing
 *       stored (its other aggregates then are numbers of no meaning), and Sum over Count is the
 *       mean of what was summed. Its share of good is a fraction weighed by time (0.0099997 for one
 *       good sample of a hundred stored evenly). It takes an analog tag's Sum, Minimum, Maximum and
 *       SimpleAverage in windows on whole multiples of the slice's length since 1970 (UTC),
 *       whatever the read's start (its Count, and a discrete tag's aggregates, in the read's own
 *       slices): a slice so placed is the same window either way.</li>
 * </ul>
 *
 * <p>Any other historian is taken as cautiously as the TimescaleDB historian: its share is read as
 * a fraction, or as a percentage when above 1; a zero count beside a number is not taken for an
 * empty slice, nor its Sum over its Count for a mean; and its aggregates are read only in slices
 * that start on a whole multiple of their length since 1970 (UTC). No historian's count or share
 * of good decides which values a bar reads (see {@link BarReader}).
 *
 * <p>So it plans the slices every aggregate read is made in, lines ({@link #lineSlices}, for
 * {@link HistoryService}) and bars ({@link #periodSlices}, for {@link BarReader}) alike: each slice
 * one the historian aggregates as a whole, so every row's aggregates, its Count and its share of
 * good are of the slice the row is stamped with.
 */
public final class HistorianType {

    /**
     * A historian nothing is known of: a share as a fraction or a percentage, its Count not taken
     * to count every sample, slices on multiples of their length.
     */
    public static final HistorianType UNKNOWN = new HistorianType(false, false, false, 0, 0);

    /** The Mustry TimescaleDB historian ({@code timescaledb-historian}). */
    static final HistorianType TIMESCALEDB = new HistorianType(true, false, true, 300_000, 3_600_000);

    /** The Core historian ({@code CoreHistorian}). */
    static final HistorianType CORE = new HistorianType(false, true, false, 0, 0);

    /**
     * The least shortfall in a share of good weighed by time, in ms of its slice, that is time with
     * no good value rather than the historian's rounding: the Core historian gives an hour of only
     * good values 0.99999972, about 1 ms of it short (8.3.6, measured).
     */
    static final double ROUNDING_MS = 2;

    /** The least shortfall in a share of good by sample that is a sample not good, past a double's rounding. */
    static final double SAMPLE_ROUNDING = 1e-9;

    /**
     * A line's slice of a historian with rollups is made one whole fine rollup from this fraction of
     * it: from a minute for 5-minute rollups, so that a day on a plot up to 1440 px wide reads them
     * rather than every stored row, its points at most 5 px apart (at a slice per pixel).
     */
    private static final int ROLLUP_FROM = 5;

    private final boolean percent;
    /** Its Count counts every stored sample, as its Sum, Minimum and Maximum take them. */
    private final boolean countsEvery;
    /** A slice with nothing stored has no row in its aggregate reads. */
    private final boolean omitsEmpty;
    /** The rollups its aggregates of slices this long or longer come from (0: none). */
    private final long fine;
    private final long coarse;

    private HistorianType(boolean percent, boolean countsEvery, boolean omitsEmpty, long fine, long coarse) {
        this.percent = percent;
        this.countsEvery = countsEvery;
        this.omitsEmpty = omitsEmpty;
        this.fine = fine;
        this.coarse = coarse;
    }

    /** The slices of one aggregate read: {@code count} slices of {@code slice} ms each, from {@code from} to {@code to}. */
    public record Slices(long from, long to, long slice, int count) {}

    /**
     * The slices a line over [start, end] is read in, about {@code buckets} of them: each one the
     * historian aggregates whole (see {@link #aligned}), so on the Core historian slices on whole
     * multiples of their length since 1970, and on the TimescaleDB historian slices of whole
     * rollups from {@link #ROLLUP_FROM a fifth} of the finest one: fewer, longer slices than asked
     * for there, as shorter ones have it read every stored row. The two edge slices are whole too: the first
     * starts at or before {@code start}, the last ends at or after {@code end}. A value stored anywhere
     * in [start, end] is thus in the slice of its own time, the first and the last slice's too,
     * where a read from {@code start} itself would have had the Core historian give a window of its
     * own grid in a row stamped with another slice, and leave out its last, partial window.
     */
    Slices lineSlices(long start, long end, int buckets) {
        long slice = Math.max(1, (end - start) / Math.max(1, buckets));
        if (fine != 0 && slice >= fine / ROLLUP_FROM) {
            long rollup = slice >= coarse ? coarse : fine;
            slice = (slice + rollup - 1) / rollup * rollup;
        }
        long from = Math.floorDiv(start, slice) * slice;
        long count = Math.max(1, Math.floorDiv(Math.max(0, end - from) + slice - 1, slice));
        return new Slices(from, from + count * slice, slice, (int) Math.min(Integer.MAX_VALUE, count));
    }

    /**
     * The slices bars over [from, to] are read in, the periods' common length being {@code common}:
     * the longest {@link #alignedSlice} of it, so that each fits every period and the historian
     * aggregates it whole; null when none fits [from, to] exactly within {@code max} slices (then
     * the stored values are read).
     */
    Slices periodSlices(long from, long to, long common, long max) {
        long slice = common <= 0 ? 0 : alignedSlice(from, common);
        long count = slice <= 0 ? 0 : (to - from) / slice;
        if (count < 1 || count > max || (to - from) % slice != 0) {
            return null;
        }
        return new Slices(from, to, slice, (int) count);
    }

    /** The type known by this name, else {@link #UNKNOWN}. */
    public static HistorianType of(String type) {
        String t = type == null ? "" : type.trim().toLowerCase(Locale.ROOT);
        return switch (t) {
            case "timescaledb-historian" -> TIMESCALEDB;
            case "corehistorian" -> CORE;
            default -> UNKNOWN;
        };
    }

    /**
     * Whether a slice its Count gives as 0 held nothing stored, whatever numbers its other
     * aggregates give (the Core historian's). Else a zero count beside a number is values the
     * Count left out, of a quality its aggregates cannot tell.
     */
    boolean zeroCountIsEmpty() {
        return countsEvery;
    }

    /**
     * Whether its Count of a slice is the number of values its Sum added: then Sum over Count is
     * their mean, and slices are combined by adding both. Else a mean comes only from its own
     * average of one slice.
     */
    boolean countMatchesSum() {
        return countsEvery;
    }

    /**
     * Whether a raw read asked for bounding values gives the last value before its start: the
     * TimescaleDB historian's (read in its source, {@code TimescaleDbQueryEngine}); the Core
     * historian gives none (see {@code HistoryService.withPrior}).
     */
    boolean givesBoundingValues() {
        return this == TIMESCALEDB;
    }

    /**
     * Whether a slice with nothing stored has no row in its aggregate reads (the TimescaleDB
     * historian's): then a read that succeeded without a row is a range with nothing stored. Else
     * no row is an answer it could not give.
     */
    boolean omitsEmptySlices() {
        return omitsEmpty;
    }

    /** Its share of good as a fraction from 0 to 1; NaN stays NaN. */
    double fraction(double share) {
        return percent ? share / 100 : HistoryService.fraction(share);
    }

    /**
     * Whether a slice of {@code slice} ms whose share of good is {@code fraction} ({@link #fraction})
     * held values that were not good: a share by sample (the TimescaleDB historian's) whenever it
     * falls short of the whole; a share weighed by time (the Core historian's, and any other's)
     * once its shortfall is worth {@link #ROUNDING_MS} of the slice or more, less being rounding.
     * A slice of no known length is judged as by sample.
     */
    boolean shareFallsShort(double fraction, long slice) {
        double shortfall = 1 - fraction;
        if (!(shortfall > SAMPLE_ROUNDING)) {
            return false;
        }
        return percent || slice <= 1 || shortfall * slice >= ROUNDING_MS;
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
