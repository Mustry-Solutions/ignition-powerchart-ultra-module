package com.mustrysolutions.powerchartultra.gateway.charts;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonParser;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;

/**
 * A saved chart's tags: what a chart may carry and how they are stored. Pure.
 *
 * <p>Tags replace folders. A chart stored before tags (its {@code tags} column NULL) reads its folder
 * path, as written, as its one tag ({@link #of}), so nothing is lost and no row is migrated; a chart
 * saved again writes its tags and leaves its folder as it was. A tag is trimmed, its runs of white
 * space (any Unicode white space, a no-break space too) made one space, without a comma (a comma separates tags where they are typed, and the
 * configuration's tags have none, {@code ChartConfiguration.validate}), 1 to {@link #MAX_TAG} characters (and at most {@link ChartService#MAX_TEXT_BYTES}
 * UTF-8 bytes, as a title), at most {@link #MAX_TAGS} on a chart; two tags that differ only in case
 * are one, the first spelling kept, and a tag the configuration offers takes the configuration's
 * spelling ({@link Policy}). A tag the chart carries already (one read from its folder, longer than
 * a tag may be now, or one the configuration no longer offers) may stay on it as it is.
 */
public final class ChartTags {

    /** Most tags on one chart. */
    public static final int MAX_TAGS = 10;
    /** Longest tag, in characters. */
    public static final int MAX_TAG = 40;
    /** Most tags a configuration offers. */
    public static final int MAX_OFFERED = 200;
    /** Most tags a request may name, before any is looked at: a few times {@link #MAX_TAGS}. */
    public static final int MAX_ASKED = 4 * MAX_TAGS;
    /** Too many tags asked, refused before any is looked at. */
    static final String TOO_MANY = "A chart has at most " + MAX_TAGS + " tags.";

    /**
     * White space as a tag is cleaned on the gateway and in the browser alike ({@code tagInput.ts}): every
     * Unicode white space (a no-break space too) and the byte order mark.
     */
    private static final java.util.regex.Pattern SPACE = java.util.regex.Pattern.compile("[\\p{IsWhite_Space}\\uFEFF]+");

    private ChartTags() {
    }

    /**
     * The tags a configuration offers everyone (listed first), and whether users may make tags of
     * their own: when not, a chart carries only those (and the tags it carries already).
     */
    public record Policy(List<String> offered, boolean usersCreate) {
        /** No tags offered, users make their own. */
        public static final Policy OPEN = new Policy(List.of(), true);

        public Policy {
            List<String> out = new ArrayList<>();
            Map<String, String> seen = new LinkedHashMap<>();
            for (String t : offered == null ? List.<String>of() : offered) {
                String s = squeeze(t);
                if (!s.isEmpty() && seen.putIfAbsent(key(s), s) == null && out.size() < MAX_OFFERED) {
                    out.add(s);
                }
            }
            offered = List.copyOf(out);
        }

        /** The configuration's spelling of this tag, null when it does not offer it. */
        public String offeredAs(String tag) {
            String k = key(tag);
            for (String o : offered) {
                if (key(o).equals(k)) {
                    return o;
                }
            }
            return null;
        }

        /** Its offered tags by their key, for many lookups. */
        Map<String, String> byKey() {
            Map<String, String> out = new java.util.HashMap<>();
            offered.forEach(o -> out.putIfAbsent(key(o), o));
            return out;
        }
    }

    /**
     * The tags of a stored chart: its {@code tags} column read as a JSON array of text; NULL (a
     * chart saved before tags) its folder path as its one tag, none for no folder. A column that
     * cannot be read holds none.
     */
    public static List<String> of(String json, String folder) {
        if (json == null) {
            return fromFolder(folder);
        }
        List<String> out = new ArrayList<>();
        try {
            JsonElement e = JsonParser.parseString(json);
            if (e.isJsonArray()) {
                for (JsonElement t : e.getAsJsonArray()) {
                    if (t.isJsonPrimitive()) {
                        String s = squeeze(t.getAsString());
                        if (!s.isEmpty() && out.stream().noneMatch(o -> key(o).equals(key(s)))) {
                            out.add(s);
                        }
                    }
                }
            }
        } catch (RuntimeException ignored) {
            // A damaged column holds no tags; the chart itself still opens.
        }
        return List.copyOf(out);
    }

