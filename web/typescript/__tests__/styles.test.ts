import { colorFor, parseStateColors, stateColor, STATE_PALETTE } from '../chart/discrete';
import { normalizeState, penDash, viewPen } from '../chart/state';
import { compact } from '../chart/urlState';
import { parseBoundPens } from '../chart/boundPens';
import { AxisPen, layoutAxes } from '../chart/axes';
import { PenData } from '../chart/series';
import { geometry } from '../chart/layout';
import { buildOption, PROVISIONAL_OPACITY, RenderPen } from '../chart/options';
import { showAsPatch } from '../chart/showAs';
import { PenFacts } from '../chart/penFacts';
import { LIMIT_FLAG_ROOM } from '../chart/limits';

describe('state colours', () => {
    test('are read from the gateway page, one per line, bad lines left out', () => {
        expect(parseStateColors('Auto = #2E7D32\nCleaning: #2f6fb0\nnot a colour\nFault = #c00')).toEqual({
            Auto: '#2e7d32', Cleaning: '#2f6fb0', Fault: '#cc0000' });
    });

    test('match a state by value or label, any case, booleans by their words', () => {
        const colors = { cleaning: '#2f6fb0', '3': '#111111', True: '#00aa00' };
        expect(colorFor('Cleaning', undefined, colors)).toBe('#2f6fb0');
        expect(colorFor(2, { 2: 'Cleaning' }, colors)).toBe('#2f6fb0');
        expect(colorFor(3, undefined, colors)).toBe('#111111');
        expect(colorFor(1, undefined, colors)).toBe('#00aa00');
        expect(colorFor('Auto', undefined, colors)).toBeUndefined();
    });

    test('by layer: the first layer that names a state, by value or label, wins; within a layer its value first', () => {
        expect(colorFor(2, { 2: 'Cleaning' }, [{ cleaning: '#aaaaaa' }, { 2: '#bbbbbb' }])).toBe('#aaaaaa');
        expect(colorFor(2, { 2: 'Cleaning' }, [{ Idle: '#aaaaaa' }, { 2: '#bbbbbb', Cleaning: '#cccccc' }])).toBe('#bbbbbb');
        expect(colorFor(2, { 2: 'Cleaning' }, [{ Cleaning: '#cccccc', 2: '#bbbbbb' }])).toBe('#bbbbbb');
        expect(colorFor(5, undefined, [{ 2: '#bbbbbb' }, {}])).toBeUndefined();
    });

    test('a set colour wins over the automatic one; a state without one keeps its automatic colour', () => {
        expect(stateColor('Cleaning', undefined, STATE_PALETTE, { Cleaning: '#2f6fb0' })).toBe('#2f6fb0');
        expect(stateColor('Auto', undefined, STATE_PALETTE, { Cleaning: '#2f6fb0' }))
            .toBe(stateColor('Auto', undefined, STATE_PALETTE));
    });

    test('a state named like an object property is a state like any other', () => {
        // (Own keys only: "constructor" is in no states map unless it holds it.)
        expect(colorFor('constructor', {}, { Auto: '#2e7d32' })).toBeUndefined();
        expect(colorFor('toString', { 1: 'Auto' }, [{ Auto: '#2e7d32' }])).toBeUndefined();
        expect(stateColor('constructor', {}, STATE_PALETTE, { constructor: '#2e7d32' })).toBe('#2e7d32');
        expect(() => stateColor('__proto__', {}, STATE_PALETTE, [{}])).not.toThrow();
        const s = normalizeState(JSON.parse('{"pens": [{"id": "a", "kind": "tag", "path": "[default]A", "color": "#2a78d6", '
            + '"stateColors": {"__proto__": "#2e7d32", "Auto": "#2E7D32"}}]}'), 1000);
        expect(Object.keys(s.pens[0].stateColors!)).toEqual(['Auto']);
        expect(Object.getPrototypeOf(s.pens[0].stateColors)).toBe(Object.prototype);
    });

    test('a binding sets colours in its states map, beside the labels', () => {
        const [pen] = parseBoundPens([{ id: 'mode', states: { 1: 'Auto', 2: { label: 'Cleaning', color: '#2F6FB0' }, 3: { label: 'Fault', color: '#c00' } },
            data: [{ t: 0, v: 1 }, { t: 10, v: 2 }] }]);
        expect(pen.states).toEqual({ 1: 'Auto', 2: 'Cleaning', 3: 'Fault' });
        expect(pen.stateColors).toEqual({ 2: '#2f6fb0', 3: '#cc0000' });
    });
});

