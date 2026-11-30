/**
 * The time picker's language, as in Grafana: a range is two expressions, From and To. Each is
 * "now" with offsets and an optional rounding ("now-6h", "now-1d/d", "now/w"), a date
 * ("2026-11-26", the whole day), or a date and time ("2026-11-26 08:00"). A To of exactly
 * "now" follows the clock (live). Rounding works in the chart's time zone: "now/d" is
 * today 00:00 as From and tomorrow 00:00 as To. Pure.
 */
import { formatInput, fromInputValue, fromWallTime, MONTHS, startOfDay, validInstant, validTimeZone, wallTime } from './format';
// (Not from state.ts, which reads expressions with parseTime.)
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type Unit = 's' | 'm' | 'h' | 'd' | 'w' | 'M' | 'y';

const FIXED: Partial<Record<Unit, number>> = { s: 1000, m: 60_000, h: HOUR, d: DAY, w: 7 * DAY };
const UNIT_WORDS: Record<Unit, [string, string]> = {
    s: ['second', 'seconds'], m: ['minute', 'minutes'], h: ['hour', 'hours'], d: ['day', 'days'], w: ['week', 'weeks'],
    M: ['month', 'months'], y: ['year', 'years']
};

/** A calendar date. */
interface Day {
    year: number;
    month: number;
    day: number;
}

/** The date `n` days after (or before) a date. */
function addDays(d: Day, n: number): Day {
    const x = new Date(Date.UTC(d.year, d.month - 1, d.day + n));
    return { year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate() };
}

/** The date `n` months after (or before) a date, its day kept within that month (31 March less a month: 28 or 29 February). */
function addMonths(d: Day, n: number): Day {
    const months = d.year * 12 + (d.month - 1) + n;
    const year = Math.floor(months / 12);
    const month = months - 12 * year + 1;
    return { year, month, day: Math.min(d.day, new Date(Date.UTC(year, month, 0)).getUTCDate()) };
}

/** The first day of the calendar unit (day, week from Monday, month, year) that holds the date. */
function firstDay(d: Day, weekday: number, unit: 'd' | 'w' | 'M' | 'y'): Day {
    switch (unit) {
        case 'd': return d;
        case 'w': return addDays(d, -((weekday + 6) % 7)); // Monday is the first day
        case 'M': return { ...d, day: 1 };
        case 'y': return { year: d.year, month: 1, day: 1 };
    }
}

const dayStart = (d: Day, tz: string) => startOfDay(d.year, d.month, d.day, tz);

/**
 * The start of the unit (second to year, weeks from Monday) that holds t, in the zone. A day,
 * week, month or year starts when its first day starts (`startOfDay`, the gateway's rule): its
 * midnight, the earlier one where midnight happens twice, the first instant after the skip where
 * the clocks skip it. With `next`, the start of the unit after it: the calendar date moved on
 * first, then its start found.
 */
export function startOf(t: number, unit: Unit, tz: string, next = false): number {
    const w = wallTime(t, tz);
    // (A clock unit starts its wall time's own remainder before t: where a wall time happens
    // twice, the one t is in, never the later one after t.)
    switch (unit) {
        case 's': return t - w.ms + (next ? 1000 : 0);
        case 'm': return t - (w.second * 1000 + w.ms) + (next ? 60_000 : 0);
        case 'h': return t - ((w.minute * 60 + w.second) * 1000 + w.ms) + (next ? HOUR : 0);
        default: {
            const first = firstDay(w, w.weekday, unit);
            if (!next) return dayStart(first, tz);
            const after = unit === 'd' ? addDays(first, 1) : unit === 'w' ? addDays(first, 7) : addMonths(first, unit === 'M' ? 1 : 12);
            return dayStart(after, tz);
        }
    }
}

/**
 * t moved by n units: clock units by their length, days and longer by the calendar, keeping the
 * time of day. The start of a day stays the start of a day (on a day whose midnight the clocks
 * skip, that start is not at 00:00).
 */
export function add(t: number, n: number, unit: Unit, tz: string): number {
    const fixed = FIXED[unit];
    if (fixed && unit !== 'd' && unit !== 'w') {
        return t + n * fixed;
    }
    const w = wallTime(t, tz);
    // (The year and month first, then the day kept within that month: now-1y on 29 February
    // 2024 is 28 February 2023, now-1M on 31 March is 29 February in a leap year.)
    const d = unit === 'M' || unit === 'y' ? addMonths(w, unit === 'M' ? n : 12 * n) : addDays(w, unit === 'w' ? 7 * n : n);
    if (t === dayStart(w, tz)) return dayStart(d, tz);
    return fromWallTime({ ...d, hour: w.hour, minute: w.minute, second: w.second, ms: w.ms }, tz);
}

