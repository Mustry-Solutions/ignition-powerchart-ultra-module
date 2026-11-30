package com.mustrysolutions.powerchartultra.gateway.charts;

import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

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
 * <p>The one boundary between a request and the chart table. A read for an answer reads the
 * chart rows last, in one statement after the stars and counts ({@link #listing}), so one answer
 * never says two things of one chart. A write asks its {@link Guard} when it starts, and again on
 * the connection it writes with, right before its statement, after every read it made: the chart
 * it changes is checked against the {@link Rights} given then, and the statement itself holds the
 * row to the revision that was checked ({@link ChartStore#update}, {@link ChartStore#markDeleted}),
 * so a chart changed meanwhile, an admin role removed while the chart was looked up, or a request
 * past its deadline writes nothing.
 */
public final class ChartService {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    public static final int MAX_TITLE = 200;
    public static final int MAX_FOLDER = 200;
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
     * One answer's view of the chart table: the user's stars and how many each chart has (read
     * first), then the chart rows in one read ({@link ChartStore#listing}): every chart not deleted
     * and every starred one. {@code favouritesProblem}: why the stars could not be read (then
     * there are none).
     */
    public record Listing(List<ChartStore.Star> stars, java.util.Map<String, Integer> counts, String favouritesProblem,
            List<ChartRecord> rows) {}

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

    public Access access(ChartUser user, ChartRecord chart) {
        return access(permissions, user, chart);
    }

    /** Charts the user may open: their own first, then shared ones, each by folder and title. */
    public List<ChartRecord> list(ChartUser user) throws ChartException {
        return readable(permissions, user, listing(user).rows());
    }

    /**
     * The user's stars and the star counts, then the chart rows in one read after them. When
     * favourites are unavailable (their table could not be created) the charts are read without
     * them and the listing says why.
     */
    public Listing listing(ChartUser user) throws ChartException {
        List<ChartStore.Star> stars = List.of();
        java.util.Map<String, Integer> counts = java.util.Map.of();
        String problem = null;
        try {
            if (user.authenticated()) {
                stars = store.stars(user.source(), user.userName());
            }
            counts = store.starCounts();
        } catch (Exception e) {
            if (store.favouriteProblem() == null) {
                throw e instanceof ChartException c ? c : storage("read your favourites", e);
            }
            stars = List.of();
            counts = java.util.Map.of();
            problem = e.getMessage();
        }
        try {
            return new Listing(stars, counts, problem,
                store.listing(stars.stream().map(ChartStore.Star::chartId).toList()));
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("list the saved charts", e);
        }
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

    /** A guard that always grants the user under this service's permissions (tests, and requests that cannot change). */
    private Guard fixed(ChartUser user) {
        return () -> new Rights(user, permissions);
    }

    /** Saves a new chart owned by the user (also Save a copy). */
    public ChartRecord create(ChartUser user, String title, String folder, Visibility visibility,
            List<String> roles, String state) throws ChartException {
        return create(fixed(user), title, folder, visibility, roles, state);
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
        if (!r.user().source().equals(user.source()) || !r.user().userName().equals(user.userName())
                || r.user().authenticated() != user.authenticated()) {
            throw new ChartException(Code.STALE, "You signed in or out while this request waited. Try again.");
        }
        return r;
    }

    /**
     * Applies a patch for an owner or admin. With {@code expectedRevision} > 0 the update is
     * refused when someone else saved in between.
     */
    public ChartRecord update(ChartUser user, String id, Patch patch, long expectedRevision) throws ChartException {
        return update(fixed(user), id, patch, expectedRevision);
    }

    /**
     * As {@link #update(ChartUser, String, Patch, long)}: the chart looked up, then allowed again
     * right before the write under the rights given then, and written only while its stored
     * revision is the one looked up.
     */
    public ChartRecord update(Guard guard, String id, Patch patch, long expectedRevision) throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        ChartRecord current = editable(first, id);
        if (expectedRevision > 0 && expectedRevision != current.revision()) {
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

    public void delete(ChartUser user, String id) throws ChartException {
        delete(fixed(user), id);
    }

    /** Deletes the chart: looked up, allowed again right before the write, and only while its revision is the one looked up. */
    public void delete(Guard guard, String id) throws ChartException {
        Rights first = guard.now();
        ChartUser user = first.user();
        ChartRecord current = editable(first, id);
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
            store.unstar(user.source(), user.userName(), current.id());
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

    /**
     * Stars a chart the user may open, or takes the star off. Anonymous sessions cannot star.
     * Taking a star off needs no access to the chart: a star on a chart that was deleted or
     * is no longer shared with the user is theirs to remove.
     */
    public String star(ChartUser user, String id, boolean on) throws ChartException {
        return star(fixed(user), id, on);
    }

    /** As {@link #star(ChartUser, String, boolean)}, allowed again right before the write. */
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
        Opened o = open(first.permissions(), user, chartId);
        switch (o.status()) {
            case NOT_FOUND -> throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
            case REMOVED -> throw new ChartException(Code.REMOVED, "This chart was deleted.");
            case NO_ACCESS -> throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
            default -> { }
        }
        // (The chart's own id: one star per person, whichever spelling the database matched.)
        ChartRecord chart = o.chart();
        String own = chart.id();
        try {
            if (store.isStarred(user.source(), user.userName(), own)) {
                return own;
            }
            if (store.stars(user.source(), user.userName()).size() >= MAX_FAVOURITES) {
                throw new ChartException(Code.INVALID, "You have " + MAX_FAVOURITES
                    + " favourites already: take the star off one first.");
            }
            // (A star is the user's own row and tells nothing of the chart: the user may still open
            // the chart as it was read, under the rights in force right before the write.)
            store.star(user.source(), user.userName(), own, clock.getAsLong(), () -> {
                Rights n = sameUser(guard.now(), user);
                if (!n.permissions().canRead(n.user(), chart)) {
                    throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
                }
            });
            return own;
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("star the chart", e);
        }
    }

    /**
     * The user's favourites: the charts they may open by title, then the stars whose chart
     * they can no longer open, the newest first. Empty for an anonymous session.
     */
    public List<Favourite> favourites(ChartUser user) throws ChartException {
        if (!user.authenticated()) {
            return List.of();
        }
        Listing l = listing(user);
        if (l.favouritesProblem() != null) {
            throw new ChartException(Code.STORAGE, l.favouritesProblem());
        }
        return favourites(permissions, user, l);
    }

    /**
     * The favourites of a listing under these permissions: the charts the user may open by title,
     * then the stars whose chart they can no longer open, the newest first. Reads nothing.
     */
    public static List<Favourite> favourites(ChartPermissions permissions, ChartUser user, Listing listing) {
        if (!user.authenticated()) {
            return List.of();
        }
        java.util.Map<String, ChartRecord> charts = new java.util.HashMap<>();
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

    /** Ids of the charts the user starred (empty when anonymous). */
    public java.util.Set<String> starredIds(ChartUser user) throws ChartException {
        if (!user.authenticated()) {
            return java.util.Set.of();
        }
        try {
            java.util.Set<String> out = new java.util.HashSet<>();
            store.stars(user.source(), user.userName()).forEach(s -> out.add(s.chartId()));
            return out;
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("read your favourites", e);
        }
    }

    /** The chart's own id, as stored (a database that compares ids without case finds it by another spelling too); the id as given when there is none. */
    public String ownId(String id) throws ChartException {
        String trimmed = id == null ? "" : id.trim();
        if (trimmed.isEmpty() || trimmed.length() > 64) {
            return trimmed;
        }
        try {
            return store.find(trimmed).map(ChartRecord::id).orElse(trimmed);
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

    /** How many users starred each chart that has a star. */
    public java.util.Map<String, Integer> starCounts() throws ChartException {
        try {
            return store.starCounts();
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("count the stars", e);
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
        if (t.length() > MAX_TITLE) {
            throw new ChartException(Code.INVALID, "A title has at most " + MAX_TITLE + " characters.");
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
        if (f.length() > MAX_FOLDER) {
            throw new ChartException(Code.INVALID, "A folder path has at most " + MAX_FOLDER + " characters.");
        }
        return f;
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
            throw new ChartException(Code.INVALID, "This chart is too large to save.");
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
