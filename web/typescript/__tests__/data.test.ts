import { formatValue, isoTime } from '../chart/format';
import { compareTooCoarse, needsQuery, planFor } from '../chart/aggregation';
import { appendLive, BAD, badPeriods, chartText, MAX_CHART_TEXT, LIVE_MAX_POINTS, OPEN_WINDOW, openSince, PenData, readSeries, sampleAt, sliceBracketed, windowOf, withLiveTail } from '../chart/series';
import { boundAnswers, boundNotesIn, MAX_BOUND_NOTES, parseAnnotations, parseBoundPens, parseQuality, parseRows, parseTime } from '../chart/boundPens';
import { MAX_NOTE_TEXT } from '../chart/state';

describe('aggregation sizing', () => {
    test('buckets follow the plot width within limits', () => {
        expect(planFor(800, 1).buckets).toBe(800);
        expect(planFor(20, 1).buckets).toBe(100);
        expect(planFor(10_000, 1).buckets).toBe(4000);
        expect(planFor(NaN, 1).buckets).toBe(800);
    });

    test('raw limit shrinks as pens add up but never below the floor', () => {
        const one = planFor(1000, 1).rawLimit;
        const many = planFor(1000, 16).rawLimit;
        expect(one).toBe(8000);
        expect(many).toBe(2000);
        expect(planFor(100_000, 1).rawLimit).toBe(30_000);
    });

    test('query only when needed', () => {
        const loaded = { start: 0, end: 1000, aggregated: false, width: 800 };
        expect(needsQuery(null, 0, 10, 800)).toBe(true);
        expect(needsQuery(loaded, 100, 900, 800)).toBe(false);
        expect(needsQuery(loaded, -100, 900, 800)).toBe(true);
        expect(needsQuery({ ...loaded, aggregated: true }, 100, 900, 800)).toBe(false);
        expect(needsQuery({ ...loaded, aggregated: true }, 100, 400, 800)).toBe(true);
        expect(needsQuery({ ...loaded, aggregated: true }, 0, 1000, 1600)).toBe(true);
    });

    test('a live window moving forward is fed by live values, not a new query', () => {
        const loaded = { start: 0, end: 1000, aggregated: false, width: 800, live: true };
        expect(needsQuery(loaded, 100, 1100, 800)).toBe(true);
        expect(needsQuery(loaded, 100, 1100, 800, true)).toBe(false);
        expect(needsQuery(loaded, -100, 900, 800, true)).toBe(true);
    });

    test('a live chart open a while still reads raw when zoomed in', () => {
        // Read aggregated over 8 h; live for 7 h since, dropping points before keepFrom.
        const H = 3_600_000;
        const loaded = { start: 0, end: 8 * H, aggregated: true, width: 800, live: true, droppedBefore: 7 * H - 0.4 * H };
        expect(needsQuery(loaded, 14 * H, 15 * H, 800, true)).toBe(true);
        // A pan back into the dropped part reads too; moving forward within it does not.
        expect(needsQuery({ ...loaded, aggregated: false }, 6 * H, 14 * H, 800, true)).toBe(true);
        expect(needsQuery({ ...loaded, aggregated: false }, 7 * H, 15 * H, 800, true)).toBe(false);
    });

    test('pausing a long-running live chart reads nothing and keeps its resolution', () => {
        const H = 3_600_000;
        // Read 8 h aggregated, live for 7 h since, then paused: shown up to 15 h.
        const loaded = { start: 0, end: 8 * H, aggregated: true, width: 800, live: false,
            droppedBefore: 6.6 * H, coveredUntil: 15 * H };
        expect(needsQuery(loaded, 7 * H, 15 * H, 800, false)).toBe(false);
        // A zoom into it still reads raw (the read was 8 h, not 15 h).
        expect(needsQuery(loaded, 14 * H, 15 * H, 800, false)).toBe(true);
    });

    test('going live from a past or paused range reads the gap', () => {
        const past = { start: 0, end: 1000, aggregated: false, width: 800 };
        expect(needsQuery(past, 100_000, 101_000, 800, true)).toBe(true);
        expect(needsQuery({ ...past, live: false }, 500, 1500, 800, true)).toBe(true);
    });

    test('a long live pen folds values into slices once past its raw budget', () => {
        let d: PenData = { mode: 'raw', t: [], v: [] };
        const fold = { sliceMs: 1000, rawBudget: 100 };
        for (let t = 1; t <= 10_000; t += 10) {
            d = appendLive(d, { mode: 'raw', t: [t], v: [t % 7] }, 0, fold);
        }
        // 100 raw points, then one point per 1 s slice for the rest.
        expect(d.t.length).toBeLessThan(115);
        expect(d.mode).toBe('agg');
        for (let i = 1; i < d.t.length; i++) expect(d.t[i]).toBeGreaterThan(d.t[i - 1]);
        // A closed slice keeps its value as more come in.
        const k = d.v.length - 3;
        const before = d.v[k];
        d = appendLive(d, { mode: 'raw', t: [10_005], v: [3] }, 0, fold);
        expect(d.v[k]).toBe(before);
        expect(d.min!.every((x, i) => x === null || x <= (d.v[i] as number))).toBe(true);
    });

    test('a folded slice counts each sample once, keeps the worst quality and its band on refresh', () => {
        const fold = { sliceMs: 1000, rawBudget: 0 };
        const agg: PenData = { mode: 'agg', t: [0], v: [5], min: [5], max: [5] };
        let d = appendLive(agg, { mode: 'raw', t: [2100, 2200], v: [10, 90] }, 0, fold);
        d = appendLive(d, { mode: 'raw', t: [2200, 2300], v: [90, 30] }, 0, fold);
        expect(d.t).toEqual([0, 2300]);
        expect(d.v[1]).toBeCloseTo(130 / 3, 6);
        expect([d.min![1], d.max![1]]).toEqual([10, 90]);
        // A late sample inside the open slice folds into it; the slice stays the last point.
        d = appendLive(d, { mode: 'raw', t: [2050], v: [50], q: [1] }, 0, fold);
        expect(d.t).toEqual([0, 2300]);
        expect(d.v[1]).toBeCloseTo(180 / 4, 6);
        expect(d.q![1]).toBe(1);
        d = appendLive(d, { mode: 'raw', t: [2400], v: [70] }, 0, fold);
        expect(d.v[1]).toBeCloseTo(250 / 5, 6);
        // A history refresh keeps the slice's band.
        const r = withLiveTail({ mode: 'agg', t: [0], v: [5], min: [5], max: [5] }, d, 1000);
        expect(r.t).toEqual([0, 2400]);
        expect([r.min![1], r.max![1]]).toEqual([10, 90]);
    });

    test('an open slice keeps running statistics and a bounded window, not every sample', () => {
        const fold = { sliceMs: 10_000_000, rawBudget: 0 };
        let d: PenData = { mode: 'agg', t: [0], v: [5], min: [5], max: [5] };
        // 2,400 samples into one slice, a batch at a time.
        for (let i = 1; i <= 2400; i++) d = appendLive(d, { mode: 'raw', t: [i * 10], v: [i % 2 ? 1 : 3] }, 0, fold);
        expect(d.t).toEqual([0, 24_000]);
        expect(d.open!.n).toBe(2400);
        expect(d.open!.ts.length).toBe(OPEN_WINDOW);
        expect(d.v[1]).toBe(2);
        expect([d.min![1], d.max![1]]).toEqual([1, 3]);
        // A sample sent again is not counted twice, also one older than the window.
        d = appendLive(d, { mode: 'raw', t: [24_000, 100], v: [3, 3] }, 0, fold);
        expect(d.open!.n).toBe(2400);
        // A refresh that holds none of the slice keeps it whole; one that holds part of the
        // window rebuilds it from the samples after what it holds.
        expect(openSince(d.open!, 5, 5)!.n).toBe(2400);
        const part = openSince(d.open!, 23_900, 23_900)!;
        expect(part.n).toBe(10);
        expect(part.first).toBe(23_910);
        expect(openSince(d.open!, 24_000, 24_000)).toBeNull();
        // (Before the window: some dropped samples may be after the cut, so the whole slice.)
        expect(openSince(d.open!, 1000, 1000)!.n).toBe(2400);
    });

    test('a live pen keeps at most its retention bound, also discrete and bad values', () => {
        let d: PenData = { mode: 'raw', t: [], v: [] };
        for (let t = 1; t <= 500; t++) d = appendLive(d, { mode: 'raw', t: [t], v: ['on'], q: [t % 3 ? 0 : BAD] }, 0, undefined, 100);
        expect(d.t.length).toBe(100);
        expect(d.t[0]).toBe(401);
        expect(d.q!.length).toBe(100);
        expect(LIVE_MAX_POINTS).toBeGreaterThan(planFor(4000, 1).rawLimit);
    });

    test('a raw refresh never counts a folded sample twice and keeps the series aggregated', () => {
        const fold = { sliceMs: 1000, rawBudget: 0 };
        let d = appendLive({ mode: 'agg', t: [0], v: [5], min: [5], max: [5] },
            { mode: 'raw', t: [2100, 2200], v: [10, 90] }, 0, fold);
        expect(d.v[1]).toBe(50);
        // History now has the 10 at 2100 but not yet the 90.
        const r = withLiveTail({ mode: 'raw', t: [0, 2100], v: [5, 10] }, d, 2150);
        expect(r.t).toEqual([0, 2100, 2200]);
        expect(r.v).toEqual([5, 10, 90]);
        expect(r.mode).toBe('agg');
        expect([r.min![2], r.max![2]]).toEqual([90, 90]);
        // The rebuilt slice keeps taking values.
        const next = appendLive(r, { mode: 'raw', t: [2300], v: [30] }, 0, fold);
        expect(next.v[2]).toBe(60);
    });

    test('after an aggregated read, live samples inside its slices are not kept twice', () => {
        const agg: PenData = { mode: 'agg', t: [0], v: [50], min: [10], max: [90] };
        const current: PenData = { mode: 'raw', t: [980, 990, 1100], v: [90, 10, 30] };
        expect(withLiveTail(agg, current, 1000).t).toEqual([0, 1100]);
    });

    test('an unstored bad live reading survives an aggregated refresh', () => {
        const agg: PenData = { mode: 'agg', t: [0], v: [50], min: [10], max: [90] };
        const current: PenData = { mode: 'raw', t: [980, 990], v: [90, 0], q: [0, 2] };
        const r = withLiveTail(agg, current, 1000);
        expect(r.t).toEqual([0, 990]);
        expect(r.q![1]).toBe(2);
        // A recovery after it stays too, so the fault ends where it ended.
        const rec: PenData = { mode: 'raw', t: [980, 990, 995], v: [90, 0, 70], q: [0, 2, 0] };
        const r2 = withLiveTail(agg, rec, 1000);
        expect(r2.t).toEqual([0, 990, 995]);
        expect(r2.q!.slice(1)).toEqual([2, 0]);
    });

    test('a live fault and its recovery survive refreshes, also a second one and folded recoveries', () => {
        const fold = { sliceMs: 10, rawBudget: 0 };
        let cur = appendLive({ mode: 'agg', t: [0], v: [5], min: [5], max: [5] },
            { mode: 'raw', t: [990, 995, 997, 1005], v: [0, 7, 8, 9], q: [2, 0, 0, 0] }, 0, fold);
        const agg: PenData = { mode: 'agg', t: [0, 980], v: [5, 6], min: [5, 6], max: [5, 6] };
        // The historian has a slice from 980 (good) but not the live fault.
        const r1 = withLiveTail(agg, cur, 1000, 0);
        const badAt = r1.t.findIndex((_, i) => r1.q?.[i] === 2);
        expect(badAt).toBeGreaterThan(0);
        expect(r1.t.slice(badAt + 1).length).toBeGreaterThan(0);
        // A second refresh whose previous read ended after the fault keeps it too.
        const r2 = withLiveTail(agg, r1, 1000, 1002);
        expect(r2.q?.some((q) => q === 2)).toBe(true);
        expect(r2.t[r2.t.length - 1]).toBe(cur.t[cur.t.length - 1]);
    });

    test('a recovery still in the open live slice survives two refreshes', () => {
        const fold = { sliceMs: 10, rawBudget: 0 };
        const cur = appendLive({ mode: 'agg', t: [0], v: [5], min: [5], max: [5] },
            { mode: 'raw', t: [990, 995, 997], v: [0, 7, 8], q: [2, 0, 0] }, 0, fold);
        const agg: PenData = { mode: 'agg', t: [0, 980], v: [5, 6], min: [5, 6], max: [5, 6] };
        const r1 = withLiveTail(agg, cur, 1000, 0);
        const r2 = withLiveTail(agg, r1, 1000, 1002);
        for (const r of [r1, r2]) {
            const bad = r.t.findIndex((_, i) => r.q?.[i] === 2);
            expect(bad).toBeGreaterThan(0);
            // The fault ends at the recovery: a good point follows it.
            expect(r.t.length).toBeGreaterThan(bad + 1);
            expect(r.q![r.t.length - 1]).toBe(0);
        }
    });

    test('what the historian has not stored yet stays through resume and a second read', () => {
        // Aggregated history whose last stored value is at 900; live samples at 950 (a spike)
        // and 980 are not in it, though the read ran to 1000.
        const agg: PenData = { mode: 'agg', t: [0, 500], v: [5, 6], min: [5, 6], max: [5, 6], storedUntil: 900 };
        const current: PenData = { mode: 'raw', t: [100, 950, 980], v: [5, 99, 7], storedUntil: 100 };
        const r = withLiveTail(agg, current, 1000);
        expect(r.t).toEqual([0, 500, 950, 980]);
        expect(r.storedUntil).toBe(900);
        // A second (raw) read before the historian catches up keeps them too.
        const raw: PenData = { mode: 'raw', t: [0, 400, 900], v: [5, 6, 6], storedUntil: 900 };
        const r2 = withLiveTail(raw, r, 1100, 1000);
        expect(r2.t).toEqual([0, 400, 900, 950, 980]);
        // Once it holds them, history wins.
        const caught: PenData = { mode: 'raw', t: [0, 950, 980], v: [5, 98, 7], storedUntil: 980 };
        expect(withLiveTail(caught, r2, 1200, 1100).v).toEqual([5, 98, 7]);
    });

    test('a tag with nothing stored yet keeps its live values through refreshes', () => {
        const empty: PenData = { mode: 'raw', t: [], v: [], storedUntil: 0 };
        const live: PenData = { mode: 'raw', t: [500, 600], v: [1, 2], storedUntil: 0 };
        expect(withLiveTail(empty, live, 1000, 900).t).toEqual([500, 600]);
    });

    test('a closed live slice that straddles what the historian holds is kept', () => {
        const fold = { sliceMs: 60, rawBudget: 0 };
        let cur = appendLive({ mode: 'agg', t: [0], v: [5], min: [5], max: [5] },
            { mode: 'raw', t: [30, 55, 70], v: [5, 99, 6] }, 0, fold);
        // The slice 0-60 is closed (its point at 55); the historian holds up to 35.
        const hist: PenData = { mode: 'raw', t: [0, 30], v: [5, 5], storedUntil: 35 };
        const r = withLiveTail(hist, cur, 100, 0);
        expect(r.max!.some((x) => x === 99)).toBe(true);
    });

    test('only values that came in live are merged, up to a fixed range end', () => {
        // On screen: an earlier read's points (to 900) and live values from 950.
        const shown: PenData = { mode: 'raw', t: [100, 500, 900, 950, 980, 1050], v: [1, 2, 3, 4, 5, 6] };
        const hist: PenData = { mode: 'raw', t: [0, 400], v: [0, 2], storedUntil: 400 };
        const r = withLiveTail(hist, shown, 1000, -Infinity, { from: 950, to: 1000 });
        expect(r.t).toEqual([0, 400, 950, 980]);
    });

    test('no sample past the time a pen is held to', () => {
        const d: PenData = { mode: 'raw', t: [0, 10], v: [1, 2], heldUntil: 15 };
        expect(sampleAt(d, 12, false)?.v).toBe(2);
        expect(sampleAt(d, 20, false)).toBeNull();
    });

    test('exact digits follow their live points', () => {
        const d = appendLive({ mode: 'raw', t: [1, 2], v: [1, 2] },
            { mode: 'raw', t: [3], v: [9007199254740992], exact: { 0: '9007199254740993' } }, 1.5);
        expect(d.t).toEqual([1, 2, 3]);
        expect(d.exact).toEqual({ 2: '9007199254740993' });
        const e = appendLive(d, { mode: 'raw', t: [4], v: [1] }, 3.5);
        expect(e.t).toEqual([3, 4]);
        expect(e.exact).toEqual({ 0: '9007199254740993' });
    });
});

