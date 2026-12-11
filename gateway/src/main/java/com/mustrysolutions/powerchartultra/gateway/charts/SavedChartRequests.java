package com.mustrysolutions.powerchartultra.gateway.charts;

import static com.mustrysolutions.powerchartultra.gateway.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.Json.obj;
import static com.mustrysolutions.powerchartultra.gateway.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.Json.strings;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.Json;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/**
 * The saved-chart requests of one chart ({@code charts.list}, {@code charts.open}, {@code charts.usage},
 * {@code charts.deleted}, {@code charts.create}, {@code charts.update}, {@code charts.delete},
 * {@code charts.restore}, {@code charts.star}) for the session's user, and the answers as the browser
 * reads them: a chart's summary, the chart with its state, its star and star count, a page of the
 * charts deleted lately. What the user may do is decided by
 * {@link ChartService} and {@link ChartPermissions}; what a state may hold by
 * {@link ChartStateRules}.
 *
 * <p>Nothing allowed earlier is kept across a wait: the {@link Authority} is asked when a request
 * starts, again on the connection a write uses right before its statement (after every read the
 * write made, through {@link ChartService.Guard}: the write runs under what it gives then, the
 * user's current permissions included, and only before the request's deadline), once more
 * after the chart database has been read, right before the answer is put together, which then
 * reads nothing, and again right before it is sent. A list reads the user's stars, then the charts the user may open newest first in
 * bounded pages, keeping only those it may list and one more, then the star counts of the charts it
 * answers with, then the rows of those charts and the starred ones again, each once
 * ({@link ChartService#listing}), the counts and the rows in batches of at most
 * {@link ChartStore#MAX_IDS} ids, so what it says of a chart in its list and in its favourites is
 * one row; before each of its statements after the first, every batch included, it asks for its
 * deadline and its {@link Grant} again, stale once that changed. That last
 * {@link Grant} decides what goes out: a chart the user may no longer read is said by its status
 * only, a list holds only the charts the user may read now. The grant is asked once more right
 * before the answer is sent ({@link Read#send}, reading nothing): a list or an open whose chart
 * table, configuration or user changed since it was put together is refused as stale.
 *
 * <p>A write ({@link #write}) is answered by what it made, never as failed once made: it records its
 * acknowledgement ({@link Committed}) the moment its statement commits, before any read that only
 * adds to its answer (its star, its count, its row), so a deadline or a failure after that answers
 * with it; and its answer, put together right before it is sent under the grant then
 * ({@link Made#send}), falls back to that acknowledgement whatever goes wrong there. The grant
 * decides only what it shows: a chart the user may no longer read, or one whose grant changed, is
 * told by its id alone ({@link #hidden}).
 */
