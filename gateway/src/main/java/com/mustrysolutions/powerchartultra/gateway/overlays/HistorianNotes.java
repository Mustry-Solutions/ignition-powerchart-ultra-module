package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.PriorityQueue;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.AnnotationType;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.TypeFilter;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;

/**
 * Notes on the chart are the 8.3 historian's annotations on the pens' tags: the same records
 * {@code system.historian.storeAnnotations} writes and {@code system.historian.queryAnnotations}
 * reads, kept by the historian that stores the tag (Core, SQL, TimescaleDB, ...). A note made in
 * a chart shows in every other chart and script, and the other way round.
 */
public final class HistorianNotes {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Notes");

    /** Most notes returned for one read; older ones in the range are dropped first. */
    public static final int MAX_NOTES = 1000;

    /** Longest note text kept. */
    public static final int MAX_TEXT = 1000;

    /** What the historian does; a test replaces it. */
    public interface Store {
        List<Annotation> query(QualifiedPath path, Date start, Date end);

        List<QualifiedValue> store(List<Annotation> annotations);
    }

    public static Store of(TagHistoryManager history) {
        return new Store() {
            @Override
            public List<Annotation> query(QualifiedPath path, Date start, Date end) {
                return history.queryAnnotations(List.of(path), start, end, TypeFilter.ALL);
            }

            @Override
            public List<QualifiedValue> store(List<Annotation> annotations) {
                return history.storeAnnotations(annotations);
            }
        };
    }

    private final Store store;
    private final HistoryService.Threads threads;
    private final long deadline;
    private final NoteMoves moves;

    /**
     * Notes whose every read and write takes its place on the query threads by the tag's historian
     * ({@code threads}, see {@code QueryThreads}), for a request answered at {@code deadline}: one
     * the historian never ends is counted there as held, and a historian that holds too many has
     * its notes refused at once.
     */
    public HistorianNotes(Store store, HistoryService.Threads threads, long deadline) {
        this(store, threads, deadline, NoteMoves.GATEWAY);
    }

    /** As above, with the moves of notes this gateway makes kept in {@code moves}. */
    HistorianNotes(Store store, HistoryService.Threads threads, long deadline, NoteMoves moves) {
        this.store = store;
        this.threads = threads;
        this.deadline = deadline;
        this.moves = moves;
    }

    /** One read of the historian, in its place on the query threads. */
    private <T> T placed(TagRef tag, Supplier<T> call) {
        return inPlace(threads.enter(tag, deadline), call);
    }

    /**
     * The last checks right before a note is written, once its place on the query threads is
     * taken: the grant as it is now, for the tag as it was last allowed ({@code target}). Reads
     * nothing, so nothing waits between it and the write.
     */
    @FunctionalInterface
    public interface Guard {
        void check(Allowed target) throws Exception;
    }

    /**
     * The tag's read permissions under the session's levels now and its historian read again (one
     * bounded read), still the historian {@code target} was allowed on: the tag as allowed now.
     * Asked after the last read a move makes before each of its writes.
     */
    @FunctionalInterface
    public interface Recheck {
        Allowed again(Allowed target) throws Exception;
    }

    /**
     * One write to the historian: its place on the query threads taken first, by the historian the
     * tag was allowed on (no tag read, so nothing waits after it), then {@code guard} and the
     * deadline, then the write. A write whose grant went or whose request has answered never starts.
     */
    private List<QualifiedValue> written(Allowed target, Guard guard, Supplier<List<QualifiedValue>> call)
            throws Exception {
        AutoCloseable place = threads.enter(target.tag(), target.historian(), deadline);
        try {
            guard.check(target);
            if (pastDeadline()) {
                throw new HistoryService.TimedOut();
            }
        } catch (Exception e) {
            leave(place);
            throw e;
        }
        return inPlace(place, call);
    }

    private static <T> T inPlace(AutoCloseable place, Supplier<T> call) {
        try {
            return call.get();
        } finally {
            leave(place);
        }
    }

    private static void leave(AutoCloseable place) {
        try {
            place.close();
        } catch (Exception ignored) {
            // (Leaving a place does not fail.)
        }
    }

