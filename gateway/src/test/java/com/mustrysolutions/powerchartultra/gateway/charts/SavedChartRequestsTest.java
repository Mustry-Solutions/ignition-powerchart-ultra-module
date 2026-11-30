package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.sql.SQLException;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/** Saved-chart requests and their answers as the browser reads them. */
class SavedChartRequestsTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Operator"));
    static final AtomicInteger DB = new AtomicInteger();

    /** Connections that fail once a star has been stored (the database went away right after). */
    private final AtomicBoolean down = new AtomicBoolean();
    private final AtomicBoolean failAfterStar = new AtomicBoolean();

    private ChartService service() throws Exception {
        TestDb db = TestDb.h2("req" + DB.incrementAndGet());
        ChartStore.ConnectionSource source = () -> {
            if (down.get()) {
                throw new SQLException("Connection refused");
            }
            Connection c = db.open();
            return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Connection.class},
                (proxy, m, args) -> {
                    Object out;
                    try {
                        out = m.invoke(c, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                    if (m.getName().equals("prepareStatement") && String.valueOf(args[0]).startsWith("SELECT")) {
                        Runnable r = onRead.getAndSet(null);
                        if (r != null) {
                            r.run();
                        }
                    }
                    if (failAfterStar.get() && m.getName().equals("prepareStatement")
                            && String.valueOf(args[0]).startsWith("INSERT INTO pcu_favourite")) {
                        down.set(true);
                    }
                    return out;
                });
        };
        AtomicLong clock = new AtomicLong(1000);
        AtomicInteger ids = new AtomicInteger();
        store = new ChartStore("pcu_", source, db);
        return new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of()), clock::incrementAndGet,
            () -> "chart" + ids.incrementAndGet());
    }

    /** Run once at the next read of the chart database (a change made while a request reads). */
    private final AtomicReference<Runnable> onRead = new AtomicReference<>();
    private ChartStore store;

    private static SavedChartRequests requests(ChartService s, ChartUser u) {
        return new SavedChartRequests(s, u, 5, new PathRules(List.of("[default]Line1"), List.of()));
    }

    private static JsonObject json(String s) {
        return JsonParser.parseString(s).getAsJsonObject();
    }

    @Test
    void aStoredStarIsAcknowledgedWhenItsCountCannotBeReadAfterwards() throws Exception {
        ChartService s = service();
        ChartRecord c = s.create(BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        failAfterStar.set(true);
        JsonObject out = requests(s, ALICE).handle("charts.star", json("{\"id\":\"" + c.id() + "\",\"on\":true}"));
        assertTrue(out.get("starred").getAsBoolean());
        assertTrue(out.get("stars").isJsonNull(), out.toString());
        // (Said plainly, with a reference to the gateway log, never the database's own text.)
        assertTrue(out.get("countProblem").getAsString().contains("reference"), out.toString());
        assertFalse(out.get("countProblem").getAsString().contains("Connection refused"), out.toString());
        // (The star was stored.)
        down.set(false);
        failAfterStar.set(false);
        assertTrue(s.isStarred(ALICE, c.id()));
    }

    @Test
    void aStarAnswersWithTheCountOfASharedChart() throws Exception {
        ChartService s = service();
        ChartRecord c = s.create(BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        requests(s, BOB).handle("charts.star", json("{\"id\":\"" + c.id() + "\",\"on\":true}"));
        JsonObject out = requests(s, ALICE).handle("charts.star", json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals(2, out.get("stars").getAsInt());
        assertFalse(out.has("countProblem"));
    }

    @Test
    void aStateOutsideTheRulesIsNotSaved() throws Exception {
        ChartService s = service();
        assertThrows(ChartException.class, () -> requests(s, ALICE).handle("charts.create",
            json("{\"title\":\"x\",\"state\":{\"pens\":[{\"path\":\"[default]Line2/Flow\"}]}}")));
        assertEquals(0, s.list(ALICE).size());
        JsonObject out = requests(s, ALICE).handle("charts.create",
            json("{\"title\":\"Flows\",\"state\":{\"pens\":[{\"path\":\"[default]Line1/Flow\"}]}}"));
        JsonObject chart = out.getAsJsonObject("chart");
        assertEquals("Flows", chart.get("title").getAsString());
        assertTrue(chart.get("mine").getAsBoolean());
        assertEquals("[default]Line1/Flow", chart.getAsJsonObject("state").getAsJsonArray("pens").get(0)
            .getAsJsonObject().get("path").getAsString());
    }

    @Test
    void aDamagedStateOpensEmptyAndSaysSo() {
        ChartRecord r = new ChartRecord("c1", "default", "alice", "Alice", "T", "", Visibility.PRIVATE, List.of(),
            "{not json", 1, 2, "alice", 1, 0);
        JsonObject o = SavedChartRequests.full(r, new ChartService.Access(true, true, true));
        assertTrue(o.get("damaged").getAsBoolean());
        assertEquals(0, o.getAsJsonObject("state").size());
    }

    @Test
    void aWriteThatMayNoLongerHappenWhenItsTurnComesWritesNothing() throws Exception {
        ChartService s = service();
        ChartRecord c = s.create(ALICE, "Mine", "", Visibility.EVERYONE, List.of(), "{}");
        // (The chart switched to another configuration while these requests waited.)
        SavedChartRequests late = new SavedChartRequests(() -> {
            throw new ChartException(ChartException.Code.STALE, "configuration changed");
        });
        assertThrows(ChartException.class, () -> late.handle("charts.create", json("{\"title\":\"New\"}")));
        assertThrows(ChartException.class, () -> late.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Renamed\"}}")));
        assertThrows(ChartException.class, () -> late.handle("charts.star", json("{\"id\":\"" + c.id() + "\"}")));
        assertThrows(ChartException.class, () -> late.handle("charts.delete", json("{\"id\":\"" + c.id() + "\"}")));
        assertThrows(ChartException.class, () -> late.handle("charts.list", new JsonObject()));
        assertEquals(1, s.list(ALICE).size());
        assertEquals("Mine", s.list(ALICE).get(0).title());
        assertFalse(s.isStarred(ALICE, c.id()));
    }

    // ----- what changes while a request waits applies to it -----

    static final ChartUser CAROL = ChartUser.of("default", "carol", List.of("Administrator"));
    private static final PathRules RULES = new PathRules(List.of("[default]Line1"), List.of());

    /** What the requests are granted: swapped while one runs, as an edit on the gateway page would. */
    private final AtomicReference<SavedChartRequests.Grant> grant = new AtomicReference<>();

    private SavedChartRequests granted(ChartService s, ChartUser u) {
        grant.set(new SavedChartRequests.Grant(s, "db|pcu_", u, 5, RULES));
        return new SavedChartRequests(grant::get);
    }

    /** The admin role becomes another one: Carol (Administrator) is no admin any more. */
    private void adminRoleChanged(String storage) {
        SavedChartRequests.Grant g = grant.get();
        grant.set(new SavedChartRequests.Grant(new ChartService(store, new ChartPermissions("Supervisor", List.of(),
            List.of())), storage, g.user(), g.maxPens(), g.rules()));
    }

    @Test
    void aPrivateChartOpenedWhileTheAdminRoleChangesIsNotSent() throws Exception {
        ChartService s = service();
        ChartRecord c = s.create(BOB, "Bob's secret", "", Visibility.PRIVATE, List.of(), "{\"pens\":[]}");
        SavedChartRequests r = granted(s, CAROL);
        // (As an admin, Carol may open it; the role changes while the chart is read.)
        onRead.set(() -> adminRoleChanged("db|pcu_"));
        JsonObject out = r.handle("charts.open", json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals("noAccess", out.get("status").getAsString(), out.toString());
        assertFalse(out.has("chart"));
        assertFalse(out.toString().contains("secret"), out.toString());
    }

    @Test
    void aListReadWhileTheAdminRoleChangesHoldsOnlyWhatTheUserMayReadNow() throws Exception {
        ChartService s = service();
        s.create(BOB, "Bob's secret", "", Visibility.PRIVATE, List.of(), "{}");
        s.create(BOB, "Bob's shared", "", Visibility.EVERYONE, List.of(), "{}");
        SavedChartRequests r = granted(s, CAROL);
        assertEquals(2, r.handle("charts.list", new JsonObject()).getAsJsonArray("items").size());
        onRead.set(() -> adminRoleChanged("db|pcu_"));
        JsonObject out = r.handle("charts.list", new JsonObject());
        assertEquals(1, out.getAsJsonArray("items").size(), out.toString());
        assertFalse(out.toString().contains("secret"), out.toString());
        // (And what is shown says what Carol may do now: no edit of Bob's chart.)
        assertFalse(out.getAsJsonArray("items").get(0).getAsJsonObject().get("canEdit").getAsBoolean());
    }

    @Test
    void aWriteWaitingWhileTheAdminRoleChangesRunsUnderTheRoleInForceThen() throws Exception {
        ChartService s = service();
        ChartRecord c = s.create(BOB, "Bob's", "", Visibility.EVERYONE, List.of(), "{}");
        // (The request arrived while Carol was admin; the role changed while it waited for its turn.)
        SavedChartRequests r = granted(s, CAROL);
        adminRoleChanged("db|pcu_");
        var e = assertThrows(ChartException.class, () -> r.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Carol's\"}}")));
        assertEquals(ChartException.Code.FORBIDDEN, e.code());
        assertThrows(ChartException.class, () -> r.handle("charts.delete", json("{\"id\":\"" + c.id() + "\"}")));
        assertEquals("Bob's", s.open(BOB, c.id()).chart().title());
    }

    @Test
    void aStateOutsideTheBrowseRootsInForceWhenItIsWrittenIsNotSaved() throws Exception {
        ChartService s = service();
        SavedChartRequests r = granted(s, ALICE);
        SavedChartRequests.Grant g = grant.get();
        grant.set(new SavedChartRequests.Grant(g.charts(), g.storage(), g.user(), g.maxPens(),
            new PathRules(List.of("[default]Line2"), List.of())));
        assertThrows(ChartException.class, () -> r.handle("charts.create",
            json("{\"title\":\"Flows\",\"state\":{\"pens\":[{\"path\":\"[default]Line1/Flow\"}]}}")));
        assertEquals(0, s.list(ALICE).size());
    }

    @Test
    void aRequestWhoseChartTableChangedMeanwhileIsRefusedAsStale() throws Exception {
        ChartService s = service();
        ChartRecord c = s.create(BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        SavedChartRequests r = granted(s, ALICE);
        onRead.set(() -> adminRoleChanged("otherdb|pcu_"));
        var e = assertThrows(ChartException.class, () -> r.handle("charts.open", json("{\"id\":\"" + c.id() + "\"}")));
        assertEquals(ChartException.Code.STALE, e.code());
    }
}
