package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Stream;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;
import com.mustrysolutions.powerchartultra.gateway.config.Configurations;

/** The saved-chart model end to end on real databases (H2 and SQLite, in memory). */
class ChartServiceTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Engineer"));
    static final ChartUser ADMIN = ChartUser.of("default", "root", List.of("Administrator"));

    static final AtomicInteger DB = new AtomicInteger();

    static Stream<TestDb> databases() throws Exception {
        return Stream.of(TestDb.h2("charts" + DB.incrementAndGet()), TestDb.sqlite("charts" + DB.incrementAndGet()));
    }

    static ChartService service(TestDb db, ChartPermissions p) {
        AtomicLong clock = new AtomicLong(1000);
        AtomicInteger ids = new AtomicInteger();
        return new ChartService(new ChartStore("pcu_", db, db), p, clock::incrementAndGet,
            () -> "chart" + ids.incrementAndGet());
    }

    static ChartService open(TestDb db) {
        return service(db, new ChartPermissions("Administrator", List.of(), List.of(), List.of()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void saveOpenRenameShareAndDelete(TestDb db) throws Exception {
        ChartService s = open(db);
        ChartRecord c = Charts.create(s, ALICE, "  Line 1   flows ", " Plant / Line 1 /", Visibility.PRIVATE, List.of(),
            "{\"v\":1,\"pens\":[]}");
        assertEquals("Line 1 flows", c.title());
        assertEquals("Plant/Line 1", c.folder());

        ChartService.Opened o = s.open(ALICE, c.id());
        assertEquals(ReadStatus.OK, o.status());
        assertEquals("{\"v\":1,\"pens\":[]}", o.chart().state());
        assertTrue(o.access().canEdit());
        assertTrue(o.access().mine());

        // Private: Bob gets "no access" and nothing else.
        ChartService.Opened denied = s.open(BOB, c.id());
        assertEquals(ReadStatus.NO_ACCESS, denied.status());
        assertNull(denied.chart());
        assertTrue(Charts.list(s, BOB).isEmpty());

        ChartRecord renamed = Charts.update(s, ALICE, c.id(), new ChartService.Patch("Renamed", null, null, null, null));
        assertEquals("Renamed", renamed.title());
        assertEquals(2, renamed.revision());

        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, Visibility.ROLES, List.of("Engineer"), null));
        assertEquals(ReadStatus.OK, s.open(BOB, c.id()).status());
        assertFalse(s.open(BOB, c.id()).access().canEdit());
        assertEquals(1, Charts.list(s, BOB).size());
        assertEquals(ReadStatus.NO_ACCESS, s.open(ChartUser.ANONYMOUS, c.id()).status());

        ChartException notOwner = assertThrows(ChartException.class,
            () -> Charts.update(s, BOB, c.id(), new ChartService.Patch("Hijack", null, null, null, null)));
        assertEquals(Code.FORBIDDEN, notOwner.code());

        Charts.delete(s, ALICE, c.id());
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, c.id()).status());
        assertEquals(ReadStatus.REMOVED, s.open(BOB, c.id()).status());
        assertNull(s.open(BOB, c.id()).chart());
        assertEquals(ReadStatus.NOT_FOUND, s.open(ALICE, "nope").status());
        assertTrue(Charts.list(s, ALICE).isEmpty());
        assertEquals(Code.REMOVED, assertThrows(ChartException.class, () -> Charts.delete(s, ALICE, c.id())).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anonymousSessionsCannotSaveButOpenSharedCharts(TestDb db) throws Exception {
        ChartService s = open(db);
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> Charts.create(s, ChartUser.ANONYMOUS, "x", "", Visibility.PRIVATE, List.of(), "{}")).code());
        ChartRecord c = Charts.create(s, ALICE, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(ReadStatus.OK, s.open(ChartUser.ANONYMOUS, c.id()).status());
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> Charts.delete(s, ChartUser.ANONYMOUS, c.id())).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void adminManagesOtherPeoplesCharts(TestDb db) throws Exception {
        ChartService s = open(db);
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        assertEquals(1, Charts.list(s, ADMIN).size());
        ChartRecord r = Charts.update(s, ADMIN, c.id(), new ChartService.Patch("Fixed by admin", null, null, null, null));
        assertEquals("alice", r.ownerUser());
        assertEquals("root", r.updatedBy());
        Charts.delete(s, ADMIN, c.id());
        assertEquals(ReadStatus.REMOVED, s.open(ALICE, c.id()).status());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void sharingNeedsAShareRole(TestDb db) throws Exception {
        ChartService s = service(db, new ChartPermissions("Administrator", List.of(), List.of("Lead"), List.of()));
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.EVERYONE, List.of(), "{}")).code());
        ChartRecord c = Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), "{}");
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class, () -> Charts.update(s, ALICE, c.id(),
            new ChartService.Patch(null, null, Visibility.ROLES, List.of("Engineer"), null))).code());
        // Saving the state of a private chart is fine.
        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, null, null, "{\"v\":1}"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void saveRolesLimitWhoSaves(TestDb db) throws Exception {
        ChartService s = service(db, new ChartPermissions("Administrator", List.of("Engineer"), List.of(), List.of()));
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), "{}")).code());
        Charts.create(s, BOB, "x", "", Visibility.PRIVATE, List.of(), "{}");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void staleRevisionIsAConflict(TestDb db) throws Exception {
        ChartService s = open(db);
        ChartRecord c = Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), "{}");
        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, null, null, "{\"a\":1}"), c.revision());
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class,
            () -> Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, null, null, "{\"a\":2}"), c.revision()))
            .code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void rejectsBadInput(TestDb db) throws Exception {
        ChartService s = open(db);
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "   ", "", Visibility.PRIVATE, List.of(), "{}")).code());
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x".repeat(201), "", Visibility.PRIVATE, List.of(), "{}")).code());
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), "not json")).code());
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), "[1,2]")).code());
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.ROLES, List.of(" "), "{}")).code());
        // The cap is in UTF-8 bytes, so a state of multi-byte text cannot overflow a column.
        String wide = "{\"n\":\"" + "\u00e9".repeat(ChartService.MAX_STATE / 2) + "\"}";
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), wide)).code());
        String fits = "{\"n\":\"" + "x".repeat(ChartService.MAX_STATE - 20) + "\"}";
        assertEquals(fits, s.open(ALICE, Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), fits).id())
            .chart().state());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void titlesWithQuotesAndSqlAreStoredAsText(TestDb db) throws Exception {
        ChartService s = open(db);
        String title = "Robert'); DROP TABLE pcu_chart; --";
        ChartRecord c = Charts.create(s, ALICE, title, "a'b", Visibility.PRIVATE, List.of(), "{\"t\":\"'\"}");
        assertEquals(title, s.open(ALICE, c.id()).chart().title());
        assertEquals(1, Charts.list(s, ALICE).size());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void textOutsideAsciiIsKeptAsWritten(TestDb db) throws Exception {
        ChartService s = open(db);
        // (Accents, Greek, CJK, Devanagari and a character outside the Basic Multilingual Plane.)
        String title = "D\u00e9bit \u03a9 \u6d41\u91cf \u092a\u094d\u0930\u0935\u093e\u0939 \ud83d\udca7";
        String folder = "Usine \u00c9t\u00e9/\u5de5\u5834";
        String state = "{\"v\":1,\"pens\":[{\"path\":\"[default]Ligne\u00e9/D\u00e9bit \u6d41\u91cf\"}]}";
        ChartRecord c = Charts.create(s, ALICE, title, folder, Visibility.PRIVATE, List.of(), state);
        ChartRecord read = s.open(ALICE, c.id()).chart();
        assertEquals(title, read.title());
        assertEquals(folder, read.folder());
        assertEquals(state, read.state());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void listPutsOwnChartsFirstSortedByFolderAndTitle(TestDb db) throws Exception {
        ChartService s = open(db);
        Charts.create(s, BOB, "Shared B", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, ALICE, "b", "Z", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, ALICE, "a", "Z", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, ALICE, "c", "", Visibility.PRIVATE, List.of(), "{}");
        List<String> titles = Charts.list(s, ALICE).stream().map(ChartRecord::title).toList();
        assertEquals(List.of("c", "a", "b", "Shared B"), titles);
    }

    @ParameterizedTest
    @MethodSource("databases")
    void upgradeAddsColumnsAndKeepsCharts(TestDb db) throws Exception {
        // A table from an older version, without the newest columns.
        db.exec("CREATE TABLE pcu_chart (chart_id VARCHAR(255) NOT NULL PRIMARY KEY, owner_source VARCHAR(255), "
            + "owner_user VARCHAR(255), title VARCHAR(255), chart_state VARCHAR(4000))");
        db.exec("INSERT INTO pcu_chart (chart_id, owner_source, owner_user, title, chart_state) "
            + "VALUES ('old1', 'default', 'alice', 'Old chart', '{}')");
        ChartService s = open(db);
        s.ensureStorage();
        ChartService.Opened o = s.open(ALICE, "old1");
        assertEquals(ReadStatus.OK, o.status());
        assertEquals("Old chart", o.chart().title());
        assertEquals(1, Charts.list(s, ALICE).size());
        // (A row from before revisions were kept opens at revision 0; two tabs open it so.)
        ChartRecord snapshot = o.chart();
        assertEquals(0, snapshot.revision());
        ChartRecord r = Charts.update(s, ALICE, "old1", new ChartService.Patch("Kept", null, null, null, null),
            snapshot.revision());
        assertEquals(1, r.revision());
        assertEquals("Kept", s.open(ALICE, "old1").chart().title());
        // The second tab saves from the same snapshot: revision 0 is compared like any other.
        ChartException e = assertThrows(ChartException.class, () -> Charts.update(s, ALICE, "old1",
            new ChartService.Patch("Overwritten", null, null, null, "{\"v\":2}"), snapshot.revision()));
        assertEquals(Code.CONFLICT, e.code());
        assertEquals("Kept", s.open(ALICE, "old1").chart().title());
        assertEquals(1, s.open(ALICE, "old1").chart().revision());
    }

    /** A configuration on a database connection and table prefix. */
    static ChartConfiguration config(String connection, String prefix) {
        return new ChartConfiguration(connection, prefix, "Administrator", List.of(), List.of(), List.of(), List.of(), 5, 5,
            "", 5000, null);
    }

    /** A configuration's store as the gateway builds it, its connections by name from {@code dbs}. */
    static ChartStore store(String name, ChartConfiguration c, java.util.Map<String, ChartConfiguration> records,
            java.util.Map<String, TestDb> dbs) {
        TestDb db = dbs.get(c.databaseConnection());
        return new ChartStore(c.tablePrefix(), db, db, name, (owner, claimId) -> Configurations.keepsTable(owner, claimId,
            name, c, records, theirs -> {
                try (java.sql.Connection conn = dbs.get(theirs.databaseConnection()).open()) {
                    return ChartStore.claimOf(conn, theirs.tablePrefix());
                } catch (Exception e) {
                    return java.util.Optional.empty();
                }
            }));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aRenamedConfigurationKeepsItsTableAfterItsOldNameGoesToAnotherTable(TestDb db) throws Exception {
        // (Plant saves a chart on pcu_; disabled, it is renamed Site, and a new Plant is made on pcn_
        // before Site runs again: the table still records Plant.)
        java.util.Map<String, TestDb> dbs = java.util.Map.of("db", db);
        java.util.Map<String, ChartConfiguration> records = new java.util.HashMap<>(
            java.util.Map.of("plant", config("db", "pcu_")));
        ChartPermissions anyone = new ChartPermissions("Administrator", List.of(), List.of(), List.of());
        ChartService first = new ChartService(store("Plant", config("db", "pcu_"), records, dbs), anyone);
        ChartRecord c = Charts.create(first, ALICE, "Kept", "", Visibility.PRIVATE, List.of(), "{}");
        records.clear();
        records.put("site", config("db", "pcu_"));
        records.put("plant", config("db", "pcn_"));
        assertEquals(0, Charts.listLive(store("Plant", config("db", "pcn_"), records, dbs)).size());
        ChartStore site = store("Site", config("db", "pcu_"), records, dbs);
        // (Site takes its own table on, with its chart: Plant's prefix now names another table.)
        assertEquals(List.of(c.id()), Charts.listLive(site).stream().map(ChartRecord::id).toList());
        assertEquals("Kept", new ChartService(site, anyone).open(ALICE, c.id()).chart().title());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void twoConnectionNamesOnOneDatabaseNeverShareItsChartTable(TestDb db) throws Exception {
        // (The connections "plantDb" and "siteDb" reach one database; both configurations use pcu_.)
        java.util.Map<String, TestDb> dbs = java.util.Map.of("plantDb", db, "siteDb", db);
        java.util.Map<String, ChartConfiguration> records = java.util.Map.of(
            "plant", config("plantDb", "pcu_"), "site", config("siteDb", "pcu_"));
        ChartPermissions admins = new ChartPermissions("Administrator", List.of(), List.of(), List.of());
        ChartService plant = new ChartService(store("Plant", config("plantDb", "pcu_"), records, dbs), admins);
        ChartRecord c = Charts.create(plant, ALICE, "Private", "", Visibility.PRIVATE, List.of(), "{}");
        ChartService site = new ChartService(store("Site", config("siteDb", "pcu_"), records, dbs), admins);
        // Site's admin neither lists nor opens Plant's private chart: the table stays Plant's.
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.list(site, ADMIN)).code());
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> site.open(ADMIN, c.id())).code());
        assertEquals("Private", plant.open(ALICE, c.id()).chart().title());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aTableIsHandedOnOnceItsOwnerShowsAClaimOnAnotherDatabase(TestDb db) throws Exception {
        TestDb other = TestDb.h2("charts" + DB.incrementAndGet());
        java.util.Map<String, TestDb> dbs = java.util.Map.of("oldDb", db, "newDb", other, "siteDb", db);
        java.util.Map<String, ChartConfiguration> records = new java.util.HashMap<>(
            java.util.Map.of("plant", config("oldDb", "pcu_")));
        ChartPermissions admins = new ChartPermissions("Administrator", List.of(), List.of(), List.of());
        ChartRecord c = Charts.create(new ChartService(store("Plant", config("oldDb", "pcu_"), records, dbs), admins),
            ALICE, "Left behind", "", Visibility.EVERYONE, List.of(), "{}");
        // Plant moves to another connection (another database, the same prefix); Site uses the old one.
        records.put("plant", config("newDb", "pcu_"));
        records.put("site", config("siteDb", "pcu_"));
        ChartStore site = store("Site", config("siteDb", "pcu_"), records, dbs);
        // Until Plant has claimed a table through its new connection, nothing shows it left.
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(site)).code());
        Charts.listLive(store("Plant", config("newDb", "pcu_"), records, dbs));
        // Its claim there has another id: the old table is another one, and passes to Site.
        assertEquals(List.of(c.id()), Charts.listLive(site).stream().map(ChartRecord::id).toList());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aClaimFromBeforeClaimIdsGetsOneAndStaysItsOwners(TestDb db) throws Exception {
        java.util.Map<String, TestDb> dbs = java.util.Map.of("plantDb", db, "siteDb", db);
        java.util.Map<String, ChartConfiguration> records = java.util.Map.of(
            "plant", config("plantDb", "pcu_"), "site", config("siteDb", "pcu_"));
        ChartStore plant = store("Plant", config("plantDb", "pcu_"), records, dbs);
        Charts.listLive(plant);
        db.exec("UPDATE pcu_owner SET claim_id = NULL WHERE owner_slot = 1");
        ChartStore site = store("Site", config("siteDb", "pcu_"), records, dbs);
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(site)).code());
        Charts.listLive(plant);
        try (java.sql.Connection conn = db.open()) {
            ChartStore.Claim claim = ChartStore.claimOf(conn, "pcu_").orElseThrow();
            assertEquals("Plant", claim.config());
            assertTrue(claim.id() != null);
        }
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(site)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartTableBelongsToOneConfiguration(TestDb db) throws Exception {
        ChartStore a = new ChartStore("pcu_", db::open, db);
        ChartStore b = new ChartStore("pcu_", db::open, db);
        a.claim("plant", (n, id) -> n.equals("lab"));
        a.claim("plant", (n, id) -> true); // its own claim again
        // A second configuration reaching the same table while the first keeps it: refused.
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> b.claim("lab", (n, id) -> n.equals("plant"))).code());
        // Once the first has left it (renamed or deleted), the table passes on.
        b.claim("lab", (n, id) -> false);
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> a.claim("plant", (n, id) -> n.equals("lab"))).code());
        // A configuration's store claims on first use (after a database outage at start, say):
        // while "lab" keeps it, "plant" cannot use the table at all.
        ChartStore late = new ChartStore("pcu_", db::open, db, "plant", (n, id) -> n.equals("lab"));
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(late)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void ownershipIsCheckedOnEveryOperation(TestDb db) throws Exception {
        // "lab" uses the table first; then the owner row says "plant" (another database the
        // connection now points at, say): lab's next operation is refused, not served.
        ChartStore lab = new ChartStore("pcu_", db::open, db, "lab", (n, id) -> n.equals("plant"));
        Charts.listLive(lab);
        db.exec("UPDATE pcu_owner SET config_name = 'plant' WHERE owner_slot = 1");
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(lab)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void everyStatementOnTheChartDatabaseGivesUpAfterItsTimeout(TestDb db) throws Exception {
        // (A database that hangs fails the request instead of holding its thread for ever.)
        List<Integer> timeouts = new java.util.concurrent.CopyOnWriteArrayList<>();
        AtomicInteger statements = new AtomicInteger();
        ChartStore.ConnectionSource source = () -> {
            java.sql.Connection c = db.open();
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    Object out;
                    try {
                        out = m.invoke(c, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                    if (!m.getName().equals("prepareStatement")) {
                        return out;
                    }
                    statements.incrementAndGet();
                    java.sql.PreparedStatement ps = (java.sql.PreparedStatement) out;
                    return java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                        new Class<?>[] {java.sql.PreparedStatement.class}, (p2, m2, a2) -> {
                            if (m2.getName().equals("setQueryTimeout")) {
                                timeouts.add((Integer) a2[0]);
                            }
                            try {
                                return m2.invoke(ps, a2);
                            } catch (java.lang.reflect.InvocationTargetException e) {
                                throw e.getCause();
                            }
                        });
                });
        };
        ChartService s = new ChartService(new ChartStore("pcu_", source, db, "default", ChartStore.Owners.NONE),
            new ChartPermissions("Administrator", List.of(), List.of(), List.of()));
        ChartRecord c = Charts.create(s, ALICE, "Flows", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.list(s, ALICE);
        Charts.star(s, BOB, c.id(), true);
        s.open(BOB, c.id());
        Charts.delete(s, ALICE, c.id());
        assertTrue(statements.get() > 5);
        assertEquals(statements.get(), timeouts.size());
        assertTrue(timeouts.stream().allMatch(t -> t == ChartStore.QUERY_TIMEOUT_S), timeouts.toString());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theDatabaseCountsTheChartsThatAreNotDeleted(TestDb db) throws Exception {
        ChartService s = open(db);
        assertEquals(0, s.countLive());
        ChartRecord a = Charts.create(s, ALICE, "A", "", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, BOB, "B", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, BOB, "C", "", Visibility.PRIVATE, List.of(), "{}");
        assertEquals(3, s.countLive());
        Charts.delete(s, ALICE, a.id());
        assertEquals(2, s.countLive());
    }
}
