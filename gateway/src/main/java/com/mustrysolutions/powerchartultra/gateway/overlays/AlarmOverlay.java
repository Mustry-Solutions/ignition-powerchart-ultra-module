package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.Date;
import java.util.HashSet;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

import com.inductiveautomation.ignition.common.ComparisonOperator;
import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.alarming.AlarmEvent;
import com.inductiveautomation.ignition.common.alarming.AlarmFilter;
import com.inductiveautomation.ignition.common.alarming.EventData;
import com.inductiveautomation.ignition.common.alarming.query.conditions.DateTimeCondition;
import com.inductiveautomation.ignition.common.alarming.query.conditions.PathCondition;
import com.inductiveautomation.ignition.common.alarming.query.conditions.StringCondition;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.gateway.alarming.AlarmManager;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmPeriods.JournalRead;
import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmPeriods.Period;
import com.mustrysolutions.powerchartultra.gateway.overlays.AlarmPeriods.Row;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Alarm periods of the pens' tags from the configuration's alarm journal: when each alarm
 * went active, was acknowledged and cleared; at most {@link #MAX_EVENTS}, the newest. Only alarms on tags that are on the chart
 * (and therefore passed the path rules) are returned. The platform's journal and status reads;
 * which windows are read and the periods made of them are {@link AlarmPeriods}'.
 */
public final class AlarmOverlay {

    /** Most alarm periods one overlay answers, the newest. */
    public static final int MAX_EVENTS = AlarmPeriods.MAX_EVENTS;

    /** Longest range the overlay reads: the journal is asked for the pens' alarms in it only. */
    public static final long MAX_RANGE_MS = 31 * 86_400_000L;

    private final AlarmManager alarms;

    public AlarmOverlay(AlarmManager alarms) {
        this.alarms = alarms;
    }

    /**
     * The alarm periods of these tags over [start, end] from the journal, read as
     * {@link AlarmPeriods} says; no read of the journal or the status starts past {@code deadline}.
     */
    public JsonObject query(String journal, List<TagRef> tags, long start, long end, long deadline) {
        JsonObject out = new JsonObject();
        JsonArray events = new JsonArray();
        out.add("events", events);
        if (journal == null || journal.isBlank() || tags.isEmpty()) {
            return out;
        }
        if (end - start > MAX_RANGE_MS) {
            throw new Errors.Invalid("Alarms are shown for ranges up to 31 days: zoom in to see them.");
        }
        // Only the pens' own alarms are read, not every event of the range.
        Map<String, TagRef> pens = pens(tags);
        PathCondition<QualifiedPath> sources = new PathCondition<>();
        for (TagRef t : tags) {
            sources.addPath(QualifiedPath.parseSafe("prov:" + t.provider() + ":/tag:" + t.path() + ":/alm:*"));
        }
        // The journal can hold an event's transitions (active, acknowledged, cleared) as
        // separate rows: they are grouped by event id first, and only the assembled period
        // is tested against the range.
        AlarmPeriods.Journal window = (from, to) -> {
            AlarmFilter f = new AlarmFilter();
            f.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(from), new Date(to)));
            f.and(AlarmFilter.SOURCE, sources);
            return journalRead(alarms.queryJournal(journal, f), pens, from, null);
        };
        AlarmPeriods.Status status = sourceOf -> {
            AlarmFilter f = new AlarmFilter();
            f.and(AlarmFilter.SOURCE, sources);
            List<Row> found = new ArrayList<>();
            boolean cut = rows(alarms.queryStatus(f), pens, found, null, sourceOf);
            return new JournalRead(0, found, sourceOf, cut);
        };
        AlarmPeriods.Clears clears = new AlarmPeriods.Clears() {
            @Override
            public JournalRead event(String id, Map<String, QualifiedPath> sourceOf, long from, long to) {
                // (The database journals put the event id, its source and the time in their SQL
                // (8.3.6), so only the event's own rows are read. Its transition they test after
                // reading, so it is not asked for: an event has few rows.)
                AlarmFilter f = new AlarmFilter();
                f.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(from), new Date(to)));
                f.and(AlarmFilter.EVENTUUID, new StringCondition(id, ComparisonOperator.Equal));
                QualifiedPath src = sourceOf.get(id);
                if (src != null) {
                    PathCondition<QualifiedPath> one = new PathCondition<>();
                    one.addPath(src);
                    f.and(AlarmFilter.SOURCE, one);
                }
                return journalRead(alarms.queryJournal(journal, f), pens, from, Set.of(id));
            }

            @Override
            public JournalRead read(Set<String> open, Map<String, QualifiedPath> sourceOf, long from, long to) {
                // (Only the sources of the events still open, only their rows kept.)
                PathCondition<QualifiedPath> later = new PathCondition<>();
                Set<QualifiedPath> added = new HashSet<>();
                for (String id : open) {
                    QualifiedPath src = sourceOf.get(id);
                    if (src != null && added.add(src)) {
                        later.addPath(src);
                    }
                }
                if (added.isEmpty()) {
                    return new JournalRead(from, List.of(), sourceOf, false);
                }
                AlarmFilter f = new AlarmFilter();
                f.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(from), new Date(to)));
                f.and(AlarmFilter.SOURCE, later);
                return journalRead(alarms.queryJournal(journal, f), pens, from, open);
            }
        };
        AlarmPeriods.Deadline due = () -> {
            if (System.currentTimeMillis() >= deadline) {
                throw new HistoryService.TimedOut("The alarm journal did not answer in time.");
            }
        };
        AlarmPeriods.Result result = AlarmPeriods.read(window, status, clears, due, start, end,
            System.currentTimeMillis());
        for (Period p : result.periods()) {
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
        if (result.truncated()) {
            out.addProperty("truncated", true);
        }
        return out;
    }

    /** A journal read from {@code from}: the rows of the pens ({@link #pens}) (only of the events in {@code only}, when given). */
    private static JournalRead journalRead(Iterable<AlarmEvent> result, Map<String, TagRef> pens, long from,
            Set<String> only) {
        List<Row> found = new ArrayList<>();
        Map<String, QualifiedPath> sourceOf = new LinkedHashMap<>();
        boolean cut = rows(result, pens, found, only, sourceOf);
        return new JournalRead(from, found, sourceOf, cut);
    }

    /**
     * The rows of the pens' alarms (only the events in {@code only}, when given), noting each
     * event's source; true when {@link AlarmPeriods#MAX_ROWS} was reached.
     */
    private static boolean rows(Iterable<AlarmEvent> result, Map<String, TagRef> pens, List<Row> out, Set<String> only,
            Map<String, QualifiedPath> sourceOf) {
        int scanned = 0;
        for (AlarmEvent e : result) {
            TagRef tag = match(e.getSource(), pens);
            if (tag == null) {
                continue;
            }
            if (++scanned > AlarmPeriods.MAX_ROWS || out.size() >= AlarmPeriods.MAX_ROWS) {
                return true;
            }
            long active = stamp(e.getActiveData());
            String id = e.getId() == null ? tag.full() + "@" + e.getName() + "@" + active : e.getId().toString();
            if (only != null && !only.contains(id)) {
                continue;
            }
            sourceOf.putIfAbsent(id, e.getSource());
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

    /** The pens' tags by their whole path in lower case, made once per query: the first pen of a path kept. */
    static Map<String, TagRef> pens(List<TagRef> tags) {
        Map<String, TagRef> out = new HashMap<>();
        for (TagRef t : tags) {
            out.putIfAbsent(t.full().toLowerCase(Locale.ROOT), t);
        }
        return out;
    }

    /**
     * The pen tag an alarm source belongs to: the alarm's tag must be the pen's tag exactly (but for
     * case), looked up in the pens' map ({@link #pens}).
     */
    static TagRef match(QualifiedPath source, Map<String, TagRef> pens) {
        if (source == null) {
            return null;
        }
        String prov = source.getPathComponent("prov");
        String tag = source.getPathComponent("tag");
        if (prov == null || tag == null) {
            return null;
        }
        return pens.get(("[" + prov + "]" + tag).toLowerCase(Locale.ROOT));
    }
}
