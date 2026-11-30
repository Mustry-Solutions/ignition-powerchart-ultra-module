package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertSame;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** What is known of a historian's aggregates: the scale of its share of good, and the slices its rollups fit. */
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
        assertSame(HistorianType.UNKNOWN, core);
        // (The Core historian, measured on 8.3.6: a fraction, 0.0099997 for one good sample of a hundred.)
        assertEquals(0.0099997, core.fraction(0.0099997), 1e-12);
        assertEquals(1.0, core.fraction(1.0), 1e-12);
        assertEquals(0.5, core.fraction(50.0), 1e-12);
        assertFalse(core.goodBySample());
        assertSame(HistorianType.UNKNOWN, HistorianType.of(null));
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
        assertFalse(ts.fromRollups(4 * M));
        assertTrue(ts.fromRollups(5 * M));
        // (A historian without rollups: any slice.)
        assertEquals(24 * H, HistorianType.UNKNOWN.alignedSlice(odd, 24 * H));
    }
}