    /** A note found, until the answer is put together: {@code seq} keeps the order it was read in. */
    private record Found(long time, long seq, TagRef tag, Annotation note, long end) {}

    /** Older first, and of one time the one read first: the first to go once there are too many. */
    private static final Comparator<Found> OLDEST_FIRST = Comparator.comparingLong(Found::time)
        .thenComparingLong(Found::seq);

    /**
     * Most notes the historians hand over for one read, over every tag and window: the platform
     * gives each window's notes as a whole list, so this bounds what one read holds. Past it the
     * read stops, the answer {@code truncated}.
     */
    static final int READ_BUDGET = 50 * MAX_NOTES;

    /**
     * The first window of a tag's notes, read back from the range's end: a day, or the whole range
     * when it is shorter (a live chart's range is one read per tag).
     */
    static final long FIRST_WINDOW_MS = 86_400_000L;

    /** The shortest window a tag's notes are read in, however many one holds. */
    static final long MIN_WINDOW_MS = 1_000L;

    /**
     * The next window's length after one of {@code length} gave {@code read} notes: longer while
     * they are few, shorter once they are many, so that each holds about as many as are kept.
     */
    static long nextWindow(long length, int read) {
        if (read > MAX_NOTES) {
            return Math.max(MIN_WINDOW_MS, length / 2);
        }
        if (read < MAX_NOTES / 10) {
            return length > Long.MAX_VALUE / 4 ? Long.MAX_VALUE / 2 : length * 4;
        }
        return read < MAX_NOTES / 4 && length <= Long.MAX_VALUE / 2 ? length * 2 : length;
    }

    /** What identifies one note in two windows: its storage id, else all it holds. */
    private static String key(Annotation a, long t, long e) {
        if (a.hasStorageId()) {
            return a.getStorageId().toString();
        }
        return t + "|" + e + "|" + a.getType() + "|" + a.getData();
    }

    /** The newest notes, at most {@code cap}: {@code n} offered, false when one went for it. */
    private static boolean keep(PriorityQueue<Found> kept, Found n, int cap) {
        if (kept.size() < cap) {
            kept.add(n);
            return true;
        }
        if (!kept.isEmpty() && OLDEST_FIRST.compare(n, kept.peek()) > 0) {
            kept.poll();
            kept.add(n);
        }
        return false;
    }

    /**
     * The notes on the tags that touch [start, end]: a point note inside it, a range note that
     * overlaps it. Each tag is read on its own, so a note is always tied to the pen it belongs to.
     * A tag whose historian keeps no notes is reported in {@code failed}, the others still show.
     *
     * <p>The notes that touch the focus, [focusStart, focusEnd] (the range on screen, within the
     * range read; outside it or empty, the whole range), are read first and have the whole
     * allowance, {@link #MAX_NOTES}; the rest of the range, the margin, only fills what they leave.
     * So the notes on screen are never put out by the margin's.
     *
     * <p>The platform's annotation read has no paging and no limit (8.3.6): it hands over every
     * note of the range at once. So each tag is read in windows newest first, from the range's
     * end, each window as long as its notes allow ({@link #nextWindow}), a note seen in two windows
     * (a range note, or one on their edge) kept once. Only the newest notes the allowance holds over
     * every tag are kept; a tag's older windows are left unread once some are known to be left out
     * and none of them could be among the kept ones. The read stops once the historians handed over
     * {@link #READ_BUDGET} notes, and no window's read starts past the deadline. {@code truncated}
     * says some of the range's notes are not in the answer.
     */
    public JsonObject query(List<TagRef> tags, long start, long end, long focusStart, long focusEnd) {
        long fs = Math.max(start, focusStart);
        long fe = Math.min(end, focusEnd);
        if (fs > fe) {
            fs = start;
            fe = end;
        }
        Reading reading = new Reading();
        PriorityQueue<Found> focus = reading.pass(tags, List.of(new long[] {fs, fe}), MAX_NOTES, null);
        List<long[]> margin = new ArrayList<>();
        if (fe < end) {
            margin.add(new long[] {fe, end});
        }
        if (start < fs) {
            margin.add(new long[] {start, fs});
        }
        List<Found> items = new ArrayList<>(focus);
        if (!margin.isEmpty()) {
            items.addAll(reading.pass(tags, margin, MAX_NOTES - focus.size(), new long[] {fs, fe}));
        }
        items.sort(OLDEST_FIRST);
        JsonArray out = new JsonArray();
        for (Found n : items) {
            out.add(json(n));
        }
        JsonObject result = new JsonObject();
        result.add("items", out);
        result.add("failed", reading.failed);
        result.addProperty("truncated", reading.truncated);
        return result;
    }

