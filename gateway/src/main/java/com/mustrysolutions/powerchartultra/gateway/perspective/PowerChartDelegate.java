package com.mustrysolutions.powerchartultra.gateway.perspective;

import static com.mustrysolutions.powerchartultra.gateway.Json.bool;
import static com.mustrysolutions.powerchartultra.gateway.Json.integer;
import static com.mustrysolutions.powerchartultra.gateway.Json.lng;
import static com.mustrysolutions.powerchartultra.gateway.Json.objects;
import static com.mustrysolutions.powerchartultra.gateway.Json.str;
import static com.mustrysolutions.powerchartultra.gateway.Json.strings;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;

import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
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

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.Json;
import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmOverlay;
import com.mustrysolutions.powerchartultra.gateway.overlays.HistorianNotes;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.charts.SavedChartRequests;
import com.mustrysolutions.powerchartultra.gateway.charts.ShareRoles;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.ExportPager;
import com.mustrysolutions.powerchartultra.gateway.history.HistorianType;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.overlays.OverlayRequests;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.history.QueryThreads;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;
import com.mustrysolutions.powerchartultra.gateway.perspective.ConfigSelection.Selection;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
import com.mustrysolutions.powerchartultra.gateway.tags.TagBrowser;
import com.mustrysolutions.powerchartultra.gateway.tags.TagInfo;
import com.mustrysolutions.powerchartultra.gateway.tags.TagInfoReader;
import com.mustrysolutions.powerchartultra.gateway.tags.TagRequests;

/**
 * The gateway side of one PowerChart Ultra on screen: it holds the session's context (its user,
 * the configuration the component's props select, the chart's readers) and routes the
 * browser's events to the parts that answer them. The browser sends {@code request} events
 * ({@code {rid, op, ...}}); each is answered with a {@code response} event
 * ({@code {rid, ok, data}} or {@code {rid, ok: false, error}}). History goes out per pen as
 * {@code series} events, live values as {@code live} events.
 *
 * <ul>
 *   <li>history, bars, export pages, notes (read and written) and alarms: {@link HistoryRequests},
 *       {@link OverlayRequests}, {@link ExportPager}, read on the session's {@link ReadQueue}
 *       and answered when read or at their deadline, so no request thread waits for a historian;</li>
 *   <li>browse, search and tag info: {@link TagRequests}, saved charts and stars:
 *       {@link SavedChartRequests}, the roles to share with ({@code charts.shareRoles}) and the start
 *       of an export, each run on the session's work queue (threads of their own), so a slow chart
 *       database, user source or tag provider never holds up init, live or the requests above;</li>
 *   <li>live values: {@link LiveFeed}.</li>
 * </ul>
 *
 * <p>Nothing in a request is trusted: the user comes from the session, the configuration from
 * the component's own props on the gateway, and every tag path, range and chart action is
 * checked before it reaches a tag, a historian or the chart table. Nothing allowed is kept across
 * a wait either: every answer that carries protected data and every write asks
 * {@link Authorization} again right before it goes out or writes (the component's selection, the
 * configuration as it is then, the session's user then), and checks its own object against that.
 * A read that is still under way when the component switches to another configuration sends
 * nothing.
 */
public final class PowerChartDelegate extends ComponentModelDelegate {

    private final Services services;
    private final ExportPager exports = new ExportPager();
    private volatile HistoryRequests history;
    private volatile OverlayRequests overlays;
    private volatile TagRequests tagRequests;
    private volatile ReadQueue reads;
    /** The session's share of the threads for work that can block on the chart database or a tag provider. */
    private volatile ReadQueue work;
    private volatile String sessionId;
    private volatile LiveFeed live;
    private volatile TagInfoReader infos;
    /** Whether the session may read a tag, by the tag's own read permissions (see {@link TagAccess}). */
    private volatile TagAccess tagAccess;
    /** The platform's historian and identity provider resources, as the chart reads them. */
    private final PlatformResources platform;

    public PowerChartDelegate(Component component, Services services) {
        super(component);
        this.services = services;
        this.platform = new PlatformResources((type, name) -> services.context().getConfigurationManager()
            .getNamedResource(type, name));
        this.authorization = new Authorization(selection, name -> services.configurations().find(name),
            name -> services.configurations().notRunning(name), this::user, this::clearance, this::noticeActive);
    }

