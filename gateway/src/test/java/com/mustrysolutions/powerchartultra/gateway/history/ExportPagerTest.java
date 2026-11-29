package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Access;
import com.mustrysolutions.powerchartultra.gateway.history.HistoryRequests.Rules;
import com.mustrysolutions.powerchartultra.gateway.history.PathRules.TagRef;

/** An export page by page: every point once, in order, within the budget, checked on every page. */
class ExportPagerTest {

    private static final long DAY = 86_400_000L;
    private static final long START = 1_700_000_000_000L;

    private final AtomicReference<Rules> rules = new AtomicReference<>(rules(1_000_000));

    private static Rules rules(long budget) {
        return new Rules(new PathRules(List.of(), List.of()), 400 * DAY, 400, 20, budget);
    }

    private final Access access = new Access() {
        @Override
        public Rules rules() {
            return rules.get();
        }

        @Override
        public String historian(TagRef tag) {
            return "Core";
        }

        @Override
        public boolean discrete(TagRef tag) {
            return false;
        }

        @Override
        public long gapAfter(TagRef tag) {
            return 0;
        }
    };

    /** Every point of pen 0, page by page, as the browser asks for them. */
    private static List<Long> exportAll(ExportPager x, String token, Access access, TestHistorian h) throws Exception {
        List<Long> times = new ArrayList<>();
        for (int page = 0; page < 1000; page++) {
            JsonObject o = x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
            JsonArray t = o.getAsJsonArray("t");
            for (int i = 0; i < t.size(); i++) {
                times.add(t.get(i).getAsLong());
            }
            if (o.get("done").getAsBoolean()) {
                return times;
            }
        }
        throw new AssertionError("The export never ended.");
    }

    private static String start(ExportPager x, Access access, long end) throws Exception {
        return x.start(access, List.of("[default]Line1/Flow"), START, end).get("token").getAsString();
    }

    @Test
    void pointsOnOneTimestampAcrossAPageAreEachSentOnce() throws Exception {
        TestHistorian h = new TestHistorian();
        // 30,000 points on one timestamp in the middle, more on either side.
        for (int i = 0; i < 5_000; i++) {
            h.points.add(new TestHistorian.Point(START + i, 1, 192));
        }
        for (int i = 0; i < 30_000; i++) {
            h.points.add(new TestHistorian.Point(START + 10_000, 2, 192));
        }
        for (int i = 0; i < 5_000; i++) {
            h.points.add(new TestHistorian.Point(START + 20_000 + i, 3, 192));
        }
        ExportPager x = new ExportPager();
        List<Long> times = exportAll(x, start(x, access, START + DAY), access, h);
        assertEquals(h.points.size(), times.size());
        for (int i = 1; i < times.size(); i++) {
            assertTrue(times.get(i) >= times.get(i - 1));
        }
    }

    @Test
    void anUncountedHistorianIsExportedWholeByWindows() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + 2 * DAY, 2_000);
        h.counting = false;
        ExportPager x = new ExportPager();
        List<Long> times = exportAll(x, start(x, access, START + 2 * DAY), access, h);
        assertEquals(h.points.size(), times.size());
    }

    @Test
    void aCountedExportCountsNearItsCursorNotTheWholeRestForEveryPage() throws Exception {
        // A year at one point a minute: about 26 pages. Each starts from the last page's span.
        TestHistorian h = new TestHistorian().every(START, START + 365 * DAY, 60_000);
        ExportPager x = new ExportPager();
        List<Long> times = exportAll(x, start(x, access, START + 365 * DAY), access, h);
        assertEquals(h.points.size(), times.size());
        int pages = h.reads.get();
        assertTrue(h.counts.get() < pages * 6, h.counts.get() + " counts for " + pages + " pages");
    }

    @Test
    void theBudgetInForceNowEndsAnExportThatGoesPastIt() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + 30 * DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + 30 * DAY);
        x.page(token, 0, access, c -> new HistoryService(h.manager(), c));
        rules.set(rules(1_000));
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
            () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertTrue(e.getMessage().contains("More than 1000 points"), e.getMessage());
        assertEquals(0, x.size());
    }

    @Test
    void theLimitCountsEachTagNotTheInputsTogether() throws Exception {
        // Two hidden inputs of one calculated pen, 800 points each, with a limit of 1,000: the
        // file has 800 rows, so the reads are not refused (the browser counts the file itself).
        rules.set(rules(1_000));
        TestHistorian h = new TestHistorian().every(START, START + 800 * 60_000L - 1, 60_000);
        ExportPager x = new ExportPager();
        String token = x.start(access, List.of("[default]Line1/Flow", "[default]Line1/Level"), START, START + DAY)
            .get("token").getAsString();
        int points = 0;
        for (int pen = 0; pen < 2; pen++) {
            for (boolean done = false; !done; ) {
                JsonObject o = x.page(token, pen, access, c -> new HistoryService(h.manager(), c));
                points += o.getAsJsonArray("t").size();
                done = o.get("done").getAsBoolean();
            }
        }
        assertEquals(1_600, points);
    }

    @Test
    void oneTagPastTheLimitEndsTheExportAndSaysWhich() throws Exception {
        rules.set(rules(1_000));
        TestHistorian h = new TestHistorian().every(START, START + 2_000 * 60_000L, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY * 2);
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class, () -> exportAll(x, token, access, h));
        assertTrue(e.getMessage().startsWith("More than 1000 points stored for [default]Line1/Flow"), e.getMessage());
        assertEquals(0, x.size());
    }

    @Test
    void aTagTheConfigurationNoLongerAllowsEndsTheExport() throws Exception {
        TestHistorian h = new TestHistorian().every(START, START + DAY, 60_000);
        ExportPager x = new ExportPager();
        String token = start(x, access, START + DAY);
        rules.set(new Rules(new PathRules(List.of("[default]Line2"), List.of()), 400 * DAY, 400, 20, 1_000_000));
        assertThrows(SecurityException.class, () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
        assertThrows(IllegalArgumentException.class,
            () -> x.page(token, 0, access, c -> new HistoryService(h.manager(), c)));
    }

    @Test
    void atMostTwoExportsAreKept() throws Exception {
        ExportPager x = new ExportPager();
        start(x, access, START + DAY);
        start(x, access, START + DAY);
        start(x, access, START + DAY);
        assertEquals(2, x.size());
    }
}
