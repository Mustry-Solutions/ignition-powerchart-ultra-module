package com.mustrysolutions.powerchartultra.gateway.perspective;

import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.integer;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.obj;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.objects;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.strings;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegate;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;

import com.mustrysolutions.powerchartultra.gateway.alarms.AlarmOverlay;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartRecord;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartService;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.charts.Visibility;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.history.Series;
import com.mustrysolutions.powerchartultra.gateway.tags.TagBrowser;
import com.mustrysolutions.powerchartultra.gateway.tags.TagInfo;
import com.mustrysolutions.powerchartultra.gateway.tags.TagInfoReader;

/**
 * The gateway side of one PowerChart Ultra on screen. The browser sends {@code request}
 * events ({@code {rid, op, ...}}); each runs on the module's threads and is answered with a
 * {@code response} event ({@code {rid, ok, data}} or {@code {rid, ok: false, error}}).
 * History goes out per pen as {@code series} events, live values as {@code live} events.
 *
 * <p>Nothing in a request is trusted: the user comes from the session, the configuration
 * from the component's own props on the gateway, and every tag path, range and chart
 * action is checked here before it reaches a tag, a historian or the chart table.
 */
public final class PowerChartDelegate extends ComponentModelDelegate {

    /** Most points a pen sends raw, whatever the browser asks. */
    static final int MAX_RAW_LIMIT = 30_000;
    /** Most slices of an aggregated pen. */
    static final int MAX_BUCKETS = 5_000;
    /** Most points in one export page. */
    static final int MAX_EXPORT_PAGE = 50_000;

    private final Services services;
    private final AtomicLong latestHistory = new AtomicLong();
    private volatile LiveFeed live;
    private volatile TagInfoReader infos;

    public PowerChartDelegate(Component component, Services services) {
        super(component);
        this.services = services;
    }

    @Override
    protected void onStartup() {
        TagManager tags = session().getTagManager();
        infos = new TagInfoReader(tags);
        live = new LiveFeed(tags, services.scheduler(), msg -> fireEvent("live", msg));
    }

    @Override
    protected void onShutdown() {
        LiveFeed l = live;
        if (l != null) {
            l.stop();
        }
    }

    private Session session() {
        return component.getSession();
    }

    @Override
    public void handleEvent(EventFiredMsg message) {
        if (!"request".equals(message.getEventName())) {
            return;
        }
        JsonObject req = message.getEvent();
        String id = str(req, "rid", "");
        String op = str(req, "op", "");
        if ("history".equals(op)) {
            latestHistory.accumulateAndGet(lng(req, "seq", 0), Math::max);
        }
        // Props live on the session's queue: read the configuration there, run the request
        // on the module's threads.
        session().queue().runOrSubmit(this::configurationName).whenComplete((name, error) -> {
            if (error != null) {
                Throwable cause = error instanceof java.util.concurrent.CompletionException && error.getCause() != null
                    ? error.getCause() : error;
                replyError(id, cause instanceof ChartException ce ? ce.key() : "error",
                    cause.getMessage() == null ? "The chart's configuration prop could not be read." : cause.getMessage());
                return;
            }
            try {
                services.requests().submit(() -> run(id, op, req, name));
            } catch (RejectedExecutionException e) {
                replyError(id, "busy", "The gateway is busy. Try again in a moment.");
            }
        });
    }

    /** The configuration name of the request being run on this thread. */
    private final ThreadLocal<String> requestConfiguration = new ThreadLocal<>();

