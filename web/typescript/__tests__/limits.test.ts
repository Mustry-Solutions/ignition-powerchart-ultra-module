import * as echarts from 'echarts';
import { layoutAxes } from '../chart/axes';
import { parseBoundPens } from '../chart/boundPens';
import { geometry } from '../chart/layout';
import {
    boundLimitsOf, LIMIT_INK, limitBands, limitBreach, limitOrderProblem, limitPieces, limitsInView, limitsOf, parseLimitInput,
    resolveLimits
} from '../chart/limits';
import { buildOption, RenderPen } from '../chart/options';
import { normalizeState } from '../chart/state';
import { compact, decodeState, encodeState } from '../chart/urlState';

const tag = { levels: { hi: { value: 80, from: 'alarm High level' }, hihi: { value: 87, from: 'alarm High high' },
    lo: { value: 42, from: 'alarm Low level' } }, eng: { low: 0, high: 100 } };

describe('pen limits', () => {
    test('a tag pen shows none until they are switched on, then the tag\'s', () => {
        expect(resolveLimits(undefined, tag)).toBeNull();
        const r = resolveLimits({}, tag)!;
        expect(r.levels.map((l) => [l.level, l.value, l.typed])).toEqual([['hihi', 87, false], ['hi', 80, false], ['lo', 42, false]]);
        expect(r.levels[1].from).toBe('alarm High level');
        expect(r.draw).toBe('line');
        expect(r.outside).toBe(true);
    });

    test('a typed value wins over the tag\'s, null switches a level off, and the engineering range gives HiHi and LoLo', () => {
        const r = resolveLimits({ hi: 75, lo: null, eng: true, draw: 'both', plain: true }, tag)!;
        expect(r.levels.map((l) => [l.level, l.value, l.typed, l.from])).toEqual([
            ['hihi', 100, false, 'engineering high'], ['hi', 75, true, undefined], ['lolo', 0, false, 'engineering low']]);
        expect(r.draw).toBe('both');
        expect(r.outside).toBe(false);
    });

    test('a bound pen shows its binding\'s limits until the chart switches them off', () => {
        const src = boundLimitsOf({ HiHi: 7.4, high: '7.3', LL: 6.8, 'low': 6.9, draw: 'band', other: 1 })!;
        expect(src.levels).toEqual({ hihi: { value: 7.4, from: 'the binding' }, hi: { value: 7.3, from: 'the binding' },
            lolo: { value: 6.8, from: 'the binding' }, lo: { value: 6.9, from: 'the binding' } });
        expect(resolveLimits(undefined, src, true)!.draw).toBe('band');
        expect(resolveLimits({ off: true }, src, true)).toBeNull();
        expect(boundLimitsOf({ hi: 'x' })).toBeUndefined();
        expect(boundLimitsOf([1, 2])).toBeUndefined();
    });

    test('a value beyond a limit is beyond the outermost one it passes; on the limit is inside', () => {
        const levels = resolveLimits({ lolo: 30 }, tag)!.levels;
        expect(limitBreach(81, levels)?.level).toBe('hi');
        expect(limitBreach(90, levels)?.level).toBe('hihi');
        expect(limitBreach(80, levels)).toBeNull();
        expect(limitBreach(60, levels)).toBeNull();
        expect(limitBreach(40, levels)?.level).toBe('lo');
        expect(limitBreach(10, levels)?.level).toBe('lolo');
        expect(limitBreach(NaN, levels)).toBeNull();
    });

    test('visual map pieces colour each stretch beyond a limit up to the next one out', () => {
        const levels = resolveLimits({ lolo: 30 }, tag)!.levels;
        expect(limitPieces(levels)).toEqual([
            { lte: 30, color: LIMIT_INK.lolo }, { gt: 30, lte: 42, color: LIMIT_INK.lo },
            { gt: 80, lte: 87, color: LIMIT_INK.hi }, { gt: 87, color: LIMIT_INK.hihi }]);
    });

    test('pieces never overlap, also for levels typed out of order', () => {
        // (HiHi below Lo: every value is beyond one or the other.)
        const pieces = limitPieces(resolveLimits({ hihi: 1, hi: null, lolo: null }, tag)!.levels);
        expect(pieces).toEqual([{ lte: 1, color: LIMIT_INK.lo }, { gt: 1, color: LIMIT_INK.hihi }]);
        for (let i = 1; i < pieces.length; i++) expect(pieces[i].gt).toBe(pieces[i - 1].lte);
        // (Hi below Lo, both amber: one piece for every value.)
        expect(limitPieces(resolveLimits({ hi: 1, hihi: null, lolo: null }, tag)!.levels)).toEqual([{ color: LIMIT_INK.hi }]);
    });

    test('with the axis\'s extent every piece has two ends, as ECharts needs to colour a line', () => {
        // (One Hi alone: from it to a span beyond the axis.)
        expect(limitPieces([{ level: 'hi', value: 82, typed: true }], [30, 92])).toEqual([{ gt: 82, lte: 154, color: LIMIT_INK.hi }]);
        expect(limitPieces([{ level: 'lo', value: 42, typed: true }], [30, 92])).toEqual([{ gt: -32, lte: 42, color: LIMIT_INK.lo }]);
    });

    test('bands run from each limit to the next out, the outermost to the edge, clipped to the axis', () => {
        const levels = resolveLimits({}, tag)!.levels;
        expect(limitBands(levels, 20, 85)).toEqual([{ level: 'hi', from: 80, to: 85 }, { level: 'lo', from: 20, to: 42 }]);
        expect(limitBands(levels, 0, 100)).toEqual([{ level: 'hi', from: 80, to: 87 }, { level: 'hihi', from: 87, to: 100 },
            { level: 'lo', from: 0, to: 42 }]);
    });

    test('the order of the levels is checked', () => {
        expect(limitOrderProblem(resolveLimits({}, tag)!.levels)).toBeNull();
        expect(limitOrderProblem(resolveLimits({ hihi: 70 }, tag)!.levels)).toBe('HiHi is below Hi');
        expect(limitOrderProblem(resolveLimits({ lo: 90, hihi: 95 }, tag)!.levels)).toBe('Hi is below Lo');
    });

    test('auto-range takes in limits near the data only', () => {
        expect(limitsInView([80, 87, 1000, -5], 40, 85)).toEqual([80, 87, -5]);
        expect(limitsInView([80, 1000], Infinity, -Infinity)).toEqual([80, 1000]);
        const data = { mode: 'raw', t: [0, 10], v: [40, 70] } as never;
        const pen = (limits?: number[]) => ({ id: 'a', unit: '%', side: 'auto' as const, visible: true, discrete: false, data, limits });
        const plain = layoutAxes([pen()], 0, 10, false, {}).axes[0];
        const withLimits = layoutAxes([pen([80, 1000])], 0, 10, false, {}).axes[0];
        expect(plain.max).toBeLessThan(80);
        expect(withLimits.max).toBeGreaterThanOrEqual(80);
        expect(withLimits.max).toBeLessThan(200);
    });

    test('typed values read with a point or a decimal comma', () => {
        expect(parseLimitInput('82.5')).toBe(82.5);
        expect(parseLimitInput(' 82,5 ')).toBe(82.5);
        expect(parseLimitInput('1,250.5')).toBe(1250.5);
        expect(parseLimitInput('-3e2')).toBe(-300);
        expect(parseLimitInput('')).toBeUndefined();
        expect(parseLimitInput('abc')).toBeUndefined();
    });
});

