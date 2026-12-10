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
    void opensLostBeforeTheDaysKeptNeverWidenWhatIsSaidSince() {
        long day = ChartUsage.DAY_MS;
        OpenLedger ledger = new OpenLedger(null);
        ledger.lost("t", NOW, NOW);
        // Markers of opens lost long before (both before the clean-up's days): the warning is from the new one.
        ChartOpens.Lost old = new ChartOpens.Lost(NOW - 200 * day, NOW - 150 * day);
        assertEquals(NOW, ledger.lostSince("t", old, NOW - 90 * day));
        // One part within them: from their start, never before.
        ChartOpens.Lost across = new ChartOpens.Lost(NOW - 200 * day, NOW - 10 * day);
        assertEquals(NOW - 90 * day, ledger.lostSince("t", across, NOW - 90 * day));
        assertEquals(0, ledger.lostSince("u", old, NOW - 90 * day), "none lost since");
        // The ledger's own: a first before the days kept moves up to their start as more is lost.
        OpenLedger kept = new OpenLedger(null);
        kept.lost("t", NOW - 95 * day, NOW - 95 * day);
        kept.lost("t", NOW - 60 * day, NOW - 60 * day);
        kept.lost("t", NOW, NOW);
        assertEquals(new ChartOpens.Lost(NOW - OpenLedger.KEEP_MS, NOW), kept.toKeep("t"));
    }

    @Test
    void keysOfTheFormsBeforeTablesHeldTheirOwnIdAreNotTakenBackFromTheFile(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        java.nio.file.Path file = dir.resolve("opens-lost");
        String hashed = "t:" + "ab".repeat(32);
        java.nio.file.Files.writeString(file, NOW + " " + NOW + " " + java.net.URLEncoder.encode(hashed,
            java.nio.charset.StandardCharsets.UTF_8) + "\n" + NOW + " " + NOW + " db%00jdbc%3Ah2%3Amem%3Ax\n"
            + NOW + " " + NOW + " " + java.net.URLEncoder.encode(ChartOpens.TABLE_ID_KEY + "abc",
                java.nio.charset.StandardCharsets.UTF_8) + "\n" + NOW + " " + NOW + " plant%7Cpcu_chart_view\n");
        OpenLedger ledger = new OpenLedger(file);
        assertNull(ledger.toKeep(hashed));
        assertNull(ledger.toKeep("db\u0000jdbc:h2:mem:x"));
        assertEquals(NOW, ledger.toKeep(ChartOpens.TABLE_ID_KEY + "abc").first(), "a table's own id");
        assertEquals(NOW, ledger.toKeep("plant|pcu_chart_view").first(), "a connection's name and table");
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

    /** A file of the opens lost kept from before that others could read is the gateway's own alone before it is read. */
    @Test
    void aFileOthersCouldReadIsMadeTheGatewaysAloneBeforeItIsRead(@org.junit.jupiter.api.io.TempDir java.nio.file.Path dir)
        throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(dir.getFileSystem().supportedFileAttributeViews().contains("posix"));
        java.nio.file.Path file = dir.resolve("opens-lost");
        long at = System.currentTimeMillis() - ChartUsage.DAY_MS;
        java.nio.file.Files.writeString(file, at + " " + at + " t%3Aabc\n");
        java.nio.file.Files.setPosixFilePermissions(file, java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
        OpenLedger ledger = new OpenLedger(file);
        assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(
            java.nio.file.Files.getPosixFilePermissions(file)));
        assertEquals(at, ledger.lostSince("t:abc", null, 0), "and read");
    }

    @Test
    void aLossTakenBackLeavesWhatWasLostBeforeAndIsKeptWhenMoreWasLostSince() {
        OpenLedger ledger = new OpenLedger(null);
        ledger.lost("t", NOW - 10, NOW);
        OpenLedger.Change c = ledger.lostUnlessCounted("t", NOW, NOW);
        assertEquals(NOW - 10, ledger.lostSince("t", null, 0));
        ledger.takeBack(c);
        assertEquals(new ChartOpens.Lost(NOW - 10, NOW - 10), ledger.toKeep(java.util.List.of("t")), "as before");
        // One lost of a table with none before goes whole; once more was lost meanwhile, it stays.
        OpenLedger.Change alone = ledger.lostUnlessCounted("u", NOW, NOW);
        ledger.takeBack(alone);
        assertEquals(0, ledger.lostSince("u", null, 0));
        OpenLedger.Change kept = ledger.lostUnlessCounted("u", NOW, NOW);
        ledger.lost("u", NOW + 5, NOW + 5);
        ledger.takeBack(kept);
        assertEquals(NOW, ledger.lostSince("u", null, 0));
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
