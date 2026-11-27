package com.mustrysolutions.powerchartultra.common;

import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Map;

import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;

/** What the components start with when they are dropped on a view. */
public final class ComponentDefaults {

    private ComponentDefaults() {
    }

    /**
     * The props a component starts with when it is dropped on a view: the schema's defaults, and
     * the built-in quick ranges written out, so the list is there to read and change.
     */
    public static JsonObject props(String schemaResource) {
        JsonObject out = new JsonObject();
        try (InputStreamReader r = new InputStreamReader(ComponentDefaults.class.getResourceAsStream(schemaResource),
                StandardCharsets.UTF_8)) {
            JsonObject props = JsonParser.parseReader(r).getAsJsonObject().getAsJsonObject("properties");
            for (Map.Entry<String, JsonElement> e : props.entrySet()) {
                JsonElement d = e.getValue().getAsJsonObject().get("default");
                if (d != null) {
                    out.add(e.getKey(), d.deepCopy());
                }
            }
        } catch (IOException e) {
            throw new IllegalStateException("Cannot read " + schemaResource, e);
        }
        try (InputStreamReader r = new InputStreamReader(
                ComponentDefaults.class.getResourceAsStream("/powerchartultra.quickranges.json"), StandardCharsets.UTF_8)) {
            out.add("quickRanges", JsonParser.parseReader(r));
        } catch (IOException e) {
            throw new IllegalStateException("Cannot read the quick ranges", e);
        }
        return out;
    }

}
