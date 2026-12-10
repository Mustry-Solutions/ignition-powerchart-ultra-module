package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * Counts the opens of saved charts over the gateway ({@link ChartUsage}): once a chart's answer was
 * sent, at the time it was sent, best effort, on a thread of its own with a bounded queue, so an open
 * never waits for it nor fails by it. A count that cannot be made (the queue full, the write failed) is
 * logged at debug, remembered as lost for its chart table ({@link ChartOpens#lost}) and takes no
 * minute: the next open of that chart by that person is counted. Once
 * per person, chart and minute ({@link #SAME_OPEN_MS}; an anonymous session: per session): a page
 * loaded again, or a chart opened twice in a row, is one open. A person is kept as a keyed code
 * ({@link #viewerOf}), never who; every anonymous session of a day is one viewer. It also prunes the
 * opens past {@link ChartUsage#KEEP_DAYS} days from each chart table once a day ({@link #pruneDue}),
 * by the table, so a configuration made again over the same table does not prune it again. Pruning
 * follows a count: a table nobody opens a chart of keeps its old rows until one is.
 */
public final class ChartViews {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /** Opens of one chart by one person (an anonymous session: by one session) within this time count once. */
    public static final long SAME_OPEN_MS = 60_000;
    /** Most recent opens remembered for {@link #SAME_OPEN_MS}; past it the oldest are forgotten. */
    static final int MAX_REMEMBERED = 20_000;
    /** Most counts waiting for the thread; past it an open is not counted. */
    static final int MAX_WAITING = 1_000;
    /** Most chart tables whose last prune is remembered; past it all are forgotten (each prunes once more). */
    static final int MAX_TABLES = 1_000;
    /** The viewer every anonymous session is counted as: one a day per chart, however often it opens. */
    public static final String ANONYMOUS = "anonymous";

    private final Executor executor;
    private final KeyedHash viewers;
    /** When each person's (or anonymous session's) chart was last counted, the oldest first. */
    private final LinkedHashMap<String, Long> counted = new LinkedHashMap<>();
    /** The UTC day each chart table's opens were last pruned on, by {@link ChartOpens#usageTable}. */
    private final Map<String, Long> prunedOn = new ConcurrentHashMap<>();
    private final ThreadPoolExecutor own;

    /** On a thread of its own ({@link #shutdown} stops it), viewers kept as codes under {@code viewers}. */
    public ChartViews(KeyedHash viewers) {
        ThreadPoolExecutor t = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<>(MAX_WAITING),
            r -> {
                Thread th = new Thread(r, "PowerChartUltra-chart-opens");
                th.setDaemon(true);
                return th;
            }, new ThreadPoolExecutor.AbortPolicy());
        t.allowCoreThreadTimeOut(true);
        this.own = t;
        this.executor = t;
        this.viewers = viewers;
    }

    /** On {@code executor} (tests). */
    ChartViews(Executor executor, KeyedHash viewers) {
        this.own = null;
        this.executor = executor;
        this.viewers = viewers;
    }

    /**
     * A saved chart's answer went out at {@code at} to be shown to the session's user: counted in
     * {@code charts}' table on that day, unless the same person (an anonymous session: the same
     * session) was counted for the chart in the minute before. Never throws.
     */
    public void opened(ChartService charts, String session, ChartUser user, String chartId, long at) {
        if (charts == null || chartId == null || chartId.isEmpty()) {
            return;
        }
        String viewer = viewerOf(user);
        String once = ANONYMOUS.equals(viewer) ? "s\u0000" + session : "u\u0000" + viewer;
        String key = once + "\u0000" + chartId;
        if (!firstInMinute(key, at)) {
            return;
        }
        ChartOpens opens = charts.opens();
        try {
            executor.execute(() -> {
                try {
                    opens.countOpen(chartId, viewer, at);
                } catch (Exception e) {
                    log.debugf("An open of chart %s was not counted: %s", chartId, e.toString());
                    lost(opens, key, at);
                    return;
                }
                prune(opens, at);
            });
        } catch (RejectedExecutionException e) {
            // (Shut down, or the queue is full: this open goes uncounted.)
            log.debugf("An open of chart %s was not counted: too many opens wait to be counted", chartId);
            lost(opens, key, at);
        }
    }

    /** An open not counted: remembered for its table, and its minute given back. */
    private void lost(ChartOpens opens, String key, long at) {
        opens.lost(at);
        synchronized (this) {
            counted.remove(key, at);
        }
    }

    /** The opens past {@link ChartUsage#KEEP_DAYS} days removed from {@code charts}' table, once a day. */
    private void prune(ChartOpens opens, long at) {
        long day = ChartUsage.dayOf(at);
        if (!pruneDue(opens.usageTable(), day)) {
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

    /** Stops the thread; counts still waiting are dropped. */
    public void shutdown() {
        if (own != null) {
            own.shutdownNow();
        }
    }
}