describe('ways to show a pen', () => {
    test('style and state colours are kept with the chart and in links; nonsense is left out', () => {
        const s = normalizeState({ pens: [
            { id: 'a', kind: 'tag', path: '[default]A', color: '#2a78d6', style: 'bar', stateColors: { Auto: '#2E7D32', Bad: 'red' } },
            { id: 'b', kind: 'tag', path: '[default]B', color: '#2a78d6', style: 'pie' }
        ] }, 1000);
        expect(s.pens[0].style).toBe('bar');
        expect(s.pens[0].stateColors).toEqual({ Auto: '#2e7d32' });
        expect(s.pens[1].style).toBeUndefined();
        const pens = (compact(s).pens as Array<Record<string, unknown>>);
        expect(pens[0].style).toBe('bar');
        expect(pens[1].style).toBeUndefined();
    });

    test('the "Show as" choice sets the pen settings that draw it so', () => {
        expect(showAsPatch('lane', 'tag')).toEqual({ discrete: true });
        expect(showAsPatch('step', 'tag')).toEqual({ discrete: false, style: undefined, line: 'step' });
        expect(showAsPatch('line', 'calc')).toEqual({ discrete: false, style: undefined, line: 'linear' });
        expect(showAsPatch('area', 'tag')).toEqual({ discrete: false, style: 'area', line: 'linear' });
        // (On a bound pen a line is set, so it overrides the binding's style.)
        expect(showAsPatch('line', 'bound')).toEqual({ discrete: false, style: 'line', line: 'linear' });
        expect(showAsPatch('step', 'bound')).toEqual({ discrete: false, style: 'line', line: 'step' });
    });

    test('Line and Step line override a bound pen\'s bars, kept with the chart; an unset style takes the binding\'s', () => {
        const facts = new PenFacts({ tagInfo: {}, tagLimits: {}, tz: 'UTC', stateColors: [],
            bound: parseBoundPens([{ id: 'batch-yield', name: 'Batch yield', unit: '%', style: 'bar', data: [[0, 96.4], [86_400_000, 97.1]] }]) });
        const pen = (over: Record<string, unknown>) => normalizeState({ pens: [
            { id: 'y', kind: 'bound', ref: 'batch-yield', color: '#2a78d6', ...over }] }, 1000).pens[0];
        expect(facts.style(pen({}))).toBe('bar');
        for (const way of ['line', 'step'] as const) {
            const shown = pen({ ...showAsPatch(way, 'bound') });
            expect(shown.style).toBe('line');
            expect(facts.style(shown)).toBe('line');
            // (Through a link and back, as a saved chart is opened again.)
            const again = normalizeState(compact({ ...normalizeState({}, 1000), pens: [shown] }), 1000).pens[0];
            expect(again).toEqual(shown);
            expect(again.line).toBe(way === 'step' ? 'step' : 'linear');
        }
        // (A tag pen's line is its unset style, so a chart saved with "line" reads the same as one without.)
        expect(normalizeState({ pens: [{ id: 'a', kind: 'tag', path: '[default]A', color: '#2a78d6', style: 'line' }] }, 1000).pens[0].style)
            .toBeUndefined();
    });

    test('an area fills, bars are bars of the stored points only, points are points', () => {
        const data = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 3, 2] };
        const seriesOf = (style: RenderPen['style']) => {
            const pen: RenderPen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
                line: 'linear', style, data };
            const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 30, false, {});
            const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 30, until: 30,
                tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
            return (option.series as any[]).find((x) => x.id === 'pen:a');
        };
        expect(seriesOf(undefined).type).toBe('line');
        expect(seriesOf(undefined).areaStyle).toBeUndefined();
        expect(seriesOf('area').areaStyle).toBeDefined();
        const bars = seriesOf('bar');
        // (Drawn by the chart itself, as rectangles in time, so the axis is not widened.)
        expect(bars.type).toBe('custom');
        // (Not the line's last value held on to the end of the range: three stored points, three bars.)
        expect(bars.data.map((r: number[]) => [(r[0] + r[1]) / 2, r[2]])).toEqual([[0, 1], [10, 3], [20, 2]]);
        expect(seriesOf('points').type).toBe('scatter');
    });

    test('the min/max band is drawn under a line or an area, not under bars or points', () => {
        const data = { mode: 'agg' as const, t: [0, 10, 20], v: [1, 3, 2], min: [0, 2, 1], max: [2, 4, 3] };
        const bandOf = (style: RenderPen['style']) => {
            const pen: RenderPen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
                line: 'linear', style, data };
            const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 30, false, {});
            const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 30, until: 30,
                tz: 'UTC', markers: 'auto', band: true, notes: [], alarms: [] }) as any;
            return (option.series as any[]).some((x) => x.id === 'band:a');
        };
        expect(bandOf(undefined)).toBe(true);
        expect(bandOf('area')).toBe(true);
        expect(bandOf('bar')).toBe(false);
        expect(bandOf('points')).toBe(false);
    });

    test('a read\'s provisional slices are drawn lighter, line, band and points, until its own answer comes', () => {
        const optionOf = (provisional: boolean, style?: RenderPen['style']) => {
            const data = { mode: 'agg' as const, t: [0, 10, 20], v: [1, 3, 2], min: [0, 2, 1], max: [2, 4, 3], ...(provisional ? { provisional } : {}) };
            const pen: RenderPen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
                line: 'linear', style, data };
            const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 30, false, {});
            const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 30, until: 30,
                tz: 'UTC', markers: 'auto', band: true, notes: [], alarms: [] }) as any;
            const of = (id: string) => (option.series as any[]).find((x) => x.id === id);
            return { line: of('pen:a'), band: of('band:a') };
        };
        expect(optionOf(false).line.lineStyle.opacity).toBe(1);
        expect(optionOf(true).line.lineStyle.opacity).toBe(PROVISIONAL_OPACITY);
        expect(PROVISIONAL_OPACITY).toBeLessThan(1);
        expect(optionOf(true).band.areaStyle.color).not.toBe(optionOf(false).band.areaStyle.color);
        expect(optionOf(true, 'points').line.itemStyle.opacity).toBe(PROVISIONAL_OPACITY);
        expect(optionOf(false, 'points').line.itemStyle.opacity).toBe(1);
        expect(optionOf(true, 'area').line.areaStyle.color).not.toBe(optionOf(false, 'area').line.areaStyle.color);
        // (Said for checks from outside, which cannot read the canvas.)
        expect(optionOf(true).line.pcuProvisional).toBe(true);
        expect(optionOf(false).line.pcuProvisional).toBeUndefined();
    });
});

