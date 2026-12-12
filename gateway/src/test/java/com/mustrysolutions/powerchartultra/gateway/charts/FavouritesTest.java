package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import com.mustrysolutions.powerchartultra.gateway.charts.ChartException.Code;

/** Favourite charts end to end on real databases (H2 and SQLite, in memory). */
class FavouritesTest {

    static final ChartUser ALICE = ChartUser.of("default", "alice", List.of("Operator"));
    static final ChartUser BOB = ChartUser.of("default", "bob", List.of("Engineer"));
    static final ChartUser CAROL = ChartUser.of("default", "carol", List.of("Engineer"));
    /** Bob of another user source: a different person. */
    static final ChartUser OTHER_BOB = ChartUser.of("ldap", "bob", List.of("Engineer"));

    static final AtomicInteger DB = new AtomicInteger();

    static Stream<TestDb> databases() throws Exception {
        return Stream.of(TestDb.h2("fav" + DB.incrementAndGet()), TestDb.sqlite("fav" + DB.incrementAndGet()));
    }

    static ChartService service(TestDb db, String prefix) {
        AtomicLong clock = new AtomicLong(1000);
        AtomicInteger ids = new AtomicInteger();
        return new ChartService(Charts.store(prefix, db, db), new ChartPermissions("Administrator", List.of(), List.of(), List.of()),
            clock::incrementAndGet, () -> prefix + "chart" + ids.incrementAndGet());
    }

