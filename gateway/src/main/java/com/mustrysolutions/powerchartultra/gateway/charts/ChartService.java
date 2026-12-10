package com.mustrysolutions.powerchartultra.gateway.charts;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;
import com.mustrysolutions.powerchartultra.gateway.Errors;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;

/**
 * Saved-chart actions for one configuration, with every permission check on the gateway.
 * A chart that cannot be opened is reported by status only: its title and state never
 * leave this class for a user who may not read it.
 *
 * <p>The one boundary between a request and the chart table. A list reads the user's stars, then
 * the candidates newest first in bounded pages until it has found one more chart the user may
 * open than it lists, then the star counts of those and the starred charts, then the rows of those
 * same charts read again, each once, in statements of at most {@link ChartStore#MAX_IDS} ids: the
 * one row an answer uses for a chart it lists and has among the favourites ({@link #listing}, read
 * by {@link ChartList}), so one answer never says two things of one chart. Before every statement
 * but its first, each batch of the counts and of the rows included, it asks its {@link Scan}: the
 * deadline and the grant.
 * A write asks its {@link Guard} when it starts, and again on the connection it writes with,
 * right before its statement, after every read it made: the chart it changes is checked against
 * the {@link Rights} given then, and the statement itself holds the row to the revision that was
 * checked ({@link ChartStore#update}, {@link ChartStore#markDeleted}),
 * so a chart changed meanwhile, an admin role removed while the chart was looked up, or a request
 * past its deadline writes nothing.
 */
public final class ChartService {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    public static final int MAX_TITLE = 200;
    /**
     * Most UTF-8 bytes in a title or a tag: what a String column holds on a database that
     * counts its length in bytes (Oracle's VARCHAR2(255) by default), so a title of 200 characters
     * with many accented letters or symbols is refused rather than cut short.
     */
    public static final int MAX_TEXT_BYTES = StoreSchema.MAX_STRING;
    public static final int MAX_ROLES = 50;
    public static final int MAX_ROLE = 100;
    /**
     * Largest chart state in UTF-8 bytes: it fits the smallest text column of the
     * databases Ignition supports (MySQL TEXT holds 65,535 bytes), so no database cuts
     * a saved chart short.
     */
    public static final int MAX_STATE = 60_000;

    /** Most charts one user keeps starred in a configuration. */
    public static final int MAX_FAVOURITES = 500;

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final char[] ID_CHARS =
        "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz".toCharArray();

    /** What the user may do with a chart in a list or after opening it. */
    public record Access(boolean canEdit, boolean canShare, boolean mine) {}

    public record Opened(ReadStatus status, ChartRecord chart, Access access) {}

    /**
     * A chart in the user's favourites: {@code chart} only when the user may open it, else
     * the status says why not (removed, no access, not found) and nothing else of it is told,
     * but for a removed chart when it was deleted ({@code removedAt}, else 0), so the user can
     * tell two removed stars apart.
     */
    public record Favourite(String chartId, ReadStatus status, ChartRecord chart, long starredAt, long removedAt) {}

    /** Who a write is for, and what the configuration in force lets them do. */
    public record Rights(ChartUser user, ChartPermissions permissions) {}

    /**
     * What a write may do at this moment: asked when it starts and again right before its
     * statement, every time afresh. Throws when the request may no longer go on (its configuration,
     * chart table or user changed, or its deadline passed).
     */
    @FunctionalInterface
    public interface Guard {
        Rights now() throws ChartException;
    }

    /**
     * One answer's view of the chart table ({@link #listing}): the user's stars, the chart rows (the
     * candidates scanned and every starred chart) and how many stars each chart of the answer has.
     * {@code favouritesProblem}: why the stars could not be read (then there are none); {@code more}:
     * the scan stopped with more charts the user may open than were asked for.
     */
    public record Listing(List<ChartStore.Star> stars, Map<String, Integer> counts, String favouritesProblem,
            List<ChartRecord> rows, boolean more, Map<String, ChartUsage.Counts> opens, String usageProblem,
            long countingSince) {

        /** Without usage counts. */
        public Listing(List<ChartStore.Star> stars, Map<String, Integer> counts, String favouritesProblem,
                List<ChartRecord> rows, boolean more) {
            this(stars, counts, favouritesProblem, rows, more, Map.of(), null, 0);
        }
    }

    /**
     * A chart's usage as {@code charts.usage} reads it: the chart as read last (by status, else null)
     * and, when the chart opens for the user, its weeks; {@code problem} why the counts could not be read.
     */
    public record Usage(Opened opened, ChartUsage.Report report, String problem, long countingSince) {}

    /**
     * Whether a chart list may go on reading, asked before each statement after its first: throws
     * once the request's deadline passed, or what it was allowed when it started changed.
     */
    @FunctionalInterface
    public interface Scan {
        void check() throws ChartException;
    }

    /**
     * Changes to a chart; null leaves a field as it is. {@code tagsFromFolder}: the tags are an older
     * browser's folder, which only gives a chart without tags its tag, never replaces those it has.
     */
    public record Patch(String title, List<String> tags, Visibility visibility, List<String> shareRoles, String state,
            boolean tagsFromFolder) {
        public Patch(String title, List<String> tags, Visibility visibility, List<String> shareRoles, String state) {
            this(title, tags, visibility, shareRoles, state, false);
        }
    }

    private final ChartStore store;
    private final ChartPermissions permissions;
    private final LongSupplier clock;
    private final Supplier<String> ids;

    public ChartService(ChartStore store, ChartPermissions permissions) {
        this(store, permissions, System::currentTimeMillis, ChartService::newId);
    }

    public ChartService(ChartStore store, ChartPermissions permissions, LongSupplier clock, Supplier<String> ids) {
        this.store = store;
        this.permissions = permissions;
        this.clock = clock;
        this.ids = ids;
    }

    public ChartPermissions permissions() {
        return permissions;
    }

    /**
     * Creates or extends the tables now and claims the chart table; returns the claim as its owner
     * row holds it then ({@link ChartStore#ensureSchema}).
     */
    public Optional<TableClaims.Claim> ensureStorage() throws Exception {
        return store.ensureSchema();
    }

    /** Why favourites are unavailable (their table could not be created), null when they work. */
    public String favouritesProblem() {
        return store.favouriteProblem();
    }

    /** Why open counts are unavailable (their table could not be created), null when they work. */
    public String opensTableProblem() {
        return store.viewProblem();
    }

    /** Number of saved charts that are not deleted. */
    public int countLive() throws Exception {
        return store.countLive();
    }

    /** A random 16-character id (about 95 bits), safe in a URL. */
    public static String newId() {
        char[] c = new char[16];
        for (int i = 0; i < c.length; i++) {
            c[i] = ID_CHARS[RANDOM.nextInt(ID_CHARS.length)];
        }
        return new String(c);
    }

