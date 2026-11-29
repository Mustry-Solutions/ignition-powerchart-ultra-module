package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.ZoneId;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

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
 */
public final class HistoryService {

    private static final long TIMEOUT_S = 120;

    private final TagHistoryManager history;

    public HistoryService(TagHistoryManager history) {
        this.history = history;
    }

    /** Thrown inside the writer to stop a raw read that has more points than wanted. */
    static final class LimitReached extends RuntimeException {
        LimitReached() {
            super("limit reached", null, false, false);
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
        Read r = read(tag, start, end, rawLimit, buckets, discrete);
        long width = Math.max(1, (end - start) / Math.max(1, buckets));
        // (A slice's point stands for values anywhere in its slice; the fallback's lies at its middle.)
        long slack = r.series().mode() == Series.Mode.RAW ? 0 : r.bucketed() ? 2 * width : width;
        return Gaps.mark(r.series(), gapAfter, slack, end, r.storedAt() == 0 ? null : r.storedAt());
    }

    /** A pen's series as read, whether it was bucketed here, and its last stored value's time (0: none). */
    record Read(Series series, boolean bucketed, long storedAt) {}

    Read read(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete) throws Exception {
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
            // is not cut off (and the read not stopped).
            // (Counted: a few values stored since the count are read and left out, not stopped for.)
            if (readRaw(tag, start, end, rawLimit + 2, raw, count >= 0)) {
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
            } catch (Exception e) {
                // Not every historian aggregates: fall back to bucketing the raw data here.
            }
        }
        // Stream every stored point of the range into the slices; nothing is held in memory.
        Buckets slices = new Buckets(start, end, Math.max(1, buckets), discrete);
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
            Series out = new Series(Series.Mode.AGGREGATED);
            run(params, new WideWriter(out));
            long total = 0;
            for (int i = 0; i < out.size(); i++) {
                if (out.value(i) instanceof Number n) {
                    total += n.longValue();
                } else {
                    return -1;
                }
            }
            return out.size() == 0 ? -1 : total;
        } catch (Exception e) {
            return -1;
        }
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
        Series s = new Series(Series.Mode.RAW);
        boolean complete = readExport(tag, from, to, LAST_READ, s, count >= 0);
        if (complete || depth > 40 || to - from < 2) {
            if (s.size() == 0) {
                return null;
            }
            int i = s.size() - 1;
            return new Point(s.time(i), s.value(i), s.quality(i));
        }
        long mid = from + (to - from) / 2;
        Point later = lastIn(tag, mid + 1, to, depth + 1);
        return later != null ? later : lastIn(tag, from, mid, depth + 1);
    }

    /**
     * Reads raw points into {@code out}; false when there were more than {@code limit}
     * (then {@code out} holds the first {@code limit}).
     */
    public boolean readRaw(TagRef tag, long start, long end, int limit, Series out) throws Exception {
        return readRaw(tag, start, end, limit, out, false);
    }

    /**
     * With {@code drain}, a read past the limit is not stopped (stopping it makes the platform log
     * an error): the rest is read and left out. For a range just counted, where at most a few
     * values stored since can come on top.
     */
    public boolean readRaw(TagRef tag, long start, long end, int limit, Series out, boolean drain) throws Exception {
        TallWriter w = new TallWriter(out, limit, drain);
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
     * values. False when there were more than {@code limit}.
     */
    public boolean readExport(TagRef tag, long start, long end, int limit, Series out) throws Exception {
        return readExport(tag, start, end, limit, out, false);
    }

    /** As {@link #readRaw(TagRef, long, long, int, Series, boolean)}, without bounding values. */
    public boolean readExport(TagRef tag, long start, long end, int limit, Series out, boolean drain) throws Exception {
        TallWriter w = new TallWriter(out, limit, drain);
        run(rawParams(tag, start, end, false), w);
        return !w.limited;
    }

    /**
     * The end of the next export page from {@code from}: the whole range when it holds at
     * most {@code limit} points, else halved until it does, so each page is read whole and
     * never stopped (a stopped read makes the platform log an error). The range end when
     * the historian cannot count.
     */
    public long pageEnd(TagRef tag, long from, long end, int limit) {
        return page(tag, from, end, limit).end();
    }

    /** The end of an export page, and whether the historian counted it (then it is read draining). */
    public record Page(long end, boolean counted) {}

    public Page page(TagRef tag, long from, long end, int limit) {
        long to = end;
        for (int i = 0; i < 48; i++) {
            long count = countPoints(tag, from, to);
            if (count < 0 || count <= limit || to - from < 2) {
                return new Page(to, count >= 0 && count <= limit);
            }
            to = from + (to - from) / 2;
        }
        return new Page(to, false);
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

    /**
     * One bar per period (see {@link Periods}): the historian's sum, count, minimum and maximum
     * per period (or per hour, added up into days, weeks and months), else every stored value
     * read raw (a historian that cannot aggregate so, and always for a median).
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
        long slice = Periods.uniform(edges) ? edges[1] - edges[0] : Periods.commonSlice(edges, zone);
        long slices = (to - from) / slice;
        if (slices < 1 || slices > MAX_BAR_SLICES || (to - from) % slice != 0) {
            return false;
        }
        QualifiedPath p = qualified(tag);
        List<Aggregate> modes = List.of(AggregationMode.Sum, AggregationMode.Count, AggregationMode.Minimum,
            AggregationMode.Maximum);
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(p, p, p, p))
            .aliases(List.of("sum", "count", "min", "max"))
            .aggregationModes(modes)
            .aggregationMode(AggregationMode.Sum)
            .startDate(new Date(from))
            .endDate(new Date(to))
            .returnSize((int) slices)
            .returnFormat(ReturnFormat.Wide)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
            .build();
        SliceWriter w = new SliceWriter(out);
        run(params, w);
        return w.rows > 0 && (out.any() || countPoints(tag, from, Math.min(to, System.currentTimeMillis() + 1)) == 0);
    }

    private void run(BasicTagHistoryQueryParams params, Writer w) throws Exception {
        try {
            history.queryHistory(params, w);
        } catch (LimitReached e) {
            w.done.countDown();
            return;
        } catch (RuntimeException e) {
            if (hasCause(e, LimitReached.class)) {
                w.done.countDown();
                return;
            }
            throw e;
        }
        if (!w.done.await(TIMEOUT_S, TimeUnit.SECONDS)) {
            throw new IllegalStateException("The historian did not answer within " + TIMEOUT_S + " s.");
        }
        Exception e = w.error.get();
        if (e != null && !hasCause(e, LimitReached.class)) {
            throw e;
        }
    }

    private static boolean hasCause(Throwable t, Class<?> type) {
        for (Throwable c = t; c != null; c = c.getCause()) {
            if (type.isInstance(c)) {
                return true;
            }
        }
        return false;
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

    abstract static class Writer implements StreamingDatasetWriter {
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<Exception> error = new AtomicReference<>();
        String[] columns = new String[0];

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

    /** Tall rows: path, value, quality, timestamp. */
    private static final class TallWriter extends Writer {
        private final Series out;
        private final int limit;
        private final boolean drain;
        boolean limited;
        private int vi = 1;
        private int qi = 2;
        private int ti = 3;

        TallWriter(Series out, int limit, boolean drain) {
            this.out = out;
            this.limit = limit;
            this.drain = drain;
        }

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            vi = index("value", 1);
            qi = index("quality", 2);
            ti = index("timestamp", 3);
        }

        @Override
        public void write(Object[] row, QualityCode[] qualities) {
            if (out.size() >= limit) {
                limited = true;
                if (drain) {
                    return;
                }
                throw new LimitReached();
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
        public void write(Object[] row, QualityCode[] qualities) {
            slices.add(time(row[ti]), value(row[vi]), quality(rowQuality(row, qi, vi, qualities)));
        }
    }

    /** Tall rows into bars, nothing kept but what a median needs. */
    private static final class BarWriter extends Writer {
        private final PeriodBars bars;
        private int vi = 1;
        private int qi = 2;
        private int ti = 3;

        BarWriter(PeriodBars bars) {
            this.bars = bars;
        }

        @Override
        public void initialize(String[] columnNames, Class<?>[] columnTypes, boolean hasQualityData, int expectedRows) {
            super.initialize(columnNames, columnTypes, hasQualityData, expectedRows);
            vi = index("value", 1);
            qi = index("quality", 2);
            ti = index("timestamp", 3);
        }

        @Override
        public void write(Object[] row, QualityCode[] qualities) {
            bars.add(time(row[ti]), value(row[vi]), quality(rowQuality(row, qi, vi, qualities)));
        }
    }

    /** Wide rows of sum, count, minimum and maximum per slice into bars; empty slices left out. */
    static final class SliceWriter extends Writer {
        private final PeriodBars bars;
        int rows;

        SliceWriter(PeriodBars bars) {
            this.bars = bars;
        }

        @Override
        public void write(Object[] row, QualityCode[] qualities) {
            rows++;
            // (The count decides: a historian gives values, even marked good, for an empty slice.)
            if (row.length < 5 || !(row[2] instanceof Number c) || c.longValue() <= 0) {
                return;
            }
            double sum = row[1] instanceof Number n && column(qualities, 1) != Series.BAD ? n.doubleValue() : Double.NaN;
            if (!Double.isFinite(sum)) {
                // A sum the historian could not make: the bars cannot be made from slices.
                throw new IllegalStateException("No sum for a slice with values.");
            }
            double lo = row[3] instanceof Number n ? n.doubleValue() : Double.NaN;
            double hi = row[4] instanceof Number n ? n.doubleValue() : Double.NaN;
            bars.addSlice(time(row[0]), sum, c.longValue(), lo, hi);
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

        WideWriter(Series out) {
            this(out, Long.MAX_VALUE);
        }

        WideWriter(Series out, long lastSliceFrom) {
            this.out = out;
            this.lastSliceFrom = lastSliceFrom;
        }

        @Override
        public void write(Object[] row, QualityCode[] qualities) {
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
