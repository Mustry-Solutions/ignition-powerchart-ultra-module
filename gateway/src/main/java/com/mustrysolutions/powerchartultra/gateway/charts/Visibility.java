package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.Locale;

/** Who can open a saved chart besides its owner and the configuration's admin role. */
public enum Visibility {
    /** Only the owner (and admins). */
    PRIVATE,
    /** Every session, signed in or not. */
    EVERYONE,
    /** Sessions whose user has one of the chart's roles. */
    ROLES;

    public String key() {
        return name().toLowerCase(Locale.ROOT);
    }

    /** Parses a stored or sent value; anything unknown is private, the safe side. */
    public static Visibility parse(String value) {
        if (value == null) {
            return PRIVATE;
        }
        return switch (value.trim().toLowerCase(Locale.ROOT)) {
            case "everyone" -> EVERYONE;
            case "roles" -> ROLES;
            default -> PRIVATE;
        };
    }
}
