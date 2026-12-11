package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

import com.mustrysolutions.powerchartultra.gateway.tags.PathRules;

/**
 * Test fixtures: a chart service used as one user, every write granted under the service's own
 * permissions and never asked again (the gateway always asks its {@link ChartService.Guard}).
 */
final class Charts {

    private Charts() {}

    /** A store that claims its table for no configuration. */
    static ChartStore store(String prefix, ChartStore.ConnectionSource source, ChartStore.SchemaInstaller installer) {
        return new ChartStore(prefix, source, installer, null, null, TableClaims.Owners.NONE);
    }

    /** A store for the configuration {@code owner} without a key, which claims its table on use. */
    static ChartStore store(String prefix, ChartStore.ConnectionSource source, ChartStore.SchemaInstaller installer,
            String owner, TableClaims.Owners others) {
        return new ChartStore(prefix, source, installer, owner, null, others);
    }

    /** Claims the table of {@code prefix} for the configuration {@code owner} without a key, as its store does on use. */
    static void claim(TestDb db, String prefix, String owner, TableClaims.Owners others) throws Exception {
        store(prefix, db::open, db, owner, others).ensureSchema();
    }

    /** A guard that always grants the user under the service's permissions. */
    static ChartService.Guard as(ChartService s, ChartUser user) {
        return () -> new ChartService.Rights(user, s.permissions());
    }

    static ChartRecord create(ChartService s, ChartUser user, String title, String folder, Visibility visibility,
            List<String> roles, String state) throws ChartException {
        // (A folder as a browser from before tags sends it: its one tag.)
        return s.create(as(s, user), title, ChartTags.fromFolder(folder), visibility, roles, state);
    }

    static ChartRecord update(ChartService s, ChartUser user, String id, ChartService.Patch patch, long expectedRevision)
            throws ChartException {
        return s.update(as(s, user), id, patch, expectedRevision);
    }

    /** Changes the chart at the revision the user can open now (none: refused as the chart is). */
    static ChartRecord update(ChartService s, ChartUser user, String id, ChartService.Patch patch) throws ChartException {
        ChartRecord now = s.open(user, id).chart();
        return s.update(as(s, user), id, patch, now == null ? 0 : now.revision());
    }

    /** Deletes the chart at the revision the user can open now (none: refused as the chart is). */
    static void delete(ChartService s, ChartUser user, String id) throws ChartException {
        ChartRecord now = s.open(user, id).chart();
        s.delete(as(s, user), id, now == null ? 0 : now.revision());
    }

    /** Restores the deletion of the chart that Recently deleted shows the user now. */
    static ChartRecord restore(ChartService s, ChartUser user, String id) throws ChartException {
        ChartRecord d = s.recentlyDeleted(new ChartService.Rights(user, s.permissions()), null, () -> { }).items()
            .stream().map(ChartService.Deleted::chart).filter(r -> r.id().equals(id)).findFirst().orElseThrow();
        return s.restore(as(s, user), id, d.deletedAt(), d.revision(), r -> { });
    }

    static String star(ChartService s, ChartUser user, String id, boolean on) throws ChartException {
        return s.star(as(s, user), id, on);
    }

    /** Charts the user may open: their own first, then shared ones, each by title. */
    static List<ChartRecord> list(ChartService s, ChartUser user) throws ChartException {
        return ChartService.readable(s.permissions(), user, s.listing(user, SavedChartRequests.MAX_LISTED, () -> { }).rows());
    }

    static List<ChartService.Favourite> favourites(ChartService s, ChartUser user) throws ChartException {
        if (!user.authenticated()) {
            return List.of();
        }
        ChartService.Listing l = s.listing(user, SavedChartRequests.MAX_LISTED, () -> { });
        if (l.favouritesProblem() != null) {
            throw new ChartException(ChartException.Code.STORAGE, l.favouritesProblem());
        }
        return ChartService.favourites(s.permissions(), user, l);
    }

    static Set<String> starredIds(ChartService s, ChartUser user) throws ChartException {
        Set<String> out = new HashSet<>();
        if (user.authenticated()) {
            stars(s, user).stars().forEach(x -> out.add(x.chartId()));
        }
        return out;
    }

    /** How many stars each chart that is not deleted has, as an admin's list counts them. */
    static Map<String, Integer> starCounts(ChartService s) throws ChartException {
        return stars(s, ChartUser.of("default", "root", List.of("Administrator"))).counts();
    }

    /** A listing whose stars could be read, else why not. */
    private static ChartService.Listing stars(ChartService s, ChartUser user) throws ChartException {
        ChartService.Listing l = s.listing(user, SavedChartRequests.MAX_LISTED, () -> { });
        if (l.favouritesProblem() != null) {
            throw new ChartException(ChartException.Code.STORAGE, l.favouritesProblem());
        }
        return l;
    }

    /** A star row as the store keeps it, on any chart id (the store itself stars only a chart it holds). */
    static void starRow(ChartStore.ConnectionSource db, ChartStore store, String source, String user, String chartId,
            long now) throws Exception {
        store.ensureSchema();
        try (java.sql.Connection c = db.open(); java.sql.PreparedStatement ps = c.prepareStatement("INSERT INTO "
                + store.favouriteTable() + " (favourite_id, user_source, user_name, chart_id, created_at) VALUES (?, ?, ?, ?, ?)")) {
            ps.setString(1, ChartStore.favouriteKey(source, user, chartId));
            ps.setString(2, source);
            ps.setString(3, user);
            ps.setString(4, chartId);
            ps.setLong(5, now);
            ps.executeUpdate();
        }
    }

    /** Every chart that is not deleted, without its state. */
    static List<ChartRecord> listLive(ChartStore store) throws Exception {
        return store.candidates(null, null, Integer.MAX_VALUE);
    }

    /** Saved-chart requests that never change what they may do. */
    static SavedChartRequests requests(ChartService s, ChartUser user, int maxPens, PathRules rules) {
        return new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", user, maxPens, rules), Long.MAX_VALUE);
    }
}