/**
 * The instant an expression means, or null when it is not one. As To (roundUp), a rounding
 * or a bare date means the end of that unit: the start of the next one. A time no Date holds
 * (now-300000y) is not one either.
 */
export function parseTime(text: string, tz: string, now: number, roundUp = false): number | null {
    const t = timeOf(text, tz, now, roundUp);
    return t !== null && validInstant(t) ? t : null;
}

function timeOf(text: string, tz: string, now: number, roundUp: boolean): number | null {
    const s = text.trim();
    if (!s) return null;
    // now, offsets, a rounding, and offsets after it: "now-1d/d+6h" is yesterday 06:00 (a shift start).
    const rel = /^now((?:\s*[+-]\s*\d+\s*[smhdwMy])*)\s*(?:\/\s*([smhdwMy])((?:\s*[+-]\s*\d+\s*[smhdwMy])*))?$/.exec(s);
    if (rel) {
        let t = now;
        const shift = (text: string) => {
            for (const m of text.matchAll(/([+-])\s*(\d+)\s*([smhdwMy])/g)) {
                t = add(t, (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10), m[3] as Unit, tz);
            }
        };
        shift(rel[1]);
        if (rel[2]) {
            const u = rel[2] as Unit;
            // (Rounded up only when nothing follows: "now/d" as To is the start of tomorrow.)
            t = startOf(t, u, tz, roundUp && !rel[3]?.trim());
            shift(rel[3] ?? '');
        }
        return t;
    }
    // A day's edges, as the calendar picks them: a date, its 00:00 (its start, also where the
    // clocks skip midnight) and its 24:00 (the start of the next day); as To, a bare date ends
    // with its day.
    const edge = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(00:00|24:00)(?::00)?)?$/.exec(s);
    if (edge) {
        const day = { year: +edge[1], month: +edge[2], day: +edge[3] };
        // (A day the month does not have, 30 February, is no time.)
        if (fromInputValue(`${edge[1]}-${edge[2]}-${edge[3]} 12:00`, tz) === null) return null;
        const end = edge[4] === '24:00' || (!edge[4] && roundUp);
        return dayStart(end ? addDays(day, 1) : day, tz);
    }
    return fromInputValue(s, tz);
}

/** A span as an expression unit, when it is a whole number of one: 15m, 8h, 7d, 2w. */
export function spanExpr(ms: number): string | null {
    for (const u of ['w', 'd', 'h', 'm', 's'] as Unit[]) {
        const size = FIXED[u]!;
        if (ms >= size && ms % size === 0) {
            return `${ms / size}${u}`;
        }
    }
    return null;
}

/** The From and To a range shows in the picker. */
export function rangeText(start: number, end: number, live: boolean, tz: string, expr?: RangeExpr): { from: string; to: string } {
    if (expr) return { ...expr };
    if (live) {
        const e = spanExpr(Math.round((end - start) / 1000) * 1000);
        return { from: e ? `now-${e}` : formatInput(start, tz), to: 'now' };
    }
    return { from: formatInput(start, tz), to: formatInput(end, tz) };
}

/**
 * From and To as a Time Range writes them to its props for bindings: the expressions as picked;
 * live, the span to the second (90 s is now-90s, never rounded to minutes); a fixed range, its
 * edges to the millisecond with the offset of an hour that comes twice (formatInput's form, as
 * a link keeps them), so they read back as the very instants.
 */
export function valueText(start: number, end: number, live: boolean, tz: string, expr?: RangeExpr): { from: string; to: string } {
    if (expr) return { from: expr.from, to: expr.to };
    if (live) {
        const e = spanExpr(Math.max(1, Math.round((end - start) / 1000)) * 1000);
        return { from: `now-${e}`, to: 'now' };
    }
    return { from: formatInput(start, tz, true), to: formatInput(end, tz, true) };
}

/** From and To as typed or picked, kept with a range that is relative to now. */
export interface RangeExpr {
    from: string;
    to: string;
}

/** What is wrong with To as well, when From is wrong: each field is checked on its own. */
export interface AlsoWrong {
    field: 'to';
    part?: 'date' | 'time';
    error: string;
}

export type Resolved = { ok: true; start: number; end: number; live: boolean; expr?: RangeExpr }
    | { ok: false; field: 'from' | 'to' | 'range'; error: string; also?: AlsoWrong };

