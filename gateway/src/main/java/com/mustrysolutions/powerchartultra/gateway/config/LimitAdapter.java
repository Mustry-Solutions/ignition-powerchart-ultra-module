package com.mustrysolutions.powerchartultra.gateway.config;

import java.io.IOException;

import com.inductiveautomation.ignition.common.gson.JsonParseException;
import com.inductiveautomation.ignition.common.gson.TypeAdapter;
import com.inductiveautomation.ignition.common.gson.stream.JsonReader;
import com.inductiveautomation.ignition.common.gson.stream.JsonToken;
import com.inductiveautomation.ignition.common.gson.stream.JsonWriter;

/**
 * A configuration's limit (most pens, longest range, most export points), read from a number
 * (stored files, the REST API) or from text (the gateway page's field). Empty text or null is no
 * limit. Always written as a number or null, so stored files keep the format they had.
 */
final class LimitAdapter extends TypeAdapter<Integer> {

    @Override
    public void write(JsonWriter out, Integer value) throws IOException {
        if (value == null) {
            out.nullValue();
        } else {
            out.value(value);
        }
    }

    @Override
    public Integer read(JsonReader in) throws IOException {
        JsonToken token = in.peek();
        if (token == JsonToken.NULL) {
            in.nextNull();
            return null;
        }
        String text = in.nextString().trim();
        if (text.isEmpty()) {
            return null;
        }
        try {
            double d = Double.parseDouble(text.replace(",", ""));
            if (d != Math.rint(d) || Math.abs(d) > Integer.MAX_VALUE) {
                throw new NumberFormatException();
            }
            return (int) d;
        } catch (NumberFormatException e) {
            throw new JsonParseException("A limit is a whole number, or empty for no limit: " + text);
        }
    }
}
