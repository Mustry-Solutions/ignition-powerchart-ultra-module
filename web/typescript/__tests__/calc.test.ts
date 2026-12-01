import { CALC_PRESETS, calculate, CalcError, evaluationOrder, parse, penDependencies, penReads, references } from '../chart/calc';
import { PenData } from '../chart/series';

const a: PenData = { mode: 'raw', t: [0, 1000, 2000, 3000], v: [0, 10, 30, 60] };
const b: PenData = { mode: 'raw', t: [500, 2500], v: [1, 2] };
const pens: Record<string, PenData> = { p1: a, p2: b, Flow: a };
const resolve = (n: string) => {
    const d = pens[n];
    if (!d) throw new CalcError(`No pen ${n}`);
    return d;
};

describe('calculated pens', () => {
    test('parse precedence and references', () => {
        expect(references(parse('{p1} + 2 * {p2} ^ 2'))).toEqual(['p1', 'p2']);
        expect(calculate('{p1} + 2 * 3 ^ 2', resolve).v).toEqual([18, 28, 48, 78]);
        expect(calculate('-{p1} - -1', resolve).v).toEqual([1, -9, -29, -59]);
        expect(calculate('({p1} + 10) / 2', resolve).v).toEqual([5, 10, 20, 35]);
    });

    test('derivative per second and per hour, delta', () => {
        expect(calculate('derivative({p1})', resolve)).toMatchObject({ t: [1000, 2000, 3000], v: [10, 20, 30] });
        expect(calculate('derivative({p1}, 3600)', resolve).v).toEqual([36000, 72000, 108000]);
        expect(calculate('delta({p1})', resolve).v).toEqual([10, 20, 30]);
    });

    test('offset, scale, abs, min, max, avg', () => {
        expect(calculate('offset({p1}, -5)', resolve).v).toEqual([-5, 5, 25, 55]);
        expect(calculate('scale({p1}, 0.1)', resolve).v.map((x) => Math.round((x as number) * 10) / 10)).toEqual([0, 1, 3, 6]);
        expect(calculate('abs({p1} - 20)', resolve).v).toEqual([20, 10, 10, 40]);
    });

    test('sum aligns on every timestamp of both pens, each holding its value', () => {
        const s = calculate('sum({p1}, {p2})', resolve);
        expect(s.t).toEqual([500, 1000, 2000, 2500, 3000]);
        expect(s.v).toEqual([1, 11, 31, 32, 62]);
        expect(calculate('max({p1}, {p2})', resolve).v).toEqual([1, 10, 30, 30, 60]);
        expect(calculate('avg({p1}, {p2})', resolve).v).toEqual([0.5, 5.5, 15.5, 16, 31]);
    });

    test('references by pen name', () => {
        expect(calculate('{Flow} * 2', resolve).v).toEqual([0, 20, 60, 120]);
    });

    test('gaps and division by zero become bad points, not numbers', () => {
        const gap: PenData = { mode: 'raw', t: [0, 1000], v: [1, null] };
        const r = calculate('{g} / {p1}', (n) => (n === 'g' ? gap : a));
        expect(r.v[0]).toBeNull();
        expect(r.q).toBeDefined();
        expect(calculate('{p1} / 0', resolve).v.every((x) => x === null)).toBe(true);
    });

    test('errors say what is wrong', () => {
        expect(() => parse('')).toThrow(CalcError);
        expect(() => parse('{p1} +')).toThrow(/ends too early/);
        expect(() => parse('foo({p1})')).toThrow(/Unknown function/);
        // Names every object has are no functions of an expression.
        for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
            expect(() => parse(`${name}({p1})`)).toThrow(/Unknown function/);
            expect(() => calculate(`${name}({p1})`, resolve)).toThrow(CalcError);
        }
        expect(() => parse('delta({p1}, 2)')).toThrow(/takes 1/);
        expect(() => parse('{p1')).toThrow(/closing/);
        expect(() => calculate('1 + 2', resolve)).toThrow(/at least one pen/);
        expect(() => calculate('{nope}', resolve)).toThrow(/No pen/);
        expect(() => calculate('scale({p1}, {p2})', resolve)).toThrow(/must be a number/);
        expect(() => parse('{p1} $ 2')).toThrow(/Unexpected/);
    });

    test('evaluation order puts inputs first and finds cycles', () => {
        const refs: Record<string, string[]> = { c1: ['c2'], c2: ['p1'], c3: ['c4'], c4: ['c3'] };
        const r = evaluationOrder(['c1', 'c2', 'c3', 'c4'], (id) => refs[id] ?? []);
        expect(r.order).toEqual(['c2', 'c1']);
        expect(r.cyclic.sort()).toEqual(['c3', 'c4']);
    });

    test('a result is as good as the worst sample it comes from', () => {
        const a = { mode: 'raw' as const, t: [0, 1000, 2000], v: [1, 2, 4], q: [0, 1, 0] };
        const b = { mode: 'raw' as const, t: [0, 1000, 2000], v: [10, 10, 10] };
        const d = calculate('delta({a})', (n) => (n === 'a' ? a : b));
        expect(d.v).toEqual([1, 2]);
        expect(d.q).toEqual([1, 1]);
        const s = calculate('{a} + {b}', (n) => (n === 'a' ? a : b));
        expect(s.q).toEqual([0, 1, 0]);
        expect(calculate('scale({b}, 2)', () => b).q).toBeUndefined();
    });
});

