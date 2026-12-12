package com.mustrysolutions.powerchartultra.gateway.config;

import java.sql.Connection;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import java.util.stream.Collectors;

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

        /**
         * Whether a chart table's claim from before keys, which stores the name {@code stored}, is
         * the configuration {@code name}'s: its exact name, which no other record shares but for case.
         * (A claim stores the exact name its configuration had when it last used the table. While two
         * records match it but for case, or none has it exactly, whose it is cannot be told: none
         * gives it a key.)
         */
        public boolean names(String stored, String name) {
            return stored.equals(name) && named(stored).size() == 1;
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
    /** Every configuration record as stored now, for a rename ({@link #renameProblem}). */
    private final Supplier<TableOwners> records;
    /**
     * Keys read on the owner row of their chart table, with that table ({@link #recorded}): only so
     * that the background migration of disabled configurations ({@link #recordKeys}) does not read
     * them again; a rename never goes by it.
     */
    private final Set<String> keysRecorded = ConcurrentHashMap.newKeySet();

    TableOwnership(Connections connections, ChartStore.SchemaInstaller installer, Supplier<TableOwners> records) {
        this.connections = connections;
        this.installer = installer;
        this.records = records;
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
        // (On their connection, its owner table brought up to date with the platform's own timeouts, also within a
        // clean-up's time: rare, a configuration of the same prefix on another connection, and left so.)
        Optional<TableClaims.Claim> there = claims.in(theirs);
        boolean elsewhere = there.isPresent() && sameOwner(there.get(), claim)
            && there.get().id() != null && !there.get().id().equals(claim.id());
        return !elsewhere;
    }

    /**
     * The chart table owners as the store of the configuration {@code self} sees them: whether
     * another keeps the table ({@link #keepsTable}) and whose a claim from before keys is
     * ({@link TableOwners#names}), both over every record as {@code records} has them at that moment.
     */
    public static TableClaims.Owners owners(String self, String selfKey, ChartConfiguration mine,
            Supplier<TableOwners> records, Claims claims) {
        return new TableClaims.Owners() {
            @Override
            public boolean keeps(TableClaims.Claim claim) {
                return keepsTable(claim, self, selfKey, mine, records.get(), claims);
            }

            @Override
            public boolean names(String stored, String name) {
                return records.get().names(stored, name);
            }
        };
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
            return TableClaims.upgradedClaim(conn, installer, c.tablePrefix(), null, null, TableClaims.Names.EXACT, false);
        } catch (Exception e) {
            return Optional.empty();
        }
    }

    /**
     * Noted once a configuration's store claimed its chart table ({@code name}, its key {@code key},
     * its settings {@code c}), by the claim as its owner row holds it then ({@code stored}, read on the
     * store's own connection): only when that row holds its key, so a claim from before keys left as
     * it was is never taken for one that will keep its table through a rename. (Only the background
     * migration of disabled configurations skips a key noted here, {@link #recordKeys}; a rename
     * always reads the row again, {@link #renameProblem}.)
     */
    void recorded(String name, String key, ChartConfiguration c, Optional<TableClaims.Claim> stored) {
        if (key != null && c.savesCharts() && TableClaims.standing(stored, name, key) == TableClaims.Standing.KEYED) {
            keysRecorded.add(recordKey(key, c));
        }
    }

    private static String recordKey(String key, ChartConfiguration c) {
        return key + "|" + Configurations.storageKey(c);
    }

    /**
     * The claim of the configuration {@code name} (its key {@code key}, its settings {@code c}) on
     * its chart table brought up to date through {@link TableClaims#upgradedClaim}, whose claim from
     * before keys is decided over {@code records}, and then judged as its owner row holds it on that
     * same connection ({@link TableClaims#standing}), never by what an earlier check found: empty
     * once its claim holds its key, or the table has no claim of its (no claim, another key, or from
     * before keys another's name), so a rename to {@code newName} keeps whatever it owns. Else why
     * not: the claim from before keys names it but cannot take its key yet. A failure is thrown.
     */
    private Optional<String> keyProblem(String name, String newName, String key, ChartConfiguration c,
            TableOwners records) throws Exception {
        Optional<TableClaims.Claim> claim;
        try (Connection conn = connections.open(c.databaseConnection())) {
            claim = TableClaims.upgradedClaim(conn, installer, c.tablePrefix(), name, key, records::names, false);
        }
        switch (TableClaims.standing(claim, name, key)) {
            case NOT_ITS:
                return Optional.empty();
            case KEYED:
                keysRecorded.add(recordKey(key, c));
                return Optional.empty();
            case NAMED: {
                List<TableOwners.Owner> alike = records.named(name);
                if (alike.size() > 1) {
                    return Optional.of("Not renamed: the chart table of '" + name + "' was claimed under the name '"
                        + name + "' before keys, and the configurations " + names(alike) + " share that name but for "
                        + "case, so whose it is cannot be told and its key is not recorded there. Rename or delete the "
                        + "others first.");
                }
                return Optional.of("Not renamed yet: the chart table of '" + name + "' still names it by name only, and "
                    + "its key, which keeps its saved charts through a rename, could not be recorded there yet. Try "
                    + "again in a moment.");
            }
            default: {
                // (Its name but for case: the claim is the record's of exactly that name, which keeps
                // it; else none has it, and only the rename back to that name may go ahead.)
                String stored = claim.orElseThrow().config();
                if (records.named(stored).stream().anyMatch(o -> o.name().equals(stored)) || stored.equals(newName)) {
                    return Optional.empty();
                }
                return Optional.of("Not renamed: the chart table of '" + name + "' was claimed under the name '"
                    + stored + "' before keys, which no configuration has exactly, so its key is not recorded there. "
                    + "Rename it to '" + stored + "' first: its key is then recorded, and it keeps its saved charts "
                    + "through any later rename.");
            }
        }
    }

    private static String names(List<TableOwners.Owner> owners) {
        return owners.stream().map(o -> "'" + o.name() + "'").sorted().collect(Collectors.joining(", "));
    }

    /**
     * Records the key of each configuration that saves charts but does not run (disabled) on its
     * chart table's claim from before keys, when that claim is its own by its exact name over every
     * record ({@link TableOwners#names}), the owner table brought up to date first: so it keeps its
     * table once it is renamed, before it runs again. (One that runs does so as its store checks
     * its tables.) A database that does not answer is tried again at the next change; a rename
     * meanwhile is refused ({@link #renameProblem}).
     */
    void recordKeys(Inventory inv, Set<String> running) {
        TableOwners owners = inv.owners();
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
                if (keyProblem(e.name(), e.name(), e.key(), c, owners).isEmpty()
                        && keysRecorded.contains(recordKey(e.key(), c))) {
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
     * renamed to {@code newName} now, or empty. Its chart table's claim from before keys names it by
     * name only: a rename would leave the claim to a name no record has, and another configuration
     * reaching the table could take it with its charts. So the owner table is brought up to date and
     * its key recorded first, only where the claim is its own by its exact name over every record as
     * stored now; while that cannot be done (its database does not answer, it has no key yet, the
     * name is shared but for case or the claim has it in other letters) the rename is refused with
     * why and the claim stays as it is.
     */
    Optional<String> renameProblem(String name, String newName, String key, ChartConfiguration c) {
        if (c == null || !c.savesCharts()) {
            return Optional.empty();
        }
        try {
            return keyProblem(name, newName, key, c, records.get());
        } catch (Exception e) {
            return Optional.of("Not renamed: the chart table of '" + name + "' (" + c.databaseConnection()
                + ", table prefix " + c.tablePrefix() + ") could not be brought up to date to keep its saved charts "
                + "through a rename: " + stripped(Errors.messageOf(e)) + ". Try again once its database answers, or clear its Database Connection first.");
        }
    }
}
