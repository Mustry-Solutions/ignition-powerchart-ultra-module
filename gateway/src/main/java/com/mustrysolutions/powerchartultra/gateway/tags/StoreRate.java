package com.mustrysolutions.powerchartultra.gateway.tags;

import java.util.Locale;

/**
 * How often a tag stores a value at most, from its own history settings (Max Time Between Samples,
 * or sample mode Periodic with a historical deadband of 0), and the longest time between two stored
 * values that is still no gap. Pure; how a gap is marked in a series is
 * {@code history.Gaps}' part.
 */
public final class StoreRate {

    private StoreRate() {}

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
}
