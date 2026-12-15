import { AxisLayout } from '../chart/axes';
import { CompareCurve } from '../chart/compare';
import { Geometry } from '../chart/layout';
import { RenderPen } from '../chart/options';
import {
    compareSample, compareValue, gapText, readAt, reading, ReadingContext, ReadingPen, readoutReading, sampleNote, traceView
} from '../chart/readings';
import { BARS_INCOMPLETE, BARS_QUALITY_MIXED, mergeBars } from '../chart/bars';
import { shiftForward } from '../chart/compare';
import { BAD, GAP, PenData, UNCERTAIN } from '../chart/series';
import { spacedMarks } from '../chart/marks';

const MIN = 60_000;
const H = 60 * MIN;
const T0 = Date.UTC(2026, 10, 27, 12, 0, 0);

/** A pen as the chart draws it. */
function pen(data: PenData | undefined, over: Partial<RenderPen> = {}): RenderPen {
    return { id: 'p1', name: 'Flow', unit: 'm³/h', format: '#,##0.0', color: '#1f77b4', dash: 'solid', visible: true, discrete: false,
        line: 'linear', data, ...over };
}

/** A chart of the hour before T0, read to T0, 1,000 px wide. */
function ctx(over: Partial<ReadingContext> = {}, pens: Record<string, ReadingPen> = {}): ReadingContext {
    return { tz: 'UTC', chart: { start: T0 - H, end: T0, live: false }, now: T0 + 5 * MIN, readAsOf: T0, lastReadEnd: T0,
        perPx: H / 1000, pending: false, pen: (id) => pens[id] ?? { bound: false, unit: 'm³/h' }, ...over };
}

const raw = (t: number[], v: Array<number | string | null>, q?: number[]): PenData => ({ mode: 'raw', t, v, ...(q ? { q } : {}) });

