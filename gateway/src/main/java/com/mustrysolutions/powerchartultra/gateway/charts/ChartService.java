package com.mustrysolutions.powerchartultra.gateway.charts;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.LongSupplier;
import java.util.function.Supplier;
import java.util.stream.Collectors;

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
 * one row an answer uses for a chart it lists and has among the favourites ({@link #listing}), so
 * one answer never says two things of one chart. Before every statement but its first, each batch
 * of the counts and of the rows included, it asks its {@link Scan}: the deadline and the grant.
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
    public static final int MAX_FOLDER = 200;
    /**
     * Most UTF-8 bytes in a title or folder path: what a String column holds on a database that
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
            List<ChartRecord> rows, boolean more) {}

    /**
     * Whether a chart list may go on reading, asked before each statement after its first: throws
     * once the request's deadline passed, or what it was allowed when it started changed.
     */
    @FunctionalInterface
    public interface Scan {
        void check() throws ChartException;
    }

    /** Changes to a chart; null leaves a field as it is. */
    public record Patch(String title, String folder, Visibility visibility, List<String> shareRoles, String state) {}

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

    /** Creates or extends the tables now. */
    public void ensureStorage() throws Exception {
        store.ensureSchema();
    }

    /** Why favourites are unavailable (their table could not be created), null when they work. */
    public String favouritesProblem() {
        return store.favouriteProblem();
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

    /** How many candidates one statement of a list reads at most. */
    static final int LIST_PAGE = 500;

    /**
     * How long before a list starts a chart saved since is read again once the scan has gone over
     * more than one page: well past a save's time taken and its statement's 30 s.
     */
    static final long SAVED_MEANWHILE_MS = 2 * 60_000;

    /**
     * The user's stars, then the candidates: for an admin every chart, else only those the user may
     * be able to open (not private, or their own), scanned newest first in pages of
     * {@link #LIST_PAGE} until more than {@code listed} of them are ones the user may open (the exact
     * check, {@link ChartPermissions#canRead}) or none are left, only those kept (the newest
     * {@code listed} and one more, so a scan of many charts the user may not open keeps nothing of
     * them); then the star counts of the charts kept and the starred ones, none of any other; then
     * the rows of those same charts read again, each once, the rows the answer is built from, so
     * every title, visibility and owner it tells is as stored at that read (a chart made private
     * while the scan went on is left out by {@link #readable} and {@link #favourites}). The counts
     * and the rows are read in statements of at most {@link ChartStore#MAX_IDS} ids. {@code scan}
     * is asked before every statement after the first, before each of those batches too: the
     * request's deadline, and what it was allowed (stale once that changed), so no batch starts
     * past the deadline or after the grant changed. When favourites are unavailable (their table
     * could not be created) the charts are read without them and the listing says why.
     *
     * <p>A chart saved while the scan goes on moves to the newest, ahead of where the scan is, so a
     * scan of more than one page then reads the charts saved since {@link #SAVED_MEANWHILE_MS} before
     * it started once more, newest first, and keeps the newest of both (each chart once, as last
     * read): a chart that was there as the list started is never left out because it was saved
     * meanwhile. (A scan of one page is one statement, which sees each chart once.)
     */
    public Listing listing(ChartUser user, int listed, Scan scan) throws ChartException {
        long started = clock.getAsLong();
        Statements statements = new Statements(scan);
        List<ChartStore.Star> stars = List.of();
        String problem = null;
        try {
            if (user.authenticated()) {
                statements.next();
                stars = store.stars(user.source(), user.userName());
            }
        } catch (Exception e) {
            if (store.favouriteProblem() == null) {
                throw e instanceof ChartException c ? c : storage("read your favourites", e);
            }
            stars = List.of();
            problem = e.getMessage();
        }
        List<ChartRecord> open = new ArrayList<>();
        try {
            ChartUser candidatesOf = permissions.isAdmin(user) ? null : user;
            ChartStore.After after = null;
            int pages = 0;
            while (true) {
                statements.next();
                List<ChartRecord> page = store.candidates(candidatesOf, after, LIST_PAGE);
                pages++;
                // (Newest first: the first ones the user may open are the newest. Nothing else is kept.)
                for (ChartRecord r : page) {
                    if (open.size() > listed) {
                        break;
                    }
                    if (permissions.canRead(user, r)) {
                        open.add(r);
                    }
                }
                if (page.size() < LIST_PAGE || open.size() > listed) {
                    break;
                }
                after = ChartStore.After.of(page.get(page.size() - 1));
            }
            if (pages > 1) {
                open = withSavedMeanwhile(user, candidatesOf, open, listed, started - SAVED_MEANWHILE_MS, statements);
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("list the saved charts", e);
        }
        Set<String> shown = new LinkedHashSet<>();
        open.forEach(r -> shown.add(r.id()));
        stars.forEach(st -> shown.add(st.chartId()));
        Map<String, Integer> counts = Map.of();
        if (problem == null && !shown.isEmpty()) {
            try {
                counts = store.starCounts(shown, statements::next);
            } catch (Exception e) {
                if (statements.stoppedBy(e) || store.favouriteProblem() == null) {
                    throw e instanceof ChartException c ? c : storage("read your favourites", e);
                }
                stars = List.of();
                problem = e.getMessage();
            }
        }
        // (The rows the answer tells, read last: what the scan saw of them may have changed since.)
        List<ChartRecord> rows = new ArrayList<>();
        if (!shown.isEmpty()) {
            try {
                Map<String, ChartRecord> read = new HashMap<>();
                store.charts(shown, statements::next).forEach(r -> read.put(r.id(), r));
                // (In the scan's order, newest first, then the stars.)
                for (String id : shown) {
                    ChartRecord r = read.get(id);
                    if (r != null) {
                        rows.add(r);
                    }
                }
            } catch (ChartException e) {
                throw e;
            } catch (Exception e) {
                throw storage("list the saved charts", e);
            }
        }
        return new Listing(stars, counts, problem, rows, open.size() > listed);
    }

    /**
     * The charts the scan kept ({@code open}, newest first) with those saved after {@code since}
     * read again, each chart once as last read: the newest {@code listed} the user may open and one
     * more ({@link Meanwhile}). The pages stop once the rest cannot hold a chart among those.
     */
    private List<ChartRecord> withSavedMeanwhile(ChartUser user, ChartUser candidatesOf, List<ChartRecord> open,
            int listed, long since, Statements statements) throws Exception {
        Meanwhile merged = new Meanwhile(open, listed + 1);
        ChartStore.After after = null;
        while (true) {
            statements.next();
            List<ChartRecord> page = store.candidates(candidatesOf, after, LIST_PAGE, since);
            for (ChartRecord r : page) {
                merged.read(r, permissions.canRead(user, r));
            }
            if (page.size() < LIST_PAGE) {
                break;
            }
            ChartRecord last = page.get(page.size() - 1);
            merged.readTo(last.updatedAt());
            if (merged.settled(last.updatedAt())) {
                break;
            }
            after = ChartStore.After.of(last);
        }
        return merged.newest();
    }

    /** Newest first, as a list is: by when last saved, then by id. */
    private static final Comparator<ChartRecord> NEWEST = Comparator.comparingLong(ChartRecord::updatedAt).reversed()
        .thenComparing(ChartRecord::id);

    /**
     * The merge of a list's scan ({@code open}) with its second read of the charts saved meanwhile,
     * newest first, kept bounded: the newest {@code keep} charts the user may open, each as last read.
     * A chart of the second read is as it stays (that read sees each chart once), and so is one of the
     * scan saved later than the second read has come to, since a newer save of it would have been read
     * already; only a chart of the scan at or after that point may still be read again (and left out,
     * or moved). A chart with {@code keep} settled ones ahead of it is dropped (it can never be among the
     * newest {@code keep}), so at most {@code keep} settled charts are held, with no more of the scan's
     * than it kept; and once {@code keep} charts saved later than where the read is are held, nothing
     * after can be among them.
     */
    static final class Meanwhile {
        private final int keep;
        private final TreeSet<ChartRecord> held = new TreeSet<>(NEWEST);
        private final Map<String, ChartRecord> byId = new HashMap<>();
        /** The charts of the second read held. */
        private final Set<String> reread = new HashSet<>();

        Meanwhile(List<ChartRecord> open, int keep) {
            this.keep = keep;
            open.forEach(r -> {
                held.add(r);
                byId.put(r.id(), r);
            });
        }

        /** A chart of the second read, newest first: it replaces the scan's, kept only when the user may open it. */
        void read(ChartRecord r, boolean mayOpen) {
            ChartRecord was = byId.remove(r.id());
            if (was != null) {
                held.remove(was);
            }
            if (mayOpen) {
                held.add(r);
                byId.put(r.id(), r);
                reread.add(r.id());
            }
        }

        /**
         * The read has come to charts saved at {@code at}: every chart with {@code keep} settled ones
         * ahead of it is dropped (a chart of this read is settled, one of the scan saved later than
         * {@code at} too).
         */
        void readTo(long at) {
            int settled = 0;
            Iterator<ChartRecord> it = held.iterator();
            while (it.hasNext()) {
                ChartRecord r = it.next();
                if (settled >= keep) {
                    it.remove();
                    byId.remove(r.id());
                    reread.remove(r.id());
                } else if (reread.contains(r.id()) || r.updatedAt() > at) {
                    settled++;
                }
            }
        }

        /**
         * Whether {@code keep} charts saved later than {@code at} are held: every chart the rest of the
         * read has was saved at {@code at} or before, so it can be none of them, nor move one.
         */
        boolean settled(long at) {
            int later = 0;
            for (ChartRecord r : held) {
                if (r.updatedAt() <= at) {
                    break;
                }
                if (++later >= keep) {
                    return true;
                }
            }
            return false;
        }

        /** The newest {@code keep} held, newest first. */
        List<ChartRecord> newest() {
            return held.stream().limit(keep).collect(Collectors.toCollection(ArrayList::new));
        }

        /** How many charts are held (tests). */
        int size() {
            return held.size();
        }
    }

    /** The statements of one list: {@code scan} asked before each but the first. */
    private static final class Statements {
        private final Scan scan;
        private boolean first = true;
        /** What {@code scan} stopped the list with, null while it goes on. */
        private ChartException stop;

        Statements(Scan scan) {
            this.scan = scan;
        }

        void next() throws ChartException {
            if (!first) {
                try {
                    scan.check();
                } catch (ChartException e) {
                    stop = e;
                    throw e;
                }
            }
            first = false;
        }

        /** Whether {@code e} is {@code scan} stopping the list, never a favourites problem. */
        boolean stoppedBy(Exception e) {
            return e != null && e == stop;
        }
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

    /** Of these rows, the charts the user may open: their own first, then shared ones, each by folder and title. */
    public static List<ChartRecord> readable(ChartPermissions permissions, ChartUser user, List<ChartRecord> rows) {
        List<ChartRecord> out = new ArrayList<>();
        for (ChartRecord r : rows) {
            if (permissions.canRead(user, r)) {
                out.add(r);
            }
        }
        out.sort(Comparator
            .comparing((ChartRecord r) -> !user.owns(r.ownerSource(), r.ownerUser()))
            .thenComparing(ChartRecord::folder, String.CASE_INSENSITIVE_ORDER)
            .thenComparing(ChartRecord::title, String.CASE_INSENSITIVE_ORDER));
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
    public ChartRecord create(Guard guard, String title, String folder, Visibility visibility,
            List<String> roles, String state) throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        Visibility v = visibility == null ? Visibility.PRIVATE : visibility;
        mayCreate(first, v);
        long now = clock.getAsLong();
        ChartRecord r = new ChartRecord(ids.get(), user.source(), user.userName(), user.displayName(),
            cleanTitle(title), cleanFolder(folder), v, v == Visibility.ROLES ? cleanRoles(roles) : List.of(),
            cleanState(state), now, now, user.userName(), 1, 0);
        if (r.visibility() == Visibility.ROLES && r.shareRoles().isEmpty()) {
            throw new ChartException(Code.INVALID, "Pick at least one role to share with.");
        }
        try {
            store.insert(r, () -> {
                Rights n = sameUser(guard.now(), user);
                mayCreate(n, v);
            });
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
        Rights first = guard.now();
        ChartUser user = first.user();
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
        ChartRecord next = new ChartRecord(current.id(), current.ownerSource(), current.ownerUser(),
            current.ownerName(),
            patch.title() == null ? current.title() : cleanTitle(patch.title()),
            patch.folder() == null ? current.folder() : cleanFolder(patch.folder()),
            v, roles,
            patch.state() == null ? current.state() : cleanState(patch.state()),
            current.createdAt(), clock.getAsLong(), user.userName(), current.revision() + 1, 0);
        try {
            if (!store.update(next, current.revision(), () -> mayUpdate(sameUser(guard.now(), user), current, v, sharing))) {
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
        Rights first = guard.now();
        ChartUser user = first.user();
        ChartRecord current = editable(first, id);
        if (expectedRevision != current.revision()) {
            throw new ChartException(Code.CONFLICT, "This chart was saved again since you asked to delete it: nothing "
                + "was deleted. Open it again to see that version.");
        }
        try {
            if (!store.markDeleted(current.id(), current.revision(), clock.getAsLong(), user.userName(),
                    () -> mayEdit(sameUser(guard.now(), user), current))) {
                throw new ChartException(Code.CONFLICT,
                    "Someone else changed or deleted this chart meanwhile. Open it again to see its current version.");
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("delete the chart", e);
        }
        // The one who deleted it knows it is gone: their own star goes with it. Everyone else
        // keeps theirs, which says the chart was removed. (The chart is deleted either way: a
        // star that could not be taken off stays and can be taken off by hand.)
        try {
            store.unstar(user.source(), user.userName(), current.id(), ChartStore.Check.NONE);
        } catch (Exception ignored) {
            // Favourites unavailable: their own problem is shown in the chart list.
        }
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

    // ----- favourites -----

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
        Rights first = guard.now();
        ChartUser user = first.user();
        if (!user.authenticated()) {
            throw new ChartException(Code.FORBIDDEN, "Sign in to star charts.");
        }
        if (id == null || id.isBlank() || id.length() > 64) {
            throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
        }
        String chartId = id.trim();
        ChartStore.Check same = () -> sameUser(guard.now(), user);
        if (!on) {
            try {
                // The star is on the chart's own id; a database that compares ids without case
                // finds the chart by another spelling too.
                String own = store.find(chartId).map(ChartRecord::id).orElse(chartId);
                store.unstar(user.source(), user.userName(), own, same);
                if (!own.equals(chartId)) {
                    store.unstar(user.source(), user.userName(), chartId, same);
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
                });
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

    /** Folder parts trimmed, empty parts dropped, joined with "/". */
    static String cleanFolder(String folder) throws ChartException {
        if (folder == null) {
            return "";
        }
        List<String> parts = new ArrayList<>();
        for (String p : folder.split("/")) {
            String s = p.strip().replaceAll("\\s+", " ");
            if (!s.isEmpty()) {
                parts.add(s);
            }
        }
        String f = String.join("/", parts);
        if (f.length() > MAX_FOLDER || bytes(f) > MAX_TEXT_BYTES) {
            throw new ChartException(Code.INVALID, "This folder path is too long: a folder path has at most "
                + MAX_FOLDER + " characters, fewer with accented letters or symbols (" + MAX_TEXT_BYTES
                + " bytes as stored).");
        }
        return f;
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
    private static ChartException storage(String what, Exception e) {
        return new ChartException(Code.STORAGE, Errors.logged(log, "Could not " + what + " on the chart database", e), e);
    }
}
