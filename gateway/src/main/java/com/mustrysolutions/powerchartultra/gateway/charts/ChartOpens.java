package com.mustrysolutions.powerchartultra.gateway.charts;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.function.IntSupplier;
import java.util.function.LongConsumer;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The table of chart opens of one chart table ({@code <prefix>chart_view}, {@link StoreSchema#VIEW_COLUMNS}):
 * an open counted, the old ones pruned, the counts of a list and of one chart, and the charts nobody
 * opens. It reads and writes through the store's side table ({@link ChartStore.SideTable}): saved
 * charts work without it. Its indexes (by chart and day, and by day for the prune) are made with the
 * table, while it is new and empty ({@link #made}); a table that exists without them gets them on the
 * counting threads in a turn of its own after a count ({@link #ensureIndex}, asked by {@link ChartViews}),
 * never on SQLite. Its marker of when it started counting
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
    /**
     * What {@link #tableIdentity} puts before the table's own id, so it is never a connection's name. The id
     * is the {@code viewer} of the {@link #COUNTING_SINCE} marker: a random id written with it, in the same
     * statement, and never changed (a marker from a build before it gets one once). A table made again, or
     * wiped, gets a new one with its new marker.
     */
    static final String TABLE_ID_KEY = "id\u0000";

    /** How long a failed index waits before the counting thread tries it again. */
    static final long INDEX_RETRY_MS = 60 * 60_000;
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

        /**
         * What of this falls at or after {@code start}: null when the latest is before it, else the first
         * moved up to it when earlier. So opens lost long before a window never widen what is said of it.
         */
        Lost within(long start) {
            return last < start ? null : first >= start ? this : new Lost(start, last);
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
    /** The gateway connection the table is reached through, in lower case (null: not known). */
    private final String connection;

    /**
     * The database this table was last reached on ({@link #databaseOf}), learned by the store's check of its
     * tables and by every count; null until then. {@link ChartViews} counts one open of a database at a time.
     */
    private volatile String database;
    /**
     * The id this table's marker holds ({@link #TABLE_ID_KEY}), as last read or written on the database the
     * connection is set to; null until then.
     */
    private volatile String tableId;
    /** Why the last prune of this table failed (null: none failed since one went through). */
    private volatile String pruneProblem;
    /** Whether the index is there; when it was last tried; whether its failure was logged. */
    private volatile boolean indexed;
    private volatile long indexTriedAt;
    private volatile boolean indexTried;
    private volatile boolean indexProblemLogged;

    ChartOpens(String prefix, String table, String viewTable, ChartStore.SideTable views, LongSupplier clock,
            String usageTable) {
        this(prefix, table, viewTable, views, clock, usageTable, null);
    }

    /** As above, its database known by the name of its gateway connection ({@code connection}) until reached. */
    ChartOpens(String prefix, String table, String viewTable, ChartStore.SideTable views, LongSupplier clock,
            String usageTable, String connection) {
        this.connection = connection == null || connection.isEmpty() ? null : connection.toLowerCase(java.util.Locale.ROOT);
        this.prefix = prefix;
        this.table = table;
        this.viewTable = viewTable;
        this.views = views;
        this.clock = clock;
        this.usageTable = usageTable;
    }

    /**
     * This chart table by the name its configuration reaches it under: the connection's name and the
     * table, the same for every configuration of that connection and prefix. {@link ChartViews} keeps the
     * opens of a table under it only until it knows {@link #tableIdentity}.
     */
    String usageTable() {
        return usageTable;
    }

    /** The opens table's name. */
    String viewTable() {
        return viewTable;
    }

    /**
     * This chart table by the id its own marker holds ({@link #TABLE_ID_KEY}), so the same for every connection
     * to it, whatever its name, URL form or options, and another for any other table; null until a count or a
     * guarded read reached it. What {@link OpenLedger} keeps the opens lost under: nothing in it is derived
     * from a connection's URL.
     */
    String tableIdentity() {
        String id = tableId;
        return id == null ? null : TABLE_ID_KEY + id;
    }

    /**
     * What {@link ChartViews} counts this table's opens under, one at a time, and {@link UsageThreads} reads
     * its open counts under: its database ({@link #databaseOf}) once a connection to it was taken, so the
     * tables of one database share it; before that (never once the store was used, as after a start while the
     * database is down) the name of the gateway connection it is reached through, so the stores of one
     * connection share one turn too (a clean-up's check of their tables), else this table's own
     * {@link #usageTable}. Fairness only: a URL written in two forms, or one database behind two connections,
     * gives it two lanes, which only lets it take two turns, never loses or mixes an open.
     */
    String countingLane() {
        String db = database;
        return db != null ? db : connection != null ? "connection\u0000" + connection : "table\u0000" + usageTable;
    }

    /** The database {@code c} is on noted as this table's ({@link #countingLane}). */
    void reachedOn(Connection c) {
        database = databaseOf(c);
    }

    // ----- counting (the counting thread) -----

    /**
     * Counts one open of a chart by a viewer ({@link ChartViews#viewerOf}) at {@code at}: its row for
     * that UTC day and viewer gets one more, or is made with one. The marker is written first when the
     * table has none, never later than the open ({@link #countingSince(Connection, IntSupplier,
     * ChartStore.Check, long)}), and moved back to it when a guarded read wrote it later than an open
     * counted after ({@link #notAfter}); the opens lost {@code keep} (null: none) written to their markers
     * once it went through ({@link #keepLost}); never the indexes nor a prune, which {@link ChartViews} asks
     * for in a turn of their own after it ({@link #ensureIndex}, {@link #pruneOldestDay}). Throws when the
     * open could not be counted; once its statement went through, a failure closing a statement or the
     * connection is only logged ({@link #update}, {@link #close}), so an open is never counted twice nor
     * taken as lost. Returns whether the opens lost {@code keep} are in its markers now (true for none).
     */
    boolean countOpen(String chartId, String viewer, long at, Lost keep) throws Exception {
        return countOpen(chartId, viewer, at, keep, null, false);
    }

    /**
     * As above, for an open of a chart read beside the table's id {@code queuedFor} ({@link #tableOn}, in
     * {@link #tableIdentity}'s form; null: none then). The markers are read first on the count's own
     * connection, every time: a table without its marker (emptied in place, or made again) gets a new one now,
     * with a new id and the counting start now. An open asked for another
     * id than the one the connection reaches then (the table emptied or made again, or the connection set to
     * another database) is not written: a {@link Moved} is thrown, and it is lost for the table it was asked for.
     * {@code daily}: the browser's daily open of a chart on screen, counted once per viewer, chart and UTC day at
     * most: nothing is written when the viewer's row of that day is there already (counted, as its open was).
     */
    boolean countOpen(String chartId, String viewer, long at, Lost keep, String queuedFor, boolean daily)
            throws Exception {
        long day = ChartUsage.dayOf(at);
        String id = ChartStore.key(chartId, Long.toString(day), viewer);
        Connection c = views.open(true);
        boolean counted = false;
        // (Whether the opens lost are in the markers as read or written on this very connection.)
        boolean inMarkers = false;
        try {
            database = databaseOf(c);
            Markers[] seen = new Markers[1];
            countingSince(c, () -> ChartStore.QUERY_TIMEOUT_S, ChartStore.Check.NONE, at, seen);
            Markers here = seen[0];
            String now = here == null ? null : here.id();
            // (By the id this very connection read, never the one kept for the table, which another thread
            // may have read on another connection meanwhile.)
            if (queuedFor != null && (now == null || !queuedFor.equals(TABLE_ID_KEY + now))) {
                throw new Moved();
            }
            if (daily ? !hasRow(c, id) : !addOpen(c, id, at)) {
                insertOpen(c, id, chartId, day, viewer, at, daily);
            }
            counted = true;
            // (Only what falls within the days the opens lost are kept: older ones never widen the markers.)
            keep = keep == null ? null : keep.within(at - OpenLedger.KEEP_MS);
            inMarkers = keep == null || keepLost(c, keep, here == null ? null : here.lost());
        } catch (Exception | Error e) {
            if (!counted) {
                try {
                    c.close();
                } catch (SQLException s) {
                    e.addSuppressed(s);
                }
                if (!(e instanceof Moved)) {
                    // (The table may be gone, dropped or wiped: checked again by a count a minute later.)
                    views.checkAgain();
                }
                throw e;
            }
            log.debugf("An open was counted in %s, but what followed failed: %s", viewTable, e.toString());
        }
        close(c, viewTable);
        return keep == null || inMarkers;
    }

    /**
     * An open asked for one table that the connection no longer reaches ({@link #countOpen}): nothing was
     * written, and the open is lost for the table it was asked for.
     */
    static final class Moved extends Exception {
        Moved() {
            super("The connection reaches another chart table than the one this open was counted for.", null,
                false, false);
        }
    }

    /**
     * Which database {@code c} is on, as a key that names nothing ({@link DatabaseLane#database}): for the
     * counting lanes only, never what the opens lost are kept under ({@link #tableIdentity}).
     */
    static String databaseOf(Connection c) {
        return DatabaseLane.database(c);
    }

    /** The counting start moved back to {@code at} when it is later (one counted before it was written). */
    private void notAfter(Connection c, long at) throws SQLException {
        update(c, "UPDATE " + viewTable + " SET last_at = ? WHERE view_id = ? AND last_at > ?",
            ChartStore.QUERY_TIMEOUT_S, ps -> {
                ps.setLong(1, at);
                ps.setString(2, COUNTING_SINCE);
                ps.setLong(3, at);
            });
    }

    private void insertOpen(Connection c, String id, String chartId, long day, String viewer, long at, boolean daily)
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
            // (Counted at the same moment elsewhere, another gateway on the table say: the row is there now, and
            // a daily open adds nothing to it. Only the statement's own failure gets here: one closing it after it
            // went through is only logged.)
            if (daily ? !hasRow(c, id) : !addOpen(c, id, at)) {
                throw e;
            }
        }
    }

    /** Whether the row of {@code id} (a chart, day and viewer, {@link ChartStore#key}) is there. */
    private boolean hasRow(Connection c, String id) throws SQLException {
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT 1 FROM " + viewTable + " WHERE view_id = ?",
                ChartStore.QUERY_TIMEOUT_S)) {
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next();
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
     * Removes the counted opens of the oldest day before {@code firstDay}, never a marker; whether there was
     * such a day. One day a step, so a backlog of many goes in bounded statements (the caller takes as many
     * steps as it gives itself), each found by the index by day ({@link StoreSchema#dayIndex}) and given up
     * after {@link #PRUNE_TIMEOUT_S}. Throws when a statement fails; a day removed before stays removed.
     */
    boolean pruneOldestDay(long firstDay) throws Exception {
        try (Connection c = views.open(true)) {
            long oldest;
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MIN(view_day) FROM " + viewTable
                    + " WHERE view_day < ? AND chart_id IS NOT NULL", PRUNE_TIMEOUT_S)) {
                ps.setLong(1, firstDay);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next()) {
                        return false;
                    }
                    oldest = rs.getLong(1);
                    if (rs.wasNull()) {
                        return false;
                    }
                }
            }
            try (PreparedStatement ps = ChartStore.prepare(c, "DELETE FROM " + viewTable
                    + " WHERE view_day <= ? AND chart_id IS NOT NULL", PRUNE_TIMEOUT_S)) {
                ps.setLong(1, oldest);
                ps.executeUpdate();
            }
            return true;
        }
    }

    /** The prune of this table failed with {@code e} (from {@link ChartViews}); null: one went through. */
    void pruneFailed(Throwable e) {
        pruneProblem = e == null ? null : "Opens older than " + ChartUsage.KEEP_DAYS + " days could not be removed "
            + "from " + viewTable + " (tried again in an hour; give the connection's user the right to delete "
            + "from it if it lacks it): " + e.getMessage();
    }

    /** Why the last prune of this table failed, for the configuration's status (null: none did). */
    String pruneProblem() {
        return pruneProblem;
    }

    /**
     * The opens lost {@code keep} written to this table's markers, on the connection a count just went
     * through on: each marker keeps the first or the latest of what it held and what is lost, both written in
     * one transaction or neither; but what they held before the days the opens lost are kept
     * ({@link OpenLedger#KEEP_MS}, read first) never widens them: the first moves up to the start of those
     * days, or, when the latest is before it too, both start again from {@code keep}. A failure leaves them
     * for the next count, logged at debug (the open itself was counted). {@code stored}: what the markers
     * held as the count read them on {@code c}. Whether they hold {@code keep} now, as read or written on
     * {@code c}.
     */
    private boolean keepLost(Connection c, Lost keep, Lost stored) {
        long window = keep.last() - OpenLedger.KEEP_MS;
        if (stored != null && stored.covers(keep)) {
            return true;
        }
        Lost kept = stored == null ? null : stored.within(window);
        Lost want = kept == null ? keep : keep.with(kept);
        // (Both markers in one transaction: never one without the other, as a failure between them would leave.)
        boolean auto = true;
        try {
            auto = c.getAutoCommit();
            if (auto) {
                c.setAutoCommit(false);
            }
            mark(c, LOST_FIRST, want.first(), true, window);
            mark(c, LOST_LAST, want.last(), false, window);
            if (auto) {
                c.commit();
            }
            return true;
        } catch (SQLException | RuntimeException e) {
            if (auto) {
                try {
                    c.rollback();
                } catch (SQLException r) {
                    e.addSuppressed(r);
                }
            }
            log.debugf("The opens lost in %s were not written to it: %s", viewTable, e.toString());
            return false;
        } finally {
            if (auto) {
                try {
                    c.setAutoCommit(true);
                } catch (SQLException e) {
                    log.debugf("The connection to %s could not be given back as it was: %s", viewTable, e.toString());
                }
            }
        }
    }

    /**
     * The marker {@code id} set to {@code at}, unless it holds an earlier ({@code first}) or a later time
     * (an earlier first only from {@code window} on: one before it is replaced): made when there is none
     * (read, never told by an update's count: a database that reports the rows an update changed, not those
     * it found, says none for a marker that keeps its time), then updated.
     */
    private void mark(Connection c, String id, long at, boolean first, long window) throws SQLException {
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
        String keep = first ? "last_at > ? OR last_at < ?" : "last_at < ? OR last_at < ?";
        update(c, "UPDATE " + viewTable + " SET last_at = CASE WHEN last_at IS NULL OR " + keep
            + " THEN ? ELSE last_at END WHERE view_id = ?", ChartStore.QUERY_TIMEOUT_S, ps -> {
                ps.setLong(1, at);
                ps.setLong(2, first ? window : at);
                ps.setLong(3, at);
                ps.setString(4, id);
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
    boolean openedSince(String chartId, long since, String exceptViewer, ChartStore.Check step, IntSupplier timeoutS)
            throws Exception {
        try (Connection c = views.open(false, timeoutS)) {
            step.run();
            // (Its days from that of {@code since} only, by the index by chart and day: an open at or after
            // it falls on one of them. The day a number of ours, written in.)
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MAX(last_at) FROM " + viewTable
                    + " WHERE chart_id = ? AND view_day >= " + ChartUsage.dayOf(since)
                    + (exceptViewer == null ? "" : " AND viewer <> ?"), timeoutS.getAsInt())) {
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

    /**
     * Both indexes of the opens table on {@code c}, each made unless it is there ({@link #ensureIndex});
     * one that fails is thrown naming it ({@link IndexFailed}).
     */
    private void ensureIndexes(Connection c, boolean upper) throws SQLException {
        String t = StoreSchema.cased(viewTable, upper);
        ensureOne(c, t, StoreSchema.viewIndex(prefix), upper, "chart_id, view_day");
        ensureOne(c, t, StoreSchema.dayIndex(prefix), upper, "view_day");
    }

    private static void ensureOne(Connection c, String table, String index, boolean upper, String columns)
            throws SQLException {
        try {
            TableIndexes.ensure(c, table, StoreSchema.cased(index, upper), columns);
        } catch (SQLException | RuntimeException | AbstractMethodError e) {
            throw new IndexFailed(index, e);
        }
    }

    /** An index of the opens table that could not be made, by its name. */
    static final class IndexFailed extends SQLException {
        final String index;

        IndexFailed(String index, Throwable cause) {
            super(cause.toString(), cause);
            this.index = index;
        }
    }

    /**
     * The table was just made (it did not exist before the store's tables were checked), new and empty:
     * its indexes made now, in the same setup, so no later statement builds them over rows
     * ({@link #ensureIndex} only for a table that exists without them). A failure is logged once and left
     * to that later try.
     */
    void made(Connection c, boolean upper) {
        forget();
        try {
            ensureIndexes(c, upper);
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            indexProblem(e);
        }
    }

    /**
     * The indexes of a table that exists without them (made before they were made with the table),
     * looked for once on the counting threads, in a turn of their own after a count ({@link ChartViews}), on a
     * connection of its own; made there unless the database is
     * SQLite, where building one holds the whole database and so every chart write: there it is only said,
     * once, that they are missing. Each statement is given up after {@link TableIndexes#INDEX_TIMEOUT_S} and
     * on PostgreSQL its lock after {@link TableIndexes#INDEX_LOCK_TIMEOUT}: while it builds, the counts of
     * that database's opens (never a chart) wait in their queue, {@link TableIndexes#INDEX_TIMEOUT_S} at most,
     * none of them taken in hand (and none at shutdown, which skips it). One that cannot be
     * made is logged once and tried again after {@link #INDEX_RETRY_MS}: the counts work without it, only
     * slower. (The chart table's own index is the store's, {@link ChartStore#ensureSchema}.)
     */
    void ensureIndex() {
        long now = clock.getAsLong();
        if (!indexDue()) {
            return;
        }
        indexTriedAt = now;
        indexTried = true;
        try (Connection c = views.open(false)) {
            boolean upper = c.getMetaData().storesUpperCaseIdentifiers();
            String t = StoreSchema.cased(viewTable, upper);
            if (TableIndexes.isSqlite(c)) {
                indexed = true;
                if (!TableIndexes.has(c, t, StoreSchema.cased(StoreSchema.viewIndex(prefix), upper))
                        || !TableIndexes.has(c, t, StoreSchema.cased(StoreSchema.dayIndex(prefix), upper))) {
                    log.infof("The table %s lacks its index %s or %s (it was made before they were made with it), so "
                        + "usage counts and the daily prune read more of it. On SQLite they are not added to a table "
                        + "in use: drop the table to have it made again with them, which forgets its opens.", viewTable,
                        StoreSchema.viewIndex(prefix), StoreSchema.dayIndex(prefix));
                }
                return;
            }
            ensureIndexes(c, upper);
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            indexProblem(e);
        }
    }

    /**
     * Whether {@link #ensureIndex} has anything to do: the indexes not known to be there, and not tried in the
     * last {@link #INDEX_RETRY_MS}. Reads nothing.
     */
    boolean indexDue() {
        return !indexed && !(indexTried && clock.getAsLong() - indexTriedAt < INDEX_RETRY_MS);
    }

    /**
     * What was read of a table that is made again (dropped, then made by a check of the tables): its counting
     * start and markers are read again, so a count writes its marker anew, and its indexes are its new ones.
     */
    private synchronized void forget() {
        tableId = null;
        indexed = false;
        indexTried = false;
    }

    /** An index that could not be made, logged once by its name (either, when the failure names none). */
    private void indexProblem(Throwable e) {
        if (!indexProblemLogged) {
            indexProblemLogged = true;
            if (e instanceof IndexFailed f) {
                log.warnf("The index %s of the table %s could not be made, so usage counts read more of it: %s",
                    f.index, viewTable, String.valueOf(f.getCause()));
            } else {
                log.warnf("The indexes %s and %s of the table %s could not be made, so usage counts read more of it: %s",
                    StoreSchema.viewIndex(prefix), StoreSchema.dayIndex(prefix), viewTable, e.toString());
            }
        }
    }

    // ----- counting start -----

    /**
     * The counting start and the opens lost as one request reads them ({@link #freshMarkers}): what a clean-up
     * list or delete decides on, with the table they are of ({@link #tableIdentity}'s form; null: none read).
     * Nothing of them is kept for the table: each request reads its own.
     */
    record Read(long since, Lost lost, String table) {}

    /**
     * When this table started counting opens (epoch ms; before it, nothing says whether a chart was opened)
     * and the markers of the opens lost, read from the database as it is now on a connection of its own,
     * never kept: so a table wiped or made again counts its days again. {@code budget} runs before the
     * connection is taken and {@code step} before each statement (either throws to stop the read), each
     * statement given up after {@code timeoutS}; a table without a marker gets it now, at its earliest open
     * counted or else now. The clean-up's gate and warning.
     */
    Read freshMarkers(ChartStore.Check budget, ChartStore.Check step, IntSupplier timeoutS) throws Exception {
        budget.run();
        try (Connection c = views.open(false, timeoutS)) {
            database = databaseOf(c);
            return startOn(c, timeoutS, step);
        }
    }

    /**
     * The counting start and the markers on {@code c} ({@link #freshMarkers}), so a read of counts that
     * follows on {@code c} is of that very table. Its failure, the start not known, is a {@link StartUnknown}.
     */
    private Read startOn(Connection c, IntSupplier timeoutS, ChartStore.Check step) throws Exception {
        Markers[] seen = new Markers[1];
        long read;
        try {
            read = countingSince(c, timeoutS, step, Long.MAX_VALUE, seen);
        } catch (SQLException e) {
            throw new StartUnknown(e);
        }
        Markers m = seen[0];
        return new Read(read, m == null ? null : m.lost(), m == null || m.id() == null ? null : TABLE_ID_KEY + m.id());
    }

    /** The counting start could not be read or written (its statement failed): no counts are told. */
    static final class StartUnknown extends Exception {
        StartUnknown(SQLException cause) {
            super(cause.getMessage(), cause);
        }
    }

    /**
     * The counting start on {@code c}: its marker and those of the opens lost read in one statement; when
     * there is none, the earliest of now, {@code open} (the time of the open being counted, which may have
     * been captured a moment before; {@link Long#MAX_VALUE}: none) and the earliest open counted, then the
     * marker written (or, written meanwhile, read again). So no open counted is ever before it.
     * {@code step} runs before each statement. {@code seen} (null: not asked) gets the markers as last read
     * on {@code c}.
     */
    private long countingSince(Connection c, IntSupplier timeoutS, ChartStore.Check step, long open, Markers[] seen)
            throws Exception {
        step.run();
        Long since = readMarkers(c, timeoutS.getAsInt(), seen);
        if (since != null && tableId == null) {
            giveId(c, timeoutS.getAsInt(), step, seen);
        }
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
        String made = java.util.UUID.randomUUID().toString();
        try {
            // (The table's own id written with it: one statement.)
            update(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, ?, 0, ?)",
                timeoutS.getAsInt(), ps -> {
                    ps.setString(1, COUNTING_SINCE);
                    ps.setLong(2, day);
                    ps.setLong(3, ChartUsage.weekOf(day));
                    ps.setString(4, made);
                    ps.setLong(5, start);
                });
            tableId = made;
            if (seen != null) {
                seen[0] = new Markers(start, seen[0] == null ? null : seen[0].lost(), made);
            }
        } catch (SQLException e) {
            step.run();
            Long stored = readMarkers(c, timeoutS.getAsInt(), seen);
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
     * The table's id given to a counting start marker written before ids were (a build before them): a random
     * one, only where it has none, then read again, so one written at the same moment elsewhere (another
     * thread, another gateway) is the one taken. {@code step} runs before each statement.
     */
    private void giveId(Connection c, int timeoutS, ChartStore.Check step, Markers[] seen) throws Exception {
        step.run();
        String made = java.util.UUID.randomUUID().toString();
        update(c, "UPDATE " + viewTable + " SET viewer = ? WHERE view_id = ? AND viewer IS NULL", timeoutS, ps -> {
            ps.setString(1, made);
            ps.setString(2, COUNTING_SINCE);
        });
        step.run();
        readMarkers(c, timeoutS, seen);
    }

    /**
     * The table's markers in one statement: when it started counting (null: no marker), the opens lost that
     * its markers keep and its id ({@link #tableId}, the counting start marker's
     * {@code viewer}: null when it has none yet); {@code seen} (null: not asked) given what was read.
     */
    private Long readMarkers(Connection c, int timeoutS, Markers[] seen) throws SQLException {
        Markers m = markersOn(c, timeoutS);
        if (seen != null) {
            seen[0] = m;
        }
        return m.since();
    }

    /**
     * The table's markers as read on {@code c} now: when it started counting (null: no marker), the opens
     * lost they keep and the table's id (null: none yet), which is kept for the table too ({@link #tableId}). A
     * marker of the opens lost without the other (one written before both were written
     * in one transaction) errs safe: a lone first is opens lost from then until now, a lone latest opens lost
     * up to it from as early as any.
     */
    private Markers markersOn(Connection c, int timeoutS) throws SQLException {
        Long since = null;
        long first = 0;
        long last = 0;
        String named = null;
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT view_id, last_at, viewer FROM " + viewTable
                + " WHERE view_id IN (?, ?, ?)", timeoutS)) {
            ps.setString(1, COUNTING_SINCE);
            ps.setString(2, LOST_FIRST);
            ps.setString(3, LOST_LAST);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    String id = rs.getString(1);
                    if (COUNTING_SINCE.equals(id)) {
                        String v = rs.getString(3);
                        named = v == null || v.isBlank() ? null : v;
                    }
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
        Lost lost = first > 0 && last >= first ? new Lost(first, last)
            : first > 0 ? new Lost(first, Math.max(first, clock.getAsLong()))
            : last > 0 ? new Lost(1, last)
            : null;
        tableId = named;
        return new Markers(since, lost, named);
    }

    /**
     * Longest the read of the table's id beside a chart may hold that chart's open (s): an opens table
     * locked by a write (a prune's DELETE escalated to a table lock) delays an open by this much at most.
     */
    static final int TABLE_ON_TIMEOUT_S = 1;
    /**
     * What {@link #tableOn} answers when the opens table was found (made, or found by its last check, also
     * one a failed read marked to be checked again) but its id could not be read in {@link #TABLE_ON_TIMEOUT_S}
     * or the read failed otherwise: the open is not counted, it is lost ({@link ChartViews#opened}). Never an
     * id: no table's id has this form.
     */
    static final String NOT_READ = "not-read";

    /**
     * The table's own id ({@link #tableIdentity}'s form) as its counting start marker holds it on {@code c},
     * read only, within {@link #TABLE_ON_TIMEOUT_S} where the driver honours a statement's timeout: null when
     * there is no marker or id yet, or the opens table could not be made (not read then, so the count goes on
     * and tries to make it, {@link ChartStore.SideTable#open}); {@link #NOT_READ} whenever the read failed or ran out of
     * time while the table was found, a second failure as the first. A failed read marks the table to be
     * checked again ({@link ChartStore.SideTable#checkAgain}), so one dropped meanwhile is made again a minute
     * later on the counting threads ({@link #recheck}). An open counted for an id goes only into that table
     * ({@link #countOpen}).
     */
    String tableOn(Connection c) {
        // (A table that could not be made has no id to read: no statement, so no failure logged on every open.)
        if (!views.found()) {
            return null;
        }
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT viewer FROM " + viewTable + " WHERE view_id = ?",
                TABLE_ON_TIMEOUT_S)) {
            ps.setString(1, COUNTING_SINCE);
            try (ResultSet rs = ps.executeQuery()) {
                String v = rs.next() ? rs.getString(1) : null;
                return v == null || v.isBlank() ? null : TABLE_ID_KEY + v;
            }
        } catch (Exception e) {
            log.debugf("The opens table's id was not read with a chart: %s", e.toString());
            // (Whatever the failure, a time out or another, while the table was found: NOT_READ every time, also
            // once an earlier failure marked it to be checked again, so no open of it is counted without the id
            // a clean-up asks by. A table dropped meanwhile fails so too: it is checked again on the counting
            // threads a minute later, made again when it is missing, ChartViews.opened, recheck.)
            boolean found = views.found();
            views.checkAgain();
            return found ? NOT_READ : null;
        }
    }

    /** Whether a read found the table may be gone and its check again is due ({@link #recheck}). */
    boolean recheckDue() {
        return views.recheckDue();
    }

    /**
     * The table checked again where a read found it may be gone and its minute has passed: found, it is
     * used as before; missing, made again (a new marker and id with the next open counted). On the counting
     * threads only (it may make the table). Never throws.
     */
    void recheck() {
        if (!views.recheckDue()) {
            return;
        }
        try (Connection c = views.open(true)) {
            log.debugf("The opens table %s was checked again", viewTable);
        } catch (Exception e) {
            log.debugf("The opens table %s could not be checked again: %s", viewTable, e.toString());
        }
    }

    /** What the markers hold as read on one connection ({@link #markersOn}). */
    private record Markers(Long since, Lost lost, String id) {}

    // ----- reads -----

    /**
     * Of each of these charts that was opened: its opens and distinct viewers from {@code firstDay} on,
     * read by chart and day ({@code view_day >= firstDay} in the WHERE, so the index bounds it), and
     * when it was last opened (any day kept, read from its newest day's rows only, {@link #newestDay}, by
     * one subquery per chart found by its key in the chart table, so no row of another chart is read),
     * each in statements of at most {@link ChartStore#MAX_IDS}
     * ids. {@code budget} runs before the connection is taken and after the last statement, {@code step}
     * before each statement (either throws to stop the read there), and each statement is given up after
     * {@code timeoutS} seconds. First, on the same connection, when the table started counting
     * ({@link #startOn}, a {@link StartUnknown} when it cannot be read or written), handed to {@code started}
     * as soon as it is read, so it is told even when the counts after it fail: the counts and their start are
     * of one table.
     */
    Counted openCounts(Collection<String> chartIds, long firstDay, ChartStore.Check budget, ChartStore.Check step,
            IntSupplier timeoutS, LongConsumer started) throws Exception {
        List<String> all = new ArrayList<>(new LinkedHashSet<>(chartIds));
        Map<String, ChartUsage.Counts> out = new HashMap<>();
        Map<String, long[]> recent = new HashMap<>();
        Map<String, Long> last = new HashMap<>();
        long since;
        budget.run();
        try (Connection c = views.open(false, timeoutS)) {
            database = databaseOf(c);
            since = startOn(c, timeoutS, step).since();
            started.accept(since);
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
                // (One subquery per chart of the batch, found by its key in the chart table: its newest day by
                // the index by chart and day, then that day's rows only.)
                // (Each subquery names only the query right around it, as Oracle before 12c asks.)
                String latest = "SELECT c.chart_id, (SELECT MAX(v.last_at) FROM " + viewTable + " v WHERE v.chart_id = c.chart_id AND "
                    + newestDay("v.chart_id") + ") AS last_open FROM " + table + " c WHERE " + ChartStore.in("c.chart_id", part.size());
                try (PreparedStatement ps = ChartStore.prepare(c, latest, timeoutS.getAsInt())) {
                    bind(ps, part);
                    try (ResultSet rs = ps.executeQuery()) {
                        while (rs.next()) {
                            long at = rs.getLong(2);
                            if (!rs.wasNull()) {
                                last.put(rs.getString(1), at);
                            }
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
        return new Counted(since, out);
    }

    /** A list's open counts and when the table they were read from started counting ({@link #openCounts}). */
    record Counted(long countingSince, Map<String, ChartUsage.Counts> opens) {}

    /**
     * The rows of a chart's newest day of opens: an open's {@code last_at} falls on its row's day, so the
     * latest open is among them. Found by the index by chart and day ({@link StoreSchema#viewIndex}), so when a chart
     * was last opened reads one day's rows, never all its days. {@code chartColumn} is a column of the query
     * right around it, never one further out: Oracle before 12c sees no further than that.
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
     * {@link #WEEKLY_ROWS} rows come back however many people opened it. First, on the same connection, when
     * the table started counting ({@link #startOn}, a {@link StartUnknown} when it cannot be read or written),
     * so the weeks and their start are of one table. {@code step} runs before each statement (it throws to
     * stop the read), each given up after {@code timeoutS} seconds, what is left of the caller's budget. The
     * viewers of the weeks together are kept within what the weeks say (at least the most of one week, at
     * most all of them added up).
     */
    Weekly weeklyOpens(String chartId, long firstWeek, long now, ChartStore.Check step, IntSupplier timeoutS)
            throws Exception {
        Map<Long, ChartUsage.Counts> weeks = new HashMap<>();
        long opens = 0;
        long most = 0;
        long added = 0;
        long viewers = 0;
        long last = 0;
        // (The weeks numbers of ours, written in: from the first week shown to the last, the week of now, so
        // the totals are the sum of the weeks shown, never of a week after it.)
        String recent = " FROM " + viewTable + " WHERE chart_id = ? AND view_week >= " + firstWeek
            + " AND view_week <= " + ChartUsage.lastWeek(now);
        String sql = "SELECT view_week, COUNT(DISTINCT viewer), SUM(opens), MAX(last_at)" + recent
            + " GROUP BY view_week UNION ALL SELECT -1, COUNT(DISTINCT viewer), SUM(opens), MAX(last_at)" + recent
            + " UNION ALL SELECT -2, COUNT(DISTINCT viewer), SUM(opens), MAX(last_at) FROM " + viewTable
            + " v WHERE v.chart_id = ? AND " + newestDay("v.chart_id");
        long since;
        try (Connection c = views.open(false, timeoutS)) {
            database = databaseOf(c);
            since = startOn(c, timeoutS, step).since();
            step.run();
            try (PreparedStatement ps = ChartStore.prepare(c, sql, timeoutS.getAsInt())) {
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
        return new Weekly(new ChartUsage.Report(ChartUsage.weeks(weeks, now), new ChartUsage.Counts(opens, viewers, last)),
            since);
    }

    /** A chart's weeks of opens and when the table they were read from started counting ({@link #weeklyOpens}). */
    record Weekly(ChartUsage.Report report, long countingSince) {}

    /** A chart nobody opened lately ({@link #unused}), with when it was last opened (0: not in the days kept). */
    record UnusedChart(ChartRecord chart, long lastOpened) {}

    /**
     * The charts, not deleted, made and last saved before {@code since} (epoch ms: saving is use) that
     * nobody opened since then: least recently opened first (those not opened in the days kept first),
     * then the oldest made, then by id; at most {@code limit}. One statement: each chart's recent opens
     * looked up by the index of chart and day, and its last open from its newest day ({@link #newestDay}).
     * {@code step} runs once the connection is taken, right before the statement (it throws to stop it);
     * {@code timeoutS} is the statement's query timeout, asked then.
     */
    List<UnusedChart> unused(long since, int limit, ChartStore.Check step, IntSupplier timeoutS) throws Exception {
        String sql = "SELECT * FROM (SELECT " + ChartStore.SUMMARY_COLUMNS + ", (SELECT MAX(v.last_at) FROM " + viewTable
            + " v WHERE v.chart_id = c.chart_id AND " + newestDay("v.chart_id") + ") AS last_open FROM " + table
            + " c WHERE " + ChartStore.NOT_DELETED + " AND COALESCE(created_at, 0) < ? AND COALESCE(updated_at, 0) < ? AND NOT EXISTS (SELECT 1 FROM "
            + viewTable + " v WHERE v.chart_id = c.chart_id AND v.view_day >= ? AND v.last_at >= ?)) u "
            + "ORDER BY CASE WHEN last_open IS NULL THEN 0 ELSE 1 END, last_open, created_at, chart_id";
        List<UnusedChart> out = new ArrayList<>();
        try (Connection c = views.open(false, timeoutS)) {
            step.run();
            try (PreparedStatement ps = ChartStore.prepare(c, sql, timeoutS.getAsInt())) {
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
