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
        return new ChartService(new ChartStore(prefix, db, db), new ChartPermissions("Administrator", List.of(), List.of()),
            clock::incrementAndGet, () -> prefix + "chart" + ids.incrementAndGet());
    }

    static List<String> favouriteIds(ChartService s, ChartUser u) throws Exception {
        return s.favourites(u).stream().map(ChartService.Favourite::chartId).toList();
    }

    @ParameterizedTest
    @MethodSource("databases")
    void starListAndUnstar(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord mine = s.create(ALICE, "Mine", "", Visibility.PRIVATE, List.of(), "{}");
        ChartRecord shared = s.create(BOB, "Bob's flows", "", Visibility.EVERYONE, List.of(), "{}");
        assertTrue(s.favourites(ALICE).isEmpty());

        s.star(ALICE, mine.id(), true);
        s.star(ALICE, shared.id(), true);
        s.star(ALICE, shared.id(), true); // twice: still one star
        assertEquals(List.of(shared.id(), mine.id()), favouriteIds(s, ALICE)); // by title
        assertEquals(java.util.Set.of(mine.id(), shared.id()), s.starredIds(ALICE));
        assertTrue(s.isStarred(ALICE, shared.id()));
        assertFalse(s.isStarred(BOB, shared.id()));
        assertEquals(1, s.starCount(shared.id()));
        ChartService.Favourite f = s.favourites(ALICE).get(0);
        assertEquals(ReadStatus.OK, f.status());
        assertEquals("Bob's flows", f.chart().title());

        s.star(ALICE, mine.id(), false);
        s.star(ALICE, mine.id(), false); // twice: nothing to take off
        assertEquals(List.of(shared.id()), favouriteIds(s, ALICE));
        assertEquals(0, s.starCount(mine.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void theCountIsOfPeopleAndShownOnlyForSharedCharts(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = s.create(ALICE, "Line 1", "", Visibility.ROLES, List.of("Engineer"), "{}");
        s.star(ALICE, c.id(), true);
        s.star(BOB, c.id(), true);
        s.star(CAROL, c.id(), true);
        s.star(BOB, c.id(), true);
        assertEquals(3, s.starCount(c.id()));
        assertEquals(3, s.starCounts().get(c.id()));
        assertEquals(3, ChartService.shownStars(c, 3));
        // A private chart shows no count, to its owner neither.
        ChartRecord p = s.update(ALICE, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null), 0);
        assertNull(ChartService.shownStars(p, s.starCount(p.id())));
        // The same user name from another user source is another person.
        s.update(ALICE, c.id(), new ChartService.Patch(null, null, Visibility.EVERYONE, null, null), 0);
        s.star(OTHER_BOB, c.id(), true);
        assertEquals(4, s.starCount(c.id()));
        assertFalse(s.isStarred(OTHER_BOB, "nope"));
        s.star(OTHER_BOB, c.id(), false);
        assertTrue(s.isStarred(BOB, c.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void onlyChartsYouMayOpenAndNotAnonymously(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord priv = s.create(ALICE, "Secret", "", Visibility.PRIVATE, List.of(), "{}");
        ChartRecord open = s.create(ALICE, "Open", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(Code.NO_ACCESS, assertThrows(ChartException.class, () -> s.star(BOB, priv.id(), true)).code());
        assertEquals(Code.NOT_FOUND, assertThrows(ChartException.class, () -> s.star(BOB, "nope", true)).code());
        assertEquals(Code.NOT_FOUND, assertThrows(ChartException.class, () -> s.star(BOB, " ", true)).code());
        // Anonymous sessions open shared charts but cannot star them.
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> s.star(ChartUser.ANONYMOUS, open.id(), true)).code());
        assertEquals(Code.FORBIDDEN, assertThrows(ChartException.class,
            () -> s.star(ChartUser.ANONYMOUS, open.id(), false)).code());
        assertTrue(s.favourites(ChartUser.ANONYMOUS).isEmpty());
        assertTrue(s.starredIds(ChartUser.ANONYMOUS).isEmpty());
        assertEquals(0, s.starCount(priv.id()));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aStarStaysAndSaysWhyWithoutTheTitle(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord a = s.create(ALICE, "Made private", "", Visibility.ROLES, List.of("Engineer"), "{}");
        ChartRecord b = s.create(ALICE, "Deleted", "", Visibility.EVERYONE, List.of(), "{}");
        ChartRecord c = s.create(ALICE, "Still shared", "", Visibility.EVERYONE, List.of(), "{}");
        s.star(BOB, a.id(), true);
        s.star(BOB, b.id(), true);
        s.star(BOB, c.id(), true);

        s.update(ALICE, a.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null), 0);
        s.delete(ALICE, b.id());
        List<ChartService.Favourite> favs = s.favourites(BOB);
        // The ones Bob may open first, then the others, the newest star first.
        assertEquals(List.of(c.id(), b.id(), a.id()), favs.stream().map(ChartService.Favourite::chartId).toList());
        assertEquals(ReadStatus.OK, favs.get(0).status());
        assertEquals(ReadStatus.REMOVED, favs.get(1).status());
        assertNull(favs.get(1).chart());
        assertEquals(ReadStatus.NO_ACCESS, favs.get(2).status());
        assertNull(favs.get(2).chart());

        // Shared again: back in the list as it was.
        s.update(ALICE, a.id(), new ChartService.Patch(null, null, Visibility.ROLES, List.of("Engineer"), null), 0);
        assertEquals(ReadStatus.OK, s.favourites(BOB).stream().filter(f -> f.chartId().equals(a.id())).findFirst()
            .orElseThrow().status());
        // A star on a deleted chart is Bob's to take off.
        s.star(BOB, b.id(), false);
        assertFalse(favouriteIds(s, BOB).contains(b.id()));
        // A deleted chart cannot be starred again.
        assertEquals(Code.REMOVED, assertThrows(ChartException.class, () -> s.star(CAROL, b.id(), true)).code());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void deletingAChartTakesOffOnlyTheDeletersStar(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = s.create(ALICE, "Going", "", Visibility.EVERYONE, List.of(), "{}");
        s.star(ALICE, c.id(), true);
        s.star(BOB, c.id(), true);
        s.delete(ALICE, c.id());
        // Alice deleted it: no "removed" star of her own. Bob keeps his, saying why.
        assertTrue(s.favourites(ALICE).isEmpty());
        List<ChartService.Favourite> bobs = s.favourites(BOB);
        assertEquals(List.of(c.id()), bobs.stream().map(ChartService.Favourite::chartId).toList());
        assertEquals(ReadStatus.REMOVED, bobs.get(0).status());
        // When it was deleted, so two removed stars can be told apart; never its title.
        assertNull(bobs.get(0).chart());
        assertTrue(bobs.get(0).removedAt() > bobs.get(0).starredAt());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aStarWithoutAccessSaysNoDeletionTime(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = s.create(ALICE, "Made private", "", Visibility.EVERYONE, List.of(), "{}");
        s.star(BOB, c.id(), true);
        s.update(ALICE, c.id(), new ChartService.Patch(null, null, Visibility.PRIVATE, null, null), 0);
        ChartService.Favourite f = s.favourites(BOB).get(0);
        assertEquals(ReadStatus.NO_ACCESS, f.status());
        assertEquals(0, f.removedAt());
    }

    @ParameterizedTest
    @MethodSource("databases")
    void starsBelongToTheirConfiguration(TestDb db) throws Exception {
        ChartService plant = service(db, "pcu_");
        ChartService lab = service(db, "lab_");
        ChartRecord c = plant.create(ALICE, "Plant chart", "", Visibility.PRIVATE, List.of(), "{}");
        plant.star(ALICE, c.id(), true);
        assertEquals(1, plant.favourites(ALICE).size());
        assertTrue(lab.favourites(ALICE).isEmpty());
        assertEquals(Code.NOT_FOUND, assertThrows(ChartException.class, () -> lab.star(ALICE, c.id(), true)).code());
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
        s.star(BOB, "old1", true);
        assertEquals(List.of("old1"), favouriteIds(s, BOB));
        // Checking the tables again (every start) keeps the stars.
        s.ensureStorage();
        assertEquals(1, s.starCount("old1"));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void aUserKeepsAtMostSoManyFavourites(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartStore store = new ChartStore("pcu_", db, db);
        for (int i = 0; i < ChartService.MAX_FAVOURITES; i++) {
            store.star("default", "bob", "c" + i, i);
        }
        ChartRecord c = s.create(ALICE, "One more", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals(Code.INVALID, assertThrows(ChartException.class, () -> s.star(BOB, c.id(), true)).code());
        store.unstar("default", "bob", "c0");
        s.star(BOB, c.id(), true);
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
        ChartService s = new ChartService(new ChartStore("pcu_", db, db), new ChartPermissions("Administrator", List.of(), List.of()),
            new AtomicLong(1000)::incrementAndGet, () -> "AbCd123");
        ChartRecord c = s.create(ALICE, "Line 1", "", Visibility.EVERYONE, List.of(), "{}");
        // The database finds the chart by either spelling; the star is on the chart's own id.
        assertEquals("AbCd123", s.star(BOB, "abcd123", true));
        assertEquals("AbCd123", s.star(BOB, "AbCd123", true));
        assertEquals(1, s.starCount(c.id()));
        assertEquals(java.util.Map.of("AbCd123", 1), s.starCounts());
        assertEquals(List.of("AbCd123"), favouriteIds(s, BOB));
        assertEquals(java.util.Set.of("AbCd123"), s.starredIds(BOB));
        assertTrue(s.isStarred(BOB, "abcd123"));
        // Taken off by either spelling too.
        s.star(BOB, "ABCD123", false);
        assertEquals(0, s.starCount(c.id()));
        assertTrue(s.favourites(BOB).isEmpty());
    }

    @ParameterizedTest
    @MethodSource("caseInsensitiveDatabases")
    void usersThatOnlyCollateAlikeKeepTheirOwnFavourites(TestDb db) throws Exception {
        ChartService s = service(db, "pcu_");
        ChartRecord c = s.create(BOB, "Shared", "", Visibility.EVERYONE, List.of(), "{}");
        s.star(ALICE, c.id(), true);
        for (ChartUser other : List.of(CAPITAL_ALICE, ALICE_OF_DEFAULT)) {
            assertTrue(s.favourites(other).isEmpty(), other.toString());
            assertTrue(s.starredIds(other).isEmpty(), other.toString());
            assertFalse(s.isStarred(other, c.id()), other.toString());
        }
        // Each is a person of their own: two stars, and the limit counts each one's own.
        s.star(CAPITAL_ALICE, c.id(), true);
        assertEquals(2, s.starCount(c.id()));
        assertEquals(List.of(c.id()), favouriteIds(s, ALICE));
        s.star(CAPITAL_ALICE, c.id(), false);
        assertEquals(List.of(c.id()), favouriteIds(s, ALICE));
    }

    @ParameterizedTest
    @MethodSource("databases")
    void savedChartsWorkWhenTheFavouriteTableCannotBeCreated(TestDb db) throws Exception {
        db.refuse("pcu_favourite");
        ChartService s = service(db, "pcu_");
        s.ensureStorage();
        ChartRecord c = s.create(ALICE, "Mine", "", Visibility.EVERYONE, List.of(), "{}");
        assertEquals("Mine", s.open(BOB, c.id()).chart().title());
        assertEquals(1, s.list(ALICE).size());
        assertEquals(1, s.countLive());
        // Favourites say why they are unavailable, every way they are reached.
        // (The database's own text stays in the gateway log, under the reference given.)
        assertTrue(s.favouritesProblem().contains("could not be created"), s.favouritesProblem());
        assertTrue(s.favouritesProblem().contains("reference"), s.favouritesProblem());
        assertFalse(s.favouritesProblem().contains("permission denied"), s.favouritesProblem());
        for (org.junit.jupiter.api.function.Executable use : List.<org.junit.jupiter.api.function.Executable>of(
                () -> s.star(ALICE, c.id(), true), () -> s.star(ALICE, c.id(), false), () -> s.favourites(ALICE),
                () -> s.starredIds(ALICE), () -> s.starCounts())) {
            ChartException e = assertThrows(ChartException.class, use);
            assertEquals(Code.STORAGE, e.code());
            assertTrue(e.getMessage().startsWith("Favourites are unavailable: "), e.getMessage());
            assertTrue(e.getMessage().contains("could not be created") && !e.getMessage().contains("permission denied"), e.getMessage());
        }
        // Once the database account may create it, the next check makes it, without a restart.
        db.allow("pcu_favourite");
        s.ensureStorage();
        assertNull(s.favouritesProblem());
        s.star(ALICE, c.id(), true);
        assertEquals(List.of(c.id()), favouriteIds(s, ALICE));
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
}