describe('a pen\'s line width and dash', () => {
    test('kept as a chart keeps them: a width of 1 to 4 but the own 2, a dash by name; anything else unset', () => {
        const pens = normalizeState({ pens: [
            { id: 'a', kind: 'tag', path: '[default]A', color: '#2a78d6', width: 3, dash: 'dotted' },
            { id: 'b', kind: 'tag', path: '[default]B', color: '#2a78d6', width: 2, dash: 'wavy' },
            { id: 'c', kind: 'tag', path: '[default]C', color: '#2a78d6', width: 7 },
            { id: 'd', kind: 'tag', path: '[default]D', color: '#2a78d6', width: '3' }] }, 1000).pens;
        expect(pens.map((p) => [p.width, p.dash])).toEqual([[3, 'dotted'], [undefined, undefined], [undefined, undefined], [undefined, undefined]]);
        // (A link keeps them, and only them.)
        const again = normalizeState(compact({ ...normalizeState({}, 1000), pens }), 1000).pens;
        expect(again).toEqual(pens);
        expect(JSON.stringify(compact({ ...normalizeState({}, 1000), pens: [pens[1]] }))).not.toMatch(/width|dash/);
    });

    test('a dash set wins over the automatic one, which tells pens of one colour apart', () => {
        const pens = normalizeState({ pens: [
            { id: 'a', kind: 'tag', path: '[default]A', color: '#2a78d6' },
            { id: 'b', kind: 'tag', path: '[default]B', color: '#2a78d6' },
            { id: 'c', kind: 'tag', path: '[default]C', color: '#2a78d6', dash: 'solid' }] }, 1000).pens;
        expect(pens.map((p) => penDash(pens, p))).toEqual(['solid', 'dashed', 'solid']);
    });

    test('a view\'s pen takes them too', () => {
        expect(viewPen({ path: '[default]A', width: 4, dash: 'dashed' }, [])).toMatchObject({ width: 4, dash: 'dashed' });
        expect(viewPen({ path: '[default]A', width: 9, dash: 1 }, [])).not.toHaveProperty('width');
    });

    test('the line is drawn as wide as set, 2 px when unset', () => {
        const data = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 3, 2] };
        const widthOf = (width?: number) => {
            const pen: RenderPen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'dashed', visible: true, discrete: false,
                line: 'linear', data, ...(width !== undefined ? { width } : {}) };
            const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 30, false, {});
            const option = buildOption({ pens: [pen], layout, geometry: geometry(800, 300, layout), start: 0, end: 30, until: 30,
                tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any;
            return (option.series as any[]).find((x) => x.id === 'pen:a').lineStyle;
        };
        expect(widthOf()).toMatchObject({ width: 2, type: 'dashed' });
        expect(widthOf(4)).toMatchObject({ width: 4, type: 'dashed' });
    });
});