describe('a reading: its value', () => {
    test('a stored value in the pen\'s unit and format, and where it comes from', () => {
        const p = pen(raw([T0 - 40 * MIN, T0 - 30 * MIN], [12.34, 15]));
        const r = reading(p, T0 - 30 * MIN, ctx());
        expect(r.text).toBe('15.0 m³/h');
        expect(r.muted).toBe(false);
        expect(r.note).toMatch(/^A stored value at /);
    });

    test('between two stored values the line is read, and the note says between which', () => {
        const p = pen(raw([T0 - 40 * MIN, T0 - 30 * MIN], [10, 20]));
        const r = reading(p, T0 - 35 * MIN, ctx());
        expect(r.text).toBe('15.0 m³/h');
        expect(r.note).toMatch(/^Read off the line between stored values at /);
    });

    test('in a view: stored times as real times, a value held through a capsule as held, live values as live', () => {
        // (x a day later than real time; the row at T0 - 30 min held on to the capsule's end at T0 - 10 min.)
        const D = 24 * H;
        const d: PenData = { ...raw([T0 - 40 * MIN, T0 - 30 * MIN, T0 - 10 * MIN], [10, 20, 20]), drawnOnly: [T0 - 10 * MIN] };
        const step = pen(d, { line: 'step' });
        const c = ctx({ timeOf: (x) => x - D, now: Number.MAX_SAFE_INTEGER, readAsOf: undefined });
        expect(sampleNote(step, T0 - 30 * MIN, c)).toBe('A stored value at Thu 26 Nov 2026 11:30:00');
        expect(sampleNote(step, T0 - 10 * MIN, c)).toBe('The value before, held through the capsule');
        // (Linear, from the row held in at the capsule's start to its first stored value.)
        const held: PenData = { ...raw([T0 - 40 * MIN, T0 - 20 * MIN], [10, 20]), drawnOnly: [T0 - 40 * MIN] };
        expect(sampleNote(pen(held), T0 - 30 * MIN, c)).toBe('Read off the line from the value before the capsule to a stored value at Thu 26 Nov 2026 11:40:00');
        // (A live view: values after the last read came live, by their real time.)
        const live = ctx({ timeOf: (x) => x - D, now: Number.MAX_SAFE_INTEGER, readAsOf: undefined, lastReadEnd: T0 - D - 35 * MIN, liveData: true });
        expect(sampleNote(step, T0 - 30 * MIN, live)).toBe('A live value at Thu 26 Nov 2026 11:30:00');
    });

    test('far between sparse rows it is an estimate; near a row, that row with its time', () => {
        const p = pen(raw([T0 - 50 * MIN, T0 - 10 * MIN], [10, 20]), { id: 'lab' });
        const c = ctx({}, { lab: { bound: true, unit: 'm³/h' } });
        expect(reading(p, T0 - 30 * MIN, c).text).toBe('15.0 m³/h (interpolated)');
        // (Within 6 px of the earlier row: that row, said with its time.)
        expect(reading(p, T0 - 50 * MIN + 10_000, c).text).toBe('10.0 m³/h (stored 11:10)');
    });

    test('later than the range was read: no reading yet, except a bound pen\'s planned rows', () => {
        const p = pen(raw([T0 - 30 * MIN, T0 + 30 * MIN], [1, 2]));
        const c = ctx({ chart: { start: T0 - H, end: T0 + H, live: false } });
        expect(readAt(p, T0 + 10 * MIN, c).future).toBe(true);
        expect(reading(p, T0 + 10 * MIN, c).text).toBe('no reading yet');
        expect(sampleNote(p, T0 + 10 * MIN, c)).toBe('No reading yet at this time');
        const bound = ctx({ chart: { start: T0 - H, end: T0 + H, live: false } }, { p1: { bound: true, unit: '' } });
        expect(readAt(p, T0 + 10 * MIN, bound).future).toBeUndefined();
    });

    test('a pen read since the chart\'s last whole read reads on to its own read\'s time, as its line is drawn', () => {
        const p = pen({ ...raw([T0 - 30 * MIN], [1]), readAt: T0 + 20 * MIN });
        const c = ctx({ chart: { start: T0 - H, end: T0 + H, live: false }, now: T0 + 30 * MIN });
        expect(readAt(p, T0 + 10 * MIN, c).future).toBeUndefined();
        expect(readAt(p, T0 + 25 * MIN, c).future).toBe(true);
        // (An older read of its own: the chart's time.)
        expect(readAt(pen({ ...raw([T0 - 30 * MIN], [1]), readAt: T0 - 10 * MIN }), T0 + 10 * MIN, c).future).toBe(true);
        // (In a view, whose x is no clock time, its read's time is no limit, as its line is drawn whole.)
        const view = ctx({ timeOf: (x) => x - 24 * H, now: Number.MAX_SAFE_INTEGER, readAsOf: undefined });
        expect(readAt(pen({ ...raw([T0 - 30 * MIN], [1]), readAt: T0 - 20 * MIN }), T0 + 10 * MIN, view).future).toBeUndefined();
    });

    test('while a read for the range is on its way, a tag pen says loading; a bound pen reads on', () => {
        const p = pen(raw([T0 - 30 * MIN], [1]));
        expect(reading(p, T0 - 20 * MIN, ctx({ pending: true })).text).toBe('loading…');
        expect(reading(p, T0 - 30 * MIN, ctx({ pending: true }, { p1: { bound: true, unit: '' } })).text).toBe('1.0 m³/h');
        // (Its answer of that read came, the others still load: a reading.)
        expect(reading(p, T0 - 30 * MIN, ctx({ pending: true, arrived: (id) => (id === 'p1' ? T0 : undefined) })).text).toBe('1.0 m³/h');
        // (A pen that read does not bring, shown as bars per period: never loading for it.)
        expect(reading(p, T0 - 30 * MIN, ctx({ pending: true }, { p1: { bound: false, unit: '', waits: false } })).text).not.toBe('loading…');
    });

    test('a pen with provisional slices and no data of its own: loading, in the phone readout too', () => {
        const p = pen(undefined, { preview: { mode: 'agg', t: [T0 - 30 * MIN], v: [1], min: [1], max: [1], provisional: true } });
        expect(readoutReading(p, T0 - 20 * MIN, ctx(), '[default]p1').value).toBe('loading…');
    });

    test('a value from aggregated history says it is an average, and of how long', () => {
        const t = Array.from({ length: 60 }, (_, i) => T0 - H + i * MIN);
        const p = pen({ mode: 'agg', t, v: t.map(() => 5) });
        expect(reading(p, T0 - 30 * MIN, ctx()).text).toBe('5.0 m³/h (avg of 1 minute)');
        // (After the last read, live values are not averages.)
        expect(reading(p, T0 - 30 * MIN, ctx({ lastReadEnd: T0 - 40 * MIN })).text).toBe('5.0 m³/h');
        // (Its own read came while the others still load: averages up to that read's end.)
        expect(reading(p, T0 - 30 * MIN, ctx({ lastReadEnd: T0 - 40 * MIN, pending: true, arrived: () => T0 })).text).toBe('5.0 m³/h (avg of 1 minute)');
    });

    test('a pen with no sample in the range holds its earlier value, said with its time', () => {
        const p = pen(raw([T0 - 3 * H], [7]), { line: 'step' });
        const r = reading(p, T0 - 30 * MIN, ctx());
        expect(r.text).toMatch(/^7\.0 m³\/h \(held from .*09:00:00\)$/);
        expect(r.held).toBe(true);
        expect(r.muted).toBe(true);
    });

    test('a bar: its value, what it is and its period; one still filling says so far', () => {
        const p = pen({ mode: 'raw', t: [T0 - 2 * H, T0 - H], v: [120, 30], ends: [T0 - H, T0] }, { style: 'bar' });
        const c = ctx({ chart: { start: T0 - 2 * H, end: T0, live: true }, now: T0 - 10 * MIN },
            { p1: { bound: false, unit: 'm³/h', bars: { every: 1, unit: 'hour', value: 'sum' } } });
        const done = reading(p, T0 - 90 * MIN, c);
        expect(done.text).toBe('120.0 m³/h');
        expect(done.word).toMatch(/^sum of .*10:00 to 11:00$/);
        const filling = reading(p, T0 - 20 * MIN, c);
        expect(filling.text).toBe('30.0 m³/h (so far)');
        expect(filling.muted).toBe(true);
        expect(filling.note).toMatch(/so far: the period has not ended yet/);
        expect(reading(p, T0 + 10 * MIN, c).text).toBe('no data');
    });

    test('a bar made from the historian\'s own aggregates says it may include bad-quality values', () => {
        const c = ctx({}, { p1: { bound: false, unit: 'm³/h', bars: { every: 1, unit: 'hour', value: 'sum' } } });
        const mixed = reading(pen({ mode: 'raw', t: [T0 - H], v: [30], ends: [T0], qualityMixed: true }, { style: 'bar' }), T0 - 30 * MIN, c);
        expect(mixed.note).toMatch(/may include bad-quality values/);
        const exact = reading(pen({ mode: 'raw', t: [T0 - H], v: [30], ends: [T0] }, { style: 'bar' }), T0 - 30 * MIN, c);
        expect(exact.note).not.toMatch(/bad-quality/);
    });

    test('a bar beyond a limit says so while a line pen of the chart is still read', () => {
        const c = ctx({ pending: true }, { p1: { bound: false, unit: 'm³/h', bars: { every: 1, unit: 'hour', value: 'avg' } } });
        const p = pen({ mode: 'raw', t: [T0 - H], v: [90], ends: [T0] }, { style: 'bar',
            limits: { levels: [{ level: 'hi', value: 80, typed: true }], draw: 'both', outside: false } });
        expect(reading(p, T0 - 30 * MIN, c).limit).toMatchObject({ mark: '▲', name: 'Hi' });
    });

    test('a bar a refresh read whole says nothing of an older read\'s aggregates kept beside it; that bar still does', () => {
        // (Sol, round 29) Hourly bars over three hours, first read from the historian's aggregates;
        // a refresh reads the latest period from its stored values, whole.
        const hours = (from: number, v: number[]): PenData => ({ mode: 'raw', t: v.map((_, i) => from + i * H),
            v, ends: v.map((_, i) => from + (i + 1) * H) });
        const merged = mergeBars({ ...hours(T0 - 3 * H, [1, 2, 3]), qualityMixed: true }, hours(T0 - H, [4]), T0 - H, T0 - 3 * H);
        const c = ctx({ chart: { start: T0 - 3 * H, end: T0, live: false } },
            { p1: { bound: false, unit: 'm³/h', bars: { every: 1, unit: 'hour', value: 'sum' } } });
        const p = pen(merged, { style: 'bar' });
        expect(reading(p, T0 - 30 * MIN, c).note).not.toMatch(/bad-quality/);
        expect(reading(p, T0 - 90 * MIN, c).note).toMatch(/may include bad-quality values/);
        expect(reading(p, T0 - 150 * MIN, c).note).toMatch(/may include bad-quality values/);
        // The pen as a whole still holds such bars: its flag stays for the legend.
        expect(merged.qualityMixed).toBe(true);
    });

    test('beyond a limit: a mark after the value, and the limit in words', () => {
        const p = pen(raw([T0 - 30 * MIN], [90]), { line: 'step',
            limits: { levels: [{ level: 'hi', value: 80, typed: true }], draw: 'both', outside: false } });
        const r = reading(p, T0 - 20 * MIN, ctx());
        expect(r.limit).toMatchObject({ mark: '▲', name: 'Hi' });
        expect(r.limit!.words).toMatch(/80\.0 m³\/h/);
        // (Slices drawn while their quality is read are no reading yet, nor beyond a limit.)
        const quick = reading({ ...p, preview: { ...p.data!, provisional: true } }, T0 - 20 * MIN, ctx());
        expect(quick.text).toBe('loading…');
        expect(quick.limit).toBeUndefined();
        // (No value either: nothing is placed by it.)
        expect(quick.s).toBeNull();
    });

    test('points read the mark under the pointer, with its time, against the limit at its own time, as the dot is coloured', () => {
        // (A Hi of 50 that follows a pen, 70 from T0 - 25 min: the dot of 60 at T0 - 30 min is beyond it.)
        const hi = { level: 'hi' as const, value: 70, typed: false, steps: [[T0 - H, 50], [T0 - 25 * MIN, 70]] as Array<[number, number | null]> };
        const p = pen(raw([T0 - 30 * MIN, T0 - 10 * MIN], [60, 40]), { style: 'points',
            limits: { levels: [hi], draw: 'both', outside: true } });
        // (Beside the first dot.)
        const r = reading(p, T0 - 30 * MIN + 10_000, ctx());
        expect(r.s?.v).toBe(60);
        expect(r.text).toContain('stored 11:30');
        expect(r.limit).toMatchObject({ name: 'Hi' });
        // (Beside the second: its value.)
        expect(reading(p, T0 - 10 * MIN - 5000, ctx()).s?.v).toBe(40);
        // (Between them, far from both: the earlier value held, never a later one nor one read off a line.)
        const between = reading(p, T0 - 18 * MIN, ctx());
        expect(between.s?.v).toBe(60);
        expect(between.text).not.toContain('stored');
        // (Its limit then is the level at that value's time, as for a line.)
        expect(between.limit).toMatchObject({ name: 'Hi' });
        // (While a read of the range is on its way and its answer has not come: loading, never beyond a limit.)
        const waiting = reading(p, T0 - 30 * MIN + 10_000, ctx({ pending: true }));
        expect(waiting.text).toBe('loading…');
        expect(waiting.limit).toBeUndefined();
    });

    test('points: a value before the range is held, a later one is never read, close values are their average', () => {
        // (Its only value five hours before the range: held from it, said so, as a line says it.)
        const before = pen(raw([T0 - 5 * H], [60]), { style: 'points' });
        const r = reading(before, T0 - 29 * MIN, ctx());
        expect(r.s?.v).toBe(60);
        expect(r.text).toContain('held from');
        // (Ten values a second apart drawn as one dot: the trace says their average, how many and from when.)
        const t = Array.from({ length: 10 }, (_, i) => T0 - 30 * MIN + i * 1000);
        const dense = pen(raw(t, t.map((_, i) => i)), { style: 'points' });
        const d = reading(dense, T0 - 30 * MIN + 2000, ctx());
        // (The dot as drawn: marks.spacedMarks over the plot's 1000 px.)
        const m = spacedMarks(t, t.map((_, i) => i), T0 - H, T0, T0, 1000);
        const i = m.data.findIndex(([x]) => x <= T0 - 30 * MIN + 2000 && T0 - 30 * MIN + 2000 - x < m.step);
        expect(m.counts[i]).toBeGreaterThan(1);
        expect(d.s?.v).toBe(m.data[i][1]);
        expect(d.text).toContain(`avg of ${m.counts[i]} values from`);
        // (A gap between the pointer and the dot: the gap is said, not the dot.)
        const gapped = pen(raw([T0 - 30 * MIN, T0 - 30 * MIN + 2000], [5, null], [0, GAP]), { style: 'points' });
        expect(reading(gapped, T0 - 30 * MIN + 5000, ctx()).s?.v ?? null).toBeNull();
        // (A bad value among close ones: never in their average, and at the pointer it is said as bad, not a dot beside it.)
        const q = t.map((_, i) => (i === 5 ? BAD : 0));
        const withBad = pen(raw(t, t.map((_, i) => (i === 5 ? 1000 : i)), q), { style: 'points' });
        const good = t.filter((_, i) => i !== 5);
        const gm = spacedMarks(good, good.map((x) => t.indexOf(x)), T0 - H, T0, T0, 1000);
        const gi = gm.data.findIndex(([x]) => x <= T0 - 30 * MIN + 2000 && T0 - 30 * MIN + 2000 - x < gm.step);
        expect(reading(withBad, T0 - 30 * MIN + 2000, ctx()).s?.v).toBe(gm.data[gi][1]);
        expect(reading(withBad, T0 - 30 * MIN + 5000, ctx()).text).toContain('bad quality');
        // (Also before a later mark: in a bad stretch the pointer reads it as bad, never the good value after it.)
        const later = pen(raw([T0 - 30 * MIN, T0 - 30 * MIN + 9000, T0 - 30 * MIN + 15_000], [1, null, 7], [0, BAD, 0]), { style: 'points' });
        expect(reading(later, T0 - 30 * MIN + 14_000, ctx()).text).toContain('bad quality');
        // (A dot of several values is their average in its tooltip too, never "a stored value".)
        expect(reading(dense, T0 - 30 * MIN + 2000, ctx()).note).toMatch(/^The average of \d+ stored values from/);
        // (An uncertain value past where a binding's rows are known, in the same slot as a dot before it: not that dot's quality.)
        const step = m.step;
        const k = t.findIndex((x, j) => j + 1 < t.length && Math.floor(x / step) === Math.floor(t[j + 1] / step));
        const cut = pen({ ...raw(t, t.map(() => 5), t.map((_, j) => (j === k + 1 ? 1 : 0))), heldUntil: t[k] + 1 }, { style: 'points' });
        expect(reading(cut, t[k], ctx()).text).not.toContain('uncertain');
        // (Not past what the pen is known to, as its dots are drawn: a binding's cover ends before the second value.)
        const covered = pen({ ...raw([T0 - 30 * MIN, T0 - 10 * MIN], [60, 40]), heldUntil: T0 - 20 * MIN } as never, { style: 'points' });
        expect(reading(covered, T0 - 10 * MIN - 2000, ctx()).s?.v).not.toBe(40);
    });
});

