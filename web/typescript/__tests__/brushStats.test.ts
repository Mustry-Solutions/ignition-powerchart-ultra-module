import { BrushPen, brushGroups, brushHeld, heldPart, ofValues, shownColumns, DEFAULT_STAT_COLUMNS, STAT_COLUMNS, brushLength, brushWords, heldSpan, snapBrush, spanStats, statText, withBrush, aggregatedWords } from '../chart/brushStats';
import { BAD, GAP, PenData, UNCERTAIN } from '../chart/series';
import { normalizeState, MAX_BRUSHES, statColumnsOf, STAT_KEYS } from '../chart/state';
import { compact, sameInAddress } from '../chart/urlState';
import { sameChart, defaultState } from '../chart/state';

const M = 60_000;
const T0 = Date.UTC(2026, 10, 26, 8);

const raw = (t: number[], v: Array<number | string | null>, q?: number[]): PenData => ({ mode: 'raw', t, v, ...(q ? { q } : {}) });
const linear = { linear: true, discrete: false };
const step = { linear: false, discrete: false };

describe('spanStats', () => {
    test('a row a view only draws (held on to a capsule\'s end) is no value stored', () => {
        const d: PenData = { ...raw([T0, T0 + 10 * M], [10, 10]), drawnOnly: [T0 + 10 * M] };
        const s = spanStats(d, T0, T0 + 10 * M, linear);
        expect(s.kind).toBe('numeric');
        if (s.kind !== 'numeric') return;
        expect(ofValues([10]).sum).toBe(10);
        expect(s.sum).toBe(10);
        expect(s.max).toBe(10);
        expect(s.points).toBe(1);
    });

    test('Chain View\'s cuts are no time: neither held through nor missing', () => {
        // (Two capsules, 0 to 10 min at 10 and 12 to 22 min at 20, the cut between them 10 to 12 min.)
        const d: PenData = { ...raw([T0, T0 + 10 * M, T0 + 11 * M, T0 + 12 * M, T0 + 22 * M], [10, 10, null, 20, 20], [192, 192, GAP, 192, 192]),
            drawnOnly: [T0 + 10 * M, T0 + 22 * M] };
        const s = spanStats(d, T0, T0 + 22 * M, { ...step, cuts: [{ x0: T0 + 10 * M, x1: T0 + 12 * M }] });
        expect(s.span).toBe(20 * M);
        expect(s.missing).toBe(0);
        if (s.kind !== 'numeric') throw new Error(s.kind);
        expect(s.avg).toBe(15);
    });

    test('a state after one of Chain View\'s cuts is no change', () => {
        const d: PenData = raw([T0, T0 + 10 * M, T0 + 10 * M + 1, T0 + 12 * M, T0 + 22 * M], ['On', 'On', null, 'Off', 'Off'], [192, 192, GAP, 192, 192]);
        const s = spanStats(d, T0, T0 + 22 * M, { linear: false, discrete: true, cuts: [{ x0: T0 + 10 * M, x1: T0 + 12 * M }] });
        if (s.kind !== 'states') throw new Error(s.kind);
        expect(s.changes).toBe(0);
    });

    test('a linear line: the values at the edges read off the line, its time-weighted average and its extremes', () => {
        // 0 at 08:00 rising to 10 at 08:10, then 10 held to 08:20.
        const d = raw([T0, T0 + 10 * M, T0 + 20 * M], [0, 10, 10]);
        const s = spanStats(d, T0 + 5 * M, T0 + 15 * M, linear);
        expect(s.kind).toBe('numeric');
        if (s.kind !== 'numeric') return;
        expect(s.first).toBeCloseTo(5);
        expect(s.last).toBeCloseTo(10);
        expect(s.delta).toBeCloseTo(5);
        expect(s.min).toBeCloseTo(5);
        expect(s.max).toBeCloseTo(10);
        // Five minutes from 5 to 10 (average 7.5), five at 10: 8.75.
        expect(s.avg).toBeCloseTo(8.75);
        expect(s.points).toBe(1);
        expect(s.missing).toBe(0);
    });

    test('a step line holds each value until the next, and its average weighs the time each held', () => {
        const d = raw([T0, T0 + 10 * M, T0 + 40 * M], [0, 10, 4]);
        const s = spanStats(d, T0, T0 + 40 * M, step);
        if (s.kind !== 'numeric') throw new Error('numeric');
        // 0 for 10 minutes, 10 for 30.
        expect(s.avg).toBeCloseTo(7.5);
        expect(s.first).toBe(0);
        expect(s.last).toBe(4);
        expect(s.delta).toBe(4);
        expect([s.min, s.max]).toEqual([0, 10]);
        expect(s.points).toBe(3);
    });

    test('aggregated slices give their min and max; their averages weigh the average', () => {
        const d: PenData = { mode: 'agg', t: [T0, T0 + M, T0 + 2 * M, T0 + 3 * M], v: [5, 6, 7, 8], min: [1, 2, -3, 4], max: [9, 20, 11, 12] };
        const s = spanStats(d, T0 + M, T0 + 3 * M, linear);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.min).toBe(-3);
        expect(s.max).toBe(20);
        expect(s.avg).toBeCloseTo(7);
        expect(aggregatedWords(d, false)).toBe('from averages of 1 minute with their min and max');
        expect(aggregatedWords(d, true)).toBe('calculated from aggregated data');
    });

    test('bad quality and a gap are missing time, never a value; uncertain values count and are said', () => {
        const d = raw([T0, T0 + 10 * M, T0 + 20 * M, T0 + 30 * M, T0 + 40 * M], [2, 999, 4, null, 6], [UNCERTAIN, BAD, 0, GAP, 0]);
        const s = spanStats(d, T0, T0 + 40 * M, step);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.max).toBe(6);
        expect(s.min).toBe(2);
        // 2 for 10 minutes, 4 for 10; the bad 10 and the gap 10 left out.
        expect(s.avg).toBeCloseTo(3);
        expect(s.missing).toBe(20 * M);
        expect(s.bad).toBe(true);
        expect(s.uncertain).toBe(true);
        expect(s.points).toBe(4);
    });

    test('a linear line stops before a bad value: the time up to it is missing, as the chart draws it', () => {
        const d = raw([T0, T0 + 10 * M, T0 + 20 * M], [0, 50, 10], [0, BAD, 0]);
        const s = spanStats(d, T0, T0 + 20 * M, linear);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.missing).toBe(20 * M);
        expect(s.max).toBe(10);
        expect(s.first).toBe(0);
        expect(s.last).toBe(10);
    });

    test('time before the data is missing; the first value inside stands in for the edge', () => {
        const d = raw([T0 + 10 * M, T0 + 20 * M], [3, 5]);
        const s = spanStats(d, T0, T0 + 20 * M, step);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.missing).toBe(10 * M);
        expect(s.first).toBe(3);
        expect(s.avg).toBe(3);
        expect(s.delta).toBe(2);
    });

    test('a value held from before the span counts over it', () => {
        const d = raw([T0], [42]);
        const s = spanStats(d, T0 + 10 * M, T0 + 20 * M, linear);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect([s.min, s.max, s.avg, s.first, s.last, s.delta]).toEqual([42, 42, 42, 42, 42, 0]);
        expect(s.points).toBe(0);
    });

    test('nothing is held past now: a span reaching beyond it ends there', () => {
        const d = raw([T0, T0 + 10 * M], [0, 10]);
        const s = spanStats(d, T0, T0 + 60 * M, { ...step, until: T0 + 20 * M });
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.span).toBe(20 * M);
        expect(s.avg).toBeCloseTo(5);
    });

    test('a step lane says its states at the edges and how often it changed', () => {
        const d = raw([T0, T0 + 5 * M, T0 + 10 * M, T0 + 15 * M], [0, 1, 0, 1]);
        const s = spanStats(d, T0 + 2 * M, T0 + 12 * M, { linear: false, discrete: true });
        expect(s).toMatchObject({ kind: 'states', first: 0, last: 0, changes: 2 });
    });

    test('text values are said by their states, never added up', () => {
        const d = raw([T0, T0 + 5 * M], ['Idle', 'Running']);
        const s = spanStats(d, T0, T0 + 10 * M, linear);
        expect(s).toMatchObject({ kind: 'states', first: 'Idle', last: 'Running', changes: 1 });
    });

    test('a pen with no data in the span has no numbers, and says the whole span is missing', () => {
        const s = spanStats(raw([], []), T0, T0 + M, linear);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect([s.min, s.max, s.avg, s.first, s.last, s.delta]).toEqual([null, null, null, null, null, null]);
        expect(s.missing).toBe(M);
    });

    test('a result is kept for the same data and span', () => {
        const d = raw([T0, T0 + M], [1, 2]);
        expect(spanStats(d, T0, T0 + M, linear)).toBe(spanStats(d, T0, T0 + M, linear));
        expect(spanStats(d, T0, T0 + M, linear)).not.toBe(spanStats(d, T0, T0 + M, step));
    });
});

