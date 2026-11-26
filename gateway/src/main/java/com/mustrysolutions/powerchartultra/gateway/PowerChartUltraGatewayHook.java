package com.mustrysolutions.powerchartultra.gateway;

import static com.mustrysolutions.powerchartultra.common.PowerChartUltraModule.URL_ALIAS;

import java.util.List;
import java.util.Optional;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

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
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.perspective.PowerChartDelegate;
import com.mustrysolutions.powerchartultra.gateway.perspective.Services;
import com.mustrysolutions.powerchartultra.gateway.web.ConfigRoutes;

/**
 * Gateway hook: registers the component and its model delegate, runs the named
 * configurations, mounts the gateway page (Services > PowerChart Ultra) and its JSON
 * routes, and serves the web bundle.
 */
public class PowerChartUltraGatewayHook extends AbstractGatewayModuleHook {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Gateway");

    private GatewayContext context;
    private Configurations configurations;
    /** The gateway page, under /app; the list, /create and /edit/<name> sit below it. */
    static final String PAGE_PATH = "/services/powerchart-ultra";

    private ComponentRegistry componentRegistry;
    private ComponentModelDelegateRegistry delegateRegistry;
    private ExecutorService requests;
    private ExecutorService queries;
    private ScheduledExecutorService scheduler;

    @Override
    public void setup(GatewayContext context) {
        this.context = context;
        this.configurations = new Configurations(context);
        var nav = context.getWebResourceManager().getNavigationModel();
        // Services > PowerChart Ultra, next to Historians. One splat route: the page routes the
        // list (/), /create and /edit/<name> itself, so each has its own URL like native pages.
        nav.getServices().addCategory("powerchart-ultra", category -> category
            .label("PowerChart Ultra")
            .addAssociatedResourceType(ChartConfiguration.RESOURCE_TYPE)
            .mount(PAGE_PATH + "/*", "ConfigurationsPage",
                new SystemJsModule("com.mustrysolutions.powerchartultra.ConfigurationsPage",
                    "/res/" + URL_ALIAS + "/configurations-page.js")));
    }

    @Override
    public void startup(LicenseState activationState) {
        requests = pool("powerchart-ultra-request", 8, 2000);
        queries = pool("powerchart-ultra-query", 8, 10_000);
        scheduler = Executors.newSingleThreadScheduledExecutor(daemon("powerchart-ultra-live"));
        configurations.startup();

        PerspectiveContext perspective = PerspectiveContext.get(context);
        Services services = new Services(context, configurations, requests, queries, scheduler);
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
        if (configurations != null) {
            configurations.shutdown();
        }
        for (ExecutorService e : new ExecutorService[] {requests, queries, scheduler}) {
            if (e != null) {
                e.shutdownNow();
            }
        }
    }

    @Override
    public void mountRouteHandlers(RouteGroup routes) {
        new ConfigRoutes(configurations, () -> new ConfigRoutes.Pickers() {
            @Override
            public List<String> connections() {
                return context.getDatasourceManager().getDatasources().stream()
                    .map(Datasource::getName).sorted(String.CASE_INSENSITIVE_ORDER).toList();
            }

            @Override
            public List<String> journals() {
                try {
                    return context.getAlarmManager().getAvailableJournalProfiles().stream()
                        .sorted(String.CASE_INSENSITIVE_ORDER).toList();
                } catch (RuntimeException e) {
                    return List.of();
                }
            }

            @Override
            public List<String> historians() {
                try {
                    return context.getTagHistoryManager().getTagHistoryProviders().stream()
                        .sorted(String.CASE_INSENSITIVE_ORDER).toList();
                } catch (RuntimeException e) {
                    return List.of();
                }
            }

            @Override
            public List<String> tagProviders() {
                return context.getTagManager().getTagProviderNames().stream()
                    .sorted(String.CASE_INSENSITIVE_ORDER).toList();
            }
        }).mount(routes);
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
