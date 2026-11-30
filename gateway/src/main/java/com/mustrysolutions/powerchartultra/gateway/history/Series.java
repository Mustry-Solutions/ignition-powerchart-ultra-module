package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonNull;
import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * Points of one pen, columnar as they go to the browser. Raw series carry each stored
 * value; aggregated series carry one bucket per point with min and max for the band.
 * Quality per point: 0 good, 1 uncertain, 2 bad, 3 a gap (nothing stored there, see {@link Gaps}).
 */
public final class Series {

    public enum Mode { RAW, AGGREGATED }

    public static final int GOOD = 0;
    public static final int UNCERTAIN = 1;
    public static final int BAD = 2;
    /** A point with no value where nothing was stored for longer than the tag stores at most: a break. */
    public static final int GAP = 3;

    private final Mode mode;
    private final List<Long> t = new ArrayList<>();
    private final List<Object> v = new ArrayList<>();
    private final List<Double> min = new ArrayList<>();
    private final List<Double> max = new ArrayList<>();
    private final List<Integer> q = new ArrayList<>();
    private boolean anyNotGood;
    private boolean truncated;
    private boolean reduced;
    /** Time of the last value the historian holds up to the read's end, when known. */
    private Long storedUntil;
    /** Longest time between two stored values that is no gap, in ms; 0 when the tag gives no bound. */
    private long gapAfter;

    public Series(Mode mode) {
        this.mode = mode;
    }

    public Mode mode() {
        return mode;
    }

    public int size() {
        return t.size();
    }

    public long time(int i) {
        return t.get(i);
    }

    public Object value(int i) {
        return v.get(i);
    }

    public int quality(int i) {
        return q.get(i);
    }

    public Double min(int i) {
        return min.get(i);
    }

    public Double max(int i) {
        return max.get(i);
    }

    public void add(long time, Object value, int quality) {
        add(time, value, null, null, quality);
    }

    public void add(long time, Object value, Double lo, Double hi, int quality) {
        t.add(time);
        v.add(value);
        min.add(lo);
        max.add(hi);
        q.add(quality);
        anyNotGood |= quality != GOOD;
    }

    /** Replaces the last point (a slice that keeps only its last change). */
    public void replaceLast(long time, Object value, int quality) {
        int k = t.size() - 1;
        t.set(k, time);
        v.set(k, value);
        q.set(k, quality);
        anyNotGood |= quality != GOOD;
    }

    public boolean truncated() {
        return truncated;
    }

    public void markTruncated() {
        truncated = true;
    }

    /**
     * The last stored value up to the read's end: a browser merging live values keeps those
     * after it (the historian has not returned them yet) and drops those it covers.
     */
    public void storedUntil(Long t) {
        storedUntil = t;
    }

    public Long storedUntil() {
        return storedUntil;
    }

    /**
     * The longest time between two stored values that is still no gap (see {@link Gaps}); the
     * browser keeps it with the pen's data.
     */
    public void gapAfter(long ms) {
        gapAfter = Math.max(0, ms);
    }

    public long gapAfter() {
        return gapAfter;
    }

    /** A discrete pen with more changes than the chart can show, kept per slice. */
    public void markReduced() {
        reduced = true;
    }

    public boolean reduced() {
        return reduced;
    }

    /** Integers JavaScript cannot hold exactly (beyond 2^53) also go as text. */
    static final long EXACT_LIMIT = 1L << 53;

    static String exactText(Object val) {
        if (val instanceof Long l && (l > EXACT_LIMIT || l < -EXACT_LIMIT)) {
            return Long.toString(l);
        }
        if (val instanceof java.math.BigInteger b && b.abs().compareTo(java.math.BigInteger.valueOf(EXACT_LIMIT)) > 0) {
            return b.toString();
        }
        if (val instanceof java.math.BigDecimal d) {
            // Only when a double would lose digits; an ordinary decimal stays a number.
            double x = d.doubleValue();
            return Double.isFinite(x) && java.math.BigDecimal.valueOf(x).compareTo(d) == 0 ? null : d.toPlainString();
        }
        return null;
    }

    /**
     * Most characters of a text value a chart is sent (history and live): a longer one is cut
     * there, with how long it is and a checksum of the whole value after it ({@link #chartText}),
     * so an answer of many long texts stays small and two values that differ only past the cut
     * stay two states in a step lane. An export sends every value whole ({@link Text#WHOLE}).
     */
    public static final int MAX_CHART_TEXT = 256;

    /** How text values go out: cut for a chart, or whole for an export. */
    public enum Text { CHART, WHOLE }

    /**
     * A text value as a chart shows it: itself up to {@link #MAX_CHART_TEXT} characters, else its
     * first ones, then {@code … (n characters, #crc)} with the CRC-32 of its UTF-8 bytes, the same
     * for the same value wherever it is read (history or live), and another for another value.
     */
    static String chartText(String text) {
        if (text.length() <= MAX_CHART_TEXT) {
            return text;
        }
        int end = MAX_CHART_TEXT;
        if (Character.isHighSurrogate(text.charAt(end - 1))) {
            end--;
        }
        java.util.zip.CRC32 crc = new java.util.zip.CRC32();
        crc.update(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        return text.substring(0, end) + "\u2026 (" + text.codePointCount(0, text.length()) + " characters, #"
            + String.format("%08x", crc.getValue()) + ")";
    }

    /** As a chart reads it: long text values cut ({@link #chartText}). */
    public JsonObject toJson() {
        return toJson(Text.CHART);
    }

    public JsonObject toJson(Text texts) {
        JsonObject o = new JsonObject();
        o.addProperty("mode", mode == Mode.RAW ? "raw" : "agg");
        JsonArray ts = new JsonArray();
        JsonArray vs = new JsonArray();
        JsonObject exact = null;
        for (int i = 0; i < t.size(); i++) {
            ts.add(t.get(i));
            Object val = v.get(i);
            String text = mode == Mode.RAW ? exactText(val) : null;
            if (text != null) {
                if (exact == null) {
                    exact = new JsonObject();
                }
                exact.addProperty(Integer.toString(i), text);
            }
            if (val == null) {
                vs.add(JsonNull.INSTANCE);
            } else if (val instanceof Number n) {
                double d = n.doubleValue();
                if (Double.isFinite(d)) {
                    vs.add(n);
                } else {
                    vs.add(JsonNull.INSTANCE);
                }
            } else if (val instanceof Boolean b) {
                vs.add(b ? 1 : 0);
            } else {
                vs.add(texts == Text.WHOLE ? val.toString() : chartText(val.toString()));
            }
        }
        o.add("t", ts);
        o.add("v", vs);
        if (mode == Mode.AGGREGATED) {
            o.add("min", numbers(min));
            o.add("max", numbers(max));
        }
        if (anyNotGood) {
            JsonArray qs = new JsonArray();
            q.forEach(qs::add);
            o.add("q", qs);
        }
        if (exact != null) {
            o.add("exact", exact);
        }
        if (truncated) {
            o.addProperty("truncated", true);
        }
        if (reduced) {
            o.addProperty("reduced", true);
        }
        if (storedUntil != null) {
            o.addProperty("stored", storedUntil);
        }
        if (gapAfter > 0) {
            o.addProperty("gap", gapAfter);
        }
        return o;
    }

    private static JsonArray numbers(List<Double> values) {
        JsonArray a = new JsonArray();
        for (Double d : values) {
            if (d == null || !Double.isFinite(d)) {
                a.add(JsonNull.INSTANCE);
            } else {
                a.add(d);
            }
        }
        return a;
    }
}
