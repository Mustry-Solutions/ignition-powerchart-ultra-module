package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;

/**
 * Saved charts and their favourites in one configuration's database, through plain JDBC with
 * bound parameters. The only text in the SQL that does not come from this class is the table name,
 * made of a {@link TablePrefix validated prefix}. Tables are created or extended on first use, and
 * the chart table claimed for the store's configuration on every use ({@link TableClaims}).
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
        + "visibility, share_roles, created_at, updated_at, updated_by, revision, deleted_at, tags";

    /** Rows from before a column existed hold NULL there: such a row is not deleted. */
    private static final String NOT_DELETED = "(deleted_at = 0 OR deleted_at IS NULL)";

    private final String prefix;
    private final String table;
    private final ConnectionSource connections;
    private final SchemaInstaller installer;
    private final String favouriteTable;
    private final String viewTable;
    private final String owner;
    private final String ownerKey;
    private final TableClaims.Owners otherExists;
    private volatile boolean schemaReady;
    /**
     * The favourite table and the table of chart opens: saved charts work without either, and only
     * favourites or usage counts say they are unavailable ({@link SideTable}).
     */
    private final SideTable favourites;
    private final SideTable views;
    /** The time a side table's retry is judged by, and opens are counted from; a test sets its own ({@link #clock}). */
    private volatile LongSupplier clock = System::currentTimeMillis;

    /** How long a side table (favourites, chart opens) that could not be created waits before a use tries again. */
    static final long SIDE_TABLE_RETRY_MILLIS = 60_000;

    /**
     * When the table of chart opens started counting (epoch ms), as its marker row holds it
     * ({@link #COUNTING_SINCE}); 0 until it was read.
     */
    private volatile long countingSince;
    /** Whether the index of the opens table could not be made, logged once. */
    private volatile boolean indexProblemLogged;

    /**
     * The {@code view_id} of the one row of the opens table that is no open: its {@code last_at} is when
     * the table started counting, written once when it is first used, its {@code chart_id} NULL so no
     * count of a chart takes it.
     */
    static final String COUNTING_SINCE = "counting-since";

    /**
     * A store for the configuration {@code owner} whose key is {@code ownerKey} (its resource's
     * {@code uuid}; null when it has none yet): before first use, and on every use, its table is
     * claimed for it under that key (see {@link TableClaims#claim}), so it is never used while another
     * configuration owns it, and the claim stays its own when it is renamed. (A store without an
     * owner claims nothing.)
     */
    public ChartStore(String tablePrefix, ConnectionSource connections, SchemaInstaller installer, String owner,
            String ownerKey, TableClaims.Owners otherExists) {
        this.owner = owner;
        this.ownerKey = ownerKey;
        this.otherExists = otherExists;
        this.prefix = tablePrefix;
        this.table = StoreSchema.chartTable(tablePrefix);
        this.favouriteTable = StoreSchema.favouriteTable(tablePrefix);
        this.viewTable = StoreSchema.viewTable(tablePrefix);
        this.connections = connections;
        this.installer = installer;
        this.favourites = new SideTable(favouriteTable, StoreSchema.FAVOURITE_COLUMNS, "Favourites");
        this.views = new SideTable(viewTable, StoreSchema.VIEW_COLUMNS, "Usage counts", this::prepareViews);
    }

    public String table() {
        return table;
    }

    public String favouriteTable() {
        return favouriteTable;
    }

    public String viewTable() {
        return viewTable;
    }

    /**
     * Creates or extends the tables now; also runs before the first query. The chart and owner
     * tables must be there; a favourite table that cannot be created leaves saved charts
     * working and is told by {@link #favouriteProblem()}. Returns the claim as its owner row holds
     * it once claimed, read again on the same connection (a claim whose update failed is told as it
     * stayed); empty when there is none.
     */
    public synchronized Optional<TableClaims.Claim> ensureSchema() throws Exception {
        try (Connection c = connections.open()) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            installer.ensure(c, table, StoreSchema.CHART_COLUMNS, upper);
            TableClaims.upgradedClaim(c, installer, prefix, owner, ownerKey, otherExists::names, true);
            favourites.ensure(c, upper);
            views.ensure(c, upper);
            if (owner != null) {
                // Ready only once the table is this configuration's: a store first used after
                // a database outage claims it then, not never.
                TableClaims.claim(c, prefix, owner, ownerKey, otherExists);
            }
            schemaReady = true;
            return TableClaims.claimOf(c, prefix);
        }
    }

    /**
     * Creates or extends the tables unless another use did while this one waited for the lock: uses
     * that start together set them up once. ({@link #ensureSchema} itself always does, for Test
     * Connection.)
     */
    private synchronized void ensureReady() throws Exception {
        if (!schemaReady) {
            ensureSchema();
        }
    }

    /** What is made in a side table once it is there (an index, a row); it throws when the table cannot be used. */
    @FunctionalInterface
    private interface Prepare {
        void run(Connection c, boolean upper) throws Exception;
    }

    /**
     * A table beside the chart table that saved charts work without (the favourites, the chart
     * opens): one that could not be created is told by its {@link #problem} and tried again once
     * {@link #SIDE_TABLE_RETRY_MILLIS} have passed. Each is made the first time the store's tables are
     * checked (on the first use of the store, or Test Connection), and such a retry on a later use.
     */
    private final class SideTable {
        private final String name;
        private final List<StoreSchema.Column> columns;
        /** What the table holds, as a user is told it is unavailable ("Favourites"). */
        private final String what;
        private final Prepare prepare;
        /** Why the table is not there (it could not be created), null when it is. */
        private volatile String problem;
        private volatile long checkedAt;

        SideTable(String name, List<StoreSchema.Column> columns, String what) {
            this(name, columns, what, (c, upper) -> { });
        }

        SideTable(String name, List<StoreSchema.Column> columns, String what, Prepare prepare) {
            this.name = name;
            this.columns = columns;
            this.what = what;
            this.prepare = prepare;
        }

        void ensure(Connection c, boolean upper) {
            try {
                installer.ensure(c, name, columns, upper);
                prepare.run(c, upper);
                problem = null;
            } catch (Exception e) {
                problem = Errors.logged(log, "the table " + name + " could not be created", e);
            }
            checkedAt = clock.getAsLong();
        }

        private boolean retryDue() {
            return clock.getAsLong() - checkedAt > SIDE_TABLE_RETRY_MILLIS;
        }

        /**
         * A connection for the table, or why it is unavailable. A table that could not be created is
         * tried again once {@link #SIDE_TABLE_RETRY_MILLIS} have passed: the store's lock taken first
         * and then a connection of its own, the order {@link #ensureSchema} takes them in, so no use
         * holds a connection from the pool while it waits for the lock; under the lock the interval is
         * asked again, so uses that waited together try once.
         */
        Connection open() throws Exception {
            if (!schemaReady) {
                ensureReady();
            }
            if (problem != null && retryDue()) {
                synchronized (ChartStore.this) {
                    if (problem != null && retryDue()) {
                        try (Connection c = connections.open()) {
                            ensure(c, c.getMetaData().storesUpperCaseIdentifiers());
                        }
                    }
                }
            }
            String p = problem;
            if (p != null) {
                throw new ChartException(ChartException.Code.STORAGE, what + " are unavailable: " + p);
            }
            return ChartStore.this.open();
        }
    }

    /** Why favourites are unavailable (their table could not be created), null when they work. */
    public String favouriteProblem() {
        return favourites.problem;
    }

    /** Why usage counts are unavailable (their table could not be created), null when they work. */
    public String viewProblem() {
        return views.problem;
    }

    private Connection openFavourites() throws Exception {
        return favourites.open();
    }

    void clock(LongSupplier clock) {
        this.clock = clock;
    }

    /** Longest a statement on the chart database may run (s): a database that hangs fails instead. */
    static final int QUERY_TIMEOUT_S = 30;

    /** A statement that gives up after {@link #QUERY_TIMEOUT_S}. */
    static PreparedStatement prepare(Connection c, String sql) throws SQLException {
        return prepare(c, sql, QUERY_TIMEOUT_S);
    }

    /** A statement that gives up after {@code seconds}, at least one and at most {@link #QUERY_TIMEOUT_S}. */
    static PreparedStatement prepare(Connection c, String sql, int seconds) throws SQLException {
        PreparedStatement ps = c.prepareStatement(sql);
        try {
            ps.setQueryTimeout(Math.max(1, Math.min(seconds, QUERY_TIMEOUT_S)));
        } catch (SQLException e) {
            // (A driver without query timeouts: the statement runs as before.)
        }
        return ps;
    }

    private Connection open() throws Exception {
        if (!schemaReady) {
            ensureReady();
        }
        Connection c = connections.open();
        if (owner != null) {
            // On the connection this operation uses: an Ignition connection can be pointed
            // at another database, where the table may belong to someone else.
            try {
                TableClaims.claim(c, prefix, owner, ownerKey, otherExists);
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

    /**
     * The connection and statements of one write, closed in the reverse order they were made. Once
     * its statement has succeeded ({@link #made}), a failure closing them is logged under a reference
     * and never thrown: the write was committed (the pool's connections commit each statement), so
     * the request must not say it failed, or a Save a copy asked again stores a second chart.
     */
    private final class Writing implements AutoCloseable {
        private final Connection c;
        private final List<PreparedStatement> statements = new ArrayList<>();
        private boolean made;

        Writing() throws Exception {
            this(ChartStore.this.open());
        }

        Writing(Connection c) {
            this.c = c;
        }

        Connection connection() {
            return c;
        }

        PreparedStatement prepare(String sql) throws SQLException {
            PreparedStatement ps = ChartStore.prepare(c, sql);
            statements.add(ps);
            return ps;
        }

        /** The statement succeeded: {@code then} runs at once, before anything is closed. */
        void made(Runnable then) {
            made = true;
            then.run();
        }

        @Override
        public void close() throws SQLException {
            SQLException failed = null;
            for (int i = statements.size() - 1; i >= -1; i--) {
                try {
                    if (i >= 0) {
                        statements.get(i).close();
                    } else {
                        c.close();
                    }
                } catch (SQLException e) {
                    if (failed == null) {
                        failed = e;
                    } else {
                        failed.addSuppressed(e);
                    }
                }
            }
            if (failed == null) {
                return;
            }
            if (!made) {
                throw failed;
            }
            Errors.logged(log, "A chart write was made, but closing its statement or connection failed afterwards",
                failed);
        }
    }

    /** Stores a new chart, {@code check} passed right before, {@code made} run the moment it is stored. */
    public void insert(ChartRecord r, Check check, Runnable made) throws Exception {
        String sql = "INSERT INTO " + table + " (chart_id, owner_source, owner_user, owner_name, title, folder, "
            + "visibility, share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at, tags) "
            + "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
        try (Writing w = new Writing()) {
            PreparedStatement ps = w.prepare(sql);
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
            ps.setString(15, ChartTags.json(r.tags()));
            check.run();
            ps.executeUpdate();
            w.made(made);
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
        return candidates(user, after, size, Long.MIN_VALUE);
    }

    /** As above, of the charts saved after {@code savedAfter} only (epoch milliseconds; Long.MIN_VALUE: all). */
    public List<ChartRecord> candidates(ChartUser user, After after, int size, long savedAfter) throws Exception {
        List<Object> params = new ArrayList<>();
        StringBuilder where = new StringBuilder(NOT_DELETED);
        if (savedAfter != Long.MIN_VALUE) {
            where.append(" AND COALESCE(updated_at, 0) > ?");
            params.add(savedAfter);
        }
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

    /**
     * Most ids one statement binds: well under the fewest parameters a database takes in one
     * (SQL Server's 2,100), so a list of thousands of charts is read in a few statements.
     */
    static final int MAX_IDS = 1_000;

    /**
     * The charts of these ids, deleted ones too, without their state: each read once, in statements
     * of at most {@link #MAX_IDS} ids, {@code beforeBatch} run before each (it throws to stop the
     * read there).
     */
    public List<ChartRecord> charts(Collection<String> ids, Check beforeBatch) throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(ids));
        List<ChartRecord> out = new ArrayList<>();
        if (all.isEmpty()) {
            return out;
        }
        try (Connection c = open()) {
            for (List<String> part : batches(all)) {
                beforeBatch.run();
                String sql = "SELECT " + SUMMARY_COLUMNS + " FROM " + table + " WHERE " + in("chart_id", part.size());
                try (PreparedStatement ps = prepare(c, sql)) {
                    for (int i = 0; i < part.size(); i++) {
                        ps.setString(i + 1, part.get(i));
                    }
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            out.add(read(rs, false));
                        }
                    }
                }
            }
        }
        return out;
    }

    /** These ids in parts of at most {@link #MAX_IDS}. */
    private static List<List<String>> batches(List<String> all) {
        List<List<String>> out = new ArrayList<>();
        for (int from = 0; from < all.size(); from += MAX_IDS) {
            out.add(all.subList(from, Math.min(all.size(), from + MAX_IDS)));
        }
        return out;
    }

    /** {@code column} is one of {@code n} values, in lists of at most 100: some databases take only so many in one IN. */
    private static String in(String column, int n) {
        StringBuilder out = new StringBuilder("(");
        for (int from = 0; from < n; from += 100) {
            int k = Math.min(n, from + 100) - from;
            out.append(from == 0 ? "" : " OR ").append(column).append(" IN (")
                .append(String.join(", ", Collections.nCopies(k, "?"))).append(")");
        }
        return out.append(")").toString();
    }

    /**
     * Writes the chart if its stored revision is still {@code expectedRevision} (so its owner,
     * visibility and roles are still the ones the write was allowed on), {@code check} passed right
     * before, {@code made} run the moment it is written. Returns false when someone else changed or
     * deleted it first.
     */
    public boolean update(ChartRecord r, long expectedRevision, Check check, Runnable made) throws Exception {
        // (The folder of a chart from before tags stays as stored: its tags are written instead.)
        String sql = "UPDATE " + table + " SET title = ?, tags = ?, visibility = ?, share_roles = ?, "
            + "chart_state = ?, updated_at = ?, updated_by = ?, revision = ? "
            + "WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED;
        try (Writing w = new Writing()) {
            PreparedStatement ps = w.prepare(sql);
            ps.setString(1, r.title());
            ps.setString(2, ChartTags.json(r.tags()));
            ps.setString(3, r.visibility().key());
            ps.setString(4, rolesJson(r.shareRoles()));
            ps.setString(5, r.state());
            ps.setLong(6, r.updatedAt());
            ps.setString(7, r.updatedBy());
            ps.setLong(8, r.revision());
            ps.setString(9, r.id());
            ps.setLong(10, expectedRevision);
            check.run();
            return written(w, ps.executeUpdate() == 1, made);
        }
    }

    /** Whether the write was made, {@code made} run at once when it was. */
    private static boolean written(Writing w, boolean done, Runnable made) {
        if (done) {
            w.made(made);
        }
        return done;
    }

    /**
     * Marks the chart deleted if its stored revision is still {@code expectedRevision}, {@code check}
     * passed right before. Its row stays, so a link to it says "removed". False when someone else
     * changed or deleted it first. {@code made} runs the moment it is deleted.
     */
    public boolean markDeleted(String id, long expectedRevision, long now, String by, Check check, Runnable made)
            throws Exception {
        String sql = "UPDATE " + table + " SET deleted_at = ?, updated_at = ?, updated_by = ? "
            + "WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED;
        try (Writing w = new Writing()) {
            PreparedStatement ps = w.prepare(sql);
            ps.setLong(1, now);
            ps.setLong(2, now);
            ps.setString(3, by);
            ps.setString(4, id);
            ps.setLong(5, expectedRevision);
            check.run();
            return written(w, ps.executeUpdate() == 1, made);
        }
    }

    /** A user's star on a chart, with when it was given. */
    public record Star(String chartId, long createdAt) {}

    /** The key of a user's star on a chart: one row per user and chart, whatever the lengths. */
    static String favouriteKey(String source, String user, String chartId) {
        return key(source, user, chartId);
    }

    /** A SHA-256 of these parts, in hex, each part's length before it. */
    static String key(String... parts) {
        try {
            MessageDigest d = MessageDigest.getInstance("SHA-256");
            for (String part : parts) {
                byte[] b = (part == null ? "" : part).getBytes(StandardCharsets.UTF_8);
                // (The length first, so ("ab", "c") and ("a", "bc") never meet.)
                d.update(ByteBuffer.allocate(4).putInt(b.length).array());
                d.update(b);
            }
            return HexFormat.of().formatHex(d.digest());
        } catch (NoSuchAlgorithmException e) {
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
     * {@code made} runs the moment the star is there (stored, or there already).
     */
    public Starred star(String source, String user, String chartId, long revision, long now, Check check,
            Runnable made) throws Exception {
        String key = favouriteKey(source, user, chartId);
        try (Writing w = new Writing(openFavourites())) {
            Connection c = w.connection();
            if (starred(c, key)) {
                w.made(made);
                return Starred.ALREADY;
            }
            PreparedStatement ps = w.prepare("INSERT INTO " + favouriteTable
                + " (favourite_id, user_source, user_name, chart_id, created_at) SELECT ?, ?, ?, chart_id, ? FROM "
                + table + " WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED);
            ps.setString(1, key);
            ps.setString(2, source);
            ps.setString(3, user);
            ps.setLong(4, now);
            ps.setString(5, chartId);
            ps.setLong(6, revision);
            check.run();
            try {
                return written(w, ps.executeUpdate() == 1, made) ? Starred.STORED : Starred.MOVED;
            } catch (SQLException e) {
                // Starred at the same moment from another session: one row is all it takes.
                if (starred(c, key)) {
                    w.made(made);
                    return Starred.ALREADY;
                }
                throw e;
            }
        }
    }

    /**
     * Takes a user's star off a chart, {@code check} passed right before, {@code made} run the moment
     * it is off; true when there was one.
     */
    public boolean unstar(String source, String user, String chartId, Check check, Runnable made) throws Exception {
        try (Writing w = new Writing(openFavourites())) {
            PreparedStatement ps = w.prepare("DELETE FROM " + favouriteTable + " WHERE favourite_id = ?");
            ps.setString(1, favouriteKey(source, user, chartId));
            check.run();
            boolean had = ps.executeUpdate() > 0;
            w.made(made);
            return had;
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
        return Objects.equals(source == null ? "" : source, storedSource == null ? "" : storedSource)
            && Objects.equals(user, storedUser);
    }

    /**
     * How many users starred each of these charts that has a star, in statements of at most
     * {@link #MAX_IDS} ids, {@code beforeBatch} run before each (it throws to stop the read there).
     */
    public Map<String, Integer> starCounts(Collection<String> chartIds, Check beforeBatch) throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(chartIds));
        Map<String, Integer> out = new HashMap<>();
        if (all.isEmpty()) {
            return out;
        }
        try (Connection c = openFavourites()) {
            for (List<String> part : batches(all)) {
                beforeBatch.run();
                String sql = "SELECT chart_id, COUNT(*) FROM " + favouriteTable + " WHERE " + in("chart_id", part.size())
                    + " GROUP BY chart_id";
                try (PreparedStatement ps = prepare(c, sql)) {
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

    // ----- usage -----

    /** The name of the index of the opens table by chart and day, for a (validated) prefix. */
    static String viewIndex(String prefix) {
        return (TablePrefix.require(prefix) + "view_day").toLowerCase(Locale.ROOT);
    }

    /**
     * What the opens table needs once it is there: its index by chart and day ({@link #ensureIndex}; one
     * that cannot be made is logged once, and the counts work without it, only slower), and its marker
     * of when counting started ({@link #COUNTING_SINCE}), written now when it has none, read into
     * {@link #countingSince}.
     */
    private void prepareViews(Connection c, boolean upper) throws SQLException {
        try {
            ensureIndex(c, StoreSchema.cased(viewTable, upper), StoreSchema.cased(viewIndex(prefix), upper),
                "chart_id, view_day");
        } catch (SQLException e) {
            if (!indexProblemLogged) {
                indexProblemLogged = true;
                log.warnf("The index %s of the table %s could not be made, so usage counts read more of it: %s",
                    viewIndex(prefix), viewTable, e.toString());
            }
        }
        countingSince = countingSince(c);
    }

    /**
     * The index {@code index} on {@code columns} of {@code table}, made unless the database lists one of
     * that name for the table already (ignoring case); a failure to make it that leaves one of that name
     * there (made meanwhile) is no failure. Plain SQL every database takes, so the tables stay as
     * {@code DBTableSchema} made them and only this is added.
     */
    static void ensureIndex(Connection c, String table, String index, String columns) throws SQLException {
        if (hasIndex(c, table, index)) {
            return;
        }
        try (Statement st = c.createStatement()) {
            st.execute("CREATE INDEX " + index + " ON " + table + " (" + columns + ")");
        } catch (SQLException e) {
            if (!hasIndex(c, table, index)) {
                throw e;
            }
        }
    }

    private static boolean hasIndex(Connection c, String table, String index) throws SQLException {
        String schema;
        try {
            schema = c.getSchema();
        } catch (SQLException | AbstractMethodError e) {
            schema = null;
        }
        try (ResultSet rs = c.getMetaData().getIndexInfo(null, schema, table, false, true)) {
            while (rs.next()) {
                if (index.equalsIgnoreCase(rs.getString("INDEX_NAME"))) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * When the opens table started counting, as its marker row holds it; a table without one gets it now,
     * at its earliest open counted (from before the marker) or else now. Rows written at the same moment
     * from another gateway: the one stored is read.
     */
    private long countingSince(Connection c) throws SQLException {
        Long since = markedSince(c);
        if (since != null) {
            return since;
        }
        long first = clock.getAsLong();
        try (PreparedStatement ps = prepare(c, "SELECT MIN(last_at) FROM " + viewTable + " WHERE chart_id IS NOT NULL");
                ResultSet rs = ps.executeQuery()) {
            if (rs.next()) {
                long earliest = rs.getLong(1);
                if (!rs.wasNull() && earliest > 0 && earliest < first) {
                    first = earliest;
                }
            }
        }
        try (PreparedStatement ps = prepare(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, NULL, 0, ?)")) {
            long day = ChartUsage.dayOf(first);
            ps.setString(1, COUNTING_SINCE);
            ps.setLong(2, day);
            ps.setLong(3, ChartUsage.weekOf(day));
            ps.setLong(4, first);
            ps.executeUpdate();
        } catch (SQLException e) {
            Long stored = markedSince(c);
            if (stored == null) {
                throw e;
            }
            return stored;
        }
        return first;
    }

    private Long markedSince(Connection c) throws SQLException {
        try (PreparedStatement ps = prepare(c, "SELECT last_at FROM " + viewTable + " WHERE view_id = ?")) {
            ps.setString(1, COUNTING_SINCE);
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    long at = rs.getLong(1);
                    return rs.wasNull() ? null : at;
                }
            }
        }
        return null;
    }

    /**
     * When this chart table started counting opens (epoch ms): before it, nothing says whether a chart
     * was opened. Read when the table is made or checked; throws why usage counts are unavailable.
     */
    public long countingSince() throws Exception {
        long since = countingSince;
        if (since > 0) {
            return since;
        }
        try (Connection c = views.open()) {
            // (Its table was there before this store read it: read, or marked, now.)
            since = countingSince(c);
            countingSince = since;
            return since;
        }
    }

    /**
     * What {@link ChartViews} keeps the day it last pruned this table's opens under: the configuration
     * that owns it (its key, else its name) and the table, the same for a configuration made again.
     */
    public String usageTable() {
        return (ownerKey != null ? ownerKey : owner == null ? "" : owner) + "|" + viewTable;
    }

    /**
     * Counts one open of a chart by a viewer ({@link ChartViews#viewerOf}) at {@code at}: its row for
     * that UTC day and viewer gets one more, or is made with one. Best effort: a failure is thrown to
     * the caller, which only logs it.
     */
    public void countOpen(String chartId, String viewer, long at) throws Exception {
        long day = ChartUsage.dayOf(at);
        String id = key(chartId, Long.toString(day), viewer);
        try (Connection c = views.open()) {
            if (addOpen(c, id, at)) {
                return;
            }
            try (PreparedStatement ps = prepare(c, "INSERT INTO " + viewTable
                    + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, ?, ?, ?, ?, 1, ?)")) {
                ps.setString(1, id);
                ps.setString(2, chartId);
                ps.setLong(3, day);
                ps.setLong(4, ChartUsage.weekOf(day));
                ps.setString(5, viewer);
                ps.setLong(6, at);
                ps.executeUpdate();
            } catch (SQLException e) {
                // (Counted at the same moment from another gateway thread: the row is there now.)
                if (!addOpen(c, id, at)) {
                    throw e;
                }
            }
        }
    }

    private boolean addOpen(Connection c, String id, long at) throws SQLException {
        // (The latest of the opens: one counted late never moves it back.)
        try (PreparedStatement ps = prepare(c, "UPDATE " + viewTable
                + " SET opens = COALESCE(opens, 0) + 1, last_at = CASE WHEN last_at IS NULL OR last_at < ? THEN ? "
                + "ELSE last_at END WHERE view_id = ?")) {
            ps.setLong(1, at);
            ps.setLong(2, at);
            ps.setString(3, id);
            return ps.executeUpdate() > 0;
        }
    }

    /** Removes the counted opens of the days before {@code firstDay}, never the marker; how many rows went. */
    public int pruneOpens(long firstDay) throws Exception {
        try (Connection c = views.open();
                PreparedStatement ps = prepare(c, "DELETE FROM " + viewTable
                    + " WHERE view_day < ? AND chart_id IS NOT NULL")) {
            ps.setLong(1, firstDay);
            return ps.executeUpdate();
        }
    }

    /**
     * Of each of these charts that was opened: its opens and distinct viewers from {@code firstDay}
     * on, and when it was last opened (any day kept), in statements of at most {@link #MAX_IDS} ids,
     * {@code beforeBatch} run before each (it throws to stop the read there), each statement given up
     * after {@code timeoutS} seconds.
     */
    public Map<String, ChartUsage.Counts> openCounts(Collection<String> chartIds, long firstDay, Check beforeBatch,
            IntSupplier timeoutS) throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(chartIds));
        Map<String, ChartUsage.Counts> out = new HashMap<>();
        if (all.isEmpty()) {
            return out;
        }
        try (Connection c = views.open()) {
            for (List<String> part : batches(all)) {
                beforeBatch.run();
                // (The day a number of ours, written in: a batch binds its ids only, at most MAX_IDS.)
                String sql = "SELECT chart_id, SUM(CASE WHEN view_day >= " + firstDay + " THEN opens ELSE 0 END), "
                    + "COUNT(DISTINCT CASE WHEN view_day >= " + firstDay + " THEN viewer END), MAX(last_at) FROM "
                    + viewTable + " WHERE " + in("chart_id", part.size()) + " GROUP BY chart_id";
                try (PreparedStatement ps = prepare(c, sql, timeoutS.getAsInt())) {
                    for (int i = 0; i < part.size(); i++) {
                        ps.setString(i + 1, part.get(i));
                    }
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            out.put(rs.getString(1), new ChartUsage.Counts(rs.getLong(2), rs.getLong(3), rs.getLong(4)));
                        }
                    }
                }
            }
        }
        return out;
    }

    /**
     * A chart's opens per week from {@code firstWeek} on (each week's opens and distinct viewers),
     * and over those weeks together, with when it was last opened (any day kept); {@code between} run
     * before the second statement.
     */
    public ChartUsage.Report weeklyOpens(String chartId, long firstWeek, long now, Check between) throws Exception {
        Map<Long, ChartUsage.Counts> byWeek = new HashMap<>();
        ChartUsage.Counts total;
        try (Connection c = views.open()) {
            try (PreparedStatement ps = prepare(c, "SELECT view_week, SUM(opens), COUNT(DISTINCT viewer) FROM "
                    + viewTable + " WHERE chart_id = ? AND view_week >= ? GROUP BY view_week")) {
                ps.setString(1, chartId);
                ps.setLong(2, firstWeek);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        byWeek.put(rs.getLong(1), new ChartUsage.Counts(rs.getLong(2), rs.getLong(3), 0));
                    }
                }
            }
            between.run();
            try (PreparedStatement ps = prepare(c, "SELECT SUM(CASE WHEN view_week >= ? THEN opens ELSE 0 END), "
                    + "COUNT(DISTINCT CASE WHEN view_week >= ? THEN viewer END), MAX(last_at) FROM " + viewTable
                    + " WHERE chart_id = ?")) {
                ps.setLong(1, firstWeek);
                ps.setLong(2, firstWeek);
                ps.setString(3, chartId);
                try (ResultSet rs = ps.executeQuery()) {
                    total = rs.next() ? new ChartUsage.Counts(rs.getLong(1), rs.getLong(2), rs.getLong(3))
                        : ChartUsage.Counts.NONE;
                }
            }
        }
        return new ChartUsage.Report(ChartUsage.weeks(byWeek, now), total);
    }

    /** A chart nobody opened lately ({@link #unused}), with when it was last opened (0: not in the days kept). */
    public record UnusedChart(ChartRecord chart, long lastOpened) {}

    /**
     * The charts, not deleted, made before {@code since} (epoch ms) that nobody opened since then:
     * least recently opened first (those not opened in the days kept first), then the oldest made,
     * then by id; at most {@code limit}. One statement: each chart's recent opens looked up by the
     * index of chart and day.
     */
    public List<UnusedChart> unused(long since, int limit) throws Exception {
        String sql = "SELECT * FROM (SELECT " + SUMMARY_COLUMNS + ", (SELECT MAX(v.last_at) FROM " + viewTable
            + " v WHERE v.chart_id = c.chart_id) AS last_open FROM " + table + " c WHERE " + NOT_DELETED
            + " AND COALESCE(created_at, 0) < ? AND NOT EXISTS (SELECT 1 FROM " + viewTable
            + " v WHERE v.chart_id = c.chart_id AND v.view_day >= ? AND v.last_at >= ?)) u "
            + "ORDER BY CASE WHEN last_open IS NULL THEN 0 ELSE 1 END, last_open, created_at, chart_id";
        List<UnusedChart> out = new ArrayList<>();
        try (Connection c = views.open(); PreparedStatement ps = prepare(c, sql)) {
            ps.setMaxRows(limit);
            ps.setFetchSize(Math.min(limit, 1000));
            ps.setLong(1, since);
            ps.setLong(2, ChartUsage.dayOf(since));
            ps.setLong(3, since);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next() && out.size() < limit) {
                    ChartRecord r = read(rs, false);
                    long last = rs.getLong("last_open");
                    out.add(new UnusedChart(r, rs.wasNull() ? 0 : last));
                }
            }
        }
        return out;
    }

    private static ChartRecord read(ResultSet rs, boolean withState) throws SQLException {
        String folder = rs.getString("folder");
        return new ChartRecord(
            rs.getString("chart_id"),
            rs.getString("owner_source"),
            rs.getString("owner_user"),
            rs.getString("owner_name"),
            rs.getString("title"),
            folder,
            ChartTags.of(rs.getString("tags"), folder),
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
