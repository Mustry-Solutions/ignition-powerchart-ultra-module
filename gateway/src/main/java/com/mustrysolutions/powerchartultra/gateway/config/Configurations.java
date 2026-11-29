package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

import com.codahale.metrics.health.HealthCheck;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.config.NamedResourceHandler;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartService;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;

/**
 * The named configurations and what runs for each: its path rules, permissions and, when
 * it has a database connection, its chart store. A change on the gateway page (or a
 * pushed resource) rebuilds the affected configuration at once; no restart. It also gives
 * the platform each configuration's status ({@link ConfigurationStatus}) and the stored
 * configurations to check a new one against ({@link ConfigurationRules}).
 */
public final class Configurations {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Config");

    /** A configuration as it runs. {@code charts} is null when it has no database connection. */
    public record Active(String name, ChartConfiguration config, ChartService charts, String problem) {}

    private final GatewayContext context;
    private final NamedResourceHandler<ChartConfiguration> handler;
    private final Map<String, Active> active = new ConcurrentHashMap<>();

    public Configurations(GatewayContext context) {
        this.context = context;
        this.handler = NamedResourceHandler.newBuilder(ChartConfiguration.META)
            .context(context)
            .onInitialOrUpdate(this::apply)
            .build();
    }

    public NamedResourceHandler<ChartConfiguration> handler() {
        return handler;
    }

    public void startup() {
        handler.startup();
        apply(handler.getResources());
        ConfigurationRules.existing(this::resources);
        ConfigurationRules.savedCharts(this::savedCharts);
        ConfigurationStatus.source(this::status);
        started = true;
        executor().execute(this::moveLegacyDescriptions);
        executor().execute(this::clearSwitchTicks);
    }

    /** Who rewrote a configuration on upgrade, in its last-modification record. */
    static final String UPGRADE_ACTOR = "PowerChart Ultra upgrade";

    /**
     * The description a configuration kept as a "description" attribute (written by the module's
     * earlier gateway page, or by hand), when the resource has none of its own; else empty. The
     * platform's resource pages and API read only the resource's own description.
     */
    static Optional<String> legacyDescription(com.inductiveautomation.ignition.common.resourcecollection.Resource r) {
        String own = r.getDocumentation();
        if (own != null && !own.isBlank()) {
            return Optional.empty();
        }
        return r.getAttribute("description")
            .filter(e -> e.isJsonPrimitive() && e.getAsJsonPrimitive().isString())
            .map(e -> e.getAsString().strip())
            .filter(d -> !d.isEmpty());
    }

    /** Moves descriptions kept as an attribute to the resource's own description (once, on upgrade). */
    private void moveLegacyDescriptions() {
        for (DecodedResource<ChartConfiguration> r : resources()) {
            Optional<String> d = legacyDescription(r.resource());
            if (d.isEmpty()) {
                continue;
            }
            try {
                handler.modify(r.name(), r.config(), UPGRADE_ACTOR, b -> {
                    b.setDocumentation(d.get());
                    b.removeAttribute("description");
                }).get(30, java.util.concurrent.TimeUnit.SECONDS);
                log.infof("Configuration '%s': its description now shows on the gateway page.", r.name());
            } catch (Exception e) {
                log.warnf("Configuration '%s': its description could not be moved: %s", r.name(), e.getMessage());
            }
        }
    }

    /** Who cleared Switch Chart Storage when the one who saved is not known. */
    static final String MODULE_ACTOR = "PowerChart Ultra";

    /**
     * Clears Switch Chart Storage on every configuration stored with it ticked, right after the Save
     * that ticked it (see {@link ConfigurationRules#tableChange}): a tick confirms that one Save only,
     * and never shows ticked in the next edit. The last modification keeps the one who saved.
     */
    private void clearSwitchTicks() {
        for (DecodedResource<ChartConfiguration> r : resources()) {
            if (!r.config().switchChartStorage()) {
                continue;
            }
            String actor = com.inductiveautomation.ignition.common.resourcecollection.LastModification.of(r.resource())
                .map(com.inductiveautomation.ignition.common.resourcecollection.LastModification::actor)
                .filter(a -> !a.isBlank()).orElse(MODULE_ACTOR);
            try {
                handler.modify(r.name(), r.config().settled(), actor, b -> { }).get(30, java.util.concurrent.TimeUnit.SECONDS);
            } catch (Exception e) {
                log.warnf("Configuration '%s': Switch Chart Storage could not be cleared: %s", r.name(), e.getMessage());
            }
        }
    }

