package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** What the gateway keeps of the opens lost and waiting, beside the rows of the opens tables. */
class OpenLedgerTest {

    static final long NOW = ChartUsageTest.NOW;

    @Test
    void opensLostLongerAgoThanAnyCleanUpAsksAboutAreForgotten() {
        OpenLedger ledger = new OpenLedger(null);
        ledger.lost("a", NOW, NOW);
        ledger.lost("b", NOW + 1_000, NOW + 1_000);
        assertEquals(NOW, ledger.lostSince("a", null, NOW - ChartUsage.DAY_MS));
        // A later loss of another table, past the time kept: the first is forgotten, its table's markers stay.
        long later = NOW + OpenLedger.KEEP_MS + 1;
        ledger.lost("b", later, later);
        assertNull(ledger.toKeep("a"));
        assertEquals(0, ledger.lostSince("a", null, 0));
        assertEquals(NOW + 1_000, ledger.toKeep("b").first(), "b lost since, kept");
        assertEquals(NOW, ledger.lostSince("a", new ChartOpens.Lost(NOW, NOW), 0), "as its markers say");
    }

    @Test
    void aCountWaitingIsTheListsTimeAndAnOpenOfSomeoneElseOnly() {
        OpenLedger ledger = new OpenLedger(null);
        assertEquals(NOW, ledger.listedAt("t", NOW));
        ledger.queued("t", "c1", "alice", NOW - 5);
        ledger.queued("t", "c1", "bob", NOW - 3);
        assertEquals(NOW - 5, ledger.listedAt("t", NOW));
        assertTrue(ledger.waiting("t", "c1", "alice"), "bob's");
        ledger.dequeued("t", "c1", "bob", NOW - 3);
        assertFalse(ledger.waiting("t", "c1", "alice"), "only alice's own");
        assertTrue(ledger.waiting("t", "c1", null));
        ledger.dequeued("t", "c1", "alice", NOW - 5);
        assertEquals(NOW, ledger.listedAt("t", NOW));
    }

    @Test
    void theFileIsReplacedWhereItCannotBeMovedInOneStepAndNoFileIsLeftBesideIt() throws Exception {
        java.nio.file.Path dir = java.nio.file.Files.createTempDirectory("pcu-ledger");
        java.nio.file.Path file = dir.resolve("opens-lost");
        java.util.List<String> moves = new java.util.ArrayList<>();
        OpenLedger.writeFile(file, "1 2 t\n", (from, to, options) -> {
            if (java.util.Arrays.asList(options).contains(java.nio.file.StandardCopyOption.ATOMIC_MOVE)) {
                moves.add("atomic");
                throw new java.nio.file.AtomicMoveNotSupportedException(from.toString(), to.toString(), "not here");
            }
            moves.add("plain");
            java.nio.file.Files.move(from, to, options);
        });
        assertEquals(java.util.List.of("atomic", "plain"), moves);
        assertEquals("1 2 t\n", java.nio.file.Files.readString(file));
        assertFalse(java.nio.file.Files.exists(dir.resolve("opens-lost.new")));
        // A move that fails leaves no file beside it, and the file as it was.
        org.junit.jupiter.api.Assertions.assertThrows(java.io.IOException.class, () -> OpenLedger.writeFile(file,
            "3 4 t\n", (from, to, options) -> {
                throw new java.io.IOException("disk full");
            }));
        assertFalse(java.nio.file.Files.exists(dir.resolve("opens-lost.new")));
        assertEquals("1 2 t\n", java.nio.file.Files.readString(file));
    }

    @Test
    void opensLostUnderAConnectionsNameAreCarriedToWhereTheTableIs() {
        OpenLedger ledger = new OpenLedger(null);
        ledger.lost("plant|pcu_chart_view", NOW, NOW);
        ledger.carry("plant|pcu_chart_view", "db|pcu_chart_view");
        assertEquals(NOW, ledger.lostSince(java.util.List.of("db|pcu_chart_view", "renamed|pcu_chart_view"), null, 0),
            "a connection of another name to the same table");
        assertEquals(NOW, ledger.lostSince("plant|pcu_chart_view", null, 0), "kept under the name too");
    }
}
