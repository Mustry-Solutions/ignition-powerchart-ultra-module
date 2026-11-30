package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualityCode;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Access;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/** An export page by page: every point once, in order, within the budget, checked on every page. */
class ExportPagerTest {

    private static final long DAY = 86_400_000L;
    private static final long START = 1_700_000_000_000L;

    private final AtomicReference<Rules> rules = new AtomicReference<>(rules(1_000_000));

    private static Rules rules(long budget) {
        return new Rules(new PathRules(List.of(), List.of()), 400 * DAY, 400, 20, budget);
    }

    /** The tags' historian as the tags say now. */
    private final AtomicReference<String> historian = new AtomicReference<>("Core");

    private final Access access = new Access() {
        @Override
        public java.util.concurrent.CompletableFuture<java.util.Map<String, String>> unreadable(java.util.List<TagRef> tags, Clearance clearance) {
            return java.util.concurrent.CompletableFuture.completedFuture(java.util.Map.of());
        }

        @Override
        public Rules rules() {
            return rules.get();
        }

        @Override
        public String historian(TagRef tag, long deadline) {
            return historian.get();
        }

        @Override
        public boolean discrete(TagRef tag, long deadline) {
            return false;
        }

        @Override
        public long gapAfter(TagRef tag, long deadline) {
            return 0;
        }
    };

    /** Every point of pen 0, page by page, as the browser asks for them. */
    private static List<Long> exportAll(ExportPager x, String token, Access access, TestHistorian h) throws Exception {
        List<Long> times = new ArrayList<>();
        for (int page = 0; page < 1000; page++) {
            JsonObject o = x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
            JsonArray t = o.getAsJsonArray("t");
            for (int i = 0; i < t.size(); i++) {
                times.add(t.get(i).getAsLong());
            }
            if (o.get("done").getAsBoolean()) {
                return times;
            }
        }
        throw new AssertionError("The export never ended.");
    }

    private static String start(ExportPager x, Access access, long end) throws Exception {
        return x.start(access, List.of("[default]Line1/Flow"), START, end, Long.MAX_VALUE).get("token").getAsString();
    }

    @Test
    void pointsOnOneTimestampAcrossAPageAreEachSentOnce() throws Exception {
        TestHistorian h = new TestHistorian();
        // 30,000 points on one timestamp in the middle, more on either side.
        for (int i = 0; i < 5_000; i++) {
            h.points.add(new TestHistorian.Point(START + i, 1, 192));
        }
        for (int i = 0; i < 30_000; i++) {
            h.points.add(new TestHistorian.Point(START + 10_000, 2, 192));
        }
        for (int i = 0; i < 5_000; i++) {
            h.points.add(new TestHistorian.Point(START + 20_000 + i, 3, 192));
        }
        ExportPager x = new ExportPager();
        List<Long> times = exportAll(x, start(x, access, START + DAY), access, h);
        assertEquals(h.points.size(), times.size());
        for (int i = 1; i < times.size(); i++) {
            assertTrue(times.get(i) >= times.get(i - 1));
        }
    }