    public void shutdown() {
        started = false;
        ConfigurationStatus.source(null);
        ConfigurationRules.existing(null);
        ConfigurationRules.savedCharts(null);
        handler.shutdown();
        active.clear();
        probes.clear();
        java.util.concurrent.ExecutorService p = prober;
        if (p != null) {
            p.shutdownNow();
        }
    }

    /** Saved charts the running configuration with this name shows; -1 when it does not run or cannot count. */
    private int savedCharts(String name) {
        Active a = find(name).orElse(null);
        if (a == null || a.charts() == null) {
            return -1;
        }
        try {
            return a.charts().countLive();
        } catch (Exception e) {
            return -1;
        }
    }

    /** The running configuration with this name, ignoring case. */
    public Optional<Active> find(String name) {
        if (name == null) {
            return Optional.empty();
        }
        return Optional.ofNullable(active.get(name.trim().toLowerCase(Locale.ROOT)));
    }

    public List<Active> all() {
        List<Active> out = new ArrayList<>(active.values());
        out.sort((a, b) -> a.name().compareToIgnoreCase(b.name()));
        return out;
    }

    /**
     * Every configuration resource, enabled or not. (The handler hands over only the enabled
     * ones, but a disabled configuration still owns its chart table.) One that cannot be read
     * is left out.
     */
    public List<DecodedResource<ChartConfiguration>> resources() {
        List<DecodedResource<ChartConfiguration>> out = new ArrayList<>();
        for (com.inductiveautomation.ignition.common.resourcecollection.Resource r
                : context.getConfigurationManager().getResources(ChartConfiguration.RESOURCE_TYPE)) {
            try {
                out.add(ChartConfiguration.META.getCodec().decode(r));
            } catch (Exception e) {
                log.debugf("Configuration resource %s could not be read: %s", r.getResourceName(), e.getMessage());
            }
        }
        return out;
    }

    private synchronized void apply(List<DecodedResource<ChartConfiguration>> resources) {
        Map<String, Active> next = new ConcurrentHashMap<>();
        // Every configuration that exists, enabled or not: one disabled for maintenance
        // keeps its chart table; a renamed or deleted one hands it on.
        java.util.Set<String> existing = new java.util.HashSet<>();
        for (DecodedResource<ChartConfiguration> r : resources) {
            existing.add(r.name().toLowerCase(Locale.ROOT));
        }
        for (DecodedResource<ChartConfiguration> r : resources()) {
            existing.add(r.name().toLowerCase(Locale.ROOT));
        }
        this.existingNames = existing;
        java.util.Set<Active> built = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        for (DecodedResource<ChartConfiguration> r : resources) {
            if (!r.enabled()) {
                continue;
            }
            String name = r.name();
            // (Switch Chart Storage is no setting: see clearSwitchTicks.)
            ChartConfiguration c = r.config().settled();
            Active previous = active.get(name.toLowerCase(Locale.ROOT));
            // Reused only when it works as configured (a configuration kept from saving, by a
            // shared table say, is built again so it recovers once the cause is gone).
            if (previous != null && previous.config().equals(c) && (previous.charts() != null || !c.savesCharts())) {
                next.put(name.toLowerCase(Locale.ROOT), previous);
                continue;
            }
            Active a = build(name, c);
            built.add(a);
            next.put(name.toLowerCase(Locale.ROOT), a);
        }
        // Two configurations on one chart table would share charts under different admin
        // and save roles: neither stores charts until one of them changes. Nothing is moved.
        Map<String, List<Active>> byTable = new java.util.HashMap<>();
        for (Active a : next.values()) {
            if (a.config().savesCharts()) {
                byTable.computeIfAbsent(storageKey(a.config()), k -> new java.util.ArrayList<>()).add(a);
            }
        }
        for (List<Active> same : byTable.values()) {
            if (same.size() < 2) {
                continue;
            }
            List<String> names = same.stream().map(Active::name).sorted().toList();
            for (Active a : same) {
                String problem = "Shares its chart table with configuration(s) " + names.stream()
                    .filter(n -> !n.equals(a.name())).map(n -> "'" + n + "'").collect(java.util.stream.Collectors.joining(", "))
                    + " (same database connection and table prefix). Saving, opening and links to saved charts are off until each uses its own table prefix.";
                log.warnf("Configuration '%s': %s", a.name(), problem);
                next.put(a.name().toLowerCase(Locale.ROOT), new Active(a.name(), a.config(), null, problem));
            }
        }
        // Replace entries one by one, never leaving the map empty while charts read it.
        active.keySet().retainAll(next.keySet());
        active.putAll(next);
        log.infof("%d PowerChart Ultra configuration(s) active: %s", active.size(),
            String.join(", ", active.values().stream().map(Active::name).sorted().toList()));
        // Tables are checked in the background, never on the platform's thread that hands over
        // the change: an unreachable database would hold it until the connection times out.
        for (Active a : next.values()) {
            if (built.contains(a) && a.charts() != null) {
                executor().execute(() -> checkTables(a));
            }
        }
        // (A resource copied in or restored from an older backup can still carry its description
        // as an attribute.)
        List<DecodedResource<ChartConfiguration>> all = resources();
        if (started && all.stream().anyMatch(r -> legacyDescription(r.resource()).isPresent())) {
            executor().execute(this::moveLegacyDescriptions);
        }
        if (started && all.stream().anyMatch(r -> r.config().switchChartStorage())) {
            executor().execute(this::clearSwitchTicks);
        }
    }