public final class SavedChartRequests {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * What a request may do at this moment: the configuration's charts (with the permissions of the
     * configuration in force now), its chart table, the session's user now, and the pen limit and
     * tag rules a stored state must keep to.
     */
    public record Grant(ChartService charts, String storage, ChartUser user, int maxPens, PathRules rules) {
        ChartPermissions permissions() {
            return charts.permissions();
        }
    }

    /** Resolves the {@link Grant} afresh on every call; throws when the request may no longer go on. */
    public interface Authority {
        Grant now() throws ChartException;
    }

    /**
     * The most charts one {@code charts.list} answer lists (the README's test: a user who sees 4,000
     * of 5,000 charts gets the list in 2 s at most). Past it the newest are listed and the answer
     * says {@code truncated}.
     */
    public static final int MAX_LISTED = 5_000;

    private final Authority authority;
    /** The request's deadline (ms since the epoch): no write after it. */
    private final long deadline;
    private final LongSupplier clock;
    private final int maxListed;
    /** Told a write's acknowledgement the moment it was made. */
    private final Consumer<Committed> commits;
    /** The opens over the gateway: those waiting to be counted and those lost (null: none known). */
    private final ChartViews views;

    /**
     * For one request, under what {@code authority} grants each time it is asked, which writes
     * nothing after {@code deadline}.
     */
    public SavedChartRequests(Authority authority, long deadline) {
        this(authority, deadline, c -> { });
    }

    /** As above, {@code commits} told a write's acknowledgement the moment it was made. */
    public SavedChartRequests(Authority authority, long deadline, Consumer<Committed> commits) {
        this(authority, deadline, commits, null);
    }

    /**
     * As above, the opens over the gateway told by {@code views} (the counts waiting and the opens lost,
     * which the clean-up and a delete from it ask about).
     */
    public SavedChartRequests(Authority authority, long deadline, Consumer<Committed> commits, ChartViews views) {
        this(authority, deadline, System::currentTimeMillis, MAX_LISTED, commits, views);
    }

    SavedChartRequests(Authority authority, long deadline, LongSupplier clock, int maxListed) {
        this(authority, deadline, clock, maxListed, c -> { }, null);
    }

    SavedChartRequests(Authority authority, long deadline, LongSupplier clock, int maxListed, ChartViews views) {
        this(authority, deadline, clock, maxListed, c -> { }, views);
    }

    private SavedChartRequests(Authority authority, long deadline, LongSupplier clock, int maxListed,
            Consumer<Committed> commits, ChartViews views) {
        this.authority = authority;
        this.deadline = deadline;
        this.clock = clock;
        this.maxListed = maxListed;
        this.commits = commits;
        this.views = views;
    }

    /** Whether the request is one of these. */
    public static boolean handles(String op) {
        return op.startsWith("charts.");
    }

    /** Whether the request changes the chart table (a save, rename, share, delete or star). */
    public static boolean writes(String op) {
        return switch (op) {
            case "charts.create", "charts.update", "charts.delete", "charts.restore", "charts.star" -> true;
            default -> false;
        };
    }

    /**
     * What the browser is told of a write still running at the request's deadline: its statement
     * may still commit, so it is not said to have failed.
     */
    public static final String MAY_BE_DONE = "The gateway did not finish this change in time, so it may still "
        + "have been made: look at the Charts tab before you try again.";

    /** The request run and its answer put together at once, as it would be sent now. */
    public JsonObject handle(String op, JsonObject req) throws Exception {
        return writes(op) ? write(op, req).send(true).answer() : read(op, req).send(true);
    }

    /**
     * A read ({@code charts.list}, {@code charts.open}, {@code charts.usage}, {@code charts.deleted}): its
     * answer, to be sent through {@link Read#send}.
     */
    public Read read(String op, JsonObject req) throws Exception {
        return switch (op) {
            case "charts.list" -> bool(req, "unused", false) ? unused() : list();
            case "charts.open" -> open(req);
            case "charts.usage" -> usage(req);
            case "charts.deleted" -> deleted(req);
            default -> throw new Errors.Invalid("Unknown request: " + op);
        };
    }

    /** A write (see {@link #writes}): what it made, to be sent through {@link Made#send}. */
    public Made write(String op, JsonObject req) throws Exception {
        return switch (op) {
            case "charts.create" -> create(req);
            case "charts.update" -> update(req);
            case "charts.delete" -> delete(req);
            case "charts.restore" -> restore(req);
            case "charts.star" -> star(req);
            default -> throw new Errors.Invalid("Unknown request: " + op);
        };
    }

    /** An answer put together under a grant, reading nothing. */
    @FunctionalInterface
    interface Shown {
        JsonObject under(Grant now) throws ChartException;
    }

    /**
     * A read's answer (a list, an open): protected data, put together under the grant {@code n} and
     * sent only while the grant right before it is sent is still that one ({@link #send}).
     */
    public final class Read {
        private final Grant before;
        private final Grant n;
        private final JsonObject out;
        private final String shown;
        private final boolean daily;
        private final String table;

        private Read(Grant before, Grant n, JsonObject out) {
            this(before, n, out, null, false, null);
        }

        private Read(Grant before, Grant n, JsonObject out, String shown, boolean daily, String table) {
            this.before = before;
            this.n = n;
            this.out = out;
            this.shown = shown;
            this.daily = daily;
            this.table = table;
        }

        /** The chart table the answer was read from (its service). */
        public ChartService charts() {
            return n.charts();
        }

        /** The user the answer was put together for. */
        public ChartUser user() {
            return n.user();
        }

        /**
         * The id of the saved chart this answer opens to be shown ({@code charts.open} with
         * {@code shown}, the chart opening for the user), counted as an open once it is sent; null
         * for any other answer.
         */
        public String shown() {
            return shown;
        }

        /**
         * Whether {@link #shown} is the open of a saved chart that stayed on screen into another UTC day
         * ({@code daily: true}), not one the user opened: all anonymous sessions count one such open of a
         * chart a day ({@link ChartViews#opened}).
         */
        public boolean daily() {
            return daily;
        }

        /**
         * The id the opens table of {@link #shown} held as the chart was read, on the same connection (null:
         * none): its open is counted only in that table ({@link ChartViews#opened}).
         */
        public String table() {
            return table;
        }

        /**
         * The answer to send now, reading nothing: refused as stale once the component selects
         * another configuration ({@code selected} false), or once the grant is no longer the one it
         * was put together under (another chart table, other permissions, another user or roles).
         */
        public JsonObject send(boolean selected) throws ChartException {
            if (!selected) {
                throw new ChartException(ChartException.Code.STALE,
                    "The chart's configuration changed while this request waited.");
            }
            Grant last = again(before);
            if (last.charts() != n.charts() || !last.user().equals(n.user())) {
                throw new ChartException(ChartException.Code.STALE,
                    "The configuration or your roles changed while this was read. Try again.");
            }
            return out;
        }

        /**
         * As {@link #send(boolean)}, for an answer that goes out at {@code at}: an open to be shown
         * ({@link #shown}) says the UTC day it is counted on ({@code countedDay}, days since 1970, the day of
         * {@code at}, which {@link ChartViews#opened} is handed too) and that time ({@code countedAt}, epoch
         * ms), so the browser takes the day the gateway counted, never its own clock's, and asks for its daily
         * open by the gateway's clock: an open sent before midnight and answered after it is not counted
         * again as the next day's, and a browser whose clock is off asks once a gateway day.
         */
        public JsonObject send(boolean selected, long at) throws ChartException {
            JsonObject o = send(selected);
            if (shown == null) {
                return o;
            }
            JsonObject dated = o.deepCopy();
            // (Said also of an open that is then lost, ChartOpens.NOT_READ or a full queue: on purpose, as an open
            // lost is only a warning, and the browser asking again that day would count nothing more surely.)
            dated.addProperty("countedDay", ChartUsage.dayOf(at));
            dated.addProperty("countedAt", at);
            return dated;
        }
    }

    /**
     * What a write made: its acknowledgement, recorded when it committed, and its fuller answer, put
     * together under the grant right before it is sent ({@link #send}).
     */
    public final class Made {
        private final Grant before;
        private final Shown shown;
        private final Committed ack;

        private Made(Grant before, Shown shown, Committed ack) {
            this.before = before;
            this.shown = shown;
            this.ack = ack;
        }

        /**
         * The answer to send now, never a failure: the write's answer under the grant then, or its
         * acknowledgement once the component selects another configuration ({@code selected} false)
         * or anything goes wrong putting that answer together (a grant that went, the configuration
         * switched while it was asked).
         */
        public Committed send(boolean selected) {
            if (!selected) {
                return ack;
            }
            try {
                return new Committed(shown.under(again(before)));
            } catch (Exception e) {
                // (Made under the grant it had: only what it shows follows the grant now.)
                log.debugf("A saved-chart write is answered by its acknowledgement: %s", e.toString());
                return ack;
            }
        }
    }

    /** The write was made: its acknowledgement recorded at once, before anything else is read. */
    private Committed committed(JsonObject ack) {
        Committed c = new Committed(ack);
        commits.accept(c);
        return c;
    }

    /**
     * A chart a write made, as it may be told whatever the grant is now: by its id alone, nothing
     * else of it (its title, tags, owner and revision are the chart's, which the user may no longer
     * be allowed to read).
     */
    static JsonObject hidden(ChartRecord r) {
        JsonObject chart = new JsonObject();
        chart.addProperty("id", r.id());
        chart.addProperty("hidden", true);
        JsonObject o = new JsonObject();
        o.add("chart", chart);
        return o;
    }

    /**
     * The grant now, for the answer of a request that started under {@code before}: the same chart
     * table and the same user, else the request is refused as stale.
     */
    private Grant again(Grant before) throws ChartException {
        Grant now = authority.now();
        if (!now.storage().equals(before.storage())) {
            throw new ChartException(ChartException.Code.STALE,
                "The chart database of this configuration changed while this request waited. Try again.");
        }
        now.user().requireSame(before.user());
        return now;
    }

    /**
     * What a write that started under {@code before} may do at this moment, asked right before its
     * statement: refused once the request's deadline passed, stale when its chart table or user
     * changed, and a {@code state} it stores checked against the pen limit and tag rules in force now.
     */
    private ChartService.Guard guard(Grant before, JsonObject state) {
        return () -> {
            if (deadline != Long.MAX_VALUE && clock.getAsLong() >= deadline) {
                throw new ChartException(ChartException.Code.TIMEOUT,
                    "The gateway did not get to this in time, so nothing was changed. Try again.");
            }
            Grant n = again(before);
            ChartStateRules.validate(n.maxPens(), n.rules(), state);
            return new ChartService.Rights(n.user(), n.permissions());
        };
    }

    /**
     * The charts the user may open (at most {@link #MAX_LISTED}, the newest, {@code truncated} when
     * there are more), and their favourites.
     */
    Read list() throws Exception {
        Grant g = authority.now();
        // (The stars, then the charts newest first until one more than is listed, then their star
        // counts, then the rows of every chart the answer may tell read again: one row, the last
        // read, says what the list and the favourites tell of a chart.)
        ChartService.Listing l = views == null ? g.charts().listing(g.user(), maxListed, scanOf(g))
            : g.charts().listing(g.user(), maxListed, scanOf(g), views.usage());
        // (From here on nothing is read: the answer is what the user may see now.)
        Grant n = again(g);
        Set<String> starred = new HashSet<>();
        l.stars().forEach(st -> starred.add(st.chartId()));
        boolean counted = l.favouritesProblem() == null;
        JsonArray items = new JsonArray();
        List<ChartRecord> readable = ChartService.readable(n.permissions(), n.user(), l.rows());
        // (Cut when the scan found more than it lists, also once one of those it kept is no longer
        // readable now.)
        boolean truncated = l.more() || readable.size() > maxListed;
        boolean used = l.usageProblem() == null;
        for (ChartRecord r : ChartService.newest(readable, maxListed)) {
            JsonObject o = stars(summary(r, ChartService.access(n.permissions(), n.user(), r)), r, starred.contains(r.id()),
                counted ? l.counts().getOrDefault(r.id(), 0) : null);
            items.add(used ? opens(o, l.opens().getOrDefault(r.id(), ChartUsage.Counts.NONE)) : o);
        }
        // A star whose chart the user can no longer open says why, by its id and status only.
        JsonArray favourites = new JsonArray();
        for (ChartService.Favourite f : ChartService.favourites(n.permissions(), n.user(), l)) {
            JsonObject o = new JsonObject();
            o.addProperty("id", f.chartId());
            o.addProperty("status", f.status().key());
            o.addProperty("starredAt", f.starredAt());
            if (f.removedAt() > 0) {
                o.addProperty("removedAt", f.removedAt());
            }
            if (f.chart() == null) {
                // (Whether Clear removed takes it off, by this gateway's clock: never the browser's.)
                o.addProperty("clearable", n.charts().clearable(f));
            }
            if (f.chart() != null) {
                JsonObject c = stars(summary(f.chart(), ChartService.access(n.permissions(), n.user(), f.chart())),
                    f.chart(), true, l.counts().getOrDefault(f.chartId(), 0));
                o.add("chart", used ? opens(c, l.opens().getOrDefault(f.chartId(), ChartUsage.Counts.NONE)) : c);
            }
            favourites.add(o);
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.add("favourites", favourites);
        out.addProperty("canStar", n.user().authenticated());
        if (truncated) {
            out.addProperty("truncated", true);
        }
        if (!counted) {
            out.addProperty("favouritesProblem", l.favouritesProblem());
        }
        if (!used) {
            out.addProperty("usageProblem", l.usageProblem());
            // (Another read of the database's counts held its turn: the browser reads the list once more soon.)
            if (ChartList.COUNTS_BUSY.equals(l.usageProblem())) {
                out.addProperty("usageBusy", true);
            }
        }
        // (Also beside a usage problem: read first on its own, or as last known, so the clean-up chip does
        // not hang on the counts.)
        if (l.countingSince() > 0) {
            out.addProperty("countingSince", l.countingSince());
            // (Whether the clean-up list is offered yet, and its cut-off, by this gateway's clock, the one
            // its own refusal goes by: the browser's clock never decides it.)
            long now = clock.getAsLong();
            long from = ChartUsage.unusedFrom(l.countingSince());
            out.addProperty("unusedSince", ChartUsage.unusedSince(l.countingSince(), now));
            out.addProperty("unusedFrom", from);
            out.addProperty("cleanUpReady", now >= from);
        }
        return new Read(g, n, out);
    }

    /**
     * What a list asks before each statement after its first: the request's deadline, and the grant it
     * started under (the configuration's permissions or the user's roles decide what it keeps).
     */
    private ChartService.Scan scanOf(Grant g) {
        return () -> {
            if (deadline != Long.MAX_VALUE && clock.getAsLong() >= deadline) {
                throw new ChartException(ChartException.Code.TIMEOUT,
                    "The gateway did not list the saved charts in time. Try again.");
            }
            Grant now = again(g);
            if (now.charts() != g.charts() || !now.user().equals(g.user())) {
                throw new ChartException(ChartException.Code.STALE,
                    "The configuration or your roles changed while the saved charts were listed. Try again.");
            }
        };
    }

    /**
     * The charts nobody uses ({@code charts.list} with {@code unused: true}), for an admin only: those
     * made and last saved before the day they are judged from ({@code unusedSince}:
     * {@link ChartUsage#UNUSED_DAYS} days ago, or when the chart table started counting opens,
     * {@code countingSince}, when that is later) and not opened since, least recently opened first, then
     * the oldest made, at most {@link #MAX_LISTED} ({@code truncated} when there are more), each as the
     * list tells a chart, with its last open and last save; {@code listedAt}, the time it was read for, which
     * a delete from it names; {@code opensLostSince} when opens since then
     * could not be counted on this gateway (a chart listed may have been opened). Read on the gateway,
     * so no chart past the newest of the list is missed. Refused with why when the opens cannot be read:
     * no chart is called unused without them; and refused as a whole once the user is no admin when the
     * answer is put together.
     */
    Read unused() throws Exception {
        Grant g = authority.now();
        if (!g.permissions().isAdmin(g.user())) {
            throw new ChartException(ChartException.Code.FORBIDDEN, "Only an admin can list the charts nobody opens.");
        }
        ChartService.Unused u = g.charts().unused(g.user(), maxListed, scanOf(g), views);
        Grant n = again(g);
        if (!n.permissions().isAdmin(n.user())) {
            throw new ChartException(ChartException.Code.FORBIDDEN, "Only an admin can list the charts nobody opens.");
        }
        boolean counted = u.favouritesProblem() == null;
        JsonArray items = new JsonArray();
        for (ChartOpens.UnusedChart c : u.charts()) {
            ChartRecord r = c.chart();
            JsonObject o = stars(summary(r, ChartService.access(n.permissions(), n.user(), r)), r,
                u.starred().contains(r.id()), counted ? u.counts().getOrDefault(r.id(), 0) : null);
            // (Not opened since a day at least 90 days back, or since counting started: none in the last 30.)
            items.add(opens(o, new ChartUsage.Counts(0, 0, c.lastOpened())));
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.addProperty("unused", true);
        out.addProperty("countingSince", u.countingSince());
        out.addProperty("unusedSince", u.since());
        out.addProperty("listedAt", u.listedAt());
        if (u.lostSince() > 0) {
            out.addProperty("opensLostSince", u.lostSince());
        }
        out.addProperty("canStar", n.user().authenticated());
        if (u.more()) {
            out.addProperty("truncated", true);
        }
        if (!counted) {
            out.addProperty("favouritesProblem", u.favouritesProblem());
        }
        return new Read(g, n, out);
    }

    Read open(JsonObject req) throws Exception {
        Grant g = authority.now();
        String id = str(req, "id", "");
        // (The star first, then the chart: what goes out is the chart as read last.)
        Stars st = starsOf(g, id);
        // (Opened to be shown, not to check it is still there: counted once it is sent, in the opens table read
        // beside the chart.)
        boolean show = bool(req, "shown", false);
        ChartService.Opened o = show ? g.charts().openShown(g.user(), id) : g.charts().open(g.user(), id);
        Grant n = again(g);
        ReadStatus status = o.chart() == null ? o.status() : n.permissions().readStatus(n.user(), o.chart());
        JsonObject out = new JsonObject();
        out.addProperty("status", status.key());
        boolean ok = o.chart() != null && status == ReadStatus.OK;
        if (ok) {
            out.add("chart", st.of(o.chart()).on(full(o.chart(), ChartService.access(n.permissions(), n.user(), o.chart()))));
        }
        boolean shown = ok && show;
        return new Read(g, n, out, shown ? o.chart().id() : null, shown && bool(req, "daily", false),
            shown ? o.table() : null);
    }

    /**
     * How often a chart was opened ({@code charts.usage}): per week over the last
     * {@link ChartUsage#WEEKS} weeks (each week's start, opens and distinct viewers), the opens and
     * viewers over them, when it was last opened and when it was made, with its owner's name: only to
     * a user who may open the chart now, the same checks as {@code charts.open}; anyone else gets its
     * status alone. Counts only, never who.
     */
    Read usage(JsonObject req) throws Exception {
        Grant g = authority.now();
        ChartService.Usage u = views == null ? g.charts().usage(g.user(), str(req, "id", ""), scanOf(g))
            : g.charts().usage(g.user(), str(req, "id", ""), scanOf(g), views.usage());
        Grant n = again(g);
        ChartRecord chart = u.opened().chart();
        ReadStatus status = chart == null ? u.opened().status() : n.permissions().readStatus(n.user(), chart);
        JsonObject out = new JsonObject();
        out.addProperty("status", status.key());
        if (chart == null || status != ReadStatus.OK) {
            return new Read(g, n, out);
        }
        out.addProperty("id", chart.id());
        out.addProperty("owner", chart.ownerName());
        out.addProperty("createdAt", chart.createdAt());
        if (u.report() == null) {
            out.addProperty("problem", u.problem());
            if (ChartList.USAGE_BUSY.equals(u.problem())) {
                // (Another read held the turn: the dialog reads it again soon.)
                out.addProperty("busy", true);
            }
            return new Read(g, n, out);
        }
        JsonArray weeks = new JsonArray();
        for (ChartUsage.Week w : u.report().weeks()) {
            JsonObject o = new JsonObject();
            o.addProperty("start", w.start());
            o.addProperty("opens", w.opens());
            o.addProperty("viewers", w.viewers());
            weeks.add(o);
        }
        out.add("weeks", weeks);
        out.addProperty("opens", u.report().total().opens());
        out.addProperty("viewers", u.report().total().viewers());
        out.addProperty("lastOpened", u.report().total().lastAt() > 0 ? u.report().total().lastAt() : null);
        if (u.countingSince() > 0) {
            out.addProperty("countingSince", u.countingSince());
        }
        return new Read(g, n, out);
    }

    /**
     * How often a listed chart was opened in the last {@link ChartUsage#RECENT_DAYS} days
     * ({@code opens30}) and by how many people ({@code viewers30}), and when it was last opened
     * ({@code lastOpened}, epoch ms; null: not in the days kept).
     */
    static JsonObject opens(JsonObject o, ChartUsage.Counts c) {
        o.addProperty("opens30", c.opens());
        o.addProperty("viewers30", c.viewers());
        o.addProperty("lastOpened", c.lastAt() > 0 ? c.lastAt() : null);
        return o;
    }

    /**
     * The tags a request asks for: its {@code tags} (a list of text), or from a browser from before
     * tags its {@code folder}, read as one tag; null when it names neither, or an empty folder (a patch then
     * leaves them: a browser from before tags clears no tags it never knew of).
     */
    static List<String> tagsOf(JsonObject req) throws ChartException {
        if (req.has("tags") && req.get("tags").isJsonArray()) {
            // (Refused before any is read: a chart has a few, and each is looked at in turn.)
            if (req.getAsJsonArray("tags").size() > ChartTags.MAX_ASKED) {
                throw new ChartException(ChartException.Code.INVALID, ChartTags.TOO_MANY);
            }
            return strings(req, "tags");
        }
        // (An older browser's folder: one names its tag; none, or an empty one, leaves the tags as they are.)
        String folder = str(req, "folder", "");
        return folder.isBlank() ? null : ChartTags.fromFolder(folder);
    }

    Made create(JsonObject req) throws Exception {
        JsonObject state = obj(req, "state");
        Grant g = authority.now();
        ChartStateRules.validate(g.maxPens(), g.rules(), state);
        // (Allowed again right before the write: it runs under what is granted then. Stored:
        // acknowledged at once, before the chart database's connection is closed.)
        Committed[] ack = {null};
        List<String> tags = tagsOf(req);
        ChartRecord r = g.charts().create(guard(g, state), str(req, "title", ""), tags == null ? List.of() : tags,
            Visibility.parse(str(req, "visibility", "private")), strings(req, "roles"),
            state == null ? "{}" : state.toString(), made -> ack[0] = committed(hidden(made)));
        // (Stored: answered as stored, with what the grant at the answer lets it show.)
        return new Made(g, n -> {
            if (n.permissions().readStatus(n.user(), r) != ReadStatus.OK) {
                return hidden(r);
            }
            JsonObject out = new JsonObject();
            out.add("chart", stars(full(r, ChartService.access(n.permissions(), n.user(), r)), r, false, 0));
            return out;
        }, ack[0]);
    }

    /** Changes the chart at the revision it was read at ({@code revision}, required). */
    Made update(JsonObject req) throws Exception {
        JsonObject p = obj(req, "patch");
        if (p == null) {
            throw new Errors.Invalid("Nothing to change.");
        }
        long revision = lng(req, "revision", -1);
        if (revision < 0) {
            throw new ChartException(ChartException.Code.INVALID, "Which revision of the chart to change is missing.");
        }
        JsonObject state = obj(p, "state");
        Grant g = authority.now();
        ChartStateRules.validate(g.maxPens(), g.rules(), state);
        // (An older browser's folder, without tags: only a chart without tags takes it, ChartService.update.)
        ChartService.Patch patch = new ChartService.Patch(
            str(p, "title"), tagsOf(p),
            p.has("visibility") ? Visibility.parse(str(p, "visibility")) : null,
            p.has("roles") ? strings(p, "roles") : null,
            state == null ? null : state.toString(),
            !(p.has("tags") && p.get("tags").isJsonArray()));
        // (Saved: acknowledged at once, before the connection is closed, and answered as saved from
        // here on, also when its star cannot be read in time. A user whose access changed meanwhile
        // is told so by the list and the chart on screen, not by a failure of this save.)
        Committed[] ack = {null};
        ChartRecord r = g.charts().update(guard(g, state), str(req, "id", ""), patch, revision,
            made -> ack[0] = committed(hidden(made)));
        Stars st = starsOf(g, r.id()).of(r);
        return new Made(g, n -> {
            if (n.permissions().readStatus(n.user(), r) != ReadStatus.OK) {
                return hidden(r);
            }
            JsonObject out = new JsonObject();
            out.add("chart", st.on(full(r, ChartService.access(n.permissions(), n.user(), r))));
            return out;
        }, ack[0]);
    }

    /**
     * Deletes the chart at the revision the user confirmed ({@code revision}, required); from the list of
     * charts nobody opens, with that list's {@code listedAt}, only while nobody opened it since.
     */
    Made delete(JsonObject req) throws Exception {
        String id = str(req, "id", "");
        long revision = lng(req, "revision", -1);
        long listedAt = Math.max(0, lng(req, "listedAt", 0));
        if (revision < 0) {
            throw new ChartException(ChartException.Code.INVALID, "Which revision of the chart to delete is missing.");
        }
        Grant g = authority.now();
        JsonObject out = new JsonObject();
        out.addProperty("id", id);
        Committed[] ack = {null};
        // (Deleted: acknowledged at once, with the deletion a restore names, revision and time.)
        g.charts().delete(guard(g, null), id, revision,
            listedAt > 0 ? new ChartService.CleanUp(listedAt, views) : null,
            (ChartService.Deletion d) -> {
                out.addProperty("id", d.id());
                out.addProperty("revision", d.revision());
                out.addProperty("deletedAt", d.deletedAt());
                ack[0] = committed(out);
            });
        return new Made(g, n -> out, ack[0]);
    }

    /**
     * Restores a chart deleted in the last {@link ChartUsage#RESTORE_DAYS} days ({@code charts.restore
     * {id, deletedAt, revision}}, the deletion the recently deleted list showed): its owner while they may
     * save, or an admin. Acknowledged by its id the moment it is
     * restored; answered with the chart as the grant then shows it.
     */
    Made restore(JsonObject req) throws Exception {
        Grant g = authority.now();
        Committed[] ack = {null};
        ChartRecord r = g.charts().restore(guard(g, null), str(req, "id", "").trim(), lng(req, "deletedAt", 0),
                lng(req, "revision", -1), made -> {
            JsonObject done = new JsonObject();
            done.addProperty("id", made.id());
            ack[0] = committed(done);
        });
        return new Made(g, n -> {
            if (n.permissions().readStatus(n.user(), r) != ReadStatus.OK) {
                return hidden(r);
            }
            JsonObject out = new JsonObject();
            out.addProperty("id", r.id());
            out.add("chart", summary(r, ChartService.access(n.permissions(), n.user(), r)));
            return out;
        }, ack[0]);
    }

    /**
     * The charts deleted in the last {@link ChartUsage#RESTORE_DAYS} days ({@code charts.deleted {after?}}):
     * a user's own, or every one for an admin, the last deleted first, a page of at most
     * {@link ChartService#MAX_DELETED} after {@code after} ({@code {deletedAt, id}} of the last row shown;
     * none: from the last deleted), {@code more} when more come after. Each with its id, title, owner,
     * tags, revision, when it was deleted, whether the user deleted it ({@code deletedByYou}; the login
     * name of who did, {@code deletedBy}, to an admin only: anyone else is told an admin did; {@code
     * deleterUnknown} for a row deleted before that was kept) and whether the
     * user may restore it ({@code canRestore}); with {@code restoreDays}. Put together under the grant when
     * it is sent.
     */
    Read deleted(JsonObject req) throws Exception {
        Grant g = authority.now();
        ChartStore.DeletedAfter after = null;
        if (req != null && req.has("after") && req.get("after").isJsonObject()) {
            JsonObject a = req.getAsJsonObject("after");
            String id = str(a, "id", "");
            if (!id.isEmpty() && id.length() <= 64) {
                after = new ChartStore.DeletedAfter(lng(a, "deletedAt", 0), id);
            }
        }
        ChartService.DeletedPage page = g.charts().recentlyDeleted(
            new ChartService.Rights(g.user(), g.permissions()), after, scanOf(g));
        Grant n = again(g);
        boolean admin = n.permissions().isAdmin(n.user());
        JsonArray items = new JsonArray();
        for (ChartService.Deleted d : page.items()) {
            ChartRecord r = d.chart();
            if (!n.permissions().canSeeDeleted(n.user(), r)) {
                continue;
            }
            JsonObject o = new JsonObject();
            o.addProperty("id", r.id());
            o.addProperty("title", r.title());
            o.add("tags", Json.array(r.tags()));
            o.addProperty("owner", r.ownerName());
            o.addProperty("mine", n.user().owns(r.ownerSource(), r.ownerUser()));
            o.addProperty("revision", r.revision());
            o.addProperty("deletedAt", r.deletedAt());
            // (By identity provider and username both; to anyone but an admin, a delete not theirs is an admin's.)
            o.addProperty("deletedByYou", d.deletedBy(n.user()));
            // (A row deleted before who deleted it was kept: nobody can be told it was them.)
            if (d.deletedByKey() == null) {
                o.addProperty("deleterUnknown", true);
            }
            if (admin) {
                o.addProperty("deletedBy", r.updatedBy());
            }
            o.addProperty("canRestore", n.permissions().canRestore(n.user(), r));
            items.add(o);
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.addProperty("more", page.more());
        out.addProperty("restoreDays", ChartUsage.RESTORE_DAYS);
        return new Read(g, n, out);
    }

    /**
     * Stars or unstars a chart. Once the star is stored the answer says so, whatever follows:
     * the count is read afterwards, and when that read fails the answer goes without a count
     * ({@code stars} null) and says why ({@code countProblem}), never as a failed star.
     */
    Made star(JsonObject req) throws Exception {
        String id = str(req, "id", "").trim();
        boolean on = bool(req, "on", true);
        // (Clear removed: the gateway decides which stars go, ChartService.keepsStar.)
        boolean removedOnly = !on && bool(req, "removedOnly", false);
        Grant g = authority.now();
        Committed[] ack = {null};
        // (Stored: acknowledged at once, without a count, before the count and the chart are read.)
        String own = g.charts().star(guard(g, null), id, on, removedOnly, chartId -> {
            JsonObject stored = new JsonObject();
            stored.addProperty("id", chartId);
            stored.addProperty("starred", on);
            stored.addProperty("stars", (Number) null);
            ack[0] = committed(stored);
        });
        // (Left on, as its chart can still come back: nothing was written, and the star is as it was.)
        boolean kept = removedOnly && ack[0] == null;
        boolean starred = on || kept;
        if (kept) {
            JsonObject stays = new JsonObject();
            stays.addProperty("id", own);
            stays.addProperty("starred", true);
            stays.addProperty("stars", (Number) null);
            stays.addProperty("kept", true);
            ack[0] = committed(stays);
        }
        // The count only for a chart the user may still open: the count first, then the chart.
        ChartRecord chart = null;
        Integer count = null;
        String countProblem = null;
        try {
            int n = g.charts().starCount(own);
            ChartService.Opened o = g.charts().open(g.user(), own);
            chart = o.chart();
            count = chart == null ? null : n;
        } catch (Exception e) {
            log.debugf("Star count of chart %s could not be read: %s", own, e.toString());
            countProblem = messageOf(e);
        }
        ChartRecord read = chart;
        Integer counted = count;
        String problem = countProblem;
        return new Made(g, n -> {
            JsonObject out = new JsonObject();
            out.addProperty("id", own);
            out.addProperty("starred", starred);
            if (kept) {
                out.addProperty("kept", true);
            }
            boolean readable = read != null && n.permissions().canRead(n.user(), read);
            out.addProperty("stars", readable && counted != null ? ChartService.shownStars(read, counted) : null);
            if (problem != null) {
                out.addProperty("countProblem", problem);
            }
            return out;
        }, ack[0]);
    }


    /**
     * A chart's star as read: whether the user starred it and how many did (whatever its
     * visibility: what is shown is decided by the chart as read last, {@link #of}), or why that
     * is not known.
     */
    record Stars(boolean starred, Integer count, String problem) {
        /** The star of the chart as read last: a private chart's count is not shown. */
        Stars of(ChartRecord r) {
            return problem != null || count == null ? this : new Stars(starred, ChartService.shownStars(r, count), null);
        }

        /** The star on the chart's answer. */
        JsonObject on(JsonObject o) {
            if (problem != null) {
                o.addProperty("stars", (Number) null);
                o.addProperty("favouritesProblem", problem);
                return o;
            }
            return SavedChartRequests.stars(o, null, starred, count);
        }
    }

    // ----- answers -----

    /**
     * Whether the user starred the chart, and for a shared chart how many people did (never who);
     * {@code r} null: the count is the one to show already.
     */
    static JsonObject stars(JsonObject o, ChartRecord r, boolean starred, Integer count) {
        o.addProperty("starred", starred);
        o.addProperty("stars", count == null ? null : r == null ? count : ChartService.shownStars(r, count));
        return o;
    }

    /**
     * The star of the chart of this id, read now (before the chart itself). When favourites cannot
     * be read (their table is unavailable, or the database failed just now) the chart still goes
     * out, without saying whether it is starred, and with why: a chart that was saved is never
     * reported as not saved for its favourites.
     */
    private static Stars starsOf(Grant g, String id) {
        ChartService charts = g.charts();
        try {
            String own = charts.ownId(id);
            return new Stars(charts.isStarred(g.user(), own), charts.starCount(own), null);
        } catch (Exception e) {
            String problem = charts.favouritesProblem();
            log.debugf("Favourites of chart %s could not be read: %s", id, e.toString());
            return new Stars(false, null, problem != null ? "Favourites are unavailable: " + problem : messageOf(e));
        }
    }

    /**
     * A chart as the list and its open tell it. The roles it is shared with go only to who may change
     * it (its owner, an admin): another reader learns that it is shared with roles, not which (an
     * empty list, so the browser reads the same shape for everyone).
     */
    static JsonObject summary(ChartRecord r, ChartService.Access a) {
        JsonObject o = new JsonObject();
        o.addProperty("id", r.id());
        o.addProperty("title", r.title());
        o.add("tags", Json.array(r.tags()));
        o.addProperty("visibility", r.visibility().key());
        o.add("roles", Json.array(a.canEdit() || a.mine() ? r.shareRoles() : List.of()));
        o.addProperty("owner", r.ownerName());
        o.addProperty("ownerKey", ownerKey(r));
        o.addProperty("mine", a.mine());
        o.addProperty("canEdit", a.canEdit());
        o.addProperty("canShare", a.canShare());
        o.addProperty("createdAt", r.createdAt());
        o.addProperty("updatedAt", r.updatedAt());
        o.addProperty("revision", r.revision());
        return o;
    }

    /**
     * The key {@link #ownerKey} codes owners under: made at random for each gateway run, so an owner's
     * {@code ownerKey} changes at every gateway restart. The browser only groups one list's charts by it and
     * must never keep it (storage, a link, a saved chart) or compare it with one from another list read.
     */
    private static final KeyedHash OWNERS = KeyedHash.random();

    /**
     * Who owns a chart, as an opaque code the list groups charts by: the same for every chart of one
     * owner (identity provider, an empty one and none alike, and username), another for another, and
     * telling nothing of the owner beyond the name the list shows (a keyed code, the key never sent).
     */
    static String ownerKey(ChartRecord r) {
        return OWNERS.of("owner", r.ownerSource() == null ? "" : r.ownerSource(), r.ownerUser()).substring(0, 16);
    }

    static JsonObject full(ChartRecord r, ChartService.Access a) {
        JsonObject o = summary(r, a);
        JsonElement state;
        try {
            state = JsonParser.parseString(r.state());
        } catch (RuntimeException e) {
            state = null;
        }
        if (state == null || !state.isJsonObject()) {
            // Said out loud: the chart opens empty rather than as a silent blank.
            o.addProperty("damaged", true);
            state = new JsonObject();
        }
        o.add("state", state);
        return o;
    }

    /** What the browser is told of a failure: a refusal or storage failure of ours as it is, any other plainly. */
    private static String messageOf(Exception e) {
        return e instanceof ChartException ? e.getMessage() : Errors.logged(log, "The favourites could not be read", e);
    }
}