    /** One notes read over its passes: what the historians handed over, the tags that failed, whether some were left out. */
    private final class Reading {
        long seq;
        int read;
        boolean truncated;
        final JsonArray failed = new JsonArray();
        /** The tags reported failed: not read again. */
        final Set<TagRef> failing = new HashSet<>();

        /**
         * The newest notes of the tags, at most {@code cap} over all of them, that touch one of
         * {@code ranges} (each [from, to], the newest first) and not {@code skip} (the focus, read
         * in a pass of its own; null for none).
         */
        PriorityQueue<Found> pass(List<TagRef> tags, List<long[]> ranges, int cap, long[] skip) {
            PriorityQueue<Found> kept = new PriorityQueue<>(OLDEST_FIRST);
            tags:
            for (TagRef tag : tags) {
                if (failing.contains(tag)) {
                    continue;
                }
                if (read >= READ_BUDGET) {
                    truncated = true;
                    break;
                }
                PriorityQueue<Found> own = new PriorityQueue<>(OLDEST_FIRST);
                boolean cut = false;
                // (The keys of the notes in own: a note in two windows is kept once.)
                Set<String> seen = new HashSet<>();
                ranges:
                for (long[] range : ranges) {
                    long start = range[0];
                    long end = range[1];
                    long to = end;
                    long length = FIRST_WINDOW_MS;
                    while (true) {
                        if (pastDeadline()) {
                            throw new HistoryService.TimedOut();
                        }
                        long from = to - start <= length ? start : to - length;
                        long windowStart = from;
                        long windowEnd = to;
                        List<Annotation> found;
                        try {
                            found = placed(tag, () -> store.query(HistoryService.qualified(tag), new Date(windowStart),
                                new Date(windowEnd)));
                        } catch (HistoryService.Busy e) {
                            fail(tag, e.getMessage());
                            continue tags;
                        } catch (HistoryService.TimedOut e) {
                            throw e;
                        } catch (RuntimeException e) {
                            // (Its own text stays in the log: a historian's message can name hosts and tables.)
                            log.debugf("Notes of %s could not be read: %s", tag.full(), e.toString());
                            fail(tag, "This tag's historian could not give its notes.");
                            continue tags;
                        }
                        int got = found == null ? 0 : found.size();
                        read += got;
                        for (Annotation a : found == null ? List.<Annotation>of() : found) {
                            if (a == null || a.isDeleted() || a.getRangeStart() == null) {
                                continue;
                            }
                            long t = a.getRangeStart().getTime();
                            Date endDate = a.getRangeEnd();
                            long e = endDate == null ? t : endDate.getTime();
                            String k = key(a, t, e);
                            if (t > end || e < start || seen.contains(k)
                                    || (skip != null && t <= skip[1] && e >= skip[0])) {
                                continue;
                            }
                            // (Only the notes this tag keeps are remembered, so a dense window holds no more
                            // than those: one left out, or put out by a newer one, would be left out again.)
                            Found n = new Found(t, seq++, tag, a, e);
                            if (own.size() < cap) {
                                own.add(n);
                                seen.add(k);
                            } else {
                                cut = true;
                                if (!own.isEmpty() && OLDEST_FIRST.compare(n, own.peek()) > 0) {
                                    Found out = own.poll();
                                    seen.remove(key(out.note(), out.time(), out.end()));
                                    own.add(n);
                                    seen.add(k);
                                }
                            }
                        }
                        if (cut && cap == 0) {
                            // (Nothing of this pass can be kept: that some are left out is all there is to know.)
                            break ranges;
                        }
                        if (from <= start) {
                            break;
                        }
                        if (read >= READ_BUDGET) {
                            // (Older notes of this tag, and every later tag's, left unread.)
                            cut = true;
                            break ranges;
                        }
                        // (Once some are known to be left out, a window whose every note is older than
                        // the oldest kept is not read: none of its notes would be.)
                        boolean known = truncated || cut || kept.size() + own.size() > cap;
                        long floor = Long.MIN_VALUE;
                        if (kept.size() == cap && !kept.isEmpty()) {
                            floor = kept.peek().time();
                        }
                        if (own.size() == cap && !own.isEmpty()) {
                            floor = Math.max(floor, own.peek().time());
                        }
                        if (known && from < floor) {
                            cut = true;
                            break ranges;
                        }
                        to = from;
                        length = nextWindow(length, got);
                    }
                }
                truncated |= cut;
                for (Found n : own) {
                    truncated |= !keep(kept, n, cap);
                }
            }
            return kept;
        }

