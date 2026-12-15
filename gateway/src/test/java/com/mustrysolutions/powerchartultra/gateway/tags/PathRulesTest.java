package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class PathRulesTest {

    final PathRules plant = new PathRules(List.of("[default]Plant/Line1", "[other]"), List.of("Core"));
    final PathRules open = new PathRules(List.of(), List.of());

    @Test
    void tagsUnderARootAreAllowedIgnoringCase() {
        assertTrue(plant.allowedTag("[default]Plant/Line1/Flow").isPresent());
        assertTrue(plant.allowedTag("[DEFAULT]plant/line1/sub/Level").isPresent());
        assertTrue(plant.allowedTag("[other]Anything/Deep").isPresent());
    }

    @Test
    void tagsOutsideTheRootsAreRefused() {
        assertFalse(plant.allowedTag("[default]Plant/Line2/Flow").isPresent());
        assertFalse(plant.allowedTag("[default]Plant/Line10/Flow").isPresent());
        assertFalse(plant.allowedTag("[default]Secret").isPresent());
        assertFalse(plant.allowedTag("[System]Gateway/CPU").isPresent());
    }

    @ParameterizedTest
    @ValueSource(strings = {"Plant/Line1/Flow", "[~]Plant/Line1/Flow", "[.]Flow", "[default]Plant/Line1/../Secret",
        "[default]Plant/Line1/./Flow", "[default]Plant/Line1/{indirect}", "[default]Plant/Line1/Flow.Value",
        "[default]Plant/Line1/Flow.documentation", "[default]Plant/Line1//Flow", "[default]Plant/Line1/Flow/",
        "[default][x]Plant", "", "[]Plant/Line1/Flow"})
    void refusesRelativeIndirectAndPropertyPaths(String p) {
        assertFalse(plant.allowedTag(p).isPresent());
        assertFalse(open.allowedTag(p).isPresent());
    }

    @Test
    void browsingAllowsFoldersOnTheWayDownToARoot() {
        assertTrue(plant.allowsBrowse(PathRules.parse("[default]").orElseThrow()));
        assertTrue(plant.allowsBrowse(PathRules.parse("[default]Plant").orElseThrow()));
        assertTrue(plant.allowsBrowse(PathRules.parse("[default]Plant/Line1/Sub").orElseThrow()));
        assertFalse(plant.allowsBrowse(PathRules.parse("[default]Plant/Line2").orElseThrow()));
        assertFalse(plant.allowsBrowse(PathRules.parse("[default]Other").orElseThrow()));
        assertTrue(plant.allowsProvider("Default"));
        assertFalse(plant.allowsProvider("System"));
    }

    @Test
    void noRootsAllowsEveryAbsoluteTag() {
        assertTrue(open.allowedTag("[default]Anything/At/All").isPresent());
        assertTrue(open.allowsProvider("x"));
    }

    @Test
    void historiansAreCheckedWhenConfigured() {
        assertTrue(plant.allowsHistorian("core"));
        assertFalse(plant.allowsHistorian("Timescale"));
        assertFalse(plant.allowsHistorian(""));
        assertTrue(open.allowsHistorian(""));
        assertTrue(open.allowsHistorian("Anything"));
    }

    @Test
    void parsedPathKeepsProviderAndParts() {
        PathRules.TagRef t = PathRules.parse(" [default]A/B C/D ").orElseThrow();
        assertEquals("default", t.provider());
        assertEquals(List.of("A", "B C", "D"), t.parts());
        assertEquals("[default]A/B C/D", t.full());
        assertEquals("D", t.name());
    }

    @Test
    void badRootIsAConfigurationError() {
        assertThrows(IllegalArgumentException.class, () -> new PathRules(List.of("Plant"), List.of()));
    }

    @Test
    void withoutRootsTheGatewaysOwnTagsAreNeitherShownNorRead() {
        PathRules open = new PathRules(List.of(), List.of());
        assertTrue(open.allowedTag("[default]Line1/Flow").isPresent());
        assertTrue(open.allowedTag("[System]Gateway/CPU/CPU_Usage").isEmpty());
        assertTrue(open.allowedTag("[system]Gateway/CPU/CPU_Usage").isEmpty());
        assertFalse(open.allowsBrowse(PathRules.parse("[System]Gateway").orElseThrow()));
        assertFalse(open.allowsProvider("System"));
        // (A root under it allows them.)
        PathRules system = new PathRules(List.of("[System]Gateway"), List.of());
        assertTrue(system.allowedTag("[System]Gateway/CPU/CPU_Usage").isPresent());
    }

    @Test
    void excludesOnlyWholePathsAndTheirDescendants() {
        PathRules rules = new PathRules(List.of("[Site]Plant"), List.of(),
            List.of(" [site]plant/Diagnostics ", "[Site]Plant/Motor/Spare"));
        assertTrue(rules.allowsBrowse(PathRules.parse("[Site]Plant").orElseThrow()));
        assertFalse(rules.allowsBrowse(PathRules.parse("[Site]Plant/Diagnostics/Inputs").orElseThrow()));
        assertTrue(rules.allowedTag("[Site]Plant/Diagnostics").isEmpty());
        assertTrue(rules.allowedTag("[Site]Plant/Diagnostics/Input").isEmpty());
        assertTrue(rules.allowedTag("[Site]Plant/Motor/Spare").isEmpty());
        assertTrue(rules.allowedTag("[Site]Plant/Motor/Speed").isPresent());
        assertTrue(rules.allowedTag("[Site]Plant/Diagnostics2/Input").isPresent());
        assertTrue(rules.allowedTag("[default]Plant/Diagnostics/Input").isEmpty());
    }

    @Test
    void excludedRootsDoNotBroadenAccessWhenTheyLeaveNoRoots() {
        PathRules rules = new PathRules(List.of("[Site]Plant/Diagnostics"), List.of(), List.of("[site]Plant"));
        assertTrue(rules.restrictsRoots());
        assertTrue(rules.roots().isEmpty());
        assertFalse(rules.allowsProvider("Site"));
        assertFalse(rules.allowsProvider("default"));
        assertFalse(rules.allowsBrowse(PathRules.parse("[Site]Plant").orElseThrow()));
        assertTrue(rules.allowedTag("[Site]Plant/Motor/Speed").isEmpty());
    }

    @Test
    void udtDefinitionTreesCannotBeBrowsedOrReadEvenWithAnExplicitRoot() {
        PathRules open = new PathRules(List.of(), List.of());
        assertFalse(open.allowsBrowse(PathRules.parse("[Site]_types_").orElseThrow()));
        assertTrue(open.allowedTag("[Site]_Types_/Motors/Motor/Speed").isEmpty());
        assertTrue(open.allowedTag("[Site]Plant/Motor/Speed").isPresent());
        assertTrue(new PathRules(List.of("[Site]_types_/Motors"), List.of()).roots().isEmpty());
    }

    @Test
    void aProviderWithAColonIsNoPath() {
        // ([gw:System] names the System provider of another gateway: it would pass the [System] check.)
        PathRules open = new PathRules(List.of(), List.of());
        assertTrue(PathRules.parse("[gw:System]Gateway/CPU").isEmpty());
        assertTrue(open.allowedTag("[x:System]Gateway/CPU/CPU_Usage").isEmpty());
        assertTrue(PathRules.parse("[histprov:Core]Plant/Flow").isEmpty());
    }

    @Test
    void aWildcardIsNoPartOfAPath() {
        // (No tag name holds one, and the alarm journal reads a path as a LIKE pattern.)
        PathRules open = new PathRules(List.of(), List.of());
        for (String p : List.of("[default]*", "[default]Plant/*", "[default]Plant/Fl?w", "[default]Plant/%",
                "[default]Pl%nt/Flow", "[*]Plant/Flow", "[def?ult]Plant/Flow")) {
            assertTrue(PathRules.parse(p).isEmpty(), p);
            assertTrue(open.allowedTag(p).isEmpty(), p);
        }
        // (What real names hold stays: "_", "-", "(", ")", ":", spaces and letters of any script;
        // a provider's resource name may hold "%".)
        assertTrue(PathRules.parse("[default]Plant_1/Flow-A (l:s) \u00e9t\u00e9").isPresent());
        assertTrue(PathRules.parse("[my_provider%]Plant/Flow").isPresent());
    }

    @Test
    void aChartsOwnChoiceOfListingTagsWithoutHistoryChangesThatAloneEitherWay() {
        PathRules hiding = new PathRules(List.of("[default]Plant"), List.of("Core"), List.of("[default]Plant/Spare"), true);
        // (Not set: the configuration's, the same rules.)
        assertSame(hiding, hiding.hidingTagsWithoutHistory(null));
        assertSame(hiding, hiding.hidingTagsWithoutHistory(true));
        PathRules showing = hiding.hidingTagsWithoutHistory(false);
        assertFalse(showing.hidesTagsWithoutHistory());
        assertTrue(showing.hidingTagsWithoutHistory(true).hidesTagsWithoutHistory());
        // Every other rule stays the configuration's: roots, exclusions and historians.
        assertEquals(hiding.roots(), showing.roots());
        assertTrue(showing.restrictsRoots());
        assertTrue(showing.allowedTag("[default]Plant/Flow").isPresent());
        assertFalse(showing.allowedTag("[default]Other/Flow").isPresent());
        assertFalse(showing.allowedTag("[default]Plant/Spare/Flow").isPresent());
        assertEquals(List.of("Core"), showing.historians());
        assertFalse(showing.allowsHistorian("Other"));
    }
}