describe('a reading: quality and gaps', () => {
    test('an uncertain value says so', () => {
        const p = pen(raw([T0 - 30 * MIN], [3], [UNCERTAIN]), { line: 'step' });
        expect(reading(p, T0 - 20 * MIN, ctx()).text).toBe('3.0 m³/h (uncertain)');
        // (Not of provisional slices, which are no reading yet.)
        expect(reading({ ...p, preview: { ...p.data!, provisional: true } }, T0 - 20 * MIN, ctx()).text).toBe('loading…');
    });

    test('a bad value says since when the pen has been bad', () => {
        const p = pen(raw([T0 - 40 * MIN, T0 - 35 * MIN, T0 - 30 * MIN], [3, null, null], [0, BAD, BAD]), { line: 'step' });
        const r = reading(p, T0 - 20 * MIN, ctx());
        expect(r.text).toBe('bad quality since 11:25:00');
        expect(r.muted).toBe(true);
    });

    test('in a gap: nothing stored since the last value before it', () => {
        const p = pen(raw([T0 - 50 * MIN, T0 - 35 * MIN, T0 - 10 * MIN], [3, null, 4], [0, GAP, 0]), { line: 'step' });
        expect(reading(p, T0 - 20 * MIN, ctx()).text).toBe('nothing stored since 11:10:00');
    });

    test('a pen with nothing in the range: what it holds, the line through it, a gap or a bad value', () => {
        const look = { discrete: false, line: 'linear' as const, format: '#,##0.0', unit: 'm³/h' };
        const d = raw([T0 - 3 * H, T0 + H], [1, 3]);
        expect(gapText(d, 1, look, 'UTC')).toMatch(/^the line runs from 1\.0 m³\/h at .* to 3\.0 m³\/h at /);
        expect(gapText(d, 1, { ...look, line: 'step' }, 'UTC')).toMatch(/^holds 1\.0 m³\/h from /);
        expect(gapText(raw([T0 - 3 * H, T0 - 2 * H], [1, null], [0, GAP]), 2, look, 'UTC')).toMatch(/^nothing stored since /);
        expect(gapText(raw([T0 - 3 * H], [null], [BAD]), 1, look, 'UTC')).toMatch(/is bad quality$/);
    });
});

