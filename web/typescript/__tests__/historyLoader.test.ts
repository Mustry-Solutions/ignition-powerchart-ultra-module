import { Comparison } from '../chart/compare';
import { HistoryLoader, LIVE_HELD_CHART, QUERY_DEBOUNCE_MS, noteAggregated, wasAggregatedFor, LIVE_HELD_PEN, LIVE_SKIPPED_READ_MS, LoaderHost, LoaderPen, LoaderState, LoaderView } from '../component/HistoryLoader';
import { LIVE_LATE_MS } from '../component/LiveSubscription';
import { settled } from '../chart/series';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

/** A chart as the loader sees it, with the requests it made and what it said. */
function harness(over: { pens?: LoaderPen[]; span?: number; comparisons?: Comparison[]; deferred?: boolean } = {}) {
    let comparisons = over.comparisons ?? [];
    const span = over.span ?? 10 * MIN;
    let pens: LoaderPen[] = over.pens ?? [{ id: 'p1', path: '[default]Tank/Level', discrete: false }];
    let width = 800;
    const state: LoaderState = {
        chart: { start: T0 - span, end: T0, live: true }, data: {}, compare: {}, loading: 0, loaded: null
    };
    const sent: Sent[] = [];
    const said = { toasts: [] as string[], failed: [] as string[], afterRead: 0, covered: 0, recovered: 0, updates: 0 };
    let gen = 0;
    // (Deferred: updates wait to be committed together, as React batches them, their callbacks after.)
    const queued: Array<{ fn: (s: LoaderState) => Partial<LoaderState> | null; done?: () => void }> = [];
    const commit = () => {
        const batch = queued.splice(0);
        for (const u of batch) { const p = u.fn(state); if (p) Object.assign(state, p); }
        for (const u of batch) u.done?.();
    };
    const view = (): LoaderView => ({
        chart: state.chart, pens,
        width, comparisons, maxRange: Infinity, tz: 'UTC'
    });
    const host: LoaderHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        view,
        state: () => state,
        // (Called twice, as React's StrictMode does: an update has no effects of its own.)
        update: (fn, done) => {
            said.updates++;
            if (over.deferred) { queued.push({ fn, done }); return; }
            fn(state); const p = fn(state); if (p) Object.assign(state, p); done?.();
        },
        generation: () => gen,
        mounted: () => true,
        penName: (id) => id,
        toast: (t) => said.toasts.push(t),
        failed: (t) => said.failed.push(t),
        recovered: () => { said.recovered++; },
        afterRead: () => { said.afterRead++; },
        covered: () => { said.covered++; }
    };
    const loader = new HistoryLoader(host);
    const ops = (op: string) => sent.filter((s) => s.op === op);
    return {
        state, sent, said, loader, ops, commit,
        nextChart: () => { gen++; loader.reset(); },
        setPens: (p: LoaderPen[]) => { pens = p; },
        setComparisons: (c: Comparison[]) => { comparisons = c; },
        setWidth: (w: number) => { width = w; }
    };
}

const raw = (t: number[], v: number[]) => ({ mode: 'raw', t, v });

/** Lets the replies' promise callbacks run. */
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