describe('live merges', () => {
    test('a live batch out of order keeps the series in order', () => {
        const d: PenData = { mode: 'raw', t: [90], v: [1] };
        const out = appendLive(d, { mode: 'raw', t: [100, 103, 102, 104], v: [2, 3, 4, 5] }, 0);
        expect(out.t).toEqual([90, 100, 102, 103, 104]);
        expect(out.v).toEqual([1, 2, 4, 3, 5]);
        // A value at a timestamp already there is not doubled.
        expect(appendLive(out, { mode: 'raw', t: [102], v: [9] }, 0).t).toEqual([90, 100, 102, 103, 104]);
    });

    test('a gateway buffer overrun is kept as a flag', () => {
        const out = appendLive({ mode: 'raw', t: [1], v: [1] }, { mode: 'raw', t: [2], v: [2], truncated: true }, 0);
        expect(out.overrun).toBe(true);
    });

    test('history replacing a live pen keeps the newer live values', () => {
        const current: PenData = { mode: 'raw', t: [10, 20, 30, 40], v: [1, 2, 3, 4] };
        const history: PenData = { mode: 'raw', t: [5, 10, 20, 25], v: [0, 1, 2, 2.5] };
        expect(withLiveTail(history, current).t).toEqual([5, 10, 20, 25, 30, 40]);
        expect(withLiveTail(history, undefined)).toBe(history);
        // A bounding point after the read's end does not hide the live values before it.
        const bounded: PenData = { mode: 'raw', t: [5, 10, 51], v: [0, 1, 5] };
        const live: PenData = { mode: 'raw', t: [10, 31, 41], v: [1, 3, 4], overrun: true };
        const m = withLiveTail(bounded, live, 30);
        expect(m.t).toEqual([5, 10, 31, 41, 51]);
        expect(m.overrun).toBe(true);
        // The historian lags: values after its last stored point stay on screen.
        expect(withLiveTail({ mode: 'raw', t: [5, 10], v: [0, 1] }, current).t).toEqual([5, 10, 20, 30, 40]);
    });

    test('exact text of large integers and the reduced flag are read', () => {
        const r = readSeries({ mode: 'raw', t: [1], v: [9007199254740992], exact: { 0: '9007199254740993' }, reduced: true });
        expect(r.data!.exact).toEqual({ 0: '9007199254740993' });
        expect(r.data!.reduced).toBe(true);
    });
});

