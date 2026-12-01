import { AxisPen, layoutAxes } from '../chart/axes';
import { buildOption } from '../chart/options';
import { geometry } from '../chart/layout';

const pen = (id: string, unit: string, extra: Partial<AxisPen> = {}): AxisPen =>
    ({ id, unit, side: 'auto', visible: true, discrete: false, ...extra });

describe('plot layouts', () => {
    const pens = [pen('a', 'm³/h'), pen('b', 'bar'), pen('c', 'm³/h'), pen('d', '', { discrete: true })];

    it('one plot: an axis per unit, alternating sides', () => {
        const l = layoutAxes(pens, 0, 10, false, {});
        expect(l.plots).toBe(1);
        expect(l.axes.map((a) => [a.unit, a.side, a.plot])).toEqual([['m³/h', 'left', 0], ['bar', 'right', 0]]);
        expect(l.lanes).toEqual(['d']);
    });

    it('a plot per unit keeps pens of one unit together', () => {
        const l = layoutAxes(pens, 0, 10, true, {}, 'unit');
        expect(l.plots).toBe(2);
        expect(l.axes.map((a) => [a.unit, a.plot, a.penIds])).toEqual([['m³/h', 0, ['a', 'c']], ['bar', 1, ['b']]]);
    });

    it('a plot per pen gives the same unit two axes', () => {
        const l = layoutAxes(pens, 0, 10, true, {}, 'pen');
        expect(l.plots).toBe(3);
        expect(l.axes.map((a) => [a.unit, a.plot, a.side])).toEqual([['m³/h', 0, 'left'], ['bar', 1, 'left'], ['m³/h', 2, 'left']]);
    });

    it('custom plots follow each pen, in plot order, with units side by side within a plot', () => {
        const l = layoutAxes([pen('a', 'm³/h', { plot: 2 }), pen('b', 'bar', { plot: 1 }), pen('c', '°C', { plot: 2 })], 0, 10, true, {}, 'custom');
        expect(l.plots).toBe(2);
        expect(l.axes.map((a) => [a.unit, a.plot, a.side])).toEqual([['bar', 0, 'left'], ['m³/h', 1, 'left'], ['°C', 1, 'right']]);
    });

    it('a plot with only hidden pens takes no room', () => {
        const l = layoutAxes([pen('a', 'x', { plot: 1 }), pen('b', 'y', { plot: 2, visible: false }), pen('c', 'z', { plot: 3 })], 0, 10, true, {}, 'custom');
        expect(l.plots).toBe(2);
        expect(l.axes.map((a) => a.plot)).toEqual([0, 1]);
    });

    it('the chart option puts each pen on its own plot axis when units repeat', () => {
        const data = { t: [0, 10], v: [1, 2] } as never;
        const axisPens = [pen('a', 'm³/h', { data }), pen('c', 'm³/h', { data })];
        const layout = layoutAxes(axisPens, 0, 10, true, {}, 'pen');
        const g = geometry(800, 400, layout);
        const option = buildOption({
            pens: axisPens.map((p) => ({ id: p.id, name: p.id, unit: p.unit, color: '#000', dash: 'solid', visible: true, discrete: false,
                line: 'linear', data: p.data })) as never,
            layout, geometry: g, start: 0, end: 10, until: 10, tz: 'UTC', markers: 'auto', band: true, notes: [], alarms: []
        }) as { yAxis: Array<{ gridIndex: number }>; series: Array<{ id: string; yAxisIndex: number }> };
        expect(option.yAxis.map((y) => y.gridIndex)).toEqual([0, 1]);
        const idx = (id: string) => option.series.find((x) => x.id.endsWith(id) && !x.id.startsWith('overlay'))!.yAxisIndex;
        expect([idx('a'), idx('c')]).toEqual([0, 1]);
    });
});
