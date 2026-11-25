package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.List;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonNull;
import com.inductiveautomation.ignition.common.gson.JsonObject;

/**
 * Points of one pen, columnar as they go to the browser. Raw series carry each stored
 * value; aggregated series carry one bucket per point with min and max for the band.
 * Quality per point: 0 good, 1 uncertain, 2 bad.
 */
public final class Series {

    public enum Mode { RAW, AGGREGATED }

    public static final int GOOD = 0;
    public static final int UNCERTAIN = 1;
    public static final int BAD = 2;

    private final Mode mode;
    private final List<Long> t = new ArrayList<>();
    private final List<Object> v = new ArrayList<>();
    private final List<Double> min = new ArrayList<>();
    private final List<Double> max = new ArrayList<>();
    private final List<Integer> q = new ArrayList<>();
    private boolean anyNotGood;
    private boolean truncated;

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

    public JsonObject toJson() {
        JsonObject o = new JsonObject();
        o.addProperty("mode", mode == Mode.RAW ? "raw" : "agg");
        JsonArray ts = new JsonArray();
        JsonArray vs = new JsonArray();
        for (int i = 0; i < t.size(); i++) {
            ts.add(t.get(i));
            Object val = v.get(i);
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
                vs.add(val.toString());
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
        if (truncated) {
            o.addProperty("truncated", true);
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
