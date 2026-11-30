package com.mustrysolutions.powerchartultra.gateway.tags;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

/** How often a tag stores at most, from its history settings. */
class StoreRateTest {

    private static final long MIN = 60_000;

    @Test
    void aPeriodicTagWithoutDeadbandStoresEverySample() {
        // (As Ignition 8.3 does: Periodic with a deadband of 0 stores an unchanged value every sample.)
        assertEquals(MIN, StoreRate.bound("Periodic", 1, "MIN", 0.0, 0, "HOUR", 1, "SEC"));
        assertEquals(2 * MIN, StoreRate.gapAfter(MIN));
    }

    @Test
    void aDeadbandOrOnChangeGivesNoBound() {
        // (The default deadband, 0.01: an unchanged value is stored once, then held.)
        assertEquals(0, StoreRate.bound("Periodic", 1, "MIN", 0.01, 0, "HOUR", 1, "SEC"));
        assertEquals(0, StoreRate.bound("OnChange", 0, "SEC", 0.0, 0, "HOUR", 1, "SEC"));
        assertEquals(0, StoreRate.bound(null, null, null, null, null, null, null, null));
        assertEquals(0, StoreRate.gapAfter(0));
    }

    @Test
    void maxTimeBetweenSamplesIsABound() {
        assertEquals(5_000, StoreRate.bound("OnChange", 0, "SEC", 0.01, 5, "SEC", 1, "SEC"));
        // (Both: the shorter.)
        assertEquals(30_000, StoreRate.bound("Periodic", 30, "SEC", 0, 1, "HOUR", 1, "SEC"));
        assertEquals(30_000, StoreRate.bound("Periodic", 1, "HOUR", 0, 30, "SEC", 1, "SEC"));
        // (Never less than the minimum time between samples.)
        assertEquals(10_000, StoreRate.bound("OnChange", 0, "SEC", 0.01, 5, "SEC", 10, "SEC"));
    }

    @Test
    void aShortBoundKeepsTenSecondsOfMargin() {
        assertEquals(12_000, StoreRate.gapAfter(2_000));
    }
}
