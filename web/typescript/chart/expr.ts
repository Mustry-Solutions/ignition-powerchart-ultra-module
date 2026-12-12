/**
 * The expression language of calculated pens and conditions: the part of Ignition's expression
 * language that fits a trend (its operators, text in quotes, true, false and null, and its logic
 * and math functions), and trend functions of our own that Ignition has no equivalent of. An
 * expression names the pens it uses by their reference names in braces, such as {PumpSpeed}.
 *
 * It is evaluated in the browser over the data the chart holds (and over the raw data of an
 * export): series are combined at every timestamp of any of them, each holding its last value.
 * Over aggregated data each value is a slice's average, and each slice's lowest and highest value
 * go through the expression too wherever it keeps order (interval arithmetic): a calculation's
 * min/max band, and for a condition whether a slice is wholly inside, wholly outside, or holds an
 * edge (`EvalResult.lo`, `hi`). Pure.
 */
import { BAD, GAP, GOOD, PenData, Value } from './series';

export type BinOp = '+' | '-' | '*' | '/' | '%' | '^' | '=' | '!=' | '<' | '<=' | '>' | '>=' | '&&' | '||';

export type Node =
    | { type: 'num'; value: number }
    | { type: 'str'; value: string }
    | { type: 'null' }
    | { type: 'ref'; name: string; at: number }
    | { type: 'neg' | 'not'; arg: Node }
    | { type: 'bin'; op: BinOp; left: Node; right: Node }
    | { type: 'call'; fn: string; args: Node[] };

/** Why an expression cannot be read or worked out, in words for the editor. `at`: where in the text, when known. */
export class ExprError extends Error {
    constructor(message: string, readonly at?: number) {
        super(message);
    }
}

/** A function an expression may call: its least and most arguments, and what the editor's reference says of it. */
export interface FunctionSpec {
    name: string;
    min: number;
    max: number;
    /** Ignition's own (its expression language has it, with the same meaning), or a trend function of ours. */
    from: 'ignition' | 'trend';
    signature: string;
    does: string;
    example: string;
}

/**
 * The functions, by their names in lower case: a Map, so a name every object has (`constructor`,
 * `__proto__`) is no function. Names are read in any letters, as written in the reference.
 */
export const FUNCTIONS = new Map<string, FunctionSpec>([
    ['if', { name: 'if', min: 3, max: 3, from: 'ignition', signature: 'if(condition, then, else)', does: 'then where the condition is true, else otherwise',
        example: 'if({Speed} > 0, {Flow} / {Speed}, 0)' }],
    ['abs', { name: 'abs', min: 1, max: 1, from: 'ignition', signature: 'abs(x)', does: 'the value without its sign', example: 'abs({Setpoint} - {Level})' }],
    ['round', { name: 'round', min: 1, max: 2, from: 'ignition', signature: 'round(x[, decimals])', does: 'rounded, to whole numbers or to so many decimals',
        example: 'round({Temp}, 1)' }],
    ['floor', { name: 'floor', min: 1, max: 1, from: 'ignition', signature: 'floor(x)', does: 'the whole number at or below', example: 'floor({Level})' }],
    ['ceil', { name: 'ceil', min: 1, max: 1, from: 'ignition', signature: 'ceil(x)', does: 'the whole number at or above', example: 'ceil({Level})' }],
    ['sqrt', { name: 'sqrt', min: 1, max: 1, from: 'ignition', signature: 'sqrt(x)', does: 'the square root', example: 'sqrt({dP}) * 12.5' }],
    ['pow', { name: 'pow', min: 2, max: 2, from: 'ignition', signature: 'pow(x, y)', does: 'x to the power y, as x ^ y', example: 'pow({Speed}, 3)' }],
    ['log', { name: 'log', min: 1, max: 1, from: 'ignition', signature: 'log(x)', does: 'the natural logarithm', example: 'log({Ratio})' }],
    ['log10', { name: 'log10', min: 1, max: 1, from: 'ignition', signature: 'log10(x)', does: 'the logarithm in base 10', example: '20 * log10({Gain})' }],
    ['exp', { name: 'exp', min: 1, max: 1, from: 'ignition', signature: 'exp(x)', does: 'e to the power x', example: 'exp(-{Time} / 60)' }],
    ['min', { name: 'min', min: 1, max: 50, from: 'ignition', signature: 'min(a, b, ...)', does: 'the lowest of the values', example: 'min({Tank1}, {Tank2})' }],
    ['max', { name: 'max', min: 1, max: 50, from: 'ignition', signature: 'max(a, b, ...)', does: 'the highest of the values', example: 'max({Pump1/Flow}, {Pump2/Flow})' }],
    ['coalesce', { name: 'coalesce', min: 1, max: 50, from: 'ignition', signature: 'coalesce(a, b, ...)', does: 'the first value that is not null',
        example: 'coalesce({Lab}, {Online})' }],
    ['isnull', { name: 'isNull', min: 1, max: 1, from: 'ignition', signature: 'isNull(x)', does: 'true where there is no value', example: 'isNull({Lab})' }],
    ['derivative', { name: 'derivative', min: 1, max: 2, from: 'trend', signature: 'derivative(x[, per])',
        does: 'how fast it changes: per second, or per so many seconds (3600: per hour)', example: 'derivative({Level}, 3600)' }],
    ['delta', { name: 'delta', min: 1, max: 1, from: 'trend', signature: 'delta(x)', does: 'the change since its previous point', example: 'delta({Counter})' }],
    ['previous', { name: 'previous', min: 1, max: 1, from: 'trend', signature: 'previous(x)', does: 'its value at its previous point',
        example: '{Status} != previous({Status})' }],
    ['movingavg', { name: 'movingAvg', min: 2, max: 2, from: 'trend', signature: 'movingAvg(x, seconds)',
        does: 'the average of its points over the last so many seconds', example: 'movingAvg({Flow}, 600)' }]
]);

