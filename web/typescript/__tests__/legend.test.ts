import { Comparison } from '../chart/compare';
import { BARS_INCOMPLETE } from '../chart/bars';
import { alarmPen, compareErrors, headComparisons, laneHead, LegendInput, legendPens, readoutRows } from '../chart/legend';
import { PenLabel } from '../chart/names';
import { RenderPen } from '../chart/options';
import { ReadingContext } from '../chart/readings';
import { PenState } from '../chart/state';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 12);

const label = (text: string, kind: PenLabel['kind'] = 'path', full = text): PenLabel => ({ kind, rel: [text], keep: new Set(), text, full });

const tag = (id: string, path: string, over: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'tag', path, color: '#2a78d6', visible: true, axis: 'auto', line: 'linear', ...over });

const drawn = (id: string, over: Partial<RenderPen> = {}): RenderPen =>
    ({ id, name: id, unit: 'm³/h', color: '#2a78d6', dash: 'solid', visible: true, discrete: false, line: 'linear', ...over });

const pts = (t: number[], v: Array<number | string | null>) => ({ mode: 'raw' as const, t, v: v as number[] });

/** A chart of a flow, a level on a second plot and a pump's state, as the legend is handed it. */
function input(over: Partial<LegendInput> = {}): LegendInput {
    const pens = [tag('f', '[default]Line1/Flow'), tag('l', '[default]Tank/Level', { name: 'Tank level' }), tag('s', '[default]Pump/State')];
    return {
        pens: [drawn('f'), drawn('s', { discrete: true, unit: '', states: { 0: 'Off', 1: 'On' } }), drawn('l', { unit: '%' })],
        chart: { pens, start: T0 - H, end: T0 },
        data: {
            f: { data: pts([T0 - H / 2], [5]) },
            l: { data: pts([], []) },
            s: { data: pts([T0 - H / 2, T0 - H / 4], [0, 1]) }
        },
        clean: false,
        layout: { plots: 2, axes: [
            { key: 'm³/h', unit: 'm³/h', side: 'left', slot: 0, plot: 0, penIds: ['f'], min: 0, max: 10, manual: false },
            { key: '%', unit: '%', side: 'left', slot: 0, plot: 1, penIds: ['l'], min: 0, max: 100, manual: false }] },
        pending: false,
        flashPen: null,
        label: (id) => (id === 'l' ? label('Tank level', 'named', 'Tank level') : label(id === 'f' ? 'Line1/Flow' : 'Pump/State')),
        friendlyName: (p) => (p.id === 'f' ? 'Flow into line 1' : undefined),
        infoError: () => undefined,
        barsShown: () => false,
        source: (p) => p.path ?? '',
        ...over
    };
}

