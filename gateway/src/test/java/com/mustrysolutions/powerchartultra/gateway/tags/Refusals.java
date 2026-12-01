package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.Collection;
import java.util.HashMap;
import java.util.Map;

/** Test fixtures: a permission read's refusals of these tag keys, each said as a read permission refusal. */
public final class Refusals {

    private Refusals() {}

    public static Map<String, String> of(Collection<String> keys) {
        Map<String, String> out = new HashMap<>();
        keys.forEach(k -> out.put(k, TagAccess.refusal(k)));
        return out;
    }
}
