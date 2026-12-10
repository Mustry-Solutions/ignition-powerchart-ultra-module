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
    void aKeyFileThatIsNoKeyIsReplacedByANewOne() throws Exception {
        Path file = dir.resolve("viewer-key");
        Files.writeString(file, "not hex");
        String code = KeyedHash.fromFile(file).of("a");
        assertNotEquals("not hex", Files.readString(file), "replaced");
        assertEquals(code, KeyedHash.fromFile(file).of("a"), "and kept from then on");
        // Too short a key the same way.
        Files.writeString(file, "abcd");
        String other = KeyedHash.fromFile(file).of("a");
        assertEquals(KeyedHash.KEY_BYTES * 2, Files.readString(file).length());
        assertEquals(other, KeyedHash.fromFile(file).of("a"));
    }

    @Test
    void aKeyFileThatCannotBeReadLeavesOneForThisRun() throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(dir.getFileSystem().supportedFileAttributeViews().contains("posix"));
        Path file = dir.resolve("viewer-key");
        Files.writeString(file, "00".repeat(KeyedHash.KEY_BYTES));
        Files.setPosixFilePermissions(file, java.nio.file.attribute.PosixFilePermissions.fromString("---------"));
        org.junit.jupiter.api.Assumptions.assumeFalse(Files.isReadable(file), "run as a user who reads every file");
        KeyedHash k = KeyedHash.fromFile(file);
        assertEquals(k.of("a"), k.of("a"));
        Files.setPosixFilePermissions(file, java.nio.file.attribute.PosixFilePermissions.fromString("rw-------"));
        assertEquals("00".repeat(KeyedHash.KEY_BYTES), Files.readString(file), "the file is left as it is");
    }

    @Test
    void theKeyFileIsMadeReadableByTheGatewayAloneFromTheStart() throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(dir.getFileSystem().supportedFileAttributeViews().contains("posix"));
        Path file = dir.resolve("viewer-key");
        KeyedHash.fromFile(file);
        assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(file)));
    }

    /** A key file kept from before that others could read is the gateway's own alone before it is used. */
    @Test
    void aKeyFileOthersCouldReadIsMadeTheGatewaysAloneBeforeItIsUsed() throws Exception {
        org.junit.jupiter.api.Assumptions.assumeTrue(dir.getFileSystem().supportedFileAttributeViews().contains("posix"));
        Path file = dir.resolve("viewer-key");
        Files.writeString(file, "11".repeat(KeyedHash.KEY_BYTES));
        Files.setPosixFilePermissions(file, java.nio.file.attribute.PosixFilePermissions.fromString("rw-r--r--"));
        String code = KeyedHash.fromFile(file).of("a");
        assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(Files.getPosixFilePermissions(file)));
        assertEquals(new KeyedHash(new byte[] {
            0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11,
            0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11}).of("a"),
            code, "the key it held kept");
        assertEquals(KeyedHash.Access.OWNER_ONLY, KeyedHash.tighten(file), "and nothing to do the next time");
        // An empty one and one that is no key alike, before either is written again.
        for (String text : new String[] {"", "not hex"}) {
            Files.writeString(file, text);
            Files.setPosixFilePermissions(file, java.nio.file.attribute.PosixFilePermissions.fromString("rw-rw-rw-"));
            KeyedHash.fromFile(file);
            assertEquals("rw-------", java.nio.file.attribute.PosixFilePermissions.toString(
                Files.getPosixFilePermissions(file)), "'" + text + "'");
            assertEquals(KeyedHash.KEY_BYTES * 2, Files.readString(file).length());
        }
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

    @Test
    void whereTheFileSystemHasAccessListsOnlyTheOwnerIsListed() {
        java.nio.file.attribute.UserPrincipal owner = () -> "gateway";
        java.util.List<java.util.List<java.nio.file.attribute.AclEntry>> set = new java.util.ArrayList<>();
        java.nio.file.attribute.AclFileAttributeView acl = new java.nio.file.attribute.AclFileAttributeView() {
            @Override
            public String name() {
                return "acl";
            }

            @Override
            public java.nio.file.attribute.UserPrincipal getOwner() {
                return owner;
            }

            @Override
            public void setOwner(java.nio.file.attribute.UserPrincipal o) {
            }

            @Override
            public java.util.List<java.nio.file.attribute.AclEntry> getAcl() {
                return java.util.List.of();
            }

            @Override
            public void setAcl(java.util.List<java.nio.file.attribute.AclEntry> entries) {
                set.add(entries);
            }
        };
        assertTrue(KeyedHash.ownerOnly(acl));
        assertEquals(1, set.size());
        java.nio.file.attribute.AclEntry only = set.get(0).get(0);
        assertEquals(1, set.get(0).size(), "the owner alone: nothing inherited from the folder");
        assertEquals(owner, only.principal());
        assertEquals(java.nio.file.attribute.AclEntryType.ALLOW, only.type());
        assertTrue(only.flags().isEmpty(), "passed on to nothing");
        assertEquals(java.util.EnumSet.allOf(java.nio.file.attribute.AclEntryPermission.class), only.permissions());
    }
}
