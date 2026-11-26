/**
 * Boolean and discrete pens as step lanes: the value held from one stored point to the
 * next, one coloured segment per state, with the state's text. Pure.
 */
import { BAD, PenData, Value } from './series';
import { formatValue } from './format';

export interface Segment {
    start: number;
    end: number;
    value: Value;
    text: string;
    bad: boolean;
}

/** Segments in [start, end]; the last value is held until `until` (now, or the range end). */
export function segments(d: PenData, start: number, end: number, until: number,
    states?: Record<string, string>, format?: string): Segment[] {
    const out: Segment[] = [];
    const n = d.t.length;
    for (let i = 0; i < n; i++) {
        const a = d.t[i];
        // (Never past `until`: a row after it, such as a historian's bounding value past a
        // comparison's read, does not stretch the state beyond it.)
        if (a > until) break;
        const b = Math.min(i + 1 < n ? d.t[i + 1] : until, Math.max(a, until));
        if (b < start || a > end) {
            continue;
        }
        const v = d.v[i];
        const bad = v === null || (d.q ? d.q[i] === BAD : false);
        const text = bad ? 'Bad quality' : formatValue(v, format, undefined, states);
        const s = Math.max(a, start);
        const e = Math.min(b, end);
        const prev = out[out.length - 1];
        if (prev && prev.value === v && prev.bad === bad && prev.end === s) {
            prev.end = e;
        } else {
            out.push({ start: s, end: e, value: v, text, bad });
        }
    }
    return out;
}

/** Distinct states in order of first appearance, for colours and the legend. */
export function distinctStates(d: PenData): Value[] {
    const seen: Value[] = [];
    for (const v of d.v) {
        if (v !== null && !seen.includes(v)) {
            seen.push(v);
            if (seen.length > 50) break;
        }
    }
    return seen;
}

/**
 * Colour of a state: off/false/0 is a quiet grey, on/true/1 the pen colour, other states
 * the palette in order of their value.
 */
export function stateColor(v: Value, penColor: string, order: Value[], palette: string[]): string {
    if (v === 0 || v === '0' || v === false as unknown as Value || (typeof v === 'string' && /^(false|off)$/i.test(v))) {
        return '#c8c7c1';
    }
    if (v === 1 || v === '1' || (typeof v === 'string' && /^(true|on)$/i.test(v))) {
        return penColor;
    }
    const i = order.indexOf(v);
    return palette[(i < 0 ? 0 : i) % palette.length];
}