describe('the ready-made calculations', () => {
    test('each leads with a worked example in the pens\' names and unit', () => {
        const ex = (label: string, u = 'm³/h') => CALC_PRESETS.find((p) => p.label === label)!.example('Line1/Flow', 'Line2/Flow', u);
        expect(ex('Derivative (per hour)')).toBe('How fast Line1/Flow changes each hour: rising from 100 m³/h to 112 m³/h in 30 minutes gives 24 m³/h/h.');
        expect(ex('Difference')).toBe('Line1/Flow minus Line2/Flow at each moment: 100 m³/h and 40 m³/h give 60 m³/h.');
        expect(ex('Sum', '')).toBe('Line1/Flow plus Line2/Flow at each moment: 100 and 40 give 140.');
        expect(ex('Scale')).toContain('Change the 1 in the expression to your factor.');
        // Every preset has one, and none uses a dash for punctuation.
        CALC_PRESETS.forEach((p) => expect(p.example('A', 'B', 'bar')).not.toMatch(/[\u2013\u2014]/));
    });
});

describe('the pens a chart needs', () => {
    const pens = [
        { id: 'p1', kind: 'tag', visible: false },
        { id: 'p2', kind: 'tag', visible: false },
        { id: 'p3', kind: 'calc', visible: false, expr: '{p1} * 2' },
        { id: 'p4', kind: 'calc', visible: true, expr: '{p3} + {Flow}' },
        { id: 'p5', kind: 'tag', visible: true },
        { id: 'p6', kind: 'calc', visible: true, expr: '{p6} +' },
        { id: 'p7', kind: 'tag', visible: false }
    ];
    const byName: Record<string, string> = { Flow: 'p2' };
    const resolve = (ref: string) => pens.find((p) => p.id === (byName[ref] ?? ref.replace(/^#/, '')));

    test('visible pens and every input of a visible calculation, at any depth, by id or by name', () => {
        expect([...penDependencies(pens, resolve)].sort()).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
    });

    test('a hidden calculation needs nothing, nor does an expression that does not parse', () => {
        const hidden = pens.map((p) => ({ ...p, visible: p.id === 'p6' }));
        expect([...penDependencies(hidden, resolve)]).toEqual(['p6']);
    });

    test('a calculation that refers to itself ends', () => {
        const loop = [{ id: 'a', kind: 'calc', visible: true, expr: '{b}' }, { id: 'b', kind: 'calc', visible: false, expr: '{a}' }];
        expect([...penDependencies(loop, (r) => loop.find((p) => p.id === r))].sort()).toEqual(['a', 'b']);
    });
});

describe('what a chart reads for its pens', () => {
    // p1 a line, p2 visible bars, p3 hidden bars, p4 hidden bars a visible calculation uses,
    // p5 a hidden line a visible calculation uses, p6 that calculation.
    const pens = [
        { id: 'p1', kind: 'tag', visible: true },
        { id: 'p2', kind: 'tag', visible: true, bars: true },
        { id: 'p3', kind: 'tag', visible: false, bars: true },
        { id: 'p4', kind: 'tag', visible: false, bars: true },
        { id: 'p5', kind: 'tag', visible: false },
        { id: 'p6', kind: 'calc', visible: true, expr: '{p4} + {p5}' }
    ];
    const resolve = (r: string) => pens.find((p) => p.id === r);
    const reads = penReads(pens, resolve, (p) => !!p.bars);

    test('a pen drawn as bars reads its bars, never its history as well', () => {
        expect(reads.bars.has('p2')).toBe(true);
        expect(reads.history.has('p2')).toBe(false);
        expect([...reads.history].sort()).toEqual(['p1', 'p5', 'p6']);
    });

    test('a hidden bar pen is read only when a visible calculation uses it (from its bars)', () => {
        expect(reads.bars.has('p3')).toBe(false);
        expect(reads.history.has('p3')).toBe(false);
        expect(reads.bars.has('p4')).toBe(true);
        expect(reads.history.has('p4')).toBe(false);
    });

    test('together the same pens as penDependencies, which an export reads', () => {
        expect([...reads.history, ...reads.bars].sort()).toEqual([...penDependencies(pens, resolve)].sort());
        // With the calculation hidden, its inputs are not read at all.
        const hidden = pens.map((p) => (p.id === 'p6' ? { ...p, visible: false } : p));
        const r = penReads(hidden, (x) => hidden.find((p) => p.id === x), (p) => !!p.bars);
        expect([...r.history]).toEqual(['p1']);
        expect([...r.bars]).toEqual(['p2']);
    });
});
