package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.HistoryService.column;
import static com.mustrysolutions.powerchartultra.gateway.history.HistoryService.time;
import static com.mustrysolutions.powerchartultra.gateway.history.HistoryService.value;

import java.util.ArrayList;
import java.util.List;

import com.inductiveautomation.ignition.common.model.values.QualityCode;

/**
 * Wide rows: timestamp, avg, min, max, count, share of good samples, the count read as
 * {@link SliceCount} reads it. Where the historian's Count leaves samples out
 * ({@link HistorianType#zeroCountIsEmpty} false), a slice counted as 0 beside a mean is unsure,
 * and so is a mean beside a count that is not usable: drawn uncertain and listed ({@link #unsure})
 * for its stored values to tell.
 */
final class WideWriter extends HistoryService.Writer {
    private final Series out;
    /** Slices starting after this one reach the range's end (and maybe beyond now). */
    private final long lastSliceFrom;
    private final HistorianType type;
    private final long width;
    /** Slices whose quality the aggregates cannot tell, in order. */
    final List<Unsure> unsure = new ArrayList<>();
    /**
     * Where a share of good may be missing (each aggregate read on its own, see
     * {@link HistoryService#aggregatesApart}): an empty slice without one is listed in
     * {@link #held}.
     */
    boolean sharesMayBeMissing;
    /**
     * The start of each empty slice, after a slice that was not, whose share of good the
     * historian did not give: what was held through it is the last value stored before it, which
     * its aggregates cannot tell (see {@link HistoryService#held}). In order.
     */
    final List<Long> held = new ArrayList<>();
    /** The row before was of an empty slice. */
    private boolean afterEmpty;
    /**
     * The start of the last slice drawn as a gap for its aggregates, not for having nothing stored
     * (Long.MIN_VALUE: none): its gap may start later in it, at the bad value it ends on (see
     * {@link HistoryService#badFrom}). Ignition 2027 marks every aggregate of a slice whose stored
     * values are all bad, its Count too, {@code Bad_Failure} (2027.2.0-beta3, Core historian, measured).
     */
    long storedGap = Long.MIN_VALUE;
    /** Where the slices' counts are summed (null: not). */
    Counts counts;

    /**
     * The counts of a read's slices summed, for whether its range holds more stored values than a
     * pen may draw raw without counting them first ({@code HistoryService.read}): those of the slices
     * wholly inside [start, end] ({@link #inside}, a lower bound of the values stored in the range,
     * as a usable count never counts more than is stored), and of every slice ({@link #all}, which
     * the slices at the edges reach past the range, an upper bound), {@link #known} only while every
     * slice had a count the historian vouches for. Each bound holds to within one: a value stored
     * at {@code end} itself, which a historian's count of the range leaves out (the Core and the
     * TimescaleDB historian's, 8.3.6, measured) and a slice ending after it holds. Not known either
     * when a slice planned had no row (see {@link #planned}).
     */
    static final class Counts {
        private final long start;
        private final long end;
        long inside;
        long all;
        boolean known = true;
        /** The rows counted, usable or not. */
        private int rows;

        Counts(long start, long end) {
            this.start = start;
            this.end = end;
        }

        void add(long from, long width, long count) {
            rows++;
            if (count < 0) {
                known = false;
                return;
            }
            all += count;
            if (from >= start && from + width - 1 <= end) {
                inside += count;
            }
        }

        void clear() {
            inside = 0;
            all = 0;
            known = true;
            rows = 0;
        }

        /**
         * The read planned {@code slices} slices: one without a row has values no count summed
         * here (a read of each aggregate on its own leaves out a time without a Count row), unless
         * the historian leaves out a slice with nothing stored ({@code omitsEmpty}).
         */
        void planned(int slices, boolean omitsEmpty) {
            if (rows < slices && !omitsEmpty) {
                known = false;
            }
        }
    }

    /**
     * A slice [from, to) drawn as point {@code index} of the series, uncertain; {@code noShare}:
     * its share of good was 0 and not marked bad (nothing stored then starts a gap).
     */
    record Unsure(int index, long from, long to, boolean noShare) {}

    WideWriter(Series out, long lastSliceFrom) {
        this(out, lastSliceFrom, HistorianType.UNKNOWN, 1, Long.MAX_VALUE);
    }

    /** @param until rows stamped at or after it are of no slice read (the TimescaleDB historian's one more) */
    WideWriter(Series out, long lastSliceFrom, HistorianType type, long width, long until) {
        this.out = out;
        this.lastSliceFrom = lastSliceFrom;
        this.type = type;
        this.width = Math.max(1, width);
        this.until = until;
    }

    private final long until;

