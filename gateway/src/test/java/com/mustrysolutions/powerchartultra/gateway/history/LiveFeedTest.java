package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.BasicQualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import com.inductiveautomation.ignition.common.tags.model.SecurityContext;
import com.inductiveautomation.ignition.common.tags.model.TagManager;
import com.inductiveautomation.ignition.common.tags.model.TagPath;
import com.inductiveautomation.ignition.common.tags.model.event.TagChangeEvent;
import com.inductiveautomation.ignition.common.tags.model.event.TagChangeListener;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

class LiveFeedTest {

    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();

    /** A request that may still read every tag live. */
    private static final LiveFeed.Grant ALL = () -> t -> true;

    @AfterEach
    void stop() {
        scheduler.shutdownNow();
    }

    /** A tag manager whose subscriptions fail the first {@code failures} times: thrown, or in the future. */
    private TagManager tags(AtomicInteger failures, boolean thrown, AtomicInteger subscribed) {
        return (TagManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("subscribeAsync")) {
                    if (failures.getAndDecrement() > 0) {
                        if (thrown) {
                            throw new IllegalStateException("provider down");
                        }
                        return CompletableFuture.failedFuture(new IllegalStateException("provider down"));
                    }
                    subscribed.incrementAndGet();
                    return CompletableFuture.completedFuture(null);
                }
                if (method.getName().equals("unsubscribeAsync")) {
                    return CompletableFuture.completedFuture(null);
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private void failsThenRecovers(boolean thrown) throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        AtomicInteger subscribed = new AtomicInteger();
        LiveFeed feed = new LiveFeed(tags(new AtomicInteger(1), thrown, subscribed), scheduler,
            m -> { synchronized (sent) { sent.add(m); } }, t -> true, () -> 10, () -> Clearance.NONE);
        Map<String, TagRef> pens = Map.of("p1", new TagRef("default", List.of("Tank", "Level")));
        assertTrue(feed.set(pens, 1000, 1, null, ALL));
        scheduler.submit(() -> { }).get(1, TimeUnit.SECONDS);
        synchronized (sent) {
            assertEquals(1, sent.size());
            assertEquals("p1", sent.get(0).getAsJsonArray("failed").get(0).getAsString());
        }
        // The browser asks again: subscribed this time.
        assertTrue(feed.set(pens, 1000, 2, null, ALL));
        assertEquals(1, subscribed.get());
        feed.stop();
    }

    @Test
    void aSubscriptionThatFailsAtOnceIsReportedAndMadeAgain() throws Exception {
        failsThenRecovers(true);
    }

    @Test
    void aSubscriptionThatFailsLaterIsReportedAndMadeAgain() throws Exception {
        failsThenRecovers(false);
    }

    /** A tag manager that keeps each subscription's listener, by tag path. */
    private TagManager recording(Map<String, TagChangeListener> listeners) {
        return recording(listeners, (paths, context) -> CompletableFuture.completedFuture(paths.stream()
            .<QualifiedValue>map(p -> new BasicQualifiedValue(1.0, QualityCode.Good, new Date())).toList()));
    }

    /** As {@link #recording(Map)}, with the tags' read permissions read through {@code reads}. */
    private TagManager recording(Map<String, TagChangeListener> listeners,
            java.util.function.BiFunction<List<TagPath>, SecurityContext, CompletableFuture<List<QualifiedValue>>> reads) {
        return (TagManager) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {TagManager.class},
            (proxy, method, args) -> {
                if (method.getName().equals("readAsync") && args.length == 2) {
                    @SuppressWarnings("unchecked") List<TagPath> paths = (List<TagPath>) args[0];
                    return reads.apply(paths, (SecurityContext) args[1]);
                }
                if (method.getName().equals("subscribeAsync")) {
                    @SuppressWarnings("unchecked") List<TagPath> paths = (List<TagPath>) args[0];
                    @SuppressWarnings("unchecked") List<TagChangeListener> ls = (List<TagChangeListener>) args[1];
                    for (int i = 0; i < paths.size(); i++) {
                        listeners.put(paths.get(i).toStringFull(), ls.get(i));
                    }
                    return CompletableFuture.completedFuture(null);
                }
                if (method.getName().equals("unsubscribeAsync")) {
                    return CompletableFuture.completedFuture(null);
                }
                throw new UnsupportedOperationException(method.getName());
            });
    }

