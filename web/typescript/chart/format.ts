/**
 * Number formats (Ignition-style patterns such as "#,##0.00", "0.0%", "0.00E0") and
 * dates and times in the chart's time zone with a 24-hour clock. Pure.
 */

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
            minFrac: frac.replace(/[^0]/g, '').length,
            maxFrac: frac.length,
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

/** Default when a pen has no format: enough digits for the value's size, no noise. */
export function autoFormat(v: number): string {
    if (!Number.isFinite(v)) {
        return '';
    }
    const a = Math.abs(v);
    if (a !== 0 && (a >= 1e9 || a < 1e-4)) {
        return v.toExponential(3);
    }
    const digits = a >= 1000 ? 1 : a >= 100 ? 2 : a >= 1 ? 3 : 4;
    const s = v.toFixed(digits).replace(/\.?0+$/, '');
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

/** A value as shown in the x-trace and legend: number with unit, or the text of a state. */
export function formatValue(v: number | string | null, pattern?: string, unit?: string,
    states?: Record<string, string>): string {
    if (v === null || v === undefined) {
        return '';
    }
    if (typeof v === 'string') {
        return v;
    }
    if (states) {
        const text = states[String(v)] ?? states[String(Math.round(v))];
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

/** Offset of the zone from UTC at t, in ms (UTC+1 is 3600000). Cached per quarter hour. */
export function offsetAt(t: number, tz: string): number {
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

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** 2026-11-25 14:03:07 (with .123 when ms is true). */
export function formatDateTime(t: number, tz: string, ms = false): string {
    const w = wallTime(t, tz);
    return `${w.year}-${pad(w.month)}-${pad(w.day)} ${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
        + (ms ? `.${pad(w.ms, 3)}` : '');
}

/** Tue 25 Nov 2026 14:03:07 */
export function formatLong(t: number, tz: string, withMs = false): string {
    const w = wallTime(t, tz);
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]} ${w.year} ${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`
        + (withMs ? `.${pad(w.ms, 3)}` : '');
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

/** Value for a datetime-local input. */
export function toInputValue(t: number, tz: string): string {
    const w = wallTime(t, tz);
    return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`;
}

function offsetText(off: number): string {
    const a = Math.abs(Math.round(off / 60000));
    return `${off < 0 ? '-' : '+'}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** Whether the wall-clock time of t happens twice in the zone (the hour clocks go back). */
export function isAmbiguous(t: number, tz: string): boolean {
    // The clocks went back by `d` near t if the offset a few hours before is larger.
    const d = offsetAt(t - 3 * 3_600_000, tz) - offsetAt(t + 3 * 3_600_000, tz);
    if (d <= 0) return false;
    const w = wallTime(t, tz);
    const same = (x: number) => {
        const o = wallTime(x, tz);
        return o.hour === w.hour && o.minute === w.minute && o.second === w.second && o.day === w.day;
    };
    return same(t + d) || same(t - d);
}

/**
 * The text of a range field: YYYY-MM-DD HH:mm:ss, with the zone's offset added when the
 * time happens twice (the hour clocks go back), so both can be told apart and typed.
 */
export function formatInput(t: number, tz: string): string {
    const base = formatDateTime(t, tz);
    return isAmbiguous(t, tz) ? `${base} ${offsetText(offsetAt(t, tz))}` : base;
}

/**
 * Parses a typed time in the zone. A time that does not exist (skipped when clocks go
 * forward) is refused; a time that happens twice takes the given offset, else the first.
 */
export function fromInputValue(text: string, tz: string): number | null {
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(?:([+-])(\d{2}):?(\d{2})|Z)?$/i
        .exec(text.trim());
    if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[3] > 31 || +m[4] > 23 || +m[5] > 59 || (m[6] && +m[6] > 59)) {
        return null;
    }
    const w = { year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5], second: m[6] ? +m[6] : 0, ms: 0 };
    const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
    if (/Z$/i.test(text.trim())) {
        return asUtc;
    }
    if (m[7]) {
        const off = (m[7] === '-' ? -1 : 1) * (+m[8] * 60 + +m[9]) * 60000;
        const t = asUtc - off;
        return offsetAt(t, tz) === off ? t : null;
    }
    const t = fromWallTime(w, tz);
    const back = wallTime(t, tz);
    if (back.year !== w.year || back.month !== w.month || back.day !== w.day || back.hour !== w.hour
        || back.minute !== w.minute || back.second !== w.second) {
        return null; // skipped by a clock change
    }
    // A time that happens twice means its first occurrence unless an offset was typed.
    const earlier = wallTime(t - 3_600_000, tz);
    if (earlier.day === w.day && earlier.hour === w.hour && earlier.minute === w.minute && earlier.second === w.second) {
        return t - 3_600_000;
    }
    return t;
}
