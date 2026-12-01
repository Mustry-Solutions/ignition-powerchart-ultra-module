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

import com.mustrysolutions.powerchartultra.gateway.Errors;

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
 *       October; every 2 weeks on the same Mondays in every year. They are counted on the dates,
 *       each period's start date the one before it plus whole periods, and only then made an
 *       instant (the start of that date in the zone): a date the zone skipped (Pacific/Apia, 30
 *       December 2011) starts its period when the next day starts and moves no later one.</li>
 * </ul>
 */
public final class Periods {

    public enum Unit {
        MINUTE, HOUR, DAY, WEEK, MONTH;

        public static Unit parse(String s) {
            try {
                return valueOf(s.trim().toUpperCase(Locale.ROOT));
            } catch (IllegalArgumentException e) {
                throw new Errors.Invalid("Unknown bar period: " + s);
            }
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
            throw new Errors.Invalid("A bar covers at least one " + name + ".");
        }
        if (every > maxEvery(unit)) {
            throw new Errors.Invalid("A bar covers at most " + maxEvery(unit) + " " + name + "s"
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
        boolean calendar = unit == Unit.DAY || unit == Unit.WEEK || unit == Unit.MONTH;
        LocalDate date = calendar ? floorDate(Instant.ofEpochMilli(start).atZone(zone).toLocalDate(), every, unit)
            : null;
        long t = calendar ? startOf(date, zone) : floor(start, zone, every, unit);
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
                throw new Errors.Invalid("That is more than " + max
                    + " bars over this range: pick a longer period per bar or a shorter range.");
            }
            if (calendar) {
                date = nextDate(date, every, unit);
                t = startOf(date, zone);
            } else {
                t = next(t, zone, every, unit);
            }
        }
    }

    /** The instant {@code date} starts in {@code zone} (a date it skipped: when the next one starts). */
    private static long startOf(LocalDate date, ZoneId zone) {
        return date.atStartOfDay(zone).toInstant().toEpochMilli();
    }

    /** The first date of the period of days, weeks or months that holds {@code day}. */
    static LocalDate floorDate(LocalDate day, int every, Unit unit) {
        return switch (unit) {
            case DAY -> day.minusDays(Math.floorMod(day.toEpochDay(), every));
            case WEEK -> {
                LocalDate monday = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
                yield monday.minusWeeks(Math.floorMod(ChronoUnit.WEEKS.between(FIRST_MONDAY, monday), every));
            }
            case MONTH -> {
                LocalDate first = day.withDayOfMonth(1);
                yield first.minusMonths(Math.floorMod((first.getYear() - 1970L) * 12 + first.getMonthValue() - 1,
                    every));
            }
            default -> throw new Errors.Invalid("Not a unit of the calendar: " + unit);
        };
    }

    /** The first date of the period after the one that starts on {@code date}. */
    static LocalDate nextDate(LocalDate date, int every, Unit unit) {
        return switch (unit) {
            case DAY -> date.plusDays(every);
            case WEEK -> date.plusWeeks(every);
            case MONTH -> date.plusMonths(every);
            default -> throw new Errors.Invalid("Not a unit of the calendar: " + unit);
        };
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
            case DAY, WEEK, MONTH -> {
                return startOf(floorDate(day, every, unit), zone);
            }
            default -> throw new Errors.Invalid("Unknown unit " + unit);
        }
    }

    /**
     * The start of the period of minutes or hours after the one that starts at {@code t} (days,
     * weeks and months go by their dates, {@link #nextDate}).
     */
    private static long next(long t, ZoneId zone, int every, Unit unit) {
        LocalDate day = Instant.ofEpochMilli(t).atZone(zone).toLocalDate();
        return Math.min(t + periodMillis(every, unit), startOf(day.plusDays(1), zone));
    }

    private static long periodMillis(int every, Unit unit) {
        return every * (unit == Unit.MINUTE ? 60_000L : 3_600_000L);
    }

    /**
     * The widest slice that fits every period exactly, so each slice lies inside one bar: the
     * greatest common divisor of the periods' lengths (50-minute bars over a day, whose last bar
     * is 40 minutes, give 10-minute slices; days on the days the clocks change, an hour), cut down
     * to at most {@code maxSlice}. 0 when no such slice keeps the whole read to {@code maxSlices}
     * slices (then the bars are made from the stored values).
     */
    public static long commonSlice(long[] edges, long maxSlice, long maxSlices) {
        long g = 0;
        for (int k = 1; k < edges.length; k++) {
            g = gcd(g, edges[k] - edges[0]);
        }
        if (g <= 0) {
            return 0;
        }
        long slice = g;
        if (slice > maxSlice) {
            // (The largest divisor of g no wider than maxSlice; g is whole minutes, so one is
            // found quickly.)
            slice = 0;
            for (long k = (g + maxSlice - 1) / maxSlice; k <= g && k < 10_000_000; k++) {
                if (g % k == 0) {
                    slice = g / k;
                    break;
                }
            }
        }
        if (slice <= 0 || (edges[edges.length - 1] - edges[0]) / slice > maxSlices) {
            return 0;
        }
        return slice;
    }

    static long gcd(long a, long b) {
        while (b != 0) {
            long t = a % b;
            a = b;
            b = t;
        }
        return Math.abs(a);
    }
}
