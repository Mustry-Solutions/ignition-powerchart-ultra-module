package com.mustrysolutions.powerchartultra.gateway.overlays;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.Date;
import java.util.HashSet;
import java.util.List;
import java.util.PriorityQueue;
import java.util.Set;

import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonNull;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.common.sqltags.history.annotations.Annotation;
import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

import com.mustrysolutions.powerchartultra.gateway.history.HistoryService;
import com.mustrysolutions.powerchartultra.gateway.tags.PathRules.TagRef;

/**
 * The read side of the notes: which windows of a tag's annotations are read, newest first, and
 * which of the notes they hand over make up the answer ({@link #query}). It reads through
 * {@link Windows} only and writes nothing; what may be written, and how, is {@link HistorianNotes}'s.
 */
final class NoteReads {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Notes");

    /** Most notes returned for one read; older ones in the range are dropped first. */
    static final int MAX_NOTES = 1000;

    /**
     * One read of a tag's annotations over [from, to], in its place on the query threads: a
     * historian holding too many reads throws {@link HistoryService.Busy}.
     */
    @FunctionalInterface
    interface Windows {
        List<Annotation> read(TagRef tag, long from, long to);
    }

    /**
     * The text of one answer's notes at most, in UTF-8 bytes ({@link #size}): each note's text as it
     * goes out (at most {@link HistorianNotes#MAX_TEXT} characters, {@link #shownText}) and its
     * type. Past it the newest notes are kept, the answer {@code truncated}.
     */
    static final long MAX_ANSWER_TEXT = 2L * 1024 * 1024;

    private final Windows windows;
    private final long deadline;
    private final long maxText;

    /** Reads through {@code windows}, none started past {@code deadline}. */
    NoteReads(Windows windows, long deadline) {
        this(windows, deadline, MAX_ANSWER_TEXT);
    }

    /** With a text budget of its own (tests): {@code maxText} per answer. */
    NoteReads(Windows windows, long deadline, long maxText) {
        this.windows = windows;
        this.deadline = deadline;
        this.maxText = maxText;
    }

    /** A note found, until the answer is put together: {@code seq} keeps the order it was read in. */
    private record Found(long time, long seq, TagRef tag, Annotation note, long end) {}

    /** Older first, and of one time the one read first: the first to go once there are too many. */
    private static final Comparator<Found> OLDEST_FIRST = Comparator.comparingLong(Found::time)
        .thenComparingLong(Found::seq);

    /**
     * Most notes the historians hand over for one read, over every tag and window: the platform
     * gives each window's notes as a whole list, so this bounds what one read holds. Past it the
     * read stops, the answer {@code truncated}.
     */
    static final int READ_BUDGET = 50 * MAX_NOTES;

    /**
     * The first window of a tag's notes, read back from the range's end: a day, or the whole range
     * when it is shorter (a live chart's range is one read per tag).
     */
    static final long FIRST_WINDOW_MS = 86_400_000L;

    /** The shortest window a tag's notes are read in, however many one holds. */
    static final long MIN_WINDOW_MS = 1_000L;

    /**
     * The next window's length after one of {@code length} gave {@code read} notes: longer while
     * they are few, shorter once they are many, so that each holds about as many as are kept.
     */
    static long nextWindow(long length, int read) {
        if (read > MAX_NOTES) {
            return Math.max(MIN_WINDOW_MS, length / 2);
        }
        if (read < MAX_NOTES / 10) {
            return length > Long.MAX_VALUE / 4 ? Long.MAX_VALUE / 2 : length * 4;
        }
        return read < MAX_NOTES / 4 && length <= Long.MAX_VALUE / 2 ? length * 2 : length;
    }

    /** What identifies one note in two windows: its storage id, else all it holds. */
    private static String key(Annotation a, long t, long e) {
        if (a.hasStorageId()) {
            return a.getStorageId().toString();
        }
        return t + "|" + e + "|" + a.getType() + "|" + a.getData();
    }

    /** The newest notes, at most {@code cap}: {@code n} offered, false when one went for it. */
    private static boolean keep(PriorityQueue<Found> kept, Found n, int cap) {
        if (kept.size() < cap) {
            kept.add(n);
            return true;
        }
        if (!kept.isEmpty() && OLDEST_FIRST.compare(n, kept.peek()) > 0) {
            kept.poll();
            kept.add(n);
        }
        return false;
    }

