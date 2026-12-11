package com.mustrysolutions.powerchartultra.gateway.charts;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.AclEntry;
import java.nio.file.attribute.AclEntryPermission;
import java.nio.file.attribute.AclEntryType;
import java.nio.file.attribute.AclFileAttributeView;
import java.nio.file.attribute.PosixFilePermission;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.EnumSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Set;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * An HMAC-SHA-256 of text under a secret key: the same parts give the same code under one key, and
 * without the key a code cannot be traced back to them by trying likely names. Pure but for
 * {@link #fromFile}.
 *
 * <p>A chart's viewers are kept as such codes ({@link ChartViews#viewerOf}), under a key made once at
 * random and kept in a file of the gateway's own, never in the chart database ({@link #fromFile}): one
 * who reads the chart database cannot tell who opened a chart. A key that is lost (the file removed,
 * another gateway) only makes the people counted from then on new people; the opens stay.
 */
public final class KeyedHash {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /** Bytes of a key. */
    static final int KEY_BYTES = 32;

    private final byte[] key;

    KeyedHash(byte[] key) {
        if (key.length < 16) {
            throw new IllegalArgumentException("A key has at least 16 bytes.");
        }
        this.key = key.clone();
    }

    /** A key made at random now, kept by nothing: its codes hold for as long as it is used. */
    public static KeyedHash random() {
        byte[] k = new byte[KEY_BYTES];
        new SecureRandom().nextBytes(k);
        return new KeyedHash(k);
    }

    /**
     * The key kept in {@code file} (hex text), made at random and written there when there is none,
     * the file readable by the gateway's own user only: with POSIX permissions {@code rw-------} from the
     * moment it exists, else (Windows) an access list of its owner's entry alone, set before the key is
     * written ({@link #ownerOnly}); where neither can be set, that is logged at warn. A file there already
     * (kept from before, empty or not) is made so first, before it is read or written again ({@link #tighten}),
     * logged at warn when it had to be or could not be. A file whose
     * text is no key is replaced by a new one, logged once at warn, as an empty one is written. A file
     * that cannot be read or written leaves a key made at random for this run, logged once: the people
     * counted then start again at the next start, the opens do not.
     */
    public static KeyedHash fromFile(Path file) {
        try {
            return new KeyedHash(readOrMake(file));
        } catch (IOException | RuntimeException e) {
            log.warnf("The key that keeps chart viewers anonymous could not be read or kept in %s (%s): a new one is "
                + "used until the gateway restarts, so the people counted start again then.", file, e.toString());
            return random();
        }
    }

    private static byte[] readOrMake(Path file) throws IOException {
        if (Files.exists(file)) {
            // (One kept from before, or by hand: readable by the gateway's own user only before it is used.)
            switch (tighten(file)) {
                case TIGHTENED -> log.warnf("The key that keeps chart viewers anonymous in %s could be read by others "
                    + "than the gateway's own user: it is now readable by that user only.", file);
                case OPEN -> log.warnf("The key that keeps chart viewers anonymous in %s could not be made readable "
                    + "by the gateway's own user only. Limit who may read it by hand.", file);
                case OWNER_ONLY -> {
                }
            }
        }
        if (Files.exists(file) && Files.size(file) > 0) {
            try {
                return read(file);
            } catch (Unreadable e) {
                // (Not a key: replaced by a new one, as an empty file is; the people counted start again.)
                log.warnf("The key that keeps chart viewers anonymous in %s could not be read (%s): a new one "
                    + "replaces it, so the people counted start again.", file, e.getMessage());
                return write(file, newKey());
            }
        }
        Files.createDirectories(file.getParent());
        byte[] k = newKey();
        try {
            if (!createOwnerOnly(file)) {
                log.warnf("The key that keeps chart viewers anonymous in %s could not be made readable by the "
                    + "gateway's own user only: its file system has neither POSIX permissions nor an access list "
                    + "that could be set. Limit who may read it by hand.", file);
            }
        } catch (FileAlreadyExistsException e) {
            if (Files.size(file) > 0) {
                // (Made meanwhile: that one is the key.)
                return read(file);
            }
            // (Made by a start that stopped before it wrote the key: written now.)
        }
        write(file, k);
        // (A fresh install is quiet.)
        log.debugf("Made the key that keeps chart viewers anonymous, in %s.", file);
        return k;
    }

    /**
     * Makes {@code file}, readable by the gateway's own user alone from the moment it exists: POSIX
     * permissions 600 where the file system has them, else an access list of its owner alone
     * ({@link #ownerOnly}). False when neither could be set (the file is made all the same). Throws
     * {@link java.nio.file.FileAlreadyExistsException} when it exists.
     */
    static boolean createOwnerOnly(Path file) throws IOException {
        if (file.getFileSystem().supportedFileAttributeViews().contains("posix")) {
            Files.createFile(file, PosixFilePermissions.asFileAttribute(PosixFilePermissions.fromString("rw-------")));
            return true;
        }
        Files.createFile(file);
        AclFileAttributeView acl = Files.getFileAttributeView(file, AclFileAttributeView.class);
        return acl != null && ownerOnly(acl);
    }

    /** What {@link #tighten} found and did. */
    enum Access {
        /** Readable by its owner alone already. */
        OWNER_ONLY,
        /** Readable by others too, now by its owner alone. */
        TIGHTENED,
        /** Readable by others, or not known, and could not be made its owner's alone. */
        OPEN
    }

    /**
     * An existing {@code file} made readable by the gateway's own user alone where it is not: POSIX
     * permissions 600 (no more than read and write for its owner) where the file system has them, else an
     * access list of its owner alone ({@link #ownerOnly}). What it found and did, never thrown.
     */
    static Access tighten(Path file) {
        try {
            if (file.getFileSystem().supportedFileAttributeViews().contains("posix")) {
                Set<PosixFilePermission> now = Files.getPosixFilePermissions(file);
                Set<PosixFilePermission> own = PosixFilePermissions.fromString("rw-------");
                if (own.containsAll(now)) {
                    return Access.OWNER_ONLY;
                }
                Files.setPosixFilePermissions(file, own);
                return Access.TIGHTENED;
            }
            AclFileAttributeView acl = Files.getFileAttributeView(file, AclFileAttributeView.class);
            if (acl == null) {
                return Access.OPEN;
            }
            List<AclEntry> entries = acl.getAcl();
            if (entries.stream().allMatch(e -> e.type() != AclEntryType.ALLOW || owns(acl, e))) {
                return Access.OWNER_ONLY;
            }
            return ownerOnly(acl) ? Access.TIGHTENED : Access.OPEN;
        } catch (IOException | RuntimeException e) {
            return Access.OPEN;
        }
    }

    private static boolean owns(AclFileAttributeView acl, AclEntry e) {
        try {
            return e.principal().equals(acl.getOwner());
        } catch (IOException | RuntimeException x) {
            return false;
        }
    }

    /**
     * The access list of the file set to its owner's entry alone, full control, nothing inherited or
     * passed on (the entries of the folder it is in no longer apply to it). False when it cannot be set.
     */
    static boolean ownerOnly(AclFileAttributeView acl) {
        try {
            AclEntry owner = AclEntry.newBuilder().setType(AclEntryType.ALLOW).setPrincipal(acl.getOwner())
                .setPermissions(EnumSet.allOf(AclEntryPermission.class)).build();
            acl.setAcl(List.of(owner));
            return true;
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    private static byte[] newKey() {
        byte[] k = new byte[KEY_BYTES];
        new SecureRandom().nextBytes(k);
        return k;
    }

    private static byte[] write(Path file, byte[] k) throws IOException {
        Files.writeString(file, HexFormat.of().formatHex(k), StandardCharsets.US_ASCII, StandardOpenOption.WRITE,
            StandardOpenOption.TRUNCATE_EXISTING);
        return k;
    }

    /** A key file whose text is no key (not hex, or too short). */
    private static final class Unreadable extends IOException {
        Unreadable(String why) {
            super(why);
        }
    }

    private static byte[] read(Path file) throws IOException {
        String text;
        try {
            text = Files.readString(file, StandardCharsets.US_ASCII);
        } catch (java.nio.charset.MalformedInputException e) {
            throw new Unreadable("it holds text that is no key");
        }
        byte[] k;
        try {
            k = HexFormat.of().parseHex(text.strip());
        } catch (IllegalArgumentException e) {
            throw new Unreadable("it holds text that is no key");
        }
        if (k.length < 16) {
            throw new Unreadable("the key in it is too short");
        }
        return k;
    }

    /** The code of these parts, in hex, each part's length before it (so ("ab", "c") and ("a", "bc") never meet). */
    public String of(String... parts) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(key, "HmacSHA256"));
            for (String part : parts) {
                byte[] b = (part == null ? "" : part).getBytes(StandardCharsets.UTF_8);
                mac.update(ByteBuffer.allocate(4).putInt(b.length).array());
                mac.update(b);
            }
            return HexFormat.of().formatHex(mac.doFinal());
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }
}
