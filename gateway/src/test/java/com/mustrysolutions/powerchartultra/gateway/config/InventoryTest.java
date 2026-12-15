package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;

import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;

/**
 * Which configurations run, the names shared but for case and who owns which chart table are all
 * decided from one snapshot of every record, and an owner that cannot be told for sure keeps its table.
 */
class InventoryTest {

    private static final TableOwnership.Claims NO_CLAIMS = c -> Optional.empty();

    /** Whether the configuration that {@code owner} names (by name, a claim from before keys) keeps its table from {@code self}. */
    private static boolean keeps(String owner, String self, ChartConfiguration mine, Inventory inv) {
        return TableOwnership.keepsTable(new TableClaims.Claim(owner, "c1"), self, null, mine, inv.owners(), NO_CLAIMS);
    }

    private static Resource stored(String name, boolean enabled, String json) {
        return Resource.newBuilder()
            .setResourcePath(new ResourcePath(ChartConfiguration.RESOURCE_TYPE, name))
            .setResourceCollectionName("core")
            .setApplicationScope("A")
            .putData("config.json", json.getBytes(StandardCharsets.UTF_8))
            .putAttribute("enabled", enabled)
            .build();
    }

    private static Resource on(String name, String prefix) {
        return stored(name, true, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"" + prefix + "\"}");
    }

    /** A record whose config.json cannot be read (a limit that is no whole number). */
    private static Resource unreadable(String name) {
        return stored(name, true, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\", \"maxPens\": \"twelve\"}");
    }

    private static DecodedResource<ChartConfiguration> decoded(Resource r) throws Exception {
        return ChartConfiguration.META.getCodec().decode(r);
    }

