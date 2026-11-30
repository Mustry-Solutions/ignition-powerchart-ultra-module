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

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;

/**
 * Which configurations run, the names shared but for case and who owns which chart table are all
 * decided from one snapshot of every record, and an owner that cannot be told for sure keeps its table.
 */
class InventoryTest {

    private static final Configurations.Claims NO_CLAIMS = c -> Optional.empty();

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
        Map<String, ChartConfiguration> owners = inv.owners();
        assertTrue(owners.containsKey("plant"));
        assertNull(owners.get("plant"), "its owner cannot be told for sure");
        assertTrue(Configurations.keepsTable("Plant", "c1", "Third", decoded(third).config(), owners, NO_CLAIMS),
            "Third does not take Plant's charts");
        // (Both Plants are faulted with why; Third runs.)
        assertEquals(Set.of("plant"), inv.ambiguous().keySet());
        assertEquals(List.of("Third"), inv.runnable().stream().map(DecodedResource::name).toList());
        assertEquals(Set.of("plant"), inv.unreadable().keySet());
    }

    @Test
    void anUnreadableOwnerAloneKeepsItsTable() throws Exception {
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(unreadable("Plant"), third), List.of(decoded(third)));
        assertTrue(Configurations.keepsTable("Plant", "c1", "Third", decoded(third).config(), inv.owners(), NO_CLAIMS));
        assertTrue(inv.unreadable().get("plant").contains("twelve"), inv.unreadable().toString());
        assertTrue(inv.ambiguous().isEmpty());
    }

    @Test
    void twoReadableRecordsOfOneNameButForCaseKeepTheirTablesAndNeitherRuns() throws Exception {
        Resource plant = on("Plant", "pcu_");
        Resource lower = on("plant", "pcx_");
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(plant, lower, third), List.of(decoded(plant), decoded(lower), decoded(third)));
        assertNull(inv.owners().get("plant"));
        assertTrue(Configurations.keepsTable("plant", "c1", "Third", decoded(third).config(), inv.owners(), NO_CLAIMS));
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
        assertEquals("pcu_", inv.owners().get("plant").tablePrefix(), "disabled, still the owner");
        assertEquals("pcn_", inv.owners().get("site").tablePrefix(), "the update applied is newer");
        // (Disabled: it does not run, and keeps its table.)
        assertEquals(List.of("Site"), inv.runnable().stream().map(DecodedResource::name).toList());
        assertTrue(Configurations.keepsTable("Plant", "c1", "Site", decoded(on("Site", "pcu_")).config(), inv.owners(),
            NO_CLAIMS));
        // (A record the update reads again is readable, however the stored copy read.)
        Resource fixed = on("Plant", "pcu_");
        Inventory later = Inventory.of(List.of(unreadable("Plant")), List.of(decoded(fixed)));
        assertEquals("pcu_", later.owners().get("plant").tablePrefix());
        assertTrue(later.unreadable().isEmpty());
    }

    @Test
    void anOwnerWhoseRecordIsGoneOrNamesAnotherTableHandsItOn() throws Exception {
        Resource third = on("Third", "pcu_");
        Inventory inv = Inventory.of(List.of(on("Plant", "pcx_"), third), List.of(decoded(third)));
        assertFalse(Configurations.keepsTable("Plant", "c1", "Third", decoded(third).config(), inv.owners(), NO_CLAIMS));
        assertFalse(Configurations.keepsTable("Gone", "c1", "Third", decoded(third).config(), inv.owners(), NO_CLAIMS));
    }
}