        private void fail(TagRef tag, String message) {
            failing.add(tag);
            failed.add(failure(tag, message));
        }
    }

    private static JsonObject failure(TagRef tag, String message) {
        JsonObject f = new JsonObject();
        f.addProperty("path", tag.full());
        f.addProperty("message", message);
        return f;
    }

    private static JsonObject json(Found n) {
        Annotation a = n.note();
        JsonObject o = new JsonObject();
        o.addProperty("id", a.hasStorageId() ? a.getStorageId().toString() : "");
        o.addProperty("path", n.tag().full());
        o.addProperty("type", a.getType() == null ? "" : a.getType());
        o.addProperty("time", n.time());
        if (a.getRangeEnd() != null && n.end() > n.time()) {
            o.addProperty("endTime", n.end());
        }
        o.addProperty("text", a.getData() == null ? "" : a.getData());
        return o;
    }

    private boolean pastDeadline() {
        return deadline != Long.MAX_VALUE && System.currentTimeMillis() >= deadline;
    }

    /**
     * Stores a note on a tag ({@code target}: the tag and the historian it was allowed on): a point
     * note at {@code time}, or a range note to {@code endTime}. {@code was} is the note it changes,
     * as its historian has it now (see {@link #found}); null for a new one. A change keeps the type
     * the note has ({@code type}, see {@link #typeKept}): a script's own type (say "batch") stays
     * that, a note or range is stored as what it is now. {@code guard} is asked right before each
     * write (see {@link #written}). Returns the note's id.
     *
     * <p>A historian stores an annotation it is handed as a new one, also one with the id of a note
     * it keeps (the Core historian then lists both, 8.3.6); only one marked as updated replaces the
     * note of its id, and the Core historian's update changes its type and text, never its times. So
     * a change of the text keeps the note and its id, marked as updated; a change of its time or end
     * (a move) stores the note as a new one, with an id of its own, then removes the one it replaces,
     * in one place on the query threads. Before each of those two writes the tag's permissions and
     * historian are read again ({@code recheck}, after every other read the move made), then
     * {@code guard} and the deadline are asked with nothing read in between. Should the removal be
     * refused, fail or come back with a bad quality, the note is there twice, never lost: the note
     * stored at its new time is kept with its id, and the answer says the move is not complete
     * ({@link Saved#incomplete}), the reason logged under a reference. {@code stored} is told the
     * new note's id once it is stored, before the removal, so the request can answer with it
     * whatever the removal comes to.
     *
     * <p>Moves of one note are made one at a time over the gateway ({@link NoteMoves}), each waiting
     * for the one before at most until the deadline. A move asked again while its note is still at
     * its old time (the first answer lost, its removal not done, or the removal not yet listed by
     * the historian) stores no third note: the replacement a move of that note stored within
     * {@link NoteMoves#RETRY_WINDOW_MS}, for the same times, type and text, is taken by its id, also
     * when the historian does not list it yet (the Core historian's store and forward); else a note
     * on the tag at the new times with the same type and text, other than the one moved, is taken as
     * the one stored before ({@link #replacement}). Then only the removal is made.
     */
    public Saved save(Allowed target, Annotation was, String type, long time, Long endTime, String text,
            Recheck recheck, Guard guard, Consumer<String> stored) throws Exception {
        TagRef tag = target.tag();
        String clean = text == null ? "" : text.strip();
        if (clean.isEmpty()) {
            throw new Errors.Invalid("A note needs text.");
        }
        if (clean.length() > MAX_TEXT) {
            throw new Errors.Invalid("A note is at most " + MAX_TEXT + " characters.");
        }
        if (endTime != null && endTime <= time) {
            throw new Errors.Invalid("A note's end comes after its start.");
        }
        if (was != null && (!was.hasStorageId() || was.getRangeStart() == null)) {
            throw new Errors.Invalid("This note has no id to change it by.");
        }
        boolean inPlace = was != null && sameTimes(was, time, endTime);
        UUID storageId = inPlace ? was.getStorageId() : UUID.randomUUID();
        Annotation.Builder b = Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(typeKept(type, endTime != null))
            .start(new Date(time))
            .data(clean)
            .storageId(storageId);
        if (endTime != null) {
            b.end(new Date(endTime));
        }
        if (inPlace) {
            b.lastUpdated(new Date());
        }
        Annotation note = b.build();
        if (was == null || inPlace) {
            check(written(target, guard, () -> store.store(List.of(note))));
            return new Saved(storageId.toString(), null);
        }
        Annotation old = removal(tag, was.getStorageId(), was.getRangeStart().getTime());
        String move = NoteMoves.key(target.historian(), TagAccess.key(tag), was.getStorageId().toString());
        try (AutoCloseable one = moves.enter(move, deadline)) {
            NoteMoves.Accepted earlier = moves.accepted(move, time, endTime, note.getType(), clean);
            Annotation before = earlier != null ? null : replacement(tag, was, note);
            String id = earlier != null ? earlier.id() : (before != null ? before.getStorageId() : storageId).toString();
            boolean storeIt = earlier == null && before == null;
            // (The replacement looked up: the tag's permissions and historian read again, then only the
            // grant and the deadline before the write.)
            Allowed now = recheck.again(target);
            String[] incomplete = {null};
            written(now, guard, () -> {
                if (storeIt) {
                    check(store.store(List.of(note)));
                }
                moves.accept(move, id, time, endTime, note.getType(), clean);
                stored.accept(id);
                // (The new note is stored; the removal is a write of its own, so the tag is read again and
                // the grant and the deadline asked again right before it. Refused, the note stays at its
                // old time too.)
                try {
                    guard.check(recheck.again(now));
                    if (pastDeadline()) {
                        throw new HistoryService.TimedOut();
                    }
                } catch (Exception e) {
                    incomplete[0] = notMoved("was not removed", e);
                    return List.of();
                }
                try {
                    check(store.store(List.of(old)));
                    moves.removed(was.getStorageId().toString());
                } catch (Exception e) {
                    incomplete[0] = notMoved("could not be removed", e);
                }
                return List.of();
            });
            return new Saved(id, incomplete[0]);
        }
    }

