package com.mustrysolutions.powerchartultra.gateway;

import static com.mustrysolutions.powerchartultra.common.PowerChartUltraModule.URL_ALIAS;

import java.util.List;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.licensing.LicenseState;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.dataroutes.RouteGroup;
import com.inductiveautomation.ignition.gateway.datasource.Datasource;
import com.inductiveautomation.ignition.gateway.model.AbstractGatewayModuleHook;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;
import com.inductiveautomation.ignition.gateway.web.systemjs.SystemJsModule;
import com.inductiveautomation.perspective.common.api.ComponentRegistry;
import com.inductiveautomation.perspective.gateway.api.ComponentModelDelegateRegistry;
import com.inductiveautomation.perspective.gateway.api.PerspectiveContext;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartViews;
import com.mustrysolutions.powerchartultra.gateway.charts.KeyedHash;
import com.mustrysolutions.powerchartultra.gateway.charts.UsageThreads;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.QueryThreads;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;
import com.mustrysolutions.powerchartultra.gateway.perspective.PowerChartDelegate;
import com.mustrysolutions.powerchartultra.gateway.perspective.Services;
import com.mustrysolutions.powerchartultra.gateway.web.ConfigRoutes;
import com.mustrysolutions.powerchartultra.gateway.web.ConfigurationForm;

/**
 * Gateway hook: registers the component and its model delegate, runs the named
 * configurations, mounts the gateway page (Services > PowerChart Ultra) and its JSON
 * routes, and serves the web bundle.
 */
public class PowerChartUltraGatewayHook extends AbstractGatewayModuleHook {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Gateway");

    private GatewayContext context;
    private Configurations configurations;
    /** The gateway page, under /app. */
    static final String PAGE_PATH = "/services/powerchart-ultra";

    private ComponentRegistry componentRegistry;
    private ComponentModelDelegateRegistry delegateRegistry;
    private ExecutorService requests;
    private ExecutorService queries;
    private ExecutorService work;
    /** User source role lookups, waited for a bounded time: one that hangs holds one of these, never a work thread. */
    private ExecutorService lookups;
    private ScheduledExecutorService scheduler;
    /** The thread the opens of saved charts are counted on, and the threads the lists' counts are read on. */
    private ExecutorService counting;
    private ExecutorService usage;
    /** Writes the file of the opens lost, never on a request's thread ({@link ChartViews}). */
    private ExecutorService saving;
    /** Counts the opens of saved charts, on {@link #counting}. */
    private ChartViews views;

    @Override
    public void setup(GatewayContext context) {
        this.context = context;
        this.configurations = new Configurations(context);
        // Registered, the type gets the platform's resource REST API (/data/api/v1/resources/...),
        // which the gateway page's resource grid and form use.
        try {
            context.getConfigurationManager().getResourceTypeMetaRegistry().register(ChartConfiguration.META);
        } catch (RuntimeException e) {
            log.warn("The configuration resource type could not be registered; the gateway page cannot list "
                + "configurations until the gateway restarts: " + e.getMessage());
        }
        var nav = context.getWebResourceManager().getNavigationModel();
        // Services > PowerChart Ultra, next to Historians. The platform only renders pages of its
        // own categories by itself, so the page is a small module that puts the platform's resource
        // grid, create wizard, edit drawer and generated form on our resource type, as IA's own
        // modules do for theirs (Alarm Rosters, Historians).
        nav.getServices().addCategory("powerchart-ultra", category -> category
            .label("PowerChart Ultra")
            .addAssociatedResourceType(ChartConfiguration.RESOURCE_TYPE)
            .mount(PAGE_PATH, "ConfigurationsPage",
                new SystemJsModule("com.mustrysolutions.powerchartultra.ConfigurationsPage",
                    "/res/" + URL_ALIAS + "/configurations-page.js")));
    }

