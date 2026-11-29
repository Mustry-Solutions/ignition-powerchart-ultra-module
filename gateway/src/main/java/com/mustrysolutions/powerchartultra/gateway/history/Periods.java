package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.DayOfWeek;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.temporal.ChronoUnit;
import java.time.temporal.TemporalAdjusters;
import java.util.Arrays;
import java.util.Locale;

/**
 * The periods of a bar chart: one bar per so many minutes, hours, days, weeks or months, on
 * the clock and calendar of the chart's time zone (a day from midnight to midnight, also on
 * the days the clocks change; a week from Monday; a month from the first). Pure.
 *
 * <p>Where the periods fall is one fixed rule of time, never of the range read, so two reads
 * that overlap agree on every bar they share (a pan never changes what a finished bar holds):
 *
 * <ul>
 *   <li>Minutes and hours start again at every midnight: a day is cut into periods from its
 *       midnight on, on the instant timeline (a day the clocks change has 23 or 25 hours, so 23
 *       or 25 hourly bars), and a period that does not divide the day ends short at the next
 *       midnight. A bar is at most a day ({@link #maxEvery}).</li>
 *   <li>Days, weeks and months are counted on the calendar from a fixed start (1 January 1970,
 *       its first Monday, January 1970): every 3 months falls on January, April, July and
 *       October; every 2 weeks on the same Mondays in every year.</li>
 * </ul>
 */
public final class Periods {

    public enum Unit {
        MINUTE, HOUR, DAY, WEEK, MONTH;

        public static Unit parse(String s) {
            return valueOf(s.trim().toUpperCase(Locale.ROOT));
        }
    }

    private Periods() {
    }

    /** The first Monday of 1970, which weeks are counted from. */
    private static final LocalDate FIRST_MONDAY = LocalDate.of(1970, 1, 5);

    /**
     * The most units one bar may cover: a day of minutes or hours (they start again at
     * midnight), and as many days, weeks or months as the pen editor offers.
     */
    public static int maxEvery(Unit unit) {
        return switch (unit) {
            case MINUTE -> 1440;
            case HOUR -> 24;
            case DAY, WEEK, MONTH -> 999;
        };
    }

    /** Checks a period a request asks for: at least one unit, at most {@link #maxEvery}. */
    public static void requireEvery(int every, Unit unit) {
        String name = unit.name().toLowerCase(Locale.ROOT);
        if (every < 1) {
            throw new IllegalArgumentException("A bar covers at least one " + name + ".");
        }
        if (every > maxEvery(unit)) {
            throw new IllegalArgumentException("A bar covers at most " + maxEvery(unit) + " " + name + "s"
                + (unit == Unit.MINUTE || unit == Unit.HOUR ? ": pick days for a longer bar." : "."));
        }
    }

    /**
     * The edges of the periods that cover [start, end]: the first at or before the start, the
     * last at or after the end, so bar k is [edges[k], edges[k + 1]).
     *
     * @throws IllegalArgumentException with more than {@code max} bars, or a period out of bounds
     */
    public static long[] edges(long start, long end, ZoneId zone, int every, Unit unit, int max) {
        requireEvery(every, unit);
        long t = floor(start, zone, every, unit);
        long[] out = new long[16];
        int n = 0;
        while (true) {
            if (n == out.length) {
                out = Arrays.copyOf(out, n * 2);
            }
            out[n++] = t;
            if (t >= end && n >= 2) {
                return Arrays.copyOf(out, n);
            }
            // (n edges so far, and more to come: at least n bars.)
            if (n > max) {
                throw new IllegalArgumentException("That is more than " + max
                    + " bars over this range: pick a longer period per bar or a shorter range.");
            }
            t = next(t, zone, every, unit);
        }
    }

    /** The start of the period holding {@code t}. */
    static long floor(long t, ZoneId zone, int every, Unit unit) {
        ZonedDateTime at = Instant.ofEpochMilli(t).atZone(zone);
        LocalDate day = at.toLocalDate();
        switch (unit) {
            case MINUTE, HOUR -> {
                long midnight = day.atStartOfDay(zone).toInstant().toEpochMilli();
                long p = periodMillis(every, unit);
                return midnight + (t - midnight) / p * p;
            }
            case DAY -> {
                long d = day.toEpochDay();
                return day.minusDays(Math.floorMod(d, every)).atStartOfDay(zone).toInstant().toEpochMilli();
            }
            case WEEK -> {
                LocalDate monday = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
                long w = ChronoUnit.WEEKS.between(FIRST_MONDAY, monday);
                return monday.minusWeeks(Math.floorMod(w, every)).atStartOfDay(zone).toInstant().toEpochMilli();
            }
            case MONTH -> {
                LocalDate first = day.withDayOfMonth(1);
                long m = (first.getYear() - 1970L) * 12 + first.getMonthValue() - 1;
                return first.minusMonths(Math.floorMod(m, every)).atStartOfDay(zone).toInstant().toEpochMilli();
            }
            default -> throw new IllegalArgumentException("Unknown unit " + unit);
        }
    }

    /** The start of the period after the one that starts at {@code t}. */
    static long next(long t, ZoneId zone, int every, Unit unit) {
        LocalDate day = Instant.ofEpochMilli(t).atZone(zone).toLocalDate();
        return switch (unit) {
            case MINUTE, HOUR -> Math.min(t + periodMillis(every, unit),
                day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli());
            case DAY -> day.plusDays(every).atStartOfDay(zone).toInstant().toEpochMilli();
            case WEEK -> day.plusWeeks(every).atStartOfDay(zone).toInstant().toEpochMilli();
            case MONTH -> day.plusMonths(every).atStartOfDay(zone).toInstant().toEpochMilli();
        };
    }

    private static long periodMillis(int every, Unit unit) {
        return every * (unit == Unit.MINUTE ? 60_000L : 3_600_000L);
    }

    /** Whether all periods are equally long (then the historian can make one slice per bar). */
    public static boolean uniform(long[] edges) {
        for (int k = 2; k < edges.length; k++) {
            if (edges[k] - edges[k - 1] != edges[1] - edges[0]) {
                return false;
            }
        }
        return true;
    }

    /**
     * The width of slices that fit every period exactly, for periods that are not equally long:
     * an hour where the zone's offsets are whole hours, else a quarter of an hour.
     */
    public static long commonSlice(long[] edges, ZoneId zone) {
        for (long e : edges) {
            int offset = zone.getRules().getOffset(Instant.ofEpochMilli(e)).getTotalSeconds();
            if (offset % 3600 != 0) {
                return 15 * 60_000L;
            }
        }
        return 3_600_000L;
    }
}
