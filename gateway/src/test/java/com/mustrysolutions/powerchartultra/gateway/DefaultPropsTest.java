package com.mustrysolutions.powerchartultra.gateway;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.mustrysolutions.powerchartultra.common.ComponentDefaults;
import org.junit.jupiter.api.Test;

/** What a component starts with when it is dropped on a view. */
class DefaultPropsTest {

    @Test
    void bothComponentsStartWithTheQuickRangesWrittenOutAndTheSchemaDefaults() {
        for (String schema : new String[] {"/powerchartultra.props.json", "/powerchartultra.timerange.props.json"}) {
            JsonObject props = ComponentDefaults.props(schema);
            assertEquals(12, props.getAsJsonArray("quickRanges").size(), schema);
            JsonObject first = props.getAsJsonArray("quickRanges").get(0).getAsJsonObject();
            assertEquals("now-15m", first.get("from").getAsString());
            assertEquals("now", first.get("to").getAsString());
        }
        assertEquals("default", ComponentDefaults.props("/powerchartultra.props.json").get("configuration").getAsString());
        // (Written out as null, so the Designer shows it: the chart follows its configuration until it is set.)
        assertTrue(ComponentDefaults.props("/powerchartultra.props.json").get("hideTagsWithoutHistory").isJsonNull());
        assertTrue(ComponentDefaults.props("/powerchartultra.timerange.props.json").has("from"));
    }
}
