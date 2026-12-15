package com.mustrysolutions.powerchartultra.gateway.perspective;

import com.inductiveautomation.ignition.common.gson.JsonElement;

/**
 * The chart's own choice of whether its tag browser and search leave out tags that store no history
 * (its {@code hideTagsWithoutHistory} prop), as the gateway follows it: read when the component
 * starts and then changed only by changes made on the gateway (bindings, scripts), as the
 * {@code configuration} prop is ({@link ConfigSelection}). A write from the browser is not followed,
 * so a session cannot list what its view and configuration leave out.
 */
final class ListingChoice {

    private volatile Boolean current;

    /** True or false as the prop says; null (also before it was read): the configuration's. */
    Boolean current() {
        return current;
    }

    /** The prop has this value now (at start, or changed on the gateway). */
    void set(Object value) {
        current = of(value);
    }

    /** A prop value as a choice: true or false as set, anything else (null, text, a number) none. */
    static Boolean of(Object o) {
        if (o instanceof Boolean b) {
            return b;
        }
        if (o instanceof JsonElement je && je.isJsonPrimitive() && je.getAsJsonPrimitive().isBoolean()) {
            return je.getAsBoolean();
        }
        return null;
    }
}
