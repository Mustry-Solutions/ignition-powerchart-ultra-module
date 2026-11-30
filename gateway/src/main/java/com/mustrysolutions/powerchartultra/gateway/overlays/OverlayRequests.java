package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;

import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Allowed;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The overlays of one chart: its pens' notes ({@link HistorianNotes}) and alarms
 * ({@link AlarmOverlay}). Reads and note writes go on the session's read queue as history does
 * ({@link HistoryRequests#queued}), answered when read or at the request's deadline, so a slow
 * historian or journal never holds a request thread.
 *
 * <p>Nothing allowed earlier is kept across the wait: {@link Access} is asked before a request is
 * queued (to refuse at once what is not allowed), when its turn comes, and right before its answer
 * goes out or its note is written. That last check reads nothing: the tags' historians are read
 * first, then the session's user, their permissions, the alarm journal and the rules are resolved
 * as they are at that moment.
 */
public final class OverlayRequests {

    /** What the chart may do with overlays now: every call resolves it afresh. */
    public interface Access extends HistoryRequests.Access {
        /** The session's user now, and what the configuration in force now lets them do. */
        Writer writer();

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

    /** The notes on the pens' tags over [start, end]; a tag not allowed has none. */
    public CompletableFuture<JsonObject> notes(Access access, List<String> paths, long start, long end) {
        Rules rules = access.rules();
        HistoryRequests.checkRange(rules, start, end);
        checkCount(rules, paths);
        return requests.queued(access, (cancelled, deadline) -> {
            List<TagRef> tags = allowed(access, paths, start, end, deadline);
            JsonObject out = readers.notes(deadline).query(tags, start, end);
            stillAllowed(access, tags, start, end, deadline);
            return out;
        });
    }

    /** The alarms of the pens' tags over [start, end] from the configuration's journal. */
    public CompletableFuture<JsonObject> alarms(Access access, List<String> paths, long start, long end)
            throws ChartException {
        Rules rules = access.rules();
        HistoryRequests.checkRange(rules, start, end);
        checkCount(rules, paths);
        journal(access);
        return requests.queued(access, (cancelled, deadline) -> {
            String journal = journal(access);
            List<TagRef> tags = allowed(access, paths, start, end, deadline);
            JsonObject out = readers.alarms(journal, tags, start, end, deadline);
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
     * Adds or changes a note on a pen's tag; answered with its id. Written on the read queue like
     * the notes are read (a historian's store can be slow too), at most until the deadline: a write
     * not started by then never starts.
     */
    public CompletableFuture<JsonObject> saveNote(Access access, String path, String id, long time, long endTime,
            String text) throws ChartException {
        mayNote(access.writer());
        if (time <= 0) {
            throw new ChartException(Code.INVALID, "A note needs a time.");
        }
        return requests.queued(access, (cancelled, deadline) -> {
            TagRef tag = noteTag(access, path);
            String saved;
            try {
                saved = readers.notes(deadline).save(tag, id, time, endTime > 0 ? endTime : null, text);
            } catch (Errors.Invalid e) {
                throw new ChartException(Code.INVALID, e.getMessage());
            }
            JsonObject out = new JsonObject();
            out.addProperty("id", saved);
            return out;
        });
    }

    /** Removes a note from a pen's tag, on the read queue as {@link #saveNote} writes. */
    public CompletableFuture<JsonObject> deleteNote(Access access, String path, String id, long time)
            throws ChartException {
        mayNote(access.writer());
        return requests.queued(access, (cancelled, deadline) -> {
            TagRef tag = noteTag(access, path);
            try {
                readers.notes(deadline).delete(tag, id, time);
            } catch (Errors.Invalid e) {
                throw new ChartException(Code.INVALID, e.getMessage());
            }
            return new JsonObject();
        });
    }

    private static void mayNote(Writer w) throws ChartException {
        if (!w.permissions().canNote(w.user())) {
            throw new ChartException(Code.FORBIDDEN, w.user().authenticated()
                ? "You may not add or change notes here." : "Sign in to add notes.");
        }
    }

    /**
     * The note's tag, right before the write: its historian read from the tag, then the user, their
     * permissions and the rules as they are now.
     */
    private static TagRef noteTag(Access access, String path) throws Exception {
        Allowed a = HistoryRequests.allowedTag(access, access.rules(), path);
        mayNote(access.writer());
        HistoryRequests.stillAllowed(access.rules(), a);
        return a.tag();
    }

    /** As many paths as tag info takes at most (each costs a tag read). */
    private static void checkCount(Rules rules, List<String> paths) {
        if (paths.size() > (long) rules.maxPens() * 2 + 10) {
            throw new Errors.Invalid("Too many tags.");
        }
    }

    /**
     * The paths the configuration allows now, at most its pen limit (their historians read
     * together); one not allowed has no overlay to show.
     */
    private static List<TagRef> allowed(Access access, List<String> paths, long start, long end, long deadline)
            throws Exception {
        Rules rules = access.rules();
        HistoryRequests.checkRange(rules, start, end);
        List<TagRef> inside = new ArrayList<>();
        for (String p : paths) {
            if (inside.size() >= rules.maxPens()) {
                break;
            }
            rules.paths().allowedTag(p).ifPresent(inside::add);
        }
        if (rules.paths().historians().isEmpty() || inside.isEmpty()) {
            return inside;
        }
        Map<String, String> historians = access.historians(inside, deadline);
        List<TagRef> out = new ArrayList<>();
        for (TagRef t : inside) {
            if (rules.paths().allowsHistorian(historians.get(t.full().toLowerCase(java.util.Locale.ROOT)))) {
                out.add(t);
            }
        }
        return out;
    }

    /**
     * Before the answer goes out: every tag read is still allowed (its historian read again, then
     * the rules resolved now), and the range too.
     */
    private static void stillAllowed(Access access, List<TagRef> tags, long start, long end, long deadline)
            throws Exception {
        List<Allowed> after = tags.isEmpty() ? List.of()
            : HistoryRequests.allowedTags(access, access.rules(), tags.stream().map(TagRef::full).toList(), deadline);
        Rules now = access.rules();
        HistoryRequests.checkRange(now, start, end);
        for (Allowed a : after) {
            HistoryRequests.stillAllowed(now, a);
        }
    }
}
