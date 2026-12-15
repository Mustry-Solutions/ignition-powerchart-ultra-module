package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.Map;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.sqltags.history.InterpolationMode;
import com.inductiveautomation.ignition.common.sqltags.model.types.DataType;

/**
 * What the chart shows about a tag: friendly name, unit, number format, data type, whether (and
 * where) it is historised, its engineering range and, once read for it (see
 * {@link TagInfoReader#readLimits}), the limits its alarms give (TagLimits): null until then.
 * Its history settings may be not known ({@link TagInfoReader.History#known}). {@code historyDiscrete}:
 * whether its history holds each value until the next ({@link #historyDiscrete(Object, Object)}).
 */
public record TagInfo(String path, String name, String friendlyName, String description, String unit,
        String format, String dataType, TagInfoReader.History history, boolean exists,
        Double engLow, Double engHigh, Map<String, TagLimits.Limit> limits, boolean limitsTruncated,
        boolean historyDiscrete) {

    public TagInfo(String path, String name, String friendlyName, String description, String unit,
            String format, String dataType, boolean historyEnabled, String historyProvider, boolean exists) {
        this(path, name, friendlyName, description, unit, format, dataType,
            new TagInfoReader.History(historyEnabled, historyProvider), exists, null, null, null, false, false);
    }

    /**
     * Whether a tag of this deadband style ({@code historicalDeadbandStyle}) and data type stores its
     * history as discrete values, each holding until the next: style Discrete, or Auto on a type
     * that is not a float (an integer, say), as Ignition decides Auto
     * ({@link InterpolationMode#isAnalog}). A chart shows a new pen of such a tag as a step line.
     * False for Analog, and when the style (for Auto, the type too) cannot be read or is not one
     * this platform names.
     */
    public static boolean historyDiscrete(Object style, Object dataType) {
        InterpolationMode mode = style instanceof InterpolationMode m ? m : named(InterpolationMode.class, style);
        if (mode == InterpolationMode.Discrete) {
            return true;
        }
        DataType type = dataType instanceof DataType t ? t : named(DataType.class, dataType);
        return mode == InterpolationMode.Auto && type != null && !type.isArray() && !mode.isAnalog(type.getTypeClass());
    }

    /** The constant of this enum named by {@code value}'s text, null when it names none. */
    private static <E extends Enum<E>> E named(Class<E> type, Object value) {
        if (value == null) {
            return null;
        }
        try {
            return Enum.valueOf(type, value.toString().trim());
        } catch (IllegalArgumentException e) {
            return null;
        }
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
            exists, l.engLow(), l.engHigh(), l.limits(), l.truncated(), historyDiscrete);
    }

    /** This info with the tag's history settings as just read from it (see {@link TagInfoReader#histories}). */
    public TagInfo withHistory(TagInfoReader.History h) {
        return new TagInfo(path, name, friendlyName, description, unit, format, dataType, h,
            exists, engLow, engHigh, limits, limitsTruncated, historyDiscrete);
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
        // (Only when true, so a search of many tags sends no more for the others.)
        if (historyDiscrete) {
            o.addProperty("historyDiscrete", true);
        }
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