    /**
     * The user's stars, the charts they may open, the newest {@code listed} and one more, and the
     * star counts of those and of the starred charts, with the rows the answer is built from read
     * last, each chart once ({@link ChartList}: its scan, its second read of the charts saved
     * meanwhile and its statement budget, {@code scan} asked before every statement but the first).
     * When favourites are unavailable the charts are read without them and the listing says why. The
     * open counts are read on {@code usage}, the hook's threads for them.
     */
    public Listing listing(ChartUser user, int listed, Scan scan, UsageThreads usage) throws ChartException {
        return new ChartList(store, permissions, clock, usage).read(user, listed, scan);
    }

    /** {@link #listing(ChartUser, int, Scan, UsageThreads)} on threads for tests. */
    Listing listing(ChartUser user, int listed, Scan scan) throws ChartException {
        return listing(user, listed, scan, UsageThreads.forTests());
    }

    /** Of these charts, the newest {@code max} (by when they were last saved, then by id), in the order given. */
    public static List<ChartRecord> newest(List<ChartRecord> charts, int max) {
        if (charts.size() <= max) {
            return charts;
        }
        Set<String> kept = new HashSet<>(charts.stream()
            .sorted(Comparator.comparingLong(ChartRecord::updatedAt).reversed().thenComparing(ChartRecord::id))
            .limit(max).map(ChartRecord::id).toList());
        return charts.stream().filter(r -> kept.contains(r.id())).toList();
    }

    /** Of these rows, the charts the user may open: their own first, then shared ones, each by title. */
    public static List<ChartRecord> readable(ChartPermissions permissions, ChartUser user, List<ChartRecord> rows) {
        List<ChartRecord> out = new ArrayList<>();
        for (ChartRecord r : rows) {
            if (permissions.canRead(user, r)) {
                out.add(r);
            }
        }
        out.sort(Comparator
            .comparing((ChartRecord r) -> !user.owns(r.ownerSource(), r.ownerUser()))
            .thenComparing(ChartRecord::title, String.CASE_INSENSITIVE_ORDER)
            .thenComparing(ChartRecord::id));
        return out;
    }

    /** What the user may do with a chart, under these permissions. */
    public static Access access(ChartPermissions permissions, ChartUser user, ChartRecord chart) {
        boolean edit = permissions.canEdit(user, chart);
        return new Access(edit, edit && permissions.canShare(user), user.owns(chart.ownerSource(), chart.ownerUser()));
    }

    public Opened open(ChartUser user, String id) throws ChartException {
        return open(permissions, user, id);
    }

    private Opened open(ChartPermissions permissions, ChartUser user, String id) throws ChartException {
        if (id == null || id.isBlank() || id.length() > 64) {
            return new Opened(ReadStatus.NOT_FOUND, null, null);
        }
        Optional<ChartRecord> found;
        try {
            found = store.find(id.trim());
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("open the chart", e);
        }
        ReadStatus status = permissions.readStatus(user, found.orElse(null));
        if (status != ReadStatus.OK) {
            return new Opened(status, null, null);
        }
        ChartRecord chart = found.get();
        return new Opened(ReadStatus.OK, chart, access(permissions, user, chart));
    }

    /** Saves a new chart owned by the user the guard names, allowed again right before the write. */
    public ChartRecord create(Guard guard, String title, List<String> tags, Visibility visibility,
            List<String> roles, String state) throws ChartException {
        return create(guard, title, tags, visibility, roles, state, r -> { });
    }

