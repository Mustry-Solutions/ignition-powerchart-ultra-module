package com.mustrysolutions.powerchartultra.gateway.history;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.IntConsumer;
import java.util.function.LongSupplier;

import com.inductiveautomation.ignition.common.util.LoggerEx;

import com.mustrysolutions.powerchartultra.common.PowerChartUltraModule;

/**
 * The platform reads running on the module's query threads, over every session, by historian.
 *
 * <p>The platform's history API has no timeout and no way to cancel a read (8.3.6): a request
 * answers at its deadline, but a historian that does not answer keeps its read, and the thread
 * running it, for as long as it likes. So a read still running past its request's deadline is
 * held: the threads it holds are made up for with spare ones ({@link #spare}, at most
 * {@link #MAX_SPARE} over every historian), so the other historians' reads keep going, and once a
 * historian holds {@link #MAX_HELD} such reads its new reads are refused at once, with why
 * ({@link HistoryService.Busy}), until one of them ends. Each is logged once: a historian that
 * stops answering, one that answers again, and every spare thread in use.
 */
public final class QueryThreads {

    private static final LoggerEx log = LoggerEx.newBuilder().build(PowerChartUltraModule.LOGGER_PREFIX + ".Queries");

    /** Reads of one historian held past their deadline after which its new reads are refused. */
    public static final int MAX_HELD = 2;
    /** Most spare threads, over every historian, for reads held past their deadline. */
    public static final int MAX_SPARE = 8;

    /** One read on a query thread: its historian and its request's deadline. */
    public final class Ticket implements AutoCloseable {
        final String historian;
        final long deadline;

        private Ticket(String historian, long deadline) {
            this.historian = historian;
            this.deadline = deadline;
        }

        @Override
        public void close() {
            leave(this);
        }
    }

    private final LongSupplier clock;
    private final IntConsumer spareThreads;
    private final Map<String, List<Ticket>> running = new HashMap<>();
    /** Historians logged as not answering, until they do again. */
    private final Set<String> stuck = new HashSet<>();
    private boolean saturated;
    private int spare;

    /** With {@code spareThreads} told how many spare threads the reads held now need. */
    public QueryThreads(IntConsumer spareThreads) {
        this(System::currentTimeMillis, spareThreads);
    }

    QueryThreads(LongSupplier clock, IntConsumer spareThreads) {
        this.clock = clock;
        this.spareThreads = spareThreads;
    }

    /**
     * A read of {@code historian} starts, for a request answered at {@code deadline}: refused with
     * {@link HistoryService.Busy} when the historian holds {@link #MAX_HELD} reads past their
     * deadline already.
     */
    public synchronized Ticket enter(String historian, long deadline) {
        String key = historian == null ? "" : historian;
        long now = clock.getAsLong();
        List<Ticket> list = running.computeIfAbsent(key, k -> new ArrayList<>());
        int held = held(list, now);
        if (held >= MAX_HELD) {
            if (stuck.add(key)) {
                log.warnf("Historian %s is not answering: %d reads are still running past their deadline. Its new "
                    + "reads are refused until one of them ends.", name(key), held);
            }
            throw new HistoryService.Busy("The historian " + name(key) + " is not answering: " + held
                + " reads are still waiting for it. Try again later.");
        }
        Ticket t = new Ticket(key, deadline);
        list.add(t);
        return t;
    }

    private synchronized void leave(Ticket t) {
        List<Ticket> list = running.get(t.historian);
        if (list == null || !list.remove(t)) {
            return;
        }
        long now = clock.getAsLong();
        if (list.isEmpty()) {
            running.remove(t.historian);
        }
        if (held(list, now) == 0 && stuck.remove(t.historian)) {
            log.infof("Historian %s answers again.", name(t.historian));
        }
        check(now);
    }

    /** Asked now and then (and as reads end): the spare threads the reads held now need. */
    public synchronized void check() {
        check(clock.getAsLong());
    }

    private void check(long now) {
        int held = 0;
        for (List<Ticket> list : running.values()) {
            held += held(list, now);
        }
        int want = Math.min(MAX_SPARE, held);
        if (held >= MAX_SPARE && !saturated) {
            saturated = true;
            log.warnf("Every spare query thread is held by a historian read past its deadline (%d reads). Reads of "
                + "other historians wait for the threads left.", held);
        } else if (held < MAX_SPARE && saturated) {
            saturated = false;
            log.info("Spare query threads are free again.");
        }
        if (want != spare) {
            spare = want;
            spareThreads.accept(want);
        }
    }

    private static int held(List<Ticket> list, long now) {
        int n = 0;
        for (Ticket t : list) {
            if (t.deadline != Long.MAX_VALUE && now >= t.deadline) {
                n++;
            }
        }
        return n;
    }

    private static String name(String key) {
        return key.isEmpty() ? "of these tags" : "'" + key + "'";
    }

    /** Reads running of a historian, for tests. */
    synchronized int running(String historian) {
        List<Ticket> list = running.get(historian);
        return list == null ? 0 : list.size();
    }
}
