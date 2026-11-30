package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.ReadAuthorization.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;

/**
 * The overlays of one chart: its pens' notes ({@link HistorianNotes}) and alarms
 * ({@link AlarmOverlay}). Reads and note writes go on the session's read queue as history does
 * ({@link HistoryRequests#queued}), answered when read or at the request's deadline, so a slow
 * historian or journal never holds a request thread.
 *
 * <p>Nothing allowed earlier is kept across the wait: {@link Access} is asked before a request is
 * queued (to refuse at once what is not allowed), when its turn comes, and right before its answer
 * goes out or its note is written. That last check reads nothing: the tags' historians are read
 * first (each still the one it was read from), then the session's user, their permissions, the
 * alarm journal and the rules are resolved as they are at that moment. A note write takes its
 * place on the query threads by the historian its tag was allowed on before that last check, so
 * nothing waits between the check and the write; a move reads its tag's permissions and historian
 * again after it looked up its replacement, and again before it removes the note it moved
 * ({@link HistorianNotes#save}). A note is changed or removed only on the tag its historian has it on.
 */
public final class OverlayRequests {

    /** What the chart may do with overlays now: every call resolves it afresh. */
    public interface Access extends ReadAuthorization.Access {
        /**
         * The session's user now, and what the configuration in force now lets them do; refused as
         * stale ({@link ChartException.Code#STALE}) once that user is no longer the one the request
         * was sent by (a sign-in or sign-out meanwhile), so a note is never written for anyone else.
         */
        Writer writer() throws ChartException;

        /** The alarm journal of the configuration in force now; empty when it has none. */
        String alarmJournal();
    }

    /** Who writes a note, and the permissions they write it under. */
    public record Writer(ChartPermissions permissions, ChartUser user) {}

    /** The notes and alarms of one read, which ends at {@code deadline}. */
    public interface Readers {
        HistorianNotes notes(long deadline);

        /** The alarms of these tags over [start, end] from the journal ({@link AlarmOverlay#query}). */
        JsonObject alarms(String journal, List<TagRef> tags, long start, long end, long deadline) throws Exception;
    }

    private final HistoryRequests requests;
    private final Readers readers;

    public OverlayRequests(HistoryRequests requests, Readers readers) {
        this.requests = requests;
        this.readers = readers;
    }

    /**
     * The notes on the pens' tags over [start, end], those of [focusStart, focusEnd] (the range on
     * screen) first ({@link HistorianNotes#query(List, long, long, long, long)}); a tag not allowed
     * has none. Answered by {@code until}, the request's deadline.
     */
    public CompletableFuture<JsonObject> notes(Access access, List<String> paths, long start, long end,
            long focusStart, long focusEnd, long until) {
        Rules rules = access.rules();
        ReadAuthorization.checkRange(rules, start, end);
        checkCount(rules, paths);
        return requests.queued(access, until, (cancelled, deadline) -> {
            List<Allowed> tags = allowed(access, paths, start, end, deadline);
            JsonObject out = readers.notes(deadline).query(tags(tags), start, end, focusStart, focusEnd);
            stillAllowed(access, tags, start, end, deadline);
            return out;
        });
    }

    /** The alarms of the pens' tags over [start, end] from the configuration's journal. */
    public CompletableFuture<JsonObject> alarms(Access access, List<String> paths, long start, long end, long until)
            throws ChartException {
        Rules rules = access.rules();
        ReadAuthorization.checkRange(rules, start, end);
        checkCount(rules, paths);
        journal(access);
        return requests.queued(access, until, (cancelled, deadline) -> {
            String journal = journal(access);
            List<Allowed> tags = allowed(access, paths, start, end, deadline);
            JsonObject out = readers.alarms(journal, tags(tags), start, end, deadline);
            stillAllowed(access, tags, start, end, deadline);
            // (Read from the journal the configuration names now, or not sent.)
            if (!journal.equals(access.alarmJournal())) {
                throw new SecurityException("The configuration's alarm journal changed while the alarms were read.");
            }
            return out;
        });
    }

    private static String journal(Access access) throws ChartException {
        String journal = access.alarmJournal();
        if (journal == null || journal.isEmpty()) {
            throw new ChartException(Code.NOT_CONFIGURED, "No alarm journal is set in this configuration.");
        }
        return journal;
    }

