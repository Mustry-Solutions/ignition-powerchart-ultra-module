import { parseBoundPens } from '../chart/boundPens';
import { PenFacts } from '../chart/penFacts';
import { barSummary, noteRows, PenRowInput, penRows, plotGroups, pointsIn, unitsOf } from '../chart/penRows';
import { GAP, PenData } from '../chart/series';
import { STATE_PALETTE, stateColor, withStateColor } from '../chart/discrete';
import { normalizeState, PenState } from '../chart/state';
import { penStat } from '../component/SidePanel';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 12);

const tag = (id: string, path: string, over: Partial<PenState> = {}): PenState =>
    ({ id, kind: 'tag', path, color: '#2a78d6', visible: true, axis: 'auto', line: 'linear', ...over });

const pts = (t: number[], v: Array<number | string | null>, q?: number[]): PenData => ({ mode: 'raw', t, v: v as number[], ...(q ? { q } : {}) });

const layout = { axes: [
    { key: 'm³/h', unit: 'm³/h', side: 'left' as const, slot: 0, plot: 0, penIds: ['f'], min: 0, max: 10, manual: false },
    { key: '%', unit: '%', side: 'left' as const, slot: 0, plot: 1, penIds: ['l'], min: 0, max: 100, manual: false },
    { key: 'bar', unit: 'bar', side: 'right' as const, slot: 0, plot: 1, penIds: ['p'], min: 0, max: 5, manual: false }] };

function facts(over: Partial<ConstructorParameters<typeof PenFacts>[0]> = {}): PenFacts {
    return new PenFacts({
        tagInfo: {
            '[default]line1/flow': { path: '[default]Line1/Flow', name: 'Flow', friendlyName: '', unit: 'm³/h', format: '#,##0.0', dataType: 'Float8',
                discrete: false, history: true, historyProvider: 'Core' },
            '[default]pump/running': { path: '[default]Pump/Running', name: 'Running', friendlyName: '', unit: '', format: '', dataType: 'Boolean',
                discrete: true, history: true, historyProvider: 'Core' },
            '[default]gone': { error: 'No such tag.' }
        },
        tagLimits: {}, bound: [], tz: 'UTC', stateColors: [], ...over
    });
}

function input(pens: PenState[], data: PenRowInput['data'], over: Partial<PenRowInput> = {}): PenRowInput {
    return {
        chart: { pens, start: T0 - H, end: T0 }, data, layout, tz: 'UTC', now: T0, facts: facts(),
        name: (p) => p.name ?? p.path ?? p.id, source: (p) => p.path ?? '', calcInputs: () => [], ...over
    };
}

describe('the Pens tab\'s plot groups', () => {
    test('each pen in the plot it is drawn in, 1 at the top, with the units on that plot', () => {
        const g = plotGroups(layout);
        expect([...g.plotOf]).toEqual([['f', 1], ['l', 2], ['p', 2]]);
        expect(unitsOf(g, 'l')).toBe('%, bar');
        expect(unitsOf(g, 'x')).toBe('');
        expect(plotGroups(null).plotOf.size).toBe(0);
    });

    test('a visible line is in its plot; a step lane and a hidden pen in none, with the units still said', () => {
        const pens = [tag('f', '[default]Line1/Flow'), tag('l', '[default]Tank/Level', { visible: false }), tag('s', '[default]Pump/Running')];
        const rows = penRows(input(pens, { s: { data: pts([T0 - H / 2], [1]) } }));
        expect(rows.map((r) => [r.plot, r.plotUnits])).toEqual([[1, 'm³/h'], [0, '%, bar'], [0, '']]);
    });
});

