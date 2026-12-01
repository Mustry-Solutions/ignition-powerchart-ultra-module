import { AxisPen, layoutAxes, newPlotRefusal, placePen, withAxisScale } from '../chart/axes';
import { withStateColor } from '../chart/discrete';
import { chartText } from '../chart/series';
import { ChartState, defaultState, MAX_PLOTS, MAX_STATE_COLORS, MAX_STATE_KEY, normalizeState, PenState } from '../chart/state';
import { decodeState, encodeState } from '../chart/urlState';

/**
 * What the editor may set is what a saved chart (its state as stored JSON) and a link keep: the
 * edits below survive both round trips, and what an existing chart holds opens unchanged.
 */

const NOW = Date.UTC(2026, 10, 30, 12);

const pen = (n: number, extra: Partial<PenState> = {}): PenState =>
    ({ id: `p${n}`, kind: 'tag', path: `[default]P${n}`, color: '#336699', visible: true, axis: 'auto', line: 'linear', ...extra });

const chartOf = (pens: PenState[], extra: Partial<ChartState> = {}): ChartState =>
    ({ ...defaultState(NOW), pens, stacked: true, plotMode: 'custom', ...extra });

/** The state as a saved chart opens it, and as a link opens it. */
function saved(state: ChartState): ChartState {
    return normalizeState(JSON.parse(JSON.stringify(state)), NOW);
}
function linked(state: ChartState): ChartState {
    const r = decodeState(encodeState(state), NOW);
    if (!r.ok) throw new Error(r.reason);
    return r.state;
}

/** The plots on screen of pens arranged by hand (as the chart lays them out). */
function layout(pens: PenState[], mode: 'custom' | 'pen' = 'custom') {
    return layoutAxes(pens.map((p): AxisPen => ({ id: p.id, unit: p.unit ?? '', side: 'auto', visible: p.visible, discrete: false, plot: p.plot })),
        0, 10, true, {}, mode);
}

describe('plots set by hand', () => {
    const twelve = Array.from({ length: 13 }, (_, i) => pen(i + 1, { plot: Math.min(i + 1, MAX_PLOTS) }));

    it('a 13th plot is refused with why; a move into a plot on screen is not', () => {
        const l = layout(twelve);
        expect(l.plots).toBe(MAX_PLOTS);
        // (p12 and p13 share plot 12.)
        const r = placePen(twelve, l, 'p12', MAX_PLOTS + 1);
        expect(r).toEqual({ refusal: `A chart is split into at most ${MAX_PLOTS} plots by hand: put the pen in one of them.` });
        expect(newPlotRefusal(twelve, l, 'p13')).toMatch(/at most 12 plots/);
        const moved = placePen(twelve, l, 'p1', 3);
        expect('pens' in moved && moved.pens.map((p) => p.plot)).toEqual([2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 11]);
    });

    it('a pen alone in its plot may go to a new plot below: the chart keeps 12 plots, numbered 1 to 12', () => {
        const l = layout(twelve);
        // p12 and p13 share plot 12; p1 is alone in plot 1.
        expect(newPlotRefusal(twelve, l, 'p1')).toBeNull();
        const r = placePen(twelve, l, 'p1', MAX_PLOTS + 1);
        expect('pens' in r && r.pens.map((p) => p.plot)).toEqual([12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 11]);
    });

    it('a chart of more plots (a plot per pen, or saved so) keeps them and moves pens between them', () => {
        const pens = Array.from({ length: 14 }, (_, i) => pen(i + 1));
        const l = layout(pens, 'pen');
        expect(l.plots).toBe(14);
        const r = placePen(pens, l, 'p14', 1);
        expect('pens' in r && r.pens.map((p) => p.plot)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 1]);
        // (Then 13 plots, p1 and p14 sharing one: p1 to a new plot would make 14, which is refused.)
        const after = (r as { pens: PenState[] }).pens;
        expect(layout(after).plots).toBe(13);
        expect(placePen(after, layout(after), 'p1', 14)).toHaveProperty('refusal');
    });

    it('plots set by hand survive a save and a link, also beyond 12 on a chart that has them', () => {
        const r = placePen(twelve, layout(twelve), 'p2', 5);
        const edited = chartOf((r as { pens: PenState[] }).pens);
        const plots = (s: ChartState) => s.pens.map((p) => p.plot);
        expect(plots(saved(edited))).toEqual(plots(edited));
        expect(plots(linked(edited))).toEqual(plots(edited));
        // (An existing chart of 14 plots set by hand opens as it was saved: never merged into its last plot.)
        const existing = chartOf(Array.from({ length: 14 }, (_, i) => pen(i + 1, { plot: i + 1 })));
        expect(plots(saved(existing))).toEqual(plots(existing));
        expect(plots(linked(existing))).toEqual(plots(existing));
        expect(layout(saved(existing).pens).plots).toBe(14);
    });
});