/** An expression relative to now ("now-6h", "now/d"), kept so the range means the same later. */
export function isRelative(text: string): boolean {
    return /^now\b/i.test(text.trim());
}

/**
 * An absolute edge as a kept expression holds it: a date, or a date and time to the minute,
 * second or millisecond, with the zone's offset where the time happens twice (formatInput's
 * form). A link, a reload and a saved chart keep only this form of an absolute edge.
 */
export const KEPT_ABSOLUTE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?(?: [+-]\d{2}:\d{2})?)?$/;

// (A relative expression loses its spaces, "now - 6h" is "now-6h". An absolute time is kept as
// typed when it is in the kept form, else written as the instant it read as, t: "2026-11-5 8:00"
// is "2026-11-05 08:00:00", a fraction, a Z or an offset the same instant in the zone.)
const compact = (x: string, t: number, tz: string) => {
    if (isRelative(x)) return x.trim().replace(/\s+/g, '');
    const typed = x.trim().replace(/\s+/g, ' ');
    return KEPT_ABSOLUTE.test(typed) ? typed : formatInput(t, tz, true);
};

/** From and To typed in the picker, checked: a To of "now" follows the clock. */
export function resolveRange(from: string, to: string, tz: string, now: number, maxRange = Infinity): Resolved {
    const start = parseTime(from, tz, now, false);
    const end = parseTime(to, tz, now, true);
    const toWrong = to.trim() ? `"${to.trim()}" is not a time.` : 'Give an end.';
    if (start === null) {
        // (To is checked too, so both fields say what is wrong with them at once.)
        return { ok: false, field: 'from', error: from.trim() ? `"${from.trim()}" is not a time.` : 'Give a start.',
            ...(end === null ? { also: { field: 'to' as const, error: toWrong } } : {}) };
    }
    if (end === null) {
        return { ok: false, field: 'to', error: toWrong };
    }
    if (end <= start) {
        return { ok: false, field: 'range', error: 'From must come before To.' };
    }
    if (end - start > maxRange) {
        return { ok: false, field: 'range', error: `At most ${spanWords(maxRange)} fit in one chart here.` };
    }
    const live = /^now$/i.test(to.trim());
    // Picked relative to now ("now-6h", "Yesterday"): kept as expressions, as in Grafana, so a
    // link or saved chart opened later means the same thing relative to then.
    return isRelative(from) || isRelative(to)
        ? { ok: true, start, end, live, expr: { from: compact(from, start, tz), to: compact(to, end, tz) } } : { ok: true, start, end, live };
}

/** A bound range: a Time Range component's value, or start and end in epoch milliseconds. */
export interface BoundRange {
    from?: string;
    to?: string;
    start?: number;
    end?: number;
    /** The zone From and To are said in (a Time Range writes its own); absent: the chart's. */
    timeZone?: string;
    /** The Time Range component that wrote it (its id), if one did: a chart writes its time back only to that one. */
    source?: string;
}

/**
 * Whether a bound range is a fixed one given with its instants, as a Time Range writes it: From
 * and To both absolute times (no "now"), with a start before its end that a Date holds.
 */
export function fixedBound(r: BoundRange): boolean {
    return !!r.from && !!r.to && !isRelative(r.from) && !isRelative(r.to) && typeof r.start === 'number' && typeof r.end === 'number'
        && validInstant(r.start) && validInstant(r.end) && r.end > r.start;
}

/** The zone a bound range's From and To are said in: its own when it names a valid one, else the chart's. */
export function boundZone(r: BoundRange, tz: string): string {
    return r.timeZone && validTimeZone(r.timeZone) ? r.timeZone : tz;
}

/**
 * A bound range as the whole range it stands for, null when it says no range. From and To are
 * worked out in the zone they are said in (a Time Range's, see boundZone), so "Today so far" of a
 * Brussels picker is Brussels' today on a chart in UTC too; a fixed range keeps the instants the
 * Time Range wrote with them. Never cut to a chart's maximum range: a chart shows the part it may
 * (see pickRange and clipOf) and shares the whole with its group.
 */
