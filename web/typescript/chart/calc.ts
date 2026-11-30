/**
 * Calculated pens: an expression over other pens, evaluated in the browser on the data
 * the chart has (and on the raw data of an export). Pure.
 *
 * Grammar: numbers, pen references in braces ({p1} by pen id, or {Pen name}), + - * / ^,
 * unary minus, parentheses, and functions:
 *   derivative(x)        change per second; derivative(x, 3600) per hour
 *   delta(x)             change since the previous point
 *   offset(x, k), scale(x, k)
 *   sum(a, b, ...), avg(a, b, ...), min(a, b, ...), max(a, b, ...), abs(x)
 * Series are combined at every timestamp of any input, each holding its last value.
 */
import { BAD, GAP, GOOD, PenData, Value } from './series';

export type Node =
    | { type: 'num'; value: number }
    | { type: 'ref'; name: string }
    | { type: 'neg'; arg: Node }
    | { type: 'bin'; op: '+' | '-' | '*' | '/' | '^'; left: Node; right: Node }
    | { type: 'call'; fn: string; args: Node[] };

export class CalcError extends Error {}

/** The functions an expression may call with their least and most arguments: a Map, so a name an
 * object has of its own (`constructor`, `__proto__`) is no function. */
const FUNCTIONS = new Map<string, [number, number]>([
    ['derivative', [1, 2]],
    ['delta', [1, 1]],
    ['offset', [2, 2]],
    ['scale', [2, 2]],
    ['sum', [1, 50]],
    ['avg', [1, 50]],
    ['min', [1, 50]],
    ['max', [1, 50]],
    ['abs', [1, 1]]
]);

/**
 * The ready-made calculations. `unit`: the result's unit from its first pen's unit (a rate adds
 * "/s" or "/h"). `example`: what it gives, worked through with the pens' names and the first pen's
 * unit, for the editor to lead with.
 */
export const CALC_PRESETS: Array<{ label: string; expr: (a: string, b: string) => string; inputs: number; unit?: (u: string) => string;
    example: (a: string, b: string, u: string) => string }> = [
    { label: 'Derivative (per second)', expr: (a) => `derivative({${a}})`, inputs: 1, unit: (u) => (u ? `${u}/s` : ''),
        example: (a, _b, u) => `How fast ${a} changes each second: rising from ${v(100, u)} to ${v(160, u)} in one minute gives ${v(1, u ? `${u}/s` : '')}.` },
    { label: 'Derivative (per hour)', expr: (a) => `derivative({${a}}, 3600)`, inputs: 1, unit: (u) => (u ? `${u}/h` : ''),
        example: (a, _b, u) => `How fast ${a} changes each hour: rising from ${v(100, u)} to ${v(112, u)} in 30 minutes gives ${v(24, u ? `${u}/h` : '')}.` },
    { label: 'Delta', expr: (a) => `delta({${a}})`, inputs: 1, unit: (u) => `Δ ${u}`.trim(),
        example: (a, _b, u) => `The change of ${a} since its previous point: ${v(100, u)}, then ${v(104, u)}, then ${v(101, u)} gives 4, then -3.` },
    { label: 'Offset', expr: (a) => `offset({${a}}, 0)`, inputs: 1,
        example: (a, _b, u) => `${a} plus a fixed amount: with offset({…}, 5), ${v(100, u)} shows as ${v(105, u)}. Change the 0 in the expression to your amount.` },
    { label: 'Scale', expr: (a) => `scale({${a}}, 1)`, inputs: 1,
        example: (a, _b, u) => `${a} times a factor: with scale({…}, 2), ${v(100, u)} shows as ${v(200, u)}. Change the 1 in the expression to your factor.` },
    { label: 'Sum', expr: (a, b) => `sum({${a}}, {${b}})`, inputs: 2,
        example: (a, b, u) => `${a} plus ${b} at each moment: ${v(100, u)} and ${v(40, u)} give ${v(140, u)}.` },
    { label: 'Difference', expr: (a, b) => `{${a}} - {${b}}`, inputs: 2, unit: (u) => `Δ ${u}`.trim(),
        example: (a, b, u) => `${a} minus ${b} at each moment: ${v(100, u)} and ${v(40, u)} give ${v(60, u)}.` }
];

/** "100 m³/h", or "100" without a unit. */
function v(n: number, unit: string): string {
    return unit ? `${n} ${unit}` : `${n}`;
}

