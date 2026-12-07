package com.mustrysolutions.powerchartultra.gateway.web;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;

import com.mustrysolutions.powerchartultra.gateway.config.ChartConfiguration;

class ConfigurationFormTest {

    private static final ChartConfiguration OLD_DB = new ChartConfiguration("gone", "pcu_", "", List.of(), List.of(),
        List.of(), List.of(), 5, 5, "", 5000, null);

    private static final JsonObject FORM = ConfigurationForm.build(new ConfigurationForm.Choices(
        List.of("powerchart"), List.of("Journal"), List.of("Core", "Timescale"), List.of("default"), List.of(OLD_DB)));

    private static JsonObject field(String name) {
        for (JsonElement f : FORM.getAsJsonArray("fields")) {
            if (f.getAsJsonObject().get("fieldName").getAsString().equals(name)) {
                return f.getAsJsonObject();
            }
        }
        throw new AssertionError("No field " + name);
    }

    @Test
    void everySettingIsOnTheFormWithItsHelp() {
        for (var c : ChartConfiguration.class.getRecordComponents()) {
            JsonObject f = field("config." + c.getName());
            assertTrue(f.has("description") && !f.get("description").getAsString().isBlank(), c.getName());
            assertTrue(f.get("label").getAsString().length() > 2, c.getName());
        }
        assertEquals("State Colours", field("config.stateColors").get("label").getAsString());
        assertEquals("textarea", field("config.stateColors").get("inputType").getAsString());
    }

    @Test
    void cardsComeInOrderGeneralFirstAndTheAdvancedOnesLast() {
        List<String> order = new ArrayList<>();
        for (JsonElement f : FORM.getAsJsonArray("fields")) {
            String c = f.getAsJsonObject().get("category").getAsString();
            if (order.isEmpty() || !order.get(order.size() - 1).equals(c)) {
                order.add(c);
            }
        }
        assertEquals(ConfigurationForm.CATEGORIES, order);
        assertEquals("[\"DISPLAY\",\"LIMITS\"]", FORM.get("advancedGroups").toString());
        assertEquals("name", FORM.getAsJsonArray("fields").get(0).getAsJsonObject().get("fieldName").getAsString());
    }

    @Test
    void limitsAreTextWithTheirRangeEmptyForNoLimitAndThePrefixItsPattern() {
        assertEquals("text", field("config.maxPens").get("inputType").getAsString());
        String pens = field("config.maxPens").get("yup").toString();
        assertTrue(pens.contains("Maximum Pens must be a whole number from 1 to 200, or empty."), pens);
        java.util.regex.Pattern p = java.util.regex.Pattern.compile("^(?:" + ConfigurationForm.rangePattern(1, 100) + ")?$");
        for (String ok : new String[] {"", "1", "9", "10", "99", "100"}) {
            assertTrue(p.matcher(ok).matches(), ok);
        }
        for (String bad : new String[] {"0", "01", "101", "500", "-1", "1.5", "x"}) {
            assertTrue(!p.matcher(bad).matches(), bad);
        }
        java.util.regex.Pattern days = java.util.regex.Pattern.compile("^(?:" + ConfigurationForm.rangePattern(1, 36_600) + ")$");
        java.util.regex.Pattern points = java.util.regex.Pattern.compile("^(?:" + ConfigurationForm.rangePattern(1000, 20_000_000) + ")$");
        for (long n = 0; n <= 40_000; n += 7) {
            assertEquals(n >= 1 && n <= 36_600, days.matcher(Long.toString(n)).matches(), Long.toString(n));
        }
        for (long n : new long[] {999, 1000, 1001, 9_999_999, 10_000_000, 19_999_999, 20_000_000, 20_000_001, 99_999_999}) {
            assertEquals(n >= 1000 && n <= 20_000_000, points.matcher(Long.toString(n)).matches(), Long.toString(n));
        }
        assertTrue(field("config.tablePrefix").get("yup").toString().contains("^[A-Za-z][A-Za-z0-9_]{0,19}$"));
        assertEquals("pcu_", field("config.tablePrefix").getAsJsonObject("yup").get("default").getAsString());
    }

    @Test
    void choicesComeFromTheGatewayWithNoneAndMissingOnes() {
        String db = field("config.databaseConnection").getAsJsonObject("settings").get("selectOptions").toString();
        assertEquals("[{\"label\":\"None\",\"value\":\"\"},{\"label\":\"powerchart\",\"value\":\"powerchart\"},"
            + "{\"label\":\"gone (missing)\",\"value\":\"gone\"}]", db);
        assertTrue(field("config.historianProviders").get("description").getAsString()
            .endsWith("Historians on this gateway: Core, Timescale."));
    }