/** The operators, as the editor's reference lists them. */
export const OPERATORS: Array<{ ops: string; does: string }> = [
    { ops: '+ - * / % ^', does: 'add, subtract, multiply, divide, remainder, power; + joins text' },
    { ops: '= != < <= > >=', does: 'compare: true or false (== and <> are read as = and !=); text compares as written' },
    { ops: '&& || !', does: 'and, or, not' },
    { ops: '"text"  true  false  null', does: 'text in double or single quotes, true and false, no value' }
];

/**
 * Functions of the calculated pens before they took Ignition's expression language, still read in
 * the charts saved with them (and not listed): each is written in the operators it stands for.
 */
const EARLIER = new Map<string, Pick<FunctionSpec, 'name' | 'min' | 'max' | 'signature'>>([
    ['offset', { name: 'offset', min: 2, max: 2, signature: 'offset(x, k): x + k' }],
    ['scale', { name: 'scale', min: 2, max: 2, signature: 'scale(x, k): x * k' }],
    ['sum', { name: 'sum', min: 1, max: 50, signature: 'sum(a, b, ...): a + b + ...' }],
    ['avg', { name: 'avg', min: 1, max: 50, signature: 'avg(a, b, ...): (a + b + ...) / n' }]
]);

function earlier(fn: string, args: Node[]): Node {
    const plus = (xs: Node[]) => xs.reduce((acc, x) => ({ type: 'bin', op: '+', left: acc, right: x }) as Node);
    if (fn === 'offset') return { type: 'bin', op: '+', left: args[0], right: args[1] };
    if (fn === 'scale') return { type: 'bin', op: '*', left: args[0], right: args[1] };
    if (fn === 'sum') return plus(args);
    return { type: 'bin', op: '/', left: plus(args), right: { type: 'num', value: args.length } };
}

type Tok = { k: 'num'; v: number; at: number } | { k: 'str'; v: string; at: number } | { k: 'ref'; v: string; at: number }
    | { k: 'id'; v: string; at: number } | { k: 'op'; v: string; at: number };

const OP = /^(==|!=|<>|<=|>=|&&|\|\||[-+*/%^()<>=!,])/;

function tokenize(src: string): Tok[] {
    const out: Tok[] = [];
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        if (/\s/.test(c)) {
            i++;
        } else if (c === '{') {
            const j = src.indexOf('}', i);
            if (j < 0) throw new ExprError('A reference is missing its closing }.', i);
            out.push({ k: 'ref', v: src.slice(i + 1, j).trim(), at: i });
            i = j + 1;
        } else if (c === '"' || c === "'") {
            const j = src.indexOf(c, i + 1);
            if (j < 0) throw new ExprError(`A text is missing its closing ${c}.`, i);
            out.push({ k: 'str', v: src.slice(i + 1, j), at: i });
            i = j + 1;
        } else if (/[0-9.]/.test(c)) {
            const m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(src.slice(i));
            if (!m) throw new ExprError(`Unexpected "${c}".`, i);
            out.push({ k: 'num', v: parseFloat(m[0]), at: i });
            i += m[0].length;
        } else if (/[A-Za-z_]/.test(c)) {
            const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(src.slice(i))!;
            out.push({ k: 'id', v: m[0], at: i });
            i += m[0].length;
        } else {
            const m = OP.exec(src.slice(i));
            if (!m) throw new ExprError(`Unexpected "${c}".`, i);
            // (Ignition's = and !=; == and <> read as them.)
            out.push({ k: 'op', v: m[0] === '==' ? '=' : m[0] === '<>' ? '!=' : m[0], at: i });
            i += m[0].length;
        }
    }
    return out;
}

/** Lowest to highest binding: each level's operators, all left to right. */
const LEVELS: BinOp[][] = [['||'], ['&&'], ['=', '!='], ['<', '<=', '>', '>='], ['+', '-'], ['*', '/', '%']];

/** Most characters an expression may have. */
export const MAX_EXPR = 2000;