describe('bars and points', () => {
    const { spacedMarks } = require('../chart/marks') as typeof import('../chart/marks');
    const MIN = 60_000;

    test('history a minute apart stays as it is', () => {
        const t = Array.from({ length: 60 }, (_, k) => k * MIN);
        const m = spacedMarks(t, t.map((_, k) => k), 0, 60 * MIN, Infinity, 800);
        expect(m.data).toHaveLength(60);
        expect(m.step).toBe(MIN);
    });

    test('a live tail of values a second apart is averaged to the history\'s spacing', () => {
        const hist = Array.from({ length: 50 }, (_, k) => k * MIN);
        const live = Array.from({ length: 600 }, (_, k) => 50 * MIN + k * 1000);
        const t = [...hist, ...live];
        const v = t.map((x) => (x < 50 * MIN ? 1 : 2));
        const m = spacedMarks(t, v, 0, 60 * MIN, Infinity, 800);
        // 50 minutes of history, then 10 minutes of live values as one mark a minute.
        expect(m.data).toHaveLength(60);
        expect(m.data[55]).toEqual([55 * MIN, 2]);
    });

    test('never closer than a few pixels, and only stored numbers in range', () => {
        const t = Array.from({ length: 1000 }, (_, k) => k * 1000);
        const v: Array<number | string | null> = t.map((_, k) => (k === 5 ? null : k === 6 ? 'x' : k));
        const m = spacedMarks(t, v, 0, 1_000_000, 500_000, 100);
        expect(m.step).toBe(30_000);
        expect(m.data.every(([x]) => x <= 500_000)).toBe(true);
        expect(m.data.length).toBeLessThanOrEqual(17);
    });
});

describe('note labels', () => {
    test('a band\'s label takes the room it is drawn in, so the next band\'s label does not run over it', () => {
        const data = { mode: 'raw' as const, t: [0, 1000], v: [1, 2] };
        const pen: RenderPen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
            line: 'linear', data };
        const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 1000, false, {});
        const g = geometry(1000, 300, layout);
        // Two overlapping batches with long names: the first is drawn across 400 px of its band,
        // the second starts 200 px in, inside that.
        const ms = (px: number) => px * 1000 / g.plotWidth;
        const notes = [
            { id: 'n1', t: 0, t2: ms(400), text: 'Batch OM-202611251500 rolling line 01 oat flakes' },
            { id: 'n2', t: ms(200), t2: ms(700), text: 'Batch OM-202611260400 rolling line 02 oat flakes' }
        ];
        const option = buildOption({ pens: [pen], layout, geometry: g, start: 0, end: 1000, until: 1000,
            tz: 'UTC', markers: 'auto', band: false, notes, alarms: [] }) as any;
        const overlay = (option.series as any[]).find((x) => x.id === 'overlay:0');
        const shown = overlay.markArea.data.map((d: any) => d[0].label.show);
        expect(shown).toEqual([true, false]);
    });

    test('a note at a time near the left edge, drawn from its time, keeps the next one from running over it', () => {
        const data = { mode: 'raw' as const, t: [0, 1000], v: [1, 2] };
        const pen: RenderPen = { id: 'a', name: 'A', unit: 'bar', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
            line: 'linear', data };
        const layout = layoutAxes([{ id: 'a', unit: 'bar', side: 'auto', visible: true, discrete: false, data }], 0, 1000, false, {});
        const g = geometry(1000, 300, layout);
        const ms = (px: number) => px * 1000 / g.plotWidth;
        // The first at 20 px is drawn from its time (about 150 px wide); the second at 200 px is centred on its time.
        const notes = [
            { id: 'n1', t: ms(20), text: 'Batch OM-2026112515-1 started' },
            { id: 'n2', t: ms(200), text: 'Batch OM-2026112604-1 started' }
        ];
        const option = buildOption({ pens: [pen], layout, geometry: g, start: 0, end: 1000, until: 1000,
            tz: 'UTC', markers: 'auto', band: false, notes, alarms: [] }) as any;
        const overlay = (option.series as any[]).find((x) => x.id === 'overlay:0');
        expect(overlay.markLine.data.map((d: any) => d.label.show)).toEqual([true, false]);
    });
});

