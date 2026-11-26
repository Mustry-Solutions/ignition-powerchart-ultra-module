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
