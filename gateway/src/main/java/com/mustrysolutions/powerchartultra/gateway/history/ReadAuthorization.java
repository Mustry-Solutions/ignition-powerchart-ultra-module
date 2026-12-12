package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;

import com.mustrysolutions.powerchartultra.gateway.Errors;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess;
import com.mustrysolutions.powerchartultra.gateway.tags.TagAccess.Clearance;

/**
 * What a chart may read, for every read of protected data: history, bars, export pages, notes,
 * alarms and live values. One rule for all of them:
 *
 * <ol>
 *   <li>Before a read, the tag is inside the configuration's roots, its own read permissions allow
 *       the session's security levels ({@link TagAccess}) and its historian is one the
 *       configuration allows ({@link #allowedTag}, {@link #allowedTags}).</li>
 *   <li>A permission result is always paired with the levels it was read under ({@link Pass},
 *       {@link Allowed#clearance}): a read whose levels changed while it was under way is made
 *       again under the new ones, a few times at most.</li>
 *   <li>Right before anything goes out, the tags are read again in one bounded pass under the
 *       session's levels at that moment ({@link #recheck}, waited for by no thread; on a read's own
 *       query thread {@link #afterRead}, which also reads the tag's historian again), then the
 *       configuration and the session are checked against it, reading nothing
 *       ({@link #stillAllowed}): levels other than those of the pass refuse.</li>
 * </ol>
 *
 * So a permission tightened on one pen while another is slow, or a role lost while a check is
 * pending, keeps what it no longer allows from being sent.
 */
public final class ReadAuthorization {

    private ReadAuthorization() {
    }

    /** Longest wait for the last permission pass of an answer that waited (bars, a live batch): past it, nothing of it goes out. */
    public static final long CHECK_MS = 5000;

    /** Longest wait for any one permission pass. */
    static final long MOST_MS = 30_000;

    /** How often a pass is read again when the session's levels changed while it was read. */
    static final int ATTEMPTS = 3;

    /**
     * What a configuration lets a chart read; {@code maxRangeDays} null: no limit. With the session's
     * security levels at the moment the rules were resolved ({@code clearance}): each tag read is
     * also one those levels may read (see {@link TagAccess}).
     */
    public record Rules(PathRules paths, long maxRangeMillis, Integer maxRangeDays, int maxPens, long exportLimit,
            Clearance clearance) {
        /** The configuration's rules alone, under no security levels until {@link #under} names the session's. */
        public Rules(PathRules paths, long maxRangeMillis, Integer maxRangeDays, int maxPens, long exportLimit) {
            this(paths, maxRangeMillis, maxRangeDays, maxPens, exportLimit, Clearance.NONE);
        }

        /** These rules for a session holding {@code clearance} now. */
        public Rules under(Clearance clearance) {
            return new Rules(paths, maxRangeMillis, maxRangeDays, maxPens, exportLimit, clearance);
        }
    }

    /** The tags' own read permissions, read without waiting (see {@link TagAccess#unreadableAsync}). */
    public interface Permissions {
        /**
         * Of these tags, the ones {@code clearance} may not read by their own read permissions, or
         * whose provider could not establish that, by lower-case full path ({@link TagAccess#key}),
         * each with why, read from the tags now. The caller bounds the wait.
         */
        CompletableFuture<Map<String, String>> unreadable(List<TagRef> tags, Clearance clearance);
    }

    /** What the chart may read now, and what its tags say. */
    public interface Access extends Permissions {
        /**
         * The rules in force now, resolved afresh on every call (the component's selection, the
         * configuration as it is now, the session's levels now); a {@link Errors.Refused} when the
         * configuration is gone or the component switched to another one.
         */
        Rules rules();

        /**
         * The tag's historian, read from the tag now (the read resolves it afresh, too), waited for
         * at most until {@code deadline}: past it a {@link java.util.concurrent.TimeoutException}.
         */
        String historian(TagRef tag, long deadline) throws Exception;

        /**
         * The historians of these tags, read from the tags now, by lower-case full path; one read
         * for all of them where the tags allow, given up at {@code deadline}.
         */
        default Map<String, String> historians(List<TagRef> tags, long deadline) throws Exception {
            Map<String, String> out = new HashMap<>();
            for (TagRef t : tags) {
                if (System.currentTimeMillis() >= deadline) {
                    throw new HistoryService.TimedOut();
                }
                out.put(key(t), historian(t, deadline));
            }
            return out;
        }

