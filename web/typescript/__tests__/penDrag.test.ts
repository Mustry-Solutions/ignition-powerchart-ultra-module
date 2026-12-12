import { penDropped, setPenDrag } from '../component/penDrag';

/** A drag's data as the browser keeps it, by type. */
const drag = () => {
    const kept = new Map<string, string>();
    return { dataTransfer: { setData: (k: string, v: string) => kept.set(k, v), getData: (k: string) => kept.get(k) ?? '' } as unknown as DataTransfer };
};

describe('a pen dragged', () => {
    test('is taken only by the chart it comes from: two charts on a page both have a p1', () => {
        const e = drag();
        setPenDrag(e, 'pcuA', 'p1');
        expect(penDropped(e, 'pcuA')).toBe('p1');
        expect(penDropped(e, 'pcuB')).toBeNull();
        // (Nothing of a pen: none.)
        expect(penDropped(drag(), 'pcuA')).toBeNull();
    });
});
