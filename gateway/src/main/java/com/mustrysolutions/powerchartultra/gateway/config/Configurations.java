package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Function;
import java.util.function.LongSupplier;
import java.util.function.Supplier;
import java.util.stream.Collectors;

import com.codahale.metrics.health.HealthCheck;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.config.NamedResourceHandler;
import com.inductiveautomation.ignition.gateway.model.GatewayContext;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartService;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;
import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;

/**
 * The named configurations and what runs for each: its path rules, permissions and, when
 * it has a database connection, its chart store. A change on the gateway page (or a
 * pushed resource) rebuilds the affected configuration at once; no restart. It also gives
 * the platform each configuration's status ({@link ConfigurationStatus}) and the stored
 * configurations to check a new one against ({@link ConfigurationRules}).
 */
public final class Configurations {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Config");

    /**
     * A configuration as it runs. {@code charts} is null when it has no database connection. Its
     * path rules, permissions and read rules are made once, when it is built, not for every use
     * (the live feed asks for every subscribed tag on every batch). {@code invalid}: its settings
     * did not validate ({@code problem} says why), so a chart may do nothing under it.
     */
    public record Active(String name, ChartConfiguration config, ChartService charts, String problem,
            PathRules pathRules, ChartPermissions permissions, ReadAuthorization.Rules readRules, boolean invalid) {

        public Active(String name, ChartConfiguration config, ChartService charts, String problem) {
            this(name, config, charts, problem, made(config::pathRules), config.permissions(), made(config::readRules),
                false);
        }

        /** A configuration whose settings did not validate, for this reason: shown, refused on every use. */
        public static Active invalid(String name, ChartConfiguration config, String problem) {
            return new Active(name, config, null, problem, made(config::pathRules), config.permissions(),
                made(config::readRules), true);
        }

        /**
         * What a chart user is told of its {@code problem} (null when it has none): why its settings
         * are not valid as they are, any other problem (a database's own text, another
         * configuration or chart table it shares) only as "the gateway page says why".
         */
        public String chartProblem() {
            if (problem == null || invalid) {
                return problem;
            }
            return (charts == null ? "Saving charts is off in configuration '" + name + "' just now"
                : "The chart database of configuration '" + name + "' cannot be used just now")
                + ": the gateway page (Services > PowerChart Ultra) says why.";
        }

        /**
         * What a chart is told of what decides what it may read and see under this configuration
         * (its read policy): a short text that is another one once its browse roots, its allowed
         * historians or its alarm journal (and with it whether alarms can be shown) change, or once
         * it becomes valid or not valid (every read refused); never for a description, a limit, a
         * state colour or a permission to save, share or note. Names none of them (16 hex characters
         * of a SHA-256, {@link Configurations#readRevision}), so the browser can tell a change of
         * read policy from any other edit.
         */
        public String readRevision() {
            return Configurations.readRevision(config, invalid);
        }

        /**
         * Whether a chart is told the same of this as of {@code other}: the same name, settings and
         * problem, saving on or off alike, valid or not alike. Its charts are told a configuration
         * changed only when it is not ({@link ConfigurationChanges#changedNames}).
         */
        public boolean sameForCharts(Active other) {
            return other != null && name.equals(other.name) && config.equals(other.config)
                && Objects.equals(problem, other.problem) && (charts == null) == (other.charts == null)
                && invalid == other.invalid;
        }

        /** (A configuration that is not valid, a browse root that is no tag path: refused with why on every use, as before.) */
        @Override
        public PathRules pathRules() {
            return pathRules != null ? pathRules : config.pathRules();
        }

        @Override
        public ReadAuthorization.Rules readRules() {
            return readRules != null ? readRules : config.readRules();
        }

        private static <T> T made(Supplier<T> rules) {
            try {
                return rules.get();
            } catch (IllegalArgumentException e) {
                return null;
            }
        }
    }

    private final GatewayContext context;
    private final NamedResourceHandler<ChartConfiguration> handler;
    private final Map<String, Active> active = new ConcurrentHashMap<>();
    private final Rewrites rewrites;
    private final TableOwnership ownership;
    private final ConfigurationChanges changes = new ConfigurationChanges();
    /** What the gateway's own upkeep of chart opens says beside every chart store's status (null: nothing). */
    private volatile Supplier<String> opensProblem = () -> null;

