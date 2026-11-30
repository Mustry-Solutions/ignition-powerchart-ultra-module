package com.mustrysolutions.powerchartultra.gateway.charts;

import static com.mustrysolutions.powerchartultra.gateway.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.Json.obj;
import static com.mustrysolutions.powerchartultra.gateway.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.Json.strings;

import java.util.List;
import java.util.Map;
import java.util.Set;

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
 * starts, right before each write (the write then runs under what it gives, the user's current
 * permissions included), and once more after the chart database has been read, right before the
 * answer is put together, which then reads nothing. That last {@link Grant} decides what goes out:
 * a chart the user may no longer read is said by its status only, a list holds only the charts
 * the user may read now. A request whose chart table or user changed meanwhile is refused as
 * stale.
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

    private final Authority authority;

    /** For one request, under what {@code authority} grants each time it is asked. */
    public SavedChartRequests(Authority authority) {
        this.authority = authority;
    }

    /** For one request that never changes what it may do: the charts, the user, the pen limit and tag rules. */
    public SavedChartRequests(ChartService charts, ChartUser user, int maxPens, PathRules rules) {
        this(() -> new Grant(charts, "", user, maxPens, rules));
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
            default -> throw new IllegalArgumentException("Unknown request: " + op);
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
        if (!now.user().source().equals(before.user().source()) || !now.user().userName().equals(before.user().userName())
                || now.user().authenticated() != before.user().authenticated()) {
            throw new ChartException(ChartException.Code.STALE, "You signed in or out while this request waited. Try again.");
        }
        return now;
    }

    /** The charts the user may open, and their favourites. */
    JsonObject list() throws Exception {
        Grant g = authority.now();
        ChartService charts = g.charts();
        // Saved charts list without favourites when those are unavailable (their table could
        // not be created): the list then says why instead of failing.
        Set<String> starred = Set.of();
        Map<String, Integer> counts = Map.of();
        List<ChartService.Favourite> favs = List.of();
        String favouritesProblem = null;
        try {
            starred = charts.starredIds(g.user());
            counts = charts.starCounts();
            favs = charts.favourites(g.user());
        } catch (ChartException e) {
            if (charts.favouritesProblem() == null) {
                throw e;
            }
            favouritesProblem = e.getMessage();
        }
        List<ChartRecord> records = charts.list(g.user());
        // (From here on nothing is read: the answer is what the user may see now.)
        Grant n = again(g);
        JsonArray items = new JsonArray();
        for (ChartRecord r : records) {
            if (n.permissions().canRead(n.user(), r)) {
                items.add(stars(summary(r, n.charts().access(n.user(), r)), r, starred.contains(r.id()),
                    favouritesProblem != null ? null : counts.getOrDefault(r.id(), 0)));
            }
        }
        // A star whose chart the user can no longer open says why, by its id and status only.
        JsonArray favourites = new JsonArray();
        for (ChartService.Favourite f : favs) {
            ReadStatus status = f.chart() == null ? f.status() : n.permissions().readStatus(n.user(), f.chart());
            JsonObject o = new JsonObject();
            o.addProperty("id", f.chartId());
            o.addProperty("status", status.key());
            o.addProperty("starredAt", f.starredAt());
            if (f.removedAt() > 0) {
                o.addProperty("removedAt", f.removedAt());
            }
            if (f.chart() != null && status == ReadStatus.OK) {
                o.add("chart", stars(summary(f.chart(), n.charts().access(n.user(), f.chart())), f.chart(), true,
                    counts.getOrDefault(f.chartId(), 0)));
            }
            favourites.add(o);
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.add("favourites", favourites);
        out.addProperty("canStar", n.user().authenticated());
        if (favouritesProblem != null) {
            out.addProperty("favouritesProblem", favouritesProblem);
        }
        return out;
    }

    JsonObject open(JsonObject req) throws Exception {
        Grant g = authority.now();
        ChartService.Opened o = g.charts().open(g.user(), str(req, "id", ""));
        Stars st = o.chart() == null ? null : starsOf(g, o.chart());
        Grant n = again(g);
        ReadStatus status = o.chart() == null ? o.status() : n.permissions().readStatus(n.user(), o.chart());
        JsonObject out = new JsonObject();
        out.addProperty("status", status.key());
        if (o.chart() != null && status == ReadStatus.OK) {
            out.add("chart", st.on(full(o.chart(), n.charts().access(n.user(), o.chart()))));
        }
        return out;
    }

    JsonObject create(JsonObject req) throws Exception {
        JsonObject state = obj(req, "state");
        // (Right before the write: it runs under what is granted now.)
        Grant g = authority.now();
        ChartStateRules.validate(g.maxPens(), g.rules(), state);
        ChartRecord r = g.charts().create(g.user(), str(req, "title", ""), str(req, "folder", ""),
            Visibility.parse(str(req, "visibility", "private")), strings(req, "roles"),
            state == null ? "{}" : state.toString());
        Grant n = again(g);
        JsonObject out = new JsonObject();
        out.add("chart", stars(full(r, n.charts().access(n.user(), r)), r, false, 0));
        return out;
    }

    JsonObject update(JsonObject req) throws Exception {
        JsonObject p = obj(req, "patch");
        if (p == null) {
            throw new IllegalArgumentException("Nothing to change.");
        }
        JsonObject state = obj(p, "state");
        Grant g = authority.now();
        ChartStateRules.validate(g.maxPens(), g.rules(), state);
        ChartService.Patch patch = new ChartService.Patch(
            str(p, "title"), str(p, "folder"),
            p.has("visibility") ? Visibility.parse(str(p, "visibility")) : null,
            p.has("roles") ? strings(p, "roles") : null,
            state == null ? null : state.toString());
        ChartRecord r = g.charts().update(g.user(), str(req, "id", ""), patch, lng(req, "revision", 0));
        Stars st = starsOf(g, r);
        Grant n = again(g);
        if (n.permissions().readStatus(n.user(), r) != ReadStatus.OK) {
            throw new ChartException(ChartException.Code.NO_ACCESS,
                "Saved, but your access to this chart changed meanwhile: it is no longer shown.");
        }
        JsonObject out = new JsonObject();
        out.add("chart", st.on(full(r, n.charts().access(n.user(), r))));
        return out;
    }

    JsonObject delete(JsonObject req) throws Exception {
        String id = str(req, "id", "");
        Grant g = authority.now();
        g.charts().delete(g.user(), id);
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
        String own = g.charts().star(g.user(), id, on);
        // The count only for a chart the user may still open.
        ChartRecord chart = null;
        Integer count = null;
        String countProblem = null;
        try {
            ChartService.Opened o = g.charts().open(g.user(), own);
            chart = o.chart();
            count = chart == null ? null : g.charts().starCount(own);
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

    /** A chart's star as read: whether the user starred it and how many did, or why that is not known. */
    record Stars(boolean starred, Integer count, String problem) {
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
     * The chart's star, read now. When favourites cannot be read (their table is unavailable, or
     * the database failed just now) the chart still goes out, without saying whether it is
     * starred, and with why: a chart that was saved is never reported as not saved for its
     * favourites.
     */
    private static Stars starsOf(Grant g, ChartRecord r) {
        ChartService charts = g.charts();
        try {
            boolean starred = charts.isStarred(g.user(), r.id());
            int count = r.visibility() == Visibility.PRIVATE ? 0 : charts.starCount(r.id());
            return new Stars(starred, ChartService.shownStars(r, count), null);
        } catch (Exception e) {
            String problem = charts.favouritesProblem();
            log.debugf("Favourites of chart %s could not be read: %s", r.id(), e.toString());
            return new Stars(false, null, problem != null ? "Favourites are unavailable: " + problem : messageOf(e));
        }
    }

    static JsonObject summary(ChartRecord r, ChartService.Access a) {
        JsonObject o = new JsonObject();
        o.addProperty("id", r.id());
        o.addProperty("title", r.title());
        o.addProperty("folder", r.folder());
        o.addProperty("visibility", r.visibility().key());
        o.add("roles", Json.array(r.shareRoles()));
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
