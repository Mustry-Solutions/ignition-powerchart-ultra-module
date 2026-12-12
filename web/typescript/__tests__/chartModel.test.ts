import { chartModel, ChartModelInput } from '../chart/chartModel';
import { PenLabel } from '../chart/names';
import { RenderPen } from '../chart/options';
import { PenData } from '../chart/series';
import { PenState } from '../chart/state';

const H = 3_600_000;
const T0 = Date.UTC(2026, 10, 30, 12);

const line = (t: number[], v: number[]): PenData => ({ mode: 'raw', t, v });
const pen = (id: string, unit: string, over: Partial<RenderPen> = {}): RenderPen => ({
    id, name: id, unit, color: '#336699', dash: 'solid', visible: true, discrete: false, line: 'linear',
    data: line([T0 - 2 * H, T0 - H], [1, 2]), ...over
});
const state = (id: string): PenState => ({ id, kind: 'tag', path: `[default]${id}`, color: '#336699', visible: true, axis: 'auto', line: 'linear' });
const label = (text: string): PenLabel => ({ kind: 'name', rel: [], keep: new Set(), text, full: text } as unknown as PenLabel);

/** A chart of 900 by 500 pixels at noon, 09:00 to 12:00, with these pens. */
function input(pens: RenderPen[], over: Partial<Omit<ChartModelInput, 'chart'>> & { chart?: Partial<ChartModelInput['chart']> } = {}): ChartModelInput {
    const { chart, ...rest } = over;
    return {
        chart: { start: T0 - 3 * H, end: T0, live: false, stacked: false, axes: {}, markers: 'auto', band: true,
            pens: pens.map((p) => state(p.id)), ...chart },
        pens, width: 900, height: 500, tile: false, notes: [], alarms: [], tz: 'UTC', now: T0,
        label: (id) => label(id), measure: { text: (s) => s.length * 6, bold: (s) => s.length * 7 }, ...rest
    };
}

type Series = { id: string; type: string; data: unknown[] };
const series = (option: Record<string, unknown>, id: string) => (option.series as Series[]).find((s) => s.id === id)!;