describe('brushes', () => {
    test('edges go on whole steps within about three pixels', () => {
        // 30 s a pixel: whole minutes.
        expect(snapBrush(T0 + 61_234, T0 + 10 * M + 29_000, 30_000)).toEqual({ start: T0 + M, end: T0 + 10 * M });
        // Drawn right to left: the same brush.
        expect(snapBrush(T0 + 10 * M + 29_000, T0 + 61_234, 30_000)).toEqual({ start: T0 + M, end: T0 + 10 * M });
        // Under a second a pixel and a short brush: to the millisecond.
        expect(snapBrush(T0 + 1.4, T0 + 900.6, 100)).toEqual({ start: T0 + 1, end: T0 + 901 });
        // Never so coarse the brush is gone.
        const b = snapBrush(T0 + 10_000, T0 + 40_000, 300_000);
        expect(b.end).toBeGreaterThan(b.start);
    });

    test('a new brush goes last, the oldest leaves past the most kept, the same brush is not added twice', () => {
        let list = withBrush(undefined, { start: 1, end: 2 });
        list = withBrush(list, { start: 1, end: 2 });
        expect(list).toEqual([{ start: 1, end: 2 }]);
        for (let i = 0; i < MAX_BRUSHES; i++) list = withBrush(list, { start: 10 + i, end: 20 + i });
        expect(list).toHaveLength(MAX_BRUSHES);
        expect(list[0]).toEqual({ start: 10, end: 20 });
    });

    test('words for a brush: the date once, seconds only when an edge has them', () => {
        expect(brushWords({ start: T0, end: T0 + 90 * M }, 'UTC')).toBe('Thu 26 Nov 08:00 to 09:30');
        expect(brushWords({ start: T0 + 1000, end: T0 + 90 * M }, 'UTC')).toBe('Thu 26 Nov 08:00:01 to 09:30:00');
        expect(brushWords({ start: T0 + 15 * 60 * M, end: T0 + 17 * 60 * M }, 'UTC')).toBe('Thu 26 Nov 23:00 to Fri 27 Nov 01:00');
        expect(brushWords({ start: T0, end: T0 + 90 * M }, 'Europe/Brussels')).toBe('Thu 26 Nov 09:00 to 10:30');
        expect(brushLength({ start: T0, end: T0 + 90 * M })).toBe('1 h 30 min');
    });

    test('the data held: what the last read covered, a live chart up to now', () => {
        const chart = { start: T0, end: T0 + 60 * M, live: false };
        expect(heldSpan(null, chart, T0 + 60 * M)).toEqual({ start: T0, end: T0 + 60 * M });
        const loaded = { start: T0 - 10 * M, end: T0 + 60 * M, aggregated: false, width: 800 };
        expect(heldSpan(loaded, chart, T0 + 60 * M)).toEqual({ start: T0 - 10 * M, end: T0 + 60 * M });
        expect(heldSpan({ ...loaded, live: true, droppedBefore: T0 }, { ...chart, live: true }, T0 + 90 * M))
            .toEqual({ start: T0, end: T0 + 90 * M });
        const held = { start: T0, end: T0 + 60 * M };
        expect(brushHeld({ start: T0 + M, end: T0 + 2 * M }, held, T0 + 60 * M)).toBe(true);
        expect(brushHeld({ start: T0 - 5 * M, end: T0 + 2 * M }, held, T0 + 60 * M)).toBe(false);
        // (Beyond now nothing is stored yet: that part counts as held.)
        expect(brushHeld({ start: T0 + 50 * M, end: T0 + 70 * M }, held, T0 + 60 * M)).toBe(true);
    });

    test('a statistic in the pen\'s format and unit, a rise with its sign', () => {
        expect(statText(1.5, '#,##0.0', 'bar')).toBe('1.5 bar');
        expect(statText(1.5, '#,##0.0', 'bar', true)).toBe('+1.5 bar');
        expect(statText(-1.5, '#,##0.0', '', true)).toBe('-1.5');
        expect(statText(null, '', 'bar')).toBe('');
    });
});

