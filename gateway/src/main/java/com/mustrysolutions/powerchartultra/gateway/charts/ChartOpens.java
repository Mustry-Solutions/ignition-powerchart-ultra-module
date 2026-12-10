package com.mustrysolutions.powerchartultra.gateway.charts;

import java.io.IOException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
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
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The table of chart opens of one chart table ({@code <prefix>chart_view}, {@link StoreSchema#VIEW_COLUMNS}):
 * an open counted, the old ones pruned, the counts of a list and of one chart, and the charts nobody
 * opens. It reads and writes through the store's side table ({@link ChartStore.SideTable}): saved
 * charts work without it. Its index by chart and day is made with the table, while it is new and empty
 * ({@link #made}); a table that exists without it gets it on the thread that counts opens
 * ({@link #ensureIndex}), never on SQLite. Its marker of when it started counting
 * ({@link #COUNTING_SINCE}) is written there or read inside a guarded read, never with any other DDL, and
 * its markers of the opens lost ({@link #LOST_FIRST}, {@link #LOST_LAST}) by the next count that goes
 * through. Reached only through {@link ChartService} and {@link ChartViews}.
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

    /** How long a failed index waits before the counting thread tries it again. */
    /** How long the markers read are kept before a list reads them again. */
    static final long MARKERS_MAX_AGE_MS = 60_000;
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
    /** What each chart table's markers of lost opens hold, as last read or written. */
    private static final Map<String, Lost> STORED = new ConcurrentHashMap<>();
    /** The counts waiting for the counting thread, by chart table ({@link #queued}). */
    private static final Map<String, Waiting> WAITING = new ConcurrentHashMap<>();

    /** The first and the latest open lost in a chart table (epoch ms). */
    record Lost(long first, long last) {
        Lost and(long at) {
            return new Lost(Math.min(first, at), Math.max(last, at));
        }

        Lost with(Lost o) {
            return new Lost(Math.min(first, o.first), Math.max(last, o.last));
        }
    }

    /** The counts of one chart table waiting for the counting thread: by chart, and the times of their opens. */
    private static final class Waiting {
        private final Map<String, Integer> charts = new HashMap<>();
        private final TreeMap<Long, Integer> times = new TreeMap<>();

        synchronized void add(String chartId, long at) {
            charts.merge(chartId, 1, Integer::sum);
            times.merge(at, 1, Integer::sum);
        }

        synchronized void remove(String chartId, long at) {
            charts.computeIfPresent(chartId, (k, n) -> n > 1 ? n - 1 : null);
            times.computeIfPresent(at, (k, n) -> n > 1 ? n - 1 : null);
        }

        synchronized boolean has(String chartId) {
            return charts.containsKey(chartId);
        }

        synchronized long earliest(long otherwise) {
            return times.isEmpty() ? otherwise : Math.min(otherwise, times.firstKey());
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
    String usageTable() {
        return usageTable;
    }

    // ----- counting (the counting thread) -----

    /**
     * Counts one open of a chart by a viewer ({@link ChartViews#viewerOf}) at {@code at}: its row for
     * that UTC day and viewer gets one more, or is made with one. The marker is written first when the
     * table has none, the opens lost so far written to their markers once it went through
     * ({@link #keepLost}), and the index tried when it is due. Throws when the open could not be counted.
     */
    void countOpen(String chartId, String viewer, long at) throws Exception {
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
            keepLost(c);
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

    /** Removes the counted opens of the days before {@code firstDay}, never the marker; how many rows went. */
    int pruneOpens(long firstDay) throws Exception {
        try (Connection c = views.open(true);
                PreparedStatement ps = ChartStore.prepare(c, "DELETE FROM " + viewTable
                    + " WHERE view_day < ? AND chart_id IS NOT NULL")) {
            ps.setLong(1, firstDay);
            return ps.executeUpdate();
        }
    }

    /**
     * An open at {@code at} that could not be counted (its count dropped or failed): remembered for this
     * table, and written to its markers by the next count that goes through.
     */
    void lost(long at) {
        if (LOST.size() > MAX_LOST_TABLES) {
            LOST.clear();
            STORED.clear();
        }
        LOST.merge(usageTable, new Lost(at, at), (a, b) -> a.and(at));
    }

    /**
     * Since when opens after {@code since} may be missing from this table (epoch ms): the later of
     * {@code since} and the first open lost, when one was lost at or after {@code since}; else 0. Of the
     * opens lost on this gateway since it started, those its markers keep ({@link #countingSince} reads
     * them) and those the file of lost opens kept over a restart ({@link #loadLost}).
     */
    long lostSince(long since) {
        Lost l = LOST.get(usageTable);
        return l == null || l.last() < since ? 0 : Math.max(since, l.first());
    }

    /** Forgets every lost open and every count waiting (tests). */
    static void forgetLost() {
        LOST.clear();
        STORED.clear();
        WAITING.clear();
    }

    /**
     * The opens lost not yet in this table's markers written there, on the connection a count just went
     * through on: each marker keeps the first or the latest of what it held and what is lost. A failure
     * leaves them for the next count, logged at debug (the open itself was counted).
     */
    private void keepLost(Connection c) {
        Lost l = LOST.get(usageTable);
        if (l == null || l.equals(STORED.get(usageTable))) {
            return;
        }
        try {
            mark(c, LOST_FIRST, l.first(), true);
            mark(c, LOST_LAST, l.last(), false);
            STORED.put(usageTable, l);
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
     * The opens lost over every chart table written to {@code file} (one line per table: the first and
     * the latest, then the table), for the next start ({@link #loadLost}): at shutdown, and when a count
     * could not be written to its table. Best effort: a file that cannot be written is logged at debug.
     */
    static void saveLost(Path file) {
        if (file == null) {
            return;
        }
        StringBuilder text = new StringBuilder();
        LOST.forEach((t, l) -> text.append(l.first()).append(' ').append(l.last()).append(' ')
            .append(URLEncoder.encode(t, StandardCharsets.UTF_8)).append('\n'));
        try {
            Files.createDirectories(file.getParent());
            Path made = file.resolveSibling(file.getFileName() + ".new");
            Files.writeString(made, text, StandardCharsets.UTF_8);
            Files.move(made, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException | RuntimeException e) {
            log.debugf("The opens lost were not kept in %s: %s", file, e.toString());
        }
    }

    /**
     * The opens lost that {@code file} kept ({@link #saveLost}) taken back at start: remembered as lost,
     * so the clean-up says so and the next count of each table writes them to its markers. A line that
     * cannot be read is skipped; a file that cannot be read is logged at debug.
     */
    static void loadLost(Path file) {
        if (file == null || !Files.exists(file)) {
            return;
        }
        try {
            for (String line : Files.readAllLines(file, StandardCharsets.UTF_8)) {
                String[] parts = line.split(" ", 3);
                if (parts.length < 3) {
                    continue;
                }
                try {
                    Lost l = new Lost(Long.parseLong(parts[0]), Long.parseLong(parts[1]));
                    if (l.first() > 0 && l.last() >= l.first() && LOST.size() <= MAX_LOST_TABLES) {
                        LOST.merge(URLDecoder.decode(parts[2], StandardCharsets.UTF_8), l, Lost::with);
                    }
                } catch (IllegalArgumentException e) {
                    // (A line that is not ours.)
                }
            }
        } catch (IOException | RuntimeException e) {
            log.debugf("The opens lost could not be read from %s: %s", file, e.toString());
        }
    }

    // ----- counts waiting -----

    /** A count of an open of {@code chartId} at {@code at} handed to the counting thread. */
    void queued(String chartId, long at) {
        WAITING.computeIfAbsent(usageTable, k -> new Waiting()).add(chartId, at);
    }

    /** That count made, failed or dropped. */
    void dequeued(String chartId, long at) {
        Waiting w = WAITING.get(usageTable);
        if (w != null) {
            w.remove(chartId, at);
        }
    }

    /**
     * The time a clean-up read at {@code now} answers for ({@code listedAt}): {@code now}, or the open of
     * the earliest count still waiting when that is earlier, so an open counted after the read, whenever
     * it was, is at or after it ({@link #openedSince}).
     */
    long listedAt(long now) {
        Waiting w = WAITING.get(usageTable);
        return w == null ? now : w.earliest(now);
    }

    /**
     * Whether {@code chartId} was opened at or after {@code since} (epoch ms): a count of it still waits,
     * or its latest open counted is that late. One statement.
     */
    boolean openedSince(String chartId, long since, ChartStore.Check step) throws Exception {
        Waiting w = WAITING.get(usageTable);
        if (w != null && w.has(chartId)) {
            return true;
        }
        try (Connection c = views.open(false)) {
            step.run();
            try (PreparedStatement ps = ChartStore.prepare(c, "SELECT MAX(last_at) FROM " + viewTable
                    + " WHERE chart_id = ?")) {
                ps.setString(1, chartId);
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

    /**
     * The table was just made (it did not exist before the store's tables were checked), new and empty:
     * its index by chart and day made now, in the same setup, so no later statement builds it over rows
     * ({@link #ensureIndex} only for a table that exists without it). A failure is logged once and left to
     * that later try.
     */
    void made(Connection c, boolean upper) {
        try {
            ensureIndex(c, StoreSchema.cased(viewTable, upper), StoreSchema.cased(viewIndex(prefix), upper),
                "chart_id, view_day");
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            indexProblem(e);
        }
    }

    /**
     * The index by chart and day of a table that exists without it (made before the index was made with
     * the table), looked for once on the counting thread on a connection of its own; made there unless the
     * database is SQLite, where building it holds the whole database and so every chart write: there it
     * is only said, once, that it is missing. Its statement is given up after {@link #INDEX_TIMEOUT_S} and
     * on PostgreSQL its lock after {@link #INDEX_LOCK_TIMEOUT}, so no chart operation waits on it. One that
     * cannot be made is logged once and tried again after {@link #INDEX_RETRY_MS}: the counts work without
     * it, only slower.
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
            String index = StoreSchema.cased(viewIndex(prefix), upper);
            if (isSqlite(c)) {
                indexed = true;
                if (!hasIndex(c, t, index)) {
                    log.infof("The table %s has no index %s (it was made before the index was made with it), so usage "
                        + "counts read more of it. On SQLite it is not added to a table in use: drop the table to have "
                        + "it made again with the index, which forgets its opens.", viewTable, viewIndex(prefix));
                }
                return;
            }
            ensureIndex(c, t, index, "chart_id, view_day");
            indexed = true;
        } catch (Exception | AbstractMethodError e) {
            indexProblem(e);
        }
    }

    private void indexProblem(Throwable e) {
        if (!indexProblemLogged) {
            indexProblemLogged = true;
            log.warnf("The index %s of the table %s could not be made, so usage counts read more of it: %s",
                viewIndex(prefix), viewTable, e.toString());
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
     * lost that its markers keep, taken into those remembered ({@link #lostSince}).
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
        if (first > 0 && last >= first) {
            Lost stored = new Lost(first, last);
            STORED.put(usageTable, stored);
            LOST.merge(usageTable, stored, Lost::with);
        }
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
     * A chart's opens per week from {@code firstWeek} on (each week's opens and distinct viewers),
     * and over those weeks together, with when it was last opened (any day kept): one statement, so the
     * weeks and their total are of the same rows.
     */
    ChartUsage.Report weeklyOpens(String chartId, long firstWeek, long now) throws Exception {
        Map<Long, ChartUsage.Counts> byWeek = new HashMap<>();
        ChartUsage.Counts total = ChartUsage.Counts.NONE;
        // (The total under a week no week has, -1, beside the weeks.)
        String sql = "SELECT view_week, SUM(opens), COUNT(DISTINCT viewer), MAX(last_at) FROM " + viewTable
            + " WHERE chart_id = ? AND view_week >= ? GROUP BY view_week UNION ALL SELECT -1, SUM(CASE WHEN view_week >= ? "
            + "THEN opens ELSE 0 END), COUNT(DISTINCT CASE WHEN view_week >= ? THEN viewer END), MAX(last_at) FROM "
            + viewTable + " WHERE chart_id = ?";
        try (Connection c = views.open(false); PreparedStatement ps = ChartStore.prepare(c, sql)) {
            ps.setString(1, chartId);
            ps.setLong(2, firstWeek);
            ps.setLong(3, firstWeek);
            ps.setLong(4, firstWeek);
            ps.setString(5, chartId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    long week = rs.getLong(1);
                    if (week == -1) {
                        total = new ChartUsage.Counts(rs.getLong(2), rs.getLong(3), rs.getLong(4));
                    } else {
                        byWeek.put(week, new ChartUsage.Counts(rs.getLong(2), rs.getLong(3), 0));
                    }
                }
            }
        }
        return new ChartUsage.Report(ChartUsage.weeks(byWeek, now), total);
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
