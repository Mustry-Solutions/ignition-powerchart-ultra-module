package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.function.IntSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * Counts the opens of saved charts over the gateway ({@link ChartUsage}): once a chart's answer was
 * sent, at the time it was sent, best effort, on the hook's counting threads ({@link #THREADS}), so an open
 * never fails by it and waits only for the read of its table's id beside the chart, at most
 * {@link ChartOpens#TABLE_ON_TIMEOUT_S} (an open whose id was not read then is lost, not counted). Each database has a queue of its own ({@link ChartOpens#countingLane}:
 * the database a chart table was reached on, a hash of its connection's URL brought to one form, catalog and
 * schema, {@link DatabaseLane}: fairness only;
 * {@link #MAX_WAITING_PER_DATABASE}, {@link #MAX_WAITING} over the gateway) and one count at a time, the
 * databases taking turns, so a chart database that is slow or hangs holds one counting thread at most and
 * loses only the opens of its own tables. A count that cannot be made (its
 * queue full, the write failed) is logged at debug, remembered as lost for its chart table by the id the
 * table held as the chart was read ({@link ChartOpens#tableOn}, {@link OpenLedger#lost}) and takes no minute: the next open of that chart by
 * that person is counted; an {@link Error} while counting too. Once
 * per person, chart of a chart table ({@link #keyOf}) and minute of the clock (UTC, by the time its answer
 * went, {@link #SAME_OPEN_MS}; an anonymous session: per session), decided at once whatever order two
 * requests come in: a page loaded again, or a chart opened twice in a row, is one open; the first open of a
 * new day always counts. A person is kept as a keyed code
 * ({@link #viewerOf}), never who; every anonymous session of a day is one viewer. A chart table's upkeep,
 * its missing indexes ({@link ChartOpens#ensureIndex}) and the prune of its opens past
 * {@link ChartUsage#KEEP_DAYS} days once a day ({@link #pruneDue}, by the table, so a configuration made
 * again over the same table does not prune it again; a day of opens a statement, {@link #PRUNE_DAYS_PER_TURN}
 * a turn; tried again an hour after a failure, {@link #PRUNE_RETRY_MS}), is a turn of its own in its
 * database's queue after the count that asked for it left it ({@link Upkeep}): never a count's, so module
 * upkeep holds no count in hand, and the database's counts and upkeep still go one at a time. It follows a
 * count: a table nobody opens a chart of keeps its old rows until one is. The opens lost are written to
 * their table's markers by its next count that goes through; until then they are held in memory only, so a
 * restart forgets them (best effort: a clean-up only warns of them, and Restore undoes a delete). Shutdown
 * gives the counts waiting {@link #DRAIN_MS} to be made. Its {@link OpenLedger} also tells a clean-up the
 * counts still waiting ({@link #listedAt}, {@link #openedSince}), and it hands the lists the hook's threads
 * for open counts ({@link #usage}). The viewer key is this gateway's own: a redundant pair's backup counts a
 * person as another viewer after a failover.
 */
public final class ChartViews {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * Opens of one chart by one person (an anonymous session: by one session) within one such span of the
     * clock (whole minutes since 1970, UTC) count once.
     */
    public static final long SAME_OPEN_MS = 60_000;
    /**
     * Most minutes of opens remembered ({@link #SAME_OPEN_MS}), and most daily opens noted for the day
     * ({@code dailies}); past either the earliest are forgotten (a daily open then decided by the opens table).
     */
    static final int MAX_REMEMBERED = 20_000;
    /** Most counts waiting over the gateway; past it an open is not counted. */
    public static final int MAX_WAITING = 1_000;
    /** Most counts of one database waiting; past it an open of its tables is not counted, the others are. */
    public static final int MAX_WAITING_PER_DATABASE = 250;
    /** The hook's counting threads: one count of a database at a time, so as many databases at once. */
    public static final int THREADS = 4;
    /** Most chart tables whose last prune is remembered; past it all are forgotten (each prunes once more). */
    static final int MAX_TABLES = 1_000;
    /** The viewer every anonymous session is counted as: one a day per chart, however often it opens. */
    public static final String ANONYMOUS = "anonymous";
    /** How long the counts still waiting at shutdown are given to be made; the rest are lost. */
    static final long DRAIN_MS = 2_000;
    /** How long after a prune of a chart table failed (or ran out of time) it is tried again. */
    static final long PRUNE_RETRY_MS = 60 * 60_000;
    /** Days of opens a prune removes in one turn ({@link ChartOpens#pruneOldestDay}); more wait for its next. */
    static final int PRUNE_DAYS_PER_TURN = 7;

    private final Executor executor;
    private final KeyedHash viewers;
    /**
     * The minutes ({@link #SAME_OPEN_MS}) each person's (or anonymous session's) chart was counted in, by its key
     * with the minute in it, the earliest taken first: the minute as value.
     */
    private final LinkedHashMap<String, Long> counted = new LinkedHashMap<>();
    /** The UTC day each chart table's opens were last pruned through on, by {@link #keyOf}. */
    private final Map<String, Long> prunedOn = new ConcurrentHashMap<>();
    /** When a prune of each chart table last failed, by {@link #keyOf}: tried again {@link #PRUNE_RETRY_MS} later. */
    private final Map<String, Long> pruneFailed = new ConcurrentHashMap<>();
    /** The tables whose failed prune was logged at warn, until one of theirs goes through again. */
    private final Set<String> pruneWarned = ConcurrentHashMap.newKeySet();
    /** The chart tables whose upkeep waits in their database's queue ({@link Upkeep}), by {@link #keyOf}. */
    private final Set<String> upkeepQueued = ConcurrentHashMap.newKeySet();
    /**
     * The viewers and charts (by {@link #dailyKey}) a daily open is counted of, or on its way, on
     * {@link #dailyDay}, oldest first; a bound on memory only, the opens table deciding past it
     * ({@link ChartOpens#countOpen}).
     */
    private final Set<String> dailies = new LinkedHashSet<>();
    /** The UTC day {@link #dailies} is of. */
    private long dailyDay = Long.MIN_VALUE;
    /** The counting thread when it is the hook's (null in tests): drained at {@link #shutdown}. */
    private final ExecutorService own;
    private final UsageThreads usage;
    /** The opens lost and the counts waiting, by chart table. */
    private final OpenLedger ledger = new OpenLedger();
    /** The counts waiting, by database ({@link ChartOpens#countingLane}); a database is here while it has a turn. */
    private final Map<String, ArrayDeque<Job>> lanes = new HashMap<>();
    /** How many counts the lanes hold (their upkeep left out). */
    private int waitingCount;
    /** Set by {@link #shutdown}: a database's turn then makes all its counts it can in the time given. */
    private volatile boolean draining;

    /**
     * Counting on {@code counting}, the hook's {@link #THREADS} threads with a queue of {@link #MAX_WAITING}
     * (drained by {@link #shutdown}, then shut down by the hook), the lists' open counts read on
     * {@code usage}, viewers kept as codes under {@code viewers}.
     */
    public ChartViews(ExecutorService counting, UsageThreads usage, KeyedHash viewers) {
        this.own = counting;
        this.executor = counting;
        this.usage = usage;
        this.viewers = viewers;
    }

    /** On {@code executor} (tests). */
    ChartViews(Executor executor, KeyedHash viewers) {
        this.own = null;
        this.executor = executor;
        this.usage = UsageThreads.forTests();
        this.viewers = viewers;
    }

    /** What it keeps of the opens beyond the rows (tests). */
    OpenLedger ledger() {
        return ledger;
    }

    /** The threads the lists read their open counts on. */
    public UsageThreads usage() {
        return usage;
    }

    /**
     * A saved chart's answer went out at {@code at} to be shown to the session's user: counted in
     * {@code charts}' table on that day, unless the same person (an anonymous session: the same
     * session) was counted for the chart in the same minute of the clock ({@link #SAME_OPEN_MS}). Never throws.
     * {@code daily}: the browser's daily open of a chart that stays on screen (sent about once an hour), counted
     * once per viewer, chart table, chart and UTC day by this gateway's clock at most: one noted here
     * ({@link #firstDaily}) counts nothing more and never waits in the queue, and the count itself writes
     * nothing when the viewer's row of that day is there already ({@link ChartOpens#countOpen}). All
     * anonymous sessions are one viewer: a wall of anonymous displays makes one count a day. {@code table}: the id the opens table held as the chart was read, on the same connection
     * ({@link ChartService#openShown}; null: none yet), the one table it is counted in and waits under;
     * {@link ChartOpens#NOT_READ}, not read within {@link ChartOpens#TABLE_ON_TIMEOUT_S} or the read failed
     * while the table was found (every such open, a second as the first): not counted, remembered as lost for
     * the table read there last ({@link ChartOpens#tableIdentity}; none known since the gateway started: not
     * remembered), its minute untaken, and the table checked again once its minute passed
     * ({@link ChartOpens#recheck}).
     */
    public void opened(ChartService charts, String session, ChartUser user, String chartId, long at, boolean daily,
            String table) {
        if (charts == null || chartId == null || chartId.isEmpty()) {
            return;
        }
        String viewer = viewerOf(user);
        boolean anonymous = ANONYMOUS.equals(viewer);
        String once = anonymous ? "s\u0000" + session : "u\u0000" + viewer;
        ChartOpens opens = charts.opens();
        if (ChartOpens.NOT_READ.equals(table)) {
            // (Its table's id was not read in time beside the chart: which table it belongs in is not known.)
            log.debugf("An open of chart %s was not counted: its opens table's id was not read", chartId);
            String known = opens.tableIdentity();
            if (known != null) {
                ledger.lost(known, at, at);
            }
            // (A table that may be gone checked again on the counting threads, its minute passed: else no count
            // would ever make it again while every read of its id fails.)
            recheckSoon(opens, at);
            return;
        }
        // (Its slots by the table as its configuration reaches it, its connection and prefix, which never
        // changes as the table's own id is read. Reserved while its count waits or once it went
        // through; given back when it does not, below and in lost, so another display counts that day.)
        String slots = opens.usageTable();
        String daySlot = daily ? dailyKey(slots, viewer, chartId) : null;
        if (daySlot != null && !firstDaily(daySlot, ChartUsage.dayOf(at))) {
            return;
        }
        // (Of its chart table: a chart of one id in two tables is two charts. Within its UTC day: the first
        // open of a new day is counted, however soon after the last.)
        // (By the minute of the time its answer went, not by the time since the last: two requests a moment
        // apart, in either order, are one open.)
        long minute = Math.floorDiv(at, SAME_OPEN_MS);
        String key = once + "\u0000" + slots + "\u0000" + chartId + "\u0000" + ChartUsage.dayOf(at) + "\u0000" + minute;
        if (!firstInMinute(key, minute)) {
            releaseDaily(daySlot, ChartUsage.dayOf(at));
            return;
        }
        Count count = new Count(opens, table, chartId, viewer, key, at, daySlot);
        String database = count.lane;
        // (A table without an id yet started counting with this open at the earliest: no clean-up asks of it.)
        if (table != null) {
            ledger.queued(table, chartId, viewer, at);
        }
        if (!enqueue(database, count)) {
            // (Its database's queue, or the gateway's, is full: this open goes uncounted.)
            log.debugf("An open of chart %s was not counted: too many opens wait to be counted", chartId);
            count.drop();
        }
    }

    /**
     * {@code job} added to {@code database}'s queue, and that database's turn started when it had no queue: a
     * count refused (false) when its database's queue or the gateway's is full, an upkeep never.
     */
    private boolean enqueue(String database, Job job) {
        boolean count = job instanceof Count;
        boolean start = false;
        synchronized (lanes) {
            ArrayDeque<Job> lane = lanes.get(database);
            if (count && (waitingCount >= MAX_WAITING || lane != null && lane.size() >= MAX_WAITING_PER_DATABASE)) {
                return false;
            }
            if (lane == null) {
                lane = new ArrayDeque<>();
                lanes.put(database, lane);
                start = true;
            }
            lane.add(job);
            if (count) {
                waitingCount++;
            }
        }
        if (start) {
            turn(database);
        }
        return true;
    }

    /** Run in a database's turn before each job, inside its failure handling (tests: a failure injected). */
    volatile Runnable beforeJob;

    /** {@code database}'s turn on the counting threads; refused (shut down), its counts waiting are lost. */
    private void turn(String database) {
        try {
            executor.execute(() -> countFor(database));
        } catch (RejectedExecutionException e) {
            dropLane(database);
        }
    }

    /**
     * Makes the next count of {@code database}, then gives the next database its turn: {@code database}
     * queues up again behind the others while it has counts waiting, and is let go once it has none. So
     * one database is counted on one thread at a time at most. While the gateway shuts down, it makes all
     * it has.
     */
    private void countFor(String database) {
        while (true) {
            Job next;
            synchronized (lanes) {
                ArrayDeque<Job> lane = lanes.get(database);
                next = lane == null ? null : lane.poll();
                if (next == null) {
                    lanes.remove(database);
                    return;
                }
                if (next instanceof Count) {
                    waitingCount--;
                }
            }
            Error error = null;
            try {
                Runnable hook = beforeJob;
                if (hook != null) {
                    hook.run();
                }
                next.run();
            } catch (Error e) {
                // (Thrown on once the database's turn is settled, so its other counts are not left waiting.)
                error = e;
            } catch (RuntimeException e) {
                // (A failure of its bookkeeping, not of its statement, which a count handles itself: the turn
                // is handed on all the same, and the job dropped, a count taken as lost, erring safe.)
                log.warnf("A turn of the opens counted in a chart database failed; its job is dropped: %s", e.toString());
                try {
                    next.drop();
                } catch (RuntimeException x) {
                    log.debugf("Dropping it failed too: %s", x.toString());
                }
            }
            synchronized (lanes) {
                ArrayDeque<Job> lane = lanes.get(database);
                if (lane == null || lane.isEmpty()) {
                    lanes.remove(database);
                    if (error != null) {
                        throw error;
                    }
                    return;
                }
            }
            if (!draining || error != null) {
                turn(database);
                if (error != null) {
                    throw error;
                }
                return;
            }
        }
    }

    /** The counts of {@code database} still waiting, lost (none is made), and its upkeep left for another time. */
    private void dropLane(String database) {
        ArrayDeque<Job> lane;
        synchronized (lanes) {
            lane = lanes.remove(database);
            if (lane != null) {
                waitingCount -= (int) lane.stream().filter(j -> j instanceof Count).count();
            }
        }
        if (lane != null) {
            lane.forEach(Job::drop);
        }
    }

    /** How many counts wait, over the gateway (tests). */
    int waitingCount() {
        synchronized (lanes) {
            return waitingCount;
        }
    }

    /** What a database's turn on the counting threads makes: a count, or a chart table's upkeep after one. */
    private interface Job extends Runnable {
        /** Not made (its queue dropped): a count is lost, an upkeep left for a later count to ask again. */
        void drop();
    }

    /**
     * One open to count on the counting thread; while it waits, a clean-up list read leaves its chart out and
     * answers for no later than its open ({@link #listedAt}), and a delete from that list by anyone but its viewer
     * is refused ({@link #openedSince}).
     */
    private final class Count implements Job {
        private final ChartOpens opens;
        /**
         * The id its table held as the chart was read ({@link ChartOpens#tableOn}; null: none then): it goes
         * only into that table, is lost for it when the connection reaches another by then, and waits under it.
         */
        private final String table;
        private final String chartId;
        private final String viewer;
        private final String key;
        private final long at;
        /** The database it is counted in turn with ({@link ChartOpens#countingLane}), as known when it was asked. */
        final String lane;
        /** The daily slot it holds ({@link #firstDaily}), or null: not a daily open. */
        final String daySlot;

        Count(ChartOpens opens, String table, String chartId, String viewer, String key, long at, String daySlot) {
            this.daySlot = daySlot;
            this.lane = opens.countingLane();
            this.opens = opens;
            this.table = table;
            this.chartId = chartId;
            this.viewer = viewer;
            this.key = key;
            this.at = at;
        }

        @Override
        public void run() {
            // (The opens lost of its own table: written to its markers when they do not hold them yet.)
            ChartOpens.Lost keep = table == null ? null : ledger.toKeep(table);
            try {
                opens.countOpen(chartId, viewer, at, keep, table, daySlot != null);
            } catch (Throwable e) {
                // (An Error too: the open is lost and its minute given back, then the Error goes on.)
                log.debugf("An open of chart %s was not counted: %s", chartId, e.toString());
                lost(this);
                if (e instanceof Error x) {
                    throw x;
                }
                return;
            } finally {
                dequeued(this);
            }
            // (Its table's indexes and prune in a turn of their own, after this count left the queue.)
            upkeepSoon(opens, lane, at);
        }

        /** Not counted: lost, and only then no longer waiting, so a clean-up always sees one or the other. */
        @Override
        public void drop() {
            lost(this);
            dequeued(this);
        }
    }

    private void dequeued(Count c) {
        if (c.table != null) {
            ledger.dequeued(c.table, c.chartId, c.viewer, c.at);
        }
    }

    /**
     * An open not counted: remembered for its table (the id it held as the chart was read, else the id read
     * there last; none known: not remembered, since its table started counting no earlier than this open, so
     * no clean-up asks of it), and its minute given back, a daily slot it held too ({@link #releaseDaily}),
     * so the next daily open counts that day.
     */
    private void lost(Count c) {
        String table = c.table != null ? c.table : c.opens.tableIdentity();
        if (table != null) {
            ledger.lost(table, c.at, c.at);
        }
        synchronized (this) {
            counted.remove(c.key);
        }
        releaseDaily(c.daySlot, ChartUsage.dayOf(c.at));
    }

    /**
     * A chart table's upkeep: its check again where a read found it may be gone ({@link ChartOpens#recheck}),
     * its indexes where they are due ({@link ChartOpens#ensureIndex}) and its prune
     * ({@link #prune}), in a turn of their own in its database's queue, after the count that asked for it
     * left it: so neither holds a count in hand (a clean-up sees no count waiting for them, shutdown none
     * running), and the database's counts still go one at a time with them. Skipped at shutdown. At most one
     * waits per table.
     */
    private final class Upkeep implements Job {
        private final ChartOpens opens;
        private final String table;
        private final String lane;
        private final long at;

        Upkeep(ChartOpens opens, String table, String lane, long at) {
            this.opens = opens;
            this.table = table;
            this.lane = lane;
            this.at = at;
        }

        @Override
        public void run() {
            boolean more = false;
            try {
                if (!draining) {
                    opens.recheck();
                    opens.ensureIndex();
                    more = prune(opens, table, at);
                }
            } finally {
                upkeepQueued.remove(table);
            }
            if (more) {
                // (A backlog: its next days in another turn, behind the counts that came meanwhile.)
                upkeepSoon(opens, lane, at);
            }
        }

        @Override
        public void drop() {
            upkeepQueued.remove(table);
        }
    }

    /**
     * {@code opens}' table's upkeep queued in its database's turn when a read of its id found it may be gone and
     * its check again is due ({@link ChartOpens#recheck}), through {@link #enqueue}: its queue made and its turn started when no count
     * waits, as for a count. At most one upkeep waits per table.
     */
    private void recheckSoon(ChartOpens opens, long at) {
        String table = keyOf(opens);
        if (draining || !opens.recheckDue() || !upkeepQueued.add(table)) {
            return;
        }
        String lane = opens.countingLane();
        enqueue(lane, new Upkeep(opens, table, lane, at));
    }

    /** {@code opens}' table's upkeep queued behind its database's counts, when it has anything to do. */
    private void upkeepSoon(ChartOpens opens, String lane, long at) {
        String table = keyOf(opens);
        if (draining || !opens.indexDue() && !pruneDue(table, ChartUsage.dayOf(at), at) || !upkeepQueued.add(table)) {
            return;
        }
        synchronized (lanes) {
            ArrayDeque<Job> queue = lanes.get(lane);
            if (queue != null) {
                queue.add(new Upkeep(opens, table, lane, at));
                return;
            }
        }
        // (Its queue was dropped meanwhile: shutting down.)
        upkeepQueued.remove(table);
    }

    // ----- what a clean-up asks -----

    // (Each of these by the id the table held as the asking request read its markers, ChartOpens.Read.table:
    // what is kept of another table, one the connection reached before, never counts.)

    /**
     * The time a clean-up of {@code table} read at {@code now} answers for: {@code now}, or the open of the
     * earliest count still waiting when that is earlier.
     */
    long listedAt(String table, long now) {
        return table == null ? now : ledger.listedAt(table, now);
    }

    /**
     * The charts of {@code table} of which a count of an open still waits: a clean-up list read now leaves
     * them out, since they were opened ({@link ChartService#unused}).
     */
    Set<String> waitingCharts(String table) {
        return table == null ? Set.of() : ledger.waitingCharts(table);
    }

    /**
     * Whether {@code chartId} was opened at or after {@code since} by someone other than {@code except}
     * (null: by anyone): a count of such an open still waits for {@code table}, or one was counted that late
     * in {@code opens}' table ({@link ChartOpens#openedSince}, {@code step} run before its statement).
     */
    boolean openedSince(ChartOpens opens, String table, String chartId, long since, ChartUser except,
            ChartStore.Check step, IntSupplier timeoutS) throws Exception {
        String viewer = except == null ? null : viewerOf(except);
        return table != null && ledger.waiting(table, chartId, viewer)
            || opens.openedSince(chartId, since, viewer, step, timeoutS);
    }

    /**
     * Since when opens of {@code table} after {@code since} may be missing (0: none lost then), of those lost
     * on this gateway since it started and those its markers hold as the asking request read them
     * ({@code marked}, {@link ChartOpens#freshMarkers}; null: none).
     */
    long lostSince(String table, ChartOpens.Lost marked, long since) {
        return ledger.lostSince(table, marked, since);
    }

    /**
     * What the upkeep of {@code opens}' table is kept under: the id the table itself holds
     * ({@link ChartOpens#tableIdentity}: the same whatever the connection to it is called or how its URL is
     * written), or, until that is read, the table by its connection's name ({@link ChartOpens#usageTable}).
     */
    static String keyOf(ChartOpens opens) {
        String id = opens.tableIdentity();
        return id != null ? id : opens.usageTable();
    }

    /**
     * The opens past {@link ChartUsage#KEEP_DAYS} days removed from {@code opens}' table (kept under
     * {@code table}), once a day, a day of them per statement and {@link #PRUNE_DAYS_PER_TURN} at most a turn:
     * the day is taken as pruned only once none is left; a failure or a statement given up leaves it to be
     * tried again {@link #PRUNE_RETRY_MS} later (the days removed before stay removed). Whether days are left
     * for another turn.
     */
    private boolean prune(ChartOpens opens, String table, long at) {
        long day = ChartUsage.dayOf(at);
        if (!pruneDue(table, day, at)) {
            return false;
        }
        try {
            for (int i = 0; i < PRUNE_DAYS_PER_TURN; i++) {
                if (!opens.pruneOldestDay(day - ChartUsage.KEEP_DAYS)) {
                    prunedOn.put(table, day);
                    pruneFailed.remove(table);
                    pruneWarned.remove(table);
                    opens.pruneFailed(null);
                    return false;
                }
            }
            opens.pruneFailed(null);
            return true;
        } catch (Exception e) {
            pruneFailed.put(table, at);
            opens.pruneFailed(e);
            // (Once a table until a prune of it goes through again: the status says it meanwhile.)
            if (pruneWarned.size() < MAX_TABLES && pruneWarned.add(table)) {
                log.warnf("Chart opens older than %d days were not removed from %s, tried again in an hour: %s",
                    ChartUsage.KEEP_DAYS, opens.viewTable(), e.toString());
            } else {
                log.debugf("Old chart opens were not removed, tried again in an hour: %s", e.toString());
            }
            return false;
        }
    }

    /**
     * Whether the table of this key has opens to prune on {@code day} at {@code now}: not pruned through that
     * day yet, and no prune failed in the {@link #PRUNE_RETRY_MS} before {@code now}. Reads nothing.
     */
    boolean pruneDue(String table, long day, long now) {
        if (prunedOn.size() > MAX_TABLES) {
            prunedOn.clear();
        }
        if (pruneFailed.size() > MAX_TABLES) {
            pruneFailed.clear();
        }
        Long last = prunedOn.get(table);
        if (last != null && last >= day) {
            return false;
        }
        Long failed = pruneFailed.get(table);
        return failed == null || now < failed || now - failed >= PRUNE_RETRY_MS;
    }

    /** The key of a viewer's daily open of a chart in the chart table {@code slots} ({@link ChartOpens#usageTable}). */
    private static String dailyKey(String slots, String viewer, String chartId) {
        return slots + "\u0000" + viewer + "\u0000" + chartId;
    }

    /**
     * Whether no daily open of this viewer and chart ({@link #dailyKey}) is counted or on its way on UTC day
     * {@code day} yet: reserved when not, until its count goes through, and given back when it does not
     * ({@link #releaseDaily}). Those of earlier days are forgotten as a new day starts; past
     * {@link #MAX_REMEMBERED} the oldest noted are, the opens table then deciding.
     */
    private synchronized boolean firstDaily(String key, long day) {
        if (day != dailyDay) {
            dailies.clear();
            dailyDay = day;
        }
        if (!dailies.add(key)) {
            return false;
        }
        if (dailies.size() > MAX_REMEMBERED) {
            Iterator<String> it = dailies.iterator();
            it.next();
            it.remove();
        }
        return true;
    }

    /** The daily slot {@code key} on {@code day} given back (its count did not go through). */
    private synchronized void releaseDaily(String key, long day) {
        if (key != null && day == dailyDay) {
            dailies.remove(key);
        }
    }

    /**
     * Whether this key (its chart and {@code minute} in it) was not counted yet, taken as counted at once, in one
     * step; those of minutes before the one before forgotten, and past {@link #MAX_REMEMBERED} the earliest.
     */
    private synchronized boolean firstInMinute(String key, long minute) {
        if (counted.putIfAbsent(key, minute) != null) {
            return false;
        }
        Iterator<Map.Entry<String, Long>> it = counted.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> e = it.next();
            if (counted.size() > MAX_REMEMBERED || e.getValue() < minute - 1) {
                it.remove();
            } else {
                break;
            }
        }
        return true;
    }

    /**
     * Who opened a chart, as the table keeps it: a signed-in user as a keyed code of identity provider
     * and username (an empty provider and none alike; {@link KeyedHash}), so the people are counted but
     * not known; every anonymous session as {@link #ANONYMOUS}.
     */
    public String viewerOf(ChartUser user) {
        if (user != null && user.authenticated()) {
            return viewers.of("user", user.source() == null ? "" : user.source(), user.userName());
        }
        return ANONYMOUS;
    }

    /**
     * Who owns a chart as {@code viewer} may keep it in the browser (the people it hides in its list): a keyed
     * code of the viewer and the owner (identity provider, an empty one and none alike, and username) under this
     * gateway's viewer key, so it stays the same over gateway restarts, unlike the list's {@code ownerKey}; another
     * viewer gets another code for the same owner, so one kept in a browser tells nothing another's does. Like the
     * viewer codes it is one gateway's own: a redundant pair's backup gives other codes.
     */
    public String personKey(ChartUser viewer, ChartRecord chart) {
        boolean known = viewer != null && viewer.authenticated();
        return viewers.of("person", known ? (viewer.source() == null ? "" : viewer.source()) : "", known ? viewer.userName() : "",
            chart.ownerSource() == null ? "" : chart.ownerSource(), chart.ownerUser()).substring(0, 24);
    }

    /**
     * Stops the threads: the counts still waiting are given {@link #DRAIN_MS} to be made, the rest are
     * dropped (a restart forgets the opens lost that no marker holds yet); no upkeep is made then.
     */
    public void shutdown() {
        draining = true;
        if (own != null) {
            own.shutdown();
            try {
                if (!own.awaitTermination(DRAIN_MS, TimeUnit.MILLISECONDS)) {
                    dropWaiting();
                }
            } catch (InterruptedException e) {
                dropWaiting();
                Thread.currentThread().interrupt();
            }
        }
    }

    private void dropWaiting() {
        own.shutdownNow();
        List<String> tables;
        synchronized (lanes) {
            tables = List.copyOf(lanes.keySet());
        }
        tables.forEach(this::dropLane);
        try {
            // (The count it was making, interrupted, drops itself; one that does not end is taken as lost.)
            own.awaitTermination(500, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