    private volatile boolean started;

    /** The chart table a configuration stores in: its database connection and table prefix. */
    public static String storageKey(ChartConfiguration c) {
        return (c.databaseConnection() + "|" + c.tablePrefix()).toLowerCase(Locale.ROOT);
    }

    /** Names of every configuration resource (enabled or not), for chart table ownership. */
    private volatile java.util.Set<String> existingNames = java.util.Set.of();

    private Active build(String name, ChartConfiguration c) {
        try {
            c.validate();
        } catch (IllegalArgumentException e) {
            log.warnf("Configuration '%s' is not valid: %s", name, e.getMessage());
            return new Active(name, c, null, e.getMessage());
        }
        if (!c.savesCharts()) {
            return new Active(name, c, null, null);
        }
        String db = c.databaseConnection();
        // The table is claimed for this configuration whenever its schema is checked; another
        // enabled configuration (looked up at that moment) that owns it keeps it.
        ChartStore store = new ChartStore(c.tablePrefix(),
            () -> context.getDatasourceManager().getConnection(db), new SchemaSetup(), name,
            n -> !n.equalsIgnoreCase(name) && existingNames.contains(n.toLowerCase(Locale.ROOT)));
        // (Its tables are checked right after, in the background: see checkTables.)
        return new Active(name, c, new ChartService(store, c.permissions()), null);
    }

    /**
     * Creates or extends a configuration's tables and claims its chart table. A table another
     * configuration owns keeps it from saving; a database that fails is shown on the gateway page
     * and in the chart, and retried on the next use. Only if nothing replaced it meanwhile.
     */
    private void checkTables(Active a) {
        String key = a.name().toLowerCase(Locale.ROOT);
        try {
            a.charts().ensureStorage();
        } catch (ChartException e) {
            log.warnf("Configuration '%s': %s", a.name(), e.getMessage());
            active.replace(key, a, new Active(a.name(), a.config(), null, e.getMessage()));
        } catch (Exception e) {
            log.warnf("Configuration '%s': tables could not be checked or created: %s", a.name(), e.getMessage());
            active.replace(key, a, new Active(a.name(), a.config(), a.charts(),
                databaseProblem(a.config().databaseConnection(), e)));
        }
    }

    /** How long a database check stands before the status asks for a new one. */
    static final long PROBE_MILLIS = 15_000;

    /** The last database check of a configuration, kept with the configuration it checked. */
    private record Probe(Active of, long at, TestResult result) {}

    private final Map<String, Probe> probes = new ConcurrentHashMap<>();
    private final java.util.Set<String> probing = ConcurrentHashMap.newKeySet();
    private volatile java.util.concurrent.ExecutorService prober;

