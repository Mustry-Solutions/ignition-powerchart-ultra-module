package com.mustrysolutions.powerchartultra.gateway.perspective;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Proxy;
import java.sql.Connection;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartService;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;
import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.charts.SavedChartRequests;
import com.mustrysolutions.powerchartultra.gateway.charts.TestDb;
import com.mustrysolutions.powerchartultra.gateway.charts.UsageThreads;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * A request keeps who sent it across every wait: a saved-chart write that waited while the
 * session's user changed (one operator signed out, the next signed in on the same station) is
 * refused as stale, never written for the next user.
 */
class ChartRequestTest {

    /** The threads the lists read their open counts on. */
    private static final UsageThreads USAGE = new UsageThreads(java.util.concurrent.Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "usage-test");
        t.setDaemon(true);
        return t;
    }));

    private static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    private static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Operator"));

    private final AtomicReference<ChartUser> user = new AtomicReference<>(ALICE);
    /** Run once at the next read of the chart table (a sign-in while the request reads). */
    private final AtomicReference<Runnable> onRead = new AtomicReference<>();
    private final ConfigSelection selection = new ConfigSelection();
    private ChartService charts;

    private Authorization authorization() throws Exception {
        TestDb db = TestDb.h2("identity" + System.nanoTime());
        ChartStore.ConnectionSource source = () -> {
            Connection c = db.open();
            return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Connection.class},
                (proxy, m, args) -> {
                    if (m.getName().equals("prepareStatement") && String.valueOf(args[0]).startsWith("SELECT")) {
                        Runnable r = onRead.getAndSet(null);
                        if (r != null) {
                            r.run();
                        }
                    }
                    try {
                        return m.invoke(c, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
        };
        ChartConfiguration c = new ChartConfiguration("db", "pcu_", "Administrator", List.of(), List.of(), List.of(),
            List.of(), 20, 7, "", null, List.of());
        charts = new ChartService(new ChartStore("pcu_", source, db, null, null, TableClaims.Owners.NONE),
            c.permissions());
        Configurations.Active active = new Configurations.Active("default", c, charts, null);
        selection.select("default");
        return new Authorization(selection, name -> Optional.of(active), Configurations::notFound, user::get,
            () -> Clearance.NONE, a -> { });
    }

    /** A request as the delegate makes it when its event is handled: the session's user then. */
    private ChartRequest sent() {
        return new ChartRequest(selection.current(), user.get(), Long.MAX_VALUE);
    }

    private static JsonObject json(String s) {
        return JsonParser.parseString(s).getAsJsonObject();
    }

    @Test
    void aSaveThatWaitedWhileAnotherUserSignedInIsRefusedAsStaleAndWritesNothing() throws Exception {
        Authorization auth = authorization();
        ChartRequest r = sent();
        JsonObject made = new SavedChartRequests(auth.charts(r), Long.MAX_VALUE).handle("charts.create",
            json("{\"title\":\"Line 1\",\"visibility\":\"private\",\"state\":{}}")).getAsJsonObject("chart");
        String id = made.get("id").getAsString();
        long revision = made.get("revision").getAsLong();
        // (Alice saves; Bob signs in on the station while the save reads the chart table.)
        ChartRequest save = sent();
        onRead.set(() -> user.set(BOB));
        ChartException e = assertThrows(ChartException.class, () -> new SavedChartRequests(auth.charts(save), Long.MAX_VALUE)
            .handle("charts.update", json("{\"id\":\"" + id + "\",\"revision\":" + revision
                + ",\"patch\":{\"title\":\"Bob's now\"}}")));
        assertEquals(ChartException.Code.STALE, e.code());
        assertEquals("Line 1", charts.open(ALICE, id).chart().title());
        // (A create that waited likewise: nothing stored, for neither of them.)
        user.set(ALICE);
        ChartRequest create = sent();
        user.set(BOB);
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class,
            () -> new SavedChartRequests(auth.charts(create), Long.MAX_VALUE).handle("charts.create",
                json("{\"title\":\"Mine\",\"visibility\":\"everyone\",\"state\":{}}"))).code());
        assertTrue(charts.listing(BOB, SavedChartRequests.MAX_LISTED, () -> { }, USAGE).rows().stream().noneMatch(c -> c.title().equals("Mine")));
        // (A star and a delete, too.)
        user.set(ALICE);
        ChartRequest star = sent();
        ChartRequest delete = sent();
        user.set(BOB);
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class,
            () -> new SavedChartRequests(auth.charts(star), Long.MAX_VALUE).handle("charts.star", json("{\"id\":\"" + id + "\"}"))).code());
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class,
            () -> new SavedChartRequests(auth.charts(delete), Long.MAX_VALUE).handle("charts.delete",
                json("{\"id\":\"" + id + "\",\"revision\":" + revision + "}"))).code());
        assertEquals("Line 1", charts.open(ALICE, id).chart().title());
        assertTrue(charts.listing(ALICE, SavedChartRequests.MAX_LISTED, () -> { }, USAGE).stars().isEmpty());
        // (At dispatch already: the delegate asks before it starts the request.)
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class, () -> auth.sameUser(delete)).code());
    }
}
