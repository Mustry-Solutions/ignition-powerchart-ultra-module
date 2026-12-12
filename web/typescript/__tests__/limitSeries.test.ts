import { EMPHASIS } from '../chart/draw';
import { LIMIT_DASH, LIMIT_EXCURSION_FILL, LIMIT_FILL, LIMIT_INK, LIMIT_LABEL_HEIGHT, Limit, ResolvedLimits } from '../chart/limits';
import { excursionSeries, limitDrawing, limitSeries } from '../chart/limitSeries';
import type { RenderPen } from '../chart/options';

const pen: RenderPen = { id: 'p1', name: 'Flow', unit: '%', color: '#1f77b4', dash: 'solid', visible: true, discrete: false, line: 'linear' };
const lim = (levels: Array<[Limit['level'], number]>, draw: ResolvedLimits['draw'] = 'both'): ResolvedLimits =>
    ({ levels: levels.map(([level, value]) => ({ level, value, typed: true })), draw, outside: false });
const axis = { min: 0, max: 100 };
const H = 200;
const h = LIMIT_LABEL_HEIGHT;

/** What renderItem gets: the plot's box, and an axis 0 to 100 over its height. */
const params = { coordSys: { x: 10, y: 5, width: 300, height: H } };
const api = { coord: ([t, v]: [number, number]) => [t, H - (v / 100) * H] };

