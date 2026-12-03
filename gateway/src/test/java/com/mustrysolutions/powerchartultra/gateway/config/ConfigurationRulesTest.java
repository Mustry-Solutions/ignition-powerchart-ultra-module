package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.gateway.config.DecodedResource;
import com.inductiveautomation.ignition.gateway.config.JsonResourceCodec;

class ConfigurationRulesTest {

    /** A configuration resource as stored or as sent to the resource API, read by the real codec. */
    static DecodedResource<ChartConfiguration> resource(String name, String configJson) throws Exception {
        Resource r = Resource.newBuilder()
            .setResourcePath(new ResourcePath(ChartConfiguration.RESOURCE_TYPE, name))
            .setApplicationScope("A")
            .putData("config.json", configJson.getBytes(StandardCharsets.UTF_8))
            .build();
        return ((JsonResourceCodec<ChartConfiguration>) ChartConfiguration.META.getCodec()).decode(r);
    }

    private static final String DEFAULT = "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\"}";

    private static Optional<String> check(String name, String json, List<DecodedResource<ChartConfiguration>> stored)
            throws Exception {
        return ConfigurationRules.check(List.of(resource(name, json)), null, stored);
    }

    @Test
    void aValidConfigurationIsStored() throws Exception {
        assertEquals(Optional.empty(), check("line 2", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pc2_\", "
            + "\"saveRoles\": \"Engineer\\nLead\", \"stateColors\": [\"Auto = #2e7d32\"], \"maxPens\": 100}",
            List.of(resource("default", DEFAULT))));
    }

    @Test
    void namesFollowTheComponentsRule() throws Exception {
        assertTrue(check("-x", "{}", List.of()).orElseThrow().contains("starts with a letter or digit"));
    }

    @Test
    void aNameThatDiffersOnlyByCaseIsRefusedOnCreateModifyCopyAndRename() throws Exception {
        List<DecodedResource<ChartConfiguration>> stored = List.of(resource("Plant", DEFAULT));
        String other = "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pc2_\"}";
        // Create.
        assertTrue(check("plant", other, stored).orElseThrow().startsWith("Configuration 'Plant' has this name but for case"));
        assertEquals(Optional.empty(), check("plant 2", other, stored));
        // Modify of one of two that collide already (on disk): a change is refused, Enable or Disable not.
        List<DecodedResource<ChartConfiguration>> both = List.of(resource("Plant", DEFAULT), resource("plant", other));
        assertTrue(check("plant", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pc3_\"}", both).isPresent());
        assertEquals(Optional.empty(), check("plant", other, both));
        // Copy.
        assertTrue(ConfigurationRules.check(List.of(resource("PLANT", other)), "Plant", stored).isPresent());
        // Two in one submission.
        assertTrue(ConfigurationRules.check(List.of(resource("Lab", other), resource("lab", DEFAULT)), null, List.of())
            .orElseThrow().contains("has this name but for case"));
        // Rename: onto another's name but for case refused; a change of its own case is fine.
        assertTrue(ConfigurationRules.checkRename("plant", "Lab", List.of("Plant", "Lab")).isPresent());
        assertEquals(Optional.empty(), ConfigurationRules.checkRename("PLANT", "Plant", List.of("Plant", "Lab")));
        assertEquals(Optional.empty(), ConfigurationRules.checkRename("Site", "Plant", List.of("Plant", "Lab")));
        assertTrue(ConfigurationRules.checkRename("-x", "Plant", List.of("Plant")).isPresent());
    }

