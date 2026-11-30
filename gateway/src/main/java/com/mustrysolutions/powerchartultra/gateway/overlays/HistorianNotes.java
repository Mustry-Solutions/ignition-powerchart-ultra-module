package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.List;
import java.util.PriorityQueue;
import java.util.UUID;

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
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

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

    public HistorianNotes(Store store) {
        this(store, HistoryService.Threads.NONE, Long.MAX_VALUE);
    }

    /**
     * Notes whose every read and write takes its place on the query threads by the tag's historian
     * ({@code threads}, see {@code QueryThreads}), for a request answered at {@code deadline}: one
     * the historian never ends is counted there as held, and a historian that holds too many has
     * its notes refused at once.
     */
    public HistorianNotes(Store store, HistoryService.Threads threads, long deadline) {
        this.store = store;
        this.threads = threads;
        this.deadline = deadline;
    }

    /** One read of the historian, in its place on the query threads. */
    private <T> T placed(TagRef tag, java.util.function.Supplier<T> call) {
        return inPlace(threads.enter(tag, deadline), call);
    }

    /**
     * The last checks right before a note is written, once its place on the query threads is
     * taken: the grant as it is now. Reads nothing, so nothing waits between it and the write.
     */
    @FunctionalInterface
    public interface Guard {
        void check() throws Exception;
    }

    /**
     * One write to the historian: its place on the query threads taken first, by the historian the
     * tag was allowed on (no tag read, so nothing waits after it), then {@code guard} and the
     * deadline, then the write. A write whose grant went or whose request has answered never starts.
     */
    private List<QualifiedValue> written(Allowed target, Guard guard, java.util.function.Supplier<List<QualifiedValue>> call)
            throws Exception {
        AutoCloseable place = threads.enter(target.tag(), target.historian(), deadline);
        try {
            guard.check();
            if (pastDeadline()) {
                throw new HistoryService.TimedOut();
            }
        } catch (Exception e) {
            leave(place);
            throw e;
        }
        return inPlace(place, call);
    }

    private static <T> T inPlace(AutoCloseable place, java.util.function.Supplier<T> call) {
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
     * The notes on the tags that touch [start, end]: a point note inside it, a range note that
     * overlaps it. Each tag is read on its own, so a note is always tied to the pen it belongs to.
     * A tag whose historian keeps no notes is reported in {@code failed}, the others still show.
     * Only the newest {@link #MAX_NOTES} over every tag are kept while they are read (the rest are
     * dropped as they come, {@code truncated} says so), and no tag's read starts past the deadline.
     */
    public JsonObject query(List<TagRef> tags, long start, long end) {
        PriorityQueue<Found> kept = new PriorityQueue<>(OLDEST_FIRST);
        boolean truncated = false;
        long seq = 0;
        JsonArray failed = new JsonArray();
        for (TagRef tag : tags) {
            if (pastDeadline()) {
                throw new HistoryService.TimedOut();
            }
            List<Annotation> found;
            try {
                found = placed(tag, () -> store.query(HistoryService.qualified(tag), new Date(start), new Date(end)));
            } catch (HistoryService.Busy e) {
                JsonObject f = new JsonObject();
                f.addProperty("path", tag.full());
                f.addProperty("message", e.getMessage());
                failed.add(f);
                continue;
            } catch (HistoryService.TimedOut e) {
                throw e;
            } catch (RuntimeException e) {
                JsonObject f = new JsonObject();
                f.addProperty("path", tag.full());
                // (Its own text stays in the log: a historian's message can name hosts and tables.)
                log.debugf("Notes of %s could not be read: %s", tag.full(), e.toString());
                f.addProperty("message", "This tag's historian could not give its notes.");
                failed.add(f);
                continue;
            }
            if (found == null) {
                continue;
            }
            for (Annotation a : found) {
                if (a == null || a.isDeleted() || a.getRangeStart() == null) {
                    continue;
                }
                long t = a.getRangeStart().getTime();
                Date endDate = a.getRangeEnd();
                long e = endDate == null ? t : endDate.getTime();
                if (t > end || e < start) {
                    continue;
                }
                Found n = new Found(t, seq++, tag, a, e);
                if (kept.size() < MAX_NOTES) {
                    kept.add(n);
                    continue;
                }
                truncated = true;
                if (OLDEST_FIRST.compare(n, kept.peek()) > 0) {
                    kept.poll();
                    kept.add(n);
                }
            }
        }
        List<Found> items = new ArrayList<>(kept);
        items.sort(OLDEST_FIRST);
        JsonArray out = new JsonArray();
        for (Found n : items) {
            out.add(json(n));
        }
        JsonObject result = new JsonObject();
        result.add("items", out);
        result.add("failed", failed);
        result.addProperty("truncated", truncated);
        return result;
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
     * note at {@code time}, or a range note to {@code endTime}. With an {@code id} the existing note
     * is replaced. {@code guard} is asked right before the write (see {@link #written}). Returns the
     * note's id.
     */
    public String save(Allowed target, String id, long time, Long endTime, String text, Guard guard) throws Exception {
        return save(target, id, null, time, endTime, text, guard);
    }

    /**
     * As above, a change keeping the type the note has ({@code type}, see {@link #typeKept}): a
     * script's own type (say "batch") stays that, a note or range is stored as what it is now.
     */
    public String save(Allowed target, String id, String type, long time, Long endTime, String text, Guard guard)
            throws Exception {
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
        UUID storageId = id == null || id.isBlank() ? UUID.randomUUID() : parseId(id);
        Annotation.Builder b = Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(typeKept(type, endTime != null))
            .start(new Date(time))
            .data(clean)
            .storageId(storageId);
        if (endTime != null) {
            b.end(new Date(endTime));
        }
        Annotation note = b.build();
        check(written(target, guard, () -> store.store(List.of(note))));
        return storageId.toString();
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
     * Whether the note of this id is on this tag starting at {@code time}, as the tag's historian has
     * it now (see {@link #found}).
     */
    public boolean holds(TagRef tag, String id, long time) {
        return found(tag, id, time) != null;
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
        TagRef tag = target.tag();
        Annotation a = Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(AnnotationType.NOTE)
            .start(new Date(time))
            .storageId(parseId(id))
            .delete()
            .build();
        check(written(target, guard, () -> store.store(List.of(a))));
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
