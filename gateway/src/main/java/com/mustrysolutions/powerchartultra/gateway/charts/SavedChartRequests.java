package com.mustrysolutions.powerchartultra.gateway.charts;

import static com.mustrysolutions.powerchartultra.gateway.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.Json.obj;
import static com.mustrysolutions.powerchartultra.gateway.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.Json.strings;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.Json;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/**
 * The saved-chart requests of one chart ({@code charts.list}, {@code charts.open},
 * {@code charts.create}, {@code charts.update}, {@code charts.delete}, {@code charts.star}) for
 * the session's user, and the answers as the browser reads them: a chart's summary, the chart
 * with its state, its star and star count. What the user may do is decided by
 * {@link ChartService} and {@link ChartPermissions}; what a state may hold by
 * {@link ChartStateRules}.
 *
 * <p>Nothing allowed earlier is kept across a wait: the {@link Authority} is asked when a request
 * starts, again on the connection a write uses right before its statement (after every read the
 * write made, through {@link ChartService.Guard}: the write runs under what it gives then, the
 * user's current permissions included, and only before the request's deadline), and once more
 * after the chart database has been read, right before the answer is put together, which then
 * reads nothing. A list reads the user's stars, then the charts the user may open newest first in
 * bounded pages, keeping only those it may list and one more, then the star counts of the charts it
 * answers with, then the rows of those charts and the starred ones again, each once
 * ({@link ChartService#listing}), the counts and the rows in batches of at most
 * {@link ChartStore#MAX_IDS} ids, so what it says of a chart in its list and in its favourites is
 * one row; before each of its statements after the first, every batch included, it asks for its
 * deadline and its {@link Grant} again, stale once that changed. That last
 * {@link Grant} decides what goes out: a chart the user may no longer read is said by its status
 * only, a list holds only the charts the user may read now. A request whose chart table or user
 * changed meanwhile is refused as stale.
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

    /**
     * For one request, under what {@code authority} grants each time it is asked, which writes
     * nothing after {@code deadline}.
     */
    public SavedChartRequests(Authority authority, long deadline) {
        this(authority, deadline, System::currentTimeMillis, MAX_LISTED);
    }

    SavedChartRequests(Authority authority, long deadline, LongSupplier clock, int maxListed) {
        this.authority = authority;
        this.deadline = deadline;
        this.clock = clock;
        this.maxListed = maxListed;
    }

    /** Whether the request is one of these. */
    public static boolean handles(String op) {
        return op.startsWith("charts.");
    }

    public JsonObject handle(String op, JsonObject req) throws Exception {
        return switch (op) {
            case "charts.list" -> list();
            case "charts.open" -> open(req);
            case "charts.create" -> create(req);
            case "charts.update" -> update(req);
            case "charts.delete" -> delete(req);
            case "charts.star" -> star(req);
            default -> throw new Errors.Invalid("Unknown request: " + op);
        };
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
    JsonObject list() throws Exception {
        Grant g = authority.now();
        // (The stars, then the charts newest first until one more than is listed, then their star
        // counts, then the rows of every chart the answer may tell read again: one row, the last
        // read, says what the list and the favourites tell of a chart.)
        ChartService.Listing l = g.charts().listing(g.user(), maxListed, () -> {
            if (deadline != Long.MAX_VALUE && clock.getAsLong() >= deadline) {
                throw new ChartException(ChartException.Code.TIMEOUT,
                    "The gateway did not list the saved charts in time. Try again.");
            }
            Grant now = again(g);
            // (The configuration's permissions or the user's roles decide what the scan keeps.)
            if (now.charts() != g.charts() || !now.user().equals(g.user())) {
                throw new ChartException(ChartException.Code.STALE,
                    "The configuration or your roles changed while the saved charts were listed. Try again.");
            }
        });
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
        for (ChartRecord r : ChartService.newest(readable, maxListed)) {
            items.add(stars(summary(r, ChartService.access(n.permissions(), n.user(), r)), r, starred.contains(r.id()),
                counted ? l.counts().getOrDefault(r.id(), 0) : null));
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
            if (f.chart() != null) {
                o.add("chart", stars(summary(f.chart(), ChartService.access(n.permissions(), n.user(), f.chart())),
                    f.chart(), true, l.counts().getOrDefault(f.chartId(), 0)));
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
        return out;
    }

    JsonObject open(JsonObject req) throws Exception {
        Grant g = authority.now();
        String id = str(req, "id", "");
        // (The star first, then the chart: what goes out is the chart as read last.)
        Stars st = starsOf(g, id);
        ChartService.Opened o = g.charts().open(g.user(), id);
        Grant n = again(g);
        ReadStatus status = o.chart() == null ? o.status() : n.permissions().readStatus(n.user(), o.chart());
        JsonObject out = new JsonObject();
        out.addProperty("status", status.key());
        if (o.chart() != null && status == ReadStatus.OK) {
            out.add("chart", st.of(o.chart()).on(full(o.chart(), ChartService.access(n.permissions(), n.user(), o.chart()))));
        }
        return out;
    }

    JsonObject create(JsonObject req) throws Exception {
        JsonObject state = obj(req, "state");
        Grant g = authority.now();
        ChartStateRules.validate(g.maxPens(), g.rules(), state);
        // (Allowed again right before the write: it runs under what is granted then.)
        ChartRecord r = g.charts().create(guard(g, state), str(req, "title", ""), str(req, "folder", ""),
            Visibility.parse(str(req, "visibility", "private")), strings(req, "roles"),
            state == null ? "{}" : state.toString());
        Grant n = again(g);
        JsonObject out = new JsonObject();
        out.add("chart", stars(full(r, ChartService.access(n.permissions(), n.user(), r)), r, false, 0));
        return out;
    }

    /** Changes the chart at the revision it was read at ({@code revision}, required). */
    JsonObject update(JsonObject req) throws Exception {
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
        ChartService.Patch patch = new ChartService.Patch(
            str(p, "title"), str(p, "folder"),
            p.has("visibility") ? Visibility.parse(str(p, "visibility")) : null,
            p.has("roles") ? strings(p, "roles") : null,
            state == null ? null : state.toString());
        ChartRecord r = g.charts().update(guard(g, state), str(req, "id", ""), patch, revision);
        Stars st = starsOf(g, r.id()).of(r);
        Grant n = again(g);
        if (n.permissions().readStatus(n.user(), r) != ReadStatus.OK) {
            throw new ChartException(ChartException.Code.NO_ACCESS,
                "Saved, but your access to this chart changed meanwhile: it is no longer shown.");
        }
        JsonObject out = new JsonObject();
        out.add("chart", st.on(full(r, ChartService.access(n.permissions(), n.user(), r))));
        return out;
    }

    /** Deletes the chart at the revision the user confirmed ({@code revision}, required). */
    JsonObject delete(JsonObject req) throws Exception {
        String id = str(req, "id", "");
        long revision = lng(req, "revision", -1);
        if (revision < 0) {
            throw new ChartException(ChartException.Code.INVALID, "Which revision of the chart to delete is missing.");
        }
        Grant g = authority.now();
        g.charts().delete(guard(g, null), id, revision);
        JsonObject out = new JsonObject();
        out.addProperty("id", id);
        return out;
    }

    /**
     * Stars or unstars a chart. Once the star is stored the answer says so, whatever follows:
     * the count is read afterwards, and when that read fails the answer goes without a count
     * ({@code stars} null) and says why ({@code countProblem}), never as a failed star.
     */
    JsonObject star(JsonObject req) throws Exception {
        String id = str(req, "id", "").trim();
        boolean on = bool(req, "on", true);
        Grant g = authority.now();
        String own = g.charts().star(guard(g, null), id, on);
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
        Grant n = again(g);
        JsonObject out = new JsonObject();
        out.addProperty("id", own);
        out.addProperty("starred", on);
        boolean readable = chart != null && n.permissions().canRead(n.user(), chart);
        out.addProperty("stars", readable && count != null ? ChartService.shownStars(chart, count) : null);
        if (countProblem != null) {
            out.addProperty("countProblem", countProblem);
        }
        return out;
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
        o.addProperty("folder", r.folder());
        o.addProperty("visibility", r.visibility().key());
        o.add("roles", Json.array(a.canEdit() || a.mine() ? r.shareRoles() : List.of()));
        o.addProperty("owner", r.ownerName());
        o.addProperty("mine", a.mine());
        o.addProperty("canEdit", a.canEdit());
        o.addProperty("canShare", a.canShare());
        o.addProperty("updatedAt", r.updatedAt());
        o.addProperty("revision", r.revision());
        return o;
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
