package com.mustrysolutions.powerchartultra.gateway.perspective;

import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.integer;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.obj;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.objects;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.strings;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicLong;

import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.perspective.common.api.PropertyType;
import com.inductiveautomation.perspective.common.property.Origin;
import com.inductiveautomation.perspective.gateway.api.Component;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegate;
import com.inductiveautomation.perspective.gateway.api.Session;
import com.inductiveautomation.perspective.gateway.api.WebAuthStatus;
import com.inductiveautomation.perspective.gateway.messages.EventFiredMsg;
import com.inductiveautomation.perspective.gateway.property.PropertyTree;

import com.mustrysolutions.powerchartultra.gateway.alarms.AlarmOverlay;
import com.mustrysolutions.powerchartultra.gateway.annotations.HistorianNotes;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartRecord;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartService;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.charts.Visibility;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.ExportPager;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;
import com.mustrysolutions.powerchartultra.gateway.tags.TagBrowser;
import com.mustrysolutions.powerchartultra.gateway.tags.TagInfo;
import com.mustrysolutions.powerchartultra.gateway.tags.TagInfoReader;

/**
 * The gateway side of one PowerChart Ultra on screen. The browser sends {@code request}
 * events ({@code {rid, op, ...}}); each runs on the module's threads and is answered with a
 * {@code response} event ({@code {rid, ok, data}} or {@code {rid, ok: false, error}}).
 * History goes out per pen as {@code series} events, live values as {@code live} events.
 * History, bars and export pages are read on the session's {@link ReadQueue} and answered when
 * read ({@link HistoryRequests}, {@link ExportPager}): no request thread waits for a historian,
 * so the chart's other requests (and every other chart's) never queue behind history.
 *
 * <p>Nothing in a request is trusted: the user comes from the session, the configuration
 * from the component's own props on the gateway, and every tag path, range and chart
 * action is checked here before it reaches a tag, a historian or the chart table.
 */
public final class PowerChartDelegate extends ComponentModelDelegate {

    private final Services services;
    private final ExportPager exports = new ExportPager();
    private volatile HistoryRequests history;
    private volatile ReadQueue reads;
    private volatile String sessionId;
    private volatile LiveFeed live;
    private volatile TagInfoReader infos;

    public PowerChartDelegate(Component component, Services services) {
        super(component);
        this.services = services;
    }

    /**
     * The configuration name, from the component's {@code configuration} prop: read when the
     * component starts and then followed for changes made on the gateway (bindings,
     * scripts), never for changes written by the browser. A public prop can be written from
     * the browser, and the configuration decides what the chart may do.
     */
    private volatile String configName;
    private PropertyTree.Subscription configSubscription;

    @Override
    protected void onStartup() {
        TagManager tags = session().getTagManager();
        infos = new TagInfoReader(tags);
        live = new LiveFeed(tags, services.scheduler(), msg -> fireEvent("live", msg), this::liveAllowed,
            this::liveMaxPens);
        sessionId = String.valueOf(session().getSessionId());
        reads = services.reads().acquire(sessionId);
        history = new HistoryRequests((cancelled, deadline) -> new HistoryService(session().getTagHistoryManager(),
            () -> stopped || cancelled.getAsBoolean(), deadline), reads, services.scheduler(), () -> stopped,
            this::sendSeries);
        session().queue().runOrSubmit(() -> {
            PropertyTree props = component.getPropertyTreeOf(PropertyType.props);
            configName = nameOf(props.read("configuration").map(QualifiedValue::getValue).orElse(null));
            configSubscription = props.subscribe("configuration", Origin.allBut(Origin.Browser),
                ev -> configName = nameOf(ev.json));
        });
    }

    /** The component has shut down (its page left, its session closed): reads under way are given up. */
    private volatile boolean stopped;

    @Override
    protected void onShutdown() {
        stopped = true;
        LiveFeed l = live;
        if (l != null) {
            l.stop();
        }
        PropertyTree.Subscription sub = configSubscription;
        if (sub != null) {
            sub.unsubscribe();
        }
        exports.clear();
        if (sessionId != null) {
            services.reads().release(sessionId);
        }
    }