describe('a reading: comparisons', () => {
    const day = 24 * H;
    const cv = (data: PenData, over: Partial<CompareCurve> = {}): CompareCurve =>
        ({ index: 0, label: 'Previous day', tag: '-1d', data, shift: day, source: 'preset', ...over });

    test('the earlier value at the same time, as an average when its read was aggregated', () => {
        const p = pen(raw([T0 - 30 * MIN], [1]));
        const c = cv(raw([T0 - 40 * MIN, T0 - 30 * MIN], [4, 6]));
        expect(compareValue(p, c, compareSample(p, c, T0 - 35 * MIN))).toBe('5.0 m³/h');
        const t = Array.from({ length: 60 }, (_, i) => T0 - H + i * MIN);
        const agg = cv({ mode: 'agg', t, v: t.map(() => 2) });
        expect(compareValue(p, agg, compareSample(p, agg, T0 - 30 * MIN))).toBe('2.0 m³/h (avg of 1 minute)');
        // (A gap there: nothing to show for it.)
        const gap = cv(raw([T0 - 40 * MIN], [null], [GAP]));
        expect(compareValue(p, gap, compareSample(p, gap, T0 - 35 * MIN))).toBeNull();
    });

    test('of a bar pen, the earlier period\'s bar that holds the time', () => {
        const p = pen(undefined);
        const bars = cv({ mode: 'raw', t: [T0 - H], v: [42], ends: [T0] });
        expect(compareSample(p, bars, T0 - 10 * MIN)).toMatchObject({ t: T0 - H, v: 42 });
        expect(compareSample(p, bars, T0 + 10 * MIN)).toBeNull();
    });
});

