package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.ZoneId;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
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

/**
 * The history and bars requests of one chart, from the moment they arrive until every pen is
 * answered: no request thread waits for a historian. Each pen is its own read on the session's
 * {@link ReadQueue}; the request ends when every pen has answered or at its deadline
 * ({@link #REQUEST_TIMEOUT_MS}), whichever comes first, and a pen not answered by then is sent
 * as timed out (once; what it still reads is dropped). No read starts after the deadline.
 *
 * <p>What the chart may read is asked of {@link Access} twice for every pen: before its read,
 * and again before its data goes out, so a configuration that changed while the read ran (a
 * browse root removed, the configuration disabled, the tag moved to another historian, the
 * component switched to another configuration) keeps what it no longer allows from being sent.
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

    /** What a configuration lets a chart read; {@code maxRangeDays} null: no limit. */
    public record Rules(PathRules paths, long maxRangeMillis, Integer maxRangeDays, int maxPens, long exportLimit) {}

    /** What the chart may read now, and what its tags say. */
    public interface Access {
        /** The rules in force now; a {@link SecurityException} when the configuration is gone. */
        Rules rules();

        /** The tag's historian, read from the tag now (the read resolves it afresh, too). */
        String historian(TagRef tag) throws Exception;

        /** Whether the tag's own data type is discrete (never averaged). */
        boolean discrete(TagRef tag);

        /** The longest time between the tag's stored values that is no gap (see {@link Gaps}); 0: none. */
        long gapAfter(TagRef tag);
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
            throw new IllegalArgumentException("The time range is not valid.");
        }
        // (Subtracted, not added: with no limit the maximum is Long.MAX_VALUE, which would wrap.)
        if (end - start - 60_000 > rules.maxRangeMillis()) {
            throw new IllegalArgumentException("The time range is longer than the " + rules.maxRangeDays()
                + " days this chart allows.");
        }
    }

    public static void checkPens(Rules rules, int pens) {
        if (pens > rules.maxPens()) {
            throw new IllegalArgumentException("A chart here has at most " + rules.maxPens() + " pens.");
        }
    }

    /** A pen path the rules allow, its historian included, or a {@link SecurityException} saying why not. */
    public static TagRef checkedTag(Access access, Rules rules, String path) throws Exception {
        PathRules paths = rules.paths();
        TagRef tag = paths.allowedTag(path)
            .orElseThrow(() -> new SecurityException("This tag is outside the tags this chart may use: " + path));
        // Read from the tag now, not a cache: the history read resolves the tag's historian
        // afresh, so the check must see what it uses.
        if (!paths.historians().isEmpty() && !paths.allowsHistorian(access.historian(tag))) {
            throw new SecurityException("This tag's historian is not allowed here: " + path);
        }
        return tag;
    }

    /**
     * Just before data goes out: the configuration in force now still allows the range, the tag
     * and its historian (it may have changed while the read ran).
     */
    public static void recheck(Access access, long start, long end, String path) throws Exception {
        Rules now = access.rules();
        checkRange(now, start, end);
        checkedTag(access, now, path);
    }

    /**
     * As a pen's data goes out (sent on its own, or put into an answer of several pens): the
     * configuration the chart uses now (the same selection, still there) still allows its range
     * and tag; else the error says why, and the data stays here. Its historian was checked right
     * after its read. An error goes out as it is.
     */
    static JsonObject publishable(Access access, long start, long end, String path, JsonObject json) {
        if (json.has("error")) {
            return json;
        }
        try {
            Rules now = access.rules();
            checkRange(now, start, end);
            if (now.paths().allowedTag(path).isEmpty()) {
                throw new SecurityException("This tag is outside the tags this chart may use: " + path);
            }
            return json;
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
            throw new IllegalArgumentException("Bars read whole periods, here from "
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
            Answer a = new Answer(json -> {
                if (!stopped.getAsBoolean()) {
                    sink.series(loadId, seq, pen.key(), publishable(access, start, until, pen.path(), json));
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
                });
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

    private JsonObject readPen(Access access, Pen pen, long start, long end, int rawLimit, int buckets, BooleanSupplier superseded,
            long deadline) {
        if (superseded.getAsBoolean()) {
            return error("stale", "A newer request replaced this one.");
        }
        try {
            if (System.currentTimeMillis() >= deadline) {
                throw new HistoryService.TimedOut();
            }
            // Checked against the configuration as it is when the read starts (it may have
            // changed while the read waited), and again before the data goes out.
            Rules now = access.rules();
            checkRange(now, start, end);
            TagRef tag = checkedTag(access, now, pen.path());
            HistoryService history = historians.reader(superseded, deadline);
            JsonObject series = history.query(tag, start, end, rawLimit, buckets, pen.discrete() || access.discrete(tag),
                access.gapAfter(tag)).toJson();
            recheck(access, start, end, pen.path());
            return series;
        } catch (Exception e) {
            return errorOf(e);
        }
    }

    // ----- bars -----

    /**
     * Pens shown as one bar per period (see {@link Periods}, {@link PeriodBars}), on the chart's
     * time zone. Checked as history is; answered together, the bars being few, each pen checked
     * again as the answer is put together. Numbered as history is ({@code loadId}, {@code seq}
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
            throw new IllegalArgumentException("Unknown time zone: " + timeZone);
        }
        String load = loadId == null ? "" : loadId;
        AtomicReference<Mark> newest = load.isEmpty() ? null : newest(barStream(stream));
        BooleanSupplier superseded = () -> stopped.getAsBoolean() || (newest != null && replaced(newest, load, seq));
        long deadline = System.currentTimeMillis() + timeoutMs;
        Map<String, JsonObject> series = new java.util.LinkedHashMap<>();
        List<Answer> answers = new ArrayList<>();
        for (BarPen pen : pens) {
            Answer a = new Answer(json -> {
                synchronized (series) {
                    series.put(pen.key(), json);
                }
            });
            answers.add(a);
            reads.submit(() -> a.give(readBars(access, pen, start, until, zone, superseded, deadline)),
                () -> a.give(error("busy", "The gateway is busy. Try again in a moment.")),
                () -> superseded.getAsBoolean() || System.currentTimeMillis() >= deadline,
                () -> a.give(superseded.getAsBoolean() ? error("stale", "A newer request replaced this one.")
                    : error("timeout", "The historian did not answer in time.")));
        }
        return whenAnswered(answers, deadline, new AtomicInteger()).thenApply(v -> {
            JsonObject out = new JsonObject();
            out.addProperty("loadId", load);
            out.addProperty("seq", seq);
            JsonObject all = new JsonObject();
            synchronized (series) {
                // (A pen read early may wait here for the others while the configuration changes.)
                for (BarPen pen : pens) {
                    JsonObject json = series.get(pen.key());
                    if (json != null) {
                        all.add(pen.key(), publishable(access, start, until, pen.path(), json.deepCopy()));
                    }
                }
            }
            out.add("pens", all);
            return out;
        });
    }

    private JsonObject readBars(Access access, BarPen pen, long start, long end, ZoneId zone, BooleanSupplier superseded,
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
            } catch (IllegalArgumentException e) {
                throw new IllegalArgumentException("Unknown bar period or value: " + pen.unit() + ", " + pen.value());
            }
            Rules now = access.rules();
            checkRange(now, start, end);
            TagRef tag = checkedTag(access, now, pen.path());
            long[] edges = Periods.edges(start, end, zone, pen.every(), unit, MAX_BARS);
            checkBarRead(now, edges);
            JsonObject series = new BarReader(historians.reader(superseded, deadline)).bars(tag, edges, value);
            recheck(access, start, end, pen.path());
            checkBarRead(access.rules(), edges);
            return series;
        } catch (IllegalArgumentException e) {
            return error("bars", e.getMessage());
        } catch (Exception e) {
            return errorOf(e);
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
                : new HistoryService.TimedOut()));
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
        private final java.util.function.Consumer<JsonObject> out;
        private final AtomicBoolean given = new AtomicBoolean();
        final CompletableFuture<Void> done = new CompletableFuture<>();

        Answer(java.util.function.Consumer<JsonObject> out) {
            this.out = out;
        }

        void give(JsonObject json) {
            give(json, () -> { });
        }

        /** {@code first} runs before the answer counts as given (and the request may end). */
        void give(JsonObject json, Runnable first) {
            if (!given.compareAndSet(false, true)) {
                return;
            }
            try {
                first.run();
                out.accept(json);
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
        if (e instanceof SecurityException) {
            return error("forbidden", e.getMessage());
        }
        if (e instanceof HistoryService.Busy) {
            return error("busy", e.getMessage());
        }
        if (e instanceof Errors.Told || e instanceof IllegalArgumentException) {
            return error("error", Errors.messageOf(e));
        }
        return error("error", Errors.logged(log, "The historian read failed", e));
    }
}
