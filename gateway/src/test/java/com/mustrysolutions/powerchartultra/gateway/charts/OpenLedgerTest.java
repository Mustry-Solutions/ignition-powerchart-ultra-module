package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/** What the gateway keeps of the opens lost and waiting, beside the rows of the opens tables. */
class OpenLedgerTest {

    static final long NOW = ChartUsageTest.NOW;
    /** Chart tables by the id each holds (a name never carried to one is asked of every table). */
    static final String T = ChartOpens.TABLE_ID_KEY + "t";
    static final String U = ChartOpens.TABLE_ID_KEY + "u";
    static final String A = ChartOpens.TABLE_ID_KEY + "a";
    static final String B = ChartOpens.TABLE_ID_KEY + "b";

    @Test
    void opensLostLongerAgoThanAnyCleanUpAsksAboutAreForgotten() {
        OpenLedger ledger = new OpenLedger(null);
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
    void opensLostBeforeTheDaysKeptNeverWidenWhatIsSaidSince() {
        long day = ChartUsage.DAY_MS;
        OpenLedger ledger = new OpenLedger(null);
        ledger.lost(T, NOW, NOW);
        // Markers of opens lost long before (both before the clean-up's days): the warning is from the new one.
        ChartOpens.Lost old = new ChartOpens.Lost(NOW - 200 * day, NOW - 150 * day);
        assertEquals(NOW, ledger.lostSince(T, old, NOW - 90 * day));
        // One part within them: from their start, never before.
        ChartOpens.Lost across = new ChartOpens.Lost(NOW - 200 * day, NOW - 10 * day);
        assertEquals(NOW - 90 * day, ledger.lostSince(T, across, NOW - 90 * day));
        assertEquals(0, ledger.lostSince(U, old, NOW - 90 * day), "none lost since");
        // The ledger's own: a first before the days kept moves up to their start as more is lost.
        OpenLedger kept = new OpenLedger(null);
        kept.lost(T, NOW - 95 * day, NOW - 95 * day);
        kept.lost(T, NOW - 60 * day, NOW - 60 * day);
        kept.lost(T, NOW, NOW);
        assertEquals(new ChartOpens.Lost(NOW - OpenLedger.KEEP_MS, NOW), kept.toKeep(T));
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
        ledger.lost(T, NOW - 10, NOW);
        OpenLedger.Change c = ledger.lostUnlessCounted(T, NOW, NOW);
        assertEquals(NOW - 10, ledger.lostSince(T, null, 0));
        ledger.takeBack(c);
        assertEquals(new ChartOpens.Lost(NOW - 10, NOW - 10), ledger.toKeep(java.util.List.of(T)), "as before");
        // One lost of a table with none before goes whole; once more was lost meanwhile, it stays.
        OpenLedger.Change alone = ledger.lostUnlessCounted(U, NOW, NOW);
        ledger.takeBack(alone);
        assertEquals(0, ledger.lostSince(U, null, 0));
        OpenLedger.Change kept = ledger.lostUnlessCounted(U, NOW, NOW);
        ledger.lost(U, NOW + 5, NOW + 5);
        ledger.takeBack(kept);
        assertEquals(NOW, ledger.lostSince(U, null, 0));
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

    @Test
    void opensLostUnderANameNeverCarriedCountForEveryTableSoARenameBeforeTheCarryKeepsTheConfirmation() {
        OpenLedger ledger = new OpenLedger(null);
        // Lost under the connection's old name before its table was reached; then renamed, and reached.
        ledger.lost("plant|pcu_chart_view", NOW, NOW);
        assertEquals(NOW, ledger.lostSince(java.util.List.of(T, "renamed|pcu_chart_view"), null, 0),
            "whichever table it was");
        assertEquals(NOW, ledger.lostSince(U, null, 0), "another table too, erring safe");
        // Carried once its table was reached under that name: only its own table asks it then.
        ledger.carry("plant|pcu_chart_view", T);
        assertEquals(NOW, ledger.lostSince(java.util.List.of(T, "renamed|pcu_chart_view"), null, 0));
        assertEquals(0, ledger.lostSince(U, null, 0), "carried to another table's id");
        // Lost again under that name after the carry: every table asks it until it is carried again.
        ledger.lost("plant|pcu_chart_view", NOW + 5, NOW + 5);
        assertEquals(NOW, ledger.lostSince(U, null, 0), "from its first, as kept under the name");
    }

    @Test
    void aFileThatCannotBeWrittenIsSaidAndEveryTableAsksItsUnkeptLossesUntilItIs(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) {
        boolean[] fail = {true};
        OpenLedger ledger = new OpenLedger(dir.resolve("opens-lost"), (file, text) -> {
            if (fail[0]) {
                throw new java.io.IOException("No space left on device");
            }
            OpenLedger.writeFile(file, text);
        });
        ledger.lost(T, NOW, NOW);
        assertTrue(ledger.unkept(), "not in the file yet");
        assertEquals(NOW - 9, ledger.lostSince(U, null, NOW - 9), "not in the file yet: every table, from the start asked");
        assertFalse(ledger.save());
        assertTrue(ledger.saveProblem().contains("No space left on device"), ledger.saveProblem());
        assertTrue(ledger.unkept());
        assertEquals(NOW - 9, ledger.lostSince(U, null, NOW - 9), "not kept anywhere a restart reads: every table");
        // In its table's markers: a restart keeps it there, so only its own table asks it.
        ledger.written(T, new ChartOpens.Lost(NOW, NOW));
        assertFalse(ledger.unkept());
        assertEquals(0, ledger.lostSince(U, null, 0));
        ledger.lost(T, NOW + 5, NOW + 5);
        assertEquals(NOW - 9, ledger.lostSince(U, null, NOW - 9), "more lost since its markers");
        // Written again: said no more.
        fail[0] = false;
        assertTrue(ledger.save());
        assertNull(ledger.saveProblem());
        assertFalse(ledger.lossesUnknown());
        assertEquals(0, ledger.lostSince(U, null, 0));
    }

    @Test
    void aFileThatCannotBeReadWholeAtTheStartMakesTheLossesUnknownUntilWrittenOrTheDaysKeptPass(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        java.nio.file.Path file = dir.resolve("opens-lost");
        java.nio.file.Files.writeString(file, NOW + " " + NOW + " "
            + java.net.URLEncoder.encode(T, java.nio.charset.StandardCharsets.UTF_8) + "\nnot ours\n5 3 x\n");
        OpenLedger ledger = new OpenLedger(file);
        assertEquals(NOW, ledger.toKeep(T).first(), "the lines it can read are kept");
        assertTrue(ledger.loadProblem().contains(file.toString()), ledger.loadProblem());
        assertTrue(ledger.loadProblem().contains("2 lines"), ledger.loadProblem());
        assertTrue(ledger.lossesUnknown());
        assertTrue(ledger.lostSince(U, null, NOW + 7) > 0, "any table, whatever time it is asked from");
        // The days kept passed since the start: what it held is too old to matter.
        long started = System.currentTimeMillis();
        ledger.clock = () -> started + OpenLedger.KEEP_MS + 1;
        assertFalse(ledger.lossesUnknown());
        assertNull(ledger.loadProblem());
        // Written again whole: said no more.
        OpenLedger again = new OpenLedger(file);
        assertTrue(again.lossesUnknown());
        assertTrue(again.save());
        assertNull(again.loadProblem());
        assertFalse(again.lossesUnknown());
        assertEquals(0, again.lostSince(U, null, 0));
        assertNull(new OpenLedger(file).loadProblem(), "what it wrote reads whole");
    }

    @Test
    void aFileWithALineItCannotReadWarnsFromTheStartAskedNeverFromTheEarliestLossItCouldRead(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        java.nio.file.Path file = dir.resolve("opens-lost");
        // One loss it can read, one line it cannot: the latter may be of any time, earlier ones too.
        java.nio.file.Files.writeString(file, NOW + " " + NOW + " "
            + java.net.URLEncoder.encode(T, java.nio.charset.StandardCharsets.UTF_8) + "\nthis line is no loss\n");
        OpenLedger ledger = new OpenLedger(file);
        assertEquals(new ChartOpens.Lost(NOW, NOW), ledger.toKeep(T), "the line it can read is kept");
        long window = NOW - 90 * ChartUsage.DAY_MS;
        assertEquals(window, ledger.lostSince(T, null, window), "from the start of the window, not from " + NOW);
        assertEquals(window, ledger.lostSince(U, null, window), "for every table");
        assertEquals(window, ledger.lostSince(T, new ChartOpens.Lost(NOW - 5, NOW - 5), window), "the markers' neither");
        // A loss held only in memory, the file written whole before: the same.
        OpenLedger kept = new OpenLedger(dir.resolve("other"), (f, text) -> {
            throw new java.io.IOException("No space left on device");
        });
        kept.lost(T, NOW, NOW);
        assertEquals(window, kept.lostSince(T, null, window));
    }

    @Test
    void aFileThatCannotBeReachedIsUnreadableAndOneThatIsNotThereIsNone(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        OpenLedger none = new OpenLedger(dir.resolve("opens-lost"));
        assertNull(none.loadProblem());
        assertFalse(none.lossesUnknown());
        java.nio.file.Path folder = dir.resolve("local");
        java.nio.file.Files.createDirectories(folder);
        java.nio.file.Path file = folder.resolve("opens-lost");
        java.nio.file.Files.writeString(file, NOW + " " + NOW + " x\n");
        org.junit.jupiter.api.Assumptions.assumeTrue(
            folder.getFileSystem().supportedFileAttributeViews().contains("posix"), "POSIX permissions");
        // The folder above it without search permission: the file is there, it cannot be read.
        java.nio.file.Files.setPosixFilePermissions(folder, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        try {
            org.junit.jupiter.api.Assumptions.assumeFalse(java.nio.file.Files.isReadable(file),
                "a user that reads it all the same (root)");
            OpenLedger ledger = new OpenLedger(file);
            assertTrue(ledger.loadProblem() != null && ledger.loadProblem().contains("AccessDenied"),
                String.valueOf(ledger.loadProblem()));
            assertTrue(ledger.lossesUnknown());
            assertTrue(ledger.lostSince(U, null, NOW) > 0);
        } finally {
            java.nio.file.Files.setPosixFilePermissions(folder,
                java.nio.file.attribute.PosixFilePermissions.fromString("rwx------"));
        }
    }

    @Test
    void opensLostUnderTheNameOfARunningConfigurationAreAskedOnlyByItsTable() {
        OpenLedger ledger = new OpenLedger(null);
        ledger.lost("plant|pcu_chart_view", NOW, NOW);
        ledger.lost("gone|pcu_chart_view", NOW + 5, NOW + 5);
        ledger.namesInUse(() -> java.util.Set.of("plant|pcu_chart_view"));
        assertEquals(NOW, ledger.lostSince(java.util.List.of(T, "plant|pcu_chart_view"), null, 0), "its own table");
        assertEquals(NOW + 5, ledger.lostSince(U, null, 0), "another: only the name no configuration runs with");
        ledger.namesInUse(() -> {
            throw new IllegalStateException("not known now");
        });
        assertEquals(NOW, ledger.lostSince(U, null, 0), "unknown: every name, erring safe");
    }
}