describe('limits in the chart state and the link', () => {
    const raw = { pens: [
        { id: 'p1', kind: 'tag', path: '[default]Tank/Level', color: '#2a78d6', limits: { hi: 80, lo: null, draw: 'both', eng: true, bogus: 1 } },
        { id: 'p2', kind: 'tag', path: '[default]Tank/Temp', color: '#eb6834', limits: { off: true } },
        { id: 'p3', kind: 'bound', ref: 'lab-ph', color: '#6250d6', limits: { off: true } },
        { id: 'p4', kind: 'tag', path: '[default]Tank/Flow', color: '#1baf7a', limits: 'nonsense' }
    ] };

    test('are read leniently and kept', () => {
        const s = normalizeState(raw, 1000);
        expect(s.pens[0].limits).toEqual({ hi: 80, lo: null, draw: 'both', eng: true });
        // (Off is what a tag pen is without limits; a bound pen keeps it, against its binding's.)
        expect(s.pens[1].limits).toBeUndefined();
        expect(s.pens[2].limits).toEqual({ off: true });
        expect(s.pens[3].limits).toBeUndefined();
    });

    test('go through a link and back', () => {
        const s = normalizeState(raw, 1000);
        expect((compact(s).pens as Array<Record<string, unknown>>)[0].limits).toEqual({ hi: 80, lo: null, draw: 'both', eng: true });
        const back = decodeState(encodeState(s), 1000);
        expect(back.ok && back.state.pens.map((p) => p.limits)).toEqual([{ hi: 80, lo: null, draw: 'both', eng: true }, undefined,
            { off: true }, undefined]);
    });

    test('an old link without limits opens as before', () => {
        const old = `1.${Buffer.from(JSON.stringify({ pens: [{ id: 'p1', kind: 'tag', path: '[default]A', color: '#2a78d6' }], live: true,
            span: 3600000 }), 'utf8').toString('base64url')}`;
        const d = decodeState(old, 5_000_000);
        expect(d.ok && d.state.pens[0].limits).toBeUndefined();
        expect(limitsOf(undefined)).toBeUndefined();
    });

    test('a bound pen passes its limits beside its data', () => {
        const [p] = parseBoundPens([{ id: 'lab-ph', data: [[1, 7]], limits: { lo: 6.9, hi: 7.3, draw: 'both' } }]);
        expect(p.limits).toEqual({ levels: { lo: { value: 6.9, from: 'the binding' }, hi: { value: 7.3, from: 'the binding' } }, draw: 'both' });
        expect(parseBoundPens([{ id: 'x', data: [] }])[0].limits).toBeUndefined();
    });
});

