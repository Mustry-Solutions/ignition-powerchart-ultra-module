/**
 * Bound pens: data an integrator binds into props.boundPens (a script binding, a named
 * query, ...). The documented format (README) is read leniently here. Pure.
 *
 * data can be:
 *  - a list of objects: [{ "t": 1732521600000, "v": 7.2, "q": 192, "min": 7.0, "max": 7.4 }, ...]
 *    timestamp key: t, ts, time, timestamp, t_stamp, date (epoch ms, ISO text or a date);
 *    value key: v, value, val, y; quality key (optional): q, quality (Ignition code, 192 good,
 *    or "Good"/"Bad"/true/false, also as text); min and max (optional) draw a band. A dataset
 *    bound into the prop reaches the component as such a list, one object per row keyed by
 *    its column names (Perspective 8.3.6, PropertyTree.read): keys of other names are taken
 *    in their order, the first the time and the first other the value (see columnsOf).
 *  - a list of [t, value] or [t, value, quality] pairs;
 *  - a dataset as { columns, rows } or { $columns, data }, its columns by the same rule.
 *
 * A pen can pass its limits beside its data: limits: { "lo": 6.9, "hi": 7.3, "draw": "band" }.
 * And how often it has a row at least: gapAfter (ms, or text such as "15m", "2h"): rows further
 * apart than that have a gap between them, where the line breaks.
 */
import { boundLimitsOf, LimitSource } from './limits';
import { BAD, chartTexts, GOOD, markGaps, PenData, UNCERTAIN, Value } from './series';
import { MAX_NOTE_TEXT, Note, validColor } from './state';

export interface BoundPenDef {
    id: string;
    name: string;
    unit: string;
    format: string;
    color?: string;
    discrete: boolean;
    states: Record<string, string>;
    /** Colours the binding sets per state: `states: {"2": {"label": "Cleaning", "color": "#2f6fb0"}}`. */
    stateColors: Record<string, string>;
    /** How the binding asks for it to be drawn: "line", "area", "bar" or "points". */
    style?: 'line' | 'area' | 'bar' | 'points';
    visible: boolean;
    /** What the chart draws: the rows, with a gap point where `gapAfter` breaks the line, a long text value cut (`chartText`). */
    data: PenData;
    /**
     * The rows as the binding gives them, without the chart's gap points: what an export
     * writes and calculates from (a row the binding marks bad stays, as it is).
     */
    rows: PenData;
    /** Rows that could not be read. */
    skipped: number;
    /**
     * The range the rows cover, when the binding says so (`start`, `end`): a pen bound to a
     * query of the visible range. The chart then knows when the rows have not caught up.
     */
    covers?: { start: number; end: number };
    /**
     * Why the range the binding gives is not one (a start without an end, an end before its start,
     * a value that is no time): not a pen without a range, so neither the chart nor an export takes
     * its rows as covering anything. Absent when the binding gives a range or gives neither.
     */
    coverProblem?: string;
    /** Rows further apart than this (ms) have a gap between them; absent when the binding gives none. */
    gapAfter?: number;
    /**
     * Its limits, when the binding passes them: `limits: {"lolo": 6.8, "lo": 6.9, "hi": 7.3,
     * "hihi": 7.4, "draw": "both"}` (keys in any case, `HiHi`, `high`, `LL` ...).
     */
    limits?: LimitSource;
}

const T_KEYS = ['t', 'ts', 'time', 'timestamp', 't_stamp', 'tstamp', 'date', 'datetime'];
const V_KEYS = ['v', 'value', 'val', 'y'];
const Q_KEYS = ['q', 'quality'];

/** Where each part of a row is, by column (or key) index; -1: none. */
interface Columns {
    t: number;
    v: number;
    q: number;
    min: number;
    max: number;
}

/**
 * The columns of a row by their names (any case): the time and value by their known names, else
 * the time the first column of no known name and the value the first other one (a dataset's
 * `sampled_at`, `value`; `sampled_at`, `ntu`), quality, min and max only by their names. A row
 * with no value column has no time by position either.
 */
function columnsOf(names: string[]): Columns {
    const lower = names.map((n) => n.toLowerCase());
    const find = (keys: string[]) => lower.findIndex((n) => keys.includes(n));
    const q = find(Q_KEYS);
    const min = lower.indexOf('min');
    const max = lower.indexOf('max');
    const named = new Set([...T_KEYS, ...V_KEYS, ...Q_KEYS, 'min', 'max']);
    const free = lower.map((n, i) => (named.has(n) ? -1 : i)).filter((i) => i >= 0);
    let t = find(T_KEYS);
    let v = find(V_KEYS);
    // (A time by position only beside a value: a row of one other key, { foo: 1 }, has no time.)
    if (t < 0 && free.length >= (v < 0 ? 2 : 1)) t = free.shift()!;
    if (v < 0 && t >= 0) v = free.find((i) => i !== t) ?? -1;
    return { t, v, q, min, max };
}

