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
import java.util.function.BooleanSupplier;
import java.util.function.Function;

import com.inductiveautomation.ignition.common.auth.web.WebAuthUser;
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

import com.mustrysolutions.powerchartultra.gateway.Committed;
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
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.overlays.OverlayRequests;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.history.QueryThreads;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;
import com.mustrysolutions.powerchartultra.gateway.perspective.ConfigSelection.Selection;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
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
 * checked before it reaches a tag, a historian or the chart table. A request keeps only its
 * {@link ChartRequest} across a wait (its selection, the session's user when its event was handled,
 * its deadline), never what it was allowed: every answer that carries protected data and every
 * write asks {@link Authorization} again right before it goes out or writes (the component's
 * selection, the configuration as it is then, the session's user then, still the request's
 * identity), and checks its own object against that.
 * A read that is still under way when the component switches to another configuration sends
 * nothing.
 *
 * <p>Reads and writes are answered apart ({@link Answers}). A read's answer is protected data, sent
 * through the read publisher only while the component still selects the configuration it was read under. A
 * write's answer is a {@link Committed}: recorded the moment the write is made and sent as it is
 * ({@link WorkRequests.Reply#written}), also once the component switched configuration, the user's
 * access changed or its deadline came (the browser keeps an answer for a chart it no longer shows
 * off the chart on screen).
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

    /**
     * The configuration the component selects, from its {@code configuration} prop: read when
     * the component starts and then followed for changes made on the gateway (bindings,
     * scripts), never for changes written by the browser. A public prop can be written from the
     * browser, and the configuration decides what the chart may do.
     */
    private final ConfigSelection selection = new ConfigSelection();
    private volatile PropertyTree.Subscription configSubscription;
    /**
     * Whether browse and search leave out tags without history, from the {@code hideTagsWithoutHistory}
     * prop, followed as {@code configuration} is: a browser's write is not followed.
     */
    private final ListingChoice listing = new ListingChoice();
    private volatile PropertyTree.Subscription listingSubscription;
    /** What a request may do now (see {@link Authorization}): asked afresh before every answer and write. */
    private final Authorization authorization;
    /** Whether the component is drawn in the Designer ({@link #inDesigner}): no open of it is counted. */
    private final boolean designer;
    /** How answers go out: a read's under the selection, a write's as made, a failure as told. */
    private final Answers answers;

    public PowerChartDelegate(Component component, Services services) {
        super(component);
        this.services = services;
        this.designer = inDesigner(component);
        this.platform = new PlatformResources((type, name) -> services.context().getConfigurationManager()
            .getNamedResource(type, name));
        this.answers = new Answers(selection, log);
        this.authorization = new Authorization(selection, name -> services.configurations().find(name),
            name -> services.configurations().notRunning(name), this::user, this::clearance, this::noticeActive);
    }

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
                    return new AlarmOverlay(services.context().getAlarmManager()).query(journal, tags, start, end, deadline);
                }
            }
        });
        // (The configuration it names replaced on the gateway: the browser reads it again, `init`.)
        unfollow = services.configurations().changes().follow(this::configName, () -> {
            if (!stopped) {
                fireEvent("configChanged", new JsonObject());
            }
        });
        started = true;
        session().queue().runOrSubmit(() -> {
            // (Shut down before this ran: nothing to follow, and no subscription left behind.)
            if (stopped) {
                return;
            }
            PropertyTree props = component.getPropertyTreeOf(PropertyType.props);
            select(ConfigSelection.nameOf(props.read("configuration").map(QualifiedValue::getValue).orElse(null)));
            // (The value, not the event's json: a bound prop's json carries its quality and time too.)
            configSubscription = props.subscribe("configuration", Origin.allBut(Origin.Browser),
                ev -> select(ConfigSelection.nameOf(Optional.ofNullable(ev.readValue()).map(QualifiedValue::getValue).orElse(null))));
            listing.set(props.read("hideTagsWithoutHistory").map(QualifiedValue::getValue).orElse(null));
            listingSubscription = props.subscribe("hideTagsWithoutHistory", Origin.allBut(Origin.Browser),
                ev -> listing.set(Optional.ofNullable(ev.readValue()).map(QualifiedValue::getValue).orElse(null)));
            // (Shut down while it subscribed: onShutdown may have looked before these were set.)
            if (stopped) {
                unsubscribe();
            }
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

    /** Stops the chart following its configuration's changes. */
    private volatile Runnable unfollow;

    /** Set once {@link #onStartup} has made the chart's readers: a request before that is answered as not started. */
    private volatile boolean started;

    private static final String NOT_STARTED = "The chart has not started yet. Try again in a moment.";

    /** Stops following the configuration and hideTagsWithoutHistory props (each once). */
    private synchronized void unsubscribe() {
        for (PropertyTree.Subscription sub : new PropertyTree.Subscription[] {configSubscription, listingSubscription}) {
            if (sub != null) {
                sub.unsubscribe();
            }
        }
        configSubscription = null;
        listingSubscription = null;
    }

    @Override
    protected void onShutdown() {
        stopped = true;
        LiveFeed l = live;
        if (l != null) {
            l.stop();
        }
        unsubscribe();
        Runnable u = unfollow;
        if (u != null) {
            u.run();
        }
        exports.clear();
        // (Its reads and work still waiting leave the queues now, not when the next is queued.)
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
        if (act.invalid()) {
            return false;
        }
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
        if (!started) {
            replyError(id, "notConfigured", NOT_STARTED, null);
            return;
        }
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
        // (Who sent it, as the session has it now: every grant of the request must still be this user.)
        ChartUser identity = user();
        // The selection is read on the session's queue at startup; a request that arrives
        // before that waits for it on the same queue.
        session().queue().runOrSubmit(selection::current).whenComplete((sel, error) -> {
            if (error != null || sel == null) {
                replyError(id, "notConfigured", NOT_STARTED, null);
                return;
            }
            ChartRequest r = new ChartRequest(sel, identity, deadline);
            if (blocking(op)) {
                work(id, op, req, r, search);
                return;
            }
            try {
                services.requests().submit(() -> run(op, req, r, search, direct(id)));
            } catch (RejectedExecutionException e) {
                replyError(id, "busy", WorkRequests.BUSY, null);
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

    /**
     * A request on the session's work queue with its deadline (see {@link WorkRequests}): answered
     * once, at its deadline at the latest, even while its call still runs.
     */
    private void work(String id, String op, JsonObject req, ChartRequest r, long search) {
        TagRequests t = tagRequests;
        // (Not started by the request's deadline, or a newer search came: it never starts.)
        BooleanSupplier replaced = () -> search > 0 && t != null && t.searchReplaced(search);
        WorkRequests.Reply to = direct(id);
        // (Nothing is said once the component has shut down, its deadline's answer neither.)
        WorkRequests.Reply quiet = new WorkRequests.Reply() {
            @Override
            public boolean ok(JsonObject data) {
                return !stopped && to.ok(data);
            }

            @Override
            public void error(String code, String message) {
                error(code, message, null);
            }

            @Override
            public void error(String code, String message, JsonObject detail) {
                if (!stopped) {
                    to.error(code, message, detail);
                }
            }

            @Override
            public void written(Committed answer) {
                if (!stopped) {
                    to.written(answer);
                }
            }
        };
        // (A saved-chart write still running at its deadline may still be stored: said so, so that a
        // save is not simply made again. A note write never comes here: it goes on the session's read
        // queue, which says the same at its deadline, HistoryRequests.written.)
        String late = SavedChartRequests.writes(op) ? SavedChartRequests.MAY_BE_DONE : WorkRequests.LATE;
        new WorkRequests(work, services.scheduler(), System::currentTimeMillis).submit(r.deadline(), late, quiet,
            out -> run(op, req, r, search, out),
            () -> stopped || replaced.getAsBoolean(),
            out -> {
                if (replaced.getAsBoolean()) {
                    out.error("stale", "A newer search replaced this one.");
                } else if (!stopped) {
                    out.error("timeout", "The gateway did not get to this request in time. Try again in a moment.");
                }
            });
    }

    /** The reply of a request answered as it is read, sent to the browser under its id. */
    private WorkRequests.Reply direct(String id) {
        return new WorkRequests.Reply() {
            @Override
            public boolean ok(JsonObject data) {
                replyOk(id, data);
                return true;
            }

            @Override
            public void error(String code, String message) {
                replyError(id, code, message, null);
            }

            @Override
            public void error(String code, String message, JsonObject detail) {
                replyError(id, code, message, detail);
            }

            @Override
            public void written(Committed answer) {
                replyOk(id, answer.answer());
            }
        };
    }

    /**
     * One request, under the selection it arrived with and for the user who sent it: checked when
     * it starts (also that the session's user is still its identity, else it is stale) and again
     * when its answer goes out, so nothing read or decided under a configuration the component has
     * switched away from reaches the browser. (What the answer may hold was checked by the request
     * itself right before, through {@link Authorization}.) A write that was made is answered as made,
     * whatever comes after ({@link Committed}).
     */
    private void run(String op, JsonObject req, ChartRequest r, long search, WorkRequests.Reply out) {
        Selection sel = r.selection();
        try {
            selection.check(sel);
            authorization.sameUser(r);
            if (SavedChartRequests.handles(op) && !"charts.shareRoles".equals(op)) {
                savedCharts(op, req, r, out);
                return;
            }
            // (A note stored or removed: answered as made, whatever the selection is by then.)
            CompletableFuture<Committed> written = dispatchWrite(op, req, r);
            if (written != null) {
                answers.written(out, op, written);
                return;
            }
            // (History, bars, export pages, notes and alarms answer once read; the rest at once.)
            CompletableFuture<JsonObject> later = dispatchLater(op, req, r);
            if (later != null) {
                answers.read(out, op, sel, later);
                return;
            }
            answers.read(out, sel, dispatch(op, req, r, search));
        } catch (Exception e) {
            answers.failed(out, op, e);
        }
    }

    /**
     * A saved-chart request ({@link SavedChartRequests}): its answer put together right before it is
     * sent, under the grant and the component's selection then, reading nothing in between (a read
     * whose chart table, configuration or user changed meanwhile is refused as stale; a write that was
     * made is answered as made, its acknowledgement recorded on {@code out} the moment it was made, so
     * that its deadline answers with it too). Only after it has gone, a configuration whose chart
     * database just answered a list is marked healthy: that may wait for the configurations' monitor,
     * which no answer waits for.
     */
    private void savedCharts(String op, JsonObject req, ChartRequest r, WorkRequests.Reply out) throws Exception {
        SavedChartRequests charts = new SavedChartRequests(authorization.charts(r), r.deadline(), out::committed,
            services.views());
        if (SavedChartRequests.writes(op)) {
            out.written(charts.write(op, req).send(selection.isCurrent(r.selection())));
            return;
        }
        // (Its own check right before it is sent, then the read publisher's.)
        SavedChartRequests.Read a = charts.read(op, req);
        boolean sent = answers.read(out, r.selection(), a.send(selection.isCurrent(r.selection())));
        long at = System.currentTimeMillis();
        if ("charts.list".equals(op)) {
            services.configurations().markHealthy(r.selection().name(), a.charts());
        }
        // (A saved chart opened to be shown: counted only when its answer went out, not one answered at
        // its deadline already, on the day it went; best effort, on a thread of its own.)
        if (sent && a.shown() != null && services.views() != null && !designer) {
            services.views().opened(a.charts(), sessionId, a.user(), a.shown(), at, a.daily());
        }
    }

    /**
     * Whether {@code component} is drawn in the Designer, whose opens of a saved chart are no one's use of it:
     * the platform models a Designer's components with classes of its own (8.3.0 to 8.3.6 and 2027:
     * {@code DesignerComponentModel}), reached by name since they are not in its API (a renamed one counts
     * as a session's, as before).
     */
    static boolean inDesigner(Object component) {
        for (Class<?> c = component == null ? null : component.getClass(); c != null; c = c.getSuperclass()) {
            if (c.getName().equals("com.inductiveautomation.perspective.gateway.model.DesignerComponentModel")) {
                return true;
            }
        }
        return false;
    }

    private JsonObject dispatch(String op, JsonObject req, ChartRequest r, long search) throws Exception {
        long deadline = r.deadline();
        if ("charts.shareRoles".equals(op)) {
            return shareRolesAnswer(r);
        }
        return switch (op) {
            case "init" -> init(r.selection());
            // (With the chart's hideTagsWithoutHistory prop as the gateway follows it, never as a request says.)
            case "browse" -> tagRequests.browse(authorization.tags(r), str(req, "path"), listing.current(), deadline);
            case "search" -> tagRequests.search(authorization.tags(r), str(req, "query", ""), listing.current(), search,
                deadline);
            case "tagInfo" -> tagRequests.tagInfo(authorization.tags(r), configuration(r).config().penLimit(),
                strings(req, "paths"), strings(req, "limits"), bool(req, "fresh", false), deadline);
            case "export.start" -> exportStart(req, r);
            default -> throw new Errors.Invalid("Unknown request: " + op);
        };
    }

    /**
     * The reads answered once read, started here; null for every other request.
     * Each is answered by {@code deadline}, stamped when it arrived.
     */
    private CompletableFuture<JsonObject> dispatchLater(String op, JsonObject req, ChartRequest r)
            throws Exception {
        long deadline = r.deadline();
        return switch (op) {
            case "history" -> history(req, r);
            case "live" -> live(req, r);
            case "bars" -> bars(req, r);
            case "export.page" -> exportPage(req, r);
            case "notes" -> {
                configuration(r);
                // (Without a focus, the whole range is in focus.)
                long start = lng(req, "start", 0);
                long end = lng(req, "end", 0);
                yield overlays.notes(access(r), strings(req, "paths"), start, end, lng(req, "focusStart", start),
                    lng(req, "focusEnd", end), deadline);
            }
            case "alarms" -> {
                configuration(r);
                yield overlays.alarms(access(r), strings(req, "paths"), lng(req, "start", 0), lng(req, "end", 0),
                    deadline);
            }
            default -> null;
        };
    }

    /**
     * The writes answered once made (a note stored or removed), started here; null for every other
     * request. Each is answered by {@code deadline}, stamped when it arrived, with its acknowledgement
     * once it was made.
     */
    private CompletableFuture<Committed> dispatchWrite(String op, JsonObject req, ChartRequest r) throws Exception {
        long deadline = r.deadline();
        return switch (op) {
            case "notes.save" -> {
                configuration(r);
                yield overlays.saveNote(access(r), str(req, "path", ""), str(req, "id", ""), lng(req, "noteTime", 0),
                    lng(req, "time", 0), lng(req, "endTime", 0), str(req, "text", ""), deadline);
            }
            case "notes.delete" -> {
                configuration(r);
                yield overlays.deleteNote(access(r), str(req, "path", ""), str(req, "id", ""), lng(req, "time", 0),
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

    private void replyError(String id, String code, String message, JsonObject detail) {
        JsonObject err = new JsonObject();
        err.addProperty("code", code);
        err.addProperty("message", message == null ? "" : message);
        if (detail != null) {
            err.add("detail", detail);
        }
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
    private Configurations.Active configuration(ChartRequest r) throws ChartException {
        return authorization.now(r).active();
    }

    /**
     * What a read of this chart may do, asked again after its read and right before its data goes
     * out (see {@link Authorization#reads}): the configuration of the request's selection as it is
     * at that moment, and none once the component has switched to another configuration.
     */
    private OverlayRequests.Access access(ChartRequest request) {
        return authorization.reads(request, new Authorization.Tags() {
            @Override
            public CompletableFuture<Map<String, String>> unreadable(List<TagRef> tags, TagAccess.Clearance c) {
                return tagAccess.unreadableAsync(tags, c);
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
                // (Discrete by its own data type (Boolean, text), so it is never averaged even when
                // the browser does not know the type yet.)
                return fromInfo(tag, deadline, i -> i.exists() && i.discrete(), false);
            }

            @Override
            public boolean text(TagRef tag, long deadline) {
                return fromInfo(tag, deadline, i -> i.exists() && i.text(), false);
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
     * What {@code what} says of the tag's info, read by {@code deadline} at most; {@code otherwise}
     * when it cannot be read.
     */
    private <T> T fromInfo(TagRef tag, long deadline, Function<TagInfo, T> what, T otherwise) {
        TagInfoReader r = infos;
        try {
            TagInfo info = r == null ? null : r.read(tag, deadline);
            return info == null ? otherwise : what.apply(info);
        } catch (Exception e) {
            return otherwise;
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
            // (Another for another chart table, null for none set: the browser tells a switch of table.)
            c.addProperty("chartTable", Configurations.chartTable(cfg));
            // (Another once what decides what the chart may read and see changed: its roots, historians
            // or alarm journal. The browser then reads its data, tag info and tag tree again.)
            c.addProperty("readRevision", a.readRevision());
            if (a.problem() != null) {
                // (A database's own text, another configuration or chart table: for the gateway page,
                // where it is shown; the chart says where to look. Why its settings are not valid it says.)
                c.addProperty("problem", a.chartProblem());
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
            // (The tags offered to everyone, listed first, and whether users make their own: the gateway
            // keeps a chart to them when they may not, ChartTags.)
            c.add("chartTags", Json.array(p.tags().offered()));
            c.addProperty("usersCreateTags", p.tags().usersCreate());
            Authorization.Rights r = Authorization.rights(a, user);
            u.addProperty("canSave", r.canSave());
            u.addProperty("canShare", r.canShare());
            u.addProperty("canStar", r.canStar());
            u.addProperty("isAdmin", r.isAdmin());
            u.addProperty("canNote", r.canNote());
            // (The roles that may save, only to say so to a signed-in user who may not. The roles
            // to pick from when sharing are asked when the share dialog opens: charts.shareRoles.)
            if (user.authenticated() && !p.canSave(user)) {
                u.add("saveRoles", Json.array(cfg.saveRoles()));
            }
        } else {
            c.addProperty("problem", notText ? ConfigSelection.NOT_TEXT : services.configurations().notRunning(name));
            c.addProperty("readRevision", (String) null);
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
    private JsonObject shareRolesAnswer(ChartRequest r) throws Exception {
        Authorization.Grant g = authorization.now(r);
        mayShare(g);
        ShareRoles.Result roles = shareRoles(g.user(), r.deadline());
        Authorization.Grant n = authorization.now(r);
        n.user().requireSame(g.user());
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

    /**
     * The roles of the user source behind the session's identity provider (see {@link ShareRoles}),
     * looked up on the gateway's lookup threads and waited for {@link ShareRoles#LOOKUP_MS} at most,
     * and never past the request's deadline: this work thread is free again then.
     */
    private ShareRoles.Result shareRoles(ChartUser user, long deadline) {
        long wait = Math.min(ShareRoles.LOOKUP_MS, deadline - System.currentTimeMillis());
        return ShareRoles.within(user, source -> {
            var profile = services.context().getUserSourceManager().getProfile(source);
            return profile == null ? Optional.empty()
                : Optional.<Collection<String>>of(profile.getRoles().stream().map(r -> r.getName()).toList());
        }, platform::identityProvider, services.lookups(), wait);
    }

    // ----- history, bars, export -----

    private CompletableFuture<JsonObject> history(JsonObject req, ChartRequest r) throws Exception {
        configuration(r);
        List<HistoryRequests.Pen> pens = new ArrayList<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.add(new HistoryRequests.Pen(str(pen, "key", ""), str(pen, "path", ""), bool(pen, "discrete", false)));
        }
        return history.history(access(r), str(req, "loadId", ""), lng(req, "seq", 0), str(req, "stream", ""),
            lng(req, "start", 0), lng(req, "end", 0), integer(req, "rawLimit", 5000), integer(req, "buckets", 1000), pens,
            r.deadline());
    }

    private CompletableFuture<JsonObject> bars(JsonObject req, ChartRequest r) throws Exception {
        configuration(r);
        List<HistoryRequests.BarPen> pens = new ArrayList<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.add(new HistoryRequests.BarPen(str(pen, "key", ""), str(pen, "path", ""), integer(pen, "every", 1),
                str(pen, "unit", "hour"), str(pen, "value", "sum")));
        }
        return history.bars(access(r), str(req, "loadId", ""), lng(req, "seq", 0), str(req, "stream", ""),
            lng(req, "start", 0), lng(req, "end", 0), str(req, "tz", "UTC"), pens, r.deadline());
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
    private JsonObject exportStart(JsonObject req, ChartRequest r) throws Exception {
        configuration(r);
        JsonObject out = exports.start(access(r), strings(req, "paths"), lng(req, "start", 0), lng(req, "end", 0),
            r.deadline());
        // (Started while the component switched configuration: its token is dropped with the rest.)
        if (!selection.isCurrent(r.selection())) {
            exports.clear();
            throw new Errors.Refused("The chart's configuration changed while the export started.");
        }
        return out;
    }

    /** The next page of one pen of an export, read on the session's read queue, answered at the latest at its deadline. */
    private CompletableFuture<JsonObject> exportPage(JsonObject req, ChartRequest r) throws Exception {
        configuration(r);
        String token = str(req, "token", "");
        int pen = integer(req, "pen", -1);
        ReadAuthorization.Access a = access(r);
        return history.queued(a, r.deadline(), (cancelled, until) -> exports.page(token, pen, a,
            dropped -> reader(() -> cancelled.getAsBoolean() || dropped.getAsBoolean(), until), until));
    }

    /**
     * Reads through the session's tag history manager, given up once {@code cancelled} says so or
     * the chart shut down, each read taking its place on the query threads by its tag's historian,
     * and each aggregate of a read of several read on its own where this gateway orders their
     * columns its own way ({@link HistoryService#AGGREGATES_APART}).
     */
    private HistoryService reader(BooleanSupplier cancelled, long deadline) {
        return new HistoryService(session().getTagHistoryManager(), () -> stopped || cancelled.getAsBoolean(), deadline,
            this::place).aggregatesApart(HistoryService.AGGREGATES_APART);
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
        return fromInfo(tag, until, i -> i.historyProvider() == null ? "" : i.historyProvider(), "");
    }

    // ----- live -----

    /** A live subscription (see {@link LiveRequests}): its permission read holds no request thread. */
    private CompletableFuture<JsonObject> live(JsonObject req, ChartRequest r) throws Exception {
        Map<String, String> pens = new LinkedHashMap<>();
        for (JsonObject pen : objects(req, "pens")) {
            pens.put(str(pen, "key", ""), str(pen, "path", ""));
        }
        LiveFeed feed = live;
        return new LiveRequests(authorization, (tags, levels) -> tagAccess.unreadableAsync(tags, levels),
            services.requests(), feed::set).subscribe(r, pens, lng(req, "gen", 0), lng(req, "interval", 500),
            liveLoad(req), r.deadline());
    }

    /** The load a live request belongs to; null when the browser sends none. */
    private static String liveLoad(JsonObject req) {
        return req.has("loadId") && req.get("loadId").isJsonPrimitive() ? req.get("loadId").getAsString() : null;
    }
}