    @Test
    void aRenameIsRefusedWhileItsChartTableCannotKeepItsClaimThroughIt() throws Exception {
        String key = "1d7f3c52-0b1e-4a8e-9b61-2f4c5d6e7a80";
        DecodedResource<ChartConfiguration> plant = ChartConfiguration.META.getCodec().decode(resource("Plant", DEFAULT)
            .resource().toBuilder().putAttribute("uuid", key).build());
        DecodedResource<ChartConfiguration> site = resource("Site", DEFAULT);
        java.util.List<String> asked = new java.util.ArrayList<>();
        ConfigurationRules.RenameGuard guard = (name, to, k, c) -> {
            asked.add(name + " " + to + " " + k + " " + c.tablePrefix());
            return Optional.of("Not renamed: why");
        };
        // (Asked with the stored configuration's name, the new name, its key and settings.)
        assertEquals(Optional.of("Not renamed: why"), ConfigurationRules.checkRename(site, "Plant", List.of(plant), guard));
        assertEquals(List.of("Plant Site " + key + " pcu_"), asked);
        assertEquals(Optional.empty(), ConfigurationRules.checkRename(site, "Plant", List.of(plant),
            (name, to, k, c) -> Optional.empty()));
        // (A name refused as it is never reaches its table.)
        asked.clear();
        assertTrue(ConfigurationRules.checkRename(resource("-x", DEFAULT), "Plant", List.of(plant), guard).isPresent());
        assertEquals(List.of(), asked);
    }

    @Test
    void aBadPrefixRootOrStateColourIsRefusedWithTheReason() throws Exception {
        assertTrue(check("a", "{\"tablePrefix\": \"x; drop\"}", List.of()).orElseThrow().startsWith("Table prefix"));
        assertTrue(check("a", "{\"browseRoots\": \"Plant/Line1\"}", List.of()).isPresent());
        assertTrue(check("a", "{\"excludedTagPaths\": \"[default]Plant/*\"}", List.of()).isPresent());
        assertEquals("State colour \"Cleaning blue\" is not a state and a colour, such as Cleaning = #2f6fb0.",
            check("a", "{\"stateColors\": \"Auto = #2e7d32\\nCleaning blue\"}", List.of()).orElseThrow());
    }

    @Test
    void limitsOutsideTheirRangeAreRefusedNotClamped() throws Exception {
        assertEquals("Maximum Pens must be from 1 to 200.", check("a", "{\"maxPens\": 201}", List.of()).orElseThrow());
        assertEquals("Maximum Range (days) must be from 1 to 36,600.",
            check("a", "{\"maxRangeDays\": 0}", List.of()).orElseThrow());
        assertEquals("Maximum Export Points must be from 1,000 to 20,000,000.",
            check("a", "{\"maxExportPoints\": 999}", List.of()).orElseThrow());
    }

    @Test
    void anotherConfigurationsChartTableIsRefused() throws Exception {
        List<DecodedResource<ChartConfiguration>> stored = List.of(resource("default", DEFAULT));
        assertEquals("Table prefix PCU_ is used by configuration 'default' on database db. Pick another table prefix.",
            check("second", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"PCU_\"}", stored).orElseThrow());
        // Its own table, another database, or no database at all: fine.
        assertFalse(check("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\", \"maxPens\": 4}", stored).isPresent());
        assertFalse(check("second", "{\"databaseConnection\": \"other\", \"tablePrefix\": \"pcu_\"}", stored).isPresent());
        assertFalse(check("second", "{\"tablePrefix\": \"pcu_\"}", stored).isPresent());
    }

    @Test
    void aCopyThatWouldShareTheTableIsRefusedWithWhatToDoInstead() throws Exception {
        List<DecodedResource<ChartConfiguration>> stored = List.of(resource("default", DEFAULT));
        String m = ConfigurationRules.check(List.of(resource("default copy", DEFAULT)), "default", stored).orElseThrow();
        assertTrue(m.startsWith("A copy of 'default' would store its charts in the same tables"), m);
        assertFalse(ConfigurationRules.check(List.of(resource("explore copy", "{}")), "explore",
            List.of(resource("explore", "{}"))).isPresent());
    }

    @Test
    void unchangedSettingsAreNeverRefusedSoABrokenConfigurationCanBeDisabled() throws Exception {
        String broken = "{\"stateColors\": [\"Cleaning blue\"]}";
        assertFalse(check("handmade", broken, List.of(resource("handmade", broken))).isPresent());
        assertTrue(check("handmade", "{\"stateColors\": [\"Fault blue\"]}", List.of(resource("handmade", broken))).isPresent());
    }