type Tok = { k: 'num'; v: number } | { k: 'ref'; v: string } | { k: 'id'; v: string } | { k: 'op'; v: string };

function tokenize(src: string): Tok[] {
    const out: Tok[] = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (/\s/.test(c)) {
            i++;
        } else if (c === '{') {
            const j = src.indexOf('}', i);
            if (j < 0) {
                throw new CalcError('A pen reference is missing its closing }.');
            }
            out.push({ k: 'ref', v: src.slice(i + 1, j).trim() });
            i = j + 1;
        } else if (/[0-9.]/.test(c)) {
            const m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(src.slice(i));
            if (!m) {
                throw new CalcError(`Unexpected "${c}".`);
            }
            out.push({ k: 'num', v: parseFloat(m[0]) });
            i += m[0].length;
        } else if (/[A-Za-z_]/.test(c)) {
            const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
            out.push({ k: 'id', v: m[0].toLowerCase() });
            i += m[0].length;
        } else if ('+-*/^(),'.includes(c)) {
            out.push({ k: 'op', v: c });
            i++;
        } else {
            throw new CalcError(`Unexpected "${c}".`);
        }
    }
    return out;
}

export function parse(src: string): Node {
    if (src.length > 2000) {
        throw new CalcError('The expression is too long.');
    }
    const toks = tokenize(src);
    let p = 0;
    const peek = () => toks[p];
    const eat = (v: string) => {
        const t = toks[p];
        if (!t || t.k !== 'op' || t.v !== v) {
            throw new CalcError(`Expected "${v}".`);
        }
        p++;
    };
    const isOp = (v: string) => peek()?.k === 'op' && (peek() as { v: string }).v === v;
    let depth = 0;

    function primary(): Node {
        const t = toks[p];
        if (!t) {
            throw new CalcError('The expression ends too early.');
        }
        if (t.k === 'num') {
            p++;
            return { type: 'num', value: t.v };
        }
        if (t.k === 'ref') {
            p++;
            if (!t.v) {
                throw new CalcError('An empty pen reference {}.');
            }
            return { type: 'ref', name: t.v };
        }
        if (t.k === 'id') {
            p++;
            const arity = FUNCTIONS.get(t.v);
            if (!arity) {
                throw new CalcError(`Unknown function "${t.v}".`);
            }
            eat('(');
            const args: Node[] = [];
            if (!isOp(')')) {
                args.push(expr());
                while (isOp(',')) {
                    p++;
                    args.push(expr());
                }
            }
            eat(')');
            if (args.length < arity[0] || args.length > arity[1]) {
                throw new CalcError(`${t.v}() takes ${arity[0] === arity[1] ? arity[0] : `${arity[0]} or more`} `
                    + `argument${arity[1] === 1 ? '' : 's'}.`);
            }
            return { type: 'call', fn: t.v, args };
        }
        if (t.v === '(') {
            p++;
            if (++depth > 50) {
                throw new CalcError('Too many parentheses.');
            }
            const e = expr();
            depth--;
            eat(')');
            return e;
        }
        if (t.v === '-') {
            p++;
            return { type: 'neg', arg: power() };
        }
        if (t.v === '+') {
            p++;
            return power();
        }
        throw new CalcError(`Unexpected "${t.v}".`);
    }

    function power(): Node {
        const base = primary();
        if (isOp('^')) {
            p++;
            return { type: 'bin', op: '^', left: base, right: unary() };
        }
        return base;
    }

    function unary(): Node {
        if (isOp('-')) {
            p++;
            return { type: 'neg', arg: unary() };
        }
        return power();
    }

    function term(): Node {
        let left = unary();
        while (isOp('*') || isOp('/')) {
            const op = (toks[p++] as { v: '*' | '/' }).v;
            left = { type: 'bin', op, left, right: unary() };
        }
        return left;
    }

    function expr(): Node {
        let left = term();
        while (isOp('+') || isOp('-')) {
            const op = (toks[p++] as { v: '+' | '-' }).v;
            left = { type: 'bin', op, left, right: term() };
        }
        return left;
    }

    if (toks.length === 0) {
        throw new CalcError('The expression is empty.');
    }
    const root = expr();
    if (p < toks.length) {
        throw new CalcError(`Unexpected "${(toks[p] as { v: unknown }).v}".`);
    }
    return root;
}

