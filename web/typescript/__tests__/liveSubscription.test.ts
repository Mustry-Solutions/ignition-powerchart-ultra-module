import { LIVE_LATE_MS, LiveHost, LivePen, LiveSubscription } from '../component/LiveSubscription';
import { LoadCount } from '../component/LoadCount';

const T0 = Date.UTC(2026, 10, 30, 12, 0, 0);

interface Sent {
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

/** A subscription with the requests it made and what it told its host. */
function harness() {
    const sent: Sent[] = [];
    const told = { lost: 0, resubscribe: 0, refused: [] as string[][], failed: [] as string[][], toasts: [] as string[] };
    let mounted = true;
    const host: LiveHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            expect(op).toBe('live');
            sent.push({ payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        mounted: () => mounted,
        toast: (t) => told.toasts.push(t),
        lost: () => { told.lost++; },
        resubscribe: () => { told.resubscribe++; },
        refused: (keys) => told.refused.push(keys),
        failed: (keys) => told.failed.push(keys)
    };
    const count = new LoadCount();
    const live = new LiveSubscription(host, count);
    return { live, sent, told, count, unmount: () => { mounted = false; } };
}

const A: LivePen = { id: 'p1', path: '[default]A' };
const B: LivePen = { id: 'p2', path: '[default]B' };

/** Lets the answers' promise callbacks run. */
const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('generations', () => {
    test('switching delivery modes orders the requests without replacing the pen', async () => {
        const h = harness();
        h.live.sync([A], 500);
        h.live.sync([A], 0);
        h.live.sync([A], 1000);
        expect(h.sent.map(({ payload }) => [payload.gen, payload.interval])).toEqual([[1, 500], [2, 0], [3, 1000]]);
        expect(h.live.owns(A.id, 1)).toBe(true);
        h.sent[1].resolve({ subscribed: 0 });
        await settle();
        expect(h.told.failed).toEqual([]);
        h.live.heard(1);
        h.live.heard(3);
        expect(h.told.lost).toBe(1); // the old reply did not stop the current subscription
    });

    test('a new set of pens is a new generation, numbered from 1 per load; a new interval alone keeps it', () => {
        const h = harness();
        expect(h.live.sync([A], 1000)).toBe(true);
        expect(h.sent[0].payload).toEqual({ loadId: h.count.loadId, gen: 1, pens: [{ key: 'p1', path: '[default]A' }], interval: 1000 });
        expect(h.live.sync([A], 1000)).toBe(false);
        expect(h.sent).toHaveLength(1);
        h.live.sync([A], 500);
        expect(h.sent[1].payload.gen).toBe(1);
        h.live.sync([A, B], 500);
        expect(h.sent[2].payload.gen).toBe(2);
        h.live.sync([A, B], 500, true);
        expect(h.sent[3].payload.gen).toBe(3);
        h.live.dispose();
    });

    test('a batch is a pen\'s from the generation that subscribed it on: a pen beside it, or moved to another tag', () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.sync([A, B], 1000);
        // p1 stays subscribed since generation 1; p2 only since 2.
        expect(h.live.owns('p1', 1)).toBe(true);
        expect(h.live.owns('p2', 1)).toBe(false);
        expect(h.live.owns('p2', 2)).toBe(true);
        h.live.sync([{ id: 'p1', path: '[default]C' }, B], 1000);
        expect(h.live.owns('p1', 2)).toBe(false);
        expect(h.live.owns('p1', 3)).toBe(true);
        expect(h.live.owns('p3', 3)).toBe(false);
        h.live.dispose();
    });

    test('another chart on screen subscribes its pens anew, the same ones too', () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.reset();
        expect(h.live.owns('p1', 1)).toBe(false);
        expect(h.live.sync([A], 1000)).toBe(true);
        expect(h.sent[1].payload.gen).toBe(2);
        expect(h.live.owns('p1', 1)).toBe(false);
        expect(h.live.owns('p1', 2)).toBe(true);
        h.live.dispose();
    });

    test('leaving ends the subscription with a generation of its own; a chart that never subscribed sends nothing', () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.dispose();
        expect(h.sent[1].payload).toEqual({ loadId: h.count.loadId, gen: 2, pens: [] });
        const never = harness();
        never.live.dispose();
        expect(never.sent).toHaveLength(0);
    });
});