    /** A configuration name from a prop value; anything but text names nothing usable. */
    static String nameOf(Object o) {
        String name;
        if (o == null) {
            name = "";
        } else if (o instanceof JsonElement je) {
            if (je.isJsonNull()) {
                name = "";
            } else if (!je.isJsonPrimitive()) {
                return "\u0000invalid";
            } else {
                name = je.getAsString();
            }
        } else {
            name = o.toString();
        }
        name = name.trim();
        return name.isEmpty() ? "default" : name;
    }

    /** Whether live values of this tag may still go out under the current configuration. */
    private boolean liveAllowed(TagRef tag) {
        Optional<Configurations.Active> a = services.configurations().find(configName);
        if (a.isEmpty()) {
            return false;
        }
        Configurations.Active act = a.get();
        noticeActive(act);
        // Live values are tag reads: the browse roots decide, not the historians, and
        // nothing here blocks the shared live scheduler.
        return act.config().pathRules().allowsTag(tag);
    }

    private volatile Configurations.Active lastActive;

    /** A configuration other than the one last used (changed, or another name): what was read under the old one is forgotten. */
    private void noticeActive(Configurations.Active act) {
        if (act != lastActive) {
            lastActive = act;
            TagInfoReader r = infos;
            if (r != null) {
                r.clear();
            }
        }
    }