describe('bars per period', () => {
    test('a bar pen\'s comparison is bars of the earlier periods, outlined, never a line', () => {
        const H = 3_600_000;
        const data = { mode: 'raw' as const, t: [0, H, 2 * H], v: [5, 7, 2], ends: [H, 2 * H, 3 * H] };
        const earlier = { mode: 'raw' as const, t: [0, H, 2 * H], v: [4, 9, 1], ends: [H, 2 * H, 3 * H] };
        const pen: RenderPen = { id: 'a', name: 'A', unit: '', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
            line: 'linear', style: 'bar', data, compare: [{ index: 0, label: '1 day earlier', tag: '1 day earlier', data: earlier, shift: 24 * H, source: 'preset' }] };
        const layout = layoutAxes([{ id: 'a', unit: '', side: 'auto', visible: true, discrete: false, data, extra: [earlier] }], 0, 3 * H, false, {});
        const g = geometry(1000, 300, layout);
        const build = (p: RenderPen) => (buildOption({ pens: [p], layout, geometry: g, start: 0, end: 3 * H, until: 3 * H,
            tz: 'UTC', markers: 'auto', band: false, notes: [], alarms: [] }) as any).series as any[];
        const series = build(pen);
        const cmp = series.find((x) => x.id === 'barcmp:a');
        expect(cmp.type).toBe('custom');
        expect(cmp.name).toBe('A (1 day earlier)');
        expect(cmp.data.map((r: number[]) => [r[0], r[1], r[2]])).toEqual([[0, H, 4], [H, 2 * H, 9], [2 * H, 3 * H, 1]]);
        expect(series.some((x) => x.id === 'cmp:a')).toBe(false);
        // Before the pen's own bars are in, its comparison's bars are drawn already.
        const waiting = build({ ...pen, data: undefined });
        expect(waiting.map((x) => x.id).filter((id: string) => id.includes(':a'))).toEqual(['barcmp:a']);
        const { isCompareSeries } = require('../chart/compare') as typeof import('../chart/compare');
        expect(isCompareSeries('barcmp:a', 0)).toBe(true);
        expect(isCompareSeries('barcmp2:a', 2)).toBe(true);
    });

    test('a bar per period spans its period exactly, the one still running marked', () => {
        const { barRects } = require('../chart/marks') as typeof import('../chart/marks');
        const H = 3_600_000;
        const r = barRects({ t: [0, H, 3 * H], v: [5, 7, 2], ends: [H, 2 * H, 4 * H] }, 0, 3.5 * H, 3.2 * H, 800);
        expect(r).toEqual([[0, H, 5, 0, 0], [H, 2 * H, 7, 0, 0], [3 * H, 4 * H, 2, 1, 0]]);
        // (A period that ends before the range starts is left out.)
        expect(barRects({ t: [0, H], v: [1, 2], ends: [H, 2 * H] }, H, 2 * H, Infinity, 800)).toEqual([[H, 2 * H, 2, 0, 0]]);
    });

    test('a bar centred on its point ends where the values are held to, unless live', () => {
        const { barRects } = require('../chart/marks') as typeof import('../chart/marks');
        const H = 3_600_000;
        // (Points every hour over a day, held to 20:10, say when their read was made, the range ending at midnight.)
        const t = Array.from({ length: 21 }, (_, k) => k * H);
        const d = { t, v: t.map((_, k) => k) };
        const r = barRects(d, 0, 24 * H, 20.17 * H, 800, 20.17 * H);
        const last = r[r.length - 1];
        expect(last[0]).toBeLessThan(20 * H);
        expect(last[1]).toBe(20.17 * H);
        // (The others whole, centred on their point.)
        expect(r[0][1] - 0).toBeCloseTo(0 - r[0][0]);
        // (Each with its point's time, where its limits are read: barSeries, readings.)
        expect(r.map((x) => x[5])).toEqual(t);
        // Live: drawn whole as the clock moves on.
        const live = barRects(d, 0, 24 * H, 20.17 * H, 800, 20.17 * H, 20.17 * H, true);
        expect(live[live.length - 1][1]).toBeGreaterThan(20.17 * H);
    });

    test('a fixed range in the past: its edge bars are cut by the view, left and right alike, none still running', () => {
        const { barRects } = require('../chart/marks') as typeof import('../chart/marks');
        const H = 3_600_000;
        const d = { t: [5 * H, 6 * H, 7 * H, 8 * H, 9 * H], v: [1, 2, 3, 4, 5], ends: [6 * H, 7 * H, 8 * H, 9 * H, 10 * H] };
        // View 05:20 to 09:20, the clock at 23:00.
        const r = barRects(d, 5.33 * H, 9.33 * H, 9.33 * H, 800, Infinity, 23 * H);
        expect(r.map((x) => [x[3], x[4]])).toEqual([[0, 1], [0, 0], [0, 0], [0, 0], [0, 2]]);
        // Live, the view ending now (09:20): the last bar is still filling, not cut.
        const live = barRects(d, 5.33 * H, 9.33 * H, 9.33 * H, 800, Infinity, 9.33 * H, true);
        expect(live.map((x) => [x[3], x[4]])).toEqual([[0, 1], [0, 0], [0, 0], [0, 0], [1, 0]]);
    });

    test('a bar beyond the plot gets a cap with its value, "so far" while it fills', () => {
        const { barOverflows } = require('../chart/bars') as typeof import('../chart/bars');
        const { capText } = require('../chart/barSeries') as typeof import('../chart/barSeries');
        const H = 3_600_000;
        const rects: Array<[number, number, number, number, number]> = [[0, H, 7000, 0, 0], [H, 2 * H, 102138.9, 1, 0], [2 * H, 3 * H, -5, 0, 0]];
        expect(barOverflows(rects, 0, 8000)).toEqual([[H, 2 * H, 102138.9, 1, 1], [2 * H, 3 * H, -5, 0, -1]]);
        expect(barOverflows(rects, -10, 200000)).toEqual([]);
        expect(capText(102138.9, 1, true, '#,##0.0')).toBe('▲ 102,138.9 so far');
        expect(capText(-5, -1, false, '0', 'kg')).toBe('▼ -5 kg');
    });

    test('the cap is drawn over the lines, the bars under them', () => {
        const H = 3_600_000;
        const bars: PenData = { mode: 'raw', t: [0, H], v: [10, 500], ends: [H, 2 * H] };
        const line: PenData = { mode: 'raw', t: [0, H, 2 * H], v: [1, 2, 3] };
        const pens: RenderPen[] = [
            { id: 'b', name: 'B', unit: 'kg', color: '#2a78d6', dash: 'solid', line: 'linear', visible: true, discrete: false, data: bars, style: 'bar' },
            { id: 'l', name: 'L', unit: 'bar', color: '#e8590c', dash: 'solid', line: 'linear', visible: true, discrete: false, data: line }
        ];
        // The bar still filling (500) is left out of the axis: it reaches beyond the plot.
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto' as const, visible: true, discrete: false, data: p.data,
            bars: p.style ? { now: 1.5 * H } : undefined })), 0, 1.5 * H, false, {});
        const g = geometry(900, 500, layout);
        const option = buildOption({ pens, layout, geometry: g, start: 0, end: 1.5 * H, until: 1.5 * H, now: 1.5 * H, live: true, tz: 'UTC',
            markers: 'auto', band: false, notes: [], alarms: [] });
        const series = option.series as any[];
        const z = (id: string) => series.find((x) => x.id === id)?.z;
        expect(z('pen:b')).toBeLessThan(z('pen:l'));
        expect(z('barcap:b')).toBeGreaterThan(z('pen:l'));
        expect(series.find((x) => x.id === 'barcap:b').data).toEqual([[H, 2 * H, 500, 1, 1]]);
    });

    test('a bar\'s period in the same words for every bar', () => {
        const { barPeriodWords } = require('../chart/bars') as typeof import('../chart/bars');
        const H = 3_600_000;
        const t = Date.UTC(2026, 10, 27, 4);
        const tz = 'Europe/Brussels';
        const now = Date.UTC(2026, 10, 27, 22, 20);
        expect(barPeriodWords(t, t + H, now, tz)).toBe('Fri 27 Nov 05:00 to 06:00');
        expect(barPeriodWords(Date.UTC(2026, 10, 27, 22), Date.UTC(2026, 10, 27, 23), now, tz)).toBe('Fri 27 Nov 23:00 to now');
        expect(barPeriodWords(Date.UTC(2026, 10, 26, 22), Date.UTC(2026, 10, 26, 23), now, tz)).toBe('Thu 26 Nov 23:00 to 00:00');
        // Whole days by their dates.
        const day = Date.UTC(2026, 10, 25, 23);
        expect(barPeriodWords(day, day + 24 * H, now, tz)).toBe('Thu 26 Nov');
        expect(barPeriodWords(day - 48 * H, day + 24 * H, now, tz)).toBe('Tue 24 Nov to Thu 26 Nov');
        expect(barPeriodWords(day + 24 * H, day + 48 * H, now, tz)).toBe('Fri 27 Nov to now');
        // Another year than the chart's says so.
        expect(barPeriodWords(Date.UTC(2025, 11, 31, 10), Date.UTC(2025, 11, 31, 11), now, tz, now)).toBe('Wed 31 Dec 2025 11:00 to 12:00');
    });

    test('the pen setting is kept with the chart and in the link, nonsense left out', () => {
        const { barSpecOf } = require('../chart/state') as typeof import('../chart/state');
        expect(barSpecOf({ every: 1, unit: 'hour', value: 'sum' })).toEqual({ every: 1, unit: 'hour', value: 'sum' });
        expect(barSpecOf({ every: 15, unit: 'minute', value: 'median' })).toEqual({ every: 15, unit: 'minute', value: 'median' });
        expect(barSpecOf({ every: 1, unit: 'fortnight', value: 'sum' })).toBeUndefined();
        expect(barSpecOf({ every: 0, unit: 'day', value: 'sum' })).toBeUndefined();
        const s = normalizeState({ pens: [{ id: 'p1', kind: 'tag', path: '[default]A', color: '#2a78d6', style: 'bar',
            bars: { every: 1, unit: 'day', value: 'avg' } }], start: 0, end: 1 }, 0);
        expect(s.pens[0].bars).toEqual({ every: 1, unit: 'day', value: 'avg' });
    });
});

