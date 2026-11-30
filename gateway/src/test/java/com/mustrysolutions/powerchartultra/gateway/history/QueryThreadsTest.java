package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Access;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/** A historian that stops answering cannot take every query thread, and says so. */
class QueryThreadsTest {

    private final AtomicLong now = new AtomicLong(1_000_000);
    private final List<Integer> spare = new ArrayList<>();
    private final QueryThreads threads = new QueryThreads(now::get, spare::add);

    private final ExecutorService pool = Executors.newFixedThreadPool(8);
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();

    @AfterEach
    void stop() {
        pool.shutdownNow();
        timer.shutdownNow();
    }

    @Test
    void aHistorianWithReadsHeldPastTheirDeadlineHasItsNewReadsRefusedUntilOneEnds() throws Exception {
        QueryThreads.Ticket a = threads.enter("Stuck", now.get() + 1000);
        QueryThreads.Ticket b = threads.enter("Stuck", now.get() + 1000);
        // (Before the deadline nothing is held: more reads of it may start.)
        threads.enter("Stuck", now.get() + 60_000).close();
        now.addAndGet(2000);
        HistoryService.Busy busy = assertThrows(HistoryService.Busy.class, () -> threads.enter("Stuck", now.get() + 1000));
        assertTrue(busy.getMessage().contains("'Stuck' is not answering: 2 reads"), busy.getMessage());
        // Another historian's reads go on.
        threads.enter("Core", now.get() + 1000).close();
        a.close();
        threads.enter("Stuck", now.get() + 1000).close();
        b.close();
        assertEquals(0, threads.running("Stuck"));
    }

    @Test
    void readsHeldPastTheirDeadlineAreMadeUpForWithSpareThreadsUpToALimit() {
        List<QueryThreads.Ticket> held = new ArrayList<>();
        for (int i = 0; i < QueryThreads.MAX_SPARE + 3; i++) {
            held.add(threads.enter("H" + i, now.get() + 1000));
        }
        threads.check();
        assertEquals(List.of(), spare, "nothing held yet");
        now.addAndGet(2000);
        threads.check();
        assertEquals(List.of(QueryThreads.MAX_SPARE), spare, "at most the limit");
        held.forEach(QueryThreads.Ticket::close);
        assertEquals(0, (int) spare.get(spare.size() - 1), "given back as they end");
    }

    @Test
    void aReadRefusedForAStuckHistorianIsAnsweredBusyWithWhy() throws Exception {
        // (Two reads of the historian hang past their deadline; a third pen of it is answered at once.)
        TestHistorian h = new TestHistorian().every(now.get() - 3_600_000, now.get(), 60_000);
        QueryThreads real = new QueryThreads(n -> { });
        HistoryService.Threads places = (tag, deadline) -> real.enter("Stuck", deadline);
        for (int i = 0; i < QueryThreads.MAX_HELD; i++) {
            real.enter("Stuck", System.currentTimeMillis() - 1);
        }
        Rules rules = new Rules(new PathRules(List.of(), List.of()), 7 * 86_400_000L, 7, 20, 1_000_000);
        Access access = new Access() {
            @Override
            public Rules rules() {
                return rules;
            }

            @Override
            public String historian(TagRef tag) {
                return "Stuck";
            }

            @Override
            public boolean discrete(TagRef tag) {
                return false;
            }

            @Override
            public long gapAfter(TagRef tag) {
                return 0;
            }
        };
        java.util.Map<String, JsonObject> sent = new java.util.concurrent.ConcurrentHashMap<>();
        HistoryRequests r = new HistoryRequests((c, d) -> new HistoryService(h.manager(), c, d, places),
            new ReadQueue(pool, 3), timer, () -> false, (l, s, k, j) -> sent.put(k, j), 10_000);
        long t = System.currentTimeMillis();
        r.history(access, "", 1, "", t - 3_600_000, t, 5000, 100,
            List.of(new HistoryRequests.Pen("p", "[default]Line1/Flow", false))).get(5, TimeUnit.SECONDS);
        assertEquals("busy", sent.get("p").get("error").getAsString(), sent.toString());
        assertTrue(sent.get("p").get("message").getAsString().contains("not answering"));
        assertEquals(0, h.reads.get() + h.counts.get(), "the historian was not asked");
    }
}