    /**
     * Adds or changes a note on a pen's tag; answered with its id and type, and for a move whose
     * note at its old time was not removed, why ({@code incomplete}: the new note is stored). Written on the read queue like
     * the notes are read (a historian's store can be slow too), at most until the deadline: a write
     * not started by then never starts. A change ({@code id} given) names the note's stored time
     * ({@code noteTime}): the note of that id must be on that tag at that time (see
     * {@link #existing}), so a note id is never trusted alone.
     */
    public CompletableFuture<JsonObject> saveNote(Access access, String path, String id, long noteTime, long time,
            long endTime, String text, long until) throws ChartException {
        mayNote(access.writer());
        if (time <= 0) {
            throw new ChartException(Code.INVALID, "A note needs a time.");
        }
        if (!withinTimes(time) || (endTime > 0 && !withinTimes(endTime))) {
            throw new ChartException(Code.INVALID, "A note's time is outside the times a chart shows: from 1 February "
                + "1970 to 31 December 9999 (UTC).");
        }
        boolean change = id != null && !id.isBlank();
        if (change && noteTime <= 0) {
            throw new ChartException(Code.INVALID, "A change of a note names the note's time.");
        }
        return requests.queued(access, until, (cancelled, deadline, done) -> {
            HistorianNotes notes = readers.notes(deadline);
            NoteTag found = noteTag(access, notes, path, change ? id : null, noteTime, deadline);
            Allowed tag = found.tag();
            // (A change keeps a type of a script's own: its text corrected, it is still that.)
            String type = HistorianNotes.typeKept(found.note() == null ? null : found.note().getType(), endTime > 0);
            HistorianNotes.Saved saved;
            try {
                // (A moved note stored at its new time: from then on the answer is its id, the move
                // incomplete until its old one is removed, also should the request run out of time.)
                saved = notes.save(tag, found.note(), type, time, endTime > 0 ? endTime : null, text,
                    t -> again(access, t, deadline), t -> mayWrite(access, t),
                    stored -> done.accept(noteSaved(stored, type, HistorianNotes.MOVE_UNKNOWN)));
            } catch (Errors.Invalid e) {
                throw new ChartException(Code.INVALID, e.getMessage());
            }
            return noteSaved(saved.id(), type, saved.incomplete());
        });
    }

    /** A note's save as the browser reads it: its id and type, and for a move not complete, why. */
    private static JsonObject noteSaved(String id, String type, String incomplete) {
        JsonObject out = new JsonObject();
        out.addProperty("id", id);
        out.addProperty("type", type);
        if (incomplete != null) {
            // (Moved, but the note at its old time may still be there: the answer says why.)
            out.addProperty("incomplete", incomplete);
        }
        return out;
    }

    /** Removes a note from a pen's tag, on the read queue as {@link #saveNote} writes: the note of that id at that time on that tag. */
    public CompletableFuture<JsonObject> deleteNote(Access access, String path, String id, long time, long until)
            throws ChartException {
        mayNote(access.writer());
        if (id == null || id.isBlank() || time <= 0) {
            throw new ChartException(Code.INVALID, "Which note to remove: its id and time.");
        }
        return requests.queued(access, until, (cancelled, deadline) -> {
            HistorianNotes notes = readers.notes(deadline);
            Allowed tag = noteTag(access, notes, path, id, time, deadline).tag();
            try {
                notes.delete(tag, id, time, t -> mayWrite(access, t));
            } catch (Errors.Invalid e) {
                throw new ChartException(Code.INVALID, e.getMessage());
            }
            return new JsonObject();
        });
    }

    /** Whether a note's time or end lies within the times any chart shows ({@link ReadAuthorization#EARLIEST} to {@link ReadAuthorization#LATEST}). */
    static boolean withinTimes(long t) {
        return t >= ReadAuthorization.EARLIEST && t <= ReadAuthorization.LATEST;
    }

    private static void mayNote(Writer w) throws ChartException {
        if (!w.permissions().canNote(w.user())) {
            throw new ChartException(Code.FORBIDDEN, w.user().authenticated()
                ? "You may not add or change notes here." : "Sign in to add notes.");
        }
    }

    /**
     * The note's tag and the historian it is allowed on: its historian read from the tag; for a
     * change or a removal ({@code id}), the note of that id read from that tag at {@code noteTime}
     * ({@link #existing}) and the tag's historian read again (still the same one). What may be
     * written is decided later, right before the write ({@link #mayWrite}). With the type the note
     * found has (null for a new one). Its historian is read by {@code deadline}.
     */
    private static NoteTag noteTag(Access access, HistorianNotes notes, String path, String id, long noteTime,
            long deadline) throws Exception {
        Allowed a = ReadAuthorization.allowedTag(access, access.rules(), path, deadline);
        Annotation note = null;
        if (id != null) {
            note = existing(notes, a.tag(), id, noteTime);
            a = ReadAuthorization.pinned(a, ReadAuthorization.allowedTag(access, access.rules(), path, deadline));
        }
        return new NoteTag(a, note);
    }

