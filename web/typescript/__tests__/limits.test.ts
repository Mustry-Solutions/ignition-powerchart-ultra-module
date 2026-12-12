import { barStrength, PROVISIONAL_OPACITY } from '../chart/draw';
import * as echarts from 'echarts';
import { layoutAxes, niceRange } from '../chart/axes';
import { parseBoundPens } from '../chart/boundPens';
import { geometry } from '../chart/layout';
import {
    boundLimitsOf, breachWords, checkLimitChange, conflictMarks, EXCURSION_STITCH, inheritsLevels, LIMIT_DASH, markCurrent,
    conflictWords, coversPast, formatLimit, readLimitInput, LIMIT_EXCURSION_FILL, LIMIT_FLAG_ROOM, LIMIT_INK, limitBands, limitBreach, limitExcursions as excursionsOf,
    limitConflicts, limitPieces, limitsApply, MAX_TIME_PIECES, limitsInView, limitsOf, limitValue,
    resolveLimits, typedConflicts
} from '../chart/limits';
import { buildOption, RenderPen } from '../chart/options';
import { normalizeState, Note } from '../chart/state';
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
        // (A value on a limit is inside it: below a low limit is lt, above a high one gt.)
        expect(limitPieces(levels)).toEqual([
            { lt: 30, color: LIMIT_INK.lolo }, { gte: 30, lt: 42, color: LIMIT_INK.lo },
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
        expect(limitPieces([{ level: 'lo', value: 42, typed: true }], [30, 92])).toEqual([{ gt: -32, lt: 42, color: LIMIT_INK.lo }]);
    });

    test('bands run from each limit to the next out, the outermost to the edge, clipped to the axis', () => {
        const levels = resolveLimits({}, tag)!.levels;
        expect(limitBands(levels, 20, 85)).toEqual([{ level: 'hi', from: 80, to: 85 }, { level: 'lo', from: 20, to: 42 }]);
        expect(limitBands(levels, 0, 100)).toEqual([{ level: 'hi', from: 80, to: 87 }, { level: 'hihi', from: 87, to: 100 },
            { level: 'lo', from: 0, to: 42 }]);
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
        expect(readLimitInput('82.5').value).toBe(82.5);
        expect(readLimitInput(' 82,5 ').value).toBe(82.5);
        expect(readLimitInput('1,250.5').value).toBe(1250.5);
        expect(readLimitInput('-3e2').value).toBe(-300);
        expect(readLimitInput('').value).toBeUndefined();
        expect(readLimitInput('abc').value).toBeUndefined();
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

    const labelsOf = (option: any) => option.series.find((s: any) => s.id === 'limitlabels:a').pcuLimits.labels.map((l: any) => l.text);

    test('lines: each level a dashed line with its name and value, HiHi heavier and dash-dotted; the line coloured beyond them', () => {
        const limits = resolveLimits({}, tag)!;
        const { option } = build({ limits });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        expect(ls.pcuLimits).toEqual({ lines: [87, 80, 42], bands: 0 });
        expect(labelsOf(option)).toEqual(['{n|HiHi} 87.0 %', '{n|Hi} 80.0 %', '{n|Lo} 42.0 %']);
        const chart = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 800, height: 400 });
        try {
            chart.setOption(option, { notMerge: true });
            // (A width of 1 is not written out.)
            const dashed = [...chart.renderToSVGString().matchAll(/<path[^>]*stroke-dasharray[^>]*>/g)]
                .map((m) => [/stroke="([^"]+)"/.exec(m[0])![1], /stroke-width="([\d.]+)"/.exec(m[0])?.[1] ?? '1']);
            expect(dashed).toEqual(expect.arrayContaining([[LIMIT_INK.hihi, '2'], [LIMIT_INK.hi, '1']]));
            // (HiHi dash-dotted, Hi a plain fine dash.)
            const dashOf = (ink: string) => [...chart.renderToSVGString().matchAll(/<path[^>]*stroke-dasharray="([^"]+)"[^>]*>/g)]
                .find((m) => m[0].includes(`stroke="${ink}"`))![1].split(/[ ,]+/).map(Number);
            expect(dashOf(LIMIT_INK.hihi)).toEqual(LIMIT_DASH.outer);
            expect(dashOf(LIMIT_INK.hi)).toEqual(LIMIT_DASH.inner);
        } finally {
            chart.dispose();
        }
        const line = option.series.find((s: any) => s.id === 'pen:a');
        // (No colour of its own: the visual map colours it, the pen's colour inside the limits.)
        expect(line.lineStyle.color).toBeUndefined();
        expect(option.visualMap).toEqual([expect.objectContaining({ type: 'piecewise', seriesIndex: option.series.indexOf(line), dimension: 1,
            outOfRange: { color: '#2a78d6' } })]);
        // (Provisional slices, which may yet be bad: the limits drawn, the line in its own colour, no excursion.)
        const quick = build({ data: { ...(data as object), provisional: true } as never, limits: resolveLimits({ draw: 'line' }, tag)! }).option;
        expect(quick.series.find((s: any) => s.id === 'limits:a').pcuLimits.lines.length).toBeGreaterThan(0);
        expect(quick.visualMap).toBeUndefined();
        expect(quick.series.find((s: any) => s.id === 'pen:a').lineStyle.color).toBeDefined();
        expect(quick.series.some((s: any) => /^excursion/.test(String(s.id)))).toBe(false);
    });

    test('a limit that follows a pen colours the line by its times, up to MAX_TIME_PIECES pieces; past them the excursions only', () => {
        const stepped = (n: number) => {
            // (A line across a level that steps every point: one piece per crossing.)
            const t = Array.from({ length: n }, (_, i) => i * 10 / n);
            const v = t.map((_, i) => (i % 2 ? 90 : 10));
            const steps = t.map((x): [number, number] => [x, 50]);
            const limits = { levels: [{ level: 'hi' as const, value: 50, typed: false, pen: 'p2', penName: 'Setpoint', steps }], draw: 'line' as const, outside: true };
            return build({ data: { mode: 'raw', t, v } as never, limits }).option;
        };
        const few = stepped(40);
        expect(few.visualMap).toEqual([expect.objectContaining({ dimension: 0 })]);
        expect(few.visualMap[0].pieces.length).toBeLessThanOrEqual(MAX_TIME_PIECES);
        const many = stepped(MAX_TIME_PIECES * 3);
        expect(many.visualMap).toBeUndefined();
        expect(many.series.find((s: any) => s.id === 'pen:a').lineStyle.color).toBe('#2a78d6');
        expect(many.series.some((s: any) => /^excursion/.test(String(s.id)))).toBe(true);
    });

    test('band: shading beyond the limits and no lines; plain keeps the pen\'s colour', () => {
        const { option } = build({ limits: resolveLimits({ draw: 'band', plain: true }, tag)! });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        expect(ls.pcuLimits.lines).toEqual([]);
        expect(ls.pcuLimits.bands).toBeGreaterThanOrEqual(2);
        expect(labelsOf(option)).toEqual([]);
        expect(option.series.find((s: any) => s.id === 'pen:a').lineStyle.color).toBe('#2a78d6');
        expect(option.visualMap).toBeUndefined();
    });

    test('both, and a limit off the axis says so at its edge', () => {
        const { option } = build({ limits: resolveLimits({ draw: 'both', hihi: 5000 }, tag)! });
        const ls = option.series.find((s: any) => s.id === 'limits:a');
        expect(ls.pcuLimits.bands).toBeGreaterThan(0);
        expect(ls.pcuLimits.lines).not.toContain(5000);
        const edge = option.series.find((s: any) => s.id === 'limitlabels:a').pcuLimits.labels.find((l: any) => l.text === '{n|HiHi} 5000.0 % ↑');
        expect(edge.top).toBeLessThan(5);
    });

    test('labels too close to each other join into one', () => {
        // (Hi 86 and HiHi 87 lie a few pixels apart on a 400 px chart.)
        const { option } = build({ limits: resolveLimits({ hi: 86 }, tag)! });
        expect(labelsOf(option)).toEqual(['{n|HiHi} 87.0 % · {n|Hi} 86.0 %', '{n|Lo} 42.0 %']);
    });

    test('bars beyond a limit are drawn in its colour', () => {
        const { option } = build({ style: 'bar', limits: resolveLimits({}, tag)! });
        expect(option.series.some((s: any) => s.id === 'limits:a')).toBe(true);
    });

    test('bars of provisional slices are lighter, in the pen\'s colour beyond a limit, with no value written past the axis', () => {
        // (One bar of 85, above Hi 82, on an axis set to 0 to 50: past its top.)
        const bar = (provisional: boolean) => {
            const pens: RenderPen[] = [{ id: 'a', name: 'Level', unit: '%', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
                line: 'linear', format: '0.0', style: 'bar', limits: resolveLimits({}, tag)!,
                data: { mode: 'agg', t: [0, 5], v: [85, 85], ...(provisional ? { provisional: true } : {}) } as never }];
            const layout = layoutAxes([{ id: 'a', unit: '%', side: 'auto', visible: true, discrete: false, data: pens[0].data }], 0, 10, false,
                { '%': { min: 0, max: 50 } } as never);
            const option = buildOption({ pens, layout, geometry: geometry(800, 400, layout), start: 0, end: 10, until: 10, tz: 'UTC',
                markers: 'off', band: true, notes: [], alarms: [] }) as any;
            const s = option.series.find((x: any) => x.id === 'pen:a');
            const values = [0, 5, 85, 0, 0];
            const item = s.renderItem({ coordSys: { x: 0, y: 0, width: 800, height: 400 } },
                { value: (i: number) => values[i], coord: ([x, y]: number[]) => [x * 80, 400 - y * 4] });
            return { fill: String(item.style.fill), caps: option.series.some((x: any) => String(x.id).startsWith('barcap:')), flag: s.pcuProvisional };
        };
        const settled = bar(false);
        const quick = bar(true);
        expect(settled.fill).not.toContain('42, 120, 214');
        expect(quick.fill).toMatch(/42, ?120, ?214|2a78d6/i);
        expect(settled.caps).toBe(true);
        expect(quick.caps).toBe(false);
        // (Said for checks from outside, as a line's is, and lighter by the same rule as the line.)
        expect(quick.flag).toBe(true);
        expect(settled.flag).toBeUndefined();
        expect(barStrength(false, true)).toBeCloseTo(0.85 * PROVISIONAL_OPACITY);
        expect(barStrength(true, true)).toBeCloseTo(0.4 * PROVISIONAL_OPACITY);
        expect(barStrength(false, false)).toBe(0.85);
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

describe('review: limits are judged alike everywhere', () => {
    const at = (pieces: ReturnType<typeof limitPieces>, v: number): string | undefined =>
        pieces.find((p) => (p.gt === undefined || v > p.gt) && (p.gte === undefined || v >= p.gte)
            && (p.lt === undefined || v < p.lt) && (p.lte === undefined || v <= p.lte))?.color;

    test('a value on a limit is inside it, for the points as for the trace: Lo 42 and a point at 42', () => {
        const levels = [{ level: 'lo' as const, value: 42, typed: true }];
        expect(limitBreach(42, levels)).toBeNull();
        expect(at(limitPieces(levels, [30, 92]), 42)).toBeUndefined();
        expect(at(limitPieces(levels, [30, 92]), 41.9)).toBe(LIMIT_INK.lo);
    });

    test('tied levels: the outer one wins, in the trace, the colours and the bands', () => {
        const levels = resolveLimits({ hi: 42, hihi: 42, lo: 10, lolo: 10 }, undefined)!.levels;
        expect(limitBreach(43, levels)?.level).toBe('hihi');
        expect(limitBreach(9, levels)?.level).toBe('lolo');
        expect(at(limitPieces(levels), 43)).toBe(LIMIT_INK.hihi);
        expect(at(limitPieces(levels), 9)).toBe(LIMIT_INK.lolo);
        expect(limitBands(levels, 0, 50)).toEqual([{ level: 'hihi', from: 42, to: 50 }, { level: 'lolo', from: 0, to: 10 }]);
    });

    test.each([
        ['four', { hihi: 88, hi: 82, lo: 42, lolo: 36 }], ['out of order', { hihi: 40, hi: 82, lo: 45, lolo: 90 }],
        ['ties', { hihi: 82, hi: 82, lo: 36, lolo: 36 }], ['Hi on Lo', { hi: 50, lo: 50, hihi: null, lolo: null }]
    ])('the colour of every value is the colour of the limit the trace names (%s)', (_n, own) => {
        const levels = resolveLimits(own as never, undefined)!.levels;
        for (const extent of [undefined, [0, 100] as [number, number]]) {
            const pieces = limitPieces(levels, extent);
            for (let v = 0; v <= 100; v += 0.5) {
                const over = limitBreach(v, levels);
                expect([v, at(pieces, v)]).toEqual([v, over ? LIMIT_INK[over.level] : undefined]);
            }
        }
    });
});

describe('review: limits that cannot break the axis', () => {
    test('a limit is a number of sensible size from every source', () => {
        for (const bad of [5e-324, 1e-300, 1e308, -1e308, NaN, Infinity]) {
            expect(limitValue(bad)).toBeUndefined();
            expect(readLimitInput(String(bad)).value).toBeUndefined();
            expect(limitsOf({ hi: bad })).toEqual({});
            expect(boundLimitsOf({ hi: bad })).toBeUndefined();
            // (A tag's, as the gateway sends it.)
            expect(resolveLimits({}, { levels: { hi: { value: bad, from: 'alarm' } }, eng: { low: -bad, high: bad } })!.levels).toEqual([]);
            expect(resolveLimits({ eng: true }, { levels: {}, eng: { low: -bad, high: bad } })!.levels).toEqual([]);
        }
        for (const ok of [0, 82, -1e15, 1e-12, 2147483647]) expect(limitValue(ok)).toBe(ok);
    });

    test('axis bounds are finite and distinct for any values', () => {
        for (const [lo, hi] of [[5e-324, 5e-324], [0, 0], [-1e308, 1e308], [1e308, 1e308], [1e15, 1e15 + 0.125], [-0, 0],
            [Number.MAX_VALUE, Number.MAX_VALUE], [-5e-324, 5e-324]]) {
            const [a, b] = niceRange(lo, hi);
            expect([lo, hi, Number.isFinite(a) && Number.isFinite(b) && b > a]).toEqual([lo, hi, true]);
            // (Distinct enough for ECharts to put ticks between them.)
            expect((b - a) / Math.max(Math.abs(a), Math.abs(b), 1e-300)).toBeGreaterThan(1e-9);
        }
    });

    test('ECharts draws a chart with no data and one tiny or huge limit', () => {
        for (const v of [5e-324, 1e-9, 1e15]) {
            const pens: RenderPen[] = [{ id: 'a', name: 'L', unit: '%', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
                line: 'linear', data: { mode: 'raw', t: [], v: [] } as never, limits: resolveLimits({ hi: v }, undefined)! }];
            const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto', visible: true, discrete: false, data: p.data,
                limits: p.limits?.levels.map((l) => l.value) })), 0, 1000, false, {});
            const option = buildOption({ pens, layout, geometry: geometry(800, 400, layout), start: 0, end: 1000, until: 1000, tz: 'UTC',
                markers: 'off', band: true, notes: [], alarms: [] });
            const chart = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 800, height: 400 });
            try {
                chart.setOption(option as never, { notMerge: true });
                expect(chart.renderToSVGString()).toContain('<svg');
            } finally {
                chart.dispose();
            }
        }
    });
});

