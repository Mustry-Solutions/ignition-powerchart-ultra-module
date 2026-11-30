package com.mustrysolutions.powerchartultra.gateway.config;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

import com.codahale.metrics.health.HealthCheck;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.common.resourcecollection.ChangeOperation;
import com.inductiveautomation.ignition.common.resourcecollection.LastModification;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceBuilder;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceId;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceSignature;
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

        /** (A configuration that is not valid, a browse root that is no tag path: refused with why on every use, as before.) */
        @Override
        public PathRules pathRules() {
            return pathRules != null ? pathRules : config.pathRules();
        }

        @Override
        public ReadAuthorization.Rules readRules() {
            return readRules != null ? readRules : config.readRules();
        }

        private static <T> T made(java.util.function.Supplier<T> rules) {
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
        executor().execute(this::giveKeys);
    }

    /**
     * Gives every configuration record without a key ({@link Inventory#key}: one written by hand,
     * or made before the platform gave one) a key of its own, once, written onto the latest
     * revision only. Its chart table's claim by its name stays its own ({@link #keepsTable}), and
     * takes the key at its next use; one that does not run has the key recorded on its claim here
     * ({@link #recordKeys}).
     */
    private void giveKeys() {
        for (Resource r : context.getConfigurationManager().getResources(ChartConfiguration.RESOURCE_TYPE)) {
            if (Inventory.key(r) != null) {
                continue;
            }
            try {
                if (rewrite(writer(), r.getResourceName(), latest -> UPGRADE_ACTOR, Configurations::keyGiven)) {
                    log.infof("Configuration '%s': given a key of its own, which keeps its chart table through a rename.",
                        r.getResourceName());
                }
            } catch (Exception e) {
                log.warnf("Configuration '%s': its key could not be written: %s", r.getResourceName(), e.getMessage());
            }
        }
        recordKeys();
    }

    /** The resource with a key of its own ({@code uuid}, as the platform's create writes it); empty when it has one. */
    static Optional<Resource> keyGiven(Resource r) {
        if (Inventory.key(r) != null) {
            return Optional.empty();
        }
        return Optional.of(r.toBuilder().putAttribute(com.inductiveautomation.ignition.common.util.ResourceUtil.UUID_KEY,
            java.util.UUID.randomUUID().toString()).build());
    }

    /** Keys recorded on the claims of configurations that do not run, or found there already. */
    private final java.util.Set<String> keysRecorded = ConcurrentHashMap.newKeySet();

    /**
     * Records the key of each configuration that saves charts but does not run (disabled) on its
     * chart table's claim from before keys, when that claim names it: so it keeps its table once
     * it is renamed, before it runs again. (One that runs records it on its next use.) A database
     * that does not answer is tried again at the next change.
     */
    private void recordKeys() {
        Inventory inv = inventory(handler.getResources());
        java.util.Set<String> running = new java.util.HashSet<>(active.keySet());
        for (Inventory.Entry e : inv.entries()) {
            ChartConfiguration c = e.config();
            if (e.key() == null || c == null || !c.savesCharts() || running.contains(e.name().toLowerCase(Locale.ROOT))
                    || inv.ambiguous().containsKey(e.name().toLowerCase(Locale.ROOT)) || keysRecorded.contains(e.key())) {
                continue;
            }
            try (java.sql.Connection conn = context.getDatasourceManager().getConnection(c.databaseConnection())) {
                if (ChartStore.recordKey(conn, c.tablePrefix(), e.name(), e.key())) {
                    log.infof("Configuration '%s': its chart table's claim now holds its key.", e.name());
                }
                keysRecorded.add(e.key());
            } catch (Exception ex) {
                log.debugf("Configuration '%s': its key could not be recorded on its chart table: %s", e.name(),
                    ex.getMessage());
            }
        }
    }

    /** Who rewrote a configuration on upgrade, in its last-modification record. */
    static final String UPGRADE_ACTOR = "PowerChart Ultra upgrade";

    /**
     * The description a configuration kept as a "description" attribute (written by the module's
     * earlier gateway page, or by hand), when the resource has none of its own; else empty. The
     * platform's resource pages and API read only the resource's own description.
     */
    static Optional<String> legacyDescription(Resource r) {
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
            if (legacyDescription(r.resource()).isEmpty()) {
                continue;
            }
            try {
                if (rewrite(writer(), r.name(), latest -> UPGRADE_ACTOR, Configurations::descriptionMoved)) {
                    log.infof("Configuration '%s': its description now shows on the gateway page.", r.name());
                }
            } catch (Exception e) {
                log.warnf("Configuration '%s': its description could not be moved: %s", r.name(), e.getMessage());
            }
        }
    }

    /** The resource with its description attribute moved to its own description; empty when there is none to move. */
    static Optional<Resource> descriptionMoved(Resource r) {
        return legacyDescription(r).map(d -> r.toBuilder().setDocumentation(d).removeAttribute("description").build());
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
            try {
                rewrite(writer(), r.name(), latest -> LastModification.of(latest).map(LastModification::actor)
                    .filter(a -> !a.isBlank()).orElse(MODULE_ACTOR), Configurations::switchCleared);
            } catch (Exception e) {
                log.warnf("Configuration '%s': Switch Chart Storage could not be cleared: %s", r.name(), e.getMessage());
            }
        }
    }

    /** The resource with Switch Chart Storage cleared and every other setting as it is; empty when it is clear. */
    static Optional<Resource> switchCleared(Resource r) throws Exception {
        ChartConfiguration c = ChartConfiguration.META.getCodec().decode(r).config();
        if (!c.switchChartStorage()) {
            return Optional.empty();
        }
        ResourceBuilder b = r.toBuilder();
        ChartConfiguration.META.getCodec().encode(c.settled(), b);
        return Optional.of(b.build());
    }

    /** Where a configuration's own changes are written: the stored resource as it is now, and a push on top of one. */
    interface Writer {
        Optional<Resource> latest(String name);

        /**
         * Writes {@code changed} only if the stored resource is still at {@code base}. (The platform
         * refuses a stale base with a PushException, "MODIFY illegal: signature mismatch", 8.3.6.)
         */
        CompletableFuture<Void> push(Resource changed, ResourceSignature base) throws Exception;
    }

    private Writer writer() {
        return new Writer() {
            @Override
            public Optional<Resource> latest(String name) {
                return context.getConfigurationManager().getNamedResource(ChartConfiguration.RESOURCE_TYPE, name);
            }

            @Override
            public CompletableFuture<Void> push(Resource changed, ResourceSignature base) throws Exception {
                return context.getConfigurationManager().push(List.of(ChangeOperation.newModifyOp(changed, base)));
            }
        };
    }

    /** Tries of a change that keeps meeting a newer edit. */
    static final int REWRITE_TRIES = 3;

    /**
     * Applies one change of the module's own (a moved description, a cleared tick) to the stored
     * configuration as it is at the moment of writing, never to an older copy: the change is made on
     * the latest resource and written only onto that revision ({@code NamedResourceHandler.modify}
     * takes the revision it finds when it writes, so an edit saved meanwhile would be overwritten
     * with the older settings). If an edit comes in between, the latest is read again and only the
     * change is applied to it. False when there was nothing (left) to change.
     */
    static boolean rewrite(Writer writer, String name, java.util.function.Function<Resource, String> actor,
            Change change) throws Exception {
        for (int attempt = 0; attempt < REWRITE_TRIES; attempt++) {
            Optional<Resource> latest = writer.latest(name);
            if (latest.isEmpty()) {
                return false;
            }
            Resource base = latest.get();
            Optional<Resource> changed = change.apply(base);
            if (changed.isEmpty()) {
                return false;
            }
            Resource out = LastModification.update(changed.get().toBuilder()
                .setResourceCollectionName(base.getDefiningCollectionName()).build(), actor.apply(base));
            try {
                writer.push(out, signature(base)).get(30, TimeUnit.SECONDS);
                return true;
            } catch (Exception e) {
                // Edited meanwhile (the stored revision is another now): read again and apply the
                // change to that. Any other failure is said.
                Optional<Resource> again = writer.latest(name);
                if (again.isEmpty() || again.get().getContentDigest().equals(base.getContentDigest())) {
                    throw e;
                }
            }
        }
        throw new IllegalStateException("The configuration kept changing while it was written; it is tried again on the next change.");
    }

    /** A change of the module's own to a stored configuration; empty when there is nothing to change. */
    interface Change {
        Optional<Resource> apply(Resource r) throws Exception;
    }

    /** The revision a resource is at, as the platform's own modify names it. */
    static ResourceSignature signature(Resource r) {
        return new ResourceSignature(new ResourceId(r.getDefiningCollectionName(), r.getResourcePath()), r.getContentDigest());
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

    /**
     * Why no configuration of this name runs, for a chart that names it: its name is shared but
     * for case, or none has it.
     */
    public String notRunning(String name) {
        String why = name == null ? null : ambiguous.get(name.trim().toLowerCase(Locale.ROOT));
        return why != null ? why : "No PowerChart Ultra configuration named '" + name + "'. Create it on the gateway "
            + "under Services > PowerChart Ultra, or set the component's configuration prop.";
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
        return inv;
    }

    /** Configuration resources that could not be read, by name in lower case, with why. */
    private volatile Map<String, String> unreadable = Map.of();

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
        java.util.Set<Active> built = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
        Map<String, String> keys = new java.util.HashMap<>();
        for (DecodedResource<ChartConfiguration> r : inv.runnable()) {
            String name = r.name();
            String key = Inventory.key(r.resource());
            // (Switch Chart Storage is no setting: see clearSwitchTicks.)
            ChartConfiguration c = r.config().settled();
            Active previous = active.get(name.toLowerCase(Locale.ROOT));
            // Reused only when it works as configured (a configuration kept from saving, by a
            // shared table say, is built again so it recovers once the cause is gone), under the
            // same key (one given on upgrade is claimed with).
            if (previous != null && previous.config().equals(c) && (previous.charts() != null || !c.savesCharts())
                    && java.util.Objects.equals(builtKeys.get(name.toLowerCase(Locale.ROOT)), key)) {
                next.put(name.toLowerCase(Locale.ROOT), previous);
                keys.put(name.toLowerCase(Locale.ROOT), key);
                continue;
            }
            Active a = build(name, key, c);
            built.add(a);
            next.put(name.toLowerCase(Locale.ROOT), a);
            keys.put(name.toLowerCase(Locale.ROOT), key);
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
                // (Settings that did not validate stay refused with why: its own problem goes first.)
                next.put(a.name().toLowerCase(Locale.ROOT), a.invalid() ? a
                    : new Active(a.name(), a.config(), null, problem));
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
        List<DecodedResource<ChartConfiguration>> all = inv.decoded();
        if (started && all.stream().anyMatch(r -> legacyDescription(r.resource()).isPresent())) {
            executor().execute(this::moveLegacyDescriptions);
        }
        if (started && all.stream().anyMatch(r -> r.config().switchChartStorage())) {
            executor().execute(this::clearSwitchTicks);
        }
        // (A record written by hand has no key yet; one disabled since has its claim to keep.)
        if (started && inv.entries().stream().anyMatch(e -> e.key() == null)) {
            executor().execute(this::giveKeys);
        } else if (started) {
            executor().execute(this::recordKeys);
        }
    }

    /** The key each running configuration's store was built with, by name in lower case. */
    private final Map<String, String> builtKeys = new ConcurrentHashMap<>();

    private volatile boolean started;

    /** The chart table a configuration stores in: its database connection and table prefix. */
    public static String storageKey(ChartConfiguration c) {
        return (c.databaseConnection() + "|" + c.tablePrefix()).toLowerCase(Locale.ROOT);
    }

    /**
     * Every configuration resource (enabled or not) with its name, key and settings (null when it
     * cannot be read), for chart table ownership ({@link Inventory#owners}).
     */
    private volatile TableOwners existingTables = new TableOwners(List.of());

    /**
     * Every configuration record as chart table ownership sees it: its name, its key (null when it
     * has none yet) and its settings (null when they cannot be read).
     */
    public record TableOwners(List<Owner> owners) {
        public record Owner(String name, String key, ChartConfiguration config) {}

        /** Records without keys, by name in lower case (null: one that cannot be read). */
        public static TableOwners byName(Map<String, ChartConfiguration> records) {
            return new TableOwners(records.entrySet().stream().map(e -> new Owner(e.getKey(), null, e.getValue())).toList());
        }

        List<Owner> named(String name) {
            return owners.stream().filter(o -> o.name().equalsIgnoreCase(name)).toList();
        }

        List<Owner> withKey(String key) {
            return owners.stream().filter(o -> key.equals(o.key())).toList();
        }
    }

    /** Reads the claim recorded in a configuration's own chart table; empty when it cannot be read. */
    @FunctionalInterface
    public interface Claims {
        Optional<ChartStore.Claim> in(ChartConfiguration c);
    }

    /** As {@link #keepsTable(ChartStore.Claim, String, String, ChartConfiguration, TableOwners, Claims)}, for records without keys. */
    public static boolean keepsTable(String owner, String claimId, String self, ChartConfiguration mine,
            Map<String, ChartConfiguration> records, Claims claims) {
        return keepsTable(new ChartStore.Claim(owner, claimId), self, null, mine, TableOwners.byName(records), claims);
    }

    /**
     * Whether the configuration that {@code claim} names, recorded on the chart table that the
     * configuration {@code self} (its key {@code selfKey}, its settings {@code mine}) wants to use,
     * keeps that table. The claim names its owner by key, which a rename keeps (from before keys,
     * by name): a renamed configuration, enabled or not, is still the owner. It is handed on only
     * once the owner has verifiably left that table: no record has its key (it was deleted), it
     * saves no charts, or the table it names is another one. A table of another prefix is another
     * table; one of the same prefix through another connection name (which may reach the same
     * database) only while that connection shows a claim of the owner with another id (claim ids
     * are never used twice, so one table read through two connections shows one id). Anything
     * that cannot be verified (a record that cannot be read, two records of the owner's key or
     * name, a record of the owner's name without a key yet, a database that does not answer, a
     * claim from before ids) keeps the table.
     */
    public static boolean keepsTable(ChartStore.Claim claim, String self, String selfKey, ChartConfiguration mine,
            TableOwners records, Claims claims) {
        if (ChartStore.ownClaim(claim, self, selfKey)) {
            return false;
        }
        List<TableOwners.Owner> owner = claim.key() != null ? records.withKey(claim.key()) : List.of();
        if (owner.isEmpty()) {
            List<TableOwners.Owner> named = records.named(claim.config());
            // (By key, a record of its name with another key is another configuration: the owner
            // was deleted. One without a key yet may be it.)
            owner = claim.key() == null ? named : named.stream().filter(o -> o.key() == null).toList();
        }
        if (owner.isEmpty()) {
            return false;
        }
        if (owner.size() > 1) {
            return true;
        }
        ChartConfiguration theirs = owner.get(0).config();
        if (theirs == null) {
            return true;
        }
        if (!theirs.savesCharts()) {
            return false;
        }
        if (!theirs.tablePrefix().equalsIgnoreCase(mine.tablePrefix())) {
            return false;
        }
        if (theirs.databaseConnection().equalsIgnoreCase(mine.databaseConnection())) {
            return true;
        }
        Optional<ChartStore.Claim> there = claims.in(theirs);
        boolean elsewhere = there.isPresent() && sameOwner(there.get(), claim)
            && there.get().id() != null && !there.get().id().equals(claim.id());
        return !elsewhere;
    }

    /** Whether two claims name one configuration: by key where both have one, else by name. */
    private static boolean sameOwner(ChartStore.Claim a, ChartStore.Claim b) {
        if (a.key() != null && b.key() != null) {
            return a.key().equals(b.key());
        }
        return a.config().equalsIgnoreCase(b.config());
    }

    /** The claim in a configuration's own chart table, read through its own database connection. */
    private Optional<ChartStore.Claim> claimIn(ChartConfiguration c) {
        try (java.sql.Connection conn = context.getDatasourceManager().getConnection(c.databaseConnection())) {
            return ChartStore.claimOf(conn, c.tablePrefix());
        } catch (Exception e) {
            return Optional.empty();
        }
    }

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
        // enabled configuration (looked up at that moment) that owns it keeps it.
        ChartStore store = new ChartStore(c.tablePrefix(),
            () -> context.getDatasourceManager().getConnection(db), new SchemaSetup(), name, key,
            claim -> keepsTable(claim, name, key, c, existingTables, this::claimIn));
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
        } catch (Exception e) {
            log.warnf("Configuration '%s': %s", a.name(), e instanceof ChartStore.Owned ? e.getMessage()
                : "tables could not be checked or created: " + e.getMessage());
            active.replace(key, a, failedCheck(a, e));
        }
    }

    /**
     * A configuration whose tables could not be checked: a chart table another configuration keeps
     * ({@link ChartStore.Owned}) switches its saving off until a configuration changes; any other
     * failure (the database, the write of its own claim) keeps its store, with the problem shown,
     * and the store checks and claims again at its next use.
     */
    static Active failedCheck(Active a, Exception e) {
        if (e instanceof ChartStore.Owned) {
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
        private final java.util.function.LongSupplier clock;
        private final Map<String, Probe> results = new ConcurrentHashMap<>();

        /** Over {@code active}, the running configurations by lower-case name. */
        Probes(Map<String, Active> active, java.util.function.LongSupplier clock) {
            this.active = active;
            this.clock = clock;
        }

        /**
         * Runs {@code check} on {@code act} and keeps its result for the configuration it is of,
         * if that is still the one running under its name. Returns the result either way.
         */
        TestResult run(Active act, java.util.function.Function<Active, Checked> check) {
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
    private final java.util.Set<String> probing = ConcurrentHashMap.newKeySet();
    private volatile java.util.concurrent.ExecutorService prober;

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
        if (act.charts() == null) {
            if (act.problem() != null) {
                return ConfigurationStatus.faulted(act.problem(), Map.of(ConfigurationStatus.SAVES_CHARTS, act.config().savesCharts()));
            }
            return ConfigurationStatus.healthy("No database connection: charts can be explored and shared as links, "
                + "not saved.", Map.of(ConfigurationStatus.SAVES_CHARTS, false));
        }
        String key = act.name().toLowerCase(Locale.ROOT);
        Probe p = probes.of(act);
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
        probes.run(act, this::check);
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
                if (active.replace(act.name().toLowerCase(Locale.ROOT), act, cleared)) {
                    of = cleared;
                }
            }
            return new Checked(of, tablesResult(n, act.charts().favouritesProblem()));
        } catch (Exception e) {
            return new Checked(act, new TestResult(false, databaseProblem(act.config().databaseConnection(), e), 0));
        }
    }

    /**
     * The tables' check: saved charts are in place; a favourite table that could not be created
     * faults the status with the reason, while charts keep opening and saving.
     */
    static TestResult tablesResult(int charts, String favouritesProblem) {
        String count = charts + (charts == 1 ? " saved chart." : " saved charts.");
        return favouritesProblem == null ? new TestResult(true, "Tables are in place. " + count, charts)
            : new TestResult(false, "Favourites are unavailable: " + favouritesProblem
                + (favouritesProblem.endsWith(".") ? "" : ".") + " Saved charts work ("
                + count.substring(0, count.length() - 1) + ").", charts);
    }

    /** What went wrong with a database connection, naming it once. */
    static String databaseProblem(String db, Exception e) {
        String m = Errors.messageOf(e);
        return m.contains("'" + db + "'") ? m : "Database connection '" + db + "': " + m;
    }

    /** Clears a stored problem after a successful use of the configuration's database. */
    public void markHealthy(String name) {
        find(name).filter(a -> a.problem() != null && a.charts() != null).ifPresent(a ->
            active.replace(a.name().toLowerCase(Locale.ROOT), a, new Active(a.name(), a.config(), a.charts(), null)));
    }
}
