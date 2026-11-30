package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;

import com.inductiveautomation.ignition.common.resourcecollection.PushException;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.common.resourcecollection.ResourceSignature;
import com.inductiveautomation.ignition.gateway.config.JsonResourceCodec;
import org.junit.jupiter.api.Test;

class ConfigurationsTest {

    @SuppressWarnings("unchecked")
    private static final JsonResourceCodec<ChartConfiguration> CODEC =
        (JsonResourceCodec<ChartConfiguration>) ChartConfiguration.META.getCodec();

    private static Resource stored(String json, String description) {
        var b = Resource.newBuilder()
            .setResourcePath(new ResourcePath(ChartConfiguration.RESOURCE_TYPE, "default"))
            .setResourceCollectionName("core")
            .setApplicationScope("A")
            .putData("config.json", json.getBytes(StandardCharsets.UTF_8))
            .putAttribute("enabled", true);
        if (description != null) {
            b.putAttribute("description", description);
        }
        return b.build();
    }

    /**
     * The platform's store as a test sees it: a push lands only on the revision it was made from,
     * and {@code between} is an admin's edit that lands right after the module read the resource.
     */
    private static class Store implements Configurations.Writer {
        Resource current;
        Resource between;
        final List<Resource> pushed = new ArrayList<>();
        int conflicts;

        @Override
        public Optional<Resource> latest(String name) {
            Resource r = current;
            if (between != null) {
                current = between;
                between = null;
            }
            return Optional.of(r);
        }

        @Override
        public CompletableFuture<Void> push(Resource changed, ResourceSignature base) {
            if (!base.equals(Configurations.signature(current))) {
                conflicts++;
                // (As the platform refuses it, 8.3.6.)
                return CompletableFuture.failedFuture(new PushException("MODIFY illegal: signature mismatch"));
            }
            current = changed;
            pushed.add(changed);
            return CompletableFuture.completedFuture(null);
        }
    }

    @Test
    void aMovedDescriptionNeverRestoresSettingsAnAdminChangedMeanwhile() throws Exception {
        Store store = new Store();
        store.current = stored("{\"browseRoots\": [\"[default]Plant\"]}", "Plant trends");
        // The admin narrows the browse roots right after the module read the configuration.
        store.between = stored("{\"browseRoots\": [\"[default]Plant/Line1\"]}", "Plant trends");
        assertTrue(Configurations.rewrite(store, "default", r -> Configurations.UPGRADE_ACTOR,
            Configurations::descriptionMoved));
        assertEquals(1, store.conflicts);
        assertEquals(List.of("[default]Plant/Line1"), CODEC.decode(store.current).config().browseRoots());
        assertEquals("Plant trends", store.current.getDocumentation());
        assertEquals(Optional.empty(), Configurations.legacyDescription(store.current));
    }

    @Test
    void aClearedTickKeepsEverySettingOfTheLatestEdit() throws Exception {
        Store store = new Store();
        store.current = stored("{\"switchChartStorage\": true, \"maxPens\": 20}", null);
        store.between = stored("{\"switchChartStorage\": true, \"maxPens\": 5}", null);
        assertTrue(Configurations.rewrite(store, "default", r -> "admin", Configurations::switchCleared));
        ChartConfiguration now = CODEC.decode(store.current).config();
        assertFalse(now.switchChartStorage());
        assertEquals(5, now.maxPens());
    }

    @Test
    void aFailureThatIsNoNewerEditIsSaid() {
        Store store = new Store() {
            @Override
            public CompletableFuture<Void> push(Resource changed, ResourceSignature base) {
                return CompletableFuture.failedFuture(new PushException("validation failed"));
            }
        };
        store.current = stored("{\"switchChartStorage\": true}", null);
        assertThrows(java.util.concurrent.ExecutionException.class,
            () -> Configurations.rewrite(store, "default", r -> "admin", Configurations::switchCleared));
    }

    @Test
    void nothingIsWrittenOnceTheLatestNeedsNoChange() throws Exception {
        Store store = new Store();
        store.current = stored("{\"switchChartStorage\": true}", null);
        // (Someone else cleared it already.)
        store.between = stored("{\"switchChartStorage\": false}", null);
        assertFalse(Configurations.rewrite(store, "default", r -> "admin", Configurations::switchCleared));
        assertEquals(List.of(), store.pushed);
    }

    @Test
    void tablesInPlaceCountTheCharts() {
        Configurations.TestResult r = Configurations.tablesResult(3, null);
        assertTrue(r.ok());
        assertEquals("Tables are in place. 3 saved charts.", r.message());
        assertEquals("Tables are in place. 1 saved chart.", Configurations.tablesResult(1, null).message());
    }

    @Test
    void aFavouriteTableThatCannotBeCreatedFaultsTheStatusWithTheReason() {
        Configurations.TestResult r = Configurations.tablesResult(2,
            "the table pcu_favourite could not be created: permission denied for schema public");
        assertFalse(r.ok());
        assertEquals(2, r.charts());
        assertEquals("Favourites are unavailable: the table pcu_favourite could not be created: permission denied for "
            + "schema public. Saved charts work (2 saved charts).", r.message());
    }

    private static ChartConfiguration on(String connection, String prefix) {
        return new ChartConfiguration(connection, prefix, "", List.of(), List.of(), List.of(), List.of(), 5, 5, "", 5000, null);
    }

    private static final Configurations.Claims NO_CLAIMS = c -> Optional.empty();

