import { calculate, evaluationOrder, ExprError, FUNCTIONS, parse, references, renameReference, truthy, unitOf } from '../chart/expr';
import { BAD, GAP, PenData } from '../chart/series';

const a: PenData = { mode: 'raw', t: [0, 1000, 2000, 3000], v: [0, 10, 30, 60] };
const b: PenData = { mode: 'raw', t: [500, 2500], v: [1, 2] };
const data: Record<string, PenData> = { a, b, Flow: a };
const resolve = (n: string) => {
    const d = data[n];
    if (!d) throw new ExprError(`No input ${n}`);
    return d;
};

describe('the expression language (Ignition\'s, with trend functions)', () => {
    test('precedence: power over sign over product over sum over comparison over and over or', () => {
        expect(references(parse('{a} + 2 * {b} ^ 2'))).toEqual(['a', 'b']);
        expect(calculate('{a} + 2 * 3 ^ 2', resolve).v).toEqual([18, 28, 48, 78]);
        expect(calculate('-{a} - -1', resolve).v).toEqual([1, -9, -29, -59]);
        expect(calculate('({a} + 10) / 2', resolve).v).toEqual([5, 10, 20, 35]);
        expect(calculate('-2 ^ 2 + {a} * 0', resolve).v[0]).toBe(-4);
        expect(calculate('2 ^ 3 ^ 2 + {a} * 0', resolve).v[0]).toBe(512);
        expect(calculate('{a} > 5 && {a} < 50 || {a} = 0', resolve).v).toEqual([1, 1, 1, 0]);
        expect(calculate('{a} % 7', resolve).v).toEqual([0, 3, 2, 4]);
    });

    test('== reads as =, <> as !=, and the words true, false and null are values', () => {
        expect(calculate('{a} == 10', resolve).v).toEqual(calculate('{a} = 10', resolve).v);
        expect(calculate('{a} <> 10', resolve).v).toEqual([1, 0, 1, 1]);
        expect(calculate('if(true, {a}, 0)', resolve).v).toEqual(a.v);
        expect(calculate('!false && {a} > 0', resolve).v).toEqual([0, 1, 1, 1]);
        expect(calculate('isNull(null) + {a} * 0', resolve).v).toEqual([1, 1, 1, 1]);
    });

    test('Ignition\'s functions, in any letters', () => {
        expect(calculate('abs({a} - 20)', resolve).v).toEqual([20, 10, 10, 40]);
        expect(calculate('ROUND({a} / 7, 1)', resolve).v).toEqual([0, 1.4, 4.3, 8.6]);
        expect(calculate('floor({a} / 7) + ceil({a} / 7)', resolve).v).toEqual([0, 3, 9, 17]);
        expect(calculate('sqrt({a})', resolve).v[2]).toBeCloseTo(Math.sqrt(30));
        expect(calculate('pow({a}, 2)', resolve).v).toEqual([0, 100, 900, 3600]);
        expect(calculate('log10({a} + 90)', resolve).v[1]).toBe(2);
        expect(calculate('exp({a} * 0)', resolve).v).toEqual([1, 1, 1, 1]);
        expect(calculate('log({a})', resolve).q![0]).toBe(BAD);
        expect(calculate('if({a} > 20, 1, 2)', resolve).v).toEqual([2, 2, 1, 1]);
        expect(calculate('coalesce(null, {a})', resolve).v).toEqual(a.v);
        // (A series not started yet, or with no rows: the fallback stands in until it starts.)
        const lab: PenData = { mode: 'raw', t: [a.t[1]], v: [100] };
        const none: PenData = { mode: 'raw', t: [], v: [] };
        const pick = (ref: string) => (ref === 'Lab' ? lab : ref === 'None' ? none : a);
        expect(calculate('coalesce({Lab}, {Online})', pick).v[0]).toBe(a.v[0]);
        expect(calculate('coalesce({None}, {Online})', pick).v).toEqual(a.v);
        // (isNull is sure of its answer: good where the value it tests is bad or a gap.)
        const spotty: PenData = { mode: 'raw', t: [0, 1000, 2000, 3000], v: [5, 0, null, 7], q: [192, BAD, GAP, 192] };
        const n = calculate('isNull({Lab})', () => spotty);
        expect(n.v).toEqual([0, 1, 1, 0]);
        expect(n.q).toBeUndefined();
        // (Once it has a value, a gap of the fallback before the other starts is a gap.)
        const online: PenData = { mode: 'raw', t: [0, 500, 3000], v: [1, null, 3] };
        const late: PenData = { mode: 'raw', t: [2000], v: [9] };
        const r = calculate('coalesce({Late}, {On})', (ref) => (ref === 'Late' ? late : online));
        expect(r.t).toEqual([0, 500, 2000, 3000]);
        expect(r.v).toEqual([1, null, 9, 9]);
        expect(Object.fromEntries([...FUNCTIONS.values()].map((f) => [f.name, f.from]))).toMatchObject({
            if: 'ignition', abs: 'ignition', min: 'ignition', max: 'ignition', round: 'ignition', floor: 'ignition', ceil: 'ignition',
            sqrt: 'ignition', pow: 'ignition', log: 'ignition', log10: 'ignition', exp: 'ignition', coalesce: 'ignition', isNull: 'ignition',
            derivative: 'trend', delta: 'trend', previous: 'trend', movingAvg: 'trend'
        });
    });

    test('two pens align on every timestamp of both, each holding its value', () => {
        const s = calculate('{a} + {b}', resolve);
        expect(s.t).toEqual([500, 1000, 2000, 2500, 3000]);
        expect(s.v).toEqual([1, 11, 31, 32, 62]);
        expect(calculate('max({a}, {b})', resolve).v).toEqual([1, 10, 30, 30, 60]);
        expect(calculate('min({a}, {b}, 5)', resolve).v).toEqual([0, 1, 1, 2, 2]);
    });

    test('an input whose values were cut short, skipped or reduced makes the result so, so its Count says at least', () => {
        const d = { mode: 'raw' as const, t: [0, 10, 20], v: [1, 2, 3] };
        expect(calculate('{a}', () => ({ ...d, overrun: true }))).toMatchObject({ v: [1, 2, 3], overrun: true });
        expect(calculate('{a} + {b}', (n) => (n === 'b' ? { ...d, truncated: true } : d))).toMatchObject({ truncated: true });
        expect(calculate('{a}', () => ({ ...d, reduced: true }))).toMatchObject({ reduced: true });
        const plain = calculate('{a}', () => d);
        expect([plain.truncated, plain.overrun, plain.reduced]).toEqual([undefined, undefined, undefined]);
    });

    test('trend functions run on the pen\'s own points', () => {
        expect(calculate('derivative({a})', resolve)).toMatchObject({ t: [1000, 2000, 3000], v: [10, 20, 30] });
        expect(calculate('derivative({a}, 3600)', resolve).v).toEqual([36000, 72000, 108000]);
        expect(calculate('delta({a})', resolve).v).toEqual([10, 20, 30]);
        expect(calculate('previous({a})', resolve)).toMatchObject({ t: [1000, 2000, 3000], v: [0, 10, 30] });
        expect(calculate('movingAvg({a}, 2)', resolve).v).toEqual([0, 5, 20, 45]);
        // (A change of state: the trend function's own points, then aligned with the pen.)
        expect(calculate('{a} != previous({a})', resolve).v).toEqual([1, 1, 1]);
    });

    test('text in quotes compares as written, and joins with +', () => {
        const s: PenData = { mode: 'raw', t: [0, 1, 2], v: ['Running', 'Stopped', 'running'] };
        const r = (expr: string) => calculate(expr, () => s);
        expect(r('{S} = "Running"').v).toEqual([1, 0, 0]);
        expect(r('{S} != \'Running\'').v).toEqual([0, 1, 1]);
        expect(r('"Pump " + {S}').v).toEqual(['Pump Running', 'Pump Stopped', 'Pump running']);
        expect(truthy('false')).toBe(false);
        expect(truthy('0')).toBe(false);
        expect(truthy('Running')).toBe(true);
    });

    test('gaps and a division by zero are no numbers', () => {
        const gap: PenData = { mode: 'raw', t: [0, 1000], v: [1, null], q: [0, GAP] };
        const r = calculate('{g} / {a}', (n) => (n === 'g' ? gap : a));
        expect(r.v[0]).toBeNull();
        expect(r.q).toBeDefined();
        expect(calculate('{a} / 0', resolve).v.every((x) => x === null)).toBe(true);
    });

    test('a result is as good as the worst sample it comes from', () => {
        const u = { mode: 'raw' as const, t: [0, 1000, 2000], v: [1, 2, 4], q: [0, 1, 0] };
        const g = { mode: 'raw' as const, t: [0, 1000, 2000], v: [10, 10, 10] };
        const d = calculate('delta({u})', (n) => (n === 'u' ? u : g));
        expect(d.v).toEqual([1, 2]);
        expect(d.q).toEqual([1, 1]);
        expect(calculate('{u} + {g}', (n) => (n === 'u' ? u : g)).q).toEqual([0, 1, 0]);
        expect(calculate('{g} * 2', () => g).q).toBeUndefined();
    });

    test('a constant holds over the span it is given, and needs one', () => {
        expect(calculate('50', resolve, { span: { start: 10, end: 20 } })).toEqual({ mode: 'raw', t: [10, 20], v: [50, 50] });
        expect(() => calculate('1 + 2', resolve)).toThrow(/at least one pen/);
    });

    test('over aggregated data: slice averages, with a band where the expression keeps order', () => {
        const agg: PenData = { mode: 'agg', t: [0, 60_000], v: [5, 20], min: [2, 10], max: [8, 30] };
        const r = calculate('{x} * 2 + 1', () => agg);
        expect(r).toMatchObject({ mode: 'agg', v: [11, 41], min: [5, 21], max: [17, 61] });
        expect(calculate('-{x}', () => agg)).toMatchObject({ min: [-8, -30], max: [-2, -10] });
        expect(calculate('abs({x} - 5)', () => agg)).toMatchObject({ min: [0, 5], max: [3, 25] });
        // (A comparison over a slice that straddles it: maybe true, as conditions read it.)
        expect(calculate('{x} > 6', () => agg)).toMatchObject({ v: [0, 1], min: [0, 1], max: [1, 1] });
    });

    test('errors say what is wrong and where', () => {
        expect(() => parse('')).toThrow(ExprError);
        expect(() => parse('{a} +')).toThrow(/ends too early/);
        expect(() => parse('foo({a})')).toThrow(/Unknown function/);
        for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'valueOf']) {
            expect(() => parse(`${name}({a})`)).toThrow(/Unknown function/);
        }
        expect(() => parse('delta({a}, 2)')).toThrow(/takes 1/);
        expect(() => parse('{a')).toThrow(/closing/);
        expect(() => parse('"open')).toThrow(/closing/);
        expect(() => parse('{a} $ 2')).toThrow(/Unexpected/);
        expect(() => calculate('{nope}', resolve)).toThrow(/No input/);
        expect(() => calculate('derivative({a}, {b})', resolve)).toThrow(/must be a number/);
        try {
            parse('{a} + * 2');
        } catch (e) {
            expect((e as ExprError).at).toBe(6);
        }
    });

    test('renaming an input renames it in the expression, in any letters, and nothing else', () => {
        expect(renameReference('{Flow} + { flow } * flow + {Flow2}', 'FLOW', 'Pump2/Flow')).toBe('{Pump2/Flow} + {Pump2/Flow} * flow + {Flow2}');
        // (Braces in a text in quotes are that text: left as they are.)
        expect(renameReference('{Alias} = "{Alias}" || {Alias} = \'{alias}\'', 'alias', 'Status')).toBe('{Status} = "{Alias}" || {Status} = \'{alias}\'');
        expect(renameReference('{a} = "open', 'a', 'b')).toBe('{b} = "open');
    });

    test('evaluation order puts inputs first and finds cycles', () => {
        const refs: Record<string, string[]> = { c1: ['c2'], c2: ['p1'], c3: ['c4'], c4: ['c3'] };
        const r = evaluationOrder(['c1', 'c2', 'c3', 'c4'], (id) => refs[id] ?? []);
        expect(r.order).toEqual(['c2', 'c1']);
        expect(r.cyclic.sort()).toEqual(['c3', 'c4']);
    });
});

