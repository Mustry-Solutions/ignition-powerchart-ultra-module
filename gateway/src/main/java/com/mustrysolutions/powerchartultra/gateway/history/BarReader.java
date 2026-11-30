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

    /**
     * The historian types whose share of good per slice (PctGood) counts stored samples, not time,
     * so a whole share says no sample in the slice was bad: the TimescaleDB historian (good and
     * uncertain samples of all of them, checked on 8.3.6). The Core historian weighs its share by
     * time (a bad sample followed a millisecond later by a good one leaves it whole) and counts bad
     * samples too, and neither historian leaves bad samples out of an aggregate when asked to
     * ignore bad quality (checked).
     */
    static final java.util.Set<String> GOOD_BY_SAMPLE = java.util.Set.of("timescaledb-historian");

    /** Whether a historian of this type (its profile type, as its configuration names it) counts its share of good by sample. */
    public static boolean goodBySample(String historianType) {
        return historianType != null && GOOD_BY_SAMPLE.contains(historianType.trim().toLowerCase(java.util.Locale.ROOT));
    }

    private final HistoryService history;
    private final Budget medians;
    private final boolean bySample;
    private final long rawLimit;

    /** For a historian whose share of good is not known to count samples: every bar from the stored values. */
    public BarReader(HistoryService history) {
        this(history, false);
    }

    /** With {@code goodBySample}: the historian's share of good counts samples (see {@link #goodBySample}). */
    public BarReader(HistoryService history, boolean goodBySample) {
        this(history, MEDIANS, goodBySample);
    }

    BarReader(HistoryService history, Budget medians) {
        this(history, medians, false);
    }

    BarReader(HistoryService history, Budget medians, boolean goodBySample) {
        this(history, medians, goodBySample, RAW_LIMIT);
    }

    /** With at most {@code rawLimit} stored values read one by one (see {@link #RAW_LIMIT}). */
    BarReader(HistoryService history, Budget medians, boolean goodBySample, long rawLimit) {
        this.history = history;
        this.medians = medians;
        this.bySample = goodBySample;
        this.rawLimit = rawLimit;
    }

    /** Most slices of one bar read through the historian's aggregates. */
    static final int MAX_BAR_SLICES = 200_000;

    /** Most stretches of slices with bad samples read raw again; with more, the whole range is read raw. */
    static final int MAX_MIXED_READS = 100;

    /**
     * Most stored values one bar pen reads one by one: above it (or when the historian cannot
     * count them) its bars come from the historian's aggregates instead, which may include bad
     * values. The Core historian reads about 600,000 values a second on the dev stack (2,000,000 in
     * about 3.1 s, 8.3.6, measured), so this many stay well inside one platform read
     * ({@code HistoryService.TIMEOUT_S}) and the bars' 30-second refresh.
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
     * holds no bad one: on a historian whose share of good counts samples ({@link #goodBySample}),
     * for slices whose share is whole. Every other slice, and every bar on any other historian, is
     * read raw, its bad values left out. A share weighed by time never decides: a bad sample held
     * for a millisecond hardly moves it.
     *
     * <p>Reading raw is bounded: the stored values are counted first, and a pen with more than
     * {@link #RAW_LIMIT} (or whose historian cannot count them) has its bars made from the
     * historian's aggregates as they are, bad values maybe in them: the answer says so
     * ({@code qualityMixed}). A median has no such aggregate: it is refused above
     * {@link PeriodBars#MEDIAN_LIMIT}.
     */
    public JsonObject bars(TagRef tag, long[] edges, PeriodBars.Value value) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        if (value != PeriodBars.Value.MEDIAN && bySample) {
            try {
                PeriodBars out = new PeriodBars(edges, value);
                if (barsFromSlices(tag, edges, out)) {
                    return out.toJson();
                }
            } catch (HistoryService.Stop e) {
                throw e;
            } catch (Exception e) {
                // Not every historian sums: the stored values below.
            }
        }
        long until = Math.min(to, System.currentTimeMillis() + 1);
        long count = history.countPoints(tag, from, until);
        if (value != PeriodBars.Value.MEDIAN) {
            if (count >= 0 && count <= rawLimit) {
                PeriodBars out = new PeriodBars(edges, value);
                history.run(tag, HistoryService.rawParams(tag, from, until, false), new BarWriter(out));
                return out.toJson();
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

    /**
     * Bars of a pen with too many stored values to read one by one ({@code count}, -1: not
     * counted), from the historian's aggregates per slice as they are: marked {@code qualityMixed},
     * as they may include bad values. Refused, with why, when the historian gives none for them.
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

    /** The historian's aggregates per slice into bars, bad values maybe in them; false when it gave none to use. */
    private boolean aggregated(TagRef tag, long[] edges, PeriodBars out) throws Exception {
        SliceWriter w = sliceRead(tag, edges, out, true);
        return w != null && w.rows > 0 && (out.any() || w.empty == w.rows);
    }

    /** False when the historian answered with nothing usable (then the stored values are read). */
    private boolean barsFromSlices(TagRef tag, long[] edges, PeriodBars out) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        SliceWriter w = sliceRead(tag, edges, out, false);
        if (w == null || w.rows == 0) {
            return false;
        }
        List<long[]> mixed = w.mixed();
        if (mixed.size() > MAX_MIXED_READS) {
            return false;
        }
        // (The stretches with bad samples, read raw: only their good and uncertain values count.)
        for (long[] r : mixed) {
            history.run(tag, HistoryService.rawParams(tag, r[0], r[1], false), new BarWriter(out, r[0], r[1]));
        }
        return out.any() || history.countPoints(tag, from, Math.min(to, System.currentTimeMillis() + 1)) == 0;
    }

    /**
     * The historian's sum, count, minimum, maximum and share of good per slice that fits every
     * period, into {@code out} (see {@link SliceWriter}, {@code asTheyAre}); null when no slice
     * fits (then nothing was read).
     */
    private SliceWriter sliceRead(TagRef tag, long[] edges, PeriodBars out, boolean asTheyAre) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        long slice = sliceOf(edges);
        long slices = slice <= 0 ? 0 : (to - from) / slice;
        if (slices < 1 || slices > MAX_BAR_SLICES || (to - from) % slice != 0) {
            return null;
        }
        QualifiedPath p = HistoryService.qualified(tag);
        List<Aggregate> modes = List.of(AggregationMode.Sum, AggregationMode.Count, AggregationMode.Minimum,
            AggregationMode.Maximum, AggregationMode.PctGood);
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(p, p, p, p, p))
            .aliases(List.of("sum", "count", "min", "max", "pctgood"))
            .aggregationModes(modes)
            .aggregationMode(AggregationMode.Sum)
            .startDate(new Date(from))
            .endDate(new Date(to))
            .returnSize((int) slices)
            .returnFormat(ReturnFormat.Wide)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
            .build();
        SliceWriter w = new SliceWriter(out, slice, asTheyAre);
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
     * Wide rows of sum, count, minimum, maximum and share of good per slice into bars; empty slices
     * left out. A slice is empty only when its count says so: 0, or no count with
     * {@code Bad_NotFound} (how the Core historian answers a slice with nothing stored). A count
     * that cannot be read otherwise (none, text that is no number, another bad quality) may stand
     * for stored values, so that slice is read raw. A slice whose share of good samples is not
     * whole (or not known), or that lacks a good aggregate the bar's value needs, is not added
     * either: its time is kept in {@link #mixed()}, to be read raw. (Only for a historian whose
     * share counts samples, see {@link BarReader#goodBySample}: whole is all of them, exactly.)
     *
     * <p>{@code asTheyAre}: every slice with stored values and the aggregate the bar's value needs
     * is added whatever its share of good (bad values maybe in it), and no slice is kept to be read
     * raw; one whose count or aggregate cannot be read is left out.
     */
    static final class SliceWriter extends HistoryService.Writer {
        private final PeriodBars bars;
        private final long slice;
        private final boolean asTheyAre;
        private final List<long[]> mixed = new java.util.ArrayList<>();
        int rows;
        /** Slices known to hold nothing. */
        int empty;

        SliceWriter(PeriodBars bars, long slice) {
            this(bars, slice, false);
        }

        SliceWriter(PeriodBars bars, long slice, boolean asTheyAre) {
            this.bars = bars;
            this.slice = slice;
            this.asTheyAre = asTheyAre;
        }

        /** The stretches of slices to read raw, neighbours joined, in time order. */
        List<long[]> mixed() {
            return mixed;
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            rows++;
            long t = HistoryService.time(row[0]);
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
                }
                return;
            }
            if (c < 0) {
                mixed(t);
                return;
            }
            double good = number(row, 5, qualities);
            // Bad samples in it (or no share to tell): its aggregates count them too. A count marked
            // bad, or no usable aggregate for the value the bar shows (a minimum of 0 at bad quality,
            // no maximum at all): the slice is read raw as well.
            if (!(HistoryService.fraction(good) >= 1.0) || HistoryService.column(qualities, 2) == Series.BAD
                    || !usable(sum, lo, hi)) {
                mixed(t);
                return;
            }
            bars.addSlice(t, sum, c, lo, hi);
        }

        /** The slice from {@code t} is read raw: joined to the stretch before when they touch. */
        private void mixed(long t) {
            long[] last = mixed.isEmpty() ? null : mixed.get(mixed.size() - 1);
            if (last != null && last[1] == t) {
                last[1] = t + slice;
            } else {
                mixed.add(new long[] {t, t + slice});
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