describe('review: what limits apply to and when they are read', () => {
    test('bars of a count or a sum per period are in other units: the pen\'s limits do not apply to them', () => {
        expect(limitsApply('bar', { value: 'count' })).toBe(false);
        expect(limitsApply('bar', { value: 'sum' })).toBe(false);
        expect(limitsApply('bar', { value: 'avg' })).toBe(true);
        expect(limitsApply('bar', undefined)).toBe(true);
        expect(limitsApply('line', { value: 'count' })).toBe(true);
    });

    test('a pen follows its tag only with a level that takes the tag\'s value', () => {
        expect(inheritsLevels(undefined)).toBe(false);
        expect(inheritsLevels({ off: true })).toBe(false);
        expect(inheritsLevels({})).toBe(true);
        expect(inheritsLevels({ hihi: 1, hi: 2, lo: null, lolo: 0 })).toBe(false);
        expect(inheritsLevels({ hihi: 1, hi: 2, lo: null })).toBe(true);
        expect(inheritsLevels({ hihi: null, hi: null, lo: null, lolo: null, eng: true })).toBe(false);
    });
});

describe('review: limit labels', () => {
    const svgOf = async (option: unknown, act?: (c: echarts.ECharts) => void): Promise<string> => {
        const chart = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 800, height: 400 });
        try {
            chart.setOption(option as never, { notMerge: true });
            if (act) {
                act(chart);
                // (Fading is animated: drawn once it is done.)
                await new Promise((r) => setTimeout(r, 600));
            }
            return chart.renderToSVGString();
        } finally {
            chart.dispose();
        }
    };
    const wave = (lo: number, hi: number) => {
        const t: number[] = [];
        const v: number[] = [];
        for (let i = 0; i < 50; i++) {
            t.push(i * 1000);
            v.push(i % 2 ? hi : lo);
        }
        return { mode: 'raw', t, v } as never;
    };
    const pen = (id: string, color: string, own: Record<string, unknown>, data = wave(50, 80)): RenderPen => ({ id, name: id, unit: '%',
        color, dash: 'solid', visible: true, discrete: false, line: 'linear', data, format: '0.0', limits: resolveLimits(limitsOf(own), undefined)! });
    const build = (pens: RenderPen[], notes: Note[] = [], height = 400) => {
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto', visible: true, discrete: false, data: p.data,
            limits: p.limits?.levels.map((l) => l.value) })), 0, 49000, false, {});
        return buildOption({ pens, layout, geometry: geometry(800, height, layout), start: 0, end: 49000, until: 49000, tz: 'UTC',
            markers: 'off', band: true, notes, alarms: [] }) as any;
    };
    /** The limit labels as laid out: top and bottom in the plot, per pen. */
    const boxes = (option: any) => option.series.filter((s: any) => s.id?.startsWith('limitlabels:'))
        .flatMap((s: any) => (s.pcuLimits?.labels ?? []).map((l: any) => ({ pen: s.id.slice(12), top: l.top, bottom: l.top + l.height })));

    test('a limit off the axis has its label at the edge, drawn as visibly as any other', async () => {
        const svg = await svgOf(build([pen('a', '#2a78d6', { hihi: 1000, hi: 75 })]));
        const label = (svg.match(/<text[^>]*>[^<]*1000\.0 % ↑<\/text>/) ?? [''])[0];
        expect(label).not.toBe('');
        expect(label).not.toMatch(/opacity="0"/);
    });

    test('labels of two pens at one value never cover each other', async () => {
        const option = build([pen('a', '#2a78d6', { hi: 75 }), pen('b', '#eb6834', { hi: 75 })]);
        const b = boxes(option);
        expect(b).toHaveLength(2);
        expect(b[0].bottom <= b[1].top || b[1].bottom <= b[0].top).toBe(true);
        const svg = await svgOf(option);
        const at = [...svg.matchAll(/<text[^>]*transform="translate\(([\d.]+) ([\d.]+)\)"[^>]*>Hi<\/text>/g)].map((m) => m[2]);
        expect(new Set(at).size).toBe(2);
    });

    test('labels of every axis of a plot are laid out together, and stay inside the plot', () => {
        const pens = [pen('a', '#2a78d6', { hi: 75, lo: 55 }), { ...pen('b', '#eb6834', { hi: 75, lo: 55 }), unit: '°C' },
            pen('c', '#1baf7a', { hi: 75.2 })];
        const all = boxes(build(pens, [], 160)).sort((x: any, y: any) => x.top - y.top);
        expect(all.length).toBeGreaterThanOrEqual(3);
        for (let i = 1; i < all.length; i++) expect(all[i].top).toBeGreaterThanOrEqual(all[i - 1].bottom);
        expect(all[0].top).toBeGreaterThanOrEqual(0);
    });

    test('a label keeps clear of a note flag at the top of the plot', () => {
        const flagged = boxes(build([pen('a', '#2a78d6', { hihi: 1000 })], [{ id: 'n1', t: 1000, text: 'Start' } as Note]));
        expect(flagged[0].top).toBeGreaterThanOrEqual(LIMIT_FLAG_ROOM);
        // (A flag far to the right leaves the top to the label.)
        const far = boxes(build([pen('a', '#2a78d6', { hihi: 1000 })], [{ id: 'n1', t: 45000, text: 'Later' } as Note]));
        expect(far[0].top).toBeLessThan(LIMIT_FLAG_ROOM);
    });

    test('pointing at another pen fades this pen\'s limits with its line', async () => {
        const option = build([pen('a', '#2a78d6', { hi: 70 }), pen('b', '#eb6834', { hi: 78 })]);
        const ids = option.series.map((s: any) => s.id ?? '').filter((id: string) => id.endsWith(':b') && !id.startsWith('band'));
        const svg = await svgOf(option, (c) => c.dispatchAction({ type: 'highlight', seriesId: ids }));
        const index = (id: string) => option.series.findIndex((s: any) => s.id === id);
        const dashed = (i: number) => [...svg.matchAll(/<path[^>]*stroke-dasharray[^>]*>/g)].map((m) => m[0])
            .filter((p) => p.includes(`ecmeta_series_index="${i}"`));
        const faded = (el: string) => /opacity="0\.18"/.test(el);
        expect(dashed(index('limits:a')).length).toBeGreaterThan(0);
        expect(dashed(index('limits:a')).every(faded)).toBe(true);
        expect(dashed(index('limits:b')).some(faded)).toBe(false);
        // (Its labels too.)
        const hi70 = [...svg.matchAll(/<text[^>]*>[^<]*70\.0 %<\/text>/g)].map((m) => m[0]);
        expect(hi70.length).toBeGreaterThan(0);
        expect(hi70.every(faded)).toBe(true);
        expect([...svg.matchAll(/<text[^>]*>[^<]*78\.0 %<\/text>/g)].some((m) => faded(m[0]))).toBe(false);
    });
});