describe('a pen whose last read came aggregated', () => {
    test('tells the gateway it likely is again over a range no shorter with no more raw points, so it is not counted first', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        expect(first.payload.pens.some((p: { wasAggregated?: boolean }) => p.wasAggregated)).toBe(false);
        h.loader.onSeries(first.payload.seq, 'p1', { mode: 'agg', t: [T0 - 2 * MIN], v: [1], min: [1], max: [1] });
        h.loader.onSeries(first.payload.seq, 'p2', raw([T0 - MIN], [2]));
        first.resolve({});
        await settle();
        // A longer range: p1 likely aggregated again, p2 not known.
        h.state.chart = { start: T0 - 30 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const second = h.ops('history')[1];
        expect(second.payload.pens).toEqual([
            { key: 'p1', path: '[default]A', discrete: false, wasAggregated: true },
            { key: 'p2', path: '[default]B', discrete: false }]);
        h.loader.onSeries(second.payload.seq, 'p1', { mode: 'agg', t: [T0 - 2 * MIN], v: [1], min: [1], max: [1] });
        h.loader.onSeries(second.payload.seq, 'p2', raw([T0 - MIN], [2]));
        second.resolve({});
        await settle();
        // Zoomed in: counted again, as it may be raw now.
        h.state.chart = { start: T0 - 5 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')[2].payload.pens[0].wasAggregated).toBeUndefined();
        h.loader.dispose();
    });

    test('is kept by tag path, a raw read forgetting it, more raw points allowed not guessed', () => {
        const reads = new Map<string, { span: number; rawLimit: number }>();
        noteAggregated(reads, '[default]A', true, 60 * MIN, 1000);
        expect(wasAggregatedFor(reads, '[default]A', 60 * MIN, 1000)).toBe(true);
        expect(wasAggregatedFor(reads, '[default]A', 120 * MIN, 500)).toBe(true);
        expect(wasAggregatedFor(reads, '[default]A', 30 * MIN, 1000)).toBe(false);
        expect(wasAggregatedFor(reads, '[default]A', 60 * MIN, 2000)).toBe(false);
        expect(wasAggregatedFor(reads, '[default]B', 60 * MIN, 1000)).toBe(false);
        noteAggregated(reads, '[default]A', false, 60 * MIN, 1000);
        expect(wasAggregatedFor(reads, '[default]A', 60 * MIN, 1000)).toBe(false);
        for (let i = 0; i < 600; i++) noteAggregated(reads, `[default]T${i}`, true, MIN, 1000);
        expect(reads.size).toBe(500);
        expect(reads.has('[default]T0')).toBe(false);
    });
});

describe('a pen read aggregated, provisional first', () => {
    const agg = (v: number) => ({ mode: 'agg', t: [T0 - 2 * MIN, T0 - MIN], v: [v, v], min: [v, v], max: [v, v] });

    test('a pen\'s answer is a reading of the read on its way only once its update applied, never over the data before', () => {
        const h = harness({ deferred: true, pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', agg(5));
        // (Queued, not applied: a render now draws the data before, so the read's cover is none of it.)
        expect(h.loader.arrived('p1')).toBeUndefined();
        expect(h.loader.arrivedCover()).toBeUndefined();
        h.commit();
        // (In the state the data came in: the render that draws it reads it so, with no other render needed.)
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        expect(h.state.answered!.p1).toBe(read.payload.seq);
        expect(h.loader.arrived('p1')).toBe(T0 - MIN);
        expect(h.loader.arrivedCover()).toMatchObject({ end: T0 - MIN });
        // (A pen taken off leaves no answer behind: kept only for the pens the data holds.)
        h.loader.onSeries(read.payload.seq, 'p2', agg(6));
        h.commit();
        h.setPens([{ id: 'p2', path: '[default]B', discrete: false }]);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const next = h.ops('history')[1];
        h.loader.onSeries(next.payload.seq, 'p2', agg(7));
        h.commit();
        expect(Object.keys(h.state.data)).toEqual(['p2']);
        expect(h.state.answered).toEqual({ p2: next.payload.seq });
    });

    test('on a fixed range it is asked for, drawn at once while the pen still loads, and replaced by the pen\'s answer', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        expect(read.payload.provisional).toBe(true);
        jest.advanceTimersByTime(30);
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true, queryMs: 20 });
        expect(h.state.data.p1.data!.v).toEqual([3, 3]);
        // (Drawn up to when the read was made, not when they came.)
        expect(h.state.data.p1.data!.readAt).toBe(T0);
        expect(h.loader.arrived('p1')).toBeUndefined();
        expect(h.loader.arrivedCover()).toBeUndefined();
        expect(h.state.loads!.p1.loading).toBe(true);
        expect(h.state.loads!.p1.totalMs).toBeUndefined();
        jest.advanceTimersByTime(300);
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(5), queryMs: 120 });
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        // (The read's end: its averages reach to it.)
        expect(h.loader.arrived('p1')).toBe(T0 - MIN);
        // (What the read covers so far, for the brush table's rows of the pens that came.)
        expect(h.loader.arrivedCover()).toMatchObject({ start: T0 - 10 * MIN, end: T0 - MIN });
        // (Never held on to now as a whole read is: the others bring what was stored since.)
        expect(h.loader.arrivedCover()!.asOf).toBeUndefined();
        expect(h.state.loads!.p1).toMatchObject({ loading: false, totalMs: 330, queryMs: 120 });
        // (One after the pen's answer changes nothing.)
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(7), provisional: true });
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        read.resolve({});
        await settle();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
    });

    test('a pen that came reads as of the range on screen only: not once another is asked, nor slices of a range left', async () => {
        const two = [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }];
        const opened = async () => {
            const h = harness({ pens: two });
            h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
            h.loader.schedule(true);
            jest.advanceTimersByTime(0);
            const first = h.ops('history')[0];
            h.loader.onSeries(first.payload.seq, 'p1', agg(5));
            h.loader.onSeries(first.payload.seq, 'p2', agg(5));
            first.resolve({});
            await settle();
            // (Panned: p1's answer comes, p2's is on its way.)
            h.state.chart = { start: T0 - 30 * MIN, end: T0 - 21 * MIN, live: false };
            h.loader.schedule(false);
            jest.advanceTimersByTime(100);
            const panned = h.ops('history')[1];
            expect(panned.payload.provisional).toBe(true);
            h.loader.onSeries(panned.payload.seq, 'p1', agg(6));
            // (The read's end: its averages reach to it.)
            expect(h.loader.arrived('p1')).toBe(T0 - 21 * MIN);
            return { h, panned };
        };
        // (Panned on: its answer is of the range before until that one's read starts.)
        const on = await opened();
        on.h.state.chart = { start: T0 - 40 * MIN, end: T0 - 31 * MIN, live: false };
        on.h.loader.schedule(false);
        expect(on.h.loader.arrived('p1')).toBeUndefined();
        on.h.loader.dispose();
        // (Back to the range loaded before, the read still on its way: its slices are not drawn.)
        const back = await opened();
        back.h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        back.h.loader.schedule(false);
        jest.advanceTimersByTime(100);
        expect(back.h.ops('history')).toHaveLength(2);
        expect(back.h.loader.arrived('p1')).toBeUndefined();
        back.h.loader.onSeries(back.panned.payload.seq, 'p2', { ...agg(3), provisional: true });
        expect(back.h.state.data.p2.provisional).toBeUndefined();
        expect(back.h.state.data.p2.data!.v).toEqual([5, 5]);
        back.h.loader.dispose();
    });

    test('on a live chart, what a read on its way covers ends where the pens that came end: not at now, live values or a pause', async () => {
        const two = [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }];
        const h = harness({ pens: two });
        h.state.chart = { start: T0 - 10 * MIN, end: T0, live: true };
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', agg(5));
        expect(h.loader.arrivedCover()!.live).toBeUndefined();
        expect(h.loader.arrivedCover()!.end).toBe(T0);
        // (A live value, of a pen that came or one still loading: the cover is every pen's, so it stays.)
        h.loader.onLive({ p1: raw([T0 + 4000], [7]), p2: raw([T0 + 9000], [8]) }, h.ops('live')[0].payload.gen, []);
        expect(h.loader.arrivedCover()!.end).toBe(T0);
        // (Paused meanwhile: not held on to where it froze either.)
        h.loader.paused(T0 + 15_000);
        expect(h.loader.arrivedCover()!.coveredUntil).toBeUndefined();
        expect(h.loader.arrivedCover()!.end).toBe(T0);
        h.loader.onSeries(read.payload.seq, 'p2', agg(5));
        read.resolve({});
        await settle();
        h.loader.dispose();
    });

    test('a wider read\'s slices are not of a narrower range gone back to', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', agg(5));
        first.resolve({});
        await settle();
        // (Zoomed out over it, then back while that read is on its way.)
        h.state.chart = { start: T0 - 100 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(100);
        const wide = h.ops('history')[1];
        h.loader.onSeries(wide.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.provisional).toBeDefined();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(false);
        expect(h.state.data.p1.provisional).toBeUndefined();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        h.loader.dispose();
    });

    test('slices drawn go as the chart moves to a range not read yet, not once its read starts', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.provisional).toBeDefined();
        h.state.chart = { start: T0 - 30 * MIN, end: T0 - 21 * MIN, live: false };
        h.loader.schedule(false);
        expect(h.state.data.p1?.provisional).toBeUndefined();
        expect(h.state.data.p1?.data).toBeUndefined();
        h.loader.dispose();
    });

    test('slices whose update was still queued as the chart went back are not drawn', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }], deferred: true });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', agg(5));
        first.resolve({});
        await settle();
        h.commit();
        h.state.chart = { start: T0 - 30 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(100);
        h.commit();
        const wide = h.ops('history')[1];
        // (Their update queued, not committed, as the chart goes back.)
        h.loader.onSeries(wide.payload.seq, 'p1', { ...agg(3), provisional: true });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(false);
        h.commit();
        expect(h.state.data.p1.provisional).toBeUndefined();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        h.loader.dispose();
    });

    test('slices drawn go once the chart goes back to a range loaded before', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', agg(5));
        first.resolve({});
        await settle();
        h.state.chart = { start: T0 - 30 * MIN, end: T0 - 21 * MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(100);
        const panned = h.ops('history')[1];
        h.loader.onSeries(panned.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.provisional).toBeDefined();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(false);
        expect(h.state.data.p1.provisional).toBeUndefined();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        // (Asked again, as the component does on each of its updates: no update without slices to take.)
        const updates = h.said.updates;
        h.loader.schedule(false);
        h.loader.schedule(false);
        expect(h.said.updates).toBe(updates);
        h.loader.dispose();
    });

    test('a refresh of a range read before draws none over the line it has, a pen new to it still gets them', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', agg(5));
        first.resolve({});
        await settle();
        // (The clock's refresh of the same range at the same width: the line stays as it is until the answer.)
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const again = h.ops('history')[1];
        expect(again.payload.provisional).toBeUndefined();
        // (Each such pen says so: the gateway reads it none.)
        expect(again.payload.pens[0].noQuick).toBe(true);
        h.loader.onSeries(again.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.provisional).toBeUndefined();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        h.loader.onSeries(again.payload.seq, 'p1', agg(6));
        again.resolve({});
        await settle();
        // (A pen added: it has no line of this range, so its slices are asked for and drawn; the other's are not.)
        h.setPens([{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }]);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const added = h.ops('history')[2];
        expect(added.payload.provisional).toBe(true);
        expect(added.payload.pens.map((p: { noQuick?: boolean }) => p.noQuick)).toEqual([true, undefined]);
        h.loader.onSeries(added.payload.seq, 'p1', { ...agg(3), provisional: true });
        h.loader.onSeries(added.payload.seq, 'p2', { ...agg(4), provisional: true });
        expect(h.state.data.p1.provisional).toBeUndefined();
        expect(h.state.data.p2.data!.v).toEqual([4, 4]);
        h.loader.dispose();
    });

    test('a read replacing one of the same range draws none over a pen whose answer came in it', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        // (p1's answer came, p2's not yet, when a read of the same range at the same width replaces it.)
        h.loader.onSeries(first.payload.seq, 'p1', agg(5));
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const again = h.ops('history')[1];
        expect(again.payload.provisional).toBe(true);
        expect(again.payload.pens.map((p: { noQuick?: boolean }) => p.noQuick)).toEqual([true, undefined]);
        h.loader.onSeries(again.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.provisional).toBeUndefined();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        first.resolve({});
        again.resolve({});
        await settle();
        h.loader.dispose();
    });

    test('a pen whose line is only a gap in the range still gets slices from a read of the same range', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        // (Its last value and the gap after it before the range: nothing drawn in it.)
        h.loader.onSeries(first.payload.seq, 'p1', { mode: 'raw', t: [T0 - 20 * MIN, T0 - 15 * MIN], v: [1, null], q: [0, 3] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const again = h.ops('history')[1];
        expect(again.payload.pens.map((p: { noQuick?: boolean }) => p.noQuick)).toEqual([undefined, undefined]);
        first.resolve({});
        again.resolve({});
        await settle();
        h.loader.dispose();
    });

    test('a pen drawn as points with only a value before the range still gets slices from a read of the same range', async () => {
        const pens = [{ id: 'p1', path: '[default]A', discrete: false, marks: true }, { id: 'p2', path: '[default]B', discrete: false }];
        const h = harness({ pens });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        // (Its value before the range, held into it: a line draws it, points do not.)
        h.loader.onSeries(first.payload.seq, 'p1', { mode: 'raw', t: [T0 - 20 * MIN], v: [1], q: [0] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const again = h.ops('history')[1];
        expect(again.payload.pens.map((p: { noQuick?: boolean }) => p.noQuick)).toEqual([undefined, undefined]);
        first.resolve({});
        again.resolve({});
        await settle();
        h.loader.dispose();
    });

    test('a pen whose line came empty still gets slices from a read of the same range', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        // (p1 came with nothing stored; values may be stored since, so a read again draws its slices.)
        h.loader.onSeries(first.payload.seq, 'p1', { mode: 'agg', t: [], v: [], min: [], max: [] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const again = h.ops('history')[1];
        expect(again.payload.pens.map((p: { noQuick?: boolean }) => p.noQuick)).toEqual([undefined, undefined]);
        first.resolve({});
        again.resolve({});
        await settle();
        h.loader.dispose();
    });

    test('a pen its slices would not be drawn for (hidden, a calculation\'s input) is asked none', () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false, noQuick: true }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        expect(read.payload.provisional).toBeUndefined();
        expect(read.payload.pens[0].noQuick).toBe(true);
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1?.data).toBeUndefined();
        // (Beside a pen they are drawn for: asked for the read, not for it.)
        h.setPens([{ id: 'p1', path: '[default]A', discrete: false, noQuick: true }, { id: 'p2', path: '[default]B', discrete: false }]);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const both = h.ops('history')[1];
        expect(both.payload.provisional).toBe(true);
        expect(both.payload.pens.map((p: { noQuick?: boolean }) => p.noQuick)).toEqual([true, undefined]);
        h.loader.dispose();
    });

    test('a pen\'s answer is held up to when its read was made, before the others of that read came', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 + 10 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', agg(5));
        // (p2 still on its way: the chart keeps its read time until the read answers.)
        expect(h.state.data.p1.data!.readAt).toBe(T0);
        expect(h.state.loaded).toBeNull();
        h.loader.dispose();
    });

    test('a comparison\'s read has none: one that comes is no answer of it', async () => {
        const h = harness({ comparisons: [day] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', agg(5));
        const cmp = h.ops('history').find((x) => x.payload.stream === 'compare0')!;
        h.loader.onSeries(cmp.payload.seq, 'p1', { mode: 'agg', t: [T0 - day.shift - MIN], v: [3], min: [3], max: [3], provisional: true });
        expect(h.state.compare.day?.pens.p1).toBeUndefined();
        h.loader.onSeries(cmp.payload.seq, 'p1', raw([T0 - day.shift - MIN], [4]));
        cmp.resolve({});
        read.resolve({});
        await settle();
        expect(h.state.compare.day.pens.p1.v).toEqual([4]);
        h.loader.dispose();
    });

    test('a live chart does not ask for it, and one that comes is not drawn', () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        expect(read.payload.provisional).toBeUndefined();
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1?.data).toBeUndefined();
    });

    test('a pen whose answer is an error shows the error, not the provisional slices', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
        h.loader.onSeries(read.payload.seq, 'p1', { error: 'error', message: 'The historian failed.' });
        expect(h.state.data.p1.data).toBeUndefined();
        expect(h.state.data.p1.error?.message).toBe('The historian failed.');
        expect(h.state.loads!.p1.loading).toBe(false);
    });

    test('a pen that held live values is drawn provisional once the chart left live, and its answer keeps what it would without', async () => {
        // (Live, then a fixed range over the live value the historian has not stored: with and without the slices first.)
        const run = async (quick: boolean) => {
            const h = harness();
            h.loader.syncLive();
            h.loader.schedule(true);
            jest.advanceTimersByTime(0);
            const first = h.ops('history')[0];
            h.loader.onSeries(first.payload.seq, 'p1', { ...raw([T0 - 2 * MIN], [1]), stored: T0 - 2 * MIN });
            first.resolve({});
            await settle();
            h.loader.onLive({ p1: raw([T0 + 1000], [9]) }, h.ops('live')[0].payload.gen, []);
            jest.advanceTimersByTime(5000);
            // (Wider than the live read: one that it covers keeps its line, without slices.)
            h.state.chart = { start: T0 - 40 * MIN, end: T0 + 5000, live: false };
            h.loader.syncLive();
            h.loader.schedule(true);
            jest.advanceTimersByTime(0);
            const read = h.ops('history')[1];
            if (quick) {
                h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
                expect(h.state.data.p1.data!.v).toEqual([3, 3]);
            }
            h.loader.onSeries(read.payload.seq, 'p1', { ...agg(5), stored: T0 - MIN });
            read.resolve({});
            await settle();
            // (When it was read differs between the runs: the clock moves on.)
            const d = { ...h.state.data.p1.data!, readAt: undefined };
            h.loader.dispose();
            return d;
        };
        const plain = await run(false);
        expect(plain.t).toContain(T0 + 1000);
        expect(await run(true)).toEqual(plain);
    });

    test.each([false, true])('a read that fails after its slices came puts back what the pen showed before (updates committed later: %s)', async (deferred) => {
        const h = harness({ deferred });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        first.resolve({});
        await settle();
        h.commit();
        h.state.chart = { start: T0 - 20 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const second = h.ops('history')[1];
        h.loader.onSeries(second.payload.seq, 'p1', { ...agg(3), provisional: true });
        if (!deferred) expect(h.state.data.p1.data!.v).toEqual([3, 3]);
        second.reject({ code: 'timeout', message: 'No answer.' });
        await settle();
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([1]);
        // (Read again after the backoff: its own answer, and nothing put back over it.)
        jest.advanceTimersByTime(70_000);
        h.commit();
        const third = h.ops('history')[2];
        h.loader.onSeries(third.payload.seq, 'p1', { ...agg(3), provisional: true });
        h.loader.onSeries(third.payload.seq, 'p1', agg(5));
        third.resolve({});
        await settle();
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        h.loader.dispose();
    });

    test('live values that come while slices are drawn go on what the pen showed before them', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 10 * MIN, end: T0, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        first.resolve({});
        await settle();
        h.state.chart = { start: T0 - 20 * MIN, end: T0, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[1].payload.seq, 'p1', { ...agg(3), provisional: true });
        h.state.chart = { start: T0 - 20 * MIN, end: T0, live: true };
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onLive({ p1: raw([T0 + 1000], [9]) }, h.ops('live')[0].payload.gen, []);
        expect(h.state.data.p1.data!.v).toEqual([1, 9]);
        expect(h.state.data.p1.provisional).toBeUndefined();
        h.loader.dispose();
    });

    test.each([false, true])('slices and the pen\'s answer applied together leave the answer (updates committed later: %s)', async (deferred) => {
        const h = harness({ deferred });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
        h.loader.onSeries(read.payload.seq, 'p1', agg(5));
        h.commit();
        // (Each update worked out again over the same state gives the same: the answer last.)
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([5, 5]);
        expect(h.state.data.p1.provisional).toBeUndefined();
        h.loader.dispose();
    });

    test('slices that come once their read has failed are not drawn', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        first.resolve({});
        await settle();
        h.state.chart = { start: T0 - 20 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const second = h.ops('history')[1];
        second.reject({ code: 'timeout', message: 'No answer.' });
        await settle();
        h.loader.onSeries(second.payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.data!.v).toEqual([1]);
        expect(h.state.data.p1.provisional).toBeUndefined();
        h.loader.dispose();
    });

    test('a read that replaces one whose slices are drawn starts from what the pen showed before them', () => {
        const h = harness();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        h.state.chart = { start: T0 - 20 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[1].payload.seq, 'p1', { ...agg(3), provisional: true });
        expect(h.state.data.p1.data!.v).toEqual([3, 3]);
        // (Given up for a newer read before its answer came: its slices go with it.)
        h.state.chart = { start: T0 - 30 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.state.data.p1.data!.v).toEqual([1]);
        expect(h.state.data.p1.provisional).toBeUndefined();
        h.loader.dispose();
    });

    test('a pen the read sent nothing for after its slices shows the error', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', { ...agg(3), provisional: true });
        read.resolve({});
        await settle();
        expect(h.state.data.p1.data).toBeUndefined();
        expect(h.state.data.p1.error?.code).toBe('timeout');
        h.loader.dispose();
    });
});

