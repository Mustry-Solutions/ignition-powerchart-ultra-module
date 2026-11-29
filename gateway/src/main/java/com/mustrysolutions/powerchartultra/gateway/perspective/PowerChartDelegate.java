package com.mustrysolutions.powerchartultra.gateway.perspective;

import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.integer;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.obj;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.objects;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.perspective.Json.strings;

import java.time.ZoneId;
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
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.history.PeriodBars;
import com.mustrysolutions.powerchartultra.gateway.history.Periods;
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

    private final Services services;
    /** Newest history request per stream (the chart, each of its comparisons): older ones are dropped. */
    private final Map<String, AtomicLong> latestHistory = new java.util.concurrent.ConcurrentHashMap<>();

    private AtomicLong latest(JsonObject req) {
        return latestHistory.computeIfAbsent(historyStream(str(req, "stream", "")), k -> new AtomicLong());
    }

    /** The stream a history request belongs to: "compare0" to "compare3" (or "compare"), else the chart's own. */
    static String historyStream(String requested) {
        return requested != null && requested.matches("compare[0-3]?") ? requested : "chart";
    }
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
        if ("history".equals(op)) {
            latest(req).accumulateAndGet(lng(req, "seq", 0), Math::max);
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
            case "bars" -> bars(req);
            case "export.start" -> exportStart(req);
            case "export.page" -> exportPage(req);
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
            u.add("saveRoles", Json.array(cfg.saveRoles()));
            u.add("sourceRoles", Json.array(sourceRoles(user)));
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

    /**
     * After a read: the tag's historian must still be an allowed one, or the read may have
     * gone to a historian the tag moved to while it ran. Its data is then not sent.
     */
    private void recheckHistorian(ChartConfiguration cfg, TagRef tag) throws Exception {
        PathRules rules = cfg.pathRules();
        if (rules.historians().isEmpty()) {
            return;
        }
        if (!rules.allowsHistorian(infos.historyProvider(tag))) {
            throw new SecurityException("This tag's historian is not allowed here: " + tag.full());
        }
    }

    /** A pen path the configuration allows, with its info, or an exception saying why not. */
    private TagRef checkedTag(ChartConfiguration cfg, String path) throws Exception {
        PathRules rules = cfg.pathRules();
        TagRef tag = rules.allowedTag(path)
            .orElseThrow(() -> new SecurityException("This tag is outside the tags this chart may use: " + path));
        if (!rules.historians().isEmpty()) {
            // Read from the tag now, not the cache: the history read that follows resolves
            // the tag's historian afresh, so the check must see what it will use.
            if (!rules.allowsHistorian(infos.historyProvider(tag))) {
                throw new SecurityException("This tag's historian is not allowed here: " + path);
            }
        }
        return tag;
    }

    private void checkRange(ChartConfiguration cfg, long start, long end) {
        if (start <= 0 || end <= start) {
            throw new IllegalArgumentException("The time range is not valid.");
        }
        // (Subtracted, not added: with no limit the maximum is Long.MAX_VALUE, which would wrap.)
        if (end - start - 60_000 > cfg.maxRangeMillis()) {
            throw new IllegalArgumentException("The time range is longer than the " + cfg.maxRangeDays()
                + " days this chart allows.");
        }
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

    private JsonObject history(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        long seq = lng(req, "seq", 0);
        List<JsonObject> pens = objects(req, "pens");
        if (pens.size() > cfg.penLimit()) {
            throw new IllegalArgumentException("A chart here has at most " + cfg.penLimit() + " pens.");
        }
        long start = lng(req, "start", 0);
        // Never past the gateway's own now: a browser clock that runs ahead would otherwise
        // read empty slices beyond the last stored value.
        long end = Math.min(lng(req, "end", 0), Math.max(start + 1, System.currentTimeMillis()));
        checkRange(cfg, start, end);
        int rawLimit = Math.max(100, Math.min(MAX_RAW_LIMIT, integer(req, "rawLimit", 5000)));
        int buckets = Math.max(10, Math.min(MAX_BUCKETS, integer(req, "buckets", 1000)));
        AtomicLong newest = latest(req);
        // Given up once a newer read of this stream comes, or the chart shuts down: a read not
        // started is skipped, one under way drains and drops its rows (never stopped: that makes
        // the platform log an error).
        HistoryService history = new HistoryService(session().getTagHistoryManager(),
            () -> stopped || (seq > 0 && seq < newest.get()));
        String cfgName = currentConfiguration();

        // Each pen goes to the browser as its own "series" event as soon as it is read, so
        // pens appear as they load and no single message carries the whole chart. A pen the
        // historian does not answer for in time gets an error series, never silence.
        Map<String, CompletableFuture<Void>> futures = new LinkedHashMap<>();
        for (JsonObject pen : pens) {
            String key = str(pen, "key", "");
            String path = str(pen, "path", "");
            boolean discrete = bool(pen, "discrete", false);
            futures.put(key, CompletableFuture.supplyAsync(() -> {
                if (seq > 0 && seq < newest.get()) {
                    return error("stale", "A newer request replaced this one.");
                }
                try {
                    // Checked against the configuration as it is when the read starts (it may
                    // have changed while the read waited), and the historian again after it.
                    ChartConfiguration now = services.configurations().find(cfgName).map(Configurations.Active::config)
                        .orElseThrow(() -> new SecurityException("This chart's configuration no longer exists."));
                    checkRange(now, start, end);
                    TagRef tag = checkedTag(now, path);
                    JsonObject series = history.query(tag, start, end, rawLimit, buckets, discrete || discreteType(tag),
                        gapAfter(tag)).toJson();
                    recheckHistorian(now, tag);
                    return series;
                } catch (HistoryService.Superseded e) {
                    return error("stale", e.getMessage());
                } catch (SecurityException e) {
                    return error("forbidden", e.getMessage());
                } catch (Exception e) {
                    return error("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
                }
            }, services.queries()).thenAccept(series -> {
                if (!stopped) {
                    sendSeries(seq, key, series);
                }
            }));
        }
        long deadline = System.currentTimeMillis() + HISTORY_TIMEOUT_MS;
        int timedOut = 0;
        for (Map.Entry<String, CompletableFuture<Void>> e : futures.entrySet()) {
            try {
                e.getValue().get(Math.max(1, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS);
            } catch (Exception ex) {
                timedOut++;
                e.getValue().cancel(true);
                sendSeries(seq, e.getKey(), error("timeout", "The historian did not answer in time."));
            }
        }
        JsonObject out = new JsonObject();
        out.addProperty("seq", seq);
        out.addProperty("pens", pens.size());
        out.addProperty("timedOut", timedOut);
        return out;
    }

    /** Most bars of one pen in one read. */
    static final int MAX_BARS = 5000;

    /**
     * Pens shown as one bar per period (an hour, a day, ...), each bar the sum, mean, median,
     * minimum, maximum or count of the values stored in it, on the chart's time zone. Checked as
     * a history read is; answered at once, the bars being few.
     */
    private JsonObject bars(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        List<JsonObject> pens = objects(req, "pens");
        if (pens.size() > cfg.penLimit()) {
            throw new IllegalArgumentException("A chart here has at most " + cfg.penLimit() + " pens.");
        }
        long start = lng(req, "start", 0);
        long end = Math.min(lng(req, "end", 0), Math.max(start + 1, System.currentTimeMillis()));
        checkRange(cfg, start, end);
        ZoneId zone;
        try {
            zone = ZoneId.of(str(req, "tz", "UTC"));
        } catch (Exception e) {
            throw new IllegalArgumentException("Unknown time zone: " + str(req, "tz", ""));
        }
        HistoryService history = new HistoryService(session().getTagHistoryManager(), () -> stopped);
        String cfgName = currentConfiguration();
        Map<String, CompletableFuture<JsonObject>> futures = new LinkedHashMap<>();
        for (JsonObject pen : pens) {
            String key = str(pen, "key", "");
            String path = str(pen, "path", "");
            int every = integer(pen, "every", 1);
            String unit = str(pen, "unit", "hour");
            String value = str(pen, "value", "sum");
            futures.put(key, CompletableFuture.supplyAsync(() -> {
                try {
                    ChartConfiguration now = services.configurations().find(cfgName).map(Configurations.Active::config)
                        .orElseThrow(() -> new SecurityException("This chart's configuration no longer exists."));
                    TagRef tag = checkedTag(now, path);
                    long[] edges = Periods.edges(start, end, zone, every, Periods.Unit.parse(unit), MAX_BARS);
                    checkRange(now, start, end);
                    // (The periods at both ends are read whole, a little outside the range: a bar is
                    // never a part of its period.)
                    JsonObject series = history.bars(tag, edges, zone, PeriodBars.Value.parse(value));
                    recheckHistorian(now, tag);
                    return series;
                } catch (HistoryService.Superseded e) {
                    return error("stale", e.getMessage());
                } catch (SecurityException e) {
                    return error("forbidden", e.getMessage());
                } catch (IllegalArgumentException e) {
                    return error("bars", e.getMessage());
                } catch (Exception e) {
                    return error("error", e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
                }
            }, services.queries()));
        }
        long deadline = System.currentTimeMillis() + HISTORY_TIMEOUT_MS;
        JsonObject out = new JsonObject();
        JsonObject series = new JsonObject();
        for (Map.Entry<String, CompletableFuture<JsonObject>> e : futures.entrySet()) {
            try {
                series.add(e.getKey(), e.getValue().get(Math.max(1, deadline - System.currentTimeMillis()), TimeUnit.MILLISECONDS));
            } catch (Exception ex) {
                e.getValue().cancel(true);
                series.add(e.getKey(), error("timeout", "The historian did not answer in time."));
            }
        }
        out.add("pens", series);
        return out;
    }

    static final long HISTORY_TIMEOUT_MS = 120_000;

    private void sendSeries(long seq, String key, JsonObject series) {
        JsonObject msg = new JsonObject();
        msg.addProperty("seq", seq);
        msg.addProperty("key", key);
        msg.add("series", series);
        fireEvent("series", msg);
    }

    // ----- export -----

    /**
     * An export in progress: the pens and range are checked once when it starts, the
     * gateway keeps each pen's cursor, and every page counts against the configuration's
     * export budget. The browser only asks for the next page.
     */
    private static final class ExportSession {
        final long start;
        final long end;
        final List<TagRef> tags;
        final long budget;
        final long createdAt = System.currentTimeMillis();
        long used;
        final long[] cursor;
        final int[] skip;
        final boolean[] done;
        final boolean[] started;
        /** Per pen, the time a page spans when the historian cannot count (see HistoryService.page). */
        final long[] window;

        ExportSession(long start, long end, List<TagRef> tags, long budget) {
            this.start = start;
            this.end = end;
            this.tags = tags;
            this.budget = budget;
            this.cursor = new long[tags.size()];
            this.skip = new int[tags.size()];
            this.done = new boolean[tags.size()];
            this.started = new boolean[tags.size()];
            this.window = new long[tags.size()];
            java.util.Arrays.fill(cursor, start);
            java.util.Arrays.fill(window, Math.max(60_000, (end - start) / 16));
        }
    }

    static final long EXPORT_TTL_MS = 30 * 60_000L;
    private final Map<String, ExportSession> exports = new java.util.concurrent.ConcurrentHashMap<>();

    private JsonObject exportStart(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        List<String> paths = strings(req, "paths");
        if (paths.isEmpty()) {
            throw new IllegalArgumentException("Nothing to export.");
        }
        if (paths.size() > cfg.penLimit()) {
            throw new IllegalArgumentException("A chart here has at most " + cfg.penLimit() + " pens.");
        }
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        List<TagRef> tags = new ArrayList<>();
        for (String p : paths) {
            tags.add(checkedTag(cfg, p));
        }
        exports.values().removeIf(x -> System.currentTimeMillis() - x.createdAt > EXPORT_TTL_MS);
        // At most two at once; an abandoned one (a closed tab, a failed download) gives way
        // to the new export instead of blocking it.
        while (exports.size() >= 2) {
            exports.entrySet().stream().min(java.util.Comparator.comparingLong(e -> e.getValue().createdAt))
                .ifPresent(e -> exports.remove(e.getKey()));
        }
        String token = ChartService.newId();
        exports.put(token, new ExportSession(start, end, List.copyOf(tags), cfg.exportLimit()));
        JsonObject out = new JsonObject();
        out.addProperty("token", token);
        out.addProperty("pens", tags.size());
        out.addProperty("maxPoints", cfg.maxExportPoints());
        return out;
    }

    /**
     * The next page of raw points of one pen of an export, in time order without bounding
     * values. The first page of a pen also carries the last value before the range, for
     * calculated pens.
     */
    private JsonObject exportPage(JsonObject req) throws Exception {
        String token = str(req, "token", "");
        ExportSession x = exports.get(token);
        if (x == null) {
            throw new IllegalArgumentException("This export is no longer running. Start it again.");
        }
        if (System.currentTimeMillis() - x.createdAt > EXPORT_TTL_MS) {
            exports.remove(token);
            throw new IllegalArgumentException("This export is no longer running. Start it again.");
        }
        int pen = integer(req, "pen", -1);
        if (pen < 0 || pen >= x.tags.size()) {
            throw new IllegalArgumentException("No such pen in this export.");
        }
        // The configuration may have changed since the export started: every page is
        // checked against the one in force now (tags, range and point budget).
        ChartConfiguration cfg;
        try {
            cfg = configuration().config();
            checkRange(cfg, x.start, x.end);
            if (x.tags.size() > cfg.penLimit()) {
                throw new IllegalArgumentException("A chart here has at most " + cfg.penLimit() + " pens.");
            }
            checkedTag(cfg, x.tags.get(pen).full());
        } catch (Exception e) {
            exports.remove(token);
            throw e;
        }
        // (An export dropped, or the chart shut down, gives its read up.)
        HistoryService history = new HistoryService(session().getTagHistoryManager(),
            () -> stopped || exports.get(token) != x);
        TagRef tag = x.tags.get(pen);
        JsonObject o;
        synchronized (x) {
            if (x.done[pen]) {
                o = new Series(Series.Mode.RAW).toJson();
                o.addProperty("done", true);
                return o;
            }
            int skip = x.skip[pen];
            Series page = new Series(Series.Mode.RAW);
            HistoryService.Page next = history.page(tag, x.cursor[pen], x.end, EXPORT_PAGE + skip, x.window[pen]);
            long to = next.end();
            boolean whole = history.readExport(tag, x.cursor[pen], to, EXPORT_PAGE + skip, page);
            if (!next.counted()) {
                x.window[pen] = HistoryService.nextWindow(x.window[pen], x.cursor[pen],
                    page.size() > 0 ? page.time(page.size() - 1) : to, whole, page.size(), EXPORT_PAGE);
            }
            boolean complete = whole && to >= x.end;
            Series out = new Series(Series.Mode.RAW);
            int skipped = 0;
            for (int i = 0; i < page.size(); i++) {
                long t = page.time(i);
                if (skipped < skip && t == x.cursor[pen]) {
                    skipped++;
                    continue;
                }
                if (t < x.start || t > x.end) {
                    continue;
                }
                out.add(t, page.value(i), page.quality(i));
            }
            x.used += out.size();
            long budget = Math.min(x.budget, cfg.exportLimit());
            if (x.used > budget) {
                exports.remove(token);
                throw new IllegalArgumentException("More than " + budget
                    + " points: choose a shorter range or fewer pens.");
            }
            o = out.toJson();
            if (!x.started[pen]) {
                x.started[pen] = true;
                HistoryService.Point prior = history.lastBefore(tag, x.start);
                if (prior != null) {
                    Series p = new Series(Series.Mode.RAW);
                    p.add(prior.t(), prior.v(), prior.q());
                    o.add("prior", p.toJson());
                }
            }
            // After every read of this page (the earlier value too): the tag's historian
            // must still be an allowed one.
            try {
                recheckHistorian(cfg, tag);
            } catch (Exception e) {
                exports.remove(token);
                throw e;
            }
            if (complete) {
                x.done[pen] = true;
            } else if (whole && out.size() == 0) {
                // Nothing new up to the page end (the points lie later): carry on from there.
                x.cursor[pen] = to;
                x.skip[pen] = 0;
            } else if (out.size() == 0) {
                // A page of only skipped points cannot advance: a timestamp holds more points
                // than an export page.
                exports.remove(token);
                throw new IllegalStateException("Too many points stored at one timestamp to export.");
            } else {
                long last = out.time(out.size() - 1);
                int same = 0;
                for (int i = out.size() - 1; i >= 0 && out.time(i) == last; i--) {
                    same++;
                }
                x.skip[pen] = last == x.cursor[pen] ? skip + same : same;
                x.cursor[pen] = last;
            }
            o.addProperty("done", x.done[pen]);
            boolean all = true;
            for (boolean d : x.done) {
                all &= d;
            }
            if (all) {
                exports.remove(token);
            }
        }
        return o;
    }

    static final int EXPORT_PAGE = 20_000;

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

    private JsonObject alarms(JsonObject req) throws Exception {
        ChartConfiguration cfg = configuration().config();
        long start = lng(req, "start", 0);
        long end = lng(req, "end", 0);
        checkRange(cfg, start, end);
        List<TagRef> tags = new ArrayList<>();
        for (String p : strings(req, "paths")) {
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
        for (String p : strings(req, "paths")) {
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

    private JsonObject stars(JsonObject o, ChartService charts, ChartUser user, ChartRecord r) throws ChartException {
        try {
            return stars(o, r, charts.isStarred(user, r.id()), r.visibility() == Visibility.PRIVATE ? 0 : charts.starCount(r.id()));
        } catch (ChartException e) {
            if (charts.favouritesProblem() == null) {
                throw e;
            }
            // (Favourites unavailable: the chart opens without its star; starring says why.)
            return stars(o, r, false, null);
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
