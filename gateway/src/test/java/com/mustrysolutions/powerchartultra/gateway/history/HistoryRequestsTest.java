package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.ZonedDateTime;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Access;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * A history request from arrival to answer: no caller waits for a historian, a session's reads
 * share the query threads, the deadline answers what is still out, and what the configuration no
 * longer allows when a read ends is not sent.
 */
class HistoryRequestsTest {

    private static final long NOW = System.currentTimeMillis();
    private static final long START = NOW - 3_600_000;

    private final ExecutorService pool = Executors.newFixedThreadPool(8);
    private final ScheduledExecutorService timer = Executors.newSingleThreadScheduledExecutor();
    private final TestHistorian historian = new TestHistorian().every(START, NOW, 60_000);
    /** What each pen got, by key. */
    private final Map<String, JsonObject> sent = new ConcurrentHashMap<>();

    @AfterEach
    void stop() {
        historian.hold.countDown();
        pool.shutdownNow();
        timer.shutdownNow();
    }

    /** Rules that can be swapped while a read runs (null: the configuration is gone). */
    private final AtomicReference<Rules> rules = new AtomicReference<>(rules(List.of(), 7));

    private static Rules rules(List<String> roots, int days) {
        return new Rules(new PathRules(roots, List.of()), days * 86_400_000L, days, 20, 1_000_000);
    }

