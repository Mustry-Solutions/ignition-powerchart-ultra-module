package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;

import com.mustrysolutions.powerchartultra.gateway.alarms.AlarmOverlay;
import com.mustrysolutions.powerchartultra.gateway.annotations.HistorianNotes;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartPermissions;
import com.mustrysolutions.powerchartultra.gateway.charts.ChartUser;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Access;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/**
 * The overlays of one chart: its pens' notes ({@link HistorianNotes}) and alarms
 * ({@link AlarmOverlay}). Reads and note writes go on the session's read queue as history does
 * ({@link HistoryRequests#queued}), answered when read or at the request's deadline, so a slow
 * historian or journal never holds a request thread. The tags are checked against the
 * configuration in force when the read starts and again before the answer goes out.
 */
public final class OverlayRequests {

    private final HistoryRequests requests;
    private final Supplier<HistorianNotes> notes;
    private final Supplier<AlarmOverlay> alarms;

    public OverlayRequests(HistoryRequests requests, Supplier<HistorianNotes> notes, Supplier<AlarmOverlay> alarms) {
        this.requests = requests;
        this.notes = notes;
        this.alarms = alarms;
    }

    /** The notes on the pens' tags over [start, end]; a tag not allowed has none. */
    public CompletableFuture<JsonObject> notes(Access access, List<String> paths, long start, long end) {
        Rules rules = access.rules();
        HistoryRequests.checkRange(rules, start, end);
        checkCount(rules, paths);
        return requests.queued(access, (cancelled, deadline) -> {
            List<TagRef> tags = allowed(access, paths, start, end);
            JsonObject out = notes.get().query(tags, start, end);
            recheck(access, tags, start, end);
            return out;
        });
    }

    /** The alarms of the pens' tags over [start, end] from the configuration's journal. */
    public CompletableFuture<JsonObject> alarms(Access access, String journal, List<String> paths, long start, long end)
            throws ChartException {
        Rules rules = access.rules();
        HistoryRequests.checkRange(rules, start, end);
        checkCount(rules, paths);
        if (journal == null || journal.isEmpty()) {
            throw new ChartException(Code.NOT_CONFIGURED, "No alarm journal is set in this configuration.");
        }
        return requests.queued(access, (cancelled, deadline) -> {
            List<TagRef> tags = allowed(access, paths, start, end);
            JsonObject out = alarms.get().query(journal, tags, start, end);
            recheck(access, tags, start, end);
            return out;
        });
    }

    /**
     * Adds or changes a note on a pen's tag; answered with its id. Written on the read queue like
     * the notes are read (a historian's store can be slow too), at most until the deadline: a write
     * not started by then never starts.
     */
    public CompletableFuture<JsonObject> saveNote(Access access, ChartPermissions permissions, ChartUser user, String path,
            String id, long time, long endTime, String text) throws ChartException {
        mayNote(permissions, user);
        if (time <= 0) {
            throw new ChartException(Code.INVALID, "A note needs a time.");
        }
        return requests.queued(access, (cancelled, deadline) -> {
            TagRef tag = noteTag(access, permissions, user, path);
            String saved;
            try {
                saved = notes.get().save(tag, id, time, endTime > 0 ? endTime : null, text);
            } catch (IllegalArgumentException e) {
                throw new ChartException(Code.INVALID, e.getMessage());
            }
            JsonObject out = new JsonObject();
            out.addProperty("id", saved);
            return out;
        });
    }

    /** Removes a note from a pen's tag, on the read queue as {@link #saveNote} writes. */
    public CompletableFuture<JsonObject> deleteNote(Access access, ChartPermissions permissions, ChartUser user,
            String path, String id, long time) throws ChartException {
        mayNote(permissions, user);
        return requests.queued(access, (cancelled, deadline) -> {
            TagRef tag = noteTag(access, permissions, user, path);
            try {
                notes.get().delete(tag, id, time);
            } catch (IllegalArgumentException e) {
                throw new ChartException(Code.INVALID, e.getMessage());
            }
            return new JsonObject();
        });
    }

    private static void mayNote(ChartPermissions permissions, ChartUser user) throws ChartException {
        if (!permissions.canNote(user)) {
            throw new ChartException(Code.FORBIDDEN, user.authenticated()
                ? "You may not add or change notes here." : "Sign in to add notes.");
        }
    }

    /** The note's tag, checked against the configuration in force just before the write. */
    private static TagRef noteTag(Access access, ChartPermissions permissions, ChartUser user, String path)
            throws Exception {
        mayNote(permissions, user);
        return HistoryRequests.checkedTag(access, access.rules(), path);
    }

    /** As many paths as tag info takes at most (each costs a tag read). */
    private static void checkCount(Rules rules, List<String> paths) {
        if (paths.size() > (long) rules.maxPens() * 2 + 10) {
            throw new IllegalArgumentException("Too many tags.");
        }
    }

    /** The paths the configuration allows now, at most its pen limit; one not allowed has no overlay to show. */
    private static List<TagRef> allowed(Access access, List<String> paths, long start, long end) throws Exception {
        Rules rules = access.rules();
        HistoryRequests.checkRange(rules, start, end);
        List<TagRef> tags = new ArrayList<>();
        for (String p : paths) {
            if (tags.size() >= rules.maxPens()) {
                break;
            }
            try {
                tags.add(HistoryRequests.checkedTag(access, rules, p));
            } catch (SecurityException ignored) {
                // Not allowed: nothing of it is shown.
            }
        }
        return tags;
    }

    /** Before the answer goes out: every tag read is still allowed, and the range too. */
    private static void recheck(Access access, List<TagRef> tags, long start, long end) throws Exception {
        for (TagRef t : tags) {
            HistoryRequests.recheck(access, start, end, t.full());
        }
    }
}
