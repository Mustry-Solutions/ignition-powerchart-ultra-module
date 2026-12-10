package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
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

    private ChartService service(TestDb db) {
        AtomicInteger ids = new AtomicInteger();
        return new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), clock::get, () -> "chart" + ids.incrementAndGet());
    }

    private SavedChartRequests as(ChartService s, ChartUser user) {
        return new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", user, 5, RULES), Long.MAX_VALUE,
            clock::get, SavedChartRequests.MAX_LISTED);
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
        String alice = ChartViews.viewerOf(ALICE, "s1");
        String bob = ChartViews.viewerOf(BOB, "s2");
        // Forty days ago Bob opened it once; today Alice twice and Bob once.
        clock.set(NOW - 40 * DAY);
        s.countOpen(a.id(), bob);
        clock.set(NOW);
        s.countOpen(a.id(), alice);
        s.countOpen(a.id(), alice);
        s.countOpen(a.id(), bob);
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
        s.countOpen(mine.id(), ChartViews.viewerOf(ALICE, "s1"));
        clock.set(NOW);
        s.countOpen(mine.id(), ChartViews.viewerOf(ALICE, "s1"));
        s.countOpen(mine.id(), ChartViews.viewerOf(ADMIN, "s3"));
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

    @ParameterizedTest
    @MethodSource("databases")
    void opensOlderThanTheDaysKeptArePrunedAtMostOnceADay(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Old", "", Visibility.EVERYONE, List.of(), "{}");
        String v = ChartViews.viewerOf(ALICE, "s1");
        clock.set(NOW - 500 * DAY);
        s.countOpen(c.id(), v);
        clock.set(NOW - (ChartUsage.KEEP_DAYS - 1) * DAY);
        s.countOpen(c.id(), v);
        clock.set(NOW);
        s.countOpen(c.id(), v);
        try (var conn = db.open(); var st = conn.createStatement();
                var rs = st.executeQuery("SELECT COUNT(*) FROM pcu_chart_view")) {
            rs.next();
            assertEquals(2, rs.getInt(1), "the day 500 days ago went, the one within 400 stayed");
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOpenToBeShownIsCountedOncePerSessionChartAndMinute(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        // (Only an open to be shown names the chart to count; a check that it is still there does not.)
        SavedChartRequests r = as(s, BOB);
        assertEquals(c.id(), r.read("charts.open", ChartTagsTest.json("{\"id\":\"" + c.id() + "\",\"shown\":true}"))
            .shown());
        assertEquals(null, r.read("charts.open", ChartTagsTest.json("{\"id\":\"" + c.id() + "\"}")).shown());
        AtomicLong t = new AtomicLong(NOW);
        ChartViews views = new ChartViews(Runnable::run, t::get);
        views.opened(s, "s2", BOB, c.id());
        views.opened(s, "s2", BOB, c.id());
        t.addAndGet(30_000);
        views.opened(s, "s2", BOB, c.id());
        views.opened(s, "s9", null, c.id());
        t.addAndGet(ChartViews.SAME_OPEN_MS);
        views.opened(s, "s2", BOB, c.id());
        JsonObject item = item(as(s, ALICE).handle("charts.list", new JsonObject()), c.id());
        assertEquals(3, item.get("opens30").getAsLong(), "Bob twice a minute apart, an anonymous session once");
        assertEquals(2, item.get("viewers30").getAsLong());
        // (A viewer is a hash: a user's the same in every session, an anonymous session's its own.)
        assertEquals(ChartViews.viewerOf(BOB, "a"), ChartViews.viewerOf(BOB, "b"));
        assertNotEquals(ChartViews.viewerOf(null, "a"), ChartViews.viewerOf(null, "b"));
        assertFalse(ChartViews.viewerOf(BOB, "a").contains("bob"));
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

    private static JsonObject item(JsonObject list, String id) {
        for (var e : list.getAsJsonArray("items")) {
            if (e.getAsJsonObject().get("id").getAsString().equals(id)) {
                return e.getAsJsonObject();
            }
        }
        throw new AssertionError(id + " not in " + list);
    }
}