/** The unit of a bound pen's numeric row times (`timeUnit`): epoch milliseconds unless it says seconds. */
export type TimeUnit = 'ms' | 's';

/**
 * ISO 8601 text a bound time is read from: a date (`2026-11-30`, UTC midnight) or a date and time
 * to the minute, second or a fraction (`2026-11-30T10:00:00.5`; a space for the `T` as SQL writes
 * it), with `Z` or an offset (`+01:00`, `+0100`), else the browser's time zone. Groups: year,
 * month, day, hour, minute, second.
 */
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** ISO 8601 text as an instant, or null when it is not such text or names a day or time there is not. */
export function isoTime(s: string): number | null {
    const m = ISO_TIME.exec(s);
    if (!m) return null;
    const [y, mo, d, h, mi, sec] = m.slice(1).map((x) => (x === undefined ? 0 : Number(x)));
    // (Date.parse moves 31 February on to March: a day the calendar has not is no time.)
    const day = new Date(Date.UTC(y, mo - 1, d));
    if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d || h > 23 || mi > 59 || sec > 59) return null;
    // (Written in the form every browser reads alike: a `T`, and an offset with its colon.)
    const n = Date.parse(s.replace(' ', 'T').replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return Number.isFinite(n) ? n : null;
}

/**
 * A bound time: a number (or numeric text) in `unit` since the epoch, ISO 8601 text (ISO_TIME) or
 * a date. Any other text is no time (`Date.parse` reads '-5' as a day in 2001). The unit is never
 * guessed: 1 January 1972 in milliseconds is in 1972.
 */
export function parseTime(x: unknown, unit: TimeUnit = 'ms'): number | null {
    if (typeof x === 'number' && Number.isFinite(x)) {
        return Math.round(unit === 's' ? x * 1000 : x);
    }
    if (x instanceof Date) {
        const n = x.getTime();
        return Number.isFinite(n) ? n : null;
    }
    if (typeof x === 'string' && x.trim()) {
        const s = x.trim();
        if (/^\d+(\.\d+)?$/.test(s)) {
            return parseTime(parseFloat(s), unit);
        }
        return isoTime(s);
    }
    if (typeof x === 'object' && x !== null) {
        const o = x as Record<string, unknown>;
        // A qualified value as Perspective may send it: { value, quality, timestamp }.
        if ('value' in o) {
            return parseTime(o.value, unit);
        }
    }
    return null;
}

export function parseValue(x: unknown, keepText: boolean | ((text: string) => string | undefined) = false): Value {
    if (x === null || x === undefined) {
        return null;
    }
    if (typeof x === 'number') {
        return Number.isFinite(x) ? x : null;
    }
    if (typeof x === 'boolean') {
        return x ? 1 : 0;
    }
    if (typeof x === 'string') {
        const s = x.trim();
        // Text of a discrete pen stays text: "001" and "1" are different states.
        if (typeof keepText === 'function') {
            const code = keepText(x);
            if (code !== undefined) return code;
        }
        if (keepText !== true && s !== '' && /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) {
            return parseFloat(s);
        }
        return x;
    }
    if (typeof x === 'object' && 'value' in (x as Record<string, unknown>)) {
        return parseValue((x as Record<string, unknown>).value, keepText);
    }
    return String(x);
}

export function parseQuality(x: unknown): number {
    if (x === undefined || x === null || x === '') {
        return GOOD;
    }
    if (typeof x === 'boolean') {
        return x ? GOOD : BAD;
    }
    // (As text too, as a query or a script may give it: "192", "true".)
    if (typeof x === 'string') {
        const s = x.trim();
        if (/^[-+]?\d+(\.\d+)?$/.test(s)) return parseQuality(parseFloat(s));
        if (/^(true|false)$/i.test(s)) return parseQuality(s.toLowerCase() === 'true');
    }
    if (typeof x === 'number' && Number.isFinite(x)) {
        // As Ignition reads them: a full 32-bit code has its level in the top two bits
        // (0 good, 1 uncertain, 2 bad, 3 error), e.g. Good 192, Uncertain 1073742080,
        // Bad -2147483136; a small number is a subcode: 0 to 255 good (192 Good,
        // 200 Good_Provisional), 256 to 511 uncertain, 512 to 767 bad, 768 and up error.
        const code = Math.trunc(x);
        if (code < 0 || code >= 0x40000000) {
            const level = (code >>> 30) & 3;
            return level === 0 ? GOOD : level === 1 ? UNCERTAIN : BAD;
        }
        return code < 256 ? GOOD : code < 512 ? UNCERTAIN : BAD;
    }
    const s = String(x).toLowerCase();
    if (s.startsWith('good')) {
        return GOOD;
    }
    if (s.startsWith('uncertain')) {
        return UNCERTAIN;
    }
    return BAD;
}