    private void run(String id, String op, JsonObject req, String configurationName) {
        requestConfiguration.set(configurationName);
        try {
            JsonObject data = dispatch(op, req);
            JsonObject msg = new JsonObject();
            msg.addProperty("rid", id);
            msg.addProperty("ok", true);
            msg.add("data", data);
            fireEvent("response", msg);
        } catch (ChartException e) {
            replyError(id, e.key(), e.getMessage());
        } catch (SecurityException e) {
            replyError(id, "forbidden", e.getMessage());
        } catch (IllegalArgumentException e) {
            replyError(id, "invalid", e.getMessage());
        } catch (Exception e) {
            log.debugf("Request %s failed: %s", op, e.toString());
            replyError(id, "error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        } finally {
            requestConfiguration.remove();
        }
    }

    /** The configuration this request runs under, read from the props on the session queue. */
    private String currentConfiguration() throws ChartException {
        String name = requestConfiguration.get();
        if (name == null) {
            throw new ChartException(Code.NOT_CONFIGURED, "No configuration for this request.");
        }
        return name;
    }

    private void replyError(String id, String code, String message) {
        JsonObject err = new JsonObject();
        err.addProperty("code", code);
        err.addProperty("message", message == null ? "" : message);
        JsonObject msg = new JsonObject();
        msg.addProperty("rid", id);
        msg.addProperty("ok", false);
        msg.add("error", err);
        fireEvent("response", msg);
    }

    JsonObject dispatch(String op, JsonObject req) throws Exception {
        return switch (op) {
            case "init" -> init();
            case "browse" -> browse(req);
            case "search" -> search(req);
            case "tagInfo" -> tagInfo(req);
            case "history" -> history(req);
            case "export" -> exportPage(req);
            case "live" -> live(req);
            case "alarms" -> alarms(req);
            case "charts.list" -> listCharts();
            case "charts.open" -> openChart(req);
            case "charts.create" -> createChart(req);
            case "charts.update" -> updateChart(req);
            case "charts.delete" -> deleteChart(req);
            default -> throw new IllegalArgumentException("Unknown request: " + op);
        };
    }

    // ----- who and which configuration -----

    /** The session's user; never anything the browser sends. */
    ChartUser user() {
        WebAuthStatus s = session().getWebAuthStatus();
        if (s == null || !s.isAuthenticated() || s.getUser().isEmpty()) {
            return ChartUser.ANONYMOUS;
        }
        WebAuthUser u = s.getUser().get();
        String display = (u.getFirstName().orElse("") + " " + u.getLastName().orElse("")).trim();
        Set<String> roles = new TreeSet<>(String.CASE_INSENSITIVE_ORDER);
        roles.addAll(u.getRoles());
        return new ChartUser(s.getIdp().orElse(""), u.getUserName(), display.isEmpty() ? u.getUserName() : display,
            roles, true);
    }

    /**
     * The configuration named by the component's {@code configuration} prop, read on the
     * gateway. Unset means "default"; a value that cannot be read fails closed.
     */
    String configurationName() throws ChartException {
        Optional<QualifiedValue> v;
        try {
            v = component.getPropertyTreeOf(PropertyType.props).read("configuration");
        } catch (RuntimeException e) {
            throw new ChartException(Code.NOT_CONFIGURED, "The chart's configuration prop could not be read.", e);
        }
        Object o = v.map(QualifiedValue::getValue).orElse(null);
        if (!loggedConfig) {
            loggedConfig = true;
            log.debugf("configuration prop: %s (%s)", o, o == null ? "null" : o.getClass().getName());
        }
        String name;
        if (o == null) {
            name = "";
        } else if (o instanceof JsonElement je) {
            if (!je.isJsonPrimitive()) {
                throw new ChartException(Code.NOT_CONFIGURED, "The chart's configuration prop must be text.");
            }
            name = je.getAsString();
        } else {
            name = o.toString();
        }
        name = name.trim();
        return name.isEmpty() ? "default" : name;
    }

    private volatile boolean loggedConfig;

    private Configurations.Active configuration() throws ChartException {
        String name = currentConfiguration();
        return services.configurations().find(name).orElseThrow(() -> new ChartException(Code.NOT_CONFIGURED,
            "No PowerChart Ultra configuration named '" + name + "'. Create it on the gateway under "
                + "Platform > PowerChart Ultra, or set the component's configuration prop."));
    }

    private ChartService charts(Configurations.Active a) throws ChartException {
        if (a.charts() == null) {
            throw new ChartException(Code.NOT_CONFIGURED, a.problem() != null ? a.problem()
                : "Configuration '" + a.name() + "' has no database connection, so charts cannot be saved.");
        }
        return a.charts();
    }

    private JsonObject init() throws ChartException {
        ChartUser user = user();
        JsonObject out = new JsonObject();
        JsonObject u = new JsonObject();
        u.addProperty("authenticated", user.authenticated());
        u.addProperty("userName", user.userName());
        u.addProperty("displayName", user.displayName());
        u.addProperty("source", user.source());
        u.add("roles", Json.array(new ArrayList<>(user.roles())));
        out.add("user", u);
        String name = currentConfiguration();
        Optional<Configurations.Active> found = services.configurations().find(name);
        JsonObject c = new JsonObject();
        c.addProperty("name", name);
        c.addProperty("exists", found.isPresent());
        if (found.isPresent()) {
            Configurations.Active a = found.get();
            ChartConfiguration cfg = a.config();
            ChartPermissions p = cfg.permissions();
            c.addProperty("savesCharts", a.charts() != null);
            if (a.problem() != null) {
                c.addProperty("problem", a.problem());
            }
            c.addProperty("maxPens", cfg.maxPens());
            c.addProperty("maxRangeMs", cfg.maxRangeMillis());
            c.addProperty("maxExportPoints", cfg.maxExportPoints());
            c.addProperty("alarms", !cfg.alarmJournal().isEmpty());
            c.addProperty("restrictedRoots", !cfg.browseRoots().isEmpty());
            u.addProperty("canSave", a.charts() != null && p.canSave(user));
            u.addProperty("canShare", a.charts() != null && p.canShare(user));
            u.addProperty("isAdmin", p.isAdmin(user));
        } else {
            c.addProperty("problem", "No PowerChart Ultra configuration named '" + name
                + "'. Create it on the gateway under Platform > PowerChart Ultra.");
            u.addProperty("canSave", false);
            u.addProperty("canShare", false);
            u.addProperty("isAdmin", false);
        }
        out.add("configuration", c);
        return out;
    }

    // ----- tags -----

    private TagBrowser browser(PathRules rules) {
        return new TagBrowser(session().getTagManager(),
            () -> services.context().getTagManager().getTagProviderNames(), rules, infos);
    }

    private JsonObject browse(JsonObject req) throws Exception {
        PathRules rules = configuration().config().pathRules();
        String path = str(req, "path");
        TagBrowser b = browser(rules);
        JsonObject out = new JsonObject();
        out.add("items", TagBrowser.toJson(path == null || path.isBlank() ? b.roots() : b.children(path)));
        return out;
    }

    private JsonObject search(JsonObject req) throws Exception {
        PathRules rules = configuration().config().pathRules();
        String q = str(req, "query", "");
        if (q.length() > 200) {
            throw new IllegalArgumentException("Search text is too long.");
        }
        return browser(rules).search(q);
    }

    /** Info for pens that came from a saved chart or URL; refused paths say so per path. */
    private JsonObject tagInfo(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        PathRules rules = cfg.pathRules();
        List<String> paths = strings(req, "paths");
        if (paths.size() > cfg.maxPens() * 2 + 10) {
            throw new IllegalArgumentException("Too many tags.");
        }
        JsonObject items = new JsonObject();
        List<TagRef> ok = new ArrayList<>();
        for (String p : paths) {
            Optional<TagRef> t = rules.allowedTag(p);
            if (t.isEmpty()) {
                items.add(p, error("forbidden", "This tag is outside the tags this chart may use."));
            } else {
                ok.add(t.get());
            }
        }
        Map<String, TagInfo> info = infos.readAll(ok);
        for (TagRef t : ok) {
            TagInfo i = info.get(t.full().toLowerCase(Locale.ROOT));
            if (i == null || !i.exists()) {
                items.add(t.full(), error("notFound", "This tag does not exist."));
            } else if (i.historyEnabled() && !rules.allowsHistorian(i.historyProvider())) {
                items.add(t.full(), error("forbidden", "This tag's historian is not allowed here."));
            } else {
                items.add(t.full(), i.toJson());
            }
        }
        JsonObject out = new JsonObject();
        out.add("items", items);
        return out;
    }

    private static JsonObject error(String code, String message) {
        JsonObject e = new JsonObject();
        e.addProperty("error", code);
        e.addProperty("message", message);
        return e;
    }

    /** A pen path the configuration allows, with its info, or an exception saying why not. */
    private TagRef checkedTag(ChartConfiguration cfg, String path) throws Exception {
        PathRules rules = cfg.pathRules();
        TagRef tag = rules.allowedTag(path)
            .orElseThrow(() -> new SecurityException("This tag is outside the tags this chart may use: " + path));
        if (!rules.historians().isEmpty()) {
            TagInfo i = infos.read(tag);
            if (i == null || !rules.allowsHistorian(i.historyProvider())) {
                throw new SecurityException("This tag's historian is not allowed here: " + path);
            }
        }
        return tag;
    }

    private void checkRange(ChartConfiguration cfg, long start, long end) {
        if (start <= 0 || end <= start) {
            throw new IllegalArgumentException("The time range is not valid.");
        }
        if (end - start > cfg.maxRangeMillis() + 60_000) {
            throw new IllegalArgumentException("The time range is longer than the " + cfg.maxRangeDays()
                + " days this chart allows.");
        }
    }

    // ----- history -----

    private JsonObject history(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        long seq = lng(req, "seq", 0);
        List<JsonObject> pens = objects(req, "pens");
        if (pens.size() > cfg.maxPens()) {
            throw new IllegalArgumentException("A chart here has at most " + cfg.maxPens() + " pens.");
        }
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        int rawLimit = Math.max(100, Math.min(MAX_RAW_LIMIT, integer(req, "rawLimit", 5000)));
        int buckets = Math.max(10, Math.min(MAX_BUCKETS, integer(req, "buckets", 1000)));
        HistoryService history = new HistoryService(session().getTagHistoryManager());

        // Each pen goes to the browser as its own "series" event as soon as it is read, so
        // pens appear as they load and no single message carries the whole chart.
        List<CompletableFuture<Void>> futures = new ArrayList<>();
        for (JsonObject pen : pens) {
            String key = str(pen, "key", "");
            String path = str(pen, "path", "");
            boolean discrete = bool(pen, "discrete", false);
            futures.add(CompletableFuture.supplyAsync(() -> {
                if (seq > 0 && seq < latestHistory.get()) {
                    return error("stale", "A newer request replaced this one.");
                }
                try {
                    TagRef tag = checkedTag(cfg, path);
                    return history.query(tag, start, end, rawLimit, buckets, discrete).toJson();
                } catch (SecurityException e) {
                    return error("forbidden", e.getMessage());
                } catch (Exception e) {
                    return error("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
                }
            }, services.queries()).thenAccept(series -> sendSeries(seq, key, series)));
        }
        int failed = 0;
        for (CompletableFuture<Void> f : futures) {
            try {
                f.get(150, TimeUnit.SECONDS);
            } catch (Exception ex) {
                failed++;
            }
        }
        JsonObject out = new JsonObject();
        out.addProperty("seq", seq);
        out.addProperty("pens", pens.size());
        out.addProperty("timedOut", failed);
        return out;
    }

    private void sendSeries(long seq, String key, JsonObject series) {
        JsonObject msg = new JsonObject();
        msg.addProperty("seq", seq);
        msg.addProperty("key", key);
        msg.add("series", series);
        fireEvent("series", msg);
    }

    /**
     * One page of raw points for an export, in time order without bounding values.
     * {@code skip} points stored exactly at {@code start} were in the previous page.
     */
    private JsonObject exportPage(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        TagRef tag = checkedTag(cfg, str(req, "path", ""));
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        int skip = Math.max(0, integer(req, "skip", 0));
        int limit = Math.max(1000, Math.min(MAX_EXPORT_PAGE, integer(req, "limit", 20_000)));
        HistoryService history = new HistoryService(session().getTagHistoryManager());
        Series page = new Series(Series.Mode.RAW);
        boolean complete = history.readExport(tag, start, end, limit + skip, page);
        Series out = new Series(Series.Mode.RAW);
        int skipped = 0;
        for (int i = 0; i < page.size(); i++) {
            if (skipped < skip && page.time(i) == start) {
                skipped++;
                continue;
            }
            if (page.time(i) < start || page.time(i) > end) {
                continue;
            }
            out.add(page.time(i), page.value(i), page.quality(i));
        }
        JsonObject o = out.toJson();
        o.addProperty("done", complete);
        if (!complete && out.size() > 0) {
            long last = out.time(out.size() - 1);
            int same = 0;
            for (int i = out.size() - 1; i >= 0 && out.time(i) == last; i--) {
                same++;
            }
            if (last == start) {
                same += skip;
            }
            o.addProperty("nextStart", last);
            o.addProperty("nextSkip", same);
        } else if (!complete) {
            o.addProperty("done", true);
        }
        return o;
    }

    private JsonObject live(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        List<JsonObject> pens = objects(req, "pens");
        if (pens.size() > cfg.maxPens()) {
            throw new IllegalArgumentException("A chart here has at most " + cfg.maxPens() + " pens.");
        }
        Map<String, TagRef> want = new LinkedHashMap<>();
        JsonArray refused = new JsonArray();
        for (JsonObject pen : pens) {
            String key = str(pen, "key", "");
            try {
                want.put(key, checkedTag(cfg, str(pen, "path", "")));
            } catch (SecurityException e) {
                refused.add(key);
            }
        }
        live.set(want, lng(req, "interval", 500));
        JsonObject out = new JsonObject();
        out.addProperty("subscribed", want.size());
        out.add("refused", refused);
        return out;
    }

    private JsonObject alarms(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        List<TagRef> tags = new ArrayList<>();
        for (String p : strings(req, "paths")) {
            if (tags.size() >= cfg.maxPens()) {
                break;
            }
            try {
                tags.add(checkedTag(cfg, p));
            } catch (SecurityException ignored) {
                // A pen that is not allowed has no alarms to show either.
            }
        }
        if (cfg.alarmJournal().isEmpty()) {
            throw new ChartException(Code.NOT_CONFIGURED, "No alarm journal is set in this configuration.");
        }
        return new AlarmOverlay(services.context().getAlarmManager()).query(cfg.alarmJournal(), tags, start, end);
    }

    // ----- saved charts -----

    private JsonObject listCharts() throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        JsonArray items = new JsonArray();
        for (ChartRecord r : charts.list(user)) {
            items.add(summary(r, charts.access(user, r)));
        }
        services.configurations().markHealthy(currentConfiguration());
        JsonObject out = new JsonObject();
        out.add("items", items);
        return out;
    }

    private static JsonObject summary(ChartRecord r, ChartService.Access a) {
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

    private JsonObject full(ChartRecord r, ChartService.Access a) {
        JsonObject o = summary(r, a);
        JsonElement state;
        try {
            state = JsonParser.parseString(r.state());
        } catch (RuntimeException e) {
            state = new JsonObject();
        }
        o.add("state", state);
        return o;
    }

    private JsonObject openChart(JsonObject req) throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        ChartService.Opened o = charts.open(user, str(req, "id", ""));
        JsonObject out = new JsonObject();
        out.addProperty("status", o.status().key());
        if (o.chart() != null) {
            out.add("chart", full(o.chart(), o.access()));
        }
        return out;
    }

    private JsonObject createChart(JsonObject req) throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        JsonObject state = obj(req, "state");
        ChartRecord r = charts.create(user, str(req, "title", ""), str(req, "folder", ""),
            Visibility.parse(str(req, "visibility", "private")), strings(req, "roles"),
            state == null ? "{}" : state.toString());
        JsonObject out = new JsonObject();
        out.add("chart", full(r, charts.access(user, r)));
        return out;
    }

    private JsonObject updateChart(JsonObject req) throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        JsonObject p = obj(req, "patch");
        if (p == null) {
            throw new IllegalArgumentException("Nothing to change.");
        }
        JsonObject state = obj(p, "state");
        ChartService.Patch patch = new ChartService.Patch(
            str(p, "title"), str(p, "folder"),
            p.has("visibility") ? Visibility.parse(str(p, "visibility")) : null,
            p.has("roles") ? strings(p, "roles") : null,
            state == null ? null : state.toString());
        ChartRecord r = charts.update(user, str(req, "id", ""), patch, lng(req, "revision", 0));
        JsonObject out = new JsonObject();
        out.add("chart", full(r, charts.access(user, r)));
        return out;
    }

    private JsonObject deleteChart(JsonObject req) throws Exception {
        ChartService charts = charts(configuration());
        String id = str(req, "id", "");
        charts.delete(user(), id);
        JsonObject out = new JsonObject();
        out.addProperty("id", id);
        return out;
    }
}