describe('each pen\'s load: its spinner and times', () => {
    test('a pen loads from its ask to its data, then says its whole wait and the historian\'s query', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        expect(h.state.loads).toMatchObject({ p1: { loading: true }, p2: { loading: true } });
        jest.advanceTimersByTime(400);
        h.loader.onSeries(read.payload.seq, 'p1', { ...raw([T0 - MIN], [1]), queryMs: 250 });
        expect(h.state.loads!.p1).toEqual({ loading: false, totalMs: 400, queryMs: 250, path: '[default]A' });
        expect(h.state.loads!.p2.loading).toBe(true);
        // A pen the gateway sent nothing for stops loading, with no times.
        read.resolve({});
        await settle();
        expect(h.state.loads!.p2).toEqual({ loading: false, path: '[default]B' });
    });

    test('a read replaced by a newer one never stops the newer one\'s spinner; a pen keeps its last times while it loads again', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', { ...raw([T0 - MIN], [1]), queryMs: 5 });
        first.resolve({});
        await settle();
        h.state.chart = { start: T0 - 20 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const second = h.ops('history')[1];
        h.state.chart = { start: T0 - 30 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const third = h.ops('history')[2];
        expect(h.state.loads!.p1).toMatchObject({ loading: true, queryMs: 5 });
        second.resolve({});
        await settle();
        expect(h.state.loads!.p1.loading).toBe(true);
        h.loader.onSeries(third.payload.seq, 'p1', { ...raw([T0 - MIN], [2]), queryMs: 7 });
        expect(h.state.loads!.p1).toMatchObject({ loading: false, queryMs: 7 });
    });

    test('a pen whose read failed stops loading, its times gone', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', { error: 'busy', message: 'Busy.' });
        expect(h.state.loads!.p1).toEqual({ loading: false, path: '[default]Tank/Level' });
    });

    test('a read given up for one that asks nothing (a range wholly after now) stops its spinners at once', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        expect(h.state.loads!.p1.loading).toBe(true);
        h.state.chart = { start: T0 + 60 * MIN, end: T0 + 120 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.state.loads!.p1.loading).toBe(false);
        // (Its answer, coming later, changes nothing.)
        h.loader.onSeries(first.payload.seq, 'p1', { ...raw([T0 - MIN], [1]), queryMs: 5 });
        first.resolve({});
        await settle();
        expect(h.state.loads!.p1).toEqual({ loading: false, path: '[default]Tank/Level' });
    });

    test('a pen id given to another tag starts without the times of the tag it was', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', { ...raw([T0 - MIN], [1]), queryMs: 5 });
        first.resolve({});
        await settle();
        expect(h.state.loads!.p1.totalMs).toBeDefined();
        h.setPens([{ id: 'p1', path: '[default]Other', discrete: false }]);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.state.loads!.p1).toEqual({ loading: true, by: `h${h.ops('history')[1].payload.seq}`, path: '[default]Other' });
    });
});

