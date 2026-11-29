package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.ZoneId;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.QualifiedPathUtils;
import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.Aggregate;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;
import com.inductiveautomation.ignition.common.sqltags.history.BasicTagHistoryQueryParams;
import com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryFlags;
import com.inductiveautomation.ignition.common.util.Flags;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * Reads one pen's history through the platform's tag history manager, so any historian
 * works (Core, SQL Historian, TimescaleDB, Factry, ...).
 *
 * <p>Raw ("as stored") data comes from a tall query with no interpolation and the bounding
 * values on both sides, so the line reaches the chart edges. When a pen has more points in
 * the range than the chart can show ({@code rawLimit}, sized to the chart width by the
 * component), it asks the historian for {@code buckets} slices of mean, minimum and
 * maximum instead; a historian that cannot aggregate gets its raw data bucketed here.
 *
 * <p>A platform read is never stopped once it runs: a writer that throws makes the platform log
 * "Error executing historical tag read". A read with more points than wanted is drained (the rest
 * read and left out, so memory stays bounded), and a read given up ({@code cancelled}: a newer
 * range, the chart closed) drains and drops what comes, or is not started at all. A read past
 * its request's deadline is not started either, and one that runs past it drops what comes and
 * ends with {@link TimedOut}.
 */
public final class HistoryService {

    /**
     * Longest wait for one platform read: shorter than a request's own deadline
     * ({@link HistoryRequests#REQUEST_TIMEOUT_MS}), which is shorter than the browser's, so the
     * chart hears which pen did not answer instead of only that the request failed.
     */
    static final long TIMEOUT_S = 90;

    private final TagHistoryManager history;
    private final BooleanSupplier cancelled;
    /** No platform read starts after this time (ms); a running one gives up its rows. */
    private final long deadline;

    public HistoryService(TagHistoryManager history) {
        this(history, () -> false);
    }

    /**
     * With {@code cancelled}, asked before every platform read and for every row: once it says
     * true no new read starts and a running one drains without keeping anything, and the read in
     * progress ends with {@link Superseded}.
     */
    public HistoryService(TagHistoryManager history, BooleanSupplier cancelled) {
        this(history, cancelled, Long.MAX_VALUE);
    }

    /** With a {@code deadline} (ms since the epoch) checked before every platform read and for every row. */
    public HistoryService(TagHistoryManager history, BooleanSupplier cancelled, long deadline) {
        this.history = history;
        this.cancelled = cancelled;
        this.deadline = deadline;
    }

    /** The request's deadline passed: the read was not started or its rows were dropped, nothing logged. */
    public static final class TimedOut extends RuntimeException {
        TimedOut() {
            super("The historian did not answer in time.", null, false, false);
        }
    }

    private boolean pastDeadline() {
        return deadline != Long.MAX_VALUE && System.currentTimeMillis() >= deadline;
    }

    /** The read was given up (a newer range, the chart closed): nothing to answer, nothing logged. */
    public static final class Superseded extends RuntimeException {
        Superseded() {
            super("A newer request replaced this one.", null, false, false);
        }
    }

    public static QualifiedPath qualified(TagRef tag) {
        return QualifiedPathUtils.toPathFromHistoricalString(tag.full());
    }

    /**
     * One pen over [start, end]: raw when it has at most {@code rawLimit} points, else
     * aggregated into {@code buckets} slices. Discrete pens are never averaged. The last
     * stored value before the start always leads, so a held value draws from the left edge.
     * With {@code gapAfter} (from the tag's history settings, see {@link Gaps}) a time longer
     * than that without a stored value is a gap.
     */
    public Series query(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete, long gapAfter)
            throws Exception {
        Read r = read(tag, start, end, rawLimit, buckets, discrete, gapAfter);
        long width = Math.max(1, (end - start) / Math.max(1, buckets));
        // (A slice's point stands for values anywhere in its slice; the fallback's lies at its middle.)
        long slack = r.series().mode() == Series.Mode.RAW ? 0 : r.bucketed() ? 2 * width : width;
        // (A discrete pen bucketed here kept only its changes: its gaps were found from every stored value.)
        boolean between = !(r.bucketed() && r.series().mode() == Series.Mode.RAW);
        return Gaps.mark(r.series(), gapAfter, slack, end, r.storedAt() == 0 ? null : r.storedAt(), between);
    }