    static List<String> favouriteIds(ChartService s, ChartUser u) throws Exception {
        return Charts.favourites(s, u).stream().map(ChartService.Favourite::chartId).toList();
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theListAsksTheDatabaseForCandidatesOnlyAndChecksThemExactly(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord alices = Charts.create(s, ALICE, "Alice's own", "", Visibility.PRIVATE, List.of(), "{}");
        ChartRecord bobs = Charts.create(s, BOB, "Bob's own", "", Visibility.PRIVATE, List.of(), "{}");
        ChartRecord everyone = Charts.create(s, BOB, "For everyone", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord leads = Charts.create(s, BOB, "For leads", "", Visibility.ROLES, List.of("Lead"), "{}");
        ChartRecord was = Charts.create(s, BOB, "Shared once", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, ALICE, was.id(), true);
        Charts.update(s, BOB, was.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
        ChartRecord removed = Charts.create(s, BOB, "Removed", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.delete(s, BOB, removed.id());
        // (A value only the exact check reads as private: a candidate, then left out.)
        ChartRecord odd = Charts.create(s, BOB, "Odd", "", Visibility.EVERYONE, List.of(), "{}");
        db.exec("UPDATE pcu_chart SET visibility = 'secret' WHERE chart_id = '" + odd.id() + "'");
        java.util.function.Function<ChartUser, java.util.Set<String>> rows = u -> {
            try {
                return s.listing(u, SavedChartRequests.MAX_LISTED, () -> { }).rows().stream().map(ChartRecord::id).collect(java.util.stream.Collectors.toSet());
            } catch (ChartException e) {
                throw new IllegalStateException(e);
            }
        };
        java.util.function.Function<ChartUser, java.util.Set<String>> candidates = u -> {
            try {
                return Charts.store("pcu_", db, db).candidates(u, null, 100).stream().map(ChartRecord::id)
                    .collect(java.util.stream.Collectors.toSet());
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        };
        // Alice: the database gives her own and the shared ones, never Bob's private chart; the list
        // keeps only those she may open, and what she starred.
        assertEquals(java.util.Set.of(alices.id(), everyone.id(), leads.id(), odd.id()), candidates.apply(ALICE));
        assertEquals(java.util.Set.of(alices.id(), everyone.id(), was.id()), rows.apply(ALICE));
        assertEquals(List.of(alices.id(), everyone.id()), Charts.list(s, ALICE).stream().map(ChartRecord::id).toList());
        assertEquals(List.of(was.id()), favouriteIds(s, ALICE), "her star says why it cannot be opened");
        // A session without a user: only what is not private.
        assertEquals(java.util.Set.of(everyone.id(), leads.id(), odd.id()), candidates.apply(ChartUser.ANONYMOUS));
        assertEquals(java.util.Set.of(everyone.id()), rows.apply(ChartUser.ANONYMOUS));
        // An admin reads every chart that is not deleted.
        ChartUser admin = ChartUser.of("default", "root", List.of("Administrator"));
        assertEquals(java.util.Set.of(alices.id(), bobs.id(), everyone.id(), leads.id(), was.id(), odd.id()),
            candidates.apply(null));
        assertEquals(java.util.Set.of(alices.id(), bobs.id(), everyone.id(), leads.id(), was.id(), odd.id()),
            rows.apply(admin));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void starListAndUnstar(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord mine = Charts.create(s, ALICE, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        ChartRecord shared = Charts.create(s, BOB, "Bob's flows", "", Visibility.EVERYONE, List.of(), "{}");
        assertTrue(Charts.favourites(s, ALICE).isEmpty());

        Charts.star(s, ALICE, mine.id(), true);
        Charts.star(s, ALICE, shared.id(), true);
        Charts.star(s, ALICE, shared.id(), true); // twice: still one star
        assertEquals(List.of(shared.id(), mine.id()), favouriteIds(s, ALICE)); // by title
        assertEquals(java.util.Set.of(mine.id(), shared.id()), Charts.starredIds(s, ALICE));
        assertTrue(s.isStarred(ALICE, shared.id()));
        assertFalse(s.isStarred(BOB, shared.id()));
        assertEquals(1, s.starCount(shared.id()));
        ChartService.Favourite f = Charts.favourites(s, ALICE).get(0);
        assertEquals(ReadStatus.OK, f.status());
        assertEquals("Bob's flows", f.chart().title());

        Charts.star(s, ALICE, mine.id(), false);
        Charts.star(s, ALICE, mine.id(), false); // twice: nothing to take off
        assertEquals(List.of(shared.id()), favouriteIds(s, ALICE));
        assertEquals(0, s.starCount(mine.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCountIsOfPeopleAndShownOnlyForSharedCharts(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, ALICE, "Line 1", "", Visibility.ROLES, List.of("Engineer"), "{}");
        Charts.star(s, ALICE, c.id(), true);
        Charts.star(s, BOB, c.id(), true);
        Charts.star(s, CAROL, c.id(), true);
        Charts.star(s, BOB, c.id(), true);
        assertEquals(3, s.starCount(c.id()));
        assertEquals(3, Charts.starCounts(s).get(c.id()));
        assertEquals(3, ChartService.shownStars(c, 3));
        // A private chart shows no count, to its owner neither.
        ChartRecord p = Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
        assertNull(ChartService.shownStars(p, s.starCount(p.id())));
        // The same user name from another user source is another person.
        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, Visibility.EVERYONE, null, null));
        Charts.star(s, OTHER_BOB, c.id(), true);
        assertEquals(4, s.starCount(c.id()));
        assertFalse(s.isStarred(OTHER_BOB, "nope"));
        Charts.star(s, OTHER_BOB, c.id(), false);
        assertTrue(s.isStarred(BOB, c.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void onlyChartsYouMayOpenAndNotAnonymously(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord priv = Charts.create(s, ALICE, "Secret", "", Visibility.PRIVATE, List.of(), "{}");
        ChartRecord open = Charts.create(s, ALICE, "Open", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(Code.NO_ACCESS, assertThrows(ChartException.class, () -> Charts.star(s, BOB, priv.id(), true)).code());
        assertEquals(Code.NOT_FOUND, assertThrows(ChartException.class, () -> Charts.star(s, BOB, "nope", true)).code());
        assertEquals(Code.NOT_FOUND, assertThrows(ChartException.class, () -> Charts.star(s, BOB, " ", true)).code());
        // Anonymous sessions open shared charts but cannot star them.
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> Charts.star(s, ChartUser.ANONYMOUS, open.id(), true)).code());
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> Charts.star(s, ChartUser.ANONYMOUS, open.id(), false)).code());
        assertTrue(Charts.favourites(s, ChartUser.ANONYMOUS).isEmpty());
        assertTrue(Charts.starredIds(s, ChartUser.ANONYMOUS).isEmpty());
        assertEquals(0, s.starCount(priv.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aStarStaysAndSaysWhyWithoutTheTitle(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord a = Charts.create(s, ALICE, "Made private", "", Visibility.ROLES, List.of("Engineer"), "{}");
        ChartRecord b = Charts.create(s, ALICE, "Deleted", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord c = Charts.create(s, ALICE, "Still shared", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, BOB, a.id(), true);
        Charts.star(s, BOB, b.id(), true);
        Charts.star(s, BOB, c.id(), true);

        Charts.update(s, ALICE, a.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
        Charts.delete(s, ALICE, b.id());
        List<ChartService.Favourite> favs = Charts.favourites(s, BOB);
        // The ones Bob may open first, then the others, the newest star first.
        assertEquals(List.of(c.id(), b.id(), a.id()), favs.stream().map(ChartService.Favourite::chartId).toList());
        assertEquals(ReadStatus.OK, favs.get(0).status());
        assertEquals(ReadStatus.REMOVED, favs.get(1).status());
        assertNull(favs.get(1).chart());
        assertEquals(ReadStatus.NO_ACCESS, favs.get(2).status());
        assertNull(favs.get(2).chart());

        // Shared again: back in the list as it was.
        Charts.update(s, ALICE, a.id(), new ChartService.Patch(null, null, Visibility.ROLES, List.of("Engineer"), null));
        assertEquals(ReadStatus.OK, Charts.favourites(s, BOB).stream().filter(f -> f.chartId().equals(a.id())).findFirst()
            .orElseThrow().status());
        // A star on a deleted chart is Bob's to take off.
        Charts.star(s, BOB, b.id(), false);
        assertFalse(favouriteIds(s, BOB).contains(b.id()));
        // A deleted chart cannot be starred again.
        assertEquals(Code.REMOVED, assertThrows(ChartException.class, () -> Charts.star(s, CAROL, b.id(), true)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void deletingAChartKeepsEveryStarAndARestoreBringsThemBack(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, ALICE, "Going", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, ALICE, c.id(), true);
        Charts.star(s, BOB, c.id(), true);
        Charts.delete(s, ALICE, c.id());
        // Alice deleted it and Bob did not: both keep their star, which says it was removed.
        for (ChartUser u : List.of(ALICE, BOB)) {
            List<ChartService.Favourite> favs = Charts.favourites(s, u);
            assertEquals(List.of(c.id()), favs.stream().map(ChartService.Favourite::chartId).toList());
            assertEquals(ReadStatus.REMOVED, favs.get(0).status());
            // When it was deleted, so two removed stars can be told apart; never its title.
            assertNull(favs.get(0).chart());
            assertTrue(favs.get(0).removedAt() > favs.get(0).starredAt());
        }
        // Restored: both stars are there again, with the chart.
        Charts.restore(s, ALICE, c.id());
        for (ChartUser u : List.of(ALICE, BOB)) {
            List<ChartService.Favourite> favs = Charts.favourites(s, u);
            assertEquals(ReadStatus.OK, favs.get(0).status());
            assertEquals("Going", favs.get(0).chart().title());
        }
        assertEquals(2, Charts.starCounts(s).get(c.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void clearRemovedTakesOffOnlyTheStarsOfChartsThatCannotComeBackByTheGatewaysClock(TestDb db) throws Exception {
        AtomicLong now = new AtomicLong(1_000_000);
        AtomicInteger ids = new AtomicInteger();
        ChartService s = new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), now::get, () -> "pcu_chart" + ids.incrementAndGet());
        ChartRecord live = Charts.create(s, ALICE, "Live", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord old = Charts.create(s, ALICE, "Old", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord lately = Charts.create(s, ALICE, "Lately", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord gone = Charts.create(s, ALICE, "Gone", "", Visibility.EVERYONE, List.of(), "{}");
        for (ChartRecord c : List.of(live, old, lately, gone)) {
            Charts.star(s, BOB, c.id(), true);
        }
        Charts.delete(s, ALICE, old.id());
        now.addAndGet(ChartUsage.RESTORE_DAYS * ChartUsage.DAY_MS + 1);
        Charts.delete(s, ALICE, lately.id());
        // (A chart no longer in the table at all.)
        db.exec("DELETE FROM pcu_chart WHERE chart_id = '" + gone.id() + "'");
        // The list tells which of them Clear removed takes off, by the same clock: the browser's never decides.
        java.util.Map<String, Boolean> clearable = new java.util.HashMap<>();
        for (ChartService.Favourite f : Charts.favourites(s, BOB)) {
            if (f.chart() == null) {
                clearable.put(f.chartId(), s.clearable(f));
            }
        }
        assertEquals(java.util.Map.of(old.id(), true, lately.id(), false, gone.id(), true), clearable);
        java.util.List<String> told = new java.util.ArrayList<>();
        for (ChartRecord c : List.of(live, old, lately, gone)) {
            s.star(Charts.as(s, BOB), c.id(), false, true, told::add);
        }
        // Only the stars of the chart deleted over 30 days ago and of the one not there were taken off; the
        // live chart's and the one deleted lately (a restore brings it back with every star) stay, nothing written.
        assertEquals(List.of(old.id(), gone.id()), told);
        assertEquals(java.util.Set.of(live.id(), lately.id()), java.util.Set.copyOf(favouriteIds(s, BOB)));
        // Restored, its star is there with it.
        Charts.restore(s, ALICE, lately.id());
        assertEquals(ReadStatus.OK, Charts.favourites(s, BOB).stream().filter(f -> f.chartId().equals(lately.id())).findFirst()
            .orElseThrow().status());
        // A plain unstar takes a live chart's star off as before.
        Charts.star(s, BOB, live.id(), false);
        assertEquals(List.of(lately.id()), favouriteIds(s, BOB));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aStarWithoutAccessSaysNoDeletionTime(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, ALICE, "Made private", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, BOB, c.id(), true);
        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
        ChartService.Favourite f = Charts.favourites(s, BOB).get(0);
        assertEquals(ReadStatus.NO_ACCESS, f.status());
        assertEquals(0, f.removedAt());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void starsBelongToTheirConfiguration(TestDb db) throws Exception {
        ChartService plant = service(db, "pcu_");
        ChartService lab = service(db, "lab_");
        ChartRecord c = Charts.create(plant, ALICE, "Plant chart", "", Visibility.PRIVATE, List.of(), "{}");
        Charts.star(plant, ALICE, c.id(), true);
        assertEquals(1, Charts.favourites(plant, ALICE).size());
        assertTrue(Charts.favourites(lab, ALICE).isEmpty());
        assertEquals(Code.NOT_FOUND, assertThrows(ChartException.class, () -> Charts.star(lab, ALICE, c.id(), true)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void upgradeCreatesTheFavouriteTableAndKeepsCharts(TestDb db) throws Exception {
        // The tables of the version before favourites.
        db.exec("CREATE TABLE pcu_chart (chart_id VARCHAR(255) NOT NULL PRIMARY KEY, owner_source VARCHAR(255), "
            + "owner_user VARCHAR(255), owner_name VARCHAR(255), title VARCHAR(255), folder VARCHAR(255), "
            + "visibility VARCHAR(255), share_roles VARCHAR(4000), chart_state VARCHAR(4000), created_at BIGINT, "
            + "updated_at BIGINT, updated_by VARCHAR(255), revision BIGINT, deleted_at BIGINT)");
        db.exec("CREATE TABLE pcu_owner (owner_slot BIGINT NOT NULL PRIMARY KEY, config_name VARCHAR(255), "
            + "claimed_at BIGINT)");
        db.exec("INSERT INTO pcu_chart (chart_id, owner_source, owner_user, owner_name, title, folder, visibility, "
            + "share_roles, chart_state, created_at, updated_at, updated_by, revision, deleted_at) VALUES ('old1', "
            + "'default', 'alice', 'alice', 'Old chart', '', 'everyone', '[]', '{}', 1, 1, 'alice', 1, 0)");
        ChartService s = service(db, "pcu_");
        s.ensureStorage();
        assertEquals(1, s.countLive());
        assertEquals("Old chart", s.open(BOB, "old1").chart().title());
        Charts.star(s, BOB, "old1", true);
        assertEquals(List.of("old1"), favouriteIds(s, BOB));
        // Checking the tables again (every start) keeps the stars.
        s.ensureStorage();
        assertEquals(1, s.starCount("old1"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aUserKeepsAtMostSoManyFavourites(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartStore store = Charts.store("pcu_", db, db);
        for (int i = 0; i < ChartService.MAX_FAVOURITES; i++) {
            Charts.starRow(db, store, "default", "bob", "c" + i, i);
        }
        ChartRecord c = Charts.create(s, ALICE, "One more", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(Code.INVALID, assertThrows(ChartException.class, () -> Charts.star(s, BOB, c.id(), true)).code());
        store.unstar("default", "bob", "c0", ChartStore.Check.NONE, () -> { });
        Charts.star(s, BOB, c.id(), true);
    }

    static Stream<TestDb> caseInsensitiveDatabases() throws Exception {
        return Stream.of(TestDb.h2NoCase("favci" + DB.incrementAndGet()), TestDb.sqliteNoCase("favci" + DB.incrementAndGet()));
    }

    /** Alice again, spelled with a capital: Ignition (and the chart store's owners) tell the two apart. */
    static final ChartUser CAPITAL_ALICE = ChartUser.of("default", "Alice", List.of("Operator"));
    /** Alice of a user source that differs from hers only in case. */
    static final ChartUser ALICE_OF_DEFAULT = ChartUser.of("Default", "alice", List.of("Operator"));

    @ParameterizedTest
    @MethodSource("caseInsensitiveDatabases")
    void anotherSpellingOfAChartIdIsTheSameStar(TestDb db) throws Exception {
        ChartService s = new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Administrator", List.of(), List.of(), List.of()),
            new AtomicLong(1000)::incrementAndGet, () -> "AbCd123");
        ChartRecord c = Charts.create(s, ALICE, "Line 1", "", Visibility.EVERYONE, List.of(), "{}");
        // The database finds the chart by either spelling; the star is on the chart's own id.
        assertEquals("AbCd123", Charts.star(s, BOB, "abcd123", true));
        assertEquals("AbCd123", Charts.star(s, BOB, "AbCd123", true));
        assertEquals(1, s.starCount(c.id()));
        assertEquals(java.util.Map.of("AbCd123", 1), Charts.starCounts(s));
        assertEquals(List.of("AbCd123"), favouriteIds(s, BOB));
        assertEquals(java.util.Set.of("AbCd123"), Charts.starredIds(s, BOB));
        assertTrue(s.isStarred(BOB, "abcd123"));
        // Taken off by either spelling too.
        Charts.star(s, BOB, "ABCD123", false);
        assertEquals(0, s.starCount(c.id()));
        assertTrue(Charts.favourites(s, BOB).isEmpty());
    }

    @ParameterizedTest
    @MethodSource("caseInsensitiveDatabases")
    void usersThatOnlyCollateAlikeKeepTheirOwnFavourites(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, ALICE, c.id(), true);
        for (ChartUser other : List.of(CAPITAL_ALICE, ALICE_OF_DEFAULT)) {
            assertTrue(Charts.favourites(s, other).isEmpty(), other.toString());
            assertTrue(Charts.starredIds(s, other).isEmpty(), other.toString());
            assertFalse(s.isStarred(other, c.id()), other.toString());
        }
        // Each is a person of their own: two stars, and the limit counts each one's own.
        Charts.star(s, CAPITAL_ALICE, c.id(), true);
        assertEquals(2, s.starCount(c.id()));
        assertEquals(List.of(c.id()), favouriteIds(s, ALICE));
        Charts.star(s, CAPITAL_ALICE, c.id(), false);
        assertEquals(List.of(c.id()), favouriteIds(s, ALICE));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void savedChartsWorkWhenTheFavouriteTableCannotBeCreated(TestDb db) throws Exception {
        db.refuse("pcu_favourite");
        ChartService s = service(db, "pcu_");
        s.ensureStorage();
        ChartRecord c = Charts.create(s, ALICE, "Mine", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals("Mine", s.open(BOB, c.id()).chart().title());
        assertEquals(1, Charts.list(s, ALICE).size());
        assertEquals(1, s.countLive());
        // Favourites say why they are unavailable, every way they are reached.
        // (The database's own text stays in the gateway log, under the reference given.)
        assertTrue(s.favouritesProblem().contains("could not be created"), s.favouritesProblem());
        assertTrue(s.favouritesProblem().contains("reference"), s.favouritesProblem());
        assertFalse(s.favouritesProblem().contains("permission denied"), s.favouritesProblem());
        for (org.junit.jupiter.api.function.Executable use : List.<org.junit.jupiter.api.function.Executable>of(
                () -> Charts.star(s, ALICE, c.id(), true), () -> Charts.star(s, ALICE, c.id(), false), () -> Charts.favourites(s, ALICE),
                () -> Charts.starredIds(s, ALICE), () -> Charts.starCounts(s))) {
            ChartException e = assertThrows(ChartException.class, use);
            assertEquals(Code.STORAGE, e.code());
            assertTrue(e.getMessage().startsWith("Favourites are unavailable: "), e.getMessage());
            assertTrue(e.getMessage().contains("could not be created") && !e.getMessage().contains("permission denied"), e.getMessage());
        }
        // Once the database account may create it, the next check makes it, without a restart.
        db.allow("pcu_favourite");
        s.ensureStorage();
        assertNull(s.favouritesProblem());
        Charts.star(s, ALICE, c.id(), true);
        assertEquals(List.of(c.id()), favouriteIds(s, ALICE));
    }

    /**
     * A pool of one connection, as Ignition's pool when every connection is in use: another open
     * waits a moment, then fails.
     */
    private static ChartStore.ConnectionSource poolOfOne(TestDb db, java.util.concurrent.Semaphore pool) {
        return () -> {
            try {
                if (!pool.tryAcquire(2, java.util.concurrent.TimeUnit.SECONDS)) {
                    throw new java.sql.SQLException("No connection free in the pool.");
                }
            } catch (InterruptedException e) {
                throw new java.sql.SQLException(e);
            }
            java.sql.Connection c = db.open();
            java.util.concurrent.atomic.AtomicBoolean closed = new java.util.concurrent.atomic.AtomicBoolean();
            return (java.sql.Connection) java.lang.reflect.Proxy.newProxyInstance(TestDb.class.getClassLoader(),
                new Class<?>[] {java.sql.Connection.class}, (proxy, m, args) -> {
                    if (m.getName().equals("close") && closed.compareAndSet(false, true)) {
                        pool.release();
                    }
                    try {
                        return m.invoke(c, args);
                    } catch (java.lang.reflect.InvocationTargetException e) {
                        throw e.getCause();
                    }
                });
        };
    }

    private static void blocked(Thread... threads) throws InterruptedException {
        long until = System.currentTimeMillis() + 5000;
        for (Thread t : threads) {
            while (t.getState() != Thread.State.BLOCKED && System.currentTimeMillis() < until) {
                Thread.sleep(5);
            }
            assertEquals(Thread.State.BLOCKED, t.getState());
        }
    }

    @Test
    void aFavouriteTableTriedAgainTakesTheStoresLockBeforeAConnectionAsTheTableCheckDoes() throws Exception {
        TestDb db = TestDb.h2("fav" + DB.incrementAndGet());
        db.refuse("pcu_favourite");
        java.util.concurrent.Semaphore pool = new java.util.concurrent.Semaphore(1);
        AtomicInteger tries = new AtomicInteger();
        ChartStore store = Charts.store("pcu_", poolOfOne(db, pool), (c, table, columns, upper) -> {
            if (table.equalsIgnoreCase("pcu_favourite")) {
                tries.incrementAndGet();
            }
            db.ensure(c, table, columns, upper);
        });
        AtomicLong now = new AtomicLong();
        store.clock(now::get);
        store.ensureSchema();
        assertTrue(store.favouriteProblem() != null);
        assertEquals(1, tries.get());
        // Two uses of favourites, due to try the table again, wait for the lock while a table check
        // (Test Connection) holds it: neither holds the pool's one connection meanwhile, so the check
        // gets it. The check tried the table just now, so under the lock neither tries it again.
        now.set(ChartStore.SIDE_TABLE_RETRY_MILLIS + 1);
        java.util.List<Throwable> failed = java.util.Collections.synchronizedList(new java.util.ArrayList<>());
        Runnable use = () -> {
            try {
                store.stars("default", "alice");
            } catch (Throwable e) {
                failed.add(e);
            }
        };
        Thread one = new Thread(use);
        Thread two = new Thread(use);
        synchronized (store) {
            one.start();
            two.start();
            blocked(one, two);
            assertEquals(1, pool.availablePermits(), "no use holds a connection while it waits for the lock");
            try (java.sql.Connection c = poolOfOne(db, pool).open()) {
                assertTrue(c.isValid(1));
            }
            // (The check's own time: the table tried then, still refused.)
            store.ensureSchema();
        }
        one.join(5000);
        two.join(5000);
        assertEquals(2, tries.get(), "tried by the check, not again by the uses that waited for it");
        assertEquals(2, failed.size());
        failed.forEach(e -> assertTrue(e.getMessage().startsWith("Favourites are unavailable: "), e.getMessage()));
        // Once the interval has passed again, one use tries again, under the lock; the table is made.
        db.allow("pcu_favourite");
        now.set(2 * ChartStore.SIDE_TABLE_RETRY_MILLIS + 2);
        assertEquals(List.of(), store.stars("default", "alice"));
        assertEquals(3, tries.get());
        assertNull(store.favouriteProblem());
        assertEquals(1, pool.availablePermits());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aMissingChartTableStillStopsTheStore(TestDb db) throws Exception {
        db.refuse("pcu_chart");
        ChartService s = service(db, "pcu_");
        assertThrows(Exception.class, s::ensureStorage);
    }

    @Test
    void theKeyTellsUsersAndChartsApart() {
        assertEquals(64, ChartStore.favouriteKey("default", "bob", "abc").length());
        assertEquals(ChartStore.favouriteKey("default", "bob", "abc"), ChartStore.favouriteKey("default", "bob", "abc"));
        assertNotEquals(ChartStore.favouriteKey("default", "bo", "babc"), ChartStore.favouriteKey("default", "bob", "abc"));
        assertNotEquals(ChartStore.favouriteKey("", "defaultbob", "abc"), ChartStore.favouriteKey("default", "bob", "abc"));
    }

    @Test
    void theLongestPrefixLeavesTheTableNameWithinOracleLimits() {
        String longest = "p".repeat(TablePrefix.MAX_LENGTH);
        assertTrue(StoreSchema.favouriteTable(longest).length() <= 30);
    }

    // ----- a star is stored only on the chart it was allowed on -----

    /** Bob's guard, which runs {@code meanwhile} once, right before the star's statement. */
    private static ChartService.Guard bobWhile(ChartService s, Runnable meanwhile) {
        AtomicInteger asked = new AtomicInteger();
        return () -> {
            if (asked.incrementAndGet() == 2) {
                meanwhile.run();
            }
            return new ChartService.Rights(BOB, s.permissions());
        };
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartMadePrivateWhileAStarWaitsIsNotStarred(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, ALICE, "Line 1", "", Visibility.EVERYONE, List.of(), "{}");
        ChartService.Guard bob = bobWhile(s, () -> {
            try {
                Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null));
            } catch (ChartException e) {
                throw new IllegalStateException(e);
            }
        });
        assertEquals(Code.NO_ACCESS, assertThrows(ChartException.class, () -> s.star(bob, c.id(), true)).code());
        assertEquals(0, s.starCount(c.id()));
        // (Shared again: Bob has no star that counts.)
        Charts.update(s, ALICE, c.id(), new ChartService.Patch(null, null, Visibility.EVERYONE, null, null));
        assertEquals(0, s.starCount(c.id()));
        assertTrue(Charts.favourites(s, BOB).isEmpty());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartDeletedWhileAStarWaitsIsNotStarred(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, ALICE, "Line 1", "", Visibility.EVERYONE, List.of(), "{}");
        ChartService.Guard bob = bobWhile(s, () -> {
            try {
                Charts.delete(s, ALICE, c.id());
            } catch (ChartException e) {
                throw new IllegalStateException(e);
            }
        });
        assertEquals(Code.REMOVED, assertThrows(ChartException.class, () -> s.star(bob, c.id(), true)).code());
        assertEquals(0, s.starCount(c.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aChartStillSharedAfterAChangeWhileAStarWaitsIsStarredOnceReadAgain(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = Charts.create(s, ALICE, "Line 1", "", Visibility.EVERYONE, List.of(), "{}");
        ChartService.Guard bob = bobWhile(s, () -> {
            try {
                Charts.update(s, ALICE, c.id(), new ChartService.Patch("Line 1, renamed", null, null, null, null));
            } catch (ChartException e) {
                throw new IllegalStateException(e);
            }
        });
        assertEquals(c.id(), s.star(bob, c.id(), true));
        assertEquals(1, s.starCount(c.id()));
        assertEquals(List.of(c.id()), favouriteIds(s, BOB));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aUserOfNoIdentityProviderNameFindsAStarItsDatabaseStoredAsNull(TestDb db) throws Exception {
        // (Oracle stores an empty text as NULL: a star given under no identity provider name comes back so.)
        ChartService s = service(db, "pcu_");
        ChartUser plain = ChartUser.of("", "dave", List.of("Operator"));
        ChartRecord c = Charts.create(s, BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        Charts.star(s, plain, c.id(), true);
        db.exec("UPDATE " + StoreSchema.favouriteTable("pcu_") + " SET user_source = NULL");
        assertEquals(List.of(c.id()), favouriteIds(s, plain));
        // (Never someone else's: a user of a named identity provider does not find it.)
        assertTrue(Charts.favourites(s, ChartUser.of("default", "dave", List.of("Operator"))).isEmpty());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aUserOfNoIdentityProviderNameListsTheirPrivateChartItsDatabaseStoredWithNoOwnerSource(TestDb db) throws Exception {
        // (Oracle stores an empty text as NULL: the chart's owner source comes back so, as a star's does.)
        ChartService s = service(db, "pcu_");
        ChartUser plain = ChartUser.of("", "dave", List.of("Operator"));
        ChartRecord mine = Charts.create(s, plain, "Dave's own", "", Visibility.PRIVATE, List.of(), "{}");
        Charts.create(s, BOB, "Bob's own", "", Visibility.PRIVATE, List.of(), "{}");
        db.exec("UPDATE " + StoreSchema.chartTable("pcu_") + " SET owner_source = NULL WHERE owner_user = 'dave'");
        assertEquals(List.of(mine.id()), Charts.list(s, plain).stream().map(ChartRecord::id).toList());
        // (Stored with an empty source, as other databases keep it: the same.)
        db.exec("UPDATE " + StoreSchema.chartTable("pcu_") + " SET owner_source = '' WHERE owner_user = 'dave'");
        assertEquals(List.of(mine.id()), Charts.list(s, plain).stream().map(ChartRecord::id).toList());
        // (Never someone else's: dave of a named identity provider does not list it.)
        assertTrue(Charts.list(s, ChartUser.of("default", "dave", List.of("Operator"))).isEmpty());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void anEmptyIdentityProviderNameIsOneValueWhetherItsDatabaseStoresItEmptyOrNull(TestDb db) throws Exception {
        // (A session of no identity provider name ("") creates a private chart; Oracle stores the
        // empty owner source as NULL, as the update below makes it here: create, list, open and edit
        // treat both as the one owner.)
        ChartService s = service(db, "pcu_");
        ChartUser plain = ChartUser.of("", "dave", List.of("Operator"));
        ChartUser named = ChartUser.of("default", "dave", List.of("Operator"));
        ChartRecord mine = Charts.create(s, plain, "Dave's own", "", Visibility.PRIVATE, List.of(), "{}");
        String table = StoreSchema.chartTable("pcu_");
        for (String stored : new String[] {"NULL", "''"}) {
            db.exec("UPDATE " + table + " SET owner_source = " + stored + " WHERE chart_id = '" + mine.id() + "'");
            assertEquals(List.of(mine.id()), Charts.list(s, plain).stream().map(ChartRecord::id).toList(), stored);
            ChartService.Opened opened = s.open(plain, mine.id());
            assertEquals(ReadStatus.OK, opened.status(), stored);
            assertTrue(opened.access().mine(), stored);
            assertTrue(opened.access().canEdit(), stored);
            ChartRecord renamed = Charts.update(s, plain, mine.id(),
                new ChartService.Patch("Dave's own " + stored, null, null, null, null));
            assertEquals("Dave's own " + stored, renamed.title());
            assertEquals("", renamed.ownerSource());
            // (Never someone else's: dave of a named identity provider neither opens nor changes it.)
            assertTrue(Charts.list(s, named).isEmpty(), stored);
            assertEquals(ReadStatus.NO_ACCESS, s.open(named, mine.id()).status(), stored);
            assertThrows(ChartException.class, () -> Charts.update(s, named, mine.id(),
                new ChartService.Patch("Taken", null, null, null, null), renamed.revision()));
        }
        db.exec("UPDATE " + table + " SET owner_source = NULL WHERE chart_id = '" + mine.id() + "'");
        Charts.delete(s, plain, mine.id());
        assertTrue(Charts.list(s, plain).isEmpty());
    }
}