interface Row {
    t: unknown;
    v: unknown;
    q?: unknown;
    min?: unknown;
    max?: unknown;
}

/** Rows of a dataset in the shapes Perspective uses for dataset props. */
function datasetRows(o: Record<string, unknown>): Row[] | null {
    const cols = (o.columns ?? o.$columns) as unknown;
    const rows = (o.rows ?? o.data) as unknown;
    if (!Array.isArray(cols) || !Array.isArray(rows)) {
        return null;
    }
    const names = cols.map((c) => String(typeof c === 'object' && c !== null ? (c as Record<string, unknown>).name : c));
    const { t: ti, v: vi, q: qi, min: mini, max: maxi } = columnsOf(names);
    // Row-major [[...], ...], or column-major [[col0...], [col1...]] when that is the only fit.
    const first = rows[0];
    const rowMajor = !(rows.length === names.length && Array.isArray(first) && first.length !== names.length);
    // (A row, or a column, that is not an array (null too) holds nothing: such a row has no time, so
    // it is skipped and counted as unreadable, never thrown while the chart draws.)
    const get = (r: number, c: number): unknown => {
        if (c < 0) return undefined;
        const line = rowMajor ? rows[r] : rows[c];
        return Array.isArray(line) ? line[rowMajor ? c : r] : undefined;
    };
    const count = rowMajor ? rows.length : (Array.isArray(rows[0]) ? (rows[0] as unknown[]).length : 0);
    const out: Row[] = [];
    for (let r = 0; r < count; r++) {
        out.push({ t: get(r, ti), v: get(r, vi), q: get(r, qi), min: get(r, mini), max: get(r, maxi) });
    }
    return out;
}

function toRows(data: unknown): Row[] {
    if (Array.isArray(data)) {
        // (The columns of each set of keys worked out once: a dataset's rows all have the same.)
        const known = new Map<string, Columns>();
        return data.map((r) => {
            if (Array.isArray(r)) {
                return { t: r[0], v: r[1], q: r[2] };
            }
            if (typeof r === 'object' && r !== null) {
                const o = r as Record<string, unknown>;
                const keys = Object.keys(o);
                const id = keys.join('\u0000');
                let c = known.get(id);
                if (!c) {
                    c = columnsOf(keys);
                    known.set(id, c);
                }
                const at = (i: number) => (i < 0 ? undefined : o[keys[i]]);
                return { t: at(c.t), v: at(c.v), q: at(c.q), min: at(c.min), max: at(c.max) };
            }
            return { t: undefined, v: undefined };
        });
    }
    if (typeof data === 'object' && data !== null) {
        return datasetRows(data as Record<string, unknown>) ?? [];
    }
    return [];
}

/**
 * Rows to pen data, sorted by time; rows without a readable time are skipped. With
 * keepText, numeric-looking strings stay strings (an explicitly discrete pen), or become the code it returns.
 * Numeric times are in `unit` (the pen's `timeUnit`).
 */
export function parseRows(data: unknown, keepText: boolean | ((text: string) => string | undefined) = false, unit: TimeUnit = 'ms'):
    { data: PenData; skipped: number } {
    const rows = toRows(data);
    const parsed: Array<{ t: number; v: Value; q: number; min: number | null; max: number | null }> = [];
    let skipped = 0;
    let band = false;
    for (const r of rows) {
        const t = parseTime(r.t, unit);
        if (t === null) {
            skipped++;
            continue;
        }
        const min = typeof r.min === 'number' ? r.min : null;
        const max = typeof r.max === 'number' ? r.max : null;
        band = band || min !== null || max !== null;
        parsed.push({ t, v: parseValue(r.v, keepText), q: parseQuality(r.q), min, max });
    }
    parsed.sort((a, b) => a.t - b.t);
    const d: PenData = { mode: band ? 'agg' : 'raw', t: parsed.map((p) => p.t), v: parsed.map((p) => p.v) };
    if (band) {
        d.min = parsed.map((p) => p.min ?? (typeof p.v === 'number' ? p.v : null));
        d.max = parsed.map((p) => p.max ?? (typeof p.v === 'number' ? p.v : null));
    }
    if (parsed.some((p) => p.q !== GOOD)) {
        d.q = parsed.map((p) => p.q);
    }
    return { data: d, skipped };
}

