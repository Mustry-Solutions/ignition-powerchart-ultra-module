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
     * table has none, the opens lost {@code keep} (null: none) written to their markers once it went
     * through ({@link #keepLost}), and the indexes tried when they are due. Throws when the open could not
     * be counted.
     */
    void countOpen(String chartId, String viewer, long at, Lost keep) throws Exception {
        long day = ChartUsage.dayOf(at);
        String id = ChartStore.key(chartId, Long.toString(day), viewer);
        try (Connection c = views.open(true)) {
            if (countingSince == 0) {
                countingSince = countingSince(c, () -> ChartStore.QUERY_TIMEOUT_S, ChartStore.Check.NONE);
                markersReadAt = clock.getAsLong();
            }
            if (!addOpen(c, id, at)) {
                insertOpen(c, id, chartId, day, viewer, at);
            }
            if (keep != null && (marked == null || !marked.covers(keep))) {
                keepLost(c, keep);
            }
        }
        ensureIndex();
    }

    private void insertOpen(Connection c, String id, String chartId, long day, String viewer, long at)
            throws SQLException {
        try (PreparedStatement ps = ChartStore.prepare(c, "INSERT INTO " + viewTable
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

    private boolean addOpen(Connection c, String id, long at) throws SQLException {
        // (The latest of the opens: one counted late never moves it back.)
        try (PreparedStatement ps = ChartStore.prepare(c, "UPDATE " + viewTable
                + " SET opens = COALESCE(opens, 0) + 1, last_at = CASE WHEN last_at IS NULL OR last_at < ? THEN ? "
                + "ELSE last_at END WHERE view_id = ?")) {
            ps.setLong(1, at);
            ps.setLong(2, at);
            ps.setString(3, id);
            return ps.executeUpdate() > 0;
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
     * through on: each marker keeps the first or the latest of what it held and what is lost. A failure
     * leaves them for the next count, logged at debug (the open itself was counted).
     */
    private void keepLost(Connection c, Lost keep) {
        try {
            mark(c, LOST_FIRST, keep.first(), true);
            mark(c, LOST_LAST, keep.last(), false);
            marked = keep.with(marked);
        } catch (SQLException e) {
            log.debugf("The opens lost in %s were not written to it: %s", viewTable, e.toString());
        }
    }

    /** The marker {@code id} set to {@code at}, unless it holds an earlier ({@code first}) or a later time. */
    private void mark(Connection c, String id, long at, boolean first) throws SQLException {
        String keep = first ? "last_at > ?" : "last_at < ?";
        String update = "UPDATE " + viewTable + " SET last_at = CASE WHEN last_at IS NULL OR " + keep
            + " THEN ? ELSE last_at END WHERE view_id = ?";
        if (setMark(c, update, id, at)) {
            return;
        }
        try (PreparedStatement ps = ChartStore.prepare(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, NULL, 0, ?)")) {
            long day = ChartUsage.dayOf(at);
            ps.setString(1, id);
            ps.setLong(2, day);
            ps.setLong(3, ChartUsage.weekOf(day));
            ps.setLong(4, at);
            ps.executeUpdate();
        } catch (SQLException e) {
            // (Written at the same moment from another thread: the row is there now.)
            if (!setMark(c, update, id, at)) {
                throw e;
            }
        }
    }

    private static boolean setMark(Connection c, String update, String id, long at) throws SQLException {
        try (PreparedStatement ps = ChartStore.prepare(c, update)) {
            ps.setLong(1, at);
            ps.setLong(2, at);
            ps.setString(3, id);
            return ps.executeUpdate() > 0;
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
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MAX(last_at) FROM " + viewTable
                    + " WHERE chart_id = ?" + (exceptViewer == null ? "" : " AND viewer <> ?"))) {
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

    /** Both indexes of the table on {@code c}, each made unless it is there ({@link #ensureIndex}). */
    private void ensureIndexes(Connection c, boolean upper) throws SQLException {
        String t = StoreSchema.cased(viewTable, upper);
        ensureIndex(c, t, StoreSchema.cased(viewIndex(prefix), upper), "chart_id, view_day");
        ensureIndex(c, t, StoreSchema.cased(dayIndex(prefix), upper), "view_day");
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
                return;
            }
            ensureIndexes(c, upper);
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
     * MySQL's, may have a table of that name with such an index).
     */
    static boolean hasIndex(Connection c, String table, String index) throws SQLException {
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
            since = countingSince(c, timeoutS, step);
            countingSince = since;
            markersReadAt = clock.getAsLong();
            return since;
        }
    }

    /** The counting start once read, else 0 (nothing is read). */
    long countingSinceKnown() {
        return countingSince;
    }

    /**
     * The counting start on {@code c}: its marker and those of the opens lost read in one statement; when
     * there is none, the earliest open counted, then the marker written (or, written meanwhile, read
     * again). {@code step} runs before each statement.
     */
    private long countingSince(Connection c, IntSupplier timeoutS, ChartStore.Check step) throws Exception {
        step.run();
        Long since = readMarkers(c, timeoutS.getAsInt());
        if (since != null) {
            return since;
        }
        long first = clock.getAsLong();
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
        try (PreparedStatement ps = ChartStore.prepare(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, NULL, 0, ?)",
                timeoutS.getAsInt())) {
            long day = ChartUsage.dayOf(first);
            ps.setString(1, COUNTING_SINCE);
            ps.setLong(2, day);
            ps.setLong(3, ChartUsage.weekOf(day));
            ps.setLong(4, first);
            ps.executeUpdate();
        } catch (SQLException e) {
            step.run();
            Long stored = readMarkers(c, timeoutS.getAsInt());
            if (stored == null) {
                throw e;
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
     * when it was last opened (any day kept), each in statements of at most {@link ChartStore#MAX_IDS}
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
                String latest = "SELECT chart_id, MAX(last_at) FROM " + viewTable + " WHERE "
                    + ChartStore.in("chart_id", part.size()) + " GROUP BY chart_id";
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

    private static void bind(PreparedStatement ps, List<String> ids) throws SQLException {
        for (int i = 0; i < ids.size(); i++) {
            ps.setString(i + 1, ids.get(i));
        }
    }

    /**
     * A chart's opens per week from {@code firstWeek} on (each week's opens and distinct viewers), over
     * those weeks together, and when it was last opened (any day kept), all worked out from the rows of
     * one statement, so the weeks and their total are of the same rows whatever the isolation: its rows by
     * week and viewer from {@code firstWeek} on, and the weeks before as one row (week -1) for the latest
     * open alone.
     */
    ChartUsage.Report weeklyOpens(String chartId, long firstWeek, long now) throws Exception {
        Map<Long, long[]> byWeek = new HashMap<>();
        Map<Long, java.util.Set<String>> viewersByWeek = new HashMap<>();
        java.util.Set<String> viewers = new java.util.HashSet<>();
        long opens = 0;
        long last = 0;
        // (The week a number of ours, written in, so the grouping is the selection itself on every database.)
        String recent = "CASE WHEN view_week >= " + firstWeek + " THEN ";
        String sql = "SELECT " + recent + "view_week ELSE -1 END, " + recent + "viewer ELSE NULL END, SUM(opens), "
            + "MAX(last_at) FROM " + viewTable + " WHERE chart_id = ? GROUP BY " + recent + "view_week ELSE -1 END, "
            + recent + "viewer ELSE NULL END";
        try (Connection c = views.open(false); PreparedStatement ps = ChartStore.prepare(c, sql)) {
            ps.setString(1, chartId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long week = rs.getLong(1);
                    String viewer = rs.getString(2);
                    long n = rs.getLong(3);
                    last = Math.max(last, rs.getLong(4));
                    if (week < 0) {
                        continue;
                    }
                    byWeek.computeIfAbsent(week, k -> new long[1])[0] += n;
                    opens += n;
                    if (viewer != null) {
                        viewersByWeek.computeIfAbsent(week, k -> new java.util.HashSet<>()).add(viewer);
                        viewers.add(viewer);
                    }
                }
            }
        }
        Map<Long, ChartUsage.Counts> weeks = new HashMap<>();
        byWeek.forEach((w, n) -> weeks.put(w, new ChartUsage.Counts(n[0],
            viewersByWeek.getOrDefault(w, java.util.Set.of()).size(), 0)));
        return new ChartUsage.Report(ChartUsage.weeks(weeks, now), new ChartUsage.Counts(opens, viewers.size(), last));
    }

    /** A chart nobody opened lately ({@link #unused}), with when it was last opened (0: not in the days kept). */
    record UnusedChart(ChartRecord chart, long lastOpened) {}

    /**
     * The charts, not deleted, made and last saved before {@code since} (epoch ms: saving is use) that
     * nobody opened since then: least recently opened first (those not opened in the days kept first),
     * then the oldest made, then by id; at most {@code limit}. One statement: each chart's recent opens
     * looked up by the index of chart and day.
     */
    List<UnusedChart> unused(long since, int limit) throws Exception {
        String sql = "SELECT * FROM (SELECT " + ChartStore.SUMMARY_COLUMNS + ", (SELECT MAX(v.last_at) FROM " + viewTable
            + " v WHERE v.chart_id = c.chart_id) AS last_open FROM " + table + " c WHERE " + ChartStore.NOT_DELETED
            + " AND COALESCE(created_at, 0) < ? AND COALESCE(updated_at, 0) < ? AND NOT EXISTS (SELECT 1 FROM "
            + viewTable + " v WHERE v.chart_id = c.chart_id AND v.view_day >= ? AND v.last_at >= ?)) u "
            + "ORDER BY CASE WHEN last_open IS NULL THEN 0 ELSE 1 END, last_open, created_at, chart_id";
        List<UnusedChart> out = new ArrayList<>();
        try (Connection c = views.open(false); PreparedStatement ps = ChartStore.prepare(c, sql)) {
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
        return out;
    }
}
