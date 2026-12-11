package com.mustrysolutions.powerchartultra.gateway.charts;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.IntSupplier;
import java.util.function.LongSupplier;
import java.util.stream.Collectors;

/**
 * The chart list's reads of the chart table for {@link ChartService#listing}: the candidate scan
 * newest first in bounded pages, the second read of the charts saved meanwhile and its merge with
 * the scan ({@link Meanwhile}), then the star counts, the open counts ({@link ChartUsage}) and the rows
 * the answer is built from, every
 * statement but the first asked of the list's {@link ChartService.Scan} ({@link Statements}).
 * It decides what is read and kept; {@link ChartService} stays the entry point, and
 * {@link SavedChartRequests} makes the final check and the answer.
 */
final class ChartList {

    /** How many candidates one statement of a list reads at most. */
    static final int LIST_PAGE = 500;

    /**
     * How long before a list starts a chart saved since is read again once the scan has gone over
     * more than one page: well past a save's time taken and its statement's 30 s.
     */
    static final long SAVED_MEANWHILE_MS = 2 * 60_000;

    /**
     * How long the open counts of one list may take: past it the list goes without them and says why
     * ({@code usageProblem}), so a slow table of opens never makes a list time out.
     */
    static final long USAGE_BUDGET_MS = 5_000;

    /** What a list says when its open counts took longer than {@link #USAGE_BUDGET_MS}. */
    static final String OVER_BUDGET = "Counting the opens took too long this time, so the list shows none.";

    /**
     * What a list says when another read of its database's counts holds its turn
     * ({@link UsageThreads#PER_DATABASE}, never waited for) or the reads waiting for the threads fill the
     * queue ({@link UsageThreads#QUEUE}).
     */
    static final String COUNTS_BUSY = "Open counts are being read already, so the list shows none this time.";

    /**
     * The start of what a list or a chart's usage says when the time the table started counting could not be
     * read or written ({@link #countingStart}): no counts are told then, nor a counting start, so nothing reads
     * as not opened since a day it does not know.
     */
    static final String START_UNKNOWN = "When this chart table started counting opens is not known (its marker could "
        + "not be read or written), so no open counts are shown: ";

    /**
     * The counting start read for a list or a chart's usage ({@link ChartOpens#countingSince(ChartStore.Check,
     * ChartStore.Check, IntSupplier)}); a statement that failed (the marker could not be read or written, as
     * for a user without the right to insert) thrown as {@link #START_UNKNOWN} with why. The module's own
     * refusals (the table unavailable, the budget, the deadline, the grant) go on as they are.
     */
    static long countingStart(ChartStore store, ChartStore.Check budget, ChartStore.Check step, IntSupplier left)
            throws Exception {
        try {
            return store.opens().countingSince(budget, step, left);
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw new ChartException(ChartException.Code.STORAGE, START_UNKNOWN
                + ChartService.storage("read when counting started", e).getMessage(), e);
        }
    }

    /**
     * How long the reads of the list of the charts nobody opens may take on the usage threads
     * ({@link ChartService#unused}).
     */
    static final long CLEAN_UP_BUDGET_MS = 30_000;

    /** What that list says past {@link #CLEAN_UP_BUDGET_MS}, or when the usage threads' queue is full. */
    static final String CLEAN_UP_BUSY = "The chart database was busy or did not answer in time while the charts nobody opens "
        + "were read. Try again in a moment.";

    /** What the open counts of a list came to: when counting started and the counts. */
    private record Counted(long countingSince, Map<String, ChartUsage.Counts> opens) {}

    private final ChartStore store;
    private final ChartPermissions permissions;
    private final LongSupplier clock;
    private final UsageThreads usage;

    /** Its open counts read on {@code usage} ({@link UsageThreads}). */
    ChartList(ChartStore store, ChartPermissions permissions, LongSupplier clock, UsageThreads usage) {
        this.store = store;
        this.permissions = permissions;
        this.clock = clock;
        this.usage = usage;
    }