    @Test
    void anUnreadableOwnerKeepsItsTableAlsoWhenARecordOfItsNameButForCaseIsReadable() throws Exception {
        // "Plant" owns pcu_ and can no longer be read; "plant" is readable, on another prefix;
        // "Third" uses pcu_ on the same connection.
        Resource plant = unreadable("Plant");
        Resource twin = on("plant", "pcx_");
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(plant, twin, third), List.of(decoded(twin), decoded(third)));
        assertEquals(2, inv.owners().named("plant").size(), "its owner cannot be told for sure");
        assertTrue(keeps("Plant", "Third", decoded(third).config(), inv), "Third does not take Plant's charts");
        // (Both Plants are faulted with why; Third runs.)
        assertEquals(Set.of("plant"), inv.ambiguous().keySet());
        assertEquals(List.of("Third"), inv.runnable().stream().map(DecodedResource::name).toList());
        assertEquals(Set.of("plant"), inv.unreadable().keySet());
    }

    @Test
    void anUnreadableOwnerAloneKeepsItsTable() throws Exception {
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(unreadable("Plant"), third), List.of(decoded(third)));
        assertTrue(keeps("Plant", "Third", decoded(third).config(), inv));
        assertTrue(inv.unreadable().get("plant").contains("twelve"), inv.unreadable().toString());
        assertTrue(inv.ambiguous().isEmpty());
    }

    @Test
    void twoReadableRecordsOfOneNameButForCaseKeepTheirTablesAndNeitherRuns() throws Exception {
        Resource plant = on("Plant", "pcu_");
        Resource lower = on("plant", "pcx_");
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(plant, lower, third), List.of(decoded(plant), decoded(lower), decoded(third)));
        assertEquals(2, inv.owners().named("plant").size());
        assertTrue(keeps("plant", "Third", decoded(third).config(), inv));
        assertEquals(List.of("Third"), inv.runnable().stream().map(DecodedResource::name).toList());
        assertEquals("The configurations 'Plant', 'plant' differ only in case, so none of them runs: a chart finds its "
            + "configuration by name whatever the case. Rename or delete all but one.", inv.ambiguous().get("plant"));
    }

    @Test
    void ownershipReadsEveryRecordDisabledOnesTooWithTheUpdateOverThem() throws Exception {
        Resource plant = stored("Plant", false, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\"}");
        Resource site = on("Site", "pcs_");
        Resource renamed = on("Site", "pcn_");
        Inventory inv = Inventory.of(List.of(plant, site), List.of(decoded(renamed)));
        assertEquals("pcu_", inv.owners().named("plant").get(0).config().tablePrefix(), "disabled, still the owner");
        assertEquals("pcn_", inv.owners().named("site").get(0).config().tablePrefix(), "the update applied is newer");
        // (Disabled: it does not run, and keeps its table.)
        assertEquals(List.of("Site"), inv.runnable().stream().map(DecodedResource::name).toList());
        assertTrue(keeps("Plant", "Site", decoded(on("Site", "pcu_")).config(), inv));
        // (A record the update reads again is readable, however the stored copy read.)
        Resource fixed = on("Plant", "pcu_");
        Inventory later = Inventory.of(List.of(unreadable("Plant")), List.of(decoded(fixed)));
        assertEquals("pcu_", later.owners().named("plant").get(0).config().tablePrefix());
        assertTrue(later.unreadable().isEmpty());
    }

    @Test
    void anOwnerWhoseRecordIsGoneOrNamesAnotherTableHandsItOn() throws Exception {
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(on("Plant", "pcx_"), third), List.of(decoded(third)));
        assertFalse(keeps("Plant", "Third", decoded(third).config(), inv));
        assertFalse(keeps("Gone", "Third", decoded(third).config(), inv));
    }

    // ----- a configuration's key: its resource's uuid, kept through a rename -----

    private static final String KEY = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";

    private static Resource keyed(Resource r, String key) {
        return r.toBuilder().putAttribute("uuid", key).build();
    }

    private static Resource onConnection(String name, String connection, String prefix, boolean enabled) {
        return stored(name, enabled, "{\"databaseConnection\": \"" + connection + "\", \"tablePrefix\": \"" + prefix
            + "\"}");
    }

    @Test
    void aDisabledConfigurationRenamedKeepsItsTableFromAnotherOnASecondConnectionToTheSameDatabase() throws Exception {
        // (Plant claimed pcu_ through plantDb under its key; disabled, it was renamed Site. Maintenance
        // reaches the same database through maintDb, with the same prefix.)
        Resource site = keyed(onConnection("Site", "plantDb", "pcu_", false), KEY);
        Resource maintenance = keyed(onConnection("Maintenance", "maintDb", "pcu_", true), UUID.randomUUID().toString());
        Inventory inv = Inventory.of(List.of(site, maintenance), List.of(decoded(maintenance)));
        assertEquals(KEY, inv.owners().named("site").get(0).key());
        TableClaims.Claim plants = new TableClaims.Claim("Plant", "c1", KEY);
        // (The same claim read through Site's own connection: one table.)
        TableOwnership.Claims same = c -> Optional.of(plants);
        ChartConfiguration mine = decoded(maintenance).config();
        String maintenanceKey = Inventory.key(maintenance);
        assertTrue(TableOwnership.keepsTable(plants, "Maintenance", maintenanceKey, mine, inv.owners(), same));
        assertTrue(TableOwnership.keepsTable(plants, "Maintenance", maintenanceKey, mine, inv.owners(), NO_CLAIMS),
            "cannot be read: kept");
        // (By name alone, as before keys, Plant would be gone and its table handed on.)
        assertFalse(TableOwnership.keepsTable(new TableClaims.Claim("Plant", "c1"), "Maintenance", maintenanceKey, mine,
            inv.owners(), same));
        // (Its own claim under any name.)
        assertFalse(TableOwnership.keepsTable(plants, "Site", KEY, decoded(site).config(), inv.owners(), same));
        // (Deleted: handed on, also to a new configuration that took the old name.)
        Resource newPlant = keyed(onConnection("Plant", "maintDb", "pcz_", true), UUID.randomUUID().toString());
        Inventory gone = Inventory.of(List.of(newPlant, maintenance), List.of(decoded(newPlant), decoded(maintenance)));
        assertFalse(TableOwnership.keepsTable(plants, "Maintenance", maintenanceKey, mine, gone.owners(), same));
        // (A record of its name without a key yet may be it: kept.)
        Inventory unkeyed = Inventory.of(List.of(onConnection("Plant", "plantDb", "pcu_", false), maintenance),
            List.of(decoded(maintenance)));
        assertTrue(TableOwnership.keepsTable(plants, "Maintenance", maintenanceKey, mine, unkeyed.owners(), same));
    }

    @Test
    void copiesOfOneConfigurationNeitherRunNorTakeEachOthersTableAndSayWhy() throws Exception {
        // (A resource folder copied on disk keeps the uuid; the platform's own copy makes a new one.)
        Resource plant = keyed(onConnection("Plant", "plantDb", "pcu_", true), KEY);
        Resource copy = keyed(onConnection("Plant2", "maintDb", "pcu_", true), KEY);
        Resource third = keyed(onConnection("Third", "db", "pcx_", true), UUID.randomUUID().toString());
        Inventory inv = Inventory.of(List.of(plant, copy, third), List.of(decoded(plant), decoded(copy), decoded(third)));
        assertEquals(List.of("Third"), inv.runnable().stream().map(DecodedResource::name).toList());
        assertEquals(Set.of("plant", "plant2"), inv.ambiguous().keySet());
        assertTrue(inv.ambiguous().get("plant2").contains("are copies of one configuration"), inv.ambiguous().get("plant2"));
        assertTrue(inv.ambiguous().get("plant2").contains("'Plant', 'Plant2'"), inv.ambiguous().get("plant2"));
        // (Neither can be told for the other: the table stays where it is.)
        TableClaims.Claim claim = new TableClaims.Claim("Plant", "c1", KEY);
        assertTrue(TableOwnership.keepsTable(claim, "Third", Inventory.key(third), decoded(third).config(), inv.owners(),
            NO_CLAIMS));
    }

    @Test
    void aRecordWithoutAKeyIsGivenOneAndOneWithAKeyKeepsIt() throws Exception {
        Resource bare = on("Plant", "pcu_");
        assertNull(Inventory.key(bare));
        Resource given = Rewrites.keyGiven(bare).orElseThrow();
        assertEquals(UUID.fromString(Inventory.key(given)).toString(), Inventory.key(given));
        assertEquals(decoded(bare).config(), decoded(given).config(), "its settings as they were");
        assertTrue(Rewrites.keyGiven(given).isEmpty());
        // (A uuid that is no uuid counts as none.)
        assertNull(Inventory.key(keyed(bare, "not-a-uuid")));
    }

    @Test
    void aChartNamingADisabledOrUnreadableConfigurationIsToldSoNotToCreateIt() throws Exception {
        Resource off = stored("Off", false, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcx_\"}");
        Resource running = on("Plant", "pcu_");
        Inventory inv = Inventory.of(List.of(off, unreadable("Broken"), running), List.of(decoded(off), decoded(running)));
        assertEquals(Set.of("off"), inv.disabled());
        // (Found ignoring case, as a chart finds its configuration.)
        String disabled = Configurations.notRunning("off", inv.ambiguous(), inv.disabled(), inv.unreadable());
        assertTrue(disabled.contains("'off' is disabled"), disabled);
        assertFalse(disabled.contains("Create it"), disabled);
        String broken = Configurations.notRunning("Broken", inv.ambiguous(), inv.disabled(), inv.unreadable());
        assertTrue(broken.contains("could not be read") && broken.contains("the gateway page says why"), broken);
        // (Why it could not be read is the gateway page's to tell: its file's text is not.)
        assertFalse(broken.contains("twelve"), broken);
        assertFalse(broken.contains("Create it"), broken);
        // A name no record has: create it.
        assertEquals(Configurations.notFound("Other"),
            Configurations.notRunning("Other", inv.ambiguous(), inv.disabled(), inv.unreadable()));
        // A disabled record whose name another shares but for case: that says why first.
        Resource twin = on("off", "pcy_");
        Inventory both = Inventory.of(List.of(off, twin), List.of(decoded(off), decoded(twin)));
        assertTrue(Configurations.notRunning("Off", both.ambiguous(), both.disabled(), both.unreadable())
            .contains("differ only in case"));
    }
}