describe('series', () => {
    const d: PenData = { mode: 'raw', t: [0, 10, 20, 30], v: [1, 2, null, 4], q: [0, 0, 2, 0] };

    test('reads gateway series and errors', () => {
        expect(readSeries({ error: 'forbidden', message: 'No' }).error).toEqual({ code: 'forbidden', message: 'No' });
        expect(readSeries({ t: [1], v: [] }).error).toBeDefined();
        expect(readSeries({ mode: 'agg', t: [1], v: [2], min: [1], max: [3] }).data?.min).toEqual([1]);
    });

    test('live appends only newer values and never touches older ones', () => {
        const before = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 2, 3] };
        const out = appendLive(before, { mode: 'raw', t: [10, 20, 25, 30], v: [99, 99, 4, 5], q: [0, 0, 0, 2] }, 0);
        expect(out.t).toEqual([0, 10, 20, 25, 30]);
        expect(out.v).toEqual([1, 2, 3, 4, 5]);
        expect(out.q).toEqual([0, 0, 0, 0, 2]);
        expect(before.t).toEqual([0, 10, 20]);
    });

    test('live drops what scrolled out but keeps one point before the window', () => {
        const out = appendLive({ mode: 'raw', t: [0, 10, 20], v: [1, 2, 3] }, { mode: 'raw', t: [30], v: [4] }, 15);
        expect(out.t).toEqual([10, 20, 30]);
    });

    test('live appends to an aggregated pen keep the band columns aligned', () => {
        const out = appendLive({ mode: 'agg', t: [0], v: [1], min: [0], max: [2] }, { mode: 'raw', t: [5], v: [3] }, 0);
        expect(out.min).toEqual([0, 3]);
        expect(out.max).toEqual([2, 3]);
    });

    test('sample for the x-trace: hold for steps, interpolate for lines, null in gaps', () => {
        expect(sampleAt(d, 5, false)).toMatchObject({ v: 1, interpolated: false });
        expect(sampleAt(d, 5, true)).toMatchObject({ v: 1.5, interpolated: true });
        expect(sampleAt(d, 25, true)).toMatchObject({ v: null, q: 2 });
        expect(sampleAt(d, -1, true)).toBeNull();
        expect(sampleAt(d, 99, true)).toMatchObject({ v: 4 });
        // Between a good value and a bad one the line stops: what follows reads as the bad quality it leads into.
        const fault = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 2, 3], q: [0, 0, 2] };
        expect(sampleAt(fault, 15, true)).toMatchObject({ v: null, q: 2 });
        expect(sampleAt(fault, 15, false)).toMatchObject({ v: 2 });
        expect(sampleAt(fault, 20, true)).toMatchObject({ v: null, q: 2 });
    });

    test('bad periods and windows', () => {
        expect(badPeriods(d, 100)).toEqual([[20, 30]]);
        expect(badPeriods({ mode: 'raw', t: [0, 5], v: [1, null] }, 100)).toEqual([[5, 100]]);
        expect(windowOf(d.t, 10, 20)).toEqual([1, 3]);
        expect(windowOf(d.t, 11, 19)).toEqual([2, 2]);
    });
});

