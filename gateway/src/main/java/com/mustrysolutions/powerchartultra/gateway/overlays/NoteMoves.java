package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;

/**
 * The moves of notes on the gateway, over every chart, session and configuration: one move of a
 * note at a time ({@link #enter}), the replacement each move stored, recorded against the note it
 * moves and where it moved it to ({@link #accepted}), and the notes a move or a removal on this
 * gateway took away ({@link #gone}), each kept for {@link #RETRY_WINDOW_MS}. A historian may not list
 * a note it has just been handed, nor stop listing one it was just told to remove (the Core
 * historian stores through store and forward), so these records, not the historian's list, say
 * what a move made: a move asked again soon after, from any session, takes the replacement it
 * stored before by its id instead of storing another, and a move of a note already taken away is
 * refused as gone. A note the historian keeps at the same place with the same text is never taken
 * for a replacement: only one this gateway recorded is.
 *
 * <p>A note is known by its storage identity: its tag's path with the tag provider (lower case, as
 * {@code TagAccess.key}) and its id ({@link #key}). That is the same whichever configuration a chart
 * reads it under, with or without named historians, and needs no tag read, so moves of one note are
 * serialized over every configuration.
 */
final class NoteMoves {

    /** The moves of the whole gateway. */
    static final NoteMoves GATEWAY = new NoteMoves(System::currentTimeMillis);

    /**
     * How long a replacement, and a note taken away, are kept for a move asked again: well past the
     * Core historian's store and forward, which hands a note on within seconds.
     */
    static final long RETRY_WINDOW_MS = 5 * 60_000;

    /** Most replacements, and most notes taken away, kept; past it the oldest go first. */
    static final int MAX_KEPT = 10_000;

    /** A replacement stored for a move of a note: its id, and when it was recorded. */
    record Accepted(String id, long at) {}

    private final LongSupplier clock;
    /** The moves under way, by note, with how many wait for each. */
    private final Map<String, Held> held = new HashMap<>();
    /** The replacements stored, by note and where it was moved to, the oldest first. */
    private final LinkedHashMap<String, Accepted> accepted = new LinkedHashMap<>();
    /** The notes taken away (moved or removed), by note, with when, the oldest first. */
    private final LinkedHashMap<String, Long> gone = new LinkedHashMap<>();

    NoteMoves(LongSupplier clock) {
        this.clock = clock;
    }

    private static final class Held {
        final Semaphore one = new Semaphore(1, true);
        int users;
    }

    /** A note's storage identity: the note {@code id} on the tag {@code tagKey} ({@code TagAccess.key}). */
    static String key(String tagKey, String id) {
        return tagKey + "\n" + id.trim().toLowerCase(Locale.ROOT);
    }

    /** Where a move takes a note: its times, its type and its text. */
    private static String move(String key, long time, Long end, String type, String text) {
        return key + "\n" + time + "\n" + end + "\n" + type.toLowerCase(Locale.ROOT) + "\n" + text;
    }

    /**
     * Waits until no other move of this note is under way, at most until {@code deadline} (past it
     * {@link HistoryService.TimedOut}); closing it lets the next one go.
     */
    AutoCloseable enter(String key, long deadline) throws Exception {
        Held h;
        synchronized (held) {
            h = held.computeIfAbsent(key, k -> new Held());
            h.users++;
        }
        boolean in = false;
        try {
            long wait = deadline == Long.MAX_VALUE ? Long.MAX_VALUE : deadline - clock.getAsLong();
            in = wait > 0 && h.one.tryAcquire(wait, TimeUnit.MILLISECONDS);
            if (!in) {
                throw new HistoryService.TimedOut();
            }
        } finally {
            if (!in) {
                leave(key, h);
            }
        }
        Held mine = h;
        return () -> {
            mine.one.release();
            leave(key, mine);
        };
    }

    private void leave(String key, Held h) {
        synchronized (held) {
            if (--h.users == 0) {
                held.remove(key);
            }
        }
    }

    /**
     * The replacement a move of this note to these times, with this type and text, stored within the
     * window, else null.
     */
    synchronized Accepted accepted(String key, long time, Long end, String type, String text) {
        expire();
        return accepted.get(move(key, time, end, type, text));
    }

    /** A replacement stored for a move of this note to these times, with this type and text. */
    synchronized void accept(String key, String id, long time, Long end, String type, String text) {
        String m = move(key, time, end, type, text);
        accepted.remove(m);
        accepted.put(m, new Accepted(id, clock.getAsLong()));
        expire();
    }

    /** Whether a move or a removal on this gateway took this note away within the window. */
    synchronized boolean gone(String key) {
        expire();
        return gone.containsKey(key);
    }

    /**
     * The note {@code id} (its storage identity {@code key}) taken away by a move or a removal: a move
     * of it is refused as gone from now on, and no move asked again takes it as its replacement.
     */
    synchronized void removed(String key, String id) {
        gone.remove(key);
        gone.put(key, clock.getAsLong());
        String lower = id.trim().toLowerCase(Locale.ROOT);
        accepted.values().removeIf(a -> a.id().toLowerCase(Locale.ROOT).equals(lower));
        expire();
    }

    private void expire() {
        long now = clock.getAsLong();
        Iterator<Accepted> it = accepted.values().iterator();
        while (it.hasNext() && (now - it.next().at() > RETRY_WINDOW_MS || accepted.size() > MAX_KEPT)) {
            it.remove();
        }
        Iterator<Long> g = gone.values().iterator();
        while (g.hasNext() && (now - g.next() > RETRY_WINDOW_MS || gone.size() > MAX_KEPT)) {
            g.remove();
        }
    }

    /** How many moves are under way or waiting (tests). */
    int underWay() {
        synchronized (held) {
            return held.size();
        }
    }
}
