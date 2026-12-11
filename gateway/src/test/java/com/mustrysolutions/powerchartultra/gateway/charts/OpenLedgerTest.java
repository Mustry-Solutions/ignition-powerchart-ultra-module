package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** What the gateway keeps of the opens lost and waiting, beside the rows of the opens tables. */
class OpenLedgerTest {

    static final long NOW = ChartUsageTest.NOW;
    /** Chart tables by the id each holds. */
    static final String T = ChartOpens.TABLE_ID_KEY + "t";
    static final String U = ChartOpens.TABLE_ID_KEY + "u";
    static final String A = ChartOpens.TABLE_ID_KEY + "a";
    static final String B = ChartOpens.TABLE_ID_KEY + "b";

    @Test
    void opensLostLongerAgoThanAnyCleanUpAsksAboutAreForgotten() {
        OpenLedger ledger = new OpenLedger();
        ledger.lost(A, NOW, NOW);
        ledger.lost(B, NOW + 1_000, NOW + 1_000);
        assertEquals(NOW, ledger.lostSince(A, null, NOW - ChartUsage.DAY_MS));
        // A later loss of another table, past the time kept: the first is forgotten, its table's markers stay.
        long later = NOW + OpenLedger.KEEP_MS + 1;
        ledger.lost(B, later, later);
        assertNull(ledger.toKeep(A));
        assertEquals(0, ledger.lostSince(A, null, 0));
        assertEquals(NOW + 1_000, ledger.toKeep(B).first(), "b lost since, kept");
        assertEquals(NOW, ledger.lostSince(A, new ChartOpens.Lost(NOW, NOW), 0), "as its markers say");
    }

    @Test
    void atMostSoManyTablesAreKeptTheOneLostFromLongestAgoForgottenFirst() {
        OpenLedger ledger = new OpenLedger();
        for (int i = 0; i < OpenLedger.MAX_TABLES; i++) {
            ledger.lost(ChartOpens.TABLE_ID_KEY + i, NOW + i, NOW + i);
        }
        assertEquals(OpenLedger.MAX_TABLES, ledger.tablesLost());
        ledger.lost(A, NOW + OpenLedger.MAX_TABLES, NOW + OpenLedger.MAX_TABLES);
        assertEquals(OpenLedger.MAX_TABLES, ledger.tablesLost());
        assertNull(ledger.toKeep(ChartOpens.TABLE_ID_KEY + 0), "the one lost from longest ago");
        assertEquals(NOW + 1, ledger.toKeep(ChartOpens.TABLE_ID_KEY + 1).first());
        assertEquals(NOW + OpenLedger.MAX_TABLES, ledger.toKeep(A).first(), "the new one kept");
    }

    @Test
    void opensLostBeforeTheDaysKeptNeverWidenWhatIsSaidSince() {
        long day = ChartUsage.DAY_MS;
        OpenLedger ledger = new OpenLedger();
        ledger.lost(T, NOW, NOW);
        // Markers of opens lost long before (both before the clean-up's days): the warning is from the new one.
        ChartOpens.Lost old = new ChartOpens.Lost(NOW - 200 * day, NOW - 150 * day);
        assertEquals(NOW, ledger.lostSince(T, old, NOW - 90 * day));
        // One part within them: from their start, never before.
        ChartOpens.Lost across = new ChartOpens.Lost(NOW - 200 * day, NOW - 10 * day);
        assertEquals(NOW - 90 * day, ledger.lostSince(T, across, NOW - 90 * day));
        assertEquals(0, ledger.lostSince(U, old, NOW - 90 * day), "none lost since");
        // The ledger's own: a first before the days kept moves up to their start as more is lost.
        OpenLedger kept = new OpenLedger();
        kept.lost(T, NOW - 95 * day, NOW - 95 * day);
        kept.lost(T, NOW - 60 * day, NOW - 60 * day);
        kept.lost(T, NOW, NOW);
        assertEquals(new ChartOpens.Lost(NOW - OpenLedger.KEEP_MS, NOW), kept.toKeep(T));
    }

    @Test
    void aCountWaitingIsTheListsTimeAndAnOpenOfSomeoneElseOnly() {
        OpenLedger ledger = new OpenLedger();
        assertEquals(NOW, ledger.listedAt(T, NOW));
        ledger.queued(T, "c1", "alice", NOW - 5);
        ledger.queued(T, "c1", "bob", NOW - 3);
        assertEquals(NOW - 5, ledger.listedAt(T, NOW));
        assertTrue(ledger.waiting(T, "c1", "alice"), "bob's");
        ledger.dequeued(T, "c1", "bob", NOW - 3);
        assertFalse(ledger.waiting(T, "c1", "alice"), "only alice's own");
        assertTrue(ledger.waiting(T, "c1", null));
        ledger.dequeued(T, "c1", "alice", NOW - 5);
        assertEquals(NOW, ledger.listedAt(T, NOW));
    }

    @Test
    void opensLostOfAnotherTableAreNeverAsked() {
        OpenLedger ledger = new OpenLedger();
        String other = "id\u0000another";
        ledger.lost(other, NOW - 5_000, NOW - 5_000);
        ledger.lost(T, NOW, NOW);
        assertEquals(new ChartOpens.Lost(NOW, NOW), ledger.toKeep(T));
        assertEquals(NOW, ledger.lostSince(T, null, 0), "another table's opens lost are not asked");
        assertEquals(0, ledger.lostSince(null, null, 0), "no table known: only what its markers hold");
    }
}