export function parse(src: string): Node {
    if (src.length > MAX_EXPR) throw new ExprError('The expression is too long.');
    const toks = tokenize(src);
    let p = 0;
    let depth = 0;
    const isOp = (v: string) => toks[p]?.k === 'op' && toks[p].v === v;
    const eat = (v: string) => {
        if (!isOp(v)) throw new ExprError(toks[p] ? `Expected "${v}".` : `Expected "${v}": the expression ends too early.`, toks[p]?.at ?? src.length);
        p++;
    };
    const deeper = () => {
        if (++depth > 60) throw new ExprError('The expression nests too deeply.');
    };

    function binary(level: number): Node {
        if (level === LEVELS.length) return unary();
        let left = binary(level + 1);
        for (let t = toks[p]; t?.k === 'op' && (LEVELS[level] as string[]).includes(t.v); t = toks[p]) {
            p++;
            const op = t.v as BinOp;
            left = { type: 'bin', op, left, right: binary(level + 1) };
        }
        return left;
    }

    function unary(): Node {
        if (isOp('-') || isOp('!')) {
            const op = toks[p++].v;
            deeper();
            const arg = unary();
            depth--;
            return { type: op === '-' ? 'neg' : 'not', arg };
        }
        if (isOp('+')) {
            p++;
            return unary();
        }
        return power();
    }

    // (Power binds tighter than a sign: -2 ^ 2 is -4. Right to left: 2 ^ 3 ^ 2 is 2 ^ 9.)
    function power(): Node {
        const base = primary();
        if (isOp('^')) {
            p++;
            deeper();
            const right = unary();
            depth--;
            return { type: 'bin', op: '^', left: base, right };
        }
        return base;
    }

    function primary(): Node {
        const t = toks[p];
        if (!t) throw new ExprError('The expression ends too early.', src.length);
        p++;
        if (t.k === 'num') return { type: 'num', value: t.v };
        if (t.k === 'str') return { type: 'str', value: t.v };
        if (t.k === 'ref') {
            if (!t.v) throw new ExprError('An empty reference {}.', t.at);
            return { type: 'ref', name: t.v, at: t.at };
        }
        if (t.k === 'id') {
            const word = t.v.toLowerCase();
            if (!isOp('(')) {
                if (word === 'true') return { type: 'num', value: 1 };
                if (word === 'false') return { type: 'num', value: 0 };
                if (word === 'null') return { type: 'null' };
                throw new ExprError(FUNCTIONS.has(word) ? `${FUNCTIONS.get(word)!.name} is a function: ${FUNCTIONS.get(word)!.signature}.`
                    : `Unknown word "${t.v}": a pen is named in braces, such as {${t.v}}.`, t.at);
            }
            const spec = FUNCTIONS.get(word) ?? EARLIER.get(word);
            if (!spec) throw new ExprError(`Unknown function "${t.v}".`, t.at);
            eat('(');
            deeper();
            const args: Node[] = [];
            if (!isOp(')')) {
                args.push(binary(0));
                while (isOp(',')) {
                    p++;
                    args.push(binary(0));
                }
            }
            depth--;
            eat(')');
            if (args.length < spec.min || args.length > spec.max) {
                throw new ExprError(`${spec.name}() takes ${spec.min === spec.max ? spec.min : spec.max >= 50 ? `${spec.min} or more` : `${spec.min} or ${spec.max}`} `
                    + `argument${spec.max === 1 ? '' : 's'}: ${spec.signature}.`, t.at);
            }
            return EARLIER.has(word) ? earlier(word, args) : { type: 'call', fn: word, args };
        }
        if (t.v === '(') {
            deeper();
            const e = binary(0);
            depth--;
            eat(')');
            return e;
        }
        throw new ExprError(`Unexpected "${t.v}".`, t.at);
    }

    if (!toks.length) throw new ExprError('The expression is empty.');
    const root = binary(0);
    if (p < toks.length) throw new ExprError(`Unexpected "${toks[p].v}".`, toks[p].at);
    return root;
}

/** The references of an expression, as written, each once (first spelling kept), in order. */
export function references(node: Node): string[] {
    const out: string[] = [];
    const walk = (n: Node) => {
        if (n.type === 'ref') {
            if (!out.some((r) => r.toLowerCase() === n.name.toLowerCase())) out.push(n.name);
        } else if (n.type === 'neg' || n.type === 'not') walk(n.arg);
        else if (n.type === 'bin') {
            walk(n.left);
            walk(n.right);
        } else if (n.type === 'call') n.args.forEach(walk);
    };
    walk(node);
    return out;
}

/** The references of an expression's text; none when it does not parse. */
export function referencesOf(src: string): string[] {
    try {
        return references(parse(src));
    } catch {
        return [];
    }
}

/**
 * The expression with every reference to `from` (in any letters) named `to`, the rest of the text
 * as typed. Renaming an input renames it in its expression.
 */