    /**
     * A note the historian keeps on the tag where {@code note} is to go (its start, its end or none,
     * its type and its text), other than {@code was}, the note moved: the replacement a move asked
     * before stored already. Null when there is none.
     */
    private Annotation replacement(TagRef tag, Annotation was, Annotation note) {
        long time = note.getRangeStart().getTime();
        Long end = note.getRangeEnd() == null ? null : note.getRangeEnd().getTime();
        List<Annotation> found = placed(tag, () -> store.query(HistoryService.qualified(tag), new Date(time - 1),
            new Date(time + 1)));
        for (Annotation a : found == null ? List.<Annotation>of() : found) {
            if (a != null && !a.isDeleted() && a.hasStorageId() && !a.getStorageId().equals(was.getStorageId())
                    && a.getRangeStart() != null && sameTimes(a, time, end)
                    && note.getType().equalsIgnoreCase(a.getType() == null ? "" : a.getType().strip())
                    && note.getData().equals(a.getData() == null ? "" : a.getData().strip())) {
                return a;
            }
        }
        return null;
    }

    /**
     * A note stored: its id, and for a move whose removal of the note at its old time did not
     * happen, why ({@code incomplete}, null when the note is where it was asked to be and only there).
     */
    public record Saved(String id, String incomplete) {}

