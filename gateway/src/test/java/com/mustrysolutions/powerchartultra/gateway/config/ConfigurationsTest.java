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
}
