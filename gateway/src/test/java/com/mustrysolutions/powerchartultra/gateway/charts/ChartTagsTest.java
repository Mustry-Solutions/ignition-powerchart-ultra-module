package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/** A saved chart's tags: their rules, a folder from before tags read as one, the configuration's policy. */
class ChartTagsTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Operator"));
    static final ChartTags.Policy OFFERED = new ChartTags.Policy(List.of("Line 1", " Quality ", "line 1", ""), false);

    static Stream<TestDb> databases() throws Exception {
        return ChartServiceTest.databases();
    }

    @Test
    void tagsAreTrimmedOneOfEachSpellingAndLimited() throws Exception {
        assertEquals(List.of("Line 1", "Quality"),
            ChartTags.clean(List.of("  Line\t 1 ", "", "Quality", "LINE 1", "quality"), ChartTags.Policy.OPEN, List.of()));
        assertEquals(List.of(), ChartTags.clean(null, ChartTags.Policy.OPEN, List.of()));
        List<String> eleven = new ArrayList<>();
        for (int i = 0; i < 11; i++) {
            eleven.add("Tag " + i);
        }
        ChartException many = assertThrows(ChartException.class,
            () -> ChartTags.clean(eleven, ChartTags.Policy.OPEN, List.of()));
        assertEquals("A chart has at most 10 tags.", many.getMessage());
        assertEquals(10, ChartTags.clean(eleven.subList(0, 10), ChartTags.Policy.OPEN, List.of()).size());
        assertEquals(Code.INVALID, assertThrows(ChartException.class,
            () -> ChartTags.clean(List.of("x".repeat(41)), ChartTags.Policy.OPEN, List.of())).code());
        assertEquals(List.of("x".repeat(40)), ChartTags.clean(List.of("x".repeat(40)), ChartTags.Policy.OPEN, List.of()));
        // (No comma: a comma separates tags where they are typed. One the chart carries already stays.)
        ChartException comma = assertThrows(ChartException.class,
            () -> ChartTags.clean(List.of("Energy, water"), ChartTags.Policy.OPEN, List.of()));
        assertTrue(comma.getMessage().contains("has a comma"), comma.getMessage());
        assertEquals(List.of("Plant, east"), ChartTags.clean(List.of("Plant, east"), ChartTags.Policy.OPEN,
            List.of("Plant, east")));
    }

    @Test
    void aConfigurationsTagsAreOfferedInItsSpellingAndOnlyThoseWhenUsersMayNotMakeTheirOwn() throws Exception {
        assertEquals(List.of("Line 1", "Quality"), OFFERED.offered());
        assertEquals(List.of("Line 1", "Quality"), ChartTags.clean(List.of("LINE 1", "quality"), OFFERED, List.of()));
        ChartException own = assertThrows(ChartException.class,
            () -> ChartTags.clean(List.of("Line 1", "Mine"), OFFERED, List.of()));
        assertEquals(Code.FORBIDDEN, own.code());
        assertTrue(own.getMessage().contains("\"Mine\" is not one of them"), own.getMessage());
        // (A tag the chart carries already stays: one read from a folder, or no longer offered.)
        String folder = "Plant/Area 4/A folder path longer than a tag may be";
        assertEquals(List.of(folder, "Line 1"), ChartTags.clean(List.of(folder, "Line 1"), OFFERED, List.of(folder)));
        // (Users who may make their own tags still get the offered spelling.)
        ChartTags.Policy open = new ChartTags.Policy(List.of("Line 1"), true);
        assertEquals(List.of("Line 1", "Mine"), ChartTags.clean(List.of("line 1", "Mine"), open, List.of()));
    }

    @Test
    void theColumnReadsAsTagsAndNoneAsTheFolder() {
        assertEquals(List.of("Plant/Line 1"), ChartTags.of(null, "Plant/Line 1"));
        assertEquals(List.of(), ChartTags.of(null, ""));
        assertEquals(List.of(), ChartTags.of("[]", "Plant/Line 1"), "a chart saved with tags no longer reads its folder");
        assertEquals(List.of("A", "B"), ChartTags.of("[\"A\",\" B \",\"a\",3]", "").subList(0, 2));
        assertEquals(List.of(), ChartTags.of("not json", "Plant"));
        assertEquals("[\"A\",\"B\"]", ChartTags.json(List.of("A", "B")));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartFromBeforeTagsReadsItsFolderAsATagAndKeepsItsFolderWhenSavedAgain(TestDb db) throws Exception {
        ChartService s = ChartServiceTest.open(db);
        s.ensureStorage();
        // (A row as a version before tags stored it: a folder, no tags.)
        db.exec("INSERT INTO pcu_chart (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, "
            + "share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at) VALUES ('old', "
            + "'default', 'alice', 'Alice', 'Old', 'Energy/Boilers', 'everyone', '[]', '{}', 5, 5, 'alice', 1, 0)");
        assertEquals(List.of("Energy/Boilers"), s.open(BOB, "old").chart().tags());
        assertEquals(List.of("Energy/Boilers"), Charts.list(s, BOB).get(0).tags());
        // Saved again with another tag beside it: the tags are written, the folder stays as it was.
        ChartRecord r = Charts.update(s, ALICE, "old", new ChartService.Patch(null, List.of("Energy/Boilers", "Quality"),
            null, null, null));
        assertEquals(List.of("Energy/Boilers", "Quality"), r.tags());
        ChartRecord read = s.open(ALICE, "old").chart();
        assertEquals(List.of("Energy/Boilers", "Quality"), read.tags());
        assertEquals("Energy/Boilers", read.folder());
        // A patch without tags leaves them; an empty list takes them all off (the folder no longer counts).
        Charts.update(s, ALICE, "old", new ChartService.Patch("Renamed", null, null, null, null));
        assertEquals(List.of("Energy/Boilers", "Quality"), s.open(ALICE, "old").chart().tags());
        Charts.update(s, ALICE, "old", new ChartService.Patch(null, List.of(), null, null, null));
        assertEquals(List.of(), s.open(ALICE, "old").chart().tags());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anOlderBrowsersFolderGivesAChartWithoutTagsItsTagAndNeverReplacesTheTagsItHas(TestDb db) throws Exception {
        ChartService s = ChartServiceTest.open(db);
        ChartRecord tagged = s.create(Charts.as(s, ALICE), "Tagged", List.of("Quality", "Line 1"), Visibility.PRIVATE,
            List.of(), "{}");
        // A rename from a browser from before tags, which still sends the chart's folder as it knew it.
        JsonObject patch = json("{\"title\": \"Renamed\", \"folder\": \"Energy\"}");
        Charts.update(s, ALICE, tagged.id(), new ChartService.Patch(com.mustrysolutions.powerchartultra.gateway.Json.str(patch, "title"),
            SavedChartRequests.tagsOf(patch), null, null, null, true));
        ChartRecord kept = s.open(ALICE, tagged.id()).chart();
        assertEquals("Renamed", kept.title());
        assertEquals(List.of("Quality", "Line 1"), kept.tags(), "its tags kept");
        // A chart without tags takes the folder as its tag.
        ChartRecord bare = s.create(Charts.as(s, ALICE), "Bare", List.of(), Visibility.PRIVATE, List.of(), "{}");
        Charts.update(s, ALICE, bare.id(), new ChartService.Patch(null, SavedChartRequests.tagsOf(patch), null, null,
            null, true));
        assertEquals(List.of("Energy"), s.open(ALICE, bare.id()).chart().tags());
        // A list of tags from a browser of now replaces them as before.
        Charts.update(s, ALICE, tagged.id(), new ChartService.Patch(null, List.of("Other"), null, null, null, false));
        assertEquals(List.of("Other"), s.open(ALICE, tagged.id()).chart().tags());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void whenUsersMayNotMakeTagsTheGatewayKeepsChartsToTheConfigurationsOwn(TestDb db) throws Exception {
        ChartService s = ChartServiceTest.service(db, new ChartPermissions("Administrator", List.of(), List.of(), List.of(),
            OFFERED));
        ChartException e = assertThrows(ChartException.class, () -> s.create(Charts.as(s, ALICE), "Mine",
            List.of("Line 1", "My own"), Visibility.PRIVATE, List.of(), "{}"));
        assertEquals(Code.FORBIDDEN, e.code());
        ChartRecord c = s.create(Charts.as(s, ALICE), "Mine", List.of("quality"), Visibility.PRIVATE, List.of(), "{}");
        assertEquals(List.of("Quality"), c.tags());
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class, () -> Charts.update(s, ALICE, c.id(),
            new ChartService.Patch(null, List.of("Quality", "Other"), null, null, null))).code());
        assertEquals(List.of("Quality"), s.open(ALICE, c.id()).chart().tags());
        // (Checked again right before the write: a policy that changed meanwhile refuses it.)
        ChartService open = ChartServiceTest.service(db, new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()));
        ChartService.Guard tightens = new ChartService.Guard() {
            private int asked;

            @Override
            public ChartService.Rights now() {
                return new ChartService.Rights(ALICE, asked++ == 0 ? open.permissions() : s.permissions());
            }
        };
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class, () -> open.create(tightens, "Later",
            List.of("My own"), Visibility.PRIVATE, List.of(), "{}")).code());
        assertEquals(1, Charts.list(open, ALICE).size(), "nothing stored");
    }

    @Test
    void aRequestTakesTagsOrTheFolderOfABrowserFromBeforeTags() throws Exception {
        TestDb db = TestDb.h2("tags" + ChartServiceTest.DB.incrementAndGet());
        ChartService s = ChartServiceTest.open(db);
        SavedChartRequests r = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5,
            new PathRules(List.of(), List.of())), Long.MAX_VALUE);
        JsonObject made = r.handle("charts.create", json("{\"title\":\"T\",\"tags\":[\"Line 1\",\"Quality\"],"
            + "\"visibility\":\"private\",\"state\":{}}"));
        JsonObject chart = made.getAsJsonObject("chart");
        assertEquals("[\"Line 1\",\"Quality\"]", chart.get("tags").toString());
        assertTrue(chart.has("createdAt"));
        JsonObject old = r.handle("charts.create", json("{\"title\":\"Old\",\"folder\":\"Energy\","
            + "\"visibility\":\"private\",\"state\":{}}"));
        assertEquals("[\"Energy\"]", old.getAsJsonObject("chart").get("tags").toString());
        String id = chart.get("id").getAsString();
        long rev = chart.get("revision").getAsLong();
        JsonObject renamed = r.handle("charts.update", json("{\"id\":\"" + id + "\",\"revision\":" + rev
            + ",\"patch\":{\"title\":\"T2\"}}"));
        assertEquals("[\"Line 1\",\"Quality\"]", renamed.getAsJsonObject("chart").get("tags").toString());
        // (An older browser's change with an empty folder takes none of them off.)
        rev = renamed.getAsJsonObject("chart").get("revision").getAsLong();
        JsonObject emptyFolder = r.handle("charts.update", json("{\"id\":\"" + id + "\",\"revision\":" + rev
            + ",\"patch\":{\"title\":\"T3\",\"folder\":\"\"}}"));
        assertEquals("[\"Line 1\",\"Quality\"]", emptyFolder.getAsJsonObject("chart").get("tags").toString());
        JsonObject list = r.handle("charts.list", json("{}"));
        assertEquals(2, list.getAsJsonArray("items").size());
        assertTrue(list.getAsJsonArray("items").get(0).getAsJsonObject().has("tags"));
    }

    @Test
    void everySpaceIsOneSpaceSoATagTypedWithAnotherIsTheSameTag() throws Exception {
        // (A no-break space, a narrow one and a zero-width no-break space, as a page or a spreadsheet gives them.)
        assertEquals("Line 1", ChartTags.squeeze("\u00a0Line\u202f\u00a0 1\ufeff"));
        ChartTags.Policy offered = new ChartTags.Policy(List.of("Line\u00a01"), false);
        assertEquals(List.of("Line 1"), offered.offered());
        assertEquals(List.of("Line 1"), ChartTags.clean(List.of("line 1"), offered, List.of()));
        assertEquals(List.of("Line 1"), ChartTags.clean(List.of("Line\u00a01", "Line 1"), ChartTags.Policy.OPEN, List.of()));
    }

    @Test
    void farTooManyTagsAreRefusedBeforeAnyIsRead() throws Exception {
        List<String> blanks = new ArrayList<>();
        for (int i = 0; i <= ChartTags.MAX_ASKED; i++) {
            blanks.add("");
        }
        // (Blanks would be dropped one by one: refused all the same.)
        assertEquals(ChartTags.TOO_MANY, assertThrows(ChartException.class,
            () -> ChartTags.clean(blanks, ChartTags.Policy.OPEN, List.of())).getMessage());
        assertEquals(List.of(), ChartTags.clean(blanks.subList(0, ChartTags.MAX_ASKED), ChartTags.Policy.OPEN, List.of()));
        StringBuilder many = new StringBuilder("{\"tags\":[");
        for (int i = 0; i <= ChartTags.MAX_ASKED; i++) {
            many.append(i == 0 ? "" : ",").append("\"t").append(i).append('"');
        }
        ChartException e = assertThrows(ChartException.class,
            () -> SavedChartRequests.tagsOf(json(many.append("]}").toString())));
        assertEquals(Code.INVALID, e.code());
    }

    static JsonObject json(String s) {
        return JsonParser.parseString(s).getAsJsonObject();
    }
}
