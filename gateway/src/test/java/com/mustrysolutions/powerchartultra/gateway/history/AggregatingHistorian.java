package com.mustrysolutions.powerchartultra.gateway.history;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;
import com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryFlags;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryParams;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

/**
 * A historian for tests that aggregates one tag's stored samples as a known historian does (see
 * {@link HistorianType}), for the line reads ({@link HistoryService}) and the bar reads
 * ({@link BarReader}) alike. Wide columns come in the order of the read's aliases.
 *
 * <ul>
 *   <li>{@link Kind#TIMESCALEDB}, read in its source: Count and PctGood (0 to 100) from the
 *       stored values, a sample good by its full code {@code >= 192} (so bad ones and Good codes
 *       below 192 are left out, an uncertain one counted); Sum, Minimum, Maximum and Average of
 *       every stored number, from UTC rollups for a slice of 5 minutes or more (each rollup in the
 *       slice its start falls in, a late value not in its rollup yet); a slice with nothing stored
 *       has no row, its Count's too, so a range with nothing stored has none (8.3.6, measured).
 *       A read of the Count alone comes through the platform as measured on 8.3.6: a row for every
 *       slice, one the historian gave no row for with no value and {@code Bad_NotFound}, and a
 *       value stored at the read's end itself left out.</li>
 *   <li>{@link Kind#CORE}, measured on 8.3.6: a Count of the range leaves a value stored at its
 *       end itself out, and counts a value on a slice's start in that slice only; Count counts every sample, bad ones too, as Sum,
 *       Minimum, Maximum and SimpleAverage take them; PctGood a fraction, weighed by time; a slice
 *       with nothing stored gives Count 0 beside numbers of no meaning (Sum 5075, Minimum 505, ...)
 *       and a share of good of the value held through it (0 after a bad one).</li>
 * </ul>
 *
 * <p>{@link #shuffled} answers as the 8.3.0 gateway does (measured): the columns of a read of
 * several aggregates in another order than asked for, under the names in the order asked for;
 * an empty slice's share of good 0 in such a read, and no row at all in a read of the share alone.
 */
final class AggregatingHistorian {

    enum Kind { TIMESCALEDB, CORE }

    record Sample(long t, double v, int q, boolean late) {}

    static final long M = 60_000L;
    static final long H = 3_600_000L;
    static final int GOOD = QualityCode.Good.getCode();
    static final int GOOD_UNSPECIFIED = QualityCode.Good_Unspecified.getCode();
    static final int UNCERTAIN = QualityCode.Uncertain.getCode();
    static final int BAD = QualityCode.Bad.getCode();

    private final Kind kind;
    final List<Sample> samples = new ArrayList<>();
    /** The aggregate reads asked for: start, end, slices. */
    final List<long[]> aggregateReads = new CopyOnWriteArrayList<>();
    /** The raw reads asked for: from, to. */
    final List<long[]> rawReads = new CopyOnWriteArrayList<>();
    /** The Count reads asked for: from, to. */
    final List<long[]> countReads = new CopyOnWriteArrayList<>();
    /** A read of several aggregates gives their values one column further on, the last first (8.3.0). */
    private boolean shuffled;
    /** Slice starts a read of one aggregate alone gives no row for, by its alias. */
    private final java.util.Map<String, java.util.Set<Long>> withheld = new java.util.HashMap<>();
    /** Its aggregates as Ignition 2027's Core historian gives them (see {@link #ignition2027}). */
    private boolean ignition2027;
    /** Its raw reads fail. */
    private boolean rawFails;
    private int aggregatesFail;
    /** Its reads of the simple mean fail after this many rows (negative: they do not). */
    private int simpleMeanRows = -1;
    /** Run once after its first read of several aggregates (values stored meanwhile). */
    private Runnable afterFirstAggregates;
    /** The mean each read of several aggregates asked for. */
    final List<Object> means = new CopyOnWriteArrayList<>();
    /** The columns each aggregate read asked for, by their aliases, in order (failed reads too). */
    final List<List<String>> aliasReads = new CopyOnWriteArrayList<>();
    private boolean bounds;
    private boolean boundsLast;
    private boolean boundsOnEdges;
    private boolean boundsTwice;
    private long rawFailsBefore = Long.MIN_VALUE;
    private long rawFailsBy = Long.MIN_VALUE;
    private int rawFailsLeft;
    private boolean countsFail;
    /** Rows written by raw reads. */
    final java.util.concurrent.atomic.AtomicLong rawRows = new java.util.concurrent.atomic.AtomicLong();