    /**
     * The notes on the tags that touch [start, end]: a point note inside it, a range note that
     * overlaps it. Each tag is read on its own, so a note is always tied to the pen it belongs to.
     * A tag whose historian keeps no notes is reported in {@code failed}, the others still show.
     *
     * <p>The notes that touch the focus, [focusStart, focusEnd] (the range on screen, within the
     * range read; outside it or empty, the whole range), are read first and have the whole
     * allowance, {@link #MAX_NOTES}; the rest of the range, the margin, only fills what they leave.
     * So the notes on screen are never put out by the margin's.
     *
     * <p>The platform's annotation read has no paging and no limit (8.3.6): it hands over every
     * note of the range at once. So each tag is read in windows newest first, from the range's
     * end, each window as long as its notes allow ({@link #nextWindow}), a note seen in two windows
     * (a range note, or one on their edge) kept once. Only the newest notes the allowance holds over
     * every tag are kept; a tag's older windows are left unread once some are known to be left out
     * and none of them could be among the kept ones. The read stops once the historians handed over
     * {@link #READ_BUDGET} notes, and no window's read starts past the deadline. Each note's text
     * goes out at most {@link HistorianNotes#MAX_TEXT} characters long, marked {@code cut} when it
     * is longer; a note without a storage id has the id null. The notes kept go out the newest first
     * while their text stays within the answer's budget ({@link #MAX_ANSWER_TEXT}), the focus's
     * before the margin's, a margin note only once every note of the focus fits. {@code truncated}
     * says some of the range's notes are not in the answer.
     */
    public JsonObject query(List<TagRef> tags, long start, long end, long focusStart, long focusEnd) {
        long fs = Math.max(start, focusStart);
        long fe = Math.min(end, focusEnd);
        if (fs > fe) {
            fs = start;
            fe = end;
        }
        Reading reading = new Reading();
        PriorityQueue<Found> focus = reading.pass(tags, List.of(new long[] {fs, fe}), MAX_NOTES, null);
        List<long[]> margin = new ArrayList<>();
        if (fe < end) {
            margin.add(new long[] {fe, end});
        }
        if (start < fs) {
            margin.add(new long[] {start, fs});
        }
        PriorityQueue<Found> rest = margin.isEmpty() ? new PriorityQueue<>(OLDEST_FIRST)
            : reading.pass(tags, margin, MAX_NOTES - focus.size(), new long[] {fs, fe});
        // (Within the text budget, the focus's newest first, then the margin's only once the whole
        // focus fits: a margin note in the answer says the focus is in it whole.)
        List<Found> items = new ArrayList<>();
        long[] text = {0};
        boolean whole = withinText(focus, items, text) && withinText(rest, items, text);
        items.sort(OLDEST_FIRST);
        JsonArray out = new JsonArray();
        for (Found n : items) {
            out.add(json(n));
        }
        JsonObject result = new JsonObject();
        result.add("items", out);
        result.add("failed", reading.failed);
        result.addProperty("truncated", reading.truncated || !whole);
        return result;
    }

    /**
     * The notes of {@code found} added to {@code items}, the newest first, while their text
     * ({@link #size}) keeps {@code text[0]} within the budget; false once one did not fit (it and
     * every older one left out).
     */
    private boolean withinText(PriorityQueue<Found> found, List<Found> items, long[] text) {
        List<Found> newestFirst = new ArrayList<>(found);
        newestFirst.sort(OLDEST_FIRST.reversed());
        for (Found n : newestFirst) {
            long size = size(n.note());
            if (text[0] + size > maxText) {
                return false;
            }
            text[0] += size;
            items.add(n);
        }
        return true;
    }

    /** What a note's text and type count towards an answer's text budget: their UTF-8 bytes as they go out. */
    static long size(Annotation a) {
        return utf8(shownText(a.getData())) + utf8(a.getType());
    }