describe('bound pens that follow the range', () => {
    test('a binding that says what it covers answers only the range it was asked for', () => {
        const T = 1_000_000_000_000;
        const [p] = parseBoundPens([{ id: 'x', start: T, end: T + 100_000, data: [] }]);
        expect(boundAnswers(p, { dataStart: T, end: T + 100_000 })).toBe(true);
        expect(boundAnswers(p, { dataStart: T - 3_600_000, end: T + 100_000 })).toBe(false);
        // (A wider answer is one of an earlier read: a zoom in asks again.)
        expect(boundAnswers(p, { dataStart: T + 1000, end: T + 50_000 })).toBe(false);
        const [q] = parseBoundPens([{ id: 'y', data: [] }]);
        expect(boundAnswers(q, { dataStart: 0, end: 1e13 })).toBe(true);
    });

    test('only a binding without start and end fields has no range; part of one, or one that is none, covers nothing', () => {
        const T = 1_000_000_000_000;
        const parse = (o: object) => parseBoundPens([{ id: 'x', data: [[T, 1]], ...o }])[0];
        expect(parse({}).coverProblem).toBeUndefined();
        expect(parse({}).covers).toBeUndefined();
        expect(parse({ start: undefined, end: undefined }).coverProblem).toBeUndefined();
        // (Fields set to null are there: a binding that clears them while its query runs holds older rows; Sol, round 31.)
        const cases: Array<[object, RegExp]> = [
            [{ start: null, end: null }, /^it gives neither a start nor an end for its rows$/],
            [{ start: null }, /neither a start nor an end/],
            [{ start: null, end: T }, /an end but no start/],
            [{ start: T }, /a start but no end/],
            [{ end: T }, /an end but no start/],
            [{ start: T + 1, end: T }, /its end is before its start/],
            [{ start: 'later', end: T }, /its start is not a time/],
            [{ start: T, end: NaN }, /its end is not a time/],
            [{ start: -5, end: T }, /its start is not a time/],
            // (Text other than a number or ISO 8601 is no time, where Date.parse reads '-5' as 2001; Fable, round 31.)
            [{ start: '-5', end: T }, /its start is not a time/],
            [{ start: T, end: 'Batch 12' }, /its end is not a time/]
        ];
        for (const [o, why] of cases) {
            const p = parse(o);
            expect(p.covers).toBeUndefined();
            expect(p.coverProblem).toMatch(why);
            expect(boundAnswers(p, { dataStart: T, end: T })).toBe(false);
            expect(boundAnswers(p, { dataStart: 0, end: 1e13 })).toBe(false);
        }
        expect(parse({ start: new Date(T), end: String(T + 1000) }).covers).toEqual({ start: T, end: T + 1000 });
    });
});