    AggregatingHistorian(Kind kind) {
        this.kind = kind;
        // (The TimescaleDB historian gives them when asked, see HistorianType.givesBoundingValues.)
        this.bounds = kind == Kind.TIMESCALEDB;
    }

    AggregatingHistorian add(long t, double v, int q) {
        samples.add(new Sample(t, v, q, false));
        return this;
    }

    /** One sample every {@code step} in [from, to), of value {@code v} and quality {@code q}. */
    AggregatingHistorian every(long from, long to, long step, double v, int q) {
        for (long t = from; t < to; t += step) {
            add(t, v, q);
        }
        return this;
    }

    /** Its reads of several aggregates as the 8.3.0 gateway gives them: the columns in an order of their own. */
    AggregatingHistorian shuffled() {
        shuffled = true;
        return this;
    }

    /** No row at {@code sliceStart} in a read of the aggregate {@code alias} alone (reads that are no one snapshot). */
    AggregatingHistorian withhold(String alias, long sliceStart) {
        withheld.computeIfAbsent(alias, k -> new java.util.HashSet<>()).add(sliceStart);
        return this;
    }

    /**
     * A slice whose stored samples are all bad as Ignition 2027's Core historian gives it
     * (2027.2.0-beta3, measured): its mean, minimum, maximum and Count marked {@code Bad_Failure}
     * (the mean the bad samples' own), its share of good weighed by time from the value held into
     * it (the time until the first sample, after a good value).
     */
    AggregatingHistorian ignition2027() {
        ignition2027 = true;
        return this;
    }

    /** Its reads of several aggregates fail with an error of the historian. */
    AggregatingHistorian failingAggregateReads() {
        return failingAggregateReads(Integer.MAX_VALUE);
    }

    /** Its reads of a Count alone fail with an error of the historian. */
    AggregatingHistorian failingCountReads() {
        countsFail = true;
        return this;
    }

    /** Its first {@code n} reads of several aggregates fail with an error of the historian. */
    AggregatingHistorian failingAggregateReads(int n) {
        aggregatesFail = n;
        return this;
    }

    /** Stores {@code then} once its first read of several aggregates has answered, as store and forward may. */
    AggregatingHistorian afterFirstAggregateRead(java.util.function.Consumer<AggregatingHistorian> then) {
        afterFirstAggregates = () -> then.accept(this);
        return this;
    }

    /**
     * Its reads of the simple mean (SimpleAverage) fail after {@code rows} rows, as a historian
     * without it might once it has written some: a read of its own average is answered.
     */
    AggregatingHistorian failingSimpleMeanAfter(int rows) {
        simpleMeanRows = rows;
        return this;
    }

    /**
     * Its raw reads asked for bounding values give them, as the TimescaleDB historian does (its
     * kind's default): the last value before the read and the first after it.
     */
    AggregatingHistorian boundingValues() {
        bounds = true;
        return this;
    }

    /** As {@link #boundingValues}, the one before the read written after the read's own rows. */
    AggregatingHistorian boundingValuesLast() {
        bounds = true;
        boundsLast = true;
        return this;
    }

    /** As {@link #boundingValues}, the one before the read given twice (as for a tag stored under two paths). */
    AggregatingHistorian boundingValuesTwice() {
        bounds = true;
        boundsTwice = true;
        return this;
    }

