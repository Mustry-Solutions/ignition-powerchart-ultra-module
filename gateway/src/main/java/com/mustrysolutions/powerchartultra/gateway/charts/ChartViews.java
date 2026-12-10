package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * Counts the opens of saved charts over the gateway ({@link ChartUsage}): after a chart's answer
 * was sent, best effort, on a thread of its own with a bounded queue, so an open never waits for
 * it nor fails by it (a count that cannot be made is dropped, logged at debug). Once per session,
 * chart and minute ({@link #SAME_OPEN_MS}): a page loaded again, or a chart opened twice in a row,
 * is one open. The viewer is a hash, never who ({@link #viewerOf}).
 */
public final class ChartViews {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /** Opens of one chart in one session within this time count once. */
    public static final long SAME_OPEN_MS = 60_000;
    /** Most recent opens remembered for {@link #SAME_OPEN_MS}; past it the oldest are forgotten. */
    static final int MAX_REMEMBERED = 20_000;
    /** Most counts waiting for the thread; past it an open is not counted. */
    static final int MAX_WAITING = 1_000;

    private final Executor executor;
    private final LongSupplier clock;
    /** When each session's chart was last counted, the oldest first. */
    private final LinkedHashMap<String, Long> counted = new LinkedHashMap<>();
    private final ThreadPoolExecutor own;

    /** On a thread of its own ({@link #shutdown} stops it). */
    public ChartViews() {
        ThreadPoolExecutor t = new ThreadPoolExecutor(1, 1, 30, TimeUnit.SECONDS, new ArrayBlockingQueue<>(MAX_WAITING),
            r -> {
                Thread th = new Thread(r, "PowerChartUltra-chart-opens");
                th.setDaemon(true);
                return th;
            }, new ThreadPoolExecutor.DiscardPolicy());
        t.allowCoreThreadTimeOut(true);
        this.own = t;
        this.executor = t;
        this.clock = System::currentTimeMillis;
    }

    /** On {@code executor} by {@code clock} (tests). */
    ChartViews(Executor executor, LongSupplier clock) {
        this.own = null;
        this.executor = executor;
        this.clock = clock;
    }

    /**
     * A saved chart was opened and shown to the session's user: counted in {@code charts}' table
     * unless this session counted the chart in the last minute. Never throws.
     */
    public void opened(ChartService charts, String session, ChartUser user, String chartId) {
        if (charts == null || chartId == null || chartId.isEmpty()) {
            return;
        }
        if (!firstInMinute(session + "\u0000" + chartId)) {
            return;
        }
        String viewer = viewerOf(user, session);
        try {
            executor.execute(() -> {
                try {
                    charts.countOpen(chartId, viewer);
                } catch (Exception e) {
                    log.debugf("An open of chart %s was not counted: %s", chartId, e.toString());
                }
            });
        } catch (RejectedExecutionException e) {
            // (Shut down, or the queue is full: this open goes uncounted.)
        }
    }

    /** Whether this session's chart was not counted in the last minute; remembers it as counted now. */
    private synchronized boolean firstInMinute(String key) {
        long now = clock.getAsLong();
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
     * Who opened a chart, as a hash only: a signed-in user by identity provider and username (an
     * empty one and none alike), an anonymous session by the session.
     */
    public static String viewerOf(ChartUser user, String session) {
        if (user != null && user.authenticated()) {
            return ChartStore.key("user", user.source() == null ? "" : user.source(), user.userName());
        }
        return ChartStore.key("session", session == null ? "" : session);
    }

    /** Stops the thread; counts still waiting are dropped. */
    public void shutdown() {
        if (own != null) {
            own.shutdownNow();
        }
    }
}
