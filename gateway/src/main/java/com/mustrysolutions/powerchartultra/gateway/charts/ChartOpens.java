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
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The table of chart opens of one chart table ({@code <prefix>chart_view}, {@link StoreSchema#VIEW_COLUMNS}):
 * an open counted, the old ones pruned, the counts of a list and of one chart, and the charts nobody
 * opens. It reads and writes through the store's side table ({@link ChartStore.SideTable}): saved
 * charts work without it. Its index by chart and day ({@link #ensureIndex}) is made on the thread that
 * counts opens, outside the store's schema setup, and its marker of when it started counting
 * ({@link #COUNTING_SINCE}) is written there or read inside a guarded read, never with any other DDL.
 */
public final class ChartOpens {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * The {@code view_id} of the one row of the opens table that is no open: its {@code last_at} is when
     * the table started counting, written once, its {@code chart_id} NULL so no count of a chart takes it.
     */
    static final String COUNTING_SINCE = "counting-since";

    /** How long a failed index waits before the counting thread tries it again. */
    static final long INDEX_RETRY_MS = 60 * 60_000;
    /** Longest the index statement may run (s), and how long it may wait for its lock on PostgreSQL. */
    static final int INDEX_TIMEOUT_S = 10;
    static final String INDEX_LOCK_TIMEOUT = "2s";

    /** Most chart tables whose lost opens are remembered; past it all are forgotten. */
    static final int MAX_LOST_TABLES = 1_000;

    /**
     * Opens that could not be counted, by chart table ({@link #usageTable}): the first and the latest
     * of them since the gateway started. Kept over the configurations made again on the table.
     */
    private static final Map<String, Lost> LOST = new ConcurrentHashMap<>();

    /** The first and the latest open lost in a chart table (epoch ms). */
    record Lost(long first, long last) {
        Lost and(long at) {
            return new Lost(Math.min(first, at), Math.max(last, at));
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
     * What {@link ChartViews} keeps this table's last prune under, and its lost opens: the configuration
     * that owns it (its key, else its name) and the table, the same for a configuration made again.
     */
    public String usageTable() {
        return usageTable;
    }

    // ----- counting (the counting thread) -----

    /**
     * Counts one open of a chart by a viewer ({@link ChartViews#viewerOf}) at {@code at}: its row for
     * that UTC day and viewer gets one more, or is made with one. The marker is written first when the
     * table has none, and the index tried when it is due. Throws when the open could not be counted.
     */
    public void countOpen(String chartId, String viewer, long at) throws Exception {
        long day = ChartUsage.dayOf(at);
        String id = ChartStore.key(chartId, Long.toString(day), viewer);
        try (Connection c = views.open(true)) {
            if (countingSince == 0) {
                countingSince = countingSince(c, ChartStore.QUERY_TIMEOUT_S);
            }
            if (addOpen(c, id, at)) {
                return;
            }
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
        ensureIndex();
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

    /** Removes the counted opens of the days before {@code firstDay}, never the marker; how many rows went. */
    public int pruneOpens(long firstDay) throws Exception {
        try (Connection c = views.open(true);
                PreparedStatement ps = ChartStore.prepare(c, "DELETE FROM " + viewTable
                    + " WHERE view_day < ? AND chart_id IS NOT NULL")) {
            ps.setLong(1, firstDay);
            return ps.executeUpdate();
        }
    }

    /** An open at {@code at} that could not be counted (its count dropped or failed): remembered for this table. */
    public void lost(long at) {
        if (LOST.size() > MAX_LOST_TABLES) {
            LOST.clear();
        }
        LOST.merge(usageTable, new Lost(at, at), (a, b) -> a.and(at));
    }

    /**
     * Since when opens after {@code since} may be missing from this table (epoch ms): the later of
     * {@code since} and the first open lost, when one was lost at or after {@code since}; else 0.
     */
    public long lostSince(long since) {
        Lost l = LOST.get(usageTable);
        return l == null || l.last() < since ? 0 : Math.max(since, l.first());
    }

    /** Forgets every lost open (tests). */
    static void forgetLost() {
        LOST.clear();
    }

    /** The name of the index of the opens table by chart and day, for a (validated) prefix. */
    static String viewIndex(String prefix) {
        return (TablePrefix.require(prefix) + "view_day").toLowerCase(Locale.ROOT);
    }

    /**
     * The index by chart and day, made once on the counting thread on a connection of its own, its
     * statement given up after {@link #INDEX_TIMEOUT_S} and on PostgreSQL its lock after
     * {@link #INDEX_LOCK_TIMEOUT}, so no chart operation waits on it. One that cannot be made is logged
     * once and tried again after {@link #INDEX_RETRY_MS}: the counts work without it, only slower.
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
            ensureIndex(c, StoreSchema.cased(viewTable, upper), StoreSchema.cased(viewIndex(prefix), upper),
                "chart_id, view_day");
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            if (!indexProblemLogged) {
                indexProblemLogged = true;
                log.warnf("The index %s of the table %s could not be made, so usage counts read more of it: %s",
                    viewIndex(prefix), viewTable, e.toString());
            }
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
        try {
            return c.getMetaData().getDatabaseProductName().toLowerCase(Locale.ROOT).contains("postgres");
        } catch (SQLException | RuntimeException e) {
            return false;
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

    // ----- counting start -----

    /**
     * When this table started counting opens (epoch ms): before it, nothing says whether a chart was
     * opened. Kept once read; else read on a connection of its own, {@code budget} run before the
     * connection is taken and {@code step} before the statements (either throws to stop the read), each
     * statement given up after {@code timeoutS}; a table without a marker gets it now, at its earliest
     * open counted or else now. Throws why usage counts are unavailable.
     */
    public long countingSince(ChartStore.Check budget, ChartStore.Check step, IntSupplier timeoutS) throws Exception {
        long since = countingSince;
        if (since > 0) {
            return since;
        }
        budget.run();
        try (Connection c = views.open(false)) {
            step.run();
            since = countingSince(c, timeoutS.getAsInt());
            countingSince = since;
            return since;
        }
    }

    /** The counting start once read, else 0 (nothing is read). */
    public long countingSinceKnown() {
        return countingSince;
    }

    private long countingSince(Connection c, int timeoutS) throws SQLException {
        Long since = markedSince(c, timeoutS);
        if (since != null) {
            return since;
        }
        long first = clock.getAsLong();
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MIN(last_at) FROM " + viewTable
                + " WHERE chart_id IS NOT NULL", timeoutS); ResultSet rs = ps.executeQuery()) {
            if (rs.next()) {
                long earliest = rs.getLong(1);
                if (!rs.wasNull() && earliest > 0 && earliest < first) {
                    first = earliest;
                }
            }
        }
        try (PreparedStatement ps = ChartStore.prepare(c, "INSERT INTO " + viewTable
                + " (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES (?, NULL, ?, ?, NULL, 0, ?)",
                timeoutS)) {
            long day = ChartUsage.dayOf(first);
            ps.setString(1, COUNTING_SINCE);
            ps.setLong(2, day);
            ps.setLong(3, ChartUsage.weekOf(day));
            ps.setLong(4, first);
            ps.executeUpdate();
        } catch (SQLException e) {
            Long stored = markedSince(c, timeoutS);
            if (stored == null) {
                throw e;
            }
            return stored;
        }
        return first;
    }

    private Long markedSince(Connection c, int timeoutS) throws SQLException {
        try (PreparedStatement ps = ChartStore.prepare(c, "SELECT last_at FROM " + viewTable + " WHERE view_id = ?",
                timeoutS)) {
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

    // ----- reads -----

    /**
     * Of each of these charts that was opened: its opens and distinct viewers from {@code firstDay} on,
     * read by chart and day ({@code view_day >= firstDay} in the WHERE, so the index bounds it), and
     * when it was last opened (any day kept), each in statements of at most {@link ChartStore#MAX_IDS}
     * ids. {@code budget} runs before the connection is taken and after the last statement, {@code step}
     * before each statement (either throws to stop the read there), and each statement is given up after
     * {@code timeoutS} seconds.
     */
    public Map<String, ChartUsage.Counts> openCounts(Collection<String> chartIds, long firstDay, ChartStore.Check budget,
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
     * A chart's opens per week from {@code firstWeek} on (each week's opens and distinct viewers),
     * and over those weeks together, with when it was last opened (any day kept); {@code between} run
     * before the second statement.
     */
    public ChartUsage.Report weeklyOpens(String chartId, long firstWeek, long now, ChartStore.Check between)
            throws Exception {
        Map<Long, ChartUsage.Counts> byWeek = new HashMap<>();
        ChartUsage.Counts total;
        try (Connection c = views.open(false)) {
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT view_week, SUM(opens), COUNT(DISTINCT viewer) FROM "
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
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT SUM(CASE WHEN view_week >= ? THEN opens ELSE 0 END), "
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
     * The charts, not deleted, made and last saved before {@code since} (epoch ms: saving is use) that
     * nobody opened since then: least recently opened first (those not opened in the days kept first),
     * then the oldest made, then by id; at most {@code limit}. One statement: each chart's recent opens
     * looked up by the index of chart and day.
     */
    public List<UnusedChart> unused(long since, int limit) throws Exception {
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
