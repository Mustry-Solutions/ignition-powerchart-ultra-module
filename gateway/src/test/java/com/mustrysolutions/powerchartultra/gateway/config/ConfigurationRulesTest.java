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
    void aBadPrefixRootOrStateColourIsRefusedWithTheReason() throws Exception {
        assertTrue(check("a", "{\"tablePrefix\": \"x; drop\"}", List.of()).orElseThrow().startsWith("Table prefix"));
        assertTrue(check("a", "{\"browseRoots\": \"Plant/Line1\"}", List.of()).isPresent());
        assertEquals("State colour \"Cleaning blue\" is not a state and a colour, such as Cleaning = #2f6fb0.",
            check("a", "{\"stateColors\": \"Auto = #2e7d32\\nCleaning blue\"}", List.of()).orElseThrow());
    }

    @Test
    void limitsOutsideTheirRangeAreRefusedNotClamped() throws Exception {
        assertEquals("Maximum Pens must be from 1 to 100.", check("a", "{\"maxPens\": 101}", List.of()).orElseThrow());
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
    void aTableChangeThatHidesSavedChartsIsConfirmedBySavingAgain() throws Exception {
        List<DecodedResource<ChartConfiguration>> stored = List.of(resource("default", DEFAULT));
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        ConfigurationRules.TableChanges changes = new ConfigurationRules.TableChanges(now::get);
        ChartConfiguration other = resource("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcx_\"}").config();

        // The first Save says what happens to the 12 charts; the same change saved again is stored.
        Optional<String> first = changes.confirm("default", other, stored, n -> 12);
        // (Worded as the confirmation step it is: what happens, then how to go on.)
        assertEquals("Not saved yet: 12 saved charts would stop showing. Configuration 'default' shows them from the pcu_ "
            + "tables on database db; with table prefix pcx_ it uses other tables, where none of them are (they stay where "
            + "they are, and changing back shows them again). Save again within 10 minutes to switch.", first.orElseThrow());
        now.addAndGet(30_000);
        assertEquals(Optional.empty(), changes.confirm("default", other, stored, n -> 12));
        // Confirmed once only: the next change asks again, and one confirmed too late too.
        assertTrue(changes.confirm("default", other, stored, n -> 12).isPresent());
        now.addAndGet(ConfigurationRules.TableChanges.CONFIRM_MILLIS + 1);
        assertTrue(changes.confirm("default", other, stored, n -> 12).isPresent());

        // Other settings, no saved charts, a count not known, or a new configuration: nothing to confirm.
        ChartConfiguration same = resource("default", "{\"databaseConnection\": \"db\", \"tablePrefix\": \"pcu_\", "
            + "\"maxPens\": 4}").config();
        assertEquals(Optional.empty(), changes.confirm("default", same, stored, n -> 12));
        assertEquals(Optional.empty(), changes.confirm("default", other, stored, n -> 0));
        assertEquals(Optional.empty(), changes.confirm("default", other, stored, n -> -1));
        assertEquals(Optional.empty(), changes.confirm("line 2", other, stored, n -> 12));

        // Another database, or none: said so.
        ChartConfiguration lab = resource("default", "{\"databaseConnection\": \"lab\", \"tablePrefix\": \"pcu_\"}").config();
        assertTrue(ConfigurationRules.TableChanges.warning("default", lab, stored, n -> 1).orElseThrow()
            .contains("Not saved yet: 1 saved chart would stop showing. Configuration 'default' shows it from the pcu_ tables on "
                + "database db; with database lab and table prefix pcu_ it uses other tables, where none of them are (it stays where it is"));
        ChartConfiguration none = resource("default", "{\"databaseConnection\": \"\"}").config();
        assertTrue(ConfigurationRules.TableChanges.warning("default", none, stored, n -> 3).orElseThrow()
            .contains("; with no database connection it saves no charts and shows none (they stay"));
    }
}