describe('brushes in the chart state', () => {
    test('kept from a link, valid spans only, at most the most kept', () => {
        const raw = { v: 1, pens: [], start: T0, end: T0 + 60 * M, brushes: [{ start: T0, end: T0 + M }, { start: 5, end: 4 }, 'x',
            ...Array.from({ length: 10 }, (_, i) => ({ start: T0 + i, end: T0 + 2 * M }))] };
        const s = normalizeState(raw, T0);
        expect(s.brushes?.[0]).toEqual({ start: T0, end: T0 + M });
        expect(s.brushes).toHaveLength(MAX_BRUSHES);
        expect(normalizeState({ v: 1, pens: [], start: T0, end: T0 + M }, T0).brushes).toBeUndefined();
    });

    test('a brush never marks a chart Changed, yet the address and a link keep it', () => {
        const a = defaultState(T0);
        const b = { ...a, brushes: [{ start: T0 - M, end: T0 }] };
        expect(sameChart(a, b)).toBe(true);
        expect(sameInAddress(a, b)).toBe(false);
        expect(compact(b).brushes).toEqual([{ start: T0 - M, end: T0 }]);
        expect(compact(a).brushes).toBeUndefined();
    });
});

describe('brushGroups', () => {
    const pen = (over: Partial<BrushPen>): BrushPen => ({ id: 'p1', name: 'Line1/Flow', color: '#2a78d6', unit: 'm³/h', format: '#,##0.0',
        discrete: false, line: 'linear', bars: false, calculated: false, fromAggregated: false, ...over });
    const held = { start: T0 - 60 * M, end: T0 + 60 * M };
    const base = { held, now: T0 + 60 * M, tz: 'UTC', ref: T0 };

    test('a group per brush, numbered in the order drawn, a row per pen and one per comparison', () => {
        const groups = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 10 * M }, { start: T0 + 20 * M, end: T0 + 30 * M }],
            pens: [pen({ data: raw([T0, T0 + 10 * M, T0 + 30 * M], [1, 3, 3]),
                compare: [{ label: '1 day earlier', color: '#99c', data: raw([T0], [7]) }] })] });
        expect(groups.map((g) => [g.index, g.words, g.length])).toEqual([[0, 'Thu 26 Nov 08:00 to 08:10', '10 min'], [1, 'Thu 26 Nov 08:20 to 08:30', '10 min']]);
        const [row, cmp] = groups[0].rows;
        // (Of the values stored inside, 1 and 3: their median, sum, standard deviation and mean ± 3σ.)
        expect(row.cells).toEqual({ min: '1.0', max: '3.0', avg: '2.0', delta: '+2.0', first: '1.0', last: '3.0',
            median: '2.0', sum: '4.0', stddev: '1.4', lcl: '-2.2', ucl: '6.2', count: '2', beyond: '' });
        expect(row.tips?.beyond).toBe('This pen has no limits');
        expect(row.unit).toBe('m³/h');
        expect(row.flags).toEqual([]);
        expect(cmp).toMatchObject({ id: 'p1:0', name: '1 day earlier', compare: true });
        expect(cmp.cells.avg).toBe('7.0');
        expect(cmp.cells.delta).toBe('0.0');
        // A comparison's row has the values' statistics too: one value, no spread, and why.
        expect([cmp.cells.median, cmp.cells.sum, cmp.cells.stddev, cmp.cells.ucl]).toEqual(['7.0', '7.0', '', '']);
        expect(cmp.tips?.stddev).toMatch(/One value/);
    });

    test('a later period laid on x (a reference after the newest capsule, its shift negative) has its rows up to now', () => {
        const [g] = brushGroups({ ...base, now: T0 + 10 * M, brushes: [{ start: T0 + M, end: T0 + 5 * M }],
            pens: [pen({ data: raw([T0, T0 + 10 * M], [1, 1]),
                compare: [{ label: 'Golden', color: '#999', data: raw([T0, T0 + 3 * M], [4, 6]), shift: -60 * M }] })] });
        expect(g.rows[1].message).toBeUndefined();
        expect(g.rows[1].cells.max).toBe('6.0');
    });

    test('aggregated data says how it was made; a brush outside the data held has no rows', () => {
        const d: PenData = { mode: 'agg', t: [T0, T0 + M, T0 + 2 * M], v: [1, 2, 3], min: [0, 1, 2], max: [2, 3, 4] };
        const [g, out] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 2 * M }, { start: T0 - 180 * M, end: T0 - 120 * M }], pens: [pen({ data: d })] });
        expect(g.rows[0].aggregated).toBe(true);
        expect(g.aggregated).toBe('from averages of 1 minute with their min and max');
        expect(out.outside).toBe(true);
        expect(out.rows).toEqual([]);
    });

    test('beyond what a read on its way covers so far: the rows of the pens apart from it, and of those waiting, never of a pen that came', () => {
        // (The cover ends at T0, the chart held up to T0 + 60 min without that read; a brush after the cover.)
        const groups = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, partial: { readAt: T0 }, apartHeld: held,
            brushes: [{ start: T0 + 15_000, end: T0 + M }],
            pens: [pen({ id: 'came', data: raw([T0 - M, T0 + 30_000], [1, 99]) }), pen({ id: 'waits', loading: true }),
                pen({ id: 'bound', apart: true, data: raw([T0, T0 + 20_000, T0 + 40_000], [10, 10, 10]) })] });
        expect(groups[0].outside).toBe(false);
        expect(groups[0].rows.map((r) => r.id)).toEqual(['waits', 'bound']);
        expect(groups[0].rows[1].cells.avg).toBe('10.0');
        // (A pen that came keeps its comparisons' rows, read apart from that read; with no row at all, outside.)
        const cmp = { label: '1 day earlier', color: '#999', data: raw([T0, T0 + 30_000], [4, 4]), shift: 86_400_000 };
        const [withCmp] = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, partial: { readAt: T0 }, apartHeld: held,
            brushes: [{ start: T0 + 15_000, end: T0 + M }], pens: [pen({ id: 'came', data: raw([T0 - M, T0 + 30_000], [1, 99]), compare: [cmp] })] });
        expect(withCmp.rows.map((r) => r.id)).toEqual(['came:0']);
        const [none] = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, partial: { readAt: T0 }, apartHeld: held,
            brushes: [{ start: T0 + 15_000, end: T0 + M }], pens: [pen({ id: 'came', data: raw([T0 - M, T0 + 30_000], [1, 99]) })] });
        expect([none.outside, none.rows, none.part]).toEqual([true, [], undefined]);
        // (A brush partly inside the cover: the pen that came over the cover, its comparison over what the chart held; rows over
        // different parts, so no part is said of the group, and the row over less than the brush says its own.)
        const [across] = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, partial: { readAt: T0 }, apartHeld: held,
            brushes: [{ start: T0 - M, end: T0 + M }], pens: [pen({ id: 'came', data: raw([T0 - M, T0 - 30_000, T0, T0 + 30_000], [1, 2, 2, 99]),
                compare: [{ ...cmp, data: raw([T0 - M, T0 + 30_000], [4, 8]) }] })] });
        expect([across.outside, across.part]).toEqual([false, undefined]);
        expect(across.rows.map((r) => [r.id, r.cells.max, r.flags])).toEqual([['came', '2.0', ['over Thu 26 Nov 07:59 to 08:00']],
            ['came:0', '8.0', []]]);
        // (A row that judges its part by a message, bad quality over the part read so far, says that part in it.)
        const [judged] = brushGroups({ ...base, held: { start: T0, end: T0 + 60 * M }, partial: { readAt: T0 + 60 * M }, apartHeld: held,
            brushes: [{ start: T0 - M, end: T0 + M }], pens: [pen({ id: 'came', data: raw([T0, T0 + 30_000], [null, null], [BAD, BAD]) }),
                pen({ id: 'bound', apart: true, data: raw([T0 - M, T0, T0 + M], [10, 10, 10]) })] });
        expect([judged.outside, judged.part]).toEqual([false, undefined]);
        expect(judged.rows.map((r) => [r.id, r.message ?? r.cells.avg])).toEqual([['came', 'Bad quality in all of Thu 26 Nov 08:00 to 08:01 (2 values stored)'],
            ['bound', '10.0']]);
        // (A brush on the range on screen whose read is on its way, beyond the data held and before any answer: its pens
        // that wait say they load, not outside; one outside the range asked stays outside.)
        const asked = { start: T0 + 60 * M, end: T0 + 120 * M };
        const [loads, away] = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, asked,
            brushes: [{ start: T0 + 70 * M, end: T0 + 80 * M }, { start: T0 + 200 * M, end: T0 + 210 * M }], pens: [pen({ id: 'waits', loading: true })] });
        expect([loads.outside, loads.part, loads.rows.map((r) => r.message)]).toEqual([false, undefined, ['Loading: its values come with their quality in a moment']]);
        expect(away.outside).toBe(true);
        // (A pan of a range read before, its brush partly over the data held then: every row loading, over the whole brush the
        // read asks, so the group says no part of the range before.)
        const [panned] = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, asked: { start: T0 - 30 * M, end: T0 + 30 * M },
            brushes: [{ start: T0 - 15 * M, end: T0 + 15 * M }], pens: [pen({ id: 'waits', loading: true, data: raw([T0 - 20 * M, T0 - M], [1, 2]) })] });
        expect([panned.outside, panned.part, panned.rows.map((r) => r.message)]).toEqual([false, undefined, ['Loading: its values come with their quality in a moment']]);
        // (A brush over the data held, the range on screen panned off it: the pens that wait have no row, nor their
        // comparisons, and the group is outside, as once the read is whole.)
        const cmp0 = { label: '1 day earlier', color: '#999', data: raw([T0 - 50 * M, T0 - 40 * M], [1, 2]), shift: 86_400_000 };
        const [off] = brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, asked: { start: T0, end: T0 + 60 * M },
            brushes: [{ start: T0 - 50 * M, end: T0 - 40 * M }], pens: [pen({ id: 'a', loading: true, data: raw([T0 - 50 * M, T0 - 40 * M], [1, 2]), compare: [cmp0] }),
                pen({ id: 'b', loading: true, data: raw([T0 - 50 * M, T0 - 40 * M], [1, 2]), compare: [cmp0] })] });
        expect([off.outside, off.rows]).toEqual([true, []]);
        // (Without a partial cover nothing changes: apartHeld is not asked.)
        expect(brushGroups({ ...base, held: { start: T0 - 60 * M, end: T0 }, apartHeld: held, brushes: [{ start: T0 + 15_000, end: T0 + M }],
            pens: [pen({ id: 'bound', apart: true })] })[0].outside).toBe(true);
    });

    test('a long range\'s quick line, without its quality yet, gives no statistics', () => {
        // (Drawn from provisional slices: its data, what it showed before them, is not drawn either.)
        const d: PenData = { mode: 'agg', t: [T0, T0 + M, T0 + 2 * M], v: [1, 2, 3], min: [0, 1, 2], max: [2, 3, 4] };
        const [g] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 2 * M }], pens: [pen({ data: d, loading: true })] });
        expect(g.rows[0].message).toBe('Loading: its values come with their quality in a moment');
        expect(g.rows[0].cells.avg).toBe('');
        // (Nor does the table say how its values were read: it shows none.)
        expect(g.aggregated).toBe('');
        // (Also on a first read, with nothing under the slices.)
        const [first] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 2 * M }], pens: [pen({ data: undefined, loading: true })] });
        expect(first.rows[0].message).toBe('Loading: its values come with their quality in a moment');
    });

    test('in a view, a brush it does not show is said by its own times, hidden, without rows', () => {
        const own = { start: T0 - 30 * M, end: T0 - 20 * M };
        const [g] = brushGroups({ ...base, brushes: [{ start: T0 - 2, end: T0 - 1 }], pens: [pen({ data: raw([T0], [1]) })],
            real: () => ({ brush: own, ms: 10 * M, hidden: true }) });
        expect([g.words, g.length, g.hidden, g.outside, g.rows]).toEqual(['Thu 26 Nov 07:30 to 07:40', '10 min', true, true, []]);
    });

    test('a step lane says its states and changes; bars and pens without data say why across the row', () => {
        const [g] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 10 * M }], pens: [
            pen({ id: 'run', discrete: true, line: 'step', states: { 0: 'Stopped', 1: 'Running' }, data: raw([T0, T0 + 5 * M], [0, 1]) }),
            pen({ id: 'bars', bars: true, data: raw([T0], [1]) }),
            pen({ id: 'none', data: raw([], []) }),
            pen({ id: 'bad', data: raw([T0 - M], [null], [BAD]) }),
            pen({ id: 'err', error: 'No such tag.' })] });
        expect(g.rows[0].cells).toMatchObject({ first: 'Stopped', last: 'Running', delta: '1 change', min: '', avg: '', median: '' });
        expect(g.rows[0].tips?.median).toMatch(/First, Last and Delta/);
        expect(g.rows[0].cells.count).toBe('2');
        expect(g.rows[1].message).toBe('Shown as bars per period: hover a bar for its value');
        expect(g.rows[2].message).toBe('No data in the brush');
        expect(g.rows[3].message).toBe('Bad quality in the whole brush');
        expect(g.rows[4].message).toBe('No such tag.');
    });

    test('values stored in the brush, every one bad: how many, as the Count column says', () => {
        const [g] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 10 * M }],
            pens: [pen({ data: raw([T0 - M, T0 + M, T0 + 2 * M], [null, null, null], [BAD, BAD, BAD]) })] });
        expect(g.rows[0].message).toBe('Bad quality in the whole brush (2 values stored)');
        // (A step lane's too.)
        const [lane] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 10 * M }],
            pens: [pen({ discrete: true, line: 'step', data: raw([T0 + M, T0 + 2 * M], [null, null], [BAD, BAD]) })] });
        expect(lane.rows[0].message).toBe('Bad quality (2 values stored)');
    });

    test('raw values cut short or live values skipped: the Count is at least the rows held', () => {
        const d = { ...raw([T0, T0 + M, T0 + 2 * M], [1, 2, 3]), truncated: true };
        const [g] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 10 * M }], pens: [pen({ data: d })] });
        expect(g.rows[0].cells.count).toBe('at least 3');
        expect(g.rows[0].tips?.count).toMatch(/Not every value stored was read/);
        // (A calculation over a lane whose changes were reduced: at least as many too.)
        const [c] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 10 * M }], pens: [pen({ data: { ...raw([T0, T0 + M, T0 + 2 * M], [1, 2, 3]), reduced: true } })] });
        expect(c.rows[0].cells.count).toBe('at least 3');
    });

    test('missing time and uncertain values are said with the row', () => {
        const [g] = brushGroups({ ...base, brushes: [{ start: T0, end: T0 + 20 * M }],
            pens: [pen({ line: 'step', data: raw([T0, T0 + 10 * M], [1, 2], [UNCERTAIN, BAD]) })] });
        expect(g.rows[0].flags).toEqual(['bad quality for 10 min', 'includes uncertain values']);
    });
});

