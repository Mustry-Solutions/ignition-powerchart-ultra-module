import { axisDecimals, formatAxis } from '../chart/options';

describe('axis labels', () => {
    it('have the decimals of the tick step, the same for every label', () => {
        // 100.735 to 100.745 in about five steps: a step of 0.002, three decimals each.
        const d = axisDecimals(0.01, 5);
        expect(d).toBe(3);
        expect([100.735, 100.74, 100.745].map((v) => formatAxis(v, d))).toEqual(['100.735', '100.740', '100.745']);
        expect(axisDecimals(100, 5)).toBe(0);
        expect(axisDecimals(1, 4)).toBe(1);
        expect(formatAxis(12345.5, 0)).toBe('12,346');
    });
});

describe('the time axis on tiles', () => {
    const { buildOption } = require('../chart/options') as typeof import('../chart/options');
    const { layoutAxes } = require('../chart/axes') as typeof import('../chart/axes');
    const { geometry, TILE_MIN_PLOT, BOTTOM } = require('../chart/layout') as typeof import('../chart/layout');
    const { fromWallTime } = require('../chart/format') as typeof import('../chart/format');
    const tz = 'Europe/Brussels';
    const start = fromWallTime({ year: 2026, month: 11, day: 26, hour: 0, minute: 0, second: 0, ms: 0 }, tz);
    const end = fromWallTime({ year: 2026, month: 11, day: 27, hour: 0, minute: 0, second: 0, ms: 0 }, tz);
    const data = { mode: 'raw' as const, t: [start, end], v: [1, 2] };
    const xLabel = (width: number, right: boolean) => {
        const pens = [{ id: 'a', unit: 'bar', side: 'left' as const, visible: true, discrete: false, data },
            ...(right ? [{ id: 'b', unit: '°C', side: 'right' as const, visible: true, discrete: false, data }] : [])];
        const layout = layoutAxes(pens, start, end, false, {});
        const option = buildOption({ pens: pens.map((p) => ({ ...p, name: p.id, color: '#2a78d6', dash: 'solid' as const, line: 'linear' as const })),
            layout, geometry: geometry(width, 260, layout), start, end, until: end, tz, markers: 'auto', band: false, notes: [], alarms: [] });
        const x = (option.xAxis as Array<{ axisLabel: { show: boolean; formatter(v: number): string; alignMaxLabel?: string } }>)[0].axisLabel;
        return { end: x.formatter(end), align: x.alignMaxLabel };
    };

    test('a day\'s end tick is labelled on every tile, drawn inward, with or without a right axis', () => {
        expect(xLabel(600, false)).toEqual({ end: '00:00\nFri 27 Nov', align: 'right' });
        expect(xLabel(600, true)).toEqual({ end: '00:00\nFri 27 Nov', align: 'right' });
    });

    test('a short tile\'s plots fit its height and keep the row for the date', () => {
        const pens = ['a', 'b', 'c'].map((id, k) => ({ id, unit: ['bar', '°C', '%'][k], side: 'auto' as const, visible: true, discrete: false, data }));
        const layout = layoutAxes(pens, start, end, true, {}, 'unit');
        const g = geometry(420, 240, layout, 0, TILE_MIN_PLOT);
        expect(g.height).toBe(240);
        expect(g.timeAxis.height).toBeGreaterThanOrEqual(BOTTOM);
        // A full chart scrolls instead, its plots no shorter than 60 px.
        expect(geometry(420, 240, layout).height).toBeGreaterThan(240);
    });
});
