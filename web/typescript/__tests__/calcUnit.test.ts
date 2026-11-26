import { unitOf } from '../chart/calc';

const units: Record<string, string> = { p1: 'm³/h', p2: 'm³/h', p3: 'bar', p4: '' };
const u = (expr: string) => unitOf(expr, (name) => units[name]);

describe('the unit of a calculated pen', () => {
    it('keeps the unit through offsets, scales, sums and averages of one unit', () => {
        expect(u('offset({p1}, -10)')).toBe('m³/h');
        expect(u('{p1} - 10')).toBe('m³/h');
        expect(u('{p1} * 2')).toBe('m³/h');
        expect(u('{p1} + {p2}')).toBe('m³/h');
        expect(u('avg({p1}, {p2})')).toBe('m³/h');
        expect(u('abs(-{p1})')).toBe('m³/h');
    });
    it('turns derivatives into rates and deltas into differences', () => {
        expect(u('derivative({p1})')).toBe('m³/h/s');
        expect(u('derivative({p3}, 3600)')).toBe('bar/h');
        expect(u('delta({p3})')).toBe('Δ bar');
    });
    it('has no unit for mixed units, products of pens, or a typing mistake', () => {
        expect(u('{p1} + {p3}')).toBe('');
        expect(u('avg({p1}, {p3})')).toBe('');
        expect(u('{p1} * {p2}')).toBe('');
        expect(u('{p1} +')).toBe('');
        expect(u('{p4} * 3')).toBe('');
    });
});