/** Pen references in an expression, as written. */
export function references(node: Node): string[] {
    switch (node.type) {
        case 'num':
            return [];
        case 'ref':
            return [node.name];
        case 'neg':
            return references(node.arg);
        case 'bin':
            return [...references(node.left), ...references(node.right)];
        case 'call':
            return node.args.flatMap(references);
    }
}

/**
 * The unit of an expression's result, from its pens' units: kept through offsets, scales, sums
 * and averages of one unit, "/s" or "/h" for a derivative, "Δ" for a delta. Pens in different
 * units, or pens multiplied together, give no unit (an empty string). Pure.
 */
export function unitOf(src: string | Node, unitOfRef: (name: string) => string | undefined): string {
    const CONST = '\u0000';
    const walk = (n: Node): string | null => {
        switch (n.type) {
            case 'num':
                return CONST;
            case 'ref':
                return unitOfRef(n.name) ?? '';
            case 'neg':
                return walk(n.arg);
            case 'bin': {
                const a = walk(n.left);
                const b = walk(n.right);
                if (a === null || b === null) return null;
                if (n.op === '+' || n.op === '-') return a === CONST ? b : b === CONST || a === b ? a : null;
                if (n.op === '^') return a === CONST && b === CONST ? CONST : null;
                // (A scale by a constant keeps the unit; two pens multiplied or divided have no known unit.)
                if (n.op === '*') return a === CONST ? b : b === CONST ? a : null;
                return b === CONST ? a : null;
            }
            case 'call': {
                const args = n.args.map(walk);
                if (args.some((x) => x === null)) return null;
                const u = args[0] ?? CONST;
                switch (n.fn) {
                    case 'derivative': {
                        const per = n.args[1]?.type === 'num' ? n.args[1].value : 1;
                        if (u === CONST || u === '') return '';
                        return per === 1 ? `${u}/s` : per === 60 ? `${u}/min` : per === 3600 ? `${u}/h` : null;
                    }
                    case 'delta':
                        return u === CONST || u === '' ? '' : `Δ ${u}`;
                    case 'offset': case 'scale': case 'abs':
                        return u;
                    default: {
                        const units = [...new Set(args.filter((x) => x !== CONST))];
                        return units.length === 0 ? CONST : units.length === 1 ? units[0] : null;
                    }
                }
            }
        }
    };
    try {
        const u = walk(typeof src === 'string' ? parse(src) : src);
        return u === null || u === CONST ? '' : u;
    } catch {
        return '';
    }
}

/** A numeric series (with the worst quality behind each value), or a constant. */
type Val = { kind: 'const'; v: number } | { kind: 'series'; t: number[]; v: Array<number | null>; q?: number[] };

/** The worse of two qualities (good 0, uncertain 1, bad 2). */
const worse = (a: number, b: number) => Math.max(a, b);

/**
 * Most values a series aligned from two others may hold on the chart. An export gives its own
 * budget instead (`calculate`'s `maxPoints`), the one its calculations are bounded by before they
 * are made.
 */
export const MAX_POINTS = 500_000;

function numeric(d: PenData): Val {
    const v: Array<number | null> = d.v.map((x, i) => (typeof x === 'number' && (!d.q || d.q[i] !== BAD) ? x : null));
    return d.q ? { kind: 'series', t: d.t, v, q: d.q } : { kind: 'series', t: d.t, v };
}

/** Both series at every timestamp of either, each holding its last value. */
function align(a: Val, b: Val, max: number): { t: number[]; a: Array<number | null>; b: Array<number | null>; q?: number[] } | null {
    if (a.kind === 'const' || b.kind === 'const') {
        return null;
    }
    const t: number[] = [];
    const av: Array<number | null> = [];
    const bv: Array<number | null> = [];
    const qs: number[] = [];
    let qa = 0;
    let qb = 0;
    let i = 0;
    let j = 0;
    let lastA: number | null = null;
    let lastB: number | null = null;
    let hasA = false;
    let hasB = false;
    while (i < a.t.length || j < b.t.length) {
        const ta = i < a.t.length ? a.t[i] : Infinity;
        const tb = j < b.t.length ? b.t[j] : Infinity;
        const now = Math.min(ta, tb);
        while (i < a.t.length && a.t[i] === now) {
            qa = a.q ? a.q[i] : 0;
            lastA = a.v[i++];
            hasA = true;
        }
        while (j < b.t.length && b.t[j] === now) {
            qb = b.q ? b.q[j] : 0;
            lastB = b.v[j++];
            hasB = true;
        }
        if (hasA && hasB) {
            t.push(now);
            av.push(lastA);
            bv.push(lastB);
            qs.push(worse(qa, qb));
        }
        if (t.length > max) {
            throw new CalcError('Too many points to calculate. Choose a shorter range.');
        }
    }
    return { t, a: av, b: bv, q: a.q || b.q ? qs : undefined };
}

