package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.ZoneId;
import java.time.ZonedDateTime;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import org.junit.jupiter.api.Test;

import com.mustrysolutions.powerchartultra.gateway.Errors;

class PeriodBarsTest {

    private static final ZoneId BRUSSELS = ZoneId.of("Europe/Brussels");
    private static final long H = 3_600_000L;

    private static long at(String local) {
        return ZonedDateTime.of(java.time.LocalDateTime.parse(local), BRUSSELS).toInstant().toEpochMilli();
    }

    @Test
    void aPeriodWithAPartLeftOutHasNoBarAndTheAnswerSaysSo() {
        PeriodBars b = new PeriodBars(new long[] {0, H, 2 * H}, PeriodBars.Value.SUM);
        b.addSlice(0, 10, 2, 4, 6);
        b.addSlice(H, 4, 1, 4, 4);
        assertFalse(b.toJson().has("incomplete"));
        b.leaveOut(H / 2);
        assertEquals(1, b.shown());
        JsonObject o = b.toJson();
        assertEquals(1, o.getAsJsonArray("t").size());
        assertEquals(H, o.getAsJsonArray("t").get(0).getAsLong());
        assertTrue(o.get("incomplete").getAsBoolean());
    }

    @Test
    void aCountCountsGoodAndUncertainTextAndBooleansAndTheOtherValuesTakeNoText() {
        PeriodBars count = new PeriodBars(new long[] {0, H}, PeriodBars.Value.COUNT);
        count.add(10, "Running", Series.GOOD);
        count.add(20, "Stopped", Series.UNCERTAIN);
        count.add(30, "Fault", Series.BAD);
        count.add(40, true, Series.GOOD);
        count.add(50, null, Series.GOOD);
        assertEquals(3.0, count.barValue(0), 1e-9);
        PeriodBars sum = new PeriodBars(new long[] {0, H}, PeriodBars.Value.SUM);
        sum.add(10, "Running", Series.GOOD);
        assertNull(sum.barValue(0));
        assertFalse(PeriodBars.Value.COUNT.numeric());
        assertTrue(PeriodBars.Value.MEDIAN.numeric());
    }

    @Test
    void hoursCoverTheRangeFromTheFullHour() {
        long[] e = Periods.edges(at("2026-11-20T08:20"), at("2026-11-20T11:05"), BRUSSELS, 1, Periods.Unit.HOUR, 100);
        assertArrayEquals(new long[] {at("2026-11-20T08:00"), at("2026-11-20T09:00"), at("2026-11-20T10:00"),
            at("2026-11-20T11:00"), at("2026-11-20T12:00")}, e);
    }

    @Test
    void everyFifteenMinutesFallsOnTheQuarters() {
        long[] e = Periods.edges(at("2026-11-20T08:20"), at("2026-11-20T08:50"), BRUSSELS, 15, Periods.Unit.MINUTE, 100);
        assertEquals(at("2026-11-20T08:15"), e[0]);
        assertEquals(at("2026-11-20T09:00"), e[e.length - 1]);
    }

    @Test
    void daysRunFromMidnightToMidnightAlsoWhenTheClocksChange() {
        // (29 March 2026: Brussels goes from 02:00 to 03:00, a day of 23 hours.)
        long[] e = Periods.edges(at("2026-03-28T12:00"), at("2026-03-30T12:00"), BRUSSELS, 1, Periods.Unit.DAY, 100);
        assertEquals(4, e.length);
        assertEquals(24 * H, e[1] - e[0]);
        assertEquals(23 * H, e[2] - e[1]);
        // (Slices of an hour fit 24, 23 and 24 hours.)
        assertEquals(H, slice(e));
    }