describe('brushes at the edges of the data held', () => {
    const pen = (over: Partial<BrushPen>): BrushPen => ({ id: 'p1', name: 'Line1/Flow', color: '#2a78d6', unit: '', format: '#,##0.0',
        discrete: false, line: 'linear', bars: false, calculated: false, fromAggregated: false, ...over });

    test('an aggregated slice reaching into the brush gives its min and max, though it starts before it', () => {
        const d: PenData = { mode: 'agg', t: [T0, T0 + M, T0 + 2 * M], v: [5, 6, 7], min: [-9, 2, 3], max: [9, 20, 11] };
        const s = spanStats(d, T0 + 30_000, T0 + 90_000, linear);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.min).toBe(-9);
        expect(s.max).toBe(20);
    });

    test('a step lane whose changes were reduced says at least how many, and why', () => {
        const d: PenData = { ...raw([T0, T0 + M, T0 + 2 * M, T0 + 3 * M], [0, 1, 0, 1]), reduced: true };
        const [g] = brushGroups({ held: { start: T0, end: T0 + 60 * M }, now: T0 + 60 * M, tz: 'UTC', ref: T0,
            brushes: [{ start: T0, end: T0 + 10 * M }], pens: [pen({ discrete: true, line: 'step', data: d })] });
        expect(g.rows[0].cells.delta).toBe('at least 3 changes');
        // (Reduced: not every value stored is held, so no count, and why.)
        expect(g.rows[0].cells.count).toBe('');
        expect(g.rows[0].tips?.count).toMatch(/zoom in/);
        expect(g.rows[0].aggregated).toBe(true);
        expect(g.aggregated).toContain('reduced');
    });

    test('a step lane over aggregated slices counts no stored values, and says why', () => {
        const d: PenData = { mode: 'agg', t: [T0, T0 + M, T0 + 2 * M], v: [0, 1, 0], min: [0, 1, 0], max: [0, 1, 0] };
        const [g] = brushGroups({ held: { start: T0, end: T0 + 60 * M }, now: T0 + 60 * M, tz: 'UTC', ref: T0,
            brushes: [{ start: T0, end: T0 + 10 * M }], pens: [pen({ discrete: true, line: 'step', data: d })] });
        expect(g.rows[0].cells.count).toBe('');
        expect(g.rows[0].tips?.count).toMatch(/aggregated/);
    });

    test('past where a pen\'s data holds its value nothing is known: missing time', () => {
        const d: PenData = { ...raw([T0], [4]), heldUntil: T0 + 10 * M };
        const s = spanStats(d, T0, T0 + 20 * M, step);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect(s.avg).toBe(4);
        expect(s.missing).toBe(10 * M);
        expect(s.span).toBe(20 * M);
    });

    test('a comparison runs up to now plus its shift: its values after now count', () => {
        const day = 24 * 60 * M;
        const now = T0 + 5 * M;
        const [g] = brushGroups({ held: { start: T0 - 60 * M, end: now }, now, tz: 'UTC', ref: T0, brushes: [{ start: T0, end: T0 + 10 * M }],
            pens: [pen({ data: raw([T0, T0 + 5 * M], [1, 1]),
                compare: [{ label: '1 day earlier', color: '#99c', shift: day, data: raw([T0, T0 + 10 * M], [0, 10]) }] })] });
        const [own, cmp] = g.rows;
        expect(own.cells.last).toBe('1.0');
        expect(cmp.cells.last).toBe('10.0');
        expect(cmp.cells.avg).toBe('5.0');
    });

    test('a fixed range ending after now holds up to now once its read reached its time', () => {
        const chart = { start: T0, end: T0 + 60 * M, live: false };
        const loaded = { start: T0, end: T0 + 30 * M, asOf: T0 + 30 * M, aggregated: false, width: 800 };
        expect(heldSpan(loaded, chart, T0 + 40 * M)).toEqual({ start: T0, end: T0 + 40 * M });
        // (A read of a range ending in the past holds only what it read.)
        expect(heldSpan({ ...loaded, asOf: T0 + 90 * M }, chart, T0 + 90 * M)).toEqual({ start: T0, end: T0 + 30 * M });
        // (What a read on its way covers for the pens that came, HistoryLoader.arrivedCover: up to their ends only,
        // what was stored since comes with the others.)
        const { asOf, ...arrived } = loaded;
        void asOf;
        expect(heldSpan(arrived, chart, T0 + 40 * M)).toEqual({ start: T0, end: T0 + 30 * M });
        // (On a live chart too: its live values come once the read is whole.)
        const live = { start: T0, end: T0 + 30 * M, live: true };
        expect(heldSpan({ start: T0, end: T0 + 30 * M, aggregated: false, width: 800 }, live, T0 + 40 * M)).toEqual({ start: T0, end: T0 + 30 * M });
    });

    test('a drag from the plot\'s edge stays within the range on screen', () => {
        expect(snapBrush(T0 - 50_000, T0 + 10 * M + 29_000, 30_000, { start: T0 - 20_000, end: T0 + 60 * M }))
            .toEqual({ start: T0 - 20_000, end: T0 + 10 * M });
    });

    test('a brush partly outside the data held: the numbers of the part, said with its words', () => {
        const held = { start: T0, end: T0 + 60 * M };
        expect(heldPart({ start: T0 - 10 * M, end: T0 + 10 * M }, held, T0 + 60 * M)).toEqual({ start: T0, end: T0 + 10 * M });
        expect(heldPart({ start: T0 - 20 * M, end: T0 - 10 * M }, held, T0 + 60 * M)).toBeNull();
        // (A second's leeway at an edge only: a brush wholly in the second after the data, or before it, holds none.)
        expect(heldPart({ start: T0 + 60 * M + 100, end: T0 + 60 * M + 900 }, held, T0 + 90 * M)).toBeNull();
        expect(heldPart({ start: T0 - 900, end: T0 - 100 }, held, T0 + 90 * M)).toBeNull();
        // (Nor one that only touches its edge: no time of it is inside.)
        expect(heldPart({ start: T0 + 60 * M, end: T0 + 60 * M + 1000 }, held, T0 + 90 * M)).toBeNull();
        expect(heldPart({ start: T0 - 1000, end: T0 }, held, T0 + 90 * M)).toBeNull();
        // (What a read on its way covers so far is held to its end exactly: a brush across it is cut there, no leeway.)
        const partial = { readAt: T0 + 60 * M };
        expect(heldPart({ start: T0 + 60 * M - 100, end: T0 + 60 * M + 900 }, held, T0 + 90 * M, partial)).toEqual({ start: T0 + 60 * M - 100, end: T0 + 60 * M });
        expect(heldPart({ start: T0 - 100, end: T0 + 900 }, held, T0 + 90 * M, partial)).toEqual({ start: T0, end: T0 + 900 });
        // (A brush wholly after now, the cover reaching when its read was made: held, nothing is stored there yet.)
        expect(heldPart({ start: T0 + 91 * M, end: T0 + 92 * M }, held, T0 + 90 * M, partial)).toEqual({ start: T0 + 91 * M, end: T0 + 92 * M });
        expect(heldPart({ start: T0 + 91 * M, end: T0 + 92 * M }, held, T0 + 90 * M, { readAt: T0 + 70 * M })).toBeNull();
        // (A brush wholly after now, with the data held up to now: held, nothing is stored there yet.)
        expect(heldPart({ start: T0 + 61 * M, end: T0 + 62 * M }, held, T0 + 60 * M)).toEqual({ start: T0 + 61 * M, end: T0 + 62 * M });
        expect(heldPart({ start: T0 + 50 * M, end: T0 + 60 * M + 900 }, held, T0 + 90 * M)).toEqual({ start: T0 + 50 * M, end: T0 + 60 * M + 900 });
        const [g] = brushGroups({ held, now: T0 + 60 * M, tz: 'UTC', ref: T0, brushes: [{ start: T0 - 10 * M, end: T0 + 10 * M }],
            pens: [pen({ data: raw([T0, T0 + 10 * M], [2, 4]) })] });
        expect(g.outside).toBe(false);
        expect(g.part).toBe('Thu 26 Nov 08:00 to 08:10');
        expect(g.rows[0].cells.first).toBe('2.0');
        expect(g.rows[0].flags).toEqual([]);
    });
});