describe('bound pens, discrete text', () => {
    test('a long text value is cut on the chart as the gateway cuts a tag\'s, and an export keeps it whole', () => {
        // (The gateway's Series.chartText: the first 256 characters, the count of characters and
        // the CRC-32 of the whole value's UTF-8 bytes.)
        expect(MAX_CHART_TEXT).toBe(256);
        expect(chartText('x'.repeat(256))).toBe('x'.repeat(256));
        expect(chartText('a'.repeat(4096))).toBe(`${'a'.repeat(256)}\u2026 (4096 characters, #9c99dc73)`);
        // (A character of two units across the cut is left out whole, and counted as one.)
        expect(chartText(`${'x'.repeat(255)}\u{1F600}${'y'.repeat(10)}`)).toBe(`${'x'.repeat(255)}\u2026 (266 characters, #750b9868)`);
        const jam = `${'Line stopped: '.repeat(100)}jam`;
        const door = `${'Line stopped: '.repeat(100)}door`;
        const [p] = parseBoundPens([{ id: 'events', data: [{ t: 1, v: jam }, { t: 2, v: door }, { t: 3, v: 'Running' }, { t: 4, v: jam }] }]);
        expect(p.data.v[0]).toBe(`${jam.slice(0, 256)}\u2026 (1403 characters, #cf517c29)`);
        // Two values that differ only past the cut stay two states; the same value is one.
        expect(p.data.v[1]).not.toBe(p.data.v[0]);
        expect(p.data.v[3]).toBe(p.data.v[0]);
        expect(p.data.v[2]).toBe('Running');
        expect(p.rows.v).toEqual([jam, door, 'Running', jam]);
        // (Also with gap points, and a code the states map names keeps its label.)
        const [g] = parseBoundPens([{ id: 'g', gapAfter: 1000, states: { [door]: 'Door open' },
            data: [{ t: 0, v: jam }, { t: 5000, v: door }] }]);
        expect(g.data.v).toEqual([chartText(jam), null, door]);
        expect(formatValue(g.data.v[2], undefined, undefined, g.states)).toBe('Door open');
        expect(g.rows.v).toEqual([jam, door]);
    });

    test('an explicitly discrete pen keeps numeric-looking text as distinct states', () => {
        const [p] = parseBoundPens([{ id: 'x', discrete: true, data: [{ t: 1, v: '001' }, { t: 2, v: '1' }, { t: 3, v: '01' }] }]);
        expect(p.data.v).toEqual(['001', '1', '01']);
        const [n] = parseBoundPens([{ id: 'y', data: [{ t: 1, v: '001' }] }]);
        expect(n.data.v).toEqual([1]);
        // Also with a states map naming them apart.
        const [m] = parseBoundPens([{ id: 'z', discrete: true, states: { '001': 'Recipe A', '01': 'Recipe B' },
            data: [{ t: 1, v: '001' }, { t: 2, v: '01' }] }]);
        expect(m.data.v).toEqual(['001', '01']);
        expect(formatValue('001', undefined, undefined, m.states)).toBe('Recipe A');
        expect(formatValue('01', undefined, undefined, m.states)).toBe('Recipe B');
    });

    test('a pen discrete through its states map keeps the codes the map names apart', () => {
        const [p] = parseBoundPens([{ id: 'r', states: { '001': 'Recipe A', '01': 'Recipe B', '2': 'Recipe C' },
            data: [{ t: 1, v: '001' }, { t: 2, v: '01' }, { t: 3, v: '2' }, { t: 4, v: 2 }] }]);
        expect(p.discrete).toBe(true);
        expect(p.data.v).toEqual(['001', '01', 2, 2]);
        expect(p.data.v.map((v) => formatValue(v, undefined, undefined, p.states))).toEqual(['Recipe A', 'Recipe B', 'Recipe C', 'Recipe C']);
        // Fixed-width text from SQL.
        const [q] = parseBoundPens([{ id: 'r', states: { '001': 'Recipe A', '01': 'Recipe B' },
            data: [{ t: 1, v: '001 ' }, { t: 2, v: '01  ' }] }]);
        expect(q.data.v.map((v) => formatValue(v, undefined, undefined, q.states))).toEqual(['Recipe A', 'Recipe B']);
        // Padded and unpadded text are one state; a padded key as written wins over a number.
        const [u] = parseBoundPens([{ id: 'u', states: { '001': 'Recipe A' }, data: [{ t: 1, v: '001 ' }, { t: 2, v: '001' }] }]);
        expect(u.data.v).toEqual(['001', '001']);
        const [e] = parseBoundPens([{ id: 'e', states: { '001 ': 'Recipe A', '1': 'Recipe B' }, data: [{ t: 1, v: '001 ' }] }]);
        expect(formatValue(e.data.v[0], undefined, undefined, e.states)).toBe('Recipe A');
        // A padded key names the unpadded text too.
        const [k] = parseBoundPens([{ id: 'k', states: { '001 ': 'Recipe A' }, data: [{ t: 1, v: '001' }] }]);
        expect(k.data.v).toEqual(['001']);
        expect(formatValue(k.data.v[0], undefined, undefined, k.states)).toBe('Recipe A');
        // Also explicitly discrete, with a competing numeric key.
        for (const discrete of [true, undefined]) {
            const [d] = parseBoundPens([{ id: 'd', discrete, states: { '001 ': 'Recipe A', '1': 'Recipe B' },
                data: [{ t: 1, v: '001' }, { t: 2, v: 1 }] }]);
            expect(d.data.v[0]).toBe('001');
            expect(d.data.v.map((v) => formatValue(v, undefined, undefined, d.states))).toEqual(['Recipe A', 'Recipe B']);
        }
    });

    test('a text code is looked up as written, then as its number; only own keys', () => {
        const states = { '1': 'Running', '0': 'Stopped' };
        expect(formatValue('1.0', undefined, undefined, states)).toBe('Running');
        expect(formatValue('1 ', undefined, undefined, states)).toBe('Running');
        expect(formatValue('A03', undefined, undefined, states)).toBe('A03');
        expect(formatValue('constructor', undefined, undefined, states)).toBe('constructor');
    });
});

