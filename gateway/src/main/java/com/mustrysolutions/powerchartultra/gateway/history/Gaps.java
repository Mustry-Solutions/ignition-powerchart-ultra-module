package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.Locale;

/**
 * Where a pen has no data: a time longer than its tag stores at most without a value stored.
 * Pure.
 *
 * <p>A value that does not change is not stored again (Ignition stores a change, beyond the
 * deadband), so a long time without stored values is normally the value holding, and no
 * historian tells it from a time nothing was stored (the gateway was down): the Core historian
 * answers both with a count of 0 and a share of good of 1. Only the tag's own history settings
 * say how often it must store, whatever historian keeps it:
 *
 * <ul>
 *   <li>Max Time Between Samples ({@code historyMaxAge}, {@code historyMaxAgeUnits}): a value
 *       at least that often, also when it does not change;</li>
 *   <li>sample mode Periodic with a historical deadband of 0: every sample at its rate
 *       ({@code historySampleRate}, {@code historySampleRateUnits}), also an unchanged one. With
 *       a deadband (the default, 0.01) an unchanged value is not stored, so the rate is no bound.</li>
 * </ul>
 *
 * <p>The bound is never less than the minimum time between samples ({@code historyTimeDeadband}).
 * A gap is more than twice the bound (at least the bound and 10 seconds): a value is held that
 * long at most, then the line breaks until the next stored value. A tag with neither setting (on
 * change, or a deadband) has no gaps from this rule: its flat stretches are values holding.
 */
public final class Gaps {

    private Gaps() {}

    /** Time after the range's last stored value that store and forward may still be catching up. */
    static final long TRAILING_GRACE_MS = 60_000;

    /** How often the tag stores at most, in ms, from its history settings; 0 when they give no bound. */
    public static long bound(Object sampleMode, Object rate, Object rateUnits, Object deadband, Object maxAge,
            Object maxAgeUnits, Object timeDeadband, Object timeDeadbandUnits) {
        long b = 0;
        if (sampleMode != null && "periodic".equalsIgnoreCase(sampleMode.toString().trim())
                && deadband instanceof Number d && d.doubleValue() == 0) {
            b = millis(rate, rateUnits);
        }
        long m = millis(maxAge, maxAgeUnits);
        if (m > 0) {
            b = b > 0 ? Math.min(b, m) : m;
        }
        if (b <= 0) {
            return 0;
        }
        return Math.max(b, millis(timeDeadband, timeDeadbandUnits));
    }

    /** The longest time between two stored values that is still no gap, for a bound; 0 for none. */
    public static long gapAfter(long bound) {
        return bound <= 0 ? 0 : Math.max(2 * bound, bound + 10_000);
    }

    /** An amount of Ignition time units (MS, SEC, MIN, HOUR, DAY, WEEK) in ms; 0 when not one. */
    static long millis(Object amount, Object units) {
        if (!(amount instanceof Number n) || !(n.doubleValue() > 0) || units == null) {
            return 0;
        }
        long unit = switch (units.toString().trim().toUpperCase(Locale.ROOT)) {
            case "MS", "MILLISECONDS", "MILLISECOND" -> 1L;
            case "SEC", "SECONDS", "SECOND", "S" -> 1_000L;
            case "MIN", "MINUTES", "MINUTE" -> 60_000L;
            case "HOUR", "HOURS", "HR", "H" -> 3_600_000L;
            case "DAY", "DAYS", "D" -> 86_400_000L;
            case "WEEK", "WEEKS" -> 7 * 86_400_000L;
            default -> 0L;
        };
        double ms = n.doubleValue() * unit;
        return ms >= Long.MAX_VALUE / 4 ? Long.MAX_VALUE / 4 : Math.round(ms);
    }

    /**
     * The series with a gap point (no value, quality {@link Series#GAP}) wherever two points are
     * further apart than {@code gapAfter} plus {@code slack}, at {@code gapAfter} (plus the slack)
     * after the first, and after the last when nothing was stored for that long before the read's
     * end. {@code slack} is how far a point may lie from its stored values: 0 for raw data, about a
     * slice for aggregated data (a slice's point stands for values anywhere in it), so empty slices
     * become a gap only when they are surely longer than the bound. A bad point is a break already.
     *
     * @param end      the end of the read (never past now)
     * @param lastStored time of the last value stored up to the end, or null when not known
     */
    public static Series mark(Series in, long gapAfter, long slack, long end, Long lastStored) {
        return mark(in, gapAfter, slack, end, lastStored, true);
    }

    /**
     * As {@link #mark(Series, long, long, long, Long)}; without {@code between} only the gap after
     * the last value is looked for (a discrete pen reduced to its changes had its gaps found from
     * every stored value already, see {@link Buckets}).
     */
    public static Series mark(Series in, long gapAfter, long slack, long end, Long lastStored, boolean between) {
        if (gapAfter <= 0 || in.size() == 0) {
            in.gapAfter(gapAfter);
            return in;
        }
        Series out = new Series(in.mode());
        long last = Long.MIN_VALUE;
        for (int i = 0; i < in.size(); i++) {
            long t = in.time(i);
            if (between && i > 0 && t - in.time(i - 1) > gapAfter + slack && holds(in, i - 1)) {
                out.add(in.time(i - 1) + slack + gapAfter, null, null, null, Series.GAP);
            }
            out.add(t, in.value(i), in.min(i), in.max(i), in.quality(i));
            if (t <= end) {
                last = Math.max(last, t);
            }
        }
        // Nothing stored since well before the end (with a minute for store and forward), and the
        // last value no break already: the line stops a gap's length after it.
        long stored = Math.max(last, lastStored == null ? Long.MIN_VALUE : lastStored);
        int k = in.size() - 1;
        if (stored != Long.MIN_VALUE && end - stored > gapAfter + slack + TRAILING_GRACE_MS && holds(in, k)
                && in.time(k) <= end) {
            out.add(Math.max(stored + slack + gapAfter, in.time(k) + 1), null, null, null, Series.GAP);
        }
        if (in.truncated()) {
            out.markTruncated();
        }
        if (in.reduced()) {
            out.markReduced();
        }
        out.storedUntil(in.storedUntil());
        out.gapAfter(gapAfter);
        return out;
    }

    /** Whether the point is a value held on (not a break: bad, no value, or a gap). */
    private static boolean holds(Series s, int i) {
        return s.value(i) != null && s.quality(i) != Series.BAD && s.quality(i) != Series.GAP;
    }
}