describe('history reads', () => {
    test('a read superseded by a newer one is dropped, its streamed series too', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        // The range moves before the first read answers: a second read.
        h.state.chart = { start: T0 - 20 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const second = h.ops('history')[1];
        expect(second.payload.seq).toBeGreaterThan(first.payload.seq);
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 9 * MIN], [1]));
        expect(h.state.data.p1).toBeUndefined();
        first.resolve({});
        await settle();
        expect(h.state.loaded).toBeNull();
        h.loader.onSeries(second.payload.seq, 'p1', raw([T0 - 19 * MIN], [2]));
        second.resolve({});
        await settle();
        expect(h.state.data.p1.data!.v).toEqual([2]);
        expect(h.state.loaded).toMatchObject({ start: T0 - 20 * MIN, end: T0, live: true });
        expect(h.said.afterRead).toBe(1);
    });

    test('a reply for the chart that was on screen before is dropped', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const old = h.ops('history')[0];
        h.nextChart();
        h.loader.onSeries(old.payload.seq, 'p1', raw([T0 - MIN], [5]));
        old.resolve({});
        await settle();
        expect(h.state.data.p1).toBeUndefined();
        expect(h.state.loaded).toBeNull();
    });

    test('a pen the gateway sent nothing for is an error, not an empty curve', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].resolve({});
        await settle();
        expect(h.state.data.p1.error?.code).toBe('timeout');
    });

    test('a read again of some pens keeps the chart\'s read time: each of them is held to its own read', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { start: T0 - 10 * MIN, end: T0 - MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 2 * MIN], [1]));
        h.loader.onSeries(first.payload.seq, 'p2', { error: 'busy', message: 'Busy.' });
        first.resolve({});
        await settle();
        expect(h.state.loaded!.asOf).toBe(T0);
        jest.advanceTimersByTime(10_001);
        const again = h.ops('history')[1];
        expect(again.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2']);
        h.loader.onSeries(again.payload.seq, 'p2', raw([T0 - 2 * MIN], [2]));
        again.resolve({});
        await settle();
        expect(h.state.loaded!.asOf).toBe(T0);
        expect(h.state.data.p1.data!.readAt).toBe(T0);
        expect(h.state.data.p2.data!.readAt).toBeGreaterThan(T0);
        h.loader.dispose();
    });

    test('a pen a read again of others leaves out keeps the end of the read its answer came in', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - MIN], [1]));
        h.loader.onSeries(first.payload.seq, 'p2', { error: 'busy', message: 'Busy.' });
        first.resolve({});
        await settle();
        jest.advanceTimersByTime(10_001);
        const again = h.ops('history')[1];
        expect(again.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2']);
        // (Its live values after T0 are no averages of the read again's.)
        expect(h.loader.arrived('p1')).toBe(T0);
        expect(h.loader.arrived('p2')).toBeUndefined();
        h.loader.onSeries(again.payload.seq, 'p2', raw([T0 - MIN], [2]));
        expect(h.loader.arrived('p2')).toBe(again.payload.end);
        h.loader.dispose();
    });

    test('pens that streamed busy or timeout are not loaded: read again alone after the backoff, live or not; the others are', async () => {
        for (const live of [true, false]) {
            const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false },
                { id: 'p3', path: '[default]C', discrete: false }] });
            h.state.chart = { ...h.state.chart, live };
            h.loader.schedule(true);
            jest.advanceTimersByTime(0);
            const first = h.ops('history')[0];
            h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - MIN], [1]));
            h.loader.onSeries(first.payload.seq, 'p2', { error: 'busy', message: 'The gateway is busy. Try again in a moment.' });
            h.loader.onSeries(first.payload.seq, 'p3', { error: 'timeout', message: 'The historian did not answer in time.' });
            first.resolve({});
            await settle();
            expect(h.state.data.p1.data!.v).toEqual([1]);
            expect(h.state.data.p2.error?.code).toBe('busy');
            // Live ticks and schedules within the wait read nothing.
            for (let i = 0; i < 9; i++) {
                jest.advanceTimersByTime(1000);
                h.loader.schedule(false);
            }
            jest.advanceTimersByTime(500);
            expect(h.ops('history')).toHaveLength(1);
            // (A timer set while timers run starts a millisecond later on the fake clock.)
            jest.advanceTimersByTime(501);
            expect(h.ops('history')).toHaveLength(2);
            // Only the pens that did not come through, with the whole read's plan; p1 stays as it is.
            const second = h.ops('history')[1];
            expect(second.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2', 'p3']);
            expect([second.payload.rawLimit, second.payload.buckets]).toEqual([first.payload.rawLimit, first.payload.buckets]);
            // (In one step: a quick read first would take time from the read that timed out.)
            expect(first.payload.provisional).toBe(live ? undefined : true);
            expect(second.payload.provisional).toBeUndefined();
            expect(h.state.data.p1.data!.v).toEqual([1]);
            // Still busy: the next wait is twice as long (20 s).
            h.loader.onSeries(second.payload.seq, 'p2', { error: 'busy', message: 'busy' });
            h.loader.onSeries(second.payload.seq, 'p3', raw([T0 - MIN], [3]));
            second.resolve({});
            await settle();
            jest.advanceTimersByTime(19_999);
            expect(h.ops('history')).toHaveLength(2);
            jest.advanceTimersByTime(2);
            expect(h.ops('history')).toHaveLength(3);
            // Once every pen came through, nothing more is read.
            const third = h.ops('history')[2];
            expect(third.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2']);
            h.loader.onSeries(third.payload.seq, 'p2', raw([T0 - MIN], [1]));
            third.resolve({});
            await settle();
            jest.advanceTimersByTime(120_000);
            expect(h.ops('history')).toHaveLength(3);
            expect(h.state.data.p2.data!.v).toEqual([1]);
            expect(h.state.data.p3.data!.v).toEqual([3]);
            expect(h.state.data.p1.data!.v).toEqual([1]);
            h.loader.dispose();
        }
    });

    test('a read again of some pens keeps the others and their live values; a missing pen is owed too', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', { mode: 'agg', t: [T0 - 2 * MIN], v: [1], min: [1], max: [1] });
        // p2: nothing came at all.
        first.resolve({});
        await settle();
        expect(h.state.data.p2.error?.code).toBe('timeout');
        expect(h.state.loaded?.aggregated).toBe(true);
        // p1's live values come meanwhile.
        const gen = h.ops('live')[0].payload.gen;
        jest.advanceTimersByTime(5000);
        h.loader.onLive({ p1: raw([T0 + 4000], [7]) }, gen, [], [], 1);
        jest.advanceTimersByTime(5001);
        const again = h.ops('history')[1];
        expect(again.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2']);
        h.loader.onSeries(again.payload.seq, 'p2', raw([T0 - 2 * MIN], [2]));
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.v).toEqual([1, 7]);
        expect(h.state.data.p2.data!.v).toEqual([2]);
        // (p1 came aggregated: a zoom in still reads it finer.)
        expect(h.state.loaded?.aggregated).toBe(true);
        expect(h.said.afterRead).toBe(1);
        h.loader.dispose();
    });

    test('a read again owed after the range, the pens or the width changed reads the whole range', async () => {
        const pens = [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }];
        for (const change of ['range', 'pens', 'width'] as const) {
            const h = harness({ pens });
            h.state.chart = { start: T0 - 10 * MIN, end: T0, live: false };
            h.loader.schedule(true);
            jest.advanceTimersByTime(0);
            const first = h.ops('history')[0];
            h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - MIN], [1]));
            h.loader.onSeries(first.payload.seq, 'p2', { error: 'busy', message: 'busy' });
            first.resolve({});
            await settle();
            if (change === 'range') {
                // (A zoom the loaded range covers: no read of its own.)
                h.state.chart = { start: T0 - 5 * MIN, end: T0, live: false };
                h.loader.schedule(false);
            }
            if (change === 'pens') h.setPens([...pens, { id: 'p3', path: '[default]C', discrete: false }]);
            if (change === 'width') h.setWidth(1200);
            jest.advanceTimersByTime(10_001);
            const again = h.ops('history').at(-1)!;
            expect(again).not.toBe(first);
            expect(again.payload.pens.length).toBeGreaterThan(1);
            h.loader.dispose();
        }
    });

    test('a pen refused (not a passing failure) is not read again; another chart drops the read again owed', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', { error: 'forbidden', message: 'Not allowed.' });
        h.ops('history')[0].resolve({});
        await settle();
        jest.advanceTimersByTime(120_000);
        expect(h.ops('history')).toHaveLength(1);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[1].payload.seq, 'p1', { error: 'busy', message: 'busy' });
        h.ops('history')[1].resolve({});
        await settle();
        h.nextChart();
        jest.advanceTimersByTime(120_000);
        expect(h.ops('history')).toHaveLength(2);
    });

    test('a loaded range is not read again; a range beyond it is, after a short wait', () => {
        const h = harness();
        h.state.loaded = { start: T0 - 10 * MIN, end: T0, aggregated: false, width: 800, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(1);
        h.ops('history')[0].resolve({});
        // (The key is now known: within what is loaded only alarms and notes are asked about.)
        h.loader.schedule(false);
        jest.advanceTimersByTime(500);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.said.covered).toBe(1);
        h.state.chart = { start: T0 - 30 * MIN, end: T0, live: true };
        h.loader.schedule(false);
        jest.advanceTimersByTime(QUERY_DEBOUNCE_MS - 1);
        expect(h.ops('history')).toHaveLength(1);
        jest.advanceTimersByTime(1);
        expect(h.ops('history')).toHaveLength(2);
        expect(QUERY_DEBOUNCE_MS).toBe(100);
    });

    test('requests are numbered per load of the component, whatever the clock says', () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.state.chart = { start: T0 - 20 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const [a, b] = h.ops('history');
        expect([a.payload.seq, b.payload.seq]).toEqual([1, 2]);
        expect(a.payload.loadId).toBe(b.payload.loadId);
        // The tab reloads after the clock stepped back: a new load counts from 1 under its own id.
        jest.setSystemTime(T0 - 3_600_000);
        const again = harness();
        again.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const c = again.ops('history')[0];
        expect(c.payload.seq).toBe(1);
        expect(c.payload.loadId).not.toBe(a.payload.loadId);
        // A series of the earlier load, with the same number, is not this load's.
        again.loader.onSeries(1, 'p1', raw([T0 - MIN], [9]), a.payload.loadId);
        expect(again.state.data.p1).toBeUndefined();
        again.loader.onSeries(1, 'p1', raw([T0 - MIN], [3]), c.payload.loadId);
        expect(again.state.data.p1.data!.v).toEqual([3]);
    });

    test('a failed read says why', async () => {
        const h = harness();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].reject(new Error('historian down'));
        await settle();
        expect(h.said.failed).toEqual(['Could not load the data: historian down']);
        expect(h.state.loading).toBe(0);
    });

    test('a live chart whose read failed waits before it reads the same again: 10 s, then longer', async () => {
        const h = harness();
        // (The chart follows the clock, then a second passes: the loader's short wait is within it.)
        const tick = () => {
            const now = Date.now();
            h.state.chart = { start: now - 10 * MIN, end: now, live: true };
            h.loader.schedule(false);
            jest.advanceTimersByTime(1000);
        };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].reject(Object.assign(new Error('The historian is busy.'), { code: 'busy' }));
        await settle();
        // The clock moves on every second: no read for 10 seconds.
        for (let i = 0; i < 10; i++) tick();
        expect(h.ops('history')).toHaveLength(1);
        tick();
        expect(h.ops('history')).toHaveLength(2);
        h.ops('history')[1].reject(Object.assign(new Error('The historian is busy.'), { code: 'busy' }));
        await settle();
        // Then 20 seconds (from when it failed, 200 ms after the read started).
        for (let i = 0; i < 20; i++) tick();
        expect(h.ops('history')).toHaveLength(2);
        tick();
        expect(h.ops('history')).toHaveLength(3);
        h.ops('history')[2].reject(new Error('down'));
        await settle();
        // Another span (a zoom) or a forced read reads at once.
        jest.advanceTimersByTime(1000);
        h.state.chart = { start: Date.now() - 5 * MIN, end: Date.now(), live: true };
        h.loader.schedule(false);
        jest.advanceTimersByTime(200);
        expect(h.ops('history')).toHaveLength(4);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(5);
        // A read that comes through starts the count again: 10 seconds after the next failure.
        h.loader.onSeries(h.ops('history')[4].payload.seq, 'p1', raw([Date.now() - MIN], [1]));
        h.ops('history')[4].resolve({});
        await settle();
        expect(h.said.failed).toHaveLength(3);
        h.state.chart = { start: Date.now() - 10 * MIN, end: Date.now(), live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[5].reject(new Error('down'));
        await settle();
        for (let i = 0; i < 10; i++) tick();
        expect(h.ops('history')).toHaveLength(6);
        tick();
        expect(h.ops('history')).toHaveLength(7);
    });

    test('a whole read that did not come through (busy, timeout) is made again after the backoff, also on a fixed range never loaded; what it said goes once a read comes through', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 3 * 60 * MIN, end: T0 - 2 * 60 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].reject(Object.assign(new Error('The historian is busy.'), { code: 'busy' }));
        await settle();
        expect(h.said.failed).toEqual(['Could not load the data: The historian is busy. Trying again.']);
        expect(h.state.loaded).toBeNull();
        jest.advanceTimersByTime(9_999);
        expect(h.ops('history')).toHaveLength(1);
        jest.advanceTimersByTime(1 + 200);
        expect(h.ops('history')).toHaveLength(2);
        // No answer in time again: twice as long.
        h.ops('history')[1].reject(Object.assign(new Error('The historian did not answer in time.'), { code: 'timeout' }));
        await settle();
        jest.advanceTimersByTime(19_999);
        expect(h.ops('history')).toHaveLength(2);
        jest.advanceTimersByTime(1 + 200);
        expect(h.ops('history')).toHaveLength(3);
        expect(h.said.recovered).toBe(0);
        const third = h.ops('history')[2];
        h.loader.onSeries(third.payload.seq, 'p1', raw([T0 - 150 * MIN], [7]));
        third.resolve({});
        await settle();
        expect(h.state.data.p1.data!.v).toEqual([7]);
        expect(h.said.recovered).toBe(1);
        // Read: nothing more, and nothing more to take away.
        jest.advanceTimersByTime(120_000);
        h.loader.schedule(false);
        expect(h.ops('history')).toHaveLength(3);
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[3].resolve({});
        await settle();
        expect(h.said.recovered).toBe(1);
    });

    test('a refresh of a range already loaded that did not come through stays owed through the backoff: read again, its warning gone after it', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 3 * 60 * MIN, end: T0 - 2 * 60 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const first = h.ops('history')[0];
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - 150 * MIN], [1]));
        first.resolve({});
        await settle();
        expect(h.state.loaded).not.toBeNull();
        // The final read once the range's end settled (forced: what was loaded covers the range).
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[1].reject(Object.assign(new Error('The historian is busy.'), { code: 'busy' }));
        await settle();
        expect(h.said.failed).toEqual(['Could not load the data: The historian is busy. Trying again.']);
        // (What was loaded before covers the range: an ordinary schedule reads nothing.)
        h.loader.schedule(false);
        jest.advanceTimersByTime(9_000);
        expect(h.ops('history')).toHaveLength(2);
        jest.advanceTimersByTime(1_000 + 1);
        expect(h.ops('history')).toHaveLength(3);
        const again = h.ops('history')[2];
        h.loader.onSeries(again.payload.seq, 'p1', raw([T0 - 150 * MIN, T0 - 130 * MIN], [1, 2]));
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.v).toEqual([1, 2]);
        expect(h.said.recovered).toBe(1);
    });

    test('the chart\'s clock reads a range ending after now, but not while a failed read waits, nor ever one the gateway refused', async () => {
        const h = harness();
        // Today, to 16:00 at noon.
        h.state.chart = { start: T0 - 12 * 60 * MIN, end: T0 + 4 * 60 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - MIN], [1]));
        h.ops('history')[0].resolve({});
        await settle();
        // The clock, 30 s later: read.
        jest.advanceTimersByTime(30_000);
        expect(h.loader.clockRead()).toBe(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(2);
        h.ops('history')[1].reject(Object.assign(new Error('busy'), { code: 'busy' }));
        await settle();
        // Every 5 s through the backoff: the clock reads nothing; the loader's own read again comes after it.
        jest.advanceTimersByTime(5000);
        expect(h.loader.clockRead()).toBe(false);
        jest.advanceTimersByTime(4000);
        expect(h.loader.clockRead()).toBe(false);
        expect(h.ops('history')).toHaveLength(2);
        jest.advanceTimersByTime(1001);
        expect(h.ops('history')).toHaveLength(3);
        expect(h.loader.refusedShown()).toBe(false);
        // That read is refused: neither the loader nor the clock asks it again (and the brush table says so: refusedShown).
        h.ops('history')[2].reject(Object.assign(new Error('Not allowed here.'), { code: 'forbidden' }));
        await settle();
        expect(h.loader.refusedShown()).toBe(true);
        for (let i = 0; i < 24; i++) {
            jest.advanceTimersByTime(5000);
            h.loader.clockRead();
        }
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(3);
        // The same range and pens read again (a pan away and back): no longer refused while that read
        // waits to start or is on its way, though the clock still leaves it; refused again once it is.
        h.loader.schedule(true);
        expect(h.loader.refusedShown()).toBe(false);
        expect(h.loader.clockRead()).toBe(false);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(4);
        expect(h.loader.refusedShown()).toBe(false);
        h.ops('history')[3].reject(Object.assign(new Error('Not allowed here.'), { code: 'forbidden' }));
        await settle();
        expect(h.loader.refusedShown()).toBe(true);
        jest.advanceTimersByTime(120_000);
        // Another range is read, and the clock reads that one again.
        h.state.chart = { start: T0 - 6 * 60 * MIN + 120_000, end: T0 + 4 * 60 * MIN, live: false };
        expect(h.loader.refusedShown()).toBe(false);
        expect(h.loader.clockRead()).toBe(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(5);
        h.loader.dispose();
    });

    test('a refusal ends the brush wait in a zoom that reused the read, without refusing a fresh read of the zoom', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 60 * MIN, end: T0 - 10 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.state.chart = { start: T0 - 45 * MIN, end: T0 - 10 * MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(QUERY_DEBOUNCE_MS);
        expect(h.ops('history')).toHaveLength(1);
        h.ops('history')[0].reject(Object.assign(new Error('Not allowed here.'), { code: 'forbidden' }));
        await settle();
        expect(h.loader.refusedShown()).toBe(true);
        h.loader.schedule(false);
        expect(h.loader.refusedShown()).toBe(false);
        jest.advanceTimersByTime(QUERY_DEBOUNCE_MS);
        expect(h.ops('history')).toHaveLength(2);
        h.loader.dispose();
    });

    test('the brush wait follows the live edge through a pause, then stays at the paused end', () => {
        const h = harness();
        const start = h.state.chart.start;
        h.loader.schedule(true);
        jest.advanceTimersByTime(5000);
        const end = T0 + 5000;
        h.state.chart = { start: start + 5000, end, live: true };
        h.loader.schedule(false);
        expect(h.loader.askedRange()).toEqual({ start, end });
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.paused(end);
        h.loader.schedule(false);
        jest.advanceTimersByTime(1000);
        h.state.chart = { ...h.state.chart, end: T0 - MIN };
        h.loader.schedule(false);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.loader.askedRange()).toEqual({ start, end });
        h.loader.dispose();
    });

    test('the range a read on its way asks stays its own through a zoom into it, on to the range\'s end when it reads to now', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 60 * MIN, end: T0 - 10 * MIN, live: false };
        // (A read about to start: the range on screen.)
        h.loader.schedule(true);
        expect(h.loader.askedRange()).toEqual({ start: T0 - 60 * MIN, end: T0 - 10 * MIN });
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(1);
        // (Zoomed in a little while it is on its way: covered by it, no new read, and the range asked is still the read's.)
        h.state.chart = { start: T0 - 45 * MIN, end: T0 - 10 * MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(200);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.loader.askedRange()).toEqual({ start: T0 - 60 * MIN, end: T0 - 10 * MIN });
        h.ops('history')[0].resolve({});
        await settle();
        // (A range ending after now, read up to now: asked on to its end, the rest after now.)
        h.state.chart = { start: T0 - 60 * MIN, end: T0 + 60 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.loader.askedRange()).toEqual({ start: T0 - 60 * MIN, end: T0 + 60 * MIN });
        // (Zoomed into it while it is on its way, to an end before its own: still on to the end it was made for.)
        h.state.chart = { start: T0 - 45 * MIN, end: T0 + 10 * MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(200);
        expect(h.ops('history')).toHaveLength(2);
        expect(h.loader.askedRange()).toEqual({ start: T0 - 60 * MIN, end: T0 + 60 * MIN });
        // (Panned on beyond it while it is on its way: the read about to start replaces it, so the range on screen.)
        h.state.chart = { start: T0 - 200 * MIN, end: T0 - 150 * MIN, live: false };
        const updates = h.said.updates;
        h.loader.schedule(false);
        expect(h.said.updates).toBeGreaterThan(updates);
        expect(h.loader.askedRange()).toEqual({ start: T0 - 200 * MIN, end: T0 - 150 * MIN });
        h.loader.dispose();
    });

    test('a refresh that did not come through is not read again once the chart shows another range: that range is read as usual', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 3 * 60 * MIN, end: T0 - 2 * 60 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].resolve({});
        await settle();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[1].reject(Object.assign(new Error('busy'), { code: 'busy' }));
        await settle();
        // Zoomed in within what was loaded (raw: it covers the narrower range).
        h.state.loaded = { ...h.state.loaded!, aggregated: false };
        h.state.chart = { start: T0 - 170 * MIN, end: T0 - 140 * MIN, live: false };
        jest.advanceTimersByTime(60_000);
        expect(h.ops('history')).toHaveLength(2);
    });

    test('a whole read refused is not made again on its own; one for another chart or range drops the read again owed', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 3 * 60 * MIN, end: T0 - 2 * 60 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].reject(Object.assign(new Error('Not allowed.'), { code: 'forbidden' }));
        await settle();
        expect(h.said.failed).toEqual(['Could not load the data: Not allowed.']);
        jest.advanceTimersByTime(120_000);
        expect(h.ops('history')).toHaveLength(1);
        // Busy, then another chart before the wait is over: the read again is not made for it.
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[1].reject(Object.assign(new Error('busy'), { code: 'busy' }));
        await settle();
        h.nextChart();
        jest.advanceTimersByTime(120_000);
        expect(h.ops('history')).toHaveLength(2);
    });

    test('a fixed range whose read failed reads again when it changes', async () => {
        const h = harness();
        h.state.chart = { start: T0 - 20 * MIN, end: T0 - 10 * MIN, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].reject(new Error('down'));
        await settle();
        h.state.chart = { start: T0 - 30 * MIN, end: T0 - 20 * MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(200);
        expect(h.ops('history')).toHaveLength(2);
    });
});