    /**
     * A move whose note is stored at its new time while whether the note at its old time was removed
     * is not known: the request ran out of time, or failed, before the removal ended.
     */
    public static final String MOVE_UNKNOWN = "The note was stored at its new time, but the move may not be complete: "
        + "the note at its old time was not yet removed when the request ended. Read the notes again to see.";

    private static final String NOT_MOVED = "The note was stored at its new time, but the move is not complete: "
        + "the note at its old time ";

    /**
     * Why the removal of a moved note's old one did not happen, as the person at the chart is told,
     * logged under a reference: a refusal of the module's own as it is, any other failure only by
     * its reference.
     */
    private static String notMoved(String what, Exception e) {
        if (e instanceof Errors.Told || e instanceof SecurityException || e instanceof HistoryService.TimedOut
                || e instanceof com.mustrysolutions.powerchartultra.gateway.charts.ChartException) {
            String ref = Errors.noted(log, "A moved note's old one " + what, e);
            String why = Errors.messageOf(e);
            return NOT_MOVED + what + ": " + why + (why.endsWith(".") ? "" : ".") + " (Reference " + ref + ".)";
        }
        return NOT_MOVED + what + ": " + Errors.logged(log, "The removal failed", e);
    }

    /** Whether the note keeps its start and its end (or stays a point note). */
    static boolean sameTimes(Annotation was, long time, Long endTime) {
        long start = was.getRangeStart().getTime();
        Date e = was.getRangeEnd();
        boolean point = e == null || e.getTime() <= start;
        return start == time && (endTime == null ? point : !point && e.getTime() == endTime);
    }

    /**
     * The type a note is stored with: the one it has ({@code had}) when that is neither a note nor a
     * range (a type of a script's own), else a range or a note as it is now.
     */
    static String typeKept(String had, boolean range) {
        String t = had == null ? "" : had.strip();
        if (t.isEmpty() || t.equalsIgnoreCase(AnnotationType.NOTE.getType())
                || t.equalsIgnoreCase(AnnotationType.RANGE.getType())) {
            return (range ? AnnotationType.RANGE : AnnotationType.NOTE).getType();
        }
        return t;
    }

    /**
     * The note of this id on this tag starting at {@code time}, as the tag's historian has it now:
     * read through the historian's annotations of that tag, at that time only. Null when it is not there.
     */
    public Annotation found(TagRef tag, String id, long time) {
        UUID want = parseId(id);
        List<Annotation> found = placed(tag, () -> store.query(HistoryService.qualified(tag), new Date(time - 1),
            new Date(time + 1)));
        if (found == null) {
            return null;
        }
        for (Annotation a : found) {
            if (a != null && !a.isDeleted() && a.hasStorageId() && want.equals(a.getStorageId())
                    && a.getRangeStart() != null && a.getRangeStart().getTime() == time) {
                return a;
            }
        }
        return null;
    }

    /** Removes a note from a tag, {@code guard} asked right before the write as {@link #save} does. */
    public void delete(Allowed target, String id, long time, Guard guard) throws Exception {
        Annotation a = removal(target.tag(), parseId(id), time);
        check(written(target, guard, () -> store.store(List.of(a))));
        // (A move asked again never takes a removed note as its replacement.)
        moves.removed(a.getStorageId().toString());
    }

    /** The removal of the note of this id on this tag, starting at {@code time}. */
    private static Annotation removal(TagRef tag, UUID id, long time) {
        return Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(AnnotationType.NOTE)
            .start(new Date(time))
            .storageId(id)
            .delete()
            .build();
    }

    private static UUID parseId(String id) {
        try {
            return UUID.fromString(id.trim());
        } catch (IllegalArgumentException e) {
            // (The JDK's refusal of the text, said as the module's own.)
            throw new Errors.Invalid("Not a note id: " + id);
        }
    }

    /** A bad quality from the historian is a failure the user sees, not a silent loss. */
    private static void check(List<QualifiedValue> results) {
        if (results == null) {
            return;
        }
        for (QualifiedValue q : results) {
            if (q != null && q.getQuality() != null && !q.getQuality().isGood()) {
                throw new Errors.Told("The historian did not store the note: " + q.getQuality());
            }
        }
    }
}
