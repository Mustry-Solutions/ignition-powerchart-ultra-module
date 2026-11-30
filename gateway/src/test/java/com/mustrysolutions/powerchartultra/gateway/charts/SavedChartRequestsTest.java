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

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.history.PathRules;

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
                    if (failAfterStar.get() && m.getName().equals("prepareStatement")
                            && String.valueOf(args[0]).startsWith("INSERT INTO pcu_favourite")) {
                        down.set(true);
                    }
                    return out;
                });
        };
        AtomicLong clock = new AtomicLong(1000);
        AtomicInteger ids = new AtomicInteger();
        return new ChartService(new ChartStore("pcu_", source, db),
            new ChartPermissions("Administrator", List.of(), List.of()), clock::incrementAndGet, () -> "chart" + ids.incrementAndGet());
    }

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
        SavedChartRequests late = new SavedChartRequests(s, ALICE, 5, new PathRules(List.of(), List.of()), () -> {
            throw new IllegalStateException("configuration changed");
        });
        assertThrows(IllegalStateException.class, () -> late.handle("charts.create", json("{\"title\":\"New\"}")));
        assertThrows(IllegalStateException.class, () -> late.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Renamed\"}}")));
        assertThrows(IllegalStateException.class, () -> late.handle("charts.star", json("{\"id\":\"" + c.id() + "\"}")));
        assertThrows(IllegalStateException.class, () -> late.handle("charts.delete", json("{\"id\":\"" + c.id() + "\"}")));
        assertEquals(1, s.list(ALICE).size());
        assertEquals("Mine", s.list(ALICE).get(0).title());
        assertFalse(s.isStarred(ALICE, c.id()));
        // (Reading is not a write: the list still answers, and is checked as it goes out.)
        assertEquals(1, late.handle("charts.list", new JsonObject()).getAsJsonArray("items").size());
    }
}
