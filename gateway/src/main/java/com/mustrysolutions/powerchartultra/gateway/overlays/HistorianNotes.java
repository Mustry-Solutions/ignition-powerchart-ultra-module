package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.Date;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.QualifiedPath;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.model.values.QualifiedValue;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.AnnotationType;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.TypeFilter;
import com.inductiveautomation.ignition.common.util.LoggerEx;
import com.inductiveautomation.ignition.gateway.historian.TagHistoryManager;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;

/**
 * Notes on the chart are the 8.3 historian's annotations on the pens' tags: the same records
 * {@code system.historian.storeAnnotations} writes and {@code system.historian.queryAnnotations}
 * reads, kept by the historian that stores the tag (Core, SQL, TimescaleDB, ...). A note made in
 * a chart shows in every other chart and script, and the other way round. Their writes are here,
 * each change and removal in its note's turn ({@link NoteMoves}); their reads, the windows and the
 * notes of the answer, are {@link NoteReads}'.
 */
public final class HistorianNotes {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Notes");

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

    /** As above, with the changes of notes this gateway makes kept in {@code moves}. */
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
     * taken and the tag read again ({@link Recheck}): the grant as it is now, for the tag as it was
     * last allowed ({@code target}). Reads nothing, so nothing waits between it and the write.
     */
    @FunctionalInterface
    public interface Guard {
        void check(Allowed target) throws Exception;
    }

    /**
     * The tag's read permissions under the session's levels now and its historian read again (one
     * bounded read), still the historian {@code target} was allowed on: the tag as allowed now.
     * Asked before each write once its place on the query threads is taken, after every other read
     * the write makes (the historian its place is taken by too).
     */
    @FunctionalInterface
    public interface Recheck {
        Allowed again(Allowed target) throws Exception;
    }

    /**
     * One write to the historian, in this order: its place on the query threads taken first, by the
     * historian the tag was allowed on (with none named, by the tag's historian as last read from
     * it, which may wait for a tag read), then the tag's permissions and historian read again
     * ({@code recheck}), then {@code guard} and the deadline, then the write: so whatever the place
     * waited for, the write is allowed by what holds after it, and nothing is read between the last
     * check and the write. A write whose grant went or whose request has answered never starts.
     */
    private List<QualifiedValue> written(Allowed target, Recheck recheck, Guard guard,
            Supplier<List<QualifiedValue>> call) throws Exception {
        AutoCloseable place = threads.enter(target.tag(), target.historian(), deadline);
        try {
            allowedNow(target, recheck, guard);
        } catch (Exception e) {
            leave(place);
            throw e;
        }
        return inPlace(place, call);
    }