    /**
     * The user's stars, then the candidates: for an admin every chart, else only those the user may
     * be able to open (not private, or their own), scanned newest first in pages of
     * {@link #LIST_PAGE} until more than {@code listed} of them are ones the user may open (the exact
     * check, {@link ChartPermissions#canRead}) or none are left, only those kept (the newest
     * {@code listed} and one more, so a scan of many charts the user may not open keeps nothing of
     * them); then the star counts of the charts kept and the starred ones, none of any other, and how
     * often each of them was opened (the last {@link ChartUsage#RECENT_DAYS} days, and when last;
     * unavailable: none, and why); then
     * the rows of those same charts read again, each once, the rows the answer is built from, so
     * every title, visibility and owner it tells is as stored at that read (a chart made private
     * while the scan went on is left out by {@link ChartService#readable} and
     * {@link ChartService#favourites}). The counts and the rows are read in statements of at most
     * {@link ChartStore#MAX_IDS} ids. {@code scan}
     * is asked before every statement after the first, before each of those batches too: the
     * request's deadline, and what it was allowed (stale once that changed), so no batch starts
     * past the deadline or after the grant changed. When favourites are unavailable (their table
     * could not be created) the charts are read without them and the listing says why.
     *
     * <p>A chart saved while the scan goes on moves to the newest, ahead of where the scan is, so a
     * scan of more than one page then reads the charts saved since {@link #SAVED_MEANWHILE_MS} before
     * it started once more, newest first, and keeps the newest of both (each chart once, as last
     * read): a chart that was there as the list started is never left out because it was saved
     * meanwhile. (A scan of one page is one statement, which sees each chart once.)
     */
    ChartService.Listing read(ChartUser user, int listed, ChartService.Scan scan) throws ChartException {
        long started = clock.getAsLong();
        Statements statements = new Statements(scan);
        List<ChartStore.Star> stars = List.of();
        String problem = null;
        try {
            if (user.authenticated()) {
                statements.next();
                stars = store.stars(user.source(), user.userName());
            }
        } catch (Exception e) {
            if (store.favouriteProblem() == null) {
                throw e instanceof ChartException c ? c : ChartService.storage("read your favourites", e);
            }
            stars = List.of();
            problem = e.getMessage();
        }
        List<ChartRecord> open = new ArrayList<>();
        try {
            ChartUser candidatesOf = permissions.isAdmin(user) ? null : user;
            ChartStore.After after = null;
            int pages = 0;
            while (true) {
                statements.next();
                List<ChartRecord> page = store.candidates(candidatesOf, after, LIST_PAGE);
                pages++;
                // (Newest first: the first ones the user may open are the newest. Nothing else is kept.)
                for (ChartRecord r : page) {
                    if (open.size() > listed) {
                        break;
                    }
                    if (permissions.canRead(user, r)) {
                        open.add(r);
                    }
                }
                if (page.size() < LIST_PAGE || open.size() > listed) {
                    break;
                }
                after = ChartStore.After.of(page.get(page.size() - 1));
            }
            if (pages > 1) {
                open = withSavedMeanwhile(user, candidatesOf, open, listed, started - SAVED_MEANWHILE_MS, statements);
            }
        } catch (ChartException e) {
            throw e;
        } catch (Exception e) {
            throw ChartService.storage("list the saved charts", e);
        }
        Set<String> shown = new LinkedHashSet<>();
        open.forEach(r -> shown.add(r.id()));
        stars.forEach(st -> shown.add(st.chartId()));
        Map<String, Integer> counts = Map.of();
        if (problem == null && !shown.isEmpty()) {
            try {
                counts = store.starCounts(shown, statements::next);
            } catch (Exception e) {
                if (statements.stoppedBy(e) || store.favouriteProblem() == null) {
                    throw e instanceof ChartException c ? c : ChartService.storage("read your favourites", e);
                }
                stars = List.of();
                problem = e.getMessage();
            }
        }
        // (How often each was opened, in the same bounded batches: counts only. Unavailable, the list
        // goes without them and says why; only the scan's own stop ends it.)
        Map<String, ChartUsage.Counts> opens = Map.of();
        String usageProblem = null;
        long countingSince = 0;
        if (!shown.isEmpty()) {
            long until = clock.getAsLong() + USAGE_BUDGET_MS;
            // (Read on a thread of their own and waited for until the budget is spent: the budget asked
            // before the connection is taken and after the last statement; before each statement the scan's
            // stop too, never once the list stopped waiting; each statement given up when the budget is spent.)
            Object lock = new Object();
            boolean[] given = {false};
            ChartStore.Check budget = () -> {
                synchronized (lock) {
                    if (given[0] || clock.getAsLong() >= until) {
                        throw new ChartException(ChartException.Code.TIMEOUT, OVER_BUDGET);
                    }
                }
            };
            ChartStore.Check step = () -> {
                synchronized (lock) {
                    if (given[0]) {
                        throw new ChartException(ChartException.Code.TIMEOUT, OVER_BUDGET);
                    }
                    statements.next();
                }
                budget.run();
            };
            IntSupplier left = () -> (int) Math.max(1, Math.ceil((until - clock.getAsLong()) / 1000.0));
            List<String> ids = List.copyOf(shown);
            // (The counting start, its own small statement read first: told even when the counts after it
            // fail or run out of time, so the clean-up's chip does not hang on them.)
            AtomicLong sinceRead = new AtomicLong();
            long firstDay = ChartUsage.dayOf(clock.getAsLong()) - (ChartUsage.RECENT_DAYS - 1);
            try {
                long wait = until - clock.getAsLong();
                if (wait <= 0) {
                    throw new ChartException(ChartException.Code.TIMEOUT, OVER_BUDGET);
                }
                // (Only in its database's turn now: while another read of it holds that, no counts this time.)
                Future<Counted> read = usage.submit(store.opens().countingLane(), () -> {
                    long since = countingStart(store, budget, step, left);
                    sinceRead.set(since);
                    return new Counted(since, store.opens().openCounts(ids, firstDay, budget, step, left));
                });
                Counted c;
                try {
                    c = read.get(Math.max(0, until - clock.getAsLong()), TimeUnit.MILLISECONDS);
                } catch (TimeoutException | InterruptedException e) {
                    synchronized (lock) {
                        given[0] = true;
                    }
                    if (e instanceof InterruptedException) {
                        Thread.currentThread().interrupt();
                    }
                    throw new ChartException(ChartException.Code.TIMEOUT, OVER_BUDGET);
                } catch (ExecutionException e) {
                    throw e.getCause() instanceof Exception x ? x : e;
                }
                countingSince = c.countingSince();
                opens = c.opens();
            } catch (RejectedExecutionException e) {
                usageProblem = COUNTS_BUSY;
                countingSince = store.opens().knownCountingSince();
            } catch (Exception e) {
                if (statements.stoppedBy(e)) {
                    throw (ChartException) e;
                }
                opens = Map.of();
                usageProblem = e instanceof ChartException ? e.getMessage()
                    : ChartService.storage("read how often the charts were opened", e).getMessage();
                // (Read before the counts failed, else as last read on this gateway: 0 when never; none when it
                // could not be read now.)
                countingSince = usageProblem.startsWith(START_UNKNOWN) ? 0
                    : sinceRead.get() > 0 ? sinceRead.get() : store.opens().knownCountingSince();
            }
        }
        // (The rows the answer tells, read last: what the scan saw of them may have changed since.)
        List<ChartRecord> rows = new ArrayList<>();
        if (!shown.isEmpty()) {
            try {
                Map<String, ChartRecord> read = new HashMap<>();
                store.charts(shown, statements::next).forEach(r -> read.put(r.id(), r));
                // (In the scan's order, newest first, then the stars.)
                for (String id : shown) {
                    ChartRecord r = read.get(id);
                    if (r != null) {
                        rows.add(r);
                    }
                }
            } catch (ChartException e) {
                throw e;
            } catch (Exception e) {
                throw ChartService.storage("list the saved charts", e);
            }
        }
        return new ChartService.Listing(stars, counts, problem, rows, open.size() > listed, opens, usageProblem,
            countingSince);
    }