    private static void value(Map<String, TagChangeListener> listeners, String path, Object v, long t) throws Exception {
        TagChangeListener l = listeners.entrySet().stream().filter(e -> e.getKey().equalsIgnoreCase(path))
            .findFirst().orElseThrow().getValue();
        l.tagChanged(new TagChangeEvent(null, new BasicQualifiedValue(v, QualityCode.Good, new Date(t))));
    }

    private static List<Long> times(JsonObject batch, String key) {
        List<Long> out = new ArrayList<>();
        if (batch.has("series") && batch.getAsJsonObject("series").has(key)) {
            batch.getAsJsonObject("series").getAsJsonObject(key).getAsJsonArray("t").forEach(e -> out.add(e.getAsLong()));
        }
        return out;
    }

    @Test
    void responsiveDeliveryWakesOnAChangeAndKeepsSamplesQueuedDuringTheCheck() throws Exception {
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        var firstRead = new CompletableFuture<List<QualifiedValue>>();
        var checks = new LinkedBlockingQueue<Integer>();
        var sent = new LinkedBlockingQueue<JsonObject>();
        var clock = new AtomicLong(1000);
        var count = new AtomicInteger();
        LiveFeed feed = new LiveFeed(recording(listeners, (paths, context) -> {
            int read = count.incrementAndGet();
            checks.add(read);
            return read == 1 ? firstRead
                : CompletableFuture.completedFuture(List.of(new BasicQualifiedValue(1.0, QualityCode.Good)));
        }), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE, clock::get);
        TagRef level = new TagRef("default", List.of("Tank", "Level"));
        assertTrue(feed.set(Map.of("p1", level), LiveFeed.RESPONSIVE_INTERVAL, 1, null, ALL));

        value(listeners, "[default]Tank/Level", 42.0, 1000);
        assertEquals(1, checks.poll(800, TimeUnit.MILLISECONDS)); // shorter than the idle heartbeat timer
        value(listeners, "[default]Tank/Level", 43.0, 1020);
        value(listeners, "[default]Tank/Level", 44.0, 1040);
        assertEquals(1, count.get()); // only one permission check in flight
        clock.set(1200);
        firstRead.complete(List.of(new BasicQualifiedValue(1.0, QualityCode.Good)));

        assertEquals(List.of(1000L), times(sent.poll(800, TimeUnit.MILLISECONDS), "p1"));
        assertEquals(1, count.get()); // a slow check does not let the next data batch bypass the rate cap
        clock.set(1300);
        assertEquals(2, checks.poll(800, TimeUnit.MILLISECONDS));
        assertEquals(List.of(1020L, 1040L), times(sent.poll(800, TimeUnit.MILLISECONDS), "p1"));
        feed.stop();
    }

    @Test
    void switchingDeliveryKeepsBufferedSamplesAndUsesTheCurrentInterval() throws Exception {
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        var sent = new LinkedBlockingQueue<JsonObject>();
        var clock = new AtomicLong(1000);
        var feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE, clock::get);
        var pens = Map.of("p1", new TagRef("default", List.of("Tank", "Level")));
        assertTrue(feed.set(pens, 5000, 1, null, ALL));
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        assertTrue(feed.set(pens, LiveFeed.RESPONSIVE_INTERVAL, 2, null, ALL));
        var responsive = sent.poll(800, TimeUnit.MILLISECONDS);
        assertEquals(List.of(1000L), times(responsive, "p1"));
        assertEquals(2, responsive.get("gen").getAsLong());

