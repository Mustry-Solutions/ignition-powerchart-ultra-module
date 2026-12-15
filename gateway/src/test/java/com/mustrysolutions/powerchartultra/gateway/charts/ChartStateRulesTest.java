package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/** What a chart state the browser sends must be before it is stored. */
class ChartStateRulesTest {

    private static final PathRules LINE1 = new PathRules(List.of("[default]Line1"), List.of());

    private static JsonObject state(String json) {
        return JsonParser.parseString(json).getAsJsonObject();
    }

    private static ChartException refused(int maxPens, String json) {
        return assertThrows(ChartException.class, () -> ChartStateRules.validate(maxPens, LINE1, state(json)));
    }

    @Test
    void aStateInsideTheRulesIsStored() {
        assertDoesNotThrow(() -> ChartStateRules.validate(3, LINE1, state(
            "{\"pens\":[{\"path\":\"[default]Line1/Flow\"},{\"kind\":\"calc\",\"expr\":\"{Flow}*2\"},"
                + "{\"kind\":\"bound\",\"path\":\"anything\"}],\"start\":1764000000000,\"end\":1764003600000}")));
        // (A condition is no tag pen: its inputs are the chart's other pens.)
        assertDoesNotThrow(() -> ChartStateRules.validate(3, LINE1, state(
            "{\"pens\":[{\"path\":\"[default]Line1/Pump\"},{\"kind\":\"cond\",\"expr\":\"{Pump} = 1\","
                + "\"inputs\":[{\"pen\":\"p1\",\"name\":\"Pump\"}]}],\"view\":{\"mode\":\"chain\",\"cond\":\"k2\"}}")));
        assertDoesNotThrow(() -> ChartStateRules.validate(3, LINE1, null));
        assertDoesNotThrow(() -> ChartStateRules.validate(3, LINE1, state("{}")));
    }

    @Test
    void aChartWithMoreNotesThanAChartSavesIsRefusedAndSaysHowManyToRemove() {
        StringBuilder notes = new StringBuilder();
        for (int i = 0; i < ChartStateRules.MAX_NOTES; i++) {
            notes.append(i == 0 ? "" : ",").append("{\"id\":\"n").append(i).append("\",\"text\":\"x\"}");
        }
        assertDoesNotThrow(() -> ChartStateRules.validate(3, LINE1, state("{\"notes\":[" + notes + "]}")));
        ChartException e = refused(3, "{\"notes\":[" + notes + ",{\"id\":\"n500\",\"text\":\"x\"}]}");
        assertEquals(ChartException.Code.INVALID, e.code());
        assertTrue(e.getMessage().contains("remove 1"), e.getMessage());
    }

    @Test
    void aTagPenOutsideTheRootsIsRefusedAndSaysWhich() {
        ChartException e = refused(5, "{\"pens\":[{\"path\":\"[default]Line2/Flow\"}]}");
        assertEquals(ChartException.Code.INVALID, e.code());
        assertTrue(e.getMessage().contains("[default]Line2/Flow"), e.getMessage());
        // (A pen without a kind is a tag pen.)
        refused(5, "{\"pens\":[{\"kind\":\"tag\",\"path\":\"\"}]}");
    }

    @Test
    void aPenOfAnyOtherKindIsATagPenAndItsPathIsChecked() {
        // (The browser opens every pen that is neither bound nor calculated as a tag pen.)
        refused(5, "{\"pens\":[{\"kind\":\"x\",\"path\":\"[default]Line2/Flow\"}]}");
        refused(5, "{\"pens\":[{\"kind\":5,\"path\":\"[default]Line2/Flow\"}]}");
        refused(5, "{\"pens\":[{\"kind\":\"Bound\",\"path\":\"[default]Line2/Flow\"}]}");
        assertDoesNotThrow(() -> ChartStateRules.validate(3, LINE1, state(
            "{\"pens\":[{\"kind\":\"x\",\"path\":\"[default]Line1/Flow\"}]}")));
    }

    @Test
    void morePensThanTheConfigurationAllowsAreRefused() {
        ChartException e = refused(1, "{\"pens\":[{\"path\":\"[default]Line1/A\"},{\"path\":\"[default]Line1/B\"}]}");
        assertTrue(e.getMessage().contains("at most 1 pens"), e.getMessage());
    }

    @Test
    void pensThatAreNoListOrNoObjectsAreRefused() {
        refused(5, "{\"pens\":{\"path\":\"[default]Line1/A\"}}");
        // (Items that are no pen would otherwise pass the count unseen.)
        refused(5, "{\"pens\":[\"[default]Line2/Flow\", 1, null]}");
    }

    @Test
    void aTimeABrowserCannotShowIsRefused() {
        refused(5, "{\"start\":\"yesterday\"}");
        refused(5, "{\"end\":9e15}");
        refused(5, "{\"start\":{\"t\":1}}");
        assertDoesNotThrow(() -> ChartStateRules.validate(5, LINE1, state("{\"start\":-1000,\"end\":8.6e15}")));
    }
}