function combine(a: Val, b: Val, f: (x: number, y: number) => number, max: number): Val {
    const safe = (x: number | null, y: number | null): number | null => {
        if (x === null || y === null) return null;
        const r = f(x, y);
        return Number.isFinite(r) ? r : null;
    };
    if (a.kind === 'const' && b.kind === 'const') {
        return { kind: 'const', v: f(a.v, b.v) };
    }
    if (a.kind === 'const' && b.kind === 'series') {
        return { kind: 'series', t: b.t, v: b.v.map((y) => safe(a.v, y)), q: b.q };
    }
    if (a.kind === 'series' && b.kind === 'const') {
        return { kind: 'series', t: a.t, v: a.v.map((x) => safe(x, b.v)), q: a.q };
    }
    const al = align(a, b, max)!;
    return { kind: 'series', t: al.t, v: al.a.map((x, i) => safe(x, al.b[i])), q: al.q };
}

const OPS: Record<string, (x: number, y: number) => number> = {
    '+': (x, y) => x + y,
    '-': (x, y) => x - y,
    '*': (x, y) => x * y,
    '/': (x, y) => x / y,
    '^': (x, y) => Math.pow(x, y)
};

function constArg(v: Val, fn: string): number {
    if (v.kind !== 'const') {
        throw new CalcError(`The second argument of ${fn}() must be a number.`);
    }
    return v.v;
}

function evaluate(node: Node, resolve: (name: string) => PenData, max: number): Val {
    const ev = (n: Node) => evaluate(n, resolve, max);
    const combineAt = (x: Val, y: Val, f: (p: number, q: number) => number) => combine(x, y, f, max);
    switch (node.type) {
        case 'num':
            return { kind: 'const', v: node.value };
        case 'ref':
            return numeric(resolve(node.name));
        case 'neg':
            return combineAt({ kind: 'const', v: 0 }, ev(node.arg), OPS['-']);
        case 'bin':
            return combineAt(ev(node.left), ev(node.right), OPS[node.op]);
        case 'call': {
            const args = node.args.map((a) => ev(a));
            const x = args[0];
            switch (node.fn) {
                case 'derivative':
                case 'delta': {
                    if (x.kind === 'const') {
                        return { kind: 'const', v: 0 };
                    }
                    const per = node.fn === 'derivative' ? (args[1] ? constArg(args[1], node.fn) : 1) : 0;
                    const t: number[] = [];
                    const v: Array<number | null> = [];
                    const q: number[] = [];
                    for (let i = 1; i < x.t.length; i++) {
                        const a = x.v[i - 1];
                        const b = x.v[i];
                        const dt = (x.t[i] - x.t[i - 1]) / 1000;
                        t.push(x.t[i]);
                        // A change between two samples is as good as the worse of them.
                        q.push(x.q ? worse(x.q[i - 1], x.q[i]) : 0);
                        if (a === null || b === null || (node.fn === 'derivative' && dt <= 0)) {
                            v.push(null);
                        } else {
                            v.push(node.fn === 'delta' ? b - a : ((b - a) / dt) * per);
                        }
                    }
                    return { kind: 'series', t, v, q: x.q ? q : undefined };
                }
                case 'offset':
                    return combineAt(x, { kind: 'const', v: constArg(args[1], 'offset') }, OPS['+']);
                case 'scale':
                    return combineAt(x, { kind: 'const', v: constArg(args[1], 'scale') }, OPS['*']);
                case 'abs':
                    return combineAt(x, { kind: 'const', v: 0 }, (a) => Math.abs(a));
                case 'sum':
                    return args.reduce((acc, a) => combineAt(acc, a, OPS['+']));
                case 'min':
                    return args.reduce((acc, a) => combineAt(acc, a, Math.min));
                case 'max':
                    return args.reduce((acc, a) => combineAt(acc, a, Math.max));
                case 'avg': {
                    const total = args.reduce((acc, a) => combineAt(acc, a, OPS['+']));
                    return combineAt(total, { kind: 'const', v: args.length }, OPS['/']);
                }
            }
            throw new CalcError(`Unknown function "${node.fn}".`);
        }
    }
}