describe('words for bars per period', () => {
    const { barQualifier, periodWords, barValueWord } = require('../chart/bars') as typeof import('../chart/bars');
    test('what a bar holds, in full and short', () => {
        expect(barQualifier({ every: 1, unit: 'hour', value: 'sum' })).toBe('sum per hour');
        expect(barQualifier({ every: 15, unit: 'minute', value: 'avg' })).toBe('average per 15 minutes');
        expect(barQualifier({ every: 8, unit: 'hour', value: 'count' })).toBe('count per 8 hours');
        expect(barQualifier({ every: 1, unit: 'hour', value: 'sum' }, true)).toBe('sum/h');
        expect(barQualifier({ every: 15, unit: 'minute', value: 'avg' }, true)).toBe('avg/15 min');
        expect(periodWords({ every: 1, unit: 'day' })).toBe('day');
        expect(barValueWord('max')).toBe('max');
    });
});

describe('bars on their axis and in the trace', () => {
    const { barUnit, barTraceWord, isRate } = require('../chart/bars') as typeof import('../chart/bars');
    const H = 3_600_000;
    // Hourly bars from 08:00 (as hours from 0): 08, 09, 10 finished, 11 still running at 11:30.
    const data: PenData = { mode: 'raw', t: [8 * H, 9 * H, 10 * H, 11 * H], v: [120, 121, 122, 400], ends: [9 * H, 10 * H, 11 * H, 12 * H] };
    const pen = (bars?: { now: number }): AxisPen => ({ id: 'a', unit: 'kg', side: 'auto' as const, visible: true, discrete: false, data, bars });

    test('a plot with bars keeps zero on its axis', () => {
        const line = layoutAxes([pen()], 8 * H, 11.5 * H, false, {}).axes[0];
        expect(line.min).toBeGreaterThanOrEqual(100);
        const bars = layoutAxes([pen({ now: 11.5 * H })], 8 * H, 11.5 * H, false, {}).axes[0];
        expect(bars.min).toBe(0);
        expect(bars.max).toBeGreaterThanOrEqual(122);
    });

    test('the bar still filling is left out of the range while finished bars are in view', () => {
        const bars = layoutAxes([pen({ now: 11.5 * H })], 8 * H, 11.5 * H, false, {}).axes[0];
        expect(bars.max).toBeLessThan(400);
        // Only the running bar in view: it sizes the axis.
        const alone = layoutAxes([pen({ now: 11.5 * H })], 11.1 * H, 11.5 * H, false, {}).axes[0];
        expect(alone.max).toBeGreaterThanOrEqual(400);
        // A finished bar cut by the view's start still counts.
        const cut = layoutAxes([pen({ now: 11.5 * H })], 10.5 * H, 11.5 * H, false, {}).axes[0];
        expect(cut.max).toBeGreaterThanOrEqual(122);
        expect(cut.max).toBeLessThan(400);
    });

    test('a rate added up has no unit and says it is a sum of stored values', () => {
        expect(isRate('m³/h')).toBe(true);
        expect(isRate('kg/min')).toBe(true);
        expect(isRate('l/s')).toBe(true);
        expect(isRate('units per hour')).toBe(true);
        expect(isRate('kg')).toBe(false);
        expect(isRate('m/s²')).toBe(false);
        expect(isRate('')).toBe(false);
        expect(barUnit('m³/h', 'sum')).toBe('');
        expect(barUnit('m³/h', 'avg')).toBe('m³/h');
        expect(barUnit('kg', 'sum')).toBe('kg');
        expect(barUnit('kg', 'count')).toBe('');
        expect(barTraceWord('sum', 'm³/h')).toBe('sum of stored values');
        expect(barTraceWord('sum', 'kg')).toBe('sum of');
        expect(barTraceWord('avg', 'm³/h')).toBe('avg of');
    });

});

