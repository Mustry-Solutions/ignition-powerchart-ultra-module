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
    /**
     * Closing a statement that wrote, or the connection it wrote on, fails (after it closed): the
     * write was made, then the driver or pool failed to clean up.
     */
    private final AtomicBoolean failCloseAfterWrite = new AtomicBoolean();
    /** Which closes failed, with whether a write's acknowledgement had been recorded by then. */
    private final List<String> failedCloses = new java.util.concurrent.CopyOnWriteArrayList<>();
    private final List<com.mustrysolutions.powerchartultra.gateway.Committed> commits =
        new java.util.concurrent.CopyOnWriteArrayList<>();

    private ChartService service() throws Exception {
        TestDb db = TestDb.h2("req" + DB.incrementAndGet());
        ChartStore.ConnectionSource source = () -> {
            if (down.get()) {
                throw new SQLException("Connection refused");
            }
            Connection c = db.open();
            AtomicBoolean wrote = new AtomicBoolean();
            return (Connection) Proxy.newProxyInstance(getClass().getClassLoader(), new Class<?>[] {Connection.class},
                (proxy, m, args) -> {
                    Object out;
                    try {
                        out = m.invoke(c, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                    if (m.getName().equals("close") && wrote.get() && failCloseAfterWrite.get()) {
                        failedCloses.add("connection, acknowledged " + !commits.isEmpty());
                        throw new SQLException("The pool could not take the connection back");
                    }
                    if (m.getName().equals("prepareStatement") && failCloseAfterWrite.get()) {
                        out = closeFailsAfterWrite((java.sql.PreparedStatement) out, wrote);
                    }
                    if (m.getName().equals("prepareStatement") && String.valueOf(args[0]).startsWith("SELECT")) {
                        if (String.valueOf(args[0]).contains("pcu_favourite")) {
                            Runnable f = onFavouriteRead.getAndSet(null);
                            if (f != null) {
                                f.run();
                            }
                        }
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
        store = Charts.store("pcu_", source, db);
        return new ChartService(store, new ChartPermissions("Administrator", List.of(), List.of(), List.of()), clock::incrementAndGet,
            () -> "chart" + ids.incrementAndGet());
    }

    /** A statement whose close fails, once it closed, when it wrote ({@code wrote} set for its connection too). */
    private java.sql.PreparedStatement closeFailsAfterWrite(java.sql.PreparedStatement ps, AtomicBoolean wrote) {
        AtomicBoolean mine = new AtomicBoolean();
        return (java.sql.PreparedStatement) Proxy.newProxyInstance(getClass().getClassLoader(),
            new Class<?>[] {java.sql.PreparedStatement.class}, (proxy, m, args) -> {
                Object out;
                try {
                    out = m.invoke(ps, args);
                } catch (java.lang.reflect.InvocationTargetException e) {
                    throw e.getCause();
                }
                if (m.getName().equals("executeUpdate")) {
                    mine.set(true);
                    wrote.set(true);
                }
                if (m.getName().equals("close") && mine.get()) {
                    failedCloses.add("statement, acknowledged " + !commits.isEmpty());
                    throw new SQLException("The driver could not close the statement");
                }
                return out;
            });
    }

    /** Run once at the next read of the chart database (a change made while a request reads). */
    private final AtomicReference<Runnable> onRead = new AtomicReference<>();
    /** Run once at the next read of the favourites. */
    private final AtomicReference<Runnable> onFavouriteRead = new AtomicReference<>();

    /** Runs {@code r} at the {@code k}-th read of the chart database from now (1: the next). */
    private void atRead(int k, Runnable r) {
        onRead.set(k <= 1 ? r : () -> atRead(k - 1, r));
    }
    private ChartStore store;

    private static SavedChartRequests requests(ChartService s, ChartUser u) {
        return Charts.requests(s, u, 5, new PathRules(List.of("[default]Line1"), List.of()));
    }

    private static JsonObject json(String s) {
        return JsonParser.parseString(s).getAsJsonObject();
    }

    @Test
    void aStoredStarIsAcknowledgedWhenItsCountCannotBeReadAfterwards() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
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
        ChartRecord c = Charts.create(s, BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        requests(s, BOB).handle("charts.star", json("{\"id\":\"" + c.id() + "\",\"on\":true}"));
        JsonObject out = requests(s, ALICE).handle("charts.star", json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals(2, out.get("stars").getAsInt());
        assertFalse(out.has("countProblem"));
    }

    @Test
    void theRolesAChartIsSharedWithGoOnlyToWhoMayChangeIt() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Shift report", "", Visibility.ROLES, List.of("Operator", "Night shift"),
            "{}");
        String open = "{\"id\":\"" + c.id() + "\"}";
        // (Alice reads it through her Operator role: she is told it is shared with roles, not which.)
        JsonObject listed = requests(s, ALICE).handle("charts.list", json("{}")).getAsJsonArray("items").get(0)
            .getAsJsonObject();
        assertEquals("roles", listed.get("visibility").getAsString());
        assertEquals(List.of(), strings(listed));
        JsonObject opened = requests(s, ALICE).handle("charts.open", json(open)).getAsJsonObject("chart");
        assertEquals("Shift report", opened.get("title").getAsString());
        assertEquals(List.of(), strings(opened));
        // (Its owner and an admin, who may share it, as before.)
        ChartUser admin = ChartUser.of("default", "dana", List.of("Administrator"));
        for (ChartUser u : List.of(BOB, admin)) {
            assertEquals(List.of("Operator", "Night shift"), strings(requests(s, u).handle("charts.list", json("{}"))
                .getAsJsonArray("items").get(0).getAsJsonObject()));
            assertEquals(List.of("Operator", "Night shift"), strings(requests(s, u).handle("charts.open", json(open))
                .getAsJsonObject("chart")));
        }
    }

    private static List<String> strings(JsonObject chart) {
        List<String> out = new java.util.ArrayList<>();
        chart.getAsJsonArray("roles").forEach(e -> out.add(e.getAsString()));
        return out;
    }

    @Test
    void aStateOutsideTheRulesIsNotSaved() throws Exception {
        ChartService s = service();
        assertThrows(ChartException.class, () -> requests(s, ALICE).handle("charts.create",
            json("{\"title\":\"x\",\"state\":{\"pens\":[{\"path\":\"[default]Line2/Flow\"}]}}")));
        assertEquals(0, Charts.list(s, ALICE).size());
        JsonObject out = requests(s, ALICE).handle("charts.create",
            json("{\"title\":\"Flows\",\"state\":{\"pens\":[{\"path\":\"[default]Line1/Flow\"}]}}"));
        JsonObject chart = out.getAsJsonObject("chart");
        assertEquals("Flows", chart.get("title").getAsString());
        assertTrue(chart.get("mine").getAsBoolean());
        assertEquals("[default]Line1/Flow", chart.getAsJsonObject("state").getAsJsonArray("pens").get(0)
            .getAsJsonObject().get("path").getAsString());
    }

    @Test
    void aWriteWhoseStatementOrConnectionFailsToCloseIsAnsweredAsMadeAndAcknowledgedBeforeTheClose()
            throws Exception {
        ChartService s = service();
        SavedChartRequests r = new SavedChartRequests(
            () -> new SavedChartRequests.Grant(s, "", ALICE, 5, new PathRules(List.of("[default]Line1"), List.of())),
            Long.MAX_VALUE, commits::add);
        // (The tables made first: making them writes the start of counting opens.)
        s.ensureStorage();
        failCloseAfterWrite.set(true);
        // (Save a copy: stored once, answered as stored, not as a storage failure a retry would store twice.)
        JsonObject created = r.handle("charts.create", json("{\"title\":\"Copy\"}")).getAsJsonObject("chart");
        assertEquals("Copy", created.get("title").getAsString());
        assertEquals(List.of("statement, acknowledged true", "connection, acknowledged true"), failedCloses);
        assertEquals(1, commits.size());
        assertEquals(created.get("id").getAsString(), commits.get(0).answer().getAsJsonObject("chart")
            .get("id").getAsString());
        String id = created.get("id").getAsString();
        long revision = created.get("revision").getAsLong();
        // (A rename, a star on and off, a delete: each answered as made.)
        failedCloses.clear();
        commits.clear();
        JsonObject renamed = r.handle("charts.update", json("{\"id\":\"" + id + "\",\"revision\":" + revision
            + ",\"patch\":{\"title\":\"Renamed\"}}")).getAsJsonObject("chart");
        assertEquals("Renamed", renamed.get("title").getAsString());
        assertEquals(1, commits.size());
        assertTrue(failedCloses.size() == 2 && failedCloses.stream().allMatch(f -> f.endsWith("true")), failedCloses.toString());
        for (boolean on : new boolean[] {true, false}) {
            failedCloses.clear();
            commits.clear();
            JsonObject star = r.handle("charts.star", json("{\"id\":\"" + id + "\",\"on\":" + on + "}"));
            assertEquals(on, star.get("starred").getAsBoolean());
            assertEquals(1, commits.size());
            assertTrue(failedCloses.size() == 2 && failedCloses.stream().allMatch(f -> f.endsWith("true")),
                failedCloses.toString());
        }
        failedCloses.clear();
        commits.clear();
        r.handle("charts.delete", json("{\"id\":\"" + id + "\",\"revision\":" + renamed.get("revision").getAsLong() + "}"));
        assertEquals(1, commits.size());
        assertTrue(failedCloses.size() >= 2 && failedCloses.stream().allMatch(f -> f.endsWith("true")), failedCloses.toString());
        failCloseAfterWrite.set(false);
        assertEquals(0, Charts.list(s, ALICE).size());
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, id).status());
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
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.EVERYONE, List.of(), "{}");
        // (The chart switched to another configuration while these requests waited.)
        SavedChartRequests late = new SavedChartRequests(() -> {
            throw new ChartException(ChartException.Code.STALE, "configuration changed");
        }, Long.MAX_VALUE);
        assertThrows(ChartException.class, () -> late.handle("charts.create", json("{\"title\":\"New\"}")));
        assertThrows(ChartException.class, () -> late.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Renamed\"}}")));
        assertThrows(ChartException.class, () -> late.handle("charts.star", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
        assertThrows(ChartException.class, () -> late.handle("charts.delete", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
        assertThrows(ChartException.class, () -> late.handle("charts.list", new JsonObject()));
        assertEquals(1, Charts.list(s, ALICE).size());
        assertEquals("Mine", Charts.list(s, ALICE).get(0).title());
        assertFalse(s.isStarred(ALICE, c.id()));
    }

    // ----- what changes while a request waits applies to it -----

    static final ChartUser CAROL = ChartUser.of("default", "carol", List.of("Administrator"));
    private static final PathRules RULES = new PathRules(List.of("[default]Line1"), List.of());

    /** What the requests are granted: swapped while one runs, as an edit on the gateway page would. */
    private final AtomicReference<SavedChartRequests.Grant> grant = new AtomicReference<>();

    private SavedChartRequests granted(ChartService s, ChartUser u) {
        grant.set(new SavedChartRequests.Grant(s, "db|pcu_", u, 5, RULES));
        return new SavedChartRequests(grant::get, Long.MAX_VALUE);
    }

    /** The admin role becomes another one: Carol (Administrator) is no admin any more. */
    private void adminRoleChanged(String storage) {
        SavedChartRequests.Grant g = grant.get();
        grant.set(new SavedChartRequests.Grant(new ChartService(store, new ChartPermissions("Supervisor", List.of(),
            List.of(), List.of())), storage, g.user(), g.maxPens(), g.rules()));
    }

    @Test
    void aPrivateChartOpenedWhileTheAdminRoleChangesIsNotSent() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's secret", "", Visibility.PRIVATE, List.of(), "{\"pens\":[]}");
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
        Charts.create(s, BOB, "Bob's secret", "", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, BOB, "Bob's shared", "", Visibility.EVERYONE, List.of(), "{}");
        SavedChartRequests r = granted(s, CAROL);
        assertEquals(2, r.handle("charts.list", new JsonObject()).getAsJsonArray("items").size());
        // (While the scan reads: the list is stale, decided under the role it no longer has.)
        onRead.set(() -> adminRoleChanged("db|pcu_"));
        assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class,
            () -> r.handle("charts.list", new JsonObject())).code());
        // (While its rows are read again, its seventh and last read after her stars, the candidates, the
        // star counts, when counting started and the two of the open counts: the answer holds what she may
        // read now.)
        grant.set(new SavedChartRequests.Grant(s, "db|pcu_", CAROL, 5, RULES));
        atRead(7, () -> adminRoleChanged("db|pcu_"));
        JsonObject out = r.handle("charts.list", new JsonObject());
        assertEquals(1, out.getAsJsonArray("items").size(), out.toString());
        assertFalse(out.toString().contains("secret"), out.toString());
        // (And what is shown says what Carol may do now: no edit of Bob's chart.)
        assertFalse(out.getAsJsonArray("items").get(0).getAsJsonObject().get("canEdit").getAsBoolean());
    }

    @Test
    void aWriteWaitingWhileTheAdminRoleChangesRunsUnderTheRoleInForceThen() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's", "", Visibility.EVERYONE, List.of(), "{}");
        // (The request arrived while Carol was admin; the role changed while it waited for its turn.)
        SavedChartRequests r = granted(s, CAROL);
        adminRoleChanged("db|pcu_");
        var e = assertThrows(ChartException.class, () -> r.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Carol's\"}}")));
        assertEquals(ChartException.Code.FORBIDDEN, e.code());
        assertThrows(ChartException.class, () -> r.handle("charts.delete", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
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
        assertEquals(0, Charts.list(s, ALICE).size());
    }

    @Test
    void aRequestWhoseChartTableChangedMeanwhileIsRefusedAsStale() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        SavedChartRequests r = granted(s, ALICE);
        onRead.set(() -> adminRoleChanged("otherdb|pcu_"));
        var e = assertThrows(ChartException.class, () -> r.handle("charts.open", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
        assertEquals(ChartException.Code.STALE, e.code());
    }

    // ----- what goes out is asked right before it is sent -----

    @Test
    void aListOrOpenWhoseChartTableChangedBeforeItIsSentIsRefusedAsStale() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's plans", "", Visibility.EVERYONE, List.of(), "{}");
        for (String op : List.of("charts.list", "charts.open")) {
            SavedChartRequests r = granted(s, ALICE);
            SavedChartRequests.Read a = r.read(op, json("{\"id\":\"" + c.id() + "\"}"));
            // (The same configuration switched to another chart table after the answer was put together.)
            adminRoleChanged("otherdb|pcu_");
            var e = assertThrows(ChartException.class, () -> a.send(true));
            assertEquals(ChartException.Code.STALE, e.code(), op);
            // (Its permissions only: stale too, as the scan is.)
            granted(s, ALICE);
            SavedChartRequests.Read b = r.read(op, json("{\"id\":\"" + c.id() + "\"}"));
            adminRoleChanged("db|pcu_");
            assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class, () -> b.send(true)).code(), op);
            // (Another user signed in: stale.)
            granted(s, ALICE);
            SavedChartRequests.Read d = r.read(op, json("{\"id\":\"" + c.id() + "\"}"));
            grant.set(new SavedChartRequests.Grant(s, "db|pcu_", BOB, 5, RULES));
            assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class, () -> d.send(true)).code(), op);
            // (The component selects another configuration: stale.)
            granted(s, ALICE);
            SavedChartRequests.Read f = r.read(op, json("{\"id\":\"" + c.id() + "\"}"));
            assertEquals(ChartException.Code.STALE, assertThrows(ChartException.class, () -> f.send(false)).code(), op);
            // (Nothing changed: sent, the list and the chart as read.)
            granted(s, ALICE);
            assertTrue(r.read(op, json("{\"id\":\"" + c.id() + "\"}")).send(true).toString().contains("Bob's plans"));
            // (The answer names the chart service it read from: the delegate marks that one healthy.)
            assertTrue(r.read(op, json("{\"id\":\"" + c.id() + "\"}")).charts() == s);
        }
    }

    /** The answer of a write that was made, as it goes out now. */
    private static JsonObject sent(SavedChartRequests.Made m, boolean selected) {
        return m.send(selected).answer();
    }

    /** A chart a write made, told by its id alone: exactly {@code {chart: {id, hidden: true}}}. */
    private static void hiddenOnly(String id, JsonObject out) {
        assertEquals(json("{\"chart\":{\"id\":\"" + id + "\",\"hidden\":true}}"), out);
    }

    @Test
    void aWriteThatWasMadeIsAnsweredAsMadeWhateverTheGrantIsWhenItIsSent() throws Exception {
        ChartService s = service();
        SavedChartRequests r = granted(s, ALICE);
        // A new chart, then the chart table switched before the answer goes: answered as stored, by
        // its id alone.
        SavedChartRequests.Made created = r.write("charts.create",
            json("{\"title\":\"Flows\",\"state\":{\"pens\":[{\"path\":\"[default]Line1/Flow\"}]}}"));
        adminRoleChanged("otherdb|pcu_");
        assertEquals(1, Charts.list(s, ALICE).size());
        String id = Charts.list(s, ALICE).get(0).id();
        hiddenOnly(id, sent(created, true));
        long revision = s.open(ALICE, id).chart().revision();
        // The same once the component selects another configuration.
        granted(s, ALICE);
        SavedChartRequests.Made renamed = r.write("charts.update",
            json("{\"id\":\"" + id + "\",\"revision\":" + revision + ",\"patch\":{\"title\":\"Renamed\"}}"));
        hiddenOnly(id, sent(renamed, false));
        assertEquals("Renamed", s.open(ALICE, id).chart().title());
        // A star stored, then another user signed in: answered as stored, without a count.
        granted(s, ALICE);
        SavedChartRequests.Made starred = r.write("charts.star", json("{\"id\":\"" + id + "\",\"on\":true}"));
        grant.set(new SavedChartRequests.Grant(s, "db|pcu_", BOB, 5, RULES));
        JsonObject out = sent(starred, true);
        assertTrue(out.get("starred").getAsBoolean(), out.toString());
        assertTrue(out.get("stars").isJsonNull(), out.toString());
        assertTrue(s.isStarred(ALICE, id));
        // A delete the same.
        granted(s, ALICE);
        SavedChartRequests.Made deleted = r.write("charts.delete",
            json("{\"id\":\"" + id + "\",\"revision\":" + (revision + 1) + "}"));
        adminRoleChanged("otherdb|pcu_");
        assertEquals(id, sent(deleted, true).get("id").getAsString());
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, id).status());
    }

    @Test
    void aSaveAfterWhichTheUserMayNoLongerReadTheChartTellsNothingOfIt() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's", "Plans", Visibility.PRIVATE, List.of(), "{\"pens\":[]}");
        SavedChartRequests r = granted(s, CAROL);
        // (Carol, an admin, saves Bob's private chart; the admin role changes once the save is
        // stored: her answer tells neither its title, folder, owner nor state.)
        SavedChartRequests.Made a = r.write("charts.update", json("{\"id\":\"" + c.id() + "\",\"revision\":"
            + c.revision() + ",\"patch\":{\"state\":{\"pens\":[]}}}"));
        adminRoleChanged("db|pcu_");
        hiddenOnly(c.id(), sent(a, true));
        assertEquals(c.revision() + 1, s.open(BOB, c.id()).chart().revision());
        // (Still an admin: the whole chart.)
        SavedChartRequests r2 = granted(s, CAROL);
        JsonObject full = r2.handle("charts.update", json("{\"id\":\"" + c.id() + "\",\"revision\":"
            + (c.revision() + 1) + ",\"patch\":{\"title\":\"Bob's, kept\"}}"));
        assertFalse(full.getAsJsonObject("chart").has("hidden"), full.toString());
        assertTrue(full.getAsJsonObject("chart").has("state"), full.toString());
    }

    @Test
    void aWriteIsAcknowledgedTheMomentItIsMadeBeforeItsAnswerReadsAnything() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.EVERYONE, List.of(), "{\"pens\":[]}");
        List<String> said = new java.util.concurrent.CopyOnWriteArrayList<>();
        grant.set(new SavedChartRequests.Grant(s, "db|pcu_", ALICE, 5, RULES));
        SavedChartRequests r = new SavedChartRequests(grant::get, Long.MAX_VALUE, ack -> said.add(ack.answer().toString()));
        // An update: acknowledged as soon as it is stored, before its star is read (which says it
        // was, by its id alone).
        AtomicReference<List<String>> atStarRead = new AtomicReference<>();
        onFavouriteRead.set(() -> atStarRead.set(List.copyOf(said)));
        r.write("charts.update", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision()
            + ",\"patch\":{\"title\":\"Renamed\"}}"));
        assertEquals(List.of("{\"chart\":{\"id\":\"" + c.id() + "\",\"hidden\":true}}"), atStarRead.get());
        // A star: not before it is stored (its own checks read the favourites first), then
        // acknowledged before its count is read.
        said.clear();
        List<Integer> atFavouriteReads = new java.util.concurrent.CopyOnWriteArrayList<>();
        Runnable[] each = {null};
        each[0] = () -> {
            atFavouriteReads.add(said.size());
            onFavouriteRead.set(each[0]);
        };
        onFavouriteRead.set(each[0]);
        SavedChartRequests.Made st = r.write("charts.star", json("{\"id\":\"" + c.id() + "\",\"on\":true}"));
        onFavouriteRead.set(null);
        assertEquals(0, atFavouriteReads.get(0), atFavouriteReads.toString());
        assertEquals(1, atFavouriteReads.get(atFavouriteReads.size() - 1), atFavouriteReads.toString());
        assertEquals(1, said.size(), said.toString());
        assertTrue(said.get(0).contains("\"starred\":true"), said.toString());
        assertTrue(sent(st, true).get("starred").getAsBoolean());
        // A delete: acknowledged by its id and the deletion a restore names (the revision and when).
        said.clear();
        long revision = s.open(ALICE, c.id()).chart().revision();
        r.write("charts.delete", json("{\"id\":\"" + c.id() + "\",\"revision\":" + revision + "}"));
        assertEquals(1, said.size(), said.toString());
        assertTrue(said.get(0).startsWith("{\"id\":\"" + c.id() + "\",\"revision\":" + revision + ",\"deletedAt\":"),
            said.toString());
        // A refused write is never acknowledged.
        said.clear();
        assertThrows(ChartException.class, () -> r.write("charts.update", json("{\"id\":\"" + c.id()
            + "\",\"revision\":" + revision + ",\"patch\":{\"title\":\"Late\"}}")));
        assertTrue(said.isEmpty(), said.toString());
    }

    @Test
    void aWritesAnswerIsItsAcknowledgementWhenTheGrantCannotBeAskedAtAll() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.EVERYONE, List.of(), "{\"pens\":[]}");
        AtomicBoolean switched = new AtomicBoolean();
        SavedChartRequests r = new SavedChartRequests(() -> {
            if (switched.get()) {
                // (As Authorization.now throws once the component selects another configuration.)
                throw new IllegalStateException("The chart's configuration changed.");
            }
            return new SavedChartRequests.Grant(s, "db|pcu_", ALICE, 5, RULES);
        }, Long.MAX_VALUE);
        SavedChartRequests.Made m = r.write("charts.update", json("{\"id\":\"" + c.id() + "\",\"revision\":"
            + c.revision() + ",\"patch\":{\"title\":\"Renamed\"}}"));
        switched.set(true);
        hiddenOnly(c.id(), sent(m, true));
    }

    // ----- one row per answer, and writes allowed right before they write -----

    @Test
    void aListSaysOneThingOfAChartMadePrivateWhileItIsRead() throws Exception {
        // (Made private at each read of the list in turn: before the chart rows are read, the list
        // and the favourites both leave it out; after, both show it as it was.)
        // (Her stars, the candidates, the star counts, when counting started (its marker, then the
        // earliest open), the open counts and when each was last opened, the rows.)
        for (int k = 1; k <= 8; k++) {
            ChartService s = service();
            ChartRecord c = Charts.create(s, BOB, "Bob's plans", "", Visibility.EVERYONE, List.of(), "{}");
            Charts.star(s, ALICE, c.id(), true);
            atRead(k, () -> {
                try {
                    Charts.update(s, BOB, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
                } catch (ChartException e) {
                    throw new IllegalStateException(e);
                }
            });
            JsonObject out = requests(s, ALICE).handle("charts.list", new JsonObject());
            onRead.set(null);
            boolean listed = out.getAsJsonArray("items").size() == 1;
            JsonObject fav = out.getAsJsonArray("favourites").get(0).getAsJsonObject();
            assertEquals(listed, fav.has("chart"), "read " + k + ": " + out);
            assertEquals(listed ? "ok" : "noAccess", fav.get("status").getAsString(), "read " + k + ": " + out);
        }
    }

    @Test
    void aChartMadePrivateWhileItsStarIsReadIsNotSent() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's secret", "", Visibility.EVERYONE, List.of(), "{\"pens\":[]}");
        Charts.star(s, ALICE, c.id(), true);
        onFavouriteRead.set(() -> {
            try {
                Charts.update(s, BOB, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
            } catch (ChartException e) {
                throw new IllegalStateException(e);
            }
        });
        JsonObject out = requests(s, ALICE).handle("charts.open", json("{\"id\":\"" + c.id() + "\"}"));
        assertEquals("noAccess", out.get("status").getAsString(), out.toString());
        assertFalse(out.toString().contains("secret"), out.toString());
    }

    @Test
    void anAdminRoleRemovedWhileAnUpdateLooksTheChartUpChangesNothing() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's", "", Visibility.PRIVATE, List.of(), "{}");
        SavedChartRequests r = granted(s, CAROL);
        // (Carol is admin when the update starts; the role goes while the chart is looked up.)
        onRead.set(() -> adminRoleChanged("db|pcu_"));
        var e = assertThrows(ChartException.class, () -> r.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Carol's\"}}")));
        assertEquals(ChartException.Code.NO_ACCESS, e.code(), e.getMessage());
        assertEquals("Bob's", s.open(BOB, c.id()).chart().title());
        assertEquals(c.revision(), s.open(BOB, c.id()).chart().revision());
        // (A delete the same.)
        granted(s, CAROL);
        onRead.set(() -> adminRoleChanged("db|pcu_"));
        assertThrows(ChartException.class, () -> r.handle("charts.delete", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
    }

    @Test
    void aChartChangedBetweenItsLookUpAndItsWriteIsNotDeleted() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, BOB, "Bob's", "", Visibility.EVERYONE, List.of(), "{}");
        AtomicInteger asked = new AtomicInteger();
        // (Asked when the request starts, when the delete starts, and right before its statement:
        // Bob renames the chart just then.)
        SavedChartRequests r = new SavedChartRequests(() -> {
            if (asked.incrementAndGet() == 3) {
                try {
                    Charts.update(s, BOB, c.id(), new ChartService.Patch("Bob's, again", null, null, null, null));
                } catch (ChartException e) {
                    throw new IllegalStateException(e);
                }
            }
            return new SavedChartRequests.Grant(s, "db|pcu_", CAROL, 5, RULES);
        }, Long.MAX_VALUE);
        var e = assertThrows(ChartException.class, () -> r.handle("charts.delete", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
        assertEquals(ChartException.Code.CONFLICT, e.code(), e.getMessage());
        assertEquals(3, asked.get());
        assertEquals("Bob's, again", s.open(BOB, c.id()).chart().title());
    }

    @Test
    void aSaveThatReachesItsWritePastTheRequestsDeadlineWritesNothing() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        AtomicLong now = new AtomicLong(1_000);
        SavedChartRequests r = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "db|pcu_", ALICE, 5, RULES),
            5_000, now::get, SavedChartRequests.MAX_LISTED);
        // (The chart database is slow: the deadline passes while the chart is looked up.)
        onRead.set(() -> now.set(5_000));
        var e = assertThrows(ChartException.class, () -> r.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + ",\"patch\":{\"title\":\"Renamed\"}}")));
        assertEquals(ChartException.Code.TIMEOUT, e.code());
        assertEquals("Mine", s.open(ALICE, c.id()).chart().title());
        // (A new chart the same: none is created after the deadline, so a retry makes no second one.)
        assertEquals(ChartException.Code.TIMEOUT, assertThrows(ChartException.class,
            () -> r.handle("charts.create", json("{\"title\":\"Copy\"}"))).code());
        assertEquals(1, Charts.list(s, ALICE).size());
    }

    @Test
    void aDeleteIsOfTheRevisionConfirmedAndRefusedOnceSomeoneSavedOverIt() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        SavedChartRequests r = Charts.requests(s, ALICE, 5, RULES);
        // (Alice confirms the delete of revision 1; she saved it again in another tab meanwhile.)
        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, null, null, "{\"v\":2}"));
        var e = assertThrows(ChartException.class, () -> r.handle("charts.delete",
            json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision() + "}")));
        assertEquals(ChartException.Code.CONFLICT, e.code(), e.getMessage());
        assertEquals(ReadStatus.OK, s.open(ALICE, c.id()).status());
        // (Without a revision: refused, nothing deleted.)
        e = assertThrows(ChartException.class, () -> r.handle("charts.delete", json("{\"id\":\"" + c.id() + "\"}")));
        assertEquals(ChartException.Code.INVALID, e.code(), e.getMessage());
        assertEquals(ReadStatus.OK, s.open(ALICE, c.id()).status());
        // (The revision on screen now: deleted.)
        r.handle("charts.delete", json("{\"id\":\"" + c.id() + "\",\"revision\":" + (c.revision() + 1) + "}"));
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, c.id()).status());
    }

    @Test
    void anUpdateNamesTheRevisionItWasReadAt() throws Exception {
        ChartService s = service();
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        SavedChartRequests r = Charts.requests(s, ALICE, 5, RULES);
        // (Without a revision: refused, nothing changed; a missing one is no "skip the check".)
        var e = assertThrows(ChartException.class, () -> r.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"patch\":{\"title\":\"Renamed\"}}")));
        assertEquals(ChartException.Code.INVALID, e.code(), e.getMessage());
        e = assertThrows(ChartException.class, () -> r.handle("charts.update",
            json("{\"id\":\"" + c.id() + "\",\"revision\":0,\"patch\":{\"title\":\"Renamed\"}}")));
        assertEquals(ChartException.Code.CONFLICT, e.code(), e.getMessage());
        assertEquals("Mine", s.open(ALICE, c.id()).chart().title());
        r.handle("charts.update", json("{\"id\":\"" + c.id() + "\",\"revision\":" + c.revision()
            + ",\"patch\":{\"title\":\"Renamed\"}}"));
        assertEquals("Renamed", s.open(ALICE, c.id()).chart().title());
    }

    @Test
    void theChartListListsTheNewestAtMostAndSaysWhenItLeftChartsOut() throws Exception {
        ChartService s = service();
        java.util.List<String> made = new java.util.ArrayList<>();
        for (int i = 0; i < 5; i++) {
            made.add(Charts.create(s, BOB, "Chart " + i, i % 2 == 0 ? "A" : "B", Visibility.EVERYONE, List.of(), "{}").id());
        }
        Charts.create(s, BOB, "Bob's own", "", Visibility.PRIVATE, List.of(), "{}");
        SavedChartRequests three = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5, RULES),
            Long.MAX_VALUE, System::currentTimeMillis, 3);
        JsonObject out = three.handle("charts.list", json("{}"));
        assertTrue(out.get("truncated").getAsBoolean(), out.toString());
        java.util.List<String> listed = new java.util.ArrayList<>();
        out.getAsJsonArray("items").forEach(e -> listed.add(e.getAsJsonObject().get("id").getAsString()));
        // (The three saved last, in the list's own order: by title.)
        assertEquals(List.of(made.get(2), made.get(3), made.get(4)), listed);
        // (All of them fit: nothing said.)
        SavedChartRequests five = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5, RULES),
            Long.MAX_VALUE, System::currentTimeMillis, 5);
        JsonObject all = five.handle("charts.list", json("{}"));
        assertFalse(all.has("truncated"), all.toString());
        assertEquals(5, all.getAsJsonArray("items").size());
        assertEquals(5_000, SavedChartRequests.MAX_LISTED);
    }
}
