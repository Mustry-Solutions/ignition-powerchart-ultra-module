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
     * values. A median takes its room as its rows come ({@link Room}); one that finds none is
     * refused as busy, with why, instead of waiting.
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

    /** Values taken from the budget at a time once a median's room is full. */
    static final long MEDIAN_GROWTH = 100_000;

    /**
     * The room one median holds in the gateway's budget: taken as the rows of its read come, never
     * more than its limit, all given back when it is done. What the historian counted first only
     * decides the room taken before the read; a count that falls short never refuses a median
     * within its limit.
     */
    static final class Room implements AutoCloseable {
        private final Budget budget;
        private final long limit;
        private long held;
        /** Given back: a row still written by a read given up takes nothing more. */
        private boolean closed;

        Room(Budget budget, long limit) {
            this.budget = budget;
            this.limit = limit;
        }

        /** Whether room for {@code n} values is held, taking more from the budget when needed. */
        synchronized boolean cover(long n) {
            if (n <= held) {
                return true;
            }
            if (closed) {
                return false;
            }
            // (A part at a time; when the budget has less left, what this row needs.)
            long more = Math.min(limit - held, Math.max(n - held, Math.max(MEDIAN_GROWTH, held / 2)));
            if (more <= 0) {
                return false;
            }
            if (!budget.take(more)) {
                more = n - held;
                if (!budget.take(more)) {
                    return false;
                }
            }
            held += more;
            return n <= held;
        }

        synchronized long held() {
            return held;
        }

        @Override
        public synchronized void close() {
            budget.give(held);
            held = 0;
            closed = true;
        }
    }

    /** Why a median finds no room in the gateway's budget. */
    private static final String NO_MEDIAN_ROOM = "Medians of other charts take the memory the gateway keeps for "
        + "them just now. Try again in a moment, or pick another value per bar.";

    // (Neither historian leaves bad samples out of an aggregate when asked to ignore bad quality, checked.)

    private final HistoryService history;
    private final Budget medians;
    private final HistorianType type;
    private final long rawLimit;

    /** On a historian nothing is known of (see {@link HistorianType}). */
    public BarReader(HistoryService history) {
        this(history, HistorianType.UNKNOWN);
    }

    /** On a historian of this type: its aggregates read in slices its rollups fit (see {@link HistorianType}). */
    public BarReader(HistoryService history, HistorianType type) {
        this(history, MEDIANS, type, RAW_LIMIT);
    }

    BarReader(HistoryService history, Budget medians) {
        this(history, medians, HistorianType.UNKNOWN, RAW_LIMIT);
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
     * Most stored values one bar pen reads one by one: above it (or when what it would read cannot
     * be counted) its bars come from the historian's aggregates instead, which may include bad
     * values. The budget is kept by the rows the read actually gets, not only by the historian's
     * Count first (the TimescaleDB historian's leaves Good_Unspecified out): a read that gets more
     * drops what it made, drains the rest unkept, and the aggregates are read instead. The Core
     * historian reads about 600,000 values a second on the dev stack (2,000,000 in about 3.1 s,
     * 8.3.6, measured), so this many stay well inside one platform read
     * ({@code HistoryService.TIMEOUT_S}) and the bars' 30-second refresh.
     */
    static final long RAW_LIMIT = 2_000_000;

    /**
     * One bar per period (see {@link Periods}), from every stored value of the range read one by
     * one, its bad values left out (a bar is made from good and uncertain values only).
     *
     * <p>Reading raw is bounded, one budget per pen ({@link #RAW_LIMIT}): the values are counted
     * first, by the historian's Count of the range, and the raw read counts every row it gets,
     * whatever its quality. A pen with more, or whose values cannot be counted, has its bars made
     * from the historian's sum, count, minimum and maximum per slice as they are, bad values maybe
     * in them (see {@link HistorianType}): the answer says so ({@code qualityMixed}). No historian
     * is trusted with its own count or share of good to leave any slice unread. An average is Sum
     * over Count only where the historian's Count counts what its Sum adds (the Core historian's);
     * elsewhere it is the historian's own average of a period read as one slice, and a period of
     * several slices has none. A period with stored values in a slice the historian gives no usable
     * aggregate for, or a zero count beside a number (values its Count left out), is left out,
     * never a part of it summed, and so is one with a slice the historian gave no row for (unless
     * it leaves out the slices with nothing stored, {@link HistorianType#omitsEmptySlices}): the
     * answer says so ({@code incomplete}). Those slices are only as long as the historian's aggregates fit
     * ({@link HistorianType#alignedSlice}): on the TimescaleDB historian, its rollups (on a chart in
     * Asia/Kolkata a day's bars are read in 45 minutes, not in days that cut its hours in two); on
     * any other, slices on multiples of their length since 1970 (the Core historian's windows for an
     * analog tag: a day in Brussels is read in hours, not in UTC days that cut it at 01:00). A
     * median has no such aggregate: it is refused above {@link PeriodBars#MEDIAN_LIMIT}.
     */
    public JsonObject bars(TagRef tag, long[] edges, PeriodBars.Value value) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        long until = Math.min(to, System.currentTimeMillis() + 1);
        long count = history.countPoints(tag, from, until, type);
        if (value != PeriodBars.Value.MEDIAN) {
            if (count >= 0 && count <= rawLimit) {
                return raw(tag, edges, value, until);
            }
            return fromAggregates(tag, edges, value, count < 0
                ? "This historian cannot count the values these bars would read"
                : "These bars would read " + count + " stored values, more than the " + rawLimit + " read one by one");
        }
        long limit = medianLimit();
        if (count > limit) {
            throw tooManyForAMedian(Long.toString(count));
        }
        // Every row the read gets counts against the limit, whatever the historian counted first (the
        // TimescaleDB historian's Count leaves Good_Unspecified out), and the room grows with them.
        // (First the room for what was counted and what may still be stored while it is read; a
        // historian that cannot count, -1: a first part of it.)
        try (Room room = new Room(medians, limit)) {
            long first = count < 0 ? MEDIAN_GROWTH : count + Math.max(1_000, count / 10);
            if (!room.cover(Math.min(limit, first))) {
                throw new HistoryService.Busy(NO_MEDIAN_ROOM);
            }
            PeriodBars out = new PeriodBars(edges, value);
            BarWriter w = new BarWriter(out, limit, room);
            history.run(tag, HistoryService.rawParams(tag, from, until, false), w);
            if (w.over) {
                throw tooManyForAMedian("more than " + limit);
            }
            return out.toJson();
        }
    }

    /** Most stored values a median reads (and keeps), counted row by row. */
    private long medianLimit() {
        return Math.min(rawLimit, PeriodBars.MEDIAN_LIMIT);
    }

    private static Errors.Invalid tooManyForAMedian(String held) {
        return new Errors.Invalid("A median reads every stored value, and this range holds " + held
            + ": pick a shorter range or another value per bar.");
    }

    /**
     * Every stored value of the range read one by one into bars (counted first, within the budget).
     * A read that gets more rows than the budget drops what it made and drains the rest unkept;
     * then the bars come from the aggregates.
     */
    private JsonObject raw(TagRef tag, long[] edges, PeriodBars.Value value, long until) throws Exception {
        PeriodBars out = new PeriodBars(edges, value);
        BarWriter w = new BarWriter(out, rawLimit);
        history.run(tag, HistoryService.rawParams(tag, edges[0], until, false), w);
        if (w.over) {
            return fromAggregates(tag, edges, value, "These bars hold more than the " + rawLimit
                + " stored values read one by one");
        }
        return out.toJson();
    }

    /**
     * Bars of a pen with too many stored values to read one by one ({@code why} says so), from the
     * historian's aggregates per slice as they are: marked {@code qualityMixed}, as they may
     * include bad values; a period with a slice that has none to use is left out
     * ({@code incomplete}). Refused, with why, when the read succeeds and gives no aggregates for
     * them; a read that fails fails as it is (its text in the gateway log, under a reference).
     */
    private JsonObject fromAggregates(TagRef tag, long[] edges, PeriodBars.Value value, String why) throws Exception {
        PeriodBars out = new PeriodBars(edges, value);
        if (!aggregated(tag, edges, out)) {
            throw new Errors.Invalid(why + ", and it gives no sums per period for them: pick a shorter range or longer bars.");
        }
        JsonObject json = out.toJson();
        json.addProperty("qualityMixed", true);
        return json;
    }

    /**
     * The historian's aggregates per slice into bars, bad values maybe in them; false when it gave
     * none to use (no bar, and not because nothing was stored, nor because some were left out as
     * values its aggregates cannot account for or for a slice it gave no row for: then the answer
     * has fewer bars, or none, and says it is incomplete). No row at all from a historian that
     * leaves out the slices with nothing stored ({@link HistorianType#omitsEmptySlices}) is a range
     * with nothing stored: no bars.
     */
    private boolean aggregated(TagRef tag, long[] edges, PeriodBars out) throws Exception {
        SliceWriter w = sliceRead(tag, edges, out);
        if (w != null && w.rows == 0) {
            return type.omitsEmptySlices();
        }
        if (w != null) {
            w.leaveOutMissing();
        }
        return w != null && (out.shown() > 0 || w.empty == w.rows || w.unsure > 0 || w.missing > 0);
    }

    /**
     * The historian's sum, count, minimum and maximum per slice that fits every period (and its
     * rollups), into {@code out} (see {@link SliceWriter}); null when no slice fits (then nothing
     * was read).
     */
    private SliceWriter sliceRead(TagRef tag, long[] edges, PeriodBars out) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        // (No slice the historian aggregates over its edge: a rollup, or a window on its own grid.)
        HistorianType.Slices plan = type.periodSlices(from, to, sliceOf(edges), MAX_BAR_SLICES);
        if (plan == null) {
            return null;
        }
        long slice = plan.slice();
        QualifiedPath p = HistoryService.qualified(tag);
        List<Aggregate> modes = new java.util.ArrayList<>(List.of(AggregationMode.Sum, AggregationMode.Count,
            AggregationMode.Minimum, AggregationMode.Maximum));
        List<String> aliases = new java.util.ArrayList<>(List.of("sum", "count", "min", "max"));
        if (out.value() == PeriodBars.Value.AVERAGE && !type.countMatchesSum()) {
            // (Its Sum over its Count is no mean: its own plain mean of each slice.)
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
            .returnSize(plan.count())
            .returnFormat(ReturnFormat.Wide)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
            .build();
        // (A slice that starts after now holds nothing yet, as the raw read reads up to now only.)
        long until = Math.min(to, System.currentTimeMillis() + 1);
        SliceWriter w = new SliceWriter(out, type, plan, until);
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

    /**
     * Tall rows into bars, nothing kept but what a median needs. Every row the read gets is
     * counted, whatever its quality: past {@code limit} it is {@link #over}, and the rest is read
     * through unkept (never stopped, so the platform logs nothing). A median's rows each need room
     * in its {@link Room} first: none left in the gateway's budget fails the read as busy (drained).
     */
    static final class BarWriter extends TallRows {
        private final PeriodBars bars;
        private final long limit;
        private final Room room;
        long rows;
        volatile boolean over;

        BarWriter(PeriodBars bars, long limit) {
            this(bars, limit, null);
        }

        BarWriter(PeriodBars bars, long limit, Room room) {
            this.bars = bars;
            this.limit = limit;
            this.room = room;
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
            if (room != null && !room.cover(rows)) {
                throw new HistoryService.Busy(NO_MEDIAN_ROOM);
            }
            bars.add(t, v, q);
        }
    }

    /**
     * Wide rows of sum, count, minimum and maximum per slice (and the historian's own average,
     * {@code avg}, where its Sum over its Count is no mean) into bars, as they are (bad values
     * maybe in them); empty slices left out. A slice is empty only when its count says so: 0, or
     * no count with {@code Bad_NotFound} (how the Core historian answers a slice with nothing
     * stored), and, where the historian's Count leaves samples out
     * ({@link HistorianType#zeroCountIsEmpty}), no number beside it. A zero count beside a number
     * is ambiguous: values the Count left out. Such a slice, one whose count cannot be read
     * otherwise (none, text that is no number, another bad quality), or one that lacks a good
     * aggregate the bar's value needs, may hold stored values it cannot add: its period is left
     * out ({@link PeriodBars#leaveOut}). An average on a historian whose Count does not match its
     * Sum is its own average of a period read as one slice; a period of several slices has none.
     * A planned slice the historian gave no row for is a slice with nothing stored only where it
     * leaves those out ({@link HistorianType#omitsEmptySlices}); elsewhere its period is left out
     * too ({@link #leaveOutMissing}), never the sum of the slices it did give.
     */
    static final class SliceWriter extends HistoryService.Writer {
        private final PeriodBars bars;
        private final HistorianType type;
        /** The slices asked for (null: none tracked). */
        private final HistorianType.Slices plan;
        /** The length of each slice read. */
        private final long slice;
        /** Slices starting at or after this time are not missed: nothing is stored there yet. */
        private final long until;
        /** The planned slices a row came for. */
        private final java.util.BitSet seen = new java.util.BitSet();
        private int avg = 5;
        int rows;
        /** Planned slices with no row, their periods left out. */
        int missing;
        /** Slices known to hold nothing. */
        int empty;
        /**
         * Slices left out for what their aggregates say, not for one missing: a zero count beside a
         * number, or a mean that cannot be combined with another part of its period.
         */
        int unsure;

        /** On a historian whose Count counts every sample (as the Core historian's). */
        SliceWriter(PeriodBars bars) {
            this(bars, HistorianType.CORE, null, Long.MAX_VALUE);
        }

        SliceWriter(PeriodBars bars, HistorianType type, HistorianType.Slices plan, long until) {
            this.bars = bars;
            this.type = type;
            this.plan = plan;
            this.slice = plan == null ? 0 : plan.slice();
            this.until = until;
        }

        /**
         * Leaves out the period of each planned slice the historian gave no row for, unless it
         * leaves out the slices with nothing stored: one it should have answered and did not may
         * hold values, and a period summed without it would be short of them.
         */
        void leaveOutMissing() {
            if (plan == null || type.omitsEmptySlices()) {
                return;
            }
            for (int k = seen.nextClearBit(0); k < plan.count(); k = seen.nextClearBit(k + 1)) {
                long t = plan.from() + k * slice;
                if (t >= until) {
                    break;
                }
                missing++;
                bars.leaveOut(t);
            }
        }

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            avg = index("avg", 5);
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
            if (plan != null) {
                long k = Math.floorDiv(t - plan.from(), slice);
                if (k >= 0 && k < plan.count()) {
                    seen.set((int) k);
                }
            }
            long c = count(row, qualities);
            double sum = number(row, 1, qualities);
            double lo = number(row, 3, qualities);
            double hi = number(row, 4, qualities);
            double mean = number(row, avg, qualities);
            if (c == 0) {
                if (type.zeroCountIsEmpty() || !(Double.isFinite(lo) || Double.isFinite(hi) || Double.isFinite(mean)
                        || Double.isFinite(sum) && sum != 0)) {
                    empty++;
                    return;
                }
                // (Values its Count left out, of a quality its aggregates cannot tell: no part of the period summed.)
                unsure++;
                bars.leaveOut(t);
                return;
            }
            if (c > 0 && bars.value() == PeriodBars.Value.AVERAGE && !type.countMatchesSum()) {
                if (!Double.isFinite(mean)) {
                    // (No average of its own for the slice: no part of the period summed.)
                    bars.leaveOut(t);
                } else if (bars.isPeriod(t, slice)) {
                    bars.addMean(t, mean, c, lo, hi);
                } else {
                    // (Its Sum over its Count is no mean, and its slices have no common denominator.)
                    unsure++;
                    bars.leaveOut(t);
                }
            } else if (c < 0 || !usable(sum, lo, hi)) {
                // (Values stored, or maybe, and nothing to count them by: no part of the period summed.)
                bars.leaveOut(t);
            } else {
                bars.addSlice(t, sum, c, lo, hi);
            }
        }

        /**
         * The slice's count: 0 for a slice known to be empty, -1 when it is not known (then its period
         * is left out). A count as text (the Core historian's for a String tag) is read as its number.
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