export function renameReference(src: string, from: string, to: string): string {
    const lower = from.trim().toLowerCase();
    // (Read as the tokenizer reads it: braces inside a text in quotes are that text, not a reference.)
    let out = '';
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        const close = c === '{' ? '}' : c === '"' || c === "'" ? c : null;
        const j = close ? src.indexOf(close, i + 1) : -1;
        if (!close) {
            out += c;
            i++;
        } else if (j < 0) {
            out += src.slice(i);
            break;
        } else {
            const part = src.slice(i, j + 1);
            out += c === '{' && part.slice(1, -1).trim().toLowerCase() === lower ? `{${to}}` : part;
            i = j + 1;
        }
    }
    return out;
}

// ----- evaluation -----

type Scalar = number | string | null;

/** One value with its quality and, where known, the lowest and highest value it stands for. */
interface Cell {
    v: Scalar;
    q: number;
    lo?: number | null;
    hi?: number | null;
}

/** A constant, or a series on its own timestamps. `banded`: lo and hi say a slice's range. */
type Val = { kind: 'const'; v: Scalar } | Series;

interface Series {
    kind: 'series';
    t: number[];
    v: Scalar[];
    q: number[];
    lo?: Array<number | null>;
    hi?: Array<number | null>;
    agg: boolean;
}

/** Most values a series aligned from others may hold on the chart (an export gives its own budget). */
export const MAX_POINTS = 500_000;

function input(d: PenData): Series {
    const n = d.t.length;
    const v: Scalar[] = new Array(n);
    const q: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
        const x = d.v[i] as unknown;
        const qi = d.q ? d.q[i] : GOOD;
        q[i] = qi;
        v[i] = qi === BAD || qi === GAP ? null : typeof x === 'boolean' ? (x ? 1 : 0) : (x as Scalar);
    }
    const s: Series = { kind: 'series', t: d.t, v, q, agg: d.mode === 'agg' };
    if (d.min && d.max) {
        s.lo = d.min;
        s.hi = d.max;
    }
    return s;
}

const isNum = (x: Scalar): x is number => typeof x === 'number' && Number.isFinite(x);

/** Whether a value counts as true: a number other than 0, text other than "", "false" and "0". */
export function truthy(x: Scalar): boolean {
    if (typeof x === 'number') return x !== 0 && !Number.isNaN(x);
    if (typeof x === 'string') return x !== '' && x.toLowerCase() !== 'false' && x !== '0';
    return false;
}

/** The range a cell stands for, when its value is a number. */
function range(c: Cell): [number, number] | null {
    if (!isNum(c.v)) return null;
    const lo = c.lo;
    const hi = c.hi;
    return typeof lo === 'number' && typeof hi === 'number' && Number.isFinite(lo) && Number.isFinite(hi) ? [Math.min(lo, hi), Math.max(lo, hi)] : [c.v, c.v];
}

/** A finite number, else null (a division by zero, the root of a negative number). */
const fin = (x: number): number | null => (Number.isFinite(x) ? x : null);

function corners(a: [number, number], b: [number, number], f: (x: number, y: number) => number): [number, number] | null {
    const xs = [f(a[0], b[0]), f(a[0], b[1]), f(a[1], b[0]), f(a[1], b[1])];
    if (xs.some((x) => !Number.isFinite(x))) return null;
    return [Math.min(...xs), Math.max(...xs)];
}

/** A comparison's truth over two ranges: 1 for sure, 0 for sure, or [0, 1] when it depends. */
function compareRange(op: BinOp, a: [number, number], b: [number, number]): [number, number] {
    const sure = (yes: boolean, no: boolean): [number, number] => (yes ? [1, 1] : no ? [0, 0] : [0, 1]);
    switch (op) {
        case '<': return sure(a[1] < b[0], a[0] >= b[1]);
        case '<=': return sure(a[1] <= b[0], a[0] > b[1]);
        case '>': return sure(a[0] > b[1], a[1] <= b[0]);
        case '>=': return sure(a[0] >= b[1], a[1] < b[0]);
        case '=': return sure(a[0] === a[1] && b[0] === b[1] && a[0] === b[0], a[1] < b[0] || b[1] < a[0]);
        default: return sure(a[1] < b[0] || b[1] < a[0], a[0] === a[1] && b[0] === b[1] && a[0] === b[0]);
    }
}