describe('the legend\'s pens', () => {
    test('a pen loading has a spinner, a calculated pen while its inputs load; times in its tooltip, beside it while the legend says them', () => {
        const loads = { f: { loading: false, totalMs: 420, queryMs: 350, path: '[default]Line1/Flow' }, l: { loading: true, path: '[default]Tank/Level' } };
        const off = legendPens(input({ loads }));
        expect(off.map((p) => [p.id, !!p.loading, p.load])).toEqual([['f', false, undefined], ['l', true, undefined], ['s', false, undefined]]);
        // (The tooltip says a pen's times whether or not the legend does.)
        expect(off[0].tip).toContain('Total wait 0.42 s');
        expect(off[0].tip).toContain('Query 0.35 s');
        // (A loading pen's tooltip, which a screen reader says too, says so; one that is not, not.)
        expect(off[1].tip).toContain('Loading: its data is on its way.');
        expect(off[0].tip).not.toContain('Loading');
        const on = legendPens(input({ loads, showTimes: true }));
        // (Every pen has the place for its times, empty until its first read came.)
        expect(on.map((p) => p.load)).toEqual(['0.42 s · query 0.35 s', '', '']);
        // A clean tile says none.
        expect(legendPens(input({ loads, clean: true }))[0].tip).not.toContain('Total wait');
        // A calculation over the level loads while the level does.
        const base = input();
        const calc = legendPens(input({ loads, inputsOf: (id) => (id === 's' ? ['l'] : []),
            chart: { ...base.chart, pens: base.chart.pens.map((x) => (x.id === 's' ? { ...x, kind: 'calc' as const, path: undefined, expr: '{l} * 2' } : x)) } }));
        expect(calc.find((p) => p.id === 's')!.loading).toBe(true);
    });

    test('a bound pen waiting for the new range spins even when its previous answer was empty', () => {
        const base = input();
        const chart = { ...base.chart, pens: base.chart.pens.map((p) => p.id === 'l' ? { ...p, kind: 'bound' as const, ref: 'lab' } : p) };
        const loading = legendPens(input({ chart, data: { ...base.data, l: { data: pts([], []), awaitingBinding: true } } }))[1];
        expect(loading.loading).toBe(true);
        expect(loading.noData).toBe(false);
        expect(loading.tip).not.toContain('No data in this range');
        const empty = legendPens(input({ chart }))[1];
        expect(empty.loading).toBeFalsy();
        expect(empty.noData).toBe(true);
    });

    test('a pen id given to another tag or a bound pen does not take over the times or the spinner of the pen it was', () => {
        const loads = { f: { loading: true, totalMs: 420, queryMs: 350, path: '[default]Old/Tag' } };
        const out = legendPens(input({ loads, showTimes: true }));
        expect(out[0].loading).toBeFalsy();
        expect(out[0].load).toBe('');
        expect(out[0].tip).not.toContain('Total wait');
        const base = input();
        const bound = legendPens(input({ loads: { f: { loading: false, totalMs: 9, path: '[default]Line1/Flow' } }, showTimes: true,
            chart: { ...base.chart, pens: base.chart.pens.map((x) => (x.id === 'f' ? { ...x, kind: 'bound' as const, path: undefined, ref: 'lab' } : x)) } }));
        expect(bound[0].load).toBe('');
    });

    test('lines first and step lanes last, each in its plot\'s group with its units', () => {
        const out = legendPens(input());
        expect(out.map((p) => p.id)).toEqual(['f', 'l', 's']);
        expect(out.map((p) => [p.group, p.groupUnits, p.style])).toEqual([['Plot 1', 'm³/h', 'line'], ['Plot 2', '%', 'line'], ['Step lanes', '', 'lane']]);
        // (A step lane has no unit; its swatch shows its states' colours.)
        expect(out[2].unit).toBe('');
        expect(out[2].laneColors).toHaveLength(2);
    });

    test('a clean display leaves the step lanes out; pens in one group are not grouped', () => {
        expect(legendPens(input({ clean: true })).map((p) => p.id)).toEqual(['f', 'l']);
        const one = input({ pens: [drawn('f'), drawn('l')], layout: { plots: 1, axes: [
            { key: '', unit: '', side: 'left', slot: 0, plot: 0, penIds: ['f', 'l'], min: 0, max: 10, manual: false }] } });
        expect(legendPens(one).map((p) => p.group)).toEqual([undefined, undefined]);
    });

    test('the tooltip says where the label comes from, the tag tooltip, the unit and no data in the range', () => {
        const [flow, level] = legendPens(input());
        expect(flow.tip).toBe('Line1/Flow\nTag tooltip: Flow into line 1\nUnit: m³/h');
        expect(flow.noData).toBe(false);
        expect(level.noData).toBe(true);
        expect(level.tip).toBe('Tank level\nName set on this chart. Tag: [default]Tank/Level\nUnit: %\nNo data in this range');
        // While a read for the range is on its way, "no data" is not said yet.
        expect(legendPens(input({ pending: true }))[1].noData).toBe(false);
        // Nor of provisional slices that hold nothing: the pen's own answer is still to come.
        const quick = input();
        quick.pens = quick.pens.map((p) => (p.id === 'l' ? { ...p, preview: { ...pts([], []), provisional: true } } : p));
        expect(legendPens(quick)[1].noData).toBe(false);
    });

    test('an error from the data or from the tag info, a flash, and bars per period with their qualifier', () => {
        const pens = input().chart.pens.map((p) => (p.id === 'f' ? { ...p, bars: { every: 1, unit: 'hour' as const, value: 'sum' as const } } : p));
        const out = legendPens(input({
            chart: { ...input().chart, pens }, barsShown: (p) => p.id === 'f', flashPen: 'l',
            data: { ...input().data, f: { data: { ...pts([T0 - H], [5]), qualityMixed: true } }, l: { error: { code: 'error', message: 'historian down' } } },
            infoError: (p) => (p.id === 's' ? 'No such tag.' : undefined)
        }));
        expect(out[0].qualifier).toEqual({ long: 'sum per hour', short: 'sum/h' });
        expect(out[0].tip).toContain('One bar per hour: the sum of its values');
        expect(out[0].tip).toContain('bad-quality values');
        expect(out[1].error).toBe('historian down');
        expect(out[1].flash).toBe(true);
        expect(out[2].error).toBe('No such tag.');
    });
});

describe('a step lane\'s header', () => {
    // (Every character 6 px, bold 7 px.)
    const measure = { text: (s: string) => s.length * 6, bold: (s: string) => s.length * 7 };
    const pump = drawn('s', { discrete: true, states: { 0: 'Off', 1: 'On', 2: 'Fault' }, data: pts([1, 2, 3], [0, 1, 2]) });

    test('says the label and the key of its states when there is room', () => {
        const h = laneHead(pump, label('Pump/State'), 400, measure);
        expect(h.label).toBe('Pump/State');
        expect(h.key.map((k) => k.text)).toEqual(['Off', 'On', 'Fault']);
        expect(h.more).toBe(0);
    });

    test('the key gives way before the label does', () => {
        const h = laneHead(pump, label('Pump/State'), 120, measure);
        expect(h.label).toBe('Pump/State');
        expect(h.key.length).toBeLessThan(3);
        expect(h.more).toBe(3 - h.key.length);
    });
});