describe('limits typed out of order', () => {
    const levels = (own: Record<string, unknown>) => resolveLimits(limitsOf(own), tag)!.levels;

    test('every pair out of order, and which of them a typed value takes part in', () => {
        expect(limitConflicts(levels({}))).toEqual([]);
        const c = limitConflicts(levels({ hihi: 70 }));
        expect(c.map((x) => [x.above.level, x.below.level])).toEqual([['hihi', 'hi']]);
        expect(typedConflicts(levels({ hihi: 70 }))).toHaveLength(1);
        // (Out of order on the tag itself: theirs, not held back.)
        const inverted = { levels: { hi: { value: 90, from: 'alarm High' }, hihi: { value: 85, from: 'alarm High high' } } };
        const r = resolveLimits({}, inverted)!.levels;
        expect(limitConflicts(r)).toHaveLength(1);
        expect(typedConflicts(r)).toEqual([]);
    });

    test('a change that puts a typed level out of order is held: the chart keeps its levels, the editor what was typed', () => {
        const kept = { draw: 'both' as const, hi: 81 };
        const next = { ...kept, hihi: 70 };
        const { apply, held } = checkLimitChange(kept, next, tag, false);
        expect(apply).toEqual(kept);
        expect(held).toEqual(next);
        // (How they are drawn still applies while values wait.)
        const drawn = checkLimitChange(kept, { ...next, draw: 'line' }, tag, false);
        expect(drawn.apply).toEqual({ draw: 'line', hi: 81 });
        // (Put right: taken on as a whole.)
        expect(checkLimitChange(kept, { ...kept, hihi: 95 }, tag, false)).toEqual({ apply: { ...kept, hihi: 95 }, held: null });
        // (A level that stops following its pen falls back to its typed value; out of order with another, it
        // waits too, still following.)
        const following = { draw: 'both' as const, hi: 100, lo: 150, pens: { hi: 'p2' } };
        const unfollowed = checkLimitChange(following, { draw: 'both', hi: 100, lo: 150 }, tag, false);
        expect(unfollowed.apply).toEqual(following);
        expect(unfollowed.held).toEqual({ draw: 'both', hi: 100, lo: 150 });
        // (A level switched off is in order with anything.)
        expect(checkLimitChange(kept, { ...kept, hihi: null }, tag, false).held).toBeNull();
        // (The engineering range as HiHi under a typed Hi is held too.)
        expect(checkLimitChange({}, { eng: true, hi: 150 }, tag, false).apply).toEqual({});
    });
});

