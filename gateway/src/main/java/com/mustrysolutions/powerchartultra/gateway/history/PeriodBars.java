package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Arrays;
import java.util.Locale;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.Errors;

/**
 * One bar per period, from the values stored in it: their sum, mean, median, minimum, maximum
 * or count. Fed either value by value (a raw read) or slice by slice (the historian's sum,
 * count, minimum and maximum per slice, each slice inside one period). Only good and
 * uncertain values count; a period with none has no bar, and neither has one with a part left
 * out ({@link #leaveOut}). Pure.
 */
public final class PeriodBars {

    public enum Value {
        SUM, AVERAGE, MEDIAN, MINIMUM, MAXIMUM, COUNT;

        /** Whether it is made of numbers (all but a count): not a value a text tag has. */
        public boolean numeric() {
            return this != COUNT;
        }

        public static Value parse(String s) {
            return switch (s.trim().toLowerCase(Locale.ROOT)) {
                case "sum" -> SUM;
                case "avg", "average", "mean" -> AVERAGE;
                case "median" -> MEDIAN;
                case "min", "minimum" -> MINIMUM;
                case "max", "maximum" -> MAXIMUM;
                case "count" -> COUNT;
                default -> throw new Errors.Invalid("Unknown bar value: " + s);
            };
        }
    }

    /** Most values a median keeps in memory for one read. */
    public static final long MEDIAN_LIMIT = 2_000_000;

    private final long[] edges;
    private final Value value;
    private final double[] sum;
    private final long[] count;
    private final double[] lo;
    private final double[] hi;
    private final double[][] values;
    private final int[] filled;
    /** The historian's own mean of a period read as one slice (NaN: none, see {@link #addMean}). */
    private final double[] mean;
    /** Periods with a part whose values could not be added: no bar for them, not a part of one. */
    private final boolean[] partial;
    private long kept;
    public PeriodBars(long[] edges, Value value) {
        if (edges.length < 2) {
            throw new Errors.Invalid("A bar needs a start and an end.");
        }
        this.edges = edges;
        this.value = value;
        int n = edges.length - 1;
        this.sum = new double[n];
        this.count = new long[n];
        this.lo = new double[n];
        this.hi = new double[n];
        Arrays.fill(lo, Double.POSITIVE_INFINITY);
        Arrays.fill(hi, Double.NEGATIVE_INFINITY);
        this.values = value == Value.MEDIAN ? new double[n][] : null;
        this.filled = value == Value.MEDIAN ? new int[n] : null;
        this.partial = new boolean[n];
        this.mean = new double[n];
        Arrays.fill(mean, Double.NaN);
    }

    public Value value() {
        return value;
    }

    /** The bar a time falls in, or -1 outside every period. */
    int barOf(long t) {
        if (t < edges[0] || t >= edges[edges.length - 1]) {
            return -1;
        }
        int k = Arrays.binarySearch(edges, t);
        return k >= 0 ? k : -k - 2;
    }

    /**
     * One stored value; bad ones do not count. Text counts only in a count of values (a count needs
     * no number); the other values take numbers and booleans (1 and 0) only.
     */
    public void add(long t, Object v, int quality) {
        if (quality == Series.BAD) {
            return;
        }
        double d;
        if (v instanceof Number n) {
            d = n.doubleValue();
        } else if (v instanceof Boolean b) {
            d = b ? 1 : 0;
        } else {
            if (value == Value.COUNT && v != null) {
                int k = barOf(t);
                if (k >= 0) {
                    count[k]++;
                }
            }
            return;
        }
        if (!Double.isFinite(d)) {
            return;
        }
        int k = barOf(t);
        if (k < 0) {
            return;
        }
        sum[k] += d;
        count[k]++;
        lo[k] = Math.min(lo[k], d);
        hi[k] = Math.max(hi[k], d);
        if (values != null) {
            // (The read stops keeping at the limit first, counting every row: see BarReader.)
            if (++kept > MEDIAN_LIMIT) {
                throw new Errors.Invalid("A median reads every stored value, and this range holds more than "
                    + MEDIAN_LIMIT + ": pick a shorter range or another value per bar.");
            }
            double[] a = values[k];
            if (a == null) {
                a = values[k] = new double[16];
            } else if (filled[k] == a.length) {
                a = values[k] = Arrays.copyOf(a, a.length * 2);
            }
            a[filled[k]++] = d;
        }
    }

