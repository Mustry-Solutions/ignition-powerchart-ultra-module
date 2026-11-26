package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.tags.model.TagManager;

import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

class LiveFeedTest {

    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();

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
            m -> { synchronized (sent) { sent.add(m); } }, t -> true, () -> 10);
        Map<String, TagRef> pens = Map.of("p1", new TagRef("default", List.of("Tank", "Level")));
        assertTrue(feed.set(pens, 1000, 1));
        scheduler.submit(() -> { }).get(1, TimeUnit.SECONDS);
        synchronized (sent) {
            assertEquals(1, sent.size());
            assertEquals("p1", sent.get(0).getAsJsonArray("failed").get(0).getAsString());
        }
        // The browser asks again: subscribed this time.
        assertTrue(feed.set(pens, 1000, 2));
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
}