    private static long utf8(String s) {
        if (s == null) {
            return 0;
        }
        long n = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x80) {
                n += 1;
            } else if (c < 0x800) {
                n += 2;
            } else if (Character.isHighSurrogate(c) && i + 1 < s.length() && Character.isLowSurrogate(s.charAt(i + 1))) {
                n += 4;
                i++;
            } else {
                n += 3;
            }
        }
        return n;
    }

    /**
     * A note's text as an answer carries it: at most {@link HistorianNotes#MAX_TEXT} characters (the
     * most a chart writes), its first ones when longer, a character of two halves never split.
     */
    static String shownText(String text) {
        if (text == null) {
            return "";
        }
        if (text.length() <= HistorianNotes.MAX_TEXT) {
            return text;
        }
        int end = HistorianNotes.MAX_TEXT;
        if (Character.isHighSurrogate(text.charAt(end - 1))) {
            end--;
        }
        return text.substring(0, end);
    }

    /** One notes read over its passes: what the historians handed over, the tags that failed, whether some were left out. */
    private final class Reading {
        long seq;
        int read;
        boolean truncated;
        final JsonArray failed = new JsonArray();
        /** The tags reported failed: not read again. */
        final Set<TagRef> failing = new HashSet<>();

        /**
         * The newest notes of the tags, at most {@code cap} over all of them, that touch one of
         * {@code ranges} (each [from, to], the newest first) and not {@code skip} (the focus, read
         * in a pass of its own; null for none).
         */
        PriorityQueue<Found> pass(List<TagRef> tags, List<long[]> ranges, int cap, long[] skip) {
            PriorityQueue<Found> kept = new PriorityQueue<>(OLDEST_FIRST);
            tags:
            for (TagRef tag : tags) {
                if (failing.contains(tag)) {
                    continue;
                }
                if (read >= READ_BUDGET) {
                    truncated = true;
                    break;
                }
                PriorityQueue<Found> own = new PriorityQueue<>(OLDEST_FIRST);
                boolean cut = false;
                // (The keys of the notes in own: a note in two windows is kept once.)
                Set<String> seen = new HashSet<>();
                ranges:
                for (long[] range : ranges) {
                    long start = range[0];
                    long end = range[1];
                    long to = end;
                    long length = FIRST_WINDOW_MS;
                    while (true) {
                        if (pastDeadline()) {
                            throw new HistoryService.TimedOut();
                        }
                        long from = to - start <= length ? start : to - length;
                        long windowStart = from;
                        long windowEnd = to;
                        List<Annotation> found;
                        try {
                            found = windows.read(tag, windowStart, windowEnd);
                        } catch (HistoryService.Busy e) {
                            fail(tag, e.getMessage());
                            continue tags;
                        } catch (HistoryService.TimedOut e) {
                            throw e;
                        } catch (RuntimeException e) {
                            // (Its own text stays in the log: a historian's message can name hosts and tables.)
                            log.debugf("Notes of %s could not be read: %s", tag.full(), e.toString());
                            fail(tag, "This tag's historian could not give its notes.");
                            continue tags;
                        }
                        int got = found == null ? 0 : found.size();
                        read += got;
                        for (Annotation a : found == null ? List.<Annotation>of() : found) {
                            if (a == null || a.isDeleted() || a.getRangeStart() == null) {
                                continue;
                            }
                            long t = a.getRangeStart().getTime();
                            Date endDate = a.getRangeEnd();
                            long e = endDate == null ? t : endDate.getTime();
                            String k = key(a, t, e);
                            if (t > end || e < start || seen.contains(k)
                                    || (skip != null && t <= skip[1] && e >= skip[0])) {
                                continue;
                            }
                            // (Only the notes this tag keeps are remembered, so a dense window holds no more
                            // than those: one left out, or put out by a newer one, would be left out again.)
                            Found n = new Found(t, seq++, tag, a, e);
                            if (own.size() < cap) {
                                own.add(n);
                                seen.add(k);
                            } else {
                                cut = true;
                                if (!own.isEmpty() && OLDEST_FIRST.compare(n, own.peek()) > 0) {
                                    Found out = own.poll();
                                    seen.remove(key(out.note(), out.time(), out.end()));
                                    own.add(n);
                                    seen.add(k);
                                }
                            }
                        }
                        if (cut && cap == 0) {
                            // (Nothing of this pass can be kept: that some are left out is all there is to know.)
                            break ranges;
                        }
                        if (from <= start) {
                            break;
                        }
                        if (read >= READ_BUDGET) {
                            // (Older notes of this tag, and every later tag's, left unread.)
                            cut = true;
                            break ranges;
                        }
                        // (Once some are known to be left out, a window whose every note is older than
                        // the oldest kept is not read: none of its notes would be.)
                        boolean known = truncated || cut || kept.size() + own.size() > cap;
                        long floor = Long.MIN_VALUE;
                        if (kept.size() == cap && !kept.isEmpty()) {
                            floor = kept.peek().time();
                        }
                        if (own.size() == cap && !own.isEmpty()) {
                            floor = Math.max(floor, own.peek().time());
                        }
                        if (known && from < floor) {
                            cut = true;
                            break ranges;
                        }
                        to = from;
                        length = nextWindow(length, got);
                    }
                }
                truncated |= cut;
                for (Found n : own) {
                    truncated |= !keep(kept, n, cap);
                }
            }
            return kept;
        }

        private void fail(TagRef tag, String message) {
            failing.add(tag);
            failed.add(failure(tag, message));
        }
    }

    private static JsonObject failure(TagRef tag, String message) {
        JsonObject f = new JsonObject();
        f.addProperty("path", tag.full());
        f.addProperty("message", message);
        return f;
    }

    private static JsonObject json(Found n) {
        Annotation a = n.note();
        JsonObject o = new JsonObject();
        // (A note stored without an id, by a script or another historian, cannot be changed or removed by
        // id: its id is null, so the chart never takes it for another or edits it.)
        if (a.hasStorageId()) {
            o.addProperty("id", a.getStorageId().toString());
        } else {
            o.add("id", JsonNull.INSTANCE);
        }
        o.addProperty("path", n.tag().full());
        o.addProperty("type", a.getType() == null ? "" : a.getType());
        o.addProperty("time", n.time());
        if (a.getRangeEnd() != null && n.end() > n.time()) {
            o.addProperty("endTime", n.end());
        }
        String text = a.getData() == null ? "" : a.getData();
        String shown = shownText(text);
        o.addProperty("text", shown);
        if (shown.length() < text.length()) {
            // (Only its first characters: the chart shows it so and never writes it back.)
            o.addProperty("cut", true);
        }
        return o;
    }

    private boolean pastDeadline() {
        return deadline != Long.MAX_VALUE && System.currentTimeMillis() >= deadline;
    }
}
