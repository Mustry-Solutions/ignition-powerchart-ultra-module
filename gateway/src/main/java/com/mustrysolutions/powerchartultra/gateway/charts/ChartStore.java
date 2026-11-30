package com.mustrysolutions.powerchartultra.gateway.charts;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;

/**
 * Saved charts in one configuration's database, through plain JDBC with bound parameters.
 * The only text in the SQL that does not come from this class is the table name, made of
 * a {@link TablePrefix validated prefix}. Tables are created or extended on first use.
 */
public final class ChartStore {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /** Opens a JDBC connection to the configuration's database. */
    @FunctionalInterface
    public interface ConnectionSource {
        Connection open() throws SQLException;
    }

    /** Creates a table or adds its missing columns (Ignition's DBTableSchema on a gateway). */
    @FunctionalInterface
    public interface SchemaInstaller {
        void ensure(Connection c, String table, List<StoreSchema.Column> columns, boolean upperCase)
            throws Exception;
    }

    /**
     * Run on the connection a write uses, right before its statement (the connection opened, the
     * table claimed): it throws to stop the write. Nothing blocks between it and the statement.
     */
    @FunctionalInterface
    public interface Check {
        Check NONE = () -> { };

        void run() throws Exception;
    }

    private static final String SUMMARY_COLUMNS = "chart_id, owner_source, owner_user, owner_name, title, folder, "
        + "visibility, share_roles, created_at, updated_at, updated_by, revision, deleted_at";

    /** Rows from before a column existed hold NULL there: such a row is not deleted. */
    private static final String NOT_DELETED = "(deleted_at = 0 OR deleted_at IS NULL)";

    private final String prefix;
    private final String table;
    private final ConnectionSource connections;
    private final SchemaInstaller installer;
    private final String ownerTable;
    private final String favouriteTable;
    private final String owner;
    private final String ownerKey;
    private final Owners otherExists;
    private volatile boolean schemaReady;
    /**
     * Why the favourite table is not there (it could not be created), null when it is. Saved
     * charts work without it; only favourites say they are unavailable.
     */
    private volatile String favouriteProblem;
    private volatile long favouriteCheckedAt;

