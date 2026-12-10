package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.charts.ShareRoles;
import com.mustrysolutions.powerchartultra.gateway.history.ReadQueue;

/**
 * A session's work requests: each answered once, at its deadline at the latest, its place given
 * back then, so calls that never end hold none of the session's places past it.
 */
class WorkRequestsTest {

    private final ExecutorService threads = Executors.newCachedThreadPool();
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
    private final CountDownLatch userSource = new CountDownLatch(1);

    @AfterEach
    void stop() {
        userSource.countDown();
        threads.shutdownNow();
        scheduler.shutdownNow();
    }

    /** Every answer sent, by request: its code ("ok" for data). */
    private final Map<String, List<String>> sent = new ConcurrentHashMap<>();

    private WorkRequests.Reply to(String id) {
        return new WorkRequests.Reply() {
            @Override
            public boolean ok(JsonObject data) {
                sent.computeIfAbsent(id, k -> new CopyOnWriteArrayList<>()).add("ok");
                return true;
            }

            @Override
            public void error(String code, String message) {
                sent.computeIfAbsent(id, k -> new CopyOnWriteArrayList<>()).add(code);
            }

            @Override
            public void written(Committed answer) {
                sent.computeIfAbsent(id, k -> new CopyOnWriteArrayList<>()).add("written");
            }
        };
    }