describe('live values', () => {
    test('values that arrive before the history are kept and added once it comes', async () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const live = h.ops('live')[0];
        const read = h.ops('history')[0];
        h.loader.onLive({ p1: raw([T0 + 1000], [7]) }, live.payload.gen, []);
        expect(h.state.data.p1).toBeUndefined();
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - 5 * MIN], [3]));
        expect(h.state.data.p1.data!.t).toEqual([T0 - 5 * MIN, T0 + 1000]);
    });

    test('a live value before the history, both updates committed together: the value is drawn after the history', async () => {
        const h = harness({ deferred: true });
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const live = h.ops('live')[0];
        const read = h.ops('history')[0];
        // (The live batch's update is queued first and finds no history; the history's comes in the same batch.)
        h.loader.onLive({ p1: raw([T0 + 1000], [99]) }, live.payload.gen, []);
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        h.commit();
        expect(h.state.data.p1.data!.t).toEqual([T0 - 5 * MIN, T0 + 1000]);
        expect(h.state.data.p1.data!.v).toEqual([1, 99]);
        // Nothing is left behind for a later read to find: the next batch follows on.
        h.loader.onLive({ p1: raw([T0 + 2000], [100]) }, live.payload.gen, []);
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([1, 99, 100]);
    });

    test('a live value after the history, both updates committed together, is drawn once', async () => {
        const h = harness({ deferred: true });
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const live = h.ops('live')[0];
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        h.loader.onLive({ p1: raw([T0 + 1000], [99]) }, live.payload.gen, []);
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([1, 99]);
    });

    test('while a pen is read again, its live values go on drawing on what is on screen', async () => {
        const h = harness({ deferred: true });
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        const live = h.ops('live')[0];
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - 5 * MIN], [1]));
        h.ops('history')[0].resolve();
        await settle();
        h.commit();
        // A second read starts (a zoom while live); a value comes before its history.
        h.state.chart = { start: T0 - 20 * MIN, end: T0, live: true };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.commit();
        h.loader.onLive({ p1: raw([T0 + 1000], [99]) }, live.payload.gen, []);
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([1, 99]);
        h.loader.onSeries(h.ops('history')[1].payload.seq, 'p1', raw([T0 - 15 * MIN, T0 - 5 * MIN], [0, 1]));
        h.commit();
        expect(h.state.data.p1.data!.v).toEqual([0, 1, 99]);
    });

    test('an update called twice (React StrictMode) keeps each batch once: every batch held before the history comes', async () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const live = h.ops('live')[0];
        const read = h.ops('history')[0];
        for (let i = 0; i < 600; i++) h.loader.onLive({ p1: raw([T0 + 1000 + i], [i]) }, live.payload.gen, []);
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - 5 * MIN], [3]));
        const t = h.state.data.p1.data!.t;
        expect(t).toHaveLength(601);
        expect(t[1]).toBe(T0 + 1000);
        expect(h.state.data.p1.data!.overrun).toBeUndefined();
    });

    /** Live values of `n` points from `from`, one a millisecond. */
    const batch = (from: number, n: number) => raw(Array.from({ length: n }, (_, i) => from + i), Array.from({ length: n }, (_, i) => i % 7));

    test('values held for a pen past its budget are dropped and read again once; a read that holds them takes the mark away', async () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const gen = h.ops('live')[0].payload.gen;
        const read = h.ops('history')[0];
        // Five batches of 5,000 values while the pen's history is slow to come: past LIVE_HELD_PEN.
        for (let i = 0; i < 5; i++) h.loader.onLive({ p1: batch(T0 + 1000 + i * 5000, 5000) }, gen, [], [], i + 1);
        expect(4 * 5000).toBeLessThanOrEqual(LIVE_HELD_PEN);
        expect(5 * 5000).toBeGreaterThan(LIVE_HELD_PEN);
        // The next batch, after the dropped ones: where the skipped time ends.
        h.loader.onLive({ p1: batch(T0 + 30_000, 10) }, gen, [], [], 6);
        // The history comes: what was held after the drop is drawn, the dropped values are not, and the pen says so.
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - 5 * MIN], [3]));
        read.resolve({});
        await settle();
        const d = h.state.data.p1.data!;
        expect(d.t).toHaveLength(11);
        expect(d.t[1]).toBe(T0 + 30_000);
        expect(d.overrun).toBe(true);
        // One read again for them, LIVE_SKIPPED_READ_MS after the drop (a minute after it started, on the clock the values came by).
        jest.setSystemTime(T0 + MIN - LIVE_SKIPPED_READ_MS);
        h.state.chart = { start: T0 - 9 * MIN, end: T0 + MIN, live: true };
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        const again = h.ops('history');
        expect(again).toHaveLength(2);
        h.loader.onSeries(again[1].payload.seq, 'p1', raw([T0 - MIN, T0 + 1000, T0 + 15_000, T0 + 30_000], [1, 0, 4, 0]));
        again[1].resolve({});
        await settle();
        expect(h.state.data.p1.data!.overrun).toBeUndefined();
        expect(h.state.data.p1.data!.t).toContain(T0 + 15_000);
        expect(h.said.toasts).toEqual([]);
    });

    test('dropped held values the history read again does not show stored are said once', async () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const gen = h.ops('live')[0].payload.gen;
        for (let i = 0; i < 5; i++) h.loader.onLive({ p1: batch(T0 + 1000 + i * 5000, 5000) }, gen, [], [], i + 1);
        h.loader.onLive({ p1: batch(T0 + 30_000, 10) }, gen, [], [], 6);
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        const again = h.ops('history')[1];
        // (The historian has not stored them.)
        h.loader.onSeries(again.payload.seq, 'p1', raw([T0 - MIN], [1]));
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.overrun).toBe(true);
        expect(h.said.toasts).toEqual(['Live values of p1 came faster than the chart can take: some were skipped, '
            + 'and the history read again does not show that all of them were stored.']);
    });

    test('the chart\'s budget: past it the pen holding the most has its held values dropped, the others keep theirs', async () => {
        const ids = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'];
        const h = harness({ pens: ids.map((id) => ({ id, path: `[default]${id}`, discrete: false })) });
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const gen = h.ops('live')[0].payload.gen;
        const read = h.ops('history')[0];
        // Each pen within its own budget, all six together past the chart's; p4 holds the most.
        h.loader.onLive(Object.fromEntries(ids.map((id) => [id, batch(T0 + 1000, id === 'p4' ? 18_000 : 17_000)])), gen, [], [], 1);
        expect(5 * 17_000 + 18_000).toBeGreaterThan(LIVE_HELD_CHART);
        expect(5 * 17_000).toBeLessThanOrEqual(LIVE_HELD_CHART);
        for (const id of ids) h.loader.onSeries(read.payload.seq, id, raw([T0 - 5 * MIN], [3]));
        read.resolve({});
        await settle();
        expect(h.state.data.p4.data!.t).toHaveLength(1);
        expect(h.state.data.p4.data!.overrun).toBe(true);
        for (const id of ids.filter((x) => x !== 'p4')) {
            expect(h.state.data[id].data!.t).toHaveLength(17_001);
            expect(h.state.data[id].data!.overrun).toBeUndefined();
        }
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        expect(h.ops('history')).toHaveLength(2);
    });

    test('live subscriptions count from 1 per load, and a batch of another load is dropped', async () => {
        const h = harness();
        h.loader.syncLive();
        const live = h.ops('live')[0];
        expect(live.payload.gen).toBe(1);
        expect(typeof live.payload.loadId).toBe('string');
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - MIN], [1]));
        h.loader.onLive({ p1: raw([T0 + 1000], [8]) }, live.payload.gen, [], [], undefined, 'an-earlier-load');
        expect(h.state.data.p1.data!.t).toEqual([T0 - MIN]);
        h.loader.onLive({ p1: raw([T0 + 1000], [8]) }, live.payload.gen, [], [], undefined, live.payload.loadId);
        expect(h.state.data.p1.data!.t).toEqual([T0 - MIN, T0 + 1000]);
    });

    test('a batch of an older subscription is dropped', async () => {
        const h = harness();
        h.loader.syncLive();
        const first = h.ops('live')[0].payload.gen;
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - MIN], [1]));
        // Another chart, with another tag under the same pen id.
        h.nextChart();
        h.loader.syncLive();
        h.loader.onLive({ p1: raw([T0 + 1000], [9]) }, first, []);
        expect(h.state.data.p1.data!.v).toEqual([1]);
    });

    /** A live chart with p1's history on screen. */
    const liveChart = () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - MIN], [1]));
        return h;
    };

    test('a pen added beside one that stays keeps the values on their way for the one that stays', () => {
        const h = liveChart();
        const first = h.ops('live')[0].payload.gen;
        h.setPens([{ id: 'p1', path: '[default]Tank/Level', discrete: false }, { id: 'p2', path: '[default]Tank/Temp', discrete: false }]);
        h.loader.syncLive();
        expect(h.ops('live')[1].payload.gen).toBeGreaterThan(first);
        // A batch sent before the gateway applied the new set: p1's pulse is kept.
        h.loader.onLive({ p1: raw([T0 + 1000, T0 + 2000], [1, 0]) }, first, []);
        expect(h.state.data.p1.data!.t).toEqual([T0 - MIN, T0 + 1000, T0 + 2000]);
    });

    test('a zoom that only changes how often values come keeps the generation', () => {
        const h = liveChart();
        const first = h.ops('live')[0];
        h.state.chart = { start: T0 - 120 * MIN, end: T0, live: true };
        h.loader.syncLive();
        const second = h.ops('live')[1];
        expect(second.payload.interval).not.toBe(first.payload.interval);
        expect(second.payload.gen).toBe(first.payload.gen);
        // Nothing changed at all: nothing is sent.
        h.loader.syncLive();
        expect(h.ops('live')).toHaveLength(2);
    });

    test('replacing a tag in the editor while Live drops both old history and old live messages', async () => {
        const h = liveChart();
        const first = h.ops('live')[0].payload.gen;
        const old = h.ops('history')[0];
        h.loader.reset();
        delete h.state.data.p1;
        h.setPens([{ id: 'p1', path: '[default]Tank/Temp', discrete: false }]);
        h.loader.schedule(false);
        h.loader.syncLive();
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[1];
        const live = h.ops('live')[1];
        expect(read.payload.pens[0].path).toBe('[default]Tank/Temp');
        expect(live.payload.pens).toEqual([{ key: 'p1', path: '[default]Tank/Temp' }]);
        h.loader.onSeries(old.payload.seq, 'p1', raw([T0 - 1000], [88]));
        h.loader.onLive({ p1: raw([T0 + 1000], [99]) }, first, []);
        old.resolve({});
        await settle();
        expect(h.state.data.p1).toBeUndefined();
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - MIN], [20]));
        read.resolve({});
        await settle();
        h.loader.onLive({ p1: raw([T0 + 2000], [21]) }, live.payload.gen, []);
        expect(h.state.chart.live).toBe(true);
        expect(h.state.data.p1.data!.v).toEqual([20, 21]);
        h.loader.dispose();
    });

    test('a pen moved to another tag drops what was on its way for the old tag', () => {
        const h = liveChart();
        const first = h.ops('live')[0].payload.gen;
        h.setPens([{ id: 'p1', path: '[default]Tank/Temp', discrete: false }]);
        h.loader.syncLive();
        h.loader.onLive({ p1: raw([T0 + 1000], [55]) }, first, []);
        expect(h.state.data.p1.data!.v).toEqual([1]);
        h.loader.onLive({ p1: raw([T0 + 2000], [21]) }, h.ops('live')[1].payload.gen, []);
        expect(h.state.data.p1.data!.v).toEqual([1, 21]);
    });

    test('a refused tag says so, a failed subscription is tried again', () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - MIN], [1]));
        const gen = h.ops('live')[0].payload.gen;
        h.loader.onLive({}, gen, [], ['p1']);
        expect(h.state.data.p1.error?.code).toBe('liveFailed');
        jest.advanceTimersByTime(10_000);
        expect(h.ops('live')).toHaveLength(2);
        h.loader.onLive({}, h.ops('live')[1].payload.gen, ['p1']);
        expect(h.state.data.p1.error?.code).toBe('forbidden');
    });

    test('a pen the subscription refused says so, unless its history says why already; an older generation\'s answer is not used', async () => {
        const h = harness({ pens: [{ id: 'p1', path: '[default]Tank/Level', discrete: false }, { id: 'p2', path: '[other]X', discrete: false }] });
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.onSeries(h.ops('history')[0].payload.seq, 'p1', raw([T0 - MIN], [1]));
        h.state.data = { ...h.state.data, p2: { error: { code: 'forbidden', message: 'Not inside the roots.' } } };
        const first = h.ops('live')[0];
        // A new set of pens before the first answer: that answer is no longer this chart's.
        h.loader.syncLive(true);
        first.resolve({ gen: first.payload.gen, applied: true, subscribed: 0, refused: ['p1', 'p2'] });
        await settle();
        expect(h.state.data.p1.error).toBeUndefined();
        const second = h.ops('live')[1];
        second.resolve({ gen: second.payload.gen, applied: true, subscribed: 0, refused: ['p1', 'p2'] });
        await settle();
        expect(h.state.data.p1.error).toEqual({ code: 'forbidden', message: 'Live values are off: this tag is not allowed here.' });
        // (Its history stays drawn.)
        expect(h.state.data.p1.data?.v).toEqual([1]);
        expect(h.state.data.p2.error?.message).toBe('Not inside the roots.');
    });

    test('a pen the subscription refuses while provisional slices are drawn says so on what it holds as its own', async () => {
        const h = harness();
        h.loader.syncLive();
        const first = h.ops('live')[0];
        h.state.data = { p1: { data: { mode: 'agg', t: [T0 - MIN], v: [3], provisional: true }, provisional: { was: { data: raw([T0 - 2 * MIN], [1]) } } } } as never;
        first.resolve({ gen: first.payload.gen, applied: true, subscribed: 0, refused: ['p1'] });
        await settle();
        // (The slices go with their read: the refusal stays with the pen.)
        const own = settled(h.state.data.p1);
        expect(own?.error?.code).toBe('forbidden');
        expect(own?.data?.v).toEqual([1]);
        h.loader.dispose();
    });

    test('a failed subscription while provisional slices are drawn says so on what the pen holds as its own', () => {
        const h = harness();
        h.loader.syncLive();
        const gen = h.ops('live')[0].payload.gen;
        h.state.data = { p1: { data: { mode: 'agg', t: [T0 - MIN], v: [3], provisional: true }, provisional: { was: { data: raw([T0 - 2 * MIN], [1]) } } } } as never;
        h.loader.onLive({}, gen, [], ['p1']);
        const own = settled(h.state.data.p1);
        expect(own?.error?.code).toBe('liveFailed');
        expect(own?.data?.v).toEqual([1]);
        h.loader.dispose();
    });

    test('nothing is subscribed while the chart is not live, and leaving ends the subscription', () => {
        const h = harness();
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.syncLive();
        expect(h.ops('live')[0].payload.pens).toEqual([]);
        h.loader.dispose();
        expect(h.ops('live')[1].payload.pens).toEqual([]);
    });
});

