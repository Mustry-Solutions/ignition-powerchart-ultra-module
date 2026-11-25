package com.mustrysolutions.powerchartultra.gateway.alarms;

import java.util.Date;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Locale;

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
        journalFilter.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(start - LOOKBACK_MS), new Date(end)));
        journalFilter.and(AlarmFilter.SOURCE, sources);
        Map<String, JsonObject> periods = new LinkedHashMap<>();
        boolean truncated = collect(alarms.queryJournal(journal, journalFilter), tags, start, end, periods);
        AlarmFilter statusFilter = new AlarmFilter();
        statusFilter.and(AlarmFilter.SOURCE, sources);
        Map<String, JsonObject> current = new LinkedHashMap<>();
        boolean statusRead = false;
        try {
            collect(alarms.queryStatus(statusFilter), tags, start, end, current);
            statusRead = true;
        } catch (RuntimeException e) {
            // The journal alone still answers; the status adds only long-running alarms.
        }
        if (statusRead) {
            // A journal event from before the range with no clear (a gateway restart can leave
            // one) counts only if the alarm is still active now; else it would run forever.
            periods.entrySet().removeIf(en -> !en.getValue().has("clear") && en.getValue().get("active").getAsLong() < start
                && !current.containsKey(en.getKey()));
            for (Map.Entry<String, JsonObject> en : current.entrySet()) {
                if (periods.size() >= MAX_EVENTS) {
                    truncated = true;
                    break;
                }
                periods.putIfAbsent(en.getKey(), en.getValue());
            }
        }
        periods.values().forEach(events::add);
        if (truncated) {
            out.addProperty("truncated", true);
        }
        return out;
    }

    /** How far before the range the journal is read for alarms still active at its start. */
    public static final long LOOKBACK_MS = 7 * 86_400_000L;

    /** Whether an alarm period [active, clear] (clear 0: not cleared) overlaps [start, end]. */
    static boolean overlaps(long active, long clear, long start, long end) {
        return active > 0 && active <= end && (clear <= 0 || clear >= start);
    }

    /** Adds the events that overlap the range, one per event id; true when the cap was reached. */
    private static boolean collect(Iterable<AlarmEvent> result, List<TagRef> tags, long start, long end,
            Map<String, JsonObject> out) {
        for (AlarmEvent e : result) {
            TagRef tag = match(e.getSource(), tags);
            if (tag == null) {
                continue;
            }
            long active = stamp(e.getActiveData());
            long clear = stamp(e.getClearedData());
            if (!overlaps(active, clear, start, end)) {
                continue;
            }
            String id = e.getId() == null ? tag.full() + "@" + active : e.getId().toString();
            if (out.containsKey(id)) {
                continue;
            }
            if (out.size() >= MAX_EVENTS) {
                return true;
            }
            JsonObject o = new JsonObject();
            o.addProperty("path", tag.full());
            o.addProperty("name", e.getName());
            o.addProperty("label", e.getLabel() == null || e.getLabel().isBlank() ? e.getName() : e.getLabel());
            o.addProperty("priority", String.valueOf(e.getPriority()));
            o.addProperty("priorityLevel", e.getPriority() == null ? 0 : e.getPriority().ordinal());
            time(o, "active", e.getActiveData());
            time(o, "ack", e.getAckData());
            time(o, "clear", e.getClearedData());
            out.put(id, o);
        }
        return false;
    }

    private static long stamp(EventData d) {
        return d == null ? 0 : d.getTimestamp();
    }

    private static void time(JsonObject o, String key, EventData d) {
        if (d != null && d.getTimestamp() > 0) {
            o.addProperty(key, d.getTimestamp());
        }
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