describe('review round 3: bars of a rate, and caps clear of the trace and note flags', () => {
    const bars = require('../chart/bars') as typeof import('../chart/bars');
    const H = 3_600_000;

    test('a period picked: each bar is the average, for a rate too', () => {
        expect(bars.startBars('hour')).toEqual({ every: 1, unit: 'hour', value: 'avg' });
        expect(bars.startBars('minute', 15)).toEqual({ every: 15, unit: 'minute', value: 'avg' });
    });

    test('for a rate the average comes first and the sum is called the sum of stored values; other pens keep the list', () => {
        const rate = bars.barValueChoices('m³/h');
        expect(rate[0]).toEqual({ value: 'avg', label: 'the average (for a rate)' });
        expect(rate.find((c) => c.value === 'sum')!.label).toBe('the sum of stored values');
        expect(rate.map((c) => c.value).sort()).toEqual(['avg', 'count', 'max', 'median', 'min', 'sum']);
        expect(bars.barValueChoices('kg').map((c) => c.label)).toEqual(['the sum', 'the average', 'the median', 'the minimum', 'the maximum', 'the count']);
    });

    test('the editor says why a rate\'s bars are its average, and what its sum is not', () => {
        const sum = bars.barsHelp({ every: 1, unit: 'hour', value: 'sum' }, 'm³/h', 'Europe/Brussels');
        expect(sum).toContain('m³/h is a rate');
        expect(sum).toContain('grows with how often they were stored');
        expect(sum).toContain('it is no total');
        expect(bars.barsHelp({ every: 1, unit: 'hour', value: 'avg' }, 'm³/h', 'UTC')).toContain('For a rate such as m³/h each bar is the average');
        expect(bars.barsHelp({ every: 1, unit: 'hour', value: 'sum' }, 'kg', 'UTC')).toContain('right for amounts logged per event');
        expect(bars.barsHelp({ every: 1, unit: 'hour', value: 'avg' }, 'kg', 'UTC')).toBe('Bars start on the hour in UTC.');
        expect(bars.barsHelp(undefined, 'kg', 'UTC')).toContain('Pick a period');
    });

    const capped = (notes: any[]) => {
        const data: PenData = { mode: 'raw', t: [0, H, 2 * H], v: [10, 12, 500], ends: [H, 2 * H, 3 * H] };
        const pens: RenderPen[] = [{ id: 'b', name: 'B', unit: 'kg', color: '#2a78d6', dash: 'solid', line: 'linear', visible: true, discrete: false,
            data, style: 'bar' }];
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto' as const, visible: true, discrete: false, data: p.data,
            bars: { now: 2.5 * H } })), 0, 2.6 * H, false, {});
        const g = geometry(900, 500, layout);
        const option = buildOption({ pens, layout, geometry: g, start: 0, end: 2.6 * H, until: 2.5 * H, now: 2.5 * H, live: true, tz: 'UTC',
            markers: 'auto', band: false, notes, alarms: [] });
        const cap = (option.series as any[]).find((x) => x.id === 'barcap:b');
        const cs = { x: g.plots[0].left, y: g.plots[0].top, width: g.plots[0].width, height: g.plots[0].height };
        const api = { value: (i: number) => cap.data[0][i], coord: ([t]: [number]) => [cs.x + (t / (2.6 * H)) * cs.width, 0] };
        const drawn = cap.renderItem({ coordSys: cs }, api);
        const label = drawn.children.find((c: any) => c.type === 'text');
        return { top: label.y - cs.y, cs, x: label.x };
    };

    test('a cap\'s label sits below a note flag it would cover, and at the top without one', () => {
        expect(capped([]).top).toBe(bars.CAP_LABEL_GAP);
        // (A note at 02:10, under the running bar's label.)
        const flagged = capped([{ id: 'n', t: 2.2 * H, text: 'x' }]);
        expect(flagged.top).toBeGreaterThanOrEqual(LIMIT_FLAG_ROOM);
        // (A note far from it changes nothing.)
        expect(capped([{ id: 'n', t: 0.1 * H, text: 'x' }]).top).toBe(bars.CAP_LABEL_GAP);
        // (A period from 01:00 on: its title beside the flag runs under the label.)
        expect(capped([{ id: 'n', t: 1 * H, t2: 2.6 * H, text: 'Batch' }]).top).toBeGreaterThanOrEqual(LIMIT_FLAG_ROOM);
    });

    test('the trace\'s box of a bar beyond the plot is wanted past its cap\'s label, wherever that sits', () => {
        const box = 30;
        const y = bars.capTraceY(100, 400, true, box);
        expect(y - box / 2).toBeGreaterThanOrEqual(100 + bars.capLabelInset(true) + bars.CAP_LABEL_H);
        const below = bars.capTraceY(100, 400, false, box);
        expect(below + box / 2).toBeLessThanOrEqual(500 - bars.CAP_LABEL_GAP - bars.CAP_LABEL_H);
    });
});
