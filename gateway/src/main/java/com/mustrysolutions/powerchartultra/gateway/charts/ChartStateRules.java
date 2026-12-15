package com.mustrysolutions.powerchartultra.gateway.charts;

import static com.mustrysolutions.powerchartultra.gateway.Json.objects;
import static com.mustrysolutions.powerchartultra.gateway.Json.str;

import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/**
 * What a chart state must be before it is stored: the browser sends it, so nothing in it is
 * trusted. At most the configuration's pens, every tag pen inside its rules, times a browser can
 * show. Pure.
 */
public final class ChartStateRules {

    /** Largest time a browser Date holds, in ms. */
    public static final double MAX_TIME = 8.64e15;

    /** The most chart notes a stored chart holds, as the browser's `MAX_NOTES` (`chart/state.ts`). */
    public static final int MAX_NOTES = 500;

    private ChartStateRules() {
    }

    /** Checks a state for saving; a {@link ChartException} ({@code invalid}) says what is wrong. Null: nothing to check. */
    public static void validate(int maxPens, PathRules rules, JsonObject state) throws ChartException {
        if (state == null) {
            return;
        }
        JsonElement pensEl = state.get("pens");
        if (pensEl != null && !pensEl.isJsonArray()) {
            throw new ChartException(Code.INVALID, "The chart state is not valid.");
        }
        if (pensEl != null) {
            for (JsonElement p : pensEl.getAsJsonArray()) {
                if (!p.isJsonObject()) {
                    throw new ChartException(Code.INVALID, "The chart state is not valid.");
                }
            }
        }
        List<JsonObject> pens = objects(state, "pens");
        if (pens.size() > maxPens) {
            throw new ChartException(Code.INVALID, "A chart here has at most " + maxPens + " pens.");
        }
        for (JsonObject pen : pens) {
            // (The browser opens every pen that is neither bound, calculated nor a condition as a tag pen.)
            String kind = str(pen, "kind", "tag");
            if (!"bound".equals(kind) && !"calc".equals(kind) && !"cond".equals(kind) && rules.allowedTag(str(pen, "path", "")).isEmpty()) {
                throw new ChartException(Code.INVALID, "A pen is outside the tags this chart may use: "
                    + str(pen, "path", ""));
            }
        }
        JsonElement notesEl = state.get("notes");
        if (notesEl != null && notesEl.isJsonArray() && notesEl.getAsJsonArray().size() > MAX_NOTES) {
            throw new ChartException(Code.INVALID, "A chart saves at most " + MAX_NOTES + " notes: remove "
                + (notesEl.getAsJsonArray().size() - MAX_NOTES) + " in the notes list to save it.");
        }
        for (String k : new String[] {"start", "end"}) {
            JsonElement e = state.get(k);
            if (e != null && !(e.isJsonPrimitive() && e.getAsJsonPrimitive().isNumber()
                    && Math.abs(e.getAsDouble()) < MAX_TIME)) {
                throw new ChartException(Code.INVALID, "The chart's time range is not valid.");
            }
        }
    }
}