    /** The configuration's pen limit now, for live subscriptions made under an older one. */
    private int liveMaxPens() {
        return services.configurations().find(configName).map(a -> a.config().penLimit()).orElse(0);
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
        HistoryRequests h = history;
        if ("history".equals(op) && h != null) {
            h.arrived(str(req, "stream", ""), lng(req, "seq", 0));
        }
        // The configuration name is read on the session's queue at startup; a request that
        // arrives before that waits for it on the same queue.
        session().queue().runOrSubmit(() -> configName).whenComplete((name, error) -> {
            if (error != null || name == null) {
                replyError(id, "notConfigured", "The chart has not started yet. Try again in a moment.");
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
            // (History, bars and export pages answer once read; the rest at once.)
            CompletableFuture<JsonObject> later = dispatchLater(op, req, configurationName);
            if (later != null) {
                later.whenComplete((data, error) -> {
                    if (error != null) {
                        replyFailure(id, op, error);
                    } else {
                        replyOk(id, data);
                    }
                });
                return;
            }
            replyOk(id, dispatch(op, req));
        } catch (Exception e) {
            replyFailure(id, op, e);
        } finally {
            requestConfiguration.remove();
        }
    }

    private void replyOk(String id, JsonObject data) {
        JsonObject msg = new JsonObject();
        msg.addProperty("rid", id);
        msg.addProperty("ok", true);
        msg.add("data", data);
        fireEvent("response", msg);
    }

    private void replyFailure(String id, String op, Throwable t) {
        Throwable e = t instanceof java.util.concurrent.CompletionException && t.getCause() != null ? t.getCause() : t;
        if (e instanceof ChartException c) {
            replyError(id, c.key(), c.getMessage());
        } else if (e instanceof SecurityException) {
            replyError(id, "forbidden", e.getMessage());
        } else if (e instanceof IllegalArgumentException) {
            replyError(id, "invalid", e.getMessage());
        } else if (e instanceof RejectedExecutionException) {
            replyError(id, "busy", "The gateway is busy. Try again in a moment.");
        } else {
            log.debugf("Request %s failed: %s", op, e.toString());
            replyError(id, "error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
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
            case "export.start" -> exportStart(req);
            case "live" -> live(req);
            case "alarms" -> alarms(req);
            case "notes" -> notes(req);
            case "notes.save" -> saveNote(req);
            case "notes.delete" -> deleteNote(req);
            case "charts.list" -> listCharts();
            case "charts.open" -> openChart(req);
            case "charts.create" -> createChart(req);
            case "charts.update" -> updateChart(req);
            case "charts.delete" -> deleteChart(req);
            case "charts.star" -> starChart(req);
            default -> throw new IllegalArgumentException("Unknown request: " + op);
        };
    }

    /** The requests answered once read, started here; null for every other request. */
    private CompletableFuture<JsonObject> dispatchLater(String op, JsonObject req, String configurationName)
            throws Exception {
        return switch (op) {
            case "history" -> history(req, configurationName);
            case "bars" -> bars(req, configurationName);
            case "export.page" -> exportPage(req, configurationName);
            default -> null;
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

    private Configurations.Active configuration() throws ChartException {
        String name = currentConfiguration();
        if (name.startsWith("\u0000")) {
            throw new ChartException(Code.NOT_CONFIGURED, "The chart's configuration prop must be text.");
        }
        Configurations.Active act = services.configurations().find(name).orElseThrow(() -> new ChartException(Code.NOT_CONFIGURED,
            "No PowerChart Ultra configuration named '" + name + "'. Create it on the gateway under "
                + "Services > PowerChart Ultra, or set the component's configuration prop."));
        noticeActive(act);
        return act;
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
            // (Unset limits go as null: no limit.)
            c.addProperty("maxPens", cfg.maxPens());
            c.addProperty("maxRangeMs", cfg.maxRangeDays() == null ? null : cfg.maxRangeMillis());
            c.addProperty("maxExportPoints", cfg.maxExportPoints());
            c.addProperty("alarms", !cfg.alarmJournal().isEmpty());
            c.addProperty("restrictedRoots", !cfg.browseRoots().isEmpty());
            // ("Cleaning = #2f6fb0" lines: the component reads them as it reads them on the gateway page.)
            c.add("stateColors", Json.array(cfg.stateColors()));
            u.addProperty("canSave", a.charts() != null && p.canSave(user));
            u.addProperty("canShare", a.charts() != null && p.canShare(user));
            u.addProperty("canStar", a.charts() != null && user.authenticated());
            u.addProperty("isAdmin", p.isAdmin(user));
            u.addProperty("canNote", p.canNote(user));
            // (The roles that may save, only to say so to a signed-in user who may not; the user
            // source's roles, to pick from when sharing, only to a user who may share.)
            if (user.authenticated() && !p.canSave(user)) {
                u.add("saveRoles", Json.array(cfg.saveRoles()));
            }
            if (a.charts() != null && p.canShare(user)) {
                u.add("sourceRoles", Json.array(sourceRoles(user)));
            }
        } else {
            c.addProperty("problem", "No PowerChart Ultra configuration named '" + name
                + "'. Create it on the gateway under Services > PowerChart Ultra.");
            u.addProperty("canSave", false);
            u.addProperty("canShare", false);
            u.addProperty("canStar", false);
            u.addProperty("isAdmin", false);
            u.addProperty("canNote", false);
        }
        out.add("configuration", c);
        return out;
    }

    /**
     * The roles of the user's own user source, to share with by name instead of by typing
     * (empty for an anonymous session, or when the source cannot list them).
     */
    private List<String> sourceRoles(ChartUser user) {
        if (!user.authenticated() || user.source() == null || user.source().isBlank()) {
            return List.of();
        }
        try {
            var profile = services.context().getUserSourceManager().getProfile(user.source());
            if (profile == null) {
                return List.of();
            }
            return profile.getRoles().stream().map(r -> r.getName()).filter(n -> n != null && !n.isBlank())
                .distinct().sorted().limit(200).toList();
        } catch (Exception e) {
            return List.of();
        }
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
        if (path == null || path.isBlank()) {
            out.add("items", TagBrowser.toJson(b.roots()));
        } else {
            TagBrowser.Listing l = b.children(path);
            out.add("items", TagBrowser.toJson(l.items()));
            if (l.truncated()) {
                out.addProperty("truncated", true);
                out.addProperty("shown", TagBrowser.MAX_CHILDREN);
            }
        }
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

    /** When a fresh limits read was last done (see tagInfo). */
    private final AtomicLong lastFreshInfo = new AtomicLong();
    /** Fresh limits reads at most this often per chart; more often, the cache answers. */
    static final long FRESH_INFO_MS = 5_000;

    /**
     * Info for pens that came from a saved chart or URL; refused paths say so per path. Only the
     * tags in {@code limits} (pens that show limits from their tag) have their alarms read for
     * their limits; with {@code fresh}, those are read from the tags rather than the cache (at
     * most every 5 seconds per chart): the chart asks so every 15 seconds while such a pen is shown.
     */
    private JsonObject tagInfo(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        PathRules rules = cfg.pathRules();
        List<String> paths = strings(req, "paths");
        List<String> limitPaths = strings(req, "limits");
        if (paths.size() > (long) cfg.penLimit() * 2 + 10 || limitPaths.size() > (long) cfg.penLimit() + 10) {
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
        // (Limits only of tags that exist and may be shown here, each once.)
        Set<String> wanted = new HashSet<>();
        for (String p : limitPaths) {
            rules.allowedTag(p).ifPresent(t -> wanted.add(t.full().toLowerCase(Locale.ROOT)));
        }
        List<TagRef> withLimits = new ArrayList<>();
        for (TagRef t : ok) {
            TagInfo i = info.get(t.full().toLowerCase(Locale.ROOT));
            if (i != null && i.exists() && (!i.historyEnabled() || rules.allowsHistorian(i.historyProvider()))
                && wanted.remove(t.full().toLowerCase(Locale.ROOT))) {
                withLimits.add(t);
            }
        }
        Map<String, TagInfoReader.LimitInfo> limits = Map.of();
        if (!withLimits.isEmpty()) {
            long now = System.currentTimeMillis();
            long last = lastFreshInfo.get();
            boolean fresh = req.has("fresh") && req.get("fresh").isJsonPrimitive() && req.get("fresh").getAsBoolean()
                && now - last >= FRESH_INFO_MS && lastFreshInfo.compareAndSet(last, now);
            limits = infos.readLimits(withLimits, fresh);
        }
        for (TagRef t : ok) {
            String k = t.full().toLowerCase(Locale.ROOT);
            TagInfo i = info.get(k);
            if (i == null || !i.exists()) {
                items.add(t.full(), error("notFound", "This tag does not exist."));
            } else if (i.historyEnabled() && !rules.allowsHistorian(i.historyProvider())) {
                items.add(t.full(), error("forbidden", "This tag's historian is not allowed here."));
            } else {
                TagInfoReader.LimitInfo l = limits.get(k);
                items.add(t.full(), (l == null ? i : i.withLimits(l)).toJson());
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

    /** A tag for live values: inside the roots; the allowed historians only govern history. */
    private TagRef liveTag(ChartConfiguration cfg, String path) {
        return cfg.pathRules().allowedTag(path)
            .orElseThrow(() -> new SecurityException("This tag is outside the tags this chart may use: " + path));
    }

    private void checkRange(ChartConfiguration cfg, long start, long end) {
        HistoryRequests.checkRange(cfg.readRules(), start, end);
    }

    /** A pen path the configuration allows, its historian included, or a {@link SecurityException} saying why not. */
    private TagRef checkedTag(ChartConfiguration cfg, String path) throws Exception {
        return HistoryRequests.checkedTag(access(currentConfiguration()), cfg.readRules(), path);
    }

    /**
     * What a history read of this chart may do, asked again before its data goes out: the
     * configuration of the request's name as it is at that moment.
     */
    private HistoryRequests.Access access(String configurationName) {
        return new HistoryRequests.Access() {
            @Override
            public HistoryRequests.Rules rules() {
                return services.configurations().find(configurationName).map(a -> {
                    noticeActive(a);
                    return a.config().readRules();
                }).orElseThrow(() -> new SecurityException("This chart's configuration no longer exists."));
            }

            @Override
            public String historian(TagRef tag) throws Exception {
                return infos.historyProvider(tag);
            }

            @Override
            public boolean discrete(TagRef tag) {
                return discreteType(tag);
            }

            @Override
            public long gapAfter(TagRef tag) {
                return PowerChartDelegate.this.gapAfter(tag);
            }
        };
    }

    // ----- history -----

    /**
     * Whether the tag's own data type is discrete (Boolean, text), so it is never
     * averaged even when the browser does not know the type yet.
     */
    private boolean discreteType(TagRef tag) {
        TagInfoReader r = infos;
        if (r == null) {
            return false;
        }
        try {
            TagInfo info = r.read(tag);
            return info != null && info.exists() && info.discrete();
        } catch (Exception e) {
            return false;
        }
    }

    /** The longest time between the tag's stored values that is no gap; 0 when its settings give none. */
    private long gapAfter(TagRef tag) {
        TagInfoReader r = infos;
        return r == null ? 0 : r.gapAfter(tag);
    }

    private CompletableFuture<JsonObject> history(JsonObject req, String configurationName) throws Exception {
        configuration();
        List<HistoryRequests.Pen> pens = new ArrayList<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.add(new HistoryRequests.Pen(str(pen, "key", ""), str(pen, "path", ""), bool(pen, "discrete", false)));
        }
        return history.history(access(configurationName), lng(req, "seq", 0), str(req, "stream", ""),
            lng(req, "start", 0), lng(req, "end", 0), integer(req, "rawLimit", 5000), integer(req, "buckets", 1000), pens);
    }

    private CompletableFuture<JsonObject> bars(JsonObject req, String configurationName) throws Exception {
        configuration();
        List<HistoryRequests.BarPen> pens = new ArrayList<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.add(new HistoryRequests.BarPen(str(pen, "key", ""), str(pen, "path", ""), integer(pen, "every", 1),
                str(pen, "unit", "hour"), str(pen, "value", "sum")));
        }
        return history.bars(access(configurationName), lng(req, "start", 0), lng(req, "end", 0), str(req, "tz", "UTC"),
            pens);
    }

    private void sendSeries(long seq, String key, JsonObject series) {
        JsonObject msg = new JsonObject();
        msg.addProperty("seq", seq);
        msg.addProperty("key", key);
        msg.add("series", series);
        fireEvent("series", msg);
    }

    // ----- export -----

    private JsonObject exportStart(JsonObject req) throws Exception {
        configuration();
        return exports.start(access(currentConfiguration()), strings(req, "paths"), lng(req, "start", 0),
            lng(req, "end", 0));
    }

    /** The next page of one pen of an export, read on the session's read queue. */
    private CompletableFuture<JsonObject> exportPage(JsonObject req, String configurationName) throws Exception {
        configuration();
        String token = str(req, "token", "");
        int pen = integer(req, "pen", -1);
        HistoryRequests.Access a = access(configurationName);
        long deadline = System.currentTimeMillis() + HistoryRequests.REQUEST_TIMEOUT_MS;
        CompletableFuture<JsonObject> out = new CompletableFuture<>();
        reads.submit(() -> {
            try {
                out.complete(exports.page(token, pen, a, cancelled -> new HistoryService(session().getTagHistoryManager(),
                    () -> stopped || cancelled.getAsBoolean(), deadline)));
            } catch (Exception e) {
                out.completeExceptionally(e);
            }
        }, () -> out.completeExceptionally(new RejectedExecutionException("busy")));
        return out;
    }

    private JsonObject live(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        List<JsonObject> pens = objects(req, "pens");
        if (pens.size() > cfg.penLimit()) {
            throw new IllegalArgumentException("A chart here has at most " + cfg.penLimit() + " pens.");
        }
        Map<String, TagRef> want = new LinkedHashMap<>();
        JsonArray refused = new JsonArray();
        for (JsonObject pen : pens) {
            String key = str(pen, "key", "");
            try {
                want.put(key, liveTag(cfg, str(pen, "path", "")));
            } catch (SecurityException e) {
                refused.add(key);
            }
        }
        long gen = lng(req, "gen", 0);
        boolean applied = live.set(want, lng(req, "interval", 500), gen);
        JsonObject out = new JsonObject();
        out.addProperty("gen", gen);
        out.addProperty("applied", applied);
        out.addProperty("subscribed", want.size());
        out.add("refused", refused);
        return out;
    }

    /** The paths of an alarms or notes request, as many as tag info takes at most (each costs a tag read). */
    private static List<String> pathsOf(ChartConfiguration cfg, JsonObject req) {
        List<String> paths = strings(req, "paths");
        if (paths.size() > (long) cfg.penLimit() * 2 + 10) {
            throw new IllegalArgumentException("Too many tags.");
        }
        return paths;
    }

    private JsonObject alarms(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        List<TagRef> tags = new ArrayList<>();
        for (String p : pathsOf(cfg, req)) {
            if (tags.size() >= cfg.penLimit()) {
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

    // ----- notes: historian annotations on the pens' tags -----

    private HistorianNotes historianNotes() {
        return new HistorianNotes(HistorianNotes.of(session().getTagHistoryManager()));
    }

    private JsonObject notes(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        List<TagRef> tags = new ArrayList<>();
        for (String p : pathsOf(cfg, req)) {
            if (tags.size() >= cfg.penLimit()) {
                break;
            }
            try {
                tags.add(checkedTag(cfg, p));
            } catch (SecurityException ignored) {
                // A pen that is not allowed has no notes to show either.
            }
        }
        return historianNotes().query(tags, start, end);
    }

    private TagRef noteTag(ChartConfiguration cfg, JsonObject req) throws Exception {
        if (!cfg.permissions().canNote(user())) {
            throw new ChartException(Code.FORBIDDEN, user().authenticated()
                ? "You may not add or change notes here." : "Sign in to add notes.");
        }
        return checkedTag(cfg, str(req, "path", ""));
    }

    private JsonObject saveNote(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        TagRef tag = noteTag(cfg, req);
        long time = lng(req, "time", 0);
        long endTime = lng(req, "endTime", 0);
        if (time <= 0) {
            throw new ChartException(Code.INVALID, "A note needs a time.");
        }
        String id;
        try {
            id = historianNotes().save(tag, str(req, "id", ""), time, endTime > 0 ? endTime : null,
                str(req, "text", ""));
        } catch (IllegalArgumentException e) {
            throw new ChartException(Code.INVALID, e.getMessage());
        }
        JsonObject out = new JsonObject();
        out.addProperty("id", id);
        return out;
    }

    private JsonObject deleteNote(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        TagRef tag = noteTag(cfg, req);
        try {
            historianNotes().delete(tag, str(req, "id", ""), lng(req, "time", 0));
        } catch (IllegalArgumentException e) {
            throw new ChartException(Code.INVALID, e.getMessage());
        }
        return new JsonObject();
    }

    // ----- saved charts -----

    private JsonObject listCharts() throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        // Saved charts list without favourites when those are unavailable (their table could
        // not be created): the list then says why instead of failing.
        java.util.Set<String> starred = java.util.Set.of();
        java.util.Map<String, Integer> counts = java.util.Map.of();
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
        services.configurations().markHealthy(currentConfiguration());
        JsonObject out = new JsonObject();
        out.add("items", items);
        out.add("favourites", favourites);
        out.addProperty("canStar", user.authenticated());
        if (favouritesProblem != null) {
            out.addProperty("favouritesProblem", favouritesProblem);
        }
        return out;
    }

    /** Whether the user starred the chart, and for a shared chart how many people did (never who). */
    private static JsonObject stars(JsonObject o, ChartRecord r, boolean starred, Integer count) {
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
    private JsonObject stars(JsonObject o, ChartService charts, ChartUser user, ChartRecord r) {
        try {
            return stars(o, r, charts.isStarred(user, r.id()), r.visibility() == Visibility.PRIVATE ? 0 : charts.starCount(r.id()));
        } catch (Exception e) {
            String problem = charts.favouritesProblem();
            log.debugf("Favourites of chart %s could not be read: %s", r.id(), e.toString());
            o.addProperty("stars", (Number) null);
            o.addProperty("favouritesProblem", problem != null ? "Favourites are unavailable: " + problem
                : e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            return o;
        }
    }

    private JsonObject starChart(JsonObject req) throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        String id = str(req, "id", "").trim();
        boolean on = bool(req, "on", true);
        String own = charts.star(user, id, on);
        JsonObject out = new JsonObject();
        out.addProperty("id", own);
        out.addProperty("starred", on);
        // The count only for a chart the user may still open.
        ChartService.Opened o = charts.open(user, own);
        out.addProperty("stars", o.chart() == null ? null : ChartService.shownStars(o.chart(), charts.starCount(own)));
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

    private JsonObject openChart(JsonObject req) throws Exception {
        ChartService charts = charts(configuration());
        ChartUser user = user();
        ChartService.Opened o = charts.open(user, str(req, "id", ""));
        JsonObject out = new JsonObject();
        out.addProperty("status", o.status().key());
        if (o.chart() != null) {
            out.add("chart", stars(full(o.chart(), o.access()), charts, user, o.chart()));
        }
        return out;
    }

    /**
     * A chart state as the browser sends it for saving: at most the configuration's pens,
     * every tag pen inside the rules, times a browser can show.
     */
    void validateState(ChartConfiguration cfg, JsonObject state) throws ChartException {
        if (state == null) {
            return;
        }
        JsonElement pensEl = state.get("pens");
        if (pensEl != null && !pensEl.isJsonArray()) {
            throw new ChartException(Code.INVALID, "The chart state is not valid.");
        }
        List<JsonObject> pens = objects(state, "pens");
        if (pens.size() > cfg.penLimit()) {
            throw new ChartException(Code.INVALID, "A chart here has at most " + cfg.penLimit() + " pens.");
        }
        PathRules rules = cfg.pathRules();
        for (JsonObject pen : pens) {
            String kind = str(pen, "kind", "tag");
            if ("tag".equals(kind) && rules.allowedTag(str(pen, "path", "")).isEmpty()) {
                throw new ChartException(Code.INVALID, "A pen is outside the tags this chart may use: "
                    + str(pen, "path", ""));
            }
        }
        for (String k : new String[] {"start", "end"}) {
            JsonElement e = state.get(k);
            if (e != null && !(e.isJsonPrimitive() && e.getAsJsonPrimitive().isNumber()
                    && Math.abs(e.getAsDouble()) < MAX_TIME)) {
                throw new ChartException(Code.INVALID, "The chart's time range is not valid.");
            }
        }
    }

    /** Largest time a browser Date holds, in ms. */
    static final double MAX_TIME = 8.64e15;

    private JsonObject createChart(JsonObject req) throws Exception {
        Configurations.Active act = configuration();
        ChartService charts = charts(act);
        ChartUser user = user();
        JsonObject state = obj(req, "state");
        validateState(act.config(), state);
        ChartRecord r = charts.create(user, str(req, "title", ""), str(req, "folder", ""),
            Visibility.parse(str(req, "visibility", "private")), strings(req, "roles"),
            state == null ? "{}" : state.toString());
        JsonObject out = new JsonObject();
        out.add("chart", stars(full(r, charts.access(user, r)), r, false, 0));
        return out;
    }

    private JsonObject updateChart(JsonObject req) throws Exception {
        Configurations.Active act = configuration();
        ChartService charts = charts(act);
        ChartUser user = user();
        JsonObject p = obj(req, "patch");
        if (p == null) {
            throw new IllegalArgumentException("Nothing to change.");
        }
        JsonObject state = obj(p, "state");
        validateState(act.config(), state);
        ChartService.Patch patch = new ChartService.Patch(
            str(p, "title"), str(p, "folder"),
            p.has("visibility") ? Visibility.parse(str(p, "visibility")) : null,
            p.has("roles") ? strings(p, "roles") : null,
            state == null ? null : state.toString());
        ChartRecord r = charts.update(user, str(req, "id", ""), patch, lng(req, "revision", 0));
        JsonObject out = new JsonObject();
        out.add("chart", stars(full(r, charts.access(user, r)), charts, user, r));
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