describe('the statistics of the values stored', () => {
    test('median, sum, standard deviation of a sample, and the control limits at the mean ± 3σ', () => {
        const s = ofValues([2, 4, 4, 4, 5, 5, 7, 9]);
        expect(s.median).toBe(4.5);
        expect(s.sum).toBe(40);
        // Mean 5, squares 32 over 7.
        expect(s.stddev).toBeCloseTo(Math.sqrt(32 / 7));
        expect(s.ucl).toBeCloseTo(5 + 3 * Math.sqrt(32 / 7));
        expect(s.lcl).toBeCloseTo(5 - 3 * Math.sqrt(32 / 7));
        expect(ofValues([3, 1, 2]).median).toBe(2);
        // One value: no spread, so no limits.
        expect(ofValues([7])).toEqual({ median: 7, sum: 7, stddev: null, ucl: null, lcl: null });
        expect(ofValues([])).toEqual({ median: null, sum: null, stddev: null, ucl: null, lcl: null });
    });

    test('only values stored inside the span count, bad ones and gaps left out', () => {
        const d = raw([T0 - M, T0, T0 + M, T0 + 2 * M, T0 + 3 * M], [100, 1, 999, 3, null], [0, 0, BAD, 0, GAP]);
        const s = spanStats(d, T0, T0 + 3 * M, step);
        if (s.kind !== 'numeric') throw new Error('numeric');
        expect([s.median, s.sum]).toEqual([2, 4]);
        // (The count is of every value stored inside, the bad one too; the gap and the value before are none.)
        expect(s.points).toBe(3);
    });

    test('the count is grouped by thousands, bad values counted, and said in the row', () => {
        const t = Array.from({ length: 1200 }, (_, i) => T0 + i * 1000);
        const v = t.map((_, i) => i);
        const q = t.map((_, i) => (i === 5 ? BAD : 0));
        const [g] = brushGroups({ held: { start: T0 - 60 * M, end: T0 + 60 * M }, now: T0 + 60 * M, tz: 'UTC', ref: T0,
            brushes: [{ start: T0, end: T0 + 1300 * 1000 }], pens: [{ id: 'p1', name: 'Flow', color: '#000', unit: '', format: '#,##0.0',
                discrete: false, line: 'step', bars: false, calculated: false, fromAggregated: false, data: raw(t, v, q) }] });
        expect(g.rows[0].cells.count).toBe('1,200');
        expect(STAT_COLUMNS.find((c) => c.key === 'count')).toMatchObject({ label: 'Count', name: 'Count' });
        expect(STAT_KEYS).toContain('count');
    });

    test('of aggregated data the sum is left out with why: a sum of averages is no sum of the values', () => {
        const d: PenData = { mode: 'agg', t: [T0, T0 + M, T0 + 2 * M], v: [1, 2, 3], min: [0, 1, 2], max: [2, 3, 4] };
        const [g] = brushGroups({ held: { start: T0 - 60 * M, end: T0 + 60 * M }, now: T0 + 60 * M, tz: 'UTC', ref: T0,
            brushes: [{ start: T0, end: T0 + 2 * M }], pens: [{ id: 'p1', name: 'Flow', color: '#000', unit: '', format: '#,##0.0',
                discrete: false, line: 'linear', bars: false, calculated: false, fromAggregated: false, data: d }] });
        expect(g.rows[0].cells.sum).toBe('');
        expect(g.rows[0].tips?.sum).toMatch(/Zoom in/);
        expect(g.rows[0].cells.median).toBe('2.0');
        // (Slices' averages hide the spread within them: no standard deviation or limits from them,
        // which would fall inside the band the min and max say.)
        expect([g.rows[0].cells.stddev, g.rows[0].cells.lcl, g.rows[0].cells.ucl]).toEqual(['', '', '']);
        expect(g.rows[0].tips?.ucl).toMatch(/spread/);
        // (Nor how many values: a slice does not say how many it holds.)
        expect(g.rows[0].cells.count).toBe('');
        expect(g.rows[0].tips?.count).toMatch(/how many values/);
    });
});

