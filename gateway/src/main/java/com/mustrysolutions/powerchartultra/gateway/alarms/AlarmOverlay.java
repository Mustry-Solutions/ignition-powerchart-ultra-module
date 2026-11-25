package com.mustrysolutions.powerchartultra.gateway.alarms;

import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.alarming.AlarmEvent;
import com.inductiveautomation.ignition.common.alarming.AlarmFilter;
import com.inductiveautomation.ignition.common.alarming.EventData;
import com.inductiveautomation.ignition.common.alarming.query.conditions.DateTimeCondition;
import com.inductiveautomation.ignition.common.alarming.query.conditions.PathCondition;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.gateway.alarming.AlarmManager;

import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * Alarm periods of the pens' tags from the configuration's alarm journal: when each alarm
 * went active, was acknowledged and cleared. Only alarms on tags that are on the chart
 * (and therefore passed the path rules) are returned.
 */
public final class AlarmOverlay {

    public static final int MAX_EVENTS = 2000;

    /** Longest range the overlay reads: the journal is asked for the pens' alarms in it only. */
    public static final long MAX_RANGE_MS = 31 * 86_400_000L;

    private final AlarmManager alarms;

    public AlarmOverlay(AlarmManager alarms) {
        this.alarms = alarms;
    }

    public JsonObject query(String journal, List<TagRef> tags, long start, long end) {
        JsonObject out = new JsonObject();
        JsonArray events = new JsonArray();
        out.add("events", events);
        if (journal == null || journal.isBlank() || tags.isEmpty()) {
            return out;
        }
        if (end - start > MAX_RANGE_MS) {
            throw new IllegalArgumentException("Alarms are shown for ranges up to 31 days: zoom in to see them.");
        }
        // Only the pens' own alarms are read, not every event of the range.
        PathCondition<QualifiedPath> sources = new PathCondition<>();
        for (TagRef t : tags) {
            sources.addPath(QualifiedPath.parseSafe("prov:" + t.provider() + ":/tag:" + t.path() + ":/alm:*"));
        }
        // An alarm that went active before the range and is still active (or cleared inside
        // it) belongs on the chart too: the journal is read from a while before the start,
        // and the alarms active now come from the live alarm status.
        AlarmFilter journalFilter = new AlarmFilter();
        // From a week before the range (alarms still active at its start) to a week after
        // it (the clears of alarms still active at its end), never past now.
        long until = Math.min(System.currentTimeMillis(), end + LOOKBACK_MS);
        journalFilter.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(start - LOOKBACK_MS),
            new Date(Math.max(end, until))));
        journalFilter.and(AlarmFilter.SOURCE, sources);
        // The journal can hold an event's transitions (active, acknowledged, cleared) as
        // separate rows: they are grouped by event id first, and only the assembled period
        // is tested against the range.
        List<Row> rows = new ArrayList<>();
        boolean truncated = rows(alarms.queryJournal(journal, journalFilter), tags, rows);
        AlarmFilter statusFilter = new AlarmFilter();
        statusFilter.and(AlarmFilter.SOURCE, sources);
        Set<String> activeNow = null;
        try {
            List<Row> status = new ArrayList<>();
            truncated |= rows(alarms.queryStatus(statusFilter), tags, status);
            activeNow = new HashSet<>();
            for (Row r : status) {
                if (r.clear() <= 0) {
                    activeNow.add(r.id());
                }
            }
            rows.addAll(status);
        } catch (RuntimeException e) {
            // The journal alone still answers; the status adds only long-running alarms.
        }
        List<Period> periods = assemble(rows, activeNow, start, end);
        if (periods.size() > MAX_EVENTS) {
            periods = periods.subList(0, MAX_EVENTS);
            truncated = true;
        }
        for (Period p : periods) {
            JsonObject o = new JsonObject();
            o.addProperty("path", p.tag.full());
            o.addProperty("name", p.name);
            o.addProperty("label", p.label);
            o.addProperty("priority", p.priority);
            o.addProperty("priorityLevel", p.level);
            o.addProperty("active", p.active);
            if (p.ack > 0) {
                o.addProperty("ack", p.ack);
            }
            if (p.clear > 0) {
                o.addProperty("clear", p.clear);
            }
            events.add(o);
        }
        if (truncated) {
            out.addProperty("truncated", true);
        }
        return out;
    }

    /** How far before the range the journal is read for alarms still active at its start. */
    public static final long LOOKBACK_MS = 7 * 86_400_000L;

    /** Most journal and status rows read for one overlay. */
    static final int MAX_ROWS = 50_000;

    /** One journal or status row: an event id with whatever transition times it carries. */
    record Row(String id, TagRef tag, String name, String label, String priority, int level, long active, long ack,
            long clear) {}

    /** An alarm period, assembled from the rows of one event. */
    static final class Period {
        TagRef tag;
        String name;
        String label;
        String priority;
        int level;
        long active;
        long ack;
        long clear;
    }

    /** Whether an alarm period [active, clear] (clear 0: not cleared) overlaps [start, end]. */
    static boolean overlaps(long active, long clear, long start, long end) {
        return active > 0 && active <= end && (clear <= 0 || clear >= start);
    }

    /**
     * Rows grouped by event id into periods that overlap the range, in order of their start.
     * An event without a clear time that went active before the range counts only if the
     * alarm status says it is still active ({@code activeNow}; null: status unknown, kept),
     * since a gateway restart can leave such an event without one.
     */
    static List<Period> assemble(List<Row> rows, Set<String> activeNow, long start, long end) {
        Map<String, Period> byId = new LinkedHashMap<>();
        for (Row r : rows) {
            Period p = byId.computeIfAbsent(r.id(), k -> new Period());
            if (p.tag == null) {
                p.tag = r.tag();
                p.name = r.name();
                p.label = r.label();
                p.priority = r.priority();
                p.level = r.level();
            }
            if (r.active() > 0 && (p.active <= 0 || r.active() < p.active)) {
                p.active = r.active();
            }
            if (r.ack() > 0 && (p.ack <= 0 || r.ack() < p.ack)) {
                p.ack = r.ack();
            }
            if (r.clear() > 0 && (p.clear <= 0 || r.clear() < p.clear)) {
                p.clear = r.clear();
            }
        }
        List<Period> out = new ArrayList<>();
        for (Map.Entry<String, Period> e : byId.entrySet()) {
            Period p = e.getValue();
            if (!overlaps(p.active, p.clear, start, end)) {
                continue;
            }
            if (p.clear <= 0 && p.active < start && activeNow != null && !activeNow.contains(e.getKey())) {
                continue;
            }
            out.add(p);
        }
        out.sort(java.util.Comparator.comparingLong(p -> p.active));
        return out;
    }

    /** The rows of the pens' alarms; true when MAX_ROWS was reached. */
    private static boolean rows(Iterable<AlarmEvent> result, List<TagRef> tags, List<Row> out) {
        for (AlarmEvent e : result) {
            TagRef tag = match(e.getSource(), tags);
            if (tag == null) {
                continue;
            }
            if (out.size() >= MAX_ROWS) {
                return true;
            }
            long active = stamp(e.getActiveData());
            String id = e.getId() == null ? tag.full() + "@" + e.getName() + "@" + active : e.getId().toString();
            out.add(new Row(id, tag, e.getName(),
                e.getLabel() == null || e.getLabel().isBlank() ? e.getName() : e.getLabel(),
                String.valueOf(e.getPriority()), e.getPriority() == null ? 0 : e.getPriority().ordinal(),
                active, stamp(e.getAckData()), stamp(e.getClearedData())));
        }
        return false;
    }

    private static long stamp(EventData d) {
        return d == null ? 0 : d.getTimestamp();
    }

    /** The pen tag an alarm source belongs to: the alarm's tag must be the pen's tag exactly. */
    static TagRef match(QualifiedPath source, List<TagRef> tags) {
        if (source == null) {
            return null;
        }
        String prov = source.getPathComponent("prov");
        String tag = source.getPathComponent("tag");
        if (prov == null || tag == null) {
            return null;
        }
        String full = ("[" + prov + "]" + tag).toLowerCase(Locale.ROOT);
        for (TagRef t : tags) {
            String pen = t.full().toLowerCase(Locale.ROOT);
            if (full.equals(pen)) {
                return t;
            }
        }
        return null;
    }
}
