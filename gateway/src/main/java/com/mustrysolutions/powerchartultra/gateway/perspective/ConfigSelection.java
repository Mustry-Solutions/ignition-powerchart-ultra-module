package com.mustrysolutions.powerchartultra.gateway.perspective;

import com.inductiveautomation.ignition.common.gson.JsonElement;

/**
 * Which configuration a chart's component selects (its {@code configuration} prop), and which
 * selection it is: the generation counts the switches to another name. A request carries the
 * selection it arrived under; once the component has switched since, what the request read
 * belongs to a configuration the chart no longer uses and goes out no more.
 */
final class ConfigSelection {

    /** The component switched to another configuration since the request arrived: nothing of it goes out or is written. */
    static final class Changed extends RuntimeException {
        Changed() {
            super("The chart's configuration changed while this request waited.", null, false, false);
        }
    }

    /** One selection: the configuration's name and its generation. */
    record Selection(String name, long generation) {}

    private volatile Selection current;

    /** The selection now; null until the prop was read. */
    Selection current() {
        return current;
    }

    /** The component names a configuration; true when that is a switch from another one (not the first). */
    synchronized boolean select(String name) {
        Selection old = current;
        if (old != null && old.name().equals(name)) {
            return false;
        }
        current = new Selection(name, old == null ? 1 : old.generation() + 1);
        return old != null;
    }

    /** Whether the component still selects what it selected when the request arrived. */
    boolean isCurrent(Selection s) {
        Selection now = current;
        return now != null && s != null && now.generation() == s.generation();
    }

    /** As {@link #isCurrent}, else {@link Changed}. */
    void check(Selection s) {
        if (!isCurrent(s)) {
            throw new Changed();
        }
    }

    /** What a chart is told when its configuration prop is not text (see {@link #nameOf}). */
    static final String NOT_TEXT = "The chart's configuration prop must be text.";

    /** Whether a name from {@link #nameOf} came from a prop that is not text. */
    static boolean notText(String name) {
        return name != null && name.startsWith("\u0000");
    }

    /** A configuration name from a prop value; anything but text names nothing usable ({@link #notText}). */
    static String nameOf(Object o) {
        String name;
        if (o == null) {
            name = "";
        } else if (o instanceof JsonElement je) {
            if (je.isJsonNull()) {
                name = "";
            } else if (!je.isJsonPrimitive()) {
                return "\u0000invalid";
            } else {
                name = je.getAsString();
            }
        } else {
            name = o.toString();
        }
        name = name.trim();
        return name.isEmpty() ? "default" : name;
    }
}
