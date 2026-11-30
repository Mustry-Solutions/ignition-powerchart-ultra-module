package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** What is known of a historian's aggregates: the scale of its share of good, and the slices its aggregates fit. */
class HistorianTypeTest {

    private static final long M = 60_000L;
    private static final long H = 3_600_000L;
    private static final long UTC_HOUR = 490_000L * H;

    @Test
    void theTimescaleDbHistoriansShareIsAPercentageWhateverItsSize() {
        HistorianType ts = HistorianType.of("timescaledb-historian");
        assertSame(HistorianType.TIMESCALEDB, ts);
        // (Measured on 8.3.6: one good sample of a hundred gives 1.0, one of a thousand 0.1, all 100.0.)
        assertEquals(0.01, ts.fraction(1.0), 1e-12);
        assertEquals(0.001, ts.fraction(0.1), 1e-12);
        assertEquals(1.0, ts.fraction(100.0), 1e-12);
        assertTrue(Double.isNaN(ts.fraction(Double.NaN)));
    }

    @Test
    void anyOtherHistoriansShareIsAFractionOrAPercentageAboveOne() {
        HistorianType core = HistorianType.of("CoreHistorian");
        assertSame(HistorianType.CORE, core);
        // (The Core historian, measured on 8.3.6: a fraction, 0.0099997 for one good sample of a hundred.)
        assertEquals(0.0099997, core.fraction(0.0099997), 1e-12);
        assertEquals(1.0, core.fraction(1.0), 1e-12);
        assertEquals(0.5, core.fraction(50.0), 1e-12);
        assertSame(HistorianType.UNKNOWN, HistorianType.of(null));
        assertSame(HistorianType.UNKNOWN, HistorianType.of("SqlHistorian"));
        assertEquals(0.5, HistorianType.UNKNOWN.fraction(50.0), 1e-12);
    }

    @Test
    void onlyTheCoreHistoriansCountCountsWhatItsSumAdds() {
        // (Measured on 8.3.6: ten bad samples of 1000 give the Core historian Count 10 and Sum 10000,
        // the TimescaleDB historian Count 0 and Sum 10000; an empty slice gives the Core historian
        // Count 0 beside a Sum of 5075.)
        assertTrue(HistorianType.CORE.zeroCountIsEmpty());
        assertTrue(HistorianType.CORE.countMatchesSum());
        for (HistorianType t : new HistorianType[] {HistorianType.TIMESCALEDB, HistorianType.UNKNOWN}) {
            assertFalse(t.zeroCountIsEmpty());
            assertFalse(t.countMatchesSum());
        }
    }

    @Test
    void slicesOnUtcHoursTakeWholeHourlyRollups() {
        HistorianType ts = HistorianType.TIMESCALEDB;
        assertTrue(ts.aligned(UTC_HOUR, H));
        assertTrue(ts.aligned(UTC_HOUR, 24 * H));
        // (A zone a whole number of hours from UTC, such as Brussels, starts its days on a UTC hour.)
        assertEquals(24 * H, ts.alignedSlice(UTC_HOUR - H, 24 * H));
    }

    @Test
    void slicesOnHalfHoursTakeFiveMinuteRollups() {
        HistorianType ts = HistorianType.TIMESCALEDB;
        long kolkataDay = UTC_HOUR + 30 * M;
        assertFalse(ts.aligned(kolkataDay, 24 * H));
        assertFalse(ts.aligned(kolkataDay, H));
        // (The longest whole number of 5-minute rollups under an hour that divides the slice.)
        assertEquals(45 * M, ts.alignedSlice(kolkataDay, 24 * H));
        assertEquals(30 * M, ts.alignedSlice(kolkataDay, H));
        assertTrue(ts.aligned(kolkataDay, 15 * M));
        // (Nepal, UTC+5:45: still on 5 minutes.)
        assertEquals(30 * M, ts.alignedSlice(UTC_HOUR + 45 * M, H));
    }

    @Test
    void slicesOffTheFiveMinuteGridAreTooShortForAnyRollup() {
        HistorianType ts = HistorianType.TIMESCALEDB;
        long odd = UTC_HOUR + 150_000;
        assertEquals(4 * M, ts.alignedSlice(odd, H));
        assertTrue(ts.aligned(odd, 4 * M));
    }

    @Test
    void anyOtherHistoriansSlicesLieOnMultiplesOfTheirLengthSince1970() {
        // (The Core historian's windows for an analog tag, measured on 8.3.6.)
        HistorianType core = HistorianType.of("CoreHistorian");
        long utcDay = 20_000L * 24 * H;
        assertTrue(core.aligned(utcDay, 24 * H));
        assertEquals(24 * H, core.alignedSlice(utcDay, 24 * H));
        // A day in Brussels in winter, from 23:00 UTC: whole hours, not UTC days cut at 01:00.
        assertFalse(core.aligned(utcDay - H, 24 * H));
        assertEquals(H, core.alignedSlice(utcDay - H, 24 * H));
        // In summer (22:00 UTC): two hours. In Kolkata (18:30 UTC): half an hour.
        assertEquals(2 * H, core.alignedSlice(utcDay - 2 * H, 24 * H));
        assertEquals(30 * M, core.alignedSlice(utcDay - 5 * H - 30 * M, 24 * H));
        // A week from Monday 00:00 in Brussels (day 20,003 is a Monday; weeks since 1970 start on Thursdays): hours.
        long monday = 20_003L * 24 * H - H;
        assertEquals(H, core.alignedSlice(monday, 7 * 24 * H));
        // Whatever the slice, the one found divides it and starts on its own grid.
        for (long from : new long[] {utcDay + 150_000, utcDay - 45 * M, utcDay + 7 * M}) {
            for (long slice : new long[] {5 * M, 45 * M, H, 24 * H}) {
                long s = core.alignedSlice(from, slice);
                assertEquals(0, slice % s);
                assertTrue(core.aligned(from, s), from + " " + slice + " " + s);
            }
        }
    }
}
