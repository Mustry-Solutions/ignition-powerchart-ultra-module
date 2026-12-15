package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartStore;
import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;
import com.mustrysolutions.powerchartultra.gateway.charts.TestDb;

/**
 * A chart table's claim is read only through the one entry point that brings the owner table up to
 * date and records the owner's key first, for configurations that run and those that do not, so a
 * rename never hands a table on.
 */
class TableOwnershipTest {

    private static final AtomicInteger DB = new AtomicInteger();
    private static final String PLANT_KEY = "1d7f3c52-0b1e-4a8e-9b61-2f4c5d6e7a80";
    private static final String MAINT_KEY = "8a0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";

    static Stream<TestDb> databases() throws Exception {
        return Stream.of(TestDb.h2("owners" + DB.incrementAndGet()), TestDb.sqlite("owners" + DB.incrementAndGet()));
    }

    private static Resource record(String name, String key, String connection, boolean enabled) {
        return Resource.newBuilder()
            .setResourcePath(new ResourcePath(ChartConfiguration.RESOURCE_TYPE, name))
            .setResourceCollectionName("core")
            .setApplicationScope("A")
            .putData("config.json", ("{\"databaseConnection\": \"" + connection + "\", \"tablePrefix\": \"pcu_\"}")
                .getBytes(StandardCharsets.UTF_8))
            .putAttribute("enabled", enabled)
            .putAttribute("uuid", key)
            .build();
    }

    private static DecodedResource<ChartConfiguration> decoded(Resource r) throws Exception {
        return ChartConfiguration.META.getCodec().decode(r);
    }

    /** An owner table as the module made it before claim ids and keys, claimed by Plant, with one chart. */
    private static void oldSchema(TestDb db) throws Exception {
        db.exec("CREATE TABLE pcu_owner (owner_slot BIGINT NOT NULL PRIMARY KEY, config_name VARCHAR(255), "
            + "claimed_at BIGINT)");
        db.exec("INSERT INTO pcu_owner (owner_slot, config_name, claimed_at) VALUES (1, 'Plant', 0)");
    }

    private static Optional<TableClaims.Claim> claim(TestDb db) throws Exception {
        try (Connection c = db.open()) {
            return TableClaims.claimOf(c, "pcu_");
        }
    }