    /** In a write's place: the tag read again, then the grant and the deadline, nothing read after. */
    private void allowedNow(Allowed target, Recheck recheck, Guard guard) throws Exception {
        guard.check(recheck.again(target));
        if (pastDeadline()) {
            throw new HistoryService.TimedOut();
        }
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

    /**
     * The notes on the tags that touch [start, end], those of [focusStart, focusEnd] first, as
     * {@link NoteReads#query} reads and selects them, each window read in its place on the query
     * threads.
     */
    public JsonObject query(List<TagRef> tags, long start, long end, long focusStart, long focusEnd) {
        return new NoteReads((tag, from, to) -> placed(tag, () -> store.query(HistoryService.qualified(tag),
            new Date(from), new Date(to))), deadline).query(tags, start, end, focusStart, focusEnd);
    }

    private boolean pastDeadline() {
        return deadline != Long.MAX_VALUE && System.currentTimeMillis() >= deadline;
    }

    /**
     * Stores a new note on a tag ({@code target}: the tag and the historian it was allowed on): a
     * point note at {@code time}, or a range note to {@code endTime}, of {@code type} (see
     * {@link #typeKept}; null: a note or a range as it is). Once its place on the query threads is
     * taken, {@code recheck} reads the tag again and {@code guard} is asked right before the write
     * (see {@link #written}). Returns the note's id and type.
     */
    public Saved add(Allowed target, String type, long time, Long endTime, String text, Recheck recheck, Guard guard)
            throws Exception {
        String clean = checked(time, endTime, text);
        String kept = typeKept(type, endTime != null);
        UUID storageId = UUID.randomUUID();
        Annotation note = note(target.tag(), storageId, kept, time, endTime, clean, false);
        check(written(target, recheck, guard, () -> store.store(List.of(note))));
        return new Saved(storageId.toString(), kept, null);
    }

    /**
     * Changes the note {@code id} that its tag's historian keeps at {@code noteTime}: to a point note
     * at {@code time}, or a range note to {@code endTime}, with {@code text}. The note keeps the type
     * it has (see {@link #typeKept}): a script's own type (say "batch") stays that, a note or range
     * is stored as what it is now. Returns its id and type.
     *
     * <p>Every change and removal of a note is made in its turn over the gateway, whatever
     * configuration it comes through ({@link NoteMoves}, by the note's tag and id), each waiting for
     * the one before at most until the deadline, so a text edit never writes a note a move took away
     * meanwhile. In its turn, first, a move asked again (the first answer lost, its removal not done,
     * or the note not yet listed by the historian, or no longer) stores no third note: the
     * replacement the gateway recorded for a move of that note from the same time to the same times
     * and text within {@link NoteMoves#RETRY_WINDOW_MS} is taken by its id, also when the historian
     * does not list it yet (the Core historian's store and forward) or no longer lists the note it
     * moved, and only the removal is made, unless that was done already. That retry takes the turn of
     * the replacement too, and reads it again first: the note at its old time is removed only while
     * the historian lists the replacement and nothing on this gateway took it away, else it is kept
     * and the answer says so ({@link #KEPT}). Any other change reads the
     * note again: one a move or a removal on this gateway took away within that window (the
     * historian may list it still) is refused as gone ({@link #GONE}), one its historian does not
     * have there as not there ({@link #NOT_THERE}), and one whose stored text is longer than
     * {@link #MAX_TEXT} characters as one a chart cannot edit ({@link #TOO_LONG}; a move asked again
     * reads the note at its old time again before its removal and keeps one that grew so meanwhile,
     * {@link #LONG_KEPT}), with nothing written. Then each write takes its
     * place on the query threads, the tag's permissions and historian are read again
     * ({@code recheck}), and {@code guard} and the deadline asked right before it with nothing read
     * in between ({@link #written}).
     *
     * <p>A historian stores an annotation it is handed as a new one, also one with the id of a note
     * it keeps (the Core historian then lists both, 8.3.6); only one marked as updated replaces the
     * note of its id, and the Core historian's update changes its type and text, never its times. So
     * a change of the text keeps the note and its id, marked as updated; a change of its time or end
     * (a move) stores the note as a new one, with an id of its own, then removes the one it replaces,
     * in one place on the query threads, the tag read again ({@code recheck}) and {@code guard} and
     * the deadline asked before the removal too. Should the removal be refused, fail or come back
     * with a bad quality, the note is there twice, never lost: the note stored at its new time is
     * kept with its id, and the answer says the move is not complete ({@link Saved#incomplete}), the
     * reason logged under a reference. {@code stored} is told the new note's id once it is stored,
     * before the removal, so the request can answer with it whatever the removal comes to. A note the
     * historian keeps at the new times with the same type and text is never taken for the
     * replacement: it is a note of its own, and the move stores another beside it.
     */
    public Saved change(Allowed target, String id, long noteTime, long time, Long endTime, String text,
            Recheck recheck, Guard guard, Consumer<Saved> stored) throws Exception {
        TagRef tag = target.tag();
        String clean = checked(time, endTime, text);
        UUID wasId = parseId(id);
        String one = NoteMoves.key(TagAccess.key(tag), wasId.toString());
        try (AutoCloseable turn = moves.enter(one, () -> {
            NoteMoves.Accepted a = moves.accepted(one, noteTime, time, endTime, clean);
            return a == null ? null : a.key();
        }, deadline)) {
            NoteMoves.Accepted earlier = moves.accepted(one, noteTime, time, endTime, clean);
            if (earlier != null) {
                // (Asked again: its replacement taken as recorded, before anything is read, in its turn
                // too, so nothing removes it meanwhile.)
                return again(target, recheck, guard, one, wasId, noteTime, earlier, time, endTime, clean, stored);
            }
            Annotation was = editable(there(tag, one, wasId.toString(), noteTime));
            // (The note read: in the write's place the tag's permissions and historian read again, then
            // only the grant and the deadline before the write.)
            String type = typeKept(was.getType(), endTime != null);
            if (sameTimes(was, time, endTime)) {
                Annotation note = note(tag, wasId, type, time, endTime, clean, true);
                check(written(target, recheck, guard, () -> store.store(List.of(note))));
                return new Saved(wasId.toString(), type, null);
            }
            UUID newId = UUID.randomUUID();
            return move(target, recheck, guard, one, wasId, noteTime, note(tag, newId, type, time, endTime, clean, false),
                newId.toString(), type, time, endTime, clean, stored);
        }
    }

    /**
     * A move asked again, in the turns of its note and of its recorded replacement {@code earlier}:
     * unless the note was removed already, the replacement is read again first, and the note at its
     * old time is removed only while its historian lists the replacement at its new time and no
     * removal on this gateway took that away; else the note is kept, and the answer says the move is
     * not complete ({@link #KEPT}).
     */
    private Saved again(Allowed target, Recheck recheck, Guard guard, String one, UUID wasId, long wasTime,
            NoteMoves.Accepted earlier, long time, Long endTime, String clean, Consumer<Saved> stored)
            throws Exception {
        if (!moves.gone(one) && (moves.gone(earlier.key()) || found(target.tag(), earlier.id(), time) == null)) {
            Saved kept = new Saved(earlier.id(), earlier.type(), KEPT);
            stored.accept(new Saved(earlier.id(), earlier.type(), null));
            return kept;
        }
        if (!moves.gone(one)) {
            // (The note at its old time read again before its removal: one whose text grew past what
            // a chart edits since the move was first asked is kept.)
            Annotation old = found(target.tag(), wasId.toString(), wasTime);
            if (old != null && tooLong(old)) {
                stored.accept(new Saved(earlier.id(), earlier.type(), null));
                return new Saved(earlier.id(), earlier.type(), LONG_KEPT);
            }
        }
        return move(target, recheck, guard, one, wasId, wasTime, null, earlier.id(), earlier.type(), time, endTime,
            clean, stored);
    }

    /**
     * A move asked again whose replacement its historian does not list (not yet, or removed
     * meanwhile): the note at its old time is kept.
     */
    static final String KEPT = "The note at its old time was kept: the note at its new time is not there "
        + "(removed meanwhile, or not stored yet). Read the notes again, or try again in a moment.";

    /**
     * A move in its turn: the replacement {@code fresh} stored (null: stored before, asked again),
     * recorded, then the note at its old time removed (once only: not when a removal on this gateway
     * took it away already). Both writes in one place on the query threads, each after the tag is
     * read again and the grant and the deadline asked.
     */
    private Saved move(Allowed target, Recheck recheck, Guard guard, String one, UUID wasId, long wasTime,
            Annotation fresh, String id, String type, long time, Long endTime, String clean, Consumer<Saved> stored)
            throws Exception {
        boolean removed = moves.gone(one);
        Annotation old = removal(target.tag(), wasId, wasTime);
        String[] incomplete = {null};
        written(target, recheck, guard, () -> {
            if (fresh != null) {
                check(store.store(List.of(fresh)));
            }
            moves.accept(one, wasTime, id, type, time, endTime, clean);
            stored.accept(new Saved(id, type, null));
            if (removed) {
                return List.of(); // (asked again once its removal was made)
            }
            // (The new note is stored; the removal is a write of its own, so the tag is read again and
            // the grant and the deadline asked again right before it. Refused, the note stays at its
            // old time too.)
            try {
                allowedNow(target, recheck, guard);
            } catch (Exception e) {
                incomplete[0] = notMoved("was not removed", e);
                return List.of();
            }
            try {
                check(store.store(List.of(old)));
                moves.removed(one, wasId.toString());
            } catch (Exception e) {
                incomplete[0] = notMoved("could not be removed", e);
            }
            return List.of();
        });
        return new Saved(id, type, incomplete[0]);
    }

    /** A note's text, checked with its times: what is stored. */
    private static String checked(long time, Long endTime, String text) {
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
        return clean;
    }

    /** A note as it is stored: marked as updated for a change of its text in place. */
    private static Annotation note(TagRef tag, UUID id, String type, long time, Long endTime, String text,
            boolean update) {
        Annotation.Builder b = Annotation.newBuilder()
            .path(HistoryService.qualified(tag))
            .type(type)
            .start(new Date(time))
            .data(text)
            .storageId(id);
        if (endTime != null) {
            b.end(new Date(endTime));
        }
        if (update) {
            b.lastUpdated(new Date());
        }
        return b.build();
    }

    /**
     * In a note's turn ({@code one}, see {@link NoteMoves}): the note of this id on this tag at
     * {@code time}, as its historian has it now, unless a move or a removal on this gateway took it
     * away; else refused, nothing written.
     */
    private Annotation there(TagRef tag, String one, String id, long time) throws ChartException {
        if (moves.gone(one)) {
            throw new ChartException(ChartException.Code.NOT_FOUND, GONE);
        }
        Annotation was = found(tag, id, time);
        if (was == null) {
            throw new ChartException(ChartException.Code.NOT_FOUND, NOT_THERE);
        }
        return was;
    }

    /**
     * The note as read in its turn, when a chart may change or remove it: not one whose text is longer
     * than {@link #MAX_TEXT} characters (stored by a script or another tool), which a chart shows only
     * in part and so would overwrite or remove unseen.
     */
    private static Annotation editable(Annotation was) {
        if (tooLong(was)) {
            throw new Errors.Invalid(TOO_LONG);
        }
        return was;
    }

    /** Whether a note's text is longer than a chart edits (and shows: it is then cut, {@code cut}). */
    static boolean tooLong(Annotation a) {
        return a.getData() != null && a.getData().length() > MAX_TEXT;
    }

    /** A change or removal of a note whose stored text is longer than a chart edits. */
    static final String TOO_LONG = "This note's text is longer than " + MAX_TEXT + " characters (it was written "
        + "elsewhere, by a script or another tool), so it cannot be changed or removed here: nothing was changed. "
        + "Change it where it was written.";

    /**
     * A move asked again whose note at its old time now has a text longer than a chart edits: that
     * note is kept beside the one at its new time.
     */
    static final String LONG_KEPT = "The note at its old time was kept: its text is now longer than " + MAX_TEXT
        + " characters (changed elsewhere meanwhile), so it is not removed here. Read the notes again.";

    /** A change or removal of a note that a move or removal on this gateway took away. */
    static final String GONE = "This note was moved or removed meanwhile: nothing was changed. Read the notes "
        + "again.";

    /** A change or removal of a note its historian does not have on that tag at that time. */
    static final String NOT_THERE = "This note is not on this tag (it was removed, or is not stored yet): nothing "
        + "was changed. Read the notes again, or try again in a moment.";

    /**
     * A note stored: its id and type, and for a move whose removal of the note at its old time did
     * not happen, why ({@code incomplete}, null when the note is where it was asked to be and only
     * there).
     */
    public record Saved(String id, String type, String incomplete) {}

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
                || e instanceof ChartException) {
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

    /**
     * Removes the note {@code id} its tag's historian keeps at {@code time}: in the note's turn as a
     * change is made ({@link #change}), and in its original's when it is a recorded replacement, so
     * no move asked again removes that original meanwhile, the note read again (refused, nothing written, when it is
     * gone or not there, or its text longer than a chart edits, {@link #TOO_LONG}), then the write's place on the query threads taken, the tag's permissions
     * and historian read again ({@code recheck}), and {@code guard} and the deadline right before
     * the write ({@link #written}).
     */
    public void delete(Allowed target, String id, long time, Recheck recheck, Guard guard) throws Exception {
        TagRef tag = target.tag();
        UUID noteId = parseId(id);
        String one = NoteMoves.key(TagAccess.key(tag), noteId.toString());
        try (AutoCloseable turn = moves.enter(one, deadline)) {
            editable(there(tag, one, noteId.toString(), time));
            Annotation a = removal(tag, noteId, time);
            check(written(target, recheck, guard, () -> store.store(List.of(a))));
            // (A change of it is refused as gone from now on, and no move asked again takes it as its
            // replacement.)
            moves.removed(one, noteId.toString());
        }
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
