package com.mustrysolutions.powerchartultra.gateway.config;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.Arrays;
import java.util.List;

import org.junit.jupiter.api.Test;

class ChartConfigurationTest {

    @Test
    void missingValuesFallBackToDefaults() {
        ChartConfiguration c = new ChartConfiguration(null, null, null, null, null, null, null, null, null, null, null, null);
        assertEquals("pcu_", c.tablePrefix());
        // A limit left out is no limit.
        assertEquals(null, c.maxPens());
        assertEquals(null, c.maxRangeDays());
        assertEquals(ChartConfiguration.UNSET_MAX_PENS, c.penLimit());
        assertEquals(Long.MAX_VALUE, c.maxRangeMillis());
        // (An export has the gateway's ceiling, as a chart has its pens.)
        assertEquals(ChartConfiguration.LIMIT_MAX_EXPORT_POINTS, c.exportLimit());
        assertEquals(List.of(), c.saveRoles());
        assertTrue(!c.savesCharts());
        assertEquals(List.of(), c.noteRoles());
    }

    @Test
    void listsAreTrimmedAndDeduplicated() {
        ChartConfiguration c = new ChartConfiguration("db", "pcu_", "Admin", Arrays.asList(" A ", "A", "", null),
            List.of(), List.of(), List.of(), 5, 30, "", 5000, null);
        assertEquals(List.of("A"), c.saveRoles());
    }

    @Test
    void limitsAreClamped() {
        ChartConfiguration c = new ChartConfiguration("db", "pcu_", "", List.of(), List.of(), List.of(), List.of(),
            100_000, -4, "", 1, null);
        assertEquals(ChartConfiguration.LIMIT_MAX_PENS, c.maxPens());
        assertEquals(1, c.maxRangeDays());
        assertEquals(1000, c.maxExportPoints());
        assertEquals(86_400_000L, c.maxRangeMillis());
        assertEquals(ChartConfiguration.LIMIT_MAX_PENS, c.penLimit());
    }

    @Test
    void validateRefusesUnsafePrefixAndBadRoots() {
        assertThrows(IllegalArgumentException.class, () -> new ChartConfiguration("db", "x; drop", "", List.of(),
            List.of(), List.of(), List.of(), 5, 5, "", 5000, null).validate());
        assertThrows(IllegalArgumentException.class, () -> new ChartConfiguration("db", "pcu_", "", List.of(),
            List.of(), List.of(), List.of("Plant/Line1"), 5, 5, "", 5000, null).validate());
        new ChartConfiguration("db", "pcu_", "", List.of(), List.of(), List.of(), List.of("[default]Plant"), 5, 5,
            "", 5000, null).validate();
    }

    @Test
    void stateColoursAreCheckedAndDefaultToNone() {
        assertEquals(List.of(), ChartConfiguration.DEFAULT.stateColors());
        ChartConfiguration ok = new ChartConfiguration("db", "pcu_", "", List.of(), List.of(), List.of(), List.of(), 5, 5,
            "", 5000, null, List.of("Cleaning = #2f6fb0", " Auto: #2e7d32 ", "Fault=#c00"));
        ok.validate();
        assertEquals("Auto: #2e7d32", ok.stateColors().get(1));
        assertThrows(IllegalArgumentException.class, () -> new ChartConfiguration("db", "pcu_", "", List.of(), List.of(),
            List.of(), List.of(), 5, 5, "", 5000, null, List.of("Cleaning blue")).validate());
    }