describe('the stretches of a line beyond its limits', () => {
    const hi = { level: 'hi' as const, value: 10, typed: true };
    const lo = { level: 'lo' as const, value: 0, typed: true };
    // (The shapes; their `line` is the line's corners, between a constant limit's two.)
    const limitExcursions = (...a: Parameters<typeof excursionsOf>) => excursionsOf(...a).map(({ level, points, line }) => {
        if (!a[1].some((l) => l.steps)) expect(line).toEqual(points.slice(1, -1));
        return { level, points };
    });

    test('a straight line: from where it crosses the limit to where it crosses back', () => {
        const x = limitExcursions([[0, 5], [10, 15], [20, 15], [30, 5]], [hi]);
        expect(x).toEqual([{ level: 'hi', points: [[5, 10], [5, 10], [10, 15], [20, 15], [25, 10], [25, 10]] }]);
    });

    test('a low limit, a gap that ends a stretch, and a line still beyond at the end', () => {
        const x = limitExcursions([[0, 1], [10, -1], [20, null], [30, -2], [40, -2]], [lo]);
        expect(x).toEqual([
            { level: 'lo', points: [[5, 0], [5, 0], [10, -1], [10, 0]] },
            { level: 'lo', points: [[30, 0], [30, -2], [40, -2], [40, 0]] }
        ]);
    });

    test('a stepped line holds its value to the next point, then jumps', () => {
        const x = limitExcursions([[0, 5], [10, 15], [20, 5]], [hi], true);
        expect(x).toEqual([{ level: 'hi', points: [[10, 10], [10, 10], [10, 15], [20, 15], [20, 10], [20, 10]] }]);
    });

    test('on a limit is not beyond it; a single point beyond has no width', () => {
        expect(limitExcursions([[0, 10], [10, 10]], [hi])).toEqual([]);
        expect(limitExcursions([[0, null], [10, 20], [20, null]], [hi])).toEqual([]);
    });
});