const DURATION_UNITS: Record<string, number> = { ms: 1, s: 1000, sec: 1000, m: 60_000, min: 60_000, h: 3_600_000,
    hr: 3_600_000, d: 86_400_000, w: 7 * 86_400_000 };

/** A duration in ms: a number of ms, or text such as "90s", "15m", "2h", "1d"; undefined when not one. */
export function parseDuration(x: unknown): number | undefined {
    if (typeof x === 'number') return Number.isFinite(x) && x > 0 ? x : undefined;
    if (typeof x !== 'string') return undefined;
    const m = /^\s*(\d+(?:\.\d+)?)\s*([a-z]*)\s*$/i.exec(x);
    if (!m) return undefined;
    const unit = m[2] ? DURATION_UNITS[m[2].toLowerCase()] : 1;
    const ms = unit === undefined ? NaN : parseFloat(m[1]) * unit;
    return ms > 0 ? ms : undefined;
}

function s(x: unknown): string {
    return typeof x === 'string' ? x : x === undefined || x === null ? '' : String(x);
}

/**
 * The range a binding gives for its rows (a bound pen's `start` and `end`): none only when it has
 * neither field; once it has either (null too: a binding that clears them while its query runs
 * still holds the rows of the one before), the range, or why what it gives is not a range.
 */
export function coverOf(o: Record<string, unknown>): { covers?: { start: number; end: number }; coverProblem?: string } {
    // (A field is there when the binding wrote it, null included; JSON has no undefined.)
    const field = (k: 'start' | 'end') => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
    if (!field('start') && !field('end')) return {};
    const given = (x: unknown) => x !== undefined && x !== null;
    if (!given(o.start) && !given(o.end)) return { coverProblem: 'it gives neither a start nor an end for its rows' };
    if (!given(o.start) || !given(o.end)) {
        return { coverProblem: `it gives ${given(o.start) ? 'a start but no end' : 'an end but no start'} for its rows` };
    }
    const a = parseTime(o.start);
    const b = parseTime(o.end);
    if (a === null || a <= 0) return { coverProblem: 'its start is not a time' };
    if (b === null || b <= 0) return { coverProblem: 'its end is not a time' };
    if (b < a) return { coverProblem: 'its end is before its start' };
    return { covers: { start: a, end: b } };
}

/** What a bound pen whose range is not one says, for the chart and an export alike (`named` false: after the pen's name). */
export function coverWords(b: Pick<BoundPenDef, 'id' | 'coverProblem'>, named = true): string {
    const why = `${b.coverProblem}, so the range its rows cover is not known. Give both start and end, or neither.`;
    return named ? `Bound pen '${b.id}': ${why}` : why;
}

/**
 * Whether a bound pen's rows are the answer to the range props.output asked its binding for
 * (`dataStart` to `end`, as an export holds it): always when it gives no range, never when the
 * range it gives is not one (`coverProblem`), else only when it gives exactly that range. An
 * earlier answer for a wider range is not one: after a zoom in, those rows are of a read before.
 */
export function boundAnswers(def: BoundPenDef, asked: { dataStart: number; end: number }): boolean {
    if (def.coverProblem) return false;
    return !def.covers || (def.covers.start === asked.dataStart && def.covers.end === asked.end);
}

