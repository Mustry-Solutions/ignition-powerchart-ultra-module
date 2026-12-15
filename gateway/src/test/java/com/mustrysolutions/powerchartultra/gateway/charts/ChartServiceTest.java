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
import com.mustrysolutions.powerchartultra.gateway.config.OwnershipFixtures;
import com.mustrysolutions.powerchartultra.gateway.config.TableOwnership;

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
        return new ChartService(Charts.store("pcu_", db, db), p, clock::incrementAndGet,
            () -> "chart" + ids.incrementAndGet());
    }

    static ChartService open(TestDb db) {
        return service(db, new ChartPermissions("Administrator", List.of(), List.of(), List.of()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOwnerNameIsCutToItsColumnAndAnIdentityTooLongForItsColumnIsRefused(TestDb db) throws Exception {
        ChartService s = open(db);
        // (A display name of 300 letters, of which each "e" with an accent takes two bytes.)
        String display = "\u00e9".repeat(300);
        ChartUser longName = new ChartUser("default", "erin", display, java.util.Set.of(), true);
        ChartRecord c = Charts.create(s, longName, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        String owner = s.open(longName, c.id()).chart().ownerName();
        assertEquals(127, owner.length(), owner);
        assertTrue(owner.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= StoreSchema.MAX_STRING);
        // (A character of two halves is never split.)
        String pairs = "\ud83d\ude00".repeat(100);
        String cut = ChartService.ownerName(pairs);
        assertEquals(cut.codePoints().count() * 2, cut.length());
        assertTrue(cut.getBytes(java.nio.charset.StandardCharsets.UTF_8).length <= StoreSchema.MAX_STRING);
        assertEquals("Alice", ChartService.ownerName("Alice"));
        // A username or identity provider name longer than its column: refused, nothing stored.
        for (ChartUser u : List.of(new ChartUser("default", "u".repeat(256), "U", java.util.Set.of(), true),
                new ChartUser("p".repeat(256), "erin", "Erin", java.util.Set.of(), true),
                new ChartUser("default", "\u00e9".repeat(128), "U", java.util.Set.of(), true))) {
            var e = assertThrows(ChartException.class, () -> Charts.create(s, u, "Long", "", Visibility.PRIVATE, List.of(), "{}"));
            assertEquals(ChartException.Code.INVALID, e.code());
            assertEquals(ChartException.Code.INVALID, assertThrows(ChartException.class,
                () -> Charts.star(s, u, c.id(), true)).code());
        }
        assertEquals(1, Charts.list(s, longName).size());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void saveOpenRenameShareAndDelete(TestDb db) throws Exception {
        ChartService s = open(db);
        ChartRecord c = s.create(Charts.as(s, ALICE), "  Line 1   flows ", List.of(" Line  1 ", "Quality", "line 1"),
            Visibility.PRIVATE, List.of(), "{\"v\":1,\"pens\":[]}");
        assertEquals("Line 1 flows", c.title());
        // (Trimmed, spaces made one, two that differ only in case one: the first spelling kept.)
        assertEquals(List.of("Line 1", "Quality"), c.tags());
        assertEquals("", c.folder(), "a new chart has tags, no folder");
        assertEquals(List.of("Line 1", "Quality"), s.open(ALICE, c.id()).chart().tags());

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
        ChartException large = assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), wide));
        assertEquals(Code.INVALID, large.code());
        assertEquals("This chart is too large to save (at most 60 kB as stored). Charts grow mostly with many chart "
            + "notes or many long tag paths: remove chart notes or pens it no longer needs.", large.getMessage());
        String fits = "{\"n\":\"" + "x".repeat(ChartService.MAX_STATE - 20) + "\"}";
        assertEquals(fits, s.open(ALICE, Charts.create(s, ALICE, "x", "", Visibility.PRIVATE, List.of(), fits).id())
            .chart().state());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aTitleOrFolderFitsAStringColumnInBytesToo(TestDb db) throws Exception {
        ChartService s = open(db);
        // (150 accented letters: within 200 characters, 300 bytes as stored.)
        ChartException title = assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "\u00e9".repeat(150), "", Visibility.PRIVATE, List.of(), "{}"));
        assertEquals(Code.INVALID, title.code());
        assertEquals("This title is too long: a title has at most 200 characters, fewer with accented letters or "
            + "symbols (255 bytes as stored).", title.getMessage());
        ChartException tag = assertThrows(ChartException.class,
            () -> Charts.create(s, ALICE, "x", "\u00fc".repeat(41), Visibility.PRIVATE, List.of(), "{}"));
        assertEquals(Code.INVALID, tag.code());
        assertTrue(tag.getMessage().endsWith("is too long: a tag has at most 40 characters."), tag.getMessage());
        // (127 of them, 254 bytes, fit; so do 200 plain letters, and a tag of 40 accented ones.)
        ChartRecord fits = Charts.create(s, ALICE, "\u00e9".repeat(127), "\u00fc".repeat(40), Visibility.PRIVATE,
            List.of(), "{}");
        assertEquals("\u00e9".repeat(127), s.open(ALICE, fits.id()).chart().title());
        Charts.create(s, ALICE, "x".repeat(200), "y".repeat(40), Visibility.PRIVATE, List.of(), "{}");
        assertThrows(ChartException.class, () -> Charts.update(s, ALICE, fits.id(),
            new ChartService.Patch("\u20ac".repeat(86), null, null, null, null)), "a rename is checked so too");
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
        assertEquals(List.of(folder), read.tags());
        assertEquals(state, read.state());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void listPutsOwnChartsFirstSortedByTitle(TestDb db) throws Exception {
        ChartService s = open(db);
        Charts.create(s, BOB, "Shared B", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.create(s, ALICE, "b", "Z", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, ALICE, "a", "Z", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, ALICE, "c", "", Visibility.PRIVATE, List.of(), "{}");
        List<String> titles = Charts.list(s, ALICE).stream().map(ChartRecord::title).toList();
        assertEquals(List.of("a", "b", "c", "Shared B"), titles);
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
        return Charts.store(c.tablePrefix(), db, db, name, cl -> OwnershipFixtures.keepsTable(cl.config(), cl.id(),
            name, c, records, theirs -> {
                try (java.sql.Connection conn = dbs.get(theirs.databaseConnection()).open()) {
                    return TableClaims.claimOf(conn, theirs.tablePrefix());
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

    /** A configuration's store as the gateway builds it, under its key, the records with theirs. */
    static ChartStore keyed(String name, String key, ChartConfiguration c, java.util.List<TableOwnership.TableOwners.Owner> records,
            java.util.Map<String, TestDb> dbs) {
        TestDb db = dbs.get(c.databaseConnection());
        return new ChartStore(c.tablePrefix(), db, db, name, key, TableOwnership.owners(name, key, c,
            () -> new TableOwnership.TableOwners(records), theirs -> {
                try (java.sql.Connection conn = dbs.get(theirs.databaseConnection()).open()) {
                    return TableClaims.claimOf(conn, theirs.tablePrefix());
                } catch (Exception e) {
                    return java.util.Optional.empty();
                }
            }));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDisabledConfigurationRenamedKeepsItsTableFromAnotherConnectionToTheSameDatabase(TestDb db) throws Exception {
        // (Plant saves a private chart on pcu_ through plantDb; Maintenance reaches the same database
        // through maintDb with the same prefix. Plant is disabled and renamed Site: its key stays.)
        java.util.Map<String, TestDb> dbs = java.util.Map.of("plantDb", db, "maintDb", db);
        String plantKey = "1d7f3c52-0b1e-4a8e-9b61-2f4c5d6e7a80";
        String maintKey = "8a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
        ChartConfiguration plantCfg = config("plantDb", "pcu_");
        ChartConfiguration maintCfg = config("maintDb", "pcu_");
        ChartPermissions admins = new ChartPermissions("Administrator", List.of(), List.of(), List.of());
        java.util.List<TableOwnership.TableOwners.Owner> records = new java.util.ArrayList<>(List.of(
            new TableOwnership.TableOwners.Owner("Plant", plantKey, plantCfg),
            new TableOwnership.TableOwners.Owner("Maintenance", maintKey, maintCfg)));
        ChartService plant = new ChartService(keyed("Plant", plantKey, plantCfg, records, dbs), admins);
        ChartRecord c = Charts.create(plant, ALICE, "Private", "", Visibility.PRIVATE, List.of(), "{}");
        records.set(0, new TableOwnership.TableOwners.Owner("Site", plantKey, plantCfg));
        // Maintenance's admin neither lists nor opens Plant's private chart: the renamed one keeps it.
        ChartService maintenance = new ChartService(keyed("Maintenance", maintKey, maintCfg, records, dbs), admins);
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.list(maintenance, ADMIN)).code());
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> maintenance.open(ADMIN, c.id())).code());
        try (java.sql.Connection conn = db.open()) {
            assertEquals(new TableClaims.Claim("Plant", TableClaims.claimOf(conn, "pcu_").orElseThrow().id(), plantKey),
                TableClaims.claimOf(conn, "pcu_").orElseThrow());
        }
        // Enabled again as Site, it uses its table, the claim brought up to its name.
        ChartService site = new ChartService(keyed("Site", plantKey, plantCfg, records, dbs), admins);
        assertEquals("Private", site.open(ALICE, c.id()).chart().title());
        try (java.sql.Connection conn = db.open()) {
            assertEquals("Site", TableClaims.claimOf(conn, "pcu_").orElseThrow().config());
            assertEquals(plantKey, TableClaims.claimOf(conn, "pcu_").orElseThrow().key());
        }
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.list(maintenance, ADMIN)).code());
        // A new Plant on that table is another configuration (another key): refused too.
        records.add(new TableOwnership.TableOwners.Owner("Plant", "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", plantCfg));
        ChartStore newPlant = keyed("Plant", "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", plantCfg, records, dbs);
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(newPlant)).code());
        // Once Site is deleted, the table passes on.
        records.remove(0);
        assertEquals(List.of(c.id()), Charts.listLive(newPlant).stream().map(ChartRecord::id).toList());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aClaimByNameFromBeforeKeysStaysItsOwnersAndTakesItsKey(TestDb db) throws Exception {
        java.util.Map<String, TestDb> dbs = java.util.Map.of("plantDb", db, "maintDb", db);
        ChartConfiguration plantCfg = config("plantDb", "pcu_");
        java.util.List<TableOwnership.TableOwners.Owner> records = new java.util.ArrayList<>(List.of(
            new TableOwnership.TableOwners.Owner("Plant", null, plantCfg),
            new TableOwnership.TableOwners.Owner("Maintenance", "8a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d",
                config("maintDb", "pcu_"))));
        Charts.listLive(keyed("Plant", null, plantCfg, records, dbs));
        try (java.sql.Connection conn = db.open()) {
            assertEquals(null, TableClaims.claimOf(conn, "pcu_").orElseThrow().key());
        }
        // (Upgraded: Plant has a key now; its claim by name is still its own, and takes the key.)
        String key = "1d7f3c52-0b1e-4a8e-9b61-2f4c5d6e7a80";
        records.set(0, new TableOwnership.TableOwners.Owner("Plant", key, plantCfg));
        ChartStore maintenance = keyed("Maintenance", "8a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d", config("maintDb", "pcu_"),
            records, dbs);
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(maintenance)).code());
        Charts.listLive(keyed("Plant", key, plantCfg, records, dbs));
        try (java.sql.Connection conn = db.open()) {
            assertEquals(key, TableClaims.claimOf(conn, "pcu_").orElseThrow().key());
        }
        // (A configuration that does not run has its key recorded on its claim from before keys.)
        db.exec("UPDATE pcu_owner SET config_key = NULL WHERE owner_slot = 1");
        try (java.sql.Connection conn = db.open()) {
            // (Only by the exact name it stores: another case is not whose it is for sure.)
            assertEquals(null, TableClaims.upgradedClaim(conn, db, "pcu_", "plant", key, TableClaims.Names.EXACT, false)
                .orElseThrow().key());
            assertEquals(key, TableClaims.upgradedClaim(conn, db, "pcu_", "Plant", key, TableClaims.Names.EXACT, false)
                .orElseThrow().key());
            assertEquals(key, TableClaims.claimOf(conn, "pcu_").orElseThrow().key());
            // (Another configuration's key is never recorded on it.)
            assertEquals(key, TableClaims.upgradedClaim(conn, db, "pcu_", "Plant", "other", TableClaims.Names.EXACT,
                false).orElseThrow().key());
        }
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
            TableClaims.Claim claim = TableClaims.claimOf(conn, "pcu_").orElseThrow();
            assertEquals("Plant", claim.config());
            assertTrue(claim.id() != null);
        }
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(site)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartTableBelongsToOneConfiguration(TestDb db) throws Exception {
        Charts.claim(db, "pcu_", "plant", cl -> cl.config().equals("lab"));
        Charts.claim(db, "pcu_", "plant", cl -> true); // its own claim again
        // A second configuration reaching the same table while the first keeps it: refused.
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class,
            () -> Charts.claim(db, "pcu_", "lab", cl -> cl.config().equals("plant"))).code());
        // Once the first has left it (renamed or deleted), the table passes on.
        Charts.claim(db, "pcu_", "lab", cl -> false);
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class,
            () -> Charts.claim(db, "pcu_", "plant", cl -> cl.config().equals("lab"))).code());
        // A configuration's store claims on first use (after a database outage at start, say):
        // while "lab" keeps it, "plant" cannot use the table at all.
        ChartStore late = Charts.store("pcu_", db::open, db, "plant", cl -> cl.config().equals("lab"));
        assertEquals(Code.CONFLICT, assertThrows(ChartException.class, () -> Charts.listLive(late)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void ownershipIsCheckedOnEveryOperation(TestDb db) throws Exception {
        // "lab" uses the table first; then the owner row says "plant" (another database the
        // connection now points at, say): lab's next operation is refused, not served.
        ChartStore lab = Charts.store("pcu_", db::open, db, "lab", cl -> cl.config().equals("plant"));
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
        ChartService s = new ChartService(Charts.store("pcu_", source, db, "default", TableClaims.Owners.NONE),
            new ChartPermissions("Administrator", List.of(), List.of(), List.of()));
        ChartRecord c = Charts.create(s, ALICE, "Flows", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.list(s, ALICE);
        Charts.star(s, BOB, c.id(), true);
        s.open(BOB, c.id());
        Charts.delete(s, ALICE, c.id());
        assertTrue(statements.get() > 5);
        assertEquals(statements.get(), timeouts.size());
        // (Each its 30 s, but the open counts of a list, within their own budget: ChartList.USAGE_BUDGET_MS.)
        long budget = ChartList.USAGE_BUDGET_MS / 1000;
        assertTrue(timeouts.stream().allMatch(t -> t == ChartStore.QUERY_TIMEOUT_S || (t > 0 && t <= budget)),
            timeouts.toString());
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

    @ParameterizedTest
    @MethodSource("databases")
    void usesThatStartTogetherSetUpTheTablesOnceAndTestConnectionStillDoes(TestDb db) throws Exception {
        AtomicInteger chartTable = new AtomicInteger();
        java.util.concurrent.CountDownLatch inside = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        ChartStore.SchemaInstaller slow = (c, table, columns, upper) -> {
            if (table.equals(StoreSchema.chartTable("pcu_"))) {
                chartTable.incrementAndGet();
                inside.countDown();
                release.await(10, java.util.concurrent.TimeUnit.SECONDS);
            }
            db.ensure(c, table, columns, upper);
        };
        ChartStore store = Charts.store("pcu_", db, slow);
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(4);
        try {
            List<java.util.concurrent.Future<Integer>> uses = new java.util.ArrayList<>();
            uses.add(pool.submit(store::countLive));
            // (The others start while the first sets the tables up, and wait for its lock.)
            assertTrue(inside.await(10, java.util.concurrent.TimeUnit.SECONDS));
            for (int i = 0; i < 3; i++) {
                uses.add(pool.submit(store::countLive));
            }
            Thread.sleep(200);
            release.countDown();
            for (var u : uses) {
                assertEquals(0, u.get(10, java.util.concurrent.TimeUnit.SECONDS));
            }
        } finally {
            pool.shutdownNow();
        }
        assertEquals(1, chartTable.get(), "set up once");
        // Test Connection checks the tables every time.
        store.ensureSchema();
        assertEquals(2, chartTable.get());
    }
}