    @Override
    public void startup(LicenseState activationState) {
        requests = pool("powerchart-ultra-request", 8, 2000);
        // (Room for spare threads: a read a historian never ends holds its thread, see QueryThreads.)
        ThreadPoolExecutor q = new ThreadPoolExecutor(QUERY_THREADS, QUERY_THREADS + QueryThreads.MAX_SPARE, 60,
            TimeUnit.SECONDS, new LinkedBlockingQueue<>(10_000), daemon("powerchart-ultra-query"));
        q.allowCoreThreadTimeOut(true);
        queries = q;
        QueryThreads queryThreads = new QueryThreads(spare -> q.setCorePoolSize(QUERY_THREADS + spare));
        work = pool("powerchart-ultra-work", 8, 2000);
        lookups = pool("powerchart-ultra-lookup", 2, 100);
        // (A cancelled timer, a deadline answered early say, leaves the queue at once, not at its delay.)
        ScheduledThreadPoolExecutor timers = new ScheduledThreadPoolExecutor(1, daemon("powerchart-ultra-live"));
        timers.setRemoveOnCancelPolicy(true);
        scheduler = timers;
        ReadQueue.Sessions reads = new ReadQueue.Sessions(queries);
        ReadQueue.Sessions workQueues = new ReadQueue.Sessions(work, ReadQueue.RUNNING);
        scheduler.scheduleWithFixedDelay(() -> {
            try {
                queryThreads.check();
                // (A read past its deadline gives its session's place back; its thread stays counted above.
                // So does work past its deadline.)
                reads.tick();
                workQueues.tick();
            } catch (RuntimeException e) {
                log.debugf("Query threads check failed: %s", e.toString());
            }
        }, 5, 5, TimeUnit.SECONDS);
        configurations.startup();

        PerspectiveContext perspective = PerspectiveContext.get(context);
        // (Viewers kept as keyed codes, the key in the gateway's own folder for this module's local
        // settings, never in a chart database: data/config/local/<module id>/viewer-key.)
        // (The opens lost kept over a restart beside it: opens-lost.)
        java.nio.file.Path local = context.getSystemManager().getModuleConfigLocalDir(PowerChartUltraModule.MODULE_ID);
        // (The opens counted on ChartViews.THREADS threads of the hook's, one count of a database at a time,
        // the file of those lost written on one more, the lists' open counts read on UsageThreads.THREADS.)
        counting = pool("powerchart-ultra-opens", ChartViews.THREADS, ChartViews.MAX_WAITING);
        saving = pool("powerchart-ultra-opens-lost", 1, 1);
        usage = pool("powerchart-ultra-usage", UsageThreads.THREADS, UsageThreads.QUEUE);
        views = new ChartViews(counting, saving, new UsageThreads(usage),
            KeyedHash.fromFile(local.resolve("viewer-key")), local.resolve("opens-lost"));
        configurations.opensProblem(views::opensLostProblem);
        views.namesInUse(configurations::usageTables);
        Services services = new Services(context, configurations, requests, scheduler,
            reads, workQueues, lookups, queryThreads, views);
        componentRegistry = perspective.getComponentRegistry();
        delegateRegistry = perspective.getComponentModelDelegateRegistry();
        if (componentRegistry != null && delegateRegistry != null) {
            PowerChartUltraModule.COMPONENTS.forEach(componentRegistry::registerComponent);
            delegateRegistry.register(PowerChartUltraModule.COMPONENT_ID,
                component -> new PowerChartDelegate(component, services));
        } else {
            log.error("Perspective's component registry was not found; PowerChart Ultra is not available.");
        }
        log.info("PowerChart Ultra started.");
    }

    @Override
    public void shutdown() {
        if (delegateRegistry != null) {
            delegateRegistry.remove(PowerChartUltraModule.COMPONENT_ID);
        }
        if (componentRegistry != null) {
            PowerChartUltraModule.COMPONENTS.forEach(d -> componentRegistry.removeComponent(d.id()));
        }
        // (The counts still waiting made first, while the chart databases are there.)
        if (views != null) {
            views.shutdown();
        }
        if (configurations != null) {
            configurations.shutdown();
        }
        // History reads run on the query threads themselves (the platform writes their rows on the
        // caller's thread): interrupting one makes the platform log the read as an error, so they
        // get a few seconds to drain first (their charts have shut down, so they keep nothing).
        if (queries != null) {
            queries.shutdown();
            try {
                queries.awaitTermination(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        for (ExecutorService e : new ExecutorService[] {requests, queries, work, lookups, scheduler, counting, saving,
            usage}) {
            if (e != null) {
                e.shutdownNow();
            }
        }
    }

    @Override
    public void mountRouteHandlers(RouteGroup routes) {
        new ConfigRoutes(configurations, () -> new ConfigurationForm.Choices(
            names(() -> context.getDatasourceManager().getDatasources().stream().map(Datasource::getName).toList()),
            names(() -> List.copyOf(context.getAlarmManager().getAvailableJournalProfiles())),
            names(() -> List.copyOf(context.getTagHistoryManager().getTagHistoryProviders())),
            names(() -> List.copyOf(context.getTagManager().getTagProviderNames())),
            configurations.resources().stream().map(r -> r.config()).toList())).mount(routes);
    }

    /** Sorted names for a picker; none when the service is not available. */
    private static List<String> names(Supplier<List<String>> source) {
        try {
            return source.get().stream().sorted(String.CASE_INSENSITIVE_ORDER).toList();
        } catch (RuntimeException e) {
            return List.of();
        }
    }

    @Override
    public Optional<String> getMountedResourceFolder() {
        return Optional.of("mounted");
    }

    @Override
    public Optional<String> getMountPathAlias() {
        return Optional.of(URL_ALIAS);
    }

    @Override
    public boolean isFreeModule() {
        return true;
    }

    @Override
    public boolean isMakerEditionCompatible() {
        return true;
    }

    /** Threads for historian reads, over every session. */
    static final int QUERY_THREADS = 8;

    private static ExecutorService pool(String name, int threads, int queue) {
        ThreadPoolExecutor p = new ThreadPoolExecutor(threads, threads, 60, TimeUnit.SECONDS,
            new LinkedBlockingQueue<>(queue), daemon(name));
        p.allowCoreThreadTimeOut(true);
        return p;
    }

    private static ThreadFactory daemon(String name) {
        AtomicInteger n = new AtomicInteger();
        return r -> {
            Thread t = new Thread(r, name + "-" + n.incrementAndGet());
            t.setDaemon(true);
            return t;
        };
    }
}
