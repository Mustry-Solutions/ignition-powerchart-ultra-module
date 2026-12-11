/**
 * Number formats (Ignition-style patterns such as "#,##0.00", "0.0%", "0.00E0") and
 * dates and times in the chart's time zone with a 24-hour clock. Pure.
 */

/**
 * ISO 8601 text a time is read from: a date (`2026-11-30`, UTC midnight) or a date and time to the
 * minute, second or a fraction (`2026-11-30T10:00:00.5`; a space for the `T` as SQL writes it),
 * with `Z` or an offset (`+01:00`, `+0100`, or `+01` as PostgreSQL writes a `timestamptz` as text),
 * else in the browser's time zone. Groups: year, month, day, hour, minute, second, zone.
 */
export const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

/**
 * ISO 8601 text (ISO_TIME) as an instant, or null when it is not such text or names a day, time or
 * offset there is not. `zoned`: a date and time must name its zone (a date alone stays UTC midnight).
 */
export function isoTime(s: string, zoned = false): number | null {
    const m = ISO_TIME.exec(s);
    if (!m) return null;
    const zone = m[7];
    if (zoned && m[4] !== undefined && zone === undefined) return null;
    const [y, mo, d, h, mi, sec] = m.slice(1, 7).map((x) => (x === undefined ? 0 : Number(x)));
    // (Date.parse moves 31 February on to March: a day the calendar has not is no time.)
    const day = new Date(Date.UTC(y, mo - 1, d));
    if (day.getUTCMonth() !== mo - 1 || day.getUTCDate() !== d || h > 23 || mi > 59 || sec > 59) return null;
    // (Written in the form every browser reads alike: a `T`, and an offset with its hours and minutes and their colon.)
    const offset = zone === undefined || zone === 'Z' ? zone ?? '' : `${zone.slice(0, 3)}:${zone.length > 3 ? zone.slice(-2) : '00'}`;
    if (offset.length > 1 && (Number(offset.slice(1, 3)) > 23 || Number(offset.slice(4)) > 59)) return null;
    const n = Date.parse(s.slice(0, s.length - (zone?.length ?? 0)).replace(' ', 'T') + offset);
    return Number.isFinite(n) ? n : null;
}

interface NumberPattern {
    prefix: string;
    suffix: string;
    grouping: boolean;
    minInt: number;
    minFrac: number;
    maxFrac: number;
    percent: boolean;
    scientific: boolean;
}

const patternCache = new Map<string, NumberPattern | null>();

/** The most decimals a number format shows. */
export const MAX_DECIMALS = 20;