describe('limits on the chart: who they belong to, and the line beyond them', () => {
    const data = { mode: 'raw', t: [0, 5, 10], v: [50, 85, 60] } as never;
    const pen = (id: string, name: string, unit: string, color: string, own?: Record<string, unknown>, extra: Partial<RenderPen> = {}): RenderPen => ({
        id, name, unit, color, dash: 'solid', visible: true, discrete: false, line: 'linear', data, format: '0.0',
        ...(own ? { limits: resolveLimits(limitsOf(own), undefined)! } : {}), ...extra });
    const build = (pens: RenderPen[], width = 1000) => {
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto', visible: true, discrete: false, data: p.data,
            limits: p.limits?.levels.map((l) => l.value) })), 0, 10, false, {});
        return buildOption({ pens, layout, geometry: geometry(width, 400, layout), start: 0, end: 10, until: 10, tz: 'UTC',
            markers: 'off', band: true, notes: [], alarms: [] }) as any;
    };
    const labels = (option: any, id: string) => option.series.find((s: any) => s.id === `limitlabels:${id}`).pcuLimits.labels.map((l: any) => l.text);

    test('alone on its plot: level, value and unit', () => {
        expect(labels(build([pen('a', 'Tank/Level', '%', '#2a78d6', { hi: 82 })]), 'a')).toEqual(['{n|Hi} 82.0 %']);
    });

    test('a tag\'s setpoints on a range in the past: "Current", once per label, never on a level typed', () => {
        const tagged = (own: Record<string, unknown>) => markCurrent(resolveLimits(limitsOf(own), tag)!, true, true);
        const p = (own: Record<string, unknown>) => ({ ...pen('a', 'Tank/Level', '%', '#2a78d6'), limits: tagged(own) });
        expect(labels(build([p({ lo: null })]), 'a')).toEqual(['{c|Current} {n|HiHi} 87.0 %', '{c|Current} {n|Hi} 80.0 %']);
        // (Two joined in one label: said once.)
        const close = { levels: { hihi: { value: 81, from: 'a' }, hi: { value: 80, from: 'a' } } };
        expect(labels(build([{ ...pen('a', 'Tank/Level', '%', '#2a78d6'), limits: markCurrent(resolveLimits({}, close)!, true, true) }]), 'a'))
            .toEqual(['{c|Current} {n|HiHi} 81.0 % · {n|Hi} 80.0 %']);
        expect(labels(build([p({ hihi: 95, lo: null })]), 'a')).toEqual(['{n|HiHi} 95.0 %', '{c|Current} {n|Hi} 80.0 %']);
    });

    test('two pens on one plot, each on its own axis: a square in the pen\'s colour and its name where it fits', () => {
        const pens = [pen('a', 'Tank/Level', '%', '#6250d6', { hi: 82 }), pen('b', 'Line1/Temperature', '°C', '#eb6834', { hi: 66 })];
        const wide = build(pens);
        expect(labels(wide, 'a')).toEqual(['{s|■} {p|Tank/Level} {n|Hi} 82.0 %']);
        expect(labels(wide, 'b')).toEqual(['{s|■} {p|Line1/Temperature} {n|Hi} 66.0 °C']);
        // (Narrow, as on a phone: the square and the unit, no name.)
        expect(labels(build(pens, 380), 'b')).toEqual(['{s|■} {n|Hi} 66.0 °C']);
        // (Two levels of one pen joined: its square and name once.)
        const joined = labels(build([pen('a', 'Tank/Level', '%', '#6250d6', { hi: 82, hihi: 83 }), pen('b', 'Flow', 'm³/h', '#2a78d6')]), 'a');
        expect(joined).toEqual(['{s|■} {p|Tank/Level} {n|HiHi} 83.0 % · {n|Hi} 82.0 %']);
    });

    test('beyond a limit, the stretch between it and the line is shaded in the limit\'s colour, under the line', async () => {
        const option = build([pen('a', 'Temperature', '°C', '#eda100', { hi: 66, hihi: 80 })]);
        const ids = option.series.map((s: any) => s.id);
        const x = option.series.find((s: any) => s.id === 'excursion:a');
        expect(x.pcuExcursions).toBe(2);
        expect(ids.indexOf('excursion:a')).toBeLessThan(ids.indexOf('pen:a'));
        expect(x.z).toBeLessThan(option.series.find((s: any) => s.id === 'pen:a').z);
        const chart = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 1000, height: 400 });
        try {
            chart.setOption(option, { notMerge: true });
            const svg = chart.renderToSVGString();
            const fills = [...svg.matchAll(/<polygon[^>]*fill="([^"]+)"[^>]*fill-opacity="([\d.]+)"/g)].map((m) => `${m[1]}/${Number(m[2])}`);
            const want = (rgba: string) => {
                const m = /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(rgba)!;
                return `rgb(${m[1]},${m[2]},${m[3]})/${Number(m[4])}`;
            };
            expect(fills).toEqual(expect.arrayContaining([want(LIMIT_EXCURSION_FILL.hi), want(LIMIT_EXCURSION_FILL.hihi)]));
        } finally {
            chart.dispose();
        }
        // (And stitched in white over the line, after it: seen in any pen colour, on a low plot too.)
        const stitch = option.series.find((s: any) => s.id === 'excursionstitch:a');
        expect(ids.indexOf('excursionstitch:a')).toBeGreaterThan(ids.indexOf('pen:a'));
        expect(stitch.z).toBeGreaterThanOrEqual(option.series.find((s: any) => s.id === 'pen:a').z);
        const chart2 = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 1000, height: 400 });
        try {
            chart2.setOption(option, { notMerge: true });
            const svg = chart2.renderToSVGString();
            const stitched = [...svg.matchAll(/<polyline[^>]*>/g)].map((m) => m[0])
                .filter((t) => t.includes('stroke="rgb(255,255,255)"') && t.includes(`stroke-dasharray="${EXCURSION_STITCH.join(',')}"`));
            expect(stitched.length).toBe(2);
        } finally {
            chart2.dispose();
        }
        // (Not when the line keeps its own colour beyond them, and not for points.)
        expect(build([pen('a', 'T', '°C', '#eda100', { hi: 66, plain: true })]).series.some((s: any) => s.id === 'excursion:a')).toBe(false);
        expect(build([pen('a', 'T', '°C', '#eda100', { hi: 66, plain: true })]).series.some((s: any) => s.id === 'excursionstitch:a')).toBe(false);
        expect(build([pen('a', 'T', '°C', '#eda100', { hi: 66 }, { style: 'points' } as never)]).series.some((s: any) => s.id === 'excursion:a'))
            .toBe(false);
    });
});

