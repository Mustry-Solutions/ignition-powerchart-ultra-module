package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.Map;

import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * What the chart shows about a tag: friendly name, unit, number format, data type, whether (and
 * where) it is historised, its engineering range and the limits its alarms give (TagLimits).
 */
public record TagInfo(String path, String name, String friendlyName, String description, String unit,
        String format, String dataType, boolean historyEnabled, String historyProvider, boolean exists,
        Double engLow, Double engHigh, Map<String, TagLimits.Limit> limits) {

    public TagInfo(String path, String name, String friendlyName, String description, String unit,
            String format, String dataType, boolean historyEnabled, String historyProvider, boolean exists) {
        this(path, name, friendlyName, description, unit, format, dataType, historyEnabled, historyProvider, exists,
            null, null, Map.of());
    }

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
        if (engLow != null && engHigh != null && engHigh > engLow) {
            JsonObject eng = new JsonObject();
            eng.addProperty("low", engLow);
            eng.addProperty("high", engHigh);
            o.add("eng", eng);
        }
        if (limits != null && !limits.isEmpty()) {
            o.add("limits", TagLimits.toJson(limits));
        }
        return o;
    }
}
