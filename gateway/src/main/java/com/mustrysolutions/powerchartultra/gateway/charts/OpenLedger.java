package com.mustrysolutions.powerchartultra.gateway.charts;

import java.io.IOException;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.AtomicMoveNotSupportedException;
import java.nio.file.CopyOption;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * What the gateway knows of the opens of each chart table beyond its rows ({@link ChartOpens}): the
 * opens that could not be counted (lost) and the counts still waiting for the counting thread, by chart
 * table: by the id the table itself holds once read ({@link ChartOpens#tableIdentity}, the same over every
 * connection to it, whatever its name, URL or options), else by its connection's name and table
 * ({@link ChartViews#keyOf}), a table asked by all its keys. Held by {@link ChartViews}, one for the gateway. The opens lost
 * are kept over a restart in a file of the gateway's own ({@link #save}, {@link #load}), and those older
 * than any clean-up asks about are forgotten ({@link #KEEP_MS}). Past {@link #MAX_TABLES} tables only those
 * already written to their table's markers are forgotten ({@link #written}): an open lost that no marker
 * holds yet is kept however many tables there are. A table whose counts all ended is no longer kept in
 * {@link #waiting}.
 */
final class OpenLedger {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Charts");

    /**
     * Most chart tables whose lost opens are remembered; past it those whose markers hold them are
     * forgotten, never one whose markers do not yet.
     */
    static final int MAX_TABLES = 1_000;
    /**
     * How long an open lost is remembered after it: no clean-up asks about opens older than
     * {@link ChartUsage#UNUSED_DAYS} days, and the table's markers keep it longer.
     */
    static final long KEEP_MS = (ChartUsage.UNUSED_DAYS + 1) * ChartUsage.DAY_MS;

    private final Map<String, ChartOpens.Lost> lost = new ConcurrentHashMap<>();
    /** The tables whose opens lost, as {@link #lost} holds them now, their markers hold too. */
    private final Map<String, ChartOpens.Lost> written = new ConcurrentHashMap<>();
    private final Map<String, Waiting> waiting = new ConcurrentHashMap<>();
    /** Where the opens lost are kept over a restart (null: nowhere). */
    private final Path file;
    /** How the file is written ({@link #writeFile}; tests hold it). */
    private final FileWriter writer;
    /** Held while the file is written, apart from this ledger's monitor, so no open lost waits for a write. */
    private final Object writing = new Object();
    /** When the file was last written (epoch ms). */
    private long savedAt;
    /** Why the file could not be written the last time (null: it was, or nothing asked it yet). */
    private volatile String saveProblem;
    /**
     * Why the file there at the start could not be read whole (null: it was, or there was none): opens lost
     * before the start may then be unknown ({@link #lossesUnknown}) until the file is written again or
     * {@link #KEEP_MS} after the start.
     */
    private volatile String loadProblem;
    /** When {@link #loadProblem} was found (epoch ms). */
    private volatile long loadFailedAt;
    /** The time now (tests hold it). */
    volatile java.util.function.LongSupplier clock = System::currentTimeMillis;
    /**
     * The names (a chart table by its connection's name and table, {@link ChartViews#keyOf}) of the
     * configurations that run now: opens lost under one of them that was never carried belong to that
     * configuration's table; under any other name, to a table no running configuration names any more
     * (its connection renamed), so every table asks them.
     */
    private volatile java.util.function.Supplier<Set<String>> namesInUse = Set::of;
    /** Whether a failed write was logged at warn since the last one that went through. */
    private boolean saveWarned;
    /**
     * The names (a chart table by its connection's name, {@link ChartViews#keyOf}) whose opens lost are
     * carried to the table's own id ({@link #carry}); those of any other name are asked of every table.
     */
    private final Set<String> carried = ConcurrentHashMap.newKeySet();

    /** Writes the text of the file. */
    interface FileWriter {
        void write(Path file, String text) throws IOException;
    }

    /** With the opens lost kept in {@code file} (null: nowhere), those it kept taken back now. */
    OpenLedger(Path file) {
        this(file, OpenLedger::writeFile);
    }

    /** The same, the file written by {@code writer} (tests). */
    OpenLedger(Path file, FileWriter writer) {
        this.file = file;
        this.writer = writer;
        load();
    }

    /** The counts of one chart table waiting for the counting thread: by chart and viewer, and their times. */
    private static final class Waiting {
        private final Map<String, Map<String, Integer>> charts = new HashMap<>();
        private final TreeMap<Long, Integer> times = new TreeMap<>();

        synchronized void add(String chartId, String viewer, long at) {
            charts.computeIfAbsent(chartId, k -> new HashMap<>()).merge(viewer, 1, Integer::sum);
            times.merge(at, 1, Integer::sum);
        }

        synchronized void remove(String chartId, String viewer, long at) {
            Map<String, Integer> v = charts.get(chartId);
            if (v != null) {
                v.computeIfPresent(viewer, (k, n) -> n > 1 ? n - 1 : null);
                if (v.isEmpty()) {
                    charts.remove(chartId);
                }
            }
            times.computeIfPresent(at, (k, n) -> n > 1 ? n - 1 : null);
        }

        synchronized Set<String> charts() {
            return Set.copyOf(charts.keySet());
        }

        synchronized boolean has(String chartId, String exceptViewer) {
            Map<String, Integer> v = charts.get(chartId);
            return v != null && v.keySet().stream().anyMatch(viewer -> !viewer.equals(exceptViewer));
        }

        synchronized boolean isEmpty() {
            return charts.isEmpty() && times.isEmpty();
        }

        synchronized long earliest(long otherwise) {
            return times.isEmpty() ? otherwise : Math.min(otherwise, times.firstKey());
        }
    }

    // ----- lost -----

    /** An open of {@code table} at {@code at} that could not be counted, at {@code now}. */
    synchronized void lost(String table, long at, long now) {
        forgetOld(now);
        if (lost.size() >= MAX_TABLES && !lost.containsKey(table)) {
            // (Only what the markers hold already: an open lost that none holds is never forgotten here.)
            written.forEach((t, l) -> lost.remove(t, l));
            written.clear();
            if (lost.size() >= MAX_TABLES && !overLogged) {
                overLogged = true;
                log.infof("The opens lost of more than %d chart tables are not in their tables yet; all are kept.",
                    MAX_TABLES);
            }
        }
        // (What was lost before the days kept never widens it: the first moves up to their start.)
        long window = now - KEEP_MS;
        ChartOpens.Lost l = lost.merge(table, new ChartOpens.Lost(at, at), (a, b) -> {
            ChartOpens.Lost in = a.within(window);
            return in == null ? b : in.and(at);
        });
        if (!l.equals(written.get(table))) {
            written.remove(table);
        }
        changes++;
        // (Lost under a name after it was carried: carried again by the next ask of its table.)
        carried.remove(table);
    }

    private boolean overLogged;

    /** Whether opens were lost since the file was last written (none without a file: tests). */
    private boolean unsaved() {
        return file != null && changes != savedChanges;
    }
    /** Losses recorded ({@link #lost}), and how many of them the file held when it was last written. */
    private long changes, savedChanges;

    /** What {@link #lostUnlessCounted} changed of one table's opens lost, to take back ({@link #takeBack}). */
    record Change(String table, ChartOpens.Lost before, ChartOpens.Lost after, ChartOpens.Lost writtenBefore) {
    }

    /**
     * As {@link #lost}, for an open still being counted (at shutdown, past the time its counts were given):
     * what it changed, so that once it is counted after all the loss is taken back ({@link #takeBack}).
     */
    synchronized Change lostUnlessCounted(String table, long at, long now) {
        ChartOpens.Lost before = lost.get(table);
        ChartOpens.Lost writtenBefore = written.get(table);
        lost(table, at, now);
        return new Change(table, before, lost.get(table), writtenBefore);
    }

    /**
     * The loss {@code c} recorded taken back: its open was counted after all. Kept when more of its table
     * was lost since (the opens lost only say opens may be missing, and those may be).
     */
    synchronized void takeBack(Change c) {
        if (!Objects.equals(lost.get(c.table()), c.after())) {
            return;
        }
        if (c.before() == null) {
            lost.remove(c.table());
        } else {
            lost.put(c.table(), c.before());
        }
        if (c.writtenBefore() != null && c.writtenBefore().equals(c.before())) {
            written.put(c.table(), c.writtenBefore());
        }
    }

    /**
     * The opens lost {@code keep} of {@code table} are in its markers now: forgotten first past
     * {@link #MAX_TABLES}, unless more were lost since.
     */
    synchronized void written(String table, ChartOpens.Lost keep) {
        ChartOpens.Lost l = lost.get(table);
        if (l != null && keep != null && keep.covers(l)) {
            written.put(table, l);
        }
    }

    /** The opens lost in {@code table} that its next count writes to its markers (null: none). */
    ChartOpens.Lost toKeep(String table) {
        return lost.get(table);
    }

    /** The opens lost under any of {@code tables} (keys of one chart table), together (null: none). */
    ChartOpens.Lost toKeep(List<String> tables) {
        ChartOpens.Lost all = null;
        for (String t : tables) {
            ChartOpens.Lost l = lost.get(t);
            all = all == null ? l : all.with(l);
        }
        return all;
    }

    /**
     * The opens lost under {@code from} (a chart table by its connection's name, kept so while where it is
     * was not known) kept under {@code to} (the table's own id, {@link ChartOpens#tableIdentity}) as well, so a
     * connection of another name to the same table sees them too. Those under {@code from} stay.
     */
    synchronized void carry(String from, String to) {
        if (from.equals(to)) {
            return;
        }
        carried.add(from);
        ChartOpens.Lost l = lost.get(from);
        if (l == null) {
            return;
        }
        ChartOpens.Lost before = lost.get(to);
        ChartOpens.Lost now = before == null ? l : before.with(l);
        if (!now.equals(before)) {
            lost.put(to, now);
            written.remove(to);
        }
    }

    /**
     * Since when opens of {@code table} after {@code since} may be missing (epoch ms): the later of
     * {@code since} and the first open lost, when one was lost at or after {@code since}; else 0. Of the
     * opens lost remembered here and those its markers hold ({@code marked}, as last read).
     */
    long lostSince(String table, ChartOpens.Lost marked, long since) {
        return lostSince(List.of(table), marked, since);
    }

    /**
     * As above, of the opens lost under any of {@code tables} (keys of one chart table): each part from
     * {@code since} on only ({@link ChartOpens.Lost#within}), so opens lost before it, here or in the
     * markers, never move the answer earlier than the first lost at or after it allows. Erring safe, those
     * of any table that may belong to this one count too: kept under a connection's name never carried to
     * a table's own id (a connection renamed before its table was reached, {@link #carry}) unless that name
     * is a running configuration's ({@link #namesInUse}: then its own table asks for them), and, while the
     * file does not hold them (it could not be written, or not yet) and its table's markers do not hold them
     * yet either ({@link #unkept}), which a restart would forget, or the file there at the start could not be
     * read whole ({@link #lossesUnknown}): then the answer is {@code since} itself (1 at the least), never the
     * earliest loss it can read, since what it cannot read may be earlier.
     */
    synchronized long lostSince(List<String> tables, ChartOpens.Lost marked, long since) {
        if (lossesUnknown()) {
            // (Opens lost that no file or table holds, or a file that could not be read whole: when is unknown,
            // so from the start of what is asked.)
            return Math.max(1, since);
        }
        ChartOpens.Lost l = marked == null ? null : marked.within(since);
        Set<String> inUse = namesInUse();
        for (Map.Entry<String, ChartOpens.Lost> e : lost.entrySet()) {
            String t = e.getKey();
            boolean asked = tables.contains(t)
                || (!t.startsWith(ChartOpens.TABLE_ID_KEY) && !carried.contains(t) && !inUse.contains(t));
            ChartOpens.Lost in = asked ? e.getValue().within(since) : null;
            l = l == null ? in : l.with(in);
        }
        return l == null ? 0 : l.first();
    }

    /** The names of the configurations that run now ({@link #namesInUse}), given by {@code names}. */
    void namesInUse(java.util.function.Supplier<Set<String>> names) {
        this.namesInUse = names == null ? Set::of : names;
    }

    private Set<String> namesInUse() {
        try {
            Set<String> names = namesInUse.get();
            return names == null ? Set.of() : names;
        } catch (RuntimeException e) {
            // (Not known now: every such name asked of every table, erring safe.)
            return Set.of();
        }
    }

    /**
     * Whether opens lost may be unknown to every clean-up: some are held only here, neither in the file nor
     * in their table's markers ({@link #unkept}), or the file there at the start could not be read whole,
     * until it is written again or {@link #KEEP_MS} after the start. A clean-up delete then asks to be
     * confirmed, whatever time its list was read for.
     */
    boolean lossesUnknown() {
        String load = loadProblem;
        return unkept() || load != null && clock.getAsLong() < loadFailedAt + KEEP_MS;
    }

    /**
     * Whether opens lost are held only here: the file could not be written, or not yet since they were
     * lost, and some are not in their table's markers yet, so a restart now would forget them.
     */
    synchronized boolean unkept() {
        return (saveProblem != null || unsaved()) && lost.entrySet().stream().anyMatch(e -> !e.getValue().equals(written.get(e.getKey())));
    }

    /**
     * Why the file of the opens lost could not be written the last time (null: it was), for the
     * configurations' status: opens lost since then are forgotten by a restart.
     */
    String saveProblem() {
        return saveProblem;
    }

    /** Why the file there at the start could not be read whole (null: it was, or it was written since). */
    String loadProblem() {
        String load = loadProblem;
        return load != null && clock.getAsLong() < loadFailedAt + KEEP_MS ? load : null;
    }

    /** Forgets the opens lost longer than {@link #KEEP_MS} before {@code now}. */
    synchronized void forgetOld(long now) {
        lost.entrySet().removeIf(e -> e.getValue().last() < now - KEEP_MS);
        written.keySet().retainAll(lost.keySet());
    }

    /**
     * The opens lost written to the file (one line per table: the first and the latest, then the table),
     * for the next start: at shutdown, and soon after an open was lost ({@link ChartViews}, on a thread of
     * its own, never a request's). What it writes is taken under this ledger's monitor and written outside
     * it, one save at a time, so an open lost meanwhile is remembered at once and the file never goes back
     * to what an earlier save took. A file that cannot be written is logged at warn once until one is
     * written again, and said in the status of the configurations that save charts ({@link #saveProblem});
     * meanwhile every clean-up delete asks for its confirmation ({@link #lostSince}). Whether it was written.
     */
    boolean save() {
        synchronized (writing) {
            StringBuilder text = new StringBuilder();
            long taken;
            synchronized (this) {
                savedAt = System.currentTimeMillis();
                taken = changes;
                if (file == null) {
                    savedChanges = taken;
                    return true;
                }
                lost.forEach((t, l) -> text.append(l.first()).append(' ').append(l.last()).append(' ')
                    .append(URLEncoder.encode(t, StandardCharsets.UTF_8)).append('\n'));
            }
            try {
                writer.write(file, text.toString());
            } catch (IOException | RuntimeException e) {
                String why = e.getMessage() == null ? e.toString() : e.getMessage();
                synchronized (this) {
                    saveProblem = "Opens that could not be counted were not written to " + file
                        + ", so a restart would forget them and every clean-up delete asks to be confirmed until "
                        + "it is written (check the gateway's disk and that its own user may write there): " + why;
                    if (!saveWarned) {
                        saveWarned = true;
                        log.warnf("The opens lost could not be written to %s: %s", file, e.toString());
                    }
                }
                return false;
            }
            synchronized (this) {
                if (saveWarned) {
                    log.infof("The opens lost are written to %s again.", file);
                }
                saveWarned = false;
                saveProblem = null;
                savedChanges = Math.max(savedChanges, taken);
                // (Written again whole: what could not be read of it before is no longer there to read.)
                loadProblem = null;
            }
            return true;
        }
    }

    /**
     * The file written whole or not at all: a file beside it ({@code opens-lost.new}), made readable by the
     * gateway's own user alone as the viewer key is ({@link KeyedHash#createOwnerOnly}), then moved over it;
     * where the file system cannot move it so in one step, it replaces the file all the same (said once at
     * warn: a gateway stopped in that moment may find the file empty or gone, and only the opens lost before
     * are no longer known). The file beside it is removed when the write fails.
     */
    static void writeFile(Path file, String text) throws IOException {
        writeFile(file, text, Files::move);
    }

    /** How a file is moved over another ({@link Files#move}; tests hold it). */
    interface Mover {
        void move(Path from, Path to, CopyOption... options) throws IOException;
    }

    /** As above, moved by {@code mover} (tests). */
    static void writeFile(Path file, String text, Mover mover) throws IOException {
        Files.createDirectories(file.getParent());
        Path made = file.resolveSibling(file.getFileName() + ".new");
        try {
            // (Made afresh, readable by the gateway's own user alone, as the viewer key: the move keeps that.)
            Files.deleteIfExists(made);
            if (!KeyedHash.createOwnerOnly(made) && !ownerOnlyLogged) {
                ownerOnlyLogged = true;
                log.warnf("The opens lost in %s could not be made readable by the gateway's own user only: its file "
                    + "system has neither POSIX permissions nor an access list that could be set.", file);
            }
            Files.writeString(made, text, StandardCharsets.UTF_8, StandardOpenOption.WRITE,
                StandardOpenOption.TRUNCATE_EXISTING);
            try {
                mover.move(made, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } catch (AtomicMoveNotSupportedException e) {
                if (!atomicMoveLogged) {
                    atomicMoveLogged = true;
                    log.warnf("The file system of %s cannot replace a file in one step: the opens lost are written "
                        + "over it instead, so a gateway stopped while it is written may lose them.", file);
                }
                mover.move(made, file, StandardCopyOption.REPLACE_EXISTING);
            }
        } catch (IOException | RuntimeException e) {
            try {
                Files.deleteIfExists(made);
            } catch (IOException | RuntimeException x) {
                e.addSuppressed(x);
            }
            throw e;
        }
    }

    /** Whether a file that could not be made the owner's alone was said (once a run). */
    private static volatile boolean ownerOnlyLogged;

    /** Whether a file system without a move in one step was said (once a run). */
    private static volatile boolean atomicMoveLogged;

    /** How often the file is written at most while opens keep being lost. */
    static final long SAVE_EVERY_MS = 1_000;

    /** How long a save asked for at {@code now} waits so the file is written once a {@link #SAVE_EVERY_MS} at most. */
    synchronized long saveDueIn(long now) {
        return savedAt == 0 || now < savedAt ? 0 : Math.max(0, savedAt + SAVE_EVERY_MS - now);
    }

    /**
     * The opens lost that the file kept taken back: remembered as lost, so the clean-up says so and the
     * next count of each table writes them to its markers. Every line {@link #save} wrote, however many
     * tables (a save writes all it holds, and it holds past {@link #MAX_TABLES} those no marker holds yet). The
     * file is first made readable by the gateway's own user alone where it is not ({@link KeyedHash#tighten},
     * said at warn). A line that cannot be read is skipped; a file that cannot be read is logged at debug.
     */
    private void load() {
        if (file == null) {
            return;
        }
        // (Read first: only a file that is not there is none; one that cannot be read, the file or a folder
        // above it refused or anything else, is the unreadable case.)
        List<String> lines;
        try {
            lines = Files.readAllLines(file, StandardCharsets.UTF_8);
        } catch (java.nio.file.NoSuchFileException e) {
            return;
        } catch (IOException | RuntimeException e) {
            unreadable(e.toString());
            return;
        }
        // (One kept from before, or by hand: readable by the gateway's own user only.)
        switch (KeyedHash.tighten(file)) {
            case TIGHTENED -> log.warnf("The opens lost in %s could be read by others than the gateway's own user: "
                + "the file is now readable by that user only.", file);
            case OPEN -> log.warnf("The opens lost in %s could not be made readable by the gateway's own user only. "
                + "Limit who may read the file by hand.", file);
            case OWNER_ONLY -> {
            }
        }
        int unread = 0;
        try {
            for (String line : lines) {
                if (line.isBlank()) {
                    continue;
                }
                String[] parts = line.split(" ", 3);
                try {
                    if (parts.length < 3) {
                        throw new IllegalArgumentException("too few fields");
                    }
                    ChartOpens.Lost l = new ChartOpens.Lost(Long.parseLong(parts[0]), Long.parseLong(parts[1]));
                    if (l.first() <= 0 || l.last() < l.first()) {
                        throw new IllegalArgumentException("times out of order");
                    }
                    String table = URLDecoder.decode(parts[2], StandardCharsets.UTF_8);
                    if (!earlierForm(table)) {
                        lost.merge(table, l, ChartOpens.Lost::with);
                    }
                } catch (IllegalArgumentException e) {
                    unread++;
                }
            }
        } catch (RuntimeException e) {
            unreadable(e.toString());
            return;
        }
        if (unread > 0) {
            unreadable(unread + (unread == 1 ? " line is" : " lines are") + " not in the form the gateway writes");
        }
    }

    /**
     * The file there at the start could not be read whole ({@code why}): said once at warn and in the
     * status of every configuration that saves charts, and opens lost before the start taken as unknown
     * ({@link #lossesUnknown}), erring safe, until the file is written again or {@link #KEEP_MS} on.
     */
    private void unreadable(String why) {
        loadFailedAt = clock.getAsLong();
        loadProblem = "The opens that could not be counted before the gateway started could not be read from "
            + file + ", so every clean-up delete asks to be confirmed until it is written again: " + why;
        log.warnf("The opens lost could not be read from %s: %s", file, why);
    }

    /**
     * A key of a build before tables were known by their own id ({@link ChartOpens#tableIdentity}): one that
     * named a URL ({@code db} and the URL), or the hash of one ({@code t:} and 64 hex digits). Not kept: the
     * table's next count or read keys it by its id, and a key from a URL could stand for another table.
     */
    static boolean earlierForm(String table) {
        return table.startsWith("db\u0000") || table.matches("t:[0-9a-f]{64}");
    }

    // ----- counts waiting -----

    /** A count of an open of {@code chartId} by {@code viewer} at {@code at} handed to the counting thread. */
    void queued(String table, String chartId, String viewer, long at) {
        waiting.compute(table, (k, w) -> {
            Waiting held = w == null ? new Waiting() : w;
            held.add(chartId, viewer, at);
            return held;
        });
    }

    /** That count made, failed or dropped: its table no longer kept once none of its counts waits. */
    void dequeued(String table, String chartId, String viewer, long at) {
        waiting.computeIfPresent(table, (k, w) -> {
            w.remove(chartId, viewer, at);
            return w.isEmpty() ? null : w;
        });
    }

    /** How many tables have counts waiting (tests). */
    int tablesWaiting() {
        return waiting.size();
    }

    /** How many tables' opens lost are remembered (tests). */
    int tablesLost() {
        return lost.size();
    }

    /**
     * The time a clean-up of {@code table} read at {@code now} answers for: {@code now}, or the open of the
     * earliest count still waiting when that is earlier, so an open counted after the read, whenever it
     * was, is at or after it.
     */
    long listedAt(String table, long now) {
        return listedAt(List.of(table), now);
    }

    /** As above, of the counts waiting under any of {@code tables} (keys of one chart table). */
    long listedAt(List<String> tables, long now) {
        long at = now;
        for (String t : tables) {
            Waiting w = waiting.get(t);
            at = w == null ? at : w.earliest(at);
        }
        return at;
    }

    /** The charts of which a count of an open, by anyone, still waits under any of {@code tables}. */
    Set<String> waitingCharts(List<String> tables) {
        Set<String> out = new HashSet<>();
        for (String t : tables) {
            Waiting w = waiting.get(t);
            if (w != null) {
                out.addAll(w.charts());
            }
        }
        return out;
    }

    /** Whether a count of an open of {@code chartId} by anyone but {@code exceptViewer} still waits. */
    boolean waiting(String table, String chartId, String exceptViewer) {
        return waiting(List.of(table), chartId, exceptViewer);
    }

    /** As above, under any of {@code tables} (keys of one chart table). */
    boolean waiting(List<String> tables, String chartId, String exceptViewer) {
        for (String t : tables) {
            Waiting w = waiting.get(t);
            if (w != null && w.has(chartId, exceptViewer)) {
                return true;
            }
        }
        return false;
    }
}