describe('review round 2: limits from the tag on a range in the past, and what a field says', () => {
    test('round 3: a range covers the past once it reaches back more than an hour, live or not, ending now or not', () => {
        const now = 1_000_000_000_000;
        const h = 3_600_000;
        // (A live week, a day that ended two minutes ago, Yesterday: current.)
        expect(coversPast(now - 7 * 24 * h, now)).toBe(true);
        expect(coversPast(now - 2 * 60_000 - 24 * h, now)).toBe(true);
        expect(coversPast(now - 48 * h, now)).toBe(true);
        expect(coversPast(now - 2 * h, now)).toBe(true);
        // (A live quarter of an hour, or the last hour as it moves on: the limits as they are.)
        expect(coversPast(now - 15 * 60_000, now)).toBe(false);
        expect(coversPast(now - h, now)).toBe(false);
        expect(coversPast(now - h - 60_000, now)).toBe(false);
    });

    test('only levels read from the tag are current, and only for a tag pen on a range in the past', () => {
        const r = resolveLimits({ hi: 75 }, tag)!;
        const past = markCurrent(r, true, true);
        expect(past.levels.map((l) => [l.level, !!l.current])).toEqual([['hihi', true], ['hi', false], ['lo', true]]);
        expect(markCurrent(r, true, false)).toBe(r);
        expect(markCurrent(r, false, true)).toBe(r);
        expect(breachWords(past.levels[0], '87.0 %')).toBe('above current HiHi 87.0 %');
        expect(breachWords(past.levels[1], '75.0 %')).toBe('above Hi 75.0 %');
        expect(breachWords(past.levels[2], '42.0 %')).toBe('below current Lo 42.0 %');
    });

    test('a field says why it holds no value', () => {
        expect(readLimitInput('')).toEqual({});
        expect(readLimitInput('82,5')).toEqual({ value: 82.5 });
        expect(readLimitInput('abc')).toEqual({ problem: 'not a number' });
        expect(readLimitInput('1e20')).toEqual({ problem: 'too large: at most 1e15' });
        expect(readLimitInput('-1e16')).toEqual({ problem: 'too large: at most 1e15' });
        expect(readLimitInput('1e-13')).toEqual({ problem: 'too close to zero: at least 1e-12, or 0' });
        expect(readLimitInput('1e15')).toEqual({ value: 1e15 });
    });

    test('in a conflict the level changed last is marked, else the one typed, else both', () => {
        const fmt = (v: number) => v.toFixed(1);
        const lv = (own: Record<string, number>) => resolveLimits(own, { levels: { hihi: { value: 88, from: 'a' }, hi: { value: 82, from: 'a' },
            lo: { value: 42, from: 'a' }, lolo: { value: 36, from: 'a' } } })!.levels;
        // (Hi typed under Lo and LoLo: Hi alone, naming its neighbour Lo.)
        expect(conflictMarks(typedConflicts(lv({ hi: 30 })), ['hi'], fmt)).toEqual({ hi: 'must be above Lo 42.0' });
        // (Nothing edited here, from a link: the typed one.)
        expect(conflictMarks(typedConflicts(lv({ hi: 30 })), [], fmt)).toEqual({ hi: 'must be above Lo 42.0' });
        // (Both typed: the latest edit.)
        expect(conflictMarks(typedConflicts(lv({ hi: 50, lo: 60 })), ['hi', 'lo'], fmt)).toEqual({ lo: 'must be below Hi 50.0' });
        expect(conflictMarks(typedConflicts(lv({ hi: 50, lo: 60 })), ['lo', 'hi'], fmt)).toEqual({ hi: 'must be above Lo 60.0' });
        // (Both typed, neither edited: both.)
        expect(conflictMarks(typedConflicts(lv({ hi: 50, lo: 60 })), [], fmt)).toEqual({ hi: 'must be above Lo 60.0', lo: 'must be below Hi 50.0' });
    });
});