export function parsePattern(pattern: string): NumberPattern | null {
    if (patternCache.has(pattern)) {
        return patternCache.get(pattern)!;
    }
    // The first section only (positive numbers); negative numbers get a minus sign.
    const p = pattern.split(';')[0];
    const m = /^([^#0,.]*)([#0,]*)(?:\.([#0]*))?(E0+)?([^#0]*)$/.exec(p);
    let out: NumberPattern | null = null;
    if (m && (m[2] || m[3])) {
        const int = m[2] ?? '';
        const frac = m[3] ?? '';
        out = {
            prefix: m[1].replace(/'/g, ''),
            suffix: m[5].replace(/'/g, ''),
            grouping: int.includes(','),
            minInt: Math.max(int.replace(/[^0]/g, '').length, m[3] !== undefined ? 0 : 1),
            // (At most 20 decimals, as toFixed and toExponential allow 100 and a longer pattern
            // says nothing more of a double.)
            minFrac: Math.min(MAX_DECIMALS, frac.replace(/[^0]/g, '').length),
            maxFrac: Math.min(MAX_DECIMALS, frac.length),
            percent: m[5].includes('%'),
            scientific: !!m[4]
        };
    }
    patternCache.set(pattern, out);
    return out;
}

function group(int: string): string {
    return int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Default when a pen has no format: enough digits for the value's size, no noise. From 1 up, three
 * decimals at most (fewer as it grows); below 1, four significant digits (0.000139, 0.00015); below
 * 0.0001 and from a billion on, four significant digits as a power of ten (1.39e-5). Trailing
 * zeros are dropped.
 */
export function autoFormat(v: number): string {
    if (!Number.isFinite(v)) {
        return '';
    }
    const a = Math.abs(v);
    if (a !== 0 && (a >= 1e9 || a < 1e-4)) {
        return v.toExponential(3).replace(/\.?0+e/, 'e');
    }
    const s = (a < 1 ? v.toPrecision(4) : v.toFixed(a >= 1000 ? 1 : a >= 100 ? 2 : 3)).replace(/\.?0+$/, '');
    const [i, f] = s.split('.');
    const neg = i.startsWith('-');
    const body = group(neg ? i.slice(1) : i);
    return (neg ? '-' : '') + body + (f ? '.' + f : '');
}

export function formatNumber(v: number, pattern?: string): string {
    if (!Number.isFinite(v)) {
        return '';
    }
    const p = pattern ? parsePattern(pattern) : null;
    if (!p) {
        return autoFormat(v);
    }
    let x = p.percent ? v * 100 : v;
    if (p.scientific) {
        const s = x.toExponential(Math.max(p.minFrac, p.maxFrac));
        return p.prefix + s.replace('e+', 'E').replace('e', 'E') + p.suffix;
    }
    const neg = x < 0;
    x = Math.abs(x);
    let s = x.toFixed(p.maxFrac);
    if (p.maxFrac > p.minFrac) {
        const [i, f] = s.split('.');
        let frac = f ?? '';
        while (frac.length > p.minFrac && frac.endsWith('0')) {
            frac = frac.slice(0, -1);
        }
        s = frac ? `${i}.${frac}` : i;
    }
    let [int, frac] = s.split('.');
    if (p.minInt === 0 && int === '0' && frac) {
        int = '';
    }
    while (int.length < p.minInt) {
        int = '0' + int;
    }
    if (p.grouping) {
        int = group(int);
    }
    const body = frac ? `${int}.${frac}` : int;
    const isZero = !/[1-9]/.test(body);
    return (neg && !isZero ? '-' : '') + p.prefix + body + p.suffix;
}

const NUMERIC = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

/** The name a states map gives a key; only its own keys ("constructor" is no state). */
export function stateName(states: Record<string, string> | undefined, key: string): string | undefined {
    return states && Object.prototype.hasOwnProperty.call(states, key) ? states[key] : undefined;
}

/** The name of a key written with padding ("001 ") for the text it pads ("001"). */
function paddedName(states: Record<string, string> | undefined, text: string): string | undefined {
    if (!states || text === '') return undefined;
    const key = Object.keys(states).find((k) => k !== text && k.trim() === text);
    return key === undefined ? undefined : states[key];
}

/** A value as shown in the x-trace and legend: number with unit, or the text of a state. */
export function formatValue(v: number | string | null, pattern?: string, unit?: string,
    states?: Record<string, string>): string {
    if (v === null || v === undefined) {
        return '';
    }
    if (typeof v === 'string') {
        // The exact text first (a states map can name "001" and "01" apart), then the
        // number it writes ("1.0" or "1 " from a text column is state 1).
        const n = v.trim();
        const num = NUMERIC.test(n) ? String(parseFloat(n)) : undefined;
        return stateName(states, v) ?? stateName(states, n) ?? paddedName(states, n)
            ?? (num !== undefined ? stateName(states, num) : undefined) ?? v;
    }
    if (states) {
        const text = stateName(states, String(v)) ?? stateName(states, String(Math.round(v)));
        if (text !== undefined) {
            return text;
        }
    }
    const n = formatNumber(v, pattern);
    return unit ? `${n} ${unit}` : n;
}

// ----- dates and times -----

export interface WallTime {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
    ms: number;
    weekday: number;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(tz: string): Intl.DateTimeFormat {
    let f = dtfCache.get(tz);
    if (!f) {
        f = new Intl.DateTimeFormat('en-GB', {
            timeZone: tz || undefined,
            hourCycle: 'h23',
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: 'numeric',
            second: 'numeric',
            weekday: 'short'
        });
        dtfCache.set(tz, f);
    }
    return f;
}

/** Whether the browser knows this IANA time zone. */
export function validTimeZone(tz: string): boolean {
    if (!tz) {
        return true;
    }
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone: tz });
        return true;
    } catch {
        return false;
    }
}

export function browserTimeZone(): string {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
        return 'UTC';
    }
}


const offsetCache = new Map<string, number>();

/** The latest instant a Date holds (and minus it the earliest). */
export const DATE_LIMIT = 8.64e15;

/** Whether t is an instant a Date holds. */
export function validInstant(t: number): boolean {
    return Number.isFinite(t) && Math.abs(t) <= DATE_LIMIT;
}

/**
 * Offset of the zone from UTC at t, in ms (UTC+1 is 3600000). Cached per quarter hour. 0 for a t
 * no Date holds, so a calculation with it gives a time that is not valid instead of throwing.
 */
export function offsetAt(t: number, tz: string): number {
    if (!validInstant(t)) {
        return 0;
    }
    const key = `${tz}|${Math.floor(t / 900_000)}`;
    const hit = offsetCache.get(key);
    if (hit !== undefined) {
        return hit;
    }
    const parts = dtf(tz).formatToParts(new Date(t));
    const get = (type: string) => parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
    const off = asUtc - Math.floor(t / 1000) * 1000;
    if (offsetCache.size > 20_000) {
        offsetCache.clear();
    }
    offsetCache.set(key, off);
    return off;
}

/** The wall-clock time at t in the zone. */
export function wallTime(t: number, tz: string): WallTime {
    const local = new Date(t + offsetAt(t, tz));
    return {
        year: local.getUTCFullYear(),
        month: local.getUTCMonth() + 1,
        day: local.getUTCDate(),
        hour: local.getUTCHours(),
        minute: local.getUTCMinutes(),
        second: local.getUTCSeconds(),
        ms: local.getUTCMilliseconds(),
        weekday: local.getUTCDay()
    };
}

/** The instant of a wall-clock time in the zone (the earlier one in a DST overlap). */
export function fromWallTime(w: Omit<WallTime, 'weekday'>, tz: string): number {
    const guess = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second, w.ms);
    let t = guess - offsetAt(guess, tz);
    t = guess - offsetAt(t, tz);
    return t;
}

/**
 * The instant a calendar day starts in the zone, by Java's rule (`LocalDate.atStartOfDay(zone)`,
 * the gateway's): its midnight, the earlier one where midnight happens twice, and where the
 * clocks skip midnight the first instant after the skip (America/Santiago on 7 September 2025
 * starts at 01:00, 04:00 UTC).
 */
export function startOfDay(year: number, month: number, day: number, tz: string): number {
    const midnight = { year, month, day, hour: 0, minute: 0, second: 0, ms: 0 };
    const at = wallInstants(midnight, tz);
    if (at.length) return at[0];
    // In a skip: midnight read with the offset after it is an instant before the change, read
    // with the offset before it one after. The change lies between them, on a quarter hour.
    const guess = Date.UTC(year, month - 1, day);
    const near = guess - offsetAt(guess, tz);
    const early = offsetAt(near - 3 * 3_600_000, tz);
    const late = offsetAt(near + 3 * 3_600_000, tz);
    const from = guess - Math.max(early, late);
    const to = guess - Math.min(early, late);
    const Q = 900_000;
    for (let t = Math.ceil(from / Q) * Q; t <= to; t += Q) {
        if (offsetAt(t, tz) !== offsetAt(from, tz)) return t;
    }
    return fromWallTime(midnight, tz);
}

/**
 * Every instant at which the zone's clock shows this wall time: none in a gap (clocks
 * going forward), two in a fold (clocks going back, by an hour or by 30 minutes), else
 * one. In time order. The one resolver behind typed times and the time axis.
 */
export function wallInstants(w: Omit<WallTime, 'weekday'>, tz: string): number[] {
    const guess = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second, w.ms);
    // Each offset the zone has around this wall time gives one candidate instant.
    // (probed around the real instant, which is the wall time less roughly its offset).
    const near = guess - offsetAt(guess, tz);
    const offsets = new Set<number>();
    for (const probe of [-3, -1, 0, 1, 3]) offsets.add(offsetAt(near + probe * 3_600_000, tz));
    const out: number[] = [];
    for (const off of offsets) {
        const t = guess - off;
        if (offsetAt(t, tz) === off && !out.includes(t)) out.push(t);
    }
    return out.sort((a, b) => a - b);
}

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** 2026-11-25 14:03:07 (with .123 when ms is true). */
export function formatDateTime(t: number, tz: string, ms = false): string {
    const w = wallTime(t, tz);
    return `${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
        + (ms ? `.${pad(w.ms, 3)}` : '');
}

/** Tue 25 Nov 2026 14:03:07, with the offset when the time happens twice that night. */
export function formatLong(t: number, tz: string, withMs = false): string {
    const w = wallTime(t, tz);
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]} ${w.year} ${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
        + (withMs ? `.${pad(w.ms, 3)}` : '') + (isAmbiguous(t, tz) ? ` ${offsetText(offsetAt(t, tz))}` : '');
}

/**
 * The one short form of a time inside x-trace boxes and the phone readout: "Fri 27 Nov 21:00"
 * (with the seconds when asked and not 0, the year when it is not the year of `ref`). The trace's
 * header has the full form (formatLong).
 */
export function formatBoxTime(t: number, tz: string, ref = t, seconds = false): string {
    const w = wallTime(t, tz);
    const year = wallTime(ref, tz).year !== w.year ? ` ${w.year}` : '';
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}${year} ${pad(w.hour)}:${pad(w.minute)}${seconds && w.second ? `:${pad(w.second)}` : ''}`;
}

