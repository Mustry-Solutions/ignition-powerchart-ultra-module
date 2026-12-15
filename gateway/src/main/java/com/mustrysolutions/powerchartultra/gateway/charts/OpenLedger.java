package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

/**
 * What the gateway knows of the opens of each chart table beyond its rows ({@link ChartOpens}): the
 * opens that could not be counted (lost) and the counts still waiting for the counting thread, by the id the
 * table held as the chart was read ({@link ChartOpens#tableOn}, in {@link ChartOpens#tableIdentity}'s form),
 * never by its connection, so nothing kept of one table is told of another the connection reaches later.
 * Held by {@link ChartViews}, one for the gateway, in memory only: the opens lost reach the table's markers
 * with its next count that goes through ({@link ChartOpens#countOpen}), which a clean-up reads beside these,
 * and a restart forgets those that did not yet. Those older than any clean-up asks about are forgotten as a
 * new one is lost ({@link #KEEP_MS}), and at most {@link #MAX_TABLES} tables' are kept, the one lost from
 * longest ago forgotten first. A table whose counts all ended is no longer kept in {@link #waiting}, which
 * holds no more than the counts waiting ({@link ChartViews#MAX_WAITING}).
 */
final class OpenLedger {

    /**
     * How long an open lost is remembered after it: no clean-up asks about opens older than
     * {@link ChartUsage#UNUSED_DAYS} days, and the table's markers keep it longer.
     */
    static final long KEEP_MS = (ChartUsage.UNUSED_DAYS + 1) * ChartUsage.DAY_MS;
    /**
     * Most chart tables whose opens lost are remembered (each wipe of a table gives it another id): past it,
     * the table whose latest open lost is the oldest is forgotten, as a restart would.
     */
    static final int MAX_TABLES = 1_000;

    private final Map<String, ChartOpens.Lost> lost = new ConcurrentHashMap<>();
    private final Map<String, Waiting> waiting = new ConcurrentHashMap<>();

    /** The counts of one chart table waiting for the counting thread: by chart and viewer, and their times. */
    private static final class Waiting {
        private final Map<String, Map<String, Integer>> charts = new HashMap<>();
        private final TreeMap<Long, Integer> times = new TreeMap<>();

        synchronized void add(String chartId, String viewer, long at) {
            charts.computeIfAbsent(chartId, k -> new HashMap<>()).merge(viewer, 1, Integer::sum);
            times.merge(at, 1, Integer::sum);
        }

        synchronized void remove(String chartId, String viewer, long at) {
            Map<String, Integer> v = charts.get(chartId);
            if (v != null) {
                v.computeIfPresent(viewer, (k, n) -> n > 1 ? n - 1 : null);
                if (v.isEmpty()) {
                    charts.remove(chartId);
                }
            }
            times.computeIfPresent(at, (k, n) -> n > 1 ? n - 1 : null);
        }

        synchronized Set<String> charts() {
            return Set.copyOf(charts.keySet());
        }

        synchronized boolean has(String chartId, String exceptViewer) {
            Map<String, Integer> v = charts.get(chartId);
            return v != null && v.keySet().stream().anyMatch(viewer -> !viewer.equals(exceptViewer));
        }

        synchronized boolean isEmpty() {
            return charts.isEmpty() && times.isEmpty();
        }

        synchronized long earliest(long otherwise) {
            return times.isEmpty() ? otherwise : Math.min(otherwise, times.firstKey());
        }
    }

    // ----- lost -----

    /** An open of {@code table} at {@code at} that could not be counted, at {@code now}. */
    synchronized void lost(String table, long at, long now) {
        forgetOld(now);
        // (What was lost before the days kept never widens it: the first moves up to their start.)
        long window = now - KEEP_MS;
        lost.merge(table, new ChartOpens.Lost(at, at), (a, b) -> {
            ChartOpens.Lost in = a.within(window);
            return in == null ? b : in.and(at);
        });
        while (lost.size() > MAX_TABLES) {
            lost.entrySet().stream().filter(e -> !e.getKey().equals(table))
                .min((x, y) -> Long.compare(x.getValue().last(), y.getValue().last()))
                .ifPresent(e -> lost.remove(e.getKey()));
        }
    }

    /** The opens lost of {@code table} (null: none). */
    ChartOpens.Lost toKeep(String table) {
        return lost.get(table);
    }

    /**
     * Since when opens of {@code table} after {@code since} may be missing (epoch ms): the later of
     * {@code since} and the first open lost, when one was lost at or after {@code since}; else 0. Of the opens
     * lost remembered here and those its markers hold ({@code marked}, as the asking request read them), each
     * from {@code since} on only ({@link ChartOpens.Lost#within}).
     */
    synchronized long lostSince(String table, ChartOpens.Lost marked, long since) {
        ChartOpens.Lost l = marked == null ? null : marked.within(since);
        ChartOpens.Lost in = table == null ? null : lost.get(table);
        in = in == null ? null : in.within(since);
        l = l == null ? in : l.with(in);
        return l == null ? 0 : l.first();
    }

    /** Forgets the opens lost longer than {@link #KEEP_MS} before {@code now}. */
    synchronized void forgetOld(long now) {
        lost.entrySet().removeIf(e -> e.getValue().last() < now - KEEP_MS);
    }

    // ----- counts waiting -----

    /** A count of an open of {@code chartId} by {@code viewer} at {@code at} handed to the counting thread. */
    void queued(String table, String chartId, String viewer, long at) {
        waiting.compute(table, (k, w) -> {
            Waiting held = w == null ? new Waiting() : w;
            held.add(chartId, viewer, at);
            return held;
        });
    }

    /** That count made, failed or dropped: its table no longer kept once none of its counts waits. */
    void dequeued(String table, String chartId, String viewer, long at) {
        waiting.computeIfPresent(table, (k, w) -> {
            w.remove(chartId, viewer, at);
            return w.isEmpty() ? null : w;
        });
    }

    /** How many tables have counts waiting (tests). */
    int tablesWaiting() {
        return waiting.size();
    }

    /** How many tables' opens lost are remembered (tests). */
    int tablesLost() {
        return lost.size();
    }

    /**
     * The time a clean-up of {@code table} read at {@code now} answers for: {@code now}, or the open of the
     * earliest count still waiting when that is earlier, so an open counted after the read, whenever it was,
     * is at or after it.
     */
    long listedAt(String table, long now) {
        Waiting w = waiting.get(table);
        return w == null ? now : w.earliest(now);
    }

    /** The charts of which a count of an open, by anyone, still waits for {@code table}. */
    Set<String> waitingCharts(String table) {
        Waiting w = waiting.get(table);
        return w == null ? Set.of() : w.charts();
    }

    /**
     * Whether a count of an open of {@code chartId} by anyone but {@code exceptViewer} (null: anyone) still
     * waits for {@code table}.
     */
    boolean waiting(String table, String chartId, String exceptViewer) {
        Waiting w = waiting.get(table);
        return w != null && w.has(chartId, exceptViewer);
    }
}
