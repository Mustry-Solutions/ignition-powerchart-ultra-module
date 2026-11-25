package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Locale;

/** Outcome of opening a saved chart. Every status but OK carries no title or state. */
public enum ReadStatus {
    OK,
    /** No chart with this id exists. */
    NOT_FOUND,
    /** The chart was deleted. */
    REMOVED,
    /** The chart exists but this user may not open it. */
    NO_ACCESS;

    public String key() {
        return switch (this) {
            case OK -> "ok";
            case NOT_FOUND -> "notFound";
            case REMOVED -> "removed";
            case NO_ACCESS -> "noAccess";
        };
    }

    @Override
    public String toString() {
        return name().toLowerCase(Locale.ROOT);
    }
}