    /** A note's tag as {@link #noteTag} allowed it, and the note found there (null: none asked for). */
    private record NoteTag(Allowed tag, Annotation note) {
    }

    /**
     * Right before a note is written, its place on the query threads taken: the user, their
     * permissions and the rules as they are now, against the tag and the historian it was allowed
     * on, with nothing read in between.
     */
    private static void mayWrite(Access access, Allowed tag) throws ChartException {
        mayNote(access.writer());
        ReadAuthorization.stillAllowed(access.rules(), tag);
    }

    /**
     * After the last read a move makes before each of its writes (its replacement looked up, its new
     * note stored): the tag's read permissions under the session's levels now and its historian read
     * again (one bounded read, by {@code deadline}; the same historian when historians are named).
     * Then {@link #mayWrite} decides, reading nothing.
     */
    private static Allowed again(Access access, Allowed tag, long deadline) throws Exception {
        return ReadAuthorization.pinned(tag,
            ReadAuthorization.allowedTag(access, access.rules(), tag.tag().full(), deadline));
    }

    /**
     * The note of this id is on this tag at this time, as its historian has it now: else it is
     * refused. A historian may store notes by their id alone (the TimescaleDB historian removes a
     * note by its id, and a change by id can move it to another tag), so an id the browser sends is
     * only ever written on the tag it was found on.
     */
    private static Annotation existing(HistorianNotes notes, TagRef tag, String id, long time) throws ChartException {
        Annotation a = notes.found(tag, id, time);
        if (a == null) {
            throw new ChartException(Code.NOT_FOUND, "This note is not on this tag (it was removed, or is not "
                + "stored yet): nothing was changed. Read the notes again, or try again in a moment.");
        }
        return a;
    }

    /** As many paths as tag info takes at most (each costs a tag read). */
    private static void checkCount(Rules rules, List<String> paths) {
        if (paths.size() > (long) rules.maxPens() * 2 + 10) {
            throw new Errors.Invalid("Too many tags.");
        }
    }

    private static List<TagRef> tags(List<Allowed> allowed) {
        return allowed.stream().map(Allowed::tag).toList();
    }

    /**
     * The paths the configuration allows now, at most its pen limit, that the session's security
     * levels may read (one tag read), each with the historian it was allowed on (their historians
     * read together); one not allowed has no overlay to show.
     */
    private static List<Allowed> allowed(Access access, List<String> paths, long start, long end, long deadline)
            throws Exception {
        Rules rules = access.rules();
        ReadAuthorization.checkRange(rules, start, end);
        List<TagRef> inside = new ArrayList<>();
        for (String p : paths) {
            if (inside.size() >= rules.maxPens()) {
                break;
            }
            rules.paths().allowedTag(p).ifPresent(inside::add);
        }
        ReadAuthorization.Pass pass = ReadAuthorization.passNow(access, inside, deadline);
        inside.removeIf(pass::refuses);
        if (rules.paths().historians().isEmpty() || inside.isEmpty()) {
            return inside.stream().map(t -> new Allowed(t, null, pass.clearance())).toList();
        }
        Map<String, String> historians = access.historians(inside, deadline);
        List<Allowed> out = new ArrayList<>();
        for (TagRef t : inside) {
            String h = historians.get(key(t));
            if (rules.paths().allowsHistorian(h)) {
                out.add(new Allowed(t, h, pass.clearance()));
            }
        }
        return out;
    }

    private static String key(TagRef t) {
        return TagAccess.key(t);
    }

    /**
     * Before the answer goes out: every tag read is still allowed (its historian read again, still
     * the one it was read from, then the rules resolved now), and the range too.
     */
    private static void stillAllowed(Access access, List<Allowed> tags, long start, long end, long deadline)
            throws Exception {
        List<Allowed> after = tags.isEmpty() ? List.of()
            : ReadAuthorization.allowedTags(access, access.rules(), tags.stream().map(a -> a.tag().full()).toList(), deadline);
        List<Allowed> pinned = new ArrayList<>();
        for (int i = 0; i < after.size(); i++) {
            pinned.add(ReadAuthorization.pinned(tags.get(i), after.get(i)));
        }
        Rules now = access.rules();
        ReadAuthorization.checkRange(now, start, end);
        for (Allowed a : pinned) {
            ReadAuthorization.stillAllowed(now, a);
        }
    }
}
