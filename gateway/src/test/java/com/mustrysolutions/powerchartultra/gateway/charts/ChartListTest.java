package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.gson.JsonParser;

/**
 * The chart list ({@link ChartList}) on real databases (H2 and SQLite, in memory): the candidates
 * are scanned newest first in pages until one more chart the user may open than is listed, and only
 * the charts of the answer are counted.
 */
class ChartListTest {

    static final ChartUser ALICE = FavouritesTest.ALICE;
    static final ChartUser BOB = FavouritesTest.BOB;

    static final AtomicInteger DB = new AtomicInteger();

    private static final com.mustrysolutions.powerchartultra.gateway.tags.PathRules RULES =
        new com.mustrysolutions.powerchartultra.gateway.tags.PathRules(List.of(), List.of());

    static Stream<TestDb> databases() throws Exception {
        return Stream.of(TestDb.h2("list" + DB.incrementAndGet()), TestDb.sqlite("list" + DB.incrementAndGet()));
    }

    /** As many charts as three pages hold and some, saved seven at a time so ties cross the pages' edges. */
    static final int MADE = 2 * ChartList.LIST_PAGE + ChartList.LIST_PAGE / 2;

    /** The charts Bob saved, every third for the Lead role only (a candidate Alice may not open), the rest for everyone. */
    private static List<ChartRecord> made(ChartService s) throws Exception {
        List<ChartRecord> out = new ArrayList<>();
        for (int i = 0; i < MADE; i++) {
            out.add(Charts.create(s, BOB, "Chart " + i, "", i % 3 == 0 ? Visibility.ROLES : Visibility.EVERYONE,
                i % 3 == 0 ? List.of("Lead") : List.of(), "{}"));
        }
        return out;
    }