    @Override
    void row(Object[] row, QualityCode[] qualities) {
        if (row.length > 0 && row[0] != null && time(row[0]) >= until) {
            return;
        }
        // A slice with nothing stored is left out (the line runs from the slice before
        // to the one after, as raw data draws). The count decides, not the values, where the
        // historian's Count counts every sample (see HistorianType): the Core historian
        // returns arbitrary numbers marked good for an empty slice. (It counts bad samples
        // too; its share of bad samples is no help here, as it reports one for empty slices
        // as well.)
        // (The count read as every read reads it, see SliceCount.)
        long count = SliceCount.of(row, qualities, 4);
        if (counts != null && row.length > 0 && row[0] != null) {
            counts.add(time(row[0]), width, count);
        }
        boolean wasEmpty = afterEmpty;
        afterEmpty = count == SliceCount.EMPTY;
        boolean mean = row.length > 1 && row[1] instanceof Number avg && Double.isFinite(avg.doubleValue())
            && column(qualities, 1) != Series.BAD;
        if (count == SliceCount.UNUSABLE && mean) {
            // A count the historian does not vouch for (marked bad or uncertain): whether the
            // slice holds anything, and of what quality, its aggregates cannot tell. Unsure, as below.
            unsure(row, qualities);
            return;
        }
        if (count == SliceCount.EMPTY) {
            if (!type.zeroCountIsEmpty() && mean) {
                // Values its Count left out (the TimescaleDB historian's leaves out bad samples
                // and Good codes below 192): of a quality the slice's aggregates cannot tell.
                // Drawn uncertain, never dropped as empty, until its stored values tell (see settle).
                unsure(row, qualities);
                return;
            }
            // Nothing stored here. After the series has begun, a share of good of exactly 0
            // means the value held through the slice was bad: the gap starts (once). A share
            // that is itself marked bad is no share at all (the TimescaleDB historian gives 0,
            // Bad_Stale, for a slice with nothing in it): the line runs on, as raw data draws.
            // A share not given (the 2027 Core historian gives none, Bad_Stale, where 8.3 gives
            // 0) leaves what was held to the stored values, as where shares may be missing.
            boolean noShare = row.length > 5 && row[5] == null && column(qualities, 5) == Series.BAD;
            if (out.size() > 0 && out.quality(out.size() - 1) != Series.BAD && row.length > 5
                    && row[5] instanceof Number pg && type.fraction(pg.doubleValue()) == 0.0
                    && column(qualities, 5) != Series.BAD) {
                out.add(time(row[0]), null, null, null, Series.BAD);
            } else if (!wasEmpty && out.size() > 0 && out.quality(out.size() - 1) != Series.BAD
                    && (noShare || sharesMayBeMissing && (row.length <= 5 || row[5] == null
                        && (qualities == null || qualities.length <= 5 || qualities[5] == null)))) {
                held.add(time(row[0]));
            }
            return;
        }
        long t = time(row[0]);
        int q = column(qualities, 1);
        Object avg = q == Series.BAD ? null : value(row[1]);
        // A slice with bad data has no trustworthy minimum or maximum either.
        Double lo = number(row, 2, qualities);
        Double hi = number(row, 3, qualities);
        // The share of good samples (a fraction; some historians give a percentage): only a
        // share of exactly 0 (one the historian does not mark bad itself) is a slice of no
        // good sample, a gap. Any share above it holds good data (one good reading among
        // thousands is still one): drawn, and uncertain while it falls short of the whole by
        // more than the historian's rounding (a second of a bad value in an hour does).
        if (row.length > 5 && row[5] instanceof Number pg && Double.isFinite(pg.doubleValue())
                && column(qualities, 5) != Series.BAD) {
            double good = type.fraction(pg.doubleValue());
            if (good <= 0.0) {
                avg = null;
            } else if (type.shareFallsShort(good, width) && q == Series.GOOD && t < lastSliceFrom) {
                // (Not for the last slice: the share is weighted by time over the whole
                // slice, and on a live chart part of it has not happened yet.)
                q = Series.UNCERTAIN;
            }
        }
        if (avg == null) {
            // Samples, but none good: a gap.
            q = Series.BAD;
            lo = null;
            hi = null;
            storedGap = t;
        }
        out.add(t, avg, lo, hi, q);
    }

    /** The row drawn uncertain and listed for its stored values to tell (see {@link HistoryService#settle}). */
    private void unsure(Object[] row, QualityCode[] qualities) {
        long t = time(row[0]);
        boolean noShare = row.length > 5 && row[5] instanceof Number pg && type.fraction(pg.doubleValue()) == 0.0
            && column(qualities, 5) != Series.BAD;
        unsure.add(new Unsure(out.size(), t, t + width, noShare));
        out.add(t, value(row[1]), number(row, 2, qualities), number(row, 3, qualities), Series.UNCERTAIN);
    }

    /** A column's number, null when it has none or its quality is bad. */
    private static Double number(Object[] row, int i, QualityCode[] qualities) {
        return row.length > i && row[i] instanceof Number n && column(qualities, i) != Series.BAD
            ? n.doubleValue() : null;
    }
}