    /**
     * The configuration the component selects, from its {@code configuration} prop: read when
     * the component starts and then followed for changes made on the gateway (bindings,
     * scripts), never for changes written by the browser. A public prop can be written from the
     * browser, and the configuration decides what the chart may do.
     */
    private final ConfigSelection selection = new ConfigSelection();
    private PropertyTree.Subscription configSubscription;
    /** What a request may do now (see {@link Authorization}): asked afresh before every answer and write. */
    private final Authorization authorization;

    @Override
    protected void onStartup() {
        TagManager tags = session().getTagManager();
        infos = new TagInfoReader(tags);
        tagAccess = new TagAccess(tags);
        tagRequests = new TagRequests(tags, () -> services.context().getTagManager().getTagProviderNames(), infos);
        live = new LiveFeed(tags, services.scheduler(), msg -> fireEvent("live", msg), this::liveAllowed,
            this::liveMaxPens, this::clearance);
        sessionId = String.valueOf(session().getSessionId());
        reads = services.reads().acquire(sessionId);
        work = services.work().acquire(sessionId);
        history = new HistoryRequests((cancelled, deadline) -> reader(cancelled, deadline), reads, services.scheduler(),
            () -> stopped, this::sendSeries);
        overlays = new OverlayRequests(history, new OverlayRequests.Readers() {
            // (Both take their place on the query threads, as history reads do: notes by the tag's
            // historian, alarms by their journal.)
            @Override
            public HistorianNotes notes(long deadline) {
                return new HistorianNotes(HistorianNotes.of(session().getTagHistoryManager()), places, deadline);
            }

            @Override
            public JsonObject alarms(String journal, List<TagRef> tags, long start, long end, long deadline) {
                try (QueryThreads.Ticket t = services.queryThreads().enter(QueryThreads.journal(journal), deadline)) {
                    return new AlarmOverlay(services.context().getAlarmManager()).query(journal, tags, start, end);
                }
            }
        });
        session().queue().runOrSubmit(() -> {
            PropertyTree props = component.getPropertyTreeOf(PropertyType.props);
            select(ConfigSelection.nameOf(props.read("configuration").map(QualifiedValue::getValue).orElse(null)));
            // (The value, not the event's json: a bound prop's json carries its quality and time too.)
            configSubscription = props.subscribe("configuration", Origin.allBut(Origin.Browser),
                ev -> select(ConfigSelection.nameOf(Optional.ofNullable(ev.readValue()).map(QualifiedValue::getValue).orElse(null))));
        });
    }

