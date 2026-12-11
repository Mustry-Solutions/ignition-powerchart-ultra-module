package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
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

    /** The markers as a list, a clean-up or a usage reads them (the counting start written now when none). */
    private static ChartOpens.Read markers(ChartService s) throws Exception {
        return s.opens().freshMarkers(ChartStore.Check.NONE, ChartStore.Check.NONE, () -> ChartStore.QUERY_TIMEOUT_S);
    }

    /** When the service's table started counting, read as a list reads it (written now when it has none). */
    private static long countingSince(ChartService s) throws Exception {
        return markers(s).since();
    }

    /** How many counting start markers the table holds (0: none written yet). */
    private static int markerRows(TestDb db) throws Exception {
        try (var conn = db.open(); var st = conn.createStatement(); var rs = st.executeQuery(
                "SELECT COUNT(*) FROM pcu_chart_view WHERE view_id = '" + ChartOpens.COUNTING_SINCE + "'")) {
            rs.next();
            return rs.getInt(1);
        }
    }

    /** The opens lost the table's markers hold, as a clean-up list or delete reads them (null: none). */
    private static ChartOpens.Lost markersOf(ChartService s) throws Exception {
        return markers(s).lost();
    }

    /**
     * Since when a clean-up list with the cut-off {@code since} warns that opens were lost (0: none), as it puts
     * that together: the markers it reads and what the gateway remembers of the table they are of.
     */
    private static long warned(ChartViews views, ChartService s, long since) throws Exception {
        ChartOpens.Read r = markers(s);
        return views.lostSince(r.table(), r.lost(), since);
    }

    /**
     * A chart's answer sent to be shown: counted for the id its opens table held as it was read. The id the
     * store read last stands for it here, read without a connection (some tests hold every connection); none
     * read yet, the chart is read as an open to be shown reads it.
     */
    private static void shown(ChartViews views, ChartService s, String session, ChartUser user, String id, long at) {
        shown(views, s, session, user, id, at, false);
    }

    private static void shown(ChartViews views, ChartService s, String session, ChartUser user, String id, long at,
            boolean daily) {
        String table = s == null ? null : s.opens().tableIdentity();
        if (s != null && table == null) {
            try {
                table = s.openShown(ADMIN, id).table();
            } catch (ChartException e) {
                table = null;
            }
        }
        views.opened(s, session, user, id, at, daily, table);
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
            // Another read of that database holding its turn: the weeks are left out at once, said why.
            java.util.concurrent.CountDownLatch held = new java.util.concurrent.CountDownLatch(1);
            usage.submit(s.opens().countingLane(), () -> {
                held.await();
                return null;
            });
            long started = System.currentTimeMillis();
            ChartService.Usage busy = s.usage(ALICE, c.id(), () -> { }, usage);
            assertEquals(null, busy.report());
            assertEquals(ChartList.USAGE_BUSY, busy.problem());
            assertEquals(ReadStatus.OK, busy.opened().status(), "the chart itself is told");
            assertTrue(System.currentTimeMillis() - started < 3_000, "no wait for the turn");
            // A list then: no counts, and marked busy, so the browser reads it once more soon.
            JsonObject list = as(s, ALICE, new ChartViews(pool, usage, KEY)).handle("charts.list", new JsonObject());
            assertEquals(ChartList.COUNTS_BUSY, list.get("usageProblem").getAsString());
            assertTrue(list.get("usageBusy").getAsBoolean());
            // The usage answer is marked busy too, so the dialog reads it again.
            JsonObject answer = as(s, ALICE, new ChartViews(pool, usage, KEY)).handle("charts.usage",
                ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
            assertTrue(answer.get("busy").getAsBoolean(), answer.toString());
            assertEquals(ChartList.USAGE_BUSY, answer.get("problem").getAsString());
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
            usage.submit("another database", () -> {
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
            usage.submit("another database", () -> {
                ran.countDown();
                return null;
            });
            assertTrue(ran.await(5, java.util.concurrent.TimeUnit.SECONDS), "the queue went on past it");
            assertEquals(before, asked.get(), "nothing of the weeks read, its scan never asked");
        } finally {
            pool.shutdownNow();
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
        // (As the read starts, before the counting start's statement and the weeks' on the same connection,
        // and before the chart is read again.)
        assertEquals(4, asked.get());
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
            if (asked.incrementAndGet() == 8) {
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
        shown(counting, s, "s1", ALICE, c.id(), NOW);
        assertEquals(2, opensRows(db), "the day 500 days ago went, the one within 400 stayed");
        // Once a day per table: a service made again over the same table (a configuration changed) does not.
        clock.set(NOW - 500 * DAY);
        count(s, c.id(), BOB);
        ChartService again = service(db);
        shown(counting, again, "s2", BOB, c.id(), NOW + 1);
        assertEquals(1, oldRows(db), "not pruned again on the same day");
        shown(counting, again, "s2", BOB, c.id(), NOW + DAY);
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
        shown(counting, s, "s2", BOB, c.id(), t);
        // (Bob in another session within the minute: the same person.)
        shown(counting, s, "s3", BOB, c.id(), t + 1_000);
        shown(counting, s, "s2", BOB, c.id(), t + 30_000);
        // Two anonymous sessions, one of them twice a minute apart: one viewer, three opens.
        shown(counting, s, "s8", null, c.id(), t + 30_000);
        shown(counting, s, "s9", null, c.id(), t + 30_000);
        shown(counting, s, "s9", null, c.id(), t + 30_000 + ChartViews.SAME_OPEN_MS);
        shown(counting, s, "s2", BOB, c.id(), t + 30_000 + ChartViews.SAME_OPEN_MS);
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
        shown(counting, s, "s1", BOB, c.id(), midnight + 5);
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
        assertEquals(0, markerRows(db));
        assertEquals(NOW - 10 * DAY, countingSince(s));
        clock.set(NOW);
        count(s, c.id(), BOB);
        // Read again by a store made later: the same start, not now.
        assertEquals(NOW - 10 * DAY, countingSince(service(db)));
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(NOW - 10 * DAY, list.get("countingSince").getAsLong());
        // (The clean-up offered by the gateway's clock: not yet, from 30 days after the start.)
        assertFalse(list.get("cleanUpReady").getAsBoolean());
        assertEquals(NOW + 20 * DAY, list.get("unusedFrom").getAsLong());
        assertEquals(NOW - 10 * DAY, list.get("unusedSince").getAsLong());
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
    void theCountingStartIsReadByEveryRequestNeverKept(TestDb db) throws Exception {
        clock.set(NOW);
        ChartService s = service(db);
        assertEquals(NOW, countingSince(s));
        try (var conn = db.open(); var st = conn.createStatement()) {
            st.executeUpdate("UPDATE pcu_chart_view SET last_at = " + (NOW - 40 * DAY) + " WHERE view_id = '"
                + ChartOpens.COUNTING_SINCE + "'");
        }
        // (The clock not moved on: nothing kept from the read before.)
        assertEquals(NOW - 40 * DAY, countingSince(s));
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(NOW - 40 * DAY, list.get("countingSince").getAsLong());
        assertTrue(list.get("cleanUpReady").getAsBoolean());
        assertEquals(NOW - 40 * DAY, list.get("unusedSince").getAsLong());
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
        // (The counts' statements fail; the counting start, read first on the same connection, does not.)
        ChartStore store = Charts.store("pcu_", () -> {
            java.sql.Connection real = db.open();
            if (!StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("openCounts")))) {
                return real;
            }
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    if (m.getName().equals("prepareStatement") && String.valueOf(args[0]).contains("SUM(opens)")) {
                        throw new java.sql.SQLException("the counts fail");
                    }
                    try {
                        return m.invoke(real, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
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
    void aCountingStartThatCannotBeWrittenIsAProblemNeverADayGuessed(TestDb db) throws Exception {
        // (As a connection's user without the right to insert: the counting start marker is never written.)
        ChartStore store = Charts.store("pcu_", () -> {
            java.sql.Connection real = db.open();
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    if (m.getName().equals("prepareStatement") && String.valueOf(args[0]).startsWith("INSERT INTO pcu_chart_view")
                            && String.valueOf(args[0]).contains("VALUES (?, NULL,")) {
                        throw new java.sql.SQLException("permission denied for table pcu_chart_view");
                    }
                    try {
                        return m.invoke(real, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
        }, db);
        ChartService s = serviceOn(store, "nomarker");
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(1, list.getAsJsonArray("items").size(), "the list itself goes on");
        assertTrue(list.get("usageProblem").getAsString().startsWith(ChartList.START_UNKNOWN), list.toString());
        assertFalse(list.has("countingSince"), "no start told, so no day guessed");
        assertFalse(list.getAsJsonArray("items").get(0).getAsJsonObject().has("opens30"));
        JsonObject usage = as(s, ALICE).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals("ok", usage.get("status").getAsString());
        assertTrue(usage.get("problem").getAsString().startsWith(ChartList.START_UNKNOWN), usage.toString());
        assertFalse(usage.has("weeks"));
        assertFalse(usage.has("countingSince"));
        // The clean-up stays unavailable.
        clock.addAndGet(200 * DAY);
        org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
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
    void eachChartTellsItsOwnerAsAKeyTheViewerMayKeep(TestDb db) throws Exception {
        ChartService s = service(db);
        Charts.create(s, BOB, "One", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, BOB, "Two", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, ALICE, "Three", "", Visibility.EVERYONE, List.of(), "{}");
        java.util.function.Function<SavedChartRequests, java.util.Map<String, String>> keys = (r) -> {
            java.util.Map<String, String> byTitle = new java.util.HashMap<>();
            try {
                r.handle("charts.list", new JsonObject()).getAsJsonArray("items").forEach(e -> byTitle.put(
                    e.getAsJsonObject().get("title").getAsString(), e.getAsJsonObject().get("personKey").getAsString()));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
            return byTitle;
        };
        java.util.Map<String, String> alice = keys.apply(as(s, ALICE));
        assertEquals(alice.get("One"), alice.get("Two"));
        assertNotEquals(alice.get("One"), alice.get("Three"));
        assertEquals(24, alice.get("One").length());
        // (The same after a gateway restart, unlike the ownerKey: the viewer key is kept in a file.)
        assertEquals(alice.get("One"), keys.apply(as(s, ALICE, new ChartViews(Runnable::run, KEY))).get("One"));
        // (Another viewer keeps another code for the same owner.)
        assertNotEquals(alice.get("One"), keys.apply(as(s, ADMIN)).get("One"));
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
        shown(views, s, "s1", BOB, c.id(), NOW - 1_000);
        assertEquals(0, opensRows(db));
        JsonObject lost = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(List.of(c.id()), ids(lost), "listed: its open was not counted");
        assertEquals(NOW - 1_000, lost.get("opensLostSince").getAsLong());
        full.set(false);
        shown(views, s, "s1", BOB, c.id(), NOW);
        assertEquals(1, opensRows(db), "counted: the lost open took no minute");
        // A count that fails is lost the same way.
        ChartRecord other = Charts.create(s, ALICE, "Other", "", Visibility.EVERYONE, List.of(), "{}");
        db.exec("DROP TABLE pcu_chart_view");
        shown(views, s, "s1", BOB, other.id(), NOW + 5_000);
        // (What the gateway remembers: the table, and so its markers, is gone.)
        String table = s.opens().tableIdentity();
        assertEquals(NOW - 1_000, views.lostSince(table, null, NOW - 90 * DAY), "since the first lost");
        assertEquals(0, views.lostSince(table, null, NOW + 6_000), "none lost after a later cut-off");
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
        shown(views, again, "s1", BOB, c.id(), clock.get());
        turns.poll().run();
        assertEquals(1, opensRows(db), "counted in its turn");
        assertFalse(hasViewIndex(db), "the index not in the count's turn");
        assertEquals(clock.get() + 5, views.listedAt(again.opens().tableIdentity(), clock.get() + 5), "nor does a count wait for it");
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
        assertEquals(NOW - 40 * DAY, countingSince(s));
        assertTrue(as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")).has("items"));
        // The connection of the same name set to another database: its own start, not the one kept.
        target.set(moved);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        // A count there neither takes the start of the database before.
        shown(counting, s, "s1", BOB, "any", clock.get());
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
        s.opens().freshMarkers(ChartStore.Check.NONE, steps::incrementAndGet, () -> ChartStore.QUERY_TIMEOUT_S);
        assertEquals(3, steps.get());
        assertTrue(s.opens().tableIdentity() != null, "the id written with the marker");
        // Stopped at the second: nothing written, the start not kept.
        TestDb freshDb = TestDb.h2("steps" + java.util.UUID.randomUUID());
        ChartService fresh = service(freshDb);
        Charts.create(fresh, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        AtomicInteger asked = new AtomicInteger();
        ChartException late = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> fresh.opens().freshMarkers(ChartStore.Check.NONE, () -> {
                if (asked.incrementAndGet() == 2) {
                    throw new ChartException(ChartException.Code.TIMEOUT, "late");
                }
            }, () -> ChartStore.QUERY_TIMEOUT_S));
        assertEquals(ChartException.Code.TIMEOUT, late.code());
        assertEquals(0, markerRows(freshDb));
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
        shown(run1, s, "s1", BOB, c.id(), NOW - 5_000);
        shown(run1, s, "s1", ALICE, c.id(), NOW - 3_000);
        // The next count that goes through writes them to the table's markers.
        ChartRecord other = Charts.create(s, ALICE, "Other", "", Visibility.EVERYONE, List.of(), "{}");
        full.set(false);
        shown(run1, s, "s2", BOB, other.id(), NOW);
        // A restart: another gateway run, nothing in memory, a store made again (its tables checked as the
        // gateway starts, ensureSchema, before a clean-up may read them: ChartStore.CleanUpTime).
        ChartViews run2 = new ChartViews(maybe, KEY);
        ChartStore checked = Charts.store("pcu_", db, db);
        checked.clock(clock::get);
        checked.ensureSchema();
        ChartService restarted = new ChartService(checked, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        JsonObject list = as(restarted, ADMIN, run2).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW - 5_000, list.get("opensLostSince").getAsLong());
        assertTrue(ids(list).contains(c.id()));
        // Lost again later: the markers keep the first and move the latest on.
        ChartService again = service(db);
        full.set(true);
        shown(run2, again, "s1", BOB, c.id(), NOW + 60_000);
        full.set(false);
        shown(run2, again, "s3", ALICE, other.id(), NOW + 61_000);
        ChartViews run3 = new ChartViews(maybe, KEY);
        ChartService third = service(db);
        countingSince(third);
        assertEquals(NOW - 5_000, warned(run3, third, NOW - 90 * DAY));
        assertEquals(NOW + 30_000, warned(run3, third, NOW + 30_000), "one lost after it");
        assertEquals(2, opensRows(db), "the markers are no opens");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void atShutdownTheCountsWaitingAreMadeAndThoseThatCannotBeAreLost(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        ChartViews views = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), UsageThreads.forTests(), KEY);
        shown(views, s, "s1", BOB, c.id(), NOW);
        shown(views, s, "s1", ALICE, c.id(), NOW);
        views.shutdown();
        assertEquals(2, opensRows(db), "both made within the time given");
        assertEquals(0, warned(views, s, 0));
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
        ChartViews stuck = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), UsageThreads.forTests(), KEY);
        shown(stuck, held, "s2", BOB, c.id(), NOW + 1_000);
        shown(stuck, held, "s2", ALICE, c.id(), NOW + 2_000);
        long start = System.nanoTime();
        stuck.shutdown();
        assertTrue((System.nanoTime() - start) / 1_000_000 < ChartViews.DRAIN_MS + 2_000, "it does not wait longer");
        hold.set(false);
        assertTrue(warned(stuck, held, NOW) > 0, "lost");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aCleanUpOnTablesNotKnownToBeReadyIsRefusedAsBusyAndStartsTheirCheck(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord unused = Charts.create(s, BOB, "Still unused", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord other = Charts.create(s, BOB, "Also unused", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        long listedAt = as(s, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        // (A store whose tables are not known to be ready, as after a claim failed on a passing error: a clean-up
        // has no time for their check, so it is refused as busy, changes nothing and starts the check on the usage
        // threads; asked again once it ran, with no list read in between, it goes through.)
        ChartStore store = Charts.store("pcu_", db, db);
        store.clock(clock::get);
        ChartService fresh = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        assertFalse(store.schemaReady());
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(fresh, ADMIN).handle("charts.list", ChartTagsTest.json("{\"unused\":true}")));
        assertEquals(ChartException.Code.BUSY, e.code());
        assertTrue(e.getMessage().endsWith(ChartStore.CHECKING), e.getMessage());
        assertNotEquals(ChartList.CLEAN_UP_BUSY, ChartStore.CHECKING);
        assertNotEquals(ChartService.DELETE_BUSY, ChartStore.CHECKING);
        assertEquals(ReadStatus.OK, s.open(BOB, unused.id()).status());
        readyOnItsOwn(store);
        as(fresh, ADMIN).handle("charts.delete", deleteOf(unused, listedAt));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, unused.id()).status());
        // The same from a delete first: refused, checked on its own, asked again.
        ChartStore second = Charts.store("pcu_", db, db);
        second.clock(clock::get);
        ChartService again = new ChartService(second, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(again, ADMIN).handle("charts.delete", deleteOf(other, listedAt)));
        assertEquals(ChartException.Code.BUSY, e.code());
        assertEquals(ChartStore.CHECKING, e.getMessage());
        assertEquals(ReadStatus.OK, s.open(BOB, other.id()).status());
        readyOnItsOwn(second);
        as(again, ADMIN).handle("charts.delete", deleteOf(other, listedAt));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, other.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCheckACleanUpStartsHoldsItsDatabasesTurnAndCountsOfThatStoreAreRefusedAtOnceMeanwhile(TestDb db)
            throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        Charts.create(s, BOB, "Still unused", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        // (A store whose tables are not known to be ready, its connections held while its check runs.)
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicBoolean hold = new java.util.concurrent.atomic.AtomicBoolean(true);
        ChartStore store = Charts.store("pcu_", () -> {
            if (hold.get()) {
                try {
                    release.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    throw new java.sql.SQLException("interrupted");
                }
            }
            return db.open();
        }, db);
        store.clock(clock::get);
        ChartService fresh = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(UsageThreads.THREADS);
        UsageThreads threads = new UsageThreads(pool);
        java.util.concurrent.ExecutorService counts = java.util.concurrent.Executors.newSingleThreadExecutor();
        ChartViews views = new ChartViews(counts, threads, KEY);
        try {
            ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
                () -> fresh.unused(ADMIN, 100, () -> { }, views));
            assertEquals(ChartException.Code.BUSY, e.code());
            String lane = store.opens().countingLane();
            long until = System.nanoTime() + 5_000_000_000L;
            while (!threads.busy(lane) && System.nanoTime() < until) {
                Thread.sleep(10);
            }
            // The check holds its database's turn, one thread: a read of that database is refused at once, a
            // list's counts of the store too, before they would wait for its lock; another database's is read.
            assertTrue(store.checking());
            assertTrue(threads.busy(lane));
            assertEquals(1, threads.databases());
            java.util.function.Supplier<ChartException> over = () -> new ChartException(ChartException.Code.TIMEOUT,
                "over");
            long before = System.nanoTime();
            org.junit.jupiter.api.Assertions.assertThrows(java.util.concurrent.RejectedExecutionException.class,
                () -> threads.inTurn(lane, clock::get, 5_000, 0, ChartStore.Check.NONE, over, (b, st, l) -> "read"));
            org.junit.jupiter.api.Assertions.assertThrows(java.util.concurrent.RejectedExecutionException.class, store::notBeingChecked);
            assertTrue(System.nanoTime() - before < 1_000_000_000L, "refused at once");
            assertEquals("other", threads.inTurn("another database", System::currentTimeMillis, 5_000, 0,
                ChartStore.Check.NONE, over, (b, st, l) -> "other"));
            hold.set(false);
            release.countDown();
            readyOnItsOwn(store);
            until = System.nanoTime() + 5_000_000_000L;
            while (threads.busy(lane) && System.nanoTime() < until) {
                Thread.sleep(10);
            }
            assertFalse(threads.busy(lane), "the turn given back");
            store.notBeingChecked();
            assertEquals(1, fresh.unused(ADMIN, 100, () -> { }, views).charts().size());
        } finally {
            release.countDown();
            pool.shutdownNow();
            counts.shutdownNow();
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void countsAreRefusedForACheckOnlyWhileTheTablesAreNotKnownToBeReady(TestDb db) throws Exception {
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(UsageThreads.THREADS);
        UsageThreads threads = new UsageThreads(pool);
        ChartStore store = Charts.store("pcu_", db, db);
        store.clock(clock::get);
        String lane = store.opens().countingLane();
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        try {
            // (Another read holds the database's turn: the check a clean-up starts waits for it.)
            java.util.concurrent.Future<Object> holding = threads.submit(lane, () -> {
                release.await();
                return null;
            });
            ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
                () -> store.find("none", new ChartStore.CleanUpTime(() -> 5, threads)));
            assertEquals(ChartStore.CHECKING, e.getMessage());
            assertTrue(store.checking());
            org.junit.jupiter.api.Assertions.assertThrows(java.util.concurrent.RejectedExecutionException.class,
                store::notBeingChecked);
            // Another use makes the tables ready meanwhile: the counts are read, though the check still waits.
            assertTrue(store.find("none", () -> 5).isEmpty());
            assertTrue(store.checking());
            store.notBeingChecked();
            release.countDown();
            holding.get(5, java.util.concurrent.TimeUnit.SECONDS);
            readyOnItsOwn(store);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
    }

    @Test
    void storesOfOneConnectionShareOneTurnBeforeTheirDatabaseIsReached() throws Exception {
        TestDb db = TestDb.h2("lanes" + System.nanoTime());
        ChartStore a = new ChartStore("pcu_", db, db, null, null, TableClaims.Owners.NONE, "plant|pcu_", "Plant");
        ChartStore b = new ChartStore("pcu2_", db, db, null, null, TableClaims.Owners.NONE, "plant|pcu2_", "PLANT");
        ChartStore c = new ChartStore("pcu_", db, db, null, null, TableClaims.Owners.NONE, "lab|pcu_", "Lab");
        ChartStore unnamed = new ChartStore("pcu_", db, db, null, null, TableClaims.Owners.NONE, "plant|pcu_");
        // (Not reached yet, as after a start while the database is down: the connection's name stands for it.)
        assertEquals(a.opens().countingLane(), b.opens().countingLane(), "one connection, one turn");
        assertNotEquals(a.opens().countingLane(), c.opens().countingLane());
        assertNotEquals(a.opens().countingLane(), unnamed.opens().countingLane());
        assertNotEquals(unnamed.opens().countingLane(),
            new ChartStore("pcu2_", db, db, null, null, TableClaims.Owners.NONE, "plant|pcu2_").opens().countingLane());
    }

    /** Waits (5 s at most) for the check a clean-up started on {@code store}'s tables to have made them ready. */
    private static void readyOnItsOwn(ChartStore store) throws InterruptedException {
        long until = System.nanoTime() + 5_000_000_000L;
        while ((store.checking() || !store.schemaReady()) && System.nanoTime() < until) {
            Thread.sleep(10);
        }
        assertFalse(store.checking());
        assertTrue(store.schemaReady());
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
        shown(counting, s, "s1", ALICE, opened.id(), NOW);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> as(s, ADMIN).handle("charts.delete", deleteOf(opened, listedAt)));
        assertEquals(ChartException.Code.CONFLICT, e.code());
        assertEquals(ChartService.OPENED_SINCE_LISTED, e.getMessage());
        assertEquals(ReadStatus.OK, s.open(BOB, opened.id()).status());
        // Opened, its count still waiting.
        java.util.ArrayDeque<Runnable> queue = new java.util.ArrayDeque<>();
        ChartViews slow = new ChartViews(queue::add, KEY);
        shown(slow, s, "s1", ALICE, waiting.id(), NOW + 1);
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
            ChartViews views = new ChartViews(pool, KEY);
            // The hung database's queue fills, and only it: past it the opens of its tables are lost.
            for (int i = 0; i <= ChartViews.MAX_WAITING_PER_DATABASE + 5; i++) {
                shown(views, i % 2 == 0 ? hung : beside, "h" + i, ChartUser.ANONYMOUS, i % 2 == 0 ? h.id() : b.id(),
                    NOW + i);
            }
            // (What the gateway remembers: the hung database's markers cannot be read.)
            assertTrue(views.lostSince(hung.opens().tableIdentity(), null, NOW) > 0
                || views.lostSince(beside.opens().tableIdentity(), null, NOW) > 0,
                "the hung database's opens past its queue are lost");
            // The other database's opens are still counted.
            shown(views, fine, "s1", BOB, f.id(), NOW);
            long until = System.currentTimeMillis() + 5_000;
            while (opensRows(other, "pcu_") == 0 && System.currentTimeMillis() < until) {
                Thread.sleep(20);
            }
            assertEquals(1, opensRows(other, "pcu_"), "counted beside the hung database");
            assertEquals(0, warned(views, fine, 0));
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
    void aCleanUpDeleteLeavesTheUsersOwnOpensOutAndOpensLostOnlyWarn(TestDb db) throws Exception {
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
        shown(views, s, "s1", ADMIN, looked.id(), NOW + 1);
        as(s, ADMIN, views).handle("charts.delete", deleteOf(looked, listedAt));
        assertEquals(ReadStatus.REMOVED, s.open(BOB, looked.id()).status());
        // An open since the list was read was lost: the list read again warns of it, and a delete goes through
        // (Restore is the way back, never a refusal).
        full.set(true);
        shown(views, s, "s2", ALICE, lost.id(), NOW + 2);
        JsonObject again = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"));
        assertEquals(NOW + 2, again.get("opensLostSince").getAsLong());
        as(s, ADMIN, views).handle("charts.delete", deleteOf(lost, listedAt));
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
        // (The gateway's clock as the page is put together: the browser counts the rest down from it.)
        assertEquals(NOW, mine.get("now").getAsLong());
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

    static Stream<String> kinds() {
        return Stream.of("h2", "sqlite");
    }

    private static TestDb fresh(String kind, String name) throws Exception {
        String n = name + System.nanoTime();
        return "h2".equals(kind) ? TestDb.h2(n) : TestDb.sqlite(n);
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDailyOpenCountsOnceAViewerChartAndDayFromAnySession(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        ChartViews views = new ChartViews(Runnable::run, KEY);
        String daily = "{\"id\":\"" + c.id() + "\",\"shown\":true,\"daily\":true}";
        SavedChartRequests.Read first = as(s, BOB, views).read("charts.open", ChartTagsTest.json(daily));
        // (Answered as any open: the gateway alone decides whether it counts.)
        assertFalse(first.send(true).has("alreadyCounted"));
        assertTrue(first.daily());
        views.opened(first.charts(), "s1", first.user(), first.shown(), NOW, first.daily(), first.table());
        assertEquals(1, opensOf(db, c.id()));
        // The same viewer an hour later, and from another session (a second display): counted nothing.
        for (String session : List.of("s1", "s2")) {
            clock.set(NOW + 3_600_000);
            SavedChartRequests.Read again = as(s, BOB, views).read("charts.open", ChartTagsTest.json(daily));
            assertFalse(again.send(true).has("alreadyCounted"), session);
            views.opened(again.charts(), session, again.user(), again.shown(), NOW + 3_600_000, again.daily(),
                again.table());
        }
        assertEquals(1, opensOf(db, c.id()));
        // An open the user makes is no daily one.
        SavedChartRequests.Read opened = as(s, BOB, views).read("charts.open",
            ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"));
        assertFalse(opened.daily());
        // The next UTC day by the gateway's clock: counted once more.
        clock.set(NOW + DAY);
        SavedChartRequests.Read next = as(s, BOB, views).read("charts.open", ChartTagsTest.json(daily));
        views.opened(next.charts(), "s2", next.user(), next.shown(), NOW + DAY, next.daily(), next.table());
        assertEquals(2, opensOf(db, c.id()));
        // A check of the chart on screen is no open, daily or not.
        assertNull(as(s, BOB, views).read("charts.open", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}")).shown());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDailyOpenTheGatewayNoLongerRemembersIsDecidedByTheViewersRowOfTheDay(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        // (Counted before a restart: a gateway that starts again remembers no daily open.)
        shown(new ChartViews(Runnable::run, KEY), s, "s1", BOB, c.id(), NOW, true);
        assertEquals(1, opensOf(db, c.id()));
        ChartViews restarted = new ChartViews(Runnable::run, KEY);
        shown(restarted, s, "s1", BOB, c.id(), NOW + 3_600_000, true);
        shown(restarted, s, "s2", BOB, c.id(), NOW + 7_200_000, true);
        assertEquals(1, opensOf(db, c.id()), "the row of the day is there: nothing written");
        // Another viewer's daily open is their own.
        shown(restarted, s, "s3", ADMIN, c.id(), NOW + 7_200_000, true);
        assertEquals(2, opensOf(db, c.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpenWhoseTableIdIsNotReadInTimeIsLostNeverCountedAndTakesNoMinute(TestDb db) throws Exception {
        // (The opens table locked, as by a prune's DELETE escalated to a table lock: the read of its id beside
        // the chart runs out of its own short time.)
        AtomicInteger timeout = new AtomicInteger(-1);
        java.util.concurrent.atomic.AtomicBoolean locked = new java.util.concurrent.atomic.AtomicBoolean();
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
                    if (!locked.get() || !m.getName().equals("prepareStatement")
                            || !String.valueOf(args[0]).startsWith("SELECT viewer FROM")
                            || !StackWalker.getInstance().walk(f -> f.anyMatch(x -> x.getMethodName().equals("tableOn")))) {
                        return out;
                    }
                    java.sql.PreparedStatement ps = (java.sql.PreparedStatement) out;
                    return java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                        new Class<?>[] {java.sql.PreparedStatement.class}, (p2, m2, a2) -> {
                            if (m2.getName().equals("setQueryTimeout")) {
                                timeout.set((Integer) a2[0]);
                            }
                            if (m2.getName().equals("executeQuery")) {
                                throw new java.sql.SQLTimeoutException("the opens table is locked");
                            }
                            try {
                                return m2.invoke(ps, a2);
                            } catch (java.lang.reflect.InvocationTargetException e) {
                                throw e.getCause();
                            }
                        });
                });
        }, db);
        ChartService s = serviceOn(store, "locked");
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        String table = s.opens().tableIdentity();
        assertNotNull(table);
        java.util.ArrayDeque<Runnable> queue = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(queue::add, KEY);
        locked.set(true);
        SavedChartRequests.Read r = as(s, BOB, views).read("charts.open",
            ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"));
        assertEquals(ChartOpens.TABLE_ON_TIMEOUT_S, timeout.get(), "its own short time, not the 30 s of a statement");
        assertEquals(1, ChartOpens.TABLE_ON_TIMEOUT_S);
        assertEquals(ChartOpens.NOT_READ, r.table(), "the chart opens all the same");
        views.opened(r.charts(), "s1", r.user(), r.shown(), NOW, r.daily(), r.table());
        assertTrue(queue.isEmpty(), "nothing queued: which table it goes in is not known");
        assertEquals(0, opensRows(db));
        assertEquals(NOW, views.ledger().toKeep(table).first(), "lost for the table read there last");
        assertEquals(0, views.ledger().tablesWaiting());
        // Still locked, a second open (the first marked the table to be checked again): not read either, lost
        // for that table too, never queued as a count without its id.
        clock.set(NOW + 2_000);
        SavedChartRequests.Read second = as(s, BOB, views).read("charts.open",
            ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"));
        assertEquals(ChartOpens.NOT_READ, second.table(), "a second failure is not taken for a table gone");
        views.opened(second.charts(), "s2", second.user(), second.shown(), NOW + 2_000, second.daily(), second.table());
        assertTrue(queue.isEmpty(), "no count, and the check again not due within its minute");
        assertEquals(NOW + 2_000, views.ledger().toKeep(table).last());
        // A minute on, still locked: lost again, and the table checked again on the counting threads, found.
        clock.set(NOW + ChartStore.SIDE_TABLE_RETRY_MILLIS + 5_000);
        SavedChartRequests.Read third = as(s, BOB, views).read("charts.open",
            ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"));
        assertEquals(ChartOpens.NOT_READ, third.table());
        views.opened(third.charts(), "s2", third.user(), third.shown(), clock.get(), third.daily(), third.table());
        assertEquals(1, queue.size(), "its check again, in its database's turn");
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertFalse(s.opens().recheckDue(), "found again");
        assertEquals(0, opensRows(db));
        assertEquals(0, views.ledger().tablesWaiting());
        // Unlocked, the same person's next open in that minute is counted: the lost one took no minute.
        clock.set(NOW);
        locked.set(false);
        SavedChartRequests.Read again = as(s, BOB, views).read("charts.open",
            ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"));
        assertEquals(table, again.table());
        views.opened(again.charts(), "s1", again.user(), again.shown(), NOW + 1_000, again.daily(), again.table());
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(1, opensRows(db));
    }

    @ParameterizedTest
    @MethodSource("kinds")
    void aConnectionSetToAFreshTableIsReadAndCountedThereNeverAsTheTableBefore(String kind) throws Exception {
        TestDb old = fresh(kind, "old");
        TestDb moved = fresh(kind, "fresh");
        java.util.concurrent.atomic.AtomicReference<TestDb> target = new java.util.concurrent.atomic.AtomicReference<>(old);
        ChartStore store = Charts.store("pcu_", () -> target.get().open(), old);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        // A table counting for 45 days, read as such.
        clock.set(NOW - 45 * DAY);
        Charts.create(s, ALICE, "Before", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(NOW - 45 * DAY, countingSince(s));
        clock.set(NOW);
        assertEquals(NOW - 45 * DAY, as(s, ALICE).handle("charts.list", new JsonObject()).get("countingSince").getAsLong());
        // The other database's tables, as a store there makes them, counting from now.
        countingSince(service(moved));
        target.set(moved);
        ChartRecord c = Charts.create(s, ALICE, "After", "", Visibility.EVERYONE, List.of(), "{}");
        // The first open there, through the open path: the id read beside the chart, never the one read before.
        java.util.ArrayDeque<Runnable> queue = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(queue::add, KEY);
        SavedChartRequests.Read r = as(s, BOB, views).read("charts.open",
            ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"));
        assertNotNull(r.table(), "the fresh table's id, read with the chart");
        views.opened(r.charts(), "s1", r.user(), r.shown(), NOW + 1_000, r.daily(), r.table());
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(1, opensRows(moved), "counted in the table the chart was read beside");
        assertEquals(0, opensRows(old));
        assertNull(views.ledger().toKeep(r.table()), "nothing lost");
        // The list and a chart's usage tell the fresh table's start, read with their counts.
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(NOW, list.get("countingSince").getAsLong(), "the fresh table's own start");
        assertEquals(1, list.getAsJsonArray("items").get(0).getAsJsonObject().get("opens30").getAsLong());
        JsonObject usage = as(s, ALICE).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals(NOW, usage.get("countingSince").getAsLong());
        assertEquals(1, usage.get("opens").getAsLong());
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
        shown(views, s, "s1", BOB, c.id(), NOW);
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
        shown(views, s, "s2", ALICE, c.id(), NOW + 1_000);
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(1, opensRows(second));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aCountThatFindsItsTableEmptiedInPlaceStartsCountingAgainAndDropsOpensAskedForTheOldTable(TestDb db)
            throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted before and after", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        java.util.ArrayDeque<Runnable> queue = new java.util.ArrayDeque<>();
        ChartViews views = new ChartViews(queue::add, KEY);
        shown(views, s, "s1", BOB, c.id(), NOW - 60_000);
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(1, opensRows(db));
        String before = s.opens().tableIdentity();
        assertNotNull(before);
        // An open asked for the table as it was, then the table emptied in place (its marker gone too).
        shown(views, s, "s2", ALICE, c.id(), NOW);
        db.exec("DELETE FROM pcu_chart_view");
        clock.set(NOW + 10_000);
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(0, opensRows(db), "not counted into the table that is there now");
        String after = s.opens().tableIdentity();
        assertNotNull(after, "a new marker, with an id of its own");
        assertNotEquals(before, after);
        assertEquals(NOW, views.ledger().toKeep(before).first(), "lost for the table it was asked for");
        assertNull(views.ledger().toKeep(after));
        assertEquals(NOW, countingSince(s), "counting from then, never from the start before");
        // The next open is counted in the table there now.
        shown(views, s, "s3", BOB, c.id(), NOW + 20_000);
        while (!queue.isEmpty()) {
            queue.poll().run();
        }
        assertEquals(1, opensRows(db));
        // A count of the table known by its cached start (no id asked) writes the marker anew when it is gone.
        db.exec("DELETE FROM pcu_chart_view");
        clock.set(NOW + 30_000);
        assertTrue(s.opens().countOpen(c.id(), viewer(ALICE), NOW + 30_000, null));
        assertEquals(1, opensRows(db));
        assertNotNull(s.opens().tableIdentity());
        assertNotEquals(after, s.opens().tableIdentity());
        assertEquals(NOW + 30_000, countingSince(s));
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
        shown(views, s, "s1", BOB, c.id(), NOW);
        assertEquals(0, opensRows(db), "the first is not counted");
        assertEquals(NOW, warned(views, s, NOW - DAY), "but lost");
        shown(views, s, "s2", ALICE, c.id(), NOW + 1_000);
        assertEquals(1, opensRows(db), "its database's turn handed on: the next is counted");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void countingStartsNoLaterThanTheFirstOpenCounted(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "First", "", Visibility.EVERYONE, List.of(), "{}");
        // An open whose time was taken a moment before the table is first written: it starts counting then.
        s.opens().countOpen(c.id(), viewer(BOB), NOW - 5_000, null);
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
        shown(views, s, "s1", BOB, c.id(), NOW);
        assertEquals(1, thrown.size(), "the Error goes on");
        fail.set(false);
        assertEquals(NOW, warned(views, s, NOW - DAY), "the open is lost");
        shown(views, s, "s1", BOB, c.id(), NOW + 1_000);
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
        assertEquals(new ChartOpens.Lost(NOW - 5_000, NOW - 1_000), markersOf(again));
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
        assertNull(markersOf(again), "neither marker written");
        // The next count writes both.
        assertTrue(again.opens().countOpen(c.id(), viewer(BOB), NOW + 2, new ChartOpens.Lost(NOW - 3_000, NOW - 1_000)));
        ChartService third = service(db);
        countingSince(third);
        assertEquals(new ChartOpens.Lost(NOW - 3_000, NOW - 1_000), markersOf(third));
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
        clock.addAndGet(1_000);
        ChartService again = service(db);
        countingSince(again);
        // A lone first: opens lost from then until now.
        assertEquals(new ChartOpens.Lost(NOW - 3_000, clock.get()), markersOf(again));
        // A lone latest: opens lost up to it, from as early as any.
        db.exec("DELETE FROM pcu_chart_view WHERE view_id = '" + ChartOpens.LOST_FIRST + "'");
        s.opens().countOpen(c.id(), viewer(BOB), NOW + 2, null);
        db.exec("INSERT INTO pcu_chart_view (view_id, chart_id, view_day, view_week, viewer, opens, last_at) VALUES ('"
            + ChartOpens.LOST_LAST + "', NULL, 0, 0, NULL, 0, " + (NOW - 500) + ")");
        ChartService third = service(db);
        countingSince(third);
        assertEquals(new ChartOpens.Lost(1, NOW - 500), markersOf(third));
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
        assertEquals(new ChartOpens.Lost(NOW - 1_000, NOW - 1_000), markersOf(again));
        // A first before them with a latest within: the first moves up to their start.
        db.exec("UPDATE pcu_chart_view SET last_at = " + (NOW - 200 * day) + " WHERE view_id = '"
            + ChartOpens.LOST_FIRST + "'");
        s.opens().countOpen(c.id(), viewer(ADMIN), NOW + 1, new ChartOpens.Lost(NOW, NOW));
        ChartService third = service(db);
        countingSince(third);
        assertEquals(new ChartOpens.Lost(NOW - OpenLedger.KEEP_MS, NOW), markersOf(third));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aTableEmptiedInPlaceShowsItsNewCountingStartAtItsNextRead(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Counted", "", Visibility.EVERYONE, List.of(), "{}");
        s.opens().countOpen(c.id(), viewer(BOB), NOW - 1_000, null);
        assertEquals(NOW - 1_000, countingSince(s));
        // Emptied in place: its marker goes, so the next read writes another with another id, from then; read
        // again at once, the clock not moved on (nothing kept from the read before).
        String before = s.opens().tableIdentity();
        db.exec("DELETE FROM pcu_chart_view");
        long later = clock.get();
        assertEquals(later, countingSince(s), "the new table's own start, never the earlier one of the table before");
        assertNotEquals(before, s.opens().tableIdentity());
        assertEquals(later, as(s, ALICE).handle("charts.list", new JsonObject()).get("countingSince").getAsLong());
        JsonObject usage = as(s, ALICE).handle("charts.usage", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals(later, usage.get("countingSince").getAsLong());
    }

    @Test
    void theLedgerKeepsEachTableByItsOwnIdAndNoTableWithNothingWaiting() {
        OpenLedger ledger = new OpenLedger();
        ledger.lost("t0", NOW, NOW);
        ledger.lost("t1", NOW, NOW);
        ledger.lost("t1", NOW + 1, NOW + 1);
        assertEquals(new ChartOpens.Lost(NOW, NOW), ledger.toKeep("t0"));
        assertEquals(new ChartOpens.Lost(NOW, NOW + 1), ledger.toKeep("t1"));
        assertNull(ledger.toKeep("t2"), "nothing of one table told of another");
        assertEquals(0, ledger.lostSince("t2", null, NOW - 1));
        // Forgotten once older than any clean-up asks about.
        ledger.forgetOld(NOW + 1 + OpenLedger.KEEP_MS + 1);
        assertEquals(0, ledger.tablesLost());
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
            ChartViews views = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), usage, KEY);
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
            s.delete(guard, c.id(), c.revision(), new ChartService.CleanUp(listedAt, views), () -> { });
            assertEquals(ReadStatus.REMOVED, s.open(BOB, c.id()).status());
            assertFalse(readOn.isEmpty(), "the reads asked the grant");
            assertFalse(readOn.contains(request), "read on the usage threads");
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void aCleanUpDeleteWhoseReadsOfTheOpensDidNotGetTheirTurnIsRefusedAsBusyWritingNothingAndGoesThroughAfter()
            throws Exception {
        TestDb db = TestDb.h2("delBusy" + System.nanoTime());
        clock.set(NOW - 200 * DAY);
        ChartStore store = Charts.store("pcu_", db, db);
        store.clock(clock::get);
        ChartService s = new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
        ChartRecord c = Charts.create(s, BOB, "Nobody opens it", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            UsageThreads usage = new UsageThreads(pool);
            ChartViews views = new ChartViews(java.util.concurrent.Executors.newSingleThreadExecutor(), usage, KEY);
            long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
                .get("listedAt").getAsLong();
            // (Another read of the database holds its turn throughout the delete's waits.)
            java.util.concurrent.CountDownLatch held = new java.util.concurrent.CountDownLatch(1);
            java.util.concurrent.Future<Object> other = usage.submit(store.opens().countingLane(), () -> {
                held.await();
                return null;
            });
            ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
                () -> s.delete(Charts.as(s, ADMIN), c.id(), c.revision(), new ChartService.CleanUp(listedAt, views),
                    () -> { }));
            // (Its own code: nothing was written, so it is no write that may have been made, and a retry goes.)
            assertEquals(ChartException.Code.BUSY, e.code());
            assertEquals("busy", e.key());
            assertEquals(ChartService.DELETE_BUSY, e.getMessage());
            assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status(), "nothing deleted");
            held.countDown();
            other.get(5, java.util.concurrent.TimeUnit.SECONDS);
            ChartException again = null;
            for (int i = 0; i < 50; i++) {
                try {
                    s.delete(Charts.as(s, ADMIN), c.id(), c.revision(), new ChartService.CleanUp(listedAt, views),
                        () -> { });
                    again = null;
                    break;
                } catch (ChartException busy) {
                    // (The turn is given back as the other read's task ends, a moment after its result.)
                    again = busy;
                    Thread.sleep(20);
                }
            }
            assertEquals(null, again);
            assertEquals(ReadStatus.REMOVED, s.open(BOB, c.id()).status());
        } finally {
            pool.shutdownNow();
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aCleanUpDeleteWhoseAdminRoleWentWhileItsOpensWereReadIsRefusedAsSuch(TestDb db) throws Exception {
        clock.set(NOW - 200 * DAY);
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, BOB, "Nobody opens it", "", Visibility.EVERYONE, List.of(), "{}");
        countingSince(s);
        clock.set(NOW);
        ChartViews views = new ChartViews(Runnable::run, KEY);
        long listedAt = as(s, ADMIN, views).handle("charts.list", ChartTagsTest.json("{\"unused\":true}"))
            .get("listedAt").getAsLong();
        ChartUser demoted = ChartUser.of(ADMIN.source(), ADMIN.userName(), List.of("Operator"));
        AtomicInteger asked = new AtomicInteger();
        // (An admin when the delete starts, no longer once its reads of the opens begin.)
        ChartService.Guard guard = () -> new ChartService.Rights(asked.incrementAndGet() == 1 ? ADMIN : demoted,
            s.permissions());
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> s.delete(guard, c.id(), c.revision(), new ChartService.CleanUp(listedAt, views), () -> { }));
        assertEquals(ChartException.Code.FORBIDDEN, e.code(), e.getMessage());
        assertFalse(e.getMessage().startsWith("Whether this chart was opened"), "the plain refusal");
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status(), "nothing deleted");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void twoOpensAMomentApartInEitherOrderAreOne(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord first = Charts.create(s, ALICE, "Later first", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord second = Charts.create(s, ALICE, "Earlier first", "", Visibility.EVERYONE, List.of(), "{}");
        long t = NOW + 30_000;
        // The later answer's request handled first, then the earlier one's, 10 ms apart.
        shown(counting, s, "s1", BOB, first.id(), t + 10);
        shown(counting, s, "s2", BOB, first.id(), t);
        shown(counting, s, "s1", BOB, second.id(), t);
        shown(counting, s, "s2", BOB, second.id(), t + 10);
        JsonObject list = as(s, ALICE).handle("charts.list", new JsonObject());
        assertEquals(1, item(list, first.id()).get("opens30").getAsLong(), "later, then earlier");
        assertEquals(1, item(list, second.id()).get("opens30").getAsLong(), "earlier, then later");
        // The next minute of the clock counts again.
        shown(counting, s, "s1", BOB, first.id(), (Math.floorDiv(t, ChartViews.SAME_OPEN_MS) + 1) * ChartViews.SAME_OPEN_MS);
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
        shown(views, s, "s1", ALICE, c.id(), midnight - 10_000);
        shown(views, s, "s1", ALICE, c.id(), midnight - 5_000);
        assertEquals(1, opensRows(db), "twice in a minute of one day: once");
        shown(views, s, "s1", ALICE, c.id(), midnight + 5_000);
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
        // (The table counting, with its id, as any a clean-up asks of.)
        countingSince(before);
        ChartViews views = new ChartViews(r -> {
            throw new java.util.concurrent.RejectedExecutionException("full");
        }, KEY);
        shown(views, before, "s1", ALICE, "chart1", NOW);
        assertEquals(NOW, warned(views, after, NOW - DAY), "the new owner's clean-up still warns");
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
        shown(views, plant, "s1", ALICE, "chart1", NOW);
        assertEquals(NOW, warned(views, renamed, NOW - DAY), "the connection renamed still warns");
        // Lost before the table had an id: its table starts counting no earlier than that open, so no clean-up
        // asks of it, and nothing is kept by a connection's name for another table to be told.
        ChartService early = serviceOn(new ChartStore("pcu2_", db, db, "Early", "key-e", TableClaims.Owners.NONE,
            "plant|pcu2_"), "c");
        assertEquals(null, early.opens().tableIdentity());
        shown(views, early, "s1", ALICE, "chart2", NOW + 1_000);
        countingSince(early);
        assertEquals(0, warned(views, early, NOW - DAY));
        assertEquals(NOW, warned(views, renamed, NOW - DAY), "the other table's as it was");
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
        shown(views, one, "s1", ALICE, "same", NOW);
        shown(views, two, "s1", ALICE, "same", NOW + 1_000);
        shown(views, two, "s1", ALICE, "same", NOW + 2_000);
        assertEquals(1, opensRows(db, "pcu_"));
        assertEquals(1, opensRows(db, "pcu2_"), "another table's chart of the same id is another chart");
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
    void twoUrlFormsOfOneDatabaseShareItsOpensLostAndAnotherDatabaseOfTheSameUrlDoesNot() throws Exception {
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
        }, KEY);
        shown(run1, one, "s1", ALICE, "chart1", NOW);
        assertEquals(NOW, warned(run1, two, NOW - DAY), "the other form sees the loss");
        // Another database, even of the very same URL: an id of its own, so not its loss.
        TestDb elsewhere = TestDb.h2("elsewhere" + System.nanoTime())
            .reportingUrl("jdbc:postgresql://charts-db.example/trends");
        ChartService other = serviceOn(new ChartStore("pcu_", elsewhere, elsewhere, null, null,
            TableClaims.Owners.NONE, "elsewhere|pcu_"), "c");
        countingSince(other);
        assertNotEquals(one.opens().tableIdentity(), other.opens().tableIdentity());
        assertEquals(0, warned(run1, other, NOW - DAY), "another database: not its loss");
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
            shown(views, s, "wall" + i, ChartUser.ANONYMOUS, c.id(), NOW + i * 1_000, true);
        }
        assertEquals(1, opensOf(db, c.id()));
        // An anonymous session that opens it itself counts as before (once a minute per session).
        shown(views, s, "kiosk", ChartUser.ANONYMOUS, c.id(), NOW + 30_000);
        assertEquals(2, opensOf(db, c.id()));
        // The next day counts once more; a signed-in user's daily open is their own.
        shown(views, s, "wall0", ChartUser.ANONYMOUS, c.id(), NOW + DAY, true);
        shown(views, s, "wall1", ChartUser.ANONYMOUS, c.id(), NOW + DAY + 1_000, true);
        shown(views, s, "alice", ALICE, c.id(), NOW + DAY + 2_000, true);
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
        shown(views, s, "wall0", ChartUser.ANONYMOUS, c.id(), NOW, true);
        fail.set(false);
        assertEquals(0, opensOf(db, c.id()));
        // Refused by the queue: the same.
        refuse.set(true);
        shown(views, s, "wall1", ChartUser.ANONYMOUS, c.id(), NOW + 1_000, true);
        refuse.set(false);
        assertEquals(0, opensOf(db, c.id()));
        shown(views, s, "wall2", ChartUser.ANONYMOUS, c.id(), NOW + 2_000, true);
        assertEquals(1, opensOf(db, c.id()), "counted by a later display");
        // Held once it went through: no other display that day.
        shown(views, s, "wall3", ChartUser.ANONYMOUS, c.id(), NOW + 3_000, true);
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
        shown(views, s, "s1", BOB, opened.id(), NOW);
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
        shown(views, s, "s1", ALICE, c.id(), NOW);
        while (!turns.isEmpty()) {
            turns.poll().run();
        }
        fail.set(false);
        assertEquals(10, oldRows(db));
        assertTrue(String.valueOf(s.upkeepProblem()).startsWith("Opens older than " + ChartUsage.KEEP_DAYS
            + " days could not be removed from pcu_chart_view"), "the configuration's status says so: "
            + s.upkeepProblem());
        assertFalse(views.pruneDue(table, day, NOW + 60_000));
        shown(views, s, "s2", BOB, c.id(), NOW + 60_000);
        while (!turns.isEmpty()) {
            turns.poll().run();
        }
        assertEquals(10, oldRows(db), "not within the hour");
        // An hour later: seven days in one turn, after the count, the rest in the next.
        assertTrue(views.pruneDue(table, day, NOW + ChartViews.PRUNE_RETRY_MS));
        shown(views, s, "s3", ALICE, c.id(), NOW + ChartViews.PRUNE_RETRY_MS);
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
    private static long opensOf(TestDb db, String chartId) throws Exception {
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT SUM(opens) FROM pcu_chart_view WHERE chart_id = '" + chartId + "'")) {
            rs.next();
            return rs.getLong(1);
        }
    }
}