    public Configurations(GatewayContext context) {
        this.context = context;
        this.rewrites = new Rewrites(context);
        this.ownership = new TableOwnership(db -> context.getDatasourceManager().getConnection(db), new SchemaSetup(),
            () -> Inventory.of(context.getConfigurationManager().getResources(ChartConfiguration.RESOURCE_TYPE), List.of())
                .owners());
        this.handler = NamedResourceHandler.newBuilder(ChartConfiguration.META)
            .context(context)
            .onInitialOrUpdate(this::apply)
            .build();
    }

    /**
     * What the gateway's own upkeep of chart opens (the file of the opens lost) says beside the status of
     * every configuration that saves charts, as {@code problem} gives it (null: nothing).
     */
    public void opensProblem(Supplier<String> problem) {
        this.opensProblem = problem == null ? () -> null : problem;
    }

    public NamedResourceHandler<ChartConfiguration> handler() {
        return handler;
    }

    /** Who is told once what runs under a configuration's name was replaced. */
    public ConfigurationChanges changes() {
        return changes;
    }

    /**
     * Replaces what runs under a name, only if it is {@code was} still; its charts told when it was
     * and what they are told of it changed. On the monitor {@link #apply} holds, so a replace never
     * falls between its read of what runs and its write of what runs next, which would undo it.
     * True when it replaced.
     */
    private synchronized boolean replace(String key, Active was, Active now) {
        if (!active.replace(key, was, now)) {
            return false;
        }
        if (!now.sameForCharts(was)) {
            changes.changed(Set.of(key));
        }
        return true;
    }

    public void startup() {
        handler.startup();
        apply(handler.getResources());
        ConfigurationRules.existing(this::resources);
        ConfigurationRules.savedCharts(this::savedCharts);
        ConfigurationRules.renameGuard(ownership::renameProblem);
        ConfigurationStatus.source(this::status);
        started = true;
        executor().execute(() -> rewrites.moveLegacyDescriptions(resources()));
        executor().execute(() -> rewrites.clearSwitchTicks(resources()));
        executor().execute(this::giveKeys);
    }

    /** Gives every record without a key one ({@link Rewrites#giveKeys}), then records keys on claims. */
    private void giveKeys() {
        rewrites.giveKeys();
        recordKeys();
    }

    /** Records the keys of configurations that do not run on their claims ({@link TableOwnership#recordKeys}). */
    private void recordKeys() {
        ownership.recordKeys(inventory(handler.getResources()), new HashSet<>(active.keySet()));
    }

