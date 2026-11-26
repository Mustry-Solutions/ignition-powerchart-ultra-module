package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.regex.Pattern;

/**
 * The table prefix of a configuration. It goes into SQL as part of a table name, so it is
 * checked against a strict pattern (a letter, then letters, digits and underscores) and
 * never quoted or escaped: anything else is refused before any SQL is built.
 */
public final class TablePrefix {

    /** Longest prefix: with the longest table name it stays within Oracle's 30 characters. */
    public static final int MAX_LENGTH = 20;

    public static final String DEFAULT = "pcu_";

    /** What a prefix must match (also checked by the gateway page's form). */
    public static final String PATTERN = "^[A-Za-z][A-Za-z0-9_]{0," + (MAX_LENGTH - 1) + "}$";

    private static final Pattern VALID = Pattern.compile(PATTERN);

    private TablePrefix() {
    }

    public static boolean isValid(String prefix) {
        return prefix != null && VALID.matcher(prefix).matches();
    }

    /** The prefix, or an {@link IllegalArgumentException} saying what is wrong with it. */
    public static String require(String prefix) {
        if (!isValid(prefix)) {
            throw new IllegalArgumentException("Table prefix must start with a letter and contain only letters, "
                + "digits and underscores, at most " + MAX_LENGTH + " characters: '" + prefix + "'");
        }
        return prefix;
    }
}