    /** As {@link #boundingValues}, stamped on the read's own edges (as a historian that interpolates may). */
    AggregatingHistorian boundingValuesOnEdges() {
        bounds = true;
        boundsOnEdges = true;
        return this;
    }

    /** Its raw reads starting before {@code t} fail with an error of the historian. */
    AggregatingHistorian failingRawReadsBefore(long t) {
        rawFailsBefore = t;
        return this;
    }

    /** Its first {@code n} raw reads ending at or before {@code t} fail with an error of the historian. */
    AggregatingHistorian failingRawReadsBy(long t, int n) {
        rawFailsBy = t;
        rawFailsLeft = n;
        return this;
    }

    /** Its raw reads fail with an error of the historian. */
    AggregatingHistorian failingRawReads() {
        rawFails = true;
        return this;
    }

    HistorianType type() {
        return kind == Kind.TIMESCALEDB ? HistorianType.TIMESCALEDB : HistorianType.CORE;
    }

    /** Whether its Count and share take the sample as good. */
    private boolean counted(Sample s) {
        return kind == Kind.CORE || s.q() >= 192;
    }

    private static boolean good(Sample s) {
        return s.q() >= 192 && QualityCode.getQualityFor(s.q()).isGood();
    }

    TagHistoryManager manager() {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                long from = p.getStartDate().getTime();
                long to = p.getEndDate().getTime();
                if (p.getReturnFormat() == ReturnFormat.Wide && p.getAliases() != null && !p.getAliases().isEmpty()) {
                    aliasReads.add(List.copyOf(p.getAliases()));
                    if (aggregatesFail > 0) {
                        aggregatesFail--;
                        w.finishWithError(new IllegalStateException("The historian did not aggregate."));
                        return null;
                    }
                    means.add(p.getAggregationMode());
                    if (simpleMeanRows >= 0 && p.getAggregationMode() == AggregationMode.SimpleAverage) {
                        // (Its first rows written, then an error of the historian.)
                        int[] left = {simpleMeanRows};
                        StreamingDatasetWriter some = (StreamingDatasetWriter) Proxy.newProxyInstance(getClass().getClassLoader(),
                            new Class<?>[] {StreamingDatasetWriter.class}, (px, m, a) -> switch (m.getName()) {
                                case "write" -> left[0]-- > 0 ? m.invoke(w, a) : null;
                                case "finish", "finishWithError" -> null;
                                default -> m.invoke(w, a);
                            });
                        aggregates(p.getAliases(), p.getReturnSize(), from, to, some);
                        w.finishWithError(new IllegalStateException("The historian has no simple mean."));
                        return null;
                    }
                    aggregates(p.getAliases(), p.getReturnSize(), from, to, w);
                    if (afterFirstAggregates != null) {
                        Runnable then = afterFirstAggregates;
                        afterFirstAggregates = null;
                        w.finish();
                        then.run();
                        return null;
                    }
                } else if (p.getReturnFormat() == ReturnFormat.Wide) {
                    countReads.add(new long[] {from, to});
                    if (countsFail) {
                        w.finishWithError(new IllegalStateException("The historian did not count."));
                        return null;
                    }
                    counts(Math.max(1, p.getReturnSize()), from, to, w);
                } else {
                    rawReads.add(new long[] {from, to});
                    if (rawFails || from < rawFailsBefore || (to <= rawFailsBy && rawFailsLeft > 0 && rawFailsLeft-- > 0)) {
                        w.finishWithError(new IllegalStateException("The historian did not answer."));
                        return null;
                    }
                    w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                        new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, samples.size());
                    QualityCode[] q = {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good};
                    boolean bounded = bounds && p.getQueryFlags().hasFlag(TagHistoryQueryFlags.BOUNDING_VALUES_YES);
                    Sample before = null;
                    Sample after = null;
                    for (Sample s : samples) {
                        if (s.t() < from && (before == null || s.t() >= before.t())) {
                            before = s;
                        }
                        if (s.t() > to && (after == null || s.t() < after.t())) {
                            after = s;
                        }
                    }
                    for (int i = bounded && before != null && !boundsLast ? (boundsTwice ? 2 : 1) : 0; i > 0; i--) {
                        rawRows.incrementAndGet();
                        w.write(new Object[] {"Line1/Flow", before.v(), before.q(), new Date(boundsOnEdges ? from : before.t())}, q);
                    }
                    for (Sample s : samples) {
                        if (s.t() >= from && s.t() <= to) {
                            rawRows.incrementAndGet();
                            w.write(new Object[] {"Line1/Flow", s.v(), s.q(), new Date(s.t())}, q);
                        }
                    }
                    if (bounded && after != null) {
                        rawRows.incrementAndGet();
                        w.write(new Object[] {"Line1/Flow", after.v(), after.q(), new Date(boundsOnEdges ? to : after.t())}, q);
                    }
                    if (bounded && before != null && boundsLast) {
                        rawRows.incrementAndGet();
                        w.write(new Object[] {"Line1/Flow", before.v(), before.q(), new Date(before.t())}, q);
                    }
                }
                w.finish();
                return null;
            });
    }

    /**
     * A count of the range in {@code n} slices, the last one up to {@code to}, a value stored at
     * {@code to} left out (both historians, 8.3.6, measured); on the TimescaleDB historian a slice
     * with nothing stored has no row, which the platform answers with a row of no value and
     * {@code Bad_NotFound}.
     */
    private void counts(int n, long from, long to, StreamingDatasetWriter w) throws Exception {
        long slice = Math.max(1, (to - from) / n);
        w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, n);
        for (int k = 0; k < n; k++) {
            long b = from + k * slice;
            long end = k < n - 1 ? b + slice : to;
            long all = samples.stream().filter(s -> s.t() >= b && s.t() < end).count();
            long ok = samples.stream().filter(s -> s.t() >= b && s.t() < end && counted(s)).count();
            if (all == 0 && kind == Kind.TIMESCALEDB) {
                w.write(new Object[] {new Date(b), null}, new QualityCode[] {QualityCode.Good, QualityCode.Bad_NotFound});
                continue;
            }
            w.write(new Object[] {new Date(b), ok}, new QualityCode[] {QualityCode.Good, QualityCode.Good});
        }
    }

    private void aggregates(List<String> aliases, int n, long from, long to, StreamingDatasetWriter w) throws Exception {
        long slice = (to - from) / n;
        aggregateReads.add(new long[] {from, to, n});
        long rollup = kind == Kind.CORE ? 0 : slice >= H ? H : slice >= 5 * M ? 5 * M : 0;
        String[] columns = new String[aliases.size() + 1];
        columns[0] = "t_stamp";
        for (int i = 0; i < aliases.size(); i++) {
            columns[i + 1] = aliases.get(i);
        }
        w.initialize(columns, null, true, n);
        for (int k = 0; k < n; k++) {
            long b = from + k * slice;
            long end = b + slice;
            long all = 0;
            long ok = 0;
            double sum = 0;
            long inSum = 0;
            double lo = Double.NaN;
            double hi = Double.NaN;
            for (Sample s : samples) {
                if (s.t() >= b && s.t() < end && s.t() <= to) {
                    all++;
                    ok += counted(s) ? 1 : 0;
                }
                long at = rollup == 0 ? s.t() : Math.floorDiv(s.t(), rollup) * rollup;
                boolean inRollup = rollup == 0 || !s.late();
                if (at >= b && at < end && at >= from && at <= to && inRollup) {
                    sum += s.v();
                    inSum++;
                    lo = Double.isNaN(lo) ? s.v() : Math.min(lo, s.v());
                    hi = Double.isNaN(hi) ? s.v() : Math.max(hi, s.v());
                }
            }
            long goodOnes = 0;
            for (Sample s : samples) {
                if (s.t() >= b && s.t() < end && s.t() <= to && good(s)) {
                    goodOnes++;
                }
            }
            Object[] row = new Object[columns.length];
            QualityCode[] q = new QualityCode[columns.length];
            Arrays.fill(q, QualityCode.Good);
            row[0] = new Date(b);
            if (aliases.size() == 1 && withheld.getOrDefault(aliases.get(0), java.util.Set.of()).contains(b)) {
                continue;
            }
            if (all == 0 && inSum == 0) {
                if (kind == Kind.TIMESCALEDB) {
                    continue;
                }
                // (The Core historian's empty slice: count 0 beside numbers of no meaning, its share
                // of good weighed by time from the value held: 1 after a good one, else 0.)
                Sample held = null;
                for (Sample s : samples) {
                    if (s.t() < b && (held == null || s.t() >= held.t())) {
                        held = s;
                    }
                }
                if (shuffled && aliases.size() == 1 && aliases.get(0).equals("pctgood")) {
                    continue;
                }
                double share = !shuffled && held != null && good(held) ? 1.0 : 0.0;
                for (int i = 0; i < aliases.size(); i++) {
                    row[i + 1] = switch (aliases.get(i)) {
                        case "count" -> 0L;
                        case "pctgood" -> share;
                        case "sum" -> 5075.0;
                        case "min" -> 505.0;
                        case "max" -> 510.0;
                        default -> 507.5;
                    };
                }
                write(w, row, q);
                continue;
            }
            if (ignition2027 && all > 0 && goodOnes == 0) {
                Sample held = null;
                long first = Long.MAX_VALUE;
                for (Sample s : samples) {
                    if (s.t() < b && (held == null || s.t() >= held.t())) {
                        held = s;
                    }
                    if (s.t() >= b && s.t() < end) {
                        first = Math.min(first, s.t());
                    }
                }
                double share = held != null && good(held) ? (double) (first - b) / slice : 0.0;
                for (int i = 0; i < aliases.size(); i++) {
                    String a = aliases.get(i);
                    row[i + 1] = switch (a) {
                        case "sum" -> sum;
                        case "count" -> all;
                        case "min" -> lo;
                        case "max" -> hi;
                        case "avg" -> sum / inSum;
                        case "pctgood" -> share;
                        default -> throw new IllegalArgumentException(a);
                    };
                    if (!a.equals("pctgood")) {
                        q[i + 1] = QualityCode.Bad_Failure;
                    }
                }
                write(w, row, q);
                continue;
            }
            for (int i = 0; i < aliases.size(); i++) {
                String a = aliases.get(i);
                Object v = switch (a) {
                    case "sum" -> inSum == 0 ? null : sum;
                    case "count" -> ok;
                    case "min" -> inSum == 0 ? null : lo;
                    case "max" -> inSum == 0 ? null : hi;
                    case "avg" -> inSum == 0 ? null : sum / inSum;
                    // (The Core historian's share is weighed by time; by sample here.)
                    case "pctgood" -> all == 0 ? null : kind == Kind.TIMESCALEDB ? 100.0 * ok / all : (double) goodOnes / all;
                    default -> throw new IllegalArgumentException(a);
                };
                row[i + 1] = v;
                if (v == null) {
                    q[i + 1] = QualityCode.Bad_NotFound;
                }
            }
            write(w, row, q);
        }
    }

    /** The row as written, or with its values one column further on (the last first) when {@link #shuffled}. */
    private void write(StreamingDatasetWriter w, Object[] row, QualityCode[] q) throws Exception {
        int n = row.length - 1;
        if (shuffled && n > 1) {
            Object[] moved = row.clone();
            QualityCode[] codes = q.clone();
            for (int i = 0; i < n; i++) {
                moved[1 + (i + 1) % n] = row[1 + i];
                codes[1 + (i + 1) % n] = q[1 + i];
            }
            row = moved;
            q = codes;
        }
        w.write(row, q);
    }
}
