package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig;
import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.history.LiveFeed;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.Refusals;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/** A live request's permission read holds no thread, and what it decides is asked again once it answers. */
class LiveRequestsTest {

    private static final Clearance OPERATOR = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Authenticated", "Roles", "Operator"}));

    private final ConfigSelection selection = new ConfigSelection();
    private final AtomicReference<Configurations.Active> active = new AtomicReference<>();
    private final AtomicReference<Clearance> levels = new AtomicReference<>(OPERATOR);
    private final AtomicReference<ChartUser> user = new AtomicReference<>(ChartUser.of("default", "alice", List.of("Operator")));
    private final Authorization auth = new Authorization(selection,
        name -> Optional.ofNullable(active.get()).filter(a -> a.name().equalsIgnoreCase(name)), Configurations::notFound,
        user::get, levels::get, a -> { });

    /** The permission reads asked, in order: each answered by the test. */
    private record Read(List<TagRef> tags, Clearance clearance, CompletableFuture<Map<String, String>> answer) {}

    private final List<Read> reads = new ArrayList<>();
    private final List<Map<String, TagRef>> subscribed = new ArrayList<>();
    private final List<LiveFeed.Grant> grants = new ArrayList<>();
    private final LiveRequests live = new LiveRequests(auth, (tags, c) -> {
        Read r = new Read(tags, c, new CompletableFuture<>());
        reads.add(r);
        return r.answer();
    }, Runnable::run, (pens, interval, gen, load, grant) -> {
        subscribed.add(pens);
        grants.add(grant);
        return true;
    });

    private static Configurations.Active config(List<String> roots, int maxPens) {
        return new Configurations.Active("default", new ChartConfiguration("", "pcu_", "", List.of(), List.of(),
            List.of(), roots, maxPens, 7, "", null, List.of()), null, null);
    }

    private ChartRequest start() {
        selection.select("default");
        active.set(config(List.of(), 20));
        return new ChartRequest(selection.current(), ChartUser.of("default", "alice", List.of("Operator")), Long.MAX_VALUE);
    }

    private static Map<String, String> pens() {
        Map<String, String> pens = new LinkedHashMap<>();
        pens.put("flow", "[default]Line1/Flow");
        pens.put("dose", "[default]Line2/Dose");
        return pens;
    }

    private static List<String> refused(JsonObject out) {
        List<String> keys = new ArrayList<>();
        out.getAsJsonArray("refused").forEach(e -> keys.add(e.getAsString()));
        return keys;
    }

    @Test
    void theRequestReturnsAtOnceAndSubscribesWhatTheReadAllowsOnceItAnswers() throws Exception {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 10_000);
        // (No thread waits for the tags: the request is under way, nothing subscribed yet.)
        assertFalse(f.isDone());
        assertEquals(1, reads.size());
        assertEquals(OPERATOR, reads.get(0).clearance());
        reads.get(0).answer().complete(Refusals.of(Set.of("[default]line2/dose")));
        JsonObject out = f.get(1, TimeUnit.SECONDS);
        assertEquals(List.of("dose"), refused(out));
        assertEquals(Set.of("flow"), subscribed.get(0).keySet());
    }

    @Test
    void aRootNarrowedWhileTheReadWaitedRefusesThePen() throws Exception {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 10_000);
        active.set(config(List.of("[default]Line1"), 20));
        reads.get(0).answer().complete(Map.of());
        assertEquals(List.of("dose"), refused(f.get(1, TimeUnit.SECONDS)));
        assertEquals(Set.of("flow"), subscribed.get(0).keySet());
    }

    @Test
    void aPenLimitLoweredWhileTheReadWaitedRefusesTheRequest() {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f;
        try {
            f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 10_000);
        } catch (Exception e) {
            throw new AssertionError(e);
        }
        active.set(config(List.of(), 1));
        reads.get(0).answer().complete(Map.of());
        ExecutionException e = assertThrows(ExecutionException.class, () -> f.get(1, TimeUnit.SECONDS));
        assertTrue(e.getCause().getMessage().contains("at most 1 pens"));
        assertTrue(subscribed.isEmpty());
    }

    @Test
    void aSelectionSwitchedWhileTheReadWaitedSubscribesNothing() throws Exception {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 10_000);
        selection.select("other");
        reads.get(0).answer().complete(Map.of());
        ExecutionException e = assertThrows(ExecutionException.class, () -> f.get(1, TimeUnit.SECONDS));
        assertInstanceOf(ConfigSelection.Changed.class, e.getCause());
        assertTrue(subscribed.isEmpty());
    }

    @Test
    void levelsThatChangedWhileTheReadWaitedAreReadUnderAgain() throws Exception {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 10_000);
        // (The user signed out meanwhile: what Operator may read says nothing of the levels now.)
        levels.set(Clearance.NONE);
        reads.get(0).answer().complete(Map.of());
        assertFalse(f.isDone());
        assertEquals(2, reads.size());
        assertEquals(Clearance.NONE, reads.get(1).clearance());
        reads.get(1).answer().complete(Refusals.of(Set.of("[default]line1/flow", "[default]line2/dose")));
        assertEquals(List.of("flow", "dose"), refused(f.get(1, TimeUnit.SECONDS)));
        assertTrue(subscribed.get(0).isEmpty());
    }

    @Test
    void aReadUnansweredByTheDeadlineTimesOut() throws Exception {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 200);
        ExecutionException e = assertThrows(ExecutionException.class, () -> f.get(5, TimeUnit.SECONDS));
        assertInstanceOf(HistoryService.TimedOut.class, e.getCause());
        assertTrue(subscribed.isEmpty());
    }

    @Test
    void theFeedAsksTheRequestItselfAgainBeforeEachBatch() throws Exception {
        ChartRequest sel = start();
        CompletableFuture<JsonObject> f = live.subscribe(sel, pens(), 1, 500, "load", System.currentTimeMillis() + 10_000);
        reads.get(0).answer().complete(Map.of());
        f.get(1, TimeUnit.SECONDS);
        LiveFeed.Grant grant = grants.get(0);
        TagRef flow = new TagRef("default", List.of("Line1", "Flow"));
        TagRef dose = new TagRef("default", List.of("Line2", "Dose"));
        assertTrue(grant.now().test(flow));
        // A root narrowed: that tag no longer goes out.
        active.set(config(List.of("[default]Line1"), 20));
        assertTrue(grant.now().test(flow));
        assertFalse(grant.now().test(dose));
        // Someone else signed in: nothing goes out for the request of the user before.
        user.set(ChartUser.of("default", "bob", List.of("Operator")));
        assertThrows(Exception.class, grant::now);
        user.set(ChartUser.of("default", "alice", List.of("Operator")));
        assertTrue(grant.now().test(flow));
        // The component switched configuration: nothing goes out either.
        selection.select("other");
        assertThrows(Exception.class, grant::now);
    }
}
