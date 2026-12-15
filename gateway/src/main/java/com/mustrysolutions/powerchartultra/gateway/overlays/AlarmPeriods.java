package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import com.inductiveautomation.ignition.common.QualifiedPath;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * What an alarm overlay reads of the journal and the alarm periods it makes of it, with no
 * platform call of its own: the journal, the live status and the later clears come in through
 * {@link Journal}, {@link Status} and {@link Clears} ({@link AlarmOverlay} gives the platform's).
 *
 * <p>The journal is read in windows of bounded time, newest first, from the range's end back to a
 * week before its start (alarms still active at its start), at most {@link #MAX_ROWS} rows kept
 * over all of them, so a chattering alarm never has the platform load weeks of journal at once.
 * Events left without a clear are then looked up after the range: one by one by their event id,
 * which the journal asks its database for, or else in bounded windows earliest first. The
 * deadline is checked before every read ({@link Deadline}).
 */
final class AlarmPeriods {

    /** Most alarm periods one overlay answers, the newest. */
    static final int MAX_EVENTS = 2000;

    /** How far before the range the journal is read for alarms still active at its start. */
    static final long LOOKBACK_MS = 7 * 86_400_000L;

    /** How far after the range's end the journal is read for the clears of alarms spanning it. */
    static final long LATER_MS = 92 * 86_400_000L;

    /**
     * Most journal and status rows taken from one read of the platform, and kept over all the
     * windows of the range. {@code queryJournal} returns its whole result before the first row is
     * looked at, so what bounds the platform's own work is the time a window spans, not this.
     */
    static final int MAX_ROWS = 50_000;

    /** The first window read, newest first from the range's end, and earliest first after it. */
    static final long FIRST_WINDOW_MS = 3_600_000L;

    /** The longest window read: a window that held few rows is followed by one twice as long, up to this. */
    static final long MAX_WINDOW_MS = 4 * 86_400_000L;

    /** A window holding fewer rows than this is followed by a longer one. */
    static final int SPARSE_ROWS = MAX_ROWS / 8;

    /** Shortest window: one cut at {@link #MAX_ROWS} is read again at half its length down to this. */
    static final long MIN_PART_MS = 60_000;

    /** Most reads of the journal over the range and its week before. */
    static final int MAX_WINDOW_READS = 32;

    /** Most events whose later clear is asked for by their event id; past it they are read by window. */
    static final int MAX_EVENT_READS = 16;

    /** Most window reads of the journal for the later clears of one overlay's events. */
    static final int MAX_LATER_READS = 16;

    private AlarmPeriods() {}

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

    /** Reads the journal over [from, to] after the range for the rows of open events only. */
    interface Clears {
        /** The rows of one event, asked of the journal by its event id. */
        JournalRead event(String id, Map<String, QualifiedPath> sourceOf, long from, long to);

        /** The rows of these events, read by their sources in {@code sourceOf}. */
        JournalRead read(Set<String> events, Map<String, QualifiedPath> sourceOf, long from, long to);
    }

    /** Asked before every read: throws once the request's deadline has passed. */
    interface Deadline {
        void check();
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

        @Override
        public String toString() {
            return name + "[" + active + ", " + ack + ", " + clear + "]";
        }
    }

    /** What an overlay read: the rows, from where the journal was read, which events are active now (null: unknown), whether anything was cut. */
    record Gathered(List<Row> rows, long from, Set<String> activeNow, boolean truncated) {}

    /** The periods of an overlay, at most {@link #MAX_EVENTS}, and whether some were left out. */
    record Result(List<Period> periods, boolean truncated) {}

    /** The alarm periods of [start, end] at {@code now}: {@link #gather}, {@link #assemble}, the newest kept. */
    static Result read(Journal journal, Status status, Clears clears, Deadline deadline, long start, long end,
            long now) {
        Gathered g = gather(journal, status, clears, deadline, start, end, now);
        List<Period> periods = assemble(g.rows(), g.activeNow(), start, end, g.from());
        boolean truncated = g.truncated();
        if (periods.size() > MAX_EVENTS) {
            periods = newest(periods);
            truncated = true;
        }
        return new Result(periods, truncated);
    }

    /**
     * The rows of an overlay of [start, end] at {@code now}. The journal from a week before the
     * range through the range's end, newest first ({@link #windows}), so what happens after the
     * range never takes its place and a full journal keeps the newest. An alarm that went active
     * before the range and is still active comes from the live status. Then the events that went
     * active by the end, have no clear in the rows read and are not active now
     * ({@link #unclosed}) are looked up after the end ({@link #clearsAfter}): at most a quarter of
     * a year on, so an event a gateway restart left without a clear does not scan months of journal.
     */
    static Gathered gather(Journal journal, Status status, Clears clears, Deadline deadline, long start, long end,
            long now) {
        JournalRead read = windows(journal, deadline, start - LOOKBACK_MS, end);
        List<Row> rows = new ArrayList<>(read.rows());
        Map<String, QualifiedPath> sourceOf = new LinkedHashMap<>(read.sourceOf());
        boolean truncated = read.truncated();
        Set<String> activeNow = null;
        deadline.check();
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
        Set<String> open = unclosed(rows, activeNow, end, read.from());
        if (!open.isEmpty() && now > end) {
            JournalRead later = clearsAfter(clears, deadline, open, sourceOf, end, Math.min(now, end + LATER_MS));
            rows.addAll(later.rows());
            truncated |= later.truncated();
        }
        return new Gathered(rows, read.from(), activeNow, truncated);
    }

    /**
     * The journal over [from, to] in windows newest first: an hour from {@code to}, each window
     * that held fewer than {@link #SPARSE_ROWS} followed by one twice as long, up to
     * {@link #MAX_WINDOW_MS}. A window cut at {@link #MAX_ROWS} (where, the journal's own order
     * decides) is read again at half its length, its later half, down to {@link #MIN_PART_MS}. The
     * reads stop once {@link #MAX_ROWS} rows are kept, at {@link #MAX_WINDOW_READS} reads, or at a
     * part that short still cut: then the read says it was cut ({@code truncated}), and
     * {@code from} is where its whole windows reach, from where an alarm active before is drawn.
     */
    static JournalRead windows(Journal journal, Deadline deadline, long from, long to) {
        List<Row> rows = new ArrayList<>();
        Map<String, QualifiedPath> sourceOf = new LinkedHashMap<>();
        long reached = to;
        long span = FIRST_WINDOW_MS;
        int reads = 0;
        boolean cut = false;
        while (reached > from) {
            if (reads >= MAX_WINDOW_READS) {
                cut = true;
                break;
            }
            long f = Math.max(from, reached - span);
            deadline.check();
            JournalRead r = journal.read(f, reached);
            reads++;
            if (r.truncated() && reached - f > MIN_PART_MS) {
                span = Math.max(MIN_PART_MS, (reached - f) / 2);
                continue;
            }
            if (rows.size() + r.rows().size() > MAX_ROWS) {
                cut = true;
                break;
            }
            rows.addAll(r.rows());
            r.sourceOf().forEach(sourceOf::putIfAbsent);
            reached = f;
            if (r.truncated()) {
                // (A minute still holding too many rows: kept as read, and no further back.)
                cut = true;
                break;
            }
            if (r.rows().size() < SPARSE_ROWS) {
                span = Math.min(MAX_WINDOW_MS, span * 2);
            }
        }
        return new JournalRead(reached, rows, sourceOf, cut);
    }

    /**
     * The later rows of these open events over [from, to]. An event the journal can be asked for
     * by its id ({@link #askable}) is read on its own, when at most {@link #MAX_EVENT_READS} are:
     * its few rows, whatever else the journal holds. The others are read by their sources in
     * windows earliest first, an hour first, each that held few rows followed by one twice as long
     * up to {@link #MAX_WINDOW_MS}, one cut at {@link #MAX_ROWS} read again at half its length (the
     * clear an event looks for is its first after {@code from}), while events are still open, at
     * most {@link #MAX_LATER_READS} reads. Cut ({@code truncated}) when a part of a minute still
     * held too many rows, or the reads ran out before {@code to} with events still open.
     */
    static JournalRead clearsAfter(Clears clears, Deadline deadline, Set<String> open,
            Map<String, QualifiedPath> sourceOf, long from, long to) {
        List<Row> rows = new ArrayList<>();
        Set<String> left = new LinkedHashSet<>(open);
        boolean cut = false;
        List<String> byId = open.stream().filter(AlarmPeriods::askable).toList();
        if (byId.size() <= MAX_EVENT_READS) {
            for (String id : byId) {
                deadline.check();
                JournalRead r = clears.event(id, sourceOf, from, to);
                rows.addAll(r.rows());
                cut |= r.truncated();
                // (Read whole over [from, to]: its clear is there or not within reach.)
                left.remove(id);
            }
        }
        int reads = 0;
        long f = from;
        long span = FIRST_WINDOW_MS;
        while (f < to && !left.isEmpty()) {
            if (reads >= MAX_LATER_READS) {
                break;
            }
            long t = Math.min(to, f + span);
            deadline.check();
            JournalRead r = clears.read(Set.copyOf(left), sourceOf, f, t);
            reads++;
            if (r.truncated() && t - f > MIN_PART_MS) {
                span = Math.max(MIN_PART_MS, (t - f) / 2);
                continue;
            }
            rows.addAll(r.rows());
            for (Row x : r.rows()) {
                if (x.clear() > 0) {
                    left.remove(x.id());
                }
            }
            cut |= r.truncated();
            f = t;
            if (r.rows().size() < SPARSE_ROWS) {
                span = Math.min(MAX_WINDOW_MS, span * 2);
            }
        }
        if (!left.isEmpty() && f < to) {
            cut = true;
        }
        return new JournalRead(from, rows, sourceOf, cut);
    }

    /**
     * Whether the journal can be asked for this event by its id: the platform's event ids are
     * UUIDs, written out in full (an id made here of the tag, name and time is not one).
     */
    static boolean askable(String id) {
        try {
            return UUID.fromString(id).toString().equalsIgnoreCase(id);
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    /** Whether an alarm period [active, clear] (clear 0: not cleared) overlaps [start, end]. */
    static boolean overlaps(long active, long clear, long start, long end) {
        return active > 0 && active <= end && (clear <= 0 || clear >= start);
    }

    /**
     * Rows grouped by event id, each transition its earliest. The one rule for an activation not
     * read: an event read with an acknowledgement or a clear but no activation went active before
     * {@code readFrom}, where the journal was read from, and counts as active from there (drawn from
     * there, not lost). {@link #assemble} and {@link #unclosed} both take it from here.
     */
    static Map<String, Period> byEvent(List<Row> rows, long readFrom) {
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
        for (Period p : byId.values()) {
            if (p.active <= 0 && (p.clear > 0 || p.ack > 0)) {
                p.active = readFrom;
            }
        }
        return byId;
    }

    /**
     * The periods that overlap the range, in order of their start ({@link #byEvent}). An event
     * without a clear time that went active before the range counts only if the alarm status says
     * it is still active ({@code activeNow}; null: status unknown, kept), since a gateway restart
     * can leave such an event without one.
     */
    static List<Period> assemble(List<Row> rows, Set<String> activeNow, long start, long end, long readFrom) {
        List<Period> out = new ArrayList<>();
        for (Map.Entry<String, Period> e : byEvent(rows, readFrom).entrySet()) {
            Period p = e.getValue();
            if (!overlaps(p.active, p.clear, start, end)) {
                continue;
            }
            if (p.clear <= 0 && p.active < start && activeNow != null && !activeNow.contains(e.getKey())) {
                continue;
            }
            out.add(p);
        }
        out.sort(Comparator.comparingLong(p -> p.active));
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
     * Events that went active by the end of the range (by {@link #byEvent}'s rule, so one read
     * with only its acknowledgement too), carry no clear time in the rows read, and are not active
     * now (or the status is unknown): their clear came later.
     */
    static Set<String> unclosed(List<Row> rows, Set<String> activeNow, long end, long readFrom) {
        Set<String> out = new LinkedHashSet<>();
        for (Map.Entry<String, Period> e : byEvent(rows, readFrom).entrySet()) {
            Period p = e.getValue();
            if (p.active > 0 && p.active <= end && p.clear <= 0
                && (activeNow == null || !activeNow.contains(e.getKey()))) {
                out.add(e.getKey());
            }
        }
        return out;
    }
}
