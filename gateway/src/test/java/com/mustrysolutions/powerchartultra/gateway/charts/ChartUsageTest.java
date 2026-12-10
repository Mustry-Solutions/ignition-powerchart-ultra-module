package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.LongSupplier;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/** How often saved charts are opened: counted, pruned, listed and told per week, counts only. */
class ChartUsageTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Operator"));
    static final ChartUser ADMIN = ChartUser.of("default", "root", List.of("Administrator"));
    static final PathRules RULES = new PathRules(List.of(), List.of());
    /** 1 December 2026, 10:00 UTC: a Tuesday. */
    static final long NOW = 1_796_119_200_000L;
    static final long DAY = ChartUsage.DAY_MS;

    static Stream<TestDb> databases() throws Exception {
        return ChartServiceTest.databases();
    }

    private final AtomicLong clock = new AtomicLong(NOW);

    private static final KeyedHash KEY = new KeyedHash(new byte[32]);
    private final ChartViews counting = new ChartViews(Runnable::run, KEY);

    private ChartService service(TestDb db) {
        return service(db, clock::get);
    }

    private final AtomicInteger ids = new AtomicInteger();

    private ChartService service(TestDb db, String prefix) {
        ChartStore store = Charts.store(prefix, db, db);
        store.clock(clock::get);
        return new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
    }

    private ChartService service(TestDb db, LongSupplier time) {
        ChartStore store = Charts.store("pcu_", db, db);
        store.clock(time);
        return new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), time, () -> "chart" + ids.incrementAndGet());
    }

    private SavedChartRequests as(ChartService s, ChartUser user) {
        return as(s, user, SavedChartRequests.MAX_LISTED);
    }

    private SavedChartRequests as(ChartService s, ChartUser user, int listed) {
        return as(s, user, listed, counting);
    }

    private SavedChartRequests as(ChartService s, ChartUser user, ChartViews views) {
        return as(s, user, SavedChartRequests.MAX_LISTED, views);
    }

    private SavedChartRequests as(ChartService s, ChartUser user, int listed, ChartViews views) {
        return new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", user, 5, RULES), Long.MAX_VALUE,
            clock::get, listed, views);
    }

    private String viewer(ChartUser user) {
        return counting.viewerOf(user);
    }

    private void count(ChartService s, String chartId, ChartUser user) throws Exception {
        s.opens().countOpen(chartId, viewer(user), clock.get(), null);
    }

    /** When the service's table started counting, read as a list reads it (written now when it has none). */
    private static long countingSince(ChartService s) throws Exception {
        return s.opens().countingSince(ChartStore.Check.NONE, ChartStore.Check.NONE, () -> ChartStore.QUERY_TIMEOUT_S);
    }

    @Test
    void weeksStartOnMondayInUtc() {
        long day = ChartUsage.dayOf(NOW);
        long monday = ChartUsage.weekStart(ChartUsage.weekOf(day));
        assertEquals(NOW - 10 * 3_600_000L - DAY, monday, "the Monday before");
        assertEquals(ChartUsage.weekOf(day), ChartUsage.weekOf(ChartUsage.dayOf(monday + 6 * DAY + DAY - 1)));
        assertEquals(ChartUsage.weekOf(day) + 1, ChartUsage.weekOf(ChartUsage.dayOf(monday + 7 * DAY)));
        assertEquals(ChartUsage.WEEKS, ChartUsage.weeks(java.util.Map.of(), NOW).size());
        assertEquals(monday, ChartUsage.weeks(java.util.Map.of(), NOW).get(ChartUsage.WEEKS - 1).start());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensAreCountedPerDayAndViewerAndListedOverThirtyDays(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord a = Charts.create(s, ALICE, "Line 1 flows", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord b = Charts.create(s, ALICE, "Never opened", "", Visibility.EVERYONE, List.of(), "{}");
        // Forty days ago Bob opened it once; today Alice twice and Bob once.
        clock.set(NOW - 40 * DAY);
        count(s, a.id(), BOB);
        clock.set(NOW);
        count(s, a.id(), ALICE);
        count(s, a.id(), ALICE);
        count(s, a.id(), BOB);
        JsonObject star = new JsonObject();
        star.addProperty("id", a.id());
        star.addProperty("on", true);
        as(s, BOB).handle("charts.star", star);
        JsonObject list = as(s, BOB).handle("charts.list", new JsonObject());
        JsonObject first = item(list, a.id());
        assertEquals(3, first.get("opens30").getAsLong());
        assertEquals(2, first.get("viewers30").getAsLong());
        assertEquals(NOW, first.get("lastOpened").getAsLong());
        JsonObject never = item(list, b.id());
        assertEquals(0, never.get("opens30").getAsLong());
        assertTrue(never.get("lastOpened").isJsonNull());
        assertFalse(list.has("usageProblem"));
        // (A starred chart tells the same under Favourites.)
        JsonObject favourite = list.getAsJsonArray("favourites").get(0).getAsJsonObject().getAsJsonObject("chart");
        assertEquals(3, favourite.get("opens30").getAsLong());
        assertEquals(2, favourite.get("viewers30").getAsLong());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void usagePerWeekGoesToWhoMayOpenTheChartCountsOnly(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord mine = Charts.create(s, ALICE, "Alice's own", "", Visibility.PRIVATE, List.of(), "{}");
        clock.set(NOW - 8 * DAY);
        count(s, mine.id(), ALICE);
        clock.set(NOW);
        count(s, mine.id(), ALICE);
        count(s, mine.id(), ADMIN);
        JsonObject u = as(s, ALICE).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + mine.id() + "\"}"));
        assertEquals("ok", u.get("status").getAsString());
        JsonArray weeks = u.getAsJsonArray("weeks");
        assertEquals(ChartUsage.WEEKS, weeks.size());
        JsonObject last = weeks.get(ChartUsage.WEEKS - 1).getAsJsonObject();
        assertEquals(2, last.get("opens").getAsLong());
        assertEquals(2, last.get("viewers").getAsLong());
        assertEquals(1, weeks.get(ChartUsage.WEEKS - 2).getAsJsonObject().get("opens").getAsLong());
        assertEquals(3, u.get("opens").getAsLong());
        assertEquals(2, u.get("viewers").getAsLong(), "Alice once however often she opened it");
        assertEquals(NOW, u.get("lastOpened").getAsLong());
        assertEquals(mine.createdAt(), u.get("createdAt").getAsLong());
        assertEquals("alice", u.get("owner").getAsString());
        // Never who: no viewer, no user name of a viewer.
        assertFalse(u.toString().contains("root"), u.toString());
        // Bob may not open her private chart: its status only, nothing of its counts or title.
        JsonObject refused = as(s, BOB).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + mine.id() + "\"}"));
        assertEquals("{\"status\":\"noAccess\"}", refused.toString());
        // The admin may.
        assertEquals("ok", as(s, ADMIN).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + mine.id() + "\"}"))
            .get("status").getAsString());
        // A deleted chart or an id no chart has: said, nothing else.
        Charts.delete(s, ALICE, mine.id());
        assertEquals("{\"status\":\"removed\"}", as(s, ALICE).handle("charts.usage",
            ChartTagsTest.json("{\"id\":\"" + mine.id() + "\"}")).toString());
        assertEquals("{\"status\":\"notFound\"}", as(s, ALICE).handle("charts.usage",
            ChartTagsTest.json("{\"id\":\"nope\"}")).toString());
    }

    @Test
    void aChartsWeeksAreReadInItsDatabasesTurnWithinTheBudgetNeverOnTheRequestsThread() throws Exception {
        TestDb db = TestDb.h2("weeks" + System.nanoTime());
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        count(s, c.id(), BOB);
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            UsageThreads usage = new UsageThreads(pool);
            Thread request = Thread.currentThread();
            java.util.concurrent.atomic.AtomicReference<Thread> readOn = new java.util.concurrent.atomic.AtomicReference<>();
            ChartService.Usage u = s.usage(ALICE, c.id(), () -> readOn.compareAndSet(null, Thread.currentThread()),
                usage);
            assertEquals(1, u.report().total().opens());
            assertNotEquals(request, readOn.get(), "read on the usage threads");
            // Another read of that database holding its turn: past the budget the weeks are left out, said why.
            java.util.concurrent.CountDownLatch held = new java.util.concurrent.CountDownLatch(1);
            usage.submit(s.opens().countingLane(), 1_000, () -> {
                held.await();
                return null;
            });
            long started = System.currentTimeMillis();
            ChartService.Usage busy = s.usage(ALICE, c.id(), () -> { }, usage);
            assertEquals(null, busy.report());
            assertEquals(ChartList.OVER_BUDGET, busy.problem());
            assertEquals(ReadStatus.OK, busy.opened().status(), "the chart itself is told");
            assertTrue(System.currentTimeMillis() - started < ChartList.USAGE_BUDGET_MS + 3_000);
            held.countDown();
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void aChartsWeeksQueuedPastTheBudgetAreNotReadOnceTheirTaskStarts() throws Exception {
        TestDb db = TestDb.h2("weeksLate" + System.nanoTime());
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        count(s, c.id(), BOB);
        // One usage thread, held by a read of another database: the weeks wait in the queue past the budget.
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(1);
        try {
            UsageThreads usage = new UsageThreads(pool);
            java.util.concurrent.CountDownLatch held = new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.CountDownLatch ran = new java.util.concurrent.CountDownLatch(1);
            usage.submit("another database", 1_000, () -> {
                held.await();
                return null;
            });
            AtomicInteger asked = new AtomicInteger();
            ChartService.Usage late = s.usage(ALICE, c.id(), asked::incrementAndGet, usage);
            assertEquals(ChartList.OVER_BUDGET, late.problem());
            int before = asked.get();
            // The thread free again: the task starts, finds it was given up and takes no connection; a read
            // queued after it runs once it ended.
            held.countDown();
            usage.submit("another database", 5_000, () -> {
                ran.countDown();
                return null;
            });
            assertTrue(ran.await(5, java.util.concurrent.TimeUnit.SECONDS), "the queue went on past it");
            assertEquals(before, asked.get(), "nothing of the weeks read, its scan never asked");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void aFileOfTheOpensLostThatCannotBeWrittenIsSaidAndSaveWithinReportsIt() throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        java.util.concurrent.ExecutorService saver = java.util.concurrent.Executors.newSingleThreadExecutor();
        try {
            ChartViews views = new ChartViews(r -> {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }, saver, KEY, file, (f, text) -> {
                throw new java.io.IOException("Read-only file system");
            });
            assertNull(views.opensLostProblem());
            views.opened(service(TestDb.h2("unwritable" + System.nanoTime())), "s1", ALICE, "c1", NOW);
            assertFalse(views.saveWithin(5_000), "written in time, but not written");
            assertTrue(views.opensLostProblem().contains("Read-only file system"), views.opensLostProblem());
        } finally {
            saver.shutdownNow();
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void usageAsksForAccessBeforeItReadsTheCountsAndTheDeadlineAroundThem(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord mine = Charts.create(s, ALICE, "Alice's own", "", Visibility.PRIVATE, List.of(), "{}");
        count(s, mine.id(), ALICE);
        AtomicInteger asked = new AtomicInteger();
        // Bob may not open it: refused by the chart alone, the counts never read.
        assertEquals(ReadStatus.NO_ACCESS, s.usage(BOB, mine.id(), asked::incrementAndGet).opened().status());
        assertEquals(0, asked.get());
        // Alice may: asked as the read starts (before its connection is taken), before its one statement and
        // before the chart is read again.
        ChartService.Usage u = s.usage(ALICE, mine.id(), asked::incrementAndGet);
        assertEquals(1, u.report().total().opens());
        assertEquals(3, asked.get());
        // Past the deadline after the counts: the request times out, nothing told.
        AtomicInteger checks = new AtomicInteger();
        ChartException late = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> s.usage(ALICE, mine.id(), () -> {
                if (checks.incrementAndGet() == 3) {
                    throw new ChartException(ChartException.Code.TIMEOUT, "late");
                }
            }));
        assertEquals(ChartException.Code.TIMEOUT, late.code());
        // Made private to Bob meanwhile counts too: the chart read again after the counts decides.
        ChartRecord shared = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        ChartService.Usage hidden = s.usage(BOB, shared.id(), () -> {
            if (asked.incrementAndGet() == 6) {
                Charts.update(s, ALICE, shared.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
            }
        });
        assertEquals(ReadStatus.NO_ACCESS, hidden.opened().status());
        assertEquals(null, hidden.report());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensOlderThanTheDaysKeptArePrunedOnceADayPerTable(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Old", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 500 * DAY);
        count(s, c.id(), ALICE);
        clock.set(NOW - (ChartUsage.KEEP_DAYS - 1) * DAY);
        count(s, c.id(), ALICE);
        clock.set(NOW);
        counting.opened(s, "s1", ALICE, c.id(), NOW);
        assertEquals(2, opensRows(db), "the day 500 days ago went, the one within 400 stayed");
        // Once a day per table: a service made again over the same table (a configuration changed) does not.
        clock.set(NOW - 500 * DAY);
        count(s, c.id(), BOB);
        ChartService again = service(db);
        counting.opened(again, "s2", BOB, c.id(), NOW + 1);
        assertEquals(1, oldRows(db), "not pruned again on the same day");
        counting.opened(again, "s2", BOB, c.id(), NOW + DAY);
        assertEquals(0, oldRows(db), "the next day it is");
        assertFalse(counting.pruneDue(ChartViews.keyOf(again.opens()), ChartUsage.dayOf(NOW + DAY), NOW + DAY));
    }

    /** The rows of opens older than the days kept. */
    private static int oldRows(TestDb db) throws Exception {
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT COUNT(*) FROM pcu_chart_view WHERE chart_id IS NOT NULL AND view_day < "
                    + (ChartUsage.dayOf(NOW) - ChartUsage.KEEP_DAYS))) {
            rs.next();
            return rs.getInt(1);
        }
    }

    /** The rows of opens, the marker of when counting started left out. */
    private static int opensRows(TestDb db) throws Exception {
        return opensRows(db, "pcu_");
    }

    private static int opensRows(TestDb db, String prefix) throws Exception {
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT COUNT(*) FROM " + prefix + "chart_view WHERE chart_id IS NOT NULL")) {
            rs.next();
            return rs.getInt(1);
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpenToBeShownIsCountedOncePerPersonChartAndMinuteAndAnonymousSessionsAsOne(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        // (Only an open to be shown names the chart to count; a check that it is still there does not.)
        SavedChartRequests r = as(s, BOB);
        assertEquals(c.id(), r.read("charts.open", ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"))
            .shown());
        assertEquals(null, r.read("charts.open", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}")).shown());
        long t = NOW;
        counting.opened(s, "s2", BOB, c.id(), t);
        // (Bob in another session within the minute: the same person.)
        counting.opened(s, "s3", BOB, c.id(), t + 1_000);
        counting.opened(s, "s2", BOB, c.id(), t + 30_000);
        // Two anonymous sessions, one of them twice a minute apart: one viewer, three opens.
        counting.opened(s, "s8", null, c.id(), t + 30_000);
        counting.opened(s, "s9", null, c.id(), t + 30_000);
        counting.opened(s, "s9", null, c.id(), t + 30_000 + ChartViews.SAME_OPEN_MS);
        counting.opened(s, "s2", BOB, c.id(), t + 30_000 + ChartViews.SAME_OPEN_MS);
        JsonObject item = item(as(s, ALICE).handle("charts.list", new JsonObject()), c.id());
        assertEquals(5, item.get("opens30").getAsLong(), "Bob twice a minute apart, anonymous three times");
        assertEquals(2, item.get("viewers30").getAsLong(), "Bob and the anonymous viewer");
        assertEquals(2, opensRows(db), "one row for Bob, one for every anonymous session that day");
        // (A viewer is a keyed code: the same for a user in every session, another under another key.)
        assertEquals(viewer(BOB), counting.viewerOf(BOB));
        assertNotEquals(viewer(BOB), new ChartViews(Runnable::run, new KeyedHash(new byte[] {1, 2, 3, 4, 5, 6, 7, 8,
            9, 10, 11, 12, 13, 14, 15, 16})).viewerOf(BOB));
        assertNotEquals(ChartStore.key("user", "default", "bob"), viewer(BOB), "not a plain hash of who");
        assertEquals(ChartViews.ANONYMOUS, counting.viewerOf(null));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpenIsCountedOnTheDayItsAnswerWent(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        long midnight = (ChartUsage.dayOf(NOW) + 1) * DAY;
        // (The request came before midnight, its answer went after: the day after.)
        clock.set(midnight - 1);
        counting.opened(s, "s1", BOB, c.id(), midnight + 5);
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT view_day, last_at FROM pcu_chart_view WHERE chart_id IS NOT NULL")) {
            rs.next();
            assertEquals(ChartUsage.dayOf(midnight), rs.getLong(1));
            assertEquals(midnight + 5, rs.getLong(2));
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theTableOfOpensHasItsIndexAndKnowsWhenCountingStarted(TestDb db) throws Exception {
        clock.set(NOW - 10 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        // (Not made with the tables: written by the first read or count that needs it.)
        assertEquals(0, s.opens().countingSinceKnown());
        assertEquals(NOW - 10 * DAY, countingSince(s));
        clock.set(NOW);
        count(s, c.id(), BOB);
        // Read again by a store made later: the same start, not now.
        assertEquals(NOW - 10 * DAY, countingSince(service(db)));
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(NOW - 10 * DAY, list.get("countingSince").getAsLong());
        try (var conn = db.open()) {
            boolean found = false;
            try (var rs = conn.getMetaData().getIndexInfo(null, null, StoreSchema.cased("pcu_chart_view",
                    conn.getMetaData().storesUpperCaseIdentifiers()), false, true)) {
                while (rs.next()) {
                    found |= "pcu_view_day".equalsIgnoreCase(rs.getString("INDEX_NAME"));
                }
            }
            assertTrue(found, "the index by chart and day");
            // Made again: there already, nothing happens.
            TableIndexes.ensure(conn, StoreSchema.cased("pcu_chart_view", conn.getMetaData().storesUpperCaseIdentifiers()),
                "pcu_view_day", "chart_id, view_day");
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCountingStartIsReadAgainAfterAMinute(TestDb db) throws Exception {
        clock.set(NOW);
        ChartService s = service(db);
        assertEquals(NOW, countingSince(s));
        try (var conn = db.open(); var st = conn.createStatement()) {
            st.executeUpdate("UPDATE pcu_chart_view SET last_at = " + (NOW - 40 * DAY) + " WHERE view_id = '"
                + ChartOpens.COUNTING_SINCE + "'");
        }
        clock.set(NOW + ChartOpens.MARKERS_MAX_AGE_MS - 1);
        assertEquals(NOW, countingSince(s), "kept for a minute");
        clock.set(NOW + ChartOpens.MARKERS_MAX_AGE_MS);
        assertEquals(NOW - 40 * DAY, countingSince(s), "then read again");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aTableOfOpensFromBeforeTheMarkerCountsFromItsEarliestOpen(TestDb db) throws Exception {
        clock.set(NOW - 50 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        count(s, c.id(), BOB);
        try (var conn = db.open(); var st = conn.createStatement()) {
            st.executeUpdate("DELETE FROM pcu_chart_view WHERE view_id = '" + ChartOpens.COUNTING_SINCE + "'");
        }
        clock.set(NOW);
        assertEquals(NOW - 50 * DAY, countingSince(service(db)));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensThatTakeLongerThanTheirBudgetLeaveTheListWithoutCounts(TestDb db) throws Exception {
        // (Each look at the clock three seconds on: the budget is past before the counts' first statement.)
        AtomicLong t = new AtomicLong(NOW);
        ChartService s = service(db, () -> t.addAndGet(3_000));
        Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(1, list.getAsJsonArray("items").size());
        assertEquals(ChartList.OVER_BUDGET, list.get("usageProblem").getAsString());
        assertFalse(list.getAsJsonArray("items").get(0).getAsJsonObject().has("opens30"));
        assertFalse(list.has("countingSince"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCountingStartIsToldWhenTheCountsAfterItFail(TestDb db) throws Exception {
        ChartStore store = Charts.store("pcu_", () -> {
            if (StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("openCounts")))) {
                throw new java.sql.SQLException("the counts fail");
            }
            return db.open();
        }, db);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "fails" + ids.incrementAndGet());
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        count(s, c.id(), BOB);
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertTrue(list.has("usageProblem"), list.toString());
        assertFalse(list.getAsJsonArray("items").get(0).getAsJsonObject().has("opens30"));
        assertEquals(countingSince(s), list.get("countingSince").getAsLong(), "the clean-up chip does not hang on them");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aConnectionTheCountsWaitForPastTheirBudgetLeavesTheListWithoutCounts(TestDb db) throws Exception {
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        ChartStore store = Charts.store("pcu_", () -> {
            if (Thread.currentThread().getName().startsWith("PowerChartUltra-open-counts")) {
                try {
                    release.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            return db.open();
        }, db);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "slow" + ids.incrementAndGet());
        Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        try {
            long start = System.nanoTime();
            JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
            long took = (System.nanoTime() - start) / 1_000_000;
            assertTrue(took < ChartList.USAGE_BUDGET_MS + 2_000, took + " ms");
            assertEquals(1, list.getAsJsonArray("items").size());
            assertEquals(ChartList.OVER_BUDGET, list.get("usageProblem").getAsString());
        } finally {
            release.countDown();
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theUnusedChartsAreAnAdminsReadOnTheGatewayLeastRecentlyOpenedFirst(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord never = Charts.create(s, BOB, "Never opened", "", Visibility.PRIVATE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW - 150 * DAY);
        ChartRecord old = Charts.create(s, ALICE, "Opened long ago", "", Visibility.EVERYONE, List.of(), "{}");
        count(s, old.id(), BOB);
        ChartRecord older = Charts.create(s, ALICE, "Opened longer ago", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 160 * DAY);
        count(s, older.id(), BOB);
        clock.set(NOW - 120 * DAY);
        ChartRecord used = Charts.create(s, ALICE, "Opened lately", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 10 * DAY);
        count(s, used.id(), BOB);
        clock.set(NOW - 20 * DAY);
        Charts.create(s, ALICE, "Too new to judge", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 130 * DAY);
        ChartRecord saved = Charts.create(s, ALICE, "Saved lately", "", Visibility.EVERYONE, List.of(), "{}");
        // (Saving is use: saved since the cut-off, never opened, it is not unused.)
        clock.set(NOW - 5 * DAY);
        Charts.update(s, ALICE, saved.id(), new ChartService.Patch("Saved lately, again", null, null, null, null));
        clock.set(NOW);
        JsonObject list = as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(List.of(never.id(), older.id(), old.id()), ids(list));
        assertFalse(list.has("opensLostSince"));
        assertTrue(list.get("unused").getAsBoolean());
        assertEquals(NOW - 90 * DAY, list.get("unusedSince").getAsLong());
        assertEquals(NOW - 200 * DAY, list.get("countingSince").getAsLong());
        JsonObject first = list.getAsJsonArray("items").get(0).getAsJsonObject();
        assertTrue(first.get("lastOpened").isJsonNull());
        assertEquals(NOW - 160 * DAY, list.getAsJsonArray("items").get(1).getAsJsonObject().get("lastOpened").getAsLong());
        assertFalse(list.has("truncated"));
        // Within the list's limit, said when there are more.
        JsonObject cut = as(s, ADMIN, 2).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(List.of(never.id(), older.id()), ids(cut));
        assertTrue(cut.get("truncated").getAsBoolean());
        // Nobody else may ask.
        ChartException refused = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ALICE).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertEquals(ChartException.Code.FORBIDDEN, refused.code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void whileCountingIsYoungerThanNinetyDaysUnusedIsJudgedFromItsStart(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService early = service(db);
        ChartRecord old = Charts.create(early, ALICE, "Made long ago", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(early);
        try (var conn = db.open(); var st = conn.createStatement()) {
            // (As a table of opens made 40 days ago, beside charts that are older.)
            st.executeUpdate("UPDATE pcu_chart_view SET last_at = " + (NOW - 40 * DAY) + " WHERE view_id = '"
                + ChartOpens.COUNTING_SINCE + "'");
        }
        clock.set(NOW - 5 * DAY);
        ChartService s = service(db);
        ChartRecord opened = Charts.create(s, ALICE, "Opened since", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 2 * DAY);
        count(s, old.id(), BOB);
        clock.set(NOW);
        JsonObject list = as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW - 40 * DAY, list.get("unusedSince").getAsLong());
        // The old chart was opened since counting started; the new one was made after it: neither.
        assertEquals(List.of(), ids(list));
        assertNotEquals(null, opened);
    }

    @ParameterizedTest
    @MethodSource("databases")
    void withoutItsTableNoChartIsCalledUnused(TestDb db) throws Exception {
        db.refuse("pcu_chart_view");
        ChartService s = service(db);
        Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertTrue(e.getMessage().contains("Usage counts are unavailable"), e.getMessage());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void eachChartTellsItsOwnerAsAnOpaqueKey(TestDb db) throws Exception {
        ChartService s = service(db);
        Charts.create(s, BOB, "One", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, BOB, "Two", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, ALICE, "Three", "", Visibility.EVERYONE, List.of(), "{}");
        JsonArray items = as(s, ALICE).handle("charts.list", new JsonObject()).getAsJsonArray("items");
        java.util.Map<String, String> byTitle = new java.util.HashMap<>();
        items.forEach(e -> byTitle.put(e.getAsJsonObject().get("title").getAsString(),
            e.getAsJsonObject().get("ownerKey").getAsString()));
        assertEquals(byTitle.get("One"), byTitle.get("Two"));
        assertNotEquals(byTitle.get("One"), byTitle.get("Three"));
        assertEquals(16, byTitle.get("One").length());
        assertNotEquals(ChartStore.key("owner", "default", "bob").substring(0, 16), byTitle.get("One"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpenThatCouldNotBeCountedTakesNoMinuteAndTheCleanUpSaysOpensWereLost(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Never opened", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        // The queue full: the open is lost, remembered, and Bob's next open in the minute is counted.
        java.util.concurrent.atomic.AtomicBoolean full = new java.util.concurrent.atomic.AtomicBoolean(true);
        ChartViews views = new ChartViews(r -> {
            if (full.get()) {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }
            r.run();
        }, KEY);
        views.opened(s, "s1", BOB, c.id(), NOW - 1_000);
        assertEquals(0, opensRows(db));
        JsonObject lost = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(List.of(c.id()), ids(lost), "listed: its open was not counted");
        assertEquals(NOW - 1_000, lost.get("opensLostSince").getAsLong());
        full.set(false);
        views.opened(s, "s1", BOB, c.id(), NOW);
        assertEquals(1, opensRows(db), "counted: the lost open took no minute");
        // A count that fails is lost the same way.
        ChartRecord other = Charts.create(s, ALICE, "Other", "", Visibility.EVERYONE, List.of(), "{}");
        db.exec("DROP TABLE pcu_chart_view");
        views.opened(s, "s1", BOB, other.id(), NOW + 5_000);
        assertEquals(NOW - 1_000, views.lostSince(s.opens(), s.opens().marked(), NOW - 90 * DAY), "since the first lost");
        assertEquals(0, views.lostSince(s.opens(), s.opens().marked(), NOW + 6_000), "none lost after a later cut-off");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCleanUpIsRefusedWholeWhenTheAdminRoleWentWhileItWasRead(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        Charts.create(s, BOB, "Never opened", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, BOB, "Also never opened", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        ChartUser demoted = ChartUser.of("default", "root", List.of("Operator"));
        java.util.concurrent.atomic.AtomicBoolean admin = new java.util.concurrent.atomic.AtomicBoolean(true);
        SavedChartRequests r = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "",
            admin.get() ? ADMIN : demoted, 5, RULES), Long.MAX_VALUE, clock::get, 1);
        // Read whole as an admin, the role gone before it is sent: refused, neither rows nor truncated.
        SavedChartRequests.Read read = r.read("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        admin.set(false);
        // (Truncated, with a row, as read.)
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class, () -> read.send(true));
        assertEquals(ChartException.Code.STALE, e.code());
        // And put together once the role is gone: forbidden.
        AtomicInteger grants = new AtomicInteger();
        SavedChartRequests late = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "",
            grants.incrementAndGet() <= 1 ? ADMIN : demoted, 5, RULES), Long.MAX_VALUE, clock::get, 1);
        ChartException f = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> late.handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertTrue(f.code() == ChartException.Code.STALE || f.code() == ChartException.Code.FORBIDDEN, f.code().toString());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCleanUpIsBuiltFromTheRowsReadLast(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord gone = Charts.create(s, BOB, "Deleted meanwhile", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord renamed = Charts.create(s, BOB, "Renamed meanwhile", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, BOB, "Kept", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        // (Once the candidates are read: the one deleted, the other renamed by hand, its saved time left.)
        AtomicInteger checks = new AtomicInteger();
        ChartService.Unused u = s.unused(ADMIN, 100, () -> {
            if (checks.incrementAndGet() == 2) {
                try {
                    Charts.delete(s, BOB, gone.id());
                    db.exec("UPDATE pcu_chart SET title = 'Its new title', revision = revision + 1 WHERE chart_id = '"
                        + renamed.id() + "'");
                } catch (Exception x) {
                    throw new IllegalStateException(x);
                }
            }
        }, null);
        assertEquals(List.of("Its new title", "Kept"), u.charts().stream().map(c -> c.chart().title()).sorted().toList());
        assertEquals(2, u.charts().stream().filter(c -> c.chart().id().equals(renamed.id())).findFirst().orElseThrow()
            .chart().revision());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theIndexIsMadeWithTheTableWhileItIsNewAndEmpty(TestDb db) throws Exception {
        ChartService s = service(db);
        Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        assertTrue(hasViewIndex(db), "in the same setup as the table");
        assertTrue(hasIndex(db, "pcu_view_days"), "and the one by day the prune reads");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aTableWithoutTheIndexGetsItAsAnOpenIsCountedButNeverOnSqlite(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        // (A table made before the index was made with it.)
        db.exec("DROP INDEX pcu_view_day");
        db.exec("DROP INDEX pcu_view_days");
        ChartService again = service(db);
        java.util.ArrayDeque<Runnable> turns = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(turns::add, KEY);
        views.opened(again, "s1", BOB, c.id(), clock.get());
        turns.poll().run();
        assertEquals(1, opensRows(db), "counted in its turn");
        assertFalse(hasViewIndex(db), "the index not in the count's turn");
        assertEquals(clock.get() + 5, views.listedAt(again.opens(), clock.get() + 5), "nor does a count wait for it");
        // Its own turn, after the count left the queue.
        turns.poll().run();
        assertTrue(turns.isEmpty());
        assertEquals(!db.isSqlite(), hasViewIndex(db), "SQLite builds no index on a table in use");
        assertEquals(!db.isSqlite(), hasIndex(db, "pcu_view_days"));
        assertEquals(1, opensRows(db), "the open counted either way");
    }

    @Test
    void anIndexOfTheSameTableInAnotherSchemaIsNotTakenForItsOwn() throws Exception {
        TestDb db = TestDb.h2("index" + java.util.UUID.randomUUID());
        Charts.create(service(db), ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        db.exec("DROP INDEX pcu_view_day");
        db.exec("CREATE SCHEMA other");
        db.exec("CREATE TABLE other.pcu_chart_view (chart_id VARCHAR(64), view_day BIGINT)");
        db.exec("CREATE INDEX other.pcu_view_day ON other.pcu_chart_view (chart_id, view_day)");
        try (var conn = db.open()) {
            assertFalse(TableIndexes.has(conn, "PCU_CHART_VIEW", "PCU_VIEW_DAY"), "the other schema's");
            TableIndexes.ensure(conn, "PCU_CHART_VIEW", "PCU_VIEW_DAY", "chart_id, view_day");
            assertTrue(TableIndexes.has(conn, "PCU_CHART_VIEW", "PCU_VIEW_DAY"), "its own, made now");
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theChartTableGetsItsIndexByDeletionFromItsOwnCheckButNeverOnSqlite(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        assertTrue(hasIndex(db, "pcu_chart", "pcu_chart_del"), "made with the new table");
        // (A chart table from before it, and no opens table: no open is ever counted.)
        db.exec("DROP INDEX pcu_chart_del");
        db.exec("DROP TABLE pcu_chart_view");
        ChartService upgraded = service(db);
        assertEquals(ReadStatus.OK, upgraded.open(ALICE, c.id()).status());
        assertEquals(!db.isSqlite(), hasIndex(db, "pcu_chart", "pcu_chart_del"),
            "made by the first use after the upgrade, SQLite aside");
    }

    @Test
    void theCleanUpReadsWhenCountingStartedFromTheDatabaseTheConnectionIsSetToNow() throws Exception {
        TestDb old = TestDb.h2("before" + System.nanoTime());
        TestDb moved = TestDb.h2("after" + System.nanoTime());
        // (The other database's tables, made as a store there makes them, counting from now.)
        countingSince(service(moved));
        java.util.concurrent.atomic.AtomicReference<TestDb> target = new java.util.concurrent.atomic.AtomicReference<>(old);
        ChartStore store = Charts.store("pcu_", () -> target.get().open(), old);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        countingSince(s);
        old.exec("UPDATE pcu_chart_view SET last_at = " + (NOW - 40 * DAY) + " WHERE view_id = 'counting-since'");
        clock.addAndGet(ChartOpens.MARKERS_MAX_AGE_MS);
        assertEquals(NOW - 40 * DAY, countingSince(s));
        assertTrue(as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")).has("items"));
        // The connection of the same name set to another database: its own start, not the one kept.
        target.set(moved);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        // A count there neither takes the start of the database before.
        counting.opened(s, "s1", BOB, "any", clock.get());
        assertTrue(countingSince(s) > NOW - 40 * DAY, "the start of the database it is set to");
    }

    @Test
    void everyTableAndIndexNameFitsOldOraclesThirtyBytesWithTheLongestPrefix() {
        String longest = "p" + "x".repeat(TablePrefix.MAX_LENGTH - 1);
        assertTrue(TablePrefix.isValid(longest));
        for (String name : StoreSchema.names(longest)) {
            assertTrue(name.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= StoreSchema.MAX_NAME_BYTES, name);
        }
    }

    private static boolean hasIndex(TestDb db, String table, String name) throws Exception {
        try (var conn = db.open()) {
            boolean upper = conn.getMetaData().storesUpperCaseIdentifiers();
            return TableIndexes.has(conn, StoreSchema.cased(table, upper), StoreSchema.cased(name, upper));
        }
    }

    private static boolean hasViewIndex(TestDb db) throws Exception {
        return hasIndex(db, "pcu_view_day");
    }

    private static boolean hasIndex(TestDb db, String name) throws Exception {
        try (var conn = db.open()) {
            boolean upper = conn.getMetaData().storesUpperCaseIdentifiers();
            return TableIndexes.has(conn, StoreSchema.cased("pcu_chart_view", upper), StoreSchema.cased(name, upper));
        }
    }

    private static List<String> ids(JsonObject list) {
        List<String> out = new java.util.ArrayList<>();
        list.getAsJsonArray("items").forEach(e -> out.add(e.getAsJsonObject().get("id").getAsString()));
        return out;
    }

    @ParameterizedTest
    @MethodSource("databases")
    void withoutItsTableTheListGoesOnWithoutCountsAndSaysWhy(TestDb db) throws Exception {
        db.refuse("pcu_chart_view");
        ChartService s = service(db);
        Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(1, list.getAsJsonArray("items").size());
        assertFalse(list.getAsJsonArray("items").get(0).getAsJsonObject().has("opens30"));
        assertTrue(list.get("usageProblem").getAsString().startsWith("Usage counts are unavailable"), list.toString());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anAdminSeesEveryChartPrivateOnesTooAndDeletesAnothersFromTheList(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord bobs = Charts.create(s, BOB, "Bob's scratch", "", Visibility.PRIVATE, List.of(), "{}");
        JsonObject list = as(s, ADMIN).handle("charts.list", new JsonObject());
        JsonObject item = item(list, bobs.id());
        assertEquals("private", item.get("visibility").getAsString());
        assertTrue(item.get("canEdit").getAsBoolean());
        assertFalse(item.get("mine").getAsBoolean());
        assertFalse(as(s, ALICE).handle("charts.list", new JsonObject()).toString().contains(bobs.id()));
        // Through the delete every chart takes: at the revision the list showed.
        as(s, ADMIN).handle("charts.delete", ChartTagsTest.json("{\"id\":\"" + bobs.id() + "\",\"revision\":"
            + item.get("revision").getAsLong() + "}"));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, bobs.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCountingStartAsksItsStepBeforeEachStatement(TestDb db) throws Exception {
        ChartService s = service(db);
        Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        // No marker yet: its lookup, the earliest open and the marker written (the table's id with it), each
        // asked for first.
        AtomicInteger steps = new AtomicInteger();
        s.opens().countingSince(ChartStore.Check.NONE, steps::incrementAndGet, () -> ChartStore.QUERY_TIMEOUT_S);
        assertEquals(3, steps.get());
        assertTrue(s.opens().tableIdentity() != null, "the id written with the marker");
        // Stopped at the second: nothing written, the start not kept.
        ChartService fresh = service(TestDb.h2("steps" + java.util.UUID.randomUUID()));
        Charts.create(fresh, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        AtomicInteger asked = new AtomicInteger();
        ChartException late = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> fresh.opens().countingSince(ChartStore.Check.NONE, () -> {
                if (asked.incrementAndGet() == 2) {
                    throw new ChartException(ChartException.Code.TIMEOUT, "late");
                }
            }, () -> ChartStore.QUERY_TIMEOUT_S));
        assertEquals(ChartException.Code.TIMEOUT, late.code());
        assertEquals(0, fresh.opens().countingSinceKnown());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensLostAreKeptInTheirTableOverARestart(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Never opened", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.concurrent.atomic.AtomicBoolean full = new java.util.concurrent.atomic.AtomicBoolean(true);
        java.util.concurrent.Executor maybe = r -> {
            if (full.get()) {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }
            r.run();
        };
        ChartViews run1 = new ChartViews(maybe, KEY);
        run1.opened(s, "s1", BOB, c.id(), NOW - 5_000);
        run1.opened(s, "s1", ALICE, c.id(), NOW - 3_000);
        // The next count that goes through writes them to the table's markers.
        ChartRecord other = Charts.create(s, ALICE, "Other", "", Visibility.EVERYONE, List.of(), "{}");
        full.set(false);
        run1.opened(s, "s2", BOB, other.id(), NOW);
        // A restart: another gateway run, nothing in memory, a store made again.
        ChartViews run2 = new ChartViews(maybe, KEY);
        JsonObject list = as(service(db), ADMIN, run2).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW - 5_000, list.get("opensLostSince").getAsLong());
        assertTrue(ids(list).contains(c.id()));
        // Lost again later: the markers keep the first and move the latest on.
        ChartService again = service(db);
        full.set(true);
        run2.opened(again, "s1", BOB, c.id(), NOW + 60_000);
        full.set(false);
        run2.opened(again, "s3", ALICE, other.id(), NOW + 61_000);
        ChartViews run3 = new ChartViews(maybe, KEY);
        ChartService third = service(db);
        countingSince(third);
        assertEquals(NOW - 5_000, run3.lostSince(third.opens(), third.opens().marked(), NOW - 90 * DAY));
        assertEquals(NOW + 30_000, run3.lostSince(third.opens(), third.opens().marked(), NOW + 30_000), "one lost after it");
        assertEquals(2, opensRows(db), "the markers are no opens");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensLostAreKeptInAFileWhenTheirTableCannotBeWrittenAndAtShutdown(TestDb db) throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("local").resolve("opens-lost");
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Never opened", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        ChartViews views = new ChartViews(Runnable::run, KEY, file);
        db.exec("DROP TABLE pcu_chart_view");
        views.opened(s, "s1", BOB, c.id(), NOW - 5_000);
        assertTrue(java.nio.file.Files.readString(file).startsWith((NOW - 5_000) + " " + (NOW - 5_000) + " "),
            "written as the count failed");
        // Taken back by the next start.
        assertEquals(NOW - 5_000, new ChartViews(Runnable::run, KEY, file).lostSince(s.opens(), s.opens().marked(), NOW - 90 * DAY));
        // And written at shutdown, with what was lost since.
        ChartViews later = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, KEY, file);
        later.opened(s, "s1", ALICE, c.id(), NOW + 1_000);
        later.shutdown();
        assertEquals(NOW + 500, new ChartViews(Runnable::run, KEY, file).lostSince(s.opens(), s.opens().marked(), NOW + 500),
            "the one lost after it, from the file");
        // (A file of another kind is said, and when opens were lost is then unknown: never none.)
        java.nio.file.Files.writeString(file, "nonsense\n1 x y\n");
        ChartViews unread = new ChartViews(Runnable::run, KEY, file);
        assertTrue(unread.lostSince(s.opens(), s.opens().marked(), NOW) > 0);
        assertTrue(unread.opensLostProblem().contains("2 lines are not in the form the gateway writes"),
            unread.opensLostProblem());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void atShutdownTheCountsWaitingAreMadeAndThoseThatCannotBeAreLost(TestDb db) throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        ChartViews views = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), Runnable::run, UsageThreads.forTests(), KEY, file);
        views.opened(s, "s1", BOB, c.id(), NOW);
        views.opened(s, "s1", ALICE, c.id(), NOW);
        views.shutdown();
        assertEquals(2, opensRows(db), "both made within the time given");
        assertEquals(0, views.lostSince(s.opens(), s.opens().marked(), 0));
        // A count that cannot end in that time: it and those behind it are lost.
        java.util.concurrent.CountDownLatch never = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean hold = new java.util.concurrent.atomic.AtomicBoolean();
        ChartStore store = Charts.store("pcu_", () -> {
            if (hold.get()) {
                try {
                    never.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new java.sql.SQLException("interrupted");
                }
            }
            return db.open();
        }, db);
        store.clock(clock::get);
        ChartService held = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "held" + ids.incrementAndGet());
        countingSince(held);
        hold.set(true);
        ChartViews stuck = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), Runnable::run, UsageThreads.forTests(), KEY, file);
        stuck.opened(held, "s2", BOB, c.id(), NOW + 1_000);
        stuck.opened(held, "s2", ALICE, c.id(), NOW + 2_000);
        long start = System.nanoTime();
        stuck.shutdown();
        assertTrue((System.nanoTime() - start) / 1_000_000 < ChartViews.DRAIN_MS + 2_000, "it does not wait longer");
        assertEquals(NOW + 1_000, stuck.lostSince(held.opens(), held.opens().marked(), NOW), "both lost");
        assertTrue(java.nio.file.Files.readString(file).contains((NOW + 1_000) + " " + (NOW + 2_000) + " "));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDeleteFromTheCleanUpIsRefusedWhenTheChartWasOpenedSinceTheListWasRead(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord opened = Charts.create(s, BOB, "Opened since", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord waiting = Charts.create(s, BOB, "Its count waits", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord unused = Charts.create(s, BOB, "Still unused", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        JsonObject list = as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        long listedAt = list.get("listedAt").getAsLong();
        assertEquals(NOW, listedAt);
        assertEquals(3, ids(list).size());
        // Opened right after the list was read.
        counting.opened(s, "s1", ALICE, opened.id(), NOW);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.delete", deleteOf(opened, listedAt)));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        assertEquals(ChartService.OPENED_SINCE_LISTED, e.getMessage());
        assertEquals(ReadStatus.OK, s.open(BOB, opened.id()).status());
        // Opened, its count still waiting.
        java.util.ArrayDeque<Runnable> queue = new java.util.ArrayDeque<>();
        ChartViews slow = new ChartViews(queue::add, KEY);
        slow.opened(s, "s1", ALICE, waiting.id(), NOW + 1);
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, slow).handle("charts.delete", deleteOf(waiting, listedAt)));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        // A list read while it waits answers for the time of that open, so the count made later still refuses.
        clock.set(NOW + 10);
        JsonObject again = as(s, ADMIN, slow).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW + 1, again.get("listedAt").getAsLong());
        // (Each turn run as it comes: a count's turn queues its table's upkeep after it.)
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, slow).handle("charts.delete", deleteOf(waiting, again.get("listedAt").getAsLong())));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        // Not opened since: deleted.
        as(s, ADMIN).handle("charts.delete", deleteOf(unused, listedAt));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, unused.id()).status());
        // Without the opens table it cannot be told: nothing deleted.
        ChartRecord last = Charts.create(s, BOB, "Last", "", Visibility.EVERYONE, List.of(), "{}");
        db.exec("DROP TABLE pcu_chart_view");
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.delete", deleteOf(last, listedAt)));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        assertEquals(ReadStatus.OK, s.open(BOB, last.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCleanUpIsListedOnlyOnceOpensWereCountedThirtyDays(TestDb db) throws Exception {
        clock.set(NOW - 11 * DAY);
        ChartService s = service(db);
        Charts.create(s, BOB, "Made before", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 10 * DAY);
        countingSince(s);
        clock.set(NOW);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        assertTrue(e.getMessage().contains("they can be listed from " + java.time.LocalDate.ofEpochDay(
            ChartUsage.dayOf(NOW + 20 * DAY))), e.getMessage());
        clock.set(NOW + 20 * DAY);
        JsonObject list = as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(1, ids(list).size());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpenRefusedWhileTheFileIsWrittenIsLostAtOnceSoACleanUpDeleteIsConfirmedAgain(TestDb db) throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord first = Charts.create(s, BOB, "Lost first", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord c = Charts.create(s, BOB, "Opened while the file is written", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.concurrent.CountDownLatch writing = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.ExecutorService saver = java.util.concurrent.Executors.newSingleThreadExecutor();
        java.util.concurrent.ExecutorService request = java.util.concurrent.Executors.newSingleThreadExecutor();
        try {
            ChartViews views = new ChartViews(r -> {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }, saver, KEY, file, (f, text) -> {
                writing.countDown();
                try {
                    release.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
            long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
                .get("listedAt").getAsLong();
            // A first open refused: its loss is being written to the file, and the write is held.
            views.opened(s, "s1", ALICE, first.id(), listedAt - 10_000);
            assertTrue(writing.await(5, java.util.concurrent.TimeUnit.SECONDS));
            // Another refused meanwhile: remembered at once, never waiting for that write.
            request.submit(() -> views.opened(s, "s2", ALICE, c.id(), listedAt + 1)).get(2, java.util.concurrent.TimeUnit.SECONDS);
            ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
                () -> as(s, ADMIN, views).handle("charts.delete", deleteOf(c, listedAt)));
            assertEquals(ChartException.Code.UNCONFIRMED, e.code());
            assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
        } finally {
            release.countDown();
            saver.shutdownNow();
            request.shutdownNow();
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDatabaseThatHangsHoldsOneCountingThreadAndLosesOnlyTheOpensOfItsTables(TestDb db) throws Exception {
        java.util.concurrent.CountDownLatch never = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean hold = new java.util.concurrent.atomic.AtomicBoolean();
        AtomicInteger held = new AtomicInteger();
        ChartStore.ConnectionSource hanging = () -> {
            if (hold.get()) {
                held.incrementAndGet();
                try {
                    never.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new java.sql.SQLException("interrupted");
                }
            }
            return db.open();
        };
        ChartService hung = serviceOn(new ChartStore("pcu_", hanging, db, null, null, TableClaims.Owners.NONE, "plant|pcu_"), "hung");
        ChartRecord h = Charts.create(hung, ALICE, "On a database that hangs", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(hung);
        // Another configuration's chart table in the same database, which hangs for it too.
        ChartService beside = serviceOn(new ChartStore("pcu2_", hanging, db, null, null, TableClaims.Owners.NONE, "plant|pcu2_"), "beside");
        ChartRecord b = Charts.create(beside, ALICE, "Beside it", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(beside);
        assertEquals(hung.opens().countingLane(), beside.opens().countingLane(), "one database, one turn");
        // A chart table in another database.
        TestDb other = TestDb.h2("other" + System.nanoTime());
        ChartService fine = serviceOn(new ChartStore("pcu_", other, other, null, null, TableClaims.Owners.NONE,
            "lab|pcu_"), "fine");
        ChartRecord f = Charts.create(fine, ALICE, "On one that answers", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(fine);
        assertNotEquals(hung.opens().countingLane(), fine.opens().countingLane());
        hold.set(true);
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(ChartViews.THREADS);
        try {
            ChartViews views = new ChartViews(pool, Runnable::run, KEY, null);
            // The hung database's queue fills, and only it: past it the opens of its tables are lost.
            for (int i = 0; i <= ChartViews.MAX_WAITING_PER_DATABASE + 5; i++) {
                views.opened(i % 2 == 0 ? hung : beside, "h" + i, ChartUser.ANONYMOUS, i % 2 == 0 ? h.id() : b.id(),
                    NOW + i);
            }
            assertTrue(views.lostSince(hung.opens(), hung.opens().marked(), NOW) > 0 || views.lostSince(beside.opens(), beside.opens().marked(), NOW) > 0,
                "the hung database's opens past its queue are lost");
            // The other database's opens are still counted.
            views.opened(fine, "s1", BOB, f.id(), NOW);
            long until = System.currentTimeMillis() + 5_000;
            while (opensRows(other, "pcu_") == 0 && System.currentTimeMillis() < until) {
                Thread.sleep(20);
            }
            assertEquals(1, opensRows(other, "pcu_"), "counted beside the hung database");
            assertEquals(0, views.lostSince(fine.opens(), fine.opens().marked(), 0));
            assertEquals(1, held.get(), "the hung database holds one counting thread, however many tables it has");
        } finally {
            never.countDown();
            pool.shutdownNow();
        }
    }

    private ChartService serviceOn(ChartStore store, String idPrefix) {
        store.clock(clock::get);
        return new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(), List.of()),
            clock::get, () -> idPrefix + ids.incrementAndGet());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aCleanUpDeleteLeavesTheUsersOwnOpensOutAndIsConfirmedAgainAfterLostOpens(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord looked = Charts.create(s, BOB, "Looked at first", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord lost = Charts.create(s, BOB, "Its open was lost", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.concurrent.atomic.AtomicBoolean full = new java.util.concurrent.atomic.AtomicBoolean();
        ChartViews views = new ChartViews(r -> {
            if (full.get()) {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }
            r.run();
        }, KEY);
        long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        // The admin opened it to look at it before deleting it: no use, deleted.
        views.opened(s, "s1", ADMIN, looked.id(), NOW + 1);
        as(s, ADMIN, views).handle("charts.delete", deleteOf(looked, listedAt));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, looked.id()).status());
        // An open since the list was read was lost: asked to confirm again, then deleted.
        full.set(true);
        views.opened(s, "s2", ALICE, lost.id(), NOW + 2);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, views).handle("charts.delete", deleteOf(lost, listedAt)));
        assertEquals(ChartException.Code.UNCONFIRMED, e.code());
        assertEquals(ChartService.LOST_SINCE_LISTED, e.getMessage());
        assertEquals(ReadStatus.OK, s.open(BOB, lost.id()).status());
        // A confirmation of nothing the list said is no confirmation of that loss.
        JsonObject blind = deleteOf(lost, listedAt);
        blind.addProperty("confirmed", true);
        assertEquals(ChartException.Code.UNCONFIRMED, org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, views).handle("charts.delete", blind)).code());
        // The list read again says so, and a delete confirmed knowing it goes through.
        JsonObject again = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW + 2, again.get("opensLostSince").getAsLong());
        as(s, ADMIN, views).handle("charts.delete", deleteFrom(lost, again, true));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, lost.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDeletedChartIsListedForItsOwnerAndAdminsAndRestoredWhole(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Line 1 flows", "Line 1", Visibility.EVERYONE, List.of(),
            "{\"pens\":[]}");
        JsonObject gone = as(s, ALICE).handle("charts.delete", ChartTagsTest.json("{\"id\":\"" + c.id()
            + "\",\"revision\":" + c.revision() + "}"));
        // (The deletion a toast's Undo names.)
        assertEquals(NOW, gone.get("deletedAt").getAsLong());
        assertEquals(c.revision(), gone.get("revision").getAsLong());
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, c.id()).status());
        JsonObject mine = as(s, ALICE).handle("charts.deleted", new JsonObject());
        assertEquals(List.of(c.id()), ids(mine));
        JsonObject row = mine.getAsJsonArray("items").get(0).getAsJsonObject();
        assertTrue(row.get("mine").getAsBoolean());
        assertTrue(row.get("canRestore").getAsBoolean());
        assertEquals(NOW, row.get("deletedAt").getAsLong());
        // Alice deleted it: "you" to her, the login name to an admin only.
        assertTrue(row.get("deletedByYou").getAsBoolean());
        assertFalse(row.has("deletedBy"));
        assertEquals("Line 1", row.getAsJsonArray("tags").get(0).getAsString());
        assertEquals(ChartUsage.RESTORE_DAYS, mine.get("restoreDays").getAsInt());
        assertEquals(List.of(), ids(as(s, BOB).handle("charts.deleted", new JsonObject())), "not Bob's");
        JsonObject admin = as(s, ADMIN).handle("charts.deleted", new JsonObject());
        assertEquals(List.of(c.id()), ids(admin));
        JsonObject adminRow = admin.getAsJsonArray("items").get(0).getAsJsonObject();
        assertFalse(adminRow.get("mine").getAsBoolean());
        assertFalse(adminRow.get("deletedByYou").getAsBoolean());
        assertEquals("alice", adminRow.get("deletedBy").getAsString());
        assertFalse(mine.get("more").getAsBoolean());
        // Bob is told of no such chart.
        JsonObject req = restoreOf(row);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, BOB).handle("charts.restore", req));
        assertEquals(ChartException.Code.NOT_FOUND, e.code());
        // Another deletion than the one listed (its time or revision): nothing restored.
        for (String wrong : List.of("deletedAt", "revision")) {
            JsonObject other = restoreOf(row);
            other.addProperty(wrong, other.get(wrong).getAsLong() - 1);
            e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
                () -> as(s, ALICE).handle("charts.restore", other));
            assertEquals(ChartException.Code.CONFLICT, e.code(), wrong);
        }
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, c.id()).status());
        // Restored whole, a revision on.
        clock.set(NOW + DAY);
        JsonObject done = as(s, ALICE).handle("charts.restore", req);
        assertEquals(c.id(), done.get("id").getAsString());
        assertEquals("Line 1 flows", done.getAsJsonObject("chart").get("title").getAsString());
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
        ChartRecord back = s.open(BOB, c.id()).chart();
        assertEquals("{\"pens\":[]}", back.state());
        assertEquals(List.of("Line 1"), back.tags());
        assertEquals(c.revision() + 1, back.revision());
        try (var conn = db.open(); var st = conn.createStatement(); var rs = st.executeQuery(
                "SELECT deleted_by_key FROM pcu_chart WHERE chart_id = '" + c.id() + "'")) {
            assertTrue(rs.next());
            assertEquals(null, rs.getString(1), "who deleted it no longer kept");
        }
        assertEquals(List.of(), ids(as(s, ALICE).handle("charts.deleted", new JsonObject())));
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ALICE).handle("charts.restore", req));
        assertEquals(ChartException.Code.CONFLICT, e.code(), "not deleted");
        // A live chart Bob may not open is not found, never "not deleted".
        ChartRecord hidden = Charts.create(s, ALICE, "Alice's own", "", Visibility.PRIVATE, List.of(), "{}");
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, BOB).handle("charts.restore", ChartTagsTest.json("{\"id\":\"" + hidden.id()
                + "\",\"deletedAt\":1,\"revision\":" + hidden.revision() + "}")));
        assertEquals(ChartException.Code.NOT_FOUND, e.code());
        // Deleted longer than the days kept: neither listed nor restored.
        Charts.delete(s, ALICE, c.id());
        JsonObject again = restoreOf(as(s, ALICE).handle("charts.deleted", new JsonObject()).getAsJsonArray("items")
            .get(0).getAsJsonObject());
        clock.set(NOW + DAY + (ChartUsage.RESTORE_DAYS + 1) * DAY);
        assertEquals(List.of(), ids(as(s, ALICE).handle("charts.deleted", new JsonObject())));
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ALICE).handle("charts.restore", again));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        assertTrue(e.getMessage().contains("can no longer be restored"), e.getMessage());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anAdminRestoresAChartWhoseOwnerMayNoLongerSave(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Alice's", "", Visibility.PRIVATE, List.of(), "{}");
        Charts.delete(s, ALICE, c.id());
        // Saving now only for engineers: Alice sees her chart but may not restore it; the admin may.
        ChartStore store = Charts.store("pcu_", db, db);
        store.clock(clock::get);
        ChartService engineers = new ChartService(store, new ChartPermissions("Administrator", List.of("Engineer"),
            List.of(), List.of()), clock::get, () -> "e" + ids.incrementAndGet());
        JsonObject hers = as(engineers, ALICE).handle("charts.deleted", new JsonObject());
        assertFalse(hers.getAsJsonArray("items").get(0).getAsJsonObject().get("canRestore").getAsBoolean());
        JsonObject req = restoreOf(hers.getAsJsonArray("items").get(0).getAsJsonObject());
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(engineers, ALICE).handle("charts.restore", req));
        assertEquals(ChartException.Code.FORBIDDEN, e.code());
        as(engineers, ADMIN).handle("charts.restore", req);
        assertEquals(ReadStatus.OK, engineers.open(ALICE, c.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensPerWeekAndTheirTotalsComeFromOneRead(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Weekly", "", Visibility.EVERYONE, List.of(), "{}");
        // Long before the weeks shown, in the second week shown, and this week three times.
        clock.set(NOW - 300 * DAY);
        count(s, c.id(), BOB);
        clock.set(NOW - (ChartUsage.WEEKS - 2) * 7 * DAY);
        count(s, c.id(), ALICE);
        clock.set(NOW);
        count(s, c.id(), ALICE);
        count(s, c.id(), BOB);
        count(s, c.id(), BOB);
        JsonObject u = as(s, ALICE).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
        JsonArray weeks = u.getAsJsonArray("weeks");
        long sum = 0;
        for (var w : weeks) {
            sum += w.getAsJsonObject().get("opens").getAsLong();
        }
        assertEquals(sum, u.get("opens").getAsLong(), "the total is the weeks' sum");
        assertEquals(4, sum);
        assertEquals(2, u.get("viewers").getAsLong());
        JsonObject now = weeks.get(ChartUsage.WEEKS - 1).getAsJsonObject();
        assertEquals(3, now.get("opens").getAsLong());
        assertEquals(2, now.get("viewers").getAsLong());
        assertEquals(NOW, u.get("lastOpened").getAsLong());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void opensOfAWeekAfterTheLastShownAreNotInTheTotal(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Weekly ahead", "", Visibility.EVERYONE, List.of(), "{}");
        // An open of a week after now (a clock set back since, or a row written so): no bar shows it.
        clock.set(NOW + 14 * DAY);
        count(s, c.id(), BOB);
        clock.set(NOW);
        count(s, c.id(), ALICE);
        JsonObject u = as(s, ALICE).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
        long sum = 0;
        for (var w : u.getAsJsonArray("weeks")) {
            sum += w.getAsJsonObject().get("opens").getAsLong();
        }
        assertEquals(1, sum);
        assertEquals(sum, u.get("opens").getAsLong(), "the total is the bars' sum");
        assertEquals(1, u.get("viewers").getAsLong());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void whileOpensLostAreNotInTheFileACleanUpDeleteIsConfirmedWhateverTimeItsListWasReadFor(TestDb db)
            throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord a = Charts.create(s, BOB, "Its open was lost", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord b = Charts.create(s, BOB, "Listed after the loss", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.concurrent.atomic.AtomicBoolean fail = new java.util.concurrent.atomic.AtomicBoolean(true);
        ChartViews views = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, Runnable::run, KEY, file, (f, text) -> {
            if (fail.get()) {
                throw new java.io.IOException("No space left on device");
            }
            OpenLedger.writeFile(f, text);
        });
        // A: an open lost, and the file that keeps it cannot be written.
        views.opened(s, "s1", ALICE, a.id(), NOW);
        assertTrue(views.opensLostProblem().contains("No space left on device"), views.opensLostProblem());
        // B: the clean-up read after that loss says so, and a delete from it asks to be confirmed all the same.
        clock.set(NOW + 60_000);
        JsonObject list = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        long listedAt = list.get("listedAt").getAsLong();
        assertTrue(listedAt > NOW, "read after the loss");
        assertTrue(list.has("opensLostSince"), list.toString());
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, views).handle("charts.delete", deleteFrom(b, list, false)));
        assertEquals(ChartException.Code.UNCONFIRMED, e.code());
        assertEquals(ReadStatus.OK, s.open(BOB, b.id()).status());
        // Confirmed knowing what the list said: deleted, the file written or not.
        as(s, ADMIN, views).handle("charts.delete", deleteFrom(b, list, true));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, b.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aFileOfOpensLostThatCannotBeReadAtTheStartIsSaidAndEveryCleanUpDeleteIsConfirmed(TestDb db)
            throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        java.nio.file.Files.writeString(file, "not a line the gateway writes\n");
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "Never opened", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        ChartViews views = new ChartViews(Runnable::run, Runnable::run, KEY, file);
        assertTrue(views.opensLostProblem().contains(file.toString()), views.opensLostProblem());
        assertTrue(views.lossesUnknown());
        JsonObject list = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        long listedAt = list.get("listedAt").getAsLong();
        assertTrue(list.has("opensLostSince"), "when is unknown: the list says so");
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, views).handle("charts.delete", deleteOf(c, listedAt)));
        assertEquals(ChartException.Code.UNCONFIRMED, e.code());
        as(s, ADMIN, views).handle("charts.delete", deleteFrom(c, list, true));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, c.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aLossAnotherGatewayWritesToTheMarkersAfterTheListWasShownIsConfirmedFirst(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord lostOpen = Charts.create(s, BOB, "Opened on the other gateway", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord b = Charts.create(s, BOB, "Deleted from the list", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord c = Charts.create(s, BOB, "Counted later", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        // The other gateway: its own store and opens, one open lost before the list is read.
        ChartService other = service(db);
        java.util.concurrent.atomic.AtomicBoolean full = new java.util.concurrent.atomic.AtomicBoolean(true);
        ChartViews second = new ChartViews(r -> {
            if (full.get()) {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }
            r.run();
        }, KEY);
        second.opened(other, "s9", ALICE, lostOpen.id(), NOW);
        // This gateway lists: it knows of no loss.
        ChartViews views = new ChartViews(Runnable::run, KEY);
        clock.set(NOW + 60_000);
        JsonObject list = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertFalse(list.has("opensLostSince"), list.toString());
        // Then the other gateway counts again and writes its loss, from before the list, to the markers.
        full.set(false);
        second.opened(other, "s10", ALICE, c.id(), NOW + 61_000);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN, views).handle("charts.delete", deleteFrom(b, list, false)));
        assertEquals(ChartException.Code.UNCONFIRMED, e.code());
        assertEquals(ReadStatus.OK, s.open(BOB, b.id()).status());
        JsonObject again = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW, again.get("opensLostSince").getAsLong());
        as(s, ADMIN, views).handle("charts.delete", deleteFrom(b, again, true));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, b.id()).status());
    }

    @Test
    void aCountAskedForOneTableIsLostForItWhenTheConnectionReachesAnotherByThen() throws Exception {
        TestDb first = TestDb.h2("first" + System.nanoTime());
        TestDb second = TestDb.h2("second" + System.nanoTime());
        countingSince(service(second));
        java.util.concurrent.atomic.AtomicReference<TestDb> target = new java.util.concurrent.atomic.AtomicReference<>(first);
        ChartStore store = Charts.store("pcu_", () -> target.get().open(), first);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        ChartRecord c = Charts.create(s, ALICE, "Counted where it was asked", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        String firstTable = s.opens().tableIdentity();
        java.util.ArrayDeque<Runnable> queue = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(queue::add, KEY);
        views.opened(s, "s1", BOB, c.id(), NOW);
        // While it waits, the connection is set to another database with its own table of opens.
        target.set(second);
        queue.poll().run();
        assertEquals(0, opensRows(second), "nothing written to the other table");
        assertEquals(0, opensRows(first));
        assertNotEquals(firstTable, s.opens().tableIdentity(), "the table reached now");
        // Lost for the table it was asked for, not the one reached now.
        OpenLedger ledger = views.ledger();
        assertEquals(NOW, ledger.toKeep(firstTable).first());
        assertNull(ledger.toKeep(s.opens().tableIdentity()));
        // The next open is counted where the connection is now.
        views.opened(s, "s2", ALICE, c.id(), NOW + 1_000);
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(1, opensRows(second));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aFailureInACountsBookkeepingLosesItsOpenAndTheDatabaseKeepsItsTurns(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted after a failure", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        ChartViews views = new ChartViews(Runnable::run, KEY);
        java.util.concurrent.atomic.AtomicInteger jobs = new java.util.concurrent.atomic.AtomicInteger();
        views.beforeJob = () -> {
            if (jobs.incrementAndGet() == 1) {
                throw new IllegalStateException("injected");
            }
        };
        views.opened(s, "s1", BOB, c.id(), NOW);
        assertEquals(0, opensRows(db), "the first is not counted");
        assertEquals(NOW, views.lostSince(s.opens(), s.opens().marked(), NOW - DAY), "but lost");
        views.opened(s, "s2", ALICE, c.id(), NOW + 1_000);
        assertEquals(1, opensRows(db), "its database's turn handed on: the next is counted");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void countingStartsNoLaterThanTheFirstOpenCounted(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "First", "", Visibility.EVERYONE, List.of(), "{}");
        // An open whose time was taken a moment before the table is first written: it starts counting then.
        s.opens().countOpen(c.id(), viewer(BOB), NOW - 5_000, null);
        clock.set(NOW + 2 * ChartOpens.MARKERS_MAX_AGE_MS);
        assertEquals(NOW - 5_000, countingSince(s));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aCountingStartWrittenByAListMovesBackToAnOpenFromBeforeIt(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "First", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(NOW, countingSince(s), "a list wrote it now");
        // An open taken before the list, counted after it.
        s.opens().countOpen(c.id(), viewer(BOB), NOW - 5_000, null);
        assertEquals(NOW - 5_000, s.opens().countingSinceKnown());
        clock.set(NOW + 2 * ChartOpens.MARKERS_MAX_AGE_MS);
        assertEquals(NOW - 5_000, countingSince(s), "as stored");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aWriteThatWentThroughIsMadeThoughClosingItsStatementFails(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Before", "", Visibility.EVERYONE, List.of(), "{}");
        try (java.sql.Connection real = db.open()) {
            java.sql.Connection closeFails = (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(
                getClass().getClassLoader(), new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    Object out = m.invoke(real, args);
                    if (out instanceof java.sql.PreparedStatement ps) {
                        return java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                            new Class<?>[] {java.sql.PreparedStatement.class}, (p2, m2, a2) -> {
                                Object r = m2.invoke(ps, a2);
                                if (m2.getName().equals("close")) {
                                    throw new java.sql.SQLException("closing failed");
                                }
                                return r;
                            });
                    }
                    return out;
                });
            // By the statement's own result: made, the failure closing it only logged.
            assertEquals(1, ChartOpens.update(closeFails, "UPDATE pcu_chart SET title = ? WHERE chart_id = ?", 5,
                ps -> {
                    ps.setString(1, "After");
                    ps.setString(2, c.id());
                }));
        }
        assertEquals("After", s.open(ALICE, c.id()).chart().title());
    }

    @Test
    void anOpenTheQueueRefusesIsKeptInTheFileOnTheSaversThreadNeverTheRequests(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        java.nio.file.Path file = dir.resolve("opens-lost");
        List<Runnable> saves = new java.util.ArrayList<>();
        ChartViews views = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, saves::add, KEY, file);
        TestDb db = TestDb.h2("refused" + System.nanoTime());
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Refused", "", Visibility.EVERYONE, List.of(), "{}");
        views.opened(s, "s1", BOB, c.id(), NOW);
        assertFalse(java.nio.file.Files.exists(file), "not written on the request's thread");
        assertEquals(1, saves.size(), "handed to the saver");
        // Another lost before that save began is in the same one.
        views.opened(s, "s2", ALICE, c.id(), NOW + 10);
        assertEquals(1, saves.size());
        saves.remove(0).run();
        assertTrue(java.nio.file.Files.readString(file).startsWith(NOW + " " + (NOW + 10) + " "), "both kept");
        // One lost after that save began asks for the next.
        views.opened(s, "s3", BOB, c.id(), NOW + DAY);
        assertEquals(1, saves.size());
        ChartViews next = new ChartViews(Runnable::run, KEY, file);
        assertEquals(NOW, next.lostSince(s.opens(), s.opens().marked(), NOW - DAY));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anErrorWhileCountingLosesTheOpenAndGivesItsMinuteBack(TestDb db) throws Exception {
        java.util.concurrent.atomic.AtomicBoolean fail = new java.util.concurrent.atomic.AtomicBoolean();
        ChartStore store = Charts.store("pcu_", () -> {
            if (fail.get()) {
                throw new StackOverflowError("while counting");
            }
            return db.open();
        }, db);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "err" + ids.incrementAndGet());
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        List<Throwable> thrown = new java.util.ArrayList<>();
        ChartViews views = new ChartViews(r -> {
            try {
                r.run();
            } catch (Error e) {
                thrown.add(e);
            }
        }, KEY);
        fail.set(true);
        views.opened(s, "s1", BOB, c.id(), NOW);
        assertEquals(1, thrown.size(), "the Error goes on");
        assertEquals(NOW, views.lostSince(s.opens(), s.opens().marked(), NOW - DAY), "the open is lost");
        fail.set(false);
        views.opened(s, "s1", BOB, c.id(), NOW + 1_000);
        assertEquals(1, opensRows(db), "its minute given back: the next open is counted");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theMarkersOfOpensLostAreWrittenWhereAnUpdateCountsOnlyRowsChanged(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        s.opens().countOpen(c.id(), viewer(BOB), NOW, new ChartOpens.Lost(NOW - 5_000, NOW - 4_000));
        // A database that says an update of a marker that keeps its time changed no row: the first one keeps
        // NOW - 5000, the latest moves on all the same.
        ChartStore store = Charts.store("pcu_", () -> {
            java.sql.Connection real = db.open();
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    Object out = m.invoke(real, args);
                    if (out instanceof java.sql.PreparedStatement ps && args != null
                            && String.valueOf(args[0]).contains("SET last_at = CASE")) {
                        return java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                            new Class<?>[] {java.sql.PreparedStatement.class}, (p2, m2, a2) -> {
                                Object r = m2.invoke(ps, a2);
                                return m2.getName().equals("executeUpdate") ? 0 : r;
                            });
                    }
                    return out;
                });
        }, db);
        store.clock(clock::get);
        assertTrue(store.opens().countOpen(c.id(), viewer(ALICE), NOW + 1, new ChartOpens.Lost(NOW - 3_000, NOW - 1_000)),
            "the opens lost are in the markers");
        ChartService again = service(db);
        countingSince(again);
        assertEquals(new ChartOpens.Lost(NOW - 5_000, NOW - 1_000), again.opens().marked());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theTwoMarkersOfOpensLostAreWrittenTogetherOrNotAtAll(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        // The second marker's insert fails: the first is not left without it.
        java.util.concurrent.atomic.AtomicInteger inserts = new java.util.concurrent.atomic.AtomicInteger();
        ChartStore store = Charts.store("pcu_", () -> {
            java.sql.Connection real = db.open();
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    Object out;
                    try {
                        out = m.invoke(real, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                    if (out instanceof java.sql.PreparedStatement ps && args != null
                            && String.valueOf(args[0]).contains("VALUES (?, NULL, ?, ?, NULL, 0, ?)")) {
                        return java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                            new Class<?>[] {java.sql.PreparedStatement.class}, (p2, m2, a2) -> {
                                if (m2.getName().equals("executeUpdate") && inserts.incrementAndGet() == 2) {
                                    throw new java.sql.SQLException("disk full");
                                }
                                try {
                                    return m2.invoke(ps, a2);
                                } catch (java.lang.reflect.InvocationTargetException e) {
                                    throw e.getCause();
                                }
                            });
                    }
                    return out;
                });
        }, db);
        store.clock(clock::get);
        assertFalse(store.opens().countOpen(c.id(), viewer(ALICE), NOW + 1, new ChartOpens.Lost(NOW - 3_000, NOW - 1_000)),
            "the opens lost are not in the markers");
        assertEquals(2, inserts.get());
        ChartService again = service(db);
        countingSince(again);
        assertNull(again.opens().marked(), "neither marker written");
        // The next count writes both.
        assertTrue(again.opens().countOpen(c.id(), viewer(BOB), NOW + 2, new ChartOpens.Lost(NOW - 3_000, NOW - 1_000)));
        ChartService third = service(db);
        countingSince(third);
        assertEquals(new ChartOpens.Lost(NOW - 3_000, NOW - 1_000), third.opens().marked());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aLoneMarkerOfOpensLostErrsSafe(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        s.opens().countOpen(c.id(), viewer(ALICE), NOW + 1, new ChartOpens.Lost(NOW - 3_000, NOW - 1_000));
        // (Its latest gone, as a write from before both were written together could leave it.)
        db.exec("DELETE FROM pcu_chart_view WHERE view_id = '" + ChartOpens.LOST_LAST + "'");
        clock.addAndGet(ChartOpens.MARKERS_MAX_AGE_MS + 1);
        ChartService again = service(db);
        countingSince(again);
        // A lone first: opens lost from then until now.
        assertEquals(new ChartOpens.Lost(NOW - 3_000, clock.get()), again.opens().marked());
        // A lone latest: opens lost up to it, from as early as any.
        db.exec("DELETE FROM pcu_chart_view WHERE view_id = '" + ChartOpens.LOST_FIRST + "'");
        s.opens().countOpen(c.id(), viewer(BOB), NOW + 2, null);
        db.exec("INSERT INTO pcu_chart_view (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES ('"
            + ChartOpens.LOST_LAST + "', NULL, 0, 0, NULL, 0, " + (NOW - 500) + ")");
        ChartService third = service(db);
        countingSince(third);
        assertEquals(new ChartOpens.Lost(1, NOW - 500), third.opens().marked());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void markersOfOpensLostBeforeTheDaysKeptStartAgainOrFromTheirStart(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        long day = ChartUsage.DAY_MS;
        s.opens().countOpen(c.id(), viewer(BOB), NOW - 200 * day, new ChartOpens.Lost(NOW - 200 * day, NOW - 150 * day));
        // Both before the days kept: the markers start again from the opens lost now.
        s.opens().countOpen(c.id(), viewer(ALICE), NOW, new ChartOpens.Lost(NOW - 1_000, NOW - 1_000));
        ChartService again = service(db);
        countingSince(again);
        assertEquals(new ChartOpens.Lost(NOW - 1_000, NOW - 1_000), again.opens().marked());
        // A first before them with a latest within: the first moves up to their start.
        db.exec("UPDATE pcu_chart_view SET last_at = " + (NOW - 200 * day) + " WHERE view_id = '"
            + ChartOpens.LOST_FIRST + "'");
        s.opens().countOpen(c.id(), viewer(ADMIN), NOW + 1, new ChartOpens.Lost(NOW, NOW));
        ChartService third = service(db);
        countingSince(third);
        assertEquals(new ChartOpens.Lost(NOW - OpenLedger.KEEP_MS, NOW), third.opens().marked());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCountingStartKnownIsNeverMovedLaterByAnotherRead(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(NOW, countingSince(s));
        s.opens().countOpen(c.id(), viewer(BOB), NOW - 1_000, null);
        assertEquals(NOW - 1_000, s.opens().countingSinceKnown());
        // Its marker read later than that (as a read begun before the count would have it) moves nothing.
        db.exec("UPDATE pcu_chart_view SET last_at = " + (NOW + 5_000) + " WHERE view_id = '"
            + ChartOpens.COUNTING_SINCE + "'");
        clock.addAndGet(ChartOpens.MARKERS_MAX_AGE_MS + 1);
        assertEquals(NOW - 1_000, countingSince(s), "the earliest kept");
    }

    @Test
    void theLedgerForgetsPastItsBoundOnlyWhatTheMarkersHoldAndNoTableWithNothingWaiting() {
        OpenLedger ledger = new OpenLedger(null);
        for (int i = 0; i < OpenLedger.MAX_TABLES; i++) {
            ledger.lost("t" + i, NOW, NOW);
        }
        ledger.lost("one more", NOW, NOW);
        assertEquals(OpenLedger.MAX_TABLES + 1, ledger.tablesLost(), "none forgotten: no marker holds them");
        ledger.written("t0", ledger.toKeep("t0"));
        ledger.written("t1", ledger.toKeep("t1"));
        ledger.lost("t1", NOW + 1, NOW + 1);
        ledger.lost("another", NOW, NOW);
        assertEquals(OpenLedger.MAX_TABLES + 1, ledger.tablesLost(), "only t0 forgotten: t1 lost more since");
        assertEquals(null, ledger.toKeep("t0"));
        assertEquals(new ChartOpens.Lost(NOW, NOW + 1), ledger.toKeep("t1"));
        ledger.queued("t", "c", "v", NOW);
        ledger.queued("t", "c", "w", NOW + 1);
        ledger.dequeued("t", "c", "v", NOW);
        assertEquals(1, ledger.tablesWaiting());
        ledger.dequeued("t", "c", "w", NOW + 1);
        assertEquals(0, ledger.tablesWaiting(), "a table with nothing waiting is not kept");
    }

    @Test
    void theOpensOfTwoTablesOfOneNameInTwoDatabasesAreKeptApart() throws Exception {
        TestDb db = TestDb.h2("apart" + System.nanoTime());
        ChartStore one = new ChartStore("pcu_", db, db, "Charts", "key", TableClaims.Owners.NONE, "a1");
        ChartStore two = new ChartStore("pcu_", db, db, "Charts", "key", TableClaims.Owners.NONE, "b2");
        assertNotEquals(one.opens().usageTable(), two.opens().usageTable());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aRestoreIsRefusedWhenItsThirtyDaysEndBeforeTheWrite(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Just in time", "", Visibility.PRIVATE, List.of(), "{}");
        s.delete(() -> new ChartService.Rights(ALICE, s.permissions()), c.id(), c.revision(), null, () -> { });
        JsonObject row = as(s, ALICE).handle("charts.deleted", new JsonObject()).getAsJsonArray("items").get(0)
            .getAsJsonObject();
        long deletedAt = row.get("deletedAt").getAsLong();
        clock.set(deletedAt + ChartUsage.RESTORE_DAYS * DAY - 1);
        AtomicInteger asked = new AtomicInteger();
        ChartService.Guard guard = () -> {
            if (asked.incrementAndGet() == 2) {
                clock.addAndGet(2);
            }
            return new ChartService.Rights(ALICE, s.permissions());
        };
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> s.restore(guard, c.id(), deletedAt, row.get("revision").getAsLong(), r -> { }));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        assertTrue(e.getMessage().contains("can no longer be restored"), e.getMessage());
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, c.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void whoDeletedIsYouOnlyByIdentityProviderAndUsernameBoth(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartUser otherRoot = ChartUser.of("other", "root", List.of("Administrator"));
        ChartUser root = ChartUser.of("default", "root", List.of("Operator"));
        ChartRecord c = Charts.create(s, root, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        s.delete(() -> new ChartService.Rights(otherRoot, s.permissions()), c.id(), c.revision(), null, () -> { });
        JsonObject row = as(s, root).handle("charts.deleted", new JsonObject()).getAsJsonArray("items").get(0)
            .getAsJsonObject();
        assertFalse(row.get("deletedByYou").getAsBoolean(), "the same username of another identity provider");
        assertFalse(row.has("deletedBy"), "no login name to an owner who is not an admin");
        JsonObject asDeleter = as(s, otherRoot).handle("charts.deleted", new JsonObject()).getAsJsonArray("items")
            .get(0).getAsJsonObject();
        assertTrue(asDeleter.get("deletedByYou").getAsBoolean());
        // A row from before the column: not "you" for anyone.
        db.exec("UPDATE pcu_chart SET deleted_by_key = NULL WHERE chart_id = '" + c.id() + "'");
        assertFalse(as(s, otherRoot).handle("charts.deleted", new JsonObject()).getAsJsonArray("items").get(0)
            .getAsJsonObject().get("deletedByYou").getAsBoolean());
    }

    @Test
    void aCleanUpDeletesReadsOfTheOpensAreMadeInTheirDatabasesTurnNeverOnTheRequestsThread() throws Exception {
        TestDb db = TestDb.h2("delTurn" + System.nanoTime());
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "Nobody opens it", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            UsageThreads usage = new UsageThreads(pool);
            ChartViews views = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), Runnable::run, usage, KEY,
                java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost"));
            long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
                .get("listedAt").getAsLong();
            Thread request = Thread.currentThread();
            java.util.Set<Thread> readOn = java.util.concurrent.ConcurrentHashMap.newKeySet();
            ChartService.Guard guard = () -> {
                if (StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("openedSince")
                        || x.getMethodName().equals("countingSince")))) {
                    readOn.add(Thread.currentThread());
                }
                return new ChartService.Rights(ADMIN, s.permissions());
            };
            s.delete(guard, c.id(), c.revision(), new ChartService.CleanUp(listedAt, false, views), () -> { });
            assertEquals(ReadStatus.REMOVED, s.open(BOB, c.id()).status());
            assertFalse(readOn.isEmpty(), "the reads asked the grant");
            assertFalse(readOn.contains(request), "read on the usage threads");
        } finally {
            pool.shutdownNow();
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aLossBetweenTheChecksAndTheDeleteIsConfirmedFirst(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "Lost at the last moment", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        ChartViews views = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, KEY);
        long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        // The grant asked in the write's own check (within markDeleted): an open is lost just before it.
        AtomicInteger inWrite = new AtomicInteger();
        ChartService.Guard guard = () -> {
            boolean writing = StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("markDeleted")));
            if (writing && inWrite.incrementAndGet() == 1) {
                views.opened(s, "s9", ALICE, c.id(), NOW + 5);
            }
            return new ChartService.Rights(ADMIN, s.permissions());
        };
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> s.delete(guard, c.id(), c.revision(), new ChartService.CleanUp(listedAt, false, views), () -> { }));
        assertEquals(ChartException.Code.UNCONFIRMED, e.code());
        assertTrue(e.detail().get("opensLostSince").getAsLong() > 0, "the time it was refused for is told");
        assertEquals(1, inWrite.get(), "refused in the write's own check");
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
    }

    /** A connection whose markers read on {@code paused}'s thread stops once read, until {@code resume}. */
    private static java.sql.Connection pausingMarkers(java.sql.Connection real, Thread[] on,
            java.util.concurrent.CountDownLatch paused, java.util.concurrent.CountDownLatch resume) {
        ClassLoader l = ChartUsageTest.class.getClassLoader();
        return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(l, new Class<?>[] {java.sql.Connection.class},
            (proxy, m, args) -> {
                Object out = call(real, m, args);
                if (out instanceof java.sql.PreparedStatement ps && args != null
                        && String.valueOf(args[0]).contains("WHERE view_id IN (?, ?, ?)")) {
                    return java.lang.reflect.Proxy.newProxyInstance(l, new Class<?>[] {java.sql.PreparedStatement.class},
                        (p2, m2, a2) -> {
                            Object r = call(ps, m2, a2);
                            if (r instanceof java.sql.ResultSet rs && m2.getName().equals("executeQuery")) {
                                return java.lang.reflect.Proxy.newProxyInstance(l, new Class<?>[] {java.sql.ResultSet.class},
                                    (p3, m3, a3) -> {
                                        if (m3.getName().equals("close") && Thread.currentThread() == on[0]
                                                && paused.getCount() > 0) {
                                            // (Read, not yet taken: what a read begun before another holds.)
                                            paused.countDown();
                                            resume.await();
                                        }
                                        return call(rs, m3, a3);
                                    });
                            }
                            return r;
                        });
                }
                return out;
            });
    }

    private static Object call(Object on, java.lang.reflect.Method m, Object[] args) throws Throwable {
        try {
            return m.invoke(on, args);
        } catch (java.lang.reflect.InvocationTargetException e) {
            throw e.getCause();
        }
    }

    @Test
    void aCleanUpDeleteDecidesOnTheMarkersItReadNeverOnOnesAnOlderReadPutBack() throws Exception {
        TestDb db = TestDb.h2("markersRace" + System.nanoTime());
        clock.set(NOW - 200 * DAY);
        Thread[] counter = new Thread[1];
        java.util.concurrent.CountDownLatch paused = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch resume = new java.util.concurrent.CountDownLatch(1);
        ChartStore store = Charts.store("pcu_", () -> pausingMarkers(db.open(), counter, paused, resume), db);
        ChartService s = serviceOn(store, "race");
        ChartRecord c = Charts.create(s, BOB, "Nobody opens it", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord other = Charts.create(s, BOB, "Another", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        ChartViews views = new ChartViews(Runnable::run, KEY);
        long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        String table = s.opens().tableIdentity();
        // A count reads the markers (none lost yet) and stops before it takes what it read.
        AtomicReference<Throwable> failed = new AtomicReference<>();
        counter[0] = new Thread(() -> {
            try {
                s.opens().countOpen(other.id(), viewer(ALICE), NOW + 1, null, table);
            } catch (Throwable t) {
                failed.set(t);
            }
        });
        counter[0].start();
        assertTrue(paused.await(10, java.util.concurrent.TimeUnit.SECONDS));
        // Another gateway lost opens meanwhile, written to the markers.
        db.exec("INSERT INTO pcu_chart_view (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES ('"
            + ChartOpens.LOST_FIRST + "', NULL, 0, 0, NULL, 0, " + (NOW - 5_000) + ")");
        db.exec("INSERT INTO pcu_chart_view (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES ('"
            + ChartOpens.LOST_LAST + "', NULL, 0, 0, NULL, 0, " + (NOW - 4_000) + ")");
        // The delete reads the newer markers; the count then takes its older read before the delete decides.
        AtomicInteger resumed = new AtomicInteger();
        ChartService.Guard guard = () -> {
            if (StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("openedSince")))
                    && resumed.incrementAndGet() == 1) {
                resume.countDown();
                try {
                    counter[0].join(10_000);
                } catch (InterruptedException e) {
                    throw new IllegalStateException(e);
                }
            }
            return new ChartService.Rights(ADMIN, s.permissions());
        };
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> s.delete(guard, c.id(), c.revision(), new ChartService.CleanUp(listedAt, false, views), () -> { }));
        assertEquals(1, resumed.get(), "the count went on between the delete's read and its decision");
        assertNull(failed.get());
        assertEquals(ChartException.Code.UNCONFIRMED, e.code());
        assertEquals(NOW - 5_000, e.detail().get("opensLostSince").getAsLong(), "the loss it read itself");
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
        // (What is kept for the table was only widened: the count's older read did not narrow it.)
        assertTrue(s.opens().marked() != null && s.opens().marked().covers(new ChartOpens.Lost(NOW - 5_000, NOW - 4_000)),
            String.valueOf(s.opens().marked()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void twoOpensAMomentApartInEitherOrderAreOne(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord first = Charts.create(s, ALICE, "Later first", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord second = Charts.create(s, ALICE, "Earlier first", "", Visibility.EVERYONE, List.of(), "{}");
        long t = NOW + 30_000;
        // The later answer's request handled first, then the earlier one's, 10 ms apart.
        counting.opened(s, "s1", BOB, first.id(), t + 10);
        counting.opened(s, "s2", BOB, first.id(), t);
        counting.opened(s, "s1", BOB, second.id(), t);
        counting.opened(s, "s2", BOB, second.id(), t + 10);
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(1, item(list, first.id()).get("opens30").getAsLong(), "later, then earlier");
        assertEquals(1, item(list, second.id()).get("opens30").getAsLong(), "earlier, then later");
        // The next minute of the clock counts again.
        counting.opened(s, "s1", BOB, first.id(), (Math.floorDiv(t, ChartViews.SAME_OPEN_MS) + 1) * ChartViews.SAME_OPEN_MS);
        assertEquals(2, item(as(s, ALICE).handle("charts.list", new JsonObject()), first.id()).get("opens30").getAsLong());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void recentlyDeletedComesInPages(TestDb db) throws Exception {
        ChartService s = service(db);
        Charts.create(s, ALICE, "Kept", "", Visibility.PRIVATE, List.of(), "{}");
        int made = ChartService.MAX_DELETED + 1;
        for (int i = 0; i < made; i++) {
            db.exec("INSERT INTO pcu_chart (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, "
                + "share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at, tags) VALUES ('d"
                + i + "', 'default', 'alice', 'alice', 'Gone " + i + "', '', 'private', '[]', '{}', " + NOW + ", "
                + (NOW + i) + ", 'alice', 2, " + (NOW + i) + ", '[]')");
        }
        clock.set(NOW + DAY);
        JsonObject first = as(s, ALICE).handle("charts.deleted", new JsonObject());
        assertEquals(ChartService.MAX_DELETED, ids(first).size());
        assertTrue(first.get("more").getAsBoolean());
        assertEquals("d" + (made - 1), ids(first).get(0), "the last deleted first");
        JsonObject last = first.getAsJsonArray("items").get(ChartService.MAX_DELETED - 1).getAsJsonObject();
        JsonObject after = new JsonObject();
        after.addProperty("deletedAt", last.get("deletedAt").getAsLong());
        after.addProperty("id", last.get("id").getAsString());
        JsonObject req = new JsonObject();
        req.add("after", after);
        JsonObject next = as(s, ALICE).handle("charts.deleted", req);
        assertEquals(List.of("d0"), ids(next));
        assertFalse(next.get("more").getAsBoolean());
        assertEquals(List.of(), ids(as(s, BOB).handle("charts.deleted", new JsonObject())), "not Bob's");
        // An admin's page says whether more follow from its one statement: no second page is read.
        AtomicInteger pages = new AtomicInteger();
        ChartService.DeletedPage admins = s.recentlyDeleted(new ChartService.Rights(ADMIN, s.permissions()), null,
            pages::incrementAndGet);
        assertEquals(ChartService.MAX_DELETED, admins.items().size());
        assertTrue(admins.more());
        assertEquals(0, pages.get(), "one statement");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void noStatementNamesAQueryTwoLevelsOutAsOracleBefore12cAsks(TestDb db) throws Exception {
        ChartListTest.Recorder rec = new ChartListTest.Recorder(db);
        clock.set(NOW - 200 * DAY);
        ChartService s = serviceOn(Charts.store("pcu_", rec, db), "c");
        ChartRecord c = Charts.create(s, BOB, "Read every way", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        count(s, c.id(), ALICE);
        clock.set(NOW);
        as(s, ADMIN).handle("charts.list", new JsonObject());
        as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        as(s, ADMIN).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
        as(s, ADMIN).handle("charts.deleted", new JsonObject());
        assertTrue(rec.sql.stream().anyMatch(q -> q.contains("MAX(w.view_day)")), "the newest day was read");
        for (String q : rec.sql) {
            assertEquals(List.of(), outerReferences(q), q);
        }
        // The check itself: the form before, which named the chart table's alias two levels out.
        assertEquals(List.of("c"), outerReferences("SELECT c.chart_id, (SELECT MAX(v.last_at) FROM pcu_chart_view v "
            + "WHERE v.chart_id = c.chart_id AND view_day = (SELECT MAX(w.view_day) FROM pcu_chart_view w WHERE "
            + "w.chart_id = c.chart_id)) AS last_open FROM pcu_chart c WHERE c.chart_id IN (?)"));
    }

    private static final java.util.Set<String> SQL_WORDS = java.util.Set.of("WHERE", "GROUP", "ORDER", "JOIN", "ON",
        "UNION", "INNER", "LEFT", "RIGHT", "AS", "AND", "OR", "HAVING", "LIMIT", "SET", "VALUES");

    /**
     * The aliases a query's subqueries name further out than the query right around them (each once, in
     * the order met): what Oracle before 12c refuses.
     */
    static List<String> outerReferences(String sql) {
        final class Scope {
            final Scope parent;
            final java.util.Set<String> aliases = new java.util.HashSet<>();
            final List<String> refs = new java.util.ArrayList<>();

            Scope(Scope parent) {
                this.parent = parent;
            }
        }
        java.util.regex.Matcher m = java.util.regex.Pattern.compile(
            "\\(|\\)|[A-Za-z_][A-Za-z_0-9]*\\.[A-Za-z_][A-Za-z_0-9]*|[A-Za-z_][A-Za-z_0-9]*|'[^']*'|\\S").matcher(sql);
        List<String> t = new java.util.ArrayList<>();
        while (m.find()) {
            t.add(m.group());
        }
        Scope root = new Scope(null);
        List<Scope> all = new java.util.ArrayList<>(List.of(root));
        java.util.ArrayDeque<Scope> open = new java.util.ArrayDeque<>();
        java.util.function.Predicate<String> name = w -> w.matches("[A-Za-z_][A-Za-z_0-9]*")
            && !SQL_WORDS.contains(w.toUpperCase(java.util.Locale.ROOT));
        Scope cur = root;
        for (int i = 0; i < t.size(); i++) {
            String w = t.get(i);
            if (w.equals("(")) {
                open.push(cur);
                if (i + 1 < t.size() && t.get(i + 1).equalsIgnoreCase("SELECT")) {
                    cur = new Scope(cur);
                    all.add(cur);
                }
            } else if (w.equals(")")) {
                Scope closed = cur;
                cur = open.isEmpty() ? root : open.pop();
                // (A derived table's alias is the query's around it.)
                if (closed != cur && i + 1 < t.size() && name.test(t.get(i + 1))) {
                    cur.aliases.add(t.get(i + 1).toLowerCase(java.util.Locale.ROOT));
                }
            } else if ((w.equalsIgnoreCase("FROM") || w.equalsIgnoreCase("JOIN")) && i + 2 < t.size()
                    && name.test(t.get(i + 1)) && name.test(t.get(i + 2))) {
                cur.aliases.add(t.get(i + 2).toLowerCase(java.util.Locale.ROOT));
            } else if (w.contains(".")) {
                cur.refs.add(w.substring(0, w.indexOf('.')).toLowerCase(java.util.Locale.ROOT));
            }
        }
        java.util.LinkedHashSet<String> far = new java.util.LinkedHashSet<>();
        for (Scope sc : all) {
            for (String a : sc.refs) {
                boolean near = sc.aliases.contains(a) || sc.parent != null && sc.parent.aliases.contains(a);
                if (!near) {
                    far.add(a);
                }
            }
        }
        return List.copyOf(far);
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theFirstOpenOfANewDayCountsHoweverSoonAfterTheLast(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "On a wall", "", Visibility.EVERYONE, List.of(), "{}");
        long midnight = (ChartUsage.dayOf(NOW) + 1) * DAY;
        ChartViews views = new ChartViews(Runnable::run, KEY);
        views.opened(s, "s1", ALICE, c.id(), midnight - 10_000);
        views.opened(s, "s1", ALICE, c.id(), midnight - 5_000);
        assertEquals(1, opensRows(db), "twice in a minute of one day: once");
        views.opened(s, "s1", ALICE, c.id(), midnight + 5_000);
        assertEquals(2, opensRows(db), "the new day's first open counts, fifteen seconds after the last");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpensTableDroppedIsMadeAgainByACountAMinuteLater(TestDb db) throws Exception {
        clock.set(NOW - 40 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "Counted again", "", Visibility.EVERYONE, List.of(), "{}");
        count(s, c.id(), ALICE);
        clock.set(NOW);
        db.exec("DROP TABLE pcu_chart_view");
        org.junit.jupiter.api.Assertions.assertThrows(Exception.class, () -> count(s, c.id(), ALICE));
        // Within the minute the table is not checked again: the count fails as before.
        clock.set(NOW + 30_000);
        org.junit.jupiter.api.Assertions.assertThrows(Exception.class, () -> count(s, c.id(), ALICE));
        clock.set(NOW + ChartStore.SIDE_TABLE_RETRY_MILLIS + 1_000);
        count(s, c.id(), ALICE);
        assertEquals(1, opensRows(db), "the table made again, and the open counted in it");
        assertEquals(NOW + ChartStore.SIDE_TABLE_RETRY_MILLIS + 1_000, countingSince(s),
            "it counts from when it was made again, not from what was read of the table before");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCleanUpCountsItsThirtyDaysAgainOnATableWiped(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        Charts.create(s, BOB, "Old", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        assertEquals(1, ids(as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))).size());
        db.exec("DELETE FROM pcu_chart_view");
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertEquals(ChartException.Code.CONFLICT, e.code(), "counting starts again: the gate reads the table now");
    }

    @Test
    void aConfigurationThatTakesTheChartTableOverKeepsItsOpensLost() throws Exception {
        TestDb db = TestDb.h2("over" + System.nanoTime());
        ChartService before = serviceOn(new ChartStore("pcu_", db, db, "Charts", "key-a", TableClaims.Owners.NONE,
            "plant|pcu_"), "a");
        ChartService after = serviceOn(new ChartStore("pcu_", db, db, "Trends", "key-b", TableClaims.Owners.NONE,
            "plant|pcu_"), "b");
        assertEquals(before.opens().usageTable(), after.opens().usageTable(), "the chart table's, not its owner's");
        ChartViews views = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, KEY);
        views.opened(before, "s1", ALICE, "chart1", NOW);
        assertEquals(NOW, views.lostSince(after.opens(), after.opens().marked(), NOW - DAY), "the new owner's clean-up still warns");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aCleanUpDeleteIsStaleOnceTheOpensTheListWasBuiltFromAreGone(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "Listed", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        long listedAt = as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        // The opens table wiped after the list was read: what it was built from is gone.
        db.exec("DELETE FROM pcu_chart_view");
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.delete", deleteOf(c, listedAt)));
        assertEquals(ChartException.Code.STALE, e.code());
        assertEquals(ChartService.COUNTED_AGAIN_SINCE_LISTED, e.getMessage());
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
        // A table that has counted for fewer than ninety days, as long as the list allowed: deleted.
        clock.set(NOW - 41 * DAY);
        ChartService young = service(db, "pcu3_");
        ChartRecord y = Charts.create(young, BOB, "Young", "", Visibility.EVERYONE, List.of(), "{}");
        clock.set(NOW - 40 * DAY);
        countingSince(young);
        clock.set(NOW);
        long youngAt = as(young, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        as(young, ADMIN).handle("charts.delete", deleteOf(y, youngAt));
        assertEquals(ReadStatus.REMOVED, young.open(BOB, y.id()).status());
    }

    @Test
    void opensLostFollowTheTableWhereItIsWhateverItsConnectionIsCalled() throws Exception {
        TestDb db = TestDb.h2("renamed" + System.nanoTime());
        ChartService plant = serviceOn(new ChartStore("pcu_", db, db, "Charts", "key-a", TableClaims.Owners.NONE,
            "plant|pcu_"), "a");
        ChartService renamed = serviceOn(new ChartStore("pcu_", db, db, "Charts", "key-a", TableClaims.Owners.NONE,
            "plant-renamed|pcu_"), "b");
        countingSince(plant);
        countingSince(renamed);
        assertNotEquals(plant.opens().usageTable(), renamed.opens().usageTable());
        assertEquals(plant.opens().tableIdentity(), renamed.opens().tableIdentity(), "one table where it is");
        java.util.concurrent.atomic.AtomicBoolean refuse = new java.util.concurrent.atomic.AtomicBoolean(true);
        ChartViews views = new ChartViews(r -> {
            if (refuse.get()) {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }
            r.run();
        }, KEY);
        views.opened(plant, "s1", ALICE, "chart1", NOW);
        assertEquals(NOW, views.lostSince(renamed.opens(), renamed.opens().marked(), NOW - DAY), "the connection renamed still warns");
        // Lost before the table was reached: kept by the connection's name, then under where it is too.
        ChartService early = serviceOn(new ChartStore("pcu2_", db, db, "Early", "key-e", TableClaims.Owners.NONE,
            "plant|pcu2_"), "c");
        assertEquals(null, early.opens().tableIdentity());
        views.opened(early, "s1", ALICE, "chart2", NOW + 1_000);
        countingSince(early);
        ChartService later = serviceOn(new ChartStore("pcu2_", db, db, "Early", "key-e", TableClaims.Owners.NONE,
            "plant-renamed|pcu2_"), "d");
        countingSince(later);
        assertEquals(NOW + 1_000, views.lostSince(early.opens(), early.opens().marked(), NOW - DAY), "by its name and where it is");
        assertEquals(NOW + 1_000, views.lostSince(later.opens(), later.opens().marked(), NOW - DAY), "so another name sees it too");
    }

    @Test
    void anOpenOfAChartOfOneIdInAnotherTableCountsWithinTheMinute() throws Exception {
        TestDb db = TestDb.h2("twotables" + System.nanoTime());
        ChartService one = serviceOn(new ChartStore("pcu_", db, db, null, null, TableClaims.Owners.NONE, "plant|pcu_"),
            "x");
        ChartService two = serviceOn(new ChartStore("pcu2_", db, db, null, null, TableClaims.Owners.NONE,
            "plant|pcu2_"), "x");
        Charts.create(one, BOB, "One", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(two, BOB, "Two", "", Visibility.EVERYONE, List.of(), "{}");
        ChartViews views = new ChartViews(Runnable::run, KEY);
        views.opened(one, "s1", ALICE, "same", NOW);
        views.opened(two, "s1", ALICE, "same", NOW + 1_000);
        views.opened(two, "s1", ALICE, "same", NOW + 2_000);
        assertEquals(1, opensRows(db, "pcu_"));
        assertEquals(1, opensRows(db, "pcu2_"), "another table's chart of the same id is another chart");
    }

    @Test
    void shutdownWaitsForAStuckFileOnlySoLong() throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        java.util.concurrent.CountDownLatch writing = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch never = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.ExecutorService saver = java.util.concurrent.Executors.newSingleThreadExecutor();
        try {
            ChartViews views = new ChartViews(r -> {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }, saver, KEY, file, (f, text) -> {
                writing.countDown();
                try {
                    never.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            });
            // An open lost: its save is stuck in the file system, holding the file.
            views.opened(service(TestDb.h2("stuck" + System.nanoTime())), "s1", ALICE, "c1", NOW);
            assertTrue(writing.await(5, java.util.concurrent.TimeUnit.SECONDS));
            long t0 = System.nanoTime();
            views.shutdown();
            long took = (System.nanoTime() - t0) / 1_000_000;
            assertTrue(took < ChartViews.SAVE_WAIT_MS + 2_000, "shutdown took " + took + " ms");
            assertFalse(views.saveWithin(50), "the file is still not written");
        } finally {
            never.countDown();
            saver.shutdownNow();
        }
    }

    /** A restore of the deletion a row of Recently deleted shows. */
    private static JsonObject restoreOf(JsonObject row) {
        JsonObject req = new JsonObject();
        req.addProperty("id", row.get("id").getAsString());
        req.addProperty("deletedAt", row.get("deletedAt").getAsLong());
        req.addProperty("revision", row.get("revision").getAsLong());
        return req;
    }

    /** A delete from a clean-up list as the browser sends it: the list's times and the loss it showed. */
    private static JsonObject deleteFrom(ChartRecord c, JsonObject list, boolean confirmed) {
        JsonObject d = deleteOf(c, list.get("listedAt").getAsLong());
        d.addProperty("unusedSince", list.get("unusedSince").getAsLong());
        if (list.has("opensLostSince")) {
            d.addProperty("opensLostSince", list.get("opensLostSince").getAsLong());
        }
        if (confirmed) {
            d.addProperty("confirmed", true);
        }
        return d;
    }

    private static JsonObject deleteOf(ChartRecord c, long listedAt) {
        return ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"listedAt\":"
            + listedAt + "}");
    }

    private static JsonObject item(JsonObject list, String id) {
        for (var e : list.getAsJsonArray("items")) {
            if (e.getAsJsonObject().get("id").getAsString().equals(id)) {
                return e.getAsJsonObject();
            }
        }
        throw new AssertionError(id + " not in " + list);
    }

    @Test
    void opensLostSurviveARestartAfterAnOptionChangeAndTheirFileNamesNoUrl() throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        TestDb db = TestDb.h2("options" + System.nanoTime());
        TestDb before = db.reportingUrl(
            "jdbc:postgresql://Charts-DB.example:5432/trends?user=ign&password=S3cret-pw&ApplicationName=one");
        ChartService first = serviceOn(new ChartStore("pcu_", before, before, null, null, TableClaims.Owners.NONE,
            "plant|pcu_"), "a");
        countingSince(first);
        ChartViews run1 = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, Runnable::run, KEY, file);
        run1.opened(first, "s1", ALICE, "chart1", NOW);
        String text = java.nio.file.Files.readString(file);
        for (String named : List.of("S3cret", "password", "ign", "charts-db", "Charts-DB", "trends", "postgresql")) {
            assertFalse(text.contains(named), named + " in " + text);
        }
        if (file.getFileSystem().supportedFileAttributeViews().contains("posix")) {
            assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(
                java.nio.file.Files.getPosixFilePermissions(file)), "the gateway's own user alone, as the viewer key");
        }
        // Started again with the connection's options and password changed, and under another name.
        TestDb after = db.reportingUrl(
            "jdbc:postgresql://charts-db.example/trends?user=ign&password=Other-pw&ApplicationName=two&ssl=true");
        ChartService again = serviceOn(new ChartStore("pcu_", after, after, null, null, TableClaims.Owners.NONE,
            "plant-new|pcu_"), "b");
        countingSince(again);
        assertEquals(first.opens().tableIdentity(), again.opens().tableIdentity(), "one key for both");
        assertEquals(first.opens().countingLane(), again.opens().countingLane(), "one database, one turn");
        ChartViews run2 = new ChartViews(Runnable::run, Runnable::run, KEY, file);
        assertEquals(NOW, run2.lostSince(again.opens(), again.opens().marked(), NOW - DAY), "the loss is still known");
    }

    @Test
    void twoUrlFormsOfOneDatabaseShareItsOpensLostAndAnotherDatabaseOfTheSameUrlDoesNot() throws Exception {
        java.nio.file.Path file = java.nio.file.Files.createTempDirectory("pcu").resolve("opens-lost");
        TestDb db = TestDb.h2("forms" + System.nanoTime());
        // (Forms no rewriting of a URL ties together: a host's name and its address, another driver.)
        TestDb byName = db.reportingUrl("jdbc:postgresql://charts-db.example/trends");
        TestDb byAddress = db.reportingUrl("jdbc:pgsql://10.0.0.5:5432/trends?ssl=true");
        ChartService one = serviceOn(new ChartStore("pcu_", byName, byName, null, null, TableClaims.Owners.NONE,
            "plant|pcu_"), "a");
        ChartService two = serviceOn(new ChartStore("pcu_", byAddress, byAddress, null, null,
            TableClaims.Owners.NONE, "plant-by-address|pcu_"), "b");
        countingSince(one);
        countingSince(two);
        assertEquals(one.opens().tableIdentity(), two.opens().tableIdentity(), "the id the table holds");
        assertTrue(one.opens().tableIdentity().startsWith(ChartOpens.TABLE_ID_KEY));
        ChartViews run1 = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, Runnable::run, KEY, file);
        run1.opened(one, "s1", ALICE, "chart1", NOW);
        assertEquals(NOW, run1.lostSince(two.opens(), two.opens().marked(), NOW - DAY), "the other form sees the loss");
        // Another database, even of the very same URL: an id of its own, so not its loss.
        TestDb elsewhere = TestDb.h2("elsewhere" + System.nanoTime())
            .reportingUrl("jdbc:postgresql://charts-db.example/trends");
        ChartService other = serviceOn(new ChartStore("pcu_", elsewhere, elsewhere, null, null,
            TableClaims.Owners.NONE, "elsewhere|pcu_"), "c");
        countingSince(other);
        assertNotEquals(one.opens().tableIdentity(), other.opens().tableIdentity());
        ChartViews run2 = new ChartViews(Runnable::run, Runnable::run, KEY, file);
        assertEquals(NOW, run2.lostSince(two.opens(), two.opens().marked(), NOW - DAY), "kept over a restart by the table's id");
        assertEquals(0, run2.lostSince(other.opens(), other.opens().marked(), NOW - DAY), "another database: not its loss");
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT viewer FROM pcu_chart_view WHERE view_id = 'counting-since'")) {
            rs.next();
            assertEquals(one.opens().tableIdentity(), ChartOpens.TABLE_ID_KEY + rs.getString(1),
                "the id the counting start's row holds, written once");
        }
        // A marker from a build before ids: given one once, which every connection then reads.
        TestDb legacy = TestDb.h2("legacy" + System.nanoTime());
        ChartService before = serviceOn(new ChartStore("pcu_", legacy, legacy, null, null, TableClaims.Owners.NONE,
            "legacy|pcu_"), "d");
        countingSince(before);
        legacy.exec("UPDATE pcu_chart_view SET viewer = NULL WHERE view_id = 'counting-since'");
        ChartService a = serviceOn(new ChartStore("pcu_", legacy, legacy, null, null, TableClaims.Owners.NONE,
            "legacy-a|pcu_"), "e");
        ChartService b = serviceOn(new ChartStore("pcu_", legacy, legacy, null, null, TableClaims.Owners.NONE,
            "legacy-b|pcu_"), "f");
        countingSince(a);
        countingSince(b);
        assertTrue(a.opens().tableIdentity() != null);
        assertEquals(a.opens().tableIdentity(), b.opens().tableIdentity());
    }

    @Test
    void anonymousDailyOpensOfAChartCountOnceADayAndOpensOfTheUserAsBefore() throws Exception {
        TestDb db = TestDb.h2("anondaily" + System.nanoTime());
        ChartService s = serviceOn(new ChartStore("pcu_", db, db, null, null, TableClaims.Owners.NONE, "plant|pcu_"),
            "x");
        ChartRecord c = Charts.create(s, BOB, "Wall", "", Visibility.EVERYONE, List.of(), "{}");
        ChartViews views = new ChartViews(Runnable::run, KEY);
        // A wall of anonymous displays rolling into a new day: one count, not one each.
        for (int i = 0; i < 20; i++) {
            views.opened(s, "wall" + i, ChartUser.ANONYMOUS, c.id(), NOW + i * 1_000, true);
        }
        assertEquals(1, opensOf(db, c.id()));
        // An anonymous session that opens it itself counts as before (once a minute per session).
        views.opened(s, "kiosk", ChartUser.ANONYMOUS, c.id(), NOW + 30_000);
        assertEquals(2, opensOf(db, c.id()));
        // The next day counts once more; a signed-in user's daily open is their own.
        views.opened(s, "wall0", ChartUser.ANONYMOUS, c.id(), NOW + DAY, true);
        views.opened(s, "wall1", ChartUser.ANONYMOUS, c.id(), NOW + DAY + 1_000, true);
        views.opened(s, "alice", ALICE, c.id(), NOW + DAY + 2_000, true);
        assertEquals(4, opensOf(db, c.id()));
    }

    /** A service whose connections fail while {@code fail} is set and a frame of {@code method} is on the stack. */
    private ChartService failingIn(TestDb db, String method, java.util.concurrent.atomic.AtomicBoolean fail) {
        ChartStore store = Charts.store("pcu_", () -> {
            if (fail.get() && StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals(method)))) {
                throw new java.sql.SQLException("down");
            }
            return db.open();
        }, db);
        return serviceOn(store, method);
    }

    @Test
    void anAnonymousDailyOpenNotCountedGivesItsDayBack() throws Exception {
        TestDb db = TestDb.h2("anonslot" + System.nanoTime());
        java.util.concurrent.atomic.AtomicBoolean fail = new java.util.concurrent.atomic.AtomicBoolean();
        ChartService s = failingIn(db, "countOpen", fail);
        ChartRecord c = Charts.create(s, BOB, "Wall", "", Visibility.EVERYONE, List.of(), "{}");
        java.util.concurrent.atomic.AtomicBoolean refuse = new java.util.concurrent.atomic.AtomicBoolean();
        ChartViews views = new ChartViews(r -> {
            if (refuse.get()) {
                throw new java.util.concurrent.RejectedExecutionException("full");
            }
            r.run();
        }, KEY);
        // Its write failed: the next display that day counts.
        fail.set(true);
        views.opened(s, "wall0", ChartUser.ANONYMOUS, c.id(), NOW, true);
        fail.set(false);
        assertEquals(0, opensOf(db, c.id()));
        // Refused by the queue: the same.
        refuse.set(true);
        views.opened(s, "wall1", ChartUser.ANONYMOUS, c.id(), NOW + 1_000, true);
        refuse.set(false);
        assertEquals(0, opensOf(db, c.id()));
        views.opened(s, "wall2", ChartUser.ANONYMOUS, c.id(), NOW + 2_000, true);
        assertEquals(1, opensOf(db, c.id()), "counted by a later display");
        // Held once it went through: no other display that day.
        views.opened(s, "wall3", ChartUser.ANONYMOUS, c.id(), NOW + 3_000, true);
        assertEquals(1, opensOf(db, c.id()));
    }

    /** A chart whose open waits to be counted was opened: the clean-up leaves it out, its count made or not. */
    @ParameterizedTest
    @MethodSource("databases")
    void aChartWhoseOpenWaitsToBeCountedIsNotListedAsUnused(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord opened = Charts.create(s, BOB, "Opened", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord unused = Charts.create(s, BOB, "Unused", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.ArrayDeque<Runnable> turns = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(turns::add, KEY);
        views.opened(s, "s1", BOB, opened.id(), NOW);
        ChartService.Unused u = s.unused(ADMIN, 1, () -> { }, views);
        assertEquals(List.of(unused.id()), u.charts().stream().map(x -> x.chart().id()).toList());
        assertFalse(u.more(), "one was asked for, and only one is unused");
        // Counted: left out as before, by its row.
        while (!turns.isEmpty()) {
            turns.poll().run();
        }
        u = s.unused(ADMIN, 100, () -> { }, views);
        assertEquals(List.of(unused.id()), u.charts().stream().map(x -> x.chart().id()).toList());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aPruneGoesADayAtATimeInTurnsAndIsTriedAgainAnHourAfterItFailed(TestDb db) throws Exception {
        java.util.concurrent.atomic.AtomicBoolean fail = new java.util.concurrent.atomic.AtomicBoolean();
        ChartService s = failingIn(db, "pruneOldestDay", fail);
        ChartRecord c = Charts.create(s, ALICE, "Old", "", Visibility.EVERYONE, List.of(), "{}");
        for (int d = 0; d < 10; d++) {
            s.opens().countOpen(c.id(), viewer(ALICE), NOW - (ChartUsage.KEEP_DAYS + 1 + d) * DAY, null);
        }
        java.util.ArrayDeque<Runnable> turns = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(turns::add, KEY);
        String table = ChartViews.keyOf(s.opens());
        long day = ChartUsage.dayOf(NOW);
        // It fails: not taken as pruned, and not tried again within the hour.
        fail.set(true);
        views.opened(s, "s1", ALICE, c.id(), NOW);
        while (!turns.isEmpty()) {
            turns.poll().run();
        }
        fail.set(false);
        assertEquals(10, oldRows(db));
        assertTrue(String.valueOf(s.upkeepProblem()).startsWith("Opens older than " + ChartUsage.KEEP_DAYS
            + " days could not be removed from pcu_chart_view"), "the configuration's status says so: "
            + s.upkeepProblem());
        assertFalse(views.pruneDue(table, day, NOW + 60_000));
        views.opened(s, "s2", BOB, c.id(), NOW + 60_000);
        while (!turns.isEmpty()) {
            turns.poll().run();
        }
        assertEquals(10, oldRows(db), "not within the hour");
        // An hour later: seven days in one turn, after the count, the rest in the next.
        assertTrue(views.pruneDue(table, day, NOW + ChartViews.PRUNE_RETRY_MS));
        views.opened(s, "s3", ALICE, c.id(), NOW + ChartViews.PRUNE_RETRY_MS);
        turns.poll().run();
        assertEquals(10, oldRows(db), "not in the count's turn");
        turns.poll().run();
        assertEquals(10 - ChartViews.PRUNE_DAYS_PER_TURN, oldRows(db));
        assertTrue(views.pruneDue(table, day, NOW + ChartViews.PRUNE_RETRY_MS), "not done yet");
        turns.poll().run();
        assertEquals(0, oldRows(db));
        assertTrue(turns.isEmpty());
        assertFalse(views.pruneDue(table, day, NOW + ChartViews.PRUNE_RETRY_MS), "done for the day");
        assertEquals(null, s.upkeepProblem(), "no longer said once one went through");
    }

    /** A count still being made when shutdown takes it as lost, made after all: no longer lost. */
    @Test
    void aCountMadeAfterShutdownTookItAsLostIsNotLost(@org.junit.jupiter.api.io.TempDir java.nio.file.Path dir)
        throws Exception {
        TestDb db = TestDb.h2("late" + System.nanoTime());
        java.util.concurrent.CountDownLatch inCount = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch go = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean hold = new java.util.concurrent.atomic.AtomicBoolean();
        ChartStore store = Charts.store("pcu_", () -> {
            if (hold.get() && StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("countOpen")))) {
                hold.set(false);
                inCount.countDown();
                // (A driver that does not stop for an interrupt: the count ends after the time given.)
                while (true) {
                    try {
                        go.await();
                        break;
                    } catch (InterruptedException e) {
                        // (Ignored, as such a driver does.)
                    }
                }
            }
            return db.open();
        }, db);
        ChartService s = serviceOn(store, "late");
        ChartRecord c = Charts.create(s, BOB, "Late", "", Visibility.EVERYONE, List.of(), "{}");
        java.util.concurrent.ExecutorService threads = java.util.concurrent.Executors.newSingleThreadExecutor();
        ChartViews views = new ChartViews(threads, Runnable::run, UsageThreads.forTests(), KEY, dir.resolve("opens-lost"));
        hold.set(true);
        views.opened(s, "s1", BOB, c.id(), NOW);
        assertTrue(inCount.await(10, java.util.concurrent.TimeUnit.SECONDS));
        views.shutdown();
        assertEquals(NOW, views.lostSince(s.opens(), s.opens().marked(), NOW - DAY), "taken as lost while it is still being made");
        go.countDown();
        assertTrue(threads.awaitTermination(10, java.util.concurrent.TimeUnit.SECONDS));
        assertEquals(1, opensOf(db, c.id()));
        assertEquals(0, views.lostSince(s.opens(), s.opens().marked(), NOW - DAY), "counted after all: not lost");
    }

    private static long opensOf(TestDb db, String chartId) throws Exception {
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT SUM(opens) FROM pcu_chart_view WHERE chart_id = '" + chartId + "'")) {
            rs.next();
            return rs.getLong(1);
        }
    }
}