function binary(op: BinOp, a: Cell, b: Cell, banded: boolean): Cell {
    const q = Math.max(a.q, b.q);
    // (And and or decide on one side alone: false && anything is false, true || anything is true.)
    if (op === '&&' || op === '||') {
        const ta = a.v === null ? null : truthy(a.v);
        const tb = b.v === null ? null : truthy(b.v);
        const v = op === '&&' ? (ta === false || tb === false ? 0 : ta === null || tb === null ? null : 1)
            : (ta === true || tb === true ? 1 : ta === null || tb === null ? null : 0);
        const out: Cell = { v, q: v === null ? q : op === '&&' ? (ta === false ? a.q : tb === false ? b.q : q) : (ta === true ? a.q : tb === true ? b.q : q) };
        if (banded) {
            const ra = boolRange(a);
            const rb = boolRange(b);
            if (ra && rb) {
                out.lo = op === '&&' ? Math.min(ra[0], rb[0]) : Math.max(ra[0], rb[0]);
                out.hi = op === '&&' ? Math.min(ra[1], rb[1]) : Math.max(ra[1], rb[1]);
            } else if (v !== null) {
                out.lo = out.hi = v as number;
            }
        }
        return out;
    }
    if (a.v === null || b.v === null) return { v: null, q };
    if (typeof a.v === 'string' || typeof b.v === 'string') {
        const x = String(a.v);
        const y = String(b.v);
        let v: Scalar;
        switch (op) {
            case '+': v = x + y; break;
            case '=': v = x === y ? 1 : 0; break;
            case '!=': v = x !== y ? 1 : 0; break;
            case '<': v = x < y ? 1 : 0; break;
            case '<=': v = x <= y ? 1 : 0; break;
            case '>': v = x > y ? 1 : 0; break;
            case '>=': v = x >= y ? 1 : 0; break;
            default: {
                // (Text that is a number counts as one, as Ignition reads "5" * 2.)
                const nx = Number(x);
                const ny = Number(y);
                if (x.trim() === '' || y.trim() === '' || !Number.isFinite(nx) || !Number.isFinite(ny)) return { v: null, q: Math.max(q, BAD) };
                return binary(op, { v: nx, q: a.q }, { v: ny, q: b.q }, false);
            }
        }
        return banded && typeof v === 'number' ? { v, q, lo: v, hi: v } : { v, q };
    }
    const x = a.v;
    const y = b.v;
    let v: number | null;
    switch (op) {
        case '+': v = fin(x + y); break;
        case '-': v = fin(x - y); break;
        case '*': v = fin(x * y); break;
        case '/': v = fin(x / y); break;
        case '%': v = fin(x % y); break;
        case '^': v = fin(Math.pow(x, y)); break;
        case '=': v = x === y ? 1 : 0; break;
        case '!=': v = x !== y ? 1 : 0; break;
        case '<': v = x < y ? 1 : 0; break;
        case '<=': v = x <= y ? 1 : 0; break;
        case '>': v = x > y ? 1 : 0; break;
        default: v = x >= y ? 1 : 0;
    }
    const out: Cell = { v, q: v === null ? Math.max(q, BAD) : q };
    if (banded && v !== null) {
        const ra = range(a)!;
        const rb = range(b)!;
        let r: [number, number] | null;
        switch (op) {
            case '+': r = [ra[0] + rb[0], ra[1] + rb[1]]; break;
            case '-': r = [ra[0] - rb[1], ra[1] - rb[0]]; break;
            case '*': r = corners(ra, rb, (p, s) => p * s); break;
            case '/': r = rb[0] <= 0 && rb[1] >= 0 ? null : corners(ra, rb, (p, s) => p / s); break;
            case '%': r = ra[0] === ra[1] && rb[0] === rb[1] ? [v, v] : null; break;
            case '^': r = ra[0] >= 0 || (rb[0] === rb[1] && Number.isInteger(rb[0])) ? powRange(ra, rb) : null; break;
            default: r = compareRange(op, ra, rb);
        }
        if (r) {
            out.lo = r[0];
            out.hi = r[1];
        }
    }
    return out;
}

function powRange(a: [number, number], b: [number, number]): [number, number] | null {
    const r = corners(a, b, Math.pow);
    // (An even power over a range around 0 is lowest at 0.)
    if (r && a[0] < 0 && a[1] > 0 && b[0] === b[1] && b[0] > 0 && b[0] % 2 === 0) r[0] = 0;
    return r;
}

function boolRange(c: Cell): [number, number] | null {
    if (c.v === null) return null;
    if (typeof c.lo === 'number' && typeof c.hi === 'number') {
        // (A number's range: true for sure only when 0 is outside it.)
        if (c.lo === 0 && c.hi === 0) return [0, 0];
        if (c.lo > 0 || c.hi < 0) return [1, 1];
        if (c.lo <= 0 && c.hi >= 0 && (c.lo !== c.hi)) return [0, 1];
    }
    const t = truthy(c.v) ? 1 : 0;
    return [t, t];
}

/** A function of one number, increasing or decreasing over where it is defined. */
const MONOTONE: Record<string, (x: number) => number> = {
    floor: Math.floor, ceil: Math.ceil, sqrt: Math.sqrt, log: Math.log, log10: Math.log10, exp: Math.exp
};

