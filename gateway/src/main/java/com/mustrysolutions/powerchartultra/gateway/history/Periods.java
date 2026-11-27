package com.mustrysolutions.powerchartultra.gateway.history;

import java.time.DayOfWeek;
import java.time.Instant;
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

    /**
     * The edges of the periods that cover [start, end]: the first at or before the start, the
     * last at or after the end, so bar k is [edges[k], edges[k + 1]). Several units per bar
     * line up on the calendar: every 15 minutes from the full hour, every 3 months from January.
     *
     * @throws IllegalArgumentException with more than {@code max} bars
     */
    public static long[] edges(long start, long end, ZoneId zone, int every, Unit unit, int max) {
        if (every < 1) {
            throw new IllegalArgumentException("A bar covers at least one " + unit.name().toLowerCase(Locale.ROOT) + ".");
        }
        ZonedDateTime t = floor(Instant.ofEpochMilli(start).atZone(zone), every, unit);
        long[] out = new long[16];
        int n = 0;
        while (true) {
            long ms = t.toInstant().toEpochMilli();
            if (n == out.length) {
                out = Arrays.copyOf(out, n * 2);
            }
            out[n++] = ms;
            if (ms >= end && n >= 2) {
                return Arrays.copyOf(out, n);
            }
            // (n edges so far, and more to come: at least n bars.)
            if (n > max) {
                throw new IllegalArgumentException("That is more than " + max
                    + " bars over this range: pick a longer period per bar or a shorter range.");
            }
            t = next(t, every, unit);
        }
    }

    /** The start of the period holding {@code t}. */
    static ZonedDateTime floor(ZonedDateTime t, int every, Unit unit) {
        switch (unit) {
            case MINUTE -> {
                ZonedDateTime m = t.truncatedTo(ChronoUnit.MINUTES);
                // (Counted from midnight, so every 15 minutes falls on :00, :15, :30, :45.)
                int ofDay = m.getHour() * 60 + m.getMinute();
                return m.minusMinutes(ofDay % every);
            }
            case HOUR -> {
                ZonedDateTime h = t.truncatedTo(ChronoUnit.HOURS);
                return h.minusHours(h.getHour() % every);
            }
            case DAY -> {
                ZonedDateTime d = t.toLocalDate().atStartOfDay(t.getZone());
                // (Several days per bar: counted from the first of the month.)
                return d.minusDays((d.getDayOfMonth() - 1) % every);
            }
            case WEEK -> {
                ZonedDateTime w = t.toLocalDate().with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY)).atStartOfDay(t.getZone());
                // (Several weeks per bar: counted from the ISO week number.)
                int week = w.get(java.time.temporal.IsoFields.WEEK_OF_WEEK_BASED_YEAR) - 1;
                return w.minusWeeks(week % every);
            }
            case MONTH -> {
                ZonedDateTime m = t.toLocalDate().withDayOfMonth(1).atStartOfDay(t.getZone());
                return m.minusMonths((m.getMonthValue() - 1) % every);
            }
            default -> throw new IllegalArgumentException("Unknown unit " + unit);
        }
    }

    static ZonedDateTime next(ZonedDateTime t, int every, Unit unit) {
        return switch (unit) {
            // (Minutes and hours on the instant timeline: a day the clocks change has 23 or 25 hours.)
            case MINUTE -> t.plusMinutes(every);
            case HOUR -> t.plusHours(every);
            // (Days, weeks and months on the calendar: midnight to midnight.)
            case DAY -> t.toLocalDate().plusDays(every).atStartOfDay(t.getZone());
            case WEEK -> t.toLocalDate().plusWeeks(every).atStartOfDay(t.getZone());
            case MONTH -> t.toLocalDate().plusMonths(every).atStartOfDay(t.getZone());
        };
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
