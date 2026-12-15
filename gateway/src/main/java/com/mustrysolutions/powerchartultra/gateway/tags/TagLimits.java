package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * The four limit levels of a tag (HiHi, Hi, Lo, LoLo) from its alarms. Pure.
 *
 * <p>Only enabled alarms with a setpoint count. An <em>Above Setpoint</em> alarm is a high limit,
 * a <em>Below Setpoint</em> alarm a low one, and an <em>Outside Setpoints</em> alarm gives both (its
 * low and its high setpoint). Other modes (Between Setpoints, Equal, Bit, Out of Range,
 * conditions, ...) set no level. Of the high limits, the lowest is Hi and the highest HiHi; of
 * the low ones, the highest is Lo and the lowest LoLo. A tag with one high limit has a Hi,
 * unless that alarm is named as a HiHi ("HiHi", "High High", "HH", ...), and likewise for a low
 * one. Limits between the inner and the outer one are left out.
 */
public final class TagLimits {

    private TagLimits() {}

    /** One alarm of a tag, as read from it: its name, mode (the enum's name), whether enabled, setpoints. */
    public record Alarm(String name, String mode, boolean enabled, Double setpointA, Double setpointB) {}

    /** A level's value and the alarm it comes from. */
    public record Limit(double value, String alarm) {
        JsonObject toJson() {
            JsonObject o = new JsonObject();
            o.addProperty("value", value);
            o.addProperty("alarm", alarm);
            return o;
        }
    }

    /** An alarm named as an outer level: "HiHi", "Hi-Hi", "High High level", "HH" (and "LoLo", "Low Low", "LL"). */
    private static final Pattern HIHI = Pattern.compile("(?i)\\bhi(gh)?[\\s_-]*hi(gh)?|\\bhh\\b");
    private static final Pattern LOLO = Pattern.compile("(?i)\\blo(w)?[\\s_-]*lo(w)?|\\bll\\b");

    /** The levels these alarms give, by "hihi", "hi", "lo", "lolo" (only those set), from the top down. */
    public static Map<String, Limit> fromAlarms(List<Alarm> alarms) {
        List<Limit> highs = new ArrayList<>();
        List<Limit> lows = new ArrayList<>();
        for (Alarm a : alarms) {
            if (!a.enabled() || a.mode() == null) {
                continue;
            }
            Double sa = finite(a.setpointA());
            Double sb = finite(a.setpointB());
            switch (a.mode()) {
                case "AboveValue" -> {
                    if (sa != null) {
                        highs.add(new Limit(sa, a.name()));
                    }
                }
                case "BelowValue" -> {
                    if (sa != null) {
                        lows.add(new Limit(sa, a.name()));
                    }
                }
                case "OutsideValues" -> {
                    if (sa != null && sb != null) {
                        lows.add(new Limit(Math.min(sa, sb), a.name()));
                        highs.add(new Limit(Math.max(sa, sb), a.name()));
                    }
                }
                default -> { }
            }
        }
        Map<String, Limit> out = new LinkedHashMap<>();
        highs.sort(Comparator.comparingDouble(Limit::value));
        lows.sort(Comparator.comparingDouble(Limit::value).reversed());
        place(highs, out, "hi", "hihi", HIHI);
        place(lows, out, "lo", "lolo", LOLO);
        Map<String, Limit> ordered = new LinkedHashMap<>();
        for (String k : new String[] {"hihi", "hi", "lo", "lolo"}) {
            if (out.containsKey(k)) {
                ordered.put(k, out.get(k));
            }
        }
        return ordered;
    }

    /** Inner and outer level from limits sorted from the inside out. */
    private static void place(List<Limit> sorted, Map<String, Limit> out, String inner, String outer, Pattern outerName) {
        if (sorted.isEmpty()) {
            return;
        }
        Limit first = sorted.get(0);
        Limit last = sorted.get(sorted.size() - 1);
        if (sorted.size() == 1 || first.value() == last.value()) {
            out.put(outerName.matcher(first.alarm()).find() ? outer : inner, first);
            return;
        }
        out.put(inner, first);
        out.put(outer, last);
    }

    private static Double finite(Double d) {
        return d != null && Double.isFinite(d) ? d : null;
    }

    /** An alarm mode as read from a tag (the enum, or its text) to the enum's name, such as "AboveValue". */
    public static String modeName(Object mode) {
        if (mode == null) {
            return null;
        }
        if (mode instanceof Enum<?> e) {
            return e.name();
        }
        String s = mode.toString().replace(" ", "").toLowerCase(Locale.ROOT);
        return switch (s) {
            case "abovevalue", "abovesetpoint" -> "AboveValue";
            case "belowvalue", "belowsetpoint" -> "BelowValue";
            case "outsidevalues", "outsidesetpoints" -> "OutsideValues";
            case "betweenvalues", "betweensetpoints" -> "BetweenValues";
            default -> mode.toString();
        };
    }

    /** The levels as the chart reads them: {"hi": {"value": 82, "alarm": "High level"}, ...}. */
    public static JsonObject toJson(Map<String, Limit> limits) {
        JsonObject o = new JsonObject();
        limits.forEach((k, v) -> o.add(k, v.toJson()));
        return o;
    }
}
