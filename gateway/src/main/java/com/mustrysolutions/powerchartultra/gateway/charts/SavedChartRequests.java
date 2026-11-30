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
import com.mustrysolutions.powerchartultra.gateway.history.PathRules;

/**
 * The saved-chart requests of one chart ({@code charts.list}, {@code charts.open},
 * {@code charts.create}, {@code charts.update}, {@code charts.delete}, {@code charts.star}) for
 * the session's user, and the answers as the browser reads them: a chart's summary, the chart
 * with its state, its star and star count. What the user may do is decided by
 * {@link ChartService} and {@link ChartPermissions}; what a state may hold by
 * {@link ChartStateRules}.
 */
public final class SavedChartRequests {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    private final ChartService charts;
    private final ChartUser user;
    private final int maxPens;
    private final PathRules rules;
    private final Runnable beforeWrite;

    /** For one request: the configuration's charts, the session's user, and the configuration's pen limit and tag rules. */
    public SavedChartRequests(ChartService charts, ChartUser user, int maxPens, PathRules rules) {
        this(charts, user, maxPens, rules, () -> { });
    }

    /**
     * As above, with {@code beforeWrite} run just before a chart or star is written: it throws
     * when the write may no longer happen (the chart switched to another configuration while the
     * request waited).
     */
    public SavedChartRequests(ChartService charts, ChartUser user, int maxPens, PathRules rules, Runnable beforeWrite) {
        this.charts = charts;
        this.user = user;
        this.maxPens = maxPens;
        this.rules = rules;
        this.beforeWrite = beforeWrite;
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

    /** The charts the user may open, and their favourites. */
    JsonObject list() throws Exception {
        // Saved charts list without favourites when those are unavailable (their table could
        // not be created): the list then says why instead of failing.
        Set<String> starred = Set.of();
        Map<String, Integer> counts = Map.of();
        List<ChartService.Favourite> favs = List.of();
        String favouritesProblem = null;
        try {
            starred = charts.starredIds(user);
            counts = charts.starCounts();
            favs = charts.favourites(user);
        } catch (ChartException e) {
            if (charts.favouritesProblem() == null) {
                throw e;
            }
            favouritesProblem = e.getMessage();
        }
        JsonArray items = new JsonArray();
        for (ChartRecord r : charts.list(user)) {
            items.add(stars(summary(r, charts.access(user, r)), r, starred.contains(r.id()),
                favouritesProblem != null ? null : counts.getOrDefault(r.id(), 0)));
        }
        // A star whose chart the user can no longer open says why, by its id and status only.
        JsonArray favourites = new JsonArray();
        for (ChartService.Favourite f : favs) {
            JsonObject o = new JsonObject();
            o.addProperty("id", f.chartId());
            o.addProperty("status", f.status().key());
            o.addProperty("starredAt", f.starredAt());
            if (f.removedAt() > 0) {
                o.addProperty("removedAt", f.removedAt());
            }
            if (f.chart() != null) {
                o.add("chart", stars(summary(f.chart(), charts.access(user, f.chart())), f.chart(), true,
                    counts.getOrDefault(f.chartId(), 0)));
            }
            favourites.add(o);
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.add("favourites", favourites);
        out.addProperty("canStar", user.authenticated());
        if (favouritesProblem != null) {
            out.addProperty("favouritesProblem", favouritesProblem);
        }
        return out;
    }

    JsonObject open(JsonObject req) throws Exception {
        ChartService.Opened o = charts.open(user, str(req, "id", ""));
        JsonObject out = new JsonObject();
        out.addProperty("status", o.status().key());
        if (o.chart() != null) {
            out.add("chart", stars(full(o.chart(), o.access()), o.chart()));
        }
        return out;
    }

    JsonObject create(JsonObject req) throws Exception {
        JsonObject state = obj(req, "state");
        ChartStateRules.validate(maxPens, rules, state);
        beforeWrite.run();
        ChartRecord r = charts.create(user, str(req, "title", ""), str(req, "folder", ""),
            Visibility.parse(str(req, "visibility", "private")), strings(req, "roles"),
            state == null ? "{}" : state.toString());
        JsonObject out = new JsonObject();
        out.add("chart", stars(full(r, charts.access(user, r)), r, false, 0));
        return out;
    }

    JsonObject update(JsonObject req) throws Exception {
        JsonObject p = obj(req, "patch");
        if (p == null) {
            throw new IllegalArgumentException("Nothing to change.");
        }
        JsonObject state = obj(p, "state");
        ChartStateRules.validate(maxPens, rules, state);
        ChartService.Patch patch = new ChartService.Patch(
            str(p, "title"), str(p, "folder"),
            p.has("visibility") ? Visibility.parse(str(p, "visibility")) : null,
            p.has("roles") ? strings(p, "roles") : null,
            state == null ? null : state.toString());
        beforeWrite.run();
        ChartRecord r = charts.update(user, str(req, "id", ""), patch, lng(req, "revision", 0));
        JsonObject out = new JsonObject();
        out.add("chart", stars(full(r, charts.access(user, r)), r));
        return out;
    }

    JsonObject delete(JsonObject req) throws Exception {
        String id = str(req, "id", "");
        beforeWrite.run();
        charts.delete(user, id);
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
        beforeWrite.run();
        String own = charts.star(user, id, on);
        JsonObject out = new JsonObject();
        out.addProperty("id", own);
        out.addProperty("starred", on);
        // The count only for a chart the user may still open.
        try {
            ChartService.Opened o = charts.open(user, own);
            out.addProperty("stars", o.chart() == null ? null : ChartService.shownStars(o.chart(), charts.starCount(own)));
        } catch (Exception e) {
            log.debugf("Star count of chart %s could not be read: %s", own, e.toString());
            out.addProperty("stars", (Number) null);
            out.addProperty("countProblem", messageOf(e));
        }
        return out;
    }

    // ----- answers -----

    /** Whether the user starred the chart, and for a shared chart how many people did (never who). */
    static JsonObject stars(JsonObject o, ChartRecord r, boolean starred, Integer count) {
        o.addProperty("starred", starred);
        o.addProperty("stars", count == null ? null : ChartService.shownStars(r, count));
        return o;
    }

    /**
     * The chart with its star, when favourites can be read. When they cannot (their table is
     * unavailable, or the database failed just now) the chart still goes out, without saying
     * whether it is starred, and with why: a chart that was saved is never reported as not saved
     * for its favourites.
     */
    JsonObject stars(JsonObject o, ChartRecord r) {
        try {
            return stars(o, r, charts.isStarred(user, r.id()), r.visibility() == Visibility.PRIVATE ? 0 : charts.starCount(r.id()));
        } catch (Exception e) {
            String problem = charts.favouritesProblem();
            log.debugf("Favourites of chart %s could not be read: %s", r.id(), e.toString());
            o.addProperty("stars", (Number) null);
            o.addProperty("favouritesProblem", problem != null ? "Favourites are unavailable: " + problem : messageOf(e));
            return o;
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
