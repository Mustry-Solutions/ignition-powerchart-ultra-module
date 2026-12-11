import { Comparison } from '../chart/compare';
import { finalReadDue } from '../chart/timeModel';
import { BarPen, BarsHost, BarsLoader, BarsState } from '../component/BarsLoader';
import { HistoryLoader, LoaderHost, LoaderState } from '../component/HistoryLoader';
import { LoadCount } from '../component/LoadCount';

const MIN = 60_000;
const H = 60 * MIN;
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

/** A chart as the bars loader sees it (and a history loader beside it, with the same count), with the requests made. */
function harness(over: { span?: number; comparisons?: Comparison[]; bars?: BarPen[]; liveDelivery?: 'responsive' } = {}) {
    let bars = over.bars ?? [];
    let comparisons = over.comparisons ?? [];
    const span = over.span ?? 10 * MIN;
    const state: LoaderState & BarsState = {
        chart: { start: T0 - span, end: T0, live: true }, data: {}, barData: {}, compare: {}, compareBars: {}, loading: 0, loaded: null
    };
    const sent: Sent[] = [];
    const said = { toasts: [] as string[] };
    let gen = 0;
    const request = <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
        sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
    });
    const view = () => ({ chart: state.chart, pens: [{ id: 'h1', path: '[default]Tank/Level', discrete: false }], bars, width: 800, comparisons, maxRange: Infinity, tz: 'UTC', liveDelivery: over.liveDelivery });
    // (`held`: updates queued, as React may apply a timer's update after a click's, until `flush`.)
    const updates = { n: 0, held: null as null | Array<() => void> };
    const apply = (fn: (s: any) => any, done?: () => void) => { const p = fn(state); if (p) Object.assign(state, p); done?.(); };
    const update = (fn: (s: any) => any, done?: () => void) => { updates.n++; if (updates.held) updates.held.push(() => apply(fn, done)); else apply(fn, done); };
    const barsHost: BarsHost = { request, now: () => Date.now(), view, state: () => state, update, mounted: () => true, toast: (t) => said.toasts.push(t) };
    const historyHost: LoaderHost = {
        request, view, state: () => state, update, generation: () => gen, mounted: () => true, penName: (id) => id,
        toast: (t) => said.toasts.push(t), failed: () => undefined, recovered: () => undefined, afterRead: () => undefined, covered: () => undefined
    };
    const count = new LoadCount();
    const loader = new BarsLoader(barsHost, count);
    const history = new HistoryLoader(historyHost, count);
    const ops = (op: string) => sent.filter((s) => s.op === op);
    return {
        state, sent, said, bars: loader, history, ops, updates,
        hold: () => { updates.held = []; },
        flush: () => { const q = updates.held ?? []; updates.held = null; q.forEach((f) => f()); },
        nextChart: () => { gen++; history.reset(); loader.reset(); },
        setBars: (b: BarPen[]) => { bars = b; },
        setComparisons: (c: Comparison[]) => { comparisons = c; }
    };
}

/** Lets the replies' promise callbacks run. */
const settle = async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
};

const day: Comparison = { key: 'day', index: 0, shift: 24 * H, label: 'Previous day', tag: '-1d', source: 'preset' };

beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
});

afterEach(() => {
    jest.useRealTimers();
});

