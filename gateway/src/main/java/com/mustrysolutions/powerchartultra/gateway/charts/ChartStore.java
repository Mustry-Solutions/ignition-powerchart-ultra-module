package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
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
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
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

    static final String SUMMARY_COLUMNS = "chart_id, owner_source, owner_user, owner_name, title, folder, "
        + "visibility, share_roles, created_at, updated_at, updated_by, revision, deleted_at, tags";

    /** Rows from before a column existed hold NULL there: such a row is not deleted. */
    static final String NOT_DELETED = "(deleted_at = 0 OR deleted_at IS NULL)";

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
    /** The opens of its charts ({@link ChartOpens}), through {@link #views}. */
    private final ChartOpens opens;
    /** The time a side table's retry is judged by, and opens are counted from; a test sets its own ({@link #clock}). */
    private volatile LongSupplier clock = System::currentTimeMillis;

    /** How long a side table (favourites, chart opens) that could not be created waits before a use tries again. */
    static final long SIDE_TABLE_RETRY_MILLIS = 60_000;

    /**
     * A store for the configuration {@code owner} whose key is {@code ownerKey} (its resource's
     * {@code uuid}; null when it has none yet): before first use, and on every use, its table is
     * claimed for it under that key (see {@link TableClaims#claim}), so it is never used while another
     * configuration owns it, and the claim stays its own when it is renamed. (A store without an
     * owner claims nothing.)
     */
    public ChartStore(String tablePrefix, ConnectionSource connections, SchemaInstaller installer, String owner,
            String ownerKey, TableClaims.Owners otherExists) {
        this(tablePrefix, connections, installer, owner, ownerKey, otherExists, null);
    }

    /**
     * As above, for the chart table {@code storage} names (its database connection and prefix, as one
     * text; null: by its table names alone), which the gateway's bookkeeping of its opens is kept under
     * ({@link ChartOpens#usageTable}), so two tables of one name in two databases never share it and a
     * configuration that takes the table over (another owner) keeps it.
     */
    public ChartStore(String tablePrefix, ConnectionSource connections, SchemaInstaller installer, String owner,
            String ownerKey, TableClaims.Owners otherExists, String storage) {
        this(tablePrefix, connections, installer, owner, ownerKey, otherExists, storage, null);
    }

    /**
     * As above, reached through the gateway's database connection named {@code connection} (null: not known), whose
     * name stands for its database on the usage threads until a connection to it was taken
     * ({@link ChartOpens#countingLane}), so the stores of one connection share one turn there from the start.
     */
    public ChartStore(String tablePrefix, ConnectionSource connections, SchemaInstaller installer, String owner,
            String ownerKey, TableClaims.Owners otherExists, String storage, String connection) {
        this.owner = owner;
        this.ownerKey = ownerKey;
        this.otherExists = otherExists;
        this.prefix = tablePrefix;
        this.table = StoreSchema.chartTable(tablePrefix);
        this.favouriteTable = StoreSchema.favouriteTable(tablePrefix);
        this.viewTable = StoreSchema.viewTable(tablePrefix);
        this.connections = connections;
        this.installer = installer;
        this.favourites = new SideTable(favouriteTable, StoreSchema.FAVOURITE_COLUMNS, "Favourites", null);
        // (The opens table's index made with it, while it is new and empty: ChartOpens.made.)
        this.views = new SideTable(viewTable, StoreSchema.VIEW_COLUMNS, "Usage counts", this::viewsMade);
        // (Kept under the chart table alone, its connection and prefix, never its owner: a configuration
        // that takes the table over keeps what the gateway knows of its opens.)
        this.opens = new ChartOpens(tablePrefix, table, viewTable, views, () -> clock.getAsLong(),
            (storage == null ? "" : storage) + "|" + viewTable, connection);
    }

    private void viewsMade(Connection c, boolean upper) {
        opens.made(c, upper);
    }

    /** The opens of this store's charts. */
    ChartOpens opens() {
        return opens;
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
            boolean existed = TableClaims.exists(c, StoreSchema.cased(table, upper));
            opens.reachedOn(c);
            installer.ensure(c, table, StoreSchema.CHART_COLUMNS, upper);
            keyIndex(c, table, StoreSchema.CHART_COLUMNS, upper);
            textWidths = widths(c, StoreSchema.cased(table, upper));
            deletedIndex(c, upper, existed);
            TableClaims.upgradedClaim(c, installer, prefix, owner, ownerKey, otherExists::names, true);
            keyIndex(c, StoreSchema.ownerTable(prefix), StoreSchema.OWNER_COLUMNS, upper);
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

    /** The key indexes whose failure was said ({@link #keyIndex}), by name: each once. */
    private final Set<String> keyIndexSaid = ConcurrentHashMap.newKeySet();

    /**
     * The unique index on the key column of one of the store's tables where the database gave it no primary key
     * (the SQLITE and DB2 translators make none): so a key is stored once and read by its index. Made on a table
     * that exists already too, SQLite's included: a key index is what every read and write of the table finds its
     * row by, so building it once (the table's rows read once) is the price of every later read not reading them
     * all, unlike the index by deletion ({@link #deletedIndex}), which only the recently deleted list reads by.
     * Before it is made on the favourites, a star stored twice (two sessions starring at one moment, with nothing
     * to keep the key once) is kept once ({@link #oneRowPerStar}). A failure, such as a chart, claim or open
     * stored twice under one key, which is never removed, is logged once by the index's name and tried again at
     * the next check of the tables; the store works on without it. Never thrown.
     */
    void keyIndex(Connection c, String name, List<StoreSchema.Column> columns, boolean upper) {
        String index = StoreSchema.keyIndex(prefix, name);
        try {
            String t = StoreSchema.cased(name, upper);
            String ix = StoreSchema.cased(index, upper);
            if (TableIndexes.hasPrimaryKey(c, t) || TableIndexes.has(c, t, ix)) {
                return;
            }
            if (name.equals(favouriteTable)) {
                oneRowPerStar(c, t);
            }
            TableIndexes.ensureKey(c, t, ix, StoreSchema.cased(StoreSchema.keyColumn(columns), upper));
        } catch (SQLException | RuntimeException | AbstractMethodError e) {
            if (keyIndexSaid.add(index)) {
                log.warnf("The table %s has no primary key (its database connection's translator made none), and its "
                    + "unique index %s on %s could not be made, so a key may be stored twice and is read from the whole "
                    + "table: %s", name, index, StoreSchema.keyColumn(columns), e.toString());
            }
        }
    }

    /**
     * The favourites table {@code t} with each star once: rows of one {@code favourite_id} (a hash of the user
     * and the chart, so they say the same) replaced by one, the earliest, in a transaction of their own. Nothing
     * is lost: a favourite is only that user and that chart. Said once in the log when any was removed.
     */
    private static void oneRowPerStar(Connection c, String t) throws SQLException {
        List<Object[]> twice = new ArrayList<>();
        try (PreparedStatement ps = prepare(c, "SELECT favourite_id, MIN(user_source), MIN(user_name), MIN(chart_id), "
                + "MIN(created_at), COUNT(*) FROM " + t + " WHERE favourite_id IS NOT NULL GROUP BY favourite_id "
                + "HAVING COUNT(*) > 1");
                ResultSet rs = ps.executeQuery()) {
            while (rs.next()) {
                twice.add(new Object[] {rs.getString(1), rs.getString(2), rs.getString(3), rs.getString(4),
                    rs.getLong(5), rs.getLong(6)});
            }
        }
        if (twice.isEmpty()) {
            return;
        }
        long removed = 0;
        boolean auto = c.getAutoCommit();
        c.setAutoCommit(false);
        try {
            for (Object[] star : twice) {
                try (PreparedStatement del = prepare(c, "DELETE FROM " + t + " WHERE favourite_id = ?")) {
                    del.setString(1, (String) star[0]);
                    del.executeUpdate();
                }
                try (PreparedStatement ins = prepare(c, "INSERT INTO " + t
                        + " (favourite_id, user_source, user_name, chart_id, created_at) VALUES (?, ?, ?, ?, ?)")) {
                    for (int i = 0; i < 4; i++) {
                        ins.setString(i + 1, (String) star[i]);
                    }
                    ins.setLong(5, (Long) star[4]);
                    ins.executeUpdate();
                }
                removed += (Long) star[5] - 1;
            }
            c.commit();
        } catch (SQLException | RuntimeException e) {
            try {
                c.rollback();
            } catch (SQLException ignored) {
                // (The failure is what is told.)
            }
            throw e;
        } finally {
            c.setAutoCommit(auto);
        }
        log.infof("The table %s held %d stars twice (stored at one moment before it had its key index): each is kept "
            + "once, so its key index can be made. Nothing else changed.", t, removed);
    }

    /**
     * The chart table's text columns a write fills from what users give it, and the most each takes, as the
     * database lists the column (a translator may make a text column {@code VARCHAR(255)}: the platform's GENERIC,
     * and a column made so by another release); none: no limit known. Read at the check of the tables.
     */
    private volatile Map<String, Width> textWidths = Map.of();

    /** A column's limit: {@code size} characters, or UTF-8 bytes where the database counts bytes ({@code bytes}). */
    record Width(long size, boolean bytes) {
        long of(String value) {
            return bytes ? value.getBytes(StandardCharsets.UTF_8).length : value.length();
        }
    }

    /** The columns {@link #textWidths} keeps a limit of, with what fills them as a user is told it. */
    private static final Map<String, String> FILLED = Map.of("tags", "Its tags", "chart_state", "The chart",
        "share_roles", "The roles it is shared with");

    /**
     * The widths of {@link #FILLED}'s columns of exactly the table {@code name} that are limited text columns; a
     * failure: none. Text columns ({@code VARCHAR}, {@code CHAR}, their national forms) and bounded long text and
     * LOB columns ({@code LONGVARCHAR}, {@code CLOB}: MySQL's {@code TEXT}, DB2's {@code CLOB(65536)}) where the
     * driver lists a size. Long text and LOBs count bytes (MySQL, DB2), and so do DB2's and Oracle's text columns
     * (by default); a national column counts UTF-16 units, any other characters. Not Oracle's LOBs: its driver
     * lists the size of a LOB's locator (4000), not what the LOB holds. A size past what a string holds (a
     * driver's way of saying no limit) never refuses anything.
     */
    static Map<String, Width> widths(Connection c, String name) {
        Map<String, Width> out = new HashMap<>();
        try {
            DatabaseMetaData meta = c.getMetaData();
            String product = meta.getDatabaseProductName().toLowerCase(Locale.ROOT);
            boolean oracle = product.contains("oracle");
            boolean bytesAlways = oracle || product.contains("db2");
            // (Exactly the table, in its own catalog and schema, TableClaims.eachColumn: another schema's table of
            // that name, or a schema the pattern matches, never lends its widths.)
            TableClaims.eachColumn(c, name, rs -> {
                String column = rs.getString("COLUMN_NAME").toLowerCase(Locale.ROOT);
                int type = rs.getInt("DATA_TYPE");
                long size = rs.getLong("COLUMN_SIZE");
                boolean text = type == Types.VARCHAR || type == Types.CHAR;
                boolean national = type == Types.NVARCHAR || type == Types.NCHAR;
                boolean lob = type == Types.LONGVARCHAR || type == Types.LONGNVARCHAR || type == Types.CLOB
                    || type == Types.NCLOB;
                if (FILLED.containsKey(column) && (text || national || lob && !oracle) && size > 0) {
                    out.put(column, new Width(size, lob || bytesAlways && !national));
                }
            });
        } catch (SQLException | RuntimeException e) {
            log.debugf("The widths of the table %s's text columns could not be read: %s", name, e.toString());
        }
        return Map.copyOf(out);
    }

    /**
     * Refused with why when a value the write stores is longer than its column takes ({@link #textWidths}), before
     * the statement: the database would refuse it with a message of its own, or cut it.
     */
    private void fits(ChartRecord r) throws ChartException {
        fits("tags", ChartTags.json(r.tags()));
        fits("chart_state", r.state());
        fits("share_roles", rolesJson(r.shareRoles()));
    }

    private void fits(String column, String value) throws ChartException {
        Width width = textWidths.get(column);
        if (width == null || value == null) {
            return;
        }
        long size = width.of(value);
        if (size > width.size()) {
            String unit = width.bytes() ? " bytes" : " characters";
            throw new ChartException(ChartException.Code.INVALID, FILLED.get(column) + " take " + size + unit
                + " as stored, but the chart database keeps at most " + width.size() + unit + " in the column " + column
                + " of " + table + " (as its connection's translator made it): nothing was saved."
                + ("tags".equals(column) ? " Use fewer or shorter tags, or have the column widened."
                    : " Have the column made a text type without a limit."));
        }
    }

    /** Whether the missing index by deletion of a SQLite table was said; whether one that failed was. */
    private volatile boolean deletedIndexSaid;
    private volatile boolean deletedIndexFailedSaid;

    /**
     * The chart table's index by deletion ({@link StoreSchema#deletedIndex}), which the recently deleted
     * list reads by: made with the table when it is new, and for a table from before it by this check of
     * the tables (the first use after the upgrade, or Test Connection), never on SQLite, where building it
     * holds the whole database while it reads every row, for a list read now and then: there it is said once
     * that it is missing. (A key index is built there all the same, {@link #keyIndex}: every read and write of
     * the table finds its row by it.) A failure is logged once by the
     * index's name and tried again at the next check; the list works without it, only slower. Never thrown.
     */
    private void deletedIndex(Connection c, boolean upper, boolean existed) {
        String index = StoreSchema.deletedIndex(prefix);
        String t = StoreSchema.cased(table, upper);
        try {
            if (existed && TableIndexes.isSqlite(c)) {
                if (!deletedIndexSaid && !TableIndexes.has(c, t, StoreSchema.cased(index, upper))) {
                    deletedIndexSaid = true;
                    log.infof("The table %s lacks its index %s (it was made before it was made with it), so the list "
                        + "of charts deleted lately reads the whole table. On SQLite it is not added to a table in use.",
                        table, index);
                }
                return;
            }
            TableIndexes.ensure(c, t, StoreSchema.cased(index, upper), "deleted_at");
        } catch (SQLException | RuntimeException | AbstractMethodError e) {
            if (!deletedIndexFailedSaid) {
                deletedIndexFailedSaid = true;
                log.warnf("The index %s of the table %s could not be made, so the list of charts deleted lately "
                    + "reads more of it: %s", index, table, e.toString());
            }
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

    /**
     * A table beside the chart table that saved charts work without (the favourites, the chart
     * opens): one that could not be created is told by its {@link #problem} and tried again once
     * {@link #SIDE_TABLE_RETRY_MILLIS} have passed. Each is made the first time the store's tables are
     * checked (on the first use of the store, or Test Connection), and such a retry on a later use.
     */
    final class SideTable {
        private final String name;
        private final List<StoreSchema.Column> columns;
        /** What the table holds, as a user is told it is unavailable ("Favourites"). */
        private final String what;
        /** Why the table is not there (it could not be created), null when it is. */
        private volatile String problem;
        private volatile long checkedAt;
        /** Whether a use found the table may be gone ({@link #checkAgain}): checked again as a failure is. */
        private volatile boolean suspect;
        /** Run on the connection right after the table was made (it did not exist): new and empty. */
        private final Made made;

        SideTable(String name, List<StoreSchema.Column> columns, String what, Made made) {
            this.name = name;
            this.columns = columns;
            this.what = what;
            this.made = made;
        }

        void ensure(Connection c, boolean upper) {
            try {
                boolean existed = made == null || TableClaims.exists(c, StoreSchema.cased(name, upper));
                installer.ensure(c, name, columns, upper);
                keyIndex(c, name, columns, upper);
                problem = null;
                suspect = false;
                if (!existed) {
                    made.made(c, upper);
                }
            } catch (Exception e) {
                problem = Errors.logged(log, "the table " + name + " could not be created", e);
            }
            checkedAt = clock.getAsLong();
        }

        /**
         * Whether the table was made or found by its last check, whether or not a use found since that it may
         * be gone ({@link #checkAgain}): a failed read of it then is no sign it is missing.
         */
        boolean found() {
            return problem == null;
        }

        /** Whether a use found the table may be gone and its check again is due ({@link #open(boolean)} makes it). */
        boolean recheckDue() {
            return suspect && problem == null && retryDue();
        }

        /**
         * A statement on the table failed in a way that may mean it is gone (dropped, or a SQLite database
         * made again): a use {@link #SIDE_TABLE_RETRY_MILLIS} later checks it again, as one that could not be
         * created, and makes it again when it is missing. Meanwhile it is used as it is.
         */
        void checkAgain() {
            if (!suspect) {
                checkedAt = clock.getAsLong();
                suspect = true;
            }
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
            return open(true);
        }

        /**
         * As {@link #open()}; without {@code retry} a table that could not be created is not tried again
         * here (no DDL on a read that must stay within its time), only told unavailable.
         */
        Connection open(boolean retry) throws Exception {
            return open(retry, () -> QUERY_TIMEOUT_S);
        }

        /** As {@link #open(boolean)}, the claim's statements on it given up after {@code timeoutS}. */
        Connection open(boolean retry, IntSupplier timeoutS) throws Exception {
            readyFor(timeoutS);
            // (Never a side table made again within a clean-up's time: told unavailable, as a read without retry.)
            if (retry && !(timeoutS instanceof CleanUpTime) && (problem != null || suspect) && retryDue()) {
                synchronized (ChartStore.this) {
                    if ((problem != null || suspect) && retryDue()) {
                        // (Tried again a minute later at the soonest, also when no connection comes.)
                        checkedAt = clock.getAsLong();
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
            return ChartStore.this.open(timeoutS);
        }
    }

    /** What follows a side table's making, on its connection (its index made while it is empty). */
    @FunctionalInterface
    interface Made {
        void made(Connection c, boolean upper);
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
        return open(() -> QUERY_TIMEOUT_S);
    }

    /**
     * A clean-up's time left ({@code ChartService}'s clean-up list and its delete): its statements' timeout
     * ({@code left}), and no check of the tables within it. A store whose tables are not known to be ready (a claim
     * that failed on a passing error marks them so, the clean-up's own too) refuses such a use as busy
     * ({@link #CHECKING}) rather than set them up with statements its request has no time for, and starts that check
     * on {@code checks} (the clean-up's usage threads, in its database's turn; null: none, the next use without a
     * clean-up's time makes it): once, with the statements' own timeouts, under the store's lock
     * ({@link #checkSoon}), so a clean-up asked again a moment later finds them ready.
     */
    public record CleanUpTime(IntSupplier left, UsageThreads checks) implements IntSupplier {
        @Override
        public int getAsInt() {
            return left.getAsInt();
        }
    }

    /** What a clean-up is told while the store's tables are checked again ({@link CleanUpTime}). */
    public static final String CHECKING = "The chart tables are being checked again after a database error: nothing "
        + "was changed, try again in a moment.";

    /** Whether a check of the tables a clean-up started runs or waits ({@link #checkSoon}). */
    private final AtomicBoolean checking = new AtomicBoolean();

    /**
     * The tables checked and set up where they are not known to be ready, unless {@code timeoutS} is a clean-up's
     * ({@link CleanUpTime}), which starts that check on its threads and is refused as busy.
     */
    private void readyFor(IntSupplier timeoutS) throws Exception {
        if (schemaReady) {
            return;
        }
        if (timeoutS instanceof CleanUpTime t) {
            checkSoon(t.checks());
            throw new ChartException(ChartException.Code.BUSY, CHECKING);
        }
        ensureReady();
    }

    /**
     * The tables' check ({@link #ensureReady}, under the store's lock, so it runs once with any other use that
     * sets them up) on {@code checks} in its database's turn ({@link UsageThreads#whenFree}: after the clean-up that
     * asks, which holds it, as that database's one read), one at a time: not when one already runs or waits, nor
     * without threads. A failure leaves them not ready, logged, and the next clean-up starts it again.
     */
    private void checkSoon(UsageThreads checks) {
        if (checks == null || !checking.compareAndSet(false, true)) {
            return;
        }
        Runnable job = () -> {
            try {
                ensureReady();
            } catch (Exception e) {
                log.warn("The chart tables " + table + " could not be checked for a clean-up: " + e.getMessage());
            } finally {
                checking.set(false);
            }
        };
        if (!checks.whenFree(opens.countingLane(), job, () -> checking.set(false))) {
            checking.set(false);
        }
    }

    /**
     * Refuses at once, as busy ({@link RejectedExecutionException}, {@link #CHECKING}), a read of open counts while a
     * check of the tables a clean-up started runs or waits ({@link #checkSoon}) and the tables are not known to be
     * ready: it would wait for the store's lock, holding a usage thread, rather than go without its counts this
     * time. Tables another use made ready meanwhile are read, the check waiting for its turn finding them so.
     */
    void notBeingChecked() {
        if (checking.get() && !schemaReady) {
            throw new RejectedExecutionException(CHECKING);
        }
    }

    /** Whether a check a clean-up started runs or waits (tests). */
    boolean checking() {
        return checking.get();
    }

    /** Whether the tables are known to be ready (tests). */
    boolean schemaReady() {
        return schemaReady;
    }

    /**
     * A connection for the chart table, claimed on it first, the claim's statements given up after
     * {@code timeoutS} (a request within its time asks for what is left of it).
     */
    private Connection open(IntSupplier timeoutS) throws Exception {
        readyFor(timeoutS);
        Connection c = connections.open();
        if (owner != null) {
            // On the connection this operation uses: an Ignition connection can be pointed
            // at another database, where the table may belong to someone else.
            try {
                TableClaims.claim(c, prefix, owner, ownerKey, otherExists, timeoutS);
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

        private final IntSupplier timeoutS;

        Writing() throws Exception {
            this(() -> QUERY_TIMEOUT_S);
        }

        /** Its claim and statements each given up after {@code timeoutS}, asked as each is made. */
        Writing(IntSupplier timeoutS) throws Exception {
            this(ChartStore.this.open(timeoutS), timeoutS);
        }

        Writing(Connection c) {
            this(c, () -> QUERY_TIMEOUT_S);
        }

        private Writing(Connection c, IntSupplier timeoutS) {
            this.c = c;
            this.timeoutS = timeoutS;
        }

        Connection connection() {
            return c;
        }

        PreparedStatement prepare(String sql) throws SQLException {
            PreparedStatement ps = ChartStore.prepare(c, sql, timeoutS.getAsInt());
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
        if (!schemaReady) {
            ensureReady();
        }
        fits(r);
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
        return find(id, () -> QUERY_TIMEOUT_S);
    }

    /** As above, its statements (the claim's too) given up after {@code timeoutS}. */
    public Optional<ChartRecord> find(String id, IntSupplier timeoutS) throws Exception {
        String sql = "SELECT " + SUMMARY_COLUMNS + ", chart_state FROM " + table + " WHERE chart_id = ?";
        try (Connection c = open(timeoutS); PreparedStatement ps = prepare(c, sql, timeoutS.getAsInt())) {
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? Optional.of(read(rs, true)) : Optional.empty();
            }
        }
    }

    /** A chart as {@link #findShown} read it, with the id its opens table held on the same connection. */
    public record Found(Optional<ChartRecord> chart, String table) {}

    /**
     * As {@link #find}, for a chart opened to be shown: on the same connection, right after, the id its
     * opens table holds ({@link ChartOpens#tableOn}, read within {@link ChartOpens#TABLE_ON_TIMEOUT_S}; null
     * when it holds none, {@link ChartOpens#NOT_READ} when it could not be read in time), so the open is
     * counted in the table the chart was read beside, never one a cache knew from before.
     */
    public Found findShown(String id) throws Exception {
        String sql = "SELECT " + SUMMARY_COLUMNS + ", chart_state FROM " + table + " WHERE chart_id = ?";
        try (Connection c = open()) {
            Optional<ChartRecord> found;
            try (PreparedStatement ps = prepare(c, sql)) {
                ps.setString(1, id);
                try (ResultSet rs = ps.executeQuery()) {
                    found = rs.next() ? Optional.of(read(rs, true)) : Optional.empty();
                }
            }
            return new Found(found, found.isPresent() ? opens.tableOn(c) : null);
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
        return charts(ids, beforeBatch, () -> QUERY_TIMEOUT_S);
    }

    /** As {@link #charts(Collection, Check)}, each statement given up after {@code timeoutS}. */
    public List<ChartRecord> charts(Collection<String> ids, Check beforeBatch, IntSupplier timeoutS) throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(ids));
        List<ChartRecord> out = new ArrayList<>();
        if (all.isEmpty()) {
            return out;
        }
        try (Connection c = open(timeoutS)) {
            for (List<String> part : batches(all)) {
                beforeBatch.run();
                String sql = "SELECT " + SUMMARY_COLUMNS + " FROM " + table + " WHERE " + in("chart_id", part.size());
                try (PreparedStatement ps = prepare(c, sql, timeoutS.getAsInt())) {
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
    static List<List<String>> batches(List<String> all) {
        List<List<String>> out = new ArrayList<>();
        for (int from = 0; from < all.size(); from += MAX_IDS) {
            out.add(all.subList(from, Math.min(all.size(), from + MAX_IDS)));
        }
        return out;
    }

    /** {@code column} is one of {@code n} values, in lists of at most 100: some databases take only so many in one IN. */
    static String in(String column, int n) {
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
        if (!schemaReady) {
            ensureReady();
        }
        fits(r);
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
     * passed right before. Its row stays whole (its state too), so a link to it says "removed" and it can
     * be restored ({@link #restore}). False when it was changed or deleted first. {@code made} runs the moment it is deleted.
     */
    public boolean markDeleted(String id, long expectedRevision, long now, ChartUser by, Check check, Runnable made)
            throws Exception {
        return markDeleted(id, expectedRevision, now, by, check, made, () -> QUERY_TIMEOUT_S);
    }

    /** As above, its claim and statement each given up after {@code timeoutS}. */
    public boolean markDeleted(String id, long expectedRevision, long now, ChartUser by, Check check, Runnable made,
            IntSupplier timeoutS) throws Exception {
        String sql = "UPDATE " + table + " SET deleted_at = ?, updated_at = ?, updated_by = ?, deleted_by_key = ? "
            + "WHERE chart_id = ? AND (revision = ? OR revision IS NULL) AND " + NOT_DELETED;
        try (Writing w = new Writing(timeoutS)) {
            PreparedStatement ps = w.prepare(sql);
            ps.setLong(1, now);
            ps.setLong(2, now);
            ps.setString(3, by.userName());
            ps.setString(4, deleterKey(by));
            ps.setString(5, id);
            ps.setLong(6, expectedRevision);
            check.run();
            return written(w, ps.executeUpdate() == 1, made);
        }
    }

    /** Where a page of the deleted charts goes on from: after this one, the last deleted first. */
    public record DeletedAfter(long deletedAt, String id) {}

    /**
     * Who deleted a chart as its row keeps it ({@code deleted_by_key}): their identity provider and
     * username as one key, an empty provider and none alike, as {@link ChartUser#owns} has them.
     */
    public static String deleterKey(ChartUser user) {
        return key("deleted-by", user.source() == null ? "" : user.source(), user.userName());
    }

    /** A deleted chart as the list reads it, with who deleted it ({@link #deleterKey}; null: not kept). */
    public record DeletedRow(ChartRecord chart, String deletedByKey) {}

    /**
     * One page of the charts deleted at or after {@code since} (epoch ms), without their state, the last
     * deleted first (then by id), after {@code after} (null: from the last deleted), at most {@code limit}:
     * of {@code owner} only (as the candidates match an owner; a database that compares text without case
     * gives others' too, which the caller leaves out and reads on past), or every one (null, for an admin).
     */
    public List<DeletedRow> deleted(ChartUser owner, long since, DeletedAfter after, int limit) throws Exception {
        List<Object> params = new ArrayList<>();
        StringBuilder where = new StringBuilder("deleted_at >= ?");
        params.add(Math.max(1, since));
        if (after != null) {
            where.append(" AND (deleted_at < ? OR (deleted_at = ? AND chart_id > ?))");
            params.add(after.deletedAt());
            params.add(after.deletedAt());
            params.add(after.id());
        }
        if (owner != null) {
            where.append(owner.source().isEmpty() ? " AND (owner_source = ? OR owner_source IS NULL) AND owner_user = ?"
                : " AND owner_source = ? AND owner_user = ?");
            params.add(owner.source());
            params.add(owner.userName());
        }
        String sql = "SELECT " + SUMMARY_COLUMNS + ", deleted_by_key FROM " + table + " WHERE " + where
            + " ORDER BY deleted_at DESC, chart_id";
        List<DeletedRow> out = new ArrayList<>();
        try (Connection c = open(); PreparedStatement ps = prepare(c, sql)) {
            ps.setMaxRows(limit);
            for (int i = 0; i < params.size(); i++) {
                if (params.get(i) instanceof Long l) {
                    ps.setLong(i + 1, l);
                } else {
                    ps.setString(i + 1, (String) params.get(i));
                }
            }
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next() && out.size() < limit) {
                    out.add(new DeletedRow(read(rs, false), rs.getString("deleted_by_key")));
                }
            }
        }
        return out;
    }

    /**
     * Restores a deleted chart while it is still the one the restore was allowed on: deleted at
     * {@code deletedAt} and at {@code expectedRevision}, {@code check} passed right before. It is not
     * deleted again (who deleted it no longer kept), its revision {@code revision} (one more), saved now by
     * {@code by}: everything else as it was when it was deleted. Only while that deletion is at or after {@code restorableSince}, read right
     * after {@code check} passed and held by the statement itself. False when it was restored or changed
     * meanwhile, or was deleted before then. {@code made} runs the moment it is restored.
     */
    public boolean restore(String id, long deletedAt, long expectedRevision, long revision, long now, String by,
            Check check, LongSupplier restorableSince, Runnable made) throws Exception {
        String sql = "UPDATE " + table + " SET deleted_at = 0, deleted_by_key = NULL, updated_at = ?, updated_by = ?, "
            + "revision = ? "
            + "WHERE chart_id = ? AND deleted_at = ? AND deleted_at >= ? AND (revision = ? OR revision IS NULL)";
        try (Writing w = new Writing()) {
            PreparedStatement ps = w.prepare(sql);
            ps.setLong(1, now);
            ps.setString(2, by);
            ps.setLong(3, revision);
            ps.setString(4, id);
            ps.setLong(5, deletedAt);
            ps.setLong(7, expectedRevision);
            check.run();
            ps.setLong(6, restorableSince.getAsLong());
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
        return stars(source, user, () -> QUERY_TIMEOUT_S);
    }

    /** As {@link #stars(String, String)}, its statement given up after {@code timeoutS}. */
    public List<Star> stars(String source, String user, IntSupplier timeoutS) throws Exception {
        boolean noSource = source == null || source.isEmpty();
        String sql = "SELECT chart_id, created_at, user_source, user_name FROM " + favouriteTable
            + " WHERE " + (noSource ? "(user_source = ? OR user_source IS NULL)" : "user_source = ?")
            + " AND user_name = ? ORDER BY created_at DESC";
        List<Star> out = new ArrayList<>();
        try (Connection c = favourites.open(true, timeoutS);
                PreparedStatement ps = prepare(c, sql, timeoutS.getAsInt())) {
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
        return starCounts(chartIds, beforeBatch, () -> QUERY_TIMEOUT_S);
    }

    /** As {@link #starCounts(Collection, Check)}, each statement given up after {@code timeoutS}. */
    public Map<String, Integer> starCounts(Collection<String> chartIds, Check beforeBatch, IntSupplier timeoutS)
            throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(chartIds));
        Map<String, Integer> out = new HashMap<>();
        if (all.isEmpty()) {
            return out;
        }
        try (Connection c = favourites.open(true, timeoutS)) {
            for (List<String> part : batches(all)) {
                beforeBatch.run();
                String sql = "SELECT chart_id, COUNT(*) FROM " + favouriteTable + " WHERE " + in("chart_id", part.size())
                    + " GROUP BY chart_id";
                try (PreparedStatement ps = prepare(c, sql, timeoutS.getAsInt())) {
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

    static ChartRecord read(ResultSet rs, boolean withState) throws SQLException {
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