describe('a pen\'s points in the range', () => {
    test('the values in the range, not the gap points where the line breaks', () => {
        const d = pts([T0 - 2 * H, T0 - 50 * 60_000, T0 - 40 * 60_000, T0 - 10 * 60_000], [1, 2, null, 3], [192, 192, GAP, 192]);
        expect(pointsIn(d, T0 - H, T0)).toBe(2);
        expect(pointsIn(pts([T0 - 30 * 60_000], [1]), T0 - H, T0)).toBe(1);
    });

    test('a bound pen counts its rows: a gapAfter binding\'s gap points are not points', () => {
        const [b] = parseBoundPens([{ id: 'lab', name: 'Lab', gapAfter: '10m',
            data: [{ t: T0 - 50 * 60_000, v: 1 }, { t: T0 - 20 * 60_000, v: 2 }, { t: T0 - 5 * 60_000, v: 3 }] }]);
        // (The chart draws two gap points between them.)
        expect(b.data.t.length).toBe(5);
        const pen: PenState = { id: 'b', kind: 'bound', ref: 'lab', color: '#888', visible: true, axis: 'auto', line: 'linear' };
        const [row] = penRows(input([pen], { b: { data: b.data } }, { facts: facts({ bound: [b] }) }));
        expect(row.points).toBe(3);
    });

    test('provisional slices: the row says it loads, no points nor a value held', () => {
        // (Its data what it showed before them, which is no longer drawn: not said either.)
        const [row] = penRows({ ...input([tag('f', '[default]Line1/Flow')], { f: { data: pts([T0 - 2 * H], [4.25]) } }),
            previews: { f: { ...pts([T0 - H], [9]), provisional: true } } });
        expect(row.loading).toBe(true);
        expect(row.points).toBe(0);
        expect(row.heldFrom).toBeUndefined();
        expect(penStat(row)).toBe('Loading: its values come with their quality in a moment');
        // (Hidden says so first, as for any pen.)
        expect(penStat({ ...row, pen: { ...row.pen, visible: false } })).toMatch(/^Hidden/);
    });

    test('no sample in the range: the pen says the earlier value it holds and since when', () => {
        const [row] = penRows(input([tag('f', '[default]Line1/Flow')], { f: { data: pts([T0 - 2 * H], [4.25]) } }));
        expect(row.points).toBe(0);
        expect(row.heldFrom).toContain('4.3');
        expect(row.unit).toBe('m³/h');
        expect(row.format).toBe('#,##0.0');
    });

    test('a calculated pen over an aggregated input is aggregated too; an error from the tag info is said', () => {
        const pens = [tag('f', '[default]Line1/Flow'), { id: 'c', kind: 'calc' as const, expr: 'f * 2', color: '#333', visible: true, axis: 'auto' as const, line: 'linear' as const },
            tag('g', '[default]Gone')];
        const rows = penRows(input(pens, { f: { data: { ...pts([T0 - H / 2], [1]), mode: 'agg' } }, c: { data: pts([T0 - H / 2], [2]) } },
            { calcInputs: (p) => (p.id === 'c' ? ['f'] : []) }));
        expect(rows.map((r) => [r.aggregated, !!r.calculated])).toEqual([[true, false], [true, true], [false, false]]);
        expect(rows[2].error).toBe('No such tag.');
    });
});

describe('a step lane\'s states and how a pen is shown', () => {
    test('each state seen with the colour it is drawn in; one the chart sets is its own', () => {
        const pen = tag('s', '[default]Pump/Running', { stateColors: { True: '#00aa00' } });
        const [row] = penRows(input([pen], { s: { data: pts([T0 - 50 * 60_000, T0 - 30 * 60_000, T0 - 10 * 60_000], [0, 1, 0]) } }));
        expect(row.showAs).toBe('lane');
        // (Kept under the state's value, said by its text; the chart's own "True" names the state 1.)
        expect(row.states).toEqual([{ key: '0', label: 'False', color: expect.any(String), own: false, ownKeys: [] },
            { key: '1', label: 'True', color: '#00aa00', own: true, ownKeys: ['True'] }]);
    });

    test('a numeric state shown as 1,234 keeps its colour under 1234, which the lane reads', () => {
        const step = { path: '[default]Line1/Step', name: 'Step', friendlyName: '', unit: '', format: '#,##0', dataType: 'Int4',
            discrete: true, history: true, historyProvider: 'Core' };
        const f = facts({ tagInfo: { '[default]line1/step': step } });
        const pen = tag('s', '[default]Line1/Step');
        const rows = (p: PenState) => penRows(input([p], { s: { data: pts([T0 - 50 * 60_000, T0 - 10 * 60_000], [1234, 7]) } }, { facts: f }))[0];
        const st = rows(pen).states![0];
        expect([st.key, st.label, st.own]).toEqual(['1234', '1,234', false]);
        const set = withStateColor(pen.stateColors, st, '#123456');
        expect(set).toEqual({ stateColors: { 1234: '#123456' } });
        const coloured = { ...pen, stateColors: (set as { stateColors: Record<string, string> }).stateColors };
        // The lane draws it so, and the editor says it is the chart's own, also once saved and opened again.
        expect(stateColor(1234, f.states(coloured), STATE_PALETTE, f.stateColors(coloured))).toBe('#123456');
        // (Opened again it gets a pen id of its own form: read under the same one here.)
        const reopened = { ...normalizeState(JSON.parse(JSON.stringify({ pens: [coloured] })), T0).pens[0], id: 's' };
        expect(rows(reopened).states![0]).toMatchObject({ key: '1234', color: '#123456', own: true });
        // An older chart's label key gives way to the value's as the colour is set again, and Reset takes it away.
        const old = { ...pen, stateColors: { '1,234': '#00ff00', '7': '#0000ff' } };
        expect(rows(old).states![0].own).toBe(false);
        const own = { ...pen, stateColors: { ' 1234 ': '#00ff00', '7': '#0000ff' } };
        const r = rows(own).states![0];
        expect(r.ownKeys).toEqual([' 1234 ']);
        expect(withStateColor(own.stateColors, r, '#111111')).toEqual({ stateColors: { 7: '#0000ff', 1234: '#111111' } });
        expect(withStateColor(own.stateColors, r, undefined)).toEqual({ stateColors: { 7: '#0000ff' } });
    });

    test('the configuration\'s state colours apply where the chart sets none', () => {
        const pen = tag('s', '[default]Pump/Running');
        const [row] = penRows(input([pen], { s: { data: pts([T0 - 50 * 60_000], [0]) } }, { facts: facts({ stateColors: ['False = #123456'] }) }));
        expect(row.states).toEqual([{ key: '0', label: 'False', color: '#123456', own: false, ownKeys: [] }]);
    });

    test('a numeric pen: a line, a step line or its style', () => {
        const rows = penRows(input([tag('a', '[x]A'), tag('b', '[x]B', { line: 'step' }), tag('c', '[x]C', { style: 'area' })], {}));
        expect(rows.map((r) => r.showAs)).toEqual(['line', 'step', 'area']);
        expect(rows.map((r) => r.points)).toEqual([0, 0, 0]);
    });
});