describe('limits on the chart', () => {
    const data = { mode: 'raw', t: [0, 5, 10], v: [50, 85, 60] } as never;
    const build = (pen: Partial<RenderPen>) => {
        const pens: RenderPen[] = [{ id: 'a', name: 'Level', unit: '%', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
            line: 'linear', data, format: '0.0', ...pen }];
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto', visible: true, discrete: false, data: p.data,
            limits: p.limits?.levels.map((l) => l.value) })), 0, 10, false, {});
        const option = buildOption({ pens, layout, geometry: geometry(800, 400, layout), start: 0, end: 10, until: 10, tz: 'UTC',
            markers: 'off', band: true, notes: [], alarms: [] }) as any;
        return { option, axis: layout.axes[0] };
    };

    test('lines: each level a dashed line with its name and value, HiHi heavier; the line coloured beyond them', () => {
        const limits = resolveLimits({}, tag)!;
        const { option } = build({ limits });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        expect(ls.markLine.data.map((m: any) => [m.yAxis, m.lineStyle.color, m.lineStyle.width])).toEqual([
            [87, LIMIT_INK.hihi, 1.5], [80, LIMIT_INK.hi, 1], [42, LIMIT_INK.lo, 1]]);
        expect(ls.markLine.data[0].label.formatter()).toBe('{n|HiHi} 87.0');
        expect(ls.markArea).toBeUndefined();
        const line = option.series.find((s: any) => s.id === 'pen:a');
        // (No colour of its own: the visual map colours it, the pen's colour inside the limits.)
        expect(line.lineStyle.color).toBeUndefined();
        expect(option.visualMap).toEqual([expect.objectContaining({ type: 'piecewise', seriesIndex: option.series.indexOf(line), dimension: 1,
            outOfRange: { color: '#2a78d6' } })]);
    });

    test('band: shading beyond the limits and no lines; plain keeps the pen\'s colour', () => {
        const { option } = build({ limits: resolveLimits({ draw: 'band', plain: true }, tag)! });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        expect(ls.markLine).toBeUndefined();
        expect(ls.markArea.data.length).toBeGreaterThanOrEqual(2);
        expect(option.series.find((s: any) => s.id === 'pen:a').lineStyle.color).toBe('#2a78d6');
        expect(option.visualMap).toBeUndefined();
    });

    test('both, and a limit off the axis says so at its edge', () => {
        const { option, axis } = build({ limits: resolveLimits({ draw: 'both', hihi: 5000 }, tag)! });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        expect(ls.markArea).toBeDefined();
        const edge = ls.markLine.data.find((m: any) => m.lineStyle.opacity === 0);
        expect(edge.yAxis).toBe(axis.max);
        expect(edge.label.formatter()).toBe('{n|HiHi} 5000.0 ↑');
    });

    test('labels too close to each other join into one', () => {
        // (Hi 86 and HiHi 87 lie a few pixels apart on a 400 px chart.)
        const { option } = build({ limits: resolveLimits({ hi: 86 }, tag)! });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        const shown = ls.markLine.data.filter((m: any) => m.label.show);
        expect(shown.map((m: any) => m.label.formatter())).toEqual(['{n|HiHi} 87.0 · {n|Hi} 86.0', '{n|Lo} 42.0']);
    });

    test('bars beyond a limit are drawn in its colour', () => {
        const { option } = build({ style: 'bar', limits: resolveLimits({}, tag)! });
        expect(option.series.some((s: any) => s.id === 'limits:a')).toBe(true);
    });
});