    /**
     * As above, {@code made} told the chart the moment its statement succeeded, before the chart
     * database's connection is closed (a failure closing it is logged, the chart saved all the same).
     */
    public ChartRecord create(Guard guard, String title, List<String> tags, Visibility visibility,
            List<String> roles, String state, Consumer<ChartRecord> made) throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        Visibility v = visibility == null ? Visibility.PRIVATE : visibility;
        mayCreate(first, v);
        storable(user);
        long now = clock.getAsLong();
        ChartRecord r = new ChartRecord(ids.get(), user.source(), user.userName(), ownerName(user.displayName()),
            cleanTitle(title), "", ChartTags.clean(tags, first.permissions().tags(), List.of()), v,
            v == Visibility.ROLES ? cleanRoles(roles) : List.of(), cleanState(state), now, now, user.userName(), 1, 0);
        if (r.visibility() == Visibility.ROLES && r.shareRoles().isEmpty()) {
            throw new ChartException(Code.INVALID, "Pick at least one role to share with.");
        }
        try {
            store.insert(r, () -> {
                Rights n = sameUser(guard.now(), user);
                mayCreate(n, v);
                // (The tags as the configuration allows them right before the write.)
                ChartTags.clean(r.tags(), n.permissions().tags(), List.of());
            }, () -> made.accept(r));
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("save the chart", e);
        }
        return r;
    }

    private static void mayCreate(Rights r, Visibility v) throws ChartException {
        if (!r.user().authenticated()) {
            throw new ChartException(Code.FORBIDDEN, "Sign in to save charts.");
        }
        if (!r.permissions().canSave(r.user())) {
            throw new ChartException(Code.FORBIDDEN, "You may not save charts here.");
        }
        if (!r.permissions().canSetVisibility(r.user(), v)) {
            throw new ChartException(Code.FORBIDDEN, "You may not share charts.");
        }
    }

    /**
     * A user the chart table can name as stored: an identity provider name and a username of at most
     * {@link StoreSchema#MAX_STRING} characters and as many UTF-8 bytes (what a String column holds on
     * every database). They are who owns a chart and who changed it, so a longer one is refused,
     * never cut: cut, two users could be one owner.
     */
    static void storable(ChartUser user) throws ChartException {
        if (!fits(user.source()) || !fits(user.userName())) {
            throw new ChartException(Code.INVALID, "Your user name or identity provider name is longer than the "
                + "chart database keeps (" + StoreSchema.MAX_STRING + " characters, fewer with accented letters or "
                + "symbols), so charts cannot be saved or starred under it.");
        }
    }

    private static boolean fits(String s) {
        return s == null || s.length() <= StoreSchema.MAX_STRING && bytes(s) <= StoreSchema.MAX_STRING;
    }

    /**
     * The owner's name as it is shown (its display name), cut to what its column holds: at most
     * {@link StoreSchema#MAX_STRING} characters and as many UTF-8 bytes, never in the middle of a
     * character. Only shown, so a long one is cut rather than refused.
     */
    static String ownerName(String name) {
        if (fits(name)) {
            return name;
        }
        int end = Math.min(name.length(), StoreSchema.MAX_STRING);
        while (end > 0 && (!fits(name.substring(0, end)) || Character.isHighSurrogate(name.charAt(end - 1)))) {
            end--;
        }
        return name.substring(0, end);
    }

    /** The rights given right before a write are still for the user it started for. */
    private static Rights sameUser(Rights r, ChartUser user) throws ChartException {
        r.user().requireSame(user);
        return r;
    }

    /**
     * Applies a patch for an owner or admin: the chart looked up, then allowed again right before
     * the write under the rights given then, and written only while its stored revision is the one
     * looked up. The update is refused as a conflict unless the stored revision is
     * {@code expectedRevision}, the one the user's chart was read at (0 for a chart stored before
     * revisions were kept, compared like any other).
     */
    public ChartRecord update(Guard guard, String id, Patch patch, long expectedRevision) throws ChartException {
        return update(guard, id, patch, expectedRevision, r -> { });
    }

    /** As above, {@code made} told the chart as written the moment its statement succeeded (as {@link #create}). */
    public ChartRecord update(Guard guard, String id, Patch patch, long expectedRevision, Consumer<ChartRecord> made)
            throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        storable(user);
        ChartRecord current = editable(first, id);
        if (expectedRevision != current.revision()) {
            throw new ChartException(Code.CONFLICT, "Someone else changed this chart. Open it again to see their version.");
        }
        Visibility v = patch.visibility() == null ? current.visibility() : patch.visibility();
        boolean sharing = v != current.visibility() || patch.shareRoles() != null;
        mayUpdate(first, current, v, sharing);
        List<String> roles = v == Visibility.ROLES
            ? (patch.shareRoles() == null ? current.shareRoles() : cleanRoles(patch.shareRoles()))
            : List.of();
        if (v == Visibility.ROLES && roles.isEmpty()) {
            throw new ChartException(Code.INVALID, "Pick at least one role to share with.");
        }
        // (An older browser's folder never replaces the tags a chart has: it only gives one without tags its tag.)
        List<String> asked = patch.tagsFromFolder() && !current.tags().isEmpty() ? null : patch.tags();
        List<String> tags = asked == null ? current.tags()
            : ChartTags.clean(asked, first.permissions().tags(), current.tags());
        ChartRecord next = new ChartRecord(current.id(), current.ownerSource(), current.ownerUser(),
            current.ownerName(),
            patch.title() == null ? current.title() : cleanTitle(patch.title()),
            current.folder(), tags,
            v, roles,
            patch.state() == null ? current.state() : cleanState(patch.state()),
            current.createdAt(), clock.getAsLong(), user.userName(), current.revision() + 1, 0);
        try {
            if (!store.update(next, current.revision(), () -> {
                Rights n = sameUser(guard.now(), user);
                mayUpdate(n, current, v, sharing);
                if (asked != null) {
                    ChartTags.clean(next.tags(), n.permissions().tags(), current.tags());
                }
            }, () -> made.accept(next))) {
                throw new ChartException(Code.CONFLICT,
                    "Someone else changed or deleted this chart. Open it again to see its current version.");
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("save the chart", e);
        }
        return next;
    }

    private static void mayUpdate(Rights r, ChartRecord current, Visibility v, boolean sharing) throws ChartException {
        mayEdit(r, current);
        if (sharing && !r.permissions().canSetVisibility(r.user(), v)) {
            throw new ChartException(Code.FORBIDDEN, "You may not share charts.");
        }
    }

    /**
     * Deletes the chart at the revision the user confirmed ({@code expectedRevision}): looked up,
     * refused as a conflict when someone saved it since, allowed again right before the write, and
     * written only while its stored revision is still that one.
     */
    public void delete(Guard guard, String id, long expectedRevision) throws ChartException {
        delete(guard, id, expectedRevision, () -> { });
    }

    /**
     * As above, {@code made} run the moment the chart is deleted (its statement succeeded, before the
     * connection is closed).
     */
    public void delete(Guard guard, String id, long expectedRevision, Runnable made) throws ChartException {
        delete(guard, id, expectedRevision, null, made);
    }

    /**
     * A delete from the list of the charts nobody opens: the time it was read for ({@code listedAt}), the
     * cut-off it was read with ({@code unusedSince}, 0: worked out again from when counting started), the
     * time it said opens were lost from ({@code lostShown}, 0: it said none), whether the user confirmed
     * the delete knowing that ({@code confirmed}), and the gateway's opens ({@code views}, null: none).
     */
    public record CleanUp(long listedAt, long unusedSince, long lostShown, boolean confirmed, ChartViews views) {
        public CleanUp(long listedAt, boolean confirmed, ChartViews views) {
            this(listedAt, 0, 0, confirmed, views);
        }
    }

    /**
     * As above, for a chart deleted from the list of the charts nobody opens ({@code from}; null: from
     * elsewhere). Best effort, since Restore is what undoes a delete: refused as {@code STALE} when the
     * opens the list was built from are gone (the table counts from later than the list allowed,
     * {@link ChartUsage#unusedFrom} after {@code listedAt}: wiped or made again since); as a conflict when someone
     * other than the user opened the chart since the list was read (an open counted at or after
     * {@code listedAt}, or one still waiting to be counted; the user's own opens, to look at it before
     * deleting it, are no use), or when that cannot be read; and as {@code UNCONFIRMED} when the gateway
     * knows now of opens lost within the list's days that the list did not warn of: any when it said none,
     * or from earlier than it said, or any while the user did not confirm ({@link #unwarnedLoss}, the
     * markers read fresh, asked again right before the write). No star is taken off: a restore brings the
     * chart back with them.
     */
    public void delete(Guard guard, String id, long expectedRevision, CleanUp from, Runnable made)
            throws ChartException {
        delete(guard, id, expectedRevision, from, (Deletion d) -> made.run());
    }

    /** What a delete made: the chart's id, the revision it was deleted at and when (a restore names both). */
    public record Deletion(String id, long revision, long deletedAt) {}

    /** As above, {@code made} told the deletion the moment it is made. */
    public void delete(Guard guard, String id, long expectedRevision, CleanUp from, Consumer<Deletion> made)
            throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        storable(user);
        ChartRecord current = editable(first, id);
        if (expectedRevision != current.revision()) {
            throw new ChartException(Code.CONFLICT, "This chart was saved again since you asked to delete it: nothing "
                + "was deleted. Open it again to see that version.");
        }
        long window = 0;
        // (The markers of the opens lost as this delete read them: never as another request read them since.)
        ChartOpens.Lost markers = null;
        if (from != null && from.listedAt() > 0) {
            // (The list's basis first: the opens it was built from are still the table's. Both reads on the usage
            // threads in the table's database turn, as the list's own.)
            long since;
            boolean opened;
            try {
                DeleteBasis read = inUsageTurn(from.views(), () -> guard.now(), DELETE_BUSY, step -> () -> {
                    step.run();
                    ChartOpens.Read start;
                    try {
                        start = store.opens().freshMarkers(step, step, () -> ChartStore.QUERY_TIMEOUT_S);
                    } catch (ChartException e) {
                        throw e;
                    } catch (Exception e) {
                        throw cannotTell(storage("read when counting started", e).getMessage());
                    }
                    if (ChartUsage.unusedFrom(start.since()) > from.listedAt()) {
                        throw new ChartException(Code.STALE, COUNTED_AGAIN_SINCE_LISTED);
                    }
                    try {
                        boolean seen = from.views() == null
                            ? store.opens().openedSince(current.id(), from.listedAt(), null, step)
                            : from.views().openedSince(store.opens(), current.id(), from.listedAt(), user, step);
                        return new DeleteBasis(start.since(), start.lost(), seen);
                    } catch (ChartException e) {
                        throw e;
                    } catch (Exception e) {
                        throw cannotTell(storage("read whether the chart was opened", e).getMessage());
                    }
                });
                since = read.since();
                opened = read.opened();
                markers = read.lost();
            } catch (ChartException e) {
                if (e.code() == Code.TIMEOUT || e.code() == Code.STALE || String.valueOf(e.getMessage()).startsWith(CANNOT_TELL)) {
                    throw e;
                }
                throw cannotTell(e.getMessage());
            } catch (Exception e) {
                throw cannotTell(storage("read whether the chart was opened", e).getMessage());
            }
            // (The list's days: from its own cut-off, as it said opens were lost within them.)
            window = from.unusedSince() > 0 ? from.unusedSince() : ChartUsage.unusedSince(since, from.listedAt());
            if (opened) {
                throw new ChartException(Code.CONFLICT, OPENED_SINCE_LISTED);
            }
            long unwarned = unwarnedLoss(from, markers, window);
            if (unwarned > 0) {
                throw unconfirmed(unwarned);
            }
        }
        long days = window;
        ChartOpens.Lost read = markers;
        // (Right before the statement, on its connection: the grant, and for a clean-up delete the opens
        // lost since the list was read once more, which the user confirmed or not.)
        ChartStore.Check check = () -> {
            mayEdit(sameUser(guard.now(), user), current);
            long unwarned = from != null && from.listedAt() > 0 ? unwarnedLoss(from, read, days) : 0;
            if (unwarned > 0) {
                throw unconfirmed(unwarned);
            }
        };
        try {
            long now = clock.getAsLong();
            if (!store.markDeleted(current.id(), current.revision(), now, user, check,
                    () -> made.accept(new Deletion(current.id(), current.revision(), now)))) {
                throw new ChartException(Code.CONFLICT,
                    "This chart was changed or deleted since it was read: nothing was deleted. Open it again to see "
                    + "its current version.");
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("delete the chart", e);
        }
        // (Every star stays, the deleting user's too: Favourites says the chart was removed, and a
        // restore brings them back with it.)
    }

    /** The chart as stored now, for a user who may change it under these rights. */
    private ChartRecord editable(Rights r, String id) throws ChartException {
        Opened o = open(r.permissions(), r.user(), id);
        switch (o.status()) {
            case NOT_FOUND -> throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
            case REMOVED -> throw new ChartException(Code.REMOVED, "This chart was deleted.");
            case NO_ACCESS -> throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
            default -> { }
        }
        mayEdit(r, o.chart());
        return o.chart();
    }

    private static void mayEdit(Rights r, ChartRecord chart) throws ChartException {
        if (!r.permissions().canRead(r.user(), chart)) {
            throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
        }
        if (!r.permissions().canEdit(r.user(), chart)) {
            throw new ChartException(Code.FORBIDDEN, "Only the owner or an admin can change this chart.");
        }
    }

    /** What a delete from the clean-up list is refused with when the chart was opened since the list was read. */
    public static final String OPENED_SINCE_LISTED = "This chart was opened since the list was read, so it is in use: "
        + "nothing was deleted.";

    /**
     * What a delete from the clean-up list is refused with when the opens the list was built from are no
     * longer the table's: it counts from later than the list allowed (wiped, or made again).
     */
    public static final String COUNTED_AGAIN_SINCE_LISTED = "Opens are counted afresh since the list was read, so "
        + "what it was built from is gone: nothing was deleted. Read the list again.";

    /** What a clean-up delete says when whether its chart was opened since the list cannot be read. */
    private static final String CANNOT_TELL = "Whether this chart was opened since the list was read cannot be told, "
        + "so nothing was deleted: ";

    private static ChartException cannotTell(String why) {
        return new ChartException(Code.CONFLICT, CANNOT_TELL + why);
    }

    /** What a clean-up delete says when its reads of the opens did not get their turn in time. */
    static final String DELETE_BUSY = "The chart database did not answer in time while this chart's opens were read: "
        + "nothing was deleted. Try again in a moment.";

    /** What a delete from the clean-up list is refused with when opens since the list was read were lost. */
    public static final String LOST_SINCE_LISTED = "Some opens could not be recorded that the list did not warn of, so "
        + "this chart may be in use: nothing was deleted. Confirm the delete again to delete it all the same.";

    // ----- recently deleted -----

    /** Most charts one page of the recently deleted list holds; the browser asks for the next page. */
    public static final int MAX_DELETED = 500;

    /**
     * A deleted chart as the recently deleted list tells it, who deleted it ({@link ChartStore#deleterKey};
     * null: not kept) and whether the user may restore it.
     */
    public record Deleted(ChartRecord chart, String deletedByKey, boolean canRestore) {

        /** Whether {@code user} deleted it, by identity provider and username both (unknown: not). */
        public boolean deletedBy(ChartUser user) {
            return user.authenticated() && deletedByKey != null && deletedByKey.equals(ChartStore.deleterKey(user));
        }
    }

    /** A page of the recently deleted list, and whether more come after it. */
    public record DeletedPage(List<Deleted> items, boolean more) {}

    /**
     * One page of the charts deleted in the last {@link ChartUsage#RESTORE_DAYS} days that the user may
     * see there ({@link ChartPermissions#canSeeDeleted}: their own, or every one for an admin), the last
     * deleted first, after {@code after} (null: from the last deleted), at most {@link #MAX_DELETED}, and
     * whether more come after. The database is asked for the user's own (an admin's: all) in pages of one more
     * than {@link #MAX_DELETED}, so an admin's says whether more follow in one statement, and each row checked exactly, reading on until a page holds one more than it lists or none are left,
     * so the charts of owners a database that compares text without case takes for the user's never hide
     * theirs; {@code scan} asked before every page after the first. Read under {@code rights}, the grant
     * then decides each row once more.
     */
    public DeletedPage recentlyDeleted(Rights rights, ChartStore.DeletedAfter after, Scan scan)
            throws ChartException {
        ChartUser user = rights.user();
        if (!user.authenticated()) {
            return new DeletedPage(List.of(), false);
        }
        ChartUser owner = rights.permissions().isAdmin(user) ? null : user;
        long since = restorableSince();
        List<Deleted> out = new ArrayList<>();
        ChartStore.DeletedAfter from = after;
        try {
            while (out.size() <= MAX_DELETED) {
                if (from != after) {
                    scan.check();
                }
                // (One more than a page: an admin's page, every row of which is listed, says whether more
                // follow in one statement.)
                List<ChartStore.DeletedRow> rows = store.deleted(owner, since, from, MAX_DELETED + 1);
                for (ChartStore.DeletedRow d : rows) {
                    ChartRecord r = d.chart();
                    if (rights.permissions().canSeeDeleted(user, r)) {
                        out.add(new Deleted(r, d.deletedByKey(), rights.permissions().canRestore(user, r)));
                    }
                }
                if (rows.size() <= MAX_DELETED) {
                    break;
                }
                ChartRecord last = rows.get(rows.size() - 1).chart();
                from = new ChartStore.DeletedAfter(last.deletedAt(), last.id());
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("list the charts deleted lately", e);
        }
        boolean more = out.size() > MAX_DELETED;
        return new DeletedPage(List.copyOf(more ? out.subList(0, MAX_DELETED) : out), more);
    }

    /** From when a deleted chart can still be restored (epoch ms). */
    private long restorableSince() {
        return clock.getAsLong() - ChartUsage.RESTORE_DAYS * ChartUsage.DAY_MS;
    }

    /**
     * Restores the deletion the user saw ({@code deletedAt} and {@code revision}, as the recently deleted
     * list showed it) of a chart deleted in the last {@link ChartUsage#RESTORE_DAYS} days: looked up,
     * allowed ({@link ChartPermissions#canRestore}) and allowed again right before the write, written only
     * while it is still deleted as read. Its revision one more, saved now by the user who restores it (a
     * restore counts as a save: the clean-up leaves it out for {@link ChartUsage#UNUSED_DAYS} days), everything
     * else as it was, its stars too. {@code made} told the chart the moment it is restored. A chart the user
     * may not see (missing, a live chart they may not open, a deleted one not theirs) is not found, before
     * anything else is said of it; refused as a conflict when it is not deleted, deleted again or changed
     * since that deletion, deleted too long ago, or restored or changed meanwhile.
     */
    public ChartRecord restore(Guard guard, String id, long deletedAt, long revision, Consumer<ChartRecord> made)
            throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        storable(user);
        Optional<ChartRecord> found;
        try {
            found = id == null || id.isBlank() || id.length() > 64 ? Optional.empty() : store.find(id.trim());
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("restore the chart", e);
        }
        ChartRecord current = found.orElse(null);
        if (current == null || (current.deleted() ? !first.permissions().canSeeDeleted(user, current)
                : !first.permissions().canRead(user, current))) {
            throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
        }
        if (!current.deleted()) {
            throw new ChartException(Code.CONFLICT, "This chart is not deleted: there is nothing to restore.");
        }
        if (current.deletedAt() != deletedAt || current.revision() != revision) {
            throw new ChartException(Code.CONFLICT, "This chart was restored, changed or deleted again since the "
                + "list was read: nothing was restored. Look at Recently deleted again.");
        }
        if (current.deletedAt() < restorableSince()) {
            throw tooOld();
        }
        mayRestore(first, current);
        long now = clock.getAsLong();
        ChartRecord restored = new ChartRecord(current.id(), current.ownerSource(), current.ownerUser(),
            current.ownerName(), current.title(), current.folder(), current.tags(), current.visibility(),
            current.shareRoles(), current.state(), current.createdAt(), now, user.userName(), current.revision() + 1, 0);
        try {
            // (Its 30 days asked again right before the statement, and held by it.)
            if (!store.restore(current.id(), current.deletedAt(), current.revision(), restored.revision(), now,
                    user.userName(), () -> mayRestore(sameUser(guard.now(), user), current), this::restorableSince,
                    () -> made.accept(restored))) {
                if (current.deletedAt() < restorableSince()) {
                    throw tooOld();
                }
                throw new ChartException(Code.CONFLICT,
                    "This chart was restored or changed since it was read. Look at the Charts tab.");
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("restore the chart", e);
        }
        return restored;
    }

    private static ChartException tooOld() {
        return new ChartException(Code.CONFLICT, "This chart was deleted more than " + ChartUsage.RESTORE_DAYS
            + " days ago and can no longer be restored.");
    }

    private static void mayRestore(Rights r, ChartRecord chart) throws ChartException {
        if (!r.permissions().canRestore(r.user(), chart)) {
            throw new ChartException(Code.FORBIDDEN, "Only the owner, while they may save charts, or an admin can "
                + "restore this chart.");
        }
    }

    // ----- usage -----

    /**
     * Since when the gateway knows now of opens of this table lost within the clean-up list's days (from
     * {@code window}) that the user was not warned of and confirmed (0: none): the markers as this delete
     * read them ({@code markers}, {@link ChartOpens#freshMarkers}: never as another request read them since)
     * and the gateway's ledger now, held only in memory or unknown too ({@link ChartViews#lostSince}). None
     * lost: none. Lost: unless the list said so from no later than they start and the user confirmed it,
     * whenever they were lost (a loss written to the markers by another gateway after the list was read
     * included).
     */
    private long unwarnedLoss(CleanUp from, ChartOpens.Lost markers, long window) {
        if (from.views() == null) {
            return 0;
        }
        long lost = from.views().lostSince(store.opens(), markers, window);
        return lost > 0 && !(from.confirmed() && from.lostShown() > 0 && lost >= from.lostShown()) ? lost : 0;
    }

    /**
     * A clean-up delete refused until it is confirmed, naming since when opens were lost
     * ({@code opensLostSince}), so the warning the user confirms says the time the gateway refused for.
     */
    private static ChartException unconfirmed(long lostSince) {
        JsonObject detail = new JsonObject();
        detail.addProperty("opensLostSince", lostSince);
        return new ChartException(Code.UNCONFIRMED, LOST_SINCE_LISTED, detail);
    }

    /**
     * This chart table by its connection's name and table ({@link ChartOpens#usageTable}), for the opens
     * lost the gateway keeps by that name.
     */
    public String usageTable() {
        return store.opens().usageTable();
    }

    /**
     * What keeps the upkeep of the chart table's opens from being done, for the configuration's status (null:
     * nothing): the opens past {@link ChartUsage#KEEP_DAYS} days could not be removed, and why
     * ({@link ChartOpens#pruneProblem}). Counting and the lists work all the same.
     */
    public String upkeepProblem() {
        return store.opens().pruneProblem();
    }

    /** The opens of this service's charts: counted, pruned, and their lost ones ({@link ChartOpens}). */
    ChartOpens opens() {
        return store.opens();
    }

    /**
     * A chart's opens per week over the last {@link ChartUsage#WEEKS} weeks, for a user who may open
     * it: the chart read first and only for such a user the counts, {@code scan} asked before each of
     * their statements (the request's deadline, the grant), then the chart read again, which decides
     * what goes out (a sharing change made while the counts were read applies). Anyone else gets the
     * chart's status alone. Counts that cannot be read (their table is unavailable, the database
     * failed) leave the report out and say why. With the report, when the table started counting. The
     * counts are read on {@code usage} in their database's turn, as a list's are, and waited for
     * {@link ChartList#USAGE_BUDGET_MS} at most (the turn too): past it, or with its queue full, the report
     * is left out and says why ({@link ChartList#OVER_BUDGET}, {@link ChartList#COUNTS_BUSY}), so a slow
     * chart database never holds the request's own work thread.
     */
    public Usage usage(ChartUser user, String id, Scan scan, UsageThreads usage) throws ChartException {
        if (id == null || id.isBlank() || id.length() > 64) {
            return new Usage(new Opened(ReadStatus.NOT_FOUND, null, null), null, null, 0);
        }
        Opened first = open(user, id);
        if (first.status() != ReadStatus.OK) {
            return new Usage(first, null, null, 0);
        }
        // (The chart's own id: a database that compares ids without case found it by another spelling.)
        String own = first.chart().id();
        long now = clock.getAsLong();
        ChartUsage.Report report = null;
        String problem = null;
        long since = 0;
        long until = clock.getAsLong() + ChartList.USAGE_BUDGET_MS;
        // (As a list's counts: the budget, and the request's deadline and grant, asked when the task starts,
        // before its connection is taken, and before each statement; never once this thread stopped waiting,
        // so a task that waited past them does nothing.)
        java.util.concurrent.atomic.AtomicBoolean given = new java.util.concurrent.atomic.AtomicBoolean();
        ChartStore.Check step = () -> {
            if (given.get() || clock.getAsLong() >= until) {
                throw new ChartException(Code.TIMEOUT, ChartList.OVER_BUDGET);
            }
            scan.check();
        };
        java.util.function.IntSupplier left = () -> (int) Math.max(1, Math.ceil((until - clock.getAsLong()) / 1000.0));
        try {
            java.util.concurrent.Future<Weekly> read = usage.submit(store.opens().countingLane(),
                Math.max(0, until - clock.getAsLong()), () -> {
                    step.run();
                    ChartUsage.Report r = store.opens().weeklyOpens(own, ChartUsage.firstWeek(now), now, step);
                    long s;
                    try {
                        s = store.opens().countingSince(step, step, left);
                    } catch (ChartException e) {
                        if (e.code() == Code.TIMEOUT || e.code() == Code.STALE) {
                            throw e;
                        }
                        s = 0;
                    } catch (Exception e) {
                        s = 0;
                    }
                    return new Weekly(r, s);
                });
            Weekly w;
            try {
                w = read.get(Math.max(0, until - clock.getAsLong()), java.util.concurrent.TimeUnit.MILLISECONDS);
            } catch (java.util.concurrent.ExecutionException e) {
                throw e.getCause() instanceof Exception x ? x : e;
            }
            report = w.report();
            since = w.since();
        } catch (java.util.concurrent.TimeoutException | InterruptedException e) {
            if (e instanceof InterruptedException) {
                Thread.currentThread().interrupt();
            }
            problem = ChartList.OVER_BUDGET;
        } catch (java.util.concurrent.RejectedExecutionException e) {
            problem = ChartList.COUNTS_BUSY;
        } catch (ChartException e) {
            if (ChartList.OVER_BUDGET.equals(e.getMessage())) {
                problem = ChartList.OVER_BUDGET;
            } else if (e.code() == Code.TIMEOUT || e.code() == Code.STALE) {
                throw e;
            } else {
                problem = e.getMessage();
            }
        } catch (Exception e) {
            problem = storage("read how often the chart was opened", e).getMessage();
        } finally {
            given.set(true);
        }
        scan.check();
        Opened o = open(user, own);
        return o.status() == ReadStatus.OK ? new Usage(o, report, problem, since) : new Usage(o, null, null, 0);
    }

    /** {@link #usage(ChartUser, String, Scan, UsageThreads)} on threads for tests. */
    Usage usage(ChartUser user, String id, Scan scan) throws ChartException {
        return usage(user, id, scan, UsageThreads.forTests());
    }

    /** A chart's weeks of opens and the counting start, as read on the usage threads. */
    private record Weekly(ChartUsage.Report report, long since) {
    }

    /**
     * The charts nobody uses, for an admin: made and last saved before the cut-off (saving is use) and
     * not opened since, the cut-off {@link ChartUsage#unusedSince} ({@link ChartUsage#UNUSED_DAYS} days
     * ago, or when the table started counting when that is later). Least recently opened first (never
     * opened first), then the oldest made; at most {@code max} and whether there are more
     * ({@link ChartOpens#unused}), with the admin's stars and the star counts of those charts (when
     * favourites are unavailable, none, and why); then the rows of those charts read again, last, which
     * the answer is built from: one deleted or saved meanwhile is left out, one renamed told as it is
     * now. {@code scan} is asked before every statement after the first; {@code views} (null: none) tells
     * the counts still waiting (a chart with one, taken before the charts are read, is left out: it was
     * opened) and the opens lost. Refused when the user is no admin, the opens cannot be
     * read, or they have been counted fewer than {@link ChartUsage#UNUSED_FROM_DAYS} days.
     */
    public Unused unused(ChartUser user, int max, Scan scan, ChartViews views) throws ChartException {
        if (!permissions.isAdmin(user)) {
            throw new ChartException(Code.FORBIDDEN, "Only an admin can list the charts nobody opens.");
        }
        long countingSince;
        long since;
        // (Read from now, or from the open of the earliest count still waiting: a delete from it asks whether
        // the chart was opened since, ChartViews.openedSince.)
        long now0 = clock.getAsLong();
        long listedAt = views == null ? now0 : views.listedAt(store.opens(), now0);
        List<ChartOpens.UnusedChart> found;
        ChartOpens.Lost markers;
        try {
            CleanUpRead r = inUsageTurn(views, scan::check, ChartList.CLEAN_UP_BUSY, step -> () -> {
                step.run();
                // (Read from the database the list is read from now: never a start kept from another. The
                // markers of the opens lost as this list read them warn of what it says.)
                ChartOpens.Read read = store.opens().freshMarkers(step, step, () -> ChartStore.QUERY_TIMEOUT_S);
                long start = read.since();
                // (From the time it answers for, as a delete from it is judged: ChartService.delete.)
                if (ChartUsage.unusedFrom(start) > listedAt) {
                    throw new ChartException(Code.CONFLICT, "Opens are counted since " + day(start)
                        + " (UTC), too short to tell which charts nobody opens: they can be listed from "
                        + day(ChartUsage.unusedFrom(start)) + ".");
                }
                long cutOff = ChartUsage.unusedSince(start, clock.getAsLong());
                step.run();
                // (Taken before the statement: a chart whose open waits to be counted was opened, so it is left
                // out, whether its count lands before the statement reads or after; as many more read for them.)
                Set<String> opened = views == null ? Set.of() : views.waitingCharts(store.opens());
                List<ChartOpens.UnusedChart> rows = new ArrayList<>(store.opens().unused(cutOff,
                    max + 1 + opened.size(), step));
                rows.removeIf(u -> opened.contains(u.chart().id()));
                return new CleanUpRead(start, cutOff, rows, read.lost());
            });
            countingSince = r.countingSince();
            since = r.since();
            found = r.rows();
            markers = r.lost();
        } catch (ChartException e) {
            if (e.code() == Code.TIMEOUT || e.code() == Code.STALE) {
                throw e;
            }
            throw new ChartException(e.code(), "The charts nobody opens cannot be listed: " + e.getMessage());
        } catch (Exception e) {
            throw storage("list the charts nobody opens", e);
        }
        boolean more = found.size() > max;
        List<ChartOpens.UnusedChart> kept = more ? found.subList(0, max) : found;
        List<String> ids = kept.stream().map(u -> u.chart().id()).toList();
        Set<String> starred = new HashSet<>();
        Map<String, Integer> counts = Map.of();
        String problem = null;
        try {
            scan.check();
            if (user.authenticated()) {
                store.stars(user.source(), user.userName()).forEach(st -> starred.add(st.chartId()));
            }
            counts = store.starCounts(ids, scan::check);
        } catch (ChartException e) {
            if (e.code() == Code.TIMEOUT || e.code() == Code.STALE) {
                throw e;
            }
            starred.clear();
            problem = e.getMessage();
        } catch (Exception e) {
            starred.clear();
            problem = storage("read your favourites", e).getMessage();
        }
        // (The rows the answer tells, read last, in the order found.)
        Map<String, ChartRecord> now = new HashMap<>();
        try {
            scan.check();
            store.charts(ids, scan::check).forEach(r -> now.put(r.id(), r));
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("list the charts nobody opens", e);
        }
        List<ChartOpens.UnusedChart> rows = new ArrayList<>();
        for (ChartOpens.UnusedChart u : kept) {
            ChartRecord r = now.get(u.chart().id());
            if (r != null && r.deletedAt() == 0 && r.updatedAt() < since) {
                rows.add(new ChartOpens.UnusedChart(r, u.lastOpened()));
            }
        }
        return new Unused(List.copyOf(rows), more, starred, counts, problem, countingSince, since,
            views == null ? 0 : views.lostSince(store.opens(), markers, since), listedAt);
    }

    /**
     * A clean-up read on the hook's {@link UsageThreads} in its database's turn ({@link ChartOpens#countingLane}),
     * as the lists' counts and a chart's weeks, within {@link ChartList#CLEAN_UP_BUDGET_MS}: a slow chart
     * database holds one of those threads, never a work thread past the budget. {@code before} (the request's
     * deadline and grant) is asked before it is handed over, and the task's step asks the budget and
     * {@code before} again as it starts, before its connection is taken and before each statement; past the
     * budget, or once this thread stopped waiting, it does nothing more. Without the usage threads (tests) it
     * runs here. Past the budget, or with their queue full, a timeout saying {@code busy}.
     */
    private <T> T inUsageTurn(ChartViews views, ChartStore.Check before, String busy,
            java.util.function.Function<ChartStore.Check, java.util.concurrent.Callable<T>> task) throws Exception {
        long until = clock.getAsLong() + ChartList.CLEAN_UP_BUDGET_MS;
        java.util.concurrent.atomic.AtomicBoolean given = new java.util.concurrent.atomic.AtomicBoolean();
        ChartStore.Check step = () -> {
            if (given.get() || clock.getAsLong() >= until) {
                throw new ChartException(Code.TIMEOUT, busy);
            }
            before.run();
        };
        java.util.concurrent.Callable<T> read = task.apply(step);
        try {
            if (views == null || views.usage() == null) {
                return read.call();
            }
            before.run();
            java.util.concurrent.Future<T> f = views.usage().submit(store.opens().countingLane(),
                Math.max(0, until - clock.getAsLong()), read);
            try {
                return f.get(Math.max(0, until - clock.getAsLong()), java.util.concurrent.TimeUnit.MILLISECONDS);
            } catch (java.util.concurrent.ExecutionException e) {
                throw e.getCause() instanceof Exception x ? x : e;
            }
        } catch (java.util.concurrent.TimeoutException | java.util.concurrent.RejectedExecutionException e) {
            throw new ChartException(Code.TIMEOUT, busy);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new ChartException(Code.TIMEOUT, busy);
        } finally {
            given.set(true);
        }
    }

    /** What the clean-up list read of the opens: when counting started, the cut-off and the charts found. */
    private record CleanUpRead(long countingSince, long since, List<ChartOpens.UnusedChart> rows, ChartOpens.Lost lost) {}

    /** What a clean-up delete read in its database's turn: the counting start, the opens lost and whether opened. */
    private record DeleteBasis(long since, ChartOpens.Lost lost, boolean opened) {}

    /** The UTC day of an instant, as ISO text. */
    private static String day(long epochMs) {
        return java.time.Instant.ofEpochMilli(epochMs).atZone(java.time.ZoneOffset.UTC).toLocalDate().toString();
    }

    /**
     * The charts nobody uses, as {@link #unused} reads them, whether there are more, the user's stars
     * among them and their star counts ({@code favouritesProblem} why those could not be read); when the
     * table started counting, the cut-off, and since when opens after it may be missing
     * ({@link ChartViews#lostSince}, 0: none lost); and the time it was read for, which a delete from it
     * names ({@link #delete(Guard, String, long, CleanUp, Runnable)}).
     */
    public record Unused(List<ChartOpens.UnusedChart> charts, boolean more, Set<String> starred,
            Map<String, Integer> counts, String favouritesProblem, long countingSince, long since, long lostSince,
            long listedAt) {}

    // ----- favourites -----

    /**
     * Whether Clear removed leaves a star on this chart: it is there, or deleted lately enough to be
     * restored (with every star) by the gateway's clock.
     */
    boolean keepsStar(ChartRecord chart) {
        return !chart.deleted() || chart.deletedAt() > clock.getAsLong() - ChartUsage.RESTORE_DAYS * ChartUsage.DAY_MS;
    }

    /** How often a star is tried again when its chart changed while it was allowed. */
    static final int STAR_ATTEMPTS = 3;

    /**
     * Stars a chart the user may open, or takes the star off. Anonymous sessions cannot star.
     * Taking a star off needs no access to the chart: a star on a chart that was deleted or
     * is no longer shared with the user is theirs to remove. A star is allowed on the chart as it
     * was read and written only while the chart is still at that revision and not deleted; when it
     * moved on meanwhile (made private, say), it is read and allowed again.
     */
    public String star(Guard guard, String id, boolean on) throws ChartException {
        return star(guard, id, on, own -> { });
    }

    /**
     * As above, {@code made} told the chart's own id the moment the star is as asked (stored, taken
     * off, or there already; a write's statement succeeded, before its connection is closed), before
     * anything else is read or written.
     */
    public String star(Guard guard, String id, boolean on, Consumer<String> made) throws ChartException {
        return star(guard, id, on, false, made);
    }

    /**
     * As above; with {@code removedOnly} (Clear removed) a star is taken off only when its chart cannot
     * come back ({@link #keepsStar}: no such chart, or deleted more than {@link ChartUsage#RESTORE_DAYS}
     * days ago by the gateway's clock). Else it stays, nothing is written and {@code made} is not told.
     */
    public String star(Guard guard, String id, boolean on, boolean removedOnly, Consumer<String> made) throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        if (!user.authenticated()) {
            throw new ChartException(Code.FORBIDDEN, "Sign in to star charts.");
        }
        storable(user);
        if (id == null || id.isBlank() || id.length() > 64) {
            throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
        }
        String chartId = id.trim();
        ChartStore.Check same = () -> sameUser(guard.now(), user);
        if (!on) {
            try {
                // The star is on the chart's own id; a database that compares ids without case
                // finds the chart by another spelling too.
                Optional<ChartRecord> chart = store.find(chartId);
                String own = chart.map(ChartRecord::id).orElse(chartId);
                if (removedOnly && chart.isPresent() && keepsStar(chart.get())) {
                    return own;
                }
                store.unstar(user.source(), user.userName(), own, same, () -> made.accept(own));
                if (!own.equals(chartId)) {
                    store.unstar(user.source(), user.userName(), chartId, same, () -> { });
                }
                return own;
            } catch (ChartException e) {
                throw e;
            } catch (Exception e) {
                throw storage("take the star off", e);
            }
        }
        for (int attempt = 0; attempt < STAR_ATTEMPTS; attempt++) {
            Rights r = attempt == 0 ? first : sameUser(guard.now(), user);
            Opened o = open(r.permissions(), user, chartId);
            switch (o.status()) {
                case NOT_FOUND -> throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
                case REMOVED -> throw new ChartException(Code.REMOVED, "This chart was deleted.");
                case NO_ACCESS -> throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
                default -> { }
            }
            // (The chart's own id: one star per person, whichever spelling the database matched.)
            ChartRecord chart = o.chart();
            String own = chart.id();
            ChartStore.Starred done;
            try {
                if (store.isStarred(user.source(), user.userName(), own)) {
                    made.accept(own);
                    return own;
                }
                if (store.stars(user.source(), user.userName()).size() >= MAX_FAVOURITES) {
                    throw new ChartException(Code.INVALID, "You have " + MAX_FAVOURITES
                        + " favourites already: take the star off one first.");
                }
                // (A star is the user's own row and tells nothing of the chart: the user may still open
                // the chart as it was read, under the rights in force right before the write, and the
                // statement writes it only while the chart is still that revision.)
                done = store.star(user.source(), user.userName(), own, chart.revision(), clock.getAsLong(), () -> {
                    Rights n = sameUser(guard.now(), user);
                    if (!n.permissions().canRead(n.user(), chart)) {
                        throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
                    }
                }, () -> made.accept(own));
            } catch (ChartException e) {
                throw e;
            } catch (Exception e) {
                throw storage("star the chart", e);
            }
            if (done != ChartStore.Starred.MOVED) {
                return own;
            }
        }
        throw new ChartException(Code.CONFLICT, "This chart kept changing while it was starred. Try again.");
    }

    /**
     * The favourites of a listing under these permissions: the charts the user may open by title,
     * then the stars whose chart they can no longer open, the newest first. Reads nothing.
     */
    public static List<Favourite> favourites(ChartPermissions permissions, ChartUser user, Listing listing) {
        if (!user.authenticated()) {
            return List.of();
        }
        Map<String, ChartRecord> charts = new HashMap<>();
        for (ChartRecord r : listing.rows()) {
            charts.put(r.id(), r);
        }
        List<Favourite> open = new ArrayList<>();
        List<Favourite> closed = new ArrayList<>();
        for (ChartStore.Star star : listing.stars()) {
            ChartRecord r = charts.get(star.chartId());
            ReadStatus status = permissions.readStatus(user, r);
            if (status == ReadStatus.OK) {
                open.add(new Favourite(star.chartId(), status, r, star.createdAt(), 0));
            } else {
                closed.add(new Favourite(star.chartId(), status, null, star.createdAt(),
                    status == ReadStatus.REMOVED && r != null ? r.deletedAt() : 0));
            }
        }
        open.sort(Comparator.comparing((Favourite f) -> f.chart().title(), String.CASE_INSENSITIVE_ORDER)
            .thenComparing(Favourite::chartId));
        open.addAll(closed);
        return open;
    }

    /** The chart's own id, as stored (a database that compares ids without case finds it by another spelling too); the id as given when there is none. */
    public String ownId(String id) throws ChartException {
        String trimmed = id == null ? "" : id.trim();
        if (trimmed.isEmpty() || trimmed.length() > 64) {
            return trimmed;
        }
        try {
            return store.find(trimmed).map(ChartRecord::id).orElse(trimmed);
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("open the chart", e);
        }
    }

    public boolean isStarred(ChartUser user, String id) throws ChartException {
        if (!user.authenticated()) {
            return false;
        }
        try {
            String own = store.find(id).map(ChartRecord::id).orElse(id);
            return store.isStarred(user.source(), user.userName(), own);
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("read your favourites", e);
        }
    }

    public int starCount(String id) throws ChartException {
        try {
            return store.starCount(id);
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("count the stars", e);
        }
    }

    /**
     * The star count to show with a chart: only for a shared chart, where it says how many
     * people keep it; null for a private one. Never who starred it.
     */
    public static Integer shownStars(ChartRecord chart, int count) {
        return chart.visibility() == Visibility.PRIVATE ? null : count;
    }

    static String cleanTitle(String title) throws ChartException {
        String t = title == null ? "" : title.strip().replaceAll("\\s+", " ");
        if (t.isEmpty()) {
            throw new ChartException(Code.INVALID, "Give the chart a title.");
        }
        if (t.length() > MAX_TITLE || bytes(t) > MAX_TEXT_BYTES) {
            throw new ChartException(Code.INVALID, "This title is too long: a title has at most " + MAX_TITLE
                + " characters, fewer with accented letters or symbols (" + MAX_TEXT_BYTES + " bytes as stored).");
        }
        return t;
    }

    private static int bytes(String s) {
        return s.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
    }

    static List<String> cleanRoles(List<String> roles) throws ChartException {
        LinkedHashSet<String> out = new LinkedHashSet<>();
        if (roles != null) {
            for (String r : roles) {
                if (r != null && !r.isBlank()) {
                    if (r.strip().length() > MAX_ROLE) {
                        throw new ChartException(Code.INVALID, "A role name has at most " + MAX_ROLE + " characters.");
                    }
                    out.add(r.strip());
                }
            }
        }
        if (out.size() > MAX_ROLES) {
            throw new ChartException(Code.INVALID, "Share with at most " + MAX_ROLES + " roles.");
        }
        return List.copyOf(out);
    }

    static String cleanState(String state) throws ChartException {
        if (state == null || state.isBlank()) {
            return "{}";
        }
        if (state.getBytes(java.nio.charset.StandardCharsets.UTF_8).length > MAX_STATE) {
            throw new ChartException(Code.INVALID, "This chart is too large to save (at most " + MAX_STATE / 1000
                + " kB as stored). Charts grow mostly with many chart notes or many long tag paths: remove chart "
                + "notes or pens it no longer needs.");
        }
        try {
            if (!JsonParser.parseString(state).isJsonObject()) {
                throw new ChartException(Code.INVALID, "The chart state is not valid.");
            }
        } catch (RuntimeException e) {
            throw new ChartException(Code.INVALID, "The chart state is not valid.");
        }
        return state;
    }

    /** A failure of the chart database: its own text in the gateway log, a plain message with a reference to it. */
    static ChartException storage(String what, Exception e) {
        return new ChartException(Code.STORAGE, Errors.logged(log, "Could not " + what + " on the chart database", e), e);
    }
}