describe('a pen\'s bars in its row', () => {
    const bars = (v: number[]): PenData => {
        const t = v.map((_, i) => T0 - (v.length - i) * H + H / 2);
        return { mode: 'agg', t, v, ends: t.map((x) => x + H) };
    };

    test('the bars in view, the last one still filling, and its value when it is beyond the plot', () => {
        const d = bars([3, 4, 12]);
        expect(barSummary(d, { start: T0 - 2 * H, end: T0 + H, now: T0, axis: { min: 0, max: 10 }, format: '#,##0.0', unit: 'm³' }))
            .toEqual({ count: 3, running: true, beyond: '12.0 m³, above the plot' });
        expect(barSummary(bars([3, 4, -2]), { start: T0 - 2 * H, end: T0 + H, now: T0, axis: { min: 0, max: 10 }, format: '', unit: '' }).beyond)
            .toBe('-2, below the plot');
    });

    test('finished bars are not running and say nothing beyond the plot; bars outside the range are not counted', () => {
        const d = bars([3, 4, 5]);
        expect(barSummary(d, { start: T0 - H, end: T0, now: T0 + 2 * H, axis: { min: 0, max: 1 }, format: '', unit: '' }))
            .toEqual({ count: 2, running: false, beyond: undefined });
    });

    test('a count per period is said without the pen\'s unit or format', () => {
        const pen = tag('f', '[default]Line1/Flow', { style: 'bar', bars: { every: 1, unit: 'hour', value: 'count' } });
        const d = bars([1, 2, 1234]);
        const [row] = penRows(input([pen], { f: { data: d } }, { chart: { pens: [pen], start: T0 - 2 * H, end: T0 + H } }));
        expect(row.bars).toEqual({ count: 3, running: true, beyond: '1,234, above the plot' });
    });
});

describe('the notes list', () => {
    test('historian notes on their pen, the chart\'s own and a binding\'s, those reaching into the range', () => {
        const pens = [tag('f', '[default]Line1/Flow', { color: '#ff0000' })];
        const rows = noteRows({
            chart: { start: T0 - H, end: T0 },
            own: [{ id: 'n1', t: T0 - H / 2, text: 'Mine' }, { id: 'n2', t: T0 - 3 * H, t2: T0 - 2 * H, text: 'Earlier' }],
            historian: [{ id: '7', path: '[default]line1/flow', time: T0 - 2 * H, endTime: T0 - H / 2, text: 'Clean' },
                { id: '8', path: '[default]Other', time: T0 - H / 4, text: 'Elsewhere' }],
            bound: [{ id: 'bound0', t: T0 - H / 3, text: 'Batch 12' }],
            penOf: (n) => pens.find((p) => p.path!.toLowerCase() === n.path.toLowerCase()),
            label: () => 'Flow'
        });
        expect(rows).toEqual([
            { id: 'h:[default]line1/flow|7', t: T0 - 2 * H, t2: T0 - H / 2, text: 'Clean', pen: 'Flow', color: '#ff0000', historian: true },
            { id: 'h:[default]other|8', t: T0 - H / 4, t2: undefined, text: 'Elsewhere', pen: '[default]Other', color: undefined, historian: true },
            { id: 'n1', t: T0 - H / 2, t2: undefined, text: 'Mine', pen: '', color: undefined, historian: false },
            { id: 'bound0', t: T0 - H / 3, t2: undefined, text: 'Batch 12', pen: 'From the view', color: undefined, historian: true, readOnly: true }
        ]);
    });
});