    /** A pen's series as read, whether it was bucketed here, and its last stored value's time (0: none). */
    record Read(Series series, boolean bucketed, long storedAt) {}

    Read read(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete, long gapAfter)
            throws Exception {
        // Ask for the number of stored points first, so a pen with too many is not read raw
        // at all (stopping a raw read early makes the platform log an error).
        // What the historian holds up to the end, taken before the data is read: a value
        // committed later (store and forward catching up) then counts as not held, so the
        // browser keeps its live copy rather than losing it.
        Point lastStored = lastBefore(tag, end + 1);
        long storedAt = lastStored == null ? 0L : lastStored.t();
        long count = countPoints(tag, start, end);
        if (count < 0 || count <= rawLimit) {
            Series raw = new Series(Series.Mode.RAW);
            // Room for the bounding value on each side, so a pen of exactly rawLimit points
            // is not cut off. (More than that, values stored since the count or a historian that
            // cannot count: read and left out, never stopped for.)
            if (readRaw(tag, start, end, rawLimit + 2, raw)) {
                raw.storedUntil(storedAt);
                return new Read(withPrior(tag, start, raw), false, storedAt);
            }
        }
        if (!discrete) {
            try {
                Series agg = readAggregated(tag, start, end, buckets);
                if (agg.size() > 0) {
                    // The last value the historian holds: its slices cover up to there only.
                    endOnBad(start, agg, lastStored);
                    agg.storedUntil(storedAt);
                    return new Read(withPrior(tag, start, agg), false, storedAt);
                }
            } catch (Superseded | TimedOut e) {
                throw e;
            } catch (Exception e) {
                // Not every historian aggregates: fall back to bucketing the raw data here.
            }
        }
        // Stream every stored point of the range into the slices; nothing is held in memory.
        Buckets slices = new Buckets(start, end, Math.max(1, buckets), discrete, gapAfter);
        Point prior = lastBefore(tag, start);
        if (prior != null) {
            slices.add(prior.t(), prior.v(), prior.q());
        }
        BucketWriter w = new BucketWriter(slices);
        run(rawParams(tag, start, end, false), w);
        Series out = slices.result();
        out.storedUntil(storedAt);
        return new Read(out, true, storedAt);
    }

    /**
     * Longest slice of one Count: the Core historian cannot sample by more than 2^31
     * milliseconds (about 24.8 days), so a longer range is counted in several slices.
     */
    static final long COUNT_SLICE_MS = 20 * 86_400_000L;

    /**
     * A range that ends while a bad value is held: its last slice is only partly bad, so
     * nothing later would start the gap. The last stored value before the end decides.
     */
    static void endOnBad(long start, Series agg, Point last) {
        int k = agg.size() - 1;
        if (agg.quality(k) == Series.BAD) {
            return;
        }
        if (last != null && last.q() == Series.BAD && last.t() >= start) {
            agg.add(Math.max(last.t(), agg.time(k) + 1), null, null, null, Series.BAD);
        }
    }

    /** Stored points in [start, end] from the historian's Count aggregate, or -1 when it cannot say. */
    public long countPoints(TagRef tag, long start, long end) {
        int slices = (int) Math.max(1, Math.min(10_000, (end - start + COUNT_SLICE_MS - 1) / COUNT_SLICE_MS));
        try {
            BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
                .paths(List.of(qualified(tag)))
                .aggregationMode(AggregationMode.Count)
                .startDate(new Date(start))
                .endDate(new Date(end))
                .returnSize(slices)
                .returnFormat(ReturnFormat.Wide)
                .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
                .build();
            CountWriter w = new CountWriter();
            run(params, w);
            return w.rows == 0 || w.unknown ? -1 : w.total;
        } catch (Superseded | TimedOut e) {
            throw e;
        } catch (Exception e) {
            return -1;
        }
    }

