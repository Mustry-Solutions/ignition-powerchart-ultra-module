package com.mustrysolutions.powerchartultra.gateway.config;

import java.sql.Connection;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;
import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;

/**
 * Which configuration owns which chart table. A chart table's claim names its configuration by its
 * key (the resource's {@code uuid}, which a rename keeps), and from before keys by its name; a
 * table is handed on only once its owner has verifiably left it ({@link #keepsTable}). Every claim
 * is read through one entry point ({@link TableClaims#upgradedClaim}), which first brings the owner
 * table up to the module's columns and records the owner's key on a claim from before keys: for a
 * configuration that runs (its store, as it checks its tables), one that does not
 * ({@link #recordKeys}) and one about to be renamed ({@link #renameProblem}) alike.
 */
public final class TableOwnership {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Config");

    /**
     * Every configuration record as chart table ownership sees it: its name, its key (null when it
     * has none yet) and its settings (null when they cannot be read).
     */
    public record TableOwners(List<Owner> owners) {
        public record Owner(String name, String key, ChartConfiguration config) {}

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
        Optional<TableClaims.Claim> in(ChartConfiguration c);
    }

    /** A connection to an Ignition database connection, by its name. */
    @FunctionalInterface
    interface Connections {
        Connection open(String name) throws Exception;
    }

    private final Connections connections;
    private final ChartStore.SchemaInstaller installer;
    /** Keys known to be recorded on the claim of their chart table, with that table ({@link #recorded}). */
    private final Set<String> keysRecorded = ConcurrentHashMap.newKeySet();

    TableOwnership(Connections connections, ChartStore.SchemaInstaller installer) {
        this.connections = connections;
        this.installer = installer;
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
    public static boolean keepsTable(TableClaims.Claim claim, String self, String selfKey, ChartConfiguration mine,
            TableOwners records, Claims claims) {
        if (TableClaims.ownClaim(claim, self, selfKey)) {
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
        Optional<TableClaims.Claim> there = claims.in(theirs);
        boolean elsewhere = there.isPresent() && sameOwner(there.get(), claim)
            && there.get().id() != null && !there.get().id().equals(claim.id());
        return !elsewhere;
    }

    /** Whether two claims name one configuration: by key where both have one, else by name. */
    private static boolean sameOwner(TableClaims.Claim a, TableClaims.Claim b) {
        if (a.key() != null && b.key() != null) {
            return a.key().equals(b.key());
        }
        return a.config().equalsIgnoreCase(b.config());
    }

    /**
     * The claim in a configuration's own chart table, read through its own database connection
     * after its owner table is brought up to date; empty when it cannot be read.
     */
    Optional<TableClaims.Claim> claimIn(ChartConfiguration c) {
        try (Connection conn = connections.open(c.databaseConnection())) {
            return TableClaims.upgradedClaim(conn, installer, c.tablePrefix(), null, null, false);
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    /** Noted when {@code key}'s claim on {@code c}'s chart table is known to hold it (its store claimed it). */
    void recorded(String key, ChartConfiguration c) {
        if (key != null && c.savesCharts()) {
            keysRecorded.add(recordKey(key, c));
        }
    }

    private static String recordKey(String key, ChartConfiguration c) {
        return key + "|" + Configurations.storageKey(c);
    }

    /**
     * The claim of the configuration {@code name} (its key {@code key}, its settings {@code c}) on
     * its chart table brought up to date through {@link TableClaims#upgradedClaim}: true once its
     * claim holds its key, or the table has no claim of its by name (no claim, another's, or no
     * table), so a rename keeps whatever it owns. A failure is thrown.
     */
    private boolean keyed(String name, String key, ChartConfiguration c) throws Exception {
        if (key != null && keysRecorded.contains(recordKey(key, c))) {
            return true;
        }
        try (Connection conn = connections.open(c.databaseConnection())) {
            Optional<TableClaims.Claim> claim = TableClaims.upgradedClaim(conn, installer, c.tablePrefix(), name, key, false);
            boolean byName = claim.isPresent() && claim.get().key() == null && claim.get().config().equalsIgnoreCase(name);
            if (claim.isPresent() && key != null && key.equals(claim.get().key())) {
                keysRecorded.add(recordKey(key, c));
            }
            return !byName;
        }
    }

    /**
     * Records the key of each configuration that saves charts but does not run (disabled) on its
     * chart table's claim from before keys, when that claim names it, the owner table brought up to
     * date first: so it keeps its table once it is renamed, before it runs again. (One that runs
     * does so as its store checks its tables.) A database that does not answer is tried again at
     * the next change; a rename meanwhile is refused ({@link #renameProblem}).
     */
    void recordKeys(Inventory inv, Set<String> running) {
        for (Inventory.Entry e : inv.entries()) {
            ChartConfiguration c = e.config();
            if (e.key() == null || c == null || !c.savesCharts() || running.contains(e.name().toLowerCase(Locale.ROOT))
                    || inv.ambiguous().containsKey(e.name().toLowerCase(Locale.ROOT))) {
                continue;
            }
            try {
                if (keysRecorded.contains(recordKey(e.key(), c))) {
                    continue;
                }
                if (keyed(e.name(), e.key(), c) && keysRecorded.contains(recordKey(e.key(), c))) {
                    log.infof("Configuration '%s': its chart table's claim holds its key.", e.name());
                }
            } catch (Exception ex) {
                log.debugf("Configuration '%s': its key could not be recorded on its chart table: %s", e.name(),
                    ex.getMessage());
            }
        }
    }

    private static String stripped(String m) {
        return m.endsWith(".") ? m.substring(0, m.length() - 1) : m;
    }

    /**
     * Why the configuration {@code name} (its key {@code key}, its settings {@code c}) may not be
     * renamed now, or empty. Its chart table's claim from before keys names it by name only: a
     * rename would leave the claim to a name no record has, and another configuration reaching the
     * table could take it with its charts. So the owner table is brought up to date and its key
     * recorded first; while that cannot be done (its database does not answer, it has no key yet)
     * the rename is refused and the claim stays as it is.
     */
    Optional<String> renameProblem(String name, String key, ChartConfiguration c) {
        if (c == null || !c.savesCharts()) {
            return Optional.empty();
        }
        try {
            if (keyed(name, key, c)) {
                return Optional.empty();
            }
            return Optional.of("Not renamed yet: the chart table of '" + name + "' still names it by name only, and its "
                + "key, which keeps its saved charts through a rename, could not be recorded there yet. Try again in a "
                + "moment.");
        } catch (Exception e) {
            return Optional.of("Not renamed: the chart table of '" + name + "' (" + c.databaseConnection()
                + ", table prefix " + c.tablePrefix() + ") could not be brought up to date to keep its saved charts "
                + "through a rename: " + stripped(Errors.messageOf(e)) + ". Try again once its database answers, or clear its Database Connection first.");
        }
    }
}
