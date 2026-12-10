package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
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
 * schema, {@link TableIdentity};
 * {@link #MAX_WAITING_PER_DATABASE}, {@link #MAX_WAITING} over the gateway) and one count at a time, the
 * databases taking turns, so a chart database that is slow or hangs holds one counting thread at most and
 * loses only the opens of its own tables. A count that cannot be made (its
 * queue full, the write failed) is logged at debug, remembered as lost for its chart table where it is
 * ({@link #keyOf}, {@link OpenLedger#lost}: so a connection of another name to it sees it too), kept in the file soon ({@link #saveSoon}: on a thread of its own, never the
 * request's, at once and then once a second at most) and takes no minute: the next open of that chart by
 * that person is counted; an {@link Error} while counting too. Once
 * per person, chart of a chart table ({@link #keyOf}) and minute of a UTC day ({@link #SAME_OPEN_MS}; an anonymous session: per session): a
 * page loaded again, or a chart opened twice in a row, is one open; the first open of a new day always
 * counts. A person is kept as a keyed code
 * ({@link #viewerOf}), never who; every anonymous session of a day is one viewer. It also prunes the
 * opens past {@link ChartUsage#KEEP_DAYS} days from each chart table once a day ({@link #pruneDue}),
 * by the table, so a configuration made again over the same table does not prune it again. Pruning
 * follows a count: a table nobody opens a chart of keeps its old rows until one is. The opens lost are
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

    /** Opens of one chart by one person (an anonymous session: by one session) within this time count once. */
    public static final long SAME_OPEN_MS = 60_000;
    /** Most recent opens remembered for {@link #SAME_OPEN_MS}; past it the oldest are forgotten. */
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

    private final Executor executor;
    /** Where the file of the opens lost is written ({@link #saveSoon}): never a request's thread. */
    private final Executor saver;
    /** Whether a save of that file is asked for and not begun yet. */
    private final AtomicBoolean saveAsked = new AtomicBoolean();
    private final KeyedHash viewers;
    /** When each person's (or anonymous session's) chart was last counted, the oldest first. */
    private final LinkedHashMap<String, Long> counted = new LinkedHashMap<>();
    /** The UTC day each chart table's opens were last pruned on, by {@link #keyOf}. */
    private final Map<String, Long> prunedOn = new ConcurrentHashMap<>();
    /** The counting thread when it is the hook's (null in tests): drained at {@link #shutdown}. */
    private final ExecutorService own;
    private final UsageThreads usage;
    /** The opens lost and the counts waiting, by chart table. */
    private final OpenLedger ledger;
    /** The counts the counting threads are making now. */
    private final Set<Count> running = ConcurrentHashMap.newKeySet();
    /** The counts waiting, by database ({@link ChartOpens#countingLane}); a database is here while it has a turn. */
    private final Map<String, ArrayDeque<Count>> lanes = new HashMap<>();
    /** How many counts the lanes hold. */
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

    /** The threads the lists read their open counts on. */
    public UsageThreads usage() {
        return usage;
    }

    /**
     * A saved chart's answer went out at {@code at} to be shown to the session's user: counted in
     * {@code charts}' table on that day, unless the same person (an anonymous session: the same
     * session) was counted for the chart in the minute before. Never throws.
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
        if (daily && anonymous && !firstAnonymousDaily(table + "\u0000" + chartId, ChartUsage.dayOf(at))) {
            return;
        }
        // (Of its chart table, where it is: a chart of one id in two tables is two charts. Within its UTC
        // day: the first open of a new day is counted, however soon after the last.)
        String key = once + "\u0000" + table + "\u0000" + chartId + "\u0000" + ChartUsage.dayOf(at);
        if (!firstInMinute(key, at)) {
            return;
        }
        Count count = new Count(opens, table, chartId, viewer, key, at);
        String database = count.lane;
        ledger.queued(table, chartId, viewer, at);
        boolean refused;
        boolean start = false;
        synchronized (lanes) {
            ArrayDeque<Count> lane = lanes.get(database);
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
            Count next;
            synchronized (lanes) {
                ArrayDeque<Count> lane = lanes.get(database);
                next = lane == null ? null : lane.poll();
                if (next == null) {
                    lanes.remove(database);
                    return;
                }
                waitingCount--;
            }
            Error error = null;
            try {
                next.run();
            } catch (Error e) {
                // (Thrown on once the database's turn is settled, so its other counts are not left waiting.)
                error = e;
            }
            synchronized (lanes) {
                ArrayDeque<Count> lane = lanes.get(database);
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

    /** The counts of {@code database} still waiting, lost (none is made). */
    private void dropLane(String database) {
        ArrayDeque<Count> lane;
        synchronized (lanes) {
            lane = lanes.remove(database);
            if (lane != null) {
                waitingCount -= lane.size();
            }
        }
        if (lane != null) {
            lane.forEach(Count::drop);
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

    /** One open to count on the counting thread; while it waits, a delete from the clean-up list is refused. */
    private final class Count implements Runnable {
        private final ChartOpens opens;
        /** Its chart table as it was known when it was asked ({@link #keyOf}): its wait is kept under it. */
        private final String table;
        private final String chartId;
        private final String viewer;
        private final String key;
        private final long at;
        /** The database it is counted in turn with ({@link ChartOpens#countingLane}), as known when it was asked. */
        final String lane;

        Count(ChartOpens opens, String table, String chartId, String viewer, String key, long at) {
            this.lane = opens.countingLane();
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
                if (opens.countOpen(chartId, viewer, at, keep)) {
                    for (String k : keysOf(opens)) {
                        ledger.written(k, keep);
                    }
                }
            } catch (Throwable e) {
                // (An Error too: the open is lost and its minute given back, then the Error goes on.)
                log.debugf("An open of chart %s was not counted: %s", chartId, e.toString());
                lost(this);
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
            prune(opens, at);
        }

        /** Not counted: lost, and only then no longer waiting, so a clean-up always sees one or the other. */
        void drop() {
            lost(this);
            ledger.dequeued(table(), chartId, viewer, at);
        }
    }

    /** An open not counted: remembered for its table (where it is, once known), and its minute given back. */
    private void lost(Count c) {
        ledger.lost(keyOf(c.opens), c.at, c.at);
        synchronized (this) {
            counted.remove(c.key, c.at);
        }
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
     * those lost on this gateway and those its markers hold.
     */
    long lostSince(ChartOpens opens, long since) {
        return ledger.lostSince(keysOf(opens), opens.marked(), since);
    }

    /**
     * What the opens of {@code opens}' table are kept under: where the table is
     * ({@link ChartOpens#tableIdentity}: its database and name, whatever the connection to it is called),
     * or, until that is known, the table by its connection's name ({@link ChartOpens#usageTable}).
     */
    static String keyOf(ChartOpens opens) {
        String id = opens.tableIdentity();
        return id != null ? id : opens.usageTable();
    }

    /**
     * Every key the opens of {@code opens}' table may be kept under: where it is, once known, and its
     * connection's name, under which what was kept before that is known stays. What the name holds is
     * carried to where the table is as well, so a connection of another name to it sees it too.
     */
    private List<String> keysOf(ChartOpens opens) {
        String id = opens.tableIdentity();
        if (id == null) {
            return List.of(opens.usageTable());
        }
        ledger.carry(opens.usageTable(), id);
        return List.of(id, opens.usageTable());
    }

    /** The opens past {@link ChartUsage#KEEP_DAYS} days removed from {@code charts}' table, once a day. */
    private void prune(ChartOpens opens, long at) {
        long day = ChartUsage.dayOf(at);
        if (!pruneDue(keyOf(opens), day)) {
            return;
        }
        try {
            opens.pruneOpens(day - ChartUsage.KEEP_DAYS);
        } catch (Exception e) {
            log.debugf("Old chart opens were not removed: %s", e.toString());
        }
    }

    /** Whether the table of this key was not pruned on {@code day} yet; remembers it as pruned then. */
    boolean pruneDue(String table, long day) {
        if (prunedOn.size() > MAX_TABLES) {
            prunedOn.clear();
        }
        Long last = prunedOn.get(table);
        if (last != null && last >= day) {
            return false;
        }
        prunedOn.put(table, day);
        return true;
    }

    /** Whether this key's chart was not counted in the minute before {@code now}; remembers it as counted then. */
    /**
     * Whether no anonymous daily open of {@code chart} (its table and id) was counted on UTC day {@code day}
     * yet: noted when not. Those of earlier days are forgotten as a new day starts; past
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

    /** The charts an anonymous daily open was counted of on {@link #anonymousDay}, oldest first. */
    private final Set<String> anonymousDaily = new java.util.LinkedHashSet<>();
    private long anonymousDay = Long.MIN_VALUE;

    private synchronized boolean firstInMinute(String key, long now) {
        Long last = counted.get(key);
        if (last != null && now - last < SAME_OPEN_MS && now >= last) {
            return false;
        }
        counted.remove(key);
        counted.put(key, now);
        Iterator<Map.Entry<String, Long>> it = counted.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, Long> e = it.next();
            if (counted.size() > MAX_REMEMBERED || now - e.getValue() >= SAME_OPEN_MS) {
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
     * dropped as lost, and one still in hand then is taken as lost too (made after all, it was counted as
     * well: a lost open only says opens may be missing); then the opens lost are kept in the file for the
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
            ledger.lost(keyOf(c.opens), c.at, c.at);
        }
        saveWithin(SAVE_WAIT_MS);
    }

    /** The file written on a thread of its own, waited for {@code waitMs} at most; whether it was. */
    boolean saveWithin(long waitMs) {
        Thread t = new Thread(ledger::save, "powerchart-ultra-opens-lost");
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
        return true;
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