describe('review round 3: the shading beyond the limits follows the limits applied', () => {
    const data = { mode: 'raw', t: [0, 2, 4, 6, 8, 10], v: [50, 34, 50, 33, 50, 36] } as never;
    const build = (own: Record<string, unknown>) => {
        const pens: RenderPen[] = [{ id: 'a', name: 'Tank/Level', unit: '%', color: '#2a78d6', dash: 'solid', visible: true, discrete: false,
            line: 'linear', data, format: '0.0', limits: resolveLimits(limitsOf(own), undefined)! }];
        const layout = layoutAxes(pens.map((p) => ({ id: p.id, unit: p.unit, side: 'auto', visible: true, discrete: false, data: p.data,
            limits: p.limits?.levels.map((l) => l.value) })), 0, 10, false, {});
        return buildOption({ pens, layout, geometry: geometry(1000, 400, layout), start: 0, end: 10, until: 10, tz: 'UTC',
            markers: 'off', band: true, notes: [], alarms: [] }) as any;
    };
    const shaded = (svg: string) => {
        const m = /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(LIMIT_EXCURSION_FILL.lo)!;
        const fill = `fill="rgb(${m[1]},${m[2]},${m[3]})"`;
        return [...svg.matchAll(/<polygon[^>]*>/g)].filter((p) => p[0].includes(fill)).length;
    };
    const stitched = (svg: string) => [...svg.matchAll(/<polyline[^>]*>/g)]
        .filter((p) => p[0].includes('stroke="rgb(255,255,255)"') && p[0].includes(`stroke-dasharray="${EXCURSION_STITCH.join(',')}"`)).length;

    test('limits changed so the line is no longer beyond them: the shading of the old ones goes (the chart is not rebuilt)', () => {
        const chart = echarts.init(null as never, undefined, { renderer: 'svg', ssr: true, width: 1000, height: 400 });
        try {
            chart.setOption(build({ lo: 40, draw: 'both' }), { notMerge: true });
            const before = chart.renderToSVGString();
            expect(shaded(before)).toBe(3);
            expect(stitched(before)).toBe(3);
            // (As Done applies Lo 30 and LoLo 20 on a range in the past: one more option, nothing after it.)
            chart.setOption(build({ lo: 30, lolo: 20, draw: 'both' }), { notMerge: true });
            const after = chart.renderToSVGString();
            expect(shaded(after)).toBe(0);
            expect(stitched(after)).toBe(0);
        } finally {
            chart.dispose();
        }
    });
});