const day: Comparison = { key: 'day', index: 0, shift: 24 * 60 * MIN, label: 'Previous day', tag: '-1d', source: 'preset' };

describe('comparisons', () => {

    test('each comparison is read on its own and moved forward by its shift', async () => {
        const h = harness({ comparisons: [day] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].resolve({});
        await settle();
        const cmp = h.ops('history')[1];
        expect(cmp.payload.stream).toBe('compare0');
        expect(cmp.payload.start).toBe(T0 - 10 * MIN - day.shift);
        h.loader.onSeries(cmp.payload.seq, 'p1', raw([T0 - day.shift - MIN], [4]));
        cmp.resolve({});
        await settle();
        expect(h.state.compare.day.pens.p1.t).toEqual([T0 - MIN]);
        expect(h.state.compare.day.shift).toBe(day.shift);
    });

    test('the chart\'s history and its comparisons share one count; another chart drops a comparison\'s reply on its way', async () => {
        const h = harness({ comparisons: [day] });
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const [own, cmp] = h.ops('history');
        expect([own.payload.seq, cmp.payload.seq]).toEqual([1, 2]);
        expect(cmp.payload.loadId).toBe(own.payload.loadId);
        // A series of the comparison's number is the comparison's, never the chart's own.
        h.loader.onSeries(cmp.payload.seq, 'p1', raw([T0 - day.shift - MIN], [4]));
        h.loader.onSeries(own.payload.seq, 'p1', raw([T0 - MIN], [1]));
        expect(h.state.data.p1.data!.v).toEqual([1]);
        // Another chart before the comparison answered: its reply is dropped, and the next reads count on.
        h.nextChart();
        cmp.resolve({});
        await settle();
        expect(h.state.compare.day).toBeUndefined();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const [own2, cmp2] = h.ops('history').slice(2);
        expect(own2.payload.seq).toBeGreaterThan(cmp.payload.seq);
        expect(cmp2.payload.seq).toBe(own2.payload.seq + 1);
        h.loader.onSeries(cmp2.payload.seq, 'p1', raw([T0 - day.shift - 2 * MIN], [5]));
        cmp2.resolve({});
        await settle();
        expect(h.state.compare.day.pens.p1.v).toEqual([5]);
        h.loader.dispose();
    });

    /** A chart with two pens and the previous day, its history answered, and the comparison's first read. */
    async function compared(live: boolean) {
        const h = harness({ comparisons: [day], pens: [{ id: 'p1', path: '[default]A', discrete: false }, { id: 'p2', path: '[default]B', discrete: false }] });
        h.state.chart = { ...h.state.chart, live };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const hist = h.ops('history')[0];
        h.loader.onSeries(hist.payload.seq, 'p1', raw([T0 - MIN], [1]));
        h.loader.onSeries(hist.payload.seq, 'p2', raw([T0 - MIN], [2]));
        hist.resolve({});
        await settle();
        const cmp = h.ops('history')[1];
        expect(cmp.payload.stream).toBe('compare0');
        return { h, cmp, compares: () => h.ops('history').filter((x) => x.payload.stream === 'compare0') };
    }

    test('a comparison pen that answered busy is not covered: read again alone after the backoff, live or not, said once', async () => {
        for (const live of [true, false]) {
            const { h, cmp, compares } = await compared(live);
            h.loader.onSeries(cmp.payload.seq, 'p1', raw([T0 - day.shift - MIN], [4]));
            h.loader.onSeries(cmp.payload.seq, 'p2', { error: 'busy', message: 'The gateway is busy. Try again in a moment.' });
            cmp.resolve({});
            await settle();
            expect(h.state.compare.day.pens.p1.t).toEqual([T0 - MIN]);
            expect(h.state.compare.day.pens.p2).toBeUndefined();
            expect(h.said.toasts).toEqual([expect.stringContaining('No comparison (previous day) for p2 yet')]);
            // Schedules within the wait read nothing.
            for (let i = 0; i < 9; i++) {
                jest.advanceTimersByTime(1000);
                h.loader.schedule(false);
            }
            expect(compares()).toHaveLength(1);
            jest.advanceTimersByTime(1001);
            expect(compares()).toHaveLength(2);
            // Only the pen that did not come through, over the same range with the same plan.
            const second = compares()[1];
            expect(second.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2']);
            for (const k of ['start', 'end', 'rawLimit', 'buckets']) expect(second.payload[k]).toBe(cmp.payload[k]);
            // Still busy: said no more, the next wait twice as long; p1's comparison stays.
            h.loader.onSeries(second.payload.seq, 'p2', { error: 'timeout', message: 'The historian did not answer in time.' });
            second.resolve({});
            await settle();
            expect(h.said.toasts).toHaveLength(1);
            expect(h.state.compare.day.pens.p1.t).toEqual([T0 - MIN]);
            jest.advanceTimersByTime(19_000);
            h.loader.schedule(false);
            expect(compares()).toHaveLength(2);
            jest.advanceTimersByTime(1001);
            expect(compares()).toHaveLength(3);
            const third = compares()[2];
            expect(third.payload.pens.map((p: { key: string }) => p.key)).toEqual(['p2']);
            h.loader.onSeries(third.payload.seq, 'p2', raw([T0 - day.shift - 2 * MIN], [5]));
            third.resolve({});
            await settle();
            expect(h.state.compare.day.pens.p1.t).toEqual([T0 - MIN]);
            expect(h.state.compare.day.pens.p2.t).toEqual([T0 - 2 * MIN]);
            // Once every pen came through, nothing more is read for the same range.
            jest.advanceTimersByTime(120_000);
            if (!live) h.loader.schedule(false);
            expect(compares()).toHaveLength(3);
            h.loader.dispose();
        }
    });

    test('a comparison read that failed for a passing reason is read again after the backoff; a refusal is not', async () => {
        const { h, cmp, compares } = await compared(false);
        cmp.reject(Object.assign(new Error('The gateway is busy.'), { code: 'busy' }));
        await settle();
        expect(h.said.toasts).toEqual(['The comparison (previous day) could not be loaded: The gateway is busy. Trying again.']);
        h.loader.schedule(false);
        expect(compares()).toHaveLength(1);
        jest.advanceTimersByTime(10_001);
        expect(compares()).toHaveLength(2);
        expect(compares()[1].payload.pens).toHaveLength(2);
        compares()[1].reject(Object.assign(new Error('Not allowed.'), { code: 'forbidden' }));
        await settle();
        jest.advanceTimersByTime(120_000);
        h.loader.schedule(false);
        expect(compares()).toHaveLength(2);
        expect(h.said.toasts).toHaveLength(2);
        h.loader.dispose();
    });

    test('a comparison read on its way covers its range; a pan away reads anew, the pen owed then too', async () => {
        const { h, cmp, compares } = await compared(false);
        // On its way: the same range reads nothing more.
        h.loader.schedule(false);
        expect(compares()).toHaveLength(1);
        h.loader.onSeries(cmp.payload.seq, 'p1', raw([T0 - day.shift - MIN], [4]));
        h.loader.onSeries(cmp.payload.seq, 'p2', { error: 'busy', message: 'busy' });
        cmp.resolve({});
        await settle();
        // A pan before the wait is over: the history and the comparison of the new range, all pens.
        h.state.chart = { start: T0 - 30 * MIN, end: T0 - 20 * MIN, live: false };
        h.loader.schedule(false);
        jest.advanceTimersByTime(200);
        const hist = h.ops('history').filter((x) => x.payload.stream === undefined).at(-1)!;
        hist.resolve({});
        await settle();
        expect(compares()).toHaveLength(2);
        expect(compares()[1].payload.pens).toHaveLength(2);
        expect(compares()[1].payload.start).toBe(T0 - 30 * MIN - day.shift);
        // Its answer came through for both: the read again owed for the old range is not made.
        h.loader.onSeries(compares()[1].payload.seq, 'p1', raw([T0 - day.shift - 25 * MIN], [4]));
        h.loader.onSeries(compares()[1].payload.seq, 'p2', raw([T0 - day.shift - 25 * MIN], [5]));
        compares()[1].resolve({});
        await settle();
        jest.advanceTimersByTime(120_000);
        h.loader.schedule(false);
        expect(compares()).toHaveLength(2);
        h.loader.dispose();
    });
});

describe('a capsule of a view', () => {
    test('a zoom while its read is on its way, answered aggregated, reads the capsule again finer', async () => {
        const range = { start: T0 - 60 * MIN, end: T0 - 30 * MIN };
        const cap: Comparison = { key: 'cap:1', index: 0, shift: 2 * 60 * MIN, label: 'Capsule', tag: 'Capsule', source: 'capsule', range, width: 800 };
        const h = harness({ comparisons: [cap] });
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const compares = () => h.ops('history').filter((x) => x.payload.stream === 'compare0');
        expect(compares()).toHaveLength(1);
        // (A zoom: the same capsule drawn five times as wide.)
        h.setComparisons([{ ...cap, width: 4000 }]);
        h.loader.schedule(false);
        expect(compares()).toHaveLength(1);
        const first = compares()[0];
        h.loader.onSeries(first.payload.seq, 'p1', { mode: 'agg', t: [range.start - cap.shift], v: [1], min: [0], max: [2] });
        first.resolve({});
        await settle();
        expect(compares()).toHaveLength(2);
        expect(compares()[1].payload.buckets).toBeGreaterThan(first.payload.buckets);
        h.loader.dispose();
    });

    test('live updates leave an unfinished reference read and its next refresh to the comparison clock', async () => {
        const ref: Comparison = { key: 'ref:1', index: 0, shift: 0, label: 'Golden', tag: 'Golden', source: 'capsule', ref: true,
            range: { start: T0 - MIN, end: T0 + MIN }, width: 800 };
        const h = harness({ comparisons: [ref] });
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const compares = () => h.ops('history').filter((x) => x.payload.stream === 'compare0');
        const first = compares()[0];
        jest.advanceTimersByTime(5000);
        h.loader.followComparisons();
        h.loader.schedule(false);
        expect(compares()).toHaveLength(1);
        h.loader.onSeries(first.payload.seq, 'p1', raw([T0 - MIN], [42]));
        first.resolve({});
        await settle();
        expect(h.state.compare[ref.key].pens.p1.v).toEqual([42]);
        h.loader.followComparisons();
        expect(compares()).toHaveLength(1);
        jest.advanceTimersByTime(25_000);
        h.loader.tickComparisons(Date.now());
        expect(compares()).toHaveLength(2);
        h.loader.followComparisons();
        expect(compares()).toHaveLength(2);
        h.setComparisons([{ ...ref, range: { start: T0 - MIN, end: T0 + 2 * MIN } }]);
        h.loader.followComparisons();
        expect(compares()).toHaveLength(3);
        h.loader.dispose();
    });

    test('a reference period ending after now, read up to now, is read again every 30 s as its time comes', async () => {
        // (On x two hours on: in real time from an hour ago to 15 minutes from now.)
        const shift = 2 * 60 * MIN;
        const ref: Comparison = { key: 'ref:1', index: 0, shift, label: 'Golden', tag: 'Golden', source: 'capsule', ref: true,
            range: { start: T0 - 60 * MIN + shift, end: T0 + 15 * MIN + shift }, width: 800 } as Comparison;
        const h = harness({ comparisons: [ref] });
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const compares = () => h.ops('history').filter((x) => x.payload.stream === 'compare0');
        expect(compares()).toHaveLength(1);
        expect(compares()[0].payload.end).toBe(Date.now());
        h.loader.onSeries(compares()[0].payload.seq, 'p1', { mode: 'raw', t: [T0 - 60 * MIN], v: [1] });
        compares()[0].resolve({});
        await settle();
        // (Not before 30 s; then again, to the new now.)
        jest.advanceTimersByTime(10_000);
        h.loader.tickComparisons(Date.now());
        expect(compares()).toHaveLength(1);
        jest.advanceTimersByTime(20_000);
        h.loader.tickComparisons(Date.now());
        expect(compares()).toHaveLength(2);
        expect(compares()[1].payload.end).toBe(Date.now());
        h.loader.onSeries(compares()[1].payload.seq, 'p1', { mode: 'raw', t: [T0 - 60 * MIN], v: [1] });
        compares()[1].resolve({});
        await settle();
        // (Once read whole, never again.)
        jest.advanceTimersByTime(20 * MIN);
        h.loader.tickComparisons(Date.now());
        expect(compares()).toHaveLength(3);
        h.loader.onSeries(compares()[2].payload.seq, 'p1', { mode: 'raw', t: [T0 - 60 * MIN], v: [1] });
        compares()[2].resolve({});
        await settle();
        jest.advanceTimersByTime(60_000);
        h.loader.tickComparisons(Date.now());
        expect(compares()).toHaveLength(3);
        h.loader.dispose();
    });
});

describe('live values that may have been lost', () => {
    /** A live chart whose history has answered, with p1 on screen. */
    const ready = async () => {
        const h = harness();
        h.loader.syncLive();
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const read = h.ops('history')[0];
        h.loader.onSeries(read.payload.seq, 'p1', raw([T0 - MIN], [1]));
        read.resolve({});
        await settle();
        return { ...h, gen: h.ops('live')[0].payload.gen as number };
    };

    test('numbered messages one after the other read nothing again', async () => {
        const h = await ready();
        for (let n = 1; n <= 5; n++) {
            jest.advanceTimersByTime(4000);
            h.loader.onLive(n % 2 ? { p1: raw([Date.now()], [n]) } : {}, h.gen, [], [], n);
        }
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.state.data.p1.data!.v).toEqual([1, 1, 3, 5]);
    });

    test('a skipped number reads the history again, and the live values after it stay', async () => {
        const h = await ready();
        h.loader.onLive({ p1: raw([T0 + 1000], [2]) }, h.gen, [], [], 1);
        // Message 2 was lost on the way.
        h.loader.onLive({ p1: raw([T0 + 3000], [4]) }, h.gen, [], [], 3);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(2);
        const again = h.ops('history')[1];
        expect(again.payload.end).toBe(Date.now());
        h.loader.onSeries(again.payload.seq, 'p1', raw([T0 - MIN, T0 + 1000, T0 + 2000], [1, 2, 3]));
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.t).toEqual([T0 - MIN, T0 + 1000, T0 + 2000, T0 + 3000]);
    });

    test('values the gateway skipped (truncated batches) are read again once, later; a read that holds their time takes the mark away', async () => {
        const h = await ready();
        const cut = (t: number[]) => ({ ...raw(t, t.map(() => 1)), truncated: true });
        h.loader.onLive({ p1: cut([T0 + 1000, T0 + 1100]) }, h.gen, [], [], 1);
        expect(h.state.data.p1.data!.overrun).toBe(true);
        jest.advanceTimersByTime(1000);
        // A second truncated batch within the wait, then one whole: still one read.
        h.loader.onLive({ p1: cut([T0 + 2000]) }, h.gen, [], [], 2);
        h.loader.onLive({ p1: raw([T0 + 3000], [5]) }, h.gen, [], [], 3);
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS - 1001);
        expect(h.ops('history')).toHaveLength(1);
        // (A timer set while timers run starts a millisecond later on the fake clock.)
        jest.advanceTimersByTime(2);
        expect(h.ops('history')).toHaveLength(2);
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS * 3);
        expect(h.ops('history')).toHaveLength(2);
        const again = h.ops('history')[1];
        h.loader.onSeries(again.payload.seq, 'p1', raw([T0 - MIN, T0 + 1100, T0 + 1500, T0 + 2000, T0 + 2500, T0 + 3000], [1, 1, 2, 1, 3, 5]));
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.overrun).toBeUndefined();
        expect(h.state.data.p1.data!.t).toContain(T0 + 2500);
        expect(h.said.toasts).toEqual([]);
    });

    test('skipped values the history read again does not hold are said, and the pen keeps its mark', async () => {
        const h = await ready();
        h.loader.onLive({ p1: { ...raw([T0 + 1000], [1]), truncated: true } }, h.gen, [], [], 1);
        h.loader.onLive({ p1: raw([T0 + 3000], [5]) }, h.gen, [], [], 2);
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        const again = h.ops('history')[1];
        // (The historian has stored only up to before the skipped values.)
        h.loader.onSeries(again.payload.seq, 'p1', { ...raw([T0 - MIN, T0 + 1000], [1, 1]), stored: T0 + 1000 });
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.overrun).toBe(true);
        expect(h.said.toasts).toEqual(['Live values of p1 came faster than the chart can take: some were skipped, '
            + 'and the history read again does not show that all of them were stored.']);
        // Said once: a later read says nothing more.
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[2].resolve({});
        await settle();
        expect(h.said.toasts).toHaveLength(1);
    });

    test('the mark goes only when a raw read again verifiably reaches across the skipped time', async () => {
        /** Skipped values from T0 + 1000 to T0 + 3000, then the read again answering `series`. */
        const after = async (series: object) => {
            const h = await ready();
            h.loader.onLive({ p1: { ...raw([T0 + 1000], [1]), truncated: true } }, h.gen, [], [], 1);
            h.loader.onLive({ p1: raw([T0 + 3000], [5]) }, h.gen, [], [], 2);
            jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
            const again = h.ops('history')[1];
            h.loader.onSeries(again.payload.seq, 'p1', series);
            again.resolve({});
            await settle();
            return h;
        };
        // The historian says it stored past the gap, but no value of the read reaches it (a
        // deadband stores a later change only): not verified.
        const said = await after({ ...raw([T0 - MIN, T0 + 1000], [1, 1]), stored: T0 + 4000 });
        expect(said.state.data.p1.data!.overrun).toBe(true);
        expect(said.said.toasts).toHaveLength(1);
        // An aggregated read reaching across it proves nothing either.
        const agg = await after({ mode: 'agg', t: [T0 - MIN, T0 + 1000, T0 + 3000], v: [1, 1, 5], min: [1, 1, 5], max: [1, 1, 5] });
        expect(agg.state.data.p1.data!.overrun).toBe(true);
        expect(agg.said.toasts).toHaveLength(1);
        // A raw read with stored values from before the gap to its end: verified.
        const ok = await after(raw([T0 - MIN, T0 + 1000, T0 + 2000, T0 + 3000], [1, 1, 3, 5]));
        expect(ok.state.data.p1.data!.overrun).toBeUndefined();
        expect(ok.said.toasts).toEqual([]);
    });

    test('a read for skipped values that did not come through stays owed through the backoff, then reads the window again', async () => {
        const h = await ready();
        h.loader.onLive({ p1: { ...raw([T0 + 1000], [1]), truncated: true } }, h.gen, [], [], 1);
        h.loader.onLive({ p1: raw([T0 + 3000], [5]) }, h.gen, [], [], 2);
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        expect(h.ops('history')).toHaveLength(2);
        h.ops('history')[1].reject(Object.assign(new Error('The gateway is busy.'), { code: 'busy' }));
        await settle();
        expect(h.said.failed).toHaveLength(1);
        // 30 s of live ticks and batches: before the backoff (10 s) nothing; after it, one read of the window now.
        let n = 3;
        for (let i = 0; i < 6; i++) {
            jest.advanceTimersByTime(5000);
            h.state.chart = { start: Date.now() - 10 * MIN, end: Date.now(), live: true };
            h.loader.onLive({ p1: raw([Date.now()], [n]) }, h.gen, [], [], n++);
            h.loader.schedule(false);
            if (i === 0) expect(h.ops('history')).toHaveLength(2);
        }
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(3);
        const again = h.ops('history')[2];
        expect(again.payload.end).toBeGreaterThanOrEqual(T0 + 10_000);
        // (The window then: its span, to the millisecond a timer set while timers run is late.)
        expect(Math.abs(again.payload.end - again.payload.start - 10 * MIN)).toBeLessThanOrEqual(2);
        // Still marked until a read holds the skipped time.
        expect(h.state.data.p1.data!.overrun).toBe(true);
        h.loader.onSeries(again.payload.seq, 'p1', raw([T0 - MIN, T0 + 1000, T0 + 2000, T0 + 3000], [1, 1, 3, 5]));
        again.resolve({});
        await settle();
        expect(h.state.data.p1.data!.overrun).toBeUndefined();
        expect(h.said.recovered).toBe(1);
        expect(h.said.toasts).toEqual([]);
        h.loader.dispose();
    });

    test('a forced read of a live chart that did not come through is made again after the backoff for the same span and pens only', async () => {
        const h = await ready();
        // A skipped message number: the window is read again, and that read is busy.
        h.loader.onLive({}, h.gen, [], [], 1);
        h.loader.onLive({}, h.gen, [], [], 3);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(2);
        h.ops('history')[1].reject(Object.assign(new Error('busy'), { code: 'busy' }));
        await settle();
        // The span changed meanwhile: what the new span needs is read, not the old refresh forced.
        h.state.chart = { start: Date.now() - 5 * MIN, end: Date.now(), live: true };
        jest.advanceTimersByTime(10_000);
        // (A shorter span within what was loaded raw needs no read.)
        expect(h.ops('history')).toHaveLength(2);
        h.loader.dispose();
    });

    test('a truncated batch of an older subscription, or after live was switched off, reads nothing again', async () => {
        const h = await ready();
        h.loader.onLive({ p1: { ...raw([T0 + 1000], [1]), truncated: true } }, h.gen - 1, [], [], 1);
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        expect(h.ops('history')).toHaveLength(1);
        h.loader.onLive({ p1: { ...raw([T0 + 2000], [1]), truncated: true } }, h.gen, [], [], 2);
        h.state.chart = { ...h.state.chart, live: false };
        jest.advanceTimersByTime(LIVE_SKIPPED_READ_MS + 1);
        expect(h.ops('history')).toHaveLength(1);
    });

    test('the gateway\'s end starting anew (numbers from 1 again) reads the history again', async () => {
        const h = await ready();
        h.loader.onLive({}, h.gen, [], [], 41);
        h.loader.onLive({}, h.gen, [], [], 42);
        h.loader.onLive({}, h.gen, [], [], 1);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(2);
    });

    test('a long silence (connection lost, computer asleep) subscribes again and reads the history once messages come', async () => {
        const h = await ready();
        h.loader.onLive({}, h.gen, [], [], 1);
        jest.advanceTimersByTime(LIVE_LATE_MS + 5000);
        // The subscription is made again (the gateway's end may have lost it), with the pen as it was.
        expect(h.ops('live')).toHaveLength(2);
        expect(h.ops('history')).toHaveLength(1);
        // Messages come again, in order: what was missed in the silence is read.
        h.loader.onLive({}, h.ops('live')[1].payload.gen, [], [], 2);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(2);
        // Once: the next message on time reads nothing.
        jest.advanceTimersByTime(4000);
        h.loader.onLive({}, h.ops('live')[1].payload.gen, [], [], 3);
        jest.advanceTimersByTime(0);
        expect(h.ops('history')).toHaveLength(2);
    });

    test('no messages are expected while nothing is subscribed', async () => {
        const h = await ready();
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.syncLive();
        jest.advanceTimersByTime(5 * LIVE_LATE_MS);
        expect(h.ops('live')).toHaveLength(2);
        expect(h.ops('history')).toHaveLength(1);
    });
});

describe('comparisons beside the history read', () => {
    test("each comparison is read whether or not the chart's own read succeeds", async () => {
        const h = harness({ comparisons: [day] });
        h.state.chart = { ...h.state.chart, live: false };
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        const [own, cmp] = h.ops('history');
        expect(own.payload.stream).toBeUndefined();
        expect(cmp.payload.stream).toBe('compare0');
        own.reject(Object.assign(new Error('The gateway is busy.'), { code: 'busy' }));
        h.loader.onSeries(cmp.payload.seq, 'p1', raw([T0 - day.shift - MIN], [4]));
        cmp.resolve({});
        await settle();
        expect(h.said.failed).toEqual([expect.stringContaining('Could not load the data')]);
        expect(h.state.compare.day.pens.p1.t).toEqual([T0 - MIN]);
    });
});
