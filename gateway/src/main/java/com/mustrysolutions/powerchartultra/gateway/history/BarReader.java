package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Date;
import java.util.List;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.Aggregate;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;
import com.inductiveautomation.ignition.common.sqltags.history.BasicTagHistoryQueryParams;
import com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryFlags;
import com.inductiveautomation.ignition.common.util.Flags;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Reads one bar pen: one bar per period (see {@link Periods}), made in {@link PeriodBars} from
 * the historian's aggregates per slice or from the stored values. Its platform reads go through
 * {@link HistoryService}, so they share its quiet writers: never stopped once running, given up
 * by draining, past the deadline not started.
 */
public final class BarReader {

    /**
     * Most values the medians being worked out keep in memory at once, over the whole gateway: two
     * medians of the most one read may hold ({@link PeriodBars#MEDIAN_LIMIT}), about 32 MB of
     * values. A median that finds no room is refused as busy, with why, instead of waiting.
     */
    static final long MEDIAN_BUDGET = 2 * PeriodBars.MEDIAN_LIMIT;

    /** The values the medians under way hold, over the gateway. */
    static final Budget MEDIANS = new Budget(MEDIAN_BUDGET);

    /** Room for values, taken before a read keeps them and given back after. */
    static final class Budget {
        private final long size;
        private long used;

        Budget(long size) {
            this.size = size;
        }

        synchronized boolean take(long n) {
            if (used + n > size) {
                return false;
            }
            used += n;
            return true;
        }

        synchronized void give(long n) {
            used = Math.max(0, used - n);
        }

        synchronized long used() {
            return used;
        }
    }

    // (Neither historian leaves bad samples out of an aggregate when asked to ignore bad quality, checked.)

    private final HistoryService history;
    private final Budget medians;
    private final HistorianType type;
    private final long rawLimit;

    /** For a historian whose share of good is not known to count samples: every bar from the stored values. */
    public BarReader(HistoryService history) {
        this(history, HistorianType.UNKNOWN);
    }

    /** On a historian of this type (see {@link HistorianType}). */
    public BarReader(HistoryService history, HistorianType type) {
        this(history, MEDIANS, type, RAW_LIMIT);
    }

    /** With {@code goodBySample}: a historian whose share of good counts samples, its aggregates from the stored values (tests). */
    BarReader(HistoryService history, boolean goodBySample) {
        this(history, MEDIANS, goodBySample);
    }

    BarReader(HistoryService history, Budget medians) {
        this(history, medians, false);
    }

    BarReader(HistoryService history, Budget medians, boolean goodBySample) {
        this(history, medians, goodBySample, RAW_LIMIT);
    }

    BarReader(HistoryService history, Budget medians, boolean goodBySample, long rawLimit) {
        this(history, medians, goodBySample ? HistorianType.BY_SAMPLE : HistorianType.UNKNOWN, rawLimit);
    }

    /** With at most {@code rawLimit} stored values read one by one (see {@link #RAW_LIMIT}). */
    BarReader(HistoryService history, Budget medians, HistorianType type, long rawLimit) {
        this.history = history;
        this.medians = medians;
        this.type = type;
        this.rawLimit = rawLimit;
    }

    /** Most slices of one bar read through the historian's aggregates. */
    static final int MAX_BAR_SLICES = 200_000;

    /**
     * Most stretches of slices with bad samples read raw again; with more, the whole range is read
     * raw (when its values fit {@link #RAW_LIMIT}).
     */
    static final int MAX_MIXED_READS = 100;

    /**
     * Most stored values one bar pen reads one by one, of every raw read it makes together: above
     * it (or when what it would read cannot be counted) its bars come from the historian's
     * aggregates instead, which may include bad values. The Core historian reads about 600,000
     * values a second on the dev stack (2,000,000 in about 3.1 s, 8.3.6, measured), so this many stay
     * well inside one platform read ({@code HistoryService.TIMEOUT_S}) and the bars' 30-second refresh.
     */
    static final long RAW_LIMIT = 2_000_000;