    @Test
    void chartTagsAreOfferedAndUsersMakeTheirOwnUnlessTold() throws Exception {
        // (A configuration from before tags: none offered, users make their own.)
        assertTrue(ChartConfiguration.DEFAULT.usersCreateTags());
        assertEquals(List.of(), ChartConfiguration.DEFAULT.chartTags());
        com.inductiveautomation.ignition.common.gson.Gson gson = new com.inductiveautomation.ignition.common.gson.Gson();
        ChartConfiguration old = gson.fromJson("{\"databaseConnection\":\"db\",\"tablePrefix\":\"pcu_\"}",
            ChartConfiguration.class);
        assertTrue(old.usersCreateTags(), "left out reads as true");
        ChartConfiguration only = new ChartConfiguration("db", "pcu_", false, "", List.of(), List.of(), List.of(),
            List.of(), List.of(), false, 5, 5, "", 5000, List.of(), List.of(), List.of(" Line\u00a01 ", "Quality", "Line 1"),
            false);
        assertEquals(List.of("Line 1", "Quality"), only.chartTags());
        assertEquals(List.of("Line 1", "Quality"), only.permissions().tags().offered());
        assertTrue(!only.permissions().tags().usersCreate());
        // One per tag as a chart's are told apart (case and white space), the first spelling kept.
        ChartConfiguration cased = new ChartConfiguration("db", "pcu_", false, "", List.of(), List.of(), List.of(),
            List.of(), List.of(), false, 5, 5, "", 5000, List.of(), List.of(), List.of("Shift  report", "quality", "SHIFT report",
            "Quality"), false);
        assertEquals(List.of("Shift report", "quality"), cased.chartTags());
        // (Neither is what a chart may read: the read policy stays.)
        assertEquals(Configurations.readRevision(ChartConfiguration.DEFAULT.settled(), false),
            Configurations.readRevision(new ChartConfiguration("", "pcu_", false, "Administrator", List.of(), List.of(),
                List.of(), List.of(), List.of(), false, null, null, "", null, List.of(), List.of(), List.of("Line 1"), false),
                false));
        assertThrows(IllegalArgumentException.class, () -> new ChartConfiguration("db", "pcu_", false, "", List.of(),
            List.of(), List.of(), List.of(), List.of(), false, 5, 5, "", 5000, List.of(), List.of(), List.of("x".repeat(41)),
            true).validate());
        // No comma in a tag (it separates tags where they are typed), at most 200 of them.
        IllegalArgumentException comma = assertThrows(IllegalArgumentException.class, () -> new ChartConfiguration("db",
            "pcu_", false, "", List.of(), List.of(), List.of(), List.of(), List.of(), false, 5, 5, "", 5000, List.of(),
            List.of(), List.of("Energy, water"), true).validate());
        assertTrue(comma.getMessage().contains("has a comma"), comma.getMessage());
        List<String> many = new java.util.ArrayList<>();
        for (int i = 0; i < 201; i++) {
            many.add("Tag " + i);
        }
        IllegalArgumentException tooMany = assertThrows(IllegalArgumentException.class, () -> new ChartConfiguration("db",
            "pcu_", false, "", List.of(), List.of(), List.of(), List.of(), List.of(), false, 5, 5, "", 5000, List.of(),
            List.of(), many, true).validate());
        assertEquals("Chart Tags lists 201 tags: at most 200 can be offered.", tooMany.getMessage());
        new ChartConfiguration("db", "pcu_", false, "", List.of(), List.of(), List.of(), List.of(), List.of(), false, 5, 5,
            "", 5000, List.of(), List.of(), many.subList(0, 200), true).validate();
    }

    @Test
    void aRunningConfigurationMakesItsRulesOnceAndOneNotValidRefusesOnEveryUse() {
        ChartConfiguration c = new ChartConfiguration("", "pcu_", "Admin", List.of(), List.of(), List.of(),
            List.of("[default]Line1"), 5, 30, "", 5000, null);
        Configurations.Active a = new Configurations.Active("default", c, null, null);
        org.junit.jupiter.api.Assertions.assertSame(a.pathRules(), a.pathRules());
        org.junit.jupiter.api.Assertions.assertSame(a.readRules(), a.readRules());
        org.junit.jupiter.api.Assertions.assertSame(a.permissions(), a.permissions());
        org.junit.jupiter.api.Assertions.assertTrue(a.pathRules().allowedTag("[default]Line1/Flow").isPresent());
        ChartConfiguration bad = new ChartConfiguration("", "pcu_", "", List.of(), List.of(), List.of(),
            List.of("Line1"), 5, 30, "", 5000, null);
        Configurations.Active b = new Configurations.Active("bad", bad, null, "not valid");
        assertThrows(IllegalArgumentException.class, b::pathRules);
        assertThrows(IllegalArgumentException.class, b::readRules);
    }
}