        /** Whether the tag's own data type is discrete (never averaged); false when not read by {@code deadline}. */
        boolean discrete(TagRef tag, long deadline);

        /** Whether the tag's own data type is text (a String, Text or Document tag); false when not read by {@code deadline}. */
        default boolean text(TagRef tag, long deadline) {
            return false;
        }

        /**
         * What is known of this historian's aggregates, by its type (see {@link HistorianType}):
         * {@link HistorianType#UNKNOWN} when that is not known.
         */
        default HistorianType historianType(String historian) {
            return HistorianType.UNKNOWN;
        }

        /**
         * The longest time between the tag's stored values that is no gap (see {@link Gaps}); 0: none,
         * or not read by {@code deadline}.
         */
        long gapAfter(TagRef tag, long deadline);
    }

    /**
     * A tag the rules allowed, with the historian it was found on when that was read (null when the
     * rules named no historians, so it was not read) and the session's security levels its read
     * permissions were last read under: what {@link #stillAllowed} checks again.
     */
    public record Allowed(TagRef tag, String historian, Clearance clearance) {}

    /** The tag's historian changed while it was read: what was read is not sent, the chart is told to read it again. */
    public static final class Moved extends Errors.Told {
        public Moved(String path) {
            super("The historian of " + path + " changed while it was read, so its data is not shown. Read it again.");
        }
    }

    // ----- the permission pass -----

    /**
     * One permission read: the tags refused (by {@link TagAccess#key}, each with why) under the
     * levels it was read under.
     */
    public record Pass(Clearance clearance, Map<String, String> refused) {
        public boolean refuses(TagRef t) {
            return refused.containsKey(key(t));
        }

        /**
         * A {@link Errors.Refused} saying why the pass refuses the tag, when it does; an
         * {@link Errors.Undecided} when its provider could not say.
         */
        public void check(TagRef t) {
            String why = refused.get(key(t));
            if (why != null) {
                throw TagAccess.isUndecided(why) ? new Errors.Undecided(why) : new Errors.Refused(why);
            }
        }

        /**
         * The tag as allowed before, now paired with this pass's levels; a {@link Errors.Refused}
         * when the pass refuses it.
         */
        public Allowed cleared(Allowed a) {
            check(a.tag());
            return new Allowed(a.tag(), a.historian(), clearance);
        }
    }

    /**
     * The tags' read permissions read again under the session's levels now ({@code levels}, asked
     * when the read starts and again when it answers): levels that changed meanwhile are read under
     * again, at most {@link #ATTEMPTS} times, so the pass says which levels it holds for. Waits for
     * nothing; given up at {@code until} (at most {@link #MOST_MS} from now) as
     * {@link HistoryService.TimedOut}. {@code levels} may throw (the configuration gone): the pass
     * then fails with it.
     */
    public static CompletableFuture<Pass> recheck(Permissions permissions, Supplier<Clearance> levels, List<TagRef> tags,
            long until) {
        return recheck(permissions, levels, List.copyOf(tags), until, ATTEMPTS);
    }

    private static CompletableFuture<Pass> recheck(Permissions permissions, Supplier<Clearance> levels, List<TagRef> tags,
            long until, int attempts) {
        Clearance under;
        CompletableFuture<Map<String, String>> read;
        long left = Math.min(MOST_MS, until - System.currentTimeMillis());
        try {
            if (left <= 0) {
                throw new HistoryService.TimedOut(TOO_LATE);
            }
            under = orNone(levels.get());
            read = permissions.unreadable(tags, under);
        } catch (RuntimeException e) {
            return CompletableFuture.failedFuture(e);
        }
        return read.orTimeout(left, TimeUnit.MILLISECONDS)
            .exceptionallyCompose(e -> CompletableFuture.failedFuture(unwrap(e) instanceof TimeoutException
                ? new HistoryService.TimedOut(TOO_LATE) : unwrap(e)))
            .thenCompose(refused -> {
                Clearance now = orNone(levels.get());
                if (!now.equals(under) && attempts > 1) {
                    // (The levels changed while the read was under way: read under the new ones.)
                    return recheck(permissions, levels, tags, until, attempts - 1);
                }
                // (Still other levels after the last attempt: the pass holds for its own, so the
                // final check, which compares them, refuses.)
                return CompletableFuture.completedFuture(new Pass(under, Map.copyOf(refused)));
            });
    }