    private final Access access = new Access() {
        @Override
        public Rules rules() {
            Rules r = rules.get();
            if (r == null) {
                throw new SecurityException("This chart's configuration no longer exists.");
            }
            return r;
        }

        @Override
        public String historian(TagRef tag) {
            return "Core";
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

    private HistoryRequests requests(int running, long timeoutMs) {
        return new HistoryRequests((cancelled, deadline) -> new HistoryService(historian.manager(), cancelled, deadline),
            new ReadQueue(pool, running), timer, () -> false, (seq, key, series) -> sent.put(key, series), timeoutMs);
    }

    private static List<HistoryRequests.Pen> pens(int n) {
        List<HistoryRequests.Pen> out = new java.util.ArrayList<>();
        for (int i = 0; i < n; i++) {
            out.add(new HistoryRequests.Pen("p" + i, "[default]Line1/Flow" + i, false));
        }
        return out;
    }

    @Test
    void aRequestIsAnsweredWhenItsPensAreReadNotByAWaitingCaller() throws Exception {
        historian.hold = new CountDownLatch(1);
        long before = System.nanoTime();
        var answer = requests(3, 10_000).history(access, 1, "", START, NOW, 5000, 100, pens(4));
        // (The caller is back at once: the reads wait on the query threads.)
        assertTrue(System.nanoTime() - before < TimeUnit.SECONDS.toNanos(1));
        assertFalse(answer.isDone());
        historian.hold.countDown();
        JsonObject out = answer.get(10, TimeUnit.SECONDS);
        assertEquals(4, out.get("pens").getAsInt());
        assertEquals(0, out.get("timedOut").getAsInt());
        assertEquals(4, sent.size());
        assertTrue(sent.get("p0").has("t"), "a pen's series: " + sent.get("p0"));
    }

    @Test
    void aSessionRunsAtMostItsShareOfReadsAtOnce() throws Exception {
        requests(2, 10_000).history(access, 1, "", START, NOW, 5000, 100, pens(8)).get(10, TimeUnit.SECONDS);
        assertTrue(historian.mostRunning.get() <= 2, "at most 2 at once, was " + historian.mostRunning.get());
        assertEquals(8, sent.size());
    }

    @Test
    void atTheDeadlineThePensStillOutAnswerOnceAsTimedOutAndNoMoreReadsStart() throws Exception {
        historian.hold = new CountDownLatch(1);
        var answer = requests(1, 300).history(access, 1, "", START, NOW, 5000, 100, pens(3));
        JsonObject out = answer.get(5, TimeUnit.SECONDS);
        assertEquals(3, out.get("timedOut").getAsInt(), sent.toString());
        for (int i = 0; i < 3; i++) {
            assertEquals("timeout", sent.get("p" + i).get("error").getAsString());
        }
        int started = historian.counts.get() + historian.reads.get();
        historian.hold.countDown();
        Thread.sleep(300);
        // The read under way drained; the pens waiting behind it never started one.
        assertTrue(historian.counts.get() + historian.reads.get() <= started + 1);
        for (int i = 0; i < 3; i++) {
            assertEquals("timeout", sent.get("p" + i).get("error").getAsString(), "answered once");
        }
        assertEquals(List.of(), historian.logged);
    }

    @Test
    void dataTheConfigurationNoLongerAllowsWhenTheReadEndsIsNotSent() throws Exception {
        historian.hold = new CountDownLatch(1);
        var answer = requests(3, 10_000).history(access, 1, "", START, NOW, 5000, 100, pens(1));
        Thread.sleep(100);
        // A browse root added while the read ran: the pen is outside it now.
        rules.set(rules(List.of("[default]Line2"), 7));
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertEquals("forbidden", sent.get("p0").get("error").getAsString());
        assertFalse(sent.get("p0").has("t"));
    }

    @Test
    void aConfigurationGoneWhileReadingSendsNothing() throws Exception {
        historian.hold = new CountDownLatch(1);
        var answer = requests(3, 10_000).history(access, 1, "", START, NOW, 5000, 100, pens(1));
        Thread.sleep(100);
        rules.set(null);
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertEquals("forbidden", sent.get("p0").get("error").getAsString());
    }

    @Test
    void aNewerRequestOfTheStreamReplacesAnOlderOneStillWaiting() throws Exception {
        historian.hold = new CountDownLatch(1);
        HistoryRequests r = requests(1, 10_000);
        r.arrived("", 1);
        var first = r.history(access, 1, "", START, NOW, 5000, 100, pens(2));
        r.arrived("", 2);
        historian.hold.countDown();
        first.get(10, TimeUnit.SECONDS);
        assertEquals("stale", sent.get("p1").get("error").getAsString());
        // (Comparisons are streams of their own.)
        assertEquals("compare2", HistoryRequests.stream("compare2"));
        assertEquals("chart", HistoryRequests.stream("other"));
    }

    @Test
    void tooManyPensOrTooLongARangeIsRefusedBeforeAnyRead() {
        HistoryRequests r = requests(3, 10_000);
        assertThrows(IllegalArgumentException.class, () -> r.history(access, 1, "", START, NOW, 5000, 100, pens(21)));
        assertThrows(IllegalArgumentException.class,
            () -> r.history(access, 1, "", NOW - 9 * 86_400_000L, NOW, 5000, 100, pens(1)));
        assertEquals(0, historian.counts.get() + historian.reads.get());
    }

    // ----- bars -----

    private static long at(String local) {
        return ZonedDateTime.of(java.time.LocalDateTime.parse(local), java.time.ZoneId.of("Europe/Brussels"))
            .toInstant().toEpochMilli();
    }

    @Test
    void barsWhoseWholePeriodsReadMoreThanTheRangeAllowsAreRefused() throws Exception {
        // (A seven-day configuration, a one-day view, bars of a month: a month would be read.)
        JsonObject out = requests(3, 10_000).bars(access, at("2026-11-10T00:00"), at("2026-11-11T00:00"),
            "Europe/Brussels", List.of(new HistoryRequests.BarPen("b", "[default]Line1/Flow", 1, "month", "sum")))
            .get(10, TimeUnit.SECONDS);
        JsonObject b = out.getAsJsonObject("pens").getAsJsonObject("b");
        assertEquals("bars", b.get("error").getAsString());
        assertTrue(b.get("message").getAsString().contains("7 days"), b.toString());
        assertEquals(0, historian.counts.get() + historian.reads.get());
    }

    @Test
    void aBarPeriodTheEditorDoesNotOfferIsRefused() throws Exception {
        JsonObject out = requests(3, 10_000).bars(access, at("2026-11-10T00:00"), at("2026-11-11T00:00"),
            "Europe/Brussels", List.of(new HistoryRequests.BarPen("b", "[default]Line1/Flow", 48, "hour", "sum")))
            .get(10, TimeUnit.SECONDS);
        assertEquals("bars", out.getAsJsonObject("pens").getAsJsonObject("b").get("error").getAsString());
    }

    @Test
    void wholeEdgePeriodsWithinTheAllowedRangeAreRead() {
        Rules seven = rules(List.of(), 7);
        long[] day = Periods.edges(at("2026-11-10T10:00"), at("2026-11-11T10:00"), java.time.ZoneId.of("Europe/Brussels"),
            1, Periods.Unit.DAY, 100);
        HistoryRequests.checkBarRead(seven, day);
        long[] month = Periods.edges(at("2026-11-10T10:00"), at("2026-11-11T10:00"), java.time.ZoneId.of("Europe/Brussels"),
            1, Periods.Unit.MONTH, 100);
        assertThrows(IllegalArgumentException.class, () -> HistoryRequests.checkBarRead(seven, month));
    }
}
