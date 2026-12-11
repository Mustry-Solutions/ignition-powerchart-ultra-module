package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * How often saved charts are opened: counts only, never who. An open is a saved chart opened to be
 * shown ({@code charts.open} with {@code shown}, the chart a view's {@code chartId} asks for too)
 * whose answer went out, counted once per person, chart and minute ({@link ChartViews}) in a row per
 * chart, UTC day and viewer ({@link StoreSchema#VIEW_COLUMNS}). Pure: the days and weeks they are
 * counted in, and from when a chart nobody opens is unused ({@link #unusedSince}).
 */
public final class ChartUsage {

    /** A day in milliseconds. */
    static final long DAY_MS = 86_400_000L;
    /** How long a day's opens are kept: past it they are pruned. */
    public static final int KEEP_DAYS = 400;
    /** The days the chart list's counts are over ({@code opens30}, {@code viewers30}). */
    public static final int RECENT_DAYS = 30;
    /** The weeks {@code charts.usage} answers with, the current one last. */
    public static final int WEEKS = 26;
    /** A chart nobody opened in this many days (made before them) is unused, once opens were counted that long. */
    public static final int UNUSED_DAYS = 90;
    /**
     * How long opens are counted before the charts nobody opens are listed at all (the list tells the
     * browser whether it is yet, {@code cleanUpReady}): before it, too few days say a chart is not used.
     */
    public static final int UNUSED_FROM_DAYS = 30;
    /** How long a deleted chart can be restored: past it, it is not offered nor restored. */
    public static final int RESTORE_DAYS = 30;

    private ChartUsage() {
    }

    /** A chart's opens and distinct viewers over some days, and when it was last opened (epoch ms, 0: never). */
    public record Counts(long opens, long viewers, long lastAt) {
        public static final Counts NONE = new Counts(0, 0, 0);
    }

    /** A week's opens and distinct viewers; {@code start} its Monday 00:00 UTC (epoch ms). */
    public record Week(long start, long opens, long viewers) {}

    /**
     * A chart's usage for {@code charts.usage}: its {@link #WEEKS} weeks, the current one last (every
     * week, none left out), the opens and distinct viewers over them, and when it was last opened.
     */
    public record Report(List<Week> weeks, Counts total) {}

    /**
     * From when a chart nobody opened is unused (epoch ms): {@link #UNUSED_DAYS} days before {@code now},
     * or when the table started counting opens ({@code countingSince}) when that is later, since before
     * it nothing says whether a chart was opened.
     */
    public static long unusedSince(long countingSince, long now) {
        return Math.max(countingSince, now - UNUSED_DAYS * DAY_MS);
    }

    /** From when the charts nobody opens are listed (epoch ms): {@link #UNUSED_FROM_DAYS} days after counting started. */
    public static long unusedFrom(long countingSince) {
        return countingSince + UNUSED_FROM_DAYS * DAY_MS;
    }

    /** The UTC epoch day of an instant. */
    public static long dayOf(long ms) {
        return Math.floorDiv(ms, DAY_MS);
    }

    /** The week of an epoch day, counted from the week of 1 January 1970 (weeks start on Monday, UTC). */
    public static long weekOf(long day) {
        // (Day 0 was a Thursday: three days on, a Monday starts each week.)
        return Math.floorDiv(day + 3, 7);
    }

    /** When a week starts (its Monday 00:00 UTC, epoch ms). */
    public static long weekStart(long week) {
        return (week * 7 - 3) * DAY_MS;
    }

    /** The first week {@code charts.usage} answers with, for the week of {@code now}. */
    public static long firstWeek(long now) {
        return weekOf(dayOf(now)) - (WEEKS - 1);
    }

    /** The last week {@code charts.usage} answers with: the week of {@code now}. */
    public static long lastWeek(long now) {
        return weekOf(dayOf(now));
    }

    /** The weeks from {@code first} to the week of {@code now}, each with its counts or none. */
    public static List<Week> weeks(Map<Long, Counts> byWeek, long now) {
        List<Week> out = new ArrayList<>();
        long last = lastWeek(now);
        for (long w = firstWeek(now); w <= last; w++) {
            Counts c = byWeek.getOrDefault(w, Counts.NONE);
            out.add(new Week(weekStart(w), c.opens(), c.viewers()));
        }
        return out;
    }
}