    /** What a pass not answered in time says. */
    static final String TOO_LATE = "The tags' read permissions could not be read in time. Try again in a moment.";

    /** As {@link #recheck}, waited for on this thread (a read's own query thread) until {@code deadline}. */
    public static Pass passNow(Access access, List<TagRef> tags, long deadline) throws Exception {
        if (tags.isEmpty()) {
            return new Pass(access.rules().clearance(), Map.of());
        }
        CompletableFuture<Pass> pass = recheck(access, () -> access.rules().clearance(), tags, deadline);
        try {
            return pass.get(Math.max(1, Math.min(MOST_MS, deadline - System.currentTimeMillis())) + 50,
                TimeUnit.MILLISECONDS);
        } catch (ExecutionException e) {
            throw e.getCause() instanceof Exception x ? x : e;
        } catch (TimeoutException e) {
            throw new HistoryService.TimedOut(TOO_LATE);
        }
    }

    private static Clearance orNone(Clearance c) {
        return c == null ? Clearance.NONE : c;
    }

    static Throwable unwrap(Throwable t) {
        return (t instanceof CompletionException || t instanceof ExecutionException) && t.getCause() != null
            ? t.getCause() : t;
    }

    // ----- before a read -----

    /**
     * The times any chart shows, whatever its configuration allows, as the browser's time model has
     * them ({@code EARLIEST}, {@code LATEST} and {@code MAX_SPAN} in {@code web/typescript/chart/timeModel.ts}):
     * from 1 February 1970 UTC to 31 December 9999 UTC, at most 100 years (of 365 days).
     */
    public static final long EARLIEST = java.time.Instant.parse("1970-02-01T00:00:00Z").toEpochMilli();
    public static final long LATEST = java.time.Instant.parse("9999-12-31T00:00:00Z").toEpochMilli();
    public static final long MAX_SPAN = 100L * 365 * 86_400_000L;

    /**
     * The one check of a read's range, for every read (history, bars, export, notes, alarms), on the
     * range asked for, before a read widens it (a bar's whole periods, a line's value before it):
     * within the times any chart shows ({@link #EARLIEST} to {@link #LATEST}, at most
     * {@link #MAX_SPAN}), also with no Maximum Range, and within the configuration's maximum range.
     */
    public static void checkRange(Rules rules, long start, long end) {
        if (start <= 0 || end <= start) {
            throw new Errors.Invalid("The time range is not valid.");
        }
        if (start < EARLIEST || end > LATEST || end - start > MAX_SPAN) {
            throw new Errors.Invalid("The time range is outside the times a chart shows: from 1 February 1970 to "
                + "31 December 9999 (UTC), at most 100 years.");
        }
        // (Subtracted, not added: with no limit the maximum is Long.MAX_VALUE, which would wrap.)
        if (end - start - 60_000 > rules.maxRangeMillis()) {
            throw new Errors.Invalid("The time range is longer than the " + rules.maxRangeDays()
                + " days this chart allows.");
        }
    }

    public static void checkPens(Rules rules, int pens) {
        if (pens > rules.maxPens()) {
            throw new Errors.Invalid("A chart here has at most " + rules.maxPens() + " pens.");
        }
    }

    /**
     * The read of a bar pen, the whole periods at both ends included: at most one period beyond
     * each end of the range (a bar is never a part of its period), and the whole read no longer
     * than the configuration allows.
     */
    public static void checkBarRead(Rules rules, long[] edges) {
        long from = edges[0];
        long to = edges[edges.length - 1];
        if (to - from - 60_000 > rules.maxRangeMillis()) {
            throw new Errors.Invalid("Bars read whole periods, here from "
                + java.time.Instant.ofEpochMilli(from) + " to " + java.time.Instant.ofEpochMilli(to)
                + ": longer than the " + rules.maxRangeDays() + " days this chart allows. Pick a shorter period per bar.");
        }
    }

    /**
     * A pen path the rules allow, readable under the session's security levels (a {@link Pass}),
     * with the historian found (each read by {@code deadline}), or a {@link Errors.Refused}
     * saying why not.
     */
    public static Allowed allowedTag(Access access, Rules rules, String path, long deadline) throws Exception {
        return allowed(access, rules, List.of(path), deadline, true).get(0);
    }

