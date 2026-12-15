package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.Map;

import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * What the chart shows about a tag: friendly name, unit, number format, data type, whether (and
 * where) it is historised, its engineering range and, once read for it (see
 * {@link TagInfoReader#readLimits}), the limits its alarms give (TagLimits): null until then.
 * Its history settings may be not known ({@link TagInfoReader.History#known}).
 */
public record TagInfo(String path, String name, String friendlyName, String description, String unit,
        String format, String dataType, TagInfoReader.History history, boolean exists,
        Double engLow, Double engHigh, Map<String, TagLimits.Limit> limits, boolean limitsTruncated) {

    public TagInfo(String path, String name, String friendlyName, String description, String unit,
            String format, String dataType, boolean historyEnabled, String historyProvider, boolean exists) {
        this(path, name, friendlyName, description, unit, format, dataType,
            new TagInfoReader.History(historyEnabled, historyProvider), exists, null, null, null, false);
    }

    /** Whether it stores history (false also when that is not known). */
    public boolean historyEnabled() {
        return history.enabled();
    }

    /** The historian it stores on, empty when none or not known. */
    public String historyProvider() {
        return history.provider();
    }

    /** This info with the tag's limits as just read, engineering range included. */
    public TagInfo withLimits(TagInfoReader.LimitInfo l) {
        return new TagInfo(path, name, friendlyName, description, unit, format, dataType, history,
            exists, l.engLow(), l.engHigh(), l.limits(), l.truncated());
    }

    /** This info with the tag's history settings as just read from it (see {@link TagInfoReader#histories}). */
    public TagInfo withHistory(TagInfoReader.History h) {
        return new TagInfo(path, name, friendlyName, description, unit, format, dataType, h,
            exists, engLow, engHigh, limits, limitsTruncated);
    }

    /** Whether its data type is text: a String, Text or Document tag. */
    public boolean text() {
        return dataType != null && (dataType.startsWith("String") || dataType.equals("Text")
            || dataType.equals("Document"));
    }

    /** Whether values are booleans, text or other discrete states rather than numbers. */
    public boolean discrete() {
        return dataType != null && (dataType.startsWith("Boolean") || text());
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
        o.addProperty("history", history.enabled());
        o.addProperty("historyProvider", history.provider());
        if (engLow != null && engHigh != null && engHigh > engLow) {
            JsonObject eng = new JsonObject();
            eng.addProperty("low", engLow);
            eng.addProperty("high", engHigh);
            o.add("eng", eng);
        }
        // (Only once read: absent, the chart knows it has still to ask; empty, the tag has none.)
        if (limits != null) {
            o.add("limits", TagLimits.toJson(limits));
            if (limitsTruncated) {
                o.addProperty("limitsTruncated", true);
            }
        }
        return o;
    }
}