    @Test
    void aDateTheZoneSkippedMovesNoLaterPeriod() {
        // (Pacific/Apia went from 29 December 2011 to 31 December 2011: the 30th was never there.)
        java.time.ZoneId apia = java.time.ZoneId.of("Pacific/Apia");
        java.util.function.Function<String, Long> day = d -> java.time.LocalDate.parse(d).atStartOfDay(apia).toInstant()
            .toEpochMilli();
        // Two-day bars over the skip: the period of the 30th starts when the 31st does, then the 1st, the 3rd.
        long[] over = Periods.edges(day.apply("2011-12-28"), day.apply("2012-01-04"), apia, 2, Periods.Unit.DAY, 100);
        assertArrayEquals(new long[] {day.apply("2011-12-28"), day.apply("2011-12-31"), day.apply("2012-01-01"),
            day.apply("2012-01-03"), day.apply("2012-01-05")}, over);
        // The same bars as a read starting on the 1st has them.
        long[] after = Periods.edges(day.apply("2012-01-01"), day.apply("2012-01-04"), apia, 2, Periods.Unit.DAY, 100);
        assertArrayEquals(new long[] {day.apply("2012-01-01"), day.apply("2012-01-03"), day.apply("2012-01-05")},
            after);
        // Weeks and months go by their dates too.
        long[] weeks = Periods.edges(day.apply("2011-12-26"), day.apply("2012-01-10"), apia, 1, Periods.Unit.WEEK, 100);
        assertArrayEquals(new long[] {day.apply("2011-12-26"), day.apply("2012-01-02"), day.apply("2012-01-09"),
            day.apply("2012-01-16")}, weeks);
    }

    /** The slice the bars are read in, as the gateway picks it. */
    private static long slice(long[] e) {
        long s = BarReader.sliceOf(e);
        for (long edge : e) {
            assertEquals(0, (edge - e[0]) % s, "every period is whole slices");
        }
        return s;
    }

    @Test
    void fiftyMinuteBarsOverADayAreReadInTenMinuteSlices() {
        // (A day of 50-minute bars ends with one of 40 minutes: hourly slices would put ten
        // minutes of the second bar in the first.)
        long[] e = Periods.edges(at("2026-11-20T00:00"), at("2026-11-21T00:00"), BRUSSELS, 50, Periods.Unit.MINUTE, 100);
        assertEquals(40 * 60_000L, e[e.length - 1] - e[e.length - 2]);
        assertEquals(10 * 60_000L, slice(e));
    }

    @Test
    void fiftyMinuteBarsOnTheDaysTheClocksChange() {
        // Spring: 23 hours, so the last bar is 30 minutes; autumn: 25 hours, 30 whole bars.
        long[] spring = Periods.edges(at("2026-03-29T00:00"), at("2026-03-30T00:00"), BRUSSELS, 50, Periods.Unit.MINUTE, 100);
        assertEquals(30 * 60_000L, spring[spring.length - 1] - spring[spring.length - 2]);
        assertEquals(10 * 60_000L, slice(spring));
        long[] autumn = Periods.edges(at("2026-10-25T00:00"), at("2026-10-26T00:00"), BRUSSELS, 50, Periods.Unit.MINUTE, 100);
        assertEquals(31, autumn.length);
        assertEquals(50 * 60_000L, slice(autumn));
        // Over both days and the ones around them, the slice still fits every bar.
        long[] around = Periods.edges(at("2026-10-24T00:00"), at("2026-10-27T00:00"), BRUSSELS, 50, Periods.Unit.MINUTE, 200);
        assertEquals(10 * 60_000L, slice(around));
    }

    @Test
    void aZoneWhoseClocksMoveHalfAnHourGetsHalfHourSlicesForDays() {
        ZoneId lordHowe = ZoneId.of("Australia/Lord_Howe");
        long from = ZonedDateTime.of(java.time.LocalDateTime.parse("2026-04-04T12:00"), lordHowe).toInstant().toEpochMilli();
        long[] e = Periods.edges(from, from + 2 * 86_400_000L, lordHowe, 1, Periods.Unit.DAY, 100);
        assertEquals(30 * 60_000L, slice(e));
        // A zone half an hour off the hour without daylight saving: days are all 24 hours.
        long[] k = Periods.edges(from, from + 2 * 86_400_000L, ZoneId.of("Asia/Kolkata"), 1, Periods.Unit.DAY, 100);
        assertEquals(24 * H, slice(k));
    }

    @Test
    void aSliceTooWideForTheHistorianIsCutIntoOnesThatStillFit() {
        // (Months of 30 and 31 days: slices of a day, at most 20 days wide.)
        long[] q = Periods.edges(at("2026-05-10T00:00"), at("2026-08-10T00:00"), BRUSSELS, 1, Periods.Unit.MONTH, 10);
        long s = slice(q);
        assertTrue(s <= HistoryService.COUNT_SLICE_MS, "" + s);
        // A uniform bar longer than the historian samples by: a divisor of it.
        long[] two = {0, 40 * 86_400_000L, 80 * 86_400_000L};
        assertEquals(20 * 86_400_000L, Periods.commonSlice(two, HistoryService.COUNT_SLICE_MS, 1000));
    }