describe('bars per period', () => {
    const flow: BarPen = { id: 'p1', path: '[default]Line1/Flow', spec: 'hourly sum', every: 1, unit: 'h', value: 'sum' };
    const bars = (t: number[], v: number[]) => ({ mode: 'raw', t, v, ends: t.map((x) => x + H) });

    test('each comparison reads its own bars with the same setting, moved forward by its shift', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const [own, earlier] = h.ops('bars');
        expect(earlier.payload.start).toBe(own.payload.start - day.shift);
        expect(earlier.payload.pens).toEqual(own.payload.pens);
        own.resolve({ pens: { p1: bars([T0 - 2 * H, T0 - H], [5, 7]) } });
        earlier.resolve({ pens: { p1: bars([T0 - 2 * H - day.shift, T0 - H - day.shift], [4, 9]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5, 7]);
        const b = h.state.compareBars.day.p1;
        expect(b.spec).toBe('hourly sum');
        // (Kept with the shift it was read for: a preset's shift changes across daylight saving time.)
        expect(b.shift).toBe(day.shift);
        expect(b.data!.t).toEqual([T0 - 2 * H, T0 - H]);
        expect(b.data!.ends).toEqual([T0 - H, T0]);
        expect(b.data!.v).toEqual([4, 9]);
    });

    test('a bar pen loads until its bars come, then says its whole wait and the historian\'s query; one that failed has no times', async () => {
        const level: BarPen = { ...flow, id: 'p2', path: '[default]Tank/Level' };
        const h = harness({ bars: [flow, level], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const own = h.ops('bars')[0];
        expect(h.state.loads).toMatchObject({ p1: { loading: true }, p2: { loading: true } });
        jest.advanceTimersByTime(300);
        own.resolve({ pens: { p1: { ...bars([T0 - H], [5]), queryMs: 120 }, p2: { error: 'busy', message: 'Busy.' } } });
        await settle();
        expect(h.state.loads!.p1).toEqual({ loading: false, totalMs: 300, queryMs: 120, path: '[default]Line1/Flow' });
        expect(h.state.loads!.p2).toEqual({ loading: false, path: '[default]Tank/Level' });
    });

    test('with no bar pen and none waiting, scheduling updates nothing (it runs from the chart\'s componentDidUpdate)', () => {
        const h = harness({ bars: [], span: 3 * H });
        for (let i = 0; i < 3; i++) h.bars.schedule(true);
        expect(h.updates.n).toBe(0);
    });

    test('a bars read given up stops its spinners at once, and its answer says no times', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const own = h.ops('bars')[0];
        expect(h.state.loads!.p1.loading).toBe(true);
        // (The pen is no longer shown as bars: nothing is read in its place.)
        h.setBars([]);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.state.loads!.p1.loading).toBe(false);
        own.resolve({ pens: { p1: { ...bars([T0 - H], [5]), queryMs: 120 } } });
        await settle();
        expect(h.state.loads!.p1.totalMs).toBeUndefined();
    });

    test('a bars read dropped before its spinners were applied still stops them', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.hold();
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(1);
        // (The pen is no longer shown as bars before the read's spinners were applied.)
        h.setBars([]);
        h.bars.schedule(true);
        h.flush();
        expect(h.state.loads?.p1?.loading ?? false).toBe(false);
    });

    test('a read finding no bar pens left, with no schedule since, reads nothing: a read on its way lands, bars and times', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const [own, earlier] = h.ops('bars');
        // (A calculation's editor closed before the next read ran: its input is needed as bars only
        // while it is open, and opening it again reads no bars.)
        h.bars.schedule(true);
        h.setBars([]);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(2);
        jest.advanceTimersByTime(300);
        own.resolve({ pens: { p1: { ...bars([T0 - H], [5]), queryMs: 120 } } });
        earlier.resolve({ pens: { p1: bars([T0 - H - day.shift], [4]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5]);
        expect(h.state.compareBars.day.p1.data!.v).toEqual([4]);
        expect(h.state.loads!.p1).toMatchObject({ loading: false, queryMs: 120 });
    });

    test('bars read for an earlier setting or chart are dropped', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const old = h.ops('bars');
        h.nextChart();
        old[0].resolve({ pens: { p1: bars([T0 - H], [5]) } });
        old[1].resolve({ pens: { p1: bars([T0 - H - day.shift], [4]) } });
        await settle();
        expect(h.state.barData).toEqual({});
        expect(h.state.compareBars).toEqual({});
    });

    test('a live zoom-out reads history and bars while responsive samples keep arriving', async () => {
        const h = harness({ bars: [flow], span: 3 * H, liveDelivery: 'responsive' });
        h.history.schedule(true);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].resolve({});
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 3 * H], [5]) } });
        await settle();

        h.state.chart = { start: T0 - 6 * H, end: T0, live: true };
        for (let i = 0; i < 10; i++) {
            h.history.schedule(false);
            h.bars.schedule(false);
            jest.advanceTimersByTime(100);
            h.state.chart.start += 100;
            h.state.chart.end += 100;
        }
        expect(h.ops('history')).toHaveLength(2);
        expect(h.ops('bars')).toHaveLength(2);
    });

    test('after a reset (another configuration), a fixed range read before is read again: history and bars', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.state.chart = { start: T0 - 4 * H, end: T0 - H, live: false };
        h.history.schedule(true);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].resolve({});
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 4 * H], [5]) } });
        await settle();
        // Covered: nothing is read again for the same range.
        h.history.schedule(false);
        h.bars.schedule(false);
        jest.advanceTimersByTime(1000);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.ops('bars')).toHaveLength(1);
        // The chart forgets what it read (as on a switch of configuration) and the loader is reset.
        h.state.loaded = null;
        h.state.barData = {};
        h.nextChart();
        h.history.schedule(false);
        h.bars.schedule(false);
        jest.advanceTimersByTime(1000);
        expect(h.ops('history')).toHaveLength(2);
        expect(h.ops('bars')).toHaveLength(2);
    });

    test('a slow read is not given up for the 30-second refresh: its answer shows, then the next read starts', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(1);
        // Refreshes come while it is still read (40 seconds): none starts another.
        for (let i = 0; i < 8; i++) {
            jest.advanceTimersByTime(5_000);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
        }
        expect(h.ops('bars')).toHaveLength(1);
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - H], [5]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5]);
        // Then one read for the time that passed meanwhile.
        jest.advanceTimersByTime(200);
        expect(h.ops('bars')).toHaveLength(2);
    });

    test('the final read of a fixed range is not swallowed by a slow read that started before its end settled', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.state.chart = { start: T0 - 3 * H, end: T0, live: false };
        // A read starts at 12:00:05 for a range ending at 12:00, and is still on its way at 12:01.
        jest.setSystemTime(T0 + 5_000);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(1);
        jest.setSystemTime(T0 + MIN + 1_000);
        expect(finalReadDue(h.state.chart, h.bars.at, Date.now(), null)).toBe(true);
        h.bars.schedule(true, true);
        jest.advanceTimersByTime(0);
        // (Waited for: no second read while the first is on its way.)
        expect(h.ops('bars')).toHaveLength(1);
        // Its answer shows: the last hour as it was at 12:00:05.
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 3 * H, T0 - 2 * H, T0 - H], [5, 6, 7]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5, 6, 7]);
        // Then the final read starts, from the bar that had not settled then, and its word counts.
        jest.advanceTimersByTime(200);
        expect(h.ops('bars')).toHaveLength(2);
        expect(h.ops('bars')[1].payload.start).toBe(T0 - H);
        h.ops('bars')[1].resolve({ pens: { p1: bars([T0 - H], [8]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5, 6, 8]);
        // Owed no more: the range is covered.
        h.bars.schedule(false);
        jest.advanceTimersByTime(1_000);
        expect(h.ops('bars')).toHaveLength(2);
    });

    test('a final read owed with nothing on its way starts at once; one whose bars all settled reads nothing', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.state.chart = { start: T0 - 3 * H, end: T0, live: false };
        jest.setSystemTime(T0 + 2 * MIN);
        h.bars.schedule(true, true);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(1);
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 3 * H, T0 - 2 * H, T0 - H], [5, 6, 7]) } });
        await settle();
        h.bars.schedule(true, true);
        jest.advanceTimersByTime(1_000);
        expect(h.ops('bars')).toHaveLength(1);
        h.bars.schedule(false);
        jest.advanceTimersByTime(1_000);
        expect(h.ops('bars')).toHaveLength(1);
    });

    test('a fixed range ending 12:30 opened at 12:35: its 12:00 bar is read again until 13:00 has settled, then once more', async () => {
        const hourly: BarPen = { ...flow, unit: 'hour' };
        const h = harness({ bars: [hourly] });
        const end = T0 + 30 * MIN;
        h.state.chart = { start: end - 3 * H, end, live: false };
        jest.setSystemTime(T0 + 35 * MIN);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        // (The gateway reads the bar of 12:00 to 13:00 through 12:35.)
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 3 * H, T0 - 2 * H, T0 - H, T0], [5, 6, 7, 1]) } });
        await settle();
        // Every 30 seconds while the hour of 12:00 is open: from 12:00 only.
        const tick = (ms: number) => {
            jest.setSystemTime(Date.now() + ms);
            h.bars.tick();
            jest.advanceTimersByTime(0);
        };
        tick(10_000);
        expect(h.ops('bars')).toHaveLength(1);
        tick(25_000);
        expect(h.ops('bars')).toHaveLength(2);
        expect(h.ops('bars')[1].payload.start).toBe(T0);
        expect(h.ops('bars')[1].payload.end).toBe(end);
        h.ops('bars')[1].resolve({ pens: { p1: bars([T0], [2]) } });
        await settle();
        // At 12:59:40 the last refresh before the hour ends.
        jest.setSystemTime(T0 + 59 * MIN + 40_000);
        tick(0);
        expect(h.ops('bars')).toHaveLength(3);
        h.ops('bars')[2].resolve({ pens: { p1: bars([T0], [3]) } });
        await settle();
        // 13:00:30: ended, not settled yet. 13:01:05: the final read of the hour.
        jest.setSystemTime(T0 + H + 30_000);
        tick(0);
        expect(h.ops('bars')).toHaveLength(3);
        tick(35_000);
        expect(h.ops('bars')).toHaveLength(4);
        expect(h.ops('bars')[3].payload.start).toBe(T0);
        h.ops('bars')[3].resolve({ pens: { p1: bars([T0], [4]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5, 6, 7, 4]);
        // Settled: nothing more, however long the chart stays open.
        for (let i = 0; i < 20; i++) tick(30_000);
        h.bars.schedule(false);
        jest.advanceTimersByTime(1_000);
        expect(h.ops('bars')).toHaveLength(4);
    });

    test('a fixed range ending on a period\'s edge reads its bars once more when that edge has settled', async () => {
        const hourly: BarPen = { ...flow, unit: 'hour' };
        const h = harness({ bars: [hourly] });
        h.state.chart = { start: T0 - 3 * H, end: T0, live: false };
        jest.setSystemTime(T0 + 5_000);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 3 * H, T0 - 2 * H, T0 - H], [5, 6, 7]) } });
        await settle();
        jest.setSystemTime(T0 + 40_000);
        h.bars.tick();
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(1);
        jest.setSystemTime(T0 + MIN + 1_000);
        h.bars.tick();
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(2);
        expect(h.ops('bars')[1].payload.start).toBe(T0 - H);
        h.bars.tick();
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(2);
    });

    test('a read whose setting changed is given up; one whose inputs did not, is kept', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const [own, earlier] = h.ops('bars');
        h.setBars([{ ...flow, spec: 'daily sum', unit: 'd' }]);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(4);
        own.resolve({ pens: { p1: bars([T0 - H], [5]) } });
        earlier.resolve({ pens: { p1: bars([T0 - H - day.shift], [4]) } });
        await settle();
        expect(h.state.barData).toEqual({});
        expect(h.state.compareBars).toEqual({});
    });

    test('each bar read names its stream, the load and its number, so the gateway gives up an older one', async () => {
        const week: Comparison = { key: 'week', index: 1, shift: 7 * 24 * H, label: 'Previous week', tag: '-1w', source: 'preset' };
        const h = harness({ bars: [flow], comparisons: [day, week], span: 3 * H });
        h.history.schedule(true);
        jest.advanceTimersByTime(0);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const history = h.ops('history')[0];
        const [own, d, w] = h.ops('bars');
        expect([own, d, w].map((x) => x.payload.stream)).toEqual(['bars', 'compare0bars', 'compare1bars']);
        // (One load, one count: the history's numbers and the bars' never repeat.)
        for (const x of [own, d, w]) expect(x.payload.loadId).toBe(history.payload.loadId);
        const seqs = [history, own, d, w].map((x) => x.payload.seq);
        expect(new Set(seqs).size).toBe(4);
        // The range moves away: newer reads of the same streams, with higher numbers.
        h.state.chart = { start: T0 - 30 * H, end: T0 - 27 * H, live: false };
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const [own2, d2, w2] = h.ops('bars').slice(3);
        expect(own2.payload.stream).toBe('bars');
        expect(own2.payload.seq).toBeGreaterThan(Math.max(...seqs));
        expect(d2.payload.seq).toBeGreaterThan(d.payload.seq);
        expect(w2.payload.stream).toBe('compare1bars');
        // The older replies are dropped here too, a refusal of a replaced read without a word.
        own.reject(Object.assign(new Error('A newer request replaced this one.'), { code: 'stale' }));
        d.reject(Object.assign(new Error('A newer request replaced this one.'), { code: 'stale' }));
        w.resolve({ pens: { p1: bars([T0 - H - week.shift], [4]) } });
        await settle();
        expect(h.state.barData).toEqual({});
        expect(h.state.compareBars).toEqual({});
        expect(h.said.toasts).toEqual([]);
        own2.resolve({ pens: { p1: bars([T0 - 28 * H], [6]) } });
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([6]);
    });

    test('another comparison in a slot replaces the read of the one before it there', async () => {
        const week: Comparison = { key: 'week', index: 0, shift: 7 * 24 * H, label: 'Previous week', tag: '-1w', source: 'preset' };
        const h = harness({ bars: [flow], span: 3 * H, comparisons: [day] });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const [, d] = h.ops('bars');
        h.setComparisons([week]);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const w = h.ops('bars').find((x) => x.payload.stream === 'compare0bars' && x !== d)!;
        expect(w.payload.start).toBe(T0 - 3 * H - week.shift);
        d.reject(Object.assign(new Error('A newer request replaced this one.'), { code: 'stale' }));
        w.resolve({ pens: { p1: bars([T0 - H - week.shift], [3]) } });
        await settle();
        expect(h.said.toasts).toEqual([]);
        expect(Object.keys(h.state.compareBars)).toEqual(['week']);
        expect(h.state.compareBars.week.p1.data!.v).toEqual([3]);
    });

    test('an earlier period that could not be read says so; the pen\'s own bars still show', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        const [own, earlier] = h.ops('bars');
        own.resolve({ pens: { p1: bars([T0 - H], [5]) } });
        earlier.reject(new Error('historian down'));
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5]);
        expect(h.state.compareBars.day.p1.error?.message).toBe('historian down');
        expect(h.said.toasts[0]).toMatch(/comparison \(previous day\) of the bars could not be loaded/);
    });

    describe('pens whose bars did not come through', () => {
        const level: BarPen = { ...flow, id: 'p2', path: '[default]Line1/Level' };
        const busy = { error: 'busy', message: 'The gateway is busy. Try again in a moment.' };
        const late = { error: 'timeout', message: 'The historian did not answer in time.' };
        /** A settled fixed range of three hourly bars, its clock ticking every 5 s for `ms`. */
        const ticks = (h: ReturnType<typeof harness>, ms: number) => {
            for (let t = 0; t < ms; t += 5_000) {
                jest.advanceTimersByTime(5_000);
                h.bars.tick();
            }
        };

        test('on a settled fixed range a pen that was busy is read again alone with backoff, its comparison\'s too; the rest stays', async () => {
            const h = harness({ bars: [flow, level], comparisons: [day], span: 3 * H });
            h.state.chart = { start: T0 - 4 * H, end: T0 - H, live: false };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            const [own, earlier] = h.ops('bars');
            own.resolve({ pens: { p1: bars([T0 - 4 * H], [5]), p2: busy } });
            earlier.resolve({ pens: { p1: late, p2: bars([T0 - 4 * H - day.shift], [3]) } });
            await settle();
            expect(h.state.barData.p1.data!.v).toEqual([5]);
            expect(h.state.barData.p2.error?.code).toBe('busy');
            expect(h.state.compareBars.day.p1.error?.code).toBe('timeout');
            expect(h.state.compareBars.day.p2.data!.v).toEqual([3]);
            // Nothing for 10 s, then each stream reads the pen that did not come through, alone, over the same range.
            ticks(h, 5_000);
            expect(h.ops('bars')).toHaveLength(2);
            ticks(h, 5_000);
            const again = h.ops('bars').slice(2);
            expect(again.map((r) => [r.payload.stream, r.payload.pens.map((p: { key: string }) => p.key), r.payload.start, r.payload.end]))
                .toEqual([['bars', ['p2'], T0 - 4 * H, T0 - H], ['compare0bars', ['p1'], T0 - 4 * H - day.shift, T0 - H - day.shift]]);
            // Busy again: the wait doubles (20 s); the comparison came through.
            again[0].resolve({ pens: { p2: busy } });
            again[1].resolve({ pens: { p1: bars([T0 - 4 * H - day.shift], [2]) } });
            await settle();
            expect(h.state.compareBars.day.p1.data!.v).toEqual([2]);
            expect(h.state.compareBars.day.p2.data!.v).toEqual([3]);
            ticks(h, 15_000);
            expect(h.ops('bars')).toHaveLength(4);
            ticks(h, 5_000);
            expect(h.ops('bars')).toHaveLength(5);
            h.ops('bars')[4].resolve({ pens: { p2: bars([T0 - 4 * H], [9]) } });
            await settle();
            expect(h.state.barData.p1.data!.v).toEqual([5]);
            expect(h.state.barData.p2.data!.v).toEqual([9]);
            // All came through: nothing is read again, and the range counts as read.
            ticks(h, 150_000);
            h.bars.schedule(false);
            jest.advanceTimersByTime(1_000);
            expect(h.ops('bars')).toHaveLength(5);
            // (A pen's own answer says why on the pen: no toast.)
            expect(h.said.toasts).toEqual([]);
        });

        test('a whole read that timed out is tried again (10 s, 20 s, 40 s, then each minute); a refusal is not', async () => {
            const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
            h.state.chart = { start: T0 - 4 * H, end: T0 - H, live: false };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            const timeout = Object.assign(new Error('The gateway did not answer in time.'), { code: 'timeout' });
            h.ops('bars').forEach((r) => r.reject(timeout));
            await settle();
            expect(h.state.barData.p1.error?.message).toBe('The gateway did not answer in time.');
            expect(h.said.toasts).toEqual(['The comparison (previous day) of the bars could not be loaded: The gateway did not answer in time. Trying again.']);
            const at: number[] = [];
            for (let i = 0; i < 5; i++) {
                const n = h.ops('bars').length;
                while (h.ops('bars').length === n) ticks(h, 5_000);
                at.push(Date.now() - T0);
                h.ops('bars').slice(n).forEach((r) => r.reject(timeout));
                await settle();
            }
            expect(at).toEqual([10_000, 30_000, 70_000, 130_000, 190_000]);
            expect(h.said.toasts).toHaveLength(1);
            // A refusal is said and not read again.
            const n = h.ops('bars').length;
            while (h.ops('bars').length === n) ticks(h, 5_000);
            h.ops('bars').slice(n).forEach((r) => r.reject(Object.assign(new Error('Not allowed.'), { code: 'denied' })));
            await settle();
            expect(h.state.barData.p1.error?.message).toBe('Not allowed.');
            ticks(h, 300_000);
            expect(h.ops('bars')).toHaveLength(n + 2);
        });

        test('a refresh of the open periods that was busy keeps the pen\'s finished bars and reads its open ones again', async () => {
            const h = harness({ bars: [flow], span: 3 * H });
            jest.advanceTimersByTime(2 * MIN);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 3 * H, T0 - 2 * H, T0 - H, T0], [1, 2, 3, 4]) } });
            await settle();
            jest.advanceTimersByTime(30_000);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            expect(h.ops('bars')[1].payload.start).toBe(T0);
            h.ops('bars')[1].resolve({ pens: { p1: busy } });
            await settle();
            expect(h.state.barData.p1.data!.v).toEqual([1, 2, 3, 4]);
            // Read again after 10 s, from the period that was open.
            jest.advanceTimersByTime(10_000);
            expect(h.ops('bars')).toHaveLength(3);
            expect(h.ops('bars')[2].payload.start).toBe(T0);
            // The next refresh, before that answered, takes its place, and still reads from the period
            // that was open: what the bars were read for did not move on.
            jest.advanceTimersByTime(20_000);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            expect(h.ops('bars')).toHaveLength(4);
            expect(h.ops('bars')[3].payload.start).toBe(T0);
            h.ops('bars')[2].resolve({ pens: { p1: bars([T0], [5]) } });
            h.ops('bars')[3].resolve({ pens: { p1: bars([T0], [6]) } });
            await settle();
            expect(h.state.barData.p1.data!.v).toEqual([1, 2, 3, 6]);
        });

        test('a read again for a range the chart no longer shows reads the bars anew; a newer read of the pens stands for it', async () => {
            const h = harness({ bars: [flow, level], span: 3 * H });
            h.state.chart = { start: T0 - 4 * H, end: T0 - H, live: false };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 4 * H, T0 - 3 * H], [5, 6]), p2: busy } });
            await settle();
            // The chart zooms in within what was read: no read of its own, so the read again is of every pen.
            h.state.chart = { start: T0 - 3 * H, end: T0 - H, live: false };
            h.bars.schedule(false);
            jest.advanceTimersByTime(1_000);
            expect(h.ops('bars')).toHaveLength(1);
            ticks(h, 10_000);
            expect(h.ops('bars')).toHaveLength(2);
            expect(h.ops('bars')[1].payload.pens.map((p: { key: string }) => p.key)).toEqual(['p1', 'p2']);
            expect(h.ops('bars')[1].payload.start).toBe(T0 - 3 * H);
            // A read of every pen that starts before the read again is due takes its place.
            h.ops('bars')[1].resolve({ pens: { p1: bars([T0 - 3 * H], [6]), p2: late } });
            await settle();
            h.state.chart = { start: T0 - 5 * H, end: T0 - H, live: false };
            h.bars.schedule(false);
            jest.advanceTimersByTime(200);
            expect(h.ops('bars')).toHaveLength(3);
            h.ops('bars')[2].resolve({ pens: { p1: bars([T0 - 5 * H], [4]), p2: bars([T0 - 5 * H], [1]) } });
            await settle();
            ticks(h, 120_000);
            expect(h.ops('bars')).toHaveLength(3);
            expect(h.state.barData.p2.data!.v).toEqual([1]);
        });
    });

    describe('while the newest period grows', () => {
        // Hourly bars of the last 3 hours, live: the bar of 12:00 is open.
        const read = (from: number, to: number, v: number[]) => bars([...Array(Math.round((to - from) / H))].map((_, i) => from + i * H), v);

        test('the 30-second refresh reads only from the oldest period still open, and adds it to the finished bars kept', async () => {
            const h = harness({ bars: [flow], span: 3 * H });
            const move = (ms: number) => {
                jest.advanceTimersByTime(ms);
                h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
                h.bars.schedule(true);
                jest.advanceTimersByTime(0);
                return h.ops('bars')[h.ops('bars').length - 1];
            };
            const first = move(2 * MIN);
            expect(first.payload.start).toBe(Date.now() - 3 * H);
            first.resolve({ pens: { p1: read(T0 - 3 * H, T0 + H, [1, 2, 3, 4]) } });
            await settle();
            // Each refresh in the next half hour reads from 12:00 only.
            for (let i = 1; i <= 3; i++) {
                const r = move(10 * MIN);
                expect(r.payload.start).toBe(T0);
                expect(r.payload.end).toBe(Date.now());
                r.resolve({ pens: { p1: read(T0, T0 + H, [4 + i]) } });
                await settle();
            }
            expect(h.ops('bars')).toHaveLength(4);
            const d = h.state.barData.p1.data!;
            expect(d.t).toEqual([T0 - 3 * H, T0 - 2 * H, T0 - H, T0]);
            expect(d.v).toEqual([1, 2, 3, 7]);
            // At 13:04 the bar of 12:00 was still open at the last read: from there; the bar of 9:00 has left the view.
            const later = move(32 * MIN);
            expect(later.payload.start).toBe(T0);
            later.resolve({ pens: { p1: read(T0, T0 + 2 * H, [8, 9]) } });
            await settle();
            expect(h.state.barData.p1.data!.t).toEqual([T0 - 2 * H, T0 - H, T0, T0 + H]);
            expect(h.state.barData.p1.data!.v).toEqual([2, 3, 8, 9]);
            // Then from 13:00.
            expect(move(10 * MIN).payload.start).toBe(T0 + H);
        });

        test('a refresh of the open periods spins but keeps the times of the read of the whole range', async () => {
            const h = harness({ bars: [flow], span: 3 * H });
            const move = (ms: number) => {
                jest.advanceTimersByTime(ms);
                h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
                h.bars.schedule(true);
                jest.advanceTimersByTime(0);
                return h.ops('bars')[h.ops('bars').length - 1];
            };
            const first = move(2 * MIN);
            jest.advanceTimersByTime(8000);
            first.resolve({ pens: { p1: { ...read(T0 - 3 * H, T0 + H, [1, 2, 3, 4]), queryMs: 7900 } } });
            await settle();
            expect(h.state.loads!.p1).toMatchObject({ loading: false, totalMs: 8000, queryMs: 7900 });
            const r = move(10 * MIN);
            expect(r.payload.start).toBe(T0);
            expect(h.state.loads!.p1).toMatchObject({ loading: true, totalMs: 8000 });
            r.resolve({ pens: { p1: { ...read(T0, T0 + H, [5]), queryMs: 30 } } });
            await settle();
            expect(h.state.loads!.p1).toEqual({ loading: false, totalMs: 8000, queryMs: 7900, path: '[default]Line1/Flow' });
            // (One that fails, busy, leaves the bars and their times as they are.)
            const busy = move(10 * MIN);
            busy.resolve({ pens: { p1: { error: 'busy', message: 'Busy.' } } });
            await settle();
            expect(h.state.barData.p1.data!.v).toEqual([1, 2, 3, 5]);
            expect(h.state.loads!.p1).toEqual({ loading: false, totalMs: 8000, queryMs: 7900, path: '[default]Line1/Flow' });
            const failed = move(10 * MIN);
            failed.reject(Object.assign(new Error('Timed out.'), { code: 'timeout' }));
            await settle();
            expect(h.state.loads!.p1).toEqual({ loading: false, totalMs: 8000, queryMs: 7900, path: '[default]Line1/Flow' });
        });

        test('a comparison reads only its earlier period\'s open bars again, kept with its shift', async () => {
            const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
            jest.advanceTimersByTime(2 * MIN);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            const [own, earlier] = h.ops('bars');
            own.resolve({ pens: { p1: read(T0 - 3 * H, T0 + H, [1, 2, 3, 4]) } });
            earlier.resolve({ pens: { p1: read(T0 - 3 * H - day.shift, T0 + H - day.shift, [5, 6, 7, 8]) } });
            await settle();
            jest.advanceTimersByTime(10 * MIN);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            const again = h.ops('bars').slice(2).find((x) => x.payload.stream === 'compare0bars')!;
            expect(again.payload.start).toBe(T0 - day.shift);
            again.resolve({ pens: { p1: read(T0 - day.shift, T0 + H - day.shift, [9]) } });
            await settle();
            const b = h.state.compareBars.day.p1;
            expect(b.shift).toBe(day.shift);
            expect(b.data!.t).toEqual([T0 - 3 * H, T0 - 2 * H, T0 - H, T0]);
            expect(b.data!.v).toEqual([5, 6, 7, 9]);
        });

        test('on Today, yesterday\'s bars are read once; only today\'s open bars again', async () => {
            const h = harness({ bars: [flow], comparisons: [day] });
            const midnight = Date.UTC(2026, 10, 29);
            h.state.chart = { start: midnight, end: midnight + 24 * H, live: false };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            const [own, earlier] = h.ops('bars');
            expect(earlier.payload.end).toBe(midnight);
            own.resolve({ pens: { p1: read(midnight, T0 + H, [...Array(13)].map((_, i) => i)) } });
            earlier.resolve({ pens: { p1: read(midnight - day.shift, midnight, [...Array(24)].map((_, i) => i)) } });
            await settle();
            jest.advanceTimersByTime(5 * MIN);
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            const again = h.ops('bars').slice(2);
            // (Read at 12:00: the bar that ended then may still get values.)
            expect(again.map((x) => [x.payload.stream, x.payload.start])).toEqual([['bars', T0 - H]]);
        });

        test('hourly and 90-minute bars: a refresh replaces each pen\'s bars from where the gateway read it, never twice', async () => {
            // (At 11:10 the 90-minute bar of 10:30 and the hourly bar of 11:00 are open: the refresh asks
            // from 10:30, and the gateway reads the hourly pen from the start of its period, 10:00.)
            const slow: BarPen = { id: 'p2', path: '[default]Line2/Flow', spec: '90 min sum', every: 90, unit: 'min', value: 'sum' };
            const h = harness({ bars: [flow, slow], comparisons: [day] });
            const N = T0 - 50 * MIN;
            jest.setSystemTime(N);
            const at = (hh: number, mm = 0) => Date.UTC(2026, 10, 29, hh, mm);
            const per = (len: number) => (t: number[], v: number[]) => ({ mode: 'raw', t, v, ends: t.map((x) => x + len) });
            const hourly = per(H);
            const ninety = per(90 * MIN);
            const back = (x: { t: number[]; v: number[]; ends: number[] }) => ({ ...x, t: x.t.map((y) => y - day.shift), ends: x.ends.map((y) => y - day.shift) });
            const move = (ms: number) => {
                jest.advanceTimersByTime(ms);
                h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
                h.bars.schedule(true);
                jest.advanceTimersByTime(0);
                const all = h.ops('bars');
                return [all[all.length - 2], all[all.length - 1]];
            };
            const answer = (own: Sent, cmp: Sent, p1: ReturnType<typeof hourly>, p2: ReturnType<typeof ninety>) => {
                own.resolve({ pens: { p1, p2 } });
                cmp.resolve({ pens: { p1: back(p1), p2: back(p2) } });
            };
            const [own0, cmp0] = move(0);
            answer(own0, cmp0, hourly([at(8), at(9), at(10), at(11)], [1, 2, 3, 4]), ninety([at(7, 30), at(9), at(10, 30)], [5, 6, 7]));
            await settle();

            const [own1, cmp1] = move(10 * MIN);
            expect(own1.payload.start).toBe(at(10, 30));
            expect(cmp1.payload.start).toBe(at(10, 30) - day.shift);
            answer(own1, cmp1, hourly([at(10), at(11)], [13, 14]), ninety([at(10, 30)], [17]));
            await settle();
            for (const d of [h.state.barData, h.state.compareBars.day]) {
                expect(d.p1.data!.t).toEqual([at(8), at(9), at(10), at(11)]);
                expect(d.p1.data!.v).toEqual([1, 2, 13, 14]);
                expect(d.p2.data!.t).toEqual([at(7, 30), at(9), at(10, 30)]);
                expect(d.p2.data!.v).toEqual([5, 6, 17]);
            }

            // The hourly period of 10:00 now has no value: its old bar goes too.
            const [own2, cmp2] = move(10 * MIN);
            expect(own2.payload.start).toBe(at(10, 30));
            answer(own2, cmp2, hourly([at(11)], [24]), ninety([at(10, 30)], [27]));
            await settle();
            for (const d of [h.state.barData, h.state.compareBars.day]) {
                expect(d.p1.data!.t).toEqual([at(8), at(9), at(11)]);
                expect(d.p1.data!.v).toEqual([1, 2, 24]);
                expect(d.p1.data!.ends).toEqual([at(9), at(10), at(12)]);
                expect(d.p2.data!.v).toEqual([5, 6, 27]);
            }
        });

        test('another setting, a range further back or a failed read reads the whole range again', async () => {
            const h = harness({ bars: [flow], span: 3 * H });
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            h.ops('bars')[0].resolve({ pens: { p1: read(T0 - 3 * H, T0 + H, [1, 2, 3, 4]) } });
            await settle();
            // Panned back: from the new start.
            h.state.chart = { start: T0 - 5 * H, end: T0 - 2 * H, live: false };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            expect(h.ops('bars')[1].payload.start).toBe(T0 - 5 * H);
            h.ops('bars')[1].reject(new Error('historian down'));
            await settle();
            expect(h.state.barData.p1.error?.message).toBe('historian down');
            // Live again after a failure: the whole range, nothing to build on.
            h.state.chart = { start: T0 - 3 * H, end: T0, live: true };
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            expect(h.ops('bars')[2].payload.start).toBe(T0 - 3 * H);
            h.ops('bars')[2].resolve({ pens: { p1: read(T0 - 3 * H, T0 + H, [1, 2, 3, 4]) } });
            await settle();
            // Another setting: all of it again.
            h.setBars([{ ...flow, spec: 'hourly max', value: 'max' }]);
            h.bars.schedule(true);
            jest.advanceTimersByTime(0);
            expect(h.ops('bars')[3].payload.start).toBe(T0 - 3 * H);
        });
    });
});