    /** How long a favourite table that could not be created waits before a use tries again. */
    static final long FAVOURITE_RETRY_MILLIS = 60_000;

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
    }

    /**
     * The claim recorded in the chart table of {@code tablePrefix} on this connection; empty when
     * there is none (no owner table, no row).
     */
    public static Optional<Claim> claimOf(Connection c, String tablePrefix) throws SQLException {
        try (PreparedStatement ps = prepare(c, "SELECT config_name, claim_id, config_key FROM "
                + StoreSchema.ownerTable(tablePrefix) + " WHERE owner_slot = 1");
             ResultSet rs = ps.executeQuery()) {
            return rs.next() && rs.getString(1) != null
                ? Optional.of(new Claim(rs.getString(1), rs.getString(2), rs.getString(3))) : Optional.empty();
        }
    }

    /**
     * The one way to a chart table's claim, for a configuration that runs and one that does not
     * alike, before any claim or key in it is read: the owner table brought up to the module's
     * columns (by the installer, when the table is there already, or always with {@code create}),
     * then a claim from before keys that names {@code configName} (whatever the case) given
     * {@code key}, so the configuration keeps its table once it is renamed. Returns the claim as it
     * is then; empty when there is none (no owner table, no row). A failure is thrown: nothing was
     * read for sure.
     */
    public static Optional<Claim> upgradedClaim(Connection c, SchemaInstaller installer, String tablePrefix,
            String configName, String key, boolean create) throws Exception {
        String ownerTable = StoreSchema.ownerTable(tablePrefix);
        boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
        if (!create && !exists(c, StoreSchema.cased(ownerTable, upper))) {
            return Optional.empty();
        }
        installer.ensure(c, ownerTable, StoreSchema.OWNER_COLUMNS, upper);
        if (configName != null && key != null) {
            Optional<Claim> claim = claimOf(c, tablePrefix);
            if (claim.isPresent() && claim.get().key() == null && claim.get().config().equalsIgnoreCase(configName)) {
                try (PreparedStatement ps = prepare(c, "UPDATE " + ownerTable
                        + " SET config_key = ? WHERE owner_slot = 1 AND config_name = ? AND config_key IS NULL")) {
                    ps.setString(1, key);
                    ps.setString(2, claim.get().config());
                    ps.executeUpdate();
                }
            }
        }
        return claimOf(c, tablePrefix);
    }

    /** Whether the database has a table of this name (as the database keeps it), by its metadata. */
    private static boolean exists(Connection c, String table) throws SQLException {
        try (ResultSet rs = c.getMetaData().getTables(null, null, table, null)) {
            return rs.next();
        }
    }

    /**
     * A store for the configuration {@code owner} whose key is {@code ownerKey} (its resource's
     * {@code uuid}; null when it has none yet): before first use, and on every use, its table is
     * claimed for it under that key (see {@link #claim}), so it is never used while another
     * configuration owns it, and the claim stays its own when it is renamed. (A store without an
     * owner claims nothing.)
     */
    public ChartStore(String tablePrefix, ConnectionSource connections, SchemaInstaller installer, String owner,
            String ownerKey, Owners otherExists) {
        this.owner = owner;
        this.ownerKey = ownerKey;
        this.otherExists = otherExists;
        this.prefix = tablePrefix;
        this.table = StoreSchema.chartTable(tablePrefix);
        this.ownerTable = StoreSchema.ownerTable(tablePrefix);
        this.favouriteTable = StoreSchema.favouriteTable(tablePrefix);
        this.connections = connections;
        this.installer = installer;
    }

    public String table() {
        return table;
    }

    public String favouriteTable() {
        return favouriteTable;
    }

    /**
     * Creates or extends the tables now; also runs before the first query. The chart and owner
     * tables must be there; a favourite table that cannot be created leaves saved charts
     * working and is told by {@link #favouriteProblem()}.
     */
    public synchronized void ensureSchema() throws Exception {
        try (Connection c = connections.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            installer.ensure(c, table, StoreSchema.CHART_COLUMNS, upper);
            upgradedClaim(c, installer, prefix, owner, ownerKey, true);
            ensureFavourites(c, upper);
            if (owner != null) {
                // Ready only once the table is this configuration's: a store first used after
                // a database outage claims it then, not never.
                claim(c, owner, ownerKey, otherExists);
            }
            schemaReady = true;
        }
    }

    private void ensureFavourites(Connection c, boolean upper) {
        try {
            installer.ensure(c, favouriteTable, StoreSchema.FAVOURITE_COLUMNS, upper);
            favouriteProblem = null;
        } catch (Exception e) {
            favouriteProblem = Errors.logged(log, "the table " + favouriteTable + " could not be created", e);
        }
        favouriteCheckedAt = System.currentTimeMillis();
    }

    /** Why favourites are unavailable (their table could not be created), null when they work. */
    public String favouriteProblem() {
        return favouriteProblem;
    }

    /** A connection for the favourite table, or why favourites are unavailable. */
    private Connection openFavourites() throws Exception {
        Connection c = open();
        try {
            if (favouriteProblem != null && System.currentTimeMillis() - favouriteCheckedAt > FAVOURITE_RETRY_MILLIS) {
                synchronized (this) {
                    if (favouriteProblem != null) {
                        ensureFavourites(c, c.getMetaData().storesUpperCaseIdentifiers());
                    }
                }
            }
            String problem = favouriteProblem;
            if (problem != null) {
                throw new ChartException(ChartException.Code.STORAGE, "Favourites are unavailable: " + problem);
            }
            return c;
        } catch (Exception e) {
            // (Never left open: the caller gets no connection to close.)
            try {
                c.close();
            } catch (SQLException ignored) {
                // Closing after a failure.
            }
            throw e;
        }
    }

    /** Longest a statement on the chart database may run (s): a database that hangs fails instead. */
    static final int QUERY_TIMEOUT_S = 30;

    /** A statement that gives up after {@link #QUERY_TIMEOUT_S}. */
    private static PreparedStatement prepare(Connection c, String sql) throws SQLException {
        PreparedStatement ps = c.prepareStatement(sql);
        try {
            ps.setQueryTimeout(QUERY_TIMEOUT_S);
        } catch (SQLException e) {
            // (A driver without query timeouts: the statement runs as before.)
        }
        return ps;
    }

    private Connection open() throws Exception {
        if (!schemaReady) {
            ensureSchema();
        }
        Connection c = connections.open();
        if (owner != null) {
            // On the connection this operation uses: an Ignition connection can be pointed
            // at another database, where the table may belong to someone else.
            try {
                claim(c, owner, ownerKey, otherExists);
            } catch (Exception e) {
                try {
                    c.close();
                } catch (SQLException ignored) {
                    // Closing after a failure.
                }
                if (e instanceof SQLException) {
                    schemaReady = false; // tables missing there: created and claimed next time
                }
                throw e;
            }
        }
        return c;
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
     * id for a claim from before ids). (The store claims on every use.)
     */
    private void claim(Connection c, String configName, String configKey, Owners otherExists) throws Exception {
        for (int attempt = 0; attempt < 2; attempt++) {
            Claim current = null;
            try (PreparedStatement ps = prepare(c, "SELECT config_name, claim_id, config_key FROM " + ownerTable
                    + " WHERE owner_slot = 1");
                 ResultSet rs = ps.executeQuery()) {
                if (rs.next() && rs.getString(1) != null) {
                    current = new Claim(rs.getString(1), rs.getString(2), rs.getString(3));
                }
            }
            if (current != null && ownClaim(current, configName, configKey)) {
                boolean stale = current.id() == null || !current.config().equals(configName)
                    || (configKey != null && current.key() == null);
                if (stale) {
                    // (Renamed, or a claim from before ids or keys: brought up to date, the claim
                    // itself unchanged.)
                    try (PreparedStatement ps = prepare(c, "UPDATE " + ownerTable
                            + " SET config_name = ?, config_key = ?, claim_id = ? WHERE owner_slot = 1 AND config_name = ? AND "
                            + (current.id() == null ? "claim_id IS NULL" : "claim_id = ?"))) {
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
                    try (PreparedStatement ps = prepare(c, "INSERT INTO " + ownerTable
                            + " (owner_slot, config_name, claimed_at, claim_id, config_key) VALUES (1, ?, ?, ?, ?)")) {
                        ps.setString(1, configName);
                        ps.setLong(2, System.currentTimeMillis());
                        ps.setString(3, newClaimId());
                        ps.setString(4, configKey);
                        ps.executeUpdate();
                    }
                } else {
                    try (PreparedStatement ps = prepare(c, "UPDATE " + ownerTable
                            + " SET config_name = ?, claimed_at = ?, claim_id = ?, config_key = ? WHERE owner_slot = 1 "
                            + "AND config_name = ? AND " + (current.id() == null ? "claim_id IS NULL" : "claim_id = ?"))) {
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
        return java.util.UUID.randomUUID().toString();
    }

    /** Stores a new chart, {@code check} passed right before. */
    public void insert(ChartRecord r, Check check) throws Exception {
        String sql = "INSERT INTO " + table + " (chart_id, owner_source, owner_user, owner_name, title, folder, "
            + "visibility, share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            ps.setString(1, r.id());
            ps.setString(2, r.ownerSource());
            ps.setString(3, r.ownerUser());
            ps.setString(4, r.ownerName());
            ps.setString(5, r.title());
            ps.setString(6, r.folder());
            ps.setString(7, r.visibility().key());
            ps.setString(8, rolesJson(r.shareRoles()));
            ps.setString(9, r.state());
            ps.setLong(10, r.createdAt());
            ps.setLong(11, r.updatedAt());
            ps.setString(12, r.updatedBy());
            ps.setLong(13, r.revision());
            ps.setLong(14, r.deletedAt());
            check.run();
            ps.executeUpdate();
        }
    }

    /** The chart with its state, deleted or not. */
    public Optional<ChartRecord> find(String id) throws Exception {
        String sql = "SELECT " + SUMMARY_COLUMNS + ", chart_state FROM " + table + " WHERE chart_id = ?";
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? Optional.of(read(rs, true)) : Optional.empty();
            }
        }
    }

    /** How many charts are not deleted, counted by the database (no chart is read). */
    public int countLive() throws Exception {
        String sql = "SELECT COUNT(*) FROM " + table + " WHERE " + NOT_DELETED;
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql);
                ResultSet rs = ps.executeQuery()) {
            return rs.next() ? rs.getInt(1) : 0;
        }
    }

    /** Where a scan of the candidates goes on: after the chart of this time ({@code updated_at}) and id. */
    public record After(long updatedAt, String id) {
        public static After of(ChartRecord r) {
            return new After(r.updatedAt(), r.id());
        }
    }

    /** The order the candidates are scanned in, the newest first: the one {@link After} goes on in. */
    private static final String NEWEST_FIRST = " ORDER BY COALESCE(updated_at, 0) DESC, chart_id";

    /**
     * One page of the charts that are not deleted and may be {@code user}'s to open (null: every
     * one, for an admin), without their state, the newest first ({@code updated_at}, then by id),
     * after {@code after} (null: from the newest), at most {@code size}. The database is asked for
     * candidates only: a chart that is not private, or the user's own; the permissions then decide
     * exactly which of them the user sees. (The id breaks ties in the database's own order, as the
     * page after compares it; ids that differ only in case, which a database may compare as one, are
     * not made: about 95 random bits each.)
     */
    public List<ChartRecord> candidates(ChartUser user, After after, int size) throws Exception {
        List<Object> params = new ArrayList<>();
        StringBuilder where = new StringBuilder(NOT_DELETED);
        if (user != null) {
            // (Anything but exactly "private" may parse as shared; the exact check comes after.)
            where.append(" AND (visibility IS NULL OR visibility <> ?");
            params.add(Visibility.PRIVATE.key());
            if (user.authenticated()) {
                // (As the stars are read: an empty identity provider name is stored as NULL on Oracle.)
                where.append(user.source().isEmpty() ? " OR ((owner_source = ? OR owner_source IS NULL) AND owner_user = ?)"
                    : " OR (owner_source = ? AND owner_user = ?)");
                params.add(user.source());
                params.add(user.userName());
            }
            where.append(")");
        }
        if (after != null) {
            where.append(" AND (COALESCE(updated_at, 0) < ? OR (COALESCE(updated_at, 0) = ? AND chart_id > ?))");
            params.add(after.updatedAt());
            params.add(after.updatedAt());
            params.add(after.id());
        }
        String sql = "SELECT " + SUMMARY_COLUMNS + " FROM " + table + " WHERE " + where + NEWEST_FIRST;
        List<ChartRecord> out = new ArrayList<>();
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            // (A page at most, whatever the database's way of limiting rows: the driver stops there.)
            ps.setMaxRows(size);
            ps.setFetchSize(Math.min(size, 1000));
            for (int i = 0; i < params.size(); i++) {
                if (params.get(i) instanceof Long l) {
                    ps.setLong(i + 1, l);
                } else {
                    ps.setString(i + 1, (String) params.get(i));
                }
            }
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next() && out.size() < size) {
                    out.add(read(rs, false));
                }
            }
        }
        return out;
    }

    /** The charts of these ids, deleted ones too, without their state, in one read. */
    public List<ChartRecord> charts(java.util.Collection<String> ids) throws Exception {
        List<String> all = new ArrayList<>(new java.util.LinkedHashSet<>(ids));
        if (all.isEmpty()) {
            return List.of();
        }
        String sql = "SELECT " + SUMMARY_COLUMNS + " FROM " + table + " WHERE " + in("chart_id", all.size());
        List<ChartRecord> out = new ArrayList<>();
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            for (int i = 0; i < all.size(); i++) {
                ps.setString(i + 1, all.get(i));
            }
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    out.add(read(rs, false));
                }
            }
        }
        return out;
    }

    /** {@code column} is one of {@code n} values, in lists of at most 100: some databases take only so many in one IN. */
    private static String in(String column, int n) {
        StringBuilder out = new StringBuilder("(");
        for (int from = 0; from < n; from += 100) {
            int k = Math.min(n, from + 100) - from;
            out.append(from == 0 ? "" : " OR ").append(column).append(" IN (")
                .append(String.join(", ", java.util.Collections.nCopies(k, "?"))).append(")");
        }
        return out.append(")").toString();
    }

    /**
     * Writes the chart if its stored revision is still {@code expectedRevision} (so its owner,
     * visibility and roles are still the ones the write was allowed on), {@code check} passed right
     * before. Returns false when someone else changed or deleted it first.
     */
    public boolean update(ChartRecord r, long expectedRevision, Check check) throws Exception {
        String sql = "UPDATE " + table + " SET title = ?, folder = ?, visibility = ?, share_roles = ?, "
            + "chart_state = ?, updated_at = ?, updated_by = ?, revision = ? "
            + "WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED;
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            ps.setString(1, r.title());
            ps.setString(2, r.folder());
            ps.setString(3, r.visibility().key());
            ps.setString(4, rolesJson(r.shareRoles()));
            ps.setString(5, r.state());
            ps.setLong(6, r.updatedAt());
            ps.setString(7, r.updatedBy());
            ps.setLong(8, r.revision());
            ps.setString(9, r.id());
            ps.setLong(10, expectedRevision);
            check.run();
            return ps.executeUpdate() == 1;
        }
    }

    /**
     * Marks the chart deleted if its stored revision is still {@code expectedRevision}, {@code check}
     * passed right before. Its row stays, so a link to it says "removed". False when someone else
     * changed or deleted it first.
     */
    public boolean markDeleted(String id, long expectedRevision, long now, String by, Check check) throws Exception {
        String sql = "UPDATE " + table + " SET deleted_at = ?, updated_at = ?, updated_by = ? "
            + "WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED;
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            ps.setLong(1, now);
            ps.setLong(2, now);
            ps.setString(3, by);
            ps.setString(4, id);
            ps.setLong(5, expectedRevision);
            check.run();
            return ps.executeUpdate() == 1;
        }
    }

    /** A user's star on a chart, with when it was given. */
    public record Star(String chartId, long createdAt) {}

    /** The key of a user's star on a chart: one row per user and chart, whatever the lengths. */
    static String favouriteKey(String source, String user, String chartId) {
        try {
            java.security.MessageDigest d = java.security.MessageDigest.getInstance("SHA-256");
            for (String part : new String[] {source, user, chartId}) {
                byte[] b = (part == null ? "" : part).getBytes(java.nio.charset.StandardCharsets.UTF_8);
                // (The length first, so ("ab", "c") and ("a", "bc") never meet.)
                d.update(java.nio.ByteBuffer.allocate(4).putInt(b.length).array());
                d.update(b);
            }
            return java.util.HexFormat.of().formatHex(d.digest());
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    /** How a star went: stored, there already, or not stored because the chart moved on (see {@link #star}). */
    public enum Starred { STORED, ALREADY, MOVED }

    /**
     * Stars a chart for a user while the chart is still the one the star was allowed on: its stored
     * revision {@code revision} and not deleted, held by the statement itself (the row is written
     * only from that chart row), {@code check} passed right before. {@link Starred#MOVED} when the
     * chart was changed or deleted meanwhile: nothing was written, it is read and allowed again.
     */
    public Starred star(String source, String user, String chartId, long revision, long now, Check check)
            throws Exception {
        String key = favouriteKey(source, user, chartId);
        try (Connection c = openFavourites()) {
            if (starred(c, key)) {
                return Starred.ALREADY;
            }
            try (PreparedStatement ps = prepare(c, "INSERT INTO " + favouriteTable
                    + " (favourite_id, user_source, user_name, chart_id, created_at) SELECT ?, ?, ?, chart_id, ? FROM "
                    + table + " WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED)) {
                ps.setString(1, key);
                ps.setString(2, source);
                ps.setString(3, user);
                ps.setLong(4, now);
                ps.setString(5, chartId);
                ps.setLong(6, revision);
                check.run();
                return ps.executeUpdate() == 1 ? Starred.STORED : Starred.MOVED;
            } catch (SQLException e) {
                // Starred at the same moment from another session: one row is all it takes.
                if (starred(c, key)) {
                    return Starred.ALREADY;
                }
                throw e;
            }
        }
    }

    /** Takes a user's star off a chart, {@code check} passed right before; true when there was one. */
    public boolean unstar(String source, String user, String chartId, Check check) throws Exception {
        try (Connection c = openFavourites(); PreparedStatement ps = prepare(c,
                "DELETE FROM " + favouriteTable + " WHERE favourite_id = ?")) {
            ps.setString(1, favouriteKey(source, user, chartId));
            check.run();
            return ps.executeUpdate() > 0;
        }
    }

    public boolean isStarred(String source, String user, String chartId) throws Exception {
        try (Connection c = openFavourites()) {
            return starred(c, favouriteKey(source, user, chartId));
        }
    }

    private boolean starred(Connection c, String key) throws SQLException {
        try (PreparedStatement ps = prepare(c, "SELECT 1 FROM " + favouriteTable + " WHERE favourite_id = ?")) {
            ps.setString(1, key);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    /**
     * A user's stars, the newest first. The database may compare text without case (SQL
     * Server's and MySQL's usual collations), so it is asked for candidates and the user is
     * matched here exactly, as chart owners are: "Alice" never sees the stars of "alice". An
     * empty identity provider name is stored as NULL on Oracle, which no {@code = ''} finds: for
     * that user NULL is asked for too.
     */
    public List<Star> stars(String source, String user) throws Exception {
        boolean noSource = source == null || source.isEmpty();
        String sql = "SELECT chart_id, created_at, user_source, user_name FROM " + favouriteTable
            + " WHERE " + (noSource ? "(user_source = ? OR user_source IS NULL)" : "user_source = ?")
            + " AND user_name = ? ORDER BY created_at DESC";
        List<Star> out = new ArrayList<>();
        try (Connection c = openFavourites(); PreparedStatement ps = prepare(c, sql)) {
            ps.setString(1, noSource ? "" : source);
            ps.setString(2, user);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    if (samePrincipal(source, user, rs.getString(3), rs.getString(4))) {
                        out.add(new Star(rs.getString(1), rs.getLong(2)));
                    }
                }
            }
        }
        return out;
    }

    /** Whether a stored user is this one, exactly (an empty source may come back as NULL, as on Oracle). */
    static boolean samePrincipal(String source, String user, String storedSource, String storedUser) {
        return java.util.Objects.equals(source == null ? "" : source, storedSource == null ? "" : storedSource)
            && java.util.Objects.equals(user, storedUser);
    }

    /** How many users starred each of these charts that has a star. */
    public java.util.Map<String, Integer> starCounts(java.util.Collection<String> chartIds) throws Exception {
        List<String> all = new ArrayList<>(new java.util.LinkedHashSet<>(chartIds));
        java.util.Map<String, Integer> out = new java.util.HashMap<>();
        // (In statements of at most 1,000 ids: a database takes only so many parameters in one.)
        for (int from = 0; from < all.size(); from += 1000) {
            List<String> part = all.subList(from, Math.min(all.size(), from + 1000));
            String sql = "SELECT chart_id, COUNT(*) FROM " + favouriteTable + " WHERE " + in("chart_id", part.size())
                + " GROUP BY chart_id";
            try (Connection c = openFavourites(); PreparedStatement ps = prepare(c, sql)) {
                for (int i = 0; i < part.size(); i++) {
                    ps.setString(i + 1, part.get(i));
                }
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        out.put(rs.getString(1), rs.getInt(2));
                    }
                }
            }
        }
        return out;
    }

    /** How many users starred a chart. */
    public int starCount(String chartId) throws Exception {
        try (Connection c = openFavourites(); PreparedStatement ps = prepare(c, 
                "SELECT COUNT(*) FROM " + favouriteTable + " WHERE chart_id = ?")) {
            ps.setString(1, chartId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getInt(1) : 0;
            }
        }
    }

    private static ChartRecord read(ResultSet rs, boolean withState) throws SQLException {
        return new ChartRecord(
            rs.getString("chart_id"),
            rs.getString("owner_source"),
            rs.getString("owner_user"),
            rs.getString("owner_name"),
            rs.getString("title"),
            rs.getString("folder"),
            Visibility.parse(rs.getString("visibility")),
            parseRoles(rs.getString("share_roles")),
            withState ? rs.getString("chart_state") : null,
            rs.getLong("created_at"),
            rs.getLong("updated_at"),
            rs.getString("updated_by"),
            rs.getLong("revision"),
            rs.getLong("deleted_at"));
    }

    static String rolesJson(List<String> roles) {
        JsonArray a = new JsonArray();
        roles.forEach(a::add);
        return a.toString();
    }

    static List<String> parseRoles(String json) {
        List<String> out = new ArrayList<>();
        if (json == null || json.isBlank()) {
            return out;
        }
        try {
            JsonElement e = JsonParser.parseString(json);
            if (e.isJsonArray()) {
                for (JsonElement r : e.getAsJsonArray()) {
                    if (r.isJsonPrimitive()) {
                        out.add(r.getAsString());
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // A damaged roles column shares with nobody: the safe side.
        }
        return out;
    }
}
