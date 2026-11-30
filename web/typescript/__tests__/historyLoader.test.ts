import { Comparison } from '../chart/compare';
import { BarPen, HistoryLoader, LIVE_LATE_MS, LoaderHost, LoaderPen, LoaderState, LoaderView } from '../component/HistoryLoader';

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);

interface Sent {
    op: string;
    payload: Record<string, any>;
    resolve(data?: unknown): void;
    reject(e: unknown): void;
}

/** A chart as the loader sees it, with the requests it made and what it said. */
function harness(over: { pens?: LoaderPen[]; span?: number; comparisons?: Comparison[]; bars?: BarPen[] } = {}) {
    let bars = over.bars ?? [];
    let comparisons = over.comparisons ?? [];
    const span = over.span ?? 10 * MIN;
    let pens: LoaderPen[] = over.pens ?? [{ id: 'p1', path: '[default]Tank/Level', discrete: false }];
    let width = 800;
    const state: LoaderState = {
        chart: { start: T0 - span, end: T0, live: true }, data: {}, barData: {}, compare: {}, compareBars: {}, loading: 0, loaded: null
    };
    const sent: Sent[] = [];
    const said = { toasts: [] as string[], failed: [] as string[], afterRead: 0, covered: 0 };
    let gen = 0;
    const view = (): LoaderView => ({
        chart: state.chart, pens, bars,
        width, comparisons, maxRange: Infinity, tz: 'UTC'
    });
    const host: LoaderHost = {
        request: <T>(op: string, payload: Record<string, unknown>) => new Promise<T>((resolve, reject) => {
            sent.push({ op, payload: payload as Record<string, any>, resolve: resolve as (d?: unknown) => void, reject });
        }),
        view,
        state: () => state,
        update: (fn) => { const p = fn(state); if (p) Object.assign(state, p); },
        generation: () => gen,
        mounted: () => true,
        penName: (id) => id,
        toast: (t) => said.toasts.push(t),
        failed: (t) => said.failed.push(t),
        afterRead: () => { said.afterRead++; },
        covered: () => { said.covered++; }
    };
    const loader = new HistoryLoader(host);
    const ops = (op: string) => sent.filter((s) => s.op === op);
    return {
        state, sent, said, loader, ops,
        nextChart: () => { gen++; loader.reset(); },
        setPens: (p: LoaderPen[]) => { pens = p; },
        setBars: (b: BarPen[]) => { bars = b; },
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
        jest.advanceTimersByTime(100);
        expect(h.ops('history')).toHaveLength(1);
        jest.advanceTimersByTime(200);
        expect(h.ops('history')).toHaveLength(2);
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
        expect(h.state.compare.day.p1.t).toEqual([T0 - MIN]);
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

describe('bars per period', () => {
    const H = 60 * MIN;
    const flow: BarPen = { id: 'p1', path: '[default]Line1/Flow', spec: 'hourly sum', every: 1, unit: 'h', value: 'sum' };
    const bars = (t: number[], v: number[]) => ({ mode: 'raw', t, v, ends: t.map((x) => x + H) });

    test('each comparison reads its own bars with the same setting, moved forward by its shift', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.loader.scheduleBars(true);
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

    test('bars read for an earlier setting or chart are dropped', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.loader.scheduleBars(true);
        jest.advanceTimersByTime(0);
        const old = h.ops('bars');
        h.nextChart();
        old[0].resolve({ pens: { p1: bars([T0 - H], [5]) } });
        old[1].resolve({ pens: { p1: bars([T0 - H - day.shift], [4]) } });
        await settle();
        expect(h.state.barData).toEqual({});
        expect(h.state.compareBars).toEqual({});
    });

    test('after a reset (another configuration), a fixed range read before is read again: history and bars', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.state.chart = { start: T0 - 4 * H, end: T0 - H, live: false };
        h.loader.schedule(true);
        h.loader.scheduleBars(true);
        jest.advanceTimersByTime(0);
        h.ops('history')[0].resolve({});
        h.ops('bars')[0].resolve({ pens: { p1: bars([T0 - 4 * H], [5]) } });
        await settle();
        // Covered: nothing is read again for the same range.
        h.loader.schedule(false);
        h.loader.scheduleBars(false);
        jest.advanceTimersByTime(1000);
        expect(h.ops('history')).toHaveLength(1);
        expect(h.ops('bars')).toHaveLength(1);
        // The chart forgets what it read (as on a switch of configuration) and the loader is reset.
        h.state.loaded = null;
        h.state.barData = {};
        h.nextChart();
        h.loader.schedule(false);
        h.loader.scheduleBars(false);
        jest.advanceTimersByTime(1000);
        expect(h.ops('history')).toHaveLength(2);
        expect(h.ops('bars')).toHaveLength(2);
    });

    test('a slow read is not given up for the 30-second refresh: its answer shows, then the next read starts', async () => {
        const h = harness({ bars: [flow], span: 3 * H });
        h.loader.scheduleBars(true);
        jest.advanceTimersByTime(0);
        expect(h.ops('bars')).toHaveLength(1);
        // Refreshes come while it is still read (40 seconds): none starts another.
        for (let i = 0; i < 8; i++) {
            jest.advanceTimersByTime(5_000);
            h.state.chart = { start: Date.now() - 3 * H, end: Date.now(), live: true };
            h.loader.scheduleBars(true);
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

    test('a read whose setting changed is given up; one whose inputs did not, is kept', async () => {
        const h = harness({ bars: [flow], comparisons: [day], span: 3 * H });
        h.loader.scheduleBars(true);
        jest.advanceTimersByTime(0);
        const [own, earlier] = h.ops('bars');
        h.setBars([{ ...flow, spec: 'daily sum', unit: 'd' }]);
        h.loader.scheduleBars(true);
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
        h.loader.schedule(true);
        jest.advanceTimersByTime(0);
        h.loader.scheduleBars(true);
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
        h.loader.scheduleBars(true);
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
        h.loader.scheduleBars(true);
        jest.advanceTimersByTime(0);
        const [, d] = h.ops('bars');
        h.setComparisons([week]);
        h.loader.scheduleBars(true);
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
        h.loader.scheduleBars(true);
        jest.advanceTimersByTime(0);
        const [own, earlier] = h.ops('bars');
        own.resolve({ pens: { p1: bars([T0 - H], [5]) } });
        earlier.reject(new Error('historian down'));
        await settle();
        expect(h.state.barData.p1.data!.v).toEqual([5]);
        expect(h.state.compareBars.day.p1.error?.message).toBe('historian down');
        expect(h.said.toasts[0]).toMatch(/comparison \(previous day\) of the bars could not be loaded/);
    });
});