describe('the unit of a calculated pen', () => {
    const units: Record<string, string> = { p1: 'm³/h', p2: 'm³/h', p3: 'bar', p4: '' };
    const u = (expr: string) => unitOf(expr, (name) => units[name]);

    test('kept through offsets, scales, sums and the math that keeps a unit', () => {
        expect(u('{p1} - 10')).toBe('m³/h');
        expect(u('{p1} * 2')).toBe('m³/h');
        expect(u('{p1} + {p2}')).toBe('m³/h');
        expect(u('max({p1}, {p2})')).toBe('m³/h');
        expect(u('abs(-{p1})')).toBe('m³/h');
        expect(u('round({p1}, 1)')).toBe('m³/h');
        expect(u('movingAvg({p1}, 600)')).toBe('m³/h');
    });

    test('derivatives are rates and deltas differences', () => {
        expect(u('derivative({p1})')).toBe('m³/h/s');
        expect(u('derivative({p3}, 3600)')).toBe('bar/h');
        expect(u('delta({p3})')).toBe('Δ bar');
    });

    test('none for mixed units, products of pens, comparisons or a typing mistake', () => {
        expect(u('{p1} + {p3}')).toBe('');
        expect(u('{p1} * {p2}')).toBe('');
        expect(u('{p1} > 3')).toBe('');
        expect(u('{p1} +')).toBe('');
        expect(u('{p4} * 3')).toBe('');
    });
});

describe('the functions of charts saved before the expression language', () => {
    const { parse } = require('../chart/expr') as typeof import('../chart/expr');
    // (Where in the text each name stands is left out: only the shape counts.)
    const shape = (src: string) => JSON.parse(JSON.stringify(parse(src), (k, v) => (k === 'at' ? undefined : v)));
    test('offset, scale, sum and avg read as the operators they stand for', () => {
        expect(shape('offset({a}, 2)')).toEqual(shape('{a} + 2'));
        expect(shape('scale({a}, 1000)')).toEqual(shape('{a} * 1000'));
        expect(shape('sum({a}, {b}, {c})')).toEqual(shape('{a} + {b} + {c}'));
        expect(shape('avg({a}, {b})')).toEqual(shape('({a} + {b}) / 2'));
    });
});