describe('ECharts draws every case', () => {
    const four = { levels: { hi: { value: 82, from: 'a' }, hihi: { value: 88, from: 'a' }, lo: { value: 42, from: 'a' },
        lolo: { value: 36, from: 'a' } } };
    // (Levels out of order, a single level, and a level for every value: ECharts throws on a visual
    // map whose pieces overlap or have no bounded piece.)
    const cases: Array<[string, Record<string, unknown>]> = [
        ['four', {}], ['band', { draw: 'band' }], ['Hi below everything', { draw: 'band', hi: 1, hihi: null }],
        ['both', { draw: 'both', hi: 1, hihi: null }], ['plain', { hi: 1, hihi: null, plain: true }],
        ['HiHi below Lo', { hihi: 1, hi: null }], ['all beyond', { hi: 1, hihi: null, lolo: null }],
        ['one Hi', { hihi: null, lo: null, lolo: null }], ['one Lo', { hihi: null, hi: null, lolo: null, draw: 'both' }]
    ];
    test.each(cases)('%s', (_name, own) => {
        const t: number[] = [];
        const v: number[] = [];
        for (let i = 0; i < 200; i++) {
            t.push(i * 1000);
            v.push(62 + 26 * Math.sin(i / 20));
        }
        const pens: RenderPen[] = [{ id: 'a', name: 'L', unit: '%', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
            line: 'linear', data: { mode: 'raw', t, v } as never, limits: resolveLimits(limitsOf(own), four)! }];
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto', visible: true, discrete: false, data: p.data,
            limits: p.limits?.levels.map((l) => l.value) })), 0, 199000, false, {});
        const option = buildOption({ pens, layout, geometry: geometry(800, 400, layout), start: 0, end: 199000, until: 199000, tz: 'UTC',
            markers: 'off', band: true, notes: [], alarms: [] });
        const chart = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 800, height: 400 });
        try {
            chart.setOption(option as never, { notMerge: true });
            expect(chart.renderToSVGString()).toContain('<svg');
        } finally {
            chart.dispose();
        }
    });
});
