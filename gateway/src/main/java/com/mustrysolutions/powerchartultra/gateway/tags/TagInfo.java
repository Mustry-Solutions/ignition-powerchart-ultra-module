package com.mustrysolutions.powerchartultra.gateway.tags;

import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * What the chart shows about a tag: friendly name, unit, number format, data type and
 * whether (and where) it is historised.
 */
public record TagInfo(String path, String name, String friendlyName, String description, String unit,
        String format, String dataType, boolean historyEnabled, String historyProvider, boolean exists) {

    /** Whether values are booleans, text or other discrete states rather than numbers. */
    public boolean discrete() {
        return dataType != null && (dataType.startsWith("Boolean") || dataType.startsWith("String")
            || dataType.equals("Text") || dataType.equals("Document"));
    }

    public JsonObject toJson() {
        JsonObject o = new JsonObject();
        o.addProperty("path", path);
        o.addProperty("name", name);
        o.addProperty("friendlyName", friendlyName);
        if (!description.isEmpty()) {
            o.addProperty("description", description);
        }
        o.addProperty("unit", unit);
        o.addProperty("format", format);
        o.addProperty("dataType", dataType);
        o.addProperty("discrete", discrete());
        o.addProperty("history", historyEnabled);
        o.addProperty("historyProvider", historyProvider);
        return o;
    }
}