    /**
     * The charts the scan kept ({@code open}, newest first) with those saved after {@code since}
     * read again, each chart once as last read: the newest {@code listed} the user may open and one
     * more ({@link Meanwhile}). The pages stop once the rest cannot hold a chart among those.
     */
    private List<ChartRecord> withSavedMeanwhile(ChartUser user, ChartUser candidatesOf, List<ChartRecord> open,
            int listed, long since, Statements statements) throws Exception {
        Meanwhile merged = new Meanwhile(open, listed + 1);
        ChartStore.After after = null;
        while (true) {
            statements.next();
            List<ChartRecord> page = store.candidates(candidatesOf, after, LIST_PAGE, since);
            for (ChartRecord r : page) {
                merged.read(r, permissions.canRead(user, r));
            }
            if (page.size() < LIST_PAGE) {
                break;
            }
            ChartRecord last = page.get(page.size() - 1);
            merged.readTo(last.updatedAt());
            if (merged.settled(last.updatedAt())) {
                break;
            }
            after = ChartStore.After.of(last);
        }
        return merged.newest();
    }

    /** Newest first, as a list is: by when last saved, then by id. */
    private static final Comparator<ChartRecord> NEWEST = Comparator.comparingLong(ChartRecord::updatedAt).reversed()
        .thenComparing(ChartRecord::id);

