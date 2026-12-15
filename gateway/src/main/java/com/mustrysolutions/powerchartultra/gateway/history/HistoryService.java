package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

import com.inductiveautomation.ignition.common.BundleUtil;
import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.StreamingDatasetWriter;
import com.inductiveautomation.ignition.common.model.Version;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.sqltags.history.Aggregate;
import com.inductiveautomation.ignition.common.sqltags.history.AggregationMode;
import com.inductiveautomation.ignition.common.sqltags.history.BasicTagHistoryQueryParams;
import com.inductiveautomation.ignition.common.sqltags.history.ReturnFormat;
import com.inductiveautomation.ignition.common.sqltags.history.TagHistoryQueryFlags;
import com.inductiveautomation.ignition.common.util.Flags;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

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

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".History");

    /**
     * Longest wait for one platform read: shorter than a request's own deadline
     * ({@link HistoryRequests#REQUEST_TIMEOUT_MS}), which is shorter than the browser's, so the
     * chart hears which pen did not answer instead of only that the request failed.
     */
    static final long TIMEOUT_S = 90;

    /** Provisional slices are read only while this much is left of their request (see {@link #provisional}): two thirds of a history request's. */
    static final long QUICK_TIME_LEFT_MS = 80_000;

    private final TagHistoryManager history;
    private final BooleanSupplier cancelled;
    /** No platform read starts after this time (ms); a running one gives up its rows. */
    private final long deadline;
    private final Threads threads;
    /** The time its platform reads took, from the historian's start until it ended them (see {@link #queryMs}). */
    private final AtomicLong queriedNanos = new AtomicLong();
    /** Each aggregate of a read of several read on its own (see {@link #runAggregates}). */
    private boolean apart;
    /** Where a line's provisional slices go before its whole read (null: none, see {@link #provisional}). */
    private Consumer<Series> provisional;
    /** The time that must be left before the deadline for provisional slices to be read (see {@link #provisional}). */
    private long quickTimeLeft = QUICK_TIME_LEFT_MS;
    /** Its provisional slices were handed over. */
    private boolean offered;

    /**
     * Whether this gateway gives the columns of a wide read of several aggregates of one tag in an
     * order of its own (see {@link #aggregatesApart(Version)}), decided once, and said once in the
     * gateway log.
     */
    public static final boolean AGGREGATES_APART = aggregatesApartHere();

    private static boolean aggregatesApartHere() {
        Version v;
        try {
            v = BundleUtil.get().getPlatformVersion();
        } catch (RuntimeException | LinkageError e) {
            v = null;
        }
        boolean apart = aggregatesApart(v);
        if (apart) {
            log.infof("History reads of several aggregates are made one aggregate at a time on Ignition %s: before 8.3.3 "
                + "the columns of such a read come in an order of their own.", v == null ? "(version not known)" : v);
        } else {
            log.debugf("History reads of several aggregates are made as one read on Ignition %s.", v);
        }
        return apart;
    }

    /**
     * Whether Ignition {@code v} gives the columns of a wide read of several aggregates of one tag
     * in an order of its own: 8.3.0 does, under the names in the order asked for, in another order
     * for each tag and each start of the gateway (measured on the Core historian: the Count under
     * "min" for one tag and under "avg" for another); 8.3.3 and 8.3.6 give them as asked
     * (measured). 8.3.1 and 8.3.2 were not measured and are taken as 8.3.0, and so is a version
     * that cannot be read (null, or none): reading apart is right on every release, only slower.
     */
    static boolean aggregatesApart(Version v) {
        if (v == null || !v.exists() || v.getMajor() <= 0) {
            return true;
        }
        return v.getMajor() < 8 || v.getMajor() == 8 && (v.getMinor() < 3 || v.getMinor() == 3 && v.getRevision() < 3);
    }

    /**
     * Where a platform read takes its place on the query threads (see {@link QueryThreads}): by
     * the historian of its tag. It may refuse the read with {@link Busy}.
     */
    public interface Threads {
        Threads NONE = (tag, deadline) -> () -> { };

        AutoCloseable enter(TagRef tag, long deadline);

        /**
         * A place by the historian already read for the tag ({@code historian}, null when it was not
         * read): taken at once, nothing read. By the tag when no historian is given.
         */
        default AutoCloseable enter(TagRef tag, String historian, long deadline) {
            return enter(tag, deadline);
        }
    }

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
        this(history, cancelled, deadline, Threads.NONE);
    }

    /** With each platform read taking its place on the query threads through {@code threads}. */
    public HistoryService(TagHistoryManager history, BooleanSupplier cancelled, long deadline, Threads threads) {
        this.history = history;
        this.cancelled = cancelled;
        this.deadline = deadline;
        this.threads = threads;
    }

    /**
     * A read that ended for a reason of its own, not a historian's error: passed on as it is,
     * never taken for a historian that cannot do something (and then read another way).
     */
    public abstract static class Stop extends RuntimeException {
        Stop(String message) {
            super(message, null, false, false);
        }
    }

    /** The request's deadline passed: the read was not started or its rows were dropped, nothing logged. */
    public static final class TimedOut extends Stop {
        public TimedOut() {
            super("The historian did not answer in time.");
        }

        public TimedOut(String message) {
            super(message);
        }
    }

    /** The read was not started: its historian holds too many reads that never ended (see {@link QueryThreads}). */
    public static final class Busy extends Stop {
        public Busy(String message) {
            super(message);
        }
    }

    private boolean pastDeadline() {
        return deadline != Long.MAX_VALUE && System.currentTimeMillis() >= deadline;
    }

    /** The read was given up (a newer range, the chart closed): nothing to answer, nothing logged. */
    public static final class Superseded extends Stop {
        Superseded() {
            super("A newer request replaced this one.");
        }
    }

    /**
     * The read given up for {@code why}, thrown where its provisional slices go ({@link #provisional}):
     * what the read would answer is refused already (the tag no longer allowed after its first read),
     * so the rest is not read, and the pen answers with why.
     */
    public static final class Abandoned extends Stop {
        private final Exception why;

        public Abandoned(Exception why) {
            super("The read was given up.");
            this.why = why;
        }

        public Exception why() {
            return why;
        }
    }

    /**
     * The history path of a tag: through its tag provider ({@code prov:default:/tag:Plant/Flow}), so
     * the platform reads the history of that provider's tag from the historian the tag names. Not
     * {@code QualifiedPathUtils.toPathFromHistoricalString("[default]Plant/Flow")}: that puts the
     * provider in a historian's place ({@code histprov:default:/tag:Plant/Flow}), and once a historian
     * has the tag provider's name the platform reads that historian, another tag's history maybe
     * (8.3.6, checked).
     */
    public static QualifiedPath qualified(TagRef tag) {
        return new QualifiedPath.Builder().setProvider(tag.provider()).setTag(tag.path()).build();
    }

    /**
     * One pen over [start, end]: raw when it has at most {@code rawLimit} points, else
     * aggregated into {@code buckets} slices. Discrete pens are never averaged. The last
     * stored value before the start always leads, so a held value draws from the left edge.
     * With {@code gapAfter} (from the tag's history settings, see {@link Gaps}) a time longer
     * than that without a stored value is a gap. On a historian of this {@code type} (how its
     * share of good is given, see {@link HistorianType}).
     */
    public Series query(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete, long gapAfter,
            HistorianType type) throws Exception {
        return query(tag, start, end, rawLimit, buckets, discrete, gapAfter, type, false);
    }

    /**
     * As {@link #query(TagRef, long, long, int, int, boolean, long, HistorianType)}; {@code wasAggregated}:
     * the chart's last read of this pen was aggregated over a range no longer than this one with no
     * fewer raw points allowed, so this one likely is too (see {@link #likelyMore}).
     */
    public Series query(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete, long gapAfter,
            HistorianType type, boolean wasAggregated) throws Exception {
        Read r = read(tag, start, end, rawLimit, buckets, discrete, gapAfter, type, wasAggregated);
        long width = r.bucketed() ? Math.max(1, (end - start) / Math.max(1, buckets))
            : type.lineSlices(start, end, buckets).slice();
        // (A slice's point stands for values anywhere in its slice; the fallback's lies at its middle.)
        long slack = r.series().mode() == Series.Mode.RAW ? 0 : r.bucketed() ? 2 * width : width;
        // (A discrete pen bucketed here kept only its changes: its gaps were found from every stored value.)
        boolean between = !(r.bucketed() && r.series().mode() == Series.Mode.RAW);
        return Gaps.mark(r.series(), gapAfter, slack, end, r.storedAt() == 0 ? null : r.storedAt(), between);
    }

    /** A pen's series as read, whether it was bucketed here, and its last stored value's time (0: none). */
    record Read(Series series, boolean bucketed, long storedAt) {}

    Read read(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete, long gapAfter,
            HistorianType type) throws Exception {
        return read(tag, start, end, rawLimit, buckets, discrete, gapAfter, type, false);
    }

    Read read(TagRef tag, long start, long end, int rawLimit, int buckets, boolean discrete, long gapAfter,
            HistorianType type, boolean wasAggregated) throws Exception {
        // What the historian holds up to the end (taken before any data is read: a value
        // committed later, store and forward catching up, then counts as not held, so the browser
        // keeps its live copy rather than losing it). A raw read finds it itself, but on a historian
        // of no known type, whose rows at the range's edges are not known to be stored there.
        Point lastStored = null;
        boolean stored = false;
        if (type == HistorianType.UNKNOWN) {
            lastStored = lastBefore(tag, end + 1, type);
            stored = true;
        }
        Series agg = null;
        Wide wide = null;
        // (Provisional slices read for the guess and not handed over: handed over if the line is aggregated after all.
        // A provisional read made once is never made again, also when it gave none.)
        Series quick = null;
        boolean quickTried = false;
        boolean aggRead = false;
        long count;
        // (Only on a historian whose slices and Count are known, see HistorianType.)
        if (!discrete && type != HistorianType.UNKNOWN && likelyMore(start, end, rawLimit, gapAfter, wasAggregated)) {
            // Likely more points than it may draw raw: read aggregated at once, with no count
            // first, the slices' own counts deciding as that count would have (see WideWriter.Counts):
            // more than rawLimit + 2 in the slices inside the range keeps the aggregates, fewer
            // than rawLimit over every slice is read raw after all, and only in between is it counted.
            // A value stored at the end itself, which a count of the range leaves out (the Core
            // and the TimescaleDB historian's, 8.3.6, measured), is in a slice inside the range
            // when the last ends right after it, and in none when the end is on their grid: so
            // fewer than rawLimit over every slice, and more than rawLimit + 2 inside, which a raw
            // read never takes (it takes up to two more than rawLimit when the count fails). (What only
            // an aggregated line reads, its unsure slices told, after that.)
            lastStored = lastBefore(tag, end + 1, type);
            stored = true;
            WideWriter.Counts counts = new WideWriter.Counts(start, end);
            // (With provisional slices that carry their Count, theirs decide, and the whole read comes
            // once the line is known to be aggregated. Where they carry none, the TimescaleDB
            // historian's, none are read here: the whole read's counts decide, and once they kept the
            // line it is read, so slices before it would come too late to help.)
            if (quickWanted(type) && quickCounts(type)) {
                quickTried = true;
                quick = quick(tag, start, end, buckets, type, counts);
            }
            if (quick != null) {
                boolean many = counts.inside > rawLimit + 2L;
                boolean few = !many && counts.known && counts.all < rawLimit;
                if (many) {
                    offer(quick, start, end, buckets, type, gapAfter, lastStored);
                }
                count = many ? counts.inside : few ? counts.all : countPoints(tag, start, end, type);
            } else {
                counts.clear();
                try {
                    wide = readWide(tag, start, end, buckets, type, counts);
                } catch (Stop e) {
                    throw e;
                } catch (Exception e) {
                    // (Not every historian aggregates: counted and read as any other pen.)
                }
                // (Kept where its own counts decided, also when the raw read they chose finds more, values
                // a Count leaves out; where a count decides, it is read again after it, as when not guessed,
                // so it holds what was stored by then, as that count does.)
                boolean many = wide != null && counts.inside > rawLimit + 2L;
                boolean few = wide != null && !many && counts.known && counts.all < rawLimit;
                aggRead = many || few;
                count = many ? counts.inside : few ? counts.all : countPoints(tag, start, end, type);
            }
        } else {
            // Ask for the number of stored points first, so a pen with too many is not read raw
            // at all (stopping a raw read early makes the platform log an error).
            count = countPoints(tag, start, end, type);
        }
        if (count < 0 || count <= rawLimit) {
            Read raw = readRaw(tag, start, end, rawLimit, type, lastStored);
            if (raw != null) {
                return raw;
            }
        }
        if (!stored) {
            lastStored = lastBefore(tag, end + 1, type);
        }
        long storedAt = lastStored == null ? 0L : lastStored.t();
        if (!discrete) {
            try {
                if (!aggRead) {
                    if (!offered && quickWanted(type)) {
                        offer(quickTried ? quick : quick(tag, start, end, buckets, type, null), start, end, buckets,
                            type, gapAfter, lastStored);
                    }
                    agg = readAggregated(tag, start, end, buckets, type);
                } else if (wide != null) {
                    agg = refined(tag, end, type, wide);
                }
                if (agg != null && agg.size() > 0) {
                    // The last value the historian holds: its slices cover up to there only.
                    endOnBad(start, agg, lastStored);
                    agg.storedUntil(storedAt);
                    return new Read(withPrior(tag, start, agg, type), false, storedAt);
                }
            } catch (Stop e) {
                throw e;
            } catch (Exception e) {
                // Not every historian aggregates (or the value before failed this time): fall back
                // to bucketing the raw data here.
            }
        }
        // Stream every stored point of the range into the slices; nothing is held in memory.
        Buckets slices = new Buckets(start, end, Math.max(1, buckets), discrete, gapAfter);
        Point prior = lastBefore(tag, start, type);
        if (prior != null) {
            slices.add(prior.t(), prior.v(), prior.q());
        }
        BucketWriter w = new BucketWriter(slices);
        run(tag, rawParams(tag, start, end, false), w);
        Series out = slices.result();
        out.storedUntil(storedAt);
        return new Read(out, true, storedAt);
    }

    /**
     * Whether a pen likely has more than {@code rawLimit} points in the range, so that counting
     * them first would only confirm it: the chart's last read of it was aggregated over a range
     * no longer than this one, or its tag stores at least so often (from {@code gapAfter}, at
     * least twice its longest time between two stored values, see {@code StoreRate.gapAfter})
     * that the range holds at least twice rawLimit while it stored. A guess only: the read's own
     * slice counts decide (see {@link #read}).
     */
    static boolean likelyMore(long start, long end, int rawLimit, long gapAfter, boolean wasAggregated) {
        if (wasAggregated) {
            return true;
        }
        return gapAfter > 0 && (end - start) / gapAfter >= rawLimit;
    }

    /**
     * The range read raw, with the time before it ({@link #nearBefore}) in the same read for the
     * value before the range (held into it, see {@link #withPrior}; a historian that gives bounding
     * values gives it as one, and one of no known type reads the range alone); null when it holds more than
     * {@code rawLimit} points. What the historian holds up to the end is what this read found, as
     * {@link #lastBefore} finds it from the end: its last value up to the end within the longest of
     * {@link #PRIOR_WINDOWS}.
     */
    private Read readRaw(TagRef tag, long start, long end, int rawLimit, HistorianType type, Point held) throws Exception {
        Series raw = new Series(Series.Mode.RAW);
        // (A historian of no known type reads the range alone, as it always did; one that gives
        // bounding values gives the value before the range itself.)
        long near = type == HistorianType.UNKNOWN || type.givesBoundingValues() ? 0 : nearBefore(start, end);
        // Room for the bounding value on each side, so a pen of exactly rawLimit points
        // is not cut off. (More than that, values stored since the count or a historian that
        // cannot count: read and left out, never stopped for.)
        TallWriter w = new TallWriter(raw, rawLimit + 2, start, start - near);
        try {
            run(tag, rawParams(tag, start - near, end, true), w);
        } catch (Stop e) {
            throw e;
        } catch (Exception e) {
            if (near == 0) {
                throw e;
            }
            // (The time before the range would not read: the range alone, as before, the value
            // before it searched for on its own.)
            raw = new Series(Series.Mode.RAW);
            near = 0;
            w = new TallWriter(raw, rawLimit + 2, start, start);
            run(tag, rawParams(tag, start, end, true), w);
        }
        if (w.limited) {
            return null;
        }
        // (The bounding values a historian gave before the range, also beside a value at the start,
        // as when the range was read alone: points as read, each of them.)
        Series data = w.bounded ? w.withBounds(raw) : withPrior(tag, start, raw, type, w.before, near);
        // (The latest, whatever order the rows came in.)
        long storedAt = Long.MIN_VALUE;
        for (int i = 0; i < data.size(); i++) {
            long t = data.time(i);
            if (t <= end && t > end - PRIOR_WINDOWS[PRIOR_WINDOWS.length - 1] && t > storedAt) {
                storedAt = t;
            }
        }
        // (None: 0, as lastBefore's null gave. A time before 1970 is a time.)
        storedAt = storedAt == Long.MIN_VALUE ? 0L : storedAt;
        if (type == HistorianType.UNKNOWN) {
            // (What it gives at the range's edges, a bounding or seed value, is not known to be
            // stored there: what it holds as read before the data, see read.)
            storedAt = held == null ? 0L : held.t();
        }
        data.storedUntil(storedAt);
        return new Read(data, false, storedAt);
    }

    /**
     * Longest slice of one Count: the Core historian cannot sample by more than 2^31
     * milliseconds (about 24.8 days), so a longer range is counted in several slices.
     */
    static final long COUNT_SLICE_MS = 20 * 86_400_000L;

    /**
     * A range that ends while a bad value is held: its last slice is only partly bad, so
     * nothing later would start the gap. The last stored value before the end decides. When a
     * slice after it already starts the gap (an empty slice whose held value was bad, as a whole
     * edge slice beyond the fault can be), the gap starts at that bad value, not at the slice.
     */
    static void endOnBad(long start, Series agg, Point last) {
        int k = agg.size() - 1;
        if (agg.quality(k) == Series.BAD) {
            if (last != null && last.q() == Series.BAD && agg.value(k) == null && k > 0
                    && agg.quality(k - 1) != Series.BAD && last.t() > agg.time(k - 1) && last.t() < agg.time(k)) {
                agg.replaceLast(last.t(), null, Series.BAD);
            }
            return;
        }
        if (last != null && last.q() == Series.BAD && last.t() >= start) {
            agg.add(Math.max(last.t(), agg.time(k) + 1), null, null, null, Series.BAD);
        }
    }

    /** Stored points in [start, end] from the historian's Count aggregate, or -1 when it cannot say. */
    public long countPoints(TagRef tag, long start, long end) {
        return countPoints(tag, start, end, HistorianType.UNKNOWN);
    }

    /**
     * As {@link #countPoints(TagRef, long, long)} on a historian of this type: one that leaves out
     * a slice with nothing stored ({@link HistorianType#omitsEmptySlices}) and answers no row has
     * nothing stored in the range, 0.
     */
    public long countPoints(TagRef tag, long start, long end, HistorianType type) {
        long n = counted(tag, start, end, type);
        return n == NONE_STORED ? 0 : n;
    }

    /** What {@link #counted} answers for a range a historian that omits empty slices gave no Count row for. */
    private static final long NONE_STORED = -2;

    /**
     * As {@link #countPoints(TagRef, long, long, HistorianType)}, with a range that has no Count row
     * on a historian that omits empty slices told apart from a count of 0 ({@link #NONE_STORED}):
     * there a slice of only bad samples has a row of Count 0, so only no row says nothing is stored.
     * (Through the platform, a slice its historian gave no row for comes as a row of no value and
     * {@code Bad_NotFound}: no row with a value is no row. The TimescaleDB historian's Count leaves
     * a value stored at {@code end} itself out, as the Core historian's does, 8.3.6, measured.)
     */
    private long counted(TagRef tag, long start, long end, HistorianType type) {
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
            run(tag, params, w);
            if (w.unknown) {
                return -1;
            }
            if (type.omitsEmptySlices() && w.valued == 0) {
                // (No slice the historian gave a row for: the platform answers each with no value.)
                return NONE_STORED;
            }
            return w.rows > 0 ? w.total : -1;
        } catch (Stop e) {
            throw e;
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
     * The nearest window, read raw without counting it first (a tag would have to store more than
     * 300 values a second to put {@link #LAST_READ} in it), and the time before a range that a raw
     * read of the range reads with it for the value before it.
     */
    static final long NEAR_MS = PRIOR_WINDOWS[0];

    /**
     * The time before [start, end] a raw read of it reads with it: {@link #NEAR_MS}, or as long as
     * the range when shorter (at least a second), so a tag that stores often streams about as many
     * values before the range as in it.
     */
    static long nearBefore(long start, long end) {
        return Math.min(NEAR_MS, Math.max(1_000L, end - start));
    }

    /**
     * The series with the last stored value before {@code start} in front, when it has no
     * point at or before the start: values are held until they change, so a pen that did
     * not change in the range still draws, and step lanes start at the left edge. Not every
     * historian returns this bounding value itself.
     */
    Series withPrior(TagRef tag, long start, Series data, HistorianType type) throws Exception {
        return withPrior(tag, start, data, type, null, 0);
    }

    /**
     * As {@link #withPrior(TagRef, long, Series, HistorianType)}, where the data's read also read the
     * {@code searched} milliseconds before the start and found {@code near} there, its last value
     * (null: none): the search for one goes on from there back.
     */
    Series withPrior(TagRef tag, long start, Series data, HistorianType type, Point near, long searched)
            throws Exception {
        if (data.size() > 0 && data.time(0) <= start) {
            return data;
        }
        Point p = near != null ? near : lastBefore(tag, start, type, searched);
        return p == null ? data : withPoint(p, data, true);
    }

    /** The series with {@code p} before its points, with a band of its value when {@code band}. */
    static Series withPoint(Point p, Series data, boolean band) {
        return withPoints(List.of(p), data, band);
    }

    /** The series with {@code points} before its points, in their order, made once. */
    static Series withPoints(List<Point> points, Series data, boolean band) {
        Series out = new Series(data.mode(), data.texts());
        for (Point p : points) {
            double d = Buckets.toDouble(p.v());
            Double b = !band || Double.isNaN(d) ? null : d;
            out.add(p.t(), p.v(), b, b, p.q());
        }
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

    /**
     * The last stored point before {@code before}, searching back at most a year, on a historian of
     * this {@code type} (see {@link #lastIn}); null when none.
     */
    public Point lastBefore(TagRef tag, long before, HistorianType type) throws Exception {
        return lastBefore(tag, before, type, 0);
    }

    /** As {@link #lastBefore(TagRef, long, HistorianType)}, the {@code searched} milliseconds before it read already. */
    Point lastBefore(TagRef tag, long before, HistorianType type, long searched) throws Exception {
        for (long window : PRIOR_WINDOWS) {
            if (window <= searched) {
                continue;
            }
            Point p = lastIn(tag, before - window, before - 1 - searched, 0, type);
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
     * so the answer is exact however dense the data is. On a historian that omits empty slices
     * ({@link HistorianType#omitsEmptySlices}) a window its Count gives no row for has nothing
     * stored: null, nothing read raw.
     */
    Point lastIn(TagRef tag, long from, long to, int depth, HistorianType type) throws Exception {
        if (to < from) {
            return null;
        }
        // A count of 0 is not taken as empty: some historians count only good samples, and
        // a window of bad samples alone is exactly the value that must come before a range. (No
        // Count row at all is empty, on a historian that leaves empty slices out.)
        if (depth == 0 && to - from < NEAR_MS && type != HistorianType.UNKNOWN) {
            // (The nearest window is read at once on a historian of a known type: a count first would
            // cost as much as the read. One of no known type, which may refuse a read of many rows,
            // is counted first, as before.)
            LastWriter near = new LastWriter();
            run(tag, rawParams(tag, from, to, false), near);
            return near.last;
        }
        // (Counted through to + 1: a Count leaves a value stored at its end out, as the Core and
        // the TimescaleDB historian's do, and one stored on the window's last millisecond is not
        // nothing stored.)
        long count = counted(tag, from, to + 1, type);
        if (count == NONE_STORED) {
            return null;
        }
        if (count > LAST_READ && depth <= 40 && to - from >= 2) {
            // Too many to read whole: split before reading, so no read is ever stopped.
            long mid = from + (to - from) / 2;
            Point later = lastIn(tag, mid + 1, to, depth + 1, type);
            return later != null ? later : lastIn(tag, from, mid, depth + 1, type);
        }
        if (count < 0 && to - from >= UNCOUNTED_FIRST_PART) {
            return lastUncounted(tag, from, to);
        }
        // At most LAST_READ points: read through, keeping only the last.
        LastWriter w = new LastWriter();
        run(tag, rawParams(tag, from, to, false), w);
        return w.last;
    }

    /** First part read from the newest end when the historian cannot count; each next one twice as long. */
    static final long UNCOUNTED_FIRST_PART = 3_600_000L;
    /** Longest part read at once when the historian cannot count. */
    static final long UNCOUNTED_MAX_PART = 7 * 86_400_000L;

    /**
     * The last point in [from, to] on a historian that cannot count: read in parts from the newest
     * end (an hour, then twice as long each time, at most a week), stopping at the first part that
     * has a point, so a year of dense values long before the range is never read whole.
     */
    private Point lastUncounted(TagRef tag, long from, long to) throws Exception {
        long part = UNCOUNTED_FIRST_PART;
        for (long end = to; end >= from;) {
            long begin = Math.max(from, end - part + 1);
            LastWriter w = new LastWriter();
            run(tag, rawParams(tag, begin, end, false), w);
            if (w.last != null) {
                return w.last;
            }
            end = begin - 1;
            part = Math.min(part * 2, UNCOUNTED_MAX_PART);
        }
        return null;
    }

    /** Tall rows, of which only the last is kept (and how many were read). */
    private static final class LastWriter extends TallRows {
        Point last;
        long rows;

        @Override
        void point(long t, Object v, int q) {
            rows++;
            if (last == null || t >= last.t()) {
                last = new Point(t, v, q);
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
        run(tag, rawParams(tag, start, end, true), w);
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
     * Mean, minimum and maximum per slice, with the count and share of good samples, in one
     * wide query. The mean is the plain mean of the stored samples, as the fallback computes
     * it, and nothing is interpolated. A slice with nothing stored is left out, so the line
     * runs between its neighbours as raw data draws (a value that did not change is not
     * stored again); a slice of only bad samples is a gap, a partly bad one uncertain. Where the
     * historian's Count leaves samples out ({@link HistorianType#zeroCountIsEmpty}), a slice it
     * counts as 0 beside a mean is drawn uncertain: values whose quality its aggregates cannot tell.
     */
    public Series readAggregated(TagRef tag, long start, long end, int buckets) throws Exception {
        return readAggregated(tag, start, end, buckets, HistorianType.UNKNOWN);
    }

    /** As {@link #readAggregated}, its share of good read on the historian's own scale (see {@link HistorianType}). */
    public Series readAggregated(TagRef tag, long start, long end, int buckets, HistorianType type) throws Exception {
        return refined(tag, end, type, readWide(tag, start, end, buckets, type, null));
    }

    /**
     * Whether a line is read provisional first: when asked, on a historian of a known type, and where
     * its aggregates are read as one read (read apart, before 8.3.3, the slices would take several
     * reads of their own).
     */
    private boolean quickWanted(HistorianType type) {
        return provisional != null && type != HistorianType.UNKNOWN && !apart
            && (deadline == Long.MAX_VALUE || deadline - System.currentTimeMillis() >= quickTimeLeft);
    }

    /** Whether a line's provisional read carries the Count: where a slice with nothing stored has a row. */
    private static boolean quickCounts(HistorianType type) {
        return !type.omitsEmptySlices();
    }

    /**
     * A line's provisional slices (see {@link #provisional}), in the slices its whole read is made in,
     * their counts summed in {@code counts} (null: not; a read without the Count sums none); null when
     * the historian did not aggregate them.
     */
    Series quick(TagRef tag, long start, long end, int buckets, HistorianType type, WideWriter.Counts counts)
            throws Exception {
        boolean withCount = quickCounts(type);
        QualifiedPath p = qualified(tag);
        HistorianType.Slices plan = type.lineSlices(start, end, buckets);
        for (Aggregate mean : List.<Aggregate>of(AggregationMode.SimpleAverage, AggregationMode.Average)) {
            List<Aggregate> modes = withCount
                ? List.of(mean, AggregationMode.Minimum, AggregationMode.Maximum, AggregationMode.Count)
                : List.of(mean, AggregationMode.Minimum, AggregationMode.Maximum);
            List<String> aliases = withCount ? List.of("avg", "min", "max", "count") : List.of("avg", "min", "max");
            BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
                .paths(modes.stream().map(m -> p).toList())
                .aliases(aliases)
                .aggregationModes(modes)
                .aggregationMode(mean)
                .startDate(new Date(plan.from()))
                .endDate(new Date(plan.to()))
                .returnSize(plan.count())
                .returnFormat(ReturnFormat.Wide)
                .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
                .build();
            Series out = new Series(Series.Mode.AGGREGATED);
            QuickWriter w = new QuickWriter(out, type, plan.slice(), plan.to(), withCount);
            w.counts = counts;
            try {
                runAggregates(tag, params, w);
            } catch (Stop e) {
                throw e;
            } catch (Exception e) {
                // (A historian without the simple mean: its own average; one that does not aggregate: none.)
                if (counts != null) {
                    counts.clear();
                }
                continue;
            }
            if (counts != null && withCount) {
                counts.planned(plan.count(), type.omitsEmptySlices());
            }
            return out;
        }
        return null;
    }

    /** Provisional slices handed over once, their gaps marked as the whole read's are. */
    private void offer(Series quick, long start, long end, int buckets, HistorianType type, long gapAfter, Point lastStored) {
        if (quick == null || quick.size() == 0 || offered || provisional == null) {
            return;
        }
        offered = true;
        long width = type.lineSlices(start, end, buckets).slice();
        try {
            provisional.accept(Gaps.mark(quick, gapAfter, width, end, lastStored == null ? null : lastStored.t(), true));
        } catch (Stop e) {
            throw e;
        } catch (RuntimeException e) {
            // (Slices that could not be handed over change nothing of the read: it goes on as without them.)
            log.debug("Provisional slices not handed over", e);
        }
    }

    /** A line's wide read of its slices, before what its aggregates leave unsure is told ({@link #refined}). */
    record Wide(Series out, WideWriter w, long width) {}

    /**
     * The wide read of {@link #readAggregated(TagRef, long, long, int, HistorianType)} alone, its slices'
     * counts summed in {@code counts} (null: not).
     */
    Wide readWide(TagRef tag, long start, long end, int buckets, HistorianType type, WideWriter.Counts counts)
            throws Exception {
        try {
            return readWide(tag, start, end, buckets, AggregationMode.SimpleAverage, type, counts);
        } catch (Stop e) {
            throw e;
        } catch (Exception e) {
            // A historian without the simple mean: its own (time-weighted) average.
            if (counts != null) {
                counts.clear();
            }
            return readWide(tag, start, end, buckets, AggregationMode.Average, type, counts);
        }
    }

    /** A wide read's series with the slices its aggregates leave unsure told by their stored values. */
    Series refined(TagRef tag, long end, HistorianType type, Wide wide) throws Exception {
        WideWriter w = wide.w();
        // (One budget of stored values for both, see SETTLE_LIMIT.)
        RowBudget budget = new RowBudget(SETTLE_LIMIT);
        Series settled = w.unsure.isEmpty() ? wide.out() : settle(tag, wide.out(), w.unsure, budget);
        Series told = w.held.isEmpty() ? settled : held(tag, settled, w.held, wide.width(), budget);
        return badFrom(tag, told, w.storedGap, end, type, budget);
    }

    private Wide readWide(TagRef tag, long start, long end, int buckets, Aggregate mean, HistorianType type,
            WideWriter.Counts counts) throws Exception {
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
        // (Slices the historian aggregates whole, the two at the edges too: see HistorianType.)
        HistorianType.Slices plan = type.lineSlices(start, end, buckets);
        BasicTagHistoryQueryParams params = BasicTagHistoryQueryParams.newBuilder()
            .paths(List.of(p, p, p, p, p))
            .aliases(List.of("avg", "min", "max", "count", "pctgood"))
            .aggregationModes(modes)
            .aggregationMode(mean)
            .startDate(new Date(plan.from()))
            .endDate(new Date(plan.to()))
            .returnSize(plan.count())
            .returnFormat(ReturnFormat.Wide)
            .queryFlags(Flags.of(TagHistoryQueryFlags.NO_INTERPOLATION))
            .build();
        Series out = new Series(Series.Mode.AGGREGATED);
        // The last slice starts about one slice width before the end (half a width of margin
        // for the historian's rounding of slice times).
        long width = plan.slice();
        // Only a slice still filling (one that reaches now) has part of it in the future; a
        // past range's last slice is judged like any other.
        long now = System.currentTimeMillis();
        boolean open = plan.to() > now - width;
        WideWriter w = new WideWriter(out, open ? Math.min(plan.to(), now) - width - width / 2 : Long.MAX_VALUE, type,
            width, plan.to());
        w.sharesMayBeMissing = apart;
        w.counts = counts;
        runAggregates(tag, params, w);
        if (counts != null) {
            counts.planned(plan.count(), type.omitsEmptySlices());
        }
        return new Wide(out, w, width);
    }

    /**
     * The series with its last point, a gap at {@code slice} (one drawn so for its aggregates, see
     * {@link WideWriter#storedGap}) after one that is not, moved to where the bad values it ends on
     * began: the first of the stored values at the end of the slice that are all bad. That is the
     * slice's start when a bad value was already held there. Ignition 2027 (2027.2.0-beta3, Core
     * historian, measured) marks every aggregate of a slice whose one stored value is a fault's bad
     * sample, after a good value held into it, {@code Bad_Failure}: a gap from the slice's start, up
     * to a slice before the fault, where a range ending during a held fault ends at it (see
     * {@link #endOnBad}). The 8.3 Core historian gives that slice good aggregates (drawn, and the
     * fault ends it), and a slice it draws as a gap held a bad value from its start, which keeps
     * the start: 8.3 reads are as before. Not told (its read failed or found no bad value at the
     * end): as the aggregates say.
     */
    Series badFrom(TagRef tag, Series agg, long slice, long end, HistorianType type, RowBudget budget) throws Exception {
        int k = agg.size() - 1;
        if (k < 1 || agg.time(k) != slice || agg.quality(k) != Series.BAD || agg.value(k) != null
                || agg.quality(k - 1) == Series.BAD || budget.left <= 0) {
            return agg;
        }
        try {
            RunWriter w = new RunWriter();
            run(tag, rawParams(tag, slice, end, false), w);
            budget.left -= w.rows;
            Long from = w.badFrom();
            if (from == null || from <= slice) {
                return agg;
            }
            if (from.equals(w.first())) {
                Point before = lastBefore(tag, slice, type);
                if (before == null || before.q() == Series.BAD) {
                    return agg;
                }
            }
            agg.replaceLast(from, null, Series.BAD);
        } catch (Stop e) {
            throw e;
        } catch (Exception e) {
            // (Not told: the gap starts at the slice.)
        }
        return agg;
    }

    /** The stored values of a read, for where the bad ones at its end began. */
    private static final class RunWriter extends TallRows {
        private final List<Point> points = new ArrayList<>();
        long rows;

        @Override
        void point(long t, Object v, int q) {
            rows++;
            points.add(new Point(t, v, q));
        }

        /** The first stored time, or null. */
        Long first() {
            return points.stream().map(Point::t).min(Long::compare).orElse(null);
        }

        /** The first of the bad values the read ends on, or null when its last value is not bad. */
        Long badFrom() {
            points.sort(Comparator.comparingLong(Point::t));
            Long from = null;
            for (Point p : points) {
                if (p.q() != Series.BAD) {
                    from = null;
                } else if (from == null) {
                    from = p.t();
                }
            }
            return from;
        }
    }

    /** Stored values a line's slices may still have read one by one (see {@link #settle}, {@link #held}). */
    static final class RowBudget {
        long left;

        RowBudget(long left) {
            this.left = left;
        }
    }

    /** First part of a slice read from its end for the last value stored in it; each next one twice as long. */
    static final long HELD_FIRST_PART = 60_000L;

    /**
     * The series with a gap starting at each empty slice of {@code starts} (see
     * {@link WideWriter#held}) through which a bad value was held: the last value stored in the
     * slice before it was bad, as a share of good of 0 says where the historian gives one. That
     * value is read from the slice's end in parts ({@link #HELD_FIRST_PART}, then twice as long
     * each time) until one holds a value; the newest slices first, {@link #SETTLE_READS} of them
     * at most, within what is left of {@code budget}. A slice not told (past those, or its read
     * failed) is left as the aggregates say: the line runs on, as raw data draws.
     */
    Series held(TagRef tag, Series agg, List<Long> starts, long width, RowBudget budget) throws Exception {
        List<Long> bad = new ArrayList<>();
        for (int i = starts.size() - 1, n = 0; i >= 0 && n < SETTLE_READS && budget.left > 0; i--, n++) {
            long t = starts.get(i);
            try {
                Point last = null;
                long part = HELD_FIRST_PART;
                for (long end = t - 1; last == null && end >= t - width && budget.left > 0;) {
                    long begin = Math.max(t - width, end - part + 1);
                    LastWriter w = new LastWriter();
                    run(tag, rawParams(tag, begin, end, false), w);
                    budget.left -= w.rows;
                    last = w.last;
                    end = begin - 1;
                    part *= 2;
                }
                if (last != null && last.q() == Series.BAD) {
                    bad.add(t);
                }
            } catch (Stop e) {
                throw e;
            } catch (Exception e) {
                // (Not told: the line runs on through this slice.)
            }
        }
        if (bad.isEmpty()) {
            return agg;
        }
        bad.sort(null);
        Series out = new Series(agg.mode(), agg.texts());
        int k = 0;
        for (int i = 0; i < agg.size(); i++) {
            while (k < bad.size() && bad.get(k) < agg.time(i)) {
                out.add(bad.get(k++), null, null, null, Series.BAD);
            }
            out.add(agg.time(i), agg.value(i), agg.min(i), agg.max(i), agg.quality(i));
        }
        while (k < bad.size()) {
            out.add(bad.get(k++), null, null, null, Series.BAD);
        }
        return out;
    }

    /**
     * Most stored values read one by one to tell the quality of slices the aggregates leave unsure
     * and what was held through empty ones ({@link #held}), together.
     */
    static final long SETTLE_LIMIT = 200_000;
    /** Most reads made for them (one per run of such slices side by side). */
    static final int SETTLE_READS = 50;

    /**
     * The series with its unsure slices (a zero count beside a mean, see {@link WideWriter}) told
     * by their stored values, read one by one within {@code budget} ({@link #SETTLE_LIMIT}) and
     * {@link #SETTLE_READS} reads: a slice with nothing stored is left out as any empty one, one of
     * only bad values is a gap, any other drawn from its good and uncertain values (uncertain when
     * some were not good). A slice not read within the budget stays as it was: drawn, uncertain.
     */
    Series settle(TagRef tag, Series agg, List<WideWriter.Unsure> unsure, RowBudget budget) throws Exception {
        Map<Integer, SettleWriter.Tally> told = new HashMap<>();
        int reads = 0;
        for (int i = 0; i < unsure.size() && budget.left > 0 && reads < SETTLE_READS;) {
            int j = i + 1;
            while (j < unsure.size() && unsure.get(j).from() == unsure.get(j - 1).to()) {
                j++;
            }
            List<WideWriter.Unsure> part = unsure.subList(i, j);
            SettleWriter sw = new SettleWriter(part, budget.left);
            reads++;
            try {
                run(tag, rawParams(tag, part.get(0).from(), part.get(part.size() - 1).to() - 1, false), sw);
            } catch (Stop e) {
                throw e;
            } catch (Exception e) {
                // (Not told: these slices stay drawn as uncertain.)
                sw.over = true;
            }
            budget.left -= sw.rows;
            if (!sw.over) {
                for (int k = 0; k < part.size(); k++) {
                    told.put(part.get(k).index(), sw.tallies[k]);
                }
            }
            i = j;
        }
        if (told.isEmpty()) {
            return agg;
        }
        Series out = new Series(agg.mode(), agg.texts());
        Map<Integer, WideWriter.Unsure> byIndex = new HashMap<>();
        unsure.forEach(u -> byIndex.put(u.index(), u));
        for (int i = 0; i < agg.size(); i++) {
            SettleWriter.Tally t = told.get(i);
            if (t == null) {
                out.add(agg.time(i), agg.value(i), agg.min(i), agg.max(i), agg.quality(i));
            } else if (t.good + t.uncertain > 0) {
                out.add(agg.time(i), t.sum / (t.good + t.uncertain), t.lo, t.hi,
                    t.bad + t.uncertain > 0 ? Series.UNCERTAIN : Series.GOOD);
            } else if (t.bad > 0 || byIndex.get(i).noShare() && out.size() > 0
                    && out.quality(out.size() - 1) != Series.BAD) {
                // (Only bad values: a gap. Nothing stored with a share of good of 0: the gap starts, as WideWriter says.)
                out.add(agg.time(i), null, null, null, Series.BAD);
            }
        }
        return out;
    }

    /**
     * With {@code apart}, each aggregate of a read of several is read on its own (see
     * {@link #runAggregates}): on a gateway that orders their columns its own way,
     * {@link #AGGREGATES_APART}.
     */
    public HistoryService aggregatesApart(boolean apart) {
        this.apart = apart;
        return this;
    }

    /**
     * A line read aggregated hands {@code to} its provisional slices first, at most once, before its
     * whole read ({@link #quick}): mean, minimum and maximum, with the Count only where the historian
     * needs one to tell a slice with nothing stored, and no share of good, so they come in a fraction
     * of the whole read's time (the share of good is most of it on the Core historian, 8.3.6,
     * measured). What {@link #read} answers is the same with or without them. Only on a historian of a
     * known type whose aggregates are read as one read ({@link #aggregatesApart}), never for a discrete
     * pen or a raw read. A provisional read that fails hands over nothing, is not made again, and the
     * line is read as before. {@code to} may throw a {@link Stop} ({@link Abandoned}) to give the whole read
     * up; anything else it throws is logged and changes nothing. Read only while at least
     * {@link #QUICK_TIME_LEFT_MS} is left before the deadline: a read that waited long is read in one step.
     */
    public HistoryService provisional(Consumer<Series> to) {
        this.provisional = to;
        return this;
    }

    /** Provisional slices read only while {@code ms} is left before the deadline ({@link #QUICK_TIME_LEFT_MS} unless set: tests). */
    HistoryService quickTimeLeft(long ms) {
        this.quickTimeLeft = ms;
        return this;
    }

    /**
     * A wide read of several aggregates of one tag ({@code params}: the tag once for each, with an
     * alias each), into {@code w} as one read gives it. Read {@link #aggregatesApart apart} (on a
     * gateway that gives the columns of such a read in an order of its own), each aggregate is read
     * on its own and their rows joined by time: a time one of them has no row for has no value there,
     * and no quality, in that column. The reads are no one snapshot, so a Count among them is read
     * last and a time it has no row for is left out: no slice is told by aggregates without its
     * Count.
     */
    void runAggregates(TagRef tag, BasicTagHistoryQueryParams params, Writer w) throws Exception {
        List<String> aliases = params.getAliases();
        List<Aggregate> modes = params.getColumnAggregationModes();
        int n = params.getPaths().size();
        if (!apart || n < 2 || aliases == null || aliases.size() != n || modes == null || modes.size() != n) {
            run(tag, params, w);
            return;
        }
        int count = modes.indexOf(AggregationMode.Count);
        TreeMap<Long, Cells> rows = new TreeMap<>();
        for (int k = 0; k < n; k++) {
            // (The Count last.)
            int i = count < 0 ? k : (count + 1 + k) % n;
            BasicTagHistoryQueryParams one = new BasicTagHistoryQueryParams(params);
            one.setPaths(List.of(params.getPaths().get(i)));
            one.setAliases(List.of(aliases.get(i)));
            one.setColumnAggregationModes(List.of(modes.get(i)));
            one.setAggregationMode(modes.get(i));
            run(tag, one, new ColumnWriter(i + 1, n + 1, i == count, rows));
        }
        String[] names = new String[n + 1];
        names[0] = "t_stamp";
        for (int i = 0; i < n; i++) {
            names[i + 1] = aliases.get(i);
        }
        w.initialize(names, null, true, rows.size());
        for (Map.Entry<Long, Cells> row : rows.entrySet()) {
            Cells c = row.getValue();
            if (count >= 0 && !c.counted) {
                continue;
            }
            c.values[0] = new Date(row.getKey());
            w.write(c.values, c.qualities);
        }
        w.finish();
        if (w.failed != null) {
            throw w.failed;
        }
    }

    /** One time's values and qualities of a wide read joined from reads apart; whether the Count's read had it. */
    private static final class Cells {
        final Object[] values;
        final QualityCode[] qualities;
        boolean counted;

        Cells(int width) {
            values = new Object[width];
            qualities = new QualityCode[width];
            qualities[0] = QualityCode.Good;
        }
    }

    /** One aggregate's column of a wide read, each row's value and quality kept by its time. */
    private static final class ColumnWriter extends Writer {
        private final int column;
        private final int width;
        private final boolean count;
        private final Map<Long, Cells> rows;

        ColumnWriter(int column, int width, boolean count, Map<Long, Cells> rows) {
            this.column = column;
            this.width = width;
            this.count = count;
            this.rows = rows;
        }

        @Override
        void row(Object[] row, QualityCode[] q) {
            Cells c = rows.computeIfAbsent(time(row[0]), k -> new Cells(width));
            c.values[column] = row.length > 1 ? row[1] : null;
            c.qualities[column] = q != null && q.length > 1 ? q[1] : null;
            c.counted |= count;
        }
    }

    /**
     * How long this reader's platform reads took so far, in ms: from each read's start on the
     * historian until it ended the read (its last row and its end both), summed; neither its place on the query threads (which may read the
     * tag's historian) nor the work on the rows after them. The pen's {@code queryMs}.
     */
    public long queryMs() {
        return TimeUnit.NANOSECONDS.toMillis(queriedNanos.get());
    }

    /**
     * One platform read, not started when the read was given up already; the writer drains it and
     * drops the rows once it is given up, so it ends quietly with {@link Superseded}.
     */
    void run(TagRef tag, BasicTagHistoryQueryParams params, Writer w) throws Exception {
        if (cancelled.getAsBoolean()) {
            throw new Superseded();
        }
        if (pastDeadline()) {
            throw new TimedOut();
        }
        w.cancelled = deadline == Long.MAX_VALUE ? cancelled : () -> cancelled.getAsBoolean() || pastDeadline();
        boolean finished;
        // (Its place on the query threads for as long as the historian has it, past the deadline too.)
        try (AutoCloseable place = threads.enter(tag, deadline)) {
            // (Taking the place may read the tag's historian, until the deadline at most.)
            if (pastDeadline()) {
                throw new TimedOut();
            }
            long began = System.nanoTime();
            try {
                history.queryHistory(params, w);
                long wait = TimeUnit.SECONDS.toMillis(TIMEOUT_S);
                if (deadline != Long.MAX_VALUE) {
                    wait = Math.max(1, Math.min(wait, deadline - System.currentTimeMillis()));
                }
                finished = w.done.await(wait, TimeUnit.MILLISECONDS);
            } finally {
                queriedNanos.addAndGet(System.nanoTime() - began);
            }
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
            throw new Errors.Told("The historian did not answer within " + TIMEOUT_S + " s.");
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
    static final class TallWriter extends TallRows {
        private final Series out;
        private final int limit;
        /** Values stored before it are not the range's (see {@link #bounds} and {@link #before}). */
        private final long from;
        /**
         * The start of the read: each value before it is a bounding value, kept as the range read
         * alone kept it ({@link #bounds}), which takes its place within the limit, so the same ranges
         * are read raw (each of them, as a tag stored under two paths has one for each).
         */
        private final long readFrom;
        /** The bounding values, in the order they came (a historian may give them last). */
        final List<Point> bounds = new ArrayList<>();
        /** A value came before {@link #readFrom}: the historian gives bounding values. */
        boolean bounded;
        boolean limited;
        /** The last value read from {@link #readFrom} to {@link #from}, the time read for it (null: none). */
        Point before;

        TallWriter(Series out, int limit) {
            this(out, limit, Long.MIN_VALUE, Long.MIN_VALUE);
        }

        TallWriter(Series out, int limit, long from, long readFrom) {
            this.out = out;
            this.limit = limit;
            this.from = from;
            this.readFrom = readFrom;
        }

        @Override
        void point(long t, Object v, int q) {
            if (t < readFrom) {
                bounded = true;
                // (Its room taken after the range's points, as a historian may give it last; past
                // the limit read through, as the range's points are.)
                if (out.size() + bounds.size() >= limit) {
                    limited = true;
                    return;
                }
                bounds.add(new Point(t, v, q));
                return;
            }
            if (t < from) {
                if (before == null || t >= before.t()) {
                    before = new Point(t, v, q);
                }
                return;
            }
            if (out.size() + bounds.size() >= limit) {
                limited = true;
                return;
            }
            out.add(t, v, q);
        }

        /**
         * The range's points with the bounding values before them, oldest first, as the range read
         * alone had them, and the last value read in the time before the range after them (the
         * nearer one, should a historian read with that time give a bounding value before it too).
         */
        Series withBounds(Series data) {
            List<Point> sorted = new ArrayList<>(bounds);
            sorted.sort(Comparator.comparingLong(Point::t));
            if (before != null) {
                sorted.add(before);
            }
            return withPoints(sorted, data, false);
        }
    }

    static int column(QualityCode[] qualities, int i) {
        return qualities != null && qualities.length > i ? quality(qualities[i]) : Series.GOOD;
    }

    /** Tall rows streamed into slices, nothing kept. */
    private static final class BucketWriter extends TallRows {
        private final Buckets slices;

        BucketWriter(Buckets slices) {
            this.slices = slices;
        }

        @Override
        void point(long t, Object v, int q) {
            slices.add(t, v, q);
        }
    }

    /**
     * A tall row's quality: its quality column, or the value's own quality where that is worse.
     * 2027 (2027.2.0-beta3) fills the column from another column of its query, so a stored bad
     * value came back good there; the value's own quality says bad (measured). On 8.3.6 (Core
     * historian, measured) the two agree, so there it is the column as before;
     * should a historian ever give them apart, a value is shown no better than its own quality.
     */
    static QualityCode rowQuality(Object[] row, int qi, int vi, QualityCode[] qualities) {
        Object qv = qi < row.length ? row[qi] : null;
        QualityCode column = null;
        if (qv instanceof QualityCode code) {
            column = code;
        } else if (qv instanceof Number n) {
            column = QualityCode.getQualityFor(n.intValue());
        }
        QualityCode cell = qualities != null && vi < qualities.length ? qualities[vi] : null;
        if (column == null || cell != null && quality(cell) > quality(column)) {
            return cell;
        }
        return column;
    }

    /**
     * A share as a fraction: some historians give a percentage. NaN stays NaN. Only a guess for a
     * historian of unknown type: 1 may be all or one percent (see {@link HistorianType#fraction}).
     */
    static double fraction(double x) {
        return x > 1.0001 && x <= 100.0001 ? x / 100 : x;
    }

}