describe('state colours set by hand', () => {
    it('a colour on any state a lane shows survives a save and a link: the longest text a chart keeps fits', () => {
        const longest = chartText('x'.repeat(1_000_000));
        expect(longest.length).toBeLessThanOrEqual(MAX_STATE_KEY);
        const set = withStateColor(undefined, { key: longest, ownKeys: [] }, '#123456');
        expect(set).toEqual({ stateColors: { [longest]: '#123456' } });
        const edited = chartOf([pen(1, { stateColors: (set as { stateColors: Record<string, string> }).stateColors })]);
        expect(saved(edited).pens[0].stateColors).toEqual({ [longest]: '#123456' });
        expect(linked(edited).pens[0].stateColors).toEqual({ [longest]: '#123456' });
    });

    it('a state longer than a chart keeps, or one colour more than a pen keeps, is refused with why', () => {
        const long = 'y'.repeat(MAX_STATE_KEY + 1);
        expect(withStateColor(undefined, { key: long, ownKeys: [] }, '#123456'))
            .toEqual({ refusal: `A colour is kept for a state of at most ${MAX_STATE_KEY} characters; this one has ${MAX_STATE_KEY + 1}.` });
        const full = Object.fromEntries(Array.from({ length: MAX_STATE_COLORS }, (_, i) => [`s${i}`, '#000000']));
        expect(withStateColor(full, { key: 'one more', ownKeys: [] }, '#123456')).toHaveProperty('refusal');
        // (Changing one it has, or taking one away, is never refused.)
        expect(withStateColor(full, { key: 's3', ownKeys: ['s3'] }, '#ffffff')).toHaveProperty('stateColors');
        expect(withStateColor(full, { key: 's3', ownKeys: ['s3'] }, undefined)).toHaveProperty('stateColors');
        // (Every colour a pen may hold opens again.)
        expect(Object.keys(saved(chartOf([pen(1, { stateColors: full })])).pens[0].stateColors!)).toHaveLength(MAX_STATE_COLORS);
    });
});

describe('manual axis scales per plot', () => {
    // Sol's case: a plot per pen, two pressure pens in bar, one near 10, the other near 1,000.
    const pens: AxisPen[] = [
        { id: 'p1', unit: 'bar', side: 'auto', visible: true, discrete: false, data: { mode: 'raw', t: [0, 10], v: [9, 11] } },
        { id: 'p2', unit: 'bar', side: 'auto', visible: true, discrete: false, data: { mode: 'raw', t: [0, 10], v: [900, 1100] } }
    ];

    it('a scale set on the second plot\'s axis scales that plot only, and survives a save and a link', () => {
        const before = layoutAxes(pens, 0, 10, true, {}, 'pen');
        const [a1, a2] = before.axes;
        expect(a1.key).not.toBe(a2.key);
        const axes = withAxisScale({}, before.axes, a2.key, { min: 500, max: 1500 });
        const after = layoutAxes(pens, 0, 10, true, axes, 'pen');
        expect(after.axes.map((a) => [a.manual, a.min, a.max])).toEqual([[false, a1.min, a1.max], [true, 500, 1500]]);
        const chart = chartOf([pen(1, { unit: 'bar' }), pen(2, { unit: 'bar' })], { plotMode: 'pen', axes });
        expect(saved(chart).axes).toEqual(axes);
        expect(linked(chart).axes).toEqual(axes);
    });

    it('a chart scaled by unit before plots had keys keeps that scale on every plot, until one is changed', () => {
        const legacy = { bar: { min: 0, max: 2000 } };
        const before = layoutAxes(pens, 0, 10, true, legacy, 'pen');
        expect(before.axes.map((a) => [a.manual, a.min, a.max, a.scaleKey])).toEqual([[true, 0, 2000, 'bar'], [true, 0, 2000, 'bar']]);
        // A wheel on the first plot's axis: the second keeps the scale it had, under its own key.
        const axes = withAxisScale(legacy, before.axes, before.axes[0].key, { min: 5, max: 15 });
        expect(axes).toEqual({ [before.axes[1].key]: { min: 0, max: 2000 }, [before.axes[0].key]: { min: 5, max: 15 } });
        const after = layoutAxes(pens, 0, 10, true, axes, 'pen');
        expect(after.axes.map((a) => [a.min, a.max])).toEqual([[5, 15], [0, 2000]]);
        // Reset of the first: automatic again, the second as it was.
        const reset = withAxisScale(axes, after.axes, after.axes[0].key, null);
        expect(reset).toEqual({ [before.axes[1].key]: { min: 0, max: 2000 } });
    });

    it('a scale set on a plot goes with that plot when a pen moves and the plots are numbered again', () => {
        // Plots set by hand: p1 on 1, p2 on 2, p3 on 3, the third scaled; p1 moves to plot 2, so plot 3 becomes 2.
        const three = [pen(1, { unit: 'bar', plot: 1 }), pen(2, { unit: 'bar', plot: 2 }), pen(3, { unit: 'bar', plot: 3 })];
        const r = placePen(three, layout(three), 'p1', 2, { 'c:3|bar': { min: 1, max: 2 }, 'c:1|bar': { min: 3, max: 4 }, bar: { min: 0, max: 9 } }, 'custom');
        expect('pens' in r && r.pens.map((p) => p.plot)).toEqual([1, 1, 2]);
        expect('axes' in r && r.axes).toEqual({ 'c:2|bar': { min: 1, max: 2 }, bar: { min: 0, max: 9 } });
        // From a plot per pen: the scale of p3's plot becomes that of the plot p3 is in by hand.
        const own = placePen(three, layout(three, 'pen'), 'p1', 2, { 'p:p3|bar': { min: 1, max: 2 } }, 'pen');
        expect('axes' in own && own.axes).toEqual({ 'c:2|bar': { min: 1, max: 2 } });
        const placed = (own as { pens: PenState[] }).pens;
        const after = layoutAxes(placed.map((p): AxisPen => ({ id: p.id, unit: 'bar', side: 'auto', visible: true, discrete: false, plot: p.plot })),
            0, 10, true, (own as { axes: Record<string, { min: number; max: number }> }).axes, 'custom');
        expect(after.axes.map((a) => [a.penIds, a.manual])).toEqual([[['p1', 'p2'], false], [['p3'], true]]);
    });

    it('one plot and a plot per unit keep their scales under the unit, as charts always did', () => {
        expect(layoutAxes(pens, 0, 10, false, {}).axes.map((a) => a.key)).toEqual(['bar']);
        expect(layoutAxes(pens, 0, 10, true, {}, 'unit').axes.map((a) => a.key)).toEqual(['bar']);
    });
});
