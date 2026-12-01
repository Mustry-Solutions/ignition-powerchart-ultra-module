package com.mustrysolutions.powerchartultra.gateway.history;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryParams;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

/**
 * A historian for tests, as the platform runs one: rows written on the caller's thread. It
 * stores points of one tag, answers raw (tall) reads and Count, and no other aggregate (so
 * reads fall back to bucketing). {@code hold} keeps every read waiting until it opens.
 */
final class TestHistorian {

    record Point(long t, double v, int q) {}

    final List<Point> points = new ArrayList<>();
    final AtomicInteger reads = new AtomicInteger();
    final AtomicInteger counts = new AtomicInteger();
    /** Rows written by raw reads. */
    final java.util.concurrent.atomic.AtomicLong rows = new java.util.concurrent.atomic.AtomicLong();
    final AtomicInteger running = new AtomicInteger();
    final AtomicInteger mostRunning = new AtomicInteger();
    volatile CountDownLatch hold = new CountDownLatch(0);
    /** Set: only the reads of a path containing this text wait for {@code hold}. */
    volatile String holdOnly;
    /** False: a historian that cannot count (its Count is no number). */
    volatile boolean counting = true;
    /** What its Count says of the values it holds (all of them, or fewer: one that leaves some out). */
    volatile java.util.function.LongUnaryOperator counted = n -> n;
    /** True: it answers the bars' aggregates per slice too (sum, count, minimum, maximum, share of good), bad values in them. */
    volatile boolean aggregating;
    /** Aggregate reads per slice answered. */
    final AtomicInteger sliceReads = new AtomicInteger();
    final List<String> logged = new java.util.concurrent.CopyOnWriteArrayList<>();
    /** The value a raw read gives for a point (its number when null): text, say. */
    volatile java.util.function.Function<Point, Object> valueOf;
    /** A read this says yes to fails (as a historian's error). */
    volatile java.util.function.Predicate<TagHistoryQueryParams> fails = p -> false;

    TestHistorian every(long from, long to, long step) {
        for (long t = from; t <= to; t += step) {
            points.add(new Point(t, t / 1000.0, 192));
        }
        return this;
    }

    TagHistoryManager manager() {
        return (TagHistoryManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagHistoryManager.class},
            (proxy, method, args) -> {
                if (!method.getName().equals("queryHistory") || args.length != 2) {
                    throw new UnsupportedOperationException(method.getName());
                }
                TagHistoryQueryParams p = (TagHistoryQueryParams) args[0];
                StreamingDatasetWriter w = (StreamingDatasetWriter) args[1];
                int now = running.incrementAndGet();
                mostRunning.accumulateAndGet(now, Math::max);
                try {
                    if (holdOnly == null || String.valueOf(p.getPaths()).contains(holdOnly)) {
                        hold.await(30, TimeUnit.SECONDS);
                    }
                    if (fails.test(p)) {
                        throw new IllegalStateException("The historian failed this read.");
                    }
                    long from = p.getStartDate().getTime();
                    long to = p.getEndDate().getTime();
                    if (p.getAggregationMode() == AggregationMode.Count && (p.getColumnAggregationModes() == null
                            || p.getColumnAggregationModes().size() <= 1)) {
                        counts.incrementAndGet();
                        long n = points.stream().filter(x -> x.t() >= from && x.t() <= to).count();
                        w.initialize(new String[] {"t_stamp", "count"}, new Class<?>[] {Date.class, Long.class}, true, 1);
                        w.write(new Object[] {new Date(from), counting ? (Object) counted.applyAsLong(n) : "many"},
                            new QualityCode[] {QualityCode.Good, QualityCode.Good});
                    } else if (aggregating && p.getAliases() != null && p.getAliases().contains("sum")) {
                        sliceReads.incrementAndGet();
                        int n = p.getReturnSize();
                        long width = (to - from) / n;
                        w.initialize(new String[] {"t_stamp", "sum", "count", "min", "max", "pctgood"},
                            new Class<?>[] {Date.class, Double.class, Long.class, Double.class, Double.class, Double.class},
                            true, n);
                        QualityCode[] good = new QualityCode[6];
                        java.util.Arrays.fill(good, QualityCode.Good);
                        for (int k = 0; k < n; k++) {
                            long a = from + k * width;
                            long b = a + width;
                            List<Point> in = points.stream().filter(x -> x.t() >= a && x.t() < b).toList();
                            double sum = in.stream().mapToDouble(Point::v).sum();
                            double lo = in.stream().mapToDouble(Point::v).min().orElse(0);
                            double hi = in.stream().mapToDouble(Point::v).max().orElse(0);
                            long goodOnes = in.stream().filter(x -> x.q() == 192).count();
                            w.write(new Object[] {new Date(a), sum, (long) in.size(), lo, hi,
                                in.isEmpty() ? 0.0 : 100.0 * goodOnes / in.size()}, good);
                        }
                    } else if (p.getAggregationMode() != AggregationMode.LastValue) {
                        throw new UnsupportedOperationException("No aggregates here.");
                    } else {
                        reads.incrementAndGet();
                        w.initialize(new String[] {"path", "value", "quality", "timestamp"},
                            new Class<?>[] {String.class, Double.class, Integer.class, Date.class}, true, points.size());
                        for (Point x : points) {
                            if (x.t() >= from && x.t() <= to) {
                                rows.incrementAndGet();
                                java.util.function.Function<Point, Object> as = valueOf;
                                w.write(new Object[] {"Line1/Flow", as == null ? x.v() : as.apply(x), x.q(), new Date(x.t())},
                                    new QualityCode[] {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good});
                            }
                        }
                    }
                    w.finish();
                } catch (UnsupportedOperationException e) {
                    w.finishWithError(e);
                } catch (Exception e) {
                    logged.add("Error executing historical tag read: " + e);
                    w.finishWithError(e);
                } finally {
                    running.decrementAndGet();
                }
                return null;
            });
    }
}
