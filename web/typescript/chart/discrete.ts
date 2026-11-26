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
        // (Data held only to a time, such as a comparison's read, never runs past `until`: a
        // row after it does not stretch the state beyond. Other data, a bound pen's planned
        // states say, shows its later rows.)
        const cut = d.heldUntil !== undefined;
        if (cut && a > until) break;
        // (The last state is held to `until`; a planned one starting later, to the end.)
        const next = i + 1 < n ? d.t[i + 1] : a > until ? Math.max(a, end) : until;
        const b = cut ? Math.min(next, Math.max(a, until)) : next;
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
 * Colour of a state, the same whatever range is shown: off/false/0 is a quiet grey,
 * on/true/1 the pen colour, a state named in the pen's states its place in that list,
 * other numbers their value and other text a hash of it, each into the palette.
 */
export function stateColor(v: Value, penColor: string, states: Record<string, string> | undefined, palette: string[]): string {
    if (v === 0 || v === '0' || v === false as unknown as Value || (typeof v === 'string' && /^(false|off)$/i.test(v))) {
        return '#c8c7c1';
    }
    if (v === 1 || v === '1' || (typeof v === 'string' && /^(true|on)$/i.test(v))) {
        return penColor;
    }
    // (Red reads as an alarm: states use the other palette colours.)
    const calm = palette.filter((c) => c.toLowerCase() !== '#e34948' && c.toLowerCase() !== penColor.toLowerCase());
    return calm[stateIndex(v, states) % calm.length];
}

function stateIndex(v: Value, states: Record<string, string> | undefined): number {
    const key = String(v);
    if (states) {
        const keys = Object.keys(states).filter((k) => k !== '0' && k !== '1');
        const i = keys.indexOf(key);
        if (i >= 0) return i;
    }
    if (typeof v === 'number' && Number.isFinite(v)) return Math.abs(Math.round(v));
    let h = 5381;
    for (let i = 0; i < key.length; i++) h = ((h * 33) ^ key.charCodeAt(i)) >>> 0;
    return h;
}
