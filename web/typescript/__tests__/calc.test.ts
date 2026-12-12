import { arrivedWithDerived, derived, inputIds, penDependencies, penReads, usedBy, wouldCycle } from '../chart/calc';

const inp = (...ids: string[]) => ids.map((pen, i) => ({ pen, name: `N${i}` }));

describe('the pens a calculated pen or condition uses', () => {
    test('its inputs, each once; a tag or bound pen uses none', () => {
        expect(derived({ kind: 'calc' })).toBe(true);
        expect(derived({ kind: 'cond' })).toBe(true);
        expect(derived({ kind: 'tag' })).toBe(false);
        expect(inputIds({ kind: 'cond', inputs: inp('p1', 'p2', 'p1') })).toEqual(['p1', 'p2']);
        expect(inputIds({ kind: 'tag', inputs: inp('p1') })).toEqual([]);
    });

    test('an input that would make a pen use itself, also through others, is refused', () => {
        const pens = [
            { id: 'p1', kind: 'tag', visible: true },
            { id: 'c1', kind: 'calc', visible: true, inputs: inp('p1') },
            { id: 'c2', kind: 'calc', visible: true, inputs: inp('c1') },
            { id: 'k1', kind: 'cond', visible: true, inputs: inp('c2') }
        ];
        expect(wouldCycle(pens, 'c1', 'c1')).toBe(true);
        expect(wouldCycle(pens, 'c1', 'c2')).toBe(true);
        expect(wouldCycle(pens, 'c1', 'k1')).toBe(true);
        expect(wouldCycle(pens, 'k1', 'c1')).toBe(false);
        expect(wouldCycle(pens, 'c2', 'p1')).toBe(false);
    });
});

describe('the pens a chart needs', () => {
    const pens = [
        { id: 'p1', kind: 'tag', visible: false },
        { id: 'p2', kind: 'tag', visible: false },
        { id: 'c3', kind: 'calc', visible: false, inputs: inp('p1') },
        { id: 'c4', kind: 'calc', visible: true, inputs: inp('c3', 'p2') },
        { id: 'p5', kind: 'tag', visible: true },
        { id: 'k6', kind: 'cond', visible: false, inputs: inp('p7') },
        { id: 'p7', kind: 'tag', visible: false }
    ];

    test('visible pens and every input of a visible calculation, at any depth (a hidden input is still read)', () => {
        expect([...penDependencies(pens)].sort()).toEqual(['c3', 'c4', 'p1', 'p2', 'p5']);
    });

    test('a hidden condition a view shows is read, with its inputs', () => {
        expect([...penDependencies(pens, ['k6'])].sort()).toEqual(['c3', 'c4', 'k6', 'p1', 'p2', 'p5', 'p7']);
    });

    test('the pens one pen uses, at any depth, hidden or not', () => {
        expect([...usedBy(pens, 'c4')].sort()).toEqual(['c3', 'c4', 'p1', 'p2']);
        expect([...usedBy(pens, 'p5')]).toEqual(['p5']);
    });

    test('a calculation is a reading of a read on its way once the pens it uses came, whatever the others do', () => {
        // (p1 came, p2 and p7 are on their way: c3 over p1 is a reading, c4 over c3 and p2 is not, nor k6 over p7.)
        const waiting = new Set(['p2', 'p7']);
        const ends = new Map([['p1', 100], ['p5', 200]]);
        const out = arrivedWithDerived(pens, ends, (id) => waiting.has(id));
        expect(out.get('c3')).toBe(100);
        expect(out.has('c4')).toBe(false);
        expect(out.has('k6')).toBe(false);
        // (Its inputs came at different ends: it covers the earliest.)
        waiting.delete('p2');
        const both = arrivedWithDerived(pens, new Map([...ends, ['p2', 50]]), (id) => waiting.has(id));
        expect(both.get('c4')).toBe(50);
        // (Of no pen that read asks, say a calculation over bars: what the read covers so far.)
        const bars = arrivedWithDerived([{ id: 'b1', kind: 'tag', visible: false }, { id: 'c1', kind: 'calc', visible: true, inputs: inp('b1') }],
            ends, () => false);
        expect(bars.get('c1')).toBe(200);
        // (No answer came yet: nothing is a reading.)
        expect(arrivedWithDerived(pens, new Map(), () => true).size).toBe(0);
    });

    test('a calculation that uses itself ends', () => {
        const loop = [{ id: 'a', kind: 'calc', visible: true, inputs: inp('b') }, { id: 'b', kind: 'calc', visible: false, inputs: inp('a') }];
        expect([...penDependencies(loop)].sort()).toEqual(['a', 'b']);
    });
});

describe('what a chart reads for its pens', () => {
    // p1 a line, p2 visible bars, p3 hidden bars, p4 hidden bars a visible calculation uses,
    // p5 a hidden line a visible calculation uses, c6 that calculation.
    const pens = [
        { id: 'p1', kind: 'tag', visible: true },
        { id: 'p2', kind: 'tag', visible: true, bars: true },
        { id: 'p3', kind: 'tag', visible: false, bars: true },
        { id: 'p4', kind: 'tag', visible: false, bars: true },
        { id: 'p5', kind: 'tag', visible: false },
        { id: 'c6', kind: 'calc', visible: true, inputs: inp('p4', 'p5') }
    ];
    const reads = penReads(pens, (p) => !!p.bars);

    test('a pen drawn as bars reads its bars, never its history as well', () => {
        expect(reads.bars.has('p2')).toBe(true);
        expect(reads.history.has('p2')).toBe(false);
        expect([...reads.history].sort()).toEqual(['c6', 'p1', 'p5']);
    });

    test('a hidden bar pen is read only when a visible calculation uses it (from its bars)', () => {
        expect(reads.bars.has('p3')).toBe(false);
        expect(reads.history.has('p3')).toBe(false);
        expect(reads.bars.has('p4')).toBe(true);
    });

    test('together the same pens as penDependencies, which an export reads', () => {
        expect([...reads.history, ...reads.bars].sort()).toEqual([...penDependencies(pens)].sort());
        const hidden = pens.map((p) => (p.id === 'c6' ? { ...p, visible: false } : p));
        const r = penReads(hidden, (p) => !!p.bars);
        expect([...r.history]).toEqual(['p1']);
        expect([...r.bars]).toEqual(['p2']);
    });
});