/** props.boundPens to pen definitions; entries without an id get one from their position. */
export function parseBoundPens(raw: unknown): BoundPenDef[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const out: BoundPenDef[] = [];
    const ids = new Set<string>();
    raw.forEach((item, i) => {
        if (typeof item !== 'object' || item === null) {
            return;
        }
        const o = item as Record<string, unknown>;
        let id = s(o.id).trim() || s(o.name).trim() || `bound${i + 1}`;
        while (ids.has(id)) {
            id = `${id}_${i + 1}`;
        }
        ids.add(id);
        const states: Record<string, string> = {};
        const stateColors: Record<string, string> = {};
        if (typeof o.states === 'object' && o.states !== null) {
            for (const [k, v] of Object.entries(o.states as Record<string, unknown>)) {
                // A state is a label, or an object with a label and a colour.
                if (typeof v === 'object' && v !== null) {
                    const sv = v as Record<string, unknown>;
                    states[k] = s(sv.label ?? sv.text ?? k);
                    const c = typeof sv.color === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(sv.color.trim())
                        ? sv.color.trim().toLowerCase() : undefined;
                    if (c) stateColors[k] = c.length === 4 ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}` : c;
                } else {
                    states[k] = s(v);
                }
            }
        }
        // An explicitly discrete pen keeps its values as written ("001" and "01" are two
        // states, also when a states map names them). A pen that is discrete through its
        // states map keeps a code the map names in a form a number would lose ("001");
        // other numeric text stays a number, so "1" is state 1.
        // A key as written first, then the trimmed text (fixed-width SQL text such as "001 "
        // is code "001").
        const named = (c: string) => Object.prototype.hasOwnProperty.call(states, c) && String(parseFloat(c)) !== c;
        // (A key written padded, such as "001 ", is also the code of the text "001": kept as
        // that text, and named by the padded key when shown.)
        const padded = new Set(Object.keys(states).filter((k) => k !== k.trim() && named(k)).map((k) => k.trim()));
        const keepCode = (x: string) => (named(x) ? x : named(x.trim()) || padded.has(x.trim()) ? x.trim() : undefined);
        // (Row times in seconds only when the pen says so; its start and end are milliseconds whatever it says.)
        const rows = parseRows(o.data, o.discrete === true || keepCode, o.timeUnit === 's' ? 's' : 'ms');
        const gapAfter = parseDuration(o.gapAfter);
        // The chart's own copy has its long text values cut as the gateway cuts a tag's (a code
        // the states map names stays as written, so it keeps its label); an export writes the rows.
        const shown = chartTexts(rows.data, (x) => Object.prototype.hasOwnProperty.call(states, x));
        const data = gapAfter ? markGaps(shown, gapAfter) : shown;
        const skipped = rows.skipped;
        const textValues = data.v.some((v) => typeof v === 'string');
        out.push({
            id,
            name: s(o.name) || id,
            unit: s(o.unit),
            format: s(o.format),
            color: validColor(o.color),
            discrete: o.discrete === true || Object.keys(states).length > 0 || textValues,
            states,
            stateColors,
            style: o.style === 'area' || o.style === 'bar' || o.style === 'points' || o.style === 'line' ? o.style : undefined,
            visible: o.visible !== false,
            data,
            rows: rows.data,
            skipped,
            ...coverOf(o),
            ...(gapAfter ? { gapAfter } : {}),
            ...(boundLimitsOf(o.limits) ? { limits: boundLimitsOf(o.limits) } : {})
        });
    });
    return out;
}

/** Most annotations of a binding the chart shows: the newest touching the range, as the gateway keeps historian notes. */
export const MAX_BOUND_NOTES = 1000;

/**
 * The annotations a binding on the view gives (props.annotations: time, optional endTime, text,
 * colour), as notes with ids of their own (`bound0`, `bound1`, ...); an entry without a time is
 * left out, an end not after its time ignored, its text cut as a chart note's (`MAX_NOTE_TEXT`)
 * and a colour kept only as a chart's colour (`validColor`).
 */
export function parseAnnotations(raw: unknown): Note[] {
    if (!Array.isArray(raw)) return [];
    const out: Note[] = [];
    raw.forEach((a, i) => {
        if (!a || typeof a !== 'object') return;
        const o = a as Record<string, unknown>;
        const t = parseTime(o.time);
        if (t === null) return;
        const t2 = parseTime(o.endTime);
        out.push({ id: `bound${i}`, t, t2: t2 !== null && t2 > t ? t2 : undefined, text: String(o.text ?? '').slice(0, MAX_NOTE_TEXT),
            color: validColor(o.color) });
    });
    return out;
}

/**
 * The bound annotations a chart shows over a range: those touching it, the newest
 * `MAX_BOUND_NOTES` when there are more (`truncated`), in the binding's order. The same list
 * while none is left out.
 */
export function boundNotesIn(notes: Note[], start: number, end: number, max = MAX_BOUND_NOTES): { notes: Note[]; truncated: boolean } {
    if (notes.length <= max) return { notes, truncated: false };
    const touching = notes.filter((n) => n.t <= end && (n.t2 ?? n.t) >= start);
    if (touching.length <= max) return { notes: touching, truncated: false };
    const kept = new Set([...touching].sort((a, b) => b.t - a.t).slice(0, max));
    return { notes: touching.filter((n) => kept.has(n)), truncated: true };
}
