package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.Instant;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;
import java.util.function.Function;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Access;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The exports of one chart: raw points of every pen over the whole range, page by page. The
 * pens and range are checked when an export starts (the pens' historians read together, all of it
 * by one deadline); the pager keeps each pen's cursor and the historian it was allowed on, and every
 * page is checked again against the configuration in force (tags, historian, range, pens and point
 * budget) before its read and right before it goes out, its tag's historian still the one the
 * export started on; a page is charged against the limit of that last check, and says it
 * ({@code maxPoints}). The browser only asks for the next page.
 *
 * <p>Two budgets: no tag gives more points than the configuration's export limit (a pen in the
 * file, or the input of a calculated one, which has a value at each of its input's timestamps,
 * so a file that fits never trips it), and the points read for one export, whatever pens the
 * file shows, stay within {@link #MAX_READ}. The file's own count (every pen in it, bound and
 * calculated ones too) is the browser's to check.
 *
 * <p>Points with one timestamp are never split across pages without being counted: a page
 * that ends on a timestamp remembers how many of its points it gave, and the next reads those
 * through without keeping them. A page keeps at most {@link #PAGE} points and ends early once its
 * values' text reaches {@link #PAGE_BYTES} (text values by their length, {@link #textSize}), the
 * text of an export's values stays within {@link #MAX_BYTES}, and every row the historian goes
 * through, read again or not, counts towards {@link #MAX_WORK}.
 */
public final class ExportPager {

    /** An export not finished within this time is dropped. */
    public static final long TTL_MS = 30 * 60_000L;
    /** Points read per page of one pen. */
    public static final int PAGE = 20_000;
    /** Exports kept at once; an older abandoned one gives way to a new one. */
    static final int MAX_EXPORTS = 2;
    /** Most points read for one export, of all its tags together (the highest export limit). */
    public static final long MAX_READ = 20_000_000L;
    /**
     * Most rows the historian goes through for one export, every row it reads counted, also
     * those read again (a timestamp with more points than a page is read from its start on every
     * page that goes on from it) or read through past a page's end.
     */
    public static final long MAX_WORK = 3 * MAX_READ;
    /**
     * The text of the values one page keeps, at most (see {@link #textSize}): a page of long text
     * values ends early, so no page holds more than about this much text, whatever its point count.
     */
    public static final long PAGE_BYTES = 8L * 1024 * 1024;
    /** The text of the values of one export, of all its pens together, at most (see {@link #textSize}). */
    public static final long MAX_BYTES = 512L * 1024 * 1024;
    /** What a value that is no text counts towards the text budgets (a number's text is about as long). */
    static final int NUMBER_SIZE = 16;

    /** A text budget in words: whole MiB, else KiB. */
    static String mib(long bytes) {
        return bytes >= 1 << 20 ? (bytes >> 20) + " MiB" : (bytes >> 10) + " KiB";
    }

    /** How much a value counts towards the text budgets: a text by its length, any other value as {@link #NUMBER_SIZE}. */
    static long textSize(Object v) {
        if (v instanceof CharSequence c) {
            return Math.max(NUMBER_SIZE, c.length());
        }
        return NUMBER_SIZE;
    }

    /** One export: its pens' cursors, and the points sent so far. */
    private static final class Export {
        final long start;
        final long end;
        final List<TagRef> tags;
        /** Each pen's tag with the historian it was allowed on when the export started: every page reads from it. */
        final List<ReadAuthorization.Allowed> pinned;
        final long budget;
        final long createdAt;
        /** Points sent so far, of all tags and per tag. */
        long used;
        /** The text of the values sent so far (see {@link #textSize}). */
        long bytes;
        /** Rows the historian went through for this export (see {@link #MAX_WORK}). */
        long work;
        final long[] usedPen;
        final long[] cursor;
        final int[] skip;
        final boolean[] done;
        final boolean[] started;
        /** Per pen, whether a page of it is being read now. */
        final boolean[] reading;
        /** Per pen, the time the last page spanned: the next starts from it. */
        final long[] span;

        Export(long start, long end, List<ReadAuthorization.Allowed> pinned, long budget, long now) {
            this.start = start;
            this.end = end;
            this.pinned = List.copyOf(pinned);
            this.tags = this.pinned.stream().map(ReadAuthorization.Allowed::tag).toList();
            this.budget = budget;
            this.createdAt = now;
            this.usedPen = new long[tags.size()];
            this.cursor = new long[tags.size()];
            this.skip = new int[tags.size()];
            this.done = new boolean[tags.size()];
            this.started = new boolean[tags.size()];
            this.reading = new boolean[tags.size()];
            this.span = new long[tags.size()];
            Arrays.fill(cursor, start);
            Arrays.fill(span, Math.max(60_000, (end - start) / 16));
        }
    }

    private final Map<String, Export> exports = new ConcurrentHashMap<>();
    private final LongSupplier clock;
    private final long maxWork;
    private final long pageBytes;
    private final long maxBytes;

    public ExportPager() {
        this(System::currentTimeMillis, MAX_WORK);
    }

    ExportPager(LongSupplier clock, long maxWork) {
        this(clock, maxWork, PAGE_BYTES, MAX_BYTES);
    }

    /** With text budgets of its own (tests): {@code pageBytes} per page, {@code maxBytes} per export. */
    ExportPager(LongSupplier clock, long maxWork, long pageBytes, long maxBytes) {
        this.clock = clock;
        this.maxWork = maxWork;
        this.pageBytes = pageBytes;
        this.maxBytes = maxBytes;
    }

    /**
     * Starts an export of the paths over [start, end]: checked now, the pens' historians read
     * together and given up at {@code deadline}, then checked once more against the rules in force
     * when the token is made; answered with its token.
     */
    public JsonObject start(Access access, List<String> paths, long start, long end, long deadline) throws Exception {
        Rules first = access.rules();
        if (paths.isEmpty()) {
            throw new Errors.Invalid("Nothing to export.");
        }
        ReadAuthorization.checkPens(first, paths.size());
        ReadAuthorization.checkRange(first, start, end);
        List<ReadAuthorization.Allowed> allowed = ReadAuthorization.allowedTags(access, first, paths, deadline);
        if (clock.getAsLong() >= deadline) {
            throw new HistoryService.TimedOut();
        }
        Rules rules = access.rules();
        ReadAuthorization.checkPens(rules, paths.size());
        ReadAuthorization.checkRange(rules, start, end);
        for (ReadAuthorization.Allowed a : allowed) {
            ReadAuthorization.stillAllowed(rules, a);
        }
        long now = clock.getAsLong();
        exports.values().removeIf(x -> now - x.createdAt > TTL_MS);
        // At most two at once; an abandoned one (a closed tab, a failed download) gives way
        // to the new export instead of blocking it.
        synchronized (exports) {
            while (exports.size() >= MAX_EXPORTS) {
                exports.entrySet().stream().min(Comparator.comparingLong(e -> e.getValue().createdAt))
                    .ifPresent(e -> exports.remove(e.getKey()));
            }
            String token = UUID.randomUUID().toString();
            exports.put(token, new Export(start, end, allowed, rules.exportLimit(), now));
            JsonObject out = new JsonObject();
            out.addProperty("token", token);
            out.addProperty("pens", allowed.size());
            out.addProperty("maxPoints", rules.exportLimit());
            return out;
        }
    }

    /** Drops every export (the chart shut down). */
    public void clear() {
        exports.clear();
    }

    /**
     * The next page of raw points of one pen of an export, in time order without bounding
     * values. The first page of a pen also carries the last value before the range, for
     * calculated pens. {@code histories} gives a reader that is given up when its argument says
     * so (the export dropped).
     */
    public JsonObject page(String token, int pen, Access access, Function<BooleanSupplier, HistoryService> histories)
            throws Exception {
        return page(token, pen, access, histories, Long.MAX_VALUE);
    }

    /** As above, its tag reads (the tag's historian) waited for at most until {@code deadline}. */
    public JsonObject page(String token, int pen, Access access, Function<BooleanSupplier, HistoryService> histories,
            long deadline) throws Exception {
        Export x = exports.get(token);
        if (x == null || clock.getAsLong() - x.createdAt > TTL_MS) {
            exports.remove(token);
            throw new Errors.Invalid("This export is no longer running. Start it again.");
        }
        if (pen < 0 || pen >= x.tags.size()) {
            throw new Errors.Invalid("No such pen in this export.");
        }
        TagRef tag = x.tags.get(pen);
        // The configuration may have changed since the export started: every page is checked
        // against the one in force now (tags, range and point budget), before and after its read.
        try {
            check(access, x, pen, deadline);
        } catch (Exception e) {
            exports.remove(token);
            throw e;
        }
        HistoryService history = histories.apply(() -> exports.get(token) != x);
        // (The export's own state is touched only under its lock, never held across a read: a
        // second page of the same pen while one is read is refused at once, not kept waiting on a
        // query thread.)
        int skip;
        long from;
        long span;
        boolean first;
        synchronized (x) {
            if (x.done[pen]) {
                JsonObject o = new Series(Series.Mode.RAW).toJson();
                o.addProperty("done", true);
                return o;
            }
            if (x.reading[pen]) {
                throw new HistoryService.Busy("A page of this pen of the export is being read already: "
                    + "ask for the next one once it is answered.");
            }
            x.reading[pen] = true;
            skip = x.skip[pen];
            from = x.cursor[pen];
            span = x.span[pen];
            first = !x.started[pen];
        }
        try {
            // (The first page of a pen carries the last value before the range too: read first, so its
            // text is charged to the page before any point is kept beside it.)
            HistoryService.Point prior = first ? history.lastBefore(tag, x.start, typeOf(access, x.pinned.get(pen)))
                : null;
            long priorBytes = prior == null ? 0 : textSize(prior.v());
            if (priorBytes > pageBytes) {
                exports.remove(token);
                throw tooLarge(x, tag, prior.t(), priorBytes);
            }
            Series page = new Series(Series.Mode.RAW, Series.Text.WHOLE);
            Page next = pageEnd(history, tag, from, x.end, PAGE + skip, span);
            long to = next.end();
            // (The points at the cursor that went out with the page before are read through, not
            // kept: a page keeps at most PAGE points however many share one timestamp.)
            ExportWriter read = readPage(history, tag, from, to, skip, PAGE, pageBytes - priorBytes, pageBytes, page);
            boolean whole = !read.limited;
            // (The historian's work is done whether or not this page goes out: counted at once.)
            synchronized (x) {
                x.work += read.rows;
                if (x.work > maxWork) {
                    exports.remove(token);
                    throw new Errors.Invalid("This export read more than " + maxWork + " points from the "
                        + "historian, many of them again (too many points share one timestamp): choose a shorter range.");
                }
            }
            if (read.tooLarge >= 0) {
                exports.remove(token);
                throw tooLarge(x, tag, read.tooLargeAt, read.tooLarge);
            }
            long nextSpan = next.counted() ? Math.max(1_000, to - from)
                : nextWindow(span, from, page.size() > 0 ? page.time(page.size() - 1) : to,
                    whole, page.size(), PAGE);
            boolean complete = whole && to >= x.end;
            Series out = new Series(Series.Mode.RAW, Series.Text.WHOLE);
            long bytes = priorBytes;
            for (int i = 0; i < page.size(); i++) {
                long t = page.time(i);
                if (t < x.start || t > x.end) {
                    continue;
                }
                out.add(t, page.value(i), page.quality(i));
                bytes += textSize(page.value(i));
            }
            // (Only the earlier value fit beside the first point: this page carries it alone, and the
            // next starts at the same cursor with the whole page's room.)
            boolean priorOnly = prior != null && !whole && out.size() == 0;
            if (!complete && !whole && out.size() == 0 && !priorOnly) {
                // A page of only skipped points cannot advance: a timestamp holds more points
                // than an export page.
                exports.remove(token);
                throw new Errors.Told("Too many points stored at one timestamp to export.");
            }
            // After every read of this page (the earlier value too): still allowed now, and charged
            // against the rules of this check (a limit lowered while the page was read counts).
            Rules after;
            JsonObject o;
            try {
                after = check(access, x, pen, deadline);
            } catch (Exception e) {
                exports.remove(token);
                throw e;
            }
            // The page goes out: its points and every value's text counted, its cursor moved, all at
            // once, before its answer is built (a page that failed before here counted nothing and is
            // read again whole, its earlier value too).
            synchronized (x) {
                long budget = Math.min(x.budget, after.exportLimit());
                if (x.usedPen[pen] + out.size() > budget) {
                    exports.remove(token);
                    throw new Errors.Invalid("More than " + budget + " points stored for " + tag.full()
                        + " in this range, more than an export may hold: choose a shorter range.");
                }
                if (x.used + out.size() > MAX_READ) {
                    exports.remove(token);
                    throw new Errors.Invalid("More than " + MAX_READ + " points read for this export: "
                        + "choose a shorter range or fewer pens.");
                }
                if (x.bytes + bytes > maxBytes) {
                    exports.remove(token);
                    throw new Errors.Invalid("The values stored for this export from " + Instant.ofEpochMilli(x.start)
                        + " to " + Instant.ofEpochMilli(x.end) + " come to more than " + mib(maxBytes)
                        + " of text (" + tag.full() + " the last pen read), more than an export may hold: "
                        + "choose a shorter range or fewer pens.");
                }
                x.used += out.size();
                x.bytes += bytes;
                x.usedPen[pen] += out.size();
                x.started[pen] = true;
                x.span[pen] = nextSpan;
                if (complete) {
                    x.done[pen] = true;
                } else if (priorOnly) {
                    // (The cursor stays: the next page reads from the same place, without the earlier value.)
                } else if (out.size() == 0) {
                    // Nothing new up to the page end, read whole (the points lie later): carry on from there.
                    x.cursor[pen] = to;
                    x.skip[pen] = 0;
                } else {
                    long last = out.time(out.size() - 1);
                    int same = 0;
                    for (int i = out.size() - 1; i >= 0 && out.time(i) == last; i--) {
                        same++;
                    }
                    x.skip[pen] = last == from ? skip + same : same;
                    x.cursor[pen] = last;
                }
                o = out.toJson();
                if (prior != null) {
                    Series p = new Series(Series.Mode.RAW, Series.Text.WHOLE);
                    p.add(prior.t(), prior.v(), prior.q());
                    o.add("prior", p.toJson());
                }
                o.addProperty("done", x.done[pen]);
                // (The limit this page was charged against: the browser checks the file's own count by it.)
                o.addProperty("maxPoints", budget);
                boolean all = true;
                for (boolean d : x.done) {
                    all &= d;
                }
                if (all) {
                    exports.remove(token);
                }
            }
            return o;
        } finally {
            synchronized (x) {
                x.reading[pen] = false;
            }
        }
    }

    /**
     * The tag's historian read from the tag, still the one the export was allowed on when it
     * started (else {@link ReadAuthorization.Moved}: a page of another historian never joins the
     * file), then the rules in force now (resolved after that read, so nothing waits between them
     * and the page's send) against the range, pens, tag and that historian.
     */
    private static Rules check(Access access, Export x, int pen, long deadline) throws Exception {
        ReadAuthorization.Allowed first = x.pinned.get(pen);
        // (Its read permissions read again too, now: the pass the last check compares the levels with.)
        ReadAuthorization.Allowed now = ReadAuthorization.pinned(first,
            ReadAuthorization.allowedTag(access, access.rules(), first.tag().full(), deadline));
        Rules rules = access.rules();
        ReadAuthorization.checkRange(rules, x.start, x.end);
        ReadAuthorization.checkPens(rules, x.tags.size());
        ReadAuthorization.stillAllowed(rules, now);
        return rules;
    }

    int size() {
        return exports.size();
    }

    // ----- reading one page: its end, its points, the next window -----

    /**
     * Raw points for an export: only what is stored in [start, end], no bounding or seed
     * values. The first {@code skip} points at {@code start} (sent with the page before) are read
     * through and not kept; of the rest at most {@code limit} are kept, and none whose text would
     * take those kept past {@code bytes} (see {@link ExportWriter}). The writer says what it kept
     * and read.
     */
    static ExportWriter readPage(HistoryService history, TagRef tag, long start, long end, int skip, int limit, long bytes,
            long pageBytes, Series out) throws Exception {
        ExportWriter w = new ExportWriter(out, start, skip, limit, bytes, pageBytes);
        history.run(tag, HistoryService.rawParams(tag, start, end, false), w);
        return w;
    }

    /** Why a value is refused: its text is more than one export page holds. */
    private Errors.Invalid tooLarge(Export x, TagRef tag, long t, long size) {
        return new Errors.Invalid("The value stored for " + tag.full() + " at " + Instant.ofEpochMilli(t)
            + " is " + size + " characters of text, more than one export page holds (" + mib(pageBytes)
            + "), so the export from " + Instant.ofEpochMilli(x.start) + " to " + Instant.ofEpochMilli(x.end)
            + " cannot hold it: choose a range without it.");
    }

    /** What is known of the aggregates of the historian a pen was allowed on (none named: nothing). */
    private static HistorianType typeOf(Access access, ReadAuthorization.Allowed pinned) {
        return pinned.historian() == null ? HistorianType.UNKNOWN : access.historianType(pinned.historian());
    }

    /** The end of an export page, and whether the historian counted it. */
    record Page(long end, boolean counted) {}

    /**
     * The end of the next export page from {@code from}, at most {@code limit} points, starting
     * from {@code span} (the time the last page spanned): halved while it holds too many, doubled
     * (a few times) while it holds less than half a page, so a long export counts a few spans near
     * the cursor rather than the whole rest of the range for every page. When the historian cannot
     * count, {@code span} after {@code from} (every read goes to its end, the points past a page
     * read through and left out, so a page reads about as much as it keeps).
     */
    static Page pageEnd(HistoryService history, TagRef tag, long from, long end, int limit, long span) {
        long to = Math.min(end, from + Math.max(1, span));
        long count = history.countPoints(tag, from, to);
        if (count < 0) {
            return new Page(to, false);
        }
        for (int i = 0; i < 8 && count <= limit / 2 && to < end; i++) {
            long wider = Math.min(end, from + Math.max(2 * (to - from), 1_000));
            long c = history.countPoints(tag, from, wider);
            if (c < 0 || c > limit) {
                break;
            }
            to = wider;
            count = c;
        }
        for (int i = 0; i < 48 && count > limit && to - from >= 2; i++) {
            to = from + (to - from) / 2;
            count = history.countPoints(tag, from, to);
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
    static long nextWindow(long window, long from, long lastKept, boolean whole, int kept, int limit) {
        if (!whole) {
            return Math.max(1_000, lastKept - from);
        }
        return kept < limit / 2 ? Math.min(window * 2, Long.MAX_VALUE / 4) : window;
    }

    /**
     * Tall rows of an export page: the first {@code skip} at {@code skipAt} read through (they went
     * out with the page before), then at most {@code limit} kept, each charged its text
     * ({@link #textSize}) before it is kept: none once the next would take the text kept past
     * {@code bytes}, the rest read through ({@link #limited}). A value whose text alone is more than
     * a whole page ({@code pageBytes}) is never kept: {@link #tooLarge} says how long, the page is
     * refused. Every row is counted, kept or not.
     */
    static final class ExportWriter extends TallRows {
        private final Series out;
        private final long skipAt;
        private final int skip;
        private final int limit;
        private final long bytes;
        private final long pageBytes;
        private int skipped;
        /** The text of the values kept (see {@link #textSize}). */
        long kept;
        boolean limited;
        long rows;
        /** The text of a value no page can hold, and its time; -1 when there was none. */
        long tooLarge = -1;
        long tooLargeAt;

        ExportWriter(Series out, long skipAt, int skip, int limit) {
            this(out, skipAt, skip, limit, Long.MAX_VALUE, Long.MAX_VALUE);
        }

        ExportWriter(Series out, long skipAt, int skip, int limit, long bytes, long pageBytes) {
            this.out = out;
            this.skipAt = skipAt;
            this.skip = skip;
            this.limit = limit;
            this.bytes = bytes;
            this.pageBytes = pageBytes;
        }

        @Override
        void point(long t, Object v, int q) {
            rows++;
            if (skipped < skip && t == skipAt) {
                skipped++;
                return;
            }
            if (limited) {
                return;
            }
            long size = textSize(v);
            if (size > pageBytes) {
                limited = true;
                tooLarge = size;
                tooLargeAt = t;
                return;
            }
            if (out.size() >= limit || kept + size > bytes) {
                limited = true;
                return;
            }
            out.add(t, v, q);
            kept += size;
        }
    }
}
