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
 * The chart list on real databases (H2 and SQLite, in memory): the candidates are scanned newest
 * first in pages until one more chart the user may open than is listed, and only the charts of the
 * answer are counted.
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
    static final int MADE = 2 * ChartService.LIST_PAGE + ChartService.LIST_PAGE / 2;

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
        AtomicInteger n = new AtomicInteger();
        AtomicInteger ids = new AtomicInteger();
        // (Seven charts per moment: the newest first, then by id, across a page's edge too.)
        return new ChartService(Charts.store("pcu_", db, db), new ChartPermissions("Administrator", List.of(), List.of(),
            List.of()), () -> 1000 + n.getAndIncrement() / 7, () -> String.format("c%05d", ids.incrementAndGet()));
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
        // before every statement after the first page: none here.)
        AtomicInteger asked = new AtomicInteger();
        ChartService.Listing one = s.listing(ALICE, 300, asked::incrementAndGet);
        assertEquals(newestOpen(made, 301), one.rows().stream().map(ChartRecord::id).toList());
        assertEquals(0, asked.get(), "one page read");
        // (A few more and the scan goes on into the second page, past ties on its edge.)
        ChartService.Listing two = s.listing(ALICE, 340, asked::incrementAndGet);
        assertEquals(341, two.rows().size());
        assertEquals(2, asked.get(), "two pages read, then the starred rows");
        // Every chart she may open is read once over the pages, none left out at a page's edge.
        asked.set(0);
        ChartService.Listing all = s.listing(ALICE, MADE, asked::incrementAndGet);
        assertEquals(newestOpen(made, MADE), all.rows().stream().map(ChartRecord::id).toList());
        assertEquals(3, asked.get(), "three pages read, then the starred rows");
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
}