    @Test
    void aTableChangeThatHidesSavedChartsIsStoredOnlyWithSwitchChartStorageTickedInThatSubmission() throws Exception {
        List<DecodedResource<ChartConfiguration>> stored = List.of(resource("default", DEFAULT));
        ChartConfiguration other = resource("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcx_\"}").config();
        ChartConfiguration ticked = resource("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcx_\", "
            + "\"switchChartStorage\": true}").config();

        // Without the tick: refused in one line (the page shows it as a toast over the edit drawer, whose
        // warning says the rest), with the count and how to go on.
        Optional<String> first = ConfigurationRules.tableChange("default", other, stored, n -> 12);
        assertEquals("Not saved: 12 saved charts would stop showing. Tick Switch Chart Storage to switch (see the warning above).",
            first.orElseThrow());
        // Nothing is remembered: the same change without the tick, again and again (a cancelled edit, another
        // session), is refused every time; with it, stored; and without it after that, refused again.
        assertEquals(first, ConfigurationRules.tableChange("default", other, stored, n -> 12));
        assertEquals(Optional.empty(), ConfigurationRules.tableChange("default", ticked, stored, n -> 12));
        assertEquals(first, ConfigurationRules.tableChange("default", other, stored, n -> 12));
        // A tick that was stored (before the gateway cleared it) is no confirmation: only one in this submission.
        List<DecodedResource<ChartConfiguration>> storedTicked = List.of(resource("default",
            "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\", \"switchChartStorage\": true}"));
        assertTrue(ConfigurationRules.tableChange("default", ticked, storedTicked, n -> 12).isPresent());

        // Other settings, no saved charts, a count not known, or a new configuration: nothing to confirm.
        ChartConfiguration same = resource("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\", "
            + "\"maxPens\": 4}").config();
        assertEquals(Optional.empty(), ConfigurationRules.tableChange("default", same, stored, n -> 12));
        assertEquals(Optional.empty(), ConfigurationRules.tableChange("default", other, stored, n -> 0));
        // A count that cannot be read (the store not running just now) is no reason to let it through:
        // the switch needs the same confirmation, and a tick still confirms it.
        assertTrue(ConfigurationRules.tableChange("default", other, stored, n -> -1).orElseThrow()
            .contains("their number could not be read just now"));
        assertEquals(Optional.empty(), ConfigurationRules.tableChange("default", ticked, stored, n -> -1));
        assertEquals(Optional.empty(), ConfigurationRules.tableChange("line 2", other, stored, n -> 12));

        // One chart, another database or none: the same line, in the singular for one.
        ChartConfiguration lab = resource("default", "{\"databaseConnection\": \"lab\", \"tablePrefix\": \"pcu_\"}").config();
        assertEquals("Not saved: 1 saved chart would stop showing. Tick Switch Chart Storage to switch (see the warning above).",
            ConfigurationRules.warning("default", lab, stored, n -> 1).orElseThrow());
        ChartConfiguration none = resource("default", "{\"databaseConnection\": \"\"}").config();
        assertEquals("Not saved: 3 saved charts would stop showing. Tick Switch Chart Storage to switch (see the warning above).",
            ConfigurationRules.warning("default", none, stored, n -> 3).orElseThrow());
        // A count not known: the edit drawer has no warning to point at, so the line says what happens.
        assertEquals("Not saved: the saved charts of 'default' (their number could not be read just now) would stop showing, "
            + "as it would use other tables. Tick Switch Chart Storage to switch.",
            ConfigurationRules.warning("default", other, stored, n -> -1).orElseThrow());
    }

    @Test
    void switchChartStorageIsNoSettingItIsClearAsStoredAndLeftOutOfComparisons() throws Exception {
        ChartConfiguration plain = resource("default", DEFAULT).config();
        assertFalse(plain.switchChartStorage());
        ChartConfiguration ticked = resource("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\", "
            + "\"switchChartStorage\": true}").config();
        assertTrue(ticked.switchChartStorage());
        assertEquals(plain, ticked.settled());
        assertEquals(plain, plain.settled());
        // (The codec writes it, so the check sees it; the gateway clears it right after the Save.)
        String json = ((JsonResourceCodec<ChartConfiguration>) ChartConfiguration.META.getCodec()).encodeToJson(ticked.settled()).toString();
        assertTrue(json.contains("\"switchChartStorage\":false"), json);
    }
}