    /**
     * A configuration's status for the gateway page. The database is checked in the background
     * (at most every {@link #PROBE_MILLIS}), so listing never waits for a slow database; until a
     * check has run the status says what the configuration was built with.
     */
    HealthCheck.Result status(String name) {
        Optional<DecodedResource<ChartConfiguration>> r = handler.findResource(name);
        if (r.isEmpty()) {
            return null;
        }
        if (!r.get().enabled()) {
            return ConfigurationStatus.healthy("Disabled: charts that name it show why they cannot load.",
                Map.of(ConfigurationStatus.SAVES_CHARTS, r.get().config().savesCharts()));
        }
        Optional<Active> a = find(name);
        if (a.isEmpty()) {
            return ConfigurationStatus.healthy("Starting.", Map.of());
        }
        Active act = a.get();
        if (act.charts() == null) {
            if (act.problem() != null) {
                return ConfigurationStatus.faulted(act.problem(), Map.of(ConfigurationStatus.SAVES_CHARTS, act.config().savesCharts()));
            }
            return ConfigurationStatus.healthy("No database connection: charts can be explored and shared as links, "
                + "not saved.", Map.of(ConfigurationStatus.SAVES_CHARTS, false));
        }
        String key = act.name().toLowerCase(Locale.ROOT);
        Probe p = probes.get(key);
        if (p != null && p.of() != act) {
            p = null;
        }
        if (p == null || System.currentTimeMillis() - p.at() > PROBE_MILLIS) {
            probeLater(key);
        }
        if (p == null) {
            return act.problem() != null
                ? ConfigurationStatus.faulted(act.problem(), Map.of(ConfigurationStatus.SAVES_CHARTS, true))
                : ConfigurationStatus.healthy("Running.", Map.of(ConfigurationStatus.SAVES_CHARTS, true));
        }
        TestResult t = p.result();
        return t.ok()
            ? ConfigurationStatus.healthy(t.message(), Map.of(ConfigurationStatus.SAVES_CHARTS, true, ConfigurationStatus.CHARTS, t.charts()))
            // (Faulted with a count: saved charts work, only favourites do not.)
            : ConfigurationStatus.faulted(t.message(), t.charts() > 0
                ? Map.of(ConfigurationStatus.SAVES_CHARTS, true, ConfigurationStatus.CHARTS, t.charts())
                : Map.of(ConfigurationStatus.SAVES_CHARTS, true));
    }

    private void probeLater(String key) {
        if (!probing.add(key)) {
            return;
        }
        try {
            executor().execute(() -> {
                try {
                    probe(key);
                } finally {
                    probing.remove(key);
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException e) {
            probing.remove(key);
        }
    }

    private void probe(String key) {
        Active act = active.get(key);
        if (act == null) {
            return;
        }
        test(act.name());
    }

    private synchronized java.util.concurrent.ExecutorService executor() {
        if (prober == null || prober.isShutdown()) {
            prober = java.util.concurrent.Executors.newSingleThreadExecutor(r -> {
                Thread t = new Thread(r, "powerchart-ultra-config-status");
                t.setDaemon(true);
                return t;
            });
        }
        return prober;
    }

    /** Outcome of checking a configuration's database (the gateway page's Test Connection). */
    public record TestResult(boolean ok, String message, int charts) {}

    /** Checks the tables of a configuration again and counts its saved charts; the status shows the result. */
    public TestResult test(String name) {
        TestResult r = check(name);
        find(name).filter(a -> a.charts() != null).ifPresent(now ->
            probes.put(now.name().toLowerCase(Locale.ROOT), new Probe(now, System.currentTimeMillis(), r)));
        return r;
    }

    private TestResult check(String name) {
        Optional<Active> a = find(name);
        if (a.isEmpty()) {
            return new TestResult(false, "No enabled configuration named '" + name + "'.", 0);
        }
        Active act = a.get();
        if (act.charts() == null) {
            return act.problem() != null ? new TestResult(false, act.problem(), 0)
                : new TestResult(false, "No database connection set: charts can be explored but not saved.", 0);
        }
        try {
            act.charts().ensureStorage();
            int n = act.charts().countLive();
            if (act.problem() != null) {
                // Only if nothing replaced it meanwhile (an edit or delete during the test).
                active.replace(act.name().toLowerCase(Locale.ROOT), act,
                    new Active(act.name(), act.config(), act.charts(), null));
            }
            return tablesResult(n, act.charts().favouritesProblem());
        } catch (Exception e) {
            return new TestResult(false, databaseProblem(act.config().databaseConnection(), e), 0);
        }
    }

    /**
     * The tables' check: saved charts are in place; a favourite table that could not be created
     * faults the status with the reason, while charts keep opening and saving.
     */
    static TestResult tablesResult(int charts, String favouritesProblem) {
        String count = charts + (charts == 1 ? " saved chart." : " saved charts.");
        return favouritesProblem == null ? new TestResult(true, "Tables are in place. " + count, charts)
            : new TestResult(false, "Favourites are unavailable: " + favouritesProblem + ". Saved charts work ("
                + count.substring(0, count.length() - 1) + ").", charts);
    }

    /** What went wrong with a database connection, naming it once. */
    static String databaseProblem(String db, Exception e) {
        String m = e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
        return m.contains("'" + db + "'") ? m : "Database connection '" + db + "': " + m;
    }

    /** Clears a stored problem after a successful use of the configuration's database. */
    public void markHealthy(String name) {
        find(name).filter(a -> a.problem() != null && a.charts() != null).ifPresent(a ->
            active.replace(a.name().toLowerCase(Locale.ROOT), a, new Active(a.name(), a.config(), a.charts(), null)));
    }
}
