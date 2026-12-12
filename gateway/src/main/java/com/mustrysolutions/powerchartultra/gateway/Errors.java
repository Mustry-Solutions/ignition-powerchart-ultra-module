package com.mustrysolutions.powerchartultra.gateway;

import java.security.SecureRandom;

import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.util.LoggerEx;

/**
 * Failures as the browser is told of them. A message written here for the person at the chart
 * ({@link Told}, {@link Refused} and the chart refusals of its own) goes out as it is; the text of any other exception
 * (a database's, a historian's: it can name hosts and tables) stays in the gateway log, and the
 * browser gets a plain message with a short reference to the log entry ({@link #logged}).
 */
public final class Errors {

    private static final SecureRandom RANDOM = new SecureRandom();

    private Errors() {
    }

    /** A failure whose message is the module's own, written for the person at the chart. */
    public static class Told extends RuntimeException {
        public Told(String message) {
            super(message);
        }
    }

    /**
     * A request the module refuses as not valid (a range, a number of pens, a period, a note's
     * text), said as it is. Only these go out with their own message: an
     * {@link IllegalArgumentException} from platform code is logged under a reference instead.
     */
    public static class Invalid extends Told {
        public Invalid(String message) {
            super(message);
        }
    }

    /**
     * A refusal of the module's own on security grounds (a tag outside the roots, a historian not
     * allowed, security levels or a configuration that changed while a request read): said as it
     * is, as {@code forbidden}. It is a {@link SecurityException} so that whatever stops a read on
     * one stops it on the other, but only these go out with their own message: a
     * {@link SecurityException} from platform code is logged under a reference instead.
     */
    public static class Refused extends SecurityException {
        public Refused(String message) {
            super(message);
        }
    }

    /**
     * A refusal because a tag's provider could not answer what decides the read (a remote provider
     * down, say): whether the session may read the tag ({@code TagAccess.undecided}), or which
     * historian keeps its history ({@code TagAccess.historianUndecided}). Told as any {@link Refused}, and
     * apart from one only where a moment's outage need not stop what goes on without it.
     */
    public static final class Undecided extends Refused {
        public Undecided(String message) {
            super(message);
        }
    }

    /** The exception's message, or its kind when it has none (for the gateway log, or a message of the module's own). */
    public static String messageOf(Throwable e) {
        return e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage();
    }

    /** An item's error as the browser reads it (a pen, a tag): {@code {error, message}}. */
    public static JsonObject error(String code, String message) {
        JsonObject e = new JsonObject();
        e.addProperty("error", code);
        e.addProperty("message", message == null ? "" : message);
        return e;
    }

    /**
     * Logs the failure in full under a short reference and gives the message the browser gets
     * instead of the exception's own: what failed, and the reference.
     */
    public static String logged(LoggerEx log, String what, Throwable e) {
        String ref = reference();
        log.warn(what + " (reference " + ref + "): " + messageOf(e), e);
        return what + ". The gateway log has the details (reference " + ref + ").";
    }

    /**
     * Logs a failure whose message may go out as it is (a refusal of the module's own) under a short
     * reference, and gives that reference, for an answer that says both.
     */
    public static String noted(LoggerEx log, String what, Throwable e) {
        String ref = reference();
        log.warnf("%s (reference %s): %s", what, ref, messageOf(e));
        return ref;
    }

    /** Eight letters and digits, enough to find one entry in the gateway log. */
    static String reference() {
        String chars = "abcdefghijkmnpqrstuvwxyz23456789";
        StringBuilder b = new StringBuilder(8);
        for (int i = 0; i < 8; i++) {
            b.append(chars.charAt(RANDOM.nextInt(chars.length())));
        }
        return b.toString();
    }
}