describe('bound pens', () => {
    test('times: epoch ms (seconds only when asked for), ISO, dates', () => {
        expect(parseTime(1732521600000)).toBe(1732521600000);
        expect(parseTime(1732521600, 's')).toBe(1732521600000);
        expect(parseTime('1732521600', 's')).toBe(1732521600000);
        // (Never guessed: 1 January 1972 in milliseconds is in 1972, not the year 3968.)
        const y1972 = Date.UTC(1972, 0, 1);
        expect(y1972).toBeLessThan(1e11);
        expect(parseTime(y1972)).toBe(y1972);
        expect(parseTime(String(y1972))).toBe(y1972);
        expect(parseTime('2026-11-25T10:00:00Z')).toBe(Date.UTC(2026, 10, 25, 10));
        expect(parseTime(new Date(5e12))).toBe(5e12);
        expect(parseTime('nonsense')).toBeNull();
    });

    test('time text is a number or ISO 8601 (Fable, round 31): anything else is an unreadable row, never a guess', () => {
        expect(parseTime('2026-11-25')).toBe(Date.UTC(2026, 10, 25));
        expect(parseTime('2026-11-25T10:00Z')).toBe(Date.UTC(2026, 10, 25, 10));
        expect(parseTime('2026-11-25T10:00:00.250+01:00')).toBe(Date.UTC(2026, 10, 25, 9, 0, 0, 250));
        expect(parseTime('2026-11-25T10:00:00+0100')).toBe(Date.UTC(2026, 10, 25, 9));
        expect(parseTime('2026-11-25 10:00:00Z')).toBe(Date.UTC(2026, 10, 25, 10));
        expect(parseTime(' 2026-11-25T10:00:00Z ')).toBe(Date.UTC(2026, 10, 25, 10));
        // (Without a zone, the browser's own, as Date.parse reads it.)
        expect(parseTime('2026-11-25T10:00:00')).toBe(new Date(2026, 10, 25, 10).getTime());
        // (An offset in hours alone, as PostgreSQL writes a timestamptz as text; Fable, round 32.)
        expect(parseTime('2026-11-30 10:00:00+01')).toBe(Date.UTC(2026, 10, 30, 9));
        expect(parseTime('2026-11-30 10:00:00.5-05')).toBe(Date.UTC(2026, 10, 30, 15, 0, 0, 500));
        expect(parseTime('2026-11-30T10:00+0530')).toBe(Date.UTC(2026, 10, 30, 4, 30));
        // (The same reading in the form every browser reads alike.)
        expect(isoTime('2026-11-30 10:00:00+01')).toBe(Date.parse('2026-11-30T10:00:00+01:00'));
        for (const text of ['-5', '+5', 'Batch 12', 'Nov 25 2026', 'Wed, 25 Nov 2026 10:00:00 GMT', '2026-11', '2026-02-31',
            '2026-11-25T24:00:00Z', '2026-11-25T10:60Z', '2026-11-25T10:00:00 Z', '2026-11-25T10', '2026-11-25T10:00+1',
            '2026-11-25T10:00+25', '2026-11-25T10:00+01:60', '2026-11-25T10:00+01:0', '2026-11-25+01']) {
            expect([text, parseTime(text)]).toEqual([text, null]);
        }
        const { data, skipped } = parseRows([['-5', 1], ['Batch 12', 2], ['2026-11-25T10:00:00Z', 3], [String(Date.UTC(2026, 10, 25, 11)), 4]]);
        expect(skipped).toBe(2);
        expect(data.t).toEqual([Date.UTC(2026, 10, 25, 10), Date.UTC(2026, 10, 25, 11)]);
        expect(data.v).toEqual([3, 4]);
    });

    test('a dataset row that is not an array (null too) is an unreadable row, never thrown while the chart draws (Fable, round 31)', () => {
        const rows = { columns: ['t_stamp', 'value'], rows: [[1e12, 1], null, 'x', { t_stamp: 3e12, value: 3 }, [2e12, 2]] };
        expect(() => parseRows(rows)).not.toThrow();
        const r = parseRows(rows);
        expect(r.skipped).toBe(3);
        expect(r.data.t).toEqual([1e12, 2e12]);
        expect(r.data.v).toEqual([1, 2]);
        const [pen] = parseBoundPens([{ id: 'lab', data: rows }]);
        expect(pen.skipped).toBe(3);
        // (Column-major, with a column that is not one: its values are none, its rows still read by their times.)
        const cols = parseRows({ columns: ['time', 'value'], rows: [[1e12, 2e12, 3e12], null] });
        expect(cols.data.t).toEqual([1e12, 2e12, 3e12]);
        expect(cols.data.v).toEqual([null, null, null]);
        // (A first row that is not an array: rows, the first skipped.)
        const nullFirst = parseRows({ columns: ['time', 'value'], rows: [null, [1e12, 2]] });
        expect([nullFirst.data.t, nullFirst.skipped]).toEqual([[1e12], 1]);
    });

    test('a pen\'s row times follow its timeUnit; its start and end are milliseconds whatever it says', () => {
        const y1972 = Date.UTC(1972, 0, 1);
        const [ms, s] = parseBoundPens([
            { id: 'ms', data: [[y1972, 1], [y1972 + 60_000, 2]], start: y1972, end: y1972 + 3_600_000 },
            { id: 's', timeUnit: 's', data: [{ t: 1732521600, v: 1 }], start: y1972, end: y1972 + 3_600_000 }
        ]);
        expect(ms.rows.t).toEqual([y1972, y1972 + 60_000]);
        expect(new Date(ms.rows.t[0]).getUTCFullYear()).toBe(1972);
        expect(ms.covers).toEqual({ start: y1972, end: y1972 + 3_600_000 });
        expect(s.rows.t).toEqual([1732521600000]);
        expect(s.covers).toEqual({ start: y1972, end: y1972 + 3_600_000 });
    });

    test('qualities: codes, names, booleans', () => {
        expect(parseQuality(192)).toBe(0);
        expect(parseQuality(undefined)).toBe(0);
        expect(parseQuality('Good_Unspecified')).toBe(0);
        expect(parseQuality('Bad_Stale')).toBe(2);
        expect(parseQuality('Uncertain')).toBe(1);
        expect(parseQuality(false)).toBe(2);
        // Numbers as Ignition reads them (QualityCode.getQualityFromUserCode and getLevel).
        expect(parseQuality(200)).toBe(0); // Good_Provisional
        expect(parseQuality(257)).toBe(1); // Uncertain_LastKnownValue subcode
        expect(parseQuality(513)).toBe(2); // Bad_Unauthorized subcode
        expect(parseQuality(769)).toBe(2); // an error
        expect(parseQuality(1073742080)).toBe(1); // Uncertain
        expect(parseQuality(-2147483136)).toBe(2); // Bad
        expect(parseQuality(-1073741056)).toBe(2); // Error
    });

    test('qualities as text, as a query or a script may give them: numeric text is the code, true and false booleans', () => {
        expect(parseQuality('192')).toBe(0);
        expect(parseQuality(' 192 ')).toBe(0);
        expect(parseQuality('300')).toBe(1);
        expect(parseQuality('600')).toBe(2);
        expect(parseQuality('-2147483136')).toBe(2);
        expect(parseQuality('1073742080')).toBe(1);
        expect(parseQuality('true')).toBe(0);
        expect(parseQuality('TRUE')).toBe(0);
        expect(parseQuality('false')).toBe(2);
        expect(parseRows([{ t: 1e12, v: 1, q: '192' }, { t: 2e12, v: 2, q: 'false' }]).data.q).toEqual([0, 2]);
    });

    test('a dataset as Perspective hands it to a component: one object per row keyed by its column names', () => {
        // (PropertyTree.read of a dataset prop, 8.3.6: its columns' data row by row, in column order.)
        const rows = [{ sampled_at: 2e12, ntu: 0.42 }, { sampled_at: 1e12, ntu: 0.4 }];
        const { data, skipped } = parseRows(rows);
        expect(skipped).toBe(0);
        expect(data.t).toEqual([1e12, 2e12]);
        expect(data.v).toEqual([0.4, 0.42]);
        // A known value name is the value wherever it is, the time the first column of another name.
        expect(parseRows([{ value: 7, sampled_at: 1e12, approved: 192 }]).data).toEqual({ mode: 'raw', t: [1e12], v: [7] });
        expect(parseRows([{ sampled_at: '2026-11-25T10:00:00Z', reading: 3, quality: 'Bad' }]).data)
            .toEqual({ mode: 'raw', t: [Date.UTC(2026, 10, 25, 10)], v: [3], q: [2] });
        // And as { columns, rows } by the same rule.
        expect(parseRows({ columns: [{ name: 'sampled_at' }, { name: 'ntu' }], rows: [[1e12, 0.4]] }).data.v).toEqual([0.4]);
    });

    test('rows as objects with any common key, sorted, bad rows skipped', () => {
        const { data, skipped } = parseRows([
            { t_stamp: '2026-11-25T10:00:00Z', value: '7.25', quality: 192 },
            { timestamp: Date.UTC(2026, 10, 25, 9), Value: 7 },
            { foo: 1 }
        ]);
        expect(skipped).toBe(1);
        expect(data.t).toEqual([Date.UTC(2026, 10, 25, 9), Date.UTC(2026, 10, 25, 10)]);
        expect(data.v).toEqual([7, 7.25]);
        expect(data.q).toBeUndefined();
    });

    test('pairs, bands and quality', () => {
        expect(parseRows([[2000, 1], [1000, 2, 'Bad']]).data).toEqual({ mode: 'raw', t: [1000, 2000], v: [2, 1], q: [2, 0] });
        const band = parseRows([{ t: 1e12, v: 5, min: 4, max: 6 }, { t: 2e12, v: 7 }]).data;
        expect(band.mode).toBe('agg');
        expect(band.min).toEqual([4, 7]);
    });

    test('datasets in both orientations', () => {
        const rows = parseRows({ columns: ['t_stamp', 'ph'], rows: [[1e12, 7], [2e12, 8]] }).data;
        expect(rows.v).toEqual([7, 8]);
        const cols = parseRows({ $columns: [{ name: 'time' }, { name: 'value' }, { name: 'quality' }], data: [[1e12, 2e12], [1, 2], [192, 0]] }).data;
        expect(cols.t).toEqual([1e12, 2e12]);
        expect(cols.v).toEqual([1, 2]);
    });

    test('pen definitions with defaults, unique ids, discrete detection', () => {
        const pens = parseBoundPens([
            { id: 'lab', name: 'Lab pH', unit: 'pH', data: [] },
            { id: 'lab', data: [{ t: 1e12, v: 'Running' }] },
            { name: 'Mode', states: { 0: 'Off', 1: 'On' }, data: [] },
            'nope'
        ]);
        expect(pens.map((p) => p.id)).toEqual(['lab', 'lab_2', 'Mode']);
        expect(pens[0]).toMatchObject({ name: 'Lab pH', unit: 'pH', discrete: false, visible: true });
        expect(pens[1].discrete).toBe(true);
        expect(pens[2]).toMatchObject({ discrete: true, states: { 0: 'Off', 1: 'On' } });
        expect(parseBoundPens(null)).toEqual([]);
    });
});

