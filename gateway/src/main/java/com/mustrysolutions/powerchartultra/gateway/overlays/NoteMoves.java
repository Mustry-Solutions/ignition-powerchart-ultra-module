package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;

/**
 * The changes of notes on the gateway, over every chart, session and configuration: one change or
 * removal of a note at a time ({@link #enter}: a text edit, a move and a removal alike), the
 * replacement each move stored, recorded against the note it moves, the time it moved it from and
 * where it moved it to ({@link #accepted}), and the notes a move or a removal on this gateway took
 * away ({@link #gone}), each kept for {@link #RETRY_WINDOW_MS}. A historian may not list a note it
 * has just been handed, nor stop listing one it was just told to remove (the Core historian stores
 * through store and forward), so these records, not the historian's list, say what a move made: a
 * move asked again soon after, from any session, takes the replacement it stored before by its id
 * instead of storing another (also once the historian no longer lists the note it moved), and a
 * change or removal of a note already taken away is refused as gone. A note the historian keeps at
 * the same place with the same text is never taken for a replacement: only one this gateway
 * recorded is.
 *
 * <p>A replacement and the note it replaces are one another's protection: a change or removal of a
 * note takes the turn of that note and, when it is a recorded replacement, of its original, and a
 * move asked again takes the turn of its recorded replacement too ({@link #enter}, every turn taken
 * in one order, so two changes never wait for one another). So a replacement is never removed
 * while a move asked again removes its original, and that move reads its replacement again in its
 * turn before it removes the original.
 *
 * <p>A note is known by its storage identity: its tag's path with the tag provider (lower case, as
 * {@code TagAccess.key}) and its id ({@link #key}). That is the same whichever configuration a chart
 * reads it under, with or without named historians, and needs no tag read, so moves of one note are
 * serialized over every configuration.
 * The lock, the records and the retries are this class's and {@link HistorianNotes}'s; reading
 * notes ({@link NoteReads}) takes no part in them.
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

    /**
     * A replacement stored for a move of a note: its id and type, when it was recorded, and the
     * storage identities of the note it replaces ({@code original}) and of itself ({@code key}).
     */
    record Accepted(String id, String type, long at, String original, String key) {}

    private final LongSupplier clock;
    /** The changes under way, by note, with how many wait for each. */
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

    /** The storage identity of the note {@code id} on the same tag as the note {@code key}. */
    static String sameTag(String key, String id) {
        return key(key.substring(0, key.lastIndexOf('\n')), id);
    }

    /**
     * A move of a note: the time it is stored at ({@code from}), and where it takes it, its times and
     * its text (its type is the note's own, so one note's moves to the same place have the same).
     */
    private static String move(String key, long from, long time, Long end, String text) {
        return key + "\n" + from + "\n" + time + "\n" + end + "\n" + text;
    }

    /**
     * Waits until no other change or removal of this note is under way, nor of its original when it
     * is a recorded replacement, nor of {@code also} (a move asked again: its recorded replacement,
     * null for none; asked again once all are taken, since a record may change while it waits), at
     * most until {@code deadline} (past it {@link HistoryService.TimedOut}). The turns are taken in
     * one order, so two changes never wait for one another; closing it lets the next ones go.
     */
    AutoCloseable enter(String key, Supplier<String> also, long deadline) throws Exception {
        for (;;) {
            Set<String> want = turnsOf(key, also.get());
            AutoCloseable in = enterAll(want, deadline);
            if (want.containsAll(turnsOf(key, also.get()))) {
                return in;
            }
            in.close();
        }
    }

    /** As above, for a change that is no move asked again. */
    AutoCloseable enter(String key, long deadline) throws Exception {
        return enter(key, () -> null, deadline);
    }

    /** The turns a change of the note {@code key} takes, in their one order. */
    private synchronized Set<String> turnsOf(String key, String also) {
        expire();
        Set<String> turns = new TreeSet<>();
        turns.add(key);
        String original = originalOf(key);
        if (original != null) {
            turns.add(original);
        }
        if (also != null) {
            turns.add(also);
        }
        return turns;
    }

    /** The note a recorded replacement {@code key} replaces, else null. */
    private String originalOf(String key) {
        for (Accepted a : accepted.values()) {
            if (a.key().equals(key)) {
                return a.original();
            }
        }
        return null;
    }

    private AutoCloseable enterAll(Set<String> keys, long deadline) throws Exception {
        List<AutoCloseable> in = new ArrayList<>();
        try {
            for (String k : keys) {
                in.add(enterOne(k, deadline));
            }
        } catch (Exception e) {
            closeAll(in);
            throw e;
        }
        return () -> closeAll(in);
    }

    private static void closeAll(List<AutoCloseable> in) throws Exception {
        for (int i = in.size() - 1; i >= 0; i--) {
            in.get(i).close();
        }
    }

    /** The turn of one note, at most until {@code deadline}. */
    private AutoCloseable enterOne(String key, long deadline) throws Exception {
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
     * The replacement a move of this note from {@code from} to these times, with this text, stored
     * within the window, else null.
     */
    synchronized Accepted accepted(String key, long from, long time, Long end, String text) {
        expire();
        return accepted.get(move(key, from, time, end, text));
    }

    /** A replacement {@code id} of {@code type} stored for a move of this note from {@code from} to these times, with this text. */
    synchronized void accept(String key, long from, String id, String type, long time, Long end, String text) {
        String m = move(key, from, time, end, text);
        accepted.remove(m);
        accepted.put(m, new Accepted(id, type, clock.getAsLong(), key, sameTag(key, id)));
        expire();
    }

    /** Whether a move or a removal on this gateway took this note away within the window. */
    synchronized boolean gone(String key) {
        expire();
        return gone.containsKey(key);
    }

    /**
     * The note {@code id} (its storage identity {@code key}) taken away by a move or a removal: a change
     * or removal of it is refused as gone from now on, and no move asked again takes it as its replacement.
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

    /** How many notes have a change under way or waiting (tests). */
    int underWay() {
        synchronized (held) {
            return held.size();
        }
    }
}
