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
    void aSessionsChartsShareOneQueueGoneWithTheLast() {
        ReadQueue.Sessions s = new ReadQueue.Sessions(new ManualPool());
        ReadQueue a = s.acquire("s1");
        assertSame(a, s.acquire("s1"));
        s.acquire("s2");
        s.release("s1");
        assertEquals(2, s.size());
        s.release("s1");
        assertEquals(1, s.size());
    }
}