/**
 * The short form to the minute, with the offset when the time happens twice that night: "Sun 25 Oct 02:30 +01:00"
 * (the year when it is not the year of `ref`), so a time in the hour clocks go back says which of the two it is.
 */
export function formatBoxMinute(t: number, tz: string, ref = t): string {
    return formatBoxTime(t, tz, ref) + (isAmbiguous(t, tz) ? ` ${offsetText(offsetAt(t, tz))}` : '');
}

/**
 * The same short form to the second, with the offset when the time happens twice that night: "Sun 25 Oct
 * 02:30:07 +01:00" (the year when it is not the year of `ref`), so two times a second or more apart never
 * read alike.
 */
export function formatBoxSecond(t: number, tz: string, ref = t): string {
    const w = wallTime(t, tz);
    const year = wallTime(ref, tz).year !== w.year ? ` ${w.year}` : '';
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}${year} ${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
        + (isAmbiguous(t, tz) ? ` ${offsetText(offsetAt(t, tz))}` : '');
}

/** A date in the same form: "Fri 27 Nov" (the year when it is not the year of `ref`). */
export function formatBoxDate(t: number, tz: string, ref = t): string {
    const w = wallTime(t, tz);
    const year = wallTime(ref, tz).year !== w.year ? ` ${w.year}` : '';
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}${year}`;
}

/**
 * What the short time of a range needs: nothing more within one calendar day, the date on a
 * range of days, and the year too on a range across years.
 */
export function shortDateParts(start: number, end: number, tz: string): 'none' | 'date' | 'year' {
    const a = wallTime(start, tz);
    const b = wallTime(end, tz);
    if (a.year !== b.year || end - start > 300 * 86_400_000) return 'year';
    return a.month !== b.month || a.day !== b.day ? 'date' : 'none';
}

/** The short form for crowded x-traces: 14:03:07, 25 Nov 14:03:07, or 25 Nov 2026 14:03:07. */
export function formatShort(t: number, tz: string, parts: 'none' | 'date' | 'year', withMs = false): string {
    const w = wallTime(t, tz);
    const date = parts === 'none' ? '' : `${w.day} ${MONTHS[w.month - 1]}${parts === 'year' ? ` ${w.year}` : ''} `;
    return date + `${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
        + (withMs ? `.${pad(w.ms, 3)}` : '') + (isAmbiguous(t, tz) ? ` ${offsetText(offsetAt(t, tz))}` : '');
}

