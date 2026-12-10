package com.mustrysolutions.powerchartultra.gateway.charts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Viewers are kept as keyed codes, the key in a file of the gateway's own, made once. */
class KeyedHashTest {

    @TempDir
    Path dir;

    @Test
    void theKeyIsMadeOnceAndKeptSoCodesStayTheSame() throws Exception {
        Path file = dir.resolve("local").resolve("module").resolve("viewer-key");
        String first = KeyedHash.fromFile(file).of("user", "default", "bob");
        assertTrue(Files.exists(file));
        assertEquals(first, KeyedHash.fromFile(file).of("user", "default", "bob"), "the same key read again");
        assertNotEquals(first, KeyedHash.fromFile(file).of("user", "default", "alice"));
        assertNotEquals(first, ChartStore.key("user", "default", "bob"), "not a plain hash of who");
        // Lost: another key, so the people counted start again.
        Files.delete(file);
        assertNotEquals(first, KeyedHash.fromFile(file).of("user", "default", "bob"));
    }

    @Test
    void aKeyThatCannotBeReadLeavesOneForThisRun() throws Exception {
        Path file = dir.resolve("viewer-key");
        Files.writeString(file, "not hex");
        KeyedHash k = KeyedHash.fromFile(file);
        assertEquals(k.of("a"), k.of("a"));
        assertEquals("not hex", Files.readString(file), "the file is left as it is");
    }

    @Test
    void theKeyFileIsMadeReadableByTheGatewayAloneFromTheStart() throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(dir.getFileSystem().supportedFileAttributeViews().contains("posix"));
        Path file = dir.resolve("viewer-key");
        KeyedHash.fromFile(file);
        assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(file)));
    }

    @Test
    void anEmptyKeyFileIsWrittenAgain() throws Exception {
        Path file = dir.resolve("viewer-key");
        Files.createFile(file);
        String code = KeyedHash.fromFile(file).of("a");
        assertTrue(Files.size(file) > 0);
        assertEquals(code, KeyedHash.fromFile(file).of("a"), "kept");
    }

    @Test
    void partsNeverRunTogether() {
        KeyedHash k = new KeyedHash(new byte[16]);
        assertNotEquals(k.of("ab", "c"), k.of("a", "bc"));
    }
}