describe('comparison resolution and edges', () => {
    const H = 3_600_000;
    test('an aggregated comparison is read again when the range narrows or the chart widens', () => {
        const cover = { start: 0, end: 35 * H, aggregated: true, width: 800 };
        expect(compareTooCoarse(cover, 27 * H, 35 * H, 800)).toBe(true);
        expect(compareTooCoarse(cover, 5 * H, 35 * H, 800)).toBe(false);
        expect(compareTooCoarse(cover, 0, 35 * H, 1300)).toBe(true);
        expect(compareTooCoarse({ ...cover, aggregated: false }, 27 * H, 35 * H, 800)).toBe(false);
        expect(compareTooCoarse(null, 27 * H, 35 * H, 800)).toBe(false);
    });

    test('a line keeps the rows on either side of a window', () => {
        const d: PenData = { mode: 'raw', t: [0, 10, 20, 30], v: [1, 2, 3, 4] };
        expect(sliceBracketed(d, 5, 25).t).toEqual([0, 10, 20, 30]);
        expect(sliceBracketed(d, 12, 18).t).toEqual([10, 20]);
        // A sparse line holds its last value, as the chart draws it.
        expect(sliceBracketed(d, 31, 40).t).toEqual([30]);
        expect(sliceBracketed(d, -10, -5).t).toEqual([0]);
        // Interpolated at the window's edge as the direct read is.
        expect(sampleAt(sliceBracketed(d, 12, 18), 15, true)?.v).toBeCloseTo(2.5);
    });

    test('between a good value and a gap a line has nothing to read', () => {
        const gap: PenData = { mode: 'raw', t: [0, 10, 20], v: [1, 2, null] };
        expect(sampleAt(gap, 15, true)).toBeNull();
    });
});