    /**
     * One bar per period (see {@link Periods}): the historian's sum, count, minimum and maximum
     * per period (or per slice that fits every period, added up into its bar), else every stored value
     * read raw (a historian that cannot aggregate so, and always for a median).
     *
     * <p>A bar is made from good and uncertain values only, and the historians' aggregates are not:
     * the Core historian sums, counts and takes the minimum and maximum of bad samples too, the
     * TimescaleDB historian counts only good and uncertain samples but sums the bad ones (8.3.6,
     * checked). So the aggregates are used only where the historian says per sample that a slice
     * holds no bad one: on a historian whose share of good counts samples
     * ({@link HistorianType#goodBySample}), for slices whose share is whole. Every other slice, and
     * every bar on any other historian, is read raw, its bad values left out. A share weighed by
     * time never decides: a bad sample held for a millisecond hardly moves it.
     *
     * <p>On a historian whose sums come from rollups (see {@link HistorianType}) the slices are only
     * as long as its rollups fit ({@link HistorianType#alignedSlice}: on a chart in Asia/Kolkata a
     * day's bars are read in half hours, not in days that cut its hours in two), and a slice is taken
     * from its aggregates only when they agree with its count (see {@link SliceWriter}): a rollup not
     * refreshed since values were stored in its time is read raw.
     *
     * <p>Reading raw is bounded, one budget per pen ({@link #RAW_LIMIT}) for every raw read it makes:
     * the values are counted before they are read (the slices with bad samples by their count and
     * share of good, see {@link SliceWriter#mixedValues}; any other range by the historian's Count).
     * A pen with more, or whose values cannot be counted, has its bars made from the historian's
     * aggregates as they are, bad values maybe in them: the answer says so ({@code qualityMixed}).
     * A period with stored values in a slice the historian gives no usable aggregate for is left
     * out, never a part of it summed: the answer says so ({@code incomplete}). A median has no
     * such aggregate: it is refused above {@link PeriodBars#MEDIAN_LIMIT}.
     */
    public JsonObject bars(TagRef tag, long[] edges, PeriodBars.Value value) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        long until = Math.min(to, System.currentTimeMillis() + 1);
        if (value != PeriodBars.Value.MEDIAN && type.goodBySample()) {
            PeriodBars out = new PeriodBars(edges, value);
            SliceWriter w;
            try {
                w = sliceRead(tag, edges, out, false);
            } catch (HistoryService.Stop e) {
                throw e;
            } catch (Exception e) {
                // Not every historian sums: the stored values below.
                w = null;
            }
            if (w != null && w.rows > 0) {
                long mixed = w.mixedValues();
                if (mixed >= 0 && mixed <= rawLimit && w.mixed().size() <= MAX_MIXED_READS) {
                    // (The stretches with bad samples, read raw: only their good and uncertain values count.)
                    for (long[] r : w.mixed()) {
                        history.run(tag, HistoryService.rawParams(tag, r[0], r[1], false), new BarWriter(out, r[0], r[1]));
                    }
                    return out.toJson();
                }
                // Too many stretches, too many values in them, or values that cannot be counted:
                // every value read raw when all of them fit the budget, else the aggregates as they are.
                long all = mixed < 0 ? -1 : plus(w.clean, mixed);
                return all >= 0 && all <= rawLimit ? raw(tag, edges, value, until) : fromAggregates(tag, edges, value, all);
            }
        }
        long count = history.countPoints(tag, from, until);
        if (value != PeriodBars.Value.MEDIAN) {
            if (count >= 0 && count <= rawLimit) {
                return raw(tag, edges, value, until);
            }
            return fromAggregates(tag, edges, value, count);
        }
        if (count > PeriodBars.MEDIAN_LIMIT) {
            throw new Errors.Invalid("A median reads every stored value, and this range holds " + count
                + ": pick a shorter range or another value per bar.");
        }
        // (Room for what was counted and what may still be stored while it is read; the read keeps
        // no more than that.)
        // (A historian that cannot count, -1: room for the most a median keeps.)
        long room = count < 0 ? PeriodBars.MEDIAN_LIMIT
            : Math.min(PeriodBars.MEDIAN_LIMIT, count + Math.max(1_000, count / 10));
        if (!medians.take(room)) {
            throw new HistoryService.Busy("Medians of other charts take the memory the gateway keeps for them just "
                + "now. Try again in a moment, or pick another value per bar.");
        }
        try {
            PeriodBars out = new PeriodBars(edges, value, room);
            history.run(tag, HistoryService.rawParams(tag, from, until, false), new BarWriter(out));
            return out.toJson();
        } finally {
            medians.give(room);
        }
    }

    /** Every stored value of the range read one by one into bars (counted first, within the budget). */
    private JsonObject raw(TagRef tag, long[] edges, PeriodBars.Value value, long until) throws Exception {
        PeriodBars out = new PeriodBars(edges, value);
        history.run(tag, HistoryService.rawParams(tag, edges[0], until, false), new BarWriter(out));
        return out.toJson();
    }

    /** a + b, at most {@code Long.MAX_VALUE}. */
    static long plus(long a, long b) {
        long s = a + b;
        return s < 0 ? Long.MAX_VALUE : s;
    }

    /**
     * Bars of a pen with too many stored values to read one by one ({@code count}, -1: not
     * counted), from the historian's aggregates per slice as they are: marked {@code qualityMixed},
     * as they may include bad values; a period with a slice that has none to use is left out
     * ({@code incomplete}). Refused, with why, when the historian gives none for them.
     */
    private JsonObject fromAggregates(TagRef tag, long[] edges, PeriodBars.Value value, long count) throws Exception {
        PeriodBars out = new PeriodBars(edges, value);
        boolean made;
        try {
            made = aggregated(tag, edges, out);
        } catch (HistoryService.Stop e) {
            throw e;
        } catch (Exception e) {
            made = false;
        }
        if (!made) {
            throw new Errors.Invalid((count < 0 ? "This historian cannot count the values these bars would read"
                : "These bars would read " + count + " stored values, more than the " + rawLimit + " read one by one")
                + ", and it gives no sums per period for them: pick a shorter range or longer bars.");
        }
        JsonObject json = out.toJson();
        json.addProperty("qualityMixed", true);
        return json;
    }

    /**
     * The historian's aggregates per slice into bars, bad values maybe in them; false when it gave
     * none to use (no bar, and not because nothing was stored).
     */
    private boolean aggregated(TagRef tag, long[] edges, PeriodBars out) throws Exception {
        SliceWriter w = sliceRead(tag, edges, out, true);
        return w != null && w.rows > 0 && (out.shown() > 0 || w.empty == w.rows);
    }

    /**
     * The historian's sum, count, minimum, maximum and share of good per slice that fits every
     * period, into {@code out} (see {@link SliceWriter}, {@code asTheyAre}); null when no slice
     * fits (then nothing was read).
     */
    private SliceWriter sliceRead(TagRef tag, long[] edges, PeriodBars out, boolean asTheyAre) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        long common = sliceOf(edges);
        // (No slice that takes a rollup reaching over its edge.)
        long slice = common <= 0 ? 0 : type.alignedSlice(from, common);
        long slices = slice <= 0 ? 0 : (to - from) / slice;
        if (slices < 1 || slices > MAX_BAR_SLICES || (to - from) % slice != 0) {
            return null;
        }
        QualifiedPath p = HistoryService.qualified(tag);
        List<Aggregate> modes = new java.util.ArrayList<>(List.of(AggregationMode.Sum, AggregationMode.Count,
            AggregationMode.Minimum, AggregationMode.Maximum, AggregationMode.PctGood));
        List<String> aliases = new java.util.ArrayList<>(List.of("sum", "count", "min", "max", "pctgood"));
        boolean rollups = type.fromRollups(slice);
        if (rollups) {
            // (The mean from the same rollups as the sum: their ratio is the number of values they hold.)
            modes.add(AggregationMode.SimpleAverage);
            aliases.add("avg");
        }
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(java.util.Collections.nCopies(modes.size(), p))
            .aliases(aliases)
            .aggregationModes(modes)
            .aggregationMode(AggregationMode.Sum)
            .startDate(new Date(from))
            .endDate(new Date(to))
            .returnSize((int) slices)
            .returnFormat(ReturnFormat.Wide)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
            .build();
        SliceWriter w = new SliceWriter(out, slice, asTheyAre, type, rollups);
        history.run(tag, params, w);
        return w;
    }

    /**
     * The slice the historian aggregates bars in: the widest that fits every period exactly (one
     * per bar when the bars are equally long) and that the historian can sample by (the Core
     * historian cannot sample by more than 2^31 ms, see {@link HistoryService#COUNT_SLICE_MS}); 0 when none
     * keeps the read to {@link #MAX_BAR_SLICES} slices (then the stored values are read).
     */
    static long sliceOf(long[] edges) {
        return Periods.commonSlice(edges, HistoryService.COUNT_SLICE_MS, MAX_BAR_SLICES);
    }

    /** Tall rows into bars, nothing kept but what a median needs; only those in [from, until). */
    private static final class BarWriter extends TallRows {
        private final PeriodBars bars;
        private final long from;
        private final long until;

        BarWriter(PeriodBars bars) {
            this(bars, Long.MIN_VALUE, Long.MAX_VALUE);
        }

        BarWriter(PeriodBars bars, long from, long until) {
            this.bars = bars;
            this.from = from;
            this.until = until;
        }

        @Override
        void point(long t, Object v, int q) {
            if (t >= from && t < until) {
                bars.add(t, v, q);
            }
        }
    }

    /**
     * Wide rows of sum, count, minimum, maximum and share of good (and, from rollups, the mean) per slice into bars; empty slices
     * left out. A slice is empty only when its count says so: 0, or no count with
     * {@code Bad_NotFound} (how the Core historian answers a slice with nothing stored). A count
     * that cannot be read otherwise (none, text that is no number, another bad quality) may stand
     * for stored values, so that slice is read raw. A slice whose share of good samples is not
     * whole (or not known), or that lacks a good aggregate the bar's value needs, is not added
     * either: its time is kept in {@link #mixed()}, to be read raw, with the values that read goes
     * through ({@link #mixedValues}). (Only for a historian whose share counts samples, see
     * {@link HistorianType#goodBySample}: whole is all of them, exactly, its share decoded on the
     * historian's own scale, {@link HistorianType#fraction}.) A slice whose sum comes from rollups is
     * read raw as well unless the rollups agree with its count ({@link #agrees}).
     *
     * <p>{@code asTheyAre}: every slice with stored values and the aggregate the bar's value needs
     * is added whatever its share of good (bad values maybe in it), and no slice is kept to be read
     * raw; one whose count or aggregate cannot be read leaves its period out
     * ({@link PeriodBars#leaveOut}).
     */
    static final class SliceWriter extends HistoryService.Writer {
        private final PeriodBars bars;
        private final long slice;
        private final boolean asTheyAre;
        private final HistorianType type;
        /** Whether the sum, minimum and maximum come from rollups, with their mean beside them. */
        private final boolean rollups;
        /** Stretches to read raw: from, to and the values in them (-1: not known). */
        private final List<long[]> mixed = new java.util.ArrayList<>();
        int rows;
        /** Slices known to hold nothing. */
        int empty;
        /** The values of the slices taken from their aggregates (no bad one among them, so their count is all). */
        long clean;

        SliceWriter(PeriodBars bars, long slice) {
            this(bars, slice, false);
        }

        SliceWriter(PeriodBars bars, long slice, boolean asTheyAre) {
            this(bars, slice, asTheyAre, HistorianType.BY_SAMPLE, false);
        }

        SliceWriter(PeriodBars bars, long slice, boolean asTheyAre, HistorianType type, boolean rollups) {
            this.bars = bars;
            this.slice = slice;
            this.asTheyAre = asTheyAre;
            this.type = type;
            this.rollups = rollups;
        }

        /** The stretches of slices to read raw, neighbours joined, in time order: [from, to, values]. */
        List<long[]> mixed() {
            return mixed;
        }

        /** The values the raw reads of {@link #mixed()} go through, together; -1 when one is not known. */
        long mixedValues() {
            long n = 0;
            for (long[] r : mixed) {
                if (r[2] < 0) {
                    return -1;
                }
                n = plus(n, r[2]);
            }
            return n;
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            rows++;
            long t = HistoryService.time(row[0]);
            if (bars.barOf(t) < 0) {
                // (A slice outside the bars: the TimescaleDB historian gives one from the range's end.)
                rows--;
                return;
            }
            // (The count decides: a historian gives values, even marked good, for an empty slice.)
            long c = count(row, qualities);
            if (c == 0) {
                empty++;
                return;
            }
            double sum = number(row, 1, qualities);
            double lo = number(row, 3, qualities);
            double hi = number(row, 4, qualities);
            if (asTheyAre) {
                if (c > 0 && usable(sum, lo, hi)) {
                    bars.addSlice(t, sum, c, lo, hi);
                } else {
                    // (Values stored, or maybe, and nothing to count them by: no part of the period summed.)
                    bars.leaveOut(t);
                }
                return;
            }
            boolean countBad = HistoryService.column(qualities, 2) == Series.BAD;
            double good = type.fraction(number(row, 5, qualities));
            // Bad samples in it (or no share to tell): its aggregates count them too. A count marked
            // bad, or no usable aggregate for the value the bar shows (a minimum of 0 at bad quality,
            // no maximum at all), or rollups that do not hold the values counted: the slice is read raw as well.
            if (c < 0 || !(good >= 1.0) || countBad || !usable(sum, lo, hi)
                    || (rollups && bars.value() != PeriodBars.Value.COUNT && !agrees(sum, number(row, 6, qualities), lo, hi, c))) {
                mixed(t, c < 0 || countBad ? -1 : stored(c, good));
                return;
            }
            bars.addSlice(t, sum, c, lo, hi);
            clean = plus(clean, c);
        }

        /**
         * Whether rollups hold the values of a slice its count counts (every one good): their sum over
         * their mean is the number of values in them, so it is the count when they were refreshed
         * since the last of them was stored, and differs when one stored later has not reached them.
         * Not known (false) without a mean, or with one too close to 0 beside the values to divide by.
         */
        static boolean agrees(double sum, double mean, double lo, double hi, long count) {
            if (!Double.isFinite(sum) || !Double.isFinite(mean) || count <= 0) {
                return false;
            }
            double scale = Math.max(Double.isFinite(lo) ? Math.abs(lo) : 0, Double.isFinite(hi) ? Math.abs(hi) : 0);
            if (mean == 0 || Math.abs(mean) < 1e-6 * scale) {
                return false;
            }
            return Math.abs(sum / mean - count) < 0.5;
        }

        /**
         * The values a raw read of a slice goes through: its count is of the good and uncertain ones,
         * its share of good says how many they are of all (by sample), so all of them are the count
         * over the share. -1 when the share does not say ({@code good} not above 0).
         */
        static long stored(long count, double good) {
            if (!(good > 0)) {
                return -1;
            }
            double all = Math.ceil(count / Math.min(1.0, good));
            return all >= Long.MAX_VALUE ? Long.MAX_VALUE : (long) all;
        }

        /** The slice from {@code t} is read raw, with its values ({@code n}, -1: not known): joined to the stretch before when they touch. */
        private void mixed(long t, long n) {
            long[] last = mixed.isEmpty() ? null : mixed.get(mixed.size() - 1);
            if (last != null && last[1] == t) {
                last[1] = t + slice;
                last[2] = last[2] < 0 || n < 0 ? -1 : plus(last[2], n);
            } else {
                mixed.add(new long[] {t, t + slice, n});
            }
        }

        /**
         * The slice's count: 0 for a slice known to be empty, -1 when it is not known (then the slice
         * is read raw). A count as text (the Core historian's for a String tag) is read as its number.
         */
        static long count(Object[] row, QualityCode[] qualities) {
            if (row.length < 5) {
                return -1;
            }
            Object v = row[2];
            QualityCode q = qualities != null && qualities.length > 2 ? qualities[2] : null;
            Long n = null;
            if (v instanceof Number num) {
                n = num.longValue();
            } else if (v instanceof String text) {
                try {
                    n = Long.parseLong(text.trim());
                } catch (NumberFormatException e) {
                    n = null;
                }
            }
            if (n == null) {
                return v == null && q != null && q.is(QualityCode.Bad_NotFound) ? 0 : -1;
            }
            if (n <= 0) {
                // (A zero marked bad is no zero the historian vouches for.)
                return q != null && q.isBad() && !q.is(QualityCode.Bad_NotFound) ? -1 : 0;
            }
            return n;
        }

        /** Whether the slice has the aggregate the bar's value is made of. */
        private boolean usable(double sum, double lo, double hi) {
            return switch (bars.value()) {
                case SUM, AVERAGE -> Double.isFinite(sum);
                case MINIMUM -> Double.isFinite(lo);
                case MAXIMUM -> Double.isFinite(hi);
                case COUNT -> true;
                case MEDIAN -> false;
            };
        }

        /** A column's number, NaN when it has none or its quality is bad. */
        private static double number(Object[] row, int i, QualityCode[] qualities) {
            return row.length > i && row[i] instanceof Number n && HistoryService.column(qualities, i) != Series.BAD
                ? n.doubleValue() : Double.NaN;
        }
    }
}