    public void shutdown() {
        started = false;
        ConfigurationStatus.source(null);
        ConfigurationRules.existing(null);
        ConfigurationRules.savedCharts(null);
        ConfigurationRules.renameGuard(null);
        handler.shutdown();
        active.clear();
        probes.clear();
        ExecutorService p = prober;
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
    /**
     * The chart tables of the configurations running now by their connection's name and table
     * ({@code ChartService.usageTable}), for the opens lost the gateway keeps by that name.
     */
    public Set<String> usageTables() {
        Set<String> tables = new HashSet<>();
        for (Active a : active.values()) {
            if (a.charts() != null) {
                tables.add(a.charts().usageTable());
            }
        }
        return tables;
    }

    public Optional<Active> find(String name) {
        if (name == null) {
            return Optional.empty();
        }
        return Optional.ofNullable(active.get(name.trim().toLowerCase(Locale.ROOT)));
    }

    /**
     * Why no configuration of this name runs, for a chart that names it: its name is shared but
     * for case, it is disabled, it could not be read, or none has it.
     */
    public String notRunning(String name) {
        return notRunning(name, ambiguous, disabled, unreadable);
    }

    /**
     * Why no configuration of this name runs, from the names shared but for case, the disabled
     * records and those that could not be read (each by name in lower case). Why a record could not
     * be read is the gateway page's to say: it may quote its file.
     */
    static String notRunning(String name, Map<String, String> ambiguous, Set<String> disabled,
            Map<String, String> unreadable) {
        String lower = name == null ? null : name.trim().toLowerCase(Locale.ROOT);
        String why = lower == null ? null : ambiguous.get(lower);
        if (why != null) {
            return why;
        }
        if (lower != null && disabled.contains(lower)) {
            return "The PowerChart Ultra configuration '" + name + "' is disabled. Enable it on the gateway under "
                + "Services > PowerChart Ultra, or set the component's configuration prop.";
        }
        if (lower != null && unreadable.containsKey(lower)) {
            return "The PowerChart Ultra configuration '" + name + "' could not be read, so it does not run: the "
                + "gateway page says why (Services > PowerChart Ultra).";
        }
        return notFound(name);
    }

    /** Why no configuration of this name runs when none has it. */
    public static String notFound(String name) {
        return "No PowerChart Ultra configuration named '" + name + "'. Create it on the gateway under Services > "
            + "PowerChart Ultra, or set the component's configuration prop.";
    }

    /**
     * Names that two or more configuration records (enabled or not, read or not) share but for
     * case, by name in lower case, with why none of them runs: a chart finds its configuration by
     * name ignoring case, so it could get another one's roots and permissions.
     */
    private volatile Map<String, String> ambiguous = Map.of();

    /**
     * Every configuration resource, enabled or not. (The handler hands over only the enabled
     * ones, but a disabled configuration still owns its chart table.) One that cannot be read
     * (a hand-edited config.json with a limit that is no whole number, say) is left out: logged
     * as a warning once per reason, and shown as faulted with why ({@link #status}).
     */
    public List<DecodedResource<ChartConfiguration>> resources() {
        return inventory(List.of()).decoded();
    }

    /**
     * Every configuration record as the platform keeps it now, with {@code update} applied over
     * them: one snapshot for every decision of {@link #apply}. A record that cannot be read is
     * logged as a warning once per reason.
     */
    private Inventory inventory(List<DecodedResource<ChartConfiguration>> update) {
        Inventory inv = Inventory.of(context.getConfigurationManager().getResources(ChartConfiguration.RESOURCE_TYPE),
            update);
        for (Inventory.Entry e : inv.unread()) {
            if (!e.unreadable().equals(unreadable.get(e.name().toLowerCase(Locale.ROOT)))) {
                log.warnf("Configuration '%s' could not be read, so it does not run: %s", e.name(), e.unreadable());
            }
        }
        unreadable = inv.unreadable();
        disabled = inv.disabled();
        return inv;
    }

    /** Configuration resources that could not be read, by name in lower case, with why. */
    private volatile Map<String, String> unreadable = Map.of();
    /** Configuration resources that are disabled, by name in lower case. */
    private volatile Set<String> disabled = Set.of();

    /** The innermost reason a resource could not be read (the codec wraps it). */
    static String unreadableWhy(Throwable e) {
        String why = e.getMessage();
        for (Throwable c = e.getCause(); c != null && c != e; c = c.getCause()) {
            if (c.getMessage() != null && !c.getMessage().isBlank()) {
                why = c.getMessage();
            }
            if (c.getCause() == c) {
                break;
            }
        }
        return why == null || why.isBlank() ? e.getClass().getSimpleName() : why;
    }

    private synchronized void apply(List<DecodedResource<ChartConfiguration>> resources) {
        Map<String, Active> before = Map.copyOf(active);
        Map<String, Active> next = new ConcurrentHashMap<>();
        // (Which run, the names shared but for case and who owns which chart table, all from one snapshot.)
        Inventory inv = inventory(resources);
        this.existingTables = inv.owners();
        Map<String, String> twice = inv.ambiguous();
        twice.forEach((lower, why) -> {
            if (!why.equals(ambiguous.get(lower))) {
                log.warnf("%s", why);
            }
        });
        this.ambiguous = twice;
        Set<Active> built = Collections.newSetFromMap(new IdentityHashMap<>());
        Map<String, Recovery> recovering = new HashMap<>();
        Map<String, String> keys = new HashMap<>();
        Set<String> sharedBefore = sharingTables(before.values());
        for (DecodedResource<ChartConfiguration> r : inv.runnable()) {
            String name = r.name();
            String lower = name.toLowerCase(Locale.ROOT);
            String key = Inventory.key(r.resource());
            keys.put(lower, key);
            // (Switch Chart Storage is no setting: see clearSwitchTicks.)
            ChartConfiguration c = r.config().settled();
            Active previous = active.get(lower);
            boolean same = sameAsBuilt(previous, builtKeys.get(lower), name, key, c);
            // Reused when it works as configured, under the same key (one given on upgrade is claimed with).
            if (same && (previous.charts() != null || !c.savesCharts())) {
                next.put(lower, previous);
                continue;
            }
            // A configuration kept from saving is built again, so it recovers once the cause is gone.
            Active a = build(name, key, c);
            if (same && a.charts() != null && !sharedBefore.contains(lower)) {
                // Kept by a chart table another configuration keeps, its settings and key the same: the
                // one kept from saving runs on until the new one's tables check, which decides what
                // runs (checkTables), so its charts are told only once what they are told changes.
                recovering.put(lower, new Recovery(previous, a));
                next.put(lower, previous);
                continue;
            }
            built.add(a);
            next.put(lower, a);
        }
        builtKeys.keySet().retainAll(keys.keySet());
        keys.forEach((n, k) -> {
            if (k != null) {
                builtKeys.put(n, k);
            } else {
                builtKeys.remove(n);
            }
        });
        // Two configurations on one chart table would share charts under different admin
        // and save roles: neither stores charts until one of them changes. Nothing is moved.
        for (List<Active> same : byTable(next.values()).values()) {
            if (same.size() < 2) {
                continue;
            }
            List<String> names = same.stream().map(Active::name).sorted().toList();
            for (Active a : same) {
                String problem = "Shares its chart table with configuration(s) " + names.stream()
                    .filter(n -> !n.equals(a.name())).map(n -> "'" + n + "'").collect(Collectors.joining(", "))
                    + " (same database connection and table prefix). Saving, opening and links to saved charts are off until each uses its own table prefix.";
                log.warnf("Configuration '%s': %s", a.name(), problem);
                // (Settings that did not validate stay refused with why: its own problem goes first.)
                next.put(a.name().toLowerCase(Locale.ROOT), a.invalid() ? a
                    : new Active(a.name(), a.config(), null, problem));
            }
        }
        // Replace entries one by one, never leaving the map empty while charts read it.
        active.keySet().retainAll(next.keySet());
        active.putAll(next);
        // (Applied: the charts of each name whose configuration they are told of changed read it again.)
        changes.changed(ConfigurationChanges.changedNames(before, next, Active::sameForCharts));
        log.infof("%d PowerChart Ultra configuration(s) active: %s", active.size(),
            String.join(", ", active.values().stream().map(Active::name).sorted().toList()));
        // Tables are checked in the background, never on the platform's thread that hands over
        // the change: an unreachable database would hold it until the connection times out.
        for (Active a : next.values()) {
            if (built.contains(a) && a.charts() != null) {
                executor().execute(() -> checkTables(a, a));
            }
        }
        recovering.forEach((lower, r) -> {
            // (Not when it shares a table now: it stays kept from saving, with that problem.)
            if (next.get(lower) == r.running()) {
                executor().execute(() -> checkTables(r.rebuilt(), r.running()));
            }
        });
        // (A resource copied in or restored from an older backup can still carry its description
        // as an attribute.)
        List<DecodedResource<ChartConfiguration>> all = inv.decoded();
        if (started && all.stream().anyMatch(r -> Rewrites.legacyDescription(r.resource()).isPresent())) {
            executor().execute(() -> rewrites.moveLegacyDescriptions(resources()));
        }
        if (started && all.stream().anyMatch(r -> r.config().switchChartStorage())) {
            executor().execute(() -> rewrites.clearSwitchTicks(resources()));
        }
        // (A record written by hand has no key yet; one disabled since has its claim to keep.)
        if (started && inv.entries().stream().anyMatch(e -> e.key() == null)) {
            executor().execute(this::giveKeys);
        } else if (started) {
            executor().execute(this::recordKeys);
        }
    }

    /**
     * Whether the configuration that runs under a name ({@code previous}, its store built with the
     * key {@code builtKey}) is the record {@code name} with the key {@code key} and the settings
     * {@code c} as it is now: its name exactly (a rename in other letters builds its store again,
     * which claims its table under the new name, so a claim from before keys of exactly that name
     * takes its key), its settings and its key.
     */
    static boolean sameAsBuilt(Active previous, String builtKey, String name, String key, ChartConfiguration c) {
        return previous != null && previous.name().equals(name) && previous.config().equals(c)
            && Objects.equals(builtKey, key);
    }

    /** The key each running configuration's store was built with, by name in lower case. */
    private final Map<String, String> builtKeys = new ConcurrentHashMap<>();

    private volatile boolean started;

    /** The chart table a configuration stores in: its database connection and table prefix. */
    public static String storageKey(ChartConfiguration c) {
        return (c.databaseConnection() + "|" + c.tablePrefix()).toLowerCase(Locale.ROOT);
    }

    /**
     * What a chart is told of the chart table a configuration is set to store in: a text that is
     * another one for another table and names neither its connection nor its prefix (16 hex
     * characters of its {@link #storageKey}'s SHA-256); null when it is set to save no charts.
     */
    public static String chartTable(ChartConfiguration c) {
        return c.savesCharts() ? shortHash(storageKey(c)) : null;
    }

    /**
     * The read policy of a configuration as a chart is told it ({@link Active#readRevision}): its
     * browse roots, excluded tag paths and allowed historians (each compared ignoring case and order,
     * as the read rules do), its alarm journal, and whether its settings are valid.
     */
    public static String readRevision(ChartConfiguration c, boolean invalid) {
        return shortHash(String.join("\n", "roots", policyList(c.browseRoots()), "excluded",
            policyList(c.excludedTagPaths()), "historians", policyList(c.historianProviders()), "journal",
            c.alarmJournal(), "invalid", Boolean.toString(invalid)));
    }

    /** A list of the read policy in one form: lower case, sorted, each once. */
    private static String policyList(List<String> entries) {
        return String.join("\t", new java.util.TreeSet<>(entries.stream()
            .map(e -> e.strip().toLowerCase(Locale.ROOT)).toList()));
    }

    /** 16 hex characters of the text's SHA-256: another for another text, naming none of it. */
    private static String shortHash(String text) {
        try {
            byte[] h = java.security.MessageDigest.getInstance("SHA-256")
                .digest(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
            return java.util.HexFormat.of().formatHex(h, 0, 8);
        } catch (java.security.NoSuchAlgorithmException e) {
            // (Every Java platform has SHA-256.)
            throw new IllegalStateException(e);
        }
    }

    /**
     * Every configuration resource (enabled or not) with its name, key and settings (null when it
     * cannot be read), for chart table ownership ({@link Inventory#owners}).
     */
    private volatile TableOwnership.TableOwners existingTables = new TableOwnership.TableOwners(List.of());

    private Active build(String name, String key, ChartConfiguration c) {
        try {
            c.validate();
        } catch (IllegalArgumentException e) {
            log.warnf("Configuration '%s' is not valid: %s", name, e.getMessage());
            return Active.invalid(name, c, e.getMessage());
        }
        if (!c.savesCharts()) {
            return new Active(name, c, null, null);
        }
        String db = c.databaseConnection();
        // The table is claimed for this configuration whenever its schema is checked; another
        // configuration (looked up at that moment) that owns it keeps it, and a claim from before
        // keys takes this one's key only when it names exactly this record, whose name no other shares.
        ChartStore store = new ChartStore(c.tablePrefix(),
            () -> context.getDatasourceManager().getConnection(db), new SchemaSetup(), name, key,
            TableOwnership.owners(name, key, c, () -> existingTables, ownership::claimIn), chartTable(c));
        // (Its tables are checked right after, in the background: see checkTables.)
        return new Active(name, c, new ChartService(store, c.permissions()), null);
    }

    /**
     * Creates or extends a configuration's tables and claims its chart table. A table another
     * configuration owns keeps it from saving; a database that fails is shown on the gateway page
     * and in the chart, and retried on the next use. Only if nothing replaced it meanwhile.
     */
    private void checkTables(Active a, Active running) {
        String key = a.name().toLowerCase(Locale.ROOT);
        Exception failure = null;
        try {
            ownership.recorded(a.name(), builtKeys.get(key), a.config(), a.charts().ensureStorage());
        } catch (Exception e) {
            failure = e;
        }
        Active now = afterCheck(a, running, failure);
        if (failure != null && now != null) {
            log.warnf("Configuration '%s': %s", a.name(), failure instanceof TableClaims.Owned ? failure.getMessage()
                : "tables could not be checked or created: " + failure.getMessage());
        }
        if (now != null) {
            replace(key, running, now);
        }
    }

    /**
     * A configuration kept from saving built again with the same settings and key ({@code rebuilt}),
     * while the one kept from saving runs on ({@code running}) until the new one's tables check.
     */
    private record Recovery(Active running, Active rebuilt) {}

    /**
     * What runs once the tables of {@code checked} were checked ({@code failure} null when they
     * were in order), in place of {@code running} (itself, or the configuration kept from saving it
     * was built again for); null when {@code running} stays: it is {@code checked} and in order, or
     * {@code checked} failed as {@code running} was kept from saving, so its charts are told
     * nothing.
     */
    static Active afterCheck(Active checked, Active running, Exception failure) {
        if (failure == null) {
            return checked == running ? null : checked;
        }
        Active failed = failedCheck(checked, failure);
        return checked != running && failed.sameForCharts(running) ? null : failed;
    }

    /** The running configurations of each chart table, by its {@link #storageKey}. */
    private static Map<String, List<Active>> byTable(Collection<Active> running) {
        Map<String, List<Active>> byTable = new HashMap<>();
        for (Active a : running) {
            if (a.config().savesCharts()) {
                byTable.computeIfAbsent(storageKey(a.config()), k -> new ArrayList<>()).add(a);
            }
        }
        return byTable;
    }

    /** The names (lower case) of the running configurations that share a chart table with another. */
    private static Set<String> sharingTables(Collection<Active> running) {
        Set<String> out = new HashSet<>();
        for (List<Active> same : byTable(running).values()) {
            if (same.size() > 1) {
                same.forEach(a -> out.add(a.name().toLowerCase(Locale.ROOT)));
            }
        }
        return out;
    }

    /**
     * A configuration whose tables could not be checked: a chart table another configuration keeps
     * ({@link TableClaims.Owned}) switches its saving off until a configuration changes; any other
     * failure (the database, the write of its own claim) keeps its store, with the problem shown,
     * and the store checks and claims again at its next use.
     */
    static Active failedCheck(Active a, Exception e) {
        if (e instanceof TableClaims.Owned) {
            return new Active(a.name(), a.config(), null, e.getMessage());
        }
        return new Active(a.name(), a.config(), a.charts(), databaseProblem(a.config().databaseConnection(), e));
    }

    /** How long a database check stands before the status asks for a new one. */
    static final long PROBE_MILLIS = 15_000;

    /** The last database check of a configuration, kept with the configuration it checked. */
    record Probe(Active of, long at, TestResult result) {}

    /** A check's result, with the configuration it is of: the one checked, or the copy the check put in its place. */
    record Checked(Active of, TestResult result) {}

    /**
     * The database checks of the running configurations. A check runs on one configuration as it
     * was when the check started, and its result is kept for that very configuration only, and
     * only while it is still the one running under its name: a configuration changed while its
     * database is checked (another database, a delete) never shows the result of the one before.
     */
    static final class Probes {
        private final Map<String, Active> active;
        private final LongSupplier clock;
        private final Map<String, Probe> results = new ConcurrentHashMap<>();

        /** Over {@code active}, the running configurations by lower-case name. */
        Probes(Map<String, Active> active, LongSupplier clock) {
            this.active = active;
            this.clock = clock;
        }

        /**
         * Runs {@code check} on {@code act} and keeps its result for the configuration it is of,
         * if that is still the one running under its name. Returns the result either way.
         */
        TestResult run(Active act, Function<Active, Checked> check) {
            Checked c = check.apply(act);
            if (c.of().charts() != null) {
                results.compute(key(c.of()), (k, old) -> active.get(k) == c.of()
                    ? new Probe(c.of(), clock.getAsLong(), c.result()) : old);
            }
            return c.result();
        }

        /** The last check kept for {@code act} itself; null when none was (or one of another configuration). */
        Probe of(Active act) {
            Probe p = results.get(key(act));
            return p != null && p.of() == act ? p : null;
        }

        void clear() {
            results.clear();
        }

        private static String key(Active a) {
            return a.name().toLowerCase(Locale.ROOT);
        }
    }

    private final Probes probes = new Probes(active, System::currentTimeMillis);
    private final Set<String> probing = ConcurrentHashMap.newKeySet();
    private volatile ExecutorService prober;

    /**
     * A configuration's status for the gateway page. The database is checked in the background
     * (at most every {@link #PROBE_MILLIS}), so listing never waits for a slow database; until a
     * check has run the status says what the configuration was built with.
     */
    HealthCheck.Result status(String name) {
        String twice = name == null ? null : ambiguous.get(name.toLowerCase(Locale.ROOT));
        if (twice != null) {
            return ConfigurationStatus.faulted(twice, Map.of(ConfigurationStatus.SAVES_CHARTS, false));
        }
        Optional<DecodedResource<ChartConfiguration>> r = handler.findResource(name);
        if (r.isEmpty()) {
            String why = name == null ? null : unreadable.get(name.toLowerCase(Locale.ROOT));
            return why == null ? null : ConfigurationStatus.faulted("Its settings could not be read, so it does not "
                + "run: " + why + (why.endsWith(".") ? "" : ".") + " Correct them in its config.json.",
                Map.of(ConfigurationStatus.SAVES_CHARTS, false));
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
        Probe p = null;
        if (act.charts() != null) {
            p = probes.of(act);
            if (p == null || System.currentTimeMillis() - p.at() > PROBE_MILLIS) {
                probeLater(act.name().toLowerCase(Locale.ROOT));
            }
        }
        return runningStatus(act, p == null ? null : p.result(), act.config().savesCharts() ? opensProblem.get() : null);
    }

    /**
     * The status of a configuration that runs, by its tables' last check ({@code checked}, null: none yet);
     * {@code lost}, why opens that could not be counted are not kept (null: they are), said beside every
     * status of one that saves charts, its faults too, so another problem never hides it.
     */
    static HealthCheck.Result runningStatus(Active act, TestResult checked, String lost) {
        String lostToo = lost == null ? "" : " " + lost;
        if (act.charts() == null) {
            if (act.problem() != null) {
                return ConfigurationStatus.faulted(act.problem() + lostToo,
                    Map.of(ConfigurationStatus.SAVES_CHARTS, act.config().savesCharts()));
            }
            return ConfigurationStatus.healthy("No database connection: charts can be explored and shared as links, "
                + "not saved.", Map.of(ConfigurationStatus.SAVES_CHARTS, false));
        }
        // (Saved charts work all the same: said beside the status, never instead of it.)
        String upkeep = act.charts().upkeepProblem();
        String also = (upkeep == null ? "" : " " + upkeep) + lostToo;
        if (checked == null) {
            return act.problem() != null
                ? ConfigurationStatus.faulted(act.problem() + lostToo, Map.of(ConfigurationStatus.SAVES_CHARTS, true))
                : ConfigurationStatus.healthy("Running." + also, Map.of(ConfigurationStatus.SAVES_CHARTS, true));
        }
        TestResult t = checked;
        return t.ok()
            ? ConfigurationStatus.healthy(t.message() + also, Map.of(ConfigurationStatus.SAVES_CHARTS, true, ConfigurationStatus.CHARTS, t.charts()))
            // (Faulted with a count: saved charts work, only favourites or open counts do not.)
            : ConfigurationStatus.faulted(t.message() + lostToo, t.charts() > 0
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
        } catch (RejectedExecutionException e) {
            probing.remove(key);
        }
    }

    private void probe(String key) {
        Active act = active.get(key);
        if (act == null) {
            return;
        }
        probes.run(act, this::check);
    }

    private synchronized ExecutorService executor() {
        if (prober == null || prober.isShutdown()) {
            prober = Executors.newSingleThreadExecutor(r -> {
                Thread t = new Thread(r, "powerchart-ultra-config-status");
                t.setDaemon(true);
                return t;
            });
        }
        return prober;
    }

    /** Outcome of checking a configuration's database (the gateway page's Test Connection). */
    public record TestResult(boolean ok, String message, int charts) {}

    /**
     * Checks the tables of a configuration again and counts its saved charts; the status shows the
     * result while that configuration runs unchanged (see {@link Probes}).
     */
    public TestResult test(String name) {
        Optional<Active> a = find(name);
        if (a.isEmpty()) {
            String twice = name == null ? null : ambiguous.get(name.trim().toLowerCase(Locale.ROOT));
            return new TestResult(false, twice != null ? twice : "No enabled configuration named '" + name + "'.", 0);
        }
        return probes.run(a.get(), this::check);
    }

    /** Checks the tables of this configuration as it is; a problem it had is cleared on success, on it only. */
    private Checked check(Active act) {
        if (act.charts() == null) {
            return new Checked(act, act.problem() != null ? new TestResult(false, act.problem(), 0)
                : new TestResult(false, "No database connection set: charts can be explored but not saved.", 0));
        }
        try {
            act.charts().ensureStorage();
            int n = act.charts().countLive();
            Active of = act;
            if (act.problem() != null) {
                // Only if nothing replaced it meanwhile (an edit or delete during the test).
                Active cleared = new Active(act.name(), act.config(), act.charts(), null);
                if (replace(act.name().toLowerCase(Locale.ROOT), act, cleared)) {
                    of = cleared;
                }
            }
            return new Checked(of, tablesResult(n, act.charts().favouritesProblem(), act.charts().opensTableProblem()));
        } catch (Exception e) {
            return new Checked(act, new TestResult(false, databaseProblem(act.config().databaseConnection(), e), 0));
        }
    }

    static TestResult tablesResult(int charts, String favouritesProblem) {
        return tablesResult(charts, favouritesProblem, null);
    }

    /**
     * The tables' check: saved charts are in place; a favourite table or an opens table that could not
     * be created faults the status with the reason, while charts keep opening and saving.
     */
    static TestResult tablesResult(int charts, String favouritesProblem, String opensProblem) {
        String count = charts + (charts == 1 ? " saved chart." : " saved charts.");
        if (favouritesProblem == null && opensProblem == null) {
            return new TestResult(true, "Tables are in place. " + count, charts);
        }
        String why = (favouritesProblem == null ? "" : "Favourites are unavailable: " + sentence(favouritesProblem) + " ")
            + (opensProblem == null ? "" : "Open counts are unavailable: " + sentence(opensProblem) + " ");
        return new TestResult(false, why + "Saved charts work (" + count.substring(0, count.length() - 1) + ").", charts);
    }

    private static String sentence(String s) {
        return s.endsWith(".") ? s : s + ".";
    }

    /** What went wrong with a database connection, naming it once. */
    static String databaseProblem(String db, Exception e) {
        String m = Errors.messageOf(e);
        return m.contains("'" + db + "'") ? m : "Database connection '" + db + "': " + m;
    }

    /**
     * Clears a stored problem after a successful use of the configuration's database through
     * {@code used}: only while the configuration of that name still runs with that chart service, so a
     * use under a configuration replaced since clears nothing of the one now. Called once the answer
     * of that use has gone out (it may wait for the monitor {@link #apply} holds).
     */
    public void markHealthy(String name, ChartService used) {
        find(name).filter(a -> a.problem() != null && a.charts() != null && a.charts() == used).ifPresent(a ->
            replace(a.name().toLowerCase(Locale.ROOT), a, new Active(a.name(), a.config(), a.charts(), null)));
    }
}
