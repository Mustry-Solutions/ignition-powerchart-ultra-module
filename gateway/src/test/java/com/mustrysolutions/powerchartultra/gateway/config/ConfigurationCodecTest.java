package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Optional;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
import com.inductiveautomation.ignition.common.resourcecollection.ResourcePath;
import com.inductiveautomation.ignition.gateway.config.JsonResourceCodec;

/** Stored configurations keep loading, and keep their format, through the resource type's codec. */
class ConfigurationCodecTest {

    @SuppressWarnings("unchecked")
    private static final JsonResourceCodec<ChartConfiguration> CODEC =
        (JsonResourceCodec<ChartConfiguration>) ChartConfiguration.META.getCodec();

    /** A configuration as the module's earlier versions stored it (ops/config/.../default). */
    private static final String STORED = """
        {
          "databaseConnection": "powerchart",
          "tablePrefix": "pcu_",
          "adminRole": "Administrator",
          "saveRoles": [],
          "shareRoles": [],
          "historianProviders": ["Core"],
          "browseRoots": ["[default]PowerChartDemo"],
          "maxPens": 20,
          "maxRangeDays": 366,
          "alarmJournal": "Journal",
          "maxExportPoints": 2000000,
          "noteRoles": []
        }""";

    @Test
    void aConfigurationStoredBeforeKeepsLoading() throws Exception {
        ChartConfiguration c = CODEC.decodeFromJson(JsonParser.parseString(STORED));
        assertEquals(List.of("[default]PowerChartDemo"), c.browseRoots());
        assertEquals(List.of(), c.stateColors());
        assertEquals(List.of(), c.excludedTagPaths());
        assertEquals("Journal", c.alarmJournal());
    }

    @Test
    void listsAreReadFromTextOnePerLineAndWrittenAsArrays() throws Exception {
        ChartConfiguration c = CODEC.decodeFromJson(JsonParser.parseString(
            "{\"saveRoles\": \"Engineer\\r\\n\\n Lead \\n\", \"stateColors\": \"Auto = #2e7d32\"}"));
        assertEquals(List.of("Engineer", "Lead"), c.saveRoles());
        assertEquals(List.of("Auto = #2e7d32"), c.stateColors());
        JsonObject out = CODEC.encodeToJson(c).getAsJsonObject();
        assertTrue(out.get("saveRoles").isJsonArray());
        assertEquals(2, out.getAsJsonArray("saveRoles").size());
        assertTrue(out.get("browseRoots").isJsonArray());
    }

    @Test
    void exclusionsSurviveAStorageSwitchAndChangeTheReadRevision() throws Exception {
        ChartConfiguration c = CODEC.decodeFromJson(JsonParser.parseString("""
            {"switchChartStorage": true, "browseRoots": ["[Site]"], "excludedTagPaths": "[Site]Plant/Diagnostics"}
            """)).settled();
        assertFalse(c.switchChartStorage());
        assertEquals(List.of("[Site]Plant/Diagnostics"), c.validate().excludedTagPaths());
        assertTrue(CODEC.encodeToJson(c).getAsJsonObject().get("excludedTagPaths").isJsonArray());
        ChartConfiguration previous = CODEC.decodeFromJson(JsonParser.parseString("{\"browseRoots\": [\"[Site]\"]}"));
        assertNotEquals(Configurations.readRevision(previous, false), Configurations.readRevision(c, false));
    }

    @Test
    void tagsWithoutHistoryAreListedUnlessTicked() throws Exception {
        ChartConfiguration before = CODEC.decodeFromJson(JsonParser.parseString(STORED));
        assertFalse(before.hideTagsWithoutHistory());
        assertFalse(before.pathRules().hidesTagsWithoutHistory());
        ChartConfiguration c = CODEC.decodeFromJson(JsonParser.parseString(
            "{\"switchChartStorage\": true, \"hideTagsWithoutHistory\": true}")).settled();
        assertTrue(c.hideTagsWithoutHistory());
        assertTrue(c.pathRules().hidesTagsWithoutHistory());
        assertTrue(CODEC.encodeToJson(c).getAsJsonObject().get("hideTagsWithoutHistory").getAsBoolean());
        // (What a chart may read is the same: only what the tag browser lists changes.)
        assertEquals(Configurations.readRevision(before, false), Configurations.readRevision(
            CODEC.decodeFromJson(JsonParser.parseString(STORED.replace("\"noteRoles\": []", "\"noteRoles\": [], \"hideTagsWithoutHistory\": true"))), false));
    }

    @Test
    void aStoredConfigurationWithAMistakeStillLoadsToRunAsFaulted() throws Exception {
        ChartConfiguration c = CODEC.decodeFromJson(JsonParser.parseString("{\"stateColors\": [\"Cleaning blue\"]}"));
        assertEquals(List.of("Cleaning blue"), c.stateColors());
    }

    @Test
    void aDescriptionKeptAsAnAttributeIsMovedOnceToTheResourcesOwn() {
        Resource legacy = Resource.newBuilder()
            .setResourcePath(new ResourcePath(ChartConfiguration.RESOURCE_TYPE, "default"))
            .setApplicationScope("A")
            .putData("config.json", STORED.getBytes(StandardCharsets.UTF_8))
            .putAttribute("enabled", true)
            .putAttribute("description", " Sample project trends ")
            .build();
        assertEquals(Optional.of("Sample project trends"), Rewrites.legacyDescription(legacy));
        Resource moved = legacy.toBuilder().setDocumentation("Sample project trends").removeAttribute("description").build();
        assertEquals(Optional.empty(), Rewrites.legacyDescription(moved));
        // Its own description wins over an old attribute.
        Resource both = legacy.toBuilder().setDocumentation("Own").build();
        assertEquals(Optional.empty(), Rewrites.legacyDescription(both));
    }

    @Test
    void theDatabaseIsNamedOnceInAProblem() {
        assertEquals("Database connection 'x' does not exist in this Gateway.",
            Configurations.databaseProblem("x", new IllegalStateException("Database connection 'x' does not exist in this Gateway.")));
        assertEquals("Database connection 'x': timeout", Configurations.databaseProblem("x", new RuntimeException("timeout")));
    }
}
