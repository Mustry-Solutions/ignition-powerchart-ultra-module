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
