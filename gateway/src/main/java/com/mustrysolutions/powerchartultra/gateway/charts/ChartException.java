package com.mustrysolutions.powerchartultra.gateway.charts;

/** A chart action that was refused or failed, with a code the component shows a message for. */
public class ChartException extends Exception {

    public enum Code { FORBIDDEN, INVALID, CONFLICT, NOT_FOUND, REMOVED, NO_ACCESS, STORAGE, NOT_CONFIGURED, STALE, TIMEOUT,
        /** Refused until the user confirms it again, knowing why (a delete while opens were lost). */
        UNCONFIRMED }

    private final Code code;

    public ChartException(Code code, String message) {
        super(message);
        this.code = code;
    }

    public ChartException(Code code, String message, Throwable cause) {
        super(message, cause);
        this.code = code;
    }

    public Code code() {
        return code;
    }

    public String key() {
        return switch (code) {
            case FORBIDDEN -> "forbidden";
            case INVALID -> "invalid";
            case CONFLICT -> "conflict";
            case NOT_FOUND -> "notFound";
            case REMOVED -> "removed";
            case NO_ACCESS -> "noAccess";
            case STORAGE -> "storage";
            case NOT_CONFIGURED -> "notConfigured";
            case STALE -> "stale";
            case TIMEOUT -> "timeout";
            case UNCONFIRMED -> "unconfirmed";
        };
    }
}
