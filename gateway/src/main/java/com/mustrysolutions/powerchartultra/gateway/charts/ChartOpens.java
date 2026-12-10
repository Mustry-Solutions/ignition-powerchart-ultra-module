package com.mustrysolutions.powerchartultra.gateway.charts;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The table of chart opens of one chart table ({@code <prefix>chart_view}, {@link StoreSchema#VIEW_COLUMNS}):
 * an open counted, the old ones pruned, the counts of a list and of one chart, and the charts nobody
 * opens. It reads and writes through the store's side table ({@link ChartStore.SideTable}): saved
 * charts work without it. Its indexes (by chart and day, and by day for the prune) are made with the
 * table, while it is new and empty ({@link #made}); a table that exists without them gets them on the
 * thread that counts opens ({@link #ensureIndex}), never on SQLite. Its marker of when it started counting
 * ({@link #COUNTING_SINCE}) is written there or read inside a guarded read, never with any other DDL, and
 * its markers of the opens lost ({@link #LOST_FIRST}, {@link #LOST_LAST}) by a count that goes through
 * with lost opens to keep. SQL only: what is waiting to be counted or was lost is {@link OpenLedger}'s,
 * which {@link ChartViews} holds. Reached only through {@link ChartService} and {@link ChartViews}.
 */
final class ChartOpens {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * The {@code view_id} of the one row of the opens table that is no open: its {@code last_at} is when
     * the table started counting, written once, its {@code chart_id} NULL so no count of a chart takes it.
     */
    static final String COUNTING_SINCE = "counting-since";
    /**
     * The {@code view_id}s of the two marker rows of the opens that could not be counted: their
     * {@code last_at} the first and the latest of them, written by the next count that goes through
     * ({@link #keepLost}), so they hold over a gateway restart.
     */
    static final String LOST_FIRST = "opens-lost-first";
    static final String LOST_LAST = "opens-lost-last";

    /** How long the markers read are kept before a list reads them again. */
    static final long MARKERS_MAX_AGE_MS = 60_000;
    /** How long a failed index waits before the counting thread tries it again. */
    static final long INDEX_RETRY_MS = 60 * 60_000;
    /** Longest the index statement may run (s), and how long it may wait for its lock on PostgreSQL. */
    static final int INDEX_TIMEOUT_S = 10;
    static final String INDEX_LOCK_TIMEOUT = "2s";
    /** Longest the daily prune may run (s): with its index it removes a day's rows, never the whole table. */
    static final int PRUNE_TIMEOUT_S = 10;

    /** The first and the latest of the opens lost in a chart table (epoch ms). */
    record Lost(long first, long last) {
        Lost and(long at) {
            return new Lost(Math.min(first, at), Math.max(last, at));
        }

        Lost with(Lost o) {
            return o == null ? this : new Lost(Math.min(first, o.first), Math.max(last, o.last));
        }

        /** Whether this holds every open {@code o} holds. */
        boolean covers(Lost o) {
            return o != null && first <= o.first && last >= o.last;
        }
    }

    private final String prefix;
    private final String table;
    private final String viewTable;
    private final ChartStore.SideTable views;
    private final LongSupplier clock;
    private final String usageTable;

    /** When the table started counting (epoch ms), as its marker holds it; 0 until read. */
    private volatile long countingSince;
    /** When the markers were last read (the clock's ms), so that a list reads them again after a while. */
    private volatile long markersReadAt;
    /** What the markers of the opens lost hold, as last read or written (null: none). */
    private volatile Lost marked;
    /** Whether the index is there; when it was last tried; whether its failure was logged. */
    private volatile boolean indexed;
    private volatile long indexTriedAt;
    private volatile boolean indexTried;
    private volatile boolean indexProblemLogged;

    ChartOpens(String prefix, String table, String viewTable, ChartStore.SideTable views, LongSupplier clock,
            String usageTable) {
        this.prefix = prefix;
        this.table = table;
        this.viewTable = viewTable;
        this.views = views;
        this.clock = clock;
        this.usageTable = usageTable;
    }

    /**
     * What {@link ChartViews} keeps this table's last prune, its lost opens and its counts waiting under:
     * the configuration that owns it (its key, else its name) and the table, the same for a configuration
     * made again.
     */
    String usageTable() {
        return usageTable;
    }

    // ----- counting (the counting thread) -----

    /**
     * Counts one open of a chart by a viewer ({@link ChartViews#viewerOf}) at {@code at}: its row for
     * that UTC day and viewer gets one more, or is made with one. The marker is written first when the
     * table has none, never later than the open ({@link #countingSince(Connection, IntSupplier,
     * ChartStore.Check, long)}), and moved back to it when a guarded read wrote it later than an open
     * counted after ({@link #notAfter}); the opens lost {@code keep} (null: none) written to their markers
     * once it went through ({@link #keepLost}), and the indexes tried when they are due. Throws when the
     * open could not be counted; once its statement went through, a failure closing a statement or the
     * connection is only logged ({@link #update}, {@link #close}), so an open is never counted twice nor
     * taken as lost. Returns whether the opens lost {@code keep} are in its markers now (true for none).
     */
    boolean countOpen(String chartId, String viewer, long at, Lost keep) throws Exception {
        long day = ChartUsage.dayOf(at);
        String id = ChartStore.key(chartId, Long.toString(day), viewer);
        Connection c = views.open(true);
        boolean counted = false;
        try {
            if (countingSince == 0) {
                keepEarliest(countingSince(c, () -> ChartStore.QUERY_TIMEOUT_S, ChartStore.Check.NONE, at));
            } else if (countingSince > at) {
                notAfter(c, at);
            }
            if (!addOpen(c, id, at)) {
                insertOpen(c, id, chartId, day, viewer, at);
            }
            counted = true;
            if (keep != null && (marked == null || !marked.covers(keep))) {
                keepLost(c, keep);
            }
        } catch (Exception | Error e) {
            if (!counted) {
                try {
                    c.close();
                } catch (SQLException s) {
                    e.addSuppressed(s);
                }
                throw e;
            }
            log.debugf("An open was counted in %s, but what followed failed: %s", viewTable, e.toString());
        }
        close(c, viewTable);
        ensureIndex();
        Lost now = marked;
        return keep == null || now != null && now.covers(keep);
    }

    /**
     * The counting start as read or written now, kept unless an earlier one is known already: a read
     * that began before a count moved it back never moves it forward again. When the markers were read
     * is noted with it.
     */
    private synchronized void keepEarliest(long since) {
        long known = countingSince;
        if (known == 0 || since > 0 && since < known) {
            countingSince = since;
        }
        markersReadAt = clock.getAsLong();
    }

    /** The counting start moved back to {@code at} when it is later (one counted before it was written). */
    private void notAfter(Connection c, long at) throws SQLException {
        update(c, "UPDATE " + viewTable + " SET last_at = ? WHERE view_id = ? AND last_at > ?",
            ChartStore.QUERY_TIMEOUT_S, ps -> {
                ps.setLong(1, at);
                ps.setString(2, COUNTING_SINCE);
                ps.setLong(3, at);
            });
        synchronized (this) {
            if (countingSince > at) {
                countingSince = at;
            }
        }
    }

    private void insertOpen(Connection c, String id, String chartId, long day, String viewer, long at)
            throws SQLException {
        try {
            update(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, ?, ?, ?, ?, 1, ?)",
                ChartStore.QUERY_TIMEOUT_S, ps -> {
                    ps.setString(1, id);
                    ps.setString(2, chartId);
                    ps.setLong(3, day);
                    ps.setLong(4, ChartUsage.weekOf(day));
                    ps.setString(5, viewer);
                    ps.setLong(6, at);
                });
        } catch (SQLException e) {
            // (Counted at the same moment from another gateway thread: the row is there now. Only the
            // statement's own failure gets here: one closing it after it went through is only logged.)
            if (!addOpen(c, id, at)) {
                throw e;
            }
        }
    }

    private boolean addOpen(Connection c, String id, long at) throws SQLException {
        // (The latest of the opens: one counted late never moves it back.)
        return update(c, "UPDATE " + viewTable
            + " SET opens = COALESCE(opens, 0) + 1, last_at = CASE WHEN last_at IS NULL OR last_at < ? THEN ? "
            + "ELSE last_at END WHERE view_id = ?", ChartStore.QUERY_TIMEOUT_S, ps -> {
                ps.setLong(1, at);
                ps.setLong(2, at);
                ps.setString(3, id);
            }) > 0;
    }

    /** What a statement is given before it runs. */
    @FunctionalInterface
    interface Binder {
        void bind(PreparedStatement ps) throws SQLException;
    }

    /**
     * One write statement: how many rows it changed, by the statement's own result. A failure of the
     * statement is thrown; once it went through (the pool's connections commit each statement), a failure
     * closing it is only logged, so a caller never takes a write that was made for one that failed.
     */
    static int update(Connection c, String sql, int timeoutS, Binder bind) throws SQLException {
        PreparedStatement ps = ChartStore.prepare(c, sql, timeoutS);
        int n;
        try {
            bind.bind(ps);
            n = ps.executeUpdate();
        } catch (SQLException | RuntimeException e) {
            try {
                ps.close();
            } catch (SQLException s) {
                e.addSuppressed(s);
            }
            throw e;
        }
        try {
            ps.close();
        } catch (SQLException e) {
            log.debugf("A statement on %s went through, but closing it failed: %s", sql, e.toString());
        }
        return n;
    }

    /** The connection of a write that went through closed; a failure doing so only logged. */
    private static void close(Connection c, String table) {
        try {
            c.close();
        } catch (SQLException e) {
            log.debugf("An open was counted in %s, but closing its connection failed: %s", table, e.toString());
        }
    }

    /**
     * Removes the counted opens of the days before {@code firstDay}, never a marker; how many rows went.
     * Found by the index by day ({@link #dayIndex}), and given up after {@link #PRUNE_TIMEOUT_S}.
     */
    int pruneOpens(long firstDay) throws Exception {
        try (Connection c = views.open(true);
                PreparedStatement ps = ChartStore.prepare(c, "DELETE FROM " + viewTable
                    + " WHERE view_day < ? AND chart_id IS NOT NULL", PRUNE_TIMEOUT_S)) {
            ps.setLong(1, firstDay);
            return ps.executeUpdate();
        }
    }

    /**
     * What the markers of the opens lost hold, as last read ({@link #countingSince}) or written by a count
     * (null: none, or not read yet).
     */
    Lost marked() {
        return marked;
    }

    /**
     * The opens lost {@code keep} written to this table's markers, on the connection a count just went
     * through on: each marker keeps the first or the latest of what it held and what is lost, each written
     * whether or not the other could be. A failure leaves them for the next count, logged at debug (the
     * open itself was counted).
     */
    private void keepLost(Connection c, Lost keep) {
        SQLException failed = null;
        for (boolean first : new boolean[] {true, false}) {
            try {
                mark(c, first ? LOST_FIRST : LOST_LAST, first ? keep.first() : keep.last(), first);
            } catch (SQLException e) {
                if (failed == null) {
                    failed = e;
                } else {
                    failed.addSuppressed(e);
                }
            }
        }
        if (failed == null) {
            marked = keep.with(marked);
        } else {
            log.debugf("The opens lost in %s were not written to it: %s", viewTable, failed.toString());
        }
    }

    /**
     * The marker {@code id} set to {@code at}, unless it holds an earlier ({@code first}) or a later time:
     * made when there is none (read, never told by an update's count: a database that reports the rows an
     * update changed, not those it found, says none for a marker that keeps its time), then updated.
     */
    private void mark(Connection c, String id, long at, boolean first) throws SQLException {
        if (!markerExists(c, id)) {
            try {
                long day = ChartUsage.dayOf(at);
                update(c, "INSERT INTO " + viewTable
                    + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, NULL, 0, ?)",
                    ChartStore.QUERY_TIMEOUT_S, ps -> {
                        ps.setString(1, id);
                        ps.setLong(2, day);
                        ps.setLong(3, ChartUsage.weekOf(day));
                        ps.setLong(4, at);
                    });
                return;
            } catch (SQLException e) {
                // (Written at the same moment from another thread: the row is there now, and updated below.)
                if (!markerExists(c, id)) {
                    throw e;
                }
            }
        }
        String keep = first ? "last_at > ?" : "last_at < ?";
        update(c, "UPDATE " + viewTable + " SET last_at = CASE WHEN last_at IS NULL OR " + keep
            + " THEN ? ELSE last_at END WHERE view_id = ?", ChartStore.QUERY_TIMEOUT_S, ps -> {
                ps.setLong(1, at);
                ps.setLong(2, at);
                ps.setString(3, id);
            });
    }

    private boolean markerExists(Connection c, String id) throws SQLException {
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT 1 FROM " + viewTable + " WHERE view_id = ?",
                ChartStore.QUERY_TIMEOUT_S)) {
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
            }
        }
    }

    /**
     * Whether {@code chartId} was opened at or after {@code since} (epoch ms) by anyone but
     * {@code exceptViewer} (null: by anyone), as its counts say: one statement, {@code step} run before it.
     * (The counts still waiting are {@link OpenLedger}'s.)
     */
    boolean openedSince(String chartId, long since, String exceptViewer, ChartStore.Check step) throws Exception {
        try (Connection c = views.open(false)) {
            step.run();
            // (Its days from that of {@code since} only, by the index by chart and day: an open at or after
            // it falls on one of them. The day a number of ours, written in.)
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MAX(last_at) FROM " + viewTable
                    + " WHERE chart_id = ? AND view_day >= " + ChartUsage.dayOf(since)
                    + (exceptViewer == null ? "" : " AND viewer <> ?"))) {
                ps.setString(1, chartId);
                if (exceptViewer != null) {
                    ps.setString(2, exceptViewer);
                }
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        long last = rs.getLong(1);
                        return !rs.wasNull() && last >= since;
                    }
                }
            }
        }
        return false;
    }

    /** The name of the index of the opens table by chart and day, for a (validated) prefix. */
    static String viewIndex(String prefix) {
        return (TablePrefix.require(prefix) + "view_day").toLowerCase(Locale.ROOT);
    }

    /** The name of the index of the opens table by day, which the daily prune finds its rows by. */
    static String dayIndex(String prefix) {
        return (TablePrefix.require(prefix) + "view_days").toLowerCase(Locale.ROOT);
    }

    /**
     * The name of the index of the chart table by when a chart was deleted, which the recently deleted list
     * reads by ({@link ChartStore#deleted}).
     */
    static String deletedIndex(String prefix) {
        return (TablePrefix.require(prefix) + "chart_deleted").toLowerCase(Locale.ROOT);
    }

    /** Both indexes of the opens table on {@code c}, each made unless it is there ({@link #ensureIndex}). */
    private void ensureIndexes(Connection c, boolean upper) throws SQLException {
        String t = StoreSchema.cased(viewTable, upper);
        ensureIndex(c, t, StoreSchema.cased(viewIndex(prefix), upper), "chart_id, view_day");
        ensureIndex(c, t, StoreSchema.cased(dayIndex(prefix), upper), "view_day");
    }

    /** The chart table's index by deletion on {@code c}, made unless it is there. */
    static void ensureDeletedIndex(Connection c, String prefix, boolean upper) throws SQLException {
        ensureIndex(c, StoreSchema.cased(StoreSchema.chartTable(prefix), upper),
            StoreSchema.cased(deletedIndex(prefix), upper), "deleted_at");
    }

    /**
     * The table was just made (it did not exist before the store's tables were checked), new and empty:
     * its indexes made now, in the same setup, so no later statement builds them over rows
     * ({@link #ensureIndex} only for a table that exists without them). A failure is logged once and left
     * to that later try.
     */
    void made(Connection c, boolean upper) {
        try {
            ensureIndexes(c, upper);
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            indexProblem(e);
        }
    }

    /**
     * The indexes of a table that exists without them (made before they were made with the table),
     * looked for once on the counting thread on a connection of its own; made there unless the database is
     * SQLite, where building one holds the whole database and so every chart write: there it is only said,
     * once, that they are missing. Each statement is given up after {@link #INDEX_TIMEOUT_S} and on
     * PostgreSQL its lock after {@link #INDEX_LOCK_TIMEOUT}: while it builds, the counts of opens (never a
     * chart) wait for it, {@link #INDEX_TIMEOUT_S} at most. One that cannot be made is logged once and
     * tried again after {@link #INDEX_RETRY_MS}: the counts work without it, only slower.
     */
    void ensureIndex() {
        long now = clock.getAsLong();
        if (indexed || indexTried && now - indexTriedAt < INDEX_RETRY_MS) {
            return;
        }
        indexTriedAt = now;
        indexTried = true;
        try (Connection c = views.open(false)) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            String t = StoreSchema.cased(viewTable, upper);
            if (isSqlite(c)) {
                indexed = true;
                if (!hasIndex(c, t, StoreSchema.cased(viewIndex(prefix), upper))
                        || !hasIndex(c, t, StoreSchema.cased(dayIndex(prefix), upper))) {
                    log.infof("The table %s lacks its index %s or %s (it was made before they were made with it), so "
                        + "usage counts and the daily prune read more of it. On SQLite they are not added to a table "
                        + "in use: drop the table to have it made again with them, which forgets its opens.", viewTable,
                        viewIndex(prefix), dayIndex(prefix));
                }
                if (!hasIndex(c, StoreSchema.cased(table, upper), StoreSchema.cased(deletedIndex(prefix), upper))) {
                    log.infof("The table %s lacks its index %s (it was made before it was made with it), so the list "
                        + "of charts deleted lately reads the whole table. On SQLite it is not added to a table in use.",
                        table, deletedIndex(prefix));
                }
                return;
            }
            ensureIndexes(c, upper);
            ensureDeletedIndex(c, prefix, upper);
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            indexProblem(e);
        }
    }

    private void indexProblem(Throwable e) {
        if (!indexProblemLogged) {
            indexProblemLogged = true;
            log.warnf("The indexes %s and %s of the table %s could not be made, so usage counts read more of it: %s",
                viewIndex(prefix), dayIndex(prefix), viewTable, e.toString());
        }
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
        boolean postgres = isPostgres(c);
        try (Statement st = c.createStatement()) {
            try {
                st.setQueryTimeout(INDEX_TIMEOUT_S);
            } catch (SQLException e) {
                // (A driver without query timeouts.)
            }
            if (postgres) {
                st.execute("SET lock_timeout = '" + INDEX_LOCK_TIMEOUT + "'");
            }
            try {
                st.execute("CREATE INDEX " + index + " ON " + table + " (" + columns + ")");
            } finally {
                if (postgres) {
                    st.execute("RESET lock_timeout");
                }
            }
        } catch (SQLException e) {
            if (!hasIndex(c, table, index)) {
                throw e;
            }
        }
    }

    private static boolean isPostgres(Connection c) {
        return productHas(c, "postgres");
    }

    private static boolean isSqlite(Connection c) {
        return productHas(c, "sqlite");
    }

    private static boolean productHas(Connection c, String name) {
        try {
            return c.getMetaData().getDatabaseProductName().toLowerCase(Locale.ROOT).contains(name);
        } catch (SQLException | RuntimeException e) {
            return false;
        }
    }

    /**
     * Whether the database lists an index {@code index} (ignoring case) of exactly the table {@code table}
     * in the connection's own catalog and schema (another database or schema on the same server, as
     * MySQL's, may have a table of that name with such an index). On Oracle from its catalog view of the
     * connection's schema ({@link #oracleIndex}), since its driver's index list reads the table's
     * statistics; elsewhere from the driver's index list without them.
     */
    static boolean hasIndex(Connection c, String table, String index) throws SQLException {
        if (productHas(c, "oracle")) {
            return oracleIndex(c, table, index);
        }
        try (ResultSet rs = c.getMetaData().getIndexInfo(TableClaims.catalogOf(c), TableClaims.schemaOf(c), table,
                false, true)) {
            while (rs.next()) {
                if (table.equals(rs.getString("TABLE_NAME")) && index.equalsIgnoreCase(rs.getString("INDEX_NAME"))) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Whether Oracle's catalog lists the index for the table in the connection's own schema
     * ({@code ALL_INDEXES} by owner, or {@code USER_INDEXES} when the connection names no schema): one
     * small query, given up after {@link #INDEX_TIMEOUT_S}.
     */
    private static boolean oracleIndex(Connection c, String table, String index) throws SQLException {
        String schema = TableClaims.schemaOf(c);
        String sql = schema == null ? "SELECT index_name FROM user_indexes WHERE table_name = ?"
            : "SELECT index_name FROM all_indexes WHERE table_name = ? AND table_owner = ?";
        try (PreparedStatement ps = ChartStore.prepare(c, sql, INDEX_TIMEOUT_S)) {
            ps.setString(1, table);
            if (schema != null) {
                ps.setString(2, schema);
            }
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    if (index.equalsIgnoreCase(rs.getString(1))) {
                        return true;
                    }
                }
            }
        }
        return false;
    }

    // ----- counting start -----

    /**
     * When this table started counting opens (epoch ms): before it, nothing says whether a chart was
     * opened. Kept for {@link #MARKERS_MAX_AGE_MS} once read (so a marker changed on the database, or the
     * opens another gateway lost, are taken within a minute); else read on a connection of its own, {@code budget} run before the
     * connection is taken and {@code step} before each statement (either throws to stop the read), each
     * statement given up after {@code timeoutS}; a table without a marker gets it now, at its earliest
     * open counted or else now. The markers of the opens lost are read with it. Throws why usage counts
     * are unavailable.
     */
    long countingSince(ChartStore.Check budget, ChartStore.Check step, IntSupplier timeoutS) throws Exception {
        long since = countingSince;
        if (since > 0 && clock.getAsLong() - markersReadAt < MARKERS_MAX_AGE_MS) {
            return since;
        }
        budget.run();
        try (Connection c = views.open(false)) {
            keepEarliest(countingSince(c, timeoutS, step, Long.MAX_VALUE));
            return countingSince;
        }
    }

    /** The counting start once read, else 0 (nothing is read). */
    long countingSinceKnown() {
        return countingSince;
    }

    /**
     * The counting start on {@code c}: its marker and those of the opens lost read in one statement; when
     * there is none, the earliest of now, {@code open} (the time of the open being counted, which may have
     * been captured a moment before; {@link Long#MAX_VALUE}: none) and the earliest open counted, then the
     * marker written (or, written meanwhile, read again). So no open counted is ever before it.
     * {@code step} runs before each statement.
     */
    private long countingSince(Connection c, IntSupplier timeoutS, ChartStore.Check step, long open)
            throws Exception {
        step.run();
        Long since = readMarkers(c, timeoutS.getAsInt());
        if (since != null) {
            if (since > open) {
                notAfter(c, open);
                return open;
            }
            return since;
        }
        long first = Math.min(clock.getAsLong(), open);
        step.run();
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MIN(last_at) FROM " + viewTable
                + " WHERE chart_id IS NOT NULL", timeoutS.getAsInt()); ResultSet rs = ps.executeQuery()) {
            if (rs.next()) {
                long earliest = rs.getLong(1);
                if (!rs.wasNull() && earliest > 0 && earliest < first) {
                    first = earliest;
                }
            }
        }
        step.run();
        long day = ChartUsage.dayOf(first);
        long start = first;
        try {
            update(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, NULL, 0, ?)",
                timeoutS.getAsInt(), ps -> {
                    ps.setString(1, COUNTING_SINCE);
                    ps.setLong(2, day);
                    ps.setLong(3, ChartUsage.weekOf(day));
                    ps.setLong(4, start);
                });
        } catch (SQLException e) {
            step.run();
            Long stored = readMarkers(c, timeoutS.getAsInt());
            if (stored == null) {
                throw e;
            }
            if (stored > open) {
                notAfter(c, open);
                return open;
            }
            return stored;
        }
        return first;
    }

    /**
     * The table's markers in one statement: when it started counting (null: no marker), and the opens
     * lost that its markers keep ({@link #marked}).
     */
    private Long readMarkers(Connection c, int timeoutS) throws SQLException {
        Long since = null;
        long first = 0;
        long last = 0;
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT view_id, last_at FROM " + viewTable
                + " WHERE view_id IN (?, ?, ?)", timeoutS)) {
            ps.setString(1, COUNTING_SINCE);
            ps.setString(2, LOST_FIRST);
            ps.setString(3, LOST_LAST);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    String id = rs.getString(1);
                    long at = rs.getLong(2);
                    if (rs.wasNull()) {
                        continue;
                    }
                    if (COUNTING_SINCE.equals(id)) {
                        since = at;
                    } else if (LOST_FIRST.equals(id)) {
                        first = at;
                    } else if (LOST_LAST.equals(id)) {
                        last = at;
                    }
                }
            }
        }
        marked = first > 0 && last >= first ? new Lost(first, last) : null;
        return since;
    }

    // ----- reads -----

    /**
     * Of each of these charts that was opened: its opens and distinct viewers from {@code firstDay} on,
     * read by chart and day ({@code view_day >= firstDay} in the WHERE, so the index bounds it), and
     * when it was last opened (any day kept, read from its newest day's rows only, {@link #newestDay}),
     * each in statements of at most {@link ChartStore#MAX_IDS}
     * ids. {@code budget} runs before the connection is taken and after the last statement, {@code step}
     * before each statement (either throws to stop the read there), and each statement is given up after
     * {@code timeoutS} seconds.
     */
    Map<String, ChartUsage.Counts> openCounts(Collection<String> chartIds, long firstDay, ChartStore.Check budget,
            ChartStore.Check step, IntSupplier timeoutS) throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(chartIds));
        Map<String, ChartUsage.Counts> out = new HashMap<>();
        if (all.isEmpty()) {
            return out;
        }
        Map<String, long[]> recent = new HashMap<>();
        Map<String, Long> last = new HashMap<>();
        budget.run();
        try (Connection c = views.open(false)) {
            for (List<String> part : ChartStore.batches(all)) {
                step.run();
                // (The day a number of ours, written in: a batch binds its ids only, at most MAX_IDS.)
                String sql = "SELECT chart_id, SUM(opens), COUNT(DISTINCT viewer) FROM " + viewTable + " WHERE "
                    + "view_day >= " + firstDay + " AND " + ChartStore.in("chart_id", part.size()) + " GROUP BY chart_id";
                try (PreparedStatement ps = ChartStore.prepare(c, sql, timeoutS.getAsInt())) {
                    bind(ps, part);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            recent.put(rs.getString(1), new long[] {rs.getLong(2), rs.getLong(3)});
                        }
                    }
                }
                step.run();
                String latest = "SELECT chart_id, MAX(last_at) FROM " + viewTable + " v WHERE "
                    + ChartStore.in("chart_id", part.size()) + " AND " + newestDay("v.chart_id") + " GROUP BY chart_id";
                try (PreparedStatement ps = ChartStore.prepare(c, latest, timeoutS.getAsInt())) {
                    bind(ps, part);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            last.put(rs.getString(1), rs.getLong(2));
                        }
                    }
                }
            }
            budget.run();
        }
        for (Map.Entry<String, Long> e : last.entrySet()) {
            long[] r = recent.getOrDefault(e.getKey(), new long[] {0, 0});
            out.put(e.getKey(), new ChartUsage.Counts(r[0], r[1], e.getValue()));
        }
        return out;
    }

    /**
     * The rows of a chart's newest day of opens: an open's {@code last_at} falls on its row's day, so the
     * latest open is among them. Found by the index by chart and day ({@link #viewIndex}), so when a chart
     * was last opened reads one day's rows, never all its days.
     */
    private String newestDay(String chartColumn) {
        return "view_day = (SELECT MAX(w.view_day) FROM " + viewTable + " w WHERE w.chart_id = " + chartColumn + ")";
    }

    private static void bind(PreparedStatement ps, List<String> ids) throws SQLException {
        for (int i = 0; i < ids.size(); i++) {
            ps.setString(i + 1, ids.get(i));
        }
    }

    /** How many rows {@link #weeklyOpens} reads at most: its weeks, their total and the latest open. */
    static final int WEEKLY_ROWS = ChartUsage.WEEKS + 3;

    /**
     * A chart's opens per week from {@code firstWeek} on (each week's opens and distinct viewers), over
     * those weeks together, and when it was last opened (any day kept), all from one statement, so the
     * weeks and their total are read together: a row per week, one of the weeks together (week -1) and one
     * of the newest day ({@link #newestDay}, week -2), grouped in the database, so at most
     * {@link #WEEKLY_ROWS} rows come back however many people opened it. {@code step} runs once the
     * connection is taken, right before the statement (it throws to stop the read). The viewers of the
     * weeks together are kept within what the weeks say (at least the most of one week, at most all of
     * them added up).
     */
    ChartUsage.Report weeklyOpens(String chartId, long firstWeek, long now, ChartStore.Check step) throws Exception {
        Map<Long, ChartUsage.Counts> weeks = new HashMap<>();
        long opens = 0;
        long most = 0;
        long added = 0;
        long viewers = 0;
        long last = 0;
        // (The week a number of ours, written in.)
        String recent = " FROM " + viewTable + " WHERE chart_id = ? AND view_week >= " + firstWeek;
        String sql = "SELECT view_week, COUNT(DISTINCT viewer), SUM(opens), MAX(last_at)" + recent
            + " GROUP BY view_week UNION ALL SELECT -1, COUNT(DISTINCT viewer), SUM(opens), MAX(last_at)" + recent
            + " UNION ALL SELECT -2, COUNT(DISTINCT viewer), SUM(opens), MAX(last_at) FROM " + viewTable
            + " v WHERE v.chart_id = ? AND " + newestDay("v.chart_id");
        try (Connection c = views.open(false)) {
            step.run();
            try (PreparedStatement ps = ChartStore.prepare(c, sql)) {
                ps.setMaxRows(WEEKLY_ROWS);
                ps.setString(1, chartId);
                ps.setString(2, chartId);
                ps.setString(3, chartId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        long week = rs.getLong(1);
                        long people = rs.getLong(2);
                        long n = rs.getLong(3);
                        last = Math.max(last, rs.getLong(4));
                        if (week == -1) {
                            viewers = people;
                        } else if (week >= 0) {
                            weeks.put(week, new ChartUsage.Counts(n, people, 0));
                            opens += n;
                            most = Math.max(most, people);
                            added += people;
                        }
                    }
                }
            }
        }
        viewers = Math.max(most, Math.min(added, viewers));
        return new ChartUsage.Report(ChartUsage.weeks(weeks, now), new ChartUsage.Counts(opens, viewers, last));
    }

    /** A chart nobody opened lately ({@link #unused}), with when it was last opened (0: not in the days kept). */
    record UnusedChart(ChartRecord chart, long lastOpened) {}

    /**
     * The charts, not deleted, made and last saved before {@code since} (epoch ms: saving is use) that
     * nobody opened since then: least recently opened first (those not opened in the days kept first),
     * then the oldest made, then by id; at most {@code limit}. One statement: each chart's recent opens
     * looked up by the index of chart and day, and its last open from its newest day ({@link #newestDay}).
     * {@code step} runs once the connection is taken, right before the statement (it throws to stop it).
     */
    List<UnusedChart> unused(long since, int limit, ChartStore.Check step) throws Exception {
        String sql = "SELECT * FROM (SELECT " + ChartStore.SUMMARY_COLUMNS + ", (SELECT MAX(v.last_at) FROM " + viewTable
            + " v WHERE v.chart_id = c.chart_id AND " + newestDay("v.chart_id") + ") AS last_open FROM " + table
            + " c WHERE " + ChartStore.NOT_DELETED + " AND COALESCE(created_at, 0) < ? AND COALESCE(updated_at, 0) < ? AND NOT EXISTS (SELECT 1 FROM "
            + viewTable + " v WHERE v.chart_id = c.chart_id AND v.view_day >= ? AND v.last_at >= ?)) u "
            + "ORDER BY CASE WHEN last_open IS NULL THEN 0 ELSE 1 END, last_open, created_at, chart_id";
        List<UnusedChart> out = new ArrayList<>();
        try (Connection c = views.open(false)) {
            step.run();
            try (PreparedStatement ps = ChartStore.prepare(c, sql)) {
                ps.setMaxRows(limit);
                ps.setFetchSize(Math.min(limit, 1000));
                ps.setLong(1, since);
                ps.setLong(2, since);
                ps.setLong(3, ChartUsage.dayOf(since));
                ps.setLong(4, since);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next() && out.size() < limit) {
                        ChartRecord r = ChartStore.read(rs, false);
                        long lastOpen = rs.getLong("last_open");
                        out.add(new UnusedChart(r, rs.wasNull() ? 0 : lastOpen));
                    }
                }
            }
        }
        return out;
    }
}