describe('a pen\'s limits on its plot', () => {
    test('lines and bands, a high label above its line and a low one below, from the outermost in', () => {
        const d = limitDrawing(pen, lim([['hi', 80], ['hihi', 90], ['lo', 20]]), axis, H, false);
        expect(d.lines.map((l) => l.level)).toEqual(['hihi', 'hi', 'lo']);
        // (Each band from its limit to the next one out, or the axis's edge.)
        expect(d.bands.map((b) => [b.level, b.from, b.to])).toEqual([['hi', 80, 90], ['hihi', 90, 100], ['lo', 0, 20]]);
        // HiHi at 20 px from the top: its label 1 px above, its height up; Lo at 160 px: 1 px below.
        expect(d.labels.map((l) => l.want)).toEqual([20 - 1 - h, 40 - 1 - h, 161]);
        expect(d.labels[0].texts[0]).toMatch(/^\{n\|HiHi\} 90.* %$/);
        expect(d.labels.map((l) => l.id)).toEqual(['p1:0', 'p1:1', 'p1:2']);
    });

    test('labels closer than their height share one; a limit off the axis has its label at that edge, with an arrow', () => {
        const d = limitDrawing(pen, lim([['hihi', 150], ['hi', 85], ['lo', 10], ['lolo', 5]]), axis, H, false);
        expect(d.lines.map((l) => l.level)).toEqual(['hi', 'lolo', 'lo']);
        expect(d.labels).toHaveLength(3);
        expect(d.labels[0].want).toBe(1);
        expect(d.labels[0].texts[0]).toMatch(/↑$/);
        // Lo (180 px) and LoLo (190 px) are 10 px apart: one label, "LoLo ... · Lo ...".
        const low = d.labels[2];
        expect(low.texts).toHaveLength(2);
        expect(low.texts[0]).toMatch(/LoLo/);
        expect(low.texts[1]).toMatch(/^\{n\|Lo\}/);
    });

    test('lines only, bands only', () => {
        expect(limitDrawing(pen, lim([['hi', 80]], 'line'), axis, H, false).bands).toEqual([]);
        const bands = limitDrawing(pen, lim([['hi', 80]], 'band'), axis, H, false);
        expect([bands.lines, bands.labels, bands.bands.length]).toEqual([[], [], 1]);
    });

    test('on a plot with several pens a label starts with the pen\'s colour mark, and its name where the plot is wide enough', () => {
        const narrow = limitDrawing(pen, lim([['hi', 80]]), axis, H, true, 50);
        expect(narrow.labels[0].texts[0]).toMatch(/^\{s\|■\} \{n\|Hi\}/);
        const wide = limitDrawing(pen, lim([['hi', 80]]), axis, H, true, 400);
        expect(wide.labels[0].texts[0]).toMatch(/^\{s\|■\} \{p\|Flow\} \{n\|Hi\}/);
        expect(wide.labels[0].width).toBeGreaterThan(narrow.labels[0].width);
        // A tag's limit now on a range in the past says so.
        const cur = limitDrawing(pen, { ...lim([['hi', 80]]), levels: [{ level: 'hi', value: 80, typed: false, current: true }] }, axis, H, false);
        expect(cur.labels[0].texts[0]).toMatch(/^\{c\|Current\} \{n\|Hi\}/);
    });

    test('as series: the bands and lines under the pen, the labels over it, fading with it', () => {
        const d = limitDrawing(pen, lim([['hihi', 90], ['hi', 80]]), axis, H, false);
        d.labels[0].top = 4;
        const [shapes, labels] = limitSeries(pen, d, { min: 0, max: 100, plot: 1 }, 2, 1000);
        expect(shapes).toMatchObject({ id: 'limits:p1', type: 'custom', xAxisIndex: 1, yAxisIndex: 2, z: 1, emphasis: EMPHASIS,
            pcuLimits: { lines: [90, 80], bands: 2 } });
        expect(labels).toMatchObject({ id: 'limitlabels:p1', z: 4 });
        // (Only labels laid out have a top: the second is left out.)
        expect((labels.pcuLimits as { labels: unknown[] }).labels).toEqual([{ text: d.labels[0].texts.join(' · '), top: 4, height: h }]);
        const drawn = (shapes.renderItem as (p: unknown, a: unknown) => { children: any[] })(params, api);
        const rects = drawn.children.filter((c) => c.type === 'rect');
        expect(rects.map((r) => [r.shape.y, r.shape.height, r.style.fill])).toEqual([[20, 20, LIMIT_FILL.hi], [0, 20, LIMIT_FILL.hihi]]);
        const lines = drawn.children.filter((c) => c.type === 'line');
        // On the half pixel; HiHi heavier and dash-dotted.
        expect(lines.map((l) => [l.shape.y1, l.style.lineWidth, l.style.lineDash, l.style.stroke]))
            .toEqual([[20.5, 2, LIMIT_DASH.outer, LIMIT_INK.hihi], [40.5, 1, LIMIT_DASH.inner, LIMIT_INK.hi]]);
        expect(lines[0].shape.x1).toBe(10);
        expect(lines[0].shape.x2).toBe(310);
        expect(drawn.children.every((c) => c.blur.style.opacity === 0.18)).toBe(true);
        const text = (labels.renderItem as (p: unknown) => { children: any[] })(params);
        expect(text.children.map((c) => [c.x, c.y, c.style.text])).toEqual([[13, 9, d.labels[0].texts.join(' · ')]]);
    });

    test('where the line is beyond a limit: a shade and a halo, and the line stitched in white, without its ends', () => {
        const points: Array<[number, number]> = [[0, 80], [1, 95], [2, 95], [3, 80]];
        const [shade, stitch] = excursionSeries(pen, [{ level: 'hi', points, line: points.slice(1, -1) }], { plot: 0, min: 0 }, 0, 0);
        expect(shade).toMatchObject({ id: 'excursion:p1', z: 2, pcuExcursions: 1, clip: true });
        expect(stitch).toMatchObject({ id: 'excursionstitch:p1', z: 3 });
        const drawn = (shade.renderItem as (p: unknown, a: unknown) => { children: any[] })(params, api);
        expect(drawn.children.map((c) => c.type)).toEqual(['polygon', 'polyline']);
        expect(drawn.children[0].style.fill).toBe(LIMIT_EXCURSION_FILL.hi);
        expect(drawn.children[0].shape.points).toHaveLength(4);
        expect(drawn.children[1].shape.points).toEqual([[1, 10], [2, 10]]);
        const white = (stitch.renderItem as (p: unknown, a: unknown) => { children: any[] })(params, api);
        expect(white.children[0].shape.points).toEqual([[1, 10], [2, 10]]);
        expect(white.children[0].style.stroke).toBe('rgba(255,255,255,0.95)');
        // No excursions: nothing drawn (and nothing left of an earlier drawing).
        const none = excursionSeries(pen, [], { plot: 0, min: 0 }, 0, 0);
        expect((none[0].renderItem as (p: unknown, a: unknown) => { children: unknown[] })(params, api).children).toEqual([]);
    });
});
