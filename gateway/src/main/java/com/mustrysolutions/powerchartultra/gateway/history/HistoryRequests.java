package com.mustrysolutions.powerchartultra.gateway.history;

import static com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.afterRead;
import static com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.allowedTag;
import static com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.checkBarRead;
import static com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.checkPens;
import static com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.checkRange;
import static com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.stillAllowed;

import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Access;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The history and bars requests of one chart, from the moment they arrive until every pen is
 * answered: no request thread waits for a historian. Each pen is its own read on the session's
 * {@link ReadQueue}; the request ends when every pen has answered or at its deadline
 * ({@link #REQUEST_TIMEOUT_MS} after it arrived, stamped then), whichever comes first, and a pen not answered by then is sent
 * as timed out (once; what it still reads is dropped). No read starts after the deadline.
 *
 * <p>What the chart may read follows {@link ReadAuthorization}: asked for every pen before its
 * read, after it (its read permissions and its historian read again: a read whose tag moved to
 * another historian meanwhile is not sent, {@link ReadAuthorization.Moved}), and once more right
 * before its data goes out: the rules in force at that moment, against the tag, the levels its
 * permissions were last read under, the historian it was allowed on and read from, and the range
 * actually read (a bar's whole edge periods included), with nothing waiting between that check
 * and the send. A history pen goes out right after its own read. A bars answer waits for all its
 * pens, so once they are in, the tags of the pens read are read again in one bounded pass under
 * the session's levels then ({@link ReadAuthorization#recheck}) before that check. So a
 * configuration or a tag's read permissions changed while the read ran or the answer waited for
 * other pens (a browse root removed, a historian no longer allowed, a shorter range, the
 * configuration disabled, the component switched to another configuration, a role lost) keeps
 * what it no longer allows from being sent.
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

    /** Where the pens' answers go: a history pen as its own event, as soon as it is read. */
    public interface Sink {
        void series(String loadId, long seq, String key, JsonObject series);
    }

    /** Reads of one pen through the platform, given up when {@code cancelled} says so, ending at {@code deadline}. */
    public interface Historians {
        HistoryService reader(BooleanSupplier cancelled, long deadline);
    }

    /**
     * A history pen; {@code wasAggregated}: the browser's last read of it was aggregated over a range no
     * longer than this one, which allows no more raw points than that read did (a guess that spares a
     * count, see {@link HistoryService#likelyMore}); {@code noQuick}: the browser draws no provisional slices
     * of it (its own line of this range is on screen already, or none would be drawn: a hidden pen, such as
     * a calculation's hidden input), so none are read or sent for it.
     */
    public record Pen(String key, String path, boolean discrete, boolean wasAggregated, boolean noQuick) {
        public Pen(String key, String path, boolean discrete) {
            this(key, path, discrete, false, false);
        }

        public Pen(String key, String path, boolean discrete, boolean wasAggregated) {
            this(key, path, discrete, wasAggregated, false);
        }
    }

    public record BarPen(String key, String path, int every, String unit, String value) {}

    private final Historians historians;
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
        this.historians = historians;
        this.reads = reads;
        this.timer = timer;
        this.stopped = stopped;
        this.sink = sink;
    }

    /**
     * The stream a history request belongs to: "compare0" to "compare19" (or "compare"), else the chart's
     * own. A comparison's earlier period, or one period of a condition (Chain View and Capsule Time
     * read each of at most 20 on its own), is read on a stream of its own.
     */
    public static String stream(String requested) {
        return requested != null && requested.matches("compare(?:1?[0-9])?") ? requested : "chart";
    }

    /**
     * The stream of a bars request, beside the history streams: the browser names the chart's own
     * bars "bars" and a comparison's "compare0bars" to "compare3bars" (the history stream's name
     * is also taken), so a comparison's bars never replace the chart's.
     */
    static String barStream(String requested) {
        // (Only the four comparisons have bars: a capsule of Chain View or Capsule Time draws none.)
        String s = requested != null && requested.endsWith("bars") ? requested.substring(0, requested.length() - 4) : requested;
        return "bars:" + (s != null && s.matches("compare[0-3]?") ? s : "chart");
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

    // ----- history -----

    /**
     * History of the pens over [start, end]: each pen goes to the sink as soon as it is read (an
     * error series when it cannot be, never silence); the answer says how many pens timed out.
     * {@code deadline} is the request's own, stamped when it arrived ({@link #REQUEST_TIMEOUT_MS}
     * after), so its wait for the session's queue counts too.
     */
    public CompletableFuture<JsonObject> history(Access access, String loadId, long seq, String stream, long start,
            long end, int rawLimit, int buckets, List<Pen> pens, long deadline) {
        return history(access, loadId, seq, stream, start, end, rawLimit, buckets, pens, deadline, false);
    }

    /**
     * As {@link #history(Access, String, long, String, long, long, int, int, List, long)}; {@code provisional}:
     * a pen whose line is read aggregated is first sent provisional, {@code "provisional": true}, once
     * its quick slices are read (see {@link HistoryService#provisional}), checked as any series right
     * before it goes, and never after the pen's own answer; that answer follows as always.
     */
    public CompletableFuture<JsonObject> history(Access access, String loadId, long seq, String stream, long start,
            long end, int rawLimit, int buckets, List<Pen> pens, long deadline, boolean provisional) {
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
            // (Only on the chart's own stream, and not for a pen whose own line of the range the browser shows already.)
            Consumer<Result> early = !provisional || !"chart".equals(stream(stream)) || pen.noQuick() ? null : r -> {
                if (superseded.getAsBoolean() || stopped.getAsBoolean() || System.currentTimeMillis() >= deadline) {
                    return;
                }
                JsonObject json = publishable(access, start, until, r);
                if (json.has("error")) {
                    // (Refused at the last check, as its own data would be: not read further.)
                    throw new Refused(json);
                }
                a.offer(() -> sink.series(loadId, seq, pen.key(), json));
            };
            reads.submit(() -> a.give(readPen(access, pen, start, until, raw, slices, superseded, deadline, early)),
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

    /**
     * The historian whose aggregates a read plans by: the one the tag was allowed on, else (none
     * named in the configuration) read from the tag, empty when its provider cannot say a moment.
     */
    private static String historianOf(Access access, Allowed before, long deadline) throws Exception {
        if (before.historian() != null) {
            return before.historian();
        }
        try {
            return access.historian(before.tag(), deadline);
        } catch (Errors.Undecided e) {
            return "";
        }
    }

    private Result readPen(Access access, Pen pen, long start, long end, int rawLimit, int buckets, BooleanSupplier superseded,
            long deadline, Consumer<Result> early) {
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
            String historian = historianOf(access, before, deadline);
            boolean discrete = pen.discrete() || access.discrete(tag, deadline);
            long gapAfter = access.gapAfter(tag, deadline);
            HistorianType type = historian == null ? HistorianType.UNKNOWN : access.historianType(historian);
            if (early != null) {
                // (Its tag read again after the provisional read too, as after any read: its data goes
                // out only from the historian it was allowed on.)
                history.provisional(s -> {
                    Allowed again;
                    try {
                        again = afterRead(access, start, end, before, deadline);
                    } catch (HistoryService.TimedOut | java.util.concurrent.TimeoutException e) {
                        // (Its tag, its permissions or its historian, not read again in time, though the request
                        // has time left: the slices are left out, and the rest of the read goes on to its own checks.)
                        if (System.currentTimeMillis() < deadline) {
                            return;
                        }
                        throw e instanceof HistoryService.TimedOut t ? t : new HistoryService.TimedOut();
                    } catch (HistoryService.Stop e) {
                        throw e;
                    } catch (Errors.Undecided e) {
                        // (Its provider could not say a moment, a remote one down: the slices are left out, and
                        // the rest of the read goes on to its own checks, which refuse it if that lasts.)
                        return;
                    } catch (Errors.Told | SecurityException e) {
                        // (Refused now, as its own data would be after the rest of its read: not read.)
                        throw new HistoryService.Abandoned(e);
                    } catch (Exception e) {
                        // (A failure of the read again, a provider down a moment: the slices are left out, and the
                        // rest of the read goes on to its own checks, which refuse it if the failure lasts.)
                        return;
                    }
                    JsonObject json = s.toJson();
                    json.addProperty("provisional", true);
                    json.addProperty("queryMs", history.queryMs());
                    early.accept(new Result(json, again, null));
                });
            }
            JsonObject series = history.query(tag, start, end, rawLimit, buckets, discrete, gapAfter, type,
                pen.wasAggregated()).toJson();
            series.addProperty("queryMs", history.queryMs());
            return new Result(series, afterRead(access, start, end, before, deadline), null);
        } catch (HistoryService.Abandoned e) {
            return Result.of(errorOf(e.why()));
        } catch (Refused e) {
            return Result.of(e.answer);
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
            long end, String timeZone, List<BarPen> pens, long deadline) {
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
        Map<String, Result> series = new LinkedHashMap<>();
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
        // Once every pen is in, the tags of those read are read again in one pass under the
        // session's levels then, waited for by no thread, before each is checked as it goes out:
        // by the request's own deadline (5 s at most), so a pass that cannot end by then answers
        // the pens it was for as timed out.
        return whenAnswered(answers, deadline, new AtomicInteger()).thenCompose(v -> {
            List<TagRef> read = new ArrayList<>();
            synchronized (series) {
                for (Result r : series.values()) {
                    if (r.tag() != null && !r.json().has("error")) {
                        read.add(r.tag().tag());
                    }
                }
            }
            return ReadAuthorization.recheck(access, () -> access.rules().clearance(), read,
                Math.min(deadline, System.currentTimeMillis() + ReadAuthorization.CHECK_MS))
                .handle((pass, failed) -> barsAnswer(access, load, seq, start, until, pens, series, pass, failed));
        });
    }

    /**
     * The answer of a bars request, its pens' tags read again ({@code pass}, or why that failed):
     * each pen checked against the rules now as it is put in, nothing read meanwhile.
     */
    private static JsonObject barsAnswer(Access access, String load, long seq, long start, long until,
            List<BarPen> pens, Map<String, Result> series, ReadAuthorization.Pass pass, Throwable failed) {
        JsonObject out = new JsonObject();
        out.addProperty("loadId", load);
        out.addProperty("seq", seq);
        JsonObject all = new JsonObject();
        synchronized (series) {
            for (BarPen pen : pens) {
                Result r = series.get(pen.key());
                if (r == null) {
                    continue;
                }
                if (r.tag() != null && !r.json().has("error")) {
                    try {
                        if (failed != null) {
                            Throwable why = ReadAuthorization.unwrap(failed);
                            throw why instanceof Exception e ? e : new IllegalStateException(why);
                        }
                        r = new Result(r.json(), pass.cleared(r.tag()), r.edges());
                    } catch (Exception e) {
                        all.add(pen.key(), errorOf(e));
                        continue;
                    }
                }
                all.add(pen.key(), publishable(access, start, until, r));
            }
        }
        out.add("pens", all);
        return out;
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
            if (value.numeric() && access.text(tag, deadline)) {
                throw new Errors.Invalid("This tag holds text, so its bars can only count its values: pick Count as "
                    + "the value per bar.");
            }
            // (Above the budget its aggregates, in slices its rollups fit.)
            String historian = historianOf(access, before, deadline);
            HistorianType type = historian == null ? HistorianType.UNKNOWN : access.historianType(historian);
            HistoryService history = historians.reader(superseded, deadline);
            JsonObject series = new BarReader(history, type).bars(tag, edges, value);
            // (The historian's reads alone, as a line's: the browser shows it beside the whole wait.)
            series.addProperty("queryMs", history.queryMs());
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
     * One write on the queue: it hands its acknowledgement to {@code committed} the moment it is made
     * (a note stored, a moved note stored at its new time, a note removed), and returns its final
     * answer when it ends (a move's says whether the note at its old time was removed).
     */
    public interface Write {
        Committed write(BooleanSupplier cancelled, long deadline, Consumer<Committed> committed) throws Exception;
    }

    /**
     * A read on the session's queue, answered when read or at its request's {@code deadline}
     * (stamped when it arrived) as timed out, whichever comes first: never later. One still
     * waiting at the deadline leaves the queue unread. What it read goes out only while the
     * configuration still allows the chart to read ({@link Access#rules}, asked again at the end).
     */
    public CompletableFuture<JsonObject> queued(Access access, long deadline, Read read) {
        return onQueue(deadline, (cancelled, done) -> {
            JsonObject o = read.read(cancelled, deadline);
            access.rules();
            return o;
        }, new AtomicReference<>(), null);
    }

    /**
     * A write on the session's queue, as {@link #queued(Access, long, Read)}: once it has handed its
     * acknowledgement to {@code committed}, that goes out, not a failure, should it fail or its
     * deadline pass before it ends (its final answer when it ends in time). The configuration is not
     * asked again once it was made: a write asks it right before it writes, and its answer carries
     * only what it did, so a note stored is answered as stored, also when the configuration changed
     * or the user signed out meanwhile (asked to store it again, the chart would store a second
     * note). One that started but is not known to be made by its deadline is answered as timed out
     * with {@code late}, which says that it may still be made; one that never started, with the
     * plain timeout.
     */
    public CompletableFuture<Committed> written(long deadline, String late, Write write) {
        AtomicReference<Committed> made = new AtomicReference<>();
        return onQueue(deadline, (cancelled, done) -> write.write(cancelled, deadline, c -> made.compareAndSet(null, c)),
            made, late);
    }

    /** A task on the queue: given up when {@code cancelled} says so. */
    private interface Task<T> {
        T run(BooleanSupplier cancelled, AtomicReference<T> done) throws Exception;
    }

    /**
     * Runs {@code task} on the session's queue, answered by its end or at {@code deadline} as timed
     * out, whichever is first; {@code done}, once set, answers in place of a failure or the timeout.
     * A task that started and has not ended by its deadline times out with {@code late} when given.
     */
    private <T> CompletableFuture<T> onQueue(long deadline, Task<T> task, AtomicReference<T> done, String late) {
        CompletableFuture<T> out = new CompletableFuture<>();
        BooleanSupplier cancelled = () -> stopped.getAsBoolean() || out.isDone();
        AtomicBoolean started = new AtomicBoolean();
        reads.submit(() -> {
            if (cancelled.getAsBoolean()) {
                return;
            }
            try {
                if (System.currentTimeMillis() >= deadline) {
                    throw new HistoryService.TimedOut();
                }
                started.set(true);
                out.complete(task.run(cancelled, done));
            } catch (Exception e) {
                failed(out, done.get(), e);
            }
        }, () -> out.completeExceptionally(new RejectedExecutionException("busy")),
            () -> cancelled.getAsBoolean() || System.currentTimeMillis() >= deadline,
            () -> out.completeExceptionally(stopped.getAsBoolean() ? new HistoryService.Superseded()
                : new HistoryService.TimedOut()), deadline);
        ScheduledFuture<?> at = timer.schedule(() -> {
            failed(out, done.get(), late != null && started.get() ? new HistoryService.TimedOut(late)
                : new HistoryService.TimedOut());
            reads.purge();
        }, Math.max(1, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
        out.whenComplete((v, e) -> at.cancel(false));
        return out;
    }

    /** A queued read or write that failed: the acknowledgement a write gave already, else the failure. */
    private static <T> void failed(CompletableFuture<T> out, T done, Exception e) {
        if (done != null) {
            out.complete(done);
        } else {
            out.completeExceptionally(e);
        }
    }

    // ----- answers -----

    /** One pen's answer, given once: the read's, or the timeout's at the deadline, whichever is first. */
    private static final class Answer {
        /** Nothing given and nothing being sent. */
        private static final Object OPEN = null;
        /** An offer's send under way. */
        private static final Object SENDING = new Object();
        /** The answer given (or handed to the send under way to give after it). */
        private static final Object GIVEN = new Object();

        private final Consumer<Result> out;
        /** OPEN, SENDING, GIVEN, or the answer that waits for the send under way (a Runnable). */
        private final AtomicReference<Object> state = new AtomicReference<>(OPEN);
        final CompletableFuture<Void> done = new CompletableFuture<>();

        Answer(Consumer<Result> out) {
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

        /**
         * {@code first} runs before the answer counts as given (and the request may end). Given while an
         * offer's send is under way, the answer is handed to it and goes out right after it, on that
         * thread: the deadline's thread, which every request shares, never waits.
         */
        void give(Result r, Runnable first) {
            Runnable answer = () -> {
                try {
                    first.run();
                    out.accept(r);
                } finally {
                    done.complete(null);
                }
            };
            while (true) {
                Object s = state.get();
                if (s == OPEN && state.compareAndSet(OPEN, GIVEN)) {
                    answer.run();
                    return;
                }
                if (s == SENDING && state.compareAndSet(SENDING, answer)) {
                    return;
                }
                if (s != OPEN && s != SENDING) {
                    return;
                }
            }
        }

        /**
         * {@code send} runs only while the answer is not given, and before it: an answer given meanwhile
         * goes out once the send is done (its checks are made before, outside), so nothing of a pen goes
         * out after its answer.
         */
        void offer(Runnable send) {
            if (!state.compareAndSet(OPEN, SENDING)) {
                return;
            }
            try {
                send.run();
            } finally {
                if (!state.compareAndSet(SENDING, OPEN)) {
                    ((Runnable) state.getAndSet(GIVEN)).run();
                }
            }
        }
    }

    /** A pen's provisional slices refused at the last check before they go: its read is given up with that answer. */
    private static final class Refused extends HistoryService.Stop {
        final JsonObject answer;

        Refused(JsonObject answer) {
            super("Refused at the last check.");
            this.answer = answer;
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
            try {
                for (Answer a : answers) {
                    // (One pen's answer that cannot go out leaves the others' to go.)
                    try {
                        a.give(error("timeout", "The historian did not answer in time."), timedOut::incrementAndGet);
                    } catch (RuntimeException e) {
                        log.warn("A pen's timeout could not be sent", e);
                    }
                }
            } finally {
                // (Its reads still waiting leave the queue.)
                reads.purge();
            }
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
        if (e instanceof TimeoutException) {
            // (A tag read that did not end by the request's deadline.)
            return error("timeout", "The tag provider did not answer in time.");
        }
        if (e instanceof Errors.Refused) {
            return error("forbidden", e.getMessage());
        }
        if (e instanceof SecurityException) {
            // (The platform's: its text stays in the gateway log.)
            return error("forbidden", Errors.logged(log, "The historian read was refused", e));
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