    /** A folder path as the one tag of a chart from before tags (none for none), as written. */
    public static List<String> fromFolder(String folder) {
        String f = folder == null ? "" : folder.strip();
        return f.isEmpty() ? List.of() : List.of(f);
    }

    /** The tags as their column stores them: a JSON array. */
    public static String json(List<String> tags) {
        JsonArray a = new JsonArray();
        tags.forEach(a::add);
        return a.toString();
    }

    /**
     * The tags a user asked for as a chart stores them under {@code policy}: each trimmed, the
     * empty ones left out, two that differ only in case one (the first kept), a tag the
     * configuration offers in its spelling. {@code already} holds the tags the chart carries now
     * (none for a new chart): those may stay whatever the policy and length. Refused with why: more
     * than {@link #MAX_TAGS}, a tag too long or with a comma, or (users may not make tags) a tag the configuration
     * does not offer.
     */
    public static List<String> clean(List<String> asked, Policy policy, List<String> already) throws ChartException {
        Policy p = policy == null ? Policy.OPEN : policy;
        if (asked != null && asked.size() > MAX_ASKED) {
            throw new ChartException(Code.INVALID, TOO_MANY);
        }
        Map<String, String> offeredByKey = p.byKey();
        List<String> out = new ArrayList<>();
        java.util.Set<String> keys = new java.util.HashSet<>();
        for (String t : asked == null ? List.<String>of() : asked) {
            String s = squeeze(t);
            if (s.isEmpty() || keys.contains(key(s))) {
                continue;
            }
            String offered = offeredByKey.get(key(s));
            String kept = carried(already, s);
            String tag = offered != null ? offered : kept != null ? kept : s;
            if (offered == null && kept == null) {
                if (!p.usersCreate()) {
                    throw new ChartException(Code.FORBIDDEN, "Only the tags this configuration offers can be used here: \""
                        + s + "\" is not one of them.");
                }
                if (s.indexOf(',') >= 0) {
                    throw new ChartException(Code.INVALID, "The tag \"" + s.substring(0, Math.min(s.length(), MAX_TAG))
                        + "\" has a comma: a tag has none, since a comma separates tags where they are typed.");
                }
                if (s.length() > MAX_TAG || s.getBytes(StandardCharsets.UTF_8).length > ChartService.MAX_TEXT_BYTES) {
                    throw new ChartException(Code.INVALID, "The tag \"" + s.substring(0, Math.min(s.length(), MAX_TAG))
                        + "…\" is too long: a tag has at most " + MAX_TAG + " characters.");
                }
            }
            keys.add(key(tag));
            out.add(tag);
        }
        if (out.size() > MAX_TAGS) {
            throw new ChartException(Code.INVALID, "A chart has at most " + MAX_TAGS + " tags.");
        }
        return List.copyOf(out);
    }

    /** The chart's own spelling of a tag it carries, null when it does not carry it. */
    private static String carried(List<String> already, String tag) {
        if (already != null) {
            for (String a : already) {
                if (key(a).equals(key(tag))) {
                    return a;
                }
            }
        }
        return null;
    }

    /** With each run of white space (any Unicode white space, {@link #SPACE}) one space, and none at either end. */
    public static String squeeze(String t) {
        return t == null ? "" : SPACE.matcher(t).replaceAll(" ").strip();
    }

    /** The tag as tags are compared: ignoring case. */
    static String key(String tag) {
        return squeeze(tag).toLowerCase(Locale.ROOT);
    }
}
