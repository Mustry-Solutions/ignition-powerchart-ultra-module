package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.ZonedDateTime;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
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

import com.mustrysolutions.powerchartultra.gateway.Committed;
import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Access;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.inductiveautomation.ignition.common.auth.security.level.SecurityLevelConfig;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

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
        return rules(roots, List.of(), days);
    }

    private static Rules rules(List<String> roots, List<String> historians, int days) {
        return new Rules(new PathRules(roots, historians), days * 86_400_000L, days, 20, 1_000_000);
    }

    /** Each tag's historian (else Core), and tags whose historian read waits for a latch (a check still running). */
    private final Map<String, String> historianOf = new ConcurrentHashMap<>();
    private final Map<String, CountDownLatch> historianWait = new ConcurrentHashMap<>();

    /** Tags the session may not read (lower-case paths), and the security levels it holds now. */
    private final java.util.Set<String> denied = ConcurrentHashMap.newKeySet();
    private final AtomicReference<Clearance> levels = new AtomicReference<>(OPERATOR);
    /** Tags whose data type is text. */
    private final java.util.Set<String> textTags = ConcurrentHashMap.newKeySet();
    /** Tags refused to one set of levels only (lower-case paths). */
    private final Map<Clearance, java.util.Set<String>> deniedTo = new ConcurrentHashMap<>();
    /** While set, permission reads of several tags answer only once it completes (a check still pending). */
    private volatile CompletableFuture<Void> permissionsWait;
    /** The next historian read of a tag fails with this, once. */
    private final AtomicReference<Exception> nextHistorianFailure = new AtomicReference<>();
    /** The next permission read fails with this, once. */
    private final AtomicReference<RuntimeException> nextPermissionFailure = new AtomicReference<>();
    /** The next this many permission reads answer that the provider could not say, for every tag. */
    private final java.util.concurrent.atomic.AtomicInteger undecidedReads = new java.util.concurrent.atomic.AtomicInteger();
    /** The levels each permission read was made under, in order. */
    private final List<Clearance> permissionReads = new java.util.concurrent.CopyOnWriteArrayList<>();
    private static final Clearance OPERATOR = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Authenticated", "Roles", "Operator"}));
    private static final Clearance ENGINEER = Clearance.of(SecurityLevelConfig.fromPaths(
        new String[] {"Authenticated", "Roles", "Engineer"}));

    private final Access access = new Access() {
        @Override
        public java.util.concurrent.CompletableFuture<java.util.Map<String, String>> unreadable(java.util.List<TagRef> tags, Clearance clearance) {
            java.util.function.Supplier<java.util.Map<String, String>> answer = () -> {
                java.util.Set<String> out = new java.util.HashSet<>();
                for (TagRef t : tags) {
                    String k = t.full().toLowerCase(java.util.Locale.ROOT);
                    if (denied.contains(k) || deniedTo.getOrDefault(clearance, java.util.Set.of()).contains(k)) {
                        out.add(k);
                    }
                }
                return com.mustrysolutions.powerchartultra.gateway.tags.Refusals.of(out);
            };
            permissionReads.add(clearance);
            RuntimeException failure = nextPermissionFailure.getAndSet(null);
            if (failure != null) {
                return CompletableFuture.failedFuture(failure);
            }
            if (undecidedReads.getAndUpdate(n -> Math.max(0, n - 1)) > 0) {
                java.util.Map<String, String> out = new java.util.HashMap<>();
                tags.forEach(t -> out.put(t.full().toLowerCase(java.util.Locale.ROOT),
                    com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.undecided(t.full(), "Bad_NotConnected")));
                return CompletableFuture.completedFuture(out);
            }
            // (Answered as the tags are when the read answers: a pending read sees what changed meanwhile.
            // Only reads of several tags wait: a bars answer's last pass, not each pen's own.)
            CompletableFuture<Void> wait = permissionsWait;
            return wait == null || tags.size() < 2 ? CompletableFuture.completedFuture(answer.get())
                : wait.thenApply(v -> answer.get());
        }

        @Override
        public Rules rules() {
            Rules r = rules.get();
            if (r == null) {
                throw new Errors.Refused("This chart's configuration no longer exists.");
            }
            return r.under(levels.get());
        }

        @Override
        public String historian(TagRef tag, long deadline) throws Exception {
            CountDownLatch wait = historianWait.get(tag.full());
            if (wait != null) {
                wait.await(10, TimeUnit.SECONDS);
            }
            Exception failure = nextHistorianFailure.getAndSet(null);
            if (failure != null) {
                throw failure;
            }
            return historianOf.getOrDefault(tag.full(), "Core");
        }

        @Override
        public boolean discrete(TagRef tag, long deadline) {
            return textTags.contains(tag.full());
        }

        @Override
        public boolean text(TagRef tag, long deadline) {
            return textTags.contains(tag.full());
        }

        @Override
        public long gapAfter(TagRef tag, long deadline) {
            return 0;
        }

        @Override
        public HistorianType historianType(String historian) {
            return historianType;
        }
    };

    /** What is known of every tag's historian (by default nothing). */
    private volatile HistorianType historianType = HistorianType.UNKNOWN;

    /** What a write still running at its deadline says. */
    private static final String LATE_WRITE = "It may still have been made.";

    /** The requests with each one's deadline stamped as the gateway does when it arrives: {@code timeoutMs} after. */
    private record Timed(HistoryRequests r, long timeoutMs) {
        long due() {
            return System.currentTimeMillis() + timeoutMs;
        }

        void arrived(String load, String stream, long seq) {
            r.arrived(load, stream, seq);
        }

        void barsArrived(String load, String stream, long seq) {
            r.barsArrived(load, stream, seq);
        }

        java.util.concurrent.CompletableFuture<JsonObject> history(Access a, String load, long seq, String stream,
                long start, long end, int raw, int buckets, List<HistoryRequests.Pen> pens) {
            return r.history(a, load, seq, stream, start, end, raw, buckets, pens, due());
        }

        java.util.concurrent.CompletableFuture<JsonObject> bars(Access a, String load, long seq, String stream,
                long start, long end, String zone, List<HistoryRequests.BarPen> pens) {
            return r.bars(a, load, seq, stream, start, end, zone, pens, due());
        }

        java.util.concurrent.CompletableFuture<JsonObject> queued(Access a, HistoryRequests.Read read) {
            return r.queued(a, due(), read);
        }

        java.util.concurrent.CompletableFuture<Committed> written(HistoryRequests.Write write) {
            return r.written(due(), LATE_WRITE, write);
        }
    }

    private Timed requests(int running, long timeoutMs) {
        return requests(new ReadQueue(pool, running), timeoutMs);
    }

    private Timed requests(ReadQueue queue, long timeoutMs) {
        return new Timed(new HistoryRequests((cancelled, deadline) -> new HistoryService(historian.manager(), cancelled,
            deadline), queue, timer, () -> false, (load, seq, key, series) -> sent.put(key, series)), timeoutMs);
    }

    private static List<HistoryRequests.Pen> pens(int n) {
        List<HistoryRequests.Pen> out = new java.util.ArrayList<>();
        for (int i = 0; i < n; i++) {
            out.add(new HistoryRequests.Pen("p" + i, "[default]Line1/Flow" + i, false));
        }
        return out;
    }

    @Test
    void theChartsBarsAndEachComparisonsBarsAreStreamsOfTheirOwn() {
        assertEquals("bars:chart", HistoryRequests.barStream("bars"));
        assertEquals("bars:compare0", HistoryRequests.barStream("compare0bars"));
        assertEquals("bars:compare3", HistoryRequests.barStream("compare3bars"));
        assertFalse(HistoryRequests.barStream("compare1bars").equals(HistoryRequests.barStream("bars")));
        // (Anything else is the chart's own, as for history.)
        assertEquals("bars:chart", HistoryRequests.barStream(null));
        assertEquals("bars:chart", HistoryRequests.barStream("compare9bars"));
    }

    @Test
    void aPenReadAggregatedIsSentProvisionalFirstOnlyWhenTheRequestAsksThenAsAlways() throws Exception {
        historianType = HistorianType.CORE;
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD);
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(2, got.size(), "provisional, then the pen's own answer: " + got);
        assertTrue(got.get(0).get("provisional").getAsBoolean());
        assertEquals("agg", got.get(0).get("mode").getAsString());
        assertTrue(got.get(0).has("queryMs"));
        assertFalse(got.get(1).has("provisional"));
        assertEquals("agg", got.get(1).get("mode").getAsString());
        got.clear();
        r.history(access, "", 2, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "not asked: the pen's own answer alone");
        assertFalse(got.get(0).has("provisional"));
        // (A pen the session may not read gets no provisional series either: its answer says why.)
        got.clear();
        denied.add("[default]line1/flow0");
        r.history(access, "", 3, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "" + got);
        assertTrue(got.get(0).has("error"));
    }

    @Test
    void quickSlicesOnlyOnTheChartsOwnStreamAndOnlyForAPenTheBrowserDrawsThemFor() throws Exception {
        historianType = HistorianType.CORE;
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD);
        Map<String, List<JsonObject>> got = new ConcurrentHashMap<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false,
            (load, seq, key, series) -> got.computeIfAbsent(key, k -> new java.util.concurrent.CopyOnWriteArrayList<>()).add(series));
        // (A refresh with a pen added: the pen kept on screen gets no quick read, the new one does.)
        List<HistoryRequests.Pen> two = List.of(new HistoryRequests.Pen("p0", "[default]Line1/Flow0", false, false, true),
            new HistoryRequests.Pen("p1", "[default]Line1/Flow1", false));
        r.history(access, "", 1, "", START, NOW, 1000, 100, two, System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.get("p0").size(), "" + got);
        assertFalse(got.get("p0").get(0).has("provisional"));
        assertEquals(2, got.get("p1").size(), "" + got);
        assertTrue(got.get("p1").get(0).get("provisional").getAsBoolean());
        // (A comparison's stream: none, whatever the request says.)
        got.clear();
        r.history(access, "", 2, "compare0", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.get("p0").size(), "" + got);
        assertFalse(got.get("p0").get(0).has("provisional"));
    }

    @Test
    void aPenRefusedOnceItsQuickSlicesAreReadIsNotReadFurtherAndSaysWhy() throws Exception {
        historianType = HistorianType.CORE;
        // (Its read permission taken away while the quick slices were read.)
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> denied.add("[default]line1/flow0"));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "no provisional series, the pen's answer alone: " + got);
        assertEquals("forbidden", got.get(0).get("error").getAsString(), "" + got);
        assertEquals(1, h.aliasReads.size(), "the quick read alone: " + h.aliasReads);
    }

    @Test
    void aPenWhoseTagIsNotReadAgainInTimeAfterItsQuickSlicesLeavesThemOutAndAnswersAsAlways() throws Exception {
        historianType = HistorianType.CORE;
        // (The permission pass after the quick read not answered in time, the request's time not up.)
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> nextPermissionFailure.set(new HistoryService.TimedOut(ReadAuthorization.TOO_LATE)));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "no provisional series, the pen's own answer alone: " + got);
        assertFalse(got.get(0).has("provisional"));
        assertFalse(got.get(0).has("error"), "" + got);
        assertEquals("agg", got.get(0).get("mode").getAsString());
    }

    @Test
    void aPenWhoseHistorianIsNotReadAgainInTimeAfterItsQuickSlicesLeavesThemOutAndAnswersAsAlways() throws Exception {
        historianType = HistorianType.CORE;
        // (Historians named, so the tag's historian is read again after the quick read: not answered in time.)
        rules.set(rules(List.of(), List.of("Core"), 7));
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> nextHistorianFailure.set(new java.util.concurrent.TimeoutException()));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "no provisional series, the pen's own answer alone: " + got);
        assertFalse(got.get(0).has("provisional"));
        assertFalse(got.get(0).has("error"), "" + got);
        assertEquals("agg", got.get(0).get("mode").getAsString());
    }

    @Test
    void aPenWhoseHistorianItsProviderCannotSayAfterItsQuickSlicesLeavesThemOutAndAnswersAsAlways() throws Exception {
        historianType = HistorianType.CORE;
        // (Historians named: the tag's historian read again after the quick read, its provider down a moment.)
        rules.set(rules(List.of(), List.of("Core"), 7));
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> nextHistorianFailure.set(new Errors.Undecided(
                com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.historianUndecided("[default]Plant/P0"))));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "no provisional series, the pen's own answer alone: " + got);
        assertFalse(got.get(0).has("provisional"));
        assertFalse(got.get(0).has("error"), "" + got);
        assertEquals("agg", got.get(0).get("mode").getAsString());
    }

    @Test
    void aPenWhoseTagCannotBeReadAgainAMomentAfterItsQuickSlicesLeavesThemOutAndAnswersAsAlways() throws Exception {
        historianType = HistorianType.CORE;
        // (The permission pass after the quick read fails, a provider down a moment: no refusal of its own.)
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> nextPermissionFailure.set(new IllegalStateException("provider down a moment")));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "no provisional series, the pen's own answer alone: " + got);
        assertFalse(got.get(0).has("provisional"));
        assertFalse(got.get(0).has("error"), "" + got);
        assertEquals("agg", got.get(0).get("mode").getAsString());
    }

    @Test
    void aPenWhoseProviderCannotSayAMomentAfterItsQuickSlicesLeavesThemOutAndAnswersAsAlways() throws Exception {
        historianType = HistorianType.CORE;
        // (The permission pass after the quick read answers Bad_NotConnected, a remote provider down a moment.)
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> undecidedReads.set(1));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "no provisional series, the pen's own answer alone: " + got);
        assertFalse(got.get(0).has("provisional"));
        assertFalse(got.get(0).has("error"), "" + got);
        assertEquals("agg", got.get(0).get("mode").getAsString());
    }

    @Test
    void aPenWhoseProviderStillCannotSayAfterItsReadSaysWhy() throws Exception {
        historianType = HistorianType.CORE;
        // (Undecided at the read's own check too: refused with why, as before.)
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> undecidedReads.set(1_000));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "" + got);
        assertTrue(got.get(0).has("error"), "" + got);
        assertTrue(got.get(0).toString().contains("could not say"), "" + got);
    }

    @Test
    void aPenRefusedAfterItsQuickSlicesIsGivenUpWithWhy() throws Exception {
        historianType = HistorianType.CORE;
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> nextPermissionFailure.set(new com.mustrysolutions.powerchartultra.gateway.Errors.Refused("Not allowed here now.")));
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 100_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "" + got);
        assertTrue(got.get(0).has("error"), "" + got);
        assertEquals(1, h.aliasReads.size(), "the quick read alone, the whole read not made: " + h.aliasReads);
    }

    @Test
    void aReadWithLittleTimeLeftIsMadeInOneStep() throws Exception {
        historianType = HistorianType.CORE;
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD);
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> got.add(series));
        // (A request that waited: less than QUICK_TIME_LEFT_MS of its time left.)
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 20_000, true)
            .get(10, TimeUnit.SECONDS);
        assertEquals(1, got.size(), "" + got);
        assertFalse(got.get(0).has("provisional"));
        assertEquals(1, h.aliasReads.size(), "the whole read alone: " + h.aliasReads);
    }

    @Test
    void quickSlicesThatComeOnceThePenHasAnsweredAreNotSent() throws Exception {
        historianType = HistorianType.CORE;
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        // (The pen times out while its quick slices are read: they come after its answer.)
        CountDownLatch answered = new CountDownLatch(1);
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD)
            .afterFirstAggregateRead(x -> {
                try {
                    answered.await(10, TimeUnit.SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
        HistoryRequests r = new HistoryRequests((cancelled, deadline) -> new HistoryService(h.manager(), cancelled, deadline).quickTimeLeft(0),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> {
                got.add(series);
                answered.countDown();
            });
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), System.currentTimeMillis() + 1_500, true)
            .get(10, TimeUnit.SECONDS);
        // (Its read goes on after the answer: what it hands over then is dropped.)
        Thread.sleep(500);
        assertEquals(1, got.size(), "" + got);
        assertEquals("timeout", got.get(0).get("error").getAsString(), "" + got);
    }

    @Test
    void quickSlicesBeingSentAsThePenTimesOutGoFirst() throws Exception {
        historianType = HistorianType.CORE;
        List<JsonObject> got = new java.util.concurrent.CopyOnWriteArrayList<>();
        AggregatingHistorian h = new AggregatingHistorian(AggregatingHistorian.Kind.CORE)
            .every(START - 600_000, NOW, 1_000, 4, AggregatingHistorian.GOOD);
        long deadline = System.currentTimeMillis() + 1_500;
        // (Their send is under way when the deadline comes: the pen's timeout follows it, and the
        // deadline's thread, which every request shares, goes on meanwhile.)
        List<String> order = new java.util.concurrent.CopyOnWriteArrayList<>();
        HistoryRequests r = new HistoryRequests((cancelled, d) -> new HistoryService(h.manager(), cancelled, d).quickTimeLeft(0),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> {
                if (series.has("provisional")) {
                    timer.schedule(() -> order.add("another timer"), Math.max(0, deadline - System.currentTimeMillis()) + 200,
                        TimeUnit.MILLISECONDS);
                    try {
                        Thread.sleep(Math.max(0, deadline - System.currentTimeMillis()) + 800);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                    }
                    order.add("quick slices sent");
                }
                got.add(series);
            });
        r.history(access, "", 1, "", START, NOW, 1000, 100, pens(1), deadline, true).get(10, TimeUnit.SECONDS);
        Thread.sleep(300);
        assertEquals(2, got.size(), "" + got);
        assertTrue(got.get(0).has("provisional"), "the quick slices first: " + got);
        assertEquals("timeout", got.get(1).get("error").getAsString(), "" + got);
        assertEquals(List.of("another timer", "quick slices sent"), order, "the deadline's thread never waited for the send");
    }

    @Test
    void aRequestIsAnsweredWhenItsPensAreReadNotByAWaitingCaller() throws Exception {
        historian.hold = new CountDownLatch(1);
        long before = System.nanoTime();
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(4));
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
    void eachPenSaysHowLongItsHistorianReadTookWithoutTheTagReadsBeforeIt() throws Exception {
        // (The tag's historian read before the query waits 300 ms; the query itself is held 200 ms once it runs.)
        CountDownLatch slowTag = new CountDownLatch(1);
        historianWait.put("[default]Line1/Flow0", slowTag);
        historian.hold = new CountDownLatch(1);
        timer.schedule(slowTag::countDown, 300, TimeUnit.MILLISECONDS);
        long began = System.nanoTime();
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(1));
        untilRunning();
        Thread.sleep(200);
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        long whole = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - began);
        long query = sent.get("p0").get("queryMs").getAsLong();
        assertTrue(query >= 190 && query <= whole - 250, "the historian's read alone: " + query + " ms of " + whole);
        // Bars say theirs too.
        JsonObject bars = requests(3, 10_000).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b", "[default]Line1/Flow1", 1, "hour", "sum"))).get(10, TimeUnit.SECONDS)
            .getAsJsonObject("pens").getAsJsonObject("b");
        assertTrue(bars.get("queryMs").getAsLong() >= 0, bars.toString());
    }

    @Test
    void aSessionRunsAtMostItsShareOfReadsAtOnce() throws Exception {
        requests(2, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(8)).get(10, TimeUnit.SECONDS);
        assertTrue(historian.mostRunning.get() <= 2, "at most 2 at once, was " + historian.mostRunning.get());
        assertEquals(8, sent.size());
    }

    @Test
    void aPensTimeoutThatCannotGoOutLeavesTheOthersToGo() throws Exception {
        historian.hold = new CountDownLatch(1);
        Timed r = new Timed(new HistoryRequests((cancelled, deadline) -> new HistoryService(historian.manager(), cancelled, deadline),
            new ReadQueue(pool, 3), timer, () -> false, (load, seq, key, series) -> {
                if (key.equals("p0")) {
                    throw new IllegalStateException("The session is gone.");
                }
                sent.put(key, series);
            }), 300);
        JsonObject out = r.history(access, "", 1, "", START, NOW, 5000, 100, pens(3)).get(5, TimeUnit.SECONDS);
        assertEquals(3, out.get("timedOut").getAsInt(), sent.toString());
        assertEquals("timeout", sent.get("p1").get("error").getAsString());
        assertEquals("timeout", sent.get("p2").get("error").getAsString());
        historian.hold.countDown();
    }

    @Test
    void atTheDeadlineThePensStillOutAnswerOnceAsTimedOutAndNoMoreReadsStart() throws Exception {
        historian.hold = new CountDownLatch(1);
        var answer = requests(1, 300).history(access, "", 1, "", START, NOW, 5000, 100, pens(3));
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
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(1));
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
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(1));
        Thread.sleep(100);
        rules.set(null);
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertEquals("forbidden", sent.get("p0").get("error").getAsString());
    }

    @Test
    void aNewerRequestOfTheStreamReplacesAnOlderOneStillWaiting() throws Exception {
        historian.hold = new CountDownLatch(1);
        Timed r = requests(1, 10_000);
        r.arrived("", "", 1);
        var first = r.history(access, "", 1, "", START, NOW, 5000, 100, pens(2));
        r.arrived("", "", 2);
        historian.hold.countDown();
        first.get(10, TimeUnit.SECONDS);
        assertEquals("stale", sent.get("p1").get("error").getAsString());
        // (Comparisons are streams of their own.)
        assertEquals("compare2", HistoryRequests.stream("compare2"));
        // (A condition's periods too, one stream each, at most 20.)
        assertEquals("compare19", HistoryRequests.stream("compare19"));
        assertEquals("chart", HistoryRequests.stream("compare20"));
        assertEquals("chart", HistoryRequests.stream("compare02x"));
        assertEquals("chart", HistoryRequests.stream("other"));
    }

    @Test
    void tooManyPensOrTooLongARangeIsRefusedBeforeAnyRead() {
        Timed r = requests(3, 10_000);
        assertThrows(Errors.Invalid.class, () -> r.history(access, "", 1, "", START, NOW, 5000, 100, pens(21)));
        assertThrows(Errors.Invalid.class,
            () -> r.history(access, "", 1, "", NOW - 9 * 86_400_000L, NOW, 5000, 100, pens(1)));
        assertEquals(0, historian.counts.get() + historian.reads.get());
    }

    @Test
    void aNewerRequestTakesTheOlderOnesWaitingReadsOutOfTheQueueAtOnce() throws Exception {
        historian.hold = new CountDownLatch(1);
        ReadQueue q = new ReadQueue(pool, 1);
        Timed r = requests(q, 10_000);
        r.arrived("load-a", "", 1);
        var first = r.history(access, "load-a", 1, "", START, NOW, 5000, 100, pens(5));
        assertEquals(4, q.load()[1]);
        r.arrived("load-a", "", 2);
        // (The four waiting are answered as replaced without reading; the one reading drains.)
        assertEquals(0, q.load()[1]);
        for (int i = 1; i < 5; i++) {
            assertEquals("stale", sent.get("p" + i).get("error").getAsString());
        }
        historian.hold.countDown();
        first.get(10, TimeUnit.SECONDS);
    }

    @Test
    void anotherLoadOfTheComponentStartsANewCountWhateverItsNumbers() throws Exception {
        historian.hold = new CountDownLatch(1);
        Timed r = requests(1, 10_000);
        // (The tab reloaded: the new load counts from 1 again, below the old load's 41.)
        r.arrived("old", "", 41);
        var old = r.history(access, "old", 41, "", START, NOW, 5000, 100, pens(2));
        r.arrived("new", "", 1);
        var fresh = r.history(access, "new", 1, "compare0", START, NOW, 5000, 100, List.of(
            new HistoryRequests.Pen("n0", "[default]Line1/Flow0", false)));
        r.arrived("new", "chart", 1);
        var fresh2 = r.history(access, "new", 1, "", START, NOW, 5000, 100, List.of(
            new HistoryRequests.Pen("c0", "[default]Line1/Flow0", false)));
        historian.hold.countDown();
        old.get(10, TimeUnit.SECONDS);
        assertEquals("stale", sent.get("p1").get("error").getAsString(), "the old load is replaced");
        assertEquals("new", fresh2.get(10, TimeUnit.SECONDS).get("loadId").getAsString());
        fresh.get(10, TimeUnit.SECONDS);
        assertTrue(sent.get("c0").has("t"), "the new load's first read is not stale: " + sent.get("c0"));
        assertTrue(sent.get("n0").has("t"), sent.get("n0").toString());
    }

    @Test
    void aQueuedReadIsAnsweredAtItsDeadlineAndOneStillWaitingNeverRuns() throws Exception {
        historian.hold = new CountDownLatch(1);
        ReadQueue q = new ReadQueue(pool, 1);
        Timed r = requests(q, 300);
        // (Something without a deadline holds the one place; the export page behind it waits. A
        // read past its own deadline would give its place back.)
        q.submit(() -> {
            try {
                historian.hold.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, () -> { });
        java.util.concurrent.atomic.AtomicBoolean ran = new java.util.concurrent.atomic.AtomicBoolean();
        var page = r.queued(access, (cancelled, deadline) -> {
            ran.set(true);
            return new JsonObject();
        });
        var e = assertThrows(java.util.concurrent.ExecutionException.class, () -> page.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        assertEquals(0, q.load()[1], "left the queue");
        historian.hold.countDown();
        Thread.sleep(200);
        assertFalse(ran.get());
    }

    @Test
    void aWriteMadeIsAnsweredByItsAcknowledgementWhenItThenFailsOrRunsPastItsDeadline() throws Exception {
        JsonObject ack = new JsonObject();
        ack.addProperty("id", "n1");
        // (Stored, then what follows fails: the acknowledgement.)
        var failed = requests(1, 10_000).written((cancelled, deadline, committed) -> {
            committed.accept(new Committed(ack));
            throw new IllegalStateException("the removal of the old note failed");
        });
        assertEquals(ack, failed.get(5, TimeUnit.SECONDS).answer());
        // (Stored, then what follows outlasts the deadline: the acknowledgement, at the deadline.)
        CountDownLatch hold = new CountDownLatch(1);
        long start = System.currentTimeMillis();
        var stalled = requests(1, 300).written((cancelled, deadline, committed) -> {
            committed.accept(new Committed(ack));
            hold.await(10, TimeUnit.SECONDS);
            return new Committed(new JsonObject());
        });
        assertEquals(ack, stalled.get(5, TimeUnit.SECONDS).answer());
        assertTrue(System.currentTimeMillis() - start < 3_000);
        hold.countDown();
        // (Not made by its deadline: a timeout; failed before it was made: the failure.)
        CountDownLatch never = new CountDownLatch(1);
        var late = requests(1, 300).written((cancelled, deadline, committed) -> {
            never.await(2, TimeUnit.SECONDS);
            return new Committed(ack);
        });
        var e = assertThrows(java.util.concurrent.ExecutionException.class, () -> late.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        // (Started and not known to be made: it says that it may still be.)
        assertEquals(LATE_WRITE, e.getCause().getMessage());
        var refused = requests(1, 10_000).written((cancelled, deadline, committed) -> {
            throw new Errors.Refused("not any more");
        });
        e = assertThrows(java.util.concurrent.ExecutionException.class, () -> refused.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof Errors.Refused, e.toString());
    }

    @Test
    void aWriteThatNeverStartedByItsDeadlineIsAPlainTimeout() throws Exception {
        ReadQueue q = new ReadQueue(pool, 1);
        CountDownLatch busy = new CountDownLatch(1);
        q.submit(() -> {
            try {
                busy.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, () -> { });
        java.util.concurrent.atomic.AtomicBoolean ran = new java.util.concurrent.atomic.AtomicBoolean();
        var queued = requests(q, 300).written((cancelled, deadline, committed) -> {
            ran.set(true);
            return new Committed(new JsonObject());
        });
        var e = assertThrows(java.util.concurrent.ExecutionException.class, () -> queued.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof HistoryService.TimedOut, e.toString());
        assertEquals(new HistoryService.TimedOut().getMessage(), e.getCause().getMessage());
        busy.countDown();
        Thread.sleep(200);
        assertFalse(ran.get());
    }

    @Test
    void aQueuedReadSendsNothingOnceTheConfigurationNoLongerAllowsIt() throws Exception {
        CountDownLatch reading = new CountDownLatch(1);
        CountDownLatch go = new CountDownLatch(1);
        var out = requests(1, 10_000).queued(access, (cancelled, deadline) -> {
            reading.countDown();
            go.await(5, TimeUnit.SECONDS);
            return new JsonObject();
        });
        reading.await(5, TimeUnit.SECONDS);
        rules.set(null);
        go.countDown();
        var e = assertThrows(java.util.concurrent.ExecutionException.class, () -> out.get(5, TimeUnit.SECONDS));
        assertTrue(e.getCause() instanceof SecurityException, e.toString());
    }

    // ----- bars -----

    private static long at(String local) {
        return ZonedDateTime.of(java.time.LocalDateTime.parse(local), java.time.ZoneId.of("Europe/Brussels"))
            .toInstant().toEpochMilli();
    }

    @Test
    void barsWhoseWholePeriodsReadMoreThanTheRangeAllowsAreRefused() throws Exception {
        // (A seven-day configuration, a one-day view, bars of a month: a month would be read.)
        JsonObject out = requests(3, 10_000).bars(access, "", 0, "", at("2026-11-10T00:00"), at("2026-11-11T00:00"),
            "Europe/Brussels", List.of(new HistoryRequests.BarPen("b", "[default]Line1/Flow", 1, "month", "sum")))
            .get(10, TimeUnit.SECONDS);
        JsonObject b = out.getAsJsonObject("pens").getAsJsonObject("b");
        assertEquals("bars", b.get("error").getAsString());
        assertTrue(b.get("message").getAsString().contains("7 days"), b.toString());
        assertEquals(0, historian.counts.get() + historian.reads.get());
    }

    @Test
    void oneBarsAnswerHoldsAtMostItsBudgetOfBarsAndRefusesThePensPastItWithWhy() throws Exception {
        rules.set(new Rules(new PathRules(List.of(), List.of()), 7 * 86_400_000L, 7, 50, 1_000_000));
        // (41 pens of minute bars over 4,990 minutes: about 4,991 bars each, 40 of them fit.)
        long from = NOW - 4_990 * 60_000L;
        List<HistoryRequests.BarPen> pens = new java.util.ArrayList<>();
        for (int i = 0; i < 41; i++) {
            pens.add(new HistoryRequests.BarPen("b" + i, "[default]Line1/Flow", 1, "minute", "sum"));
        }
        long each = HistoryRequests.barCount(pens.get(0), from, NOW, java.time.ZoneId.of("Europe/Brussels"));
        assertTrue(each * 40 <= HistoryRequests.MAX_ANSWER_BARS && each * 41 > HistoryRequests.MAX_ANSWER_BARS, "" + each);
        JsonObject out = requests(3, 10_000).bars(access, "", 0, "", from, NOW, "Europe/Brussels", pens)
            .get(30, TimeUnit.SECONDS).getAsJsonObject("pens");
        for (int i = 0; i < 40; i++) {
            assertFalse(out.getAsJsonObject("b" + i).has("error"), out.getAsJsonObject("b" + i).toString());
        }
        JsonObject last = out.getAsJsonObject("b40");
        assertEquals("bars", last.get("error").getAsString());
        assertTrue(last.get("message").getAsString().contains("200000 bars"), last.toString());
        // (Not read: one count and one raw read for each of the forty.)
        assertEquals(40, historian.counts.get(), "the pen past the budget is not read");
    }

    @Test
    void aBarPeriodTheEditorDoesNotOfferIsRefused() throws Exception {
        JsonObject out = requests(3, 10_000).bars(access, "", 0, "", at("2026-11-10T00:00"), at("2026-11-11T00:00"),
            "Europe/Brussels", List.of(new HistoryRequests.BarPen("b", "[default]Line1/Flow", 48, "hour", "sum")))
            .get(10, TimeUnit.SECONDS);
        assertEquals("bars", out.getAsJsonObject("pens").getAsJsonObject("b").get("error").getAsString());
    }

    @Test
    void wholeEdgePeriodsWithinTheAllowedRangeAreRead() {
        Rules seven = rules(List.of(), 7);
        long[] day = Periods.edges(at("2026-11-10T10:00"), at("2026-11-11T10:00"), java.time.ZoneId.of("Europe/Brussels"),
            1, Periods.Unit.DAY, 100);
        ReadAuthorization.checkBarRead(seven, day);
        long[] month = Periods.edges(at("2026-11-10T10:00"), at("2026-11-11T10:00"), java.time.ZoneId.of("Europe/Brussels"),
            1, Periods.Unit.MONTH, 100);
        assertThrows(Errors.Invalid.class, () -> ReadAuthorization.checkBarRead(seven, month));
    }

    @Test
    void aNewerBarsRequestOfTheStreamReplacesAnOlderOneAndItsWaitingReadsLeaveTheQueue() throws Exception {
        historian.hold = new CountDownLatch(1);
        ReadQueue q = new ReadQueue(pool, 1);
        Timed r = requests(q, 10_000);
        List<HistoryRequests.BarPen> pens = List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b2", "[default]Line1/Flow2", 1, "hour", "sum"));
        r.barsArrived("load-a", "chart", 1);
        var first = r.bars(access, "load-a", 1, "chart", START, NOW, "Europe/Brussels", pens);
        // Hold the only queue slot inside the historian. A worker still starting can skip
        // the superseded read and let the comparison start before we inspect the queue.
        untilRunning();
        assertEquals(1, historian.running.get(), "the first bar read must be held in the historian");
        r.barsArrived("load-a", "compare0", 1);
        var compare = r.bars(access, "load-a", 1, "compare0", START, NOW, "Europe/Brussels", pens.subList(0, 1));
        assertEquals(3, q.load()[1]);
        // A pan: the chart's bars again. The two older pens waiting leave the queue unread; the
        // comparison's bars are a stream of their own and stay.
        r.barsArrived("load-a", "chart", 2);
        assertEquals(1, q.load()[1]);
        // (History of the same stream name does not replace bars.)
        r.arrived("load-a", "chart", 5);
        assertEquals(1, q.load()[1]);
        historian.hold.countDown();
        JsonObject old = first.get(10, TimeUnit.SECONDS).getAsJsonObject("pens");
        // (All three: the one reading drains and drops its rows.)
        for (int i = 0; i < 3; i++) {
            assertEquals("stale", old.getAsJsonObject("b" + i).get("error").getAsString(), old.toString());
        }
        JsonObject c = compare.get(10, TimeUnit.SECONDS);
        assertFalse(c.getAsJsonObject("pens").getAsJsonObject("b0").has("error"), c.toString());
        assertEquals(1, c.get("seq").getAsLong());
    }

    @Test
    void aBarPenReadEarlyIsNotSentOnceTheConfigurationNoLongerAllowsItWhenTheAnswerIsPutTogether()
            throws Exception {
        // (One pen read, the second waiting for the only place, the configuration narrowed meanwhile.)
        CountDownLatch second = new CountDownLatch(1);
        ReadQueue q = new ReadQueue(pool, 1);
        Timed r = new Timed(new HistoryRequests((cancelled, deadline) -> new HistoryService(historian.manager(), cancelled,
            deadline), q, timer, () -> false, (load, seq, key, series) -> { }), 10_000);
        List<HistoryRequests.BarPen> pens = List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, "hour", "sum"));
        q.submit(() -> {
            try {
                second.await(5, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, () -> { });
        var answer = r.bars(access, "", 0, "", START, NOW, "Europe/Brussels", pens);
        Thread.sleep(100);
        rules.set(rules(List.of("[default]Line1/Flow1"), 7));
        second.countDown();
        JsonObject out = answer.get(10, TimeUnit.SECONDS).getAsJsonObject("pens");
        assertEquals("forbidden", out.getAsJsonObject("b0").get("error").getAsString(), out.toString());
    }

    @Test
    void aHistoriansOwnFailureIsSentPlainlyAndTheModulesOwnRefusalsAsTheyAre() {
        JsonObject raw = HistoryRequests.errorOf(new RuntimeException("ERROR: relation sqlth_partitions on db01 does not exist"));
        assertEquals("error", raw.get("error").getAsString());
        assertFalse(raw.get("message").getAsString().contains("db01"), raw.toString());
        assertTrue(raw.get("message").getAsString().contains("reference"), raw.toString());
        assertEquals("The time range is not valid.",
            HistoryRequests.errorOf(new Errors.Invalid("The time range is not valid.")).get("message").getAsString());
        // (A platform's own refusal is logged, never sent as it is.)
        JsonObject platform = HistoryRequests.errorOf(new IllegalArgumentException("Bad path: db01.sqlth_te"));
        assertFalse(platform.get("message").getAsString().contains("db01"), platform.toString());
        assertTrue(platform.get("message").getAsString().contains("reference"), platform.toString());
        assertEquals("busy", HistoryRequests.errorOf(new HistoryService.Busy("not answering")).get("error").getAsString());
    }

    // ----- each pen checked right before it goes out -----

    /** Bars of two pens on a one-place queue: b0 read first, b1's check still waiting when the configuration changes. */
    private CompletableFuture<JsonObject> barsWithTheSecondPenStillChecking(CountDownLatch secondWaits, String unit) {
        historianOf.put("[default]Line1/Flow0", "Timescale");
        historianWait.put("[default]Line1/Flow1", secondWaits);
        Timed r = requests(new ReadQueue(pool, 1), 10_000);
        return r.bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, unit, "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, unit, "sum")));
    }

    private void untilRead(int n) throws InterruptedException {
        long until = System.currentTimeMillis() + 5_000;
        while (historian.reads.get() + historian.counts.get() < n && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
        Thread.sleep(100);
    }

    @Test
    void aBarPenWhoseHistorianIsNoLongerAllowedWhenTheAnswerIsPutTogetherIsNotSent() throws Exception {
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 7));
        CountDownLatch second = new CountDownLatch(1);
        var answer = barsWithTheSecondPenStillChecking(second, "hour");
        untilRead(1);
        // (b0's data came from Timescale, no longer allowed; b1's from Core, still allowed.)
        rules.set(rules(List.of(), List.of("Core"), 7));
        second.countDown();
        JsonObject out = answer.get(10, TimeUnit.SECONDS).getAsJsonObject("pens");
        assertEquals("forbidden", out.getAsJsonObject("b0").get("error").getAsString(), out.toString());
        assertFalse(out.getAsJsonObject("b0").has("t"), out.toString());
        assertFalse(out.getAsJsonObject("b1").has("error"), out.toString());
    }

    @Test
    void aBarPenWhoseWholePeriodsNoLongerFitTheRangeWhenTheAnswerIsPutTogetherIsNotSent() throws Exception {
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 7));
        CountDownLatch second = new CountDownLatch(1);
        // (Week bars over an hour: a whole week is read, within the seven days allowed.)
        var answer = barsWithTheSecondPenStillChecking(second, "week");
        untilRead(1);
        // (Two days now: the hour still fits, the week read for b0 does not.)
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 2));
        second.countDown();
        JsonObject out = answer.get(10, TimeUnit.SECONDS).getAsJsonObject("pens");
        assertTrue(out.getAsJsonObject("b0").has("error"), out.toString());
        assertTrue(out.getAsJsonObject("b0").get("message").getAsString().contains("2 days"), out.toString());
        assertTrue(out.getAsJsonObject("b1").has("error"), out.toString());
    }

    @Test
    void aHistoryPenWhoseHistorianIsNoLongerAllowedWhenTheReadEndsIsNotSent() throws Exception {
        rules.set(rules(List.of(), List.of("Core"), 7));
        historian.hold = new CountDownLatch(1);
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(1));
        Thread.sleep(100);
        rules.set(rules(List.of(), List.of("Timescale"), 7));
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertEquals("forbidden", sent.get("p0").get("error").getAsString());
    }

    @Test
    void aTagWhoseHistorianWasNotReadIsRefusedOnceHistoriansAreNamed() {
        ReadAuthorization.Allowed unread = new ReadAuthorization.Allowed(new TagRef("default", List.of("Line1", "Flow")), null, Clearance.NONE);
        ReadAuthorization.stillAllowed(rules(List.of(), 7), unread);
        assertThrows(SecurityException.class, () -> ReadAuthorization.stillAllowed(rules(List.of(), List.of("Core"), 7), unread));
        assertThrows(SecurityException.class, () -> ReadAuthorization.stillAllowed(rules(List.of("[default]Line2"), 7), unread));
    }

    @Test
    void theHistoriansOfManyTagsAreReadTogetherAndEachChecked() throws Exception {
        historianOf.put("[default]Line1/Flow1", "Timescale");
        Rules core = rules(List.of(), List.of("Core"), 7);
        var ok = ReadAuthorization.allowedTags(access, core, List.of("[default]Line1/Flow0"), Long.MAX_VALUE);
        assertEquals("Core", ok.get(0).historian());
        assertThrows(SecurityException.class, () -> ReadAuthorization.allowedTags(access, core,
            List.of("[default]Line1/Flow0", "[default]Line1/Flow1"), Long.MAX_VALUE));
    }

    // ----- a read stays pinned to the historian it was allowed on -----

    /** Until a platform read is under way (held by {@code historian.hold}). */
    private void untilRunning() throws InterruptedException {
        long until = System.currentTimeMillis() + 5_000;
        while (historian.running.get() == 0 && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
    }

    @Test
    void aHistoryPenWhoseTagMovesToAnotherHistorianWhileItIsReadIsNotSent() throws Exception {
        // (Both historians allowed: the data may have come from either, so it is not sent.)
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 7));
        historian.hold = new CountDownLatch(1);
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(1));
        untilRunning();
        historianOf.put("[default]Line1/Flow0", "Timescale");
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        JsonObject p0 = sent.get("p0");
        assertEquals("error", p0.get("error").getAsString(), p0.toString());
        assertTrue(p0.get("message").getAsString().contains("changed while it was read"), p0.toString());
        assertFalse(p0.has("t"), p0.toString());
        // (Read again: from the historian it is on now.)
        requests(3, 10_000).history(access, "", 2, "", START, NOW, 5000, 100, pens(1)).get(10, TimeUnit.SECONDS);
        assertTrue(sent.get("p0").has("t"), sent.get("p0").toString());
    }

    @Test
    void aBarPenWhoseTagMovesToAnotherHistorianWhileItIsReadIsNotSent() throws Exception {
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 7));
        historian.hold = new CountDownLatch(1);
        var answer = requests(3, 10_000).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum")));
        untilRunning();
        historianOf.put("[default]Line1/Flow0", "Timescale");
        historian.hold.countDown();
        JsonObject b0 = answer.get(10, TimeUnit.SECONDS).getAsJsonObject("pens").getAsJsonObject("b0");
        assertTrue(b0.get("message").getAsString().contains("changed while it was read"), b0.toString());
        assertFalse(b0.has("t"), b0.toString());
    }

    @Test
    void aReadIsPinnedToTheHistorianItWasAllowedOn() {
        TagRef t = new TagRef("default", List.of("Line1", "Flow"));
        ReadAuthorization.Allowed core = new ReadAuthorization.Allowed(t, "Core", Clearance.NONE);
        assertEquals(core, ReadAuthorization.pinned(core, new ReadAuthorization.Allowed(t, "core", Clearance.NONE)));
        assertThrows(ReadAuthorization.Moved.class,
            () -> ReadAuthorization.pinned(core, new ReadAuthorization.Allowed(t, "Timescale", Clearance.NONE)));
        // (Not read before, none being named: it stays unread, so the final check refuses it once they are.)
        ReadAuthorization.Allowed unread = new ReadAuthorization.Allowed(t, null, Clearance.NONE);
        assertEquals(unread, ReadAuthorization.pinned(unread, new ReadAuthorization.Allowed(t, "Core", Clearance.NONE)));
    }

    @Test
    void aTagTheSessionMayNotReadGetsNoHistoryNoBarsAndIsNeverRead() throws Exception {
        denied.add("[default]line1/flow0");
        requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(2)).get(10, TimeUnit.SECONDS);
        JsonObject p0 = sent.get("p0");
        assertEquals("forbidden", p0.get("error").getAsString(), p0.toString());
        assertTrue(p0.get("message").getAsString().contains("security levels"), p0.toString());
        assertFalse(p0.has("t"), p0.toString());
        assertTrue(sent.get("p1").has("t"), sent.get("p1").toString());
        int reads = historian.reads.get() + historian.counts.get();
        JsonObject bars = requests(3, 10_000).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"))).get(10, TimeUnit.SECONDS);
        JsonObject b0 = bars.getAsJsonObject("pens").getAsJsonObject("b0");
        assertEquals("forbidden", b0.get("error").getAsString(), b0.toString());
        assertFalse(b0.has("t"), b0.toString());
        // (Only the readable pen was read.)
        assertEquals(reads, historian.reads.get() + historian.counts.get());
    }

    @Test
    void aPenWhoseTagIsRefusedOrWhoseSessionsLevelsChangeWhileItIsReadIsNotSent() throws Exception {
        historian.hold = new CountDownLatch(1);
        var answer = requests(3, 10_000).history(access, "", 1, "", START, NOW, 5000, 100, pens(1));
        untilRunning();
        denied.add("[default]line1/flow0");
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertEquals("forbidden", sent.get("p0").get("error").getAsString(), sent.get("p0").toString());
        assertFalse(sent.get("p0").has("t"));

        // The session loses the role while the read runs: the pass after it is read under the
        // levels then, which may not read the tag.
        denied.clear();
        sent.clear();
        deniedTo.put(ENGINEER, java.util.Set.of("[default]line1/flow0"));
        historian.hold = new CountDownLatch(1);
        answer = requests(3, 10_000).history(access, "", 2, "", START, NOW, 5000, 100, pens(1));
        untilRunning();
        levels.set(ENGINEER);
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertEquals("forbidden", sent.get("p0").get("error").getAsString(), sent.get("p0").toString());
        assertTrue(sent.get("p0").get("message").getAsString().contains("security levels"), sent.get("p0").toString());
        assertFalse(sent.get("p0").has("t"));
        assertEquals(ENGINEER, permissionReads.get(permissionReads.size() - 1));

        // Levels that changed but still read the tag: it goes out, checked under the levels it is sent under.
        deniedTo.clear();
        levels.set(OPERATOR);
        sent.clear();
        historian.hold = new CountDownLatch(1);
        answer = requests(3, 10_000).history(access, "", 3, "", START, NOW, 5000, 100, pens(1));
        untilRunning();
        levels.set(ENGINEER);
        historian.hold.countDown();
        answer.get(10, TimeUnit.SECONDS);
        assertTrue(sent.get("p0").has("t"), sent.get("p0").toString());
    }

    // ----- a bars answer waits for all its pens: their tags read again once they are in -----

    @Test
    void aBarPenWhoseReadPermissionsAreTightenedWhileAnotherPenIsSlowIsNotSent() throws Exception {
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 7));
        CountDownLatch second = new CountDownLatch(1);
        var answer = barsWithTheSecondPenStillChecking(second, "hour");
        untilRead(1);
        // (b0 is read and checked; an admin tightens its Read Permissions while b1 is still out.)
        denied.add("[default]line1/flow0");
        second.countDown();
        JsonObject out = answer.get(10, TimeUnit.SECONDS).getAsJsonObject("pens");
        assertEquals("forbidden", out.getAsJsonObject("b0").get("error").getAsString(), out.toString());
        assertTrue(out.getAsJsonObject("b0").get("message").getAsString().contains("security levels"), out.toString());
        assertFalse(out.getAsJsonObject("b0").has("t"), out.toString());
        assertTrue(out.getAsJsonObject("b1").has("t"), out.toString());
        // (Read in one pass for both pens, under the session's levels then.)
        assertEquals(OPERATOR, permissionReads.get(permissionReads.size() - 1));
    }

    @Test
    void aBarsAnswersLastPassIsReadAgainUnderLevelsThatChangedWhileItWasPending() throws Exception {
        rules.set(rules(List.of(), List.of("Core", "Timescale"), 7));
        permissionsWait = new CompletableFuture<>();
        deniedTo.put(ENGINEER, java.util.Set.of("[default]line1/flow0"));
        var answer = requests(3, 10_000).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, "hour", "sum")));
        long until = System.currentTimeMillis() + 5_000;
        while (permissionReads.stream().filter(c -> c == OPERATOR).count() < 5 && System.currentTimeMillis() < until) {
            Thread.sleep(10);
        }
        // (Both pens read and checked under OPERATOR; the last pass, also under OPERATOR, is pending.)
        Thread.sleep(100);
        assertFalse(answer.isDone());
        levels.set(ENGINEER);
        permissionsWait.complete(null);
        JsonObject out = answer.get(10, TimeUnit.SECONDS).getAsJsonObject("pens");
        // (Read again under ENGINEER, which may not read Flow0.)
        assertEquals(ENGINEER, permissionReads.get(permissionReads.size() - 1));
        assertEquals("forbidden", out.getAsJsonObject("b0").get("error").getAsString(), out.toString());
        assertTrue(out.getAsJsonObject("b1").has("t"), out.toString());
    }

    @Test
    void aBarsAnswerWhoseLastPassDoesNotAnswerInTimeSendsNoData() throws Exception {
        permissionsWait = new CompletableFuture<>();
        long before = System.currentTimeMillis();
        JsonObject out = requests(3, 10_000).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, "hour", "sum"))).get(15, TimeUnit.SECONDS)
            .getAsJsonObject("pens");
        assertTrue(System.currentTimeMillis() - before >= ReadAuthorization.CHECK_MS - 100);
        for (String k : List.of("b0", "b1")) {
            assertEquals("timeout", out.getAsJsonObject(k).get("error").getAsString(), out.toString());
            assertFalse(out.getAsJsonObject(k).has("t"), out.toString());
        }
    }

    @Test
    void aBarsAnswersLastPassEndsByTheRequestsOwnDeadlineAndItsDataAnswersAsTimedOut() throws Exception {
        // (A request of 1.5 s whose pens are read at once: its last pass never answers.)
        permissionsWait = new CompletableFuture<>();
        long before = System.currentTimeMillis();
        JsonObject out = requests(3, 1_500).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, "hour", "sum"))).get(15, TimeUnit.SECONDS)
            .getAsJsonObject("pens");
        long took = System.currentTimeMillis() - before;
        assertTrue(took < ReadAuthorization.CHECK_MS - 1_000, "answered by its own deadline, not 5 s past it: " + took);
        for (String k : List.of("b0", "b1")) {
            assertEquals("timeout", out.getAsJsonObject(k).get("error").getAsString(), out.toString());
            assertFalse(out.getAsJsonObject(k).has("t"), out.toString());
        }
    }

    @Test
    void aBarsAnswerWhosePenTimedOutAtTheDeadlineGetsNoFreshTimeForItsLastPass() throws Exception {
        // (b1's read holds past the deadline; b0 is read at once. At the deadline b1 answers as timed
        // out and the last pass, for b0, has no time left: b0 is not sent either.)
        historian.hold = new CountDownLatch(1);
        historian.holdOnly = "Flow1";
        long before = System.currentTimeMillis();
        JsonObject out = requests(3, 1_500).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("b0", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("b1", "[default]Line1/Flow1", 1, "hour", "sum"))).get(15, TimeUnit.SECONDS)
            .getAsJsonObject("pens");
        assertTrue(System.currentTimeMillis() - before < ReadAuthorization.CHECK_MS - 1_000);
        for (String k : List.of("b0", "b1")) {
            assertEquals("timeout", out.getAsJsonObject(k).get("error").getAsString(), out.toString());
            assertFalse(out.getAsJsonObject(k).has("t"), out.toString());
        }
    }

    @Test
    void theLastCheckRefusesATagFoundReadableUnderOtherSecurityLevels() {
        TagRef t = new TagRef("default", List.of("Line1", "Flow"));
        ReadAuthorization.stillAllowed(rules(List.of(), 7).under(OPERATOR), new ReadAuthorization.Allowed(t, null, OPERATOR));
        assertThrows(SecurityException.class, () -> ReadAuthorization.stillAllowed(rules(List.of(), 7).under(ENGINEER),
            new ReadAuthorization.Allowed(t, null, OPERATOR)));
    }

    @Test
    void aRequestEndsAtTheDeadlineStampedWhenItArrivedNotAFullTimeAfterItReachesTheQueue() throws Exception {
        historian.hold = new CountDownLatch(1);
        HistoryRequests r = requests(3, 120_000).r();
        // (It arrived 119.7 s ago: waiting for the session's queue took its time already.)
        long arrivedDeadline = System.currentTimeMillis() + 300;
        long before = System.nanoTime();
        JsonObject out = r.history(access, "", 1, "", START, NOW, 5000, 100, pens(1), arrivedDeadline)
            .get(5, TimeUnit.SECONDS);
        assertTrue(System.nanoTime() - before < TimeUnit.SECONDS.toNanos(3), "answered at its own deadline");
        assertEquals(1, out.get("timedOut").getAsInt());
        assertEquals("timeout", sent.get("p0").get("error").getAsString());
        // (A queued read whose deadline passed before its turn is never read.)
        java.util.concurrent.atomic.AtomicInteger read = new java.util.concurrent.atomic.AtomicInteger();
        var page = r.queued(access, System.currentTimeMillis() - 1, (cancelled, deadline) -> {
            read.incrementAndGet();
            return new JsonObject();
        });
        assertThrows(java.util.concurrent.ExecutionException.class, () -> page.get(5, TimeUnit.SECONDS));
        assertEquals(0, read.get());
    }

    @Test
    void aTextTagsBarsCountItsValuesAndRefuseNumbersWithWhy() throws Exception {
        textTags.add("[default]Line1/Flow0");
        JsonObject out = requests(3, 10_000).bars(access, "", 0, "", START, NOW, "Europe/Brussels", List.of(
            new HistoryRequests.BarPen("sum", "[default]Line1/Flow0", 1, "hour", "sum"),
            new HistoryRequests.BarPen("count", "[default]Line1/Flow0", 1, "hour", "count"))).get(10, TimeUnit.SECONDS)
            .getAsJsonObject("pens");
        JsonObject sum = out.getAsJsonObject("sum");
        assertEquals("bars", sum.get("error").getAsString(), sum.toString());
        assertTrue(sum.get("message").getAsString().contains("Count"), sum.toString());
        assertTrue(out.getAsJsonObject("count").has("t"), out.toString());
    }
}
