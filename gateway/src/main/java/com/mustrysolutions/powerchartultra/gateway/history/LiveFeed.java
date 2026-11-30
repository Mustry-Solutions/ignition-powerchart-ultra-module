package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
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
 * pen stops as refused.
 *
 * <p>Every message is numbered (1, 2, 3 ... for the life of the feed), and while anything is
 * subscribed a message goes out at least every {@link #HEARTBEAT_MS}, empty when there is
 * nothing new. A browser that misses a number, or hears nothing for a while (a lost
 * connection, a laptop asleep), knows values may be missing and reads the history again.
 */
public final class LiveFeed {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Live");

    /** Most values buffered per pen between two sends: a burst beyond it keeps the earliest. */
    static final int MAX_BUFFER = 5000;

    /** Longest time without a message while anything is subscribed: an empty one goes out then. */
    public static final long HEARTBEAT_MS = 5000;

    private final TagManager tags;
    private final ScheduledExecutorService scheduler;
    private final Consumer<JsonObject> send;
    private final Predicate<TagRef> guard;
    private final java.util.function.IntSupplier maxPens;
    private final Supplier<Clearance> clearance;
    private final java.util.function.LongSupplier clock;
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
    private long generation = Long.MIN_VALUE;
    /** The load of the component the generation counts in. */
    private String load;
    /** The load of the newest live request to arrive (see {@link #arrived}); null before the first. */
    private String newestLoad;
    private boolean stopped;

    private record Subscription(String key, TagRef tag, TagPath path, TagChangeListener listener) {}

    /** @param clearance the session's security levels now, which every value is checked under */
    public LiveFeed(TagManager tags, ScheduledExecutorService scheduler, Consumer<JsonObject> send,
            Predicate<TagRef> guard, java.util.function.IntSupplier maxPens, Supplier<Clearance> clearance) {
        this(tags, scheduler, send, guard, maxPens, clearance, System::currentTimeMillis);
    }

    LiveFeed(TagManager tags, ScheduledExecutorService scheduler, Consumer<JsonObject> send,
            Predicate<TagRef> guard, java.util.function.IntSupplier maxPens, Supplier<Clearance> clearance,
            java.util.function.LongSupplier clock) {
        this.clock = clock;
        this.tags = tags;
        this.scheduler = scheduler;
        this.send = send;
        this.guard = guard;
        this.maxPens = maxPens;
        this.clearance = clearance;
    }

    /**
     * Subscribes exactly these pens (key to tag); anything else is unsubscribed. Returns
     * false when a newer generation was applied already, or the feed has stopped.
     */
    public synchronized boolean set(Map<String, TagRef> pens, long intervalMs, long gen) {
        return set(pens, intervalMs, gen, null);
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
     * As {@link #set(Map, long, long)}, for one load of the component ({@code loadId}, null when
     * the browser sends none): generations count within a load, so a new load starts them again.
     * A request of a load that is no longer the newest to arrive is refused.
     */
    public synchronized boolean set(Map<String, TagRef> pens, long intervalMs, long gen, String loadId) {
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
                        Clearance c = clearance.get();
                        return (c == null ? Clearance.NONE : c).context();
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
        long every = Math.max(200, Math.min(HEARTBEAT_MS, intervalMs));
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
            flusher = scheduler.scheduleWithFixedDelay(this::flush, every, every, TimeUnit.MILLISECONDS);
        }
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
            return;
        }
        Series s = pending.computeIfAbsent(sub.key(), k -> new Series(Series.Mode.RAW));
        if (s.size() >= MAX_BUFFER) {
            s.markTruncated();
            return;
        }
        long t = qv.getTimestamp() == null ? System.currentTimeMillis() : qv.getTimestamp().getTime();
        s.add(t, HistoryService.value(qv.getValue()), HistoryService.quality(qv.getQuality()));
    }

    /**
     * One batch. Nothing it throws leaves it: an exception out of a task scheduled with a fixed
     * delay would end the task, and with it the chart's live values.
     */
    void flush() {
        synchronized (sendLock) {
            try {
                JsonObject msg = next();
                if (msg != null) {
                    send.accept(msg);
                }
            } catch (RuntimeException e) {
                log.debugf("Live: a batch failed: %s", e.toString());
            }
        }
    }

    /** The next message, numbered, or null when there is nothing to send and no heartbeat is due. */
    private synchronized JsonObject next() {
        if (stopped) {
            return null;
        }
        JsonObject series = new JsonObject();
        JsonArray stoppedKeys = new JsonArray();
        JsonArray failedKeys = new JsonArray();
        // The configuration may have changed since the subscription: ask again, also
        // for its pen limit (the pens beyond it, in the order they came, stop).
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
                subs.remove(s.key());
                pending.remove(s.key());
                unsubscribe(s);
                refused.add(s.key());
            }
        }
        long now = clock.getAsLong();
        if (pending.isEmpty() && refused.isEmpty() && failed.isEmpty()) {
            // Nothing new: an empty message once the last one is a heartbeat ago (a little early
            // rather than one flush late), only while something is subscribed.
            if (subs.isEmpty() || now - lastSent < HEARTBEAT_MS - 100) {
                return null;
            }
        }
        for (Map.Entry<String, Series> e : pending.entrySet()) {
            series.add(e.getKey(), e.getValue().toJson());
        }
        refused.forEach(stoppedKeys::add);
        failed.forEach(failedKeys::add);
        pending.clear();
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
        msg.addProperty("n", ++sent);
        msg.add("series", series);
        if (stoppedKeys.size() > 0) {
            msg.add("refused", stoppedKeys);
        }
        if (failedKeys.size() > 0) {
            msg.add("failed", failedKeys);
        }
        lastSent = now;
        return msg;
    }

    public synchronized void stop() {
        stopped = true;
        for (Subscription s : subs.values()) {
            unsubscribe(s);
        }
        subs.clear();
        pending.clear();
        stopFlusher();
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