    /**
     * As {@link #allowedTag} for every path: their read permissions in one pass and their
     * historians read together (one tag read where the tags allow), given up at {@code deadline};
     * the first one refused says why.
     */
    public static List<Allowed> allowedTags(Access access, Rules rules, List<String> paths, long deadline)
            throws Exception {
        return allowed(access, rules, paths, deadline, false);
    }

    private static List<Allowed> allowed(Access access, Rules rules, List<String> paths, long deadline, boolean one)
            throws Exception {
        List<TagRef> tags = new ArrayList<>();
        for (String p : paths) {
            tags.add(inside(rules, p));
        }
        Pass pass = passNow(access, tags, deadline);
        for (TagRef t : tags) {
            pass.check(t);
        }
        List<Allowed> out = new ArrayList<>();
        if (rules.paths().historians().isEmpty()) {
            tags.forEach(t -> out.add(new Allowed(t, null, pass.clearance())));
            return out;
        }
        // Read from the tag now, not a cache: the history read resolves the tag's historian
        // afresh, so the check must see what it uses.
        Map<String, String> historians = one
            ? Collections.singletonMap(key(tags.get(0)), access.historian(tags.get(0), deadline))
            : access.historians(tags, deadline);
        for (TagRef t : tags) {
            String h = historians.get(key(t));
            if (h == null) {
                // (Its provider could not say: told as such, as a tag read alone is.)
                throw new Errors.Undecided(TagAccess.historianUndecided(t.full()));
            }
            if (!rules.paths().allowsHistorian(h)) {
                throw new Errors.Refused("This tag's historian is not allowed here: " + t.full());
            }
            out.add(new Allowed(t, h, pass.clearance()));
        }
        return out;
    }

    private static TagRef inside(Rules rules, String path) {
        return rules.paths().allowedTag(path)
            .orElseThrow(() -> new Errors.Refused("This tag is outside the tags this chart may use: " + path));
    }

    static String key(TagRef t) {
        return TagAccess.key(t);
    }

    // ----- after a read, and right before it goes out -----

    /**
     * After a read, on its own thread: the tag checked again against the rules in force now, its
     * read permissions read again (the pass) and its historian too. The read stays pinned to the
     * historian it was allowed on ({@code before}): when the tag's historian changed while it ran
     * (the tag was moved to another one), its data may have come from either, so it is refused
     * ({@link Moved}) and not sent. Returns what the final check before the send holds: the tag,
     * the historian it was read from and the levels of the pass. Its tags are read by {@code deadline}.
     */
    public static Allowed afterRead(Access access, long start, long end, Allowed before, long deadline) throws Exception {
        Rules now = access.rules();
        checkRange(now, start, end);
        return pinned(before, allowedTag(access, now, before.tag().full(), deadline));
    }

    /**
     * The tag as allowed before a read, once it was allowed again after it ({@code after}): the same
     * historian, else {@link Moved}, paired with the levels of the later permission pass. A historian
     * not read before (none were named then) stays unread, so the final check refuses it once
     * historians are named.
     */
    public static Allowed pinned(Allowed before, Allowed after) {
        if (before.historian() != null && after.historian() != null
                && !before.historian().equalsIgnoreCase(after.historian())) {
            throw new Moved(before.tag().full());
        }
        return new Allowed(before.tag(), before.historian(), after.clearance());
    }

    /**
     * The last check, against the rules resolved just now: the session holds the security levels the
     * tag's last permission pass was read under, the tag is still inside the roots, and the
     * historian its data came from is still allowed. Reads nothing, so nothing waits between it and
     * the send or write it guards. A tag whose historian was not read (none were named when it was
     * checked) is refused once historians are named.
     */
    public static void stillAllowed(Rules now, Allowed a) {
        String path = a.tag().full();
        if (!now.clearance().equals(a.clearance())) {
            throw new Errors.Refused("Your security levels changed while this was read, so it is not shown: " + path);
        }
        if (!now.paths().allowsTag(a.tag())) {
            throw new Errors.Refused("This tag is outside the tags this chart may use: " + path);
        }
        if (!now.paths().historians().isEmpty()
                && (a.historian() == null || !now.paths().allowsHistorian(a.historian()))) {
            throw new Errors.Refused("This tag's historian is not allowed here: " + path);
        }
    }
}
