package com.mustrysolutions.powerchartultra.gateway.overlays;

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

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * Alarm periods of the pens' tags from the configuration's alarm journal: when each alarm
 * went active, was acknowledged and cleared; at most {@link #MAX_EVENTS}, the newest. Only alarms on tags that are on the chart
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
            throw new Errors.Invalid("Alarms are shown for ranges up to 31 days: zoom in to see them.");
        }
        // Only the pens' own alarms are read, not every event of the range.
        PathCondition<QualifiedPath> sources = new PathCondition<>();
        for (TagRef t : tags) {
            sources.addPath(QualifiedPath.parseSafe("prov:" + t.provider() + ":/tag:" + t.path() + ":/alm:*"));
        }
        // The journal can hold an event's transitions (active, acknowledged, cleared) as
        // separate rows: they are grouped by event id first, and only the assembled period
        // is tested against the range.
        Gathered g = gather((from, to) -> {
            AlarmFilter journalFilter = new AlarmFilter();
            journalFilter.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(from), new Date(to)));
            journalFilter.and(AlarmFilter.SOURCE, sources);
            List<Row> found = new ArrayList<>();
            Map<String, QualifiedPath> sourceOf = new LinkedHashMap<>();
            boolean cut = rows(alarms.queryJournal(journal, journalFilter), tags, found, null, sourceOf);
            return new JournalRead(from, found, sourceOf, cut);
        }, sourceOf -> {
            AlarmFilter statusFilter = new AlarmFilter();
            statusFilter.and(AlarmFilter.SOURCE, sources);
            List<Row> status = new ArrayList<>();
            boolean cut = rows(alarms.queryStatus(statusFilter), tags, status, null, sourceOf);
            return new JournalRead(0, status, sourceOf, cut);
        }, (open, sourceOf, from, to) -> {
            // (Only the sources of the events still open, only their rows kept.)
            PathCondition<QualifiedPath> later = new PathCondition<>();
            Set<QualifiedPath> added = new HashSet<>();
            for (String id : open) {
                QualifiedPath src = sourceOf.get(id);
                if (src != null && added.add(src)) {
                    later.addPath(src);
                }
            }
            List<Row> found = new ArrayList<>();
            if (added.isEmpty()) {
                return new JournalRead(from, found, sourceOf, false);
            }
            AlarmFilter laterFilter = new AlarmFilter();
            laterFilter.and(AlarmFilter.EVENTTIME, new DateTimeCondition(new Date(from), new Date(to)));
            laterFilter.and(AlarmFilter.SOURCE, later);
            boolean cut = rows(alarms.queryJournal(journal, laterFilter), tags, found, open, new LinkedHashMap<>());
            return new JournalRead(from, found, sourceOf, cut);
        }, start, end, System.currentTimeMillis());
        boolean truncated = g.truncated();
        List<Period> periods = assemble(g.rows(), g.activeNow(), start, end, g.from());
        if (periods.size() > MAX_EVENTS) {
            periods = newest(periods);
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

    /** How far after the range's end the journal is read for the clears of alarms spanning it. */
    static final long LATER_MS = 92 * 86_400_000L;

    /**
     * Most journal and status rows taken from one read of the platform. This bounds the work done
     * here and the rows kept, not what the platform allocates: {@code queryJournal} and
     * {@code queryStatus} return their whole result as a list before the first row is looked at,
     * so a read that holds more than this was already fully read and held in memory by the
     * platform. That is why a cut read is narrowed and read again ({@link #newest},
     * {@link #clearsAfter}) instead of read whole in pieces of its own.
     */
    static final int MAX_ROWS = 50_000;

    /** Most reads of the journal for the later clears of one overlay's events. */
    static final int MAX_LATER_READS = 16;

    /** Shortest later part of a window read again when the window was cut at {@link #MAX_ROWS}. */
    static final long MIN_PART_MS = 60_000;

    /** A journal read of [from, ...]: its rows, their sources by event id, and whether {@link #MAX_ROWS} cut it. */
    record JournalRead(long from, List<Row> rows, Map<String, QualifiedPath> sourceOf, boolean truncated) {}

    /** Reads the journal over [from, to]. */
    interface Journal {
        JournalRead read(long from, long to);
    }

    /** Reads the live alarm status, noting each event's source in {@code sourceOf}. */
    interface Status {
        JournalRead read(Map<String, QualifiedPath> sourceOf);
    }

    /** Reads the journal over [from, to] for the rows of these events only (by their sources in {@code sourceOf}). */
    interface Clears {
        JournalRead read(Set<String> events, Map<String, QualifiedPath> sourceOf, long from, long to);
    }

    /** What an overlay read: the rows, from where the journal was read, which events are active now (null: unknown), whether anything was cut. */
    record Gathered(List<Row> rows, long from, Set<String> activeNow, boolean truncated) {}

    /**
     * The rows of an overlay of [start, end] at {@code now}. The journal from a week before the
     * range (alarms still active at its start) through the range's visible end, read newest first
     * when it holds too many rows ({@link #newest}), so what happens after the range, however much,
     * never takes the range's place. An alarm that went active before the range and is still
     * active comes from the live status. Then, for the events kept that went active by the end and
     * have no clear in the rows read and are not active now, their later transitions are read, from
     * the end on, earliest first ({@link #clearsAfter}): at most a quarter of a year on, so an event
     * a gateway restart left without a clear does not make every read scan months of journal.
     */
    static Gathered gather(Journal window, Status status, Clears clears, long start, long end, long now) {
        JournalRead read = newest(window, start - LOOKBACK_MS, end);
        List<Row> rows = new ArrayList<>(read.rows());
        Map<String, QualifiedPath> sourceOf = new LinkedHashMap<>(read.sourceOf());
        boolean truncated = read.truncated();
        Set<String> activeNow = null;
        try {
            JournalRead st = status.read(sourceOf);
            truncated |= st.truncated();
            activeNow = new HashSet<>();
            for (Row r : st.rows()) {
                if (r.clear() <= 0) {
                    activeNow.add(r.id());
                }
            }
            rows.addAll(st.rows());
        } catch (RuntimeException e) {
            // The journal alone still answers; the status adds only long-running alarms.
        }
        Set<String> open = unclosed(rows, activeNow, end);
        if (!open.isEmpty() && now > end) {
            JournalRead later = clearsAfter(clears, open, sourceOf, end, Math.min(now, end + LATER_MS));
            rows.addAll(later.rows());
            truncated |= later.truncated();
        }
        return new Gathered(rows, read.from(), activeNow, truncated);
    }

    /**
     * The later rows of these open events over [from, to], earliest first: a read cut at
     * {@link #MAX_ROWS} is narrowed to its earlier half until it is whole (the clear an event looks
     * for is its first after {@code from}), then the read carries on after it while events are still
     * open, at most {@link #MAX_LATER_READS} reads. Cut ({@code truncated}) when a part of a minute
     * still held too many rows, or the reads ran out before {@code to} with events still open.
     */
    static JournalRead clearsAfter(Clears clears, Set<String> open, Map<String, QualifiedPath> sourceOf, long from,
            long to) {
        List<Row> rows = new ArrayList<>();
        Set<String> left = new java.util.LinkedHashSet<>(open);
        boolean cut = false;
        int reads = 0;
        long f = from;
        while (f < to && !left.isEmpty() && reads < MAX_LATER_READS) {
            long t = to;
            JournalRead r = clears.read(Set.copyOf(left), sourceOf, f, t);
            reads++;
            while (r.truncated() && t - f > MIN_PART_MS && reads < MAX_LATER_READS) {
                t = f + (t - f) / 2;
                r = clears.read(Set.copyOf(left), sourceOf, f, t);
                reads++;
            }
            rows.addAll(r.rows());
            for (Row x : r.rows()) {
                if (x.clear() > 0) {
                    left.remove(x.id());
                }
            }
            if (r.truncated()) {
                cut = true;
                if (t - f > MIN_PART_MS) {
                    break; // (the reads ran out)
                }
            }
            f = t;
        }
        if (!left.isEmpty() && f < to) {
            cut = true;
        }
        return new JournalRead(from, rows, sourceOf, cut);
    }

    /**
     * The journal over [from, to]; when that read is cut at {@link #MAX_ROWS} (where, the journal's
     * own order decides, which need not be by time), its later half is read instead, and so on
     * until a read is whole or its part is {@link #MIN_PART_MS} short: the rows kept then are those
     * of the latest part, so the periods kept are the newest whatever order the journal answers in.
     * The read says it was cut ({@code truncated}) and from where it reads ({@code from}): an alarm
     * active from before there is drawn from there.
     */
    static JournalRead newest(Journal journal, long from, long to) {
        JournalRead r = journal.read(from, to);
        if (!r.truncated()) {
            return r;
        }
        long f = from;
        while (r.truncated() && to - f > MIN_PART_MS) {
            f += (to - f) / 2;
            r = journal.read(f, to);
        }
        return new JournalRead(r.from(), r.rows(), r.sourceOf(), true);
    }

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
     * since a gateway restart can leave such an event without one. An event read without its
     * activation but with a later transition (it went active before {@code readFrom}, where the
     * journal was read from, and cleared or was acknowledged since) counts as active from
     * {@code readFrom}: drawn from there, not lost.
     */
    static List<Period> assemble(List<Row> rows, Set<String> activeNow, long start, long end, long readFrom) {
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
            if (p.active <= 0 && (p.clear > 0 || p.ack > 0)) {
                p.active = readFrom;
            }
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

    /**
     * The last {@link #MAX_EVENTS} periods by the time they went active, as notes keep the newest:
     * the end of a range (now, on a live chart) is what a cut must not hide.
     */
    static List<Period> newest(List<Period> byActivation) {
        return byActivation.size() <= MAX_EVENTS ? byActivation
            : byActivation.subList(byActivation.size() - MAX_EVENTS, byActivation.size());
    }

    /**
     * Events that went active by the end of the range, carry no clear time in the rows read,
     * and are not active now (or the status is unknown): their clear came later.
     */
    static Set<String> unclosed(List<Row> rows, Set<String> activeNow, long end) {
        Set<String> started = new HashSet<>();
        Set<String> cleared = new HashSet<>();
        for (Row r : rows) {
            if (r.active() > 0 && r.active() <= end) {
                started.add(r.id());
            }
            if (r.clear() > 0) {
                cleared.add(r.id());
            }
        }
        Set<String> out = new java.util.LinkedHashSet<>();
        for (String id : started) {
            if (!cleared.contains(id) && (activeNow == null || !activeNow.contains(id))) {
                out.add(id);
            }
        }
        return out;
    }

    /**
     * The rows of the pens' alarms (only the events in {@code only}, when given), noting each
     * event's source; true when MAX_ROWS was reached.
     */
    private static boolean rows(Iterable<AlarmEvent> result, List<TagRef> tags, List<Row> out, Set<String> only,
            Map<String, QualifiedPath> sourceOf) {
        int scanned = 0;
        for (AlarmEvent e : result) {
            TagRef tag = match(e.getSource(), tags);
            if (tag == null) {
                continue;
            }
            if (++scanned > MAX_ROWS || out.size() >= MAX_ROWS) {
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