describe('review round 3: a limit\'s value and a conflict in words', () => {
    test('a limit in the pen\'s format, a long whole part grouped in thousands', () => {
        expect(formatLimit(1e9, '0.0')).toBe('1,000,000,000.0');
        expect(formatLimit(-123456.25, '0.00')).toBe('-123,456.25');
        expect(formatLimit(82, '0.0')).toBe('82.0');
        expect(formatLimit(1000, '0.0')).toBe('1000.0');
        expect(formatLimit(0.123456, '0.000000')).toBe('0.123456');
        expect(formatLimit(1e9, '#,##0')).toBe('1,000,000,000');
        expect(formatLimit(1e9, '0.00E0')).toBe('1.00E9');
    });

    test('said of the level marked, else of both', () => {
        const levels = resolveLimits({ hihi: 99, hi: 1e9 }, undefined)!.levels;
        const c = limitConflicts(levels)[0];
        const fmt = (v: number) => formatLimit(v, '0.0');
        expect(conflictWords(c, { hi: 'x' }, fmt)).toBe('Hi 1,000,000,000.0 must be below HiHi 99.0');
        expect(conflictWords(c, { hihi: 'x' }, fmt)).toBe('HiHi 99.0 must be above Hi 1,000,000,000.0');
        expect(conflictWords(c, { hihi: 'x', hi: 'y' }, fmt)).toBe('HiHi must be above Hi');
    });
});
