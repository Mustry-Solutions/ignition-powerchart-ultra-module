/**
 * Boolean and discrete pens as step lanes: the value held from one stored point to the
 * next, one coloured segment per state, with the state's text. Pure.
 */
import { BAD, GAP, PenData, Value } from './series';
import { formatValue, stateName } from './format';
import { FALSE_COLOR } from './ink';
import { MAX_STATE_COLORS, MAX_STATE_KEY } from './state';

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
        // Nothing stored here (a gap): no state, the lane is empty up to the next value.
        if (d.q && d.q[i] === GAP) continue;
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

/** A boolean's colours when none are set: true a deep teal, false a quiet grey, on every chart alike. */
export const TRUE_COLOR = '#1f7a8c';
/** (Drawn in the theme's grey for off, `--pcu-state-off`: ink.themed.) */
export { FALSE_COLOR };

/**
 * Colour of a state, the same whatever range is shown and whatever the pen's place on the chart:
 * off/false/0 is a quiet grey, on/true/1 a deep teal, a state named in the pen's states its place
 * in that list, other numbers their value and other text a hash of it, each into the palette.
 * (Never the pen's colour: a boolean took it once, which made True blue on one chart and green
 * on the next.)
 */
export function stateColor(v: Value, states: Record<string, string> | undefined, palette: string[],
    colors?: StateColors): string {
    // A colour set for the state (by its value or its label) comes first.
    const set = colorFor(v, states, colors);
    if (set) return set;
    if (v === 0 || v === '0' || v === false as unknown as Value || (typeof v === 'string' && /^(false|off)$/i.test(v))) {
        return FALSE_COLOR;
    }
    if (v === 1 || v === '1' || v === true as unknown as Value || (typeof v === 'string' && /^(true|on)$/i.test(v))) {
        return TRUE_COLOR;
    }
    return palette[stateIndex(v, states) % palette.length];
}

/**
 * Colours set for states: one layer (value or label to colour), or layers with the strongest
 * first (a binding's, the chart's, the configuration's, see PenFacts.stateColors).
 */
export type StateColors = Record<string, string> | Array<Record<string, string>>;

/**
 * The colour set for a state, if any: from the first layer that names it, by the state's value
 * ("2", "Cleaning") or by its label from the states map, without regard to case or surrounding
 * spaces. Within a layer its value counts before its label (and a Boolean's words after both).
 */
export function colorFor(v: Value, states: Record<string, string> | undefined, colors: StateColors | undefined): string | undefined {
    if (!colors || v === null) return undefined;
    const want = [String(v), stateName(states, String(v))].filter((x): x is string => x !== undefined).map((x) => x.trim().toLowerCase());
    // (Booleans also by the words a lane shows for them.)
    if (v === true as unknown as Value || v === 1 || v === '1') want.push('true', 'on');
    if (v === false as unknown as Value || v === 0 || v === '0') want.push('false', 'off');
    for (const layer of Array.isArray(colors) ? colors : [colors]) {
        const keys = Object.keys(layer).map((k) => [k.trim().toLowerCase(), layer[k]] as const);
        for (const w of want) {
            const hit = keys.find(([k]) => k === w);
            if (hit) return hit[1];
        }
    }
    return undefined;
}

/**
 * The key a chart keeps a state's colour under: its value as stored ("1234", "Cleaning", "true"),
 * never the text a lane shows for it ("1,234" with a number format, a state's name), which colorFor
 * does not read as the value. The editor and the chart's colours use this one key.
 */
export function stateKey(v: Exclude<Value, null>): string {
    return String(v);
}

/** The keys of a chart's own colours that name the state `v` (by its value or its label, as colorFor reads them). */
export function ownStateKeys(v: Value, states: Record<string, string> | undefined, colors: Record<string, string> | undefined): string[] {
    if (!colors || v === null) return [];
    return Object.keys(colors).filter((k) => colorFor(v, states, { [k]: colors[k] }) !== undefined);
}

/**
 * A chart's own state colours with one state's colour set (or, `color` undefined, taken away): any
 * key of its own that names the state (an older chart's label, say) gives way to its key
 * (stateKey). Refused, with why, where a saved chart or a link would not keep it (state.ts): a
 * state longer than MAX_STATE_KEY characters, or more than MAX_STATE_COLORS colours on one pen.
 */
export function withStateColor(colors: Record<string, string> | undefined, state: { key: string; ownKeys: string[] },
    color: string | undefined): { stateColors: Record<string, string> | undefined } | { refusal: string } {
    const next = { ...(colors ?? {}) };
    for (const k of state.ownKeys) delete next[k];
    if (color !== undefined) {
        if (state.key.length === 0 || state.key.length > MAX_STATE_KEY) {
            return { refusal: state.key.length === 0 ? 'An empty text has no colour of its own.'
                : `A colour is kept for a state of at most ${MAX_STATE_KEY} characters; this one has ${state.key.length}.` };
        }
        next[state.key] = color;
        if (Object.keys(next).length > MAX_STATE_COLORS) {
            return { refusal: `A pen keeps at most ${MAX_STATE_COLORS} state colours: reset one to set another.` };
        }
    }
    return { stateColors: Object.keys(next).length ? next : undefined };
}

/** A colour as "#rrggbb" (a "#rgb" is widened), or undefined when it is none. */
export function hexColor(text: unknown): string | undefined {
    if (typeof text !== 'string') return undefined;
    const t = text.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(t)) return t.toLowerCase();
    const m = /^#([0-9a-fA-F])([0-9a-fA-F])([0-9a-fA-F])$/.exec(t);
    return m ? `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`.toLowerCase() : undefined;
}

/**
 * State colours as written on the gateway page, one per line: "Auto = #2e7d32". Lines that
 * do not read so are left out. Later lines win.
 */
export function parseStateColors(text: string | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of (text ?? '').split(/\r?\n/)) {
        const m = /^\s*(.+?)\s*[=:]\s*(#[0-9a-fA-F]{3,6})\s*$/.exec(line);
        const c = m ? hexColor(m[2]) : undefined;
        if (m && c) out[m[1]] = c;
    }
    return out;
}

/**
 * State colours: muted hues no pen uses (pens take the bright categorical palette), none red
 * (red reads as an alarm), so a lane's colours never look like another pen.
 */
export const STATE_PALETTE = ['#5b7c99', '#b07d48', '#8d6fae', '#3f8f8a', '#a8676f', '#8a7d55', '#6b6f8f'];

/** A colour made darker by a fraction (0..1), for "on" in a pen's lane. */
export function shade(color: string, by: number): string {
    const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
    if (!m) return color;
    const n = parseInt(m[1], 16);
    const f = (c: number) => Math.round(c * (1 - by)).toString(16).padStart(2, '0');
    return `#${f((n >> 16) & 255)}${f((n >> 8) & 255)}${f(n & 255)}`;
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