describe('what a chart draws (chartModel)', () => {
    test("a condition's row sits between the plot and its unit, which stays above it", () => {
        const gap = (m: ReturnType<typeof chartModel>) => (m.option.yAxis as Array<{ nameGap: number }>)[0].nameGap;
        const plain = chartModel(input([pen('a', '%')]));
        const cond = pen('run', '', { data: undefined, condition: { capsules: [{ start: T0 - 2 * H, end: T0 - H }] } });
        const withCond = chartModel(input([pen('a', '%'), cond]));
        const g = withCond.geometry;
        expect(g.conditions).toHaveLength(1);
        // (The unit as high above the condition's row as it is above a plot without one.)
        expect(g.plots[0].top - gap(withCond)).toBe(g.conditions[0].top - gap(plain));
    });

    test('a condition without a row (Capsule Time) takes no room above the plots and draws nothing', () => {
        const caps = [{ start: T0 - 2 * H, end: T0 - H }];
        const shown = chartModel(input([pen('a', '%'), pen('run', '', { data: undefined, condition: { capsules: caps } })]));
        const none = chartModel(input([pen('a', '%'), pen('run', '', { data: undefined, condition: { capsules: caps, row: false } })]));
        const plain = chartModel(input([pen('a', '%')]));
        expect(shown.geometry.conditions).toHaveLength(1);
        expect(none.geometry.conditions).toHaveLength(0);
        expect(none.geometry.plots[0].top).toBe(plain.geometry.plots[0].top);
        // (Nothing more drawn than without the condition.)
        expect(JSON.stringify(none.option.graphic)).toBe(JSON.stringify(plain.option.graphic));
    });

    test('a fixed range is drawn up to when its data was read, a live one to its end: not the clock at drawing', () => {
        const fixed = chartModel(input([pen('a', '%')], { readAt: T0 - 30 * 60_000 }));
        expect(series(fixed.option, 'pen:a').data.at(-1)).toEqual([T0 - 30 * 60_000, 2]);
        // (The same inputs at a later clock draw the same.)
        const later = chartModel(input([pen('a', '%')], { readAt: T0 - 30 * 60_000, now: T0 + 10 * 60_000 }));
        expect(series(later.option, 'pen:a').data).toEqual(series(fixed.option, 'pen:a').data);
        const live = chartModel(input([pen('a', '%')], { chart: { live: true } }));
        expect(series(live.option, 'pen:a').data.at(-1)).toEqual([T0, 2]);
    });

    test("a step lane under the plot, its header the pen's label and its states' colour key fitted to the lane", () => {
        const states = { 0: 'Stopped', 1: 'Running' };
        const m = pen('mode', '', { discrete: true, data: line([T0 - 2 * H, T0 - H], [0, 1]), states });
        const model = chartModel(input([pen('a', '%'), m]));
        expect(model.layout.lanes).toEqual(['mode']);
        expect(model.geometry.lanes).toHaveLength(1);
        expect(model.geometry.lanes[0].width).toBe(model.geometry.plotWidth);
        const head = (model.option.graphic as Array<{ style: { text: string } }>)[0].style.text;
        expect(head).toContain('{l|mode}');
        expect(head).toContain('{t|Stopped}');
        expect(head).toContain('{t|Running}');
        // A lane too narrow for the key and a long label: the key gives way first.
        const narrow = chartModel(input([pen('a', '%'), { ...m, id: 'Line 1 operating mode of the filler' }], { width: 300 }));
        const text = (narrow.option.graphic as Array<{ style: { text: string } }>)[0].style.text;
        expect(text).toMatch(/^\{l\|Line 1 operating mode/);
        expect(text).not.toContain('Stopped');
        expect(text).toContain('{t|+2}');
    });

    test('more than three units: a plot per unit, unless One plot was picked; too narrow: a plot per unit anyway', () => {
        const four = ['%', 'bar', 'm3/h', 'degC'].map((u, i) => pen(`p${i}`, u));
        const many = chartModel(input(four));
        expect(many.autoStacked).toBe('many');
        expect(many.geometry.plots).toHaveLength(4);
        expect((many.option.grid as unknown[]).length).toBe(4);
        const kept = chartModel(input(four, { chart: { onePlot: true } }));
        expect(kept.autoStacked).toBeUndefined();
        expect(kept.geometry.plots).toHaveLength(1);
        const narrow = chartModel(input(four.slice(0, 3), { width: 360, chart: { onePlot: true } }));
        expect(narrow.autoStacked).toBe('narrow');
        expect(narrow.geometry.plots).toHaveLength(3);
    });

    test("a bar still filling at the clock is left out of its axis's range, and taken in once its period has ended", () => {
        const bars = pen('flow', 'm3', { style: 'bar', data: { ...line([T0 - 2 * H, T0 - H], [10, 1000]), ends: [T0 - H, T0 + H] } as PenData });
        const filling = chartModel(input([bars], { chart: { end: T0 + H } }));
        expect(filling.layout.axes[0].max).toBeLessThan(1000);
        const ended = chartModel(input([bars], { chart: { end: T0 + H }, now: T0 + 2 * H }));
        expect(ended.layout.axes[0].max).toBeGreaterThanOrEqual(1000);
    });

    test('a dashboard tile keeps plots shorter than a full chart does, so its time axis stays in view', () => {
        const pens = ['%', 'bar', 'm3/h', 'degC'].map((u, i) => pen(`p${i}`, u));
        const full = chartModel(input(pens, { height: 260, chart: { stacked: true } }));
        const tile = chartModel(input(pens, { height: 260, tile: true, chart: { stacked: true } }));
        const bottom = (m: typeof full) => m.geometry.timeAxis.top + m.geometry.timeAxis.height;
        expect(bottom(tile)).toBeLessThanOrEqual(260);
        expect(bottom(full)).toBeGreaterThan(bottom(tile));
    });

    describe('a read\'s provisional slices (RenderPen.preview)', () => {
        const quick = (t: number[], v: number[], over: Partial<PenData> = {}): PenData =>
            ({ mode: 'agg', t, v, min: v, max: v, provisional: true, readAt: T0, ...over });
        const values = (m: ReturnType<typeof chartModel>, id: string) =>
            (series(m.option, id).data as Array<[number, number | null]>).map((d) => d[1]).filter((v) => v !== null);

        test('are drawn in the data\'s place, and the axis fits them', () => {
            const m = chartModel(input([pen('a', '%', { preview: quick([T0 - 2 * H, T0 - H], [50, 60]) })]));
            // (Its last value held on to when it came, as a read's is.)
            expect(values(m, 'pen:a')).toEqual([50, 60, 60]);
            expect((series(m.option, 'pen:a').data as Array<[number, number]>).at(-1)![0]).toBe(T0);
            expect((m.option.yAxis as Array<{ max: number }>)[0].max).toBeGreaterThanOrEqual(60);
            expect((series(m.option, 'pen:a') as unknown as { pcuProvisional?: boolean }).pcuProvisional).toBe(true);
        });

        test('never on a step lane: its states are its data\'s', () => {
            const lane = pen('s', '', { discrete: true, states: { 0: 'Off', 1: 'On' }, data: line([T0 - 2 * H], [1]),
                preview: quick([T0 - 2 * H], [0.5]) });
            const m = chartModel(input([lane]));
            const segs = series(m.option, 'lane:s').data as unknown[][];
            expect(segs.map((sg) => sg[3])).toEqual(['On']);
        });

        test('up to when they came, not the last read\'s time, which is another read\'s', () => {
            // (The last read made before the range starts: its time would cut every bar of the slices.)
            const bars = pen('a', '%', { style: 'bar', preview: quick([T0 - 2 * H, T0 - H], [5, 6]) });
            const m = chartModel(input([bars], { readAt: T0 - 4 * H }));
            expect(series(m.option, 'pen:a').data.length).toBe(2);
        });

        test('a pen read since the chart\'s last whole read is held up to when it was read, a step lane too', () => {
            const held = (readAt: number, chartReadAt: number | undefined) => {
                const m = chartModel(input([pen('a', '%', { data: { ...line([T0 - 2 * H, T0 - H], [50, 60]), readAt } })],
                    chartReadAt === undefined ? {} : { readAt: chartReadAt }));
                return (series(m.option, 'pen:a').data as Array<[number, number]>).at(-1)![0];
            };
            // (Its answer came in a read whose other pens are still on their way: the chart's time is the read before's.)
            expect(held(T0 - 0.5 * H, T0 - 0.9 * H)).toBe(T0 - 0.5 * H);
            // (An older read of its own: the chart's.)
            expect(held(T0 - 0.9 * H, T0 - 0.5 * H)).toBe(T0 - 0.5 * H);
            // (The first read, none whole yet: its own, not the clock.)
            expect(held(T0 - 0.5 * H, undefined)).toBe(T0 - 0.5 * H);
            // (A state read after the chart's last whole read is not held on to the range's end.)
            const lane = pen('s', '', { discrete: true, states: { 0: 'Off', 1: 'On' },
                data: { ...line([T0 - 2 * H, T0 - 0.6 * H], [0, 1]), readAt: T0 - 0.5 * H } });
            const m = chartModel(input([lane], { readAt: T0 - 0.9 * H, chart: { end: T0 + H } }));
            const segs = series(m.option, 'lane:s').data as unknown[][];
            expect(Math.max(...segs.map((sg) => sg[1] as number))).toBe(T0 - 0.5 * H);
        });

        test('no bad periods drawn of them, their gaps kept', () => {
            const bad = { q: [192, 2, 192] };
            const t = [T0 - 2.5 * H, T0 - 2 * H, T0 - 1.5 * H];
            const own = chartModel(input([pen('a', '%', { data: { ...line(t, [1, 2, 3]), ...bad } })]));
            const slices = chartModel(input([pen('a', '%', { preview: quick(t, [1, 2, 3], bad) })]));
            expect((series(own.option, 'pen:a') as unknown as { markArea?: unknown }).markArea).toBeDefined();
            expect((series(slices.option, 'pen:a') as unknown as { markArea?: unknown }).markArea).toBeUndefined();
            expect((series(slices.option, 'pen:a').data as Array<[number, number | null]>)[1][1]).toBeNull();
        });
    });
});

describe('an axis of one pen', () => {
    type Y = { name: string; nameTextStyle: { color: string; align?: string }; nameRotate?: number; axisLabel: { color: string };
        axisLine: { lineStyle: { color: string } }; position: string; offset: number };
    const yAxes = (m: ReturnType<typeof chartModel>) => (m.option.yAxis as Y[]).filter((y) => 'name' in y);

    test('is named after its pen, with its unit and a square in its colour, and wears its colour on its line', () => {
        const [y] = yAxes(chartModel(input([pen('Flow', 'm³/h', { color: '#aa3300' })])));
        expect(y.name).toBe('{s0|■} Flow (m³/h)');
        expect(y.axisLine.lineStyle.color).toBe('#aa3300');
        // (Its name and labels in the theme's text colour: a light pen colour would not stand out.)
        expect([y.nameTextStyle.color, y.axisLabel.color]).not.toContain('#aa3300');
        // (Nearest the plot, in one plot: it runs inward, over the plot, where a name has room.)
        expect([y.position, y.nameTextStyle.align]).toEqual(['left', 'left']);
    });

    test('an axis of several pens says its unit with a square in each pen\'s colour, in the axis colours', () => {
        const [y] = yAxes(chartModel(input([pen('a', '%', { color: '#aa3300' }), pen('b', '%', { color: '#0033aa' })])));
        expect(y.name).toBe('{s0|■}{s1|■} %');
        expect(y.nameTextStyle.color).not.toBe('#aa3300');
        expect(y.axisLabel.color).not.toBe('#aa3300');
        expect(y.nameTextStyle.align).toBe('right');
    });

    test('a hidden pen or a step lane on it does not count: the other pen has it alone', () => {
        const [y] = yAxes(chartModel(input([pen('a', '%'), pen('b', '%', { visible: false })])));
        expect(y.name).toBe('{s0|■} a (%)');
    });

    test('a long name is fitted to the room the axis has; with no room for a name beside the unit, the unit alone', () => {
        const long = 'x'.repeat(200);
        const [y] = yAxes(chartModel(input([pen(long, '%')])));
        expect(y.name.endsWith('… (%)')).toBe(true);
        // (At most 40% of the plot's width, at 6 px a character and 11 px against 10.)
        expect((y.name.length - '{s0|■} '.length) * 6 * 1.1).toBeLessThanOrEqual(900 * 0.4 + 6);
        // Three units: the third axis sits outside the first on the left, with a slot's width only.
        const m = chartModel(input([pen('a', '%'), pen('b', 'bar'), pen('cccccccc', 'kg/h')]));
        const outer = yAxes(m).find((x) => x.offset > 0)!;
        expect(outer.name).toBe('kg/h');
        expect(outer.nameTextStyle.align).toBe(outer.position === 'left' ? 'right' : 'left');
    });

    test('stacked plots: the name runs along the axis, fitted to the plot\'s height', () => {
        const m = chartModel(input([pen('Flow', 'm³/h'), pen('Level', '%')], { chart: { stacked: true } }));
        const ys = yAxes(m);
        expect(ys.map((y) => y.name).sort()).toEqual(['{s0|■} Flow (m³/h)', '{s0|■} Level (%)']);
        expect(ys.every((y) => y.nameRotate !== undefined)).toBe(true);
    });
});