        value(listeners, "[default]Tank/Level", 43.0, 1020);
        assertTrue(feed.set(pens, 5000, 3, null, ALL));
        clock.set(1200);
        assertNull(sent.poll(160, TimeUnit.MILLISECONDS)); // the responsive wakeup does not send for this mode
        feed.flush();
        var batched = sent.poll(800, TimeUnit.MILLISECONDS);
        assertEquals(List.of(1020L), times(batched, "p1"));
        assertEquals(3, batched.get("gen").getAsLong());
        feed.stop();
    }

    @Test
    void responsiveDeliveryStillSendsAnIdleHeartbeatAndStopsWithPendingValues() throws Exception {
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        var sent = new LinkedBlockingQueue<JsonObject>();
        var clock = new AtomicLong(1000);
        var feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE, clock::get);
        var pens = Map.of("p1", new TagRef("default", List.of("Tank", "Level")));
        assertTrue(feed.set(pens, LiveFeed.RESPONSIVE_INTERVAL, 1, null, ALL));
        clock.addAndGet(LiveFeed.HEARTBEAT_MS);
        feed.flush();
        assertEquals(0, sent.poll(800, TimeUnit.MILLISECONDS).getAsJsonObject("series").size());
        value(listeners, "[default]Tank/Level", 42.0, clock.get());
        assertEquals(List.of(clock.get()), times(sent.poll(800, TimeUnit.MILLISECONDS), "p1"));
        value(listeners, "[default]Tank/Level", 43.0, clock.get() + 10);
        feed.stop();
        assertNull(sent.poll(160, TimeUnit.MILLISECONDS));
    }

    @Test
    void valuesBufferedForAPenThatStaysGoOutAfterTheSetChanges() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE);
        TagRef level = new TagRef("default", List.of("Tank", "Level"));
        TagRef pump = new TagRef("default", List.of("Line1", "PumpRunning"));
        Map<String, TagRef> both = new LinkedHashMap<>();
        both.put("p1", level);
        both.put("p2", pump);
        assertTrue(feed.set(both, 60_000, 1, null, ALL));
        // A pulse on the pump and a level, then the pump pen is removed and the interval changes
        // (a zoom) before the next batch.
        value(listeners, "[default]Line1/PumpRunning", true, 1000);
        value(listeners, "[default]Line1/PumpRunning", false, 2000);
        value(listeners, "[default]Tank/Level", 42.0, 1500);
        assertTrue(feed.set(Map.of("p1", level), 30_000, 2, null, ALL));
        // The same pens with another interval: the same generation, nothing dropped.
        assertTrue(feed.set(Map.of("p1", level), 20_000, 2, null, ALL));
        value(listeners, "[default]Tank/Level", 43.0, 2500);
        feed.flush();
        assertEquals(1, sent.size());
        assertEquals(2, sent.get(0).get("gen").getAsLong());
        assertEquals(List.of(1500L, 2500L), times(sent.get(0), "p1"));
        // The removed pen's values are gone with its subscription.
        assertEquals(List.of(), times(sent.get(0), "p2"));
        feed.stop();
    }

    @Test
    void aLongTextValueGoesOutCutAsHistoryCutsIt() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Batch", "Report"))), 1000, 1, null, ALL));
        String report = "Batch 7 report: ".repeat(1_000);
        value(listeners, "[default]Batch/Report", report, 1000);
        value(listeners, "[default]Batch/Report", report + "!", 2000);
        feed.flush();
        com.inductiveautomation.ignition.common.gson.JsonArray v = sent.get(0).getAsJsonObject("series")
            .getAsJsonObject("p1").getAsJsonArray("v");
        assertEquals(Series.chartText(report), v.get(0).getAsString());
        assertTrue(v.get(0).getAsString().length() < 400);
        assertTrue(!v.get(0).getAsString().equals(v.get(1).getAsString()), "two values, two states");
        feed.stop();
    }

    @Test
    void aPenMovedToAnotherTagDropsWhatWasBufferedForTheOldTag() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Tank", "Level"))), 1000, 1, null, ALL));
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Tank", "Temperature"))), 1000, 2, null, ALL));
        value(listeners, "[default]Tank/Temperature", 21.0, 2000);
        feed.flush();
        assertEquals(List.of(2000L), times(sent.get(0), "p1"));
        feed.stop();
    }

    @Test
    void messagesAreNumberedAndAHeartbeatGoesOutWhenNothingChanged() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        AtomicLong now = new AtomicLong(1_000_000);
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE, now::get);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Tank", "Level"))), 60_000, 1, null, ALL));
        // Nothing new and no heartbeat due yet: nothing goes out.
        now.addAndGet(1000);
        feed.flush();
        assertEquals(0, sent.size());
        value(listeners, "[default]Tank/Level", 42.0, now.get());
        feed.flush();
        assertEquals(1, sent.size());
        assertEquals(1, sent.get(0).get("n").getAsLong());
        // A value went out a moment ago: no heartbeat yet.
        now.addAndGet(LiveFeed.HEARTBEAT_MS / 2);
        feed.flush();
        assertEquals(1, sent.size());
        // A heartbeat later: an empty message, the next number.
        now.addAndGet(LiveFeed.HEARTBEAT_MS / 2);
        feed.flush();
        assertEquals(2, sent.size());
        assertEquals(2, sent.get(1).get("n").getAsLong());
        assertEquals(0, sent.get(1).getAsJsonObject("series").size());
        // The numbers go on across generations.
        assertTrue(feed.set(Map.of("p2", new TagRef("default", List.of("Tank", "Temperature"))), 60_000, 2, null, ALL));
        value(listeners, "[default]Tank/Temperature", 21.0, now.get());
        feed.flush();
        assertEquals(3, sent.get(2).get("n").getAsLong());
        assertEquals(2, sent.get(2).get("gen").getAsLong());
        // Nothing subscribed: no heartbeat.
        assertTrue(feed.set(Map.of(), 60_000, 3, null, ALL));
        now.addAndGet(10 * LiveFeed.HEARTBEAT_MS);
        feed.flush();
        assertEquals(3, sent.size());
        feed.stop();
    }

    @Test
    void anOlderGenerationIsRefused() {
        LiveFeed feed = new LiveFeed(recording(new LinkedHashMap<>()), scheduler, m -> { }, t -> true, () -> 10, () -> Clearance.NONE);
        assertTrue(feed.set(Map.of(), 1000, 5, null, ALL));
        assertFalse(feed.set(Map.of(), 1000, 4, null, ALL));
        assertTrue(feed.set(Map.of(), 1000, 5, null, ALL));
        feed.stop();
    }

    @Test
    void aNewLoadOfTheComponentStartsItsGenerationsAgain() {
        LiveFeed feed = new LiveFeed(recording(new LinkedHashMap<>()), scheduler, m -> { }, t -> true, () -> 10, () -> Clearance.NONE);
        assertTrue(feed.set(Map.of(), 1000, 40, "load-a", ALL));
        assertFalse(feed.set(Map.of(), 1000, 3, "load-a", ALL));
        // (The tab reloaded: its count starts at 1, whatever the last load reached.)
        assertTrue(feed.set(Map.of(), 1000, 1, "load-b", ALL));
        assertTrue(feed.set(Map.of(), 1000, 2, "load-b", ALL));
        feed.stop();
    }

    @Test
    void anOldLoadsCleanupAppliedAfterTheNewLoadsSubscriptionChangesNothing() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE);
        Map<String, TagRef> pens = Map.of("p1", new TagRef("default", List.of("Tank", "Level")));
        feed.arrived("old");
        assertTrue(feed.set(pens, 1000, 1, "old", ALL));
        // The component loads again: the old load's cleanup (no pens) arrives first, then the new
        // load's subscription, but the request threads apply them the other way round.
        feed.arrived("old");
        feed.arrived("new");
        assertTrue(feed.set(pens, 1000, 1, "new", ALL));
        assertFalse(feed.set(Map.of(), 1000, 2, "old", ALL));
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        feed.flush();
        assertEquals(1, sent.size());
        assertEquals("new", sent.get(0).get("loadId").getAsString());
        assertEquals(List.of(1000L), times(sent.get(0), "p1"));
        feed.stop();
    }

    @Test
    void aBatchThatFailsDoesNotEndTheLiveValues() throws Exception {
        AtomicInteger clockAsked = new AtomicInteger();
        List<JsonObject> sent = new java.util.concurrent.CopyOnWriteArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        // (The clock fails once, inside the first scheduled batch: asked first by the subscription.)
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE, () -> {
            if (clockAsked.incrementAndGet() == 2) {
                throw new IllegalStateException("a batch that fails");
            }
            return System.currentTimeMillis();
        });
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Tank", "Level"))), 200, 1, null, ALL));
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        // (The first scheduled batch throws inside; later ones still run.)
        for (int i = 0; i < 50 && sent.isEmpty(); i++) {
            Thread.sleep(50);
        }
        assertTrue(clockAsked.get() > 2);
        assertFalse(sent.isEmpty(), "a later batch went out");
        feed.stop();
    }

    @Test
    void eachValueIsCheckedUnderTheSessionsLevelsNowAndARefusedOneStopsItsPenUnsent() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        Clearance operator = Clearance.of(com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig
            .fromPaths(new String[] {"Authenticated", "Roles", "Operator"}));
        java.util.concurrent.atomic.AtomicReference<Clearance> levels = new java.util.concurrent.atomic.AtomicReference<>(
            operator);
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, levels::get);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Plant", "Dose"))), 1000, 1, null, ALL));
        TagChangeListener l = listeners.get("[default]Plant/Dose");
        // (The platform asks the listener for the context to check each value under: the session's now.)
        assertEquals(operator.levels(), l.getSecurityContext().getSecurityLevels());
        value(listeners, "[default]Plant/Dose", 4.2, 1000);
        levels.set(Clearance.NONE);
        assertEquals(Clearance.NONE.levels(), l.getSecurityContext().getSecurityLevels());
        l.tagChanged(new TagChangeEvent(null, new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied, new Date(2000))));
        feed.flush();
        assertEquals(1, sent.size());
        // (Once refused, nothing of the pen goes out, what was buffered for it included.)
        assertEquals(List.of(), times(sent.get(0), "p1"));
        assertEquals("p1", sent.get(0).getAsJsonArray("refused").get(0).getAsString());
        value(listeners, "[default]Plant/Dose", 5.0, 3000);
        feed.flush();
        assertTrue(sent.size() == 1 || times(sent.get(1), "p1").isEmpty());
        feed.stop();
    }
    @Test
    void aValueBufferedBeforeItsTagsReadPermissionsWereTightenedNeverGoesOut() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        // (The tags' read permissions now: Dose readable until it is tightened.)
        java.util.Set<String> denied = java.util.concurrent.ConcurrentHashMap.newKeySet();
        List<SecurityContext> asked = new ArrayList<>();
        Clearance operator = Clearance.of(com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig
            .fromPaths(new String[] {"Authenticated", "Roles", "Operator"}));
        LiveFeed feed = new LiveFeed(recording(listeners, (paths, context) -> {
            asked.add(context);
            // (The permission read asks each tag's name, see TagAccess.)
            return CompletableFuture.completedFuture(paths.stream().<QualifiedValue>map(p -> denied.contains(
                p.toStringFull().replaceFirst("\\.name$", "")) ? new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied, new Date())
                : new BasicQualifiedValue(1.0, QualityCode.Good, new Date())).toList());
        }), scheduler, sent::add, t -> true, () -> 10, () -> operator);
        Map<String, TagRef> pens = new LinkedHashMap<>();
        pens.put("dose", new TagRef("default", List.of("Plant", "Dose")));
        pens.put("level", new TagRef("default", List.of("Tank", "Level")));
        assertTrue(feed.set(pens, 1000, 1, null, ALL));
        // Both values pass the platform's check as they come (the listener's levels allow them) ...
        value(listeners, "[default]Plant/Dose", 4.2, 1000);
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        // ... then Dose's read permissions are tightened before the batch goes out.
        denied.add("[default]Plant/Dose");
        feed.flush();
        assertEquals(1, sent.size());
        // (Read again under the session's levels, one read for the batch.)
        assertEquals(1, asked.size());
        assertEquals(operator.levels(), asked.get(0).getSecurityLevels());
        assertEquals(List.of(), times(sent.get(0), "dose"));
        assertEquals(List.of(1000L), times(sent.get(0), "level"));
        assertEquals("dose", sent.get(0).getAsJsonArray("refused").get(0).getAsString());
        // The pen stopped: what comes later for it is not even buffered.
        value(listeners, "[default]Plant/Dose", 5.0, 2000);
        value(listeners, "[default]Tank/Level", 43.0, 2000);
        feed.flush();
        assertEquals(2, sent.size());
        assertEquals(List.of(), times(sent.get(1), "dose"));
        assertEquals(List.of(2000L), times(sent.get(1), "level"));
        feed.stop();
    }

    @Test
    void aBatchWaitsForItsCheckWithoutHoldingTheSchedulerAndAnUnansweredOneIsDroppedAndSkipped() throws Exception {
        List<JsonObject> sent = new java.util.concurrent.CopyOnWriteArrayList<>();
        Map<String, TagChangeListener> listeners = new java.util.concurrent.ConcurrentHashMap<>();
        // (A tag provider that does not answer: its reads never complete.)
        List<CompletableFuture<List<QualifiedValue>>> reads = new java.util.concurrent.CopyOnWriteArrayList<>();
        LiveFeed feed = new LiveFeed(recording(listeners, (paths, context) -> {
            CompletableFuture<List<QualifiedValue>> f = new CompletableFuture<>();
            reads.add(f);
            return f;
        }), scheduler, sent::add, t -> true, () -> 10, () -> Clearance.NONE);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Tank", "Level"))), 60_000, 1, null, ALL));
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        scheduler.submit(feed::flush).get(1, TimeUnit.SECONDS);
        // The scheduler is free while the check waits, and no second check starts meanwhile.
        value(listeners, "[default]Tank/Level", 43.0, 2000);
        scheduler.submit(feed::flush).get(1, TimeUnit.SECONDS);
        assertEquals(1, reads.size());
        assertEquals(0, sent.size());
        // Unanswered past CHECK_MS: the values go unsent, the pen is reported failed (the browser
        // subscribes it again) and a number is skipped (the browser reads its range again).
        for (int i = 0; i < 100 && sent.isEmpty(); i++) {
            Thread.sleep(100);
        }
        assertEquals(1, sent.size());
        assertEquals(List.of(), times(sent.get(0), "p1"));
        assertEquals("p1", sent.get(0).getAsJsonArray("failed").get(0).getAsString());
        assertEquals(2, sent.get(0).get("n").getAsLong());
        // A late answer changes nothing.
        reads.get(0).complete(List.of(new BasicQualifiedValue(1.0, QualityCode.Good, new Date())));
        scheduler.submit(() -> { }).get(1, TimeUnit.SECONDS);
        assertEquals(1, sent.size());
        feed.stop();
    }

    private static final Clearance OPERATOR = Clearance.of(com.inductiveautomation.ignition.common.auth.security.level
        .SecurityLevelConfig.fromPaths(new String[] {"Authenticated", "Roles", "Operator"}));

    /** A permission read the test answers: the context it was made under, and its answer. */
    private record PendingRead(SecurityContext context, CompletableFuture<List<QualifiedValue>> answer) {
        /** Answered as a tag readable by the Operator role only would be. */
        void answerOperatorOnly(int tags) {
            boolean ok = context.getSecurityLevels().equals(OPERATOR.levels());
            List<QualifiedValue> out = new ArrayList<>();
            for (int i = 0; i < tags; i++) {
                out.add(ok ? new BasicQualifiedValue(1.0, QualityCode.Good, new Date())
                    : new BasicQualifiedValue(null, QualityCode.Bad_AccessDenied, new Date()));
            }
            answer.complete(out);
        }
    }

    @Test
    void aRoleLostWhileABatchsCheckIsPendingIsReadUnderAgainAndItsValueNeverGoesOut() throws Exception {
        List<JsonObject> sent = new java.util.concurrent.CopyOnWriteArrayList<>();
        Map<String, TagChangeListener> listeners = new java.util.concurrent.ConcurrentHashMap<>();
        List<PendingRead> reads = new java.util.concurrent.CopyOnWriteArrayList<>();
        java.util.concurrent.atomic.AtomicReference<Clearance> levels = new java.util.concurrent.atomic.AtomicReference<>(
            OPERATOR);
        LiveFeed feed = new LiveFeed(recording(listeners, (paths, context) -> {
            PendingRead r = new PendingRead(context, new CompletableFuture<>());
            reads.add(r);
            return r.answer();
        }), scheduler, sent::add, t -> true, () -> 10, levels::get);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Plant", "Dose"))), 60_000, 1, null, ALL));
        value(listeners, "[default]Plant/Dose", 4.2, 1000);
        scheduler.submit(feed::flush).get(1, TimeUnit.SECONDS);
        assertEquals(1, reads.size());
        // The operator loses the role while the check is pending; the tag itself is unchanged.
        levels.set(Clearance.NONE);
        reads.get(0).answerOperatorOnly(1);
        // (Its answer held for the Operator role: read again under the session's levels now.)
        assertEquals(2, reads.size());
        assertEquals(Set.of(), reads.get(1).context().getSecurityLevels());
        reads.get(1).answerOperatorOnly(1);
        for (int i = 0; i < 50 && sent.isEmpty(); i++) {
            Thread.sleep(20);
        }
        assertEquals(1, sent.size());
        assertEquals(List.of(), times(sent.get(0), "p1"));
        assertEquals("p1", sent.get(0).getAsJsonArray("refused").get(0).getAsString());
        feed.stop();
    }

    @Test
    void levelsThatChangeAfterABatchsCheckAnsweredButBeforeItIsSentDropTheBatch() throws Exception {
        List<JsonObject> sent = new java.util.concurrent.CopyOnWriteArrayList<>();
        Map<String, TagChangeListener> listeners = new java.util.concurrent.ConcurrentHashMap<>();
        List<PendingRead> reads = new java.util.concurrent.CopyOnWriteArrayList<>();
        java.util.concurrent.atomic.AtomicReference<Clearance> levels = new java.util.concurrent.atomic.AtomicReference<>(
            OPERATOR);
        LiveFeed feed = new LiveFeed(recording(listeners, (paths, context) -> {
            PendingRead r = new PendingRead(context, new CompletableFuture<>());
            reads.add(r);
            return r.answer();
        }), scheduler, sent::add, t -> true, () -> 10, levels::get);
        assertTrue(feed.set(Map.of("p1", new TagRef("default", List.of("Plant", "Dose"))), 60_000, 1, null, ALL));
        value(listeners, "[default]Plant/Dose", 4.2, 1000);
        scheduler.submit(feed::flush).get(1, TimeUnit.SECONDS);
        // (The scheduler busy: the answered check waits there to be sent.)
        java.util.concurrent.CountDownLatch busy = new java.util.concurrent.CountDownLatch(1);
        scheduler.submit(() -> {
            busy.await(5, TimeUnit.SECONDS);
            return null;
        });
        reads.get(0).answerOperatorOnly(1);
        levels.set(Clearance.NONE);
        busy.countDown();
        for (int i = 0; i < 50 && sent.isEmpty(); i++) {
            Thread.sleep(20);
        }
        assertEquals(1, sent.size());
        // Nothing of it goes out; its pen is reported failed (subscribed again under the levels then)
        // and a number is skipped (the range read again).
        assertEquals(List.of(), times(sent.get(0), "p1"));
        assertEquals("p1", sent.get(0).getAsJsonArray("failed").get(0).getAsString());
        assertEquals(2, sent.get(0).get("n").getAsLong());
        feed.stop();
    }

    @Test
    void aRequestNoLongerAllowedOnceItsBatchIsPutTogetherSendsNothingOfIt() throws Exception {
        List<JsonObject> sent = new ArrayList<>();
        Map<String, TagChangeListener> listeners = new LinkedHashMap<>();
        // (The request that set the pens, asked once its values are put together: a sign-out, a
        // configuration switched or a root narrowed meanwhile.)
        java.util.concurrent.atomic.AtomicReference<String> why = new java.util.concurrent.atomic.AtomicReference<>();
        AtomicInteger asked = new AtomicInteger();
        LiveFeed.Grant grant = () -> {
            asked.incrementAndGet();
            if (why.get() != null) {
                throw new Errors.Refused(why.get());
            }
            return t -> !t.full().contains("Dose");
        };
        LiveFeed feed = new LiveFeed(recording(listeners), scheduler, sent::add, t -> true, () -> 10, () -> OPERATOR);
        Map<String, TagRef> pens = new LinkedHashMap<>();
        pens.put("level", new TagRef("default", List.of("Tank", "Level")));
        assertTrue(feed.set(pens, 60_000, 1, "load", grant));
        value(listeners, "[default]Tank/Level", 42.0, 1000);
        feed.flush();
        assertEquals(1, sent.size());
        assertEquals(List.of(1000L), times(sent.get(0), "level"));
        assertEquals(1, asked.get());
        // The session's user changes: nothing of the next batch goes out, its pen is reported
        // failed (subscribed again by a request of the user now) and a number is skipped.
        why.set("Signed in as someone else.");
        value(listeners, "[default]Tank/Level", 43.0, 2000);
        feed.flush();
        assertEquals(2, sent.size());
        assertEquals(List.of(), times(sent.get(1), "level"));
        assertEquals("level", sent.get(1).getAsJsonArray("failed").get(0).getAsString());
        assertEquals(3, sent.get(1).get("n").getAsLong());
        // A newer request's grant is the one asked from then on; a tag it no longer allows drops
        // the whole batch the same way.
        why.set(null);
        pens.put("dose", new TagRef("default", List.of("Plant", "Dose")));
        assertTrue(feed.set(pens, 60_000, 2, "load", grant));
        value(listeners, "[default]Tank/Level", 44.0, 3000);
        value(listeners, "[default]Plant/Dose", 4.4, 3000);
        feed.flush();
        assertEquals(3, sent.size());
        assertEquals(List.of(), times(sent.get(2), "level"));
        assertEquals(2, sent.get(2).getAsJsonArray("failed").size());
        assertEquals(5, sent.get(2).get("n").getAsLong());
        // A heartbeat carries nothing protected: it goes out without asking.
        int before = asked.get();
        assertTrue(feed.set(Map.of("level", pens.get("level")), 60_000, 3, "load", () -> {
            throw new Errors.Refused("not asked for a heartbeat");
        }));
        feed.stop();
        assertEquals(before, asked.get());
    }
}
