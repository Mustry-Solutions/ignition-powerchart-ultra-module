package com.mustrysolutions.powerchartultra.gateway.alarms;

import java.util.Date;
import java.util.List;
import java.util.Locale;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.alarming.AlarmEvent;
import com.inductiveautomation.ignition.common.alarming.AlarmFilter;
import com.inductiveautomation.ignition.common.alarming.EventData;
import com.inductiveautomation.ignition.common.alarming.query.AlarmQueryResult;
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
        AlarmFilter filter = new AlarmFilter();
        filter.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(start), new Date(end)));
        // Only the pens' own alarms are read from the journal, not every event of the range.
        PathCondition<QualifiedPath> sources = new PathCondition<>();
        for (TagRef t : tags) {
            sources.addPath(QualifiedPath.parseSafe("prov:" + t.provider() + ":/tag:" + t.path() + ":/alm:*"));
        }
        filter.and(AlarmFilter.SOURCE, sources);
        AlarmQueryResult result = alarms.queryJournal(journal, filter);
        int n = 0;
        for (AlarmEvent e : result) {
            TagRef tag = match(e.getSource(), tags);
            if (tag == null) {
                continue;
            }
            if (++n > MAX_EVENTS) {
                out.addProperty("truncated", true);
                break;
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
            events.add(o);
        }
        return out;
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