    /**
     * The merge of a list's scan ({@code open}) with its second read of the charts saved meanwhile,
     * newest first, kept bounded: the newest {@code keep} charts the user may open, each as last read.
     * A chart of the second read is as it stays (that read sees each chart once), and so is one of the
     * scan saved later than the second read has come to, since a newer save of it would have been read
     * already; only a chart of the scan at or after that point may still be read again (and left out,
     * or moved). A chart with {@code keep} settled ones ahead of it is dropped (it can never be among the
     * newest {@code keep}), so at most {@code keep} settled charts are held, with no more of the scan's
     * than it kept; and once {@code keep} charts saved later than where the read is are held, nothing
     * after can be among them.
     */
    static final class Meanwhile {
        private final int keep;
        private final TreeSet<ChartRecord> held = new TreeSet<>(NEWEST);
        private final Map<String, ChartRecord> byId = new HashMap<>();
        /** The charts of the second read held. */
        private final Set<String> reread = new HashSet<>();

        Meanwhile(List<ChartRecord> open, int keep) {
            this.keep = keep;
            open.forEach(r -> {
                held.add(r);
                byId.put(r.id(), r);
            });
        }

        /** A chart of the second read, newest first: it replaces the scan's, kept only when the user may open it. */
        void read(ChartRecord r, boolean mayOpen) {
            ChartRecord was = byId.remove(r.id());
            if (was != null) {
                held.remove(was);
            }
            if (mayOpen) {
                held.add(r);
                byId.put(r.id(), r);
                reread.add(r.id());
            }
        }

        /**
         * The read has come to charts saved at {@code at}: every chart with {@code keep} settled ones
         * ahead of it is dropped (a chart of this read is settled, one of the scan saved later than
         * {@code at} too).
         */
        void readTo(long at) {
            int settled = 0;
            Iterator<ChartRecord> it = held.iterator();
            while (it.hasNext()) {
                ChartRecord r = it.next();
                if (settled >= keep) {
                    it.remove();
                    byId.remove(r.id());
                    reread.remove(r.id());
                } else if (reread.contains(r.id()) || r.updatedAt() > at) {
                    settled++;
                }
            }
        }

        /**
         * Whether {@code keep} charts saved later than {@code at} are held: every chart the rest of the
         * read has was saved at {@code at} or before, so it can be none of them, nor move one.
         */
        boolean settled(long at) {
            int later = 0;
            for (ChartRecord r : held) {
                if (r.updatedAt() <= at) {
                    break;
                }
                if (++later >= keep) {
                    return true;
                }
            }
            return false;
        }

        /** The newest {@code keep} held, newest first. */
        List<ChartRecord> newest() {
            return held.stream().limit(keep).collect(Collectors.toCollection(ArrayList::new));
        }

        /** How many charts are held (tests). */
        int size() {
            return held.size();
        }
    }

    /**
     * The statements of one list: {@code scan} asked before each but the first. Advanced from the list's
     * thread and from the usage thread its open counts are read on while the list's thread waits for them,
     * which it stops waiting for past their budget while that thread may still go on: its methods are
     * synchronized, so either sees what the other did.
     */
    private static final class Statements {
        private final ChartService.Scan scan;
        private boolean first = true;
        /** What {@code scan} stopped the list with, null while it goes on. */
        private ChartException stop;

        Statements(ChartService.Scan scan) {
            this.scan = scan;
        }

        synchronized void next() throws ChartException {
            if (!first) {
                try {
                    scan.check();
                } catch (ChartException e) {
                    stop = e;
                    throw e;
                }
            }
            first = false;
        }

        /** Whether {@code e} is {@code scan} stopping the list, never a favourites problem. */
        synchronized boolean stoppedBy(Exception e) {
            return e != null && e == stop;
        }
    }
}