/**
 * Evaluates an expression. resolve maps a reference to pen data and throws CalcError
 * for an unknown pen. A constant expression has no timestamps of its own and is an error.
 * `maxPoints`: the most values a series aligned from two others may hold (MAX_POINTS on the chart).
 */
export function calculate(src: string | Node, resolve: (name: string) => PenData, maxPoints = MAX_POINTS): PenData {
    const node = typeof src === 'string' ? parse(src) : src;
    const r = evaluate(node, resolve, maxPoints);
    if (r.kind === 'const') {
        throw new CalcError('The expression needs at least one pen.');
    }
    const v: Value[] = r.v;
    const out: PenData = { mode: 'raw', t: r.t, v };
    // A missing value is bad (a gap in an input, a gap); else the worst quality of what it was calculated from.
    const q = r.v.map((x, i) => (x === null ? (r.q && r.q[i] === GAP ? GAP : BAD) : r.q ? r.q[i] : GOOD));
    if (q.some((x) => x !== GOOD)) {
        out.q = q;
    }
    return out;
}

/**
 * Order to evaluate calculated pens in (inputs first), or the id of a pen in a cycle.
 * refsOf gives the pen ids a calculated pen refers to.
 */
export function evaluationOrder(ids: string[], refsOf: (id: string) => string[]): { order: string[]; cyclic: string[] } {
    const order: string[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const cyclic = new Set<string>();
    const idSet = new Set(ids);
    const visit = (id: string, path: string[]) => {
        const s = state.get(id);
        if (s === 'done') return;
        if (s === 'visiting') {
            path.slice(path.indexOf(id)).forEach((x) => cyclic.add(x));
            return;
        }
        state.set(id, 'visiting');
        for (const r of refsOf(id)) {
            if (idSet.has(r)) visit(r, [...path, id]);
        }
        state.set(id, 'done');
        order.push(id);
    };
    ids.forEach((id) => visit(id, []));
    return { order: order.filter((id) => !cyclic.has(id)), cyclic: [...cyclic] };
}

/**
 * The pens a chart needs the data of: the visible ones, and every pen a visible calculated pen
 * uses, at any depth (a calculation over a hidden calculation over a hidden tag). The one rule
 * for history reads and exports. `resolve` finds the pen a reference names; an expression that
 * does not parse needs nothing.
 */
export function penDependencies<P extends { id: string; kind: string; visible: boolean; expr?: string }>(pens: readonly P[],
    resolve: (ref: string) => P | undefined): Set<string> {
    const out = new Set<string>();
    const visit = (p: P, depth: number) => {
        if (depth > 20 || out.has(p.id)) return;
        out.add(p.id);
        if (p.kind !== 'calc' || !p.expr) return;
        let refs: string[];
        try {
            refs = references(parse(p.expr));
        } catch {
            return;
        }
        for (const ref of refs) {
            const t = resolve(ref);
            if (t) visit(t, depth + 1);
        }
    };
    pens.filter((p) => p.visible).forEach((p) => visit(p, 0));
    return out;
}

/**
 * What a chart reads for the pens it needs (penDependencies): ordinary history, and each
 * comparison's, for the pens not drawn as bars per period; bars for those that are. A pen drawn
 * as bars is drawn, compared and calculated with from its bars, so its history is not read for
 * the chart, visible or not (an export reads it raw, through penDependencies); a hidden one is
 * read only when a visible calculation uses it.
 */
export function penReads<P extends { id: string; kind: string; visible: boolean; expr?: string }>(pens: readonly P[],
    resolve: (ref: string) => P | undefined, asBars: (p: P) => boolean): { history: Set<string>; bars: Set<string> } {
    const needed = penDependencies(pens, resolve);
    const history = new Set<string>();
    const bars = new Set<string>();
    for (const p of pens) {
        if (needed.has(p.id)) (asBars(p) ? bars : history).add(p.id);
    }
    return { history, bars };
}