    private static ChartService service(TestDb db) {
        AtomicInteger ids = new AtomicInteger();
        // (Seven charts per moment, a thousand seconds apart: the newest first, then by id, across a
        // page's edge too. Time moves on with the charts made only, so a list's own reads of the clock
        // (its usage budget) take no time.)
        return new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), () -> 1000 + ids.get() / 7 * 1_000_000L,
            () -> String.format("c%05d", ids.incrementAndGet()));
    }

    /** The newest {@code n} charts Alice may open, by the list's own rule. */
    private static List<String> newestOpen(List<ChartRecord> made, int n) {
        return made.stream().filter(r -> r.visibility() == Visibility.EVERYONE)
            .sorted(Comparator.comparingLong(ChartRecord::updatedAt).reversed().thenComparing(ChartRecord::id))
            .limit(n).map(ChartRecord::id).toList();
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theListScansNewestFirstInPagesUntilOneMoreThanItLists(TestDb db) throws Exception {
        ChartService s = service(db);
        List<ChartRecord> made = made(s);
        // (A third of the first page Alice may not open: 300 she may open are within it.)
        // (Kept: the newest 300 she may open and one more, nothing of what she may not open. Asked
        // before every statement after the first: her stars, one page, the counts, the opens, the rows again.)
        AtomicInteger asked = new AtomicInteger();
        ChartService.Listing one = s.listing(ALICE, 300, asked::incrementAndGet);
        assertEquals(newestOpen(made, 301), one.rows().stream().map(ChartRecord::id).toList());
        assertEquals(8, asked.get(), "one page read, then the counts, when counting started (three statements), the opens (two) "
            + "and the rows");
        // (A few more and the scan goes on into the second page, past ties on its edge.)
        ChartService.Listing two = s.listing(ALICE, 340, asked::incrementAndGet);
        assertEquals(341, two.rows().size());
        // (When counting started read again by every list, never kept: one statement now its marker is there.)
        assertEquals(8, asked.get() - 8, "two pages read, those saved meanwhile, then the counts, when counting "
            + "started, the opens and the rows");
        // Every chart she may open is read once over the pages, none left out at a page's edge.
        asked.set(0);
        ChartService.Listing all = s.listing(ALICE, MADE, asked::incrementAndGet);
        assertEquals(newestOpen(made, MADE), all.rows().stream().map(ChartRecord::id).toList());
        assertEquals(9, asked.get(), "three pages read, those saved meanwhile, then the counts, when counting started, "
            + "the opens and the rows");
        // The answer: the newest it lists, said to be cut, the same as reading them all would give.
        for (int listed : new int[] {300, 340, 666}) {
            SavedChartRequests r = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5,
                RULES), Long.MAX_VALUE, System::currentTimeMillis, listed);
            JsonObject out = r.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject());
            assertTrue(out.get("truncated").getAsBoolean(), out.toString().substring(0, 100));
            Set<String> ids = new java.util.HashSet<>();
            out.getAsJsonArray("items").forEach(e -> ids.add(e.getAsJsonObject().get("id").getAsString()));
            assertEquals(Set.copyOf(newestOpen(made, listed)), ids, "listed " + listed);
        }
        // (All she may open fit: nothing said.)
        JsonObject everything = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5,
            RULES), Long.MAX_VALUE, System::currentTimeMillis, MADE)
            .handle("charts.list", JsonParser.parseString("{}").getAsJsonObject());
        assertFalse(everything.has("truncated"));
        assertEquals(newestOpen(made, MADE).size(), everything.getAsJsonArray("items").size());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartSavedWhileTheScanGoesOnIsListedThoughItMovedAheadOfTheScan(TestDb db) throws Exception {
        long[] now = {10_000_000};
        AtomicInteger ids = new AtomicInteger();
        ChartService s = new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Administrator",
            List.of(), List.of(), List.of()), () -> now[0]++, () -> String.format("c%05d", ids.incrementAndGet()));
        List<ChartRecord> made = new ArrayList<>();
        for (int i = 0; i < MADE; i++) {
            made.add(Charts.create(s, BOB, "Chart " + i, "", Visibility.EVERYONE, List.of(), "{}"));
        }
        // (The oldest chart, in the scan's last page, is saved as the scan is about to read its second
        // page: it is now the newest, ahead of where the scan is. One more is made then too.)
        ChartRecord oldest = made.get(0);
        ChartRecord[] added = {null};
        AtomicInteger asked = new AtomicInteger();
        ChartService.Listing l = s.listing(ALICE, MADE + 10, () -> {
            if (asked.incrementAndGet() == 2) {
                try {
                    Charts.update(s, BOB, oldest.id(), new ChartService.Patch("Saved meanwhile", null, null, null, null));
                    added[0] = Charts.create(s, BOB, "Made meanwhile", "", Visibility.EVERYONE, List.of(), "{}");
                } catch (ChartException e) {
                    throw new AssertionError(e);
                }
            }
        });
        List<String> listed = l.rows().stream().map(ChartRecord::id).toList();
        assertEquals(MADE + 1, listed.size(), "every chart once, the one made meanwhile too");
        assertEquals(MADE + 1, listed.stream().distinct().count());
        assertTrue(listed.contains(oldest.id()), "the chart saved meanwhile is listed");
        assertEquals("Saved meanwhile", l.rows().stream().filter(r -> r.id().equals(oldest.id())).findFirst()
            .orElseThrow().title());
        assertTrue(listed.contains(added[0].id()));
        // (Cut to fewer: the newest, those saved meanwhile first.)
        asked.set(0);
        ChartService.Listing few = s.listing(ALICE, 600, asked::incrementAndGet);
        assertEquals(601, few.rows().size());
        assertTrue(few.more());
        assertEquals(List.of(added[0].id(), oldest.id()), few.rows().subList(0, 2).stream().map(ChartRecord::id).toList());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void onlyTheChartsOfTheAnswerAreCountedAndAStarSaysWhyItCannotBeOpened(TestDb db) throws Exception {
        ChartService s = service(db);
        List<ChartRecord> made = made(s);
        List<String> listed = newestOpen(made, 10);
        // (Starred: one listed, one Alice may open beyond the list, one she may not open.)
        String inList = listed.get(0);
        String older = newestOpen(made, MADE).get(MADE / 2);
        String closed = made.stream().filter(r -> r.visibility() == Visibility.ROLES).findFirst().orElseThrow().id();
        // (Carol stars one chart nobody else has in their answer.)
        String carolsOnly = newestOpen(made, MADE).get(MADE / 3);
        Charts.star(s, ALICE, inList, true);
        Charts.star(s, ALICE, older, true);
        Charts.star(s, FavouritesTest.CAROL, carolsOnly, true);
        Charts.star(s, BOB, closed, true);
        ChartRecord was = s.open(BOB, closed).chart();
        Charts.starRow(db, Charts.store("pcu_", db, db), ALICE.source(), ALICE.userName(), closed, 5000);
        ChartService.Listing l = s.listing(ALICE, 10, () -> { });
        Map<String, Integer> counts = l.counts();
        assertEquals(Map.of(inList, 1, older, 1, closed, 2), counts);
        // The favourites as before: the chart she may open with it, the other by its status only.
        Map<String, ChartService.Favourite> favourites = ChartService.favourites(s.permissions(), ALICE, l).stream()
            .collect(Collectors.toMap(ChartService.Favourite::chartId, f -> f));
        assertEquals(ReadStatus.OK, favourites.get(older).status());
        assertEquals(ReadStatus.NO_ACCESS, favourites.get(closed).status());
        assertEquals(null, favourites.get(closed).chart());
        assertEquals(was.revision(), l.rows().stream().filter(r -> r.id().equals(closed)).findFirst().orElseThrow()
            .revision());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aBulkSaveOfManyChartsWhileTheScanGoesOnIsMergedAndTheSecondReadStopsOnceNothingLaterCounts(TestDb db)
            throws Exception {
        long[] now = {10_000_000};
        boolean[] tie = {false};
        AtomicInteger ids = new AtomicInteger();
        ChartStore store = Charts.store("pcu_", db, db);
        ChartPermissions permissions = new ChartPermissions("Administrator", List.of(), List.of(), List.of());
        ChartService s = new ChartService(store, permissions, () -> tie[0] ? now[0] : now[0]++,
            () -> String.format("c%05d", ids.incrementAndGet()));
        List<String> made = new ArrayList<>();
        for (int i = 0; i < MADE; i++) {
            made.add(Charts.create(s, BOB, "Chart " + i, "", Visibility.EVERYONE, List.of(), "{}").id());
        }
        // (Every chart saved again, oldest first, as the scan is about to read its second page, every fifth
        // for the Lead role only: all of them now ahead of the scan, in the window it reads again. Then in one
        // statement's moment, all at the same time: ties across every page.)
        for (boolean ties : new boolean[] {false, true}) {
            AtomicInteger asked = new AtomicInteger();
            ChartService.Listing l = s.listing(ALICE, 600, () -> {
                if (asked.incrementAndGet() == 2) {
                    tie[0] = ties;
                    try {
                        for (int i = 0; i < MADE; i++) {
                            Charts.update(s, BOB, made.get(i), i % 5 == 0
                                ? new ChartService.Patch(null, null, Visibility.ROLES, List.of("Lead"), null)
                                : new ChartService.Patch("Saved again " + ties, null, Visibility.EVERYONE, List.of(),
                                    null));
                        }
                    } catch (ChartException e) {
                        throw new AssertionError(e);
                    } finally {
                        tie[0] = false;
                        now[0]++;
                    }
                }
            });
            // The newest 600 Alice may open as stored now, and one more: as reading every chart would give.
            List<String> want = store.charts(made, () -> { }).stream().filter(r -> permissions.canRead(ALICE, r))
                .sorted(Comparator.comparingLong(ChartRecord::updatedAt).reversed().thenComparing(ChartRecord::id))
                .limit(601).map(ChartRecord::id).toList();
            assertEquals(want, l.rows().stream().map(ChartRecord::id).toList(), "ties " + ties);
            assertTrue(l.rows().stream().allMatch(r -> r.title().equals("Saved again " + ties)));
            // (Two pages of the scan, then those saved meanwhile: at different times its second page holds
            // 601 saved later than where it is, so it stops there; at one time it reads all three. Then the
            // counts, when counting started (three statements the first time, its marker written then, one after),
            // the opens (two) and the rows.)
            assertEquals(ties ? 2 + 3 + 5 : 2 + 2 + 7, asked.get(), "ties " + ties);
        }
    }

    /** A chart as the list reads it: its id and when it was last saved. */
    private static ChartRecord saved(String id, long at) {
        return new ChartRecord(id, "", "bob", "Bob", id, "", Visibility.EVERYONE, List.of(), "{}", at, at, "bob", 1, 0);
    }

    @org.junit.jupiter.api.Test
    void theMergeOfTheSecondReadHoldsNoMoreThanItCanNeedAndGivesTheNewestAsLastRead() {
        java.util.Random random = new java.util.Random(26);
        Comparator<ChartRecord> newest = Comparator.comparingLong(ChartRecord::updatedAt).reversed()
            .thenComparing(ChartRecord::id);
        for (int round = 0; round < 500; round++) {
            int keep = 1 + random.nextInt(30);
            int page = 1 + random.nextInt(10);
            // (What the scan kept: the newest it may open, saved before the window.)
            List<ChartRecord> open = new ArrayList<>();
            for (int i = 0; i < keep; i++) {
                open.add(saved(String.format("o%03d", i), random.nextInt(1000)));
            }
            open.sort(newest);
            // (The second read: some of those saved again, later, and others, at times with ties; each chart
            // once, newest first; some the user may no longer open.)
            Map<String, ChartRecord> last = new java.util.HashMap<>();
            open.forEach(r -> last.put(r.id(), r));
            List<ChartRecord> again = new ArrayList<>();
            Set<String> closed = new java.util.HashSet<>();
            for (ChartRecord r : open) {
                if (random.nextBoolean()) {
                    again.add(saved(r.id(), r.updatedAt() + 1 + random.nextInt(800)));
                }
            }
            int others = random.nextInt(4 * keep);
            for (int i = 0; i < others; i++) {
                again.add(saved(String.format("n%03d", i), 500 + random.nextInt(600)));
            }
            again.sort(newest);
            for (ChartRecord r : again) {
                last.put(r.id(), r);
                if (random.nextInt(4) == 0) {
                    closed.add(r.id());
                }
            }
            ChartList.Meanwhile merged = new ChartList.Meanwhile(open, keep);
            int most = 0;
            for (int from = 0; from < again.size(); from += page) {
                List<ChartRecord> one = again.subList(from, Math.min(again.size(), from + page));
                one.forEach(r -> merged.read(r, !closed.contains(r.id())));
                most = Math.max(most, merged.size());
                long at = one.get(one.size() - 1).updatedAt();
                merged.readTo(at);
                if (merged.settled(at)) {
                    break;
                }
            }
            List<String> want = last.values().stream().filter(r -> !closed.contains(r.id())).sorted(newest)
                .limit(keep).map(ChartRecord::id).toList();
            assertEquals(want, merged.newest().stream().map(ChartRecord::id).toList(), "round " + round);
            // At most what the scan kept and as many settled as it keeps, with one page read between.
            assertTrue(most <= 2 * keep + page, most + " held of " + keep);
        }
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aScanOfChartsTheUserMayNotOpenKeepsNoneOfThem(TestDb db) throws Exception {
        ChartService s = service(db);
        for (int i = 0; i < MADE; i++) {
            Charts.create(s, BOB, "Lead " + i, "", Visibility.ROLES, List.of("Lead"), "{}");
        }
        ChartRecord last = Charts.create(s, BOB, "Everyone", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord first = s.listing(ALICE, 10, () -> { }).rows().get(0);
        assertEquals(last.id(), first.id());
        assertEquals(1, s.listing(ALICE, 10, () -> { }).rows().size(), "every page read, one row kept");
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aListPastItsDeadlineBetweenPagesStopsWithWhy(TestDb db) throws Exception {
        ChartService s = service(db);
        made(s);
        // (The clock passes the deadline once the first page is read.)
        AtomicInteger reads = new AtomicInteger();
        SavedChartRequests r = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5, RULES),
            5_000, () -> reads.getAndIncrement() == 0 ? 1_000 : 5_000, MADE);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> r.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject()));
        assertEquals(ChartException.Code.TIMEOUT, e.code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aListWhoseGrantChangesDuringTheScanIsStale(TestDb db) throws Exception {
        ChartService s = service(db);
        made(s);
        // (Alice is given the Lead role while her list is read: what it kept was decided without it.)
        ChartUser lead = ChartUser.of(ALICE.source(), ALICE.userName(), List.of("Operator", "Lead"));
        AtomicInteger asked = new AtomicInteger();
        SavedChartRequests r = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "",
            asked.getAndIncrement() == 0 ? ALICE : lead, 5, RULES), Long.MAX_VALUE, System::currentTimeMillis, MADE);
        ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> r.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject()));
        assertEquals(ChartException.Code.STALE, e.code());
        // (Another configuration's permissions: stale too.)
        ChartService other = new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Lead", List.of(),
            List.of(), List.of()));
        AtomicInteger again = new AtomicInteger();
        SavedChartRequests r2 = new SavedChartRequests(() -> new SavedChartRequests.Grant(
            again.getAndIncrement() == 0 ? s : other, "", ALICE, 5, RULES), Long.MAX_VALUE, System::currentTimeMillis, MADE);
        assertEquals(ChartException.Code.STALE, org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> r2.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject())).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartMadePrivateBetweenTheScanAndTheAnswerIsNotTold(TestDb db) throws Exception {
        ChartService s = service(db);
        ChartRecord shared = Charts.create(s, BOB, "Bob's secret plan", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord open = Charts.create(s, BOB, "Open", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, ALICE, shared.id(), true);
        // (The grant is asked when the list starts, then before each statement after the first: the
        // candidates, the star counts, when counting started (every list: the first its marker looked up, the
        // earliest open, the marker written; the second its marker read), the open counts (two),
        // the rows read again; then for the answer, and right before it is sent. Bob makes the chart private
        // once the scan has read it shared: before the counts in the first list, before the rows in the second.)
        for (int at : new int[] {3, 6}) {
            Charts.update(s, BOB, shared.id(), new ChartService.Patch(null, null, Visibility.EVERYONE, null, null));
            AtomicInteger grants = new AtomicInteger();
            AtomicInteger made = new AtomicInteger();
            SavedChartRequests list = new SavedChartRequests(() -> {
                if (grants.incrementAndGet() == at) {
                    try {
                        Charts.update(s, BOB, shared.id(), new ChartService.Patch(null, null, Visibility.PRIVATE,
                            null, null));
                        made.incrementAndGet();
                    } catch (ChartException e) {
                        throw new AssertionError(e);
                    }
                }
                return new SavedChartRequests.Grant(s, "", ALICE, 5, RULES);
            }, Long.MAX_VALUE, System::currentTimeMillis, 10);
            JsonObject out = list.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject());
            assertEquals(1, made.get(), "made private during the list");
            assertEquals(at == 3 ? 11 : 9, grants.get());
            // Neither listed nor told among her stars: by its id and status only.
            assertFalse(out.toString().contains("secret"), out.toString());
            assertEquals(List.of(open.id()), ids(out.getAsJsonArray("items")));
            JsonObject star = out.getAsJsonArray("favourites").get(0).getAsJsonObject();
            assertEquals(shared.id(), star.get("id").getAsString());
            assertEquals(ReadStatus.NO_ACCESS.key(), star.get("status").getAsString());
            assertFalse(star.has("chart"));
        }
    }

    /** More charts than SQL Server takes parameters in one statement (2,100). */
    static final int MANY = 2_600;

    /** The statements a store ran, each with how many parameters it bound. */
    static final class Recorder implements ChartStore.ConnectionSource {
        final TestDb db;
        final List<String> sql = java.util.Collections.synchronizedList(new ArrayList<>());

        Recorder(TestDb db) {
            this.db = db;
        }

        @Override
        public java.sql.Connection open() throws java.sql.SQLException {
            java.sql.Connection c = db.open();
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    Object out = call(m, c, args);
                    if (m.getName().equals("prepareStatement") && args != null && args[0] instanceof String q) {
                        java.sql.PreparedStatement ps = (java.sql.PreparedStatement) out;
                        return java.lang.reflect.Proxy.newProxyInstance(getClass().getClassLoader(),
                            new Class<?>[] {java.sql.PreparedStatement.class}, (p2, m2, a2) -> {
                                if (m2.getName().startsWith("execute")) {
                                    sql.add(q);
                                }
                                return call(m2, ps, a2);
                            });
                    }
                    return out;
                });
        }

        private static Object call(java.lang.reflect.Method m, Object target, Object[] args) throws Throwable {
            try {
                return m.invoke(target, args);
            } catch (java.lang.reflect.InvocationTargetException e) {
                throw e.getCause();
            }
        }

        static int parameters(String sql) {
            return (int) sql.chars().filter(ch -> ch == '?').count();
        }

        /** The statements run that read the rows or the star counts of given charts. */
        List<String> batches() {
            return sql.stream().filter(q -> q.contains("chart_id IN")).toList();
        }
    }

    /** {@link #MANY} charts Bob saved for everyone, each stored at once; Alice stars every fourth. */
    private static List<String> many(TestDb db, ChartStore store) throws Exception {
        store.ensureSchema();
        List<String> ids = new ArrayList<>();
        try (java.sql.Connection c = db.open(); java.sql.PreparedStatement ps = c.prepareStatement("INSERT INTO "
                + store.table() + " (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, "
                + "share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at) "
                + "VALUES (?, 'default', 'bob', 'Bob', ?, '', 'everyone', '[]', '{}', ?, ?, 'bob', 1, 0)")) {
            for (int i = 0; i < MANY; i++) {
                String id = String.format("m%05d", i);
                ids.add(id);
                ps.setString(1, id);
                ps.setString(2, "Chart " + i);
                ps.setLong(3, 1000 + i);
                ps.setLong(4, 1000 + i);
                ps.addBatch();
            }
            ps.executeBatch();
        }
        for (int i = 0; i < MANY; i += 4) {
            Charts.starRow(db, store, ALICE.source(), ALICE.userName(), ids.get(i), 5000 + i);
        }
        return ids;
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aListOfThousandsReadsItsCountsAndRowsInBatchesOfAtMostAThousandParameters(TestDb db) throws Exception {
        Recorder rec = new Recorder(db);
        ChartService s = new ChartService(Charts.store("pcu_", rec, db), new ChartPermissions("Administrator",
            List.of(), List.of(), List.of()));
        List<String> made = many(db, Charts.store("pcu_", db, db));
        rec.sql.clear();
        AtomicInteger asked = new AtomicInteger();
        ChartService.Listing l = s.listing(ALICE, SavedChartRequests.MAX_LISTED, asked::incrementAndGet);
        // Every chart read once, the newest first, with its stars counted.
        assertEquals(MANY, l.rows().size());
        assertEquals(MANY, l.rows().stream().map(ChartRecord::id).distinct().count());
        assertEquals(made.get(MANY - 1), l.rows().get(0).id());
        assertEquals(MANY / 4, l.counts().size());
        assertTrue(l.counts().values().stream().allMatch(n -> n == 1));
        // No statement binds more than a thousand: the counts in three, the rows in three.
        for (String q : rec.sql) {
            assertTrue(Recorder.parameters(q) <= ChartStore.MAX_IDS, Recorder.parameters(q) + " in " + q);
        }
        List<String> batches = rec.batches();
        assertEquals(12, batches.size(), batches.toString());
        assertEquals(3, batches.stream().filter(q -> q.contains("COUNT(*)")).count());
        assertEquals(3, batches.stream().filter(q -> q.contains("COUNT(DISTINCT")).count());
        assertEquals(3, batches.stream().filter(q -> q.contains("MAX(v.last_at)")).count());
        // (Asked before each statement but the first: six pages, those saved meanwhile (none), then
        // three batches of counts, when counting started (its marker looked up, the earliest open, the marker
        // written), three batches of opens (two statements each) and three of rows.)
        assertEquals(6 + 1 + 3 + 3 + 6 + 3, asked.get());
        // The answer as before: every chart she may see, her stars among them.
        JsonObject out = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5, RULES),
            Long.MAX_VALUE, System::currentTimeMillis, SavedChartRequests.MAX_LISTED)
            .handle("charts.list", JsonParser.parseString("{}").getAsJsonObject());
        assertEquals(MANY, out.getAsJsonArray("items").size());
        assertEquals(MANY / 4, out.getAsJsonArray("favourites").size());
        assertFalse(out.has("truncated"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void noBatchStartsPastTheDeadlineOrAfterTheGrantChanged(TestDb db) throws Exception {
        Recorder rec = new Recorder(db);
        ChartService s = new ChartService(Charts.store("pcu_", rec, db), new ChartPermissions("Administrator",
            List.of(), List.of(), List.of()));
        many(db, Charts.store("pcu_", db, db));
        // (Six pages and those saved meanwhile, then the first batch of counts; the second batch's
        // check stops the list.)
        for (int stopAt : new int[] {9, 16}) {
            rec.sql.clear();
            AtomicInteger asked = new AtomicInteger();
            ChartException e = org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
                () -> s.listing(ALICE, SavedChartRequests.MAX_LISTED, () -> {
                    if (asked.incrementAndGet() == stopAt) {
                        throw new ChartException(ChartException.Code.TIMEOUT, "late");
                    }
                }));
            assertEquals(ChartException.Code.TIMEOUT, e.code());
            assertEquals(stopAt, asked.get());
            // (Stopped before the counts' second batch, or the opens' second batch, ran.)
            assertEquals(stopAt == 9 ? 1 : 5, rec.batches().size(), rec.batches().toString());
        }
        // Through the requests: the deadline passes as the second batch of counts is asked.
        AtomicInteger clock = new AtomicInteger();
        SavedChartRequests late = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "", ALICE, 5, RULES),
            5_000, () -> clock.incrementAndGet() < 9 ? 1_000 : 5_000, SavedChartRequests.MAX_LISTED);
        rec.sql.clear();
        assertEquals(ChartException.Code.TIMEOUT, org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> late.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject())).code());
        assertEquals(1, rec.batches().size(), rec.batches().toString());
        // A role given while the counts are read: stale, and no batch after it.
        ChartUser lead = ChartUser.of(ALICE.source(), ALICE.userName(), List.of("Operator", "Lead"));
        AtomicInteger grants = new AtomicInteger();
        SavedChartRequests changed = new SavedChartRequests(() -> new SavedChartRequests.Grant(s, "",
            grants.incrementAndGet() < 10 ? ALICE : lead, 5, RULES), Long.MAX_VALUE, System::currentTimeMillis,
            SavedChartRequests.MAX_LISTED);
        rec.sql.clear();
        assertEquals(ChartException.Code.STALE, org.junit.jupiter.api.Assertions.assertThrows(ChartException.class,
            () -> changed.handle("charts.list", JsonParser.parseString("{}").getAsJsonObject())).code());
        assertEquals(1, rec.batches().size(), rec.batches().toString());
    }

    private static List<String> ids(com.inductiveautomation.ignition.common.gson.JsonArray items) {
        List<String> out = new ArrayList<>();
        items.forEach(e -> out.add(e.getAsJsonObject().get("id").getAsString()));
        return out;
    }
}