describe('the gateway\'s answer', () => {
    test('pens it refused are told, only those still subscribed by that generation; an older generation\'s answer is not used', async () => {
        const h = harness();
        h.live.sync([A, B], 1000);
        h.sent[0].resolve({ gen: 1, applied: true, subscribed: 1, refused: ['p2', 'gone', 7] });
        await settle();
        expect(h.told.refused).toEqual([['p2']]);
        h.live.sync([A], 1000);
        h.live.sync([A, B], 1000);
        // (The answer to generation 2 comes after 3 was sent.)
        h.sent[1].resolve({ gen: 2, applied: true, refused: ['p1'] });
        // Not applied (a newer load's was): nothing told.
        h.sent[2].resolve({ gen: 3, applied: false, refused: ['p1'] });
        await settle();
        expect(h.told.refused).toEqual([['p2']]);
        h.live.dispose();
    });

    test('a failed subscription says so on its pens and is tried again: 10 s, then twice as long; a refusal is said, not retried', async () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.sent[0].reject(Object.assign(new Error('offline'), { code: 'offline' }));
        await settle();
        expect(h.told.failed).toEqual([['p1']]);
        // (No pens subscribed meanwhile: the heartbeat subscribes nothing again of its own.)
        h.live.sync([], 1000);
        jest.advanceTimersByTime(9_999);
        expect(h.told.resubscribe).toBe(0);
        jest.advanceTimersByTime(1);
        expect(h.told.resubscribe).toBe(1);
        // Failed again (a batch says so): 20 s; failures meanwhile wait for the same retry.
        h.live.failed(['p1']);
        h.live.failed(['p1']);
        expect(h.told.failed).toHaveLength(3);
        jest.advanceTimersByTime(19_999);
        expect(h.told.resubscribe).toBe(1);
        jest.advanceTimersByTime(1);
        expect(h.told.resubscribe).toBe(2);
        // Values came again: the next failure waits 10 s again.
        h.live.working();
        h.live.failed(['p1']);
        jest.advanceTimersByTime(10_000);
        expect(h.told.resubscribe).toBe(3);
        // A refusal (too many pens): said, not retried.
        h.live.sync([A, B], 1000);
        h.sent.at(-1)!.reject(Object.assign(new Error('Too many pens.'), { code: 'limit' }));
        await settle();
        expect(h.told.toasts).toEqual(['Live values are off: Too many pens.']);
        h.live.sync([], 1000);
        jest.advanceTimersByTime(120_000);
        expect(h.told.resubscribe).toBe(3);
        h.live.dispose();
    });

    test('an older generation\'s failure is not retried, and nothing is retried once the chart is gone', async () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.sync([A, B], 1000);
        h.sent[0].reject(Object.assign(new Error('offline'), { code: 'offline' }));
        await settle();
        expect(h.told.failed).toHaveLength(0);
        h.live.failed(['p1']);
        h.unmount();
        jest.advanceTimersByTime(120_000);
        expect(h.told.resubscribe).toBe(0);
        h.live.dispose();
    });
});

describe('message numbers and the heartbeat', () => {
    test('numbers one after the other are nothing; a number skipped, or one from 1 again, may have lost values', () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.heard(1);
        h.live.heard(2);
        expect(h.told.lost).toBe(0);
        h.live.heard(4);
        expect(h.told.lost).toBe(1);
        h.live.heard(1);
        expect(h.told.lost).toBe(2);
        // (A message without a number says nothing of the numbers.)
        h.live.heard(undefined);
        h.live.heard(2);
        expect(h.told.lost).toBe(2);
        h.live.dispose();
    });

    test('a long silence subscribes again, at most every LIVE_LATE_MS, and the first message after it may have lost values', () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.heard(1);
        jest.advanceTimersByTime(LIVE_LATE_MS);
        expect(h.told.resubscribe).toBe(0);
        jest.advanceTimersByTime(5000);
        expect(h.told.resubscribe).toBe(1);
        jest.advanceTimersByTime(LIVE_LATE_MS - 5000);
        expect(h.told.resubscribe).toBe(1);
        jest.advanceTimersByTime(10_000);
        expect(h.told.resubscribe).toBe(2);
        h.live.heard(2);
        expect(h.told.lost).toBe(1);
        h.live.heard(3);
        expect(h.told.lost).toBe(1);
        h.live.dispose();
    });

    test('no message is expected while nothing is subscribed', () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.live.sync([], 1000);
        jest.advanceTimersByTime(5 * LIVE_LATE_MS);
        expect(h.told.resubscribe).toBe(0);
        // (An empty message late after that is no loss: nothing was expected.)
        h.live.heard(1);
        expect(h.told.lost).toBe(0);
        // Subscribed again: the first message is expected within a heartbeat from now, not from before.
        h.live.sync([A], 1000);
        jest.advanceTimersByTime(LIVE_LATE_MS);
        h.live.heard(2);
        expect(h.told.lost).toBe(0);
        h.live.dispose();
    });

    test('a subscription the gateway answers with no pen subscribed (every one refused) expects no message; a transient failure keeps its retry', async () => {
        const h = harness();
        h.live.sync([A], 1000);
        h.sent[0].resolve({ gen: 1, applied: true, subscribed: 0, refused: ['p1'] });
        await settle();
        expect(h.told.refused).toEqual([['p1']]);
        // The gateway sends nothing for it: the silence subscribes nothing again, and is no loss.
        jest.advanceTimersByTime(10 * LIVE_LATE_MS);
        expect(h.told.resubscribe).toBe(0);
        h.live.heard(1);
        expect(h.told.lost).toBe(0);
        // A pen beside it that is subscribed: messages are expected again.
        h.live.sync([A, B], 1000);
        h.sent[1].resolve({ gen: 2, applied: true, subscribed: 1, refused: ['p1'] });
        await settle();
        jest.advanceTimersByTime(LIVE_LATE_MS + 5000);
        expect(h.told.resubscribe).toBe(1);
        h.live.dispose();
        // An older generation's answer of none subscribed does not stop the watch of a newer one.
        const o = harness();
        o.live.sync([A], 1000);
        o.live.sync([A, B], 1000);
        o.sent[0].resolve({ gen: 1, applied: true, subscribed: 0, refused: ['p1'] });
        await settle();
        jest.advanceTimersByTime(LIVE_LATE_MS + 5000);
        expect(o.told.resubscribe).toBe(1);
        o.live.dispose();
        // A subscription that failed for now (busy) is still tried again.
        const f = harness();
        f.live.sync([A], 1000);
        f.sent[0].reject(Object.assign(new Error('busy'), { code: 'busy' }));
        await settle();
        expect(f.told.failed).toEqual([['p1']]);
        jest.advanceTimersByTime(10_000);
        expect(f.told.resubscribe).toBe(1);
        f.live.dispose();
    });
});
