package com.mustrysolutions.powerchartultra.gateway.config;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

import com.inductiveautomation.ignition.common.gson.TypeAdapter;
import com.inductiveautomation.ignition.common.gson.stream.JsonReader;
import com.inductiveautomation.ignition.common.gson.stream.JsonToken;
import com.inductiveautomation.ignition.common.gson.stream.JsonWriter;

/**
 * A list of strings in a configuration, read from a JSON array (stored files, the REST API) or
 * from text with one entry per line (the gateway page's text areas). Always written as an array,
 * so stored files keep the format they had.
 */
final class TextListAdapter extends TypeAdapter<List<String>> {

    @Override
    public void write(JsonWriter out, List<String> value) throws IOException {
        if (value == null) {
            out.nullValue();
            return;
        }
        out.beginArray();
        for (String v : value) {
            out.value(v);
        }
        out.endArray();
    }

    @Override
    public List<String> read(JsonReader in) throws IOException {
        JsonToken token = in.peek();
        if (token == JsonToken.NULL) {
            in.nextNull();
            return null;
        }
        if (token == JsonToken.STRING) {
            return lines(in.nextString());
        }
        List<String> out = new ArrayList<>();
        in.beginArray();
        while (in.hasNext()) {
            if (in.peek() == JsonToken.NULL) {
                in.nextNull();
            } else {
                out.add(in.nextString());
            }
        }
        in.endArray();
        return out;
    }

    /** One entry per line; blank lines are dropped (the record trims and removes duplicates). */
    static List<String> lines(String text) {
        List<String> out = new ArrayList<>();
        for (String line : text.split("\\r?\\n|\\r")) {
            if (!line.isBlank()) {
                out.add(line.strip());
            }
        }
        return out;
    }
}
