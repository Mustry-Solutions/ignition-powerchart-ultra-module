package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.model.event.TagChangeListener;
import com.inductiveautomation.ignition.common.tags.paths.parser.TagPathParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * Live values for one chart: subscribes to the pens' realtime tags through the session's
 * tag manager and sends each new value to the browser in batches. The browser appends
 * them to what it has; nothing is queried again, so values on screen never shift.
 */
public final class LiveFeed {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Live");

    /** Most values buffered per pen between two sends: a burst beyond it keeps the latest. */
    static final int MAX_BUFFER = 5000;

    private final TagManager tags;
    private final ScheduledExecutorService scheduler;
    private final Consumer<JsonObject> send;
    private final Map<String, Subscription> subs = new HashMap<>();
    private final Map<String, Series> pending = new LinkedHashMap<>();
    private ScheduledFuture<?> flusher;

    private record Subscription(String key, TagPath path, TagChangeListener listener) {}

    public LiveFeed(TagManager tags, ScheduledExecutorService scheduler, Consumer<JsonObject> send) {
        this.tags = tags;
        this.scheduler = scheduler;
        this.send = send;
    }

    /** Subscribes exactly these pens (key to tag); anything else is unsubscribed. */
    public synchronized void set(Map<String, TagRef> pens, long intervalMs) {
        List<Subscription> remove = new ArrayList<>();
        for (Subscription s : subs.values()) {
            TagRef want = pens.get(s.key());
            if (want == null || !want.full().equalsIgnoreCase(s.path().toStringFull())) {
                remove.add(s);
            }
        }
        for (Subscription s : remove) {
            subs.remove(s.key());
            pending.remove(s.key());
            unsubscribe(s);
        }
        List<TagPath> paths = new ArrayList<>();
        List<TagChangeListener> listeners = new ArrayList<>();
        for (Map.Entry<String, TagRef> e : pens.entrySet()) {
            if (subs.containsKey(e.getKey())) {
                continue;
            }
            try {
                TagPath path = TagPathParser.parse(e.getValue().full());
                String key = e.getKey();
                TagChangeListener l = event -> offer(key, event.getValue());
                subs.put(key, new Subscription(key, path, l));
                paths.add(path);
                listeners.add(l);
            } catch (Exception ex) {
                log.debugf("Live: cannot parse %s: %s", e.getValue().full(), ex.getMessage());
            }
        }
        if (!paths.isEmpty()) {
            tags.subscribeAsync(paths, listeners).exceptionally(ex -> {
                log.warnf("Live: subscribing to %d tag(s) failed: %s", paths.size(), ex.getMessage());
                return null;
            });
        }
        if (subs.isEmpty()) {
            stopFlusher();
        } else if (flusher == null) {
            long every = Math.max(200, Math.min(5000, intervalMs));
            flusher = scheduler.scheduleWithFixedDelay(this::flush, every, every, TimeUnit.MILLISECONDS);
        }
    }

    private synchronized void offer(String key, QualifiedValue qv) {
        if (qv == null || !subs.containsKey(key)) {
            return;
        }
        Series s = pending.computeIfAbsent(key, k -> new Series(Series.Mode.RAW));
        if (s.size() >= MAX_BUFFER) {
            s.markTruncated();
            return;
        }
        long t = qv.getTimestamp() == null ? System.currentTimeMillis() : qv.getTimestamp().getTime();
        s.add(t, HistoryService.value(qv.getValue()), HistoryService.quality(qv.getQuality()));
    }

    void flush() {
        JsonObject series = new JsonObject();
        synchronized (this) {
            if (pending.isEmpty()) {
                return;
            }
            for (Map.Entry<String, Series> e : pending.entrySet()) {
                series.add(e.getKey(), e.getValue().toJson());
            }
            pending.clear();
        }
        JsonObject msg = new JsonObject();
        msg.add("series", series);
        try {
            send.accept(msg);
        } catch (RuntimeException e) {
            log.debugf("Live: send failed: %s", e.getMessage());
        }
    }

    public synchronized void stop() {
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
        tags.unsubscribeAsync(List.of(s.path()), List.of(s.listener())).exceptionally(ex -> null);
    }
}