describe('one reading for the x-trace and the phone readout', () => {
    const g: Geometry = { width: 1100, height: 400, plotLeft: 60, plotWidth: 1000, plots: [{ left: 60, top: 26, width: 1000, height: 200 }],
        lanes: [{ left: 60, top: 260, width: 1000, height: 24 }], axes: [], conditions: [], timeAxis: { left: 60, top: 300, width: 1000, height: 56 } };
    const layout: AxisLayout = { axes: [{ key: 'm³/h', unit: 'm³/h', side: 'left', slot: 0, plot: 0, penIds: ['p1'], min: 0, max: 100, manual: false }],
        plots: 1, lanes: ['mode'] };
    const flow = pen(raw([T0 - 40 * MIN, T0 - 30 * MIN], [10, 20]),
        { compare: [{ index: 0, label: 'Previous day', tag: '-1d', data: raw([T0 - 40 * MIN], [8]), shift: 24 * H, source: 'preset' }] });
    const mode = pen(raw([T0 - 50 * MIN], [2]), { id: 'mode', discrete: true, line: 'step', states: { 2: 'Cleaning' } });
    const label = (id: string) => ({ name: id, short: id, full: `[default]${id}` });

    test('a box per pen and comparison, the readout saying the same values', () => {
        const t = T0 - 35 * MIN;
        const c = ctx();
        const tv = traceView(t, true, [flow, mode], layout, g, c, { label, phone: false });
        const box = (id: string) => tv.boxes.find((b) => b.id === id)!;
        expect(box('p1').value).toBe('15.0 m³/h');
        expect(box('p1:cmp')).toMatchObject({ value: '8.0 m³/h', tag: 'Previous day', muted: true });
        expect(box('mode').value).toBe('Cleaning');
        expect(box('p1').title).toMatch(/^\[default\]p1: 15\.0 m³\/h\nRead off the line/);
        const row = readoutReading(flow, t, c, '[default]p1');
        expect(row.value).toBe(box('p1').value);
        expect(row.compare).toEqual([expect.objectContaining({ id: 'p1:cmp', when: 'Previous day', value: '8.0 m³/h', noReading: false })]);
        expect(readoutReading(mode, t, c, '[default]mode')).toMatchObject({ value: 'Cleaning', noReading: false });
        // (A reference period's row by its name: touch has no tooltip.)
        const golden = { ...flow, compare: flow.compare!.map((cv) => ({ ...cv, ref: true as const, label: 'Golden' })) };
        expect(readoutReading(golden, t, c, '[default]p1').compare?.[0].when).toBe('Golden');
        // (Provisional slices: no box of their own, their comparison's kept.)
        const quick = traceView(t, true, [{ ...flow, preview: { ...flow.data!, provisional: true } }, mode], layout, g, c, { label, phone: false });
        expect(quick.boxes.find((b) => b.id === 'p1')).toBeUndefined();
        expect(quick.boxes.find((b) => b.id === 'p1:cmp')).toBeDefined();
    });

    test('an earlier bar made of the historian\'s own sums says so in its box and its readout row, of its own period only', () => {
        // The current range raw; a day earlier above the raw budget: the bars of 10:00 to 11:00 a day
        // earlier read whole, the later ones from aggregates (barFlags, as a refresh keeps them).
        const day = 24 * H;
        const at = [T0 - H - day, T0 - H / 2 - day];
        const earlier = shiftForward({ mode: 'agg', t: at, v: [5, 6], ends: at.map((x) => x + H / 2), qualityMixed: true, incomplete: true,
            barFlags: [{ from: T0 - H / 2 - day, to: T0 - day, qualityMixed: true, incomplete: true }] }, day);
        const bars = pen({ mode: 'agg', t: [T0 - H, T0 - H / 2], v: [7, 8], ends: [T0 - H / 2, T0] }, {
            style: 'bar', compare: [{ index: 0, label: 'Previous day', tag: '-1d', data: earlier, shift: day, source: 'preset' }] });
        const c = ctx({}, { p1: { bound: false, unit: 'm³/h', bars: { every: 30, unit: 'minute', value: 'sum' } } });
        const boxAt = (t: number) => traceView(t, true, [bars], layout, g, c, { label, phone: false }).boxes.find((b) => b.id === 'p1:cmp')!;
        expect(boxAt(T0 - 10 * MIN).title).toContain(BARS_QUALITY_MIXED);
        expect(boxAt(T0 - 10 * MIN).title).toContain(BARS_INCOMPLETE);
        expect(boxAt(T0 - 50 * MIN).title).not.toContain(BARS_QUALITY_MIXED);
        expect(readoutReading(bars, T0 - 10 * MIN, c, '[default]p1').compare![0].title).toContain(BARS_QUALITY_MIXED);
        expect(readoutReading(bars, T0 - 50 * MIN, c, '[default]p1').compare![0].title).not.toContain(BARS_QUALITY_MIXED);
    });

    test('on a phone a step lane has no box (its state is in the readout); the readout keeps how it was read in the tooltip', () => {
        const tv = traceView(T0 - 35 * MIN, true, [flow, mode], layout, g, ctx(), { label, phone: true });
        expect(tv.boxes.map((b) => b.id)).not.toContain('mode');
        const sparse = pen(raw([T0 - 50 * MIN, T0 - 10 * MIN], [10, 20]), { id: 'lab' });
        const row = readoutReading(sparse, T0 - 30 * MIN, ctx({}, { lab: { bound: true, unit: '' } }), 'lab');
        expect(row.value).toBe('15.0 m³/h');
        expect(row.title).toMatch(/^interpolated\. Read off the line/);
        expect(readoutReading(pen(undefined), T0, ctx(), 'x')).toMatchObject({ value: 'no data', noReading: true });
    });

    test('a hidden pen has no box', () => {
        const tv = traceView(T0 - 35 * MIN, false, [{ ...flow, visible: false }], layout, g, ctx(), { label, phone: false });
        expect(tv.boxes).toEqual([]);
        expect(tv.pinned).toBe(false);
    });
});
