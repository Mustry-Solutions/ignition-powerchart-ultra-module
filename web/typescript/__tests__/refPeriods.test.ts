import { layoutAxes } from '../chart/axes';
import { compareDash, REF_DASH } from '../chart/compare';
import { MAX_PICKED } from '../chart/conditions';
import { geometry } from '../chart/layout';
import { buildOption, RenderPen } from '../chart/options';
import { PenData } from '../chart/series';
import { ChartView, MAX_REF_NAME, MAX_REFS, normalizeState, refsOf } from '../chart/state';
import { compact } from '../chart/urlState';
import { brushTimes, headWindows, readableRefs, refKey, shownCapsules, viewPens, viewPlan } from '../chart/viewData';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 8, 8, 0);
const NOW = T0 + 10 * H;
const caps = [{ start: T0, end: T0 + 2 * H }, { start: T0 + 5 * H, end: T0 + 6 * H }, { start: T0 + 8 * H, end: NOW, open: true }];
/** A golden batch in March, three hours long. */
const GOLDEN = { name: 'Golden, product A', start: Date.UTC(2026, 2, 3, 6), end: Date.UTC(2026, 2, 3, 9) };
const since: ChartView = { mode: 'capsule', cond: 'k1', pick: { last: 10 }, refs: [GOLDEN] };

