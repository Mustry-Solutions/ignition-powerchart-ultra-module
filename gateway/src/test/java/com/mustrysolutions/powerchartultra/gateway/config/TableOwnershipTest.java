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
        TableOwnership ownership = new TableOwnership(name -> db.open(), db);
        Resource plant = record("Plant", PLANT_KEY, "plantDb", false);
        Resource maint = record("Maintenance", MAINT_KEY, "maintDb", true);
        Inventory before = Inventory.of(List.of(plant, maint), List.of(decoded(maint)));
        ownership.recordKeys(before, Set.of("maintenance"));
        TableClaims.Claim c = claim(db).orElseThrow();
        assertEquals("Plant", c.config());
        assertEquals(PLANT_KEY, c.key(), "the owner table brought up to date and the key recorded first");
        // Renamed Site (its key kept): Maintenance may not take the table, through either connection.
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", PLANT_KEY, decoded(plant).config()));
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
        TableOwnership ownership = new TableOwnership(name -> {
            if (down.get()) {
                throw new java.sql.SQLException("Connection refused.");
            }
            return db.open();
        }, db);
        Resource plant = record("Plant", PLANT_KEY, "plantDb", false);
        Resource maint = record("Maintenance", MAINT_KEY, "maintDb", true);
        ownership.recordKeys(Inventory.of(List.of(plant, maint), List.of(decoded(maint))), Set.of("maintenance"));
        Optional<String> refused = ownership.renameProblem("Plant", PLANT_KEY, decoded(plant).config());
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
        assertTrue(ownership.renameProblem("Plant", null, decoded(plant).config()).orElseThrow()
            .startsWith("Not renamed yet: the chart table of 'Plant' still names it by name only"));
        assertNull(claim(db).orElseThrow().key());
        // Once its database answers, the key is recorded and the rename goes ahead.
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", PLANT_KEY, decoded(plant).config()));
        assertEquals(PLANT_KEY, claim(db).orElseThrow().key());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aRenameOfAConfigurationWithoutAClaimOrWithoutATableGoesAhead(TestDb db) throws Exception {
        TableOwnership ownership = new TableOwnership(name -> db.open(), db);
        ChartConfiguration plant = decoded(record("Plant", PLANT_KEY, "plantDb", false)).config();
        // (No owner table: none is made by the check, a fresh install stays quiet.)
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", PLANT_KEY, plant));
        assertThrows(java.sql.SQLException.class, () -> db.exec("SELECT config_name FROM pcu_owner"));
        // (Another configuration's claim: not Plant's to keep.)
        oldSchema(db);
        db.exec("UPDATE pcu_owner SET config_name = 'Lab' WHERE owner_slot = 1");
        assertEquals(Optional.empty(), ownership.renameProblem("Plant", null, plant));
    }
}