    @Test
    void withoutASliceThatFitsTheBudgetTheStoredValuesAreRead() {
        long[] e = Periods.edges(at("2026-11-20T00:00"), at("2026-11-21T00:00"), BRUSSELS, 50, Periods.Unit.MINUTE, 100);
        // (144 slices of ten minutes; with room for 100, none.)
        assertEquals(0, Periods.commonSlice(e, HistoryService.COUNT_SLICE_MS, 100));
        assertEquals(10 * 60_000L, Periods.commonSlice(e, HistoryService.COUNT_SLICE_MS, 144));
    }

    @Test
    void tenMinuteSlicesOfFiftyMinuteBarsEachLandInTheirOwnBar() {
        long day = at("2026-11-20T00:00");
        long[] e = Periods.edges(day, at("2026-11-21T00:00"), BRUSSELS, 50, Periods.Unit.MINUTE, 100);
        PeriodBars bars = new PeriodBars(e, PeriodBars.Value.SUM);
        long s = slice(e);
        for (long t = e[0]; t < e[e.length - 1]; t += s) {
            bars.addSlice(t, 1, 1, 1, 1);
        }
        // Five slices in each 50-minute bar, four in the last of 40 minutes.
        assertEquals(5.0, bars.barValue(0), 1e-9);
        assertEquals(5.0, bars.barValue(1), 1e-9);
        assertEquals(4.0, bars.barValue(e.length - 2), 1e-9);
    }

    @Test
    void weeksStartOnMondayAndMonthsOnTheFirstQuartersInJanuary() {
        long[] w = Periods.edges(at("2026-11-19T10:00"), at("2026-11-20T10:00"), BRUSSELS, 1, Periods.Unit.WEEK, 10);
        assertEquals(at("2026-11-16T00:00"), w[0]);
        assertEquals(at("2026-11-23T00:00"), w[1]);
        long[] q = Periods.edges(at("2026-05-10T00:00"), at("2026-11-10T00:00"), BRUSSELS, 3, Periods.Unit.MONTH, 10);
        assertArrayEquals(new long[] {at("2026-04-01T00:00"), at("2026-07-01T00:00"), at("2026-10-01T00:00"),
            at("2027-01-01T00:00")}, q);
    }

    @Test
    void hoursStartAgainAtMidnightSoAPanNeverMovesABar() {
        // (Five-hour bars: a read from 23:00 and one from 00:30 agree on the next day's bars.)
        long[] a = Periods.edges(at("2026-11-19T23:00"), at("2026-11-20T12:00"), BRUSSELS, 5, Periods.Unit.HOUR, 100);
        long[] b = Periods.edges(at("2026-11-20T00:30"), at("2026-11-20T12:00"), BRUSSELS, 5, Periods.Unit.HOUR, 100);
        assertArrayEquals(new long[] {at("2026-11-19T20:00"), at("2026-11-20T00:00"), at("2026-11-20T05:00"),
            at("2026-11-20T10:00"), at("2026-11-20T15:00")}, a);
        assertArrayEquals(java.util.Arrays.copyOfRange(a, 1, a.length), b);
    }

    @Test
    void hourlyBarsOnTheDaysTheClocksChangeAre23And25() {
        long[] spring = Periods.edges(at("2026-03-29T00:00"), at("2026-03-30T00:00"), BRUSSELS, 1, Periods.Unit.HOUR, 100);
        assertEquals(24, spring.length);
        long[] autumn = Periods.edges(at("2026-10-25T00:00"), at("2026-10-26T00:00"), BRUSSELS, 1, Periods.Unit.HOUR, 100);
        assertEquals(26, autumn.length);
        for (int k = 1; k < autumn.length; k++) {
            assertEquals(H, autumn[k] - autumn[k - 1]);
        }
    }