    @Test
    void listsAreEditedAsTextOnePerLine() {
        JsonObject v = ConfigurationForm.formValues(new ChartConfiguration("db", "pcu_", "", List.of("A", "B"), List.of(),
            List.of(), List.of(), 5, 5, "", 5000, null, List.of("Auto = #2e7d32")));
        assertEquals("A\nB", v.get("saveRoles").getAsString());
        assertEquals("", FORM.getAsJsonObject("defaults").getAsJsonObject("config").get("browseRoots").getAsString());
    }

    @Test
    void switchChartStorageIsACheckboxInTheEditDrawerOnlyAlwaysClear() {
        JsonObject f = field("config.switchChartStorage");
        assertEquals("checkbox", f.get("inputType").getAsString());
        assertEquals("SAVED CHARTS", f.get("category").getAsString());
        assertTrue(f.get("editOnly").getAsBoolean());
        assertEquals("boolean", f.getAsJsonObject("yup").get("type").getAsString());
        assertEquals(false, f.getAsJsonObject("yup").get("default").getAsBoolean());
        assertTrue(f.get("description").getAsString().contains("Never kept"));
        assertEquals(false, ConfigurationForm.formValues(ChartConfiguration.DEFAULT).get("switchChartStorage").getAsBoolean());
        // (Right after the table prefix it confirms.)
        List<String> names = new ArrayList<>();
        FORM.getAsJsonArray("fields").forEach(e -> names.add(e.getAsJsonObject().get("fieldName").getAsString()));
        assertEquals(names.indexOf("config.tablePrefix") + 1, names.indexOf("config.switchChartStorage"));
    }

    @Test
    void hideTagsWithoutHistoryIsASettingOnTheCreateFormToo() {
        JsonObject f = field("config.hideTagsWithoutHistory");
        assertEquals("checkbox", f.get("inputType").getAsString());
        assertEquals("TAGS AND HISTORIANS", f.get("category").getAsString());
        assertTrue(!f.has("editOnly") || !f.get("editOnly").getAsBoolean());
        assertTrue(f.get("inputLabel").getAsString().contains("without history"));
        assertEquals("boolean", f.getAsJsonObject("yup").get("type").getAsString());
        assertEquals(false, f.getAsJsonObject("yup").get("default").getAsBoolean());
        assertEquals(false, FORM.getAsJsonObject("defaults").getAsJsonObject("config").get("hideTagsWithoutHistory")
            .getAsBoolean());
    }

    @Test
    void eachCheckboxSaysItsOwnTextBesideTheBox() {
        // (Only the hide setting speaks of tags without history; no two boxes share a text.)
        List<String> texts = new ArrayList<>();
        for (JsonElement e : FORM.getAsJsonArray("fields")) {
            JsonObject f = e.getAsJsonObject();
            if (!"checkbox".equals(f.get("inputType").getAsString()) || !f.has("inputLabel")) {
                continue;
            }
            String text = f.get("inputLabel").getAsString();
            assertEquals(f.get("fieldName").getAsString().equals("config.hideTagsWithoutHistory"),
                text.contains("without history"), f.get("fieldName").getAsString());
            assertTrue(!texts.contains(text), text);
            texts.add(text);
        }
        assertTrue(field("config.switchChartStorage").get("inputLabel").getAsString().startsWith("Switch to the tables"));
        assertEquals("Charts may use this configuration.", field("enabled").get("inputLabel").getAsString());
        // A checkbox setting of another name never borrows the hide setting's text.
        JsonObject other = JsonParser.parseString("""
            {"type": "boolean", "description": "Another setting.",
             "x-form": {"fieldType": "CHECKBOX", "label": "Another Setting", "category": "tags"}}
            """).getAsJsonObject();
        JsonObject f = ConfigurationForm.field("anotherSetting", other, new ConfigurationForm.Choices(
            List.of(), List.of(), List.of(), List.of(), List.of()));
        assertEquals("checkbox", f.get("inputType").getAsString());
        assertFalse(f.has("inputLabel"), f.toString());
        assertEquals("boolean", f.getAsJsonObject("yup").get("type").getAsString());
    }
}