    /**
     * Wide rows of one Count per slice, added up. The Core historian gives a text tag's count as
     * text ("4") and a slice with nothing in it as no value, Bad_NotFound: both are counts. Any
     * other answer makes the count unknown.
     */
    static final class CountWriter extends Writer {
        long total;
        int rows;
        boolean unknown;

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            rows++;
            Object v = row.length > 1 ? row[1] : null;
            QualityCode q = qualities != null && qualities.length > 1 ? qualities[1] : null;
            Long n = countOf(v, q);
            if (n == null) {
                unknown = true;
            } else {
                total += n;
            }
        }
    }

    /** A slice's count as the historian gives it, or null when it is none. */
    static Long countOf(Object v, QualityCode q) {
        if (q != null && q.isNot(QualityCode.Good) && !q.isGood()) {
            return v == null && q.is(QualityCode.Bad_NotFound) ? Long.valueOf(0) : null;
        }
        if (v instanceof Number n && Double.isFinite(n.doubleValue()) && n.doubleValue() >= 0) {
            return n.longValue();
        }
        if (v instanceof String text) {
            try {
                double d = Double.parseDouble(text.trim());
                return Double.isFinite(d) && d >= 0 ? Long.valueOf((long) d) : null;
            } catch (NumberFormatException e) {
                return null;
            }
        }
        return null;
    }

    /** A stored point. */
    public record Point(long t, Object v, int q) {}

    /** Windows searched for the value before a range, nearest first. */
    static final long[] PRIOR_WINDOWS = {60_000L, 3_600_000L, 86_400_000L, 7 * 86_400_000L, 31 * 86_400_000L,
        366 * 86_400_000L};

    /**
     * The series with the last stored value before {@code start} in front, when it has no
     * point at or before the start: values are held until they change, so a pen that did
     * not change in the range still draws, and step lanes start at the left edge. Not every
     * historian returns this bounding value itself.
     */
    Series withPrior(TagRef tag, long start, Series data) throws Exception {
        if (data.size() > 0 && data.time(0) <= start) {
            return data;
        }
        Point p = lastBefore(tag, start);
        if (p == null) {
            return data;
        }
        Series out = new Series(data.mode());
        double d = Buckets.toDouble(p.v());
        Double band = Double.isNaN(d) ? null : d;
        out.add(p.t(), p.v(), band, band, p.q());
        for (int i = 0; i < data.size(); i++) {
            out.add(data.time(i), data.value(i), data.min(i), data.max(i), data.quality(i));
        }
        if (data.truncated()) {
            out.markTruncated();
        }
        if (data.reduced()) {
            out.markReduced();
        }
        out.storedUntil(data.storedUntil());
        return out;
    }

    /** The last stored point before {@code before}, searching back at most a year; null when none. */
    public Point lastBefore(TagRef tag, long before) throws Exception {
        long searched = 0;
        for (long window : PRIOR_WINDOWS) {
            Point p = lastIn(tag, before - window, before - 1 - searched, 0);
            if (p != null) {
                return p;
            }
            searched = window;
        }
        return null;
    }

    /** Points read per step of the search for the last point. */
    static final int LAST_READ = 20_000;

    /**
     * The last point in [from, to]: a read that is cut off is split, the later half first,
     * so the answer is exact however dense the data is.
     */
    Point lastIn(TagRef tag, long from, long to, int depth) throws Exception {
        if (to < from) {
            return null;
        }
        // A count of 0 is not taken as empty: some historians count only good samples, and
        // a window of bad samples alone is exactly the value that must come before a range.
        long count = countPoints(tag, from, to);
        if (count > LAST_READ && depth <= 40 && to - from >= 2) {
            // Too many to read whole: split before reading, so no read is ever stopped.
            long mid = from + (to - from) / 2;
            Point later = lastIn(tag, mid + 1, to, depth + 1);
            return later != null ? later : lastIn(tag, from, mid, depth + 1);
        }
        // At most LAST_READ points (or a historian that cannot count): read through, keeping only
        // the last.
        LastWriter w = new LastWriter();
        run(rawParams(tag, from, to, false), w);
        return w.last;
    }

    /** Tall rows, of which only the last is kept. */
    private static final class LastWriter extends Writer {
        Point last;
        private int vi = 1;
        private int qi = 2;
        private int ti = 3;

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            vi = index("value", 1);
            qi = index("quality", 2);
            ti = index("timestamp", 3);
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            long t = time(row[ti]);
            if (last == null || t >= last.t()) {
                last = new Point(t, value(row[vi]), quality(rowQuality(row, qi, vi, qualities)));
            }
        }
    }

    /**
     * Reads raw points into {@code out}; false when there were more than {@code limit}
     * (then {@code out} holds the first {@code limit}). The read is never stopped (that makes the
     * platform log an error): the rest is read and left out.
     */
    public boolean readRaw(TagRef tag, long start, long end, int limit, Series out) throws Exception {
        TallWriter w = new TallWriter(out, limit);
        run(rawParams(tag, start, end, true), w);
        return !w.limited;
    }

    /** A tall raw query; with {@code bounding} the points just outside the range come too. */
    static BasicTagHistoryQueryParams rawParams(TagRef tag, long start, long end, boolean bounding) {
        Flags flags = bounding
            ? Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION, TagHistoryQueryFlags.BOUNDING_VALUES_YES)
            : Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION, TagHistoryQueryFlags.BOUNDING_VALUES_NO,
                TagHistoryQueryFlags.NO_SEED_VALUES);
        return BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(qualified(tag)))
            .startDate(new Date(start))
            .endDate(new Date(end))
            .returnSize(-1)
            .returnFormat(ReturnFormat.Tall)
            .aggregationMode(AggregationMode.LastValue)
            .queryFlags(flags)
            .build();
    }

    /**
     * Raw points for an export: only what is stored in [start, end], no bounding or seed
     * values. False when there were more than {@code limit} (read through, left out).
     */
    public boolean readExport(TagRef tag, long start, long end, int limit, Series out) throws Exception {
        TallWriter w = new TallWriter(out, limit);
        run(rawParams(tag, start, end, false), w);
        return !w.limited;
    }

    /** The end of an export page, and whether the historian counted it. */
    public record Page(long end, boolean counted) {}

    /**
     * The end of the next export page from {@code from}, at most {@code limit} points, starting
     * from {@code span} (the time the last page spanned): halved while it holds too many, doubled
     * (a few times) while it holds less than half a page, so a long export counts a few spans near
     * the cursor rather than the whole rest of the range for every page. When the historian cannot
     * count, {@code span} after {@code from} (every read goes to its end, the points past a page
     * read through and left out, so a page reads about as much as it keeps).
     */
    public Page page(TagRef tag, long from, long end, int limit, long span) {
        long to = Math.min(end, from + Math.max(1, span));
        long count = countPoints(tag, from, to);
        if (count < 0) {
            return new Page(to, false);
        }
        for (int i = 0; i < 8 && count <= limit / 2 && to < end; i++) {
            long wider = Math.min(end, from + Math.max(2 * (to - from), 1_000));
            long c = countPoints(tag, from, wider);
            if (c < 0 || c > limit) {
                break;
            }
            to = wider;
            count = c;
        }
        for (int i = 0; i < 48 && count > limit && to - from >= 2; i++) {
            to = from + (to - from) / 2;
            count = countPoints(tag, from, to);
            if (count < 0) {
                return new Page(to, false);
            }
        }
        return new Page(to, count <= limit);
    }

    /**
     * The window of the next uncounted export page: the time that held a page when this one was
     * cut off, twice as long when it held less than half a page, else the same.
     */
    public static long nextWindow(long window, long from, long lastKept, boolean whole, int kept, int limit) {
        if (!whole) {
            return Math.max(1_000, lastKept - from);
        }
        return kept < limit / 2 ? Math.min(window * 2, Long.MAX_VALUE / 4) : window;
    }

    /**
     * Mean, minimum and maximum per slice, with the count and share of good samples, in one
     * wide query. The mean is the plain mean of the stored samples, as the fallback computes
     * it, and nothing is interpolated. A slice with nothing stored is left out, so the line
     * runs between its neighbours as raw data draws (a value that did not change is not
     * stored again); a slice of only bad samples is a gap, a partly bad one uncertain.
     */
    public Series readAggregated(TagRef tag, long start, long end, int buckets) throws Exception {
        try {
            return readAggregated(tag, start, end, buckets, AggregationMode.SimpleAverage);
        } catch (Superseded | TimedOut e) {
            throw e;
        } catch (Exception e) {
            // A historian without the simple mean: its own (time-weighted) average.
            return readAggregated(tag, start, end, buckets, AggregationMode.Average);
        }
    }

    private Series readAggregated(TagRef tag, long start, long end, int buckets, Aggregate mean) throws Exception {
        QualifiedPath p = qualified(tag);
        // The count tells an empty slice (nothing stored: the value did not change) from
        // one whose samples were bad.
        // and the share of good samples tells a slice of bad data (a sensor fault) from a
        // good one: the Core historian averages bad samples into a mean it marks good.
        // The share of good is weighted by time on the Core historian, so a slice with nothing
        // stored while a bad value was held (a lost connection stores one bad sample, then
        // nothing until it recovers) has a share of 0.
        List<Aggregate> modes = List.of(mean, AggregationMode.Minimum, AggregationMode.Maximum, AggregationMode.Count,
            AggregationMode.PctGood);
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(p, p, p, p, p))
            .aliases(List.of("avg", "min", "max", "count", "pctgood"))
            .aggregationModes(modes)
            .aggregationMode(mean)
            .startDate(new Date(start))
            .endDate(new Date(end))
            .returnSize(Math.max(1, buckets))
            .returnFormat(ReturnFormat.Wide)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
            .build();
        Series out = new Series(Series.Mode.AGGREGATED);
        // The last slice starts about one slice width before the end (half a width of margin
        // for the historian's rounding of slice times).
        long width = Math.max(1, (end - start) / Math.max(1, buckets));
        // Only a slice still filling (one that reaches now) has part of it in the future; a
        // past range's last slice is judged like any other.
        long now = System.currentTimeMillis();
        boolean open = end > now - width;
        run(params, new WideWriter(out, open ? Math.min(end, now) - width - width / 2 : Long.MAX_VALUE));
        return out;
    }

    /** Most slices of one bar read through the historian's aggregates. */
    static final int MAX_BAR_SLICES = 200_000;

    /** Most stretches of slices with bad samples read raw again; with more, the whole range is read raw. */
    static final int MAX_MIXED_READS = 100;

    /**
     * One bar per period (see {@link Periods}): the historian's sum, count, minimum and maximum
     * per period (or per hour, added up into days, weeks and months), else every stored value
     * read raw (a historian that cannot aggregate so, and always for a median).
     *
     * <p>A bar is made from good and uncertain values only, and the historians' aggregates are not:
     * the Core historian sums, counts and takes the minimum and maximum of bad samples too, the
     * TimescaleDB historian counts only good samples but sums the bad ones (8.3.6, checked). So the
     * aggregates are used only for slices whose share of good samples is whole; the other slices
     * are read raw, their bad values left out.
     */
    public JsonObject bars(TagRef tag, long[] edges, ZoneId zone, PeriodBars.Value value) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        if (value != PeriodBars.Value.MEDIAN) {
            try {
                PeriodBars out = new PeriodBars(edges, value);
                if (barsFromSlices(tag, edges, zone, out)) {
                    return out.toJson();
                }
            } catch (Superseded | TimedOut e) {
                throw e;
            } catch (Exception e) {
                // Not every historian sums: the stored values below.
            }
        }
        PeriodBars out = new PeriodBars(edges, value);
        long until = Math.min(to, System.currentTimeMillis() + 1);
        if (value == PeriodBars.Value.MEDIAN) {
            long count = countPoints(tag, from, until);
            if (count > PeriodBars.MEDIAN_LIMIT) {
                throw new IllegalArgumentException("A median reads every stored value, and this range holds " + count
                    + ": pick a shorter range or another value per bar.");
            }
        }
        run(rawParams(tag, from, until, false), new BarWriter(out));
        return out.toJson();
    }

    /** False when the historian answered with nothing usable (then the stored values are read). */
    private boolean barsFromSlices(TagRef tag, long[] edges, ZoneId zone, PeriodBars out) throws Exception {
        long from = edges[0];
        long to = edges[edges.length - 1];
        long slice = sliceOf(edges, zone);
        long slices = (to - from) / slice;
        if (slices < 1 || slices > MAX_BAR_SLICES || (to - from) % slice != 0) {
            return false;
        }
        QualifiedPath p = qualified(tag);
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
        SliceWriter w = new SliceWriter(out, slice);
        run(params, w);
        if (w.rows == 0) {
            return false;
        }
        List<long[]> mixed = w.mixed();
        if (mixed.size() > MAX_MIXED_READS) {
            return false;
        }
        // (The stretches with bad samples, read raw: only their good and uncertain values count.)
        for (long[] r : mixed) {
            run(rawParams(tag, r[0], r[1], false), new BarWriter(out, r[0], r[1]));
        }
        return out.any() || countPoints(tag, from, Math.min(to, System.currentTimeMillis() + 1)) == 0;
    }

    /**
     * The slice the historian aggregates bars in: one per bar when the bars are equally long and
     * the historian can sample by that much (the Core historian cannot sample by more than 2^31 ms,
     * see {@link #COUNT_SLICE_MS}), else slices that fit every period exactly.
     */
    static long sliceOf(long[] edges, ZoneId zone) {
        long bar = edges[1] - edges[0];
        return Periods.uniform(edges) && bar <= COUNT_SLICE_MS ? bar : Periods.commonSlice(edges, zone);
    }

    /**
     * One platform read, not started when the read was given up already; the writer drains it and
     * drops the rows once it is given up, so it ends quietly with {@link Superseded}.
     */
    private void run(BasicTagHistoryQueryParams params, Writer w) throws Exception {
        if (cancelled.getAsBoolean()) {
            throw new Superseded();
        }
        if (pastDeadline()) {
            throw new TimedOut();
        }
        w.cancelled = deadline == Long.MAX_VALUE ? cancelled : () -> cancelled.getAsBoolean() || pastDeadline();
        history.queryHistory(params, w);
        boolean finished;
        try {
            long wait = TimeUnit.SECONDS.toMillis(TIMEOUT_S);
            if (deadline != Long.MAX_VALUE) {
                wait = Math.max(1, Math.min(wait, deadline - System.currentTimeMillis()));
            }
            finished = w.done.await(wait, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            // (The read goes on: what it still writes is dropped.)
            w.abandoned = true;
            Thread.currentThread().interrupt();
            throw e;
        }
        if (!finished) {
            w.abandoned = true;
            if (pastDeadline()) {
                throw new TimedOut();
            }
            throw new IllegalStateException("The historian did not answer within " + TIMEOUT_S + " s.");
        }
        Exception e = w.error.get();
        if (e != null) {
            throw e;
        }
        if (cancelled.getAsBoolean()) {
            throw new Superseded();
        }
        if (pastDeadline()) {
            throw new TimedOut();
        }
        if (w.failed != null) {
            throw w.failed;
        }
    }

    static int quality(QualityCode q) {
        if (q == null || q.isGood()) {
            return Series.GOOD;
        }
        return q.isUncertain() ? Series.UNCERTAIN : Series.BAD;
    }

    static long time(Object t) {
        if (t instanceof Date d) {
            return d.getTime();
        }
        if (t instanceof Number n) {
            return n.longValue();
        }
        throw new IllegalStateException("Unexpected timestamp " + t);
    }

    static Object value(Object v) {
        if (v instanceof Date d) {
            return d.getTime();
        }
        return v;
    }

    /**
     * A platform read's rows. A writer never throws (the platform would log the read as an error):
     * past its limit, or once the read is given up or abandoned, it reads on and keeps nothing.
     */
    abstract static class Writer implements StreamingDatasetWriter {
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<Exception> error = new AtomicReference<>();
        String[] columns = new String[0];
        volatile BooleanSupplier cancelled = () -> false;
        /** The reader stopped waiting (timed out): rows still coming are dropped. */
        volatile boolean abandoned;

        /** A row that could not be taken: the read is drained and fails with it afterwards. */
        volatile RuntimeException failed;

        /** Whether rows are only read through now, nothing kept. */
        boolean dropping() {
            return abandoned || failed != null || cancelled.getAsBoolean();
        }

        @Override
        public final void write(Object[] row, QualityCode[] qualities) {
            if (dropping()) {
                return;
            }
            try {
                row(row, qualities);
            } catch (RuntimeException e) {
                failed = e;
            }
        }

        /** Takes one row. */
        abstract void row(Object[] row, QualityCode[] qualities);

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            columns = columnNames;
        }

        int index(String name, int fallback) {
            for (int i = 0; i < columns.length; i++) {
                if (columns[i].equalsIgnoreCase(name)) {
                    return i;
                }
            }
            return fallback;
        }

        @Override
        public void finish() {
            done.countDown();
        }

        @Override
        public void finishWithError(Exception e) {
            error.set(e);
            done.countDown();
        }
    }

    /** Tall rows: path, value, quality, timestamp; the first {@code limit} kept, the rest read through. */
    static final class TallWriter extends Writer {
        private final Series out;
        private final int limit;
        boolean limited;
        private int vi = 1;
        private int qi = 2;
        private int ti = 3;

        TallWriter(Series out, int limit) {
            this.out = out;
            this.limit = limit;
        }

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            vi = index("value", 1);
            qi = index("quality", 2);
            ti = index("timestamp", 3);
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            if (out.size() >= limit) {
                limited = true;
                return;
            }
            out.add(time(row[ti]), value(row[vi]), quality(rowQuality(row, qi, vi, qualities)));
        }
    }

    private static int column(QualityCode[] qualities, int i) {
        return qualities != null && qualities.length > i ? quality(qualities[i]) : Series.GOOD;
    }

    /** Tall rows streamed into slices, nothing kept. */
    private static final class BucketWriter extends Writer {
        private final Buckets slices;
        private int vi = 1;
        private int qi = 2;
        private int ti = 3;

        BucketWriter(Buckets slices) {
            this.slices = slices;
        }

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            vi = index("value", 1);
            qi = index("quality", 2);
            ti = index("timestamp", 3);
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            slices.add(time(row[ti]), value(row[vi]), quality(rowQuality(row, qi, vi, qualities)));
        }
    }

    /** Tall rows into bars, nothing kept but what a median needs; only those in [from, until). */
    private static final class BarWriter extends Writer {
        private final PeriodBars bars;
        private final long from;
        private final long until;
        private int vi = 1;
        private int qi = 2;
        private int ti = 3;

        BarWriter(PeriodBars bars) {
            this(bars, Long.MIN_VALUE, Long.MAX_VALUE);
        }

        BarWriter(PeriodBars bars, long from, long until) {
            this.bars = bars;
            this.from = from;
            this.until = until;
        }

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            vi = index("value", 1);
            qi = index("quality", 2);
            ti = index("timestamp", 3);
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            long t = time(row[ti]);
            if (t >= from && t < until) {
                bars.add(t, value(row[vi]), quality(rowQuality(row, qi, vi, qualities)));
            }
        }
    }

    /**
     * Wide rows of sum, count, minimum, maximum and share of good per slice into bars; empty slices
     * left out. A slice whose share of good is not whole (or not known) is not added: its time is
     * kept in {@link #mixed()}, to be read raw.
     */
    static final class SliceWriter extends Writer {
        private final PeriodBars bars;
        private final long slice;
        /** All good: at most the share the Core historian leaves out of a slice of only good samples (1 ms). */
        private final double whole;
        private final List<long[]> mixed = new java.util.ArrayList<>();
        int rows;

        SliceWriter(PeriodBars bars, long slice) {
            this.bars = bars;
            this.slice = slice;
            this.whole = 1 - 2.0 / Math.max(2, slice);
        }

        /** The stretches of slices to read raw, neighbours joined, in time order. */
        List<long[]> mixed() {
            return mixed;
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            rows++;
            // (The count decides: a historian gives values, even marked good, for an empty slice.)
            if (row.length < 5 || !(row[2] instanceof Number c) || c.longValue() <= 0) {
                return;
            }
            long t = time(row[0]);
            double good = row.length > 5 && row[5] instanceof Number pg && column(qualities, 5) != Series.BAD
                ? fraction(pg.doubleValue()) : Double.NaN;
            if (!(good >= whole)) {
                // Bad samples in it (or no share to tell): its aggregates count them too.
                long[] last = mixed.isEmpty() ? null : mixed.get(mixed.size() - 1);
                if (last != null && last[1] == t) {
                    last[1] = t + slice;
                } else {
                    mixed.add(new long[] {t, t + slice});
                }
                return;
            }
            double sum = row[1] instanceof Number n && column(qualities, 1) != Series.BAD ? n.doubleValue() : Double.NaN;
            if (!Double.isFinite(sum)) {
                // A sum the historian could not make: the bars cannot be made from slices.
                throw new IllegalStateException("No sum for a slice with values.");
            }
            double lo = row[3] instanceof Number n ? n.doubleValue() : Double.NaN;
            double hi = row[4] instanceof Number n ? n.doubleValue() : Double.NaN;
            bars.addSlice(t, sum, c.longValue(), lo, hi);
        }
    }

    static QualityCode rowQuality(Object[] row, int qi, int vi, QualityCode[] qualities) {
        Object qv = qi < row.length ? row[qi] : null;
        if (qv instanceof QualityCode code) {
            return code;
        }
        if (qv instanceof Number n) {
            return QualityCode.getQualityFor(n.intValue());
        }
        return qualities != null && vi < qualities.length ? qualities[vi] : null;
    }

    /** A share as a fraction: some historians give a percentage. NaN stays NaN. */
    static double fraction(double x) {
        return x > 1.0001 && x <= 100.0001 ? x / 100 : x;
    }

    /** Wide rows: timestamp, avg, min, max, count, share of good samples. */
    static final class WideWriter extends Writer {
        private final Series out;
        /** Slices starting after this one reach the range's end (and maybe beyond now). */
        private final long lastSliceFrom;

        WideWriter(Series out, long lastSliceFrom) {
            this.out = out;
            this.lastSliceFrom = lastSliceFrom;
        }

        @Override
        void row(Object[] row, QualityCode[] qualities) {
            // A slice with nothing stored is left out (the line runs from the slice before
            // to the one after, as raw data draws). The count decides, not the values: the
            // Core historian returns arbitrary numbers marked good for an empty slice.
            // (The Core historian counts bad samples too; its share of bad samples is no help
            // here, as it reports one for empty slices as well.)
            if (row.length > 4 && row[4] instanceof Number c && c.longValue() == 0) {
                // Nothing stored here. After the series has begun, a share of good of exactly 0
                // means the value held through the slice was bad: the gap starts (once). A share
                // that is itself marked bad is no share at all (the TimescaleDB historian gives 0,
                // Bad_Stale, for a slice with nothing in it): the line runs on, as raw data draws.
                if (out.size() > 0 && out.quality(out.size() - 1) != Series.BAD && row.length > 5
                        && row[5] instanceof Number pg && fraction(pg.doubleValue()) == 0.0
                        && column(qualities, 5) != Series.BAD) {
                    out.add(time(row[0]), null, null, null, Series.BAD);
                }
                return;
            }
            long t = time(row[0]);
            int q = column(qualities, 1);
            Object avg = q == Series.BAD ? null : value(row[1]);
            // A slice with bad data has no trustworthy minimum or maximum either.
            Double lo = row.length > 2 && row[2] instanceof Number n && column(qualities, 2) != Series.BAD
                ? n.doubleValue() : null;
            Double hi = row.length > 3 && row[3] instanceof Number n && column(qualities, 3) != Series.BAD
                ? n.doubleValue() : null;
            // The share of good samples (a fraction; some historians give a percentage):
            // none good is a gap, some bad makes the slice uncertain.
            if (row.length > 5 && row[5] instanceof Number pg && Double.isFinite(pg.doubleValue())) {
                double good = fraction(pg.doubleValue());
                if (good <= 0.0005) {
                    avg = null;
                } else if (good < 0.9995 && q == Series.GOOD && t < lastSliceFrom) {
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
            }
            out.add(t, avg, lo, hi, q);
        }
    }
}