describe('a reference period', () => {
    test('is kept by its name and times: squeezed and cut, a later end, within a year, each once, at most three', () => {
        expect(refsOf([{ name: '  Golden,\n product A ', start: GOLDEN.start, end: GOLDEN.end }])).toEqual([GOLDEN]);
        expect(refsOf([{ name: 'x'.repeat(80), start: 0 + Date.UTC(2020, 0, 1), end: Date.UTC(2020, 0, 2) }])![0].name).toHaveLength(MAX_REF_NAME);
        expect(refsOf([{ name: 'Back', start: GOLDEN.end, end: GOLDEN.start }])).toBeUndefined();
        expect(refsOf([{ name: 'Long', start: GOLDEN.start, end: GOLDEN.start + 400 * 24 * H }])).toBeUndefined();
        expect(refsOf([{ name: '', start: GOLDEN.start, end: GOLDEN.end }, { name: 'Old', start: -5, end: 5 }])).toBeUndefined();
        expect(refsOf([GOLDEN, { ...GOLDEN, name: 'Twice' }])).toEqual([GOLDEN]);
        const four = [0, 1, 2, 3].map((i) => ({ name: `R${i}`, start: GOLDEN.start + i * 24 * H, end: GOLDEN.end + i * 24 * H }));
        expect(refsOf(four)).toHaveLength(MAX_REFS);
        expect(refsOf('nope')).toBeUndefined();
    });

    test('goes with the view in the chart state and its link', () => {
        const pens = [{ id: 'p1', kind: 'tag', path: '[default]A', color: '#2a78d6' },
            { id: 'k1', kind: 'cond', color: '#888', expr: '{A} > 1', inputs: [{ id: 'p1', name: 'A' }] }];
        const s = normalizeState({ pens, view: since }, NOW);
        expect(s.view?.refs).toEqual([GOLDEN]);
        expect((compact(s).view as ChartView).refs).toEqual([GOLDEN]);
    });

    test('takes the place of the oldest capsule picked, at most MAX_PICKED with them; one longer than the maximum range is not read', () => {
        const many = Array.from({ length: MAX_PICKED }, (_, i) => ({ start: T0 + i * H, end: T0 + i * H + 30 * 60_000 }));
        const three = { ...since, pick: { last: MAX_PICKED }, refs: [0, 1, 2].map((i) => ({ ...GOLDEN, name: `R${i}`, start: GOLDEN.start + i * 24 * H, end: GOLDEN.end + i * 24 * H })) };
        expect(shownCapsules(three, many).map((c) => c.start)).toEqual(many.slice(3).map((c) => c.start));
        // (Chain View draws no reference: every capsule picked.)
        expect(shownCapsules({ ...three, mode: 'chain' }, many)).toHaveLength(MAX_PICKED);
        // (A 300-day reference under a maximum range of 30 days: left out of the plan, its axis and its read.)
        const long = { ...GOLDEN, name: 'Long', end: GOLDEN.start + 300 * 24 * H };
        const view = { ...since, refs: [GOLDEN, long] };
        expect(readableRefs(view, 30 * 24 * H).refs).toEqual([GOLDEN]);
        expect(readableRefs(since, 30 * 24 * H)).toBe(since);
        const plan = viewPlan(readableRefs(view, 30 * 24 * H), caps, NOW, 1000, 'UTC')!;
        expect(plan.windows.filter((w) => w.ref).map((w) => w.label)).toEqual([GOLDEN.name]);
        expect(plan.scale.max - plan.scale.min).toBeLessThan(30 * 24 * H);
    });

    test('a brush reaching past every capsule into the references\' part keeps its part in the capsule it starts in', () => {
        const plan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        expect(brushTimes(plan.scale, plan.scale.min + H, plan.scale.min + 2.5 * H)).toEqual({ start: T0 + 9 * H, end: NOW });
    });

    test('Capsule Time reads it as a period of its own from the same start, the axis as long as it, named in the head', () => {
        const plan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        const w = plan.windows.find((x) => x.ref)!;
        expect(w.key).toBe(refKey(GOLDEN));
        expect(w.label).toBe('Golden, product A');
        expect(w.range).toEqual({ start: plan.scale.min, end: plan.scale.min + 3 * H });
        // (Its own time, read with the shift.)
        expect(w.range!.start - w.shift).toBe(GOLDEN.start);
        // (Longer than every capsule: the axis reaches to its end.)
        expect(plan.scale.max).toBe(plan.scale.min + 3 * H);
        expect(headWindows(plan)[0].label).toBe('Golden, product A');
        // (Chain View draws the chart's own periods only.)
        expect(viewPlan({ ...since, mode: 'chain' }, caps, NOW, 1000, 'UTC')!.windows.some((x) => x.ref)).toBe(false);
    });

    test('with references, the periods shown leave each its own read', () => {
        const many = Array.from({ length: 25 }, (_, i) => ({ start: T0 - (30 - i) * H, end: T0 - (30 - i) * H + 1000 }));
        const plan = viewPlan({ ...since, pick: { last: MAX_PICKED } }, many, NOW, 1000, 'UTC')!;
        expect(plan.windows.length).toBeLessThanOrEqual(MAX_PICKED);
        expect(plan.windows.filter((x) => x.ref)).toHaveLength(1);
    });

    test('is drawn on each pen thicker and dashed in its colour, ending with it', () => {
        const plan = viewPlan(since, caps, NOW, 1000, 'UTC')!;
        const w = plan.windows.find((x) => x.ref)!;
        // (Its read, already on x: a value every half hour over five hours.)
        const t: number[] = [];
        for (let x = w.range!.start; x <= w.range!.start + 5 * H; x += H / 2) t.push(x);
        const data: PenData = { mode: 'raw', t, v: t.map((_, i) => i) };
        const main = { p1: { data: { mode: 'raw', t: [T0 + 8 * H, NOW], v: [1, 2] } as PenData } };
        const pen = { id: 'p1', name: 'Flow', unit: 'm³/h', color: '#2a78d6', dash: 'solid', line: 'linear', visible: true, discrete: false,
            compare: [{ key: w.key, index: w.index, label: w.label, tag: w.tag, data, shift: w.shift, source: 'capsule' as const, ref: true as const }] } as RenderPen;
        const [p] = viewPens([pen], plan, main);
        const ref = p.compare!.find((c) => c.ref)!;
        expect(ref.data.heldUntil).toBe(w.range!.end);
        expect(compareDash(ref)).toEqual(REF_DASH);
        const layout = layoutAxes([{ id: 'p1', unit: 'm³/h', side: 'auto', visible: true, discrete: false, data: p.data }], plan.scale.min, plan.scale.max, false, {});
        const option = buildOption({ pens: [p], layout, geometry: geometry(800, 400, layout), start: plan.scale.min, end: plan.scale.max,
            until: plan.scale.max, tz: 'UTC', markers: 'off', band: true, notes: [], alarms: [] }) as any;
        const line = option.series.find((s: any) => String(s.id).startsWith('ref'));
        expect(line.lineStyle).toMatchObject({ color: '#2a78d6', type: REF_DASH });
        expect(line.lineStyle.width).toBeGreaterThan(2);
        expect(line.name).toBe('Flow (Golden, product A)');
    });
});
