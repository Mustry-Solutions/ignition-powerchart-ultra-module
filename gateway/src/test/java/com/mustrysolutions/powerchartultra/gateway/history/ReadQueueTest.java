package com.mustrysolutions.powerchartultra.gateway.history;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertSame;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;

import org.junit.jupiter.api.Test;

/** One session's reads on the shared query threads. */
class ReadQueueTest {

    /** A pool that runs what it is given only when told, or refuses it. */
    private static final class ManualPool implements Executor {
        final List<Runnable> given = new ArrayList<>();
        boolean refusing;

        @Override
        public void execute(Runnable r) {
            if (refusing) {
                throw new RejectedExecutionException("full");
            }
            given.add(r);
        }

        void runOne() {
            given.remove(0).run();
        }
    }

    @Test
    void readsBeyondTheSessionsShareWaitInOrder() {
        ManualPool pool = new ManualPool();
        ReadQueue q = new ReadQueue(pool, 2);
        List<Integer> ran = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            int n = i;
            q.submit(() -> ran.add(n), () -> ran.add(-n));
        }
        assertEquals(2, pool.given.size());
        assertEquals(3, q.load()[1]);
        pool.runOne();
        pool.runOne();
        assertEquals(2, pool.given.size(), "the next two took their places");
        while (!pool.given.isEmpty()) {
            pool.runOne();
        }
        assertEquals(List.of(0, 1, 2, 3, 4), ran);
        assertEquals(0, q.load()[0]);
    }

    @Test
    void aReadTheThreadsRefuseIsAnsweredAndFreesItsPlace() {
        ManualPool pool = new ManualPool();
        pool.refusing = true;
        ReadQueue q = new ReadQueue(pool, 1);
        List<String> out = new ArrayList<>();
        q.submit(() -> out.add("read"), () -> out.add("busy"));
        q.submit(() -> out.add("read"), () -> out.add("busy"));
        assertEquals(List.of("busy", "busy"), out);
        assertEquals(0, q.load()[0]);
    }

    @Test
    void aSessionsHistoryReadsRunSixAtOnceSoAFivePenChartIsReadSideBySide() {
        ManualPool pool = new ManualPool();
        // (The sessions' reads as the gateway makes them.)
        ReadQueue q = ReadQueue.Sessions.reads(pool).acquire("s1");
        for (int i = 0; i < 8; i++) {
            q.submit(() -> {}, () -> {});
        }
        assertEquals(ReadQueue.READS_RUNNING, pool.given.size());
        assertEquals(6, ReadQueue.READS_RUNNING);
        assertEquals(2, q.load()[1], "the rest wait for the session's places");
    }

    @Test
    void aSessionsChartsShareOneQueueGoneWithTheLast() {
        ReadQueue.Sessions s = new ReadQueue.Sessions(new ManualPool(), ReadQueue.READS_RUNNING);
        ReadQueue a = s.acquire("s1");
        assertSame(a, s.acquire("s1"));
        s.acquire("s2");
        s.release("s1");
        assertEquals(2, s.size());
        s.release("s1");
        assertEquals(1, s.size());
    }

    @Test
    void aChartClosedWhileItsReadsHangLeavesTheirPlacesTakenForTheSessionsNextChart() {
        // (Three reads of a historian that hangs hold the session's three places; the chart closes.)
        ManualPool pool = new ManualPool();
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        ReadQueue.Sessions s = new ReadQueue.Sessions(pool, 3, now::get);
        ReadQueue first = s.acquire("s1");
        for (int i = 0; i < 3; i++) {
            first.submit(() -> { }, () -> { }, () -> false, () -> { }, 10_000);
        }
        s.release("s1");
        assertEquals(1, s.size(), "kept while its places are taken");
        // (Another chart of the session opens: the same queue, its reads behind the hung ones.)
        ReadQueue second = s.acquire("s1");
        assertSame(first, second);
        List<String> out = new ArrayList<>();
        second.submit(() -> out.add("next"), () -> out.add("busy"), () -> false, () -> out.add("dropped"), 20_000);
        assertEquals(3, pool.given.size(), "no fourth place");
        assertEquals(1, second.load()[1]);
        // (One hung read ends: the waiting read takes its place.)
        pool.runOne();
        assertEquals(3, pool.given.size());
        assertEquals(0, second.load()[1]);
        s.release("s1");
        assertEquals(1, s.size());
        // (The other two reach their deadline and give their places back; the last one returns.)
        now.set(10_000);
        s.tick();
        assertEquals(1, s.size(), "one place still taken");
        while (!pool.given.isEmpty()) {
            pool.runOne();
        }
        assertEquals(List.of("next"), out);
        assertEquals(0, s.size(), "gone once nothing holds a place");
        // (A chart opened now gets a fresh queue.)
        org.junit.jupiter.api.Assertions.assertNotSame(first, s.acquire("s1"));
    }

    @Test
    void aClosedSessionsQueueGoesOnceItsHungReadsPassTheirDeadline() {
        ManualPool pool = new ManualPool();
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        ReadQueue.Sessions s = new ReadQueue.Sessions(pool, 3, now::get);
        ReadQueue q = s.acquire("s1");
        for (int i = 0; i < 3; i++) {
            q.submit(() -> { }, () -> { }, () -> false, () -> { }, 5_000);
        }
        s.release("s1");
        assertEquals(1, s.size());
        now.set(5_000);
        s.tick();
        // (The reads still hold their threads, counted by QueryThreads; the session's allowance is back.)
        assertEquals(0, s.size());
        pool.runOne();
        assertEquals(0, s.size());
        assertEquals(0, s.acquire("s1").load()[0], "a fresh queue, its three places free");
    }

    @Test
    void aChartThatShutsDownTakesItsWaitingReadsOutOfTheQueueAtOnce() {
        // (Two charts of one session: one read running, the stopped chart's two waiting behind it
        // and one of the other chart's.)
        ManualPool pool = new ManualPool();
        ReadQueue.Sessions s = new ReadQueue.Sessions(pool, 1);
        ReadQueue q = s.acquire("s1");
        s.acquire("s1");
        java.util.concurrent.atomic.AtomicBoolean stopped = new java.util.concurrent.atomic.AtomicBoolean();
        List<String> out = new ArrayList<>();
        q.submit(() -> out.add("running"), () -> { });
        q.submit(() -> out.add("a"), () -> { }, stopped::get, () -> out.add("a dropped"), Long.MAX_VALUE);
        q.submit(() -> out.add("b"), () -> { }, stopped::get, () -> out.add("b dropped"), Long.MAX_VALUE);
        q.submit(() -> out.add("other"), () -> { }, () -> false, () -> out.add("other dropped"), Long.MAX_VALUE);
        assertEquals(3, s.waiting());
        stopped.set(true);
        s.release("s1");
        // (Dropped now, not when the next read is queued or the running one ends.)
        assertEquals(List.of("a dropped", "b dropped"), out);
        assertEquals(1, s.waiting(), "the other chart's read still waits");
        assertEquals(1, s.size());
        while (!pool.given.isEmpty()) {
            pool.runOne();
        }
        assertEquals(List.of("a dropped", "b dropped", "running", "other"), out);
    }

    @Test
    void waitingIsBoundedPerSessionAndOnTheWholeGateway() {
        ManualPool pool = new ManualPool();
        java.util.concurrent.atomic.AtomicInteger all = new java.util.concurrent.atomic.AtomicInteger();
        ReadQueue a = new ReadQueue(pool, 1, 3, all, 5);
        ReadQueue b = new ReadQueue(pool, 1, 3, all, 5);
        List<String> out = new ArrayList<>();
        for (int i = 0; i < 5; i++) {
            a.submit(() -> out.add("a"), () -> out.add("a busy"));
        }
        // (One running, three waiting, the fifth refused at once.)
        assertEquals(List.of("a busy"), out);
        for (int i = 0; i < 4; i++) {
            b.submit(() -> out.add("b"), () -> out.add("b busy"));
        }
        // (b: one running; two waiting fill the gateway's five; the last refused.)
        assertEquals(List.of("a busy", "b busy"), out);
        assertEquals(5, all.get());
        while (!pool.given.isEmpty()) {
            pool.runOne();
        }
        assertEquals(0, all.get());
    }

    @Test
    void aReadNoLongerWantedLeavesTheQueueWithoutRunning() {
        ManualPool pool = new ManualPool();
        ReadQueue q = new ReadQueue(pool, 1);
        java.util.concurrent.atomic.AtomicBoolean replaced = new java.util.concurrent.atomic.AtomicBoolean();
        List<String> out = new ArrayList<>();
        q.submit(() -> out.add("first"), () -> out.add("busy"));
        for (int i = 0; i < 3; i++) {
            q.submit(() -> out.add("old"), () -> out.add("busy"), replaced::get, () -> out.add("dropped"));
        }
        assertEquals(3, q.load()[1]);
        replaced.set(true);
        q.purge();
        assertEquals(List.of("dropped", "dropped", "dropped"), out);
        assertEquals(0, q.load()[1]);
        // (One replaced while waiting, found when its turn comes: skipped, the next one runs.)
        java.util.concurrent.atomic.AtomicBoolean late = new java.util.concurrent.atomic.AtomicBoolean();
        q.submit(() -> out.add("late"), () -> out.add("busy"), late::get, () -> out.add("skipped"));
        q.submit(() -> out.add("next"), () -> out.add("busy"));
        late.set(true);
        pool.runOne();
        pool.runOne();
        assertEquals(List.of("dropped", "dropped", "dropped", "first", "skipped", "next"), out);
        assertEquals(0, q.load()[0]);
    }

    @Test
    void thousandsOfWaitingReadsRefusedAfterAShutdownUnwindWithoutRecursion() {
        ManualPool pool = new ManualPool();
        ReadQueue q = new ReadQueue(pool, 1, 200_000, new java.util.concurrent.atomic.AtomicInteger(), 200_000);
        int[] busy = {0};
        q.submit(() -> { }, () -> busy[0]++);
        for (int i = 0; i < 100_000; i++) {
            q.submit(() -> { }, () -> busy[0]++);
        }
        pool.refusing = true;
        pool.runOne();
        assertEquals(100_000, busy[0]);
        assertEquals(0, q.load()[0]);
        assertEquals(0, q.load()[1]);
    }

    @Test
    void sessionQueuesForOtherWorkRunTheirOwnShareOnTheirOwnThreads() {
        // (Saved charts, browse and search: a pool of their own, never the query threads.)
        ManualPool queries = new ManualPool();
        ManualPool work = new ManualPool();
        ReadQueue.Sessions reads = new ReadQueue.Sessions(queries, ReadQueue.READS_RUNNING);
        ReadQueue.Sessions others = new ReadQueue.Sessions(work, 2);
        ReadQueue q = others.acquire("s1");
        for (int i = 0; i < 5; i++) {
            q.submit(() -> { }, () -> { });
        }
        assertEquals(2, work.given.size());
        assertEquals(3, q.load()[1]);
        assertEquals(0, queries.given.size());
        assertEquals(0, reads.size());
        others.release("s1");
    }

    @Test
    void aReadStillRunningPastItsDeadlineGivesItsPlaceBackOnceOnly() {
        ManualPool pool = new ManualPool();
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        ReadQueue q = new ReadQueue(pool, 3, 1000, new java.util.concurrent.atomic.AtomicInteger(), 10_000, now::get);
        List<String> ran = new ArrayList<>();
        // (Three reads of a historian that never answers hold the session's three places.)
        for (int i = 0; i < 3; i++) {
            q.submit(() -> ran.add("hung"), () -> { }, () -> false, () -> { }, 2_000);
        }
        q.submit(() -> ran.add("healthy"), () -> { }, () -> false, () -> { }, 60_000);
        assertEquals(1, q.load()[1], "the healthy read waits");
        q.tick();
        assertEquals(1, q.load()[1], "before the deadline nothing moves");
        now.set(2_000);
        q.tick();
        assertEquals(0, q.load()[1], "the healthy read took a place given back");
        assertEquals(4, pool.given.size(), "on a thread of its own: the hung ones still hold theirs");
        // (The healthy read runs and ends; the hung ones end much later: no place is given back twice.)
        pool.given.remove(3).run();
        assertEquals(List.of("healthy"), ran);
        while (!pool.given.isEmpty()) {
            pool.runOne();
        }
        assertEquals(0, q.load()[0]);
        q.submit(() -> ran.add("next"), () -> { });
        assertEquals(1, pool.given.size());
        assertEquals(1, q.load()[0]);
    }

    @Test
    void aReadWithoutADeadlineKeepsItsPlaceUntilItEnds() {
        ManualPool pool = new ManualPool();
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        ReadQueue q = new ReadQueue(pool, 1, 1000, new java.util.concurrent.atomic.AtomicInteger(), 10_000, now::get);
        q.submit(() -> { }, () -> { });
        q.submit(() -> { }, () -> { });
        now.set(Long.MAX_VALUE - 1);
        q.tick();
        assertEquals(1, q.load()[1]);
    }

    @Test
    void aReadTheThreadsTakeUpPastItsDeadlineOrNoLongerWantedIsDroppedNotRun() {
        ManualPool pool = new ManualPool();
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(1_000);
        ReadQueue q = new ReadQueue(pool, 3, 1000, new java.util.concurrent.atomic.AtomicInteger(), 10_000, now::get);
        List<String> out = new ArrayList<>();
        boolean[] gone = {false};
        // (Handed to the shared threads at once, then left in their own queue.)
        q.submit(() -> out.add("late write"), () -> out.add("busy"), () -> false, () -> out.add("dropped late"), 2_000);
        q.submit(() -> out.add("replaced"), () -> out.add("busy"), () -> gone[0], () -> out.add("dropped gone"));
        q.submit(() -> out.add("read"), () -> out.add("busy"), () -> false, () -> out.add("dropped"), 5_000);
        assertEquals(3, pool.given.size());
        now.set(2_000);
        gone[0] = true;
        while (!pool.given.isEmpty()) {
            pool.runOne();
        }
        assertEquals(List.of("dropped late", "dropped gone", "read"), out);
        assertEquals(0, q.load()[0], "every place given back");
    }

    @Test
    void aPlaceGivenBackByItsDeadlineWhileTheThreadsRefuseTheReadIsGivenBackOnce() {
        // (The threads are asked, the read's deadline comes and a tick gives its place back, then
        // the threads refuse it: the place was passed on once, by the tick.)
        java.util.concurrent.atomic.AtomicLong now = new java.util.concurrent.atomic.AtomicLong(0);
        java.util.concurrent.atomic.AtomicReference<ReadQueue> queue = new java.util.concurrent.atomic.AtomicReference<>();
        List<Runnable> given = new ArrayList<>();
        Executor pool = r -> {
            if (now.get() == 0) {
                now.set(200);
                queue.get().tick();
                throw new RejectedExecutionException("full");
            }
            given.add(r);
        };
        ReadQueue q = new ReadQueue(pool, 1, ReadQueue.WAITING, new java.util.concurrent.atomic.AtomicInteger(),
            ReadQueue.WAITING_ALL, now::get);
        queue.set(q);
        List<String> out = new ArrayList<>();
        q.submit(() -> out.add("ran"), () -> out.add("refused"), () -> false, () -> out.add("dropped"), 100);
        assertEquals(List.of("refused"), out);
        assertEquals(0, q.load()[0], "no place taken, none given back twice");
        // (The session still has one place: of the next two reads one runs, one waits.)
        q.submit(() -> out.add("a"), () -> out.add("refused a"));
        q.submit(() -> out.add("b"), () -> out.add("refused b"));
        assertEquals(1, given.size());
        assertEquals(1, q.load()[0]);
        assertEquals(1, q.load()[1]);
    }
}