export function boundRange(r: BoundRange, tz: string, now: number):
    { start: number; end: number; live: boolean; expr?: RangeExpr } | null {
    // (A fixed range: the instants it was written with, as From and To said without an offset can
    // be either time of the hour that comes twice in autumn, and may then read as no range at all.)
    if (fixedBound(r)) return { start: r.start!, end: r.end!, live: false };
    if (r.from || r.to) {
        const res = resolveRange(r.from ?? 'now-8h', r.to ?? 'now', boundZone(r, tz), now);
        if (!res.ok) return null;
        // (Live: worked out now, as the Time Range does every so often; its instants are from then.)
        const given = !res.live && r.start !== undefined && r.end !== undefined && r.end > r.start;
        return { start: given ? r.start! : res.start, end: given ? r.end! : res.end, live: res.live, ...(res.expr ? { expr: res.expr } : {}) };
    }
    if (r.start !== undefined && r.end !== undefined && r.end > r.start) {
        return { start: r.start, end: Math.min(r.end, now), live: r.end >= now - 1000 };
    }
    return null;
}

export interface QuickRange {
    label: string;
    from: string;
    to: string;
}

/** The quick ranges a component starts with (its quickRanges prop can list others). */
export const QUICK_RANGES: QuickRange[] = [
    { label: 'Last 15 minutes', from: 'now-15m', to: 'now' },
    { label: 'Last 1 hour', from: 'now-1h', to: 'now' },
    { label: 'Last 8 hours', from: 'now-8h', to: 'now' },
    { label: 'Last 24 hours', from: 'now-24h', to: 'now' },
    { label: 'Last 7 days', from: 'now-7d', to: 'now' },
    { label: 'Last 30 days', from: 'now-30d', to: 'now' },
    { label: 'Today so far', from: 'now/d', to: 'now' },
    { label: 'Yesterday', from: 'now-1d/d', to: 'now-1d/d' },
    { label: 'This week so far', from: 'now/w', to: 'now' },
    { label: 'Previous week', from: 'now-1w/w', to: 'now-1w/w' },
    { label: 'This month so far', from: 'now/M', to: 'now' },
    { label: 'Previous month', from: 'now-1M/M', to: 'now-1M/M' }
];

/** Every range the picker has a name for, so one picked by hand is still said in words. */
export const KNOWN_RANGES: QuickRange[] = [
    { label: 'Last 5 minutes', from: 'now-5m', to: 'now' },
    { label: 'Last 15 minutes', from: 'now-15m', to: 'now' },
    { label: 'Last 30 minutes', from: 'now-30m', to: 'now' },
    { label: 'Last 1 hour', from: 'now-1h', to: 'now' },
    { label: 'Last 3 hours', from: 'now-3h', to: 'now' },
    { label: 'Last 8 hours', from: 'now-8h', to: 'now' },
    { label: 'Last 12 hours', from: 'now-12h', to: 'now' },
    { label: 'Last 24 hours', from: 'now-24h', to: 'now' },
    { label: 'Last 2 days', from: 'now-2d', to: 'now' },
    { label: 'Last 7 days', from: 'now-7d', to: 'now' },
    { label: 'Last 30 days', from: 'now-30d', to: 'now' },
    { label: 'Last 90 days', from: 'now-90d', to: 'now' },
    { label: 'Last 6 months', from: 'now-6M', to: 'now' },
    { label: 'Last 1 year', from: 'now-1y', to: 'now' },
    { label: 'Today so far', from: 'now/d', to: 'now' },
    { label: 'This week so far', from: 'now/w', to: 'now' },
    { label: 'Today', from: 'now/d', to: 'now/d' },
    { label: 'Yesterday', from: 'now-1d/d', to: 'now-1d/d' },
    { label: 'Day before yesterday', from: 'now-2d/d', to: 'now-2d/d' },
    { label: 'This week', from: 'now/w', to: 'now/w' },
    { label: 'Previous week', from: 'now-1w/w', to: 'now-1w/w' },
    { label: 'This month', from: 'now/M', to: 'now/M' },
    { label: 'Previous month', from: 'now-1M/M', to: 'now-1M/M' },
    { label: 'This month so far', from: 'now/M', to: 'now' },
    { label: 'This year', from: 'now/y', to: 'now/y' }
];

/**
 * Quick ranges as a component's quickRanges prop gives them: each with a From and To that read
 * as a range, the label trimmed (an empty one is said from the range). Not a list: undefined
 * (the built-in list).
 */
export function parseQuickRanges(raw: unknown): QuickRange[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: QuickRange[] = [];
    for (const x of raw.slice(0, 100)) {
        if (typeof x !== 'object' || x === null) continue;
        const o = x as Record<string, unknown>;
        if (typeof o.from !== 'string' || typeof o.to !== 'string' || !o.from.trim() || !o.to.trim()) continue;
        out.push({ label: typeof o.label === 'string' ? o.label.trim().slice(0, 80) : '', from: o.from.trim(), to: o.to.trim() });
    }
    return out;
}

