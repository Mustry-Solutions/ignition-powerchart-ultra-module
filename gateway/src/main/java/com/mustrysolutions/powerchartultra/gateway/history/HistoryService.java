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
        Series raw = new Series(Series.Mode.RAW);
        boolean complete = readRaw(tag, start, end, rawLimit, raw);
        if (complete) {
            return raw;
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
        Series out = Downsampler.downsample(all, start, end, Math.max(1, buckets));
        if (!whole) {
            out.markTruncated();
        }
        return out;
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

    /** Wide rows: timestamp, avg, min, max. */
    private static final class WideWriter extends Writer {
        private final Series out;

        WideWriter(Series out) {
            this.out = out;
        }

        @Override
        public void write(Object[] row, QualityCode[] qualities) {
            long t = time(row[0]);
            Object avg = value(row[1]);
            Double lo = row.length > 2 && row[2] instanceof Number n ? n.doubleValue() : null;
            Double hi = row.length > 3 && row[3] instanceof Number n ? n.doubleValue() : null;
            int q = qualities != null && qualities.length > 1 ? quality(qualities[1]) : Series.GOOD;
            if (avg == null) {
                q = Series.BAD;
            }
            out.add(t, avg, lo, hi, q);
        }
    }
}
