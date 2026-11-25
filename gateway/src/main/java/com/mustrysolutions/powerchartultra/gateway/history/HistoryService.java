package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Date;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.QualifiedPathUtils;
import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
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

    /** Most raw points read for the bucketing fallback and for one export page. */
    public static final int RAW_CAP = 2_000_000;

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
     * aggregated into {@code buckets} slices. Discrete pens are never averaged.
     */
    public Series query(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete)
            throws Exception {
        // Ask for the number of stored points first, so a pen with too many is not read raw
        // at all (stopping a raw read early makes the platform log an error).
        long count = countPoints(tag, start, end);
        boolean complete = false;
        Series raw = new Series(Series.Mode.RAW);
        if (count < 0 || count <= rawLimit) {
            complete = readRaw(tag, start, end, rawLimit, raw);
        }
        if (complete) {
            return withPrior(tag, start, raw);
        }
        if (!discrete) {
            try {
                Series agg = readAggregated(tag, start, end, buckets);
                if (agg.size() > 0) {
                    return agg;
                }
            } catch (Exception e) {
                // Not every historian aggregates: fall back to bucketing the raw data here.
            }
        }
        Series all = new Series(Series.Mode.RAW);
        boolean whole = readRaw(tag, start, end, RAW_CAP, all);
        Series out = Downsampler.downsample(withPrior(tag, start, all), start, end, Math.max(1, buckets));
        if (!whole) {
            out.markTruncated();
        }
        return out;
    }

    /** Stored points in [start, end] from the historian's Count aggregate, or -1 when it cannot say. */
    public long countPoints(TagRef tag, long start, long end) {
        try {
            BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
                .paths(List.of(qualified(tag)))
                .aggregationMode(AggregationMode.Count)
                .startDate(new Date(start))
                .endDate(new Date(end))
                .returnSize(1)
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

    /** Windows searched, nearest first, for the value a pen held when the range starts. */
    static final long[] PRIOR_WINDOWS = {3_600_000L, 86_400_000L, 7 * 86_400_000L, 31 * 86_400_000L, 366 * 86_400_000L};

    /**
     * The series with the last stored value before {@code start} in front, when it has no
     * point at or before the start: values are held until they change, so a pen that did
     * not change in the range still draws, and step lanes start at the left edge. Not every
     * historian returns this bounding value itself.
     */
    Series withPrior(TagRef tag, long start, Series raw) throws Exception {
        if (raw.size() > 0 && raw.time(0) <= start) {
            return raw;
        }
        for (long window : PRIOR_WINDOWS) {
            Series before = new Series(Series.Mode.RAW);
            readExport(tag, start - window, start - 1, 200_000, before);
            if (before.size() > 0) {
                int last = before.size() - 1;
                Series out = new Series(Series.Mode.RAW);
                out.add(before.time(last), before.value(last), before.quality(last));
                for (int i = 0; i < raw.size(); i++) {
                    out.add(raw.time(i), raw.value(i), raw.quality(i));
                }
                if (raw.truncated()) {
                    out.markTruncated();
                }
                return out;
            }
        }
        return raw;
    }

    /**
     * Reads raw points into {@code out}; false when there were more than {@code limit}
     * (then {@code out} holds the first {@code limit}).
     */
    public boolean readRaw(TagRef tag, long start, long end, int limit, Series out) throws Exception {
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(qualified(tag)))
            .startDate(new Date(start))
            .endDate(new Date(end))
            .returnSize(-1)
            .returnFormat(ReturnFormat.Tall)
            .aggregationMode(AggregationMode.LastValue)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION, TagHistoryQueryFlags.BOUNDING_VALUES_YES))
            .build();
        TallWriter w = new TallWriter(out, limit);
        run(params, w);
        return !w.limited;
    }

    /**
     * Raw points for an export: only what is stored in [start, end], no bounding or seed
     * values. False when there were more than {@code limit}.
     */
    public boolean readExport(TagRef tag, long start, long end, int limit, Series out) throws Exception {
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(qualified(tag)))
            .startDate(new Date(start))
            .endDate(new Date(end))
            .returnSize(-1)
            .returnFormat(ReturnFormat.Tall)
            .aggregationMode(AggregationMode.LastValue)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION, TagHistoryQueryFlags.BOUNDING_VALUES_NO,
                TagHistoryQueryFlags.NO_SEED_VALUES))
            .build();
        TallWriter w = new TallWriter(out, limit);
        run(params, w);
        return !w.limited;
    }

    /** Mean, minimum and maximum per slice, as three columns of one wide query. */
    public Series readAggregated(TagRef tag, long start, long end, int buckets) throws Exception {
        QualifiedPath p = qualified(tag);
        List<Aggregate> modes = List.of(AggregationMode.Average, AggregationMode.Minimum, AggregationMode.Maximum);
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(p, p, p))
            .aliases(List.of("avg", "min", "max"))
            .aggregationModes(modes)
            .aggregationMode(AggregationMode.Average)
            .startDate(new Date(start))
            .endDate(new Date(end))
            .returnSize(Math.max(1, buckets))
            .returnFormat(ReturnFormat.Wide)
            .build();
        Series out = new Series(Series.Mode.AGGREGATED);
        run(params, new WideWriter(out));
        return out;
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

    private abstract static class Writer implements StreamingDatasetWriter {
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
        public void write(Object[] row, QualityCode[] qualities) {
            if (out.size() >= limit) {
                limited = true;
                throw new LimitReached();
            }
            QualityCode q = null;
            Object qv = qi < row.length ? row[qi] : null;
            if (qv instanceof QualityCode code) {
                q = code;
            } else if (qv instanceof Number n) {
                q = QualityCode.getQualityFor(n.intValue());
            } else if (qualities != null && vi < qualities.length) {
                q = qualities[vi];
            }
            out.add(time(row[ti]), value(row[vi]), quality(q));
        }
    }

    private static int column(QualityCode[] qualities, int i) {
        return qualities != null && qualities.length > i ? quality(qualities[i]) : Series.GOOD;
    }

    /** Wide rows: timestamp, avg, min, max. */
    private static final class WideWriter extends Writer {
        private final Series out;

        WideWriter(Series out) {
            this.out = out;
        }

        @Override
        public void write(Object[] row, QualityCode[] qualities) {
            long t = time(row[0]);
            int q = column(qualities, 1);
            Object avg = q == Series.BAD ? null : value(row[1]);
            // A slice with bad data has no trustworthy minimum or maximum either.
            Double lo = row.length > 2 && row[2] instanceof Number n && column(qualities, 2) != Series.BAD
                ? n.doubleValue() : null;
            Double hi = row.length > 3 && row[3] instanceof Number n && column(qualities, 3) != Series.BAD
                ? n.doubleValue() : null;
            if (avg == null) {
                q = Series.BAD;
                lo = null;
                hi = null;
            }
            out.add(t, avg, lo, hi, q);
        }
    }
}
