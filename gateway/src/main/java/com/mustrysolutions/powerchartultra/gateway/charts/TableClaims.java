package com.mustrysolutions.powerchartultra.gateway.charts;

import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.IntSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;

/**
 * A chart table's claim: the owner row ({@link StoreSchema#OWNER_COLUMNS}) that says which
 * configuration the table belongs to, its reads ({@link #claimOf}, {@link #upgradedClaim}), whether
 * a claim is a configuration's own ({@link #ownClaim}) and the claim a store makes on every use
 * ({@link #claim}). What a claim of another configuration means, whether that one keeps its table,
 * is decided by the configurations ({@code TableOwnership}), handed in as {@link Owners}.
 */
public final class TableClaims {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    private TableClaims() {
    }

    /**
     * The claim recorded in a chart table: the configuration it belongs to by its name as it was
     * when it last used the table, the claim's id (null from before ids) and the configuration's
     * key (its resource's {@code uuid}, which a rename keeps; null from before keys).
     */
    public record Claim(String config, String id, String key) {
        public Claim(String config, String id) {
            this(config, id, null);
        }
    }

    /**
     * Whether the configuration recorded as a chart table's owner keeps it from the one asking:
     * {@code claim} as recorded in this table. It may read the owner's own table to tell.
     */
    @FunctionalInterface
    public interface Owners {
        Owners NONE = claim -> false;

        boolean keeps(Claim claim);

        /** Whose a claim from before keys is ({@link Names}): by default its exact name's. */
        default boolean names(String stored, String name) {
            return Names.EXACT.names(stored, name);
        }
    }

    /**
     * Whether a claim from before keys, which stores the name {@code stored} as its configuration had
     * it when it last used the table, is the configuration {@code name}'s, so that this one may give it
     * its key or bring it up to date. The gateway decides over every configuration record: the one
     * record of exactly that name, which no other record shares but for case ({@code TableOwnership}).
     */
    @FunctionalInterface
    public interface Names {
        /** Its exact name only. */
        Names EXACT = String::equals;

        boolean names(String stored, String name);
    }

    /**
     * The claim recorded in the chart table of {@code tablePrefix} on this connection; empty when
     * there is none (no owner table, no row).
     */
    public static Optional<Claim> claimOf(Connection c, String tablePrefix) throws SQLException {
        return claimOf(c, tablePrefix, ChartStore.QUERY_TIMEOUT_S);
    }