/** ISO 8601 with the zone's offset: 2026-11-25T14:03:07.123+01:00. */
export function formatIso(t: number, tz: string): string {
    const off = offsetAt(t, tz);
    const w = wallTime(t, tz);
    const sign = off < 0 ? '-' : '+';
    const a = Math.abs(Math.round(off / 60000));
    return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}.${pad(w.ms, 3)}`
        + `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

function offsetText(off: number): string {
    const a = Math.abs(Math.round(off / 60000));
    return `${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** Whether the wall-clock time of t happens twice in the zone (the hour clocks go back). */
export function isAmbiguous(t: number, tz: string): boolean {
    return wallInstants(wallTime(t, tz), tz).length > 1;
}

/**
 * The text of a range field: YYYY-MM-DD HH:mm:ss, with the zone's offset added when the
 * time happens twice (the hour clocks go back), so both can be told apart and typed. With
 * `ms`, a time that is not on a whole second shows its milliseconds too (HH:mm:ss.SSS).
 */
export function formatInput(t: number, tz: string, ms = false): string {
    const base = formatDateTime(t, tz, ms && wallTime(t, tz).ms !== 0);
    return isAmbiguous(t, tz) ? `${base} ${offsetText(offsetAt(t, tz))}` : base;
}

/**
 * A typed time that may be the one a field started with: the instant it started with while
 * its text is still what formatInput(original, tz, true) gave, so a field left alone keeps its
 * time to the millisecond; else the text parsed (fromInputValue).
 */
export function inputTime(text: string, tz: string, original?: number): number | null {
    if (original !== undefined && validInstant(original) && text.trim() === formatInput(original, tz, true)) return original;
    return fromInputValue(text, tz);
}

/**
 * Parses a typed time in the zone, its seconds with a fraction of up to three digits if typed
 * (12:34:56.789). A time that does not exist (skipped when clocks go forward) is refused; a
 * time that happens twice takes the given offset, else the first.
 */
export function fromInputValue(text: string, tz: string): number | null {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?\s*(?:([+-])(\d{2}):?(\d{2})|Z)?$/i
        .exec(text.trim());
    if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +m[4] > 23 || +m[5] > 59 || (m[6] && +m[6] > 59)) {
        return null;
    }
    const ms = m[7] ? +m[7].padEnd(3, '0') : 0;
    const w = { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: m[6] ? +m[6] : 0, ms };
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second, ms);
    // (A day the month does not have, 30 February, is no time; nor a year 0 to 99, which Date
    // reads as 1900 to 1999.)
    const day = new Date(asUtc);
    if (day.getUTCFullYear() !== w.year || day.getUTCMonth() + 1 !== w.month || day.getUTCDate() !== w.day) {
        return null;
    }
    if (/Z$/i.test(text.trim())) {
        return asUtc;
    }
    if (m[8]) {
        const off = (m[8] === '-' ? -1 : 1) * (+m[9] * 60 + +m[10]) * 60000;
        const t = asUtc - off;
        return offsetAt(t, tz) === off ? t : null;
    }
    // A skipped time (clocks going forward) has no instant; a doubled one means its first
    // occurrence unless an offset was typed.
    const at = wallInstants(w, tz);
    return at.length ? at[0] : null;
}
