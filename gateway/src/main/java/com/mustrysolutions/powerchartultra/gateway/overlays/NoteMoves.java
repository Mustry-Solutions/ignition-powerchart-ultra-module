package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;

/**
 * The moves of notes on the gateway, over every chart and session: one move of a note at a time
 * ({@link #enter}), and the replacement each move stored, kept for {@link #RETRY_WINDOW_MS}
 * ({@link #accepted}). A historian may not list a note it has just been handed (the Core historian
 * stores through store and forward), so a move asked again soon after, from any session, takes the
 * replacement stored before by its id instead of storing another.
 *
 * <p>A move is known by the note it moves: the historian its tag was allowed on, the tag and the
 * note's id. That note is one record in its historian whichever configuration a chart reads it
 * under, so moves of it are serialized over every configuration.
 */
final class NoteMoves {

    /** The moves of the whole gateway. */
    static final NoteMoves GATEWAY = new NoteMoves(System::currentTimeMillis);

    /**
     * How long a replacement is kept for a move asked again: well past the Core historian's store
     * and forward, which hands a note on within seconds.
     */
    static final long RETRY_WINDOW_MS = 5 * 60_000;

    /** Most replacements kept; past it the oldest go first. */
    static final int MAX_KEPT = 10_000;

    /** A replacement stored for a move of a note: its id, and where and what it is. */
    record Accepted(String id, long time, Long end, String type, String text, long at) {
        boolean sameMove(long time, Long end, String type, String text) {
            return this.time == time && Objects.equals(this.end, end) && this.type.equalsIgnoreCase(type)
                && this.text.equals(text);
        }
    }

    private final LongSupplier clock;
    /** The moves under way, by note, with how many wait for each. */
    private final Map<String, Held> held = new HashMap<>();
    /** The replacements stored, by note, the oldest first. */
    private final LinkedHashMap<String, Accepted> accepted = new LinkedHashMap<>();

    NoteMoves(LongSupplier clock) {
        this.clock = clock;
    }

    private static final class Held {
        final Semaphore one = new Semaphore(1, true);
        int users;
    }

    /** The key of a move of the note {@code id} on the tag {@code tagKey}, as allowed on {@code historian}. */
    static String key(String historian, String tagKey, String id) {
        return (historian == null ? "" : historian) + "\n" + tagKey + "\n" + id;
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

    /** The replacement a move of this note stored within the window for the same move, else null. */
    synchronized Accepted accepted(String key, long time, Long end, String type, String text) {
        expire();
        Accepted a = accepted.get(key);
        return a != null && a.sameMove(time, end, type, text) ? a : null;
    }

    /** A replacement stored (or found) for a move of this note. */
    synchronized void accept(String key, String id, long time, Long end, String type, String text) {
        accepted.remove(key);
        accepted.put(key, new Accepted(id, time, end, type, text, clock.getAsLong()));
        expire();
        while (accepted.size() > MAX_KEPT) {
            Iterator<String> oldest = accepted.keySet().iterator();
            oldest.next();
            oldest.remove();
        }
    }

    /** A note removed: no move asked again takes it as its replacement any more. */
    synchronized void removed(String id) {
        accepted.values().removeIf(a -> a.id().equals(id));
    }

    private void expire() {
        long now = clock.getAsLong();
        Iterator<Accepted> it = accepted.values().iterator();
        while (it.hasNext()) {
            if (now - it.next().at() <= RETRY_WINDOW_MS) {
                break;
            }
            it.remove();
        }
    }

    /** How many moves are under way or waiting (tests). */
    int underWay() {
        synchronized (held) {
            return held.size();
        }
    }
}