    @Test
    void aTableIsHandedOnOnlyOnceItsOwnerVerifiablyLeftIt() {
        ChartConfiguration site = on("db", "pcu_");
        // (Plant, on pcu_, was renamed Site; a new Plant was made on pcn_. The table still records Plant.)
        java.util.Map<String, ChartConfiguration> tables = java.util.Map.of("site", site, "plant", on("db", "pcn_"));
        assertFalse(Configurations.keepsTable("Plant", "x", "Site", site, tables, NO_CLAIMS), "another prefix, another table");
        // (While Plant still names pcu_ on the same connection, it keeps it; deleted, it hands it on.)
        assertTrue(Configurations.keepsTable("Plant", "x", "Site", site, java.util.Map.of("plant", on("DB", "PCU_")), NO_CLAIMS));
        assertFalse(Configurations.keepsTable("Plant", "x", "Site", site, java.util.Map.of("site", site), NO_CLAIMS));
        // (Two configurations that swapped names each take their own table.)
        java.util.Map<String, ChartConfiguration> swapped = java.util.Map.of("a", on("db", "t2_"), "b", on("db", "t1_"));
        assertFalse(Configurations.keepsTable("A", "x", "B", on("db", "t1_"), swapped, NO_CLAIMS));
        assertFalse(Configurations.keepsTable("B", "x", "A", on("db", "t2_"), swapped, NO_CLAIMS));
        // (A configuration that cannot be read may name any table: it keeps what it owns.)
        java.util.Map<String, ChartConfiguration> unread = new java.util.HashMap<>();
        unread.put("plant", null);
        assertTrue(Configurations.keepsTable("Plant", "x", "Site", site, unread, NO_CLAIMS));
        assertFalse(Configurations.keepsTable("site", "x", "Site", site, tables, NO_CLAIMS), "its own claim");
        // (One that saves no charts uses no table.)
        assertFalse(Configurations.keepsTable("Plant", "x", "Site", site, java.util.Map.of("plant", on("", "pcu_")), NO_CLAIMS));
    }

    @Test
    void theSamePrefixThroughAnotherConnectionIsKeptUnlessThatConnectionShowsAnotherClaim() {
        ChartConfiguration site = on("siteDb", "pcu_");
        java.util.Map<String, ChartConfiguration> tables = java.util.Map.of("plant", on("plantDb", "pcu_"), "site", site);
        // (The two connection names may reach one database.)
        assertTrue(Configurations.keepsTable("Plant", "c1", "Site", site, tables, NO_CLAIMS), "cannot be read");
        assertTrue(Configurations.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore.Claim("Plant", "c1"))),
            "the same claim: the same table");
        assertTrue(Configurations.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore.Claim("Lab", "c2"))),
            "not Plant's claim there");
        assertTrue(Configurations.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore.Claim("Plant", null))),
            "a claim from before ids");
        assertFalse(Configurations.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore.Claim("plant", "c2"))),
            "another claim of Plant: another table");
        assertFalse(Configurations.keepsTable("Plant", null, "Site", site, tables,
            c -> Optional.of(new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore.Claim("Plant", "c2"))),
            "this table's claim from before ids, Plant's own with one");
    }

    private static com.inductiveautomation.ignition.gateway.config.DecodedResource<ChartConfiguration> record(
            String name, boolean enabled, String json) throws Exception {
        return CODEC.decode(Resource.newBuilder()
            .setResourcePath(new ResourcePath(ChartConfiguration.RESOURCE_TYPE, name))
            .setResourceCollectionName("core")
            .setApplicationScope("A")
            .putData("config.json", json.getBytes(StandardCharsets.UTF_8))
            .putAttribute("enabled", enabled)
            .build());
    }

    @Test
    void tableOwnershipReadsEveryRecordDisabledOnesToo() throws Exception {
        var plant = record("Plant", false, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\"}");
        var site = record("Site", true, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcs_\"}");
        var renamed = record("Site", true, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcn_\"}");
        java.util.Map<String, ChartConfiguration> r = Configurations.records(List.of(plant, site), List.of(renamed),
            List.of("Broken"));
        assertEquals("pcu_", r.get("plant").tablePrefix(), "disabled, still the owner");
        assertEquals("pcn_", r.get("site").tablePrefix(), "the update applied is newer");
        assertTrue(r.containsKey("broken") && r.get("broken") == null, "cannot be read: keeps what it owns");
        // (Two records whose names differ only by case: neither is known for sure.)
        var lower = record("plant", true, "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcx_\"}");
        java.util.Map<String, ChartConfiguration> both = Configurations.records(List.of(plant, lower), List.of(), List.of());
        assertTrue(both.containsKey("plant") && both.get("plant") == null);
    }

    @Test
    void namesTwoRecordsShareButForCaseDoNotRunAndSayWhy() {
        java.util.Map<String, String> twice = Configurations.ambiguous(List.of("Plant", "Site", "plant", "Lab", "Plant"));
        assertEquals(java.util.Set.of("plant"), twice.keySet());
        assertEquals("The configurations 'Plant', 'plant' differ only in case, so none of them runs: a chart finds its "
            + "configuration by name whatever the case. Rename or delete all but one.", twice.get("plant"));
        assertTrue(Configurations.ambiguous(List.of("Plant", "Site")).isEmpty());
    }

    @Test
    void aLimitThatIsNoWholeNumberSaysSoAsTheReasonItIsNotRead() {
        Resource r = stored("{\"maxPens\": \"twelve\"}", null);
        Exception e = assertThrows(Exception.class, () -> CODEC.decode(r));
        assertEquals("A limit is a whole number, or empty for no limit: twelve", Configurations.unreadableWhy(e));
        assertEquals("IllegalStateException", Configurations.unreadableWhy(new IllegalStateException()));
    }
}
