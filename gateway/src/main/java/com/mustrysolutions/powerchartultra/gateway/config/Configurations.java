package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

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
 * pushed resource) rebuilds the affected configuration at once; no restart.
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
    }

    public void shutdown() {
        handler.shutdown();
        active.clear();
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

    public List<DecodedResource<ChartConfiguration>> resources() {
        return handler.getResources();
    }

    private synchronized void apply(List<DecodedResource<ChartConfiguration>> resources) {
        Map<String, Active> next = new ConcurrentHashMap<>();
        // Every configuration that exists, enabled or not: one disabled for maintenance
        // keeps its chart table; a renamed or deleted one hands it on.
        java.util.Set<String> existing = new java.util.HashSet<>();
        for (DecodedResource<ChartConfiguration> r : resources) {
            existing.add(r.name().toLowerCase(Locale.ROOT));
        }
        this.enabledNames = existing;
        for (DecodedResource<ChartConfiguration> r : resources) {
            if (!r.enabled()) {
                continue;
            }
            String name = r.name();
            ChartConfiguration c = r.config();
            Active previous = active.get(name.toLowerCase(Locale.ROOT));
            // Reused only when it works as configured (a configuration kept from saving, by a
            // shared table say, is built again so it recovers once the cause is gone).
            if (previous != null && previous.config().equals(c) && (previous.charts() != null || !c.savesCharts())) {
                next.put(name.toLowerCase(Locale.ROOT), previous);
                continue;
            }
            next.put(name.toLowerCase(Locale.ROOT), build(name, c));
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
    }

    /** The chart table a configuration stores in: its database connection and table prefix. */
    public static String storageKey(ChartConfiguration c) {
        return (c.databaseConnection() + "|" + c.tablePrefix()).toLowerCase(Locale.ROOT);
    }

    /** Names of every configuration resource (enabled or not), for chart table ownership. */
    private volatile java.util.Set<String> enabledNames = java.util.Set.of();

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
            n -> !n.equalsIgnoreCase(name) && enabledNames.contains(n.toLowerCase(Locale.ROOT)));
        String problem = null;
        try {
            store.ensureSchema();
        } catch (ChartException e) {
            log.warnf("Configuration '%s': %s", name, e.getMessage());
            return new Active(name, c, null, e.getMessage());
        } catch (Exception e) {
            // Visible on the gateway page and in the chart; retried on the next use.
            problem = "Database connection '" + db + "': " + e.getMessage();
            log.warnf("Configuration '%s': tables could not be checked or created: %s", name, e.getMessage());
        }
        return new Active(name, c, new ChartService(store, c.permissions()), problem);
    }

    /** Outcome of checking a configuration's database (gateway page "Test"). */
    public record TestResult(boolean ok, String message, int charts) {}

    /** Checks the tables of a configuration again and counts its saved charts. */
    public TestResult test(String name) {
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
            return new TestResult(true, "Tables are in place. " + n + (n == 1 ? " saved chart." : " saved charts."), n);
        } catch (Exception e) {
            return new TestResult(false, "Database connection '" + act.config().databaseConnection() + "': "
                + e.getMessage(), 0);
        }
    }

    /** Clears a stored problem after a successful use of the configuration's database. */
    public void markHealthy(String name) {
        find(name).filter(a -> a.problem() != null && a.charts() != null).ifPresent(a ->
            active.replace(a.name().toLowerCase(Locale.ROOT), a, new Active(a.name(), a.config(), a.charts(), null)));
    }
}