function call(fn: string, args: Cell[], banded: boolean): Cell {
    const q = args.reduce((m, c) => Math.max(m, c.q), GOOD);
    const num = (c: Cell): number | null => (isNum(c.v) ? c.v : typeof c.v === 'string' && c.v.trim() !== '' && Number.isFinite(Number(c.v)) ? Number(c.v) : null);
    const exact = (v: Scalar, sure = q): Cell => (banded && isNum(v) ? { v, q: sure, lo: v, hi: v } : { v, q: sure });
    switch (fn) {
        case 'if': {
            const c = args[0];
            if (c.v === null) return { v: null, q };
            const pick = truthy(c.v) ? args[1] : args[2];
            const out: Cell = { ...pick, q: Math.max(c.q, pick.q) };
            if (banded) {
                const rc = boolRange(c);
                // (A slice where the condition changes stands for both branches.)
                if (rc && rc[0] !== rc[1]) {
                    const r1 = range(args[1]) ?? boolRange(args[1]);
                    const r2 = range(args[2]) ?? boolRange(args[2]);
                    out.lo = r1 && r2 ? Math.min(r1[0], r2[0]) : null;
                    out.hi = r1 && r2 ? Math.max(r1[1], r2[1]) : null;
                }
            }
            return out;
        }
        case 'coalesce': {
            const first = args.find((c) => c.v !== null);
            return first ? { ...first } : { v: null, q };
        }
        // (Whether a value is missing is known for sure: good, whatever the quality of what it tests.)
        case 'isnull':
            return exact(args[0].v === null ? 1 : 0, GOOD);
        case 'min':
        case 'max': {
            const xs = args.map(num);
            if (xs.some((x) => x === null)) return { v: null, q };
            const f = fn === 'min' ? Math.min : Math.max;
            const out: Cell = { v: f(...(xs as number[])), q };
            if (banded) {
                const rs = args.map((c) => range({ ...c, v: num(c) }));
                if (rs.every((r) => r)) {
                    out.lo = f(...rs.map((r) => r![0]));
                    out.hi = f(...rs.map((r) => r![1]));
                }
            }
            return out;
        }
        case 'abs': {
            const x = num(args[0]);
            if (x === null) return { v: null, q };
            const out: Cell = { v: Math.abs(x), q };
            const r = banded ? range({ ...args[0], v: x }) : null;
            if (r) {
                out.lo = r[0] >= 0 ? r[0] : r[1] <= 0 ? -r[1] : 0;
                out.hi = Math.max(Math.abs(r[0]), Math.abs(r[1]));
            }
            return out;
        }
        case 'round': {
            const x = num(args[0]);
            const d = args[1] ? num(args[1]) : 0;
            if (x === null || d === null) return { v: null, q };
            const k = Math.pow(10, Math.max(0, Math.min(15, Math.round(d))));
            const f = (y: number) => Math.round(y * k) / k;
            const out: Cell = { v: f(x), q };
            const r = banded ? range({ ...args[0], v: x }) : null;
            if (r) {
                out.lo = f(r[0]);
                out.hi = f(r[1]);
            }
            return out;
        }
        case 'pow': {
            return binary('^', { ...args[0], v: num(args[0]) }, { ...args[1], v: num(args[1]) }, banded);
        }
        default: {
            const f = MONOTONE[fn];
            const x = num(args[0]);
            if (!f || x === null) return { v: null, q };
            const v = fin(f(x));
            const out: Cell = { v, q: v === null ? Math.max(q, BAD) : q };
            const r = banded && v !== null ? range({ ...args[0], v: x }) : null;
            if (r) {
                const a = fin(f(r[0]));
                const b = fin(f(r[1]));
                if (a !== null && b !== null) {
                    out.lo = Math.min(a, b);
                    out.hi = Math.max(a, b);
                }
            }
            return out;
        }
    }
}

/**
 * Every series at every timestamp of any of them, each holding its last value (from the time all
 * of them have one), with a function of their cells there; constants are the same everywhere.
 */
function elementwise(vals: Val[], f: (cells: Cell[], banded: boolean) => Cell, max: number): Val {
    const series = vals.filter((x): x is Series => x.kind === 'series');
    const banded = series.some((s) => !!s.lo);
    const cellOf = (x: Val, i: number): Cell => {
        if (x.kind === 'const') return banded && isNum(x.v) ? { v: x.v, q: GOOD, lo: x.v, hi: x.v } : { v: x.v, q: GOOD };
        const c: Cell = { v: x.v[i], q: x.q[i] };
        if (banded) {
            c.lo = x.lo ? x.lo[i] : isNum(x.v[i]) ? (x.v[i] as number) : null;
            c.hi = x.hi ? x.hi[i] : isNum(x.v[i]) ? (x.v[i] as number) : null;
        }
        return c;
    };
    if (!series.length) {
        const c = f(vals.map((x) => cellOf(x, 0)), false);
        return { kind: 'const', v: c.v };
    }
    const t: number[] = [];
    const v: Scalar[] = [];
    const q: number[] = [];
    const lo: Array<number | null> = [];
    const hi: Array<number | null> = [];
    const at = series.map(() => -1);
    const pos = vals.map((x) => (x.kind === 'series' ? series.indexOf(x) : -1));
    for (;;) {
        let now = Infinity;
        series.forEach((s, k) => {
            if (at[k] + 1 < s.t.length) now = Math.min(now, s.t[at[k] + 1]);
        });
        if (now === Infinity) break;
        series.forEach((s, k) => {
            while (at[k] + 1 < s.t.length && s.t[at[k] + 1] === now) at[k]++;
        });
        // (A series not started yet has no value there: no point until the result has one, as
        // coalesce's fallback before the first value it prefers; from then on a gap as any.)
        const early = at.some((i) => i < 0);
        const c = f(vals.map((x, j) => (x.kind === 'const' ? cellOf(x, 0) : at[pos[j]] < 0 ? { v: null, q: GAP } : cellOf(x, at[pos[j]]))), banded);
        if (early && c.v === null && !t.length) continue;
        t.push(now);
        v.push(c.v);
        q.push(c.v === null && c.q === GOOD ? BAD : c.q);
        if (banded) {
            lo.push(c.lo ?? null);
            hi.push(c.hi ?? null);
        }
        if (t.length > max) throw new ExprError('Too many points to calculate. Choose a shorter range.');
    }
    const out: Series = { kind: 'series', t, v, q, agg: series.some((s) => s.agg) };
    if (banded) {
        out.lo = lo;
        out.hi = hi;
    }
    return out;
}