    private void waitFor(String id, long ms) throws InterruptedException {
        long until = System.currentTimeMillis() + ms;
        while (!sent.containsKey(id) && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
    }

    @Test
    void threeStalledRoleLookupsAreAnsweredAtTheirDeadlineAndALaterBrowseIsAnswered() throws Exception {
        ReadQueue queue = new ReadQueue(threads, ReadQueue.RUNNING);
        WorkRequests work = new WorkRequests(queue, scheduler, System::currentTimeMillis);
        long start = System.currentTimeMillis();
        // (Three share-role requests whose user source never answers: they hold the session's three places.)
        for (int i = 0; i < 3; i++) {
            String id = "roles" + i;
            work.submit(start + 300, to(id), out -> {
                try {
                    userSource.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                out.ok(new JsonObject());
            }, () -> false, out -> out.error("timeout", "not started"));
        }
        // (Then a browse, with a deadline of its own far later.)
        work.submit(start + 10_000, to("browse"), out -> out.ok(new JsonObject()), () -> false,
            out -> out.error("timeout", "not started"));
        Thread.sleep(100);
        assertTrue(sent.isEmpty(), "nothing answered before the deadline: " + sent);
        waitFor("browse", 5_000);
        assertEquals(List.of("ok"), sent.get("browse"), "the browse took a place given back at the deadline");
        for (int i = 0; i < 3; i++) {
            assertEquals(List.of("timeout"), sent.get("roles" + i));
        }
        assertTrue(System.currentTimeMillis() - start < 3_000);
        // The user source answers at last: nothing more is sent.
        userSource.countDown();
        Thread.sleep(200);
        for (int i = 0; i < 3; i++) {
            assertEquals(List.of("timeout"), sent.get("roles" + i), "answered once");
        }
    }

    @Test
    void aWriteStillRunningAtItsDeadlineSaysItMayHaveBeenMadeAndOneNotStartedSaysNothingWas() throws Exception {
        ReadQueue queue = new ReadQueue(threads, ReadQueue.RUNNING);
        WorkRequests work = new WorkRequests(queue, scheduler, System::currentTimeMillis);
        Map<String, String> said = new ConcurrentHashMap<>();
        java.util.function.Function<String, WorkRequests.Reply> told = id -> new WorkRequests.Reply() {
            @Override
            public boolean ok(JsonObject data) {
                said.put(id, "ok");
                return true;
            }

            @Override
            public void error(String code, String message) {
                said.put(id, code + ": " + message);
            }

            @Override
            public void written(Committed answer) {
                said.put(id, "written: " + answer.answer());
            }
        };
        long start = System.currentTimeMillis();
        // (Three saves whose chart database never answers: they hold the session's three places.)
        for (int i = 0; i < 3; i++) {
            work.submit(start + 300, "may be done", told.apply("save" + i), out -> {
                try {
                    userSource.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }, () -> false, out -> out.error("timeout", "not started"));
        }
        // (A fourth waits for a place until its deadline, the same: it never starts.)
        work.submit(start + 300, "may be done", told.apply("waiting"), out -> out.ok(new JsonObject()), () -> false,
            out -> out.error("timeout", "not started"));
        long until = System.currentTimeMillis() + 5_000;
        while (said.size() < 4 && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
        for (int i = 0; i < 3; i++) {
            assertEquals("timeout: may be done", said.get("save" + i));
        }
        assertTrue(said.get("waiting").startsWith("timeout: ") && !said.get("waiting").contains("may be done"),
            said.get("waiting"));
    }

    @Test
    void aWriteMadeIsAnsweredByItsAcknowledgementAtItsDeadlineAndWhenWhatFollowsFails() throws Exception {
        ReadQueue queue = new ReadQueue(threads, ReadQueue.RUNNING);
        WorkRequests work = new WorkRequests(queue, scheduler, System::currentTimeMillis);
        Map<String, String> said = new ConcurrentHashMap<>();
        java.util.function.Function<String, WorkRequests.Reply> told = id -> new WorkRequests.Reply() {
            @Override
            public boolean ok(JsonObject data) {
                said.put(id, "ok");
                return true;
            }

            @Override
            public void error(String code, String message) {
                said.put(id, code + ": " + message);
            }

            @Override
            public void written(Committed answer) {
                said.put(id, "written: " + answer.answer());
            }
        };
        JsonObject ack = new JsonObject();
        ack.addProperty("id", "c1");
        long start = System.currentTimeMillis();
        // (A save stored, then its star read from a chart database that stops answering.)
        work.submit(start + 300, "may be done", told.apply("stalled"), out -> {
            out.committed(new Committed(ack));
            try {
                userSource.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            out.written(new Committed(new JsonObject()));
        }, () -> false, out -> out.error("timeout", "not started"));
        // (A save stored, then the grant asked for its answer fails: the configuration switched.)
        work.submit(start + 5_000, "may be done", told.apply("failed"), out -> {
            out.committed(new Committed(ack));
            out.error("stale", "The chart's configuration changed while this request waited.");
        }, () -> false, out -> out.error("timeout", "not started"));
        long until = System.currentTimeMillis() + 5_000;
        while (said.size() < 2 && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
        assertEquals("written: {\"id\":\"c1\"}", said.get("stalled"));
        assertEquals("written: {\"id\":\"c1\"}", said.get("failed"));
        // The stalled read ends at last: nothing more is sent.
        userSource.countDown();
        Thread.sleep(100);
        assertEquals("written: {\"id\":\"c1\"}", said.get("stalled"), "answered once");
    }

    @Test
    void aRequestAnsweredInTimeIsAnsweredOnceAndItsDeadlineSaysNothing() throws Exception {
        ReadQueue queue = new ReadQueue(threads, ReadQueue.RUNNING);
        WorkRequests work = new WorkRequests(queue, scheduler, System::currentTimeMillis);
        work.submit(System.currentTimeMillis() + 200, to("list"), out -> out.ok(new JsonObject()), () -> false,
            out -> out.error("timeout", "not started"));
        Thread.sleep(500);
        assertEquals(List.of("ok"), sent.get("list"));
    }

    @Test
    void aUserSourceThatHangsKeepsALookupThreadNotTheCallers() {
        ExecutorService lookups = Executors.newFixedThreadPool(2);
        try {
            ChartUser alice = ChartUser.of("default", "alice", List.of("Operator"));
            long start = System.currentTimeMillis();
            ShareRoles.Result r = ShareRoles.within(alice, source -> {
                userSource.await();
                return java.util.Optional.of(List.of("Operator"));
            }, idp -> java.util.Optional.empty(), lookups, 200);
            assertTrue(System.currentTimeMillis() - start < 2_000);
            assertEquals(List.of(), r.roles());
            assertTrue(r.problem().contains("did not list its roles in time"), r.problem());
            // (A user source that answers: its roles.)
            userSource.countDown();
            ShareRoles.Result ok = ShareRoles.within(alice, source -> java.util.Optional.of(List.of("Operator", "Lead")),
                idp -> java.util.Optional.empty(), lookups, 2_000);
            assertEquals(List.of("Lead", "Operator"), ok.roles());
        } finally {
            lookups.shutdownNow();
        }
    }
}