    /**
     * The component names a configuration (at start, or another one later): a new selection.
     * Exports started under the one before are dropped, and reads under way send nothing.
     */
    private void select(String name) {
        if (selection.select(name)) {
            exports.clear();
        }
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
            services.work().release(sessionId);
        }
    }

    private String configName() {
        Selection s = selection.current();
        return s == null ? null : s.name();
    }

    /** Whether live values of this tag may still go out under the current configuration. */
    private boolean liveAllowed(TagRef tag) {
        Optional<Configurations.Active> a = services.configurations().find(configName());
        if (a.isEmpty()) {
            return false;
        }
        Configurations.Active act = a.get();
        noticeActive(act);
        // Live values are tag reads: the browse roots decide, not the historians, and
        // nothing here blocks the shared live scheduler.
        return act.pathRules().allowsTag(tag);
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
            platform.clear();
        }
    }

    /** The configuration's pen limit now, for live subscriptions made under an older one. */
    private int liveMaxPens() {
        return services.configurations().find(configName()).map(a -> a.config().penLimit()).orElse(0);
    }

    private Session session() {
        return component.getSession();
    }

    // ----- routing -----

    @Override
    public void handleEvent(EventFiredMsg message) {
        if (!"request".equals(message.getEventName())) {
            return;
        }
        JsonObject req = message.getEvent();
        String id = str(req, "rid", "");
        String op = str(req, "op", "");
        // (In arrival order, before anything waits: a newer history request or search replaces
        // the ones before it.)
        HistoryRequests h = history;
        if ("history".equals(op) && h != null) {
            h.arrived(str(req, "loadId", ""), str(req, "stream", ""), lng(req, "seq", 0));
        }
        // (Bars are numbered in streams of their own; a request without a load is never replaced.)
        if ("bars".equals(op) && h != null && !str(req, "loadId", "").isEmpty()) {
            h.barsArrived(str(req, "loadId", ""), str(req, "stream", ""), lng(req, "seq", 0));
        }
        // (A live request of a newer load: the older load's requests still under way change nothing.)
        LiveFeed l = live;
        if ("live".equals(op) && l != null) {
            l.arrived(liveLoad(req));
        }
        long search = "search".equals(op) && tagRequests != null ? tagRequests.searchArrived() : 0;
        // (One deadline from arrival: a request not started by then never starts.)
        long deadline = System.currentTimeMillis() + HistoryRequests.REQUEST_TIMEOUT_MS;
        // The selection is read on the session's queue at startup; a request that arrives
        // before that waits for it on the same queue.
        session().queue().runOrSubmit(selection::current).whenComplete((sel, error) -> {
            if (error != null || sel == null) {
                replyError(id, "notConfigured", "The chart has not started yet. Try again in a moment.");
                return;
            }
            if (blocking(op)) {
                work(id, op, req, sel, search, deadline);
                return;
            }
            try {
                services.requests().submit(() -> run(id, op, req, sel, search, deadline));
            } catch (RejectedExecutionException e) {
                replyError(id, "busy", "The gateway is busy. Try again in a moment.");
            }
        });
    }

    /**
     * Requests that run to their end on a thread and can block on the chart database, a tag
     * provider or a user source: saved charts and their share roles, browse, search, tag info and
     * the start of an export (its pens' historians are read from the tags). They go on the
     * session's work queue, so the requests every chart needs at once (init, history, bars, live)
     * never wait behind them, and one session never takes every work thread.
     */
    private static boolean blocking(String op) {
        return SavedChartRequests.handles(op) || "browse".equals(op) || "search".equals(op) || "tagInfo".equals(op)
            || "export.start".equals(op);
    }

    private void work(String id, String op, JsonObject req, Selection sel, long search, long deadline) {
        ReadQueue q = work;
        TagRequests t = tagRequests;
        // (Not started by the request's deadline, or a newer search came: it never starts.)
        java.util.function.BooleanSupplier replaced = () -> search > 0 && t != null && t.searchReplaced(search);
        q.submit(() -> run(id, op, req, sel, search, deadline),
            () -> replyError(id, "busy", "The gateway is busy. Try again in a moment."),
            () -> stopped || replaced.getAsBoolean() || System.currentTimeMillis() >= deadline,
            () -> {
                if (replaced.getAsBoolean()) {
                    replyError(id, "stale", "A newer search replaced this one.");
                } else if (!stopped) {
                    replyError(id, "timeout", "The gateway did not get to this request in time. Try again in a moment.");
                }
            });
    }

    /**
     * One request, under the selection it arrived with: checked when it starts and again when
     * its answer goes out, so nothing read or decided under a configuration the component has
     * switched away from reaches the browser. (What the answer may hold was checked by the request
     * itself right before, through {@link Authorization}.)
     */
    private void run(String id, String op, JsonObject req, Selection sel, long search, long deadline) {
        try {
            selection.check(sel);
            // (History, bars, export pages, notes and alarms answer once read; the rest at once.)
            CompletableFuture<JsonObject> later = dispatchLater(op, req, sel, deadline);
            if (later != null) {
                later.whenComplete((data, error) -> {
                    if (error != null) {
                        replyFailure(id, op, error);
                    } else {
                        publish(id, sel, data);
                    }
                });
                return;
            }
            publish(id, sel, dispatch(op, req, sel, search, deadline));
        } catch (Exception e) {
            replyFailure(id, op, e);
        }
    }

    /** An answer goes out only while the component still selects what it did when the request arrived. */
    private void publish(String id, Selection sel, JsonObject data) {
        if (selection.isCurrent(sel)) {
            replyOk(id, data);
        } else {
            replyFailure(id, "", new ConfigSelection.Changed());
        }
    }

    private JsonObject dispatch(String op, JsonObject req, Selection sel, long search, long deadline) throws Exception {
        if ("charts.shareRoles".equals(op)) {
            return shareRolesAnswer(sel);
        }
        if (SavedChartRequests.handles(op)) {
            JsonObject out = new SavedChartRequests(authorization.charts(sel), deadline).handle(op, req);
            if ("charts.list".equals(op)) {
                services.configurations().markHealthy(sel.name());
            }
            return out;
        }
        return switch (op) {
            case "init" -> init(sel);
            case "browse" -> tagRequests.browse(authorization.tags(sel), str(req, "path"));
            case "search" -> tagRequests.search(authorization.tags(sel), str(req, "query", ""), search);
            case "tagInfo" -> tagRequests.tagInfo(authorization.tags(sel), configuration(sel).config().penLimit(),
                strings(req, "paths"), strings(req, "limits"), bool(req, "fresh", false));
            case "export.start" -> exportStart(req, sel, deadline);
            case "live" -> live(req, sel, deadline);
            default -> throw new Errors.Invalid("Unknown request: " + op);
        };
    }

    /**
     * The requests answered once read (note writes too), started here; null for every other request.
     * Each is answered by {@code deadline}, stamped when it arrived.
     */
    private CompletableFuture<JsonObject> dispatchLater(String op, JsonObject req, Selection sel, long deadline)
            throws Exception {
        return switch (op) {
            case "history" -> history(req, sel, deadline);
            case "bars" -> bars(req, sel, deadline);
            case "export.page" -> exportPage(req, sel, deadline);
            case "notes" -> {
                configuration(sel);
                yield overlays.notes(access(sel), strings(req, "paths"), lng(req, "start", 0), lng(req, "end", 0),
                    deadline);
            }
            case "notes.save" -> {
                configuration(sel);
                yield overlays.saveNote(access(sel), str(req, "path", ""), str(req, "id", ""), lng(req, "noteTime", 0),
                    lng(req, "time", 0), lng(req, "endTime", 0), str(req, "text", ""), deadline);
            }
            case "notes.delete" -> {
                configuration(sel);
                yield overlays.deleteNote(access(sel), str(req, "path", ""), str(req, "id", ""), lng(req, "time", 0),
                    deadline);
            }
            case "alarms" -> {
                configuration(sel);
                yield overlays.alarms(access(sel), strings(req, "paths"), lng(req, "start", 0), lng(req, "end", 0),
                    deadline);
            }
            default -> null;
        };
    }

    // ----- replies -----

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
        } else if (e instanceof Errors.Invalid) {
            replyError(id, "invalid", e.getMessage());
        } else if (e instanceof RejectedExecutionException) {
            replyError(id, "busy", "The gateway is busy. Try again in a moment.");
        } else if (e instanceof HistoryService.Busy) {
            replyError(id, "busy", e.getMessage());
        } else if (e instanceof HistoryService.TimedOut) {
            replyError(id, "timeout", e.getMessage());
        } else if (e instanceof HistoryService.Superseded || e instanceof TagBrowser.Replaced
                || e instanceof ConfigSelection.Changed) {
            replyError(id, "stale", e.getMessage());
        } else if (e instanceof Errors.Told) {
            replyError(id, "error", e.getMessage());
        } else {
            // (Its own text, which can name hosts and tables, stays in the gateway log.)
            replyError(id, "error", Errors.logged(log, "The request " + op + " failed", e));
        }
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

    // ----- who and which configuration -----

    /** The session's user; never anything the browser sends. Owner key: the identity provider's name and the username. */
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
     * The session's security levels now, as Perspective gives them (Public, Authenticated, the
     * user's roles, the security zones): what a tag's read permissions are checked against.
     */
    TagAccess.Clearance clearance() {
        WebAuthStatus s = session().getWebAuthStatus();
        return s == null ? TagAccess.Clearance.NONE : TagAccess.Clearance.of(s.getSecurityLevels());
    }

    /** The configuration of the request's selection as it is now (see {@link Authorization#now}). */
    private Configurations.Active configuration(Selection sel) throws ChartException {
        return authorization.now(sel).active();
    }

    /**
     * What a read of this chart may do, asked again after its read and right before its data goes
     * out (see {@link Authorization#reads}): the configuration of the request's selection as it is
     * at that moment, and none once the component has switched to another configuration.
     */
    private OverlayRequests.Access access(Selection sel) {
        return authorization.reads(sel, new Authorization.Tags() {
            @Override
            public Set<String> unreadable(List<TagRef> tags, TagAccess.Clearance c, long deadline) throws Exception {
                return tagAccess.unreadable(tags, c, deadline);
            }

            @Override
            public String historian(TagRef tag, long deadline) throws Exception {
                return infos.historyProvider(tag, deadline);
            }

            @Override
            public Map<String, String> historians(List<TagRef> tags, long deadline) throws Exception {
                return infos.historyProviders(tags, deadline);
            }

            @Override
            public boolean discrete(TagRef tag, long deadline) {
                return discreteType(tag, deadline);
            }

            @Override
            public long gapAfter(TagRef tag, long deadline) {
                TagInfoReader r = infos;
                return r == null ? 0 : r.gapAfter(tag, deadline);
            }

            @Override
            public HistorianType historianType(String historian) {
                return HistorianType.of(platform.historianType(historian));
            }
        });
    }

    /**
     * Whether the tag's own data type is discrete (Boolean, text), so it is never
     * averaged even when the browser does not know the type yet. Read by {@code deadline} at most.
     */
    private boolean discreteType(TagRef tag, long deadline) {
        TagInfoReader r = infos;
        if (r == null) {
            return false;
        }
        try {
            TagInfo info = r.read(tag, deadline);
            return info != null && info.exists() && info.discrete();
        } catch (Exception e) {
            return false;
        }
    }

    // ----- init -----

    private JsonObject init(Selection sel) {
        ChartUser user = user();
        JsonObject out = new JsonObject();
        JsonObject u = new JsonObject();
        u.addProperty("authenticated", user.authenticated());
        u.addProperty("userName", user.userName());
        u.addProperty("displayName", user.displayName());
        u.addProperty("source", user.source());
        u.add("roles", Json.array(new ArrayList<>(user.roles())));
        out.add("user", u);
        String name = sel.name();
        boolean notText = ConfigSelection.notText(name);
        Optional<Configurations.Active> found = notText ? Optional.empty() : services.configurations().find(name);
        JsonObject c = new JsonObject();
        c.addProperty("name", notText ? "" : name);
        c.addProperty("exists", found.isPresent());
        if (found.isPresent()) {
            Configurations.Active a = found.get();
            ChartConfiguration cfg = a.config();
            ChartPermissions p = a.permissions();
            c.addProperty("savesCharts", a.charts() != null);
            if (a.problem() != null) {
                // (A database's own text is for the gateway page, where it is shown; the chart says where to look.)
                c.addProperty("problem", a.charts() == null ? a.problem() : "The chart database of configuration '"
                    + a.name() + "' cannot be used just now: the gateway page (Services > PowerChart Ultra) says why.");
            }
            // (Unset limits go as null: no limit.)
            c.addProperty("maxPens", cfg.maxPens());
            // (The limit in force, also when Maximum Pens is empty: what the gateway reads and stores at most.)
            c.addProperty("penLimit", cfg.penLimit());
            c.addProperty("maxRangeMs", cfg.maxRangeDays() == null ? null : cfg.maxRangeMillis());
            c.addProperty("maxExportPoints", cfg.maxExportPoints());
            c.addProperty("alarms", !cfg.alarmJournal().isEmpty());
            // ("Cleaning = #2f6fb0" lines: the component reads them as it reads them on the gateway page.)
            c.add("stateColors", Json.array(cfg.stateColors()));
            u.addProperty("canSave", a.charts() != null && p.canSave(user));
            u.addProperty("canShare", a.charts() != null && p.canShare(user));
            u.addProperty("canStar", a.charts() != null && user.authenticated());
            u.addProperty("isAdmin", p.isAdmin(user));
            u.addProperty("canNote", p.canNote(user));
            // (The roles that may save, only to say so to a signed-in user who may not. The roles
            // to pick from when sharing are asked when the share dialog opens: charts.shareRoles.)
            if (user.authenticated() && !p.canSave(user)) {
                u.add("saveRoles", Json.array(cfg.saveRoles()));
            }
        } else {
            c.addProperty("problem", notText ? ConfigSelection.NOT_TEXT : services.configurations().notRunning(name));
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
     * The roles to share with ({@code charts.shareRoles}), for a user who may share: read from the
     * user source on the work queue (it can be slow), then checked against who the user is and what
     * the configuration allows now. Answered as {@code {roles, problem?}}.
     */
    private JsonObject shareRolesAnswer(Selection sel) throws Exception {
        Authorization.Grant g = authorization.now(sel);
        mayShare(g);
        ShareRoles.Result roles = shareRoles(g.user());
        Authorization.Grant n = authorization.now(sel);
        if (!n.user().source().equals(g.user().source()) || !n.user().userName().equals(g.user().userName())) {
            throw new ChartException(Code.STALE, "You signed in or out while this request waited. Try again.");
        }
        mayShare(n);
        JsonObject out = new JsonObject();
        out.add("roles", Json.array(roles.roles()));
        if (roles.problem() != null) {
            out.addProperty("problem", roles.problem());
        }
        return out;
    }

    private static void mayShare(Authorization.Grant g) throws ChartException {
        if (g.active().charts() == null || !g.active().permissions().canShare(g.user())) {
            throw new ChartException(Code.FORBIDDEN, "You may not share charts here.");
        }
    }

    /** The roles of the user source behind the session's identity provider (see {@link ShareRoles}). */
    private ShareRoles.Result shareRoles(ChartUser user) {
        return ShareRoles.of(user, source -> {
            var profile = services.context().getUserSourceManager().getProfile(source);
            return profile == null ? Optional.empty()
                : Optional.<Collection<String>>of(profile.getRoles().stream().map(r -> r.getName()).toList());
        }, platform::identityProvider);
    }

    // ----- history, bars, export -----

    private CompletableFuture<JsonObject> history(JsonObject req, Selection sel, long deadline) throws Exception {
        configuration(sel);
        List<HistoryRequests.Pen> pens = new ArrayList<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.add(new HistoryRequests.Pen(str(pen, "key", ""), str(pen, "path", ""), bool(pen, "discrete", false)));
        }
        return history.history(access(sel), str(req, "loadId", ""), lng(req, "seq", 0), str(req, "stream", ""),
            lng(req, "start", 0), lng(req, "end", 0), integer(req, "rawLimit", 5000), integer(req, "buckets", 1000), pens,
            deadline);
    }

    private CompletableFuture<JsonObject> bars(JsonObject req, Selection sel, long deadline) throws Exception {
        configuration(sel);
        List<HistoryRequests.BarPen> pens = new ArrayList<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.add(new HistoryRequests.BarPen(str(pen, "key", ""), str(pen, "path", ""), integer(pen, "every", 1),
                str(pen, "unit", "hour"), str(pen, "value", "sum")));
        }
        return history.bars(access(sel), str(req, "loadId", ""), lng(req, "seq", 0), str(req, "stream", ""),
            lng(req, "start", 0), lng(req, "end", 0), str(req, "tz", "UTC"), pens, deadline);
    }

    private void sendSeries(String loadId, long seq, String key, JsonObject series) {
        JsonObject msg = new JsonObject();
        msg.addProperty("loadId", loadId == null ? "" : loadId);
        msg.addProperty("seq", seq);
        msg.addProperty("key", key);
        msg.add("series", series);
        fireEvent("series", msg);
    }

    /** The start of an export, on the work queue: its pens' historians read together, all of it by the request's deadline. */
    private JsonObject exportStart(JsonObject req, Selection sel, long deadline) throws Exception {
        configuration(sel);
        JsonObject out = exports.start(access(sel), strings(req, "paths"), lng(req, "start", 0), lng(req, "end", 0),
            deadline);
        // (Started while the component switched configuration: its token is dropped with the rest.)
        if (!selection.isCurrent(sel)) {
            exports.clear();
            throw new SecurityException("The chart's configuration changed while the export started.");
        }
        return out;
    }

    /** The next page of one pen of an export, read on the session's read queue, answered at the latest at its deadline. */
    private CompletableFuture<JsonObject> exportPage(JsonObject req, Selection sel, long deadline) throws Exception {
        configuration(sel);
        String token = str(req, "token", "");
        int pen = integer(req, "pen", -1);
        HistoryRequests.Access a = access(sel);
        return history.queued(a, deadline, (cancelled, until) -> exports.page(token, pen, a,
            dropped -> reader(() -> cancelled.getAsBoolean() || dropped.getAsBoolean(), until), until));
    }

    /**
     * Reads through the session's tag history manager, given up once {@code cancelled} says so or
     * the chart shut down, each read taking its place on the query threads by its tag's historian.
     */
    private HistoryService reader(java.util.function.BooleanSupplier cancelled, long deadline) {
        return new HistoryService(session().getTagHistoryManager(), () -> stopped || cancelled.getAsBoolean(), deadline,
            this::place);
    }

    /** A platform read's place on the query threads, by its tag's historian (see {@link QueryThreads}). */
    private AutoCloseable place(TagRef tag, long until) {
        return services.queryThreads().enter(historianOf(tag, until), until);
    }

    /**
     * Places on the query threads by the tag's historian as last read from it, or by the historian
     * a request already read for the tag (a note write: taken at once, nothing read).
     */
    private final HistoryService.Threads places = new HistoryService.Threads() {
        @Override
        public AutoCloseable enter(TagRef tag, long until) {
            return place(tag, until);
        }

        @Override
        public AutoCloseable enter(TagRef tag, String historian, long until) {
            return historian == null ? place(tag, until) : services.queryThreads().enter(historian, until);
        }
    };

    /**
     * The tag's historian as last read from it (for sharing the query threads, not for any check),
     * read by {@code until} at most.
     */
    private String historianOf(TagRef tag, long until) {
        TagInfoReader r = infos;
        try {
            TagInfo i = r == null ? null : r.read(tag, until);
            return i == null || i.historyProvider() == null ? "" : i.historyProvider();
        } catch (Exception e) {
            return "";
        }
    }

    // ----- live -----

    private JsonObject live(JsonObject req, Selection sel, long deadline) throws Exception {
        Configurations.Active act = configuration(sel);
        ChartConfiguration cfg = act.config();
        List<JsonObject> pens = objects(req, "pens");
        if (pens.size() > cfg.penLimit()) {
            throw new Errors.Invalid("A chart here has at most " + cfg.penLimit() + " pens.");
        }
        Map<String, TagRef> want = new LinkedHashMap<>();
        JsonArray refused = new JsonArray();
        for (JsonObject pen : pens) {
            String key = str(pen, "key", "");
            // A tag for live values: inside the roots; the allowed historians only govern history.
            Optional<TagRef> tag = act.pathRules().allowedTag(str(pen, "path", ""));
            if (tag.isPresent()) {
                want.put(key, tag.get());
            } else {
                refused.add(key);
            }
        }
        // (And one the session's security levels may read: each value is checked again as it comes, see LiveFeed.)
        Set<String> unreadable = tagAccess.unreadable(new ArrayList<>(want.values()), clearance(), deadline);
        want.entrySet().removeIf(e -> {
            if (unreadable.contains(e.getValue().full().toLowerCase(java.util.Locale.ROOT))) {
                refused.add(e.getKey());
                return true;
            }
            return false;
        });
        long gen = lng(req, "gen", 0);
        boolean applied = live.set(want, lng(req, "interval", 500), gen, liveLoad(req));
        JsonObject out = new JsonObject();
        out.addProperty("gen", gen);
        out.addProperty("applied", applied);
        out.addProperty("subscribed", want.size());
        out.add("refused", refused);
        return out;
    }

    /** The load a live request belongs to; null when the browser sends none. */
    private static String liveLoad(JsonObject req) {
        return req.has("loadId") && req.get("loadId").isJsonPrimitive() ? req.get("loadId").getAsString() : null;
    }
}
