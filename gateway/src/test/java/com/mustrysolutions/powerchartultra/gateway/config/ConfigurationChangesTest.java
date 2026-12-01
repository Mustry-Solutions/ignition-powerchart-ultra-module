package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

import org.junit.jupiter.api.Test;

class ConfigurationChangesTest {

    @Test
    void onlyTheChartsOfAChangedConfigurationAreToldAndOnlyWhileTheyFollowIt() {
        ConfigurationChanges changes = new ConfigurationChanges();
        List<String> told = new ArrayList<>();
        String[] second = {"Line2"};
        Runnable a = changes.follow(() -> "Plant", () -> told.add("a"));
        Runnable b = changes.follow(() -> " PLANT ", () -> told.add("b"));
        changes.follow(() -> second[0], () -> told.add("c"));
        changes.follow(() -> null, () -> told.add("none"));
        changes.changed(Set.of("plant"));
        assertEquals(List.of("a", "b"), told.stream().sorted().toList());
        // (The name as the chart names it then: another prop value follows another configuration.)
        told.clear();
        second[0] = "plant";
        changes.changed(Set.of("plant", "other"));
        assertEquals(List.of("a", "b", "c"), told.stream().sorted().toList());
        told.clear();
        changes.changed(Set.of());
        changes.changed(Set.of("line2"));
        assertTrue(told.isEmpty());
        // A chart that shut down is told nothing.
        a.run();
        b.run();
        changes.changed(Set.of("plant"));
        assertEquals(List.of("c"), told);
        assertEquals(2, changes.followers());
    }

    @Test
    void aFollowerThatFailsKeepsNoOtherFromBeingTold() {
        ConfigurationChanges changes = new ConfigurationChanges();
        List<String> told = new ArrayList<>();
        changes.follow(() -> "plant", () -> {
            throw new IllegalStateException("session gone");
        });
        changes.follow(() -> "plant", () -> told.add("ok"));
        changes.changed(Set.of("plant"));
        assertEquals(List.of("ok"), told);
    }

    @Test
    void aNameChangedIsOneWhoseRunningConfigurationWasReplacedAddedOrRemoved() {
        Object kept = new Object();
        Object edited = new Object();
        Object disabled = new Object();
        Map<String, Object> before = Map.of("kept", kept, "edited", edited, "disabled", disabled, "renamed", kept);
        Map<String, Object> after = Map.of("kept", kept, "edited", new Object(), "enabled", new Object(), "new name",
            kept);
        assertEquals(Set.of("edited", "disabled", "enabled", "renamed", "new name"),
            ConfigurationChanges.changedNames(before, after));
    }

    /** Settings with these roots, historians and alarm journal, and the rest as given. */
    private static ChartConfiguration policy(List<String> roots, List<String> historians, String journal, String admin,
            List<String> saveRoles, Integer maxPens, Integer maxRangeDays, Integer maxExportPoints, String connection,
            List<String> stateColors) {
        return new ChartConfiguration(connection, "pcu_", admin, saveRoles, List.of(), historians, roots, maxPens,
            maxRangeDays, journal, maxExportPoints, List.of(), stateColors);
    }

    @Test
    void aChartIsToldItsReadPolicyAsATextThatChangesWithItsRootsHistoriansAndJournalOnly() {
        List<String> roots = List.of("[default]Line1", "[default]Line2");
        List<String> historians = List.of("Core");
        ChartConfiguration base = policy(roots, historians, "Journal", "Administrator", List.of(), 10, 30, 100_000,
            "PlantDB", List.of());
        String revision = Configurations.readRevision(base, false);
        assertEquals(16, revision.length());
        assertFalse(revision.contains("line") || revision.contains("core") || revision.contains("journal"));
        assertEquals(revision, new Configurations.Active("plant", base, null, null).readRevision());
        // Another for each part of what decides what a chart may read and see.
        assertNotEquals(revision, Configurations.readRevision(policy(List.of("[default]Line1"), historians, "Journal",
            "Administrator", List.of(), 10, 30, 100_000, "PlantDB", List.of()), false), "a root removed");
        assertNotEquals(revision, Configurations.readRevision(policy(roots, List.of("Core", "Timescale"), "Journal",
            "Administrator", List.of(), 10, 30, 100_000, "PlantDB", List.of()), false), "a historian allowed");
        assertNotEquals(revision, Configurations.readRevision(policy(roots, List.of(), "Journal", "Administrator",
            List.of(), 10, 30, 100_000, "PlantDB", List.of()), false), "every historian");
        assertNotEquals(revision, Configurations.readRevision(policy(roots, historians, "Other journal",
            "Administrator", List.of(), 10, 30, 100_000, "PlantDB", List.of()), false), "another journal");
        assertNotEquals(revision, Configurations.readRevision(policy(roots, historians, "", "Administrator", List.of(),
            10, 30, 100_000, "PlantDB", List.of()), false), "no alarms");
        assertNotEquals(revision, Configurations.readRevision(base, true), "not valid: every read refused");
        // A root's list moved to a historian's place is another policy too.
        assertNotEquals(Configurations.readRevision(policy(List.of("Core"), List.of(), "", "", List.of(), null, null,
            null, "", List.of()), false), Configurations.readRevision(policy(List.of(), List.of("Core"), "", "",
            List.of(), null, null, null, "", List.of()), false));
        // The same for the same policy, written in other letters or another order, as the read rules compare.
        assertEquals(revision, Configurations.readRevision(policy(List.of("[DEFAULT]line2", " [default]Line1 "),
            List.of("core"), "Journal", "Administrator", List.of(), 10, 30, 100_000, "PlantDB", List.of()), false));
        // The same whatever else changes: limits, state colours, roles, the chart table. (A description is
        // kept beside the settings, in the resource, and is no part of them.)
        assertEquals(revision, Configurations.readRevision(policy(roots, historians, "Journal", "Engineer",
            List.of("Operator"), 3, 7, 5_000, "OtherDB", List.of("Cleaning = #2f6fb0")), false));
        assertEquals(revision, Configurations.readRevision(policy(roots, historians, "Journal", "Administrator",
            List.of(), null, null, null, "", List.of()), false));
    }

    private static ChartConfiguration config(String connection, String prefix) {
        return new ChartConfiguration(connection, prefix, "", List.of(), List.of(), List.of(), List.of(), 5, 5, "", 5000,
            null);
    }

    @Test
    void aChartIsToldItsChartTableAsATextOfItsOwnThatNamesNeitherConnectionNorPrefix() {
        ChartConfiguration one = config("PlantDB", "pcu_");
        String table = Configurations.chartTable(one);
        assertEquals(16, table.length());
        assertFalse(table.contains("plant") || table.contains("pcu"));
        assertEquals(table, Configurations.chartTable(config("plantdb", "PCU_")));
        assertNotEquals(table, Configurations.chartTable(config("PlantDB", "line2_")));
        assertNotEquals(table, Configurations.chartTable(config("OtherDB", "pcu_")));
        assertNull(Configurations.chartTable(config("", "pcu_")));
    }
}