function constNumber(x: Val, fn: string, what: string): number {
    if (x.kind !== 'const' || !isNum(x.v)) throw new ExprError(`The ${what} of ${fn}() must be a number, such as ${fn === 'movingavg' ? 600 : 3600}.`);
    return x.v;
}

/** A trend function over a series' own points. */
function trend(fn: string, x: Val, arg: Val | undefined): Val {
    if (fn === 'movingavg') {
        const seconds = constNumber(arg!, fn, 'second argument (seconds)');
        if (!(seconds > 0)) throw new ExprError('movingAvg() averages over more than 0 seconds.');
        if (x.kind === 'const') return x;
        const w = seconds * 1000;
        const v: Scalar[] = [];
        const q: number[] = [];
        let from = 0;
        let sum = 0;
        let n = 0;
        let worst = GOOD;
        for (let i = 0; i < x.t.length; i++) {
            const xi = x.v[i];
            if (isNum(xi)) {
                sum += xi;
                n++;
            }
            while (x.t[from] <= x.t[i] - w) {
                const xf = x.v[from];
                if (isNum(xf)) {
                    sum -= xf;
                    n--;
                }
                from++;
            }
            worst = GOOD;
            for (let k = Math.max(from, i - 64); k <= i; k++) worst = Math.max(worst, x.q[k] === GAP ? GOOD : x.q[k]);
            v.push(n > 0 ? sum / n : null);
            q.push(n > 0 ? Math.min(worst, BAD) : BAD);
        }
        return { kind: 'series', t: x.t, v, q, agg: x.agg };
    }
    const per = fn === 'derivative' && arg ? constNumber(arg, fn, 'second argument (per so many seconds)') : 1;
    if (x.kind === 'const') return fn === 'previous' ? x : { kind: 'const', v: 0 };
    const t: number[] = [];
    const v: Scalar[] = [];
    const q: number[] = [];
    for (let i = 1; i < x.t.length; i++) {
        const a = x.v[i - 1];
        const b = x.v[i];
        t.push(x.t[i]);
        // (A change between two points is as good as the worse of them.)
        const qi = Math.max(x.q[i - 1] === GAP ? BAD : x.q[i - 1], x.q[i]);
        if (fn === 'previous') {
            v.push(a);
            q.push(a === null ? Math.max(qi, BAD) : qi);
            continue;
        }
        const dt = (x.t[i] - x.t[i - 1]) / 1000;
        if (!isNum(a) || !isNum(b) || (fn === 'derivative' && dt <= 0)) {
            v.push(null);
            q.push(x.q[i] === GAP ? GAP : Math.max(qi, BAD));
        } else {
            v.push(fn === 'delta' ? b - a : ((b - a) / dt) * per);
            q.push(qi);
        }
    }
    return { kind: 'series', t, v, q, agg: x.agg };
}

function evaluate(node: Node, resolve: (name: string) => PenData, max: number): Val {
    const ev = (n: Node) => evaluate(n, resolve, max);
    switch (node.type) {
        case 'num':
            return { kind: 'const', v: node.value };
        case 'str':
            return { kind: 'const', v: node.value };
        case 'null':
            return { kind: 'const', v: null };
        case 'ref':
            return input(resolve(node.name));
        case 'neg':
            return elementwise([{ kind: 'const', v: 0 }, ev(node.arg)], ([a, b], banded) => binary('-', a, b, banded), max);
        case 'not':
            return elementwise([ev(node.arg)], ([a], banded) => {
                if (a.v === null) return { v: null, q: a.q };
                const v = truthy(a.v) ? 0 : 1;
                const r = banded ? boolRange(a) : null;
                return r ? { v, q: a.q, lo: 1 - r[1], hi: 1 - r[0] } : { v, q: a.q };
            }, max);
        case 'bin':
            return elementwise([ev(node.left), ev(node.right)], ([a, b], banded) => binary(node.op, a, b, banded), max);
        case 'call': {
            if (node.fn === 'derivative' || node.fn === 'delta' || node.fn === 'previous' || node.fn === 'movingavg') {
                return trend(node.fn, ev(node.args[0]), node.args[1] ? ev(node.args[1]) : undefined);
            }
            return elementwise(node.args.map(ev), (cells, banded) => call(node.fn, cells, banded), max);
        }
    }
}

