package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;
import java.util.function.Predicate;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.SecurityContext;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.model.event.TagChangeEvent;
import com.inductiveautomation.ignition.common.tags.model.event.TagChangeListener;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * Live values for one chart: subscribes to the pens' realtime tags through the session's
 * tag manager and sends each new value to the browser in batches. The browser appends
 * them to what it has; nothing is queried again, so values on screen never shift.
 *
 * <p>Every change of the subscribed set carries a generation from the browser; an older
 * one arriving late is ignored, and every batch says which generation it belongs to.
 * Values from a subscription that was replaced are dropped; values buffered for a pen that
 * stays subscribed (the same key on the same tag) stay and go out with the next batch, also
 * when the set or the interval changes. Before each batch the guard (the configuration's
 * current rules) is asked again for every tag, so narrowing a configuration stops live values
 * at once.
 *
 * <p>Each subscription carries the session's security levels as they are when a value is handed
 * over ({@link TagChangeListener#getSecurityContext}), so the platform checks the tag's read
 * permissions for every value: one it refuses ({@code Bad_AccessDenied}) is never sent, and the
 * pen stops as refused. A tag's read permissions can be tightened between a value and its batch,
 * so before a batch goes out its tags are read once more under the session's levels then (one
 * pass for all of them, {@link ReadAuthorization#recheck}, waited for by no thread): a pen the
 * levels may no longer read stops as refused, its values unsent. The pass holds for the levels it
 * was read under: when the session's levels at the send are others (a role lost while the pass
 * was pending), nothing of the batch goes out. One batch is checked at a time; a check that does
 * not answer within {@link ReadAuthorization#CHECK_MS}, or whose levels changed, drops its values,
 * its pens are reported failed (the browser subscribes them again, under its levels then) and
 * its message number is skipped, so the browser reads its range again.
 *
 * <p>Once a batch's values are put together, right before it is sent, the request that last set
 * the pens is asked once more, reading nothing ({@link Grant}: the component still selects its
 * configuration, that configuration still runs and allows each tag, the session's user is still
 * the request's), and the session must still hold the levels of the batch's pass. When anything
 * of that changed, the batch is dropped as an unanswered check is: its pens failed, a number
 * skipped.
 *
 * <p>Every message is numbered (1, 2, 3 ... for the life of the feed), and while anything is
 * subscribed a message goes out about every {@link #HEARTBEAT_MS}, empty when there is
 * nothing new. A browser that misses a number, or hears nothing for a while (a lost
 * connection, a laptop asleep), knows values may be missing and reads the history again.
 */
public final class LiveFeed {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Live");

    /** Most values buffered per pen between two sends: a burst beyond it keeps the earliest. */
    static final int MAX_BUFFER = 5000;

    /** Longest time without a message while anything is subscribed: an empty one goes out then. */
    public static final long HEARTBEAT_MS = 5000;

    /** An interval of zero requests delivery on tag changes. Coalesce bursts for at most 10 batches per second. */
    static final long RESPONSIVE_INTERVAL = 0;
    private static final long RESPONSIVE_MIN_MS = 100;
    /** Tag callbacks from the same scan can arrive a few milliseconds apart. */
    private static final long RESPONSIVE_COALESCE_MS = 15;
    private static final long RESPONSIVE_HEARTBEAT_CHECK_MS = 1000;

    private final TagManager tags;
    private final TagAccess access;
    private final ScheduledExecutorService scheduler;
    private final Consumer<JsonObject> send;
    private final Predicate<TagRef> guard;
    private final IntSupplier maxPens;
    private final Supplier<Clearance> clearance;
    private final LongSupplier clock;
    /** Taken while a message is numbered and sent, so messages leave in the order of their numbers. */
    private final Object sendLock = new Object();
    /** The number of the last message sent, and when it went. */
    private long sent;
    private long lastSent;
    private final Map<String, Subscription> subs = new LinkedHashMap<>();
    private final Map<String, Series> pending = new LinkedHashMap<>();
    private final List<String> refused = new ArrayList<>();
    private final List<String> failed = new ArrayList<>();
    private ScheduledFuture<?> flusher;
    private long flushEvery;
    private ScheduledFuture<?> responsiveFlush;
    private long lastBatchAt = -RESPONSIVE_MIN_MS;
    private long generation = Long.MIN_VALUE;
    /** The load of the component the generation counts in. */
    private String load;
    /** The load of the newest live request to arrive (see {@link #arrived}); null before the first. */
    private String newestLoad;
    private boolean stopped;
    /** The batch whose tags' read permissions are being read again, null when none is. */
    private Held held;

    private record Subscription(String key, TagRef tag, TagPath path, TagChangeListener listener) {}

    /** A batch taken from the buffer, with the subscriptions its values came from, waiting for its check. */
    private record Held(Map<String, Subscription> subs, Map<String, Series> values) {}

    /**
     * What the live request that last set the pens may do now, reading nothing: asked right before
     * each batch with values goes out.
     */
    public interface Grant {
        /**
         * The tags live values may come from now, or an exception saying why nothing may go out: the
         * component selects another configuration, the configuration no longer runs or did not
         * validate, or the session's user is no longer the request's.
         */
        Predicate<TagRef> now() throws Exception;
    }

    /** The grant of the newest request applied; none before the first. */
    private Grant grant;

    /** @param clearance the session's security levels now, which every value is checked under */
    public LiveFeed(TagManager tags, ScheduledExecutorService scheduler, Consumer<JsonObject> send,
            Predicate<TagRef> guard, IntSupplier maxPens, Supplier<Clearance> clearance) {
        this(tags, scheduler, send, guard, maxPens, clearance, System::currentTimeMillis);
    }

    LiveFeed(TagManager tags, ScheduledExecutorService scheduler, Consumer<JsonObject> send,
            Predicate<TagRef> guard, IntSupplier maxPens, Supplier<Clearance> clearance,
            LongSupplier clock) {
        this.clock = clock;
        this.tags = tags;
        this.access = new TagAccess(tags);
        this.scheduler = scheduler;
        this.send = send;
        this.guard = guard;
        this.maxPens = maxPens;
        this.clearance = clearance;
    }

    /**
     * A live request of this load arrived, before it waits for anything: called in arrival order.
     * Once a request of another load has arrived, the loads before it are over, and their requests
     * still under way (an old load's cleanup that ran late) change nothing.
     */
    public synchronized void arrived(String loadId) {
        if (loadId != null) {
            newestLoad = loadId;
        }
    }

    /**
     * Subscribes exactly these pens (key to tag); anything else is unsubscribed. Returns false when
     * a newer generation was applied already, or the feed has stopped. For one load of the component
     * ({@code loadId}, null when the browser sends none): generations count within a load, so a new
     * load starts them again. A request of a load that is no longer the newest to arrive is refused.
     * {@code grant}: what the request may do now, asked before each batch from here on.
     */
    public synchronized boolean set(Map<String, TagRef> pens, long intervalMs, long gen, String loadId, Grant grant) {
        if (loadId != null && newestLoad != null && !loadId.equals(newestLoad)) {
            return false;
        }
        if (loadId != null && !loadId.equals(load)) {
            load = loadId;
            generation = Long.MIN_VALUE;
        }
        if (stopped || gen < generation) {
            return false;
        }
        generation = gen;
        this.grant = grant;
        List<Subscription> remove = new ArrayList<>();
        for (Subscription s : subs.values()) {
            TagRef want = pens.get(s.key());
            if (want == null || !want.full().equalsIgnoreCase(s.tag().full())) {
                remove.add(s);
            }
        }
        for (Subscription s : remove) {
            subs.remove(s.key());
            pending.remove(s.key());
            unsubscribe(s);
        }
        // (What is buffered for pens that stay goes out with the next batch: the browser takes a
        // pen's values from any generation since it subscribed that pen's tag.)
        refused.clear();
        failed.clear();
        List<TagPath> paths = new ArrayList<>();
        List<TagChangeListener> listeners = new ArrayList<>();
        List<Subscription> added = new ArrayList<>();
        for (Map.Entry<String, TagRef> e : pens.entrySet()) {
            if (subs.containsKey(e.getKey())) {
                continue;
            }
            try {
                TagPath path = TagPathParser.parse(e.getValue().full());
                Subscription[] holder = new Subscription[1];
                TagChangeListener l = new TagChangeListener() {
                    @Override
                    public void tagChanged(TagChangeEvent event) {
                        offer(holder[0], event.getValue());
                    }

                    @Override
                    public SecurityContext getSecurityContext() {
                        return levelsNow().context();
                    }
                };
                holder[0] = new Subscription(e.getKey(), e.getValue(), path, l);
                subs.put(e.getKey(), holder[0]);
                added.add(holder[0]);
                paths.add(path);
                listeners.add(l);
            } catch (Exception ex) {
                log.debugf("Live: cannot parse %s: %s", e.getValue().full(), ex.getMessage());
            }
        }
        if (!paths.isEmpty()) {
            // (A failure can come back in the future, or be thrown at once, as 8.3.6 does.)
            try {
                tags.subscribeAsync(paths, listeners).exceptionally(ex -> {
                    log.warnf("Live: subscribing to %d tag(s) failed: %s", paths.size(), ex.getMessage());
                    failed(added);
                    return null;
                });
            } catch (RuntimeException ex) {
                log.warnf("Live: subscribing to %d tag(s) failed: %s", paths.size(), ex.getMessage());
                failed(added);
            }
        }
        long every = intervalMs == RESPONSIVE_INTERVAL ? RESPONSIVE_INTERVAL
            : Math.max(200, Math.min(HEARTBEAT_MS, intervalMs));
        if (subs.isEmpty()) {
            stopFlusher();
        } else if (flusher == null || every != flushEvery) {
            if (flusher == null) {
                // (The heartbeat counts from the subscription: the browser expects a first message by then.)
                lastSent = Math.max(lastSent, clock.getAsLong());
            }
            // A new span changes how often values go out (a short span updates faster).
            stopFlusher();
            flushEvery = every;
            long timerMs = every == RESPONSIVE_INTERVAL ? RESPONSIVE_HEARTBEAT_CHECK_MS : every;
            flusher = scheduler.scheduleWithFixedDelay(this::flush, timerMs, timerMs, TimeUnit.MILLISECONDS);
        }
        scheduleResponsive();
        return true;
    }

    /**
     * Subscriptions that could not be made: dropped (so the browser's next request makes
     * them again) and reported with the next batch, which goes out at once.
     */
    private void failed(List<Subscription> list) {
        boolean any = false;
        synchronized (this) {
            for (Subscription s : list) {
                if (!stopped && subs.get(s.key()) == s) {
                    subs.remove(s.key());
                    pending.remove(s.key());
                    unsubscribe(s);
                    failed.add(s.key());
                    any = true;
                }
            }
        }
        if (any) {
            try {
                scheduler.execute(this::flush);
            } catch (RuntimeException e) {
                log.debugf("Live: cannot report failed subscriptions: %s", e.getMessage());
            }
        }
    }

    private synchronized void offer(Subscription sub, QualifiedValue qv) {
        if (qv == null || sub == null || stopped || subs.get(sub.key()) != sub) {
            return; // a value from a subscription that was replaced or stopped
        }
        if (TagAccess.denied(qv)) {
            // (The session may not read this tag: nothing of it goes out, the pen stops as refused.)
            subs.remove(sub.key());
            pending.remove(sub.key());
            unsubscribe(sub);
            refused.add(sub.key());
            scheduleResponsive();
            return;
        }
        Series s = pending.computeIfAbsent(sub.key(), k -> new Series(Series.Mode.RAW));
        if (s.size() >= MAX_BUFFER) {
            s.markTruncated();
            return;
        }
        long t = qv.getTimestamp() == null ? System.currentTimeMillis() : qv.getTimestamp().getTime();
        s.add(t, HistoryService.value(qv.getValue()), HistoryService.quality(qv.getQuality()));
        scheduleResponsive();
    }

    /** Called under this feed's lock. The in-flight permission check will wake the next batch on completion. */
    private void scheduleResponsive() {
        if (stopped || flusher == null || flushEvery != RESPONSIVE_INTERVAL || responsiveFlush != null
                || held != null || (pending.isEmpty() && refused.isEmpty())) {
            return;
        }
        long delay = pending.isEmpty() ? 0 : Math.max(RESPONSIVE_COALESCE_MS, responsiveDelay());
        try {
            responsiveFlush = scheduler.schedule(() -> {
                synchronized (this) {
                    responsiveFlush = null;
                    if (flusher == null || flushEvery != RESPONSIVE_INTERVAL) {
                        return;
                    }
                }
                flush();
            }, delay, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException e) {
            log.debugf("Live: cannot schedule responsive delivery: %s", e.getMessage());
        }
    }

    private long responsiveDelay() {
        return Math.max(0, RESPONSIVE_MIN_MS - Math.max(0, clock.getAsLong() - lastBatchAt));
    }

    /**
     * One batch: values buffered go out once their tags' read permissions are read again (see the
     * class notes), a heartbeat or what was refused or failed at once. Nothing it throws leaves it:
     * an exception out of a task scheduled with a fixed delay would end the task, and with it the
     * chart's live values. Nothing here waits for the permission read.
     */
    void flush() {
        try {
            Held h;
            List<TagRef> check = new ArrayList<>();
            synchronized (this) {
                if (stopped || held != null) {
                    return; // (one batch is checked at a time: what came meanwhile waits for the next)
                }
                prune();
                if (pending.isEmpty()) {
                    h = null;
                } else {
                    if (flushEvery == RESPONSIVE_INTERVAL && responsiveDelay() > 0) {
                        scheduleResponsive();
                        return;
                    }
                    lastBatchAt = clock.getAsLong();
                    Map<String, Subscription> from = new LinkedHashMap<>();
                    for (String key : pending.keySet()) {
                        Subscription s = subs.get(key);
                        from.put(key, s);
                        if (s != null) {
                            check.add(s.tag());
                        }
                    }
                    h = new Held(from, new LinkedHashMap<>(pending));
                    pending.clear();
                    held = h;
                }
            }
            if (h == null) {
                publish(null, null);
                return;
            }
            CompletableFuture<ReadAuthorization.Pass> read = ReadAuthorization.recheck(access::unreadableAsync,
                clearance, check, System.currentTimeMillis() + ReadAuthorization.CHECK_MS);
            if (read.isDone()) {
                // (Answered already, as a cached read can be: sent from here, the scheduler.)
                publish(h, read.exceptionally(e -> null).join());
                return;
            }
            read.whenComplete((pass, error) -> {
                // (Sent from the scheduler, as every batch is; the read's own thread is the tags'.)
                try {
                    scheduler.execute(() -> publish(h, pass));
                } catch (RuntimeException e) {
                    publish(h, pass);
                }
            });
        } catch (RuntimeException e) {
            log.debugf("Live: a batch failed: %s", e.toString());
        }
    }

    /**
     * Numbers and sends the next message, with the values of {@code h} once checked ({@code pass},
     * null when it failed or did not answer in time); one at a time, in number order.
     */
    private void publish(Held h, ReadAuthorization.Pass pass) {
        synchronized (sendLock) {
            try {
                JsonObject msg;
                synchronized (this) {
                    if (h != null) {
                        if (held != h) {
                            return;
                        }
                        held = null;
                    }
                    try {
                        msg = next(h, pass);
                    } catch (RuntimeException e) {
                        requeue(h);
                        throw e;
                    }
                }
                if (msg != null) {
                    send.accept(msg);
                }
            } catch (RuntimeException e) {
                log.debugf("Live: a batch failed: %s", e.toString());
            } finally {
                synchronized (this) {
                    scheduleResponsive();
                }
            }
        }
    }

    /**
     * A batch that failed to go out: its values back in the buffer, before what came since, for
     * the pens still subscribed as they were (checked again with the next batch).
     */
    private synchronized void requeue(Held h) {
        if (h == null || stopped) {
            return;
        }
        Map<String, Series> back = new LinkedHashMap<>();
        for (Map.Entry<String, Series> e : h.values().entrySet()) {
            Subscription was = h.subs().get(e.getKey());
            if (was == null || subs.get(e.getKey()) != was) {
                continue;
            }
            Series s = e.getValue();
            Series since = pending.remove(e.getKey());
            for (int i = 0; since != null && i < since.size(); i++) {
                if (s.size() >= MAX_BUFFER) {
                    s.markTruncated();
                    break;
                }
                s.add(since.time(i), since.value(i), since.quality(i));
            }
            back.put(e.getKey(), s);
        }
        back.putAll(pending);
        pending.clear();
        pending.putAll(back);
    }

    /**
     * The configuration may have changed since the subscription: asked again, also for its pen
     * limit (the pens beyond it, in the order they came, stop).
     */
    private void prune() {
        int limit;
        try {
            limit = maxPens.getAsInt();
        } catch (RuntimeException e) {
            limit = 0;
        }
        int seen = 0;
        for (Subscription s : new ArrayList<>(subs.values())) {
            boolean allowed;
            try {
                allowed = ++seen <= limit && guard.test(s.tag());
            } catch (RuntimeException e) {
                allowed = false;
            }
            if (!allowed) {
                stopPen(s, refused);
            }
        }
    }

    private void stopPen(Subscription s, List<String> why) {
        subs.remove(s.key());
        pending.remove(s.key());
        unsubscribe(s);
        why.add(s.key());
    }

    /**
     * The next message, numbered, or null when there is nothing to send and no heartbeat is due.
     * {@code h}: a checked batch, its values sent for the pens still subscribed as they were and
     * readable by {@code pass}, while the session holds the levels the pass was read under; else
     * (no pass, or other levels now) nothing of it goes out.
     */
    private synchronized JsonObject next(Held h, ReadAuthorization.Pass pass) {
        if (stopped) {
            return null;
        }
        boolean unchecked = pass == null || !pass.clearance().equals(levelsNow());
        JsonObject series = new JsonObject();
        JsonArray stoppedKeys = new JsonArray();
        JsonArray failedKeys = new JsonArray();
        long now = clock.getAsLong();
        prune();
        boolean skip = false;
        if (h != null) {
            List<Subscription> going = new ArrayList<>();
            for (Map.Entry<String, Series> e : h.values().entrySet()) {
                Subscription was = h.subs().get(e.getKey());
                if (was == null || subs.get(e.getKey()) != was) {
                    continue; // (replaced, removed or stopped meanwhile: its values go with it)
                }
                if (unchecked) {
                    stopPen(was, failed);
                    skip = true;
                } else if (pass.refuses(was.tag())) {
                    stopPen(was, refused);
                } else {
                    series.add(e.getKey(), e.getValue().toJson());
                    going.add(was);
                }
            }
            if (!going.isEmpty() && !stillAllowed(pass, going)) {
                // (Something changed while the values were put together: nothing of them goes out.)
                series = new JsonObject();
                going.forEach(s -> stopPen(s, failed));
                skip = true;
            }
        }
        if (series.size() == 0 && refused.isEmpty() && failed.isEmpty()) {
            // Nothing new: an empty message once the last one is a heartbeat ago (a little early
            // rather than one flush late), only while something is subscribed.
            if (subs.isEmpty() || now - lastSent < HEARTBEAT_MS - 100) {
                return null;
            }
        }
        refused.forEach(stoppedKeys::add);
        failed.forEach(failedKeys::add);
        refused.clear();
        failed.clear();
        if (subs.isEmpty()) {
            stopFlusher();
        }
        JsonObject msg = new JsonObject();
        msg.addProperty("gen", generation);
        if (load != null) {
            msg.addProperty("loadId", load);
        }
        // (Values dropped unchecked are a message lost: its number is skipped, so the browser reads its range again.)
        if (skip) {
            ++sent;
        }
        msg.addProperty("n", ++sent);
        msg.add("series", series);
        if (stoppedKeys.size() > 0) {
            msg.add("refused", stoppedKeys);
        }
        if (failedKeys.size() > 0) {
            msg.add("failed", failedKeys);
        }
        lastSent = now;
        if (series.size() > 0) {
            lastBatchAt = now;
        }
        return msg;
    }

    /**
     * The last check of a batch's values, right before they go out, reading nothing: the session
     * still holds the levels of the batch's pass, and the request that set the pens still may read
     * each of their tags live ({@link Grant}).
     */
    private boolean stillAllowed(ReadAuthorization.Pass pass, List<Subscription> going) {
        if (!pass.clearance().equals(levelsNow()) || grant == null) {
            return false;
        }
        try {
            Predicate<TagRef> allows = grant.now();
            for (Subscription s : going) {
                if (!allows.test(s.tag())) {
                    return false;
                }
            }
            return true;
        } catch (Exception e) {
            log.debugf("Live: a batch is not sent: %s", e.getMessage());
            return false;
        }
    }

    /** The session's levels now; none when they cannot be told. */
    private Clearance levelsNow() {
        try {
            Clearance c = clearance.get();
            return c == null ? Clearance.NONE : c;
        } catch (RuntimeException e) {
            return Clearance.NONE;
        }
    }

    public synchronized void stop() {
        stopped = true;
        for (Subscription s : subs.values()) {
            unsubscribe(s);
        }
        subs.clear();
        pending.clear();
        held = null;
        stopFlusher();
        if (responsiveFlush != null) {
            responsiveFlush.cancel(false);
            responsiveFlush = null;
        }
    }

    private void stopFlusher() {
        if (flusher != null) {
            flusher.cancel(false);
            flusher = null;
        }
    }

    private void unsubscribe(Subscription s) {
        try {
            tags.unsubscribeAsync(List.of(s.path()), List.of(s.listener())).exceptionally(ex -> null);
        } catch (RuntimeException ex) {
            log.debugf("Live: unsubscribing %s failed: %s", s.tag().full(), ex.getMessage());
        }
    }
}