    /** Maintenance's store as the gateway builds it, on its own connection name to the same database. */
    private static ChartStore maintenance(TestDb db, TableOwnership ownership, Inventory inv) throws Exception {
        ChartConfiguration c = decoded(record("Maintenance", MAINT_KEY, "maintDb", true)).config();
        return new ChartStore("pcu_", db, db, "Maintenance", MAINT_KEY,
            cl -> TableOwnership.keepsTable(cl, "Maintenance", MAINT_KEY, c, inv.owners(), ownership::claimIn));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aDisabledConfigurationOnTheOldOwnerSchemaRenamedKeepsItsTableFromAnotherConnection(TestDb db) throws Exception {
        // (Plant, disabled, owns pcu_ through plantDb with the owner table from before claim ids and
        // keys; Maintenance reaches the same database through maintDb with the same prefix.)
        oldSchema(db);
        Resource plant = record("Plant", PLANT_KEY, "plantDb", false);
        Resource maint = record("Maintenance", MAINT_KEY, "maintDb", true);
        Inventory before = Inventory.of(List.of(plant, maint), List.of(decoded(maint)));
        TableOwnership ownership = new TableOwnership(name -> db.open(), db, before::owners);
        ownership.recordKeys(before, Set.of("maintenance"));
        TableClaims.Claim c = claim(db).orElseThrow();
        assertEquals("Plant", c.config());
        assertEquals(PLANT_KEY, c.key(), "the owner table brought up to date and the key recorded first");
        // Renamed Site (its key kept): Maintenance may not take the table, through either connection.
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", "Site", PLANT_KEY, decoded(plant).config()));
        Resource site = record("Site", PLANT_KEY, "plantDb", false);
        Inventory after = Inventory.of(List.of(site, maint), List.of(decoded(maint)));
        assertThrows(TableClaims.Owned.class, () -> maintenance(db, ownership, after).ensureSchema());
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aRenameIsRefusedWhileTheOwnerTableCannotBeBroughtUpToDateAndTheClaimStays(TestDb db) throws Exception {
        oldSchema(db);
        AtomicBoolean down = new AtomicBoolean(true);
        Resource plant = record("Plant", PLANT_KEY, "plantDb", false);
        Resource maint = record("Maintenance", MAINT_KEY, "maintDb", true);
        Inventory inv = Inventory.of(List.of(plant, maint), List.of(decoded(maint)));
        TableOwnership ownership = new TableOwnership(name -> {
            if (down.get()) {
                throw new java.sql.SQLException("Connection refused.");
            }
            return db.open();
        }, db, inv::owners);
        ownership.recordKeys(inv, Set.of("maintenance"));
        Optional<String> refused = ownership.renameProblem("Plant", "Site", PLANT_KEY, decoded(plant).config());
        assertEquals(Optional.of("Not renamed: the chart table of 'Plant' (plantDb, table prefix pcu_) could not be "
            + "brought up to date to keep its saved charts through a rename: Connection refused. Try again once its "
            + "database answers, or clear its Database Connection first."), refused);
        // (Nothing changed: the claim from before keys still names Plant, and Plant keeps it by name.)
        try (Connection c = db.open(); java.sql.ResultSet rs = c.createStatement()
                .executeQuery("SELECT config_name FROM pcu_owner WHERE owner_slot = 1")) {
            assertTrue(rs.next());
            assertEquals("Plant", rs.getString(1));
        }
        // Without a key to record, it is refused too, the claim left as it is.
        down.set(false);
        assertTrue(ownership.renameProblem("Plant", "Site", null, decoded(plant).config()).orElseThrow()
            .startsWith("Not renamed yet: the chart table of 'Plant' still names it by name only"));
        assertNull(claim(db).orElseThrow().key());
        // Once its database answers, the key is recorded and the rename goes ahead.
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", "Site", PLANT_KEY, decoded(plant).config()));
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aRenameOfAConfigurationWithoutAClaimOrWithoutATableGoesAhead(TestDb db) throws Exception {
        Resource record = record("Plant", PLANT_KEY, "plantDb", false);
        TableOwnership ownership = new TableOwnership(name -> db.open(), db,
            () -> Inventory.of(List.of(record), List.of()).owners());
        ChartConfiguration plant = decoded(record).config();
        // (No owner table: none is made by the check, a fresh install stays quiet.)
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", "Site", PLANT_KEY, plant));
        assertThrows(java.sql.SQLException.class, () -> db.exec("SELECT config_name FROM pcu_owner"));
        // (Another configuration's claim: not Plant's to keep.)
        oldSchema(db);
        db.exec("UPDATE pcu_owner SET config_name = 'Lab' WHERE owner_slot = 1");
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", "Site", null, plant));
    }

    /** A store as the gateway builds it for this record, over the records {@code records} holds at each use. */
    private static ChartStore store(TestDb db, TableOwnership ownership, Resource r,
            java.util.function.Supplier<Inventory> records) throws Exception {
        ChartConfiguration c = decoded(r).config();
        String key = Inventory.key(r);
        return new ChartStore("pcu_", db, db, r.getResourceName(), key,
            TableOwnership.owners(r.getResourceName(), key, c, () -> records.get().owners(), ownership::claimIn));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aClaimFromBeforeKeysWhoseNameTwoRecordsShareButForCaseTakesNoKeyAndTheRenameThatWouldKeyItIsRefused(TestDb db)
            throws Exception {
        // (Plant owns pcu_ with a claim from before keys; on the upgrade "plant" is there too, on
        // another connection name that reaches the same table. Neither runs: their names differ only
        // in case.)
        oldSchema(db);
        String otherKey = "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b";
        Resource plant = record("Plant", PLANT_KEY, "plantDb", true);
        Resource twin = record("plant", otherKey, "otherDb", true);
        java.util.concurrent.atomic.AtomicReference<Inventory> now = new java.util.concurrent.atomic.AtomicReference<>(
            Inventory.of(List.of(plant, twin), List.of()));
        TableOwnership ownership = new TableOwnership(name -> db.open(), db, () -> now.get().owners());
        // (The background migration leaves it: neither runs nor has its key recorded.)
        ownership.recordKeys(now.get(), Set.of());
        // Through the one entry point, "plant" never gives it its key: the claim names Plant exactly.
        try (Connection c = db.open()) {
            TableOwnership.TableOwners owners = now.get().owners();
            assertNull(TableClaims.upgradedClaim(c, db, "pcu_", "plant", otherKey, owners::names, false).orElseThrow().key());
            // (Nor Plant, while "plant" shares its name but for case.)
            assertNull(TableClaims.upgradedClaim(c, db, "pcu_", "Plant", PLANT_KEY, owners::names, false).orElseThrow().key());
        }
        assertNull(claim(db).orElseThrow().key());
        // Renaming "plant" writes nothing: the claim is not its own, so it has nothing to keep.
        assertEquals(Optional.empty(), ownership.renameProblem("plant", "Lab", otherKey, decoded(twin).config()));
        TableClaims.Claim still = claim(db).orElseThrow();
        assertEquals("Plant", still.config());
        assertNull(still.key());
        // Renaming Plant, which would key it, is refused with why while the names are shared.
        assertEquals(Optional.of("Not renamed: the chart table of 'Plant' was claimed under the name 'Plant' before keys, "
            + "and the configurations 'Plant', 'plant' share that name but for case, so whose it is cannot be told and "
            + "its key is not recorded there. Rename or delete the others first."),
            ownership.renameProblem("Plant", "Site", PLANT_KEY, decoded(plant).config()));
        assertNull(claim(db).orElseThrow().key());
        // "plant" renamed Lab: Plant runs and takes its key; Lab, on its own connection to the same
        // table, may not take it, and its private charts stay Plant's.
        Resource lab = record("Lab", otherKey, "otherDb", true);
        now.set(Inventory.of(List.of(plant, lab), List.of()));
        assertThrows(TableClaims.Owned.class, () -> store(db, ownership, lab, now::get).ensureSchema());
        store(db, ownership, plant, now::get).ensureSchema();
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
        assertThrows(TableClaims.Owned.class, () -> store(db, ownership, lab, now::get).ensureSchema());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aClaimFromBeforeKeysThatNoRecordHasExactlyTakesNoKeyAndOnlyTheRenameBackToItsNameGoesAhead(TestDb db)
            throws Exception {
        // (The claim names Plant; the one record is "plant", renamed by hand before the upgrade.)
        oldSchema(db);
        Resource plant = record("plant", PLANT_KEY, "plantDb", true);
        java.util.concurrent.atomic.AtomicReference<Inventory> now = new java.util.concurrent.atomic.AtomicReference<>(
            Inventory.of(List.of(plant), List.of()));
        TableOwnership ownership = new TableOwnership(name -> db.open(), db, () -> now.get().owners());
        // Its store still uses its table, the claim left as it is.
        store(db, ownership, plant, now::get).ensureSchema();
        TableClaims.Claim c = claim(db).orElseThrow();
        assertEquals("Plant", c.config());
        assertNull(c.key());
        assertEquals(Optional.of("Not renamed: the chart table of 'plant' was claimed under the name 'Plant' before keys, "
            + "which no configuration has exactly, so its key is not recorded there. Rename it to 'Plant' first: its key "
            + "is then recorded, and it keeps its saved charts through any later rename."),
            ownership.renameProblem("plant", "Site", PLANT_KEY, decoded(plant).config()));
        assertEquals(Optional.empty(), ownership.renameProblem("plant", "Plant", PLANT_KEY, decoded(plant).config()));
        assertNull(claim(db).orElseThrow().key());
        // Renamed Plant: its key is recorded.
        Resource renamed = record("Plant", PLANT_KEY, "plantDb", false);
        now.set(Inventory.of(List.of(renamed), List.of()));
        ownership.recordKeys(now.get(), Set.of());
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
    }

    /**
     * The background check of a running configuration's tables as the gateway makes it
     * ({@code Configurations.checkTables}): its store claims the table, and what its owner row holds
     * then is noted.
     */
    private static void backgroundCheck(TestDb db, TableOwnership ownership, Resource r,
            java.util.function.Supplier<Inventory> records) throws Exception {
        ownership.recorded(r.getResourceName(), Inventory.key(r), decoded(r).config(),
            store(db, ownership, r, records).ensureSchema());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anEnabledConfigurationWhoseClaimFromBeforeKeysHasItsNameInOtherLettersIsNotRenamedAfterItsCheck(TestDb db)
            throws Exception {
        // (Enabled "plant" on a table whose claim from before keys names "Plant": its store uses the
        // table, the claim left as it is, since no record has that name exactly.)
        oldSchema(db);
        Resource plant = record("plant", PLANT_KEY, "plantDb", true);
        java.util.concurrent.atomic.AtomicReference<Inventory> now = new java.util.concurrent.atomic.AtomicReference<>(
            Inventory.of(List.of(plant), List.of(decoded(plant))));
        TableOwnership ownership = new TableOwnership(name -> db.open(), db, () -> now.get().owners());
        backgroundCheck(db, ownership, plant, now::get);
        assertNull(claim(db).orElseThrow().key(), "the check succeeds without keying the claim");
        // A rename to Site would leave the claim to a name no record has: refused with why, whatever
        // the check found.
        assertEquals(Optional.of("Not renamed: the chart table of 'plant' was claimed under the name 'Plant' before keys, "
            + "which no configuration has exactly, so its key is not recorded there. Rename it to 'Plant' first: its key "
            + "is then recorded, and it keeps its saved charts through any later rename."),
            ownership.renameProblem("plant", "Site", PLANT_KEY, decoded(plant).config()));
        // Renamed back to Plant, its next check records its key, and only then may it become Site.
        assertEquals(Optional.empty(), ownership.renameProblem("plant", "Plant", PLANT_KEY, decoded(plant).config()));
        Resource renamed = record("Plant", PLANT_KEY, "plantDb", true);
        now.set(Inventory.of(List.of(renamed), List.of(decoded(renamed))));
        backgroundCheck(db, ownership, renamed, now::get);
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", "Site", PLANT_KEY, decoded(renamed).config()));
        // Site keeps its table and its charts: the claim holds its key.
        Resource site = record("Site", PLANT_KEY, "plantDb", true);
        now.set(Inventory.of(List.of(site), List.of(decoded(site))));
        backgroundCheck(db, ownership, site, now::get);
        TableClaims.Claim c = claim(db).orElseThrow();
        assertEquals("Site", c.config());
        assertEquals(PLANT_KEY, c.key());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aRenameReadsTheOwnerRowAgainWhateverAnEarlierCheckFound(TestDb db) throws Exception {
        // (Plant's check found its key on its claim; then the owner table was restored from a backup
        // taken before keys.)
        oldSchema(db);
        Resource plant = record("Plant", PLANT_KEY, "plantDb", true);
        Resource twin = record("plant", "5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b", "otherDb", false);
        java.util.concurrent.atomic.AtomicReference<Inventory> now = new java.util.concurrent.atomic.AtomicReference<>(
            Inventory.of(List.of(plant), List.of(decoded(plant))));
        TableOwnership ownership = new TableOwnership(name -> db.open(), db, () -> now.get().owners());
        backgroundCheck(db, ownership, plant, now::get);
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
        db.exec("UPDATE pcu_owner SET config_key = NULL WHERE owner_slot = 1");
        // (A record of its name but for case came meanwhile, so the claim cannot take its key now.)
        now.set(Inventory.of(List.of(plant, twin), List.of(decoded(plant))));
        assertTrue(ownership.renameProblem("Plant", "Site", PLANT_KEY, decoded(plant).config()).orElseThrow()
            .startsWith("Not renamed: the chart table of 'Plant' was claimed under the name 'Plant' before keys, and the "
                + "configurations 'Plant', 'plant' share that name"));
        assertNull(claim(db).orElseThrow().key());
    }
}
