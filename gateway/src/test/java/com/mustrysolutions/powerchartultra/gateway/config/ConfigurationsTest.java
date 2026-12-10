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

import com.mustrysolutions.powerchartultra.gateway.charts.TableClaims;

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
    private static class Store implements Rewrites.Writer {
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
            if (!base.equals(Rewrites.signature(current))) {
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
        assertTrue(Rewrites.rewrite(store, "default", r -> Rewrites.UPGRADE_ACTOR,
            Rewrites::descriptionMoved));
        assertEquals(1, store.conflicts);
        assertEquals(List.of("[default]Plant/Line1"), CODEC.decode(store.current).config().browseRoots());
        assertEquals("Plant trends", store.current.getDocumentation());
        assertEquals(Optional.empty(), Rewrites.legacyDescription(store.current));
    }

    @Test
    void aClearedTickKeepsEverySettingOfTheLatestEdit() throws Exception {
        Store store = new Store();
        store.current = stored("{\"switchChartStorage\": true, \"maxPens\": 20}", null);
        store.between = stored("{\"switchChartStorage\": true, \"maxPens\": 5}", null);
        assertTrue(Rewrites.rewrite(store, "default", r -> "admin", Rewrites::switchCleared));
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
            () -> Rewrites.rewrite(store, "default", r -> "admin", Rewrites::switchCleared));
    }

    @Test
    void nothingIsWrittenOnceTheLatestNeedsNoChange() throws Exception {
        Store store = new Store();
        store.current = stored("{\"switchChartStorage\": true}", null);
        // (Someone else cleared it already.)
        store.between = stored("{\"switchChartStorage\": false}", null);
        assertFalse(Rewrites.rewrite(store, "default", r -> "admin", Rewrites::switchCleared));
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

    @Test
    void theOpensLostWarningIsSaidBesideEveryStatusFaultsToo() throws Exception {
        ChartConfiguration c = CODEC.decode(stored("{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\"}", null))
            .config();
        var store = new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore("pcu_", () -> {
            throw new java.sql.SQLException("not used");
        }, new SchemaSetup(), null, null, TableClaims.Owners.NONE);
        var service = new com.mustrysolutions.powerchartultra.gateway.charts.ChartService(store, c.permissions());
        String lost = "The opens that could not be counted were not written to opens-lost.";
        Configurations.Active running = new Configurations.Active("Plant", c, service, null);
        Configurations.Active failing = new Configurations.Active("Plant", c, service, "The database is down.");
        Configurations.Active off = new Configurations.Active("Plant", c, null, "Its table belongs to another.");
        var healthy = Configurations.runningStatus(running, Configurations.tablesResult(2, null), lost);
        assertTrue(healthy.isHealthy());
        assertTrue(healthy.getMessage().endsWith(lost), healthy.getMessage());
        for (var faulted : List.of(Configurations.runningStatus(failing, null, lost),
                Configurations.runningStatus(off, null, lost),
                Configurations.runningStatus(running, Configurations.tablesResult(2, "no favourites"), lost))) {
            assertFalse(faulted.isHealthy());
            assertTrue(faulted.getMessage().endsWith(lost), faulted.getMessage());
        }
        assertEquals("The database is down.", Configurations.runningStatus(failing, null, null).getMessage());
    }

    @Test
    void anOpensTableThatCannotBeCreatedFaultsTheStatusAsFavouritesDo() {
        Configurations.TestResult r = Configurations.tablesResult(2, null,
            "the table pcu_chart_view could not be created: permission denied for schema public");
        assertFalse(r.ok());
        assertEquals("Open counts are unavailable: the table pcu_chart_view could not be created: permission denied "
            + "for schema public. Saved charts work (2 saved charts).", r.message());
        Configurations.TestResult both = Configurations.tablesResult(1, "no favourites.", "no opens");
        assertEquals("Favourites are unavailable: no favourites. Open counts are unavailable: no opens. "
            + "Saved charts work (1 saved chart).", both.message());
    }

    private static ChartConfiguration on(String connection, String prefix) {
        return new ChartConfiguration(connection, prefix, "", List.of(), List.of(), List.of(), List.of(), 5, 5, "", 5000, null);
    }

    private static final TableOwnership.Claims NO_CLAIMS = c -> Optional.empty();

    @Test
    void aTableIsHandedOnOnlyOnceItsOwnerVerifiablyLeftIt() {
        ChartConfiguration site = on("db", "pcu_");
        // (Plant, on pcu_, was renamed Site; a new Plant was made on pcn_. The table still records Plant.)
        java.util.Map<String, ChartConfiguration> tables = java.util.Map.of("site", site, "plant", on("db", "pcn_"));
        assertFalse(OwnershipFixtures.keepsTable("Plant", "x", "Site", site, tables, NO_CLAIMS), "another prefix, another table");
        // (While Plant still names pcu_ on the same connection, it keeps it; deleted, it hands it on.)
        assertTrue(OwnershipFixtures.keepsTable("Plant", "x", "Site", site, java.util.Map.of("plant", on("DB", "PCU_")), NO_CLAIMS));
        assertFalse(OwnershipFixtures.keepsTable("Plant", "x", "Site", site, java.util.Map.of("site", site), NO_CLAIMS));
        // (Two configurations that swapped names each take their own table.)
        java.util.Map<String, ChartConfiguration> swapped = java.util.Map.of("a", on("db", "t2_"), "b", on("db", "t1_"));
        assertFalse(OwnershipFixtures.keepsTable("A", "x", "B", on("db", "t1_"), swapped, NO_CLAIMS));
        assertFalse(OwnershipFixtures.keepsTable("B", "x", "A", on("db", "t2_"), swapped, NO_CLAIMS));
        // (A configuration that cannot be read may name any table: it keeps what it owns.)
        java.util.Map<String, ChartConfiguration> unread = new java.util.HashMap<>();
        unread.put("plant", null);
        assertTrue(OwnershipFixtures.keepsTable("Plant", "x", "Site", site, unread, NO_CLAIMS));
        assertFalse(OwnershipFixtures.keepsTable("site", "x", "Site", site, tables, NO_CLAIMS), "its own claim");
        // (One that saves no charts uses no table.)
        assertFalse(OwnershipFixtures.keepsTable("Plant", "x", "Site", site, java.util.Map.of("plant", on("", "pcu_")), NO_CLAIMS));
    }

    @Test
    void theSamePrefixThroughAnotherConnectionIsKeptUnlessThatConnectionShowsAnotherClaim() {
        ChartConfiguration site = on("siteDb", "pcu_");
        java.util.Map<String, ChartConfiguration> tables = java.util.Map.of("plant", on("plantDb", "pcu_"), "site", site);
        // (The two connection names may reach one database.)
        assertTrue(OwnershipFixtures.keepsTable("Plant", "c1", "Site", site, tables, NO_CLAIMS), "cannot be read");
        assertTrue(OwnershipFixtures.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new TableClaims.Claim("Plant", "c1"))),
            "the same claim: the same table");
        assertTrue(OwnershipFixtures.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new TableClaims.Claim("Lab", "c2"))),
            "not Plant's claim there");
        assertTrue(OwnershipFixtures.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new TableClaims.Claim("Plant", null))),
            "a claim from before ids");
        assertFalse(OwnershipFixtures.keepsTable("Plant", "c1", "Site", site, tables,
            c -> Optional.of(new TableClaims.Claim("plant", "c2"))),
            "another claim of Plant: another table");
        assertFalse(OwnershipFixtures.keepsTable("Plant", null, "Site", site, tables,
            c -> Optional.of(new TableClaims.Claim("Plant", "c2"))),
            "this table's claim from before ids, Plant's own with one");
    }

    @Test
    void aLimitThatIsNoWholeNumberSaysSoAsTheReasonItIsNotRead() {
        Resource r = stored("{\"maxPens\": \"twelve\"}", null);
        Exception e = assertThrows(Exception.class, () -> CODEC.decode(r));
        assertEquals("A limit is a whole number, or empty for no limit: twelve", Configurations.unreadableWhy(e));
        assertEquals("IllegalStateException", Configurations.unreadableWhy(new IllegalStateException()));
    }

    @Test
    void aClaimThatCouldNotBeWrittenKeepsTheStoreAndOnlyATableAnotherKeepsSwitchesSavingOff() throws Exception {
        ChartConfiguration c = CODEC.decode(stored("{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\"}", null))
            .config();
        var store = new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore("pcu_", () -> {
            throw new java.sql.SQLException("not used");
        }, new SchemaSetup(), null, null, TableClaims.Owners.NONE);
        var service = new com.mustrysolutions.powerchartultra.gateway.charts.ChartService(store, c.permissions());
        Configurations.Active a = new Configurations.Active("Plant", c, service, null);
        // (The claim's own write failed: the database's failure, tried again at the next use.)
        Configurations.Active kept = Configurations.failedCheck(a, new com.mustrysolutions.powerchartultra.gateway.charts
            .ChartException(com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code.STORAGE,
                "The chart table's owner could not be recorded (ref 1)."));
        assertTrue(kept.charts() == service, "the store stays");
        assertTrue(kept.problem().contains("could not be recorded"), kept.problem());
        assertTrue(Configurations.failedCheck(a, new java.sql.SQLException("down")).charts() == service);
        Configurations.Active off = Configurations.failedCheck(a,
            new TableClaims.Owned("belongs to configuration 'Site'"));
        assertTrue(off.charts() == null);
        assertEquals("belongs to configuration 'Site'", off.problem());
    }

    @Test
    void aConfigurationKeptFromSavingIsReportedChangedOnlyWhenItsProblemOrSettingsChange() throws Exception {
        Configurations.Active rebuilt = plant("db", null);
        Configurations.Active kept = Configurations.failedCheck(rebuilt,
            new TableClaims.Owned("belongs to configuration 'Site'"));
        // Built again on another apply, its table still kept by Site: what runs stays, nothing to tell.
        Configurations.Active again = plant("db", null);
        assertEquals(null, Configurations.afterCheck(again, kept, new TableClaims.Owned("belongs to configuration 'Site'")));
        // Kept for another reason now: that runs, and its charts are told.
        Configurations.Active other = Configurations.afterCheck(again, kept,
            new TableClaims.Owned("belongs to configuration 'Line2'"));
        assertTrue(other != null && other.charts() == null && other.problem().contains("Line2"));
        // Its database fails instead: that runs with its store, and is told.
        Configurations.Active down = Configurations.afterCheck(again, kept, new java.sql.SQLException("down"));
        assertTrue(down != null && down.charts() == again.charts() && down.problem().contains("down"), down.problem());
        // Its table checks: it saves again, and is told.
        assertTrue(Configurations.afterCheck(again, kept, null) == again);
        // (A configuration checked as it runs: in order, it stays; failed, it is replaced as before.)
        assertEquals(null, Configurations.afterCheck(rebuilt, rebuilt, null));
        assertEquals("belongs to configuration 'Site'", Configurations.afterCheck(rebuilt, rebuilt,
            new TableClaims.Owned("belongs to configuration 'Site'")).problem());

        // What its charts are told: the same for the same settings, problem and saving; another otherwise.
        assertTrue(kept.sameForCharts(Configurations.failedCheck(again,
            new TableClaims.Owned("belongs to configuration 'Site'"))));
        assertFalse(kept.sameForCharts(again), "saving on");
        assertFalse(kept.sameForCharts(other), "another problem");
        assertFalse(rebuilt.sameForCharts(plant("other", null)), "other settings");
        assertFalse(kept.sameForCharts(Configurations.Active.invalid("Plant", kept.config(), kept.problem())),
            "not valid");
        assertTrue(rebuilt.sameForCharts(again), "another store on the same table");
        assertFalse(rebuilt.sameForCharts(null));
        // An apply reports only the names whose charts are told something else.
        java.util.Map<String, Configurations.Active> before = java.util.Map.of("plant", kept, "line", rebuilt);
        java.util.Map<String, Configurations.Active> same = java.util.Map.of("plant", Configurations.failedCheck(again,
            new TableClaims.Owned("belongs to configuration 'Site'")), "line", rebuilt);
        assertEquals(java.util.Set.of(), ConfigurationChanges.changedNames(before, same,
            Configurations.Active::sameForCharts));
        assertEquals(java.util.Set.of("plant", "line"), ConfigurationChanges.changedNames(before,
            java.util.Map.of("plant", other), Configurations.Active::sameForCharts));
    }

    @Test
    void aRenameInOtherLettersBuildsTheStoreAgainUnderTheNewName() throws Exception {
        // (Its store claims as the name it was built with: a claim from before keys of exactly the new
        // name takes its key only from a store built under it.)
        Configurations.Active running = plant("db", null);
        ChartConfiguration c = running.config();
        String key = "1d7f3c52-0b1e-4a8e-9b61-2f4c5d6e7a80";
        assertTrue(Configurations.sameAsBuilt(running, key, "Plant", key, c));
        assertFalse(Configurations.sameAsBuilt(running, key, "PLANT", key, c));
        assertFalse(Configurations.sameAsBuilt(running, key, "Plant", "other", c));
        assertFalse(Configurations.sameAsBuilt(running, key, "Plant", key, plant("otherDb", null).config()));
        assertFalse(Configurations.sameAsBuilt(null, key, "Plant", key, c));
    }

    // ----- a database check is kept only for the configuration it checked -----

    /** A configuration named Plant on {@code db}, with a chart store that is never used here. */
    private static Configurations.Active plant(String db, String problem) throws Exception {
        ChartConfiguration c = CODEC.decode(stored("{\"databaseConnection\": \"" + db + "\", \"tablePrefix\": \"pcu_\"}",
            null)).config();
        var store = new com.mustrysolutions.powerchartultra.gateway.charts.ChartStore("pcu_", () -> {
            throw new java.sql.SQLException("not used");
        }, new SchemaSetup(), null, null, TableClaims.Owners.NONE);
        return new Configurations.Active("Plant", c,
            new com.mustrysolutions.powerchartultra.gateway.charts.ChartService(store, c.permissions()), problem);
    }

    private static Configurations.Checked ok(Configurations.Active a, int charts) {
        return new Configurations.Checked(a, Configurations.tablesResult(charts, null));
    }

    @Test
    void aCheckOfADatabaseTheConfigurationLeftMeanwhileIsNeverShownForTheNewOne() throws Exception {
        java.util.Map<String, Configurations.Active> active = new java.util.concurrent.ConcurrentHashMap<>();
        Configurations.Active one = plant("one", null);
        Configurations.Active two = plant("two", null);
        active.put("plant", one);
        Configurations.Probes probes = new Configurations.Probes(active, () -> 42);
        // (While the first database is checked, the configuration is saved with another one.)
        Configurations.TestResult r = probes.run(one, a -> {
            active.put("plant", two);
            return ok(a, 7);
        });
        assertEquals(7, r.charts(), "what was checked is answered");
        assertTrue(probes.of(two) == null, "not shown for the new database");
        assertTrue(probes.of(one) == null, "nor kept for a configuration no longer running");
        // (The new one checked: its own result.)
        probes.run(two, a -> new Configurations.Checked(a, new Configurations.TestResult(false, "down", 0)));
        assertEquals("down", probes.of(two).result().message());
        // (A slow check of the old one that ends now does not replace it.)
        probes.run(one, a -> ok(a, 7));
        assertEquals("down", probes.of(two).result().message());
        // (A check that clears a problem: kept for the configuration it put in place.)
        Configurations.Active troubled = plant("two", "Database connection 'two': down");
        Configurations.Active cleared = plant("two", null);
        active.put("plant", troubled);
        probes.run(troubled, a -> {
            active.replace("plant", a, cleared);
            return ok(cleared, 3);
        });
        assertEquals(3, probes.of(cleared).result().charts());
        assertEquals(42, probes.of(cleared).at());
        assertTrue(probes.of(troubled) == null);
        // (A configuration removed while checked keeps nothing.)
        active.remove("plant");
        probes.clear();
        probes.run(cleared, a -> ok(a, 3));
        assertTrue(probes.of(cleared) == null);
    }

    @Test
    void aReplaceAndAnApplyHoldOneMonitorSoNeitherUndoesTheOther() throws Exception {
        // (Apply reads what runs and writes what runs next; a replace between the two would be
        // overwritten. Both are synchronized methods of the one Configurations, so neither runs
        // inside the other; a status check and markHealthy replace only through replace.)
        java.lang.reflect.Method replace = Configurations.class.getDeclaredMethod("replace", String.class,
            Configurations.Active.class, Configurations.Active.class);
        java.lang.reflect.Method apply = Configurations.class.getDeclaredMethod("apply", List.class);
        assertTrue(java.lang.reflect.Modifier.isSynchronized(replace.getModifiers()));
        assertTrue(java.lang.reflect.Modifier.isSynchronized(apply.getModifiers()));
        assertFalse(java.lang.reflect.Modifier.isStatic(replace.getModifiers()));
        assertFalse(java.lang.reflect.Modifier.isStatic(apply.getModifiers()));
    }
}
