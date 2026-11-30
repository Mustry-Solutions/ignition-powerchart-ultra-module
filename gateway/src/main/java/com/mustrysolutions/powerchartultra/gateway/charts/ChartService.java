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
        return store.listLive().size();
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
        boolean edit = permissions.canEdit(user, chart);
        return new Access(edit, edit && permissions.canShare(user), user.owns(chart.ownerSource(), chart.ownerUser()));
    }

    /** Charts the user may open: their own first, then shared ones, each by folder and title. */
    public List<ChartRecord> list(ChartUser user) throws ChartException {
        try {
            List<ChartRecord> out = new ArrayList<>();
            for (ChartRecord r : store.listLive()) {
                if (permissions.canRead(user, r)) {
                    out.add(r);
                }
            }
            out.sort(Comparator
                .comparing((ChartRecord r) -> !user.owns(r.ownerSource(), r.ownerUser()))
                .thenComparing(ChartRecord::folder, String.CASE_INSENSITIVE_ORDER)
                .thenComparing(ChartRecord::title, String.CASE_INSENSITIVE_ORDER));
            return out;
        } catch (Exception e) {
            throw storage("list the saved charts", e);
        }
    }

    public Opened open(ChartUser user, String id) throws ChartException {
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
        return new Opened(ReadStatus.OK, chart, access(user, chart));
    }

    /** Saves a new chart owned by the user (also Save a copy). */
    public ChartRecord create(ChartUser user, String title, String folder, Visibility visibility,
            List<String> roles, String state) throws ChartException {
        if (!user.authenticated()) {
            throw new ChartException(Code.FORBIDDEN, "Sign in to save charts.");
        }
        if (!permissions.canSave(user)) {
            throw new ChartException(Code.FORBIDDEN, "You may not save charts here.");
        }
        Visibility v = visibility == null ? Visibility.PRIVATE : visibility;
        if (!permissions.canSetVisibility(user, v)) {
            throw new ChartException(Code.FORBIDDEN, "You may not share charts.");
        }
        long now = clock.getAsLong();
        ChartRecord r = new ChartRecord(ids.get(), user.source(), user.userName(), user.displayName(),
            cleanTitle(title), cleanFolder(folder), v, v == Visibility.ROLES ? cleanRoles(roles) : List.of(),
            cleanState(state), now, now, user.userName(), 1, 0);
        if (r.visibility() == Visibility.ROLES && r.shareRoles().isEmpty()) {
            throw new ChartException(Code.INVALID, "Pick at least one role to share with.");
        }
        try {
            store.insert(r);
        } catch (Exception e) {
            throw storage("save the chart", e);
        }
        return r;
    }

    /**
     * Applies a patch for an owner or admin. With {@code expectedRevision} > 0 the update is
     * refused when someone else saved in between.
     */
    public ChartRecord update(ChartUser user, String id, Patch patch, long expectedRevision) throws ChartException {
        ChartRecord current = editable(user, id);
        if (expectedRevision > 0 && expectedRevision != current.revision()) {
            throw new ChartException(Code.CONFLICT, "Someone else changed this chart. Open it again to see their version.");
        }
        Visibility v = patch.visibility() == null ? current.visibility() : patch.visibility();
        if (v != current.visibility() || patch.shareRoles() != null) {
            if (!permissions.canSetVisibility(user, v)) {
                throw new ChartException(Code.FORBIDDEN, "You may not share charts.");
            }
        }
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
            if (!store.update(next, current.revision())) {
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

    public void delete(ChartUser user, String id) throws ChartException {
        editable(user, id);
        try {
            store.markDeleted(id, clock.getAsLong(), user.userName());
        } catch (Exception e) {
            throw storage("delete the chart", e);
        }
        // The one who deleted it knows it is gone: their own star goes with it. Everyone else
        // keeps theirs, which says the chart was removed. (The chart is deleted either way: a
        // star that could not be taken off stays and can be taken off by hand.)
        try {
            store.unstar(user.source(), user.userName(), id);
        } catch (Exception ignored) {
            // Favourites unavailable: their own problem is shown in the chart list.
        }
    }

    private ChartRecord editable(ChartUser user, String id) throws ChartException {
        Opened o = open(user, id);
        switch (o.status()) {
            case NOT_FOUND -> throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
            case REMOVED -> throw new ChartException(Code.REMOVED, "This chart was deleted.");
            case NO_ACCESS -> throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
            default -> { }
        }
        if (!permissions.canEdit(user, o.chart())) {
            throw new ChartException(Code.FORBIDDEN, "Only the owner or an admin can change this chart.");
        }
        return o.chart();
    }

    // ----- favourites -----

    /**
     * Stars a chart the user may open, or takes the star off. Anonymous sessions cannot star.
     * Taking a star off needs no access to the chart: a star on a chart that was deleted or
     * is no longer shared with the user is theirs to remove.
     */
    public String star(ChartUser user, String id, boolean on) throws ChartException {
        if (!user.authenticated()) {
            throw new ChartException(Code.FORBIDDEN, "Sign in to star charts.");
        }
        if (id == null || id.isBlank() || id.length() > 64) {
            throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
        }
        String chartId = id.trim();
        if (!on) {
            try {
                // The star is on the chart's own id; a database that compares ids without case
                // finds the chart by another spelling too.
                String own = store.find(chartId).map(ChartRecord::id).orElse(chartId);
                store.unstar(user.source(), user.userName(), own);
                if (!own.equals(chartId)) {
                    store.unstar(user.source(), user.userName(), chartId);
                }
                return own;
            } catch (ChartException e) {
                throw e;
            } catch (Exception e) {
                throw storage("take the star off", e);
            }
        }
        Opened o = open(user, chartId);
        switch (o.status()) {
            case NOT_FOUND -> throw new ChartException(Code.NOT_FOUND, "This chart does not exist.");
            case REMOVED -> throw new ChartException(Code.REMOVED, "This chart was deleted.");
            case NO_ACCESS -> throw new ChartException(Code.NO_ACCESS, "You do not have access to this chart.");
            default -> { }
        }
        // (The chart's own id: one star per person, whichever spelling the database matched.)
        String own = o.chart().id();
        try {
            if (store.isStarred(user.source(), user.userName(), own)) {
                return own;
            }
            if (store.stars(user.source(), user.userName()).size() >= MAX_FAVOURITES) {
                throw new ChartException(Code.INVALID, "You have " + MAX_FAVOURITES
                    + " favourites already: take the star off one first.");
            }
            store.star(user.source(), user.userName(), own, clock.getAsLong());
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
        try {
            List<ChartStore.Star> stars = store.stars(user.source(), user.userName());
            java.util.Map<String, ChartRecord> charts = new java.util.HashMap<>();
            for (ChartRecord r : store.charts(stars.stream().map(ChartStore.Star::chartId).toList())) {
                charts.put(r.id(), r);
            }
            List<Favourite> open = new ArrayList<>();
            List<Favourite> closed = new ArrayList<>();
            for (ChartStore.Star star : stars) {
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
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw storage("read your favourites", e);
        }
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
