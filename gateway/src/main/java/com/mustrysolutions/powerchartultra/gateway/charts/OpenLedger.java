package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * What the gateway knows of the opens of each chart table beyond its rows ({@link ChartOpens}): the
 * opens that could not be counted (lost) and the counts still waiting for the counting thread, by chart
 * table: by the id the table itself holds once read ({@link ChartOpens#tableIdentity}), else by its
 * connection's name and table ({@link ChartViews#keyOf}), a table asked by both. Held by {@link ChartViews},
 * one for the gateway, in memory only: the opens lost reach the table's markers with its next count that
 * goes through ({@link ChartOpens#countOpen}), and a restart forgets those that did not yet. Those older than
 * any clean-up asks about are forgotten ({@link #KEEP_MS}). Past {@link #MAX_TABLES} tables only those
 * already written to their table's markers are forgotten ({@link #written}). A table whose counts all ended
 * is no longer kept in {@link #waiting}.
 */
final class OpenLedger {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * Most chart tables whose lost opens are remembered; past it those whose markers hold them are
     * forgotten, never one whose markers do not yet.
     */
    static final int MAX_TABLES = 1_000;
    /**
     * How long an open lost is remembered after it: no clean-up asks about opens older than
     * {@link ChartUsage#UNUSED_DAYS} days, and the table's markers keep it longer.
     */
    static final long KEEP_MS = (ChartUsage.UNUSED_DAYS + 1) * ChartUsage.DAY_MS;

    private final Map<String, ChartOpens.Lost> lost = new ConcurrentHashMap<>();
    /** The tables whose opens lost, as {@link #lost} holds them now, their markers hold too. */
    private final Map<String, ChartOpens.Lost> written = new ConcurrentHashMap<>();
    private final Map<String, Waiting> waiting = new ConcurrentHashMap<>();
    private boolean overLogged;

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
        if (lost.size() >= MAX_TABLES && !lost.containsKey(table)) {
            // (Only what the markers hold already: an open lost that none holds is never forgotten here.)
            written.forEach((t, l) -> lost.remove(t, l));
            written.clear();
            if (lost.size() >= MAX_TABLES && !overLogged) {
                overLogged = true;
                log.infof("The opens lost of more than %d chart tables are not in their tables yet; all are kept.",
                    MAX_TABLES);
            }
        }
        // (What was lost before the days kept never widens it: the first moves up to their start.)
        long window = now - KEEP_MS;
        ChartOpens.Lost l = lost.merge(table, new ChartOpens.Lost(at, at), (a, b) -> {
            ChartOpens.Lost in = a.within(window);
            return in == null ? b : in.and(at);
        });
        if (!l.equals(written.get(table))) {
            written.remove(table);
        }
    }

    /**
     * The opens lost {@code keep} of {@code table} are in its markers now: forgotten first past
     * {@link #MAX_TABLES}, unless more were lost since.
     */
    synchronized void written(String table, ChartOpens.Lost keep) {
        ChartOpens.Lost l = lost.get(table);
        if (l != null && keep != null && keep.covers(l)) {
            written.put(table, l);
        }
    }

    /** The opens lost under any of {@code tables} (keys of one chart table), together (null: none). */
    ChartOpens.Lost toKeep(List<String> tables) {
        ChartOpens.Lost all = null;
        for (String t : tables) {
            ChartOpens.Lost l = lost.get(t);
            all = all == null ? l : all.with(l);
        }
        return all;
    }

    /**
     * Since when opens of the chart table known by {@code tables} after {@code since} may be missing (epoch
     * ms): the later of {@code since} and the first open lost, when one was lost at or after {@code since};
     * else 0. Of the opens lost remembered here and those its markers hold ({@code marked}, as the asking
     * request read them), each from {@code since} on only ({@link ChartOpens.Lost#within}).
     */
    synchronized long lostSince(List<String> tables, ChartOpens.Lost marked, long since) {
        ChartOpens.Lost l = marked == null ? null : marked.within(since);
        for (String t : tables) {
            ChartOpens.Lost in = lost.get(t);
            in = in == null ? null : in.within(since);
            l = l == null ? in : l.with(in);
        }
        return l == null ? 0 : l.first();
    }

    /** Forgets the opens lost longer than {@link #KEEP_MS} before {@code now}. */
    synchronized void forgetOld(long now) {
        lost.entrySet().removeIf(e -> e.getValue().last() < now - KEEP_MS);
        written.keySet().retainAll(lost.keySet());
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
     * The time a clean-up of the chart table known by {@code tables} read at {@code now} answers for:
     * {@code now}, or the open of the earliest count still waiting when that is earlier, so an open counted
     * after the read, whenever it was, is at or after it.
     */
    long listedAt(List<String> tables, long now) {
        long at = now;
        for (String t : tables) {
            Waiting w = waiting.get(t);
            at = w == null ? at : w.earliest(at);
        }
        return at;
    }

    /** The charts of which a count of an open, by anyone, still waits under any of {@code tables}. */
    Set<String> waitingCharts(List<String> tables) {
        Set<String> out = new HashSet<>();
        for (String t : tables) {
            Waiting w = waiting.get(t);
            if (w != null) {
                out.addAll(w.charts());
            }
        }
        return out;
    }

    /**
     * Whether a count of an open of {@code chartId} by anyone but {@code exceptViewer} (null: anyone) still
     * waits under any of {@code tables} (keys of one chart table).
     */
    boolean waiting(List<String> tables, String chartId, String exceptViewer) {
        for (String t : tables) {
            Waiting w = waiting.get(t);
            if (w != null && w.has(chartId, exceptViewer)) {
                return true;
            }
        }
        return false;
    }
}