/** A quick range resolved now: disabled (with the reason) when it cannot be used here. */
export type ResolvedQuickRange = QuickRange & { start: number; end: number; live: boolean; disabled?: string };

/**
 * The quick ranges, now resolved; a range without a label is said in words. One that does not
 * read as a range, or is longer than the configuration allows, stays in the list, disabled with
 * the reason, so an integrator sees what is wrong instead of a range that went missing.
 */
export function quickRanges(tz: string, now: number, maxRange: number, list: QuickRange[] = QUICK_RANGES): ResolvedQuickRange[] {
    return list.map((q) => {
        const r = resolveRange(q.from, q.to, tz, now);
        if (!r.ok) {
            return { ...q, label: q.label || `${q.from} to ${q.to}`, start: NaN, end: NaN, live: false, disabled: r.error };
        }
        const label = q.label || rangeLabel(r.start, r.end, r.live, tz, now, r.expr, []);
        const disabled = r.end - r.start > maxRange ? `Longer than this configuration allows (${spanWords(maxRange)})` : undefined;
        return { ...q, label, start: r.start, end: r.end, live: r.live, ...(disabled ? { disabled } : {}) };
    });
}

/** "8 hours", "15 minutes", "7 days", "1 year", "1.5 hours"; else the largest whole unit. */
export function spanWords(ms: number): string {
    const units: Array<[number, Unit]> = [[365 * DAY, 'y'], [7 * DAY, 'w'], [DAY, 'd'], [HOUR, 'h'], [60_000, 'm'], [1000, 's']];
    for (const [size, u] of units) {
        if (ms < size) continue;
        // (Not "19275 seconds" or "321 minutes": a long span is said in larger parts below.)
        if ((u === 's' && ms >= 60_000) || (u === 'm' && ms >= 2 * HOUR)) continue;
        const n = ms / size;
        if (Math.abs(n - Math.round(n)) < 1e-9) {
            const k = Math.round(n);
            // Whole weeks read as days up to four weeks: "Last 14 days", like the quick ranges.
            if (u === 'w' && k <= 4) return `${k * 7} days`;
            return `${k} ${UNIT_WORDS[u][k === 1 ? 0 : 1]}`;
        }
        if (u !== 'w' && Math.abs(n * 10 - Math.round(n * 10)) < 1e-9) {
            return `${n.toFixed(1)} ${UNIT_WORDS[u][1]}`;
        }
    }
    // An uneven span: its two largest parts ("5 hours 21 minutes"), never thousands of seconds.
    if (ms >= 60_000) {
        const parts: Array<[number, string, string]> = [[DAY, 'day', 'days'], [HOUR, 'hour', 'hours'], [60_000, 'minute', 'minutes']];
        const i = parts.findIndex(([size]) => ms >= size);
        const [big, one, many] = parts[i];
        const k = Math.floor(ms / big);
        const rest = parts[i + 1] ? Math.round((ms - k * big) / parts[i + 1][0]) : 0;
        return `${k} ${k === 1 ? one : many}${rest ? ` ${rest} ${rest === 1 ? parts[i + 1][1] : parts[i + 1][2]}` : ''}`;
    }
    return `${Math.max(1, Math.round(ms / 1000))} seconds`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A span in short words for beside a range: "45 min", "8 h", "3 d 20 h". */
export function shortSpan(ms: number): string {
    const m = Math.round(ms / 60_000);
    if (m < 1) return `${Math.max(1, Math.round(ms / 1000))} s`;
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    const rm = m % 60;
    if (h < 24) return rm ? `${h} h ${rm} min` : `${h} h`;
    const d = Math.floor(h / 24);
    const rh = h % 24;
    return rh ? `${d} d ${rh} h` : `${d} d`;
}

/**
 * Whether a range kept as expressions is still the range shown: the same Live flag, and the
 * same start and end (a live one's at its own end, as the clock moves it on), within a second.
 */
export function exprFits(expr: RangeExpr, start: number, end: number, live: boolean, tz: string, now: number): boolean {
    const r = resolveRange(expr.from, expr.to, tz, live ? end : now);
    if (!r.ok || r.live !== live) return false;
    return Math.abs(r.start - start) <= 1000 && Math.abs(r.end - end) <= 1000;
}

/**
 * What the picker button says: "Last 8 hours" while live, the quick range's name when a
 * fixed range is one ("Yesterday"), else the range itself, as short as it can be read.
 */
export function rangeLabel(start: number, end: number, live: boolean, tz: string, now: number, given?: RangeExpr,
    list: QuickRange[] = QUICK_RANGES, exprTz = tz): string {
    // (Built from the range shown and its Live flag: an expression it no longer is, such as
    // "now-8h" kept by a range panned off it, says nothing.)
    // (The expression is checked in the zone it is worked out in, `exprTz`: a sync group's or a bound Time Range's.)
    const expr = given && exprFits(given, start, end, live, exprTz, now) ? given : undefined;
    if (expr) {
        // (A quick range's own label, from the component's list, else the built-in one.)
        const q = list.find((x) => x.label && x.from === expr.from && x.to === expr.to)
            ?? KNOWN_RANGES.find((x) => x.from === expr.from && x.to === expr.to);
        if (q) return q.label;
        // A fixed start up to now: since that time, not a count of seconds.
        if (expr.to === 'now' && !/now/i.test(expr.from)) {
            const a = wallTime(start, tz);
            const today = wallTime(now, tz);
            const sameDay = a.year === today.year && a.month === today.month && a.day === today.day;
            return `Since ${sameDay ? '' : `${a.day} ${MONTHS[a.month - 1]} `}${pad(a.hour)}:${pad(a.minute)}`;
        }
        if (expr.to === 'now' && !expr.from.includes('/')) return `Last ${spanWords(end - start)}`;
        // Otherwise the times it stands for now, in words like any range (the expressions are
        // in the picker and the tooltip).
    }
    if (live) {
        // The quick range's own name when the span is one ("Last 24 hours", not "Last 1 day").
        for (const q of KNOWN_RANGES) {
            if (q.to !== 'now') continue;
            const from = parseTime(q.from, tz, now);
            if (from !== null && Math.abs(now - from - (end - start)) < 1000) return q.label;
        }
        return `Last ${spanWords(end - start)}`;
    }
    for (const q of KNOWN_RANGES) {
        if (q.to === 'now') continue;
        const r = resolveRange(q.from, q.to, tz, now);
        if (r.ok && r.start === start && r.end === end) return q.label;
    }
    const a = wallTime(start, tz);
    const b = wallTime(end, tz);
    const thisYear = wallTime(now, tz).year;
    // (A relative range moves with the clock: its seconds are noise, so it is said to the minute.)
    // (Nor do seconds help in a range of ten minutes or more.)
    const time = (w: ReturnType<typeof wallTime>) => `${pad(w.hour)}:${pad(w.minute)}${w.second && !expr && end - start < 600_000 ? `:${pad(w.second)}` : ''}`;
    const date = (w: ReturnType<typeof wallTime>, year: boolean) => `${w.day} ${MONTHS[w.month - 1]}${year ? ` ${w.year}` : ''}`;
    const years = a.year !== thisYear || b.year !== thisYear;
    if (a.year === b.year && a.month === b.month && a.day === b.day) {
        return `${date(a, years)}, ${time(a)} to ${time(b)}`;
    }
    return `${date(a, years)} ${time(a)} to ${date(b, years)} ${time(b)}`;
}

/**
 * A fixed range's label in two lines, for a range button too narrow for it on one: its start,
 * then "to" and its end ("27 Nov 21:50", "to 28 Nov 02:10"). Null for a named range ("Last 8
 * hours", "Since 08:00"), which is short enough.
 */
export function splitRangeLabel(label: string): [string, string] | null {
    if (!/^\d/.test(label)) return null;
    const at = label.indexOf(' to ');
    return at < 0 ? null : [label.slice(0, at), label.slice(at + 1)];
}

/** Days of a month view for the calendar: weeks from Monday, with the days around it. */
export function monthGrid(year: number, month: number): Array<Array<{ year: number; month: number; day: number; inMonth: boolean }>> {
    const first = new Date(Date.UTC(year, month - 1, 1));
    const back = (first.getUTCDay() + 6) % 7;
    const weeks: Array<Array<{ year: number; month: number; day: number; inMonth: boolean }>> = [];
    for (let w = 0; w < 6; w++) {
        const week = [];
        for (let i = 0; i < 7; i++) {
            const d = new Date(Date.UTC(year, month - 1, 1 - back + w * 7 + i));
            week.push({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), inMonth: d.getUTCMonth() + 1 === month });
        }
        if (w > 3 && !week.some((d) => d.inMonth)) break;
        weeks.push(week);
    }
    return weeks;
}
