package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.file.Path;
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
import java.util.concurrent.atomic.AtomicBoolean;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * Counts the opens of saved charts over the gateway ({@link ChartUsage}): once a chart's answer was
 * sent, at the time it was sent, best effort, on the hook's counting threads ({@link #THREADS}), so an open
 * never waits for it nor fails by it. Each database has a queue of its own ({@link ChartOpens#countingLane}:
 * the database a chart table was reached on, a hash of its connection's URL brought to one form, catalog and
 * schema, {@link TableIdentity}: fairness only;
 * {@link #MAX_WAITING_PER_DATABASE}, {@link #MAX_WAITING} over the gateway) and one count at a time, the
 * databases taking turns, so a chart database that is slow or hangs holds one counting thread at most and
 * loses only the opens of its own tables. A count that cannot be made (its
 * queue full, the write failed) is logged at debug, remembered as lost for its chart table by the id the
 * table holds ({@link #keyOf}, {@link OpenLedger#lost}: so a connection of another name or URL to it sees it too), kept in the file soon ({@link #saveSoon}: on a thread of its own, never the
 * request's, at once and then once a second at most) and takes no minute: the next open of that chart by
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
 * count: a table nobody opens a chart of keeps its old rows until one is. The opens lost are
 * kept over a restart: written to their table's markers by its next count that goes through, and to a
 * file of the gateway's own ({@link OpenLedger#save}) when a count fails or is refused and at shutdown,
 * which first
 * gives the counts waiting {@link #DRAIN_MS} to be made and takes those it could not make, the one in
 * hand too, as lost, then waits {@link #SAVE_WAIT_MS} at most for the file. Its {@link OpenLedger} also tells a clean-up the counts still waiting
 * ({@link #listedAt}, {@link #openedSince}), and it hands the lists the hook's threads for open counts
 * ({@link #usage}). The viewer key and the opens lost are this gateway's own: a redundant pair's backup
 * counts a person as another viewer after a failover, and knows only the opens it lost itself and those
 * the tables' markers hold.
 */
public final class ChartViews {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * Opens of one chart by one person (an anonymous session: by one session) within one such span of the
     * clock (whole minutes since 1970, UTC) count once.
     */
    public static final long SAME_OPEN_MS = 60_000;
    /** Most minutes of opens remembered ({@link #SAME_OPEN_MS}); past it the earliest are forgotten. */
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
    /** How long shutdown waits for the file of the opens lost to be written (one stuck is left, logged). */
    static final long SAVE_WAIT_MS = 2_000;
    /** How long after a prune of a chart table failed (or ran out of time) it is tried again. */
    static final long PRUNE_RETRY_MS = 60 * 60_000;
    /** Days of opens a prune removes in one turn ({@link ChartOpens#pruneOldestDay}); more wait for its next. */
    static final int PRUNE_DAYS_PER_TURN = 7;

    private final Executor executor;
    /** Where the file of the opens lost is written ({@link #saveSoon}): never a request's thread. */
    private final Executor saver;
    /** Whether a save of that file is asked for and not begun yet. */
    private final AtomicBoolean saveAsked = new AtomicBoolean();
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
    /** The charts an anonymous daily open is counted of, or on its way, on {@link #anonymousDay}, oldest first. */
    private final Set<String> anonymousDaily = new LinkedHashSet<>();
    /** The UTC day {@link #anonymousDaily} is of. */
    private long anonymousDay = Long.MIN_VALUE;
    /** The counting thread when it is the hook's (null in tests): drained at {@link #shutdown}. */
    private final ExecutorService own;
    private final UsageThreads usage;
    /** The opens lost and the counts waiting, by chart table. */
    private final OpenLedger ledger;
    /** The counts the counting threads are making now. */
    private final Set<Count> running = ConcurrentHashMap.newKeySet();
    /** The counts waiting, by database ({@link ChartOpens#countingLane}); a database is here while it has a turn. */
    private final Map<String, ArrayDeque<Job>> lanes = new HashMap<>();
    /** How many counts the lanes hold (their upkeep left out). */
    private int waitingCount;
    /** Set by {@link #shutdown}: a database's turn then makes all its counts it can in the time given. */
    private volatile boolean draining;

    /**
     * Counting on {@code counting}, the hook's {@link #THREADS} threads with a queue of {@link #MAX_WAITING}
     * (drained by {@link #shutdown}, then shut down by the hook), the opens lost written to {@code lostFile}
     * on {@code saver} (the hook's one thread for it; those the file kept taken back now), the lists' open
     * counts read on {@code usage}, viewers kept as codes under {@code viewers}.
     */
    public ChartViews(ExecutorService counting, Executor saver, UsageThreads usage, KeyedHash viewers,
            Path lostFile) {
        this.own = counting;
        this.executor = counting;
        this.saver = saver;
        this.usage = usage;
        this.viewers = viewers;
        this.ledger = new OpenLedger(lostFile);
    }

    /** On {@code executor} (tests). */
    ChartViews(Executor executor, KeyedHash viewers) {
        this(executor, viewers, null);
    }

    /** On {@code executor}, the opens lost kept in {@code lostFile} (tests). */
    ChartViews(Executor executor, KeyedHash viewers, Path lostFile) {
        this(executor, Runnable::run, viewers, lostFile);
    }

    /** On {@code executor}, the file of the opens lost written on {@code saver} (tests). */
    ChartViews(Executor executor, Executor saver, KeyedHash viewers, Path lostFile) {
        this(executor, saver, viewers, lostFile, null);
    }

    /** The same, the file written by {@code writer} (null: as the gateway writes it; tests). */
    ChartViews(Executor executor, Executor saver, KeyedHash viewers, Path lostFile, OpenLedger.FileWriter writer) {
        this.own = null;
        this.executor = executor;
        this.saver = saver;
        this.usage = UsageThreads.forTests();
        this.viewers = viewers;
        this.ledger = writer == null ? new OpenLedger(lostFile) : new OpenLedger(lostFile, writer);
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
     */
    public void opened(ChartService charts, String session, ChartUser user, String chartId, long at) {
        opened(charts, session, user, chartId, at, false);
    }

    /**
     * As above; {@code daily}: the open of a chart that stayed on screen into another UTC day (the browser's
     * daily open), which all anonymous sessions count once a chart, chart table and UTC day, since they are
     * one viewer: a wall of anonymous displays makes one count a day, not one each, and none of them waits in
     * the queue.
     */
    public void opened(ChartService charts, String session, ChartUser user, String chartId, long at, boolean daily) {
        if (charts == null || chartId == null || chartId.isEmpty()) {
            return;
        }
        String viewer = viewerOf(user);
        boolean anonymous = ANONYMOUS.equals(viewer);
        String once = anonymous ? "s\u0000" + session : "u\u0000" + viewer;
        ChartOpens opens = charts.opens();
        String table = keyOf(opens);
        // (Its slots by the table as its configuration reaches it, its connection and prefix, which never
        // changes as the table's own id is read, unlike keyOf. Reserved while its count waits or once it went
        // through; given back when it does not, below and in lost, so another display counts that day.)
        String slots = opens.usageTable();
        String daySlot = daily && anonymous ? slots + "\u0000" + chartId : null;
        if (daySlot != null && !firstAnonymousDaily(daySlot, ChartUsage.dayOf(at))) {
            return;
        }
        // (Of its chart table: a chart of one id in two tables is two charts. Within its UTC day: the first
        // open of a new day is counted, however soon after the last.)
        // (By the minute of the time its answer went, not by the time since the last: two requests a moment
        // apart, in either order, are one open.)
        long minute = Math.floorDiv(at, SAME_OPEN_MS);
        String key = once + "\u0000" + slots + "\u0000" + chartId + "\u0000" + ChartUsage.dayOf(at) + "\u0000" + minute;
        if (!firstInMinute(key, minute)) {
            releaseAnonymousDaily(daySlot, ChartUsage.dayOf(at));
            return;
        }
        Count count = new Count(opens, table, chartId, viewer, key, at, daySlot);
        String database = count.lane;
        ledger.queued(table, chartId, viewer, at);
        boolean refused;
        boolean start = false;
        synchronized (lanes) {
            ArrayDeque<Job> lane = lanes.get(database);
            refused = waitingCount >= MAX_WAITING || lane != null && lane.size() >= MAX_WAITING_PER_DATABASE;
            if (!refused) {
                if (lane == null) {
                    lane = new ArrayDeque<>();
                    lanes.put(database, lane);
                    start = true;
                }
                lane.add(count);
                waitingCount++;
            }
        }
        if (refused) {
            // (Its database's queue, or the gateway's, is full: this open goes uncounted.)
            log.debugf("An open of chart %s was not counted: too many opens wait to be counted", chartId);
            count.drop();
            // (Kept in the file on the saver's thread: never written here, on the request's.)
            saveSoon();
        } else if (start) {
            turn(database);
        }
    }

    /** Run in a database's turn before each job, inside its failure handling (tests: a failure injected). */
    volatile Runnable beforeJob;

    /** {@code database}'s turn on the counting threads; refused (shut down), its counts waiting are lost. */
    private void turn(String database) {
        try {
            executor.execute(() -> countFor(database));
        } catch (RejectedExecutionException e) {
            dropLane(database);
            saveSoon();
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
                saveSoon();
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

    /**
     * The opens lost written to the file on the saver's thread: at once, and once a second at most while
     * opens keep being lost ({@link OpenLedger#SAVE_EVERY_MS}), the losses of that second in one write.
     * Never blocks: a save asked while one waits is that one; one the saver refuses (shut down) is left to
     * {@link #shutdown}, which writes the file in any case.
     */
    private void saveSoon() {
        if (!saveAsked.compareAndSet(false, true)) {
            return;
        }
        try {
            saver.execute(() -> {
                long wait = ledger.saveDueIn(System.currentTimeMillis());
                if (wait > 0) {
                    try {
                        Thread.sleep(wait);
                    } catch (InterruptedException e) {
                        saveAsked.set(false);
                        Thread.currentThread().interrupt();
                        return;
                    }
                }
                saveAsked.set(false);
                ledger.save();
            });
        } catch (RejectedExecutionException e) {
            saveAsked.set(false);
        }
    }

    /** What a database's turn on the counting threads makes: a count, or a chart table's upkeep after one. */
    private interface Job extends Runnable {
        /** Not made (its queue dropped): a count is lost, an upkeep left for a later count to ask again. */
        void drop();
    }

    /** One open to count on the counting thread; while it waits, a delete from the clean-up list is refused. */
    private final class Count implements Job {
        private final ChartOpens opens;
        /** Its chart table as it was known when it was asked ({@link #keyOf}): its wait is kept under it. */
        private final String table;
        private final String chartId;
        private final String viewer;
        private final String key;
        private final long at;
        /** The database it is counted in turn with ({@link ChartOpens#countingLane}), as known when it was asked. */
        final String lane;
        /**
         * Its table's own id when it was asked ({@link ChartOpens#tableIdentity}; null: not known then): it
         * goes only into that table, and is lost for it when the connection reaches another by then.
         */
        private final String queuedFor;
        /** The anonymous daily slot it holds ({@link #firstAnonymousDaily}), or null. */
        final String daySlot;
        /** Whether its open went into the table. */
        private boolean finished;
        /** The loss shutdown recorded while it was still being made ({@link #lostAtShutdown}), or null. */
        private OpenLedger.Change shutdownLoss;

        Count(ChartOpens opens, String table, String chartId, String viewer, String key, long at, String daySlot) {
            this.daySlot = daySlot;
            this.lane = opens.countingLane();
            this.queuedFor = opens.tableIdentity();
            this.opens = opens;
            this.table = table;
            this.chartId = chartId;
            this.viewer = viewer;
            this.key = key;
            this.at = at;
        }

        String table() {
            return table;
        }

        @Override
        public void run() {
            running.add(this);
            ChartOpens.Lost keep = ledger.toKeep(keysOf(opens));
            try {
                boolean kept = opens.countOpen(chartId, viewer, at, keep, queuedFor);
                finished();
                if (kept) {
                    for (String k : keysOf(opens)) {
                        ledger.written(k, keep);
                    }
                }
            } catch (Throwable e) {
                // (An Error too: the open is lost and its minute given back, then the Error goes on.)
                log.debugf("An open of chart %s was not counted: %s", chartId, e.toString());
                lost(this, e instanceof ChartOpens.Moved ? queuedFor : null);
                // (Its table could not be written: the lost open kept in the file meanwhile.)
                saveSoon();
                if (e instanceof Error x) {
                    throw x;
                }
                return;
            } finally {
                running.remove(this);
                ledger.dequeued(table(), chartId, viewer, at);
            }
            // (Its table's indexes and prune in a turn of their own, after this count left the queue.)
            upkeepSoon(opens, lane, at);
        }

        /** Its open is in the table: a loss shutdown recorded for it meanwhile is taken back. */
        private synchronized void finished() {
            finished = true;
            if (shutdownLoss != null) {
                ledger.takeBack(shutdownLoss);
                shutdownLoss = null;
            }
        }

        /**
         * At shutdown, still being made past the time given: taken as lost unless it went into the table, and
         * that loss taken back should it go in before the file is written ({@link #finished}).
         */
        synchronized void lostAtShutdown() {
            if (!finished && shutdownLoss == null) {
                shutdownLoss = ledger.lostUnlessCounted(keyOf(opens), at, at);
            }
        }

        /** Not counted: lost, and only then no longer waiting, so a clean-up always sees one or the other. */
        @Override
        public void drop() {
            lost(this, null);
            ledger.dequeued(table(), chartId, viewer, at);
        }
    }

    /**
     * An open not counted: remembered for its table (where it is, once known), and its minute given back, an
     * anonymous daily slot it held too ({@link #releaseAnonymousDaily}), so another display counts that day.
     * {@code table} (null: where its table is now) names the table it is lost for.
     */
    private void lost(Count c, String table) {
        ledger.lost(table != null ? table : keyOf(c.opens), c.at, c.at);
        synchronized (this) {
            counted.remove(c.key);
        }
        releaseAnonymousDaily(c.daySlot, ChartUsage.dayOf(c.at));
    }

    /**
     * A chart table's upkeep: its indexes where they are due ({@link ChartOpens#ensureIndex}) and its prune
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

    /**
     * The time a clean-up of {@code opens}' table read at {@code now} answers for: {@code now}, or the open
     * of the earliest count still waiting when that is earlier.
     */
    long listedAt(ChartOpens opens, long now) {
        return ledger.listedAt(keysOf(opens), now);
    }

    /**
     * The charts of {@code opens}' table of which a count of an open still waits: a clean-up list read now
     * leaves them out, since they were opened ({@link ChartService#unused}).
     */
    Set<String> waitingCharts(ChartOpens opens) {
        return ledger.waitingCharts(keysOf(opens));
    }

    /**
     * Whether {@code chartId} was opened at or after {@code since} by someone other than {@code except}
     * (null: by anyone): a count of such an open still waits, or one was counted that late
     * ({@link ChartOpens#openedSince}, {@code step} run before its statement).
     */
    boolean openedSince(ChartOpens opens, String chartId, long since, ChartUser except, ChartStore.Check step)
            throws Exception {
        String viewer = except == null ? null : viewerOf(except);
        return ledger.waiting(keysOf(opens), chartId, viewer) || opens.openedSince(chartId, since, viewer, step);
    }

    /**
     * Since when opens of {@code opens}' table after {@code since} may be missing (0: none lost then), of
     * those lost on this gateway and those its markers hold as the asking request read them ({@code marked},
     * {@link ChartOpens#freshMarkers}; null: none), never as another request read them meanwhile.
     */
    long lostSince(ChartOpens opens, ChartOpens.Lost marked, long since) {
        return ledger.lostSince(keysOf(opens), marked, since);
    }

    /**
     * What the opens of {@code opens}' table are kept under: the id the table itself holds
     * ({@link ChartOpens#tableIdentity}: the same whatever the connection to it is called or how its URL is
     * written), or, until that is read, the table by its connection's name ({@link ChartOpens#usageTable}).
     */
    static String keyOf(ChartOpens opens) {
        String id = opens.tableIdentity();
        return id != null ? id : opens.usageTable();
    }

    /**
     * Every key the opens of {@code opens}' table may be kept under: its own id, once read, and its
     * connection's name, under which what was kept before that is known stays. What the name holds is
     * carried to the id as well, so a connection of another name to it sees it too.
     */
    private List<String> keysOf(ChartOpens opens) {
        String id = opens.tableIdentity();
        if (id == null) {
            return List.of(opens.usageTable());
        }
        ledger.carry(opens.usageTable(), id);
        return List.of(id, opens.usageTable());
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

    /**
     * Whether no anonymous daily open of {@code chart} (its table and id) is counted or on its way on UTC day
     * {@code day} yet: reserved when not, until its count goes through, and given back when it does not
     * ({@link #releaseAnonymousDaily}). Those of earlier days are forgotten as a new day starts; past
     * {@link #MAX_REMEMBERED} the oldest noted are, so a chart may then count once more that day.
     */
    private synchronized boolean firstAnonymousDaily(String chart, long day) {
        if (day != anonymousDay) {
            anonymousDaily.clear();
            anonymousDay = day;
        }
        if (!anonymousDaily.add(chart)) {
            return false;
        }
        if (anonymousDaily.size() > MAX_REMEMBERED) {
            Iterator<String> it = anonymousDaily.iterator();
            it.next();
            it.remove();
        }
        return true;
    }

    /** The anonymous daily slot of {@code chart} on {@code day} given back (its count did not go through). */
    private synchronized void releaseAnonymousDaily(String chart, long day) {
        if (chart != null && day == anonymousDay) {
            anonymousDaily.remove(chart);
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
     * Stops the threads: the counts still waiting are given {@link #DRAIN_MS} to be made, the rest are
     * dropped as lost, and one still in hand then is taken as lost too, unless it goes into the table before
     * the file is written ({@link Count#lostAtShutdown}: made after the file, it was counted as well, and a
     * lost open only says opens may be missing); no upkeep is made then; then the opens lost are kept in the file for the
     * next start, waited for {@link #SAVE_WAIT_MS} at most: a write that does not end then (a file system
     * that hangs, or a save before it stuck) is left to itself, logged, and the gateway goes on stopping.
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
        for (Count c : running) {
            c.lostAtShutdown();
        }
        saveWithin(SAVE_WAIT_MS);
    }

    /**
     * The file written on a thread of its own, waited for {@code waitMs} at most; whether it was: neither
     * when the write failed ({@link OpenLedger#save}, logged there) nor when it did not end in time.
     */
    boolean saveWithin(long waitMs) {
        AtomicBoolean saved = new AtomicBoolean();
        Thread t = new Thread(() -> saved.set(ledger.save()), "powerchart-ultra-opens-lost");
        t.setDaemon(true);
        t.start();
        try {
            t.join(waitMs);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        if (t.isAlive()) {
            log.warnf("The opens lost were not kept for the next start: writing their file took more than %d ms.",
                waitMs);
            return false;
        }
        if (!saved.get()) {
            log.warnf("The opens lost were not kept for the next start: their file could not be written.");
        }
        return saved.get();
    }

    /**
     * Why the opens lost could not be written to their file the last time (null: they were), for the
     * status of every configuration that saves charts: a restart would forget those not in their tables'
     * markers yet, and meanwhile every clean-up delete asks to be confirmed.
     */
    public String opensLostProblem() {
        String load = ledger.loadProblem();
        String save = ledger.saveProblem();
        return load == null ? save : save == null ? load : load + " " + save;
    }

    /**
     * Whether opens lost may be unknown to every clean-up ({@link OpenLedger#lossesUnknown}): a clean-up
     * delete then asks to be confirmed whatever time its list was read for.
     */
    boolean lossesUnknown() {
        return ledger.lossesUnknown();
    }

    /**
     * The chart tables of the configurations that run now, by their connection's name and table
     * ({@link ChartService#usageTable}), as {@code names} gives them: opens lost under such a name belong to
     * that table alone, those under a name none runs with to every table ({@link OpenLedger#lostSince}).
     */
    public void namesInUse(java.util.function.Supplier<Set<String>> names) {
        ledger.namesInUse(names);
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