    @Test
    void overlappingReadsAgreeOnEveryBarTheyShare() {
        // Ranges starting anywhere in a month around both clock changes, for every unit.
        Object[][] periods = {{15, Periods.Unit.MINUTE}, {7, Periods.Unit.MINUTE}, {1, Periods.Unit.HOUR},
            {5, Periods.Unit.HOUR}, {8, Periods.Unit.HOUR}, {1, Periods.Unit.DAY}, {3, Periods.Unit.DAY},
            {2, Periods.Unit.WEEK}, {5, Periods.Unit.MONTH}};
        java.util.Random rnd = new java.util.Random(11);
        for (String month : new String[] {"2026-03-15T00:00", "2026-10-10T00:00"}) {
            long from = at(month);
            long to = from + 30 * 24 * H;
            for (Object[] p : periods) {
                int every = (Integer) p[0];
                Periods.Unit unit = (Periods.Unit) p[1];
                long[] whole = Periods.edges(from - 400 * 24 * H, to + 400 * 24 * H, BRUSSELS, every, unit, 200_000);
                java.util.Set<Long> all = new java.util.HashSet<>();
                for (long e : whole) {
                    all.add(e);
                }
                for (int i = 0; i < 40; i++) {
                    long s = from + (long) (rnd.nextDouble() * (to - from));
                    long[] part = Periods.edges(s, s + (long) (rnd.nextDouble() * 3 * 24 * H) + 1, BRUSSELS, every, unit, 200_000);
                    for (long e : part) {
                        assertTrue(all.contains(e), every + " " + unit + " from " + s);
                    }
                }
            }
        }
    }

    @Test
    void aPeriodOutsideWhatTheEditorOffersIsRefused() {
        assertThrows(Errors.Invalid.class, () -> Periods.requireEvery(0, Periods.Unit.DAY));
        assertThrows(Errors.Invalid.class, () -> Periods.requireEvery(25, Periods.Unit.HOUR));
        assertThrows(Errors.Invalid.class, () -> Periods.requireEvery(1000, Periods.Unit.MONTH));
        Periods.requireEvery(24, Periods.Unit.HOUR);
        Periods.requireEvery(999, Periods.Unit.WEEK);
    }

    @Test
    void tooManyBarsIsRefusedSayingWhatToDo() {
        Errors.Invalid e = assertThrows(Errors.Invalid.class,
            () -> Periods.edges(0, 10_000 * 60_000L, BRUSSELS, 1, Periods.Unit.MINUTE, 5000));
        assertTrue(e.getMessage().contains("more than 5000 bars"));
    }

    @Test
    void valuesMakeTheSumMeanMedianMinimumMaximumAndCountOfTheirPeriod() {
        long[] e = {0, 10, 20, 30};
        double[][] expect = {
            {6, 4}, // sum
            {2, 4}, // average
            {2, 4}, // median (of 1, 2, 3; of 4)
            {1, 4}, // minimum
            {3, 4}, // maximum
            {3, 1}, // count
        };
        PeriodBars.Value[] kinds = {PeriodBars.Value.SUM, PeriodBars.Value.AVERAGE, PeriodBars.Value.MEDIAN,
            PeriodBars.Value.MINIMUM, PeriodBars.Value.MAXIMUM, PeriodBars.Value.COUNT};
        for (int i = 0; i < kinds.length; i++) {
            PeriodBars b = new PeriodBars(e, kinds[i]);
            b.add(1, 1.0, Series.GOOD);
            b.add(5, 3, Series.UNCERTAIN);
            b.add(9, 2.0, Series.GOOD);
            b.add(9, 100.0, Series.BAD);
            b.add(25, 4.0, Series.GOOD);
            b.add(30, 50.0, Series.GOOD); // (the end of the last period belongs to none)
            assertEquals(expect[i][0], b.barValue(0), 1e-9, kinds[i].name());
            // The middle period holds nothing: no bar.
            assertNull(b.barValue(1));
            assertEquals(expect[i][1], b.barValue(2), 1e-9, kinds[i].name());
        }
    }

    @Test
    void slicesAddUpIntoTheirPeriod() {
        PeriodBars b = new PeriodBars(new long[] {0, 24, 48}, PeriodBars.Value.AVERAGE);
        b.addSlice(0, 10, 2, 4, 6);
        b.addSlice(1, 20, 3, 5, 8);
        b.addSlice(30, 0, 0, Double.NaN, Double.NaN);
        assertEquals(6.0, b.barValue(0), 1e-9);
        assertNull(b.barValue(1));
        JsonObject j = b.toJson();
        assertEquals(1, j.getAsJsonArray("t").size());
        assertEquals(24, j.getAsJsonArray("ends").get(0).getAsLong());
        assertEquals(5, j.getAsJsonArray("counts").get(0).getAsLong());
        assertEquals("average", j.get("barValue").getAsString());
    }

    @Test
    void aMedianIsNotMadeFromSlices() {
        PeriodBars b = new PeriodBars(new long[] {0, 10}, PeriodBars.Value.MEDIAN);
        assertThrows(IllegalStateException.class, () -> b.addSlice(0, 1, 1, 1, 1));
        assertEquals(2.5, PeriodBars.median(new double[] {4, 1, 3, 2}, 4), 1e-9);
    }
}