    @Test
    void anUncountedHistorianIsExportedWholeByWindows() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + 2 * DAY, 2_000);
        h.counting = false;
        ExportPager x = new ExportPager();
        List<Long> times = exportAll(x, start(x, access, START + 2 * DAY), access, h);
        assertEquals(h.points.size(), times.size());
    }

    @Test
    void aCountedExportCountsNearItsCursorNotTheWholeRestForEveryPage() throws Exception {
        // A year at one point a minute: about 26 pages. Each starts from the last page's span.
        TestHistorian h = new TestHistorian().every(START, START + 365 * DAY, 60_000);
        ExportPager x = new ExportPager();
        List<Long> times = exportAll(x, start(x, access, START + 365 * DAY), access, h);
        assertEquals(h.points.size(), times.size());
        int pages = h.reads.get();
        assertTrue(h.counts.get() < pages * 6, h.counts.get() + " counts for " + pages + " pages");
    }

    @Test
    void theBudgetInForceNowEndsAnExportThatGoesPastIt() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + 30 * DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + 30 * DAY);
        x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
        rules.set(rules(1_000));
        Errors.Invalid e = assertThrows(Errors.Invalid.class,
            () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertTrue(e.getMessage().contains("More than 1000 points"), e.getMessage());
        assertEquals(0, x.size());
    }

    @Test
    void aLimitLoweredWhileAPageIsReadChargesThatPageAndTheAnswerSaysTheLimit() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        // (The configuration changes while the page's points are read: the limit goes down to 1,000.)
        h.fails = p -> {
            if (p.getReturnSize() < 0) {
                rules.set(rules(1_000));
            }
            return false;
        };
        Errors.Invalid e = assertThrows(Errors.Invalid.class,
            () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertTrue(e.getMessage().contains("More than 1000 points"), e.getMessage());
        assertEquals(0, x.size());
        // A page within the limit says the limit it was charged against.
        h.fails = p -> false;
        rules.set(rules(5_000));
        String next = start(x, access, START + DAY);
        rules.set(rules(2_000));
        JsonObject o = x.page(next, 0, access, c -> new HistoryService(h.manager(), c));
        assertEquals(2_000, o.get("maxPoints").getAsLong());
    }

    @Test
    void theLimitCountsEachTagNotTheInputsTogether() throws Exception {
        // Two hidden inputs of one calculated pen, 800 points each, with a limit of 1,000: the
        // file has 800 rows, so the reads are not refused (the browser counts the file itself).
        rules.set(rules(1_000));
        TestHistorian h = new TestHistorian().every(START, START + 800 * 60_000L - 1, 60_000);
        ExportPager x = new ExportPager();
        String token = x.start(access, List.of("[default]Line1/Flow", "[default]Line1/Level"), START, START + DAY, Long.MAX_VALUE)
            .get("token").getAsString();
        int points = 0;
        for (int pen = 0; pen < 2; pen++) {
            for (boolean done = false; !done; ) {
                JsonObject o = x.page(token, pen, access, c -> new HistoryService(h.manager(), c));
                points += o.getAsJsonArray("t").size();
                done = o.get("done").getAsBoolean();
            }
        }
        assertEquals(1_600, points);
    }

    @Test
    void oneTagPastTheLimitEndsTheExportAndSaysWhich() throws Exception {
        rules.set(rules(1_000));
        TestHistorian h = new TestHistorian().every(START, START + 2_000 * 60_000L, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY * 2);
        Errors.Invalid e = assertThrows(Errors.Invalid.class, () -> exportAll(x, token, access, h));
        assertTrue(e.getMessage().startsWith("More than 1000 points stored for [default]Line1/Flow"), e.getMessage());
        assertEquals(0, x.size());
    }

    @Test
    void aTagTheConfigurationNoLongerAllowsEndsTheExport() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        rules.set(new Rules(new PathRules(List.of("[default]Line2"), List.of()), 400 * DAY, 400, 20, 1_000_000));
        assertThrows(SecurityException.class, () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertThrows(Errors.Invalid.class,
            () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
    }

    @Test
    void atMostTwoExportsAreKept() throws Exception {
        ExportPager x = new ExportPager();
        start(x, access, START + DAY);
        start(x, access, START + DAY);
        start(x, access, START + DAY);
        assertEquals(2, x.size());
    }

    @Test
    void manyPointsAtOneTimestampAreSentOnceAndNoPageKeepsMoreThanAPage() throws Exception {
        TestHistorian h = new TestHistorian();
        // 100,000 batch records at one timestamp: five pages of them.
        for (int i = 0; i < 100_000; i++) {
            h.points.add(new TestHistorian.Point(START + 10_000, i, 192));
        }
        h.points.add(new TestHistorian.Point(START + 20_000, -1, 192));
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        List<Double> values = new ArrayList<>();
        int largest = 0;
        for (boolean done = false; !done;) {
            JsonObject o = x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
            JsonArray v = o.getAsJsonArray("v");
            largest = Math.max(largest, v.size());
            v.forEach(e -> values.add(e.getAsDouble()));
            done = o.get("done").getAsBoolean();
        }
        assertEquals(h.points.size(), values.size());
        assertEquals(h.points.size(), new java.util.HashSet<>(values).size(), "each point once");
        assertTrue(largest <= ExportPager.PAGE, "a page of " + largest);
    }

    @Test
    void readingTheSamePointsAgainAndAgainCountsTowardsTheExportsWork() throws Exception {
        TestHistorian h = new TestHistorian();
        for (int i = 0; i < 60_000; i++) {
            h.points.add(new TestHistorian.Point(START + 10_000, i, 192));
        }
        // (Each page reads the timestamp from its first point: 60,000 rows for the first page, 60,000
        // again for the second.)
        ExportPager x = new ExportPager(System::currentTimeMillis, 100_000);
        String token = start(x, access, START + DAY);
        Errors.Invalid e = assertThrows(Errors.Invalid.class, () -> exportAll(x, token, access, h));
        assertTrue(e.getMessage().contains("too many points share one timestamp"), e.getMessage());
        assertEquals(0, x.size());
    }

    @Test
    void aPageOfLongTextValuesEndsByItsTextAndEveryPointGoesOutOnce() throws Exception {
        // (Budgets scaled down: a page of 64 KiB of text, values of 1 KiB.)
        long pageBytes = 64 * 1024;
        TestHistorian h = new TestHistorian().every(START, START + 3_000 * 1_000L - 1, 1_000);
        String text = "x".repeat(1024);
        h.valueOf = p -> text;
        ExportPager x = new ExportPager(System::currentTimeMillis, ExportPager.MAX_WORK, pageBytes, ExportPager.MAX_BYTES);
        String token = start(x, access, START + DAY);
        List<Long> times = new ArrayList<>();
        int pages = 0;
        while (true) {
            JsonObject o = x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
            JsonArray v = o.getAsJsonArray("v");
            long bytes = 0;
            for (int i = 0; i < v.size(); i++) {
                bytes += v.get(i).getAsString().length();
                // (Whole: only a chart is sent long text cut, see Series.MAX_CHART_TEXT.)
                assertEquals(text, v.get(i).getAsString());
                times.add(o.getAsJsonArray("t").get(i).getAsLong());
            }
            // (A page ends once its text reaches the page's budget: one value past it at most.)
            assertTrue(bytes <= pageBytes + text.length(), "page " + pages + ": " + bytes);
            pages++;
            if (o.get("done").getAsBoolean()) {
                break;
            }
        }
        assertEquals(3_000, times.size());
        assertEquals(3_000, new java.util.HashSet<>(times).size(), "each once");
        for (int i = 1; i < times.size(); i++) {
            assertTrue(times.get(i) > times.get(i - 1));
        }
        assertTrue(pages >= 3_000 / 64, "ended by its text, not its points: " + pages);
    }

    @Test
    void anExportWhoseValuesComeToMoreTextThanItMayHoldIsRefusedNamingTheRange() throws Exception {
        // (Budgets scaled down: 1 MiB of text for the export; 2,000 values of 1 KiB, far fewer
        // points than the point budgets.)
        TestHistorian h = new TestHistorian().every(START, START + 2_000 * 1_000L - 1, 1_000);
        String text = "y".repeat(1024);
        h.valueOf = p -> text;
        ExportPager x = new ExportPager(System::currentTimeMillis, ExportPager.MAX_WORK, 256 * 1024, 1024 * 1024);
        String token = start(x, access, START + DAY);
        Errors.Invalid e = assertThrows(Errors.Invalid.class, () -> exportAll(x, token, access, h));
        assertTrue(e.getMessage().contains("more than 1 MiB of text"), e.getMessage());
        assertTrue(e.getMessage().contains(java.time.Instant.ofEpochMilli(START) + " to "
            + java.time.Instant.ofEpochMilli(START + DAY)), e.getMessage());
        assertEquals(0, x.size(), "the export is dropped");
        assertEquals("512 MiB", ExportPager.mib(ExportPager.MAX_BYTES));
        assertEquals("8 MiB", ExportPager.mib(ExportPager.PAGE_BYTES));
    }

    @Test
    void aValueCountsTowardsTheTextBudgetsByItsText() {
        assertEquals(ExportPager.NUMBER_SIZE, ExportPager.textSize(12.5));
        assertEquals(ExportPager.NUMBER_SIZE, ExportPager.textSize(null));
        assertEquals(ExportPager.NUMBER_SIZE, ExportPager.textSize("Auto"));
        assertEquals(4096, ExportPager.textSize("z".repeat(4096)));
        // (A writer charges each value before it keeps it: none that would take the page past its room.)
        QualityCode[] good = {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good};
        Series out = new Series(Series.Mode.RAW, Series.Text.WHOLE);
        ExportPager.ExportWriter w = new ExportPager.ExportWriter(out, 0, 0, ExportPager.PAGE, 100, 1000);
        w.write(new Object[] {"p", "w".repeat(80), 192, new java.util.Date(5)}, good);
        w.write(new Object[] {"p", "w".repeat(30), 192, new java.util.Date(6)}, good);
        w.write(new Object[] {"p", "w", 192, new java.util.Date(7)}, good);
        assertEquals(1, out.size());
        assertEquals(80, w.kept);
        assertTrue(w.limited);
        assertEquals(-1, w.tooLarge);
        assertEquals(3, w.rows);
        // (A value longer than a whole page: never kept, said how long.)
        Series none = new Series(Series.Mode.RAW, Series.Text.WHOLE);
        ExportPager.ExportWriter big = new ExportPager.ExportWriter(none, 0, 0, ExportPager.PAGE, 1000, 1000);
        big.write(new Object[] {"p", "w".repeat(1001), 192, new java.util.Date(5)}, good);
        assertEquals(0, none.size());
        assertEquals(1001, big.tooLarge);
        assertEquals(5, big.tooLargeAt);
    }

    @Test
    void aValueLongerThanAPageIsRefusedNamingTheRange() throws Exception {
        // (A page of 256 KiB; one value of 300 KiB among short ones.)
        TestHistorian h = new TestHistorian().every(START, START + 99_000, 1_000);
        String huge = "h".repeat(300 * 1024);
        h.valueOf = p -> p.t() == START + 50_000 ? huge : "ok";
        ExportPager x = new ExportPager(System::currentTimeMillis, ExportPager.MAX_WORK, 256 * 1024, ExportPager.MAX_BYTES);
        String token = start(x, access, START + DAY);
        Errors.Invalid e = assertThrows(Errors.Invalid.class, () -> exportAll(x, token, access, h));
        assertTrue(e.getMessage().contains(java.time.Instant.ofEpochMilli(START + 50_000) + " is " + huge.length()
            + " characters of text, more than one export page holds (256 KiB)"), e.getMessage());
        assertTrue(e.getMessage().contains(java.time.Instant.ofEpochMilli(START) + " to "
            + java.time.Instant.ofEpochMilli(START + DAY)), e.getMessage());
        assertEquals(0, x.size(), "the export is dropped");
    }

    @Test
    void theFirstPagesEarlierValueIsChargedToItsPage() throws Exception {
        // (A page of 256 KiB: the earlier value takes 200 KiB of it, each value in the range 100 KiB.)
        TestHistorian h = new TestHistorian().every(START - 5_000, START + 9_000, 1_000);
        String before = "b".repeat(200 * 1024);
        String inRange = "r".repeat(100 * 1024);
        h.valueOf = p -> p.t() < START ? before : inRange;
        long pageBytes = 256 * 1024;
        ExportPager x = new ExportPager(System::currentTimeMillis, ExportPager.MAX_WORK, pageBytes, ExportPager.MAX_BYTES);
        String token = start(x, access, START + DAY);
        List<Long> times = new ArrayList<>();
        int pages = 0;
        while (true) {
            JsonObject o = x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
            long bytes = 0;
            if (o.has("prior")) {
                assertEquals(0, pages, "the first page only");
                assertEquals(before, o.getAsJsonObject("prior").getAsJsonArray("v").get(0).getAsString());
                bytes += before.length();
            }
            JsonArray v = o.getAsJsonArray("v");
            for (int i = 0; i < v.size(); i++) {
                bytes += v.get(i).getAsString().length();
                times.add(o.getAsJsonArray("t").get(i).getAsLong());
            }
            assertTrue(bytes <= pageBytes, "page " + pages + ": " + bytes);
            pages++;
            if (o.get("done").getAsBoolean()) {
                break;
            }
        }
        // (The first page carried the earlier value alone; every value in the range went out once.)
        assertEquals(10, times.size());
        assertEquals(10, new java.util.HashSet<>(times).size());
        assertEquals(START, times.get(0));
    }

    @Test
    void anExportPageReadsThroughThePointsSentBeforeWithoutKeepingThem() {
        Series out = new Series(Series.Mode.RAW);
        ExportPager.ExportWriter w = new ExportPager.ExportWriter(out, 5, 15_000, ExportPager.PAGE);
        QualityCode[] good = {QualityCode.Good, QualityCode.Good, QualityCode.Good, QualityCode.Good};
        for (int i = 0; i < 40_000; i++) {
            w.write(new Object[] {"p", (double) i, 192, new java.util.Date(5)}, good);
        }
        assertEquals(ExportPager.PAGE, out.size());
        assertEquals(15_000.0, ((Number) out.value(0)).doubleValue());
        assertTrue(w.limited);
        assertEquals(40_000, w.rows);
    }

    @Test
    void anExportStartsWithItsPensHistoriansReadTogetherAndTheRulesInForceAfterThat() throws Exception {
        java.util.concurrent.atomic.AtomicInteger batches = new java.util.concurrent.atomic.AtomicInteger();
        Rules core = new Rules(new PathRules(List.of(), List.of("Core")), 400 * DAY, 400, 20, 1_000_000);
        rules.set(core);
        Access batched = new Access() {
            @Override
            public java.util.concurrent.CompletableFuture<java.util.Map<String, String>> unreadable(java.util.List<TagRef> tags, Clearance clearance) {
                return java.util.concurrent.CompletableFuture.completedFuture(java.util.Map.of());
            }

            @Override
            public Rules rules() {
                return rules.get();
            }

            @Override
            public String historian(TagRef tag, long deadline) {
                throw new AssertionError("read one by one");
            }

            @Override
            public java.util.Map<String, String> historians(List<TagRef> tags, long deadline) {
                batches.incrementAndGet();
                java.util.Map<String, String> out = new java.util.HashMap<>();
                tags.forEach(t -> out.put(t.full().toLowerCase(java.util.Locale.ROOT), "Core"));
                return out;
            }

            @Override
            public boolean discrete(TagRef tag, long deadline) {
                return false;
            }

            @Override
            public long gapAfter(TagRef tag, long deadline) {
                return 0;
            }
        };
        ExportPager x = new ExportPager();
        x.start(batched, List.of("[default]Line1/Flow", "[default]Line1/Level", "[default]Line1/Speed"), START,
            START + DAY, Long.MAX_VALUE);
        assertEquals(1, batches.get());
        // (The allowed historians change while the tags are read: no export starts.)
        Access changing = new Access() {
            @Override
            public java.util.concurrent.CompletableFuture<java.util.Map<String, String>> unreadable(java.util.List<TagRef> tags, Clearance clearance) {
                return java.util.concurrent.CompletableFuture.completedFuture(java.util.Map.of());
            }

            @Override
            public Rules rules() {
                return rules.get();
            }

            @Override
            public String historian(TagRef tag, long deadline) {
                return "Core";
            }

            @Override
            public java.util.Map<String, String> historians(List<TagRef> tags, long deadline) throws Exception {
                java.util.Map<String, String> out = Access.super.historians(tags, deadline);
                rules.set(new Rules(new PathRules(List.of(), List.of("Timescale")), 400 * DAY, 400, 20, 1_000_000));
                return out;
            }

            @Override
            public boolean discrete(TagRef tag, long deadline) {
                return false;
            }

            @Override
            public long gapAfter(TagRef tag, long deadline) {
                return 0;
            }
        };
        assertThrows(SecurityException.class, () -> x.start(changing, List.of("[default]Line1/Flow"), START, START + DAY,
            Long.MAX_VALUE));
        // (Past its deadline: no export starts either.)
        rules.set(core);
        assertThrows(HistoryService.TimedOut.class, () -> x.start(batched, List.of("[default]Line1/Flow"), START,
            START + DAY, 0));
    }

    @Test
    void aPageThatFailedCountsNothingAndIsReadAgainWithItsEarlierValue() throws Exception {
        // (A day a minute apart, 1,441 points, and the value before it: the budget is exactly that.)
        rules.set(rules(1_441));
        TestHistorian h = new TestHistorian().every(START - 600_000, START + DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        // (The read of the value before the range fails: the page is not sent.)
        h.fails = p -> p.getEndDate().getTime() < START;
        assertThrows(Exception.class, () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        h.fails = p -> false;
        JsonObject o = x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
        assertEquals(1_441, o.getAsJsonArray("t").size(), "counted once, within the budget");
        assertTrue(o.has("prior"), "the value before the range goes with the page read again");
        assertEquals(START - 60_000, o.getAsJsonObject("prior").getAsJsonArray("t").get(0).getAsLong());
        assertTrue(o.get("done").getAsBoolean());
    }

    @Test
    void aSecondPageOfAPenWhileOneIsReadIsRefusedAtOnce() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        h.hold = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CompletableFuture<JsonObject> first = java.util.concurrent.CompletableFuture.supplyAsync(() -> {
            try {
                return x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
            } catch (Exception e) {
                throw new java.util.concurrent.CompletionException(e);
            }
        });
        while (h.running.get() == 0) {
            Thread.onSpinWait();
        }
        long before = System.currentTimeMillis();
        assertThrows(HistoryService.Busy.class, () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertTrue(System.currentTimeMillis() - before < 1_000, "refused, not kept waiting");
        h.hold.countDown();
        assertEquals(1_441, first.get(10, java.util.concurrent.TimeUnit.SECONDS).getAsJsonArray("t").size());
    }

    @Test
    void aPageOfATagMovedToAnotherHistorianSinceTheExportStartedIsNotSent() throws Exception {
        rules.set(new Rules(new PathRules(List.of(), List.of("Core", "Timescale")), 400 * DAY, 400, 20, 1_000_000));
        TestHistorian h = new TestHistorian().every(START, START + DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        // (Moved after the export started: a page of the other historian never joins the file.)
        historian.set("Timescale");
        assertThrows(ReadAuthorization.Moved.class, () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertThrows(Errors.Invalid.class, () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        // (Moved while a page is read: that page is not sent either.)
        historian.set("Core");
        String again = start(x, access, START + DAY);
        TestHistorian moving = new TestHistorian().every(START, START + DAY, 60_000);
        moving.hold = new java.util.concurrent.CountDownLatch(1);
        Thread t = new Thread(() -> {
            while (moving.running.get() == 0) {
                Thread.onSpinWait();
            }
            historian.set("Timescale");
            moving.hold.countDown();
        });
        t.start();
        assertThrows(ReadAuthorization.Moved.class, () -> x.page(again, 0, access, c -> new HistoryService(moving.manager(), c)));
        t.join(5_000);
    }

    @Test
    void anUncountedExportPageSpansWhatHeldAPage() {
        // (Cut off: the time that held a page. Under half a page: twice as long.)
        assertEquals(5_000, ExportPager.nextWindow(60_000, 10_000, 15_000, false, 100, 100));
        assertEquals(120_000, ExportPager.nextWindow(60_000, 0, 0, true, 10, 100));
        assertEquals(60_000, ExportPager.nextWindow(60_000, 0, 0, true, 80, 100));
    }
}