describe('the legend\'s head', () => {
    const cmp = (key: string, label: string, shift: number): Comparison => ({ key, label, tag: label, shift, index: 0, source: 'preset' });

    test('as many comparisons as there is room for beside the folders and the alarm count', () => {
        const list = [cmp('day', 'Previous day', 24 * H), cmp('week', 'Previous week', 7 * 24 * H)];
        const w = (s: string) => s.length * 7;
        expect(headComparisons(list, 800, 0, false, w)).toBe(2);
        expect(headComparisons(list, 800, 600, true, w)).toBeLessThan(2);
    });

    test('a comparison whose earlier bars failed for a visible bar pen read for its setting and shift says so', () => {
        const day = cmp('day', 'Previous day', 24 * H);
        const pens = [tag('f', '[default]Line1/Flow'), tag('h', '[default]Hidden', { visible: false })];
        const key = (p: PenState) => `bars ${p.id}`;
        const err = { code: 'error', message: 'historian down' };
        const out = compareErrors([day], pens, { day: { f: { error: err, spec: 'bars f', shift: day.shift }, h: { error: err, spec: 'bars h', shift: day.shift } } },
            key, (p) => p.id.toUpperCase());
        expect(out).toEqual([{ key: 'day', label: 'Previous day', names: 'F', why: 'historian down' }]);
        // Read for another shift (daylight saving time moved it) or setting: not said.
        expect(compareErrors([day], pens, { day: { f: { error: err, spec: 'bars f', shift: day.shift + H } } }, key, (p) => p.id)).toEqual([]);
        expect(compareErrors([day], pens, { day: { f: { error: err, spec: 'old', shift: day.shift } } }, key, (p) => p.id)).toEqual([]);
    });

    test('a comparison whose earlier bars left periods out says so, never like a period with no data', () => {
        const day = cmp('day', 'Previous day', 24 * H);
        const pens = [tag('f', '[default]Line1/Flow'), tag('g', '[default]Line1/Gas')];
        const key = (p: PenState) => `bars ${p.id}`;
        const bars = (incomplete: boolean) => ({ mode: 'agg' as const, t: [T0 - H], v: [1], ends: [T0], ...(incomplete ? { incomplete: true } : {}) });
        const out = compareErrors([day], pens, { day: { f: { data: bars(true), spec: 'bars f', shift: day.shift },
            g: { data: bars(false), spec: 'bars g', shift: day.shift } } }, key, (p) => p.id.toUpperCase());
        expect(out).toEqual([{ key: 'day', label: 'Previous day', names: 'F', why: BARS_INCOMPLETE, incomplete: true }]);
    });
});

describe('the phone\'s readout', () => {
    test('the visible pens in the legend\'s order, each with its reading at the trace\'s time', () => {
        const legend = legendPens(input()).map((p) => (p.id === 'l' ? { ...p, visible: false } : p));
        const pens = input().pens.map((p) => ({ ...p, data: input().data[p.id].data }));
        const ctx: ReadingContext = { tz: 'UTC', chart: { start: T0 - H, end: T0, live: false }, now: T0, lastReadEnd: T0, perPx: 1000, pending: false,
            pen: () => ({ bound: false, unit: '' }) };
        const rows = readoutRows(legend, pens, T0 - H / 4, ctx);
        expect(rows.map((r) => r.pen.id)).toEqual(['f', 's']);
        expect(rows[1].value).toBe('On');
    });
});

describe('the alarm list\'s pen', () => {
    const pens = [tag('l', '[default]Tank/Level'), tag('sp', '[default]Tank/Level_SP'), tag('o', '[other]Tank/Level'),
        { id: 'c', kind: 'calc' as const, expr: 'l', color: '#333', visible: true, axis: 'auto' as const, line: 'linear' as const }];

    test('the pen of the whole tag path, never one whose path is only part of it', () => {
        expect(alarmPen({ path: '[default]Tank/Level_SP' }, pens)?.id).toBe('sp');
        expect(alarmPen({ path: '[default]Tank/Level' }, pens)?.id).toBe('l');
        // (The same path under another provider is another tag.)
        expect(alarmPen({ path: '[other]Tank/Level' }, pens)?.id).toBe('o');
        expect(alarmPen({ path: '[default]Tank/Lev' }, pens)).toBeUndefined();
        expect(alarmPen({ path: '[default]Plant/Tank/Level' }, pens)).toBeUndefined();
    });

    test('in any case, and with the spaces the gateway trims', () => {
        expect(alarmPen({ path: '[DEFAULT]tank/level_sp' }, pens)?.id).toBe('sp');
        expect(alarmPen({ path: '[default]Tank/Level' }, [tag('x', '[ default ]Tank / Level')])?.id).toBe('x');
    });
});