    /** As {@link #claimOf(Connection, String)}, its statement given up after {@code seconds}. */
    static Optional<Claim> claimOf(Connection c, String tablePrefix, int seconds) throws SQLException {
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT config_name, claim_id, config_key FROM "
                + StoreSchema.ownerTable(tablePrefix) + " WHERE owner_slot = 1", seconds);
             ResultSet rs = ps.executeQuery()) {
            return rs.next() && rs.getString(1) != null
                ? Optional.of(new Claim(rs.getString(1), rs.getString(2), rs.getString(3))) : Optional.empty();
        }
    }

    /**
     * The one way to a chart table's claim, for a configuration that runs and one that does not
     * alike, before any claim or key in it is read: the owner table brought up to the module's
     * columns (by the installer, when the table is there already, or always with {@code create}),
     * then a claim from before keys that is {@code configName}'s by {@code names} (the name it
     * stores, exactly, resolved over every configuration record) given {@code key}, so the
     * configuration keeps its table once it is renamed. A claim whose name another record shares but
     * for case, or that no record has exactly, is left as it is. Returns the claim as it is then;
     * empty when there is none (no owner table, no row). A failure is thrown: nothing was read for
     * sure.
     */
    public static Optional<Claim> upgradedClaim(Connection c, ChartStore.SchemaInstaller installer, String tablePrefix,
            String configName, String key, Names names, boolean create) throws Exception {
        String ownerTable = StoreSchema.ownerTable(tablePrefix);
        boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
        if (!create && !exists(c, StoreSchema.cased(ownerTable, upper))) {
            return Optional.empty();
        }
        installer.ensure(c, ownerTable, StoreSchema.OWNER_COLUMNS, upper);
        if (configName != null && key != null) {
            Optional<Claim> claim = claimOf(c, tablePrefix);
            if (claim.isPresent() && claim.get().key() == null && names.names(claim.get().config(), configName)) {
                try (PreparedStatement ps = ChartStore.prepare(c, "UPDATE " + ownerTable
                        + " SET config_key = ? WHERE owner_slot = 1 AND config_name = ? AND config_key IS NULL")) {
                    ps.setString(1, key);
                    ps.setString(2, claim.get().config());
                    ps.executeUpdate();
                }
            }
        }
        return claimOf(c, tablePrefix);
    }

    /**
     * Whether {@code listed}, a name the driver lists, is the table or index {@code wanted}: exactly, or ignoring
     * case on SQLite and SQL Server, by their names, and on any database whose driver says it stores mixed case
     * and does not tell names apart by it. SQLite compares names without case though its driver says it tells
     * them apart. SQL Server's driver says it stores and tells apart mixed case
     * ({@code supportsMixedCaseIdentifiers()} true), whatever the database's collation: the names it lists for a
     * pattern were chosen by that collation, so one in other letters is the very table (a case-sensitive
     * collation lists only the exact one). A database that tells them apart (MySQL on Linux, H2 keeping case)
     * only exactly.
     */
    static boolean sameName(DatabaseMetaData meta, String wanted, String listed) {
        if (listed == null) {
            return false;
        }
        if (wanted.equals(listed)) {
            return true;
        }
        if (!wanted.equalsIgnoreCase(listed)) {
            return false;
        }
        try {
            String product = meta.getDatabaseProductName().toLowerCase(Locale.ROOT);
            return product.contains("sqlite") || product.contains("sql server")
                || meta.storesMixedCaseIdentifiers() && !meta.supportsMixedCaseIdentifiers();
        } catch (SQLException | RuntimeException | AbstractMethodError e) {
            return false;
        }
    }

    /**
     * Whether the database has a table of exactly this name (as the database keeps it, {@link #sameName}), by its
     * metadata ({@link #placeOf}).
     */
    static boolean exists(Connection c, String table) throws SQLException {
        return placeOf(c, table) != null;
    }

    /**
     * The columns of exactly the table {@code table} (as the database keeps its name, {@link #sameName}) in lower
     * case, where {@link #placeOf} finds it; empty when there is no such table ({@link #eachColumn}).
     */
    public static Optional<Set<String>> columnsOf(Connection c, String table) throws SQLException {
        Set<String> out = new HashSet<>();
        boolean there = eachColumn(c, table, rs -> out.add(rs.getString("COLUMN_NAME").toLowerCase(Locale.ROOT)));
        return there ? Optional.of(Set.copyOf(out)) : Optional.empty();
    }

    /** What is read of one column's row of the driver's column list. */
    @FunctionalInterface
    interface ColumnRow {
        void read(ResultSet row) throws SQLException;
    }

    /**
     * Each column row of exactly the table {@code table} where {@link #placeOf} finds it, handed to {@code row};
     * false when there is no such table. Asked for by that place, its schema and name escaped ({@code _} and
     * {@code %} match only themselves), and each row's catalog, schema and table compared exactly with it, so
     * neither a table whose name the pattern also matches ({@code pcu1chart} for {@code pcu_chart}) nor one of
     * a schema the pattern matches ({@code areaza} for {@code area_a}) lends its columns.
     */
    static boolean eachColumn(Connection c, String table, ColumnRow row) throws SQLException {
        String[] place = placeOf(c, table);
        if (place == null) {
            return false;
        }
        DatabaseMetaData meta = c.getMetaData();
        String escape = meta.getSearchStringEscape();
        try (ResultSet rs = meta.getColumns(place[0], place[1] == null ? null : escaped(place[1], escape),
                escaped(place[2], escape), "%")) {
            while (rs.next()) {
                if (place[2].equals(rs.getString("TABLE_NAME")) && same(place[1], rs.getString("TABLE_SCHEM"))
                        && same(place[0], rs.getString("TABLE_CAT"))) {
                    row.read(rs);
                }
            }
        }
        return true;
    }

    /** Whether a listed catalog or schema is the one found (none found: any). */
    private static boolean same(String found, String listed) {
        return found == null || found.equals(listed);
    }

    /**
     * Where the database keeps exactly the table {@code table} (as it compares names, {@link #sameName}): its
     * catalog and schema as listed and its name as listed; null when it has none. By its metadata, the name's
     * {@code _} and {@code %} escaped so they match only themselves and each name the driver lists compared
     * exactly (a driver that escapes nothing lists every table the pattern matches), in the connection's own
     * place, where an unqualified {@code CREATE TABLE} makes the table:
     * <ul>
     * <li>its schema (in its catalog) where it names one; a schema the database does not list (named but not
     * listed by) is looked past to its catalog;</li>
     * <li>its catalog where it names one, never outside it (MySQL and MariaDB name the database as the catalog:
     * a database of its own holding no table yet is not one of the server's others with {@code pcu_chart});</li>
     * <li>the whole database only where the connection names neither (SQLite).</li>
     * </ul>
     */
    static String[] placeOf(Connection c, String table) throws SQLException {
        // (Compared as the database compares names: a table made from a prefix with capitals before the names
        // were lower case keeps them on SQLite or SQL Server, where it is the same table, sameName.)
        DatabaseMetaData meta = c.getMetaData();
        String escape = meta.getSearchStringEscape();
        String catalog = said(c::getCatalog);
        String schema = said(c::getSchema);
        List<String[]> scopes = new ArrayList<>();
        if (schema != null) {
            scopes.add(new String[] {catalog, escaped(schema, escape)});
        }
        if (catalog != null) {
            scopes.add(new String[] {catalog, null});
        }
        if (catalog == null && schema == null) {
            scopes.add(new String[] {null, null});
        }
        for (String[] scope : scopes) {
            try (ResultSet rs = meta.getTables(scope[0], scope[1], escaped(table, escape), null)) {
                while (rs.next()) {
                    String listed = rs.getString("TABLE_NAME");
                    if (sameName(meta, table, listed)) {
                        return new String[] {rs.getString("TABLE_CAT"), rs.getString("TABLE_SCHEM"), listed};
                    }
                }
            }
            if (scope[1] == null) {
                return null;
            }
            // (The connection's schema: not there when the database lists it, or any table under it.)
            boolean any;
            try (ResultSet rs = meta.getTables(scope[0], scope[1], "%", null)) {
                any = rs.next();
            }
            if (any || listsSchema(meta, scope[0], scope[1])) {
                return null;
            }
        }
        return null;
    }

    /** Whether the database lists the schema {@code pattern} (escaped) in {@code catalog}; a driver that cannot say: no. */
    private static boolean listsSchema(DatabaseMetaData meta, String catalog, String pattern) {
        try (ResultSet rs = meta.getSchemas(catalog, pattern)) {
            return rs.next();
        } catch (SQLException | RuntimeException | AbstractMethodError e) {
            return false;
        }
    }

    /** The connection's own catalog, null when it cannot say. */
    static String catalogOf(Connection c) {
        return said(c::getCatalog);
    }

    /** The connection's own schema, null when it cannot say. */
    static String schemaOf(Connection c) {
        return said(c::getSchema);
    }

    /** What the connection says (its catalog or schema), null when it cannot say. */
    private static String said(SqlText what) {
        try {
            String s = what.get();
            return s == null || s.isEmpty() ? null : s;
        } catch (SQLException | AbstractMethodError | UnsupportedOperationException e) {
            return null;
        }
    }

    @FunctionalInterface
    private interface SqlText {
        String get() throws SQLException;
    }

    /** A name as a metadata pattern that matches only itself. */
    static String escaped(String name, String escape) {
        if (escape == null || escape.isEmpty()) {
            return name;
        }
        return name.replace(escape, escape + escape).replace("_", escape + "_").replace("%", escape + "%");
    }

    /**
     * What a chart table's owner row, as stored now, says of the configuration {@code name} with the
     * key {@code key} ({@link #standing}): read from the table each time it is asked, never remembered.
     */
    public enum Standing {
        /** No claim of it: none, another key, or from before keys a name other than its own but for case. */
        NOT_ITS,
        /** Its key is recorded: it keeps its table through a rename. */
        KEYED,
        /** From before keys, its exact name: its key is not recorded there yet. */
        NAMED,
        /** From before keys, its name in other letters: its key is not recorded there. */
        NAMED_OTHERWISE
    }

    /**
     * The standing of the configuration {@code name} (its key {@code key}, null when it has none yet)
     * by the claim {@code stored} as its owner row holds it now (empty: no claim).
     */
    public static Standing standing(Optional<Claim> stored, String name, String key) {
        if (stored.isEmpty()) {
            return Standing.NOT_ITS;
        }
        Claim c = stored.get();
        if (c.key() != null) {
            return c.key().equals(key) ? Standing.KEYED : Standing.NOT_ITS;
        }
        if (c.config().equals(name)) {
            return Standing.NAMED;
        }
        return c.config().equalsIgnoreCase(name) ? Standing.NAMED_OTHERWISE : Standing.NOT_ITS;
    }

    /** Whether {@code current} is the claim of the configuration {@code name} with the key {@code key}. */
    public static boolean ownClaim(Claim current, String name, String key) {
        if (current.key() != null) {
            return current.key().equals(key);
        }
        return current.config().equalsIgnoreCase(name);
    }

    /**
     * Claims the chart table for a configuration. The table keeps the name and the key of the
     * configuration that stores in it, with an id new for every claim; another configuration
     * that keeps it ({@link Owners}) may not use it (CONFLICT). Otherwise the claim passes to
     * this one, only from the claim that was judged (a change meanwhile is read again).
     *
     * <p>A claim is this configuration's own when it records its key, or, from before keys, its
     * name (whatever the case); a claim of another key is never its own, whatever name it
     * records. Its own claim is brought up to date on use (its name after a rename, its key, an
     * id for a claim from before ids); one from before keys only when it is this configuration's by
     * {@link Owners#names} (else it is used as it is, and changed by no one until that is clear).
     * (The store claims on every use, {@link ChartStore}.) Each statement is given up after
     * {@code timeoutS}, asked as it is made.
     */
    static void claim(Connection c, String tablePrefix, String configName, String configKey, Owners otherExists)
            throws Exception {
        claim(c, tablePrefix, configName, configKey, otherExists, () -> ChartStore.QUERY_TIMEOUT_S);
    }

    static void claim(Connection c, String tablePrefix, String configName, String configKey, Owners otherExists,
            IntSupplier timeoutS) throws Exception {
        String ownerTable = StoreSchema.ownerTable(tablePrefix);
        String table = StoreSchema.chartTable(tablePrefix);
        for (int attempt = 0; attempt < 2; attempt++) {
            Claim current = claimOf(c, tablePrefix, timeoutS.getAsInt()).orElse(null);
            if (current != null && ownClaim(current, configName, configKey)) {
                boolean stale = current.id() == null || !current.config().equals(configName)
                    || (configKey != null && current.key() == null);
                if (stale && (current.key() != null || otherExists.names(current.config(), configName))) {
                    // (Renamed, or a claim from before ids or keys: brought up to date, the claim
                    // itself unchanged.)
                    try (PreparedStatement ps = ChartStore.prepare(c, "UPDATE " + ownerTable
                            + " SET config_name = ?, config_key = ?, claim_id = ? WHERE owner_slot = 1 AND config_name = ? AND "
                            + (current.id() == null ? "claim_id IS NULL" : "claim_id = ?"), timeoutS.getAsInt())) {
                        ps.setString(1, configName);
                        ps.setString(2, configKey != null ? configKey : current.key());
                        ps.setString(3, current.id() == null ? newClaimId() : current.id());
                        ps.setString(4, current.config());
                        if (current.id() != null) {
                            ps.setString(5, current.id());
                        }
                        ps.executeUpdate();
                    } catch (SQLException e) {
                        // (Tried again at the next use; the claim itself stands.)
                        log.debugf("The chart table's claim could not be brought up to date: %s", e.getMessage());
                    }
                }
                return;
            }
            if (current != null && otherExists.keeps(current)) {
                throw new Owned("This chart table (" + table + ") belongs to "
                    + "configuration '" + current.config() + "', which may reach the same database. It is handed on once "
                    + "that configuration is deleted or uses a table prefix of its own; or give this configuration "
                    + "its own table prefix.");
            }
            try {
                if (current == null) {
                    try (PreparedStatement ps = ChartStore.prepare(c, "INSERT INTO " + ownerTable
                            + " (owner_slot, config_name, claimed_at, claim_id, config_key) VALUES (1, ?, ?, ?, ?)",
                            timeoutS.getAsInt())) {
                        ps.setString(1, configName);
                        ps.setLong(2, System.currentTimeMillis());
                        ps.setString(3, newClaimId());
                        ps.setString(4, configKey);
                        ps.executeUpdate();
                    }
                } else {
                    try (PreparedStatement ps = ChartStore.prepare(c, "UPDATE " + ownerTable
                            + " SET config_name = ?, claimed_at = ?, claim_id = ?, config_key = ? WHERE owner_slot = 1 "
                            + "AND config_name = ? AND " + (current.id() == null ? "claim_id IS NULL" : "claim_id = ?"), timeoutS.getAsInt())) {
                        ps.setString(1, configName);
                        ps.setLong(2, System.currentTimeMillis());
                        ps.setString(3, newClaimId());
                        ps.setString(4, configKey);
                        ps.setString(5, current.config());
                        if (current.id() != null) {
                            ps.setString(6, current.id());
                        }
                        if (ps.executeUpdate() == 0) {
                            continue; // changed meanwhile: read again
                        }
                    }
                }
            } catch (java.sql.SQLException e) {
                // Another configuration claimed it at the same moment: read again.
                if (attempt == 1) {
                    throw new ChartException(ChartException.Code.STORAGE,
                        Errors.logged(log, "The chart table's owner could not be recorded", e));
                }
                continue;
            }
            return;
        }
        throw new ChartException(ChartException.Code.CONFLICT, "The chart table's owner kept changing: try again.");
    }

    /**
     * The chart table belongs to another configuration that keeps it: this one may not store there
     * until that changes. (Any other failure of a claim, such as its write, is the database's and
     * passes: the claim is tried again at the next use.)
     */
    public static final class Owned extends ChartException {
        public Owned(String message) {
            super(ChartException.Code.CONFLICT, message);
        }
    }

    private static String newClaimId() {
        return UUID.randomUUID().toString();
    }
}
