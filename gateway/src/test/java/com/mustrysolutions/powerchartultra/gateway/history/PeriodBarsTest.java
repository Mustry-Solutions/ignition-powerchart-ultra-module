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

class PeriodBarsTest {

    private static final ZoneId BRUSSELS = ZoneId.of("Europe/Brussels");
    private static final long H = 3_600_000L;

    private static long at(String local) {
        return ZonedDateTime.of(java.time.LocalDateTime.parse(local), BRUSSELS).toInstant().toEpochMilli();
    }

    @Test
    void hoursCoverTheRangeFromTheFullHour() {
        long[] e = Periods.edges(at("2026-11-20T08:20"), at("2026-11-20T11:05"), BRUSSELS, 1, Periods.Unit.HOUR, 100);
        assertArrayEquals(new long[] {at("2026-11-20T08:00"), at("2026-11-20T09:00"), at("2026-11-20T10:00"),
            at("2026-11-20T11:00"), at("2026-11-20T12:00")}, e);
        assertTrue(Periods.uniform(e));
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
        assertFalse(Periods.uniform(e));
        assertEquals(H, Periods.commonSlice(e, BRUSSELS));
        // A zone half an hour off the hour needs quarter-hour slices.
        assertEquals(15 * 60_000L, Periods.commonSlice(e, ZoneId.of("Asia/Kolkata")));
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
    void tooManyBarsIsRefusedSayingWhatToDo() {
        IllegalArgumentException e = assertThrows(IllegalArgumentException.class,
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