    /** The historian's sum, count, minimum and maximum of one slice that starts at {@code t}. */
    public void addSlice(long t, double s, long n, double min, double max) {
        if (values != null) {
            throw new IllegalStateException("A median cannot be made from slices.");
        }
        int k = barOf(t);
        if (k < 0 || n <= 0) {
            return;
        }
        if (!Double.isNaN(mean[k])) {
            partial[k] = true;
            return;
        }
        sum[k] += s;
        count[k] += n;
        if (Double.isFinite(min)) {
            lo[k] = Math.min(lo[k], min);
        }
        if (Double.isFinite(max)) {
            hi[k] = Math.max(hi[k], max);
        }
    }

    /** Whether the slice of {@code length} from {@code t} is a whole period, no more and no less. */
    boolean isPeriod(long t, long length) {
        int k = barOf(t);
        return k >= 0 && edges[k] == t && edges[k + 1] - t == length;
    }

    /**
     * The historian's own mean of a whole period (see {@link #isPeriod}), with how many values it
     * counted there and their minimum and maximum: the period's average, never combined with
     * another part (a second part leaves the period out).
     */
    public void addMean(long t, double m, long n, double min, double max) {
        int k = barOf(t);
        if (k < 0 || n <= 0) {
            return;
        }
        if (count[k] > 0 || !Double.isNaN(mean[k])) {
            partial[k] = true;
            return;
        }
        mean[k] = m;
        count[k] = n;
        if (Double.isFinite(min)) {
            lo[k] = min;
        }
        if (Double.isFinite(max)) {
            hi[k] = max;
        }
    }

    /**
     * The period that holds {@code t} has values that cannot be added (a slice the historian gives
     * no usable aggregate for): it gets no bar, rather than the sum of the rest of it.
     */
    public void leaveOut(long t) {
        int k = barOf(t);
        if (k >= 0) {
            partial[k] = true;
        }
    }

    /** The bar's value, or null when nothing was stored in its period (or a part of it was left out). */
    Double barValue(int k) {
        if (count[k] == 0 || partial[k]) {
            return null;
        }
        double v = switch (value) {
            case SUM -> sum[k];
            case AVERAGE -> Double.isNaN(mean[k]) ? sum[k] / count[k] : mean[k];
            case MINIMUM -> lo[k];
            case MAXIMUM -> hi[k];
            case COUNT -> (double) count[k];
            case MEDIAN -> median(values[k], filled[k]);
        };
        // (No bar rather than an endless one: slices without a minimum or maximum added none.)
        return Double.isFinite(v) ? v : null;
    }

    static double median(double[] a, int n) {
        double[] s = Arrays.copyOf(a, n);
        Arrays.sort(s);
        return n % 2 == 1 ? s[n / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
    }

    /** How many periods have a bar. */
    public int shown() {
        int n = 0;
        for (int k = 0; k < count.length; k++) {
            if (barValue(k) != null) {
                n++;
            }
        }
        return n;
    }

    /**
     * As the browser reads a series: a point at each bar's start, with the end of its period
     * ({@code ends}) and how many values made it ({@code counts}). Periods without values are left
     * out; when some were left out for a part that could not be added, the answer says so
     * ({@code incomplete}).
     */
    public JsonObject toJson() {
        JsonArray ts = new JsonArray();
        JsonArray vs = new JsonArray();
        JsonArray ends = new JsonArray();
        JsonArray counts = new JsonArray();
        for (int k = 0; k < count.length; k++) {
            Double v = barValue(k);
            if (v == null) {
                continue;
            }
            ts.add(edges[k]);
            vs.add(v);
            ends.add(edges[k + 1]);
            counts.add(count[k]);
        }
        JsonObject o = new JsonObject();
        o.addProperty("mode", "raw");
        o.add("t", ts);
        o.add("v", vs);
        o.add("ends", ends);
        o.add("counts", counts);
        o.addProperty("barValue", value.name().toLowerCase(Locale.ROOT));
        for (boolean p : partial) {
            if (p) {
                o.addProperty("incomplete", true);
                break;
            }
        }
        return o;
    }
}