describe('a range wholly after now', () => {
    const flow: BarPen = { id: 'p1', path: '[default]Line1/Flow', spec: 'hourly sum', every: 1, unit: 'h', value: 'sum' };
    const hour: Comparison = { key: 'hour', index: 1, shift: H, label: 'Previous hour', tag: '-1h', source: 'preset' };

    /** At noon, 14:00 to 16:00 today with the previous day (and the previous hour) to compare. */
    function future(comparisons: Comparison[]) {
        const h = harness({ bars: [flow], comparisons });
        h.state.chart = { start: T0 + 2 * H, end: T0 + 4 * H, live: false };
        h.history.schedule(true);
        h.bars.schedule(true);
        jest.advanceTimersByTime(0);
        return h;
    }

    test('is empty until it starts: no history or bars request with its start after its end', async () => {
        const h = future([day]);
        for (const s of h.sent) expect(s.payload.start).toBeLessThan(s.payload.end);
        expect(h.ops('history').filter((s) => !s.payload.stream)).toHaveLength(0);
        expect(h.ops('bars').filter((s) => s.payload.stream === 'bars')).toHaveLength(0);
        expect(h.state.data.h1).toEqual({ data: { mode: 'raw', t: [], v: [] } });
        expect(h.state.barData.p1.data).toEqual({ mode: 'raw', t: [], v: [] });
        expect(h.state.loaded).toMatchObject({ start: T0 + 2 * H, end: T0 + 2 * H });
    });

    test("yesterday's comparison is read on its own range, 14:00 to 16:00 yesterday, lines and bars", async () => {
        const h = future([day]);
        const lines = h.ops('history').filter((s) => s.payload.stream === 'compare0');
        const bars = h.ops('bars').filter((s) => s.payload.stream === 'compare0bars');
        expect(lines.map((s) => [s.payload.start, s.payload.end])).toEqual([[T0 + 2 * H - day.shift, T0 + 4 * H - day.shift]]);
        expect(bars.map((s) => [s.payload.start, s.payload.end])).toEqual([[T0 + 2 * H - day.shift, T0 + 4 * H - day.shift]]);
        lines[0].resolve({});
        bars[0].resolve({ pens: { p1: { mode: 'raw', t: [T0 + 2 * H - day.shift], v: [4], ends: [T0 + 3 * H - day.shift] } } });
        await settle();
        expect(h.state.compare.day.shift).toBe(day.shift);
        expect(h.state.compareBars.day.p1.data!.t).toEqual([T0 + 2 * H]);
    });

    test('a comparison whose earlier range has not started either is empty and reads nothing', () => {
        const h = future([hour]);
        expect(h.sent).toHaveLength(0);
        expect(h.state.compare.hour?.pens ?? {}).toEqual({});
        expect(h.state.compareBars.hour.p1).toEqual({ data: { mode: 'raw', t: [], v: [] }, spec: 'hourly sum', shift: H });
    });

    test('is read once it has started', async () => {
        const h = future([]);
        expect(h.sent).toHaveLength(0);
        jest.setSystemTime(T0 + 2 * H + 30_000);
        h.history.schedule(true);
        h.bars.tick();
        jest.advanceTimersByTime(0);
        const own = h.ops('history').filter((s) => !s.payload.stream);
        expect(own.map((s) => [s.payload.start, s.payload.end])).toEqual([[T0 + 2 * H, T0 + 2 * H + 30_000]]);
        expect(h.ops('bars').map((s) => s.payload.start)).toEqual([T0 + 2 * H]);
    });
});
