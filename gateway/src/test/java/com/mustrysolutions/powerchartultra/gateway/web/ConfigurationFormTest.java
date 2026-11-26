package com.mustrysolutions.powerchartultra.gateway.web;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;

import org.junit.jupiter.api.Test;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;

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
    void numbersCarryTheirRangeAndThePrefixItsPattern() {
        String pens = field("config.maxPens").get("yup").toString();
        assertTrue(pens.contains("{\"type\":\"min\",\"params\":[1,\"Maximum Pens must be from 1 to 100.\"]}"), pens);
        assertTrue(pens.contains("{\"type\":\"max\",\"params\":[100,"), pens);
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
}