describe('bound colours and annotations', () => {
    test('a bound pen\'s and a bound annotation\'s colour pass the chart\'s colour check (as a chart state\'s)', () => {
        const pen = (color: unknown) => parseBoundPens([{ id: 'x', color, data: [] }])[0].color;
        expect(pen('#2f6fb0')).toBe('#2f6fb0');
        expect(pen(' rgb(10, 20, 30) ')).toBe('rgb(10, 20, 30)');
        expect(pen('teal')).toBe('teal');
        expect(pen('url(javascript:alert(1))')).toBeUndefined();
        expect(pen('red; background: url(x)')).toBeUndefined();
        expect(pen(42)).toBeUndefined();
        const note = (color: unknown) => parseAnnotations([{ time: 1000, text: 'a', color }])[0].color;
        expect(note('#0a0')).toBe('#0a0');
        expect(note('expression(alert(1))')).toBeUndefined();
        expect(note('')).toBeUndefined();
    });

    test('a bound annotation\'s text is cut as a chart note\'s', () => {
        const [n] = parseAnnotations([{ time: 1000, text: 'x'.repeat(5000) }]);
        expect(n.text.length).toBe(MAX_NOTE_TEXT);
    });

    test('the chart shows the newest 1,000 bound annotations touching the range, and says more are left out', () => {
        const few = parseAnnotations([{ time: 1000, text: 'a' }, { time: 2000, text: 'b' }]);
        // (Within the cap: the same list, whatever the range.)
        expect(boundNotesIn(few, 5000, 6000)).toEqual({ notes: few, truncated: false });
        const raw = Array.from({ length: 3000 }, (_, i) => ({ time: i * 1000, text: `n${i}` }));
        // One long note from before the range reaching into it.
        raw.push({ time: -5000, endTime: 1_600_000, text: 'long' } as never);
        const all = parseAnnotations(raw);
        // The range 1,500 s to 2,999 s touches 1,500 point notes and the long one.
        const shown = boundNotesIn(all, 1_500_000, 3_000_000);
        expect(shown.truncated).toBe(true);
        expect(shown.notes).toHaveLength(MAX_BOUND_NOTES);
        expect(shown.notes[0].text).toBe('n2000');
        expect(shown.notes.at(-1)!.text).toBe('n2999');
        // Fewer touching than the cap: all of those, nothing said.
        const narrow = boundNotesIn(all, 1_550_000, 1_700_000);
        expect(narrow.truncated).toBe(false);
        // (In the binding's order: the long note came last.)
        expect(narrow.notes.map((n) => n.text)).toEqual([...Array.from({ length: 151 }, (_, i) => `n${1550 + i}`), 'long']);
    });
});