describe('the brush table\'s columns', () => {
    test('a list names them in the table\'s order, each once, in any letters; none it knows: the next one down', () => {
        expect(STAT_COLUMNS.map((c) => c.key)).toEqual([...STAT_KEYS]);
        expect(statColumnsOf(['last', 'MIN', ' sum ', 'min', 'nonsense'])).toEqual(['min', 'sum', 'last']);
        expect(statColumnsOf(['nonsense'])).toBeNull();
        expect(statColumnsOf('min')).toBeNull();
        expect(shownColumns(undefined, null)).toEqual(DEFAULT_STAT_COLUMNS);
        expect(shownColumns(undefined, ['median'])).toEqual(['median']);
        expect(shownColumns(['ucl', 'lcl'], ['median'])).toEqual(['ucl', 'lcl']);
    });

    test('a chart\'s pick goes with it in its link, never marking it Changed', () => {
        const a = defaultState(T0);
        const b = { ...a, brushColumns: ['median' as const] };
        expect(sameChart(a, b)).toBe(true);
        expect(sameInAddress(a, b)).toBe(false);
        expect(compact(b).brushColumns).toEqual(['median']);
        expect(normalizeState({ v: 1, pens: [], start: T0, end: T0 + M, brushColumns: ['sum', 'x', 'first'] }, T0).brushColumns).toEqual(['sum', 'first']);
        expect(normalizeState({ v: 1, pens: [], start: T0, end: T0 + M, brushColumns: [] }, T0).brushColumns).toBeUndefined();
    });
});

test('the values\' statistics are worked out only when a column shows them', () => {
    const d = raw([T0, T0 + M, T0 + 2 * M], [1, 2, 3]);
    const s = spanStats(d, T0, T0 + 2 * M, { ...linear, ofValues: false });
    if (s.kind !== 'numeric') throw new Error('numeric');
    expect([s.median, s.sum]).toEqual([null, null]);
    expect(s.avg).toBeCloseTo(2);
});
