package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * The history and bars requests of one chart, from the moment they arrive until every pen is
 * answered: no request thread waits for a historian. Each pen is its own read on the session's
 * {@link ReadQueue}; the request ends when every pen has answered or at its deadline
 * ({@link #REQUEST_TIMEOUT_MS}), whichever comes first, and a pen not answered by then is sent
 * as timed out (once; what it still reads is dropped). No read starts after the deadline.
 *
 * <p>What the chart may read is asked of {@link Access} for every pen before its read, after it
 * (the tag's historian read again: a read whose tag moved to another historian meanwhile is not
 * sent, {@link Moved}), and once more right before its data goes out: the rules in force at that
 * moment, against the tag, the historian it was allowed on and read from, and the range actually
 * read (a bar's whole edge periods included), with nothing waiting between that check and the
 * send. So a configuration that changed while the read ran or the answer waited for other pens (a
 * browse root removed, a historian no longer allowed, a shorter range, the configuration disabled,
 * the component switched to another configuration) keeps what it no longer allows from being sent.
 *
 * <p>History requests are numbered by the browser: {@code seq} counts within one load of the
 * component ({@code loadId}, a random text per load), so no clock decides which is newest. A
 * request of another load starts a new count. A request replaced by a newer one of its stream,
 * or past its deadline, leaves the read queue without reading.
 *
 * <p>Export pages, notes and alarms are read on the same queue ({@link #queued}), each answered
 * when read or as timed out at its deadline.
 */
public final class HistoryRequests {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".History");

    /**
     * Deadline of one history or bars request: after the platform's own wait for one read
     * ({@link HistoryService#TIMEOUT_S}), before the browser gives the request up.
     */
    public static final long REQUEST_TIMEOUT_MS = 120_000;
    /** Most points a pen sends raw, whatever the browser asks. */
    public static final int MAX_RAW_LIMIT = 30_000;
    /** Most slices of an aggregated pen. */
    public static final int MAX_BUCKETS = 5_000;
    /** Most bars of one pen in one read. */
    public static final int MAX_BARS = 5000;
    /**
     * Most bars of one bars answer, over all its pens (each bar four numbers): 40 pens of 5,000
     * bars. A pen past it, in the order asked, is refused with why and not read, so one answer
     * stays a few MB however many bar pens a chart has.
     */
    public static final int MAX_ANSWER_BARS = 200_000;

    /**
     * What a configuration lets a chart read; {@code maxRangeDays} null: no limit. With the session's
     * security levels at the moment the rules were resolved ({@code clearance}): each tag read is
     * also one those levels may read (see {@link TagAccess}).
     */
    public record Rules(PathRules paths, long maxRangeMillis, Integer maxRangeDays, int maxPens, long exportLimit,
            Clearance clearance) {
        /** The configuration's rules alone, under no security levels until {@link #under} names the session's. */
        public Rules(PathRules paths, long maxRangeMillis, Integer maxRangeDays, int maxPens, long exportLimit) {
            this(paths, maxRangeMillis, maxRangeDays, maxPens, exportLimit, Clearance.NONE);
        }

        /** These rules for a session holding {@code clearance} now. */
        public Rules under(Clearance clearance) {
            return new Rules(paths, maxRangeMillis, maxRangeDays, maxPens, exportLimit, clearance);
        }
    }

    /** What the chart may read now, and what its tags say. */
    public interface Access {
        /**
         * The rules in force now, resolved afresh on every call (the component's selection, the
         * configuration as it is now); a {@link SecurityException} when the configuration is gone
         * or the component switched to another one.
         */
        Rules rules();

        /**
         * The tag's historian, read from the tag now (the read resolves it afresh, too), waited for
         * at most until {@code deadline}: past it a {@link java.util.concurrent.TimeoutException}.
         */
        String historian(TagRef tag, long deadline) throws Exception;

        /**
         * The historians of these tags, read from the tags now, by lower-case full path; one read
         * for all of them where the tags allow, given up at {@code deadline}.
         */
        default Map<String, String> historians(List<TagRef> tags, long deadline) throws Exception {
            Map<String, String> out = new java.util.HashMap<>();
            for (TagRef t : tags) {
                if (System.currentTimeMillis() >= deadline) {
                    throw new HistoryService.TimedOut();
                }
                out.put(key(t), historian(t, deadline));
            }
            return out;
        }

        /**
         * Of these tags, the ones {@code clearance} may not read by their own read permissions, by
         * lower-case full path, read from the tags now by {@code deadline} (see {@link TagAccess#unreadable}).
         */
        Set<String> unreadable(List<TagRef> tags, Clearance clearance, long deadline) throws Exception;

        /** Whether the tag's own data type is discrete (never averaged); false when not read by {@code deadline}. */
        boolean discrete(TagRef tag, long deadline);

        /**
         * What is known of this historian's aggregates, by its type (see {@link HistorianType}):
         * {@link HistorianType#UNKNOWN} when that is not known.
         */
        default HistorianType historianType(String historian) {
            return HistorianType.UNKNOWN;
        }

        /**
         * The longest time between the tag's stored values that is no gap (see {@link Gaps}); 0: none,
         * or not read by {@code deadline}.
         */
        long gapAfter(TagRef tag, long deadline);
    }

    /** Where the pens' answers go: a history pen as its own event, as soon as it is read. */
    public interface Sink {
        void series(String loadId, long seq, String key, JsonObject series);
    }

    /** Reads of one pen through the platform, given up when {@code cancelled} says so, ending at {@code deadline}. */
    public interface Historians {
        HistoryService reader(BooleanSupplier cancelled, long deadline);
    }

    public record Pen(String key, String path, boolean discrete) {}

    public record BarPen(String key, String path, int every, String unit, String value) {}

    private final Historians historians;
    private final long timeoutMs;
    private final ReadQueue reads;
    private final ScheduledExecutorService timer;
    private final BooleanSupplier stopped;
    private final Sink sink;
    /** The newest history request of a stream: its load and number. */
    private record Mark(String loadId, long seq) {}

    /** Newest history request per stream (the chart, each of its comparisons): older ones are given up. */
    private final Map<String, AtomicReference<Mark>> latest = new ConcurrentHashMap<>();
    /** The load of the component the newest request came from. */
    private volatile String loadId = "";

    public HistoryRequests(Historians historians, ReadQueue reads, ScheduledExecutorService timer,
            BooleanSupplier stopped, Sink sink) {
        this(historians, reads, timer, stopped, sink, REQUEST_TIMEOUT_MS);
    }

    /** As above, with a deadline of its own (tests). */
    public HistoryRequests(Historians historians, ReadQueue reads, ScheduledExecutorService timer, BooleanSupplier stopped,
            Sink sink, long timeoutMs) {
        this.timeoutMs = timeoutMs;
        this.historians = historians;
        this.reads = reads;
        this.timer = timer;
        this.stopped = stopped;
        this.sink = sink;
    }

    /** The stream a history request belongs to: "compare0" to "compare3" (or "compare"), else the chart's own. */
    public static String stream(String requested) {
        return requested != null && requested.matches("compare[0-3]?") ? requested : "chart";
    }

    /**
     * The stream of a bars request, beside the history streams: the browser names the chart's own
     * bars "bars" and a comparison's "compare0bars" to "compare3bars" (the history stream's name
     * is also taken), so a comparison's bars never replace the chart's.
     */
    static String barStream(String requested) {
        String s = requested != null && requested.endsWith("bars") ? requested.substring(0, requested.length() - 4) : requested;
        return "bars:" + stream(s);
    }

    /**
     * A history request arrived (before it waits for anything): older ones of its stream are
     * given up, and their reads still waiting leave the queue. A request of another load of the
     * component ({@code loadId}) starts a new count, and every request of the load before is
     * given up, bars included.
     */
    public void arrived(String loadId, String stream, long seq) {
        mark(loadId, stream(stream), seq);
    }

    /** A bars request arrived: as {@link #arrived} for history, on the bars stream of that name. */
    public void barsArrived(String loadId, String stream, long seq) {
        mark(loadId, barStream(stream), seq);
    }

    private void mark(String loadId, String key, long seq) {
        String load = loadId == null ? "" : loadId;
        synchronized (latest) {
            if (!load.equals(this.loadId)) {
                this.loadId = load;
                latest.values().forEach(m -> m.set(new Mark(load, 0)));
            }
            newest(key).accumulateAndGet(new Mark(load, seq),
                (a, b) -> !a.loadId().equals(b.loadId()) || b.seq() > a.seq() ? b : a);
        }
        reads.purge();
    }

    private AtomicReference<Mark> newest(String key) {
        return latest.computeIfAbsent(key, k -> new AtomicReference<>(new Mark(loadId, 0)));
    }

    /** Whether a request of this load and number was replaced by a newer one of its stream. */
    private static boolean replaced(AtomicReference<Mark> newest, String loadId, long seq) {
        Mark m = newest.get();
        String load = loadId == null ? "" : loadId;
        return !m.loadId().equals(load) || (seq > 0 && seq < m.seq());
    }

    // ----- checks -----

    public static void checkRange(Rules rules, long start, long end) {
        if (start <= 0 || end <= start) {
            throw new Errors.Invalid("The time range is not valid.");
        }
        // (Subtracted, not added: with no limit the maximum is Long.MAX_VALUE, which would wrap.)
        if (end - start - 60_000 > rules.maxRangeMillis()) {
            throw new Errors.Invalid("The time range is longer than the " + rules.maxRangeDays()
                + " days this chart allows.");
        }
    }

    public static void checkPens(Rules rules, int pens) {
        if (pens > rules.maxPens()) {
            throw new Errors.Invalid("A chart here has at most " + rules.maxPens() + " pens.");
        }
    }

    /**
     * A tag the rules allowed, with the historian it was found on when that was read (null when the
     * rules named no historians, so it was not read) and the session's security levels it was found
     * readable under: what {@link #stillAllowed} checks again.
     */
    public record Allowed(TagRef tag, String historian, Clearance clearance) {}

    /**
     * A pen path the rules allow, readable under the session's security levels, with the historian
     * found (each read by {@code deadline}), or a {@link SecurityException} saying why not.
     */
    public static Allowed allowedTag(Access access, Rules rules, String path, long deadline) throws Exception {
        TagRef tag = inside(rules, path);
        readable(access, rules, List.of(tag), deadline);
        if (rules.paths().historians().isEmpty()) {
            return new Allowed(tag, null, rules.clearance());
        }
        // Read from the tag now, not a cache: the history read resolves the tag's historian
        // afresh, so the check must see what it uses.
        String historian = access.historian(tag, deadline);
        if (!rules.paths().allowsHistorian(historian)) {
            throw new SecurityException("This tag's historian is not allowed here: " + path);
        }
        return new Allowed(tag, historian, rules.clearance());
    }

    /** Every one of these tags may be read under the rules' security levels (one tag read), else the first refused says so. */
    private static void readable(Access access, Rules rules, List<TagRef> tags, long deadline) throws Exception {
        Set<String> refused = access.unreadable(tags, rules.clearance(), deadline);
        for (TagRef t : tags) {
            if (refused.contains(key(t))) {
                throw new SecurityException(TagAccess.refusal(t.full()));
            }
        }
    }

    /**
     * As {@link #allowedTag} for every path, their historians read together (one tag read where the
     * tags allow) and given up at {@code deadline}; the first one refused says why.
     */
    public static List<Allowed> allowedTags(Access access, Rules rules, List<String> paths, long deadline)
            throws Exception {
        List<TagRef> tags = new ArrayList<>();
        for (String p : paths) {
            tags.add(inside(rules, p));
        }
        readable(access, rules, tags, deadline);
        List<Allowed> out = new ArrayList<>();
        if (rules.paths().historians().isEmpty()) {
            tags.forEach(t -> out.add(new Allowed(t, null, rules.clearance())));
            return out;
        }
        Map<String, String> historians = access.historians(tags, deadline);
        for (TagRef t : tags) {
            String h = historians.get(key(t));
            if (!rules.paths().allowsHistorian(h)) {
                throw new SecurityException("This tag's historian is not allowed here: " + t.full());
            }
            out.add(new Allowed(t, h, rules.clearance()));
        }
        return out;
    }

    private static TagRef inside(Rules rules, String path) {
        return rules.paths().allowedTag(path)
            .orElseThrow(() -> new SecurityException("This tag is outside the tags this chart may use: " + path));
    }

    static String key(TagRef t) {
        return t.full().toLowerCase(java.util.Locale.ROOT);
    }

    /**
     * The last check, against the rules resolved just now: the tag is still inside the roots, the
     * historian its data came from is still allowed, and the session holds the security levels the
     * tag was found readable under. Reads nothing, so nothing waits between it and the send or
     * write it guards. A tag whose historian was not read (none were named when it was checked) is
     * refused once historians are named.
     */
    public static void stillAllowed(Rules now, Allowed a) {
        String path = a.tag().full();
        if (!now.clearance().equals(a.clearance())) {
            throw new SecurityException("Your security levels changed while this was read, so it is not shown: " + path);
        }
        if (!now.paths().allowsTag(a.tag())) {
            throw new SecurityException("This tag is outside the tags this chart may use: " + path);
        }
        if (!now.paths().historians().isEmpty()
                && (a.historian() == null || !now.paths().allowsHistorian(a.historian()))) {
            throw new SecurityException("This tag's historian is not allowed here: " + path);
        }
    }

    /**
     * After a read: the tag checked again against the rules in force now and its historian read
     * again. The read stays pinned to the historian it was allowed on ({@code before}): when the
     * tag's historian changed while it ran (the tag was moved to another one), its data may have
     * come from either, so it is refused ({@link Moved}) and not sent. Returns what the final check
     * before the send holds: the tag and the historian it was read from. Its historian is read by
     * {@code deadline}.
     */
    public static Allowed afterRead(Access access, long start, long end, Allowed before, long deadline) throws Exception {
        Rules now = access.rules();
        checkRange(now, start, end);
        return pinned(before, allowedTag(access, now, before.tag().full(), deadline));
    }

    /**
     * The tag as allowed before a read, once its historian was read again after it ({@code after}):
     * the same historian, else {@link Moved}. A historian not read before (none were named then)
     * stays unread, so the final check refuses it once historians are named.
     */
    public static Allowed pinned(Allowed before, Allowed after) {
        if (before.historian() != null && after.historian() != null
                && !before.historian().equalsIgnoreCase(after.historian())) {
            throw new Moved(before.tag().full());
        }
        return before;
    }

    /** The tag's historian changed while it was read: what was read is not sent, the chart is told to read it again. */
    public static final class Moved extends Errors.Told {
        public Moved(String path) {
            super("The historian of " + path + " changed while it was read, so its data is not shown. Read it again.");
        }
    }

    /** A pen's read: its answer, the tag and the historian it was read from, and for bars the periods read. */
    record Result(JsonObject json, Allowed tag, long[] edges) {
        static Result of(JsonObject error) {
            return new Result(error, null, null);
        }
    }

    /**
     * Right before a pen's data goes out (sent on its own, or put into an answer of several pens):
     * the rules resolved now still allow its range, its tag, the historian its data came from and,
     * for bars, the whole periods read; else the error says why, and the data stays here. An
     * error goes out as it is.
     */
    static JsonObject publishable(Access access, long start, long end, Result r) {
        if (r.json().has("error") || r.tag() == null) {
            return r.json();
        }
        try {
            Rules now = access.rules();
            checkRange(now, start, end);
            stillAllowed(now, r.tag());
            if (r.edges() != null) {
                checkBarRead(now, r.edges());
            }
            return r.json();
        } catch (Exception e) {
            return errorOf(e);
        }
    }

    /**
     * The read of a bar pen, the whole periods at both ends included: at most one period beyond
     * each end of the range (a bar is never a part of its period), and the whole read no longer
     * than the configuration allows.
     */
    public static void checkBarRead(Rules rules, long[] edges) {
        long from = edges[0];
        long to = edges[edges.length - 1];
        if (to - from - 60_000 > rules.maxRangeMillis()) {
            throw new Errors.Invalid("Bars read whole periods, here from "
                + java.time.Instant.ofEpochMilli(from) + " to " + java.time.Instant.ofEpochMilli(to)
                + ": longer than the " + rules.maxRangeDays() + " days this chart allows. Pick a shorter period per bar.");
        }
    }

    // ----- history -----

    /**
     * History of the pens over [start, end]: each pen goes to the sink as soon as it is read (an
     * error series when it cannot be, never silence); the answer says how many pens timed out.
     */
    public CompletableFuture<JsonObject> history(Access access, String loadId, long seq, String stream, long start,
            long end, int rawLimit, int buckets, List<Pen> pens) {
        Rules rules = access.rules();
        checkPens(rules, pens.size());
        // Never past the gateway's own now: a browser clock that runs ahead would otherwise
        // read empty slices beyond the last stored value.
        long until = Math.min(end, Math.max(start + 1, System.currentTimeMillis()));
        checkRange(rules, start, until);
        int raw = Math.max(100, Math.min(MAX_RAW_LIMIT, rawLimit));
        int slices = Math.max(10, Math.min(MAX_BUCKETS, buckets));
        AtomicReference<Mark> newest = newest(stream(stream));
        // Given up once a newer read of this stream comes, or the chart shuts down: a read not
        // started leaves the queue, one under way drains and drops its rows.
        BooleanSupplier superseded = () -> stopped.getAsBoolean() || replaced(newest, loadId, seq);
        long deadline = System.currentTimeMillis() + timeoutMs;
        BooleanSupplier gone = () -> superseded.getAsBoolean() || System.currentTimeMillis() >= deadline;
        AtomicInteger timedOut = new AtomicInteger();
        List<Answer> answers = new ArrayList<>();
        for (Pen pen : pens) {
            Answer a = new Answer(r -> {
                if (!stopped.getAsBoolean()) {
                    sink.series(loadId, seq, pen.key(), publishable(access, start, until, r));
                }
            });
            answers.add(a);
            reads.submit(() -> a.give(readPen(access, pen, start, until, raw, slices, superseded, deadline)),
                () -> a.give(error("busy", "The gateway is busy. Try again in a moment.")), gone,
                () -> {
                    if (superseded.getAsBoolean()) {
                        a.give(error("stale", "A newer request replaced this one."));
                    } else {
                        a.give(error("timeout", "The historian did not answer in time."), timedOut::incrementAndGet);
                    }
                }, deadline);
        }
        return whenAnswered(answers, deadline, timedOut).thenApply(v -> {
            JsonObject out = new JsonObject();
            out.addProperty("loadId", loadId == null ? "" : loadId);
            out.addProperty("seq", seq);
            out.addProperty("pens", pens.size());
            out.addProperty("timedOut", timedOut.get());
            return out;
        });
    }

    private Result readPen(Access access, Pen pen, long start, long end, int rawLimit, int buckets, BooleanSupplier superseded,
            long deadline) {
        if (superseded.getAsBoolean()) {
            return Result.of(error("stale", "A newer request replaced this one."));
        }
        try {
            if (System.currentTimeMillis() >= deadline) {
                throw new HistoryService.TimedOut();
            }
            // Checked against the configuration as it is when the read starts (it may have
            // changed while the read waited), and again before the data goes out.
            Rules now = access.rules();
            checkRange(now, start, end);
            // (Every tag read here, its historian, data type and store rate, waits until the deadline at most.)
            Allowed before = allowedTag(access, now, pen.path(), deadline);
            TagRef tag = before.tag();
            HistoryService history = historians.reader(superseded, deadline);
            // (Its share of good per slice read on its historian's own scale.)
            String historian = before.historian() != null ? before.historian() : access.historian(tag, deadline);
            JsonObject series = history.query(tag, start, end, rawLimit, buckets,
                pen.discrete() || access.discrete(tag, deadline), access.gapAfter(tag, deadline),
                historian == null ? HistorianType.UNKNOWN : access.historianType(historian)).toJson();
            return new Result(series, afterRead(access, start, end, before, deadline), null);
        } catch (Exception e) {
            return Result.of(errorOf(e));
        }
    }

    // ----- bars -----

    /**
     * Pens shown as one bar per period (see {@link Periods}, {@link PeriodBars}), on the chart's
     * time zone. Checked as history is; answered together, at most {@link #MAX_ANSWER_BARS} bars in
     * all (a pen past it refused with why, unread), each pen checked again as the answer is put
     * together. Numbered as history is ({@code loadId}, {@code seq}
     * within a {@code stream} of bars): a newer request of the stream gives this one up, its reads
     * still waiting leave the queue. A request without a {@code loadId} is never replaced.
     */
    public CompletableFuture<JsonObject> bars(Access access, String loadId, long seq, String stream, long start,
            long end, String timeZone, List<BarPen> pens) {
        Rules rules = access.rules();
        checkPens(rules, pens.size());
        long until = Math.min(end, Math.max(start + 1, System.currentTimeMillis()));
        checkRange(rules, start, until);
        ZoneId zone;
        try {
            zone = ZoneId.of(timeZone);
        } catch (Exception e) {
            throw new Errors.Invalid("Unknown time zone: " + timeZone);
        }
        String load = loadId == null ? "" : loadId;
        AtomicReference<Mark> newest = load.isEmpty() ? null : newest(barStream(stream));
        BooleanSupplier superseded = () -> stopped.getAsBoolean() || (newest != null && replaced(newest, load, seq));
        long deadline = System.currentTimeMillis() + timeoutMs;
        Map<String, Result> series = new java.util.LinkedHashMap<>();
        List<Answer> answers = new ArrayList<>();
        long inAnswer = 0;
        for (BarPen pen : pens) {
            Answer a = new Answer(r -> {
                synchronized (series) {
                    series.put(pen.key(), r);
                }
            });
            answers.add(a);
            inAnswer += barCount(pen, start, until, zone);
            if (inAnswer > MAX_ANSWER_BARS) {
                a.give(error("bars", "The bar pens of this chart would make more than " + MAX_ANSWER_BARS
                    + " bars in one answer: pick a longer period per bar, a shorter range or fewer bar pens."));
                continue;
            }
            reads.submit(() -> a.give(readBars(access, pen, start, until, zone, superseded, deadline)),
                () -> a.give(error("busy", "The gateway is busy. Try again in a moment.")),
                () -> superseded.getAsBoolean() || System.currentTimeMillis() >= deadline,
                () -> a.give(superseded.getAsBoolean() ? error("stale", "A newer request replaced this one.")
                    : error("timeout", "The historian did not answer in time.")), deadline);
        }
        return whenAnswered(answers, deadline, new AtomicInteger()).thenApply(v -> {
            JsonObject out = new JsonObject();
            out.addProperty("loadId", load);
            out.addProperty("seq", seq);
            JsonObject all = new JsonObject();
            synchronized (series) {
                // (A pen read early may wait here for the others while the configuration changes:
                // each is checked now, its historian and whole periods included.)
                for (BarPen pen : pens) {
                    Result r = series.get(pen.key());
                    if (r != null) {
                        all.add(pen.key(), publishable(access, start, until, r));
                    }
                }
            }
            out.add("pens", all);
            return out;
        });
    }

    /** How many bars a pen asks for over the range (0 when its period is not one to read: refused when read). */
    static long barCount(BarPen pen, long start, long end, ZoneId zone) {
        try {
            return Periods.edges(start, end, zone, pen.every(), Periods.Unit.parse(pen.unit()), MAX_BARS).length - 1;
        } catch (RuntimeException e) {
            return 0;
        }
    }

    private Result readBars(Access access, BarPen pen, long start, long end, ZoneId zone, BooleanSupplier superseded,
            long deadline) {
        try {
            if (superseded.getAsBoolean()) {
                throw new HistoryService.Superseded();
            }
            if (System.currentTimeMillis() >= deadline) {
                throw new HistoryService.TimedOut();
            }
            Periods.Unit unit;
            PeriodBars.Value value;
            try {
                unit = Periods.Unit.parse(pen.unit());
                value = PeriodBars.Value.parse(pen.value());
            } catch (Errors.Invalid e) {
                throw new Errors.Invalid("Unknown bar period or value: " + pen.unit() + ", " + pen.value());
            }
            Rules now = access.rules();
            checkRange(now, start, end);
            Allowed before = allowedTag(access, now, pen.path(), deadline);
            TagRef tag = before.tag();
            long[] edges = Periods.edges(start, end, zone, pen.every(), unit, MAX_BARS);
            checkBarRead(now, edges);
            // (Above the budget its aggregates, in slices its rollups fit.)
            String historian = before.historian() != null ? before.historian() : access.historian(tag, deadline);
            HistorianType type = historian == null ? HistorianType.UNKNOWN : access.historianType(historian);
            JsonObject series = new BarReader(historians.reader(superseded, deadline), type).bars(tag, edges, value);
            Allowed after = afterRead(access, start, end, before, deadline);
            checkBarRead(access.rules(), edges);
            return new Result(series, after, edges);
        } catch (Errors.Invalid e) {
            return Result.of(error("bars", e.getMessage()));
        } catch (Exception e) {
            return Result.of(errorOf(e));
        }
    }

    // ----- export pages, notes, alarms -----

    /** One read on the queue: given up when {@code cancelled} says so, ending at {@code deadline}. */
    public interface Read {
        JsonObject read(BooleanSupplier cancelled, long deadline) throws Exception;
    }

    /**
     * A read on the session's queue, answered when read or at its deadline
     * ({@link #REQUEST_TIMEOUT_MS}) as timed out, whichever comes first: never later. One still
     * waiting at the deadline leaves the queue unread. What it read goes out only while the
     * configuration still allows the chart to read ({@link Access#rules}, asked again at the end).
     */
    public CompletableFuture<JsonObject> queued(Access access, Read read) {
        long deadline = System.currentTimeMillis() + timeoutMs;
        CompletableFuture<JsonObject> out = new CompletableFuture<>();
        BooleanSupplier cancelled = () -> stopped.getAsBoolean() || out.isDone();
        reads.submit(() -> {
            if (cancelled.getAsBoolean()) {
                return;
            }
            try {
                if (System.currentTimeMillis() >= deadline) {
                    throw new HistoryService.TimedOut();
                }
                JsonObject o = read.read(cancelled, deadline);
                access.rules();
                out.complete(o);
            } catch (Exception e) {
                out.completeExceptionally(e);
            }
        }, () -> out.completeExceptionally(new java.util.concurrent.RejectedExecutionException("busy")),
            () -> cancelled.getAsBoolean() || System.currentTimeMillis() >= deadline,
            () -> out.completeExceptionally(stopped.getAsBoolean() ? new HistoryService.Superseded()
                : new HistoryService.TimedOut()), deadline);
        ScheduledFuture<?> at = timer.schedule(() -> {
            out.completeExceptionally(new HistoryService.TimedOut());
            reads.purge();
        }, Math.max(1, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
        out.whenComplete((v, e) -> at.cancel(false));
        return out;
    }

    // ----- answers -----

    /** One pen's answer, given once: the read's, or the timeout's at the deadline, whichever is first. */
    private static final class Answer {
        private final java.util.function.Consumer<Result> out;
        private final AtomicBoolean given = new AtomicBoolean();
        final CompletableFuture<Void> done = new CompletableFuture<>();

        Answer(java.util.function.Consumer<Result> out) {
            this.out = out;
        }

        void give(JsonObject error) {
            give(Result.of(error));
        }

        void give(Result r) {
            give(r, () -> { });
        }

        void give(JsonObject error, Runnable first) {
            give(Result.of(error), first);
        }

        /** {@code first} runs before the answer counts as given (and the request may end). */
        void give(Result r, Runnable first) {
            if (!given.compareAndSet(false, true)) {
                return;
            }
            try {
                first.run();
                out.accept(r);
            } finally {
                done.complete(null);
            }
        }
    }

    /** Done when every pen has answered; at the deadline, the pens still out answer as timed out. */
    private CompletableFuture<Void> whenAnswered(List<Answer> answers, long deadline, AtomicInteger timedOut) {
        CompletableFuture<Void> all = CompletableFuture.allOf(answers.stream().map(a -> a.done)
            .toArray(CompletableFuture[]::new));
        if (all.isDone()) {
            return all;
        }
        ScheduledFuture<?> at = timer.schedule(() -> {
            for (Answer a : answers) {
                a.give(error("timeout", "The historian did not answer in time."), timedOut::incrementAndGet);
            }
            // (Its reads still waiting leave the queue.)
            reads.purge();
        }, Math.max(1, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
        all.whenComplete((v, e) -> at.cancel(false));
        return all;
    }

    /** A pen's error as the browser reads it. */
    public static JsonObject error(String code, String message) {
        return Errors.error(code, message);
    }

    /**
     * A pen's failure as the browser reads it: the module's own refusals as they are, any other
     * exception (a historian's) as a plain message, logged in full under a reference.
     */
    static JsonObject errorOf(Exception e) {
        if (e instanceof HistoryService.Superseded) {
            return error("stale", e.getMessage());
        }
        if (e instanceof HistoryService.TimedOut) {
            return error("timeout", e.getMessage());
        }
        if (e instanceof java.util.concurrent.TimeoutException) {
            // (A tag read that did not end by the request's deadline.)
            return error("timeout", "The tag provider did not answer in time.");
        }
        if (e instanceof SecurityException) {
            return error("forbidden", e.getMessage());
        }
        if (e instanceof HistoryService.Busy) {
            return error("busy", e.getMessage());
        }
        if (e instanceof Errors.Told) {
            return error("error", Errors.messageOf(e));
        }
        return error("error", Errors.logged(log, "The historian read failed", e));
    }
}