/** A calculation's result: its data, with a band (min and max) where its inputs had one and it keeps order. */
export interface EvalOptions {
    /** Most values a series aligned within it may hold (MAX_POINTS on the chart). */
    maxPoints?: number;
    /** Where a result of no pen (a constant, such as a setpoint) is drawn from and to. */
    span?: { start: number; end: number };
}

/**
 * Works an expression out. `resolve` gives the data of a reference and throws ExprError for one it
 * does not know. A constant (an expression of no pen) holds over `span`. The result is raw unless an
 * input was aggregated; it then has a min and max per point wherever the expression keeps order
 * over its inputs' ranges, and lacks them (null) where it does not.
 */
export function calculate(src: string | Node, resolve: (name: string) => PenData, opts: EvalOptions = {}): PenData {
    const node = typeof src === 'string' ? parse(src) : src;
    // (An input whose values were cut short or skipped, or folded into slices, makes the result so too: its Count says
    // "at least", as the input's does.)
    const marks: Pick<PenData, 'truncated' | 'overrun' | 'reduced'> = {};
    const r = evaluate(node, (name) => {
        const d = resolve(name);
        if (d.truncated) marks.truncated = true;
        if (d.overrun) marks.overrun = true;
        if (d.reduced) marks.reduced = true;
        return d;
    }, opts.maxPoints ?? MAX_POINTS);
    if (r.kind === 'const') {
        const span = opts.span;
        if (!span) throw new ExprError('The expression needs at least one pen.');
        const value: Value = r.v;
        return { mode: 'raw', t: [span.start, span.end], v: [value, value], ...(value === null ? { q: [BAD, BAD] } : {}) };
    }
    const out: PenData = { mode: r.agg ? 'agg' : 'raw', t: r.t, v: r.v, ...marks };
    if (r.q.some((x) => x !== GOOD)) out.q = r.q;
    if (r.agg && r.lo && r.hi && r.lo.some((x) => x !== null)) {
        out.min = r.lo;
        out.max = r.hi;
    }
    return out;
}

/**
 * Order to evaluate calculated pens and conditions in (inputs first), or the ids of pens in a
 * cycle. `refsOf` gives the pen ids a pen uses.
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
 * The unit of an expression's result from its references' units: kept through sums, offsets,
 * scales, averages and the math that keeps a unit (abs, round, min, max, if), "/s", "/min" or "/h"
 * for a derivative, "Δ" for a delta; a comparison or a logic operator gives none. Pens in different
 * units, or pens multiplied together, give none (empty). Pure.
 */
export function unitOf(src: string | Node, unitOfRef: (name: string) => string | undefined): string {
    const CONST = '\u0000';
    const walk = (n: Node): string | null => {
        switch (n.type) {
            case 'num': case 'str': case 'null':
                return CONST;
            case 'ref':
                return unitOfRef(n.name) ?? '';
            case 'neg':
                return walk(n.arg);
            case 'not':
                return null;
            case 'bin': {
                const a = walk(n.left);
                const b = walk(n.right);
                if (a === null || b === null) return null;
                if (n.op === '+' || n.op === '-' || n.op === '%') return a === CONST ? b : b === CONST || a === b ? a : null;
                if (n.op === '*') return a === CONST ? b : b === CONST ? a : null;
                if (n.op === '/') return b === CONST ? a : null;
                if (n.op === '^') return a === CONST && b === CONST ? CONST : null;
                return null;
            }
            case 'call': {
                const args = n.args.map(walk);
                const u = args[0] ?? CONST;
                switch (n.fn) {
                    case 'derivative': {
                        if (u === null) return null;
                        const per = n.args[1]?.type === 'num' ? n.args[1].value : 1;
                        if (u === CONST || u === '') return '';
                        return per === 1 ? `${u}/s` : per === 60 ? `${u}/min` : per === 3600 ? `${u}/h` : null;
                    }
                    case 'delta':
                        return u === null ? null : u === CONST || u === '' ? '' : `Δ ${u}`;
                    case 'previous': case 'movingavg': case 'abs': case 'round': case 'floor': case 'ceil':
                        return u;
                    case 'if': {
                        const rest = args.slice(1);
                        if (rest.some((x) => x === null)) return null;
                        const units = [...new Set(rest.filter((x) => x !== CONST))];
                        return units.length === 0 ? CONST : units.length === 1 ? units[0] : null;
                    }
                    case 'min': case 'max': case 'coalesce': {
                        if (args.some((x) => x === null)) return null;
                        const units = [...new Set(args.filter((x) => x !== CONST))];
                        return units.length === 0 ? CONST : units.length === 1 ? units[0] : null;
                    }
                    default:
                        return null;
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
