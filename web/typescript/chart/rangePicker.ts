/**
 * The time picker panel's logic, after the Mustry range picker: the layout for the room in the
 * window, From and To as a date and a 24-hour time, a calendar where the first click is the
 * first day and the second the last (the end of that day, shown as 24:00), with a preview band
 * in between, and what Apply will do in words. Pure: every function takes the time zone and now.
 */
import { english, Translate } from './translation';
import { DAYS, MONTHS, startOfDay, wallTime } from './format';
import { AlsoWrong, KNOWN_RANGES, parseTime, QuickRange, RangeExpr, resolveRange, Resolved, spanWords } from './timeRange';

export type PickerLayout = 'two' | 'one' | 'sheet';

/** Two months from 788 px of window, one from 552 px, else a sheet (also on a short touch screen). */
export function pickerLayout(width: number, height: number, coarse = false): PickerLayout {
    if (width < 552 || (coarse && height < 500)) return 'sheet';
    return width >= 788 ? 'two' : 'one';
}

/** A calendar day as text, YYYY-MM-DD, which sorts as the days do. */
export type DayKey = string;

const pad = (n: number) => String(n).padStart(2, '0');

export function dayKey(year: number, month: number, day: number): DayKey {
    return `${year}-${pad(month)}-${pad(day)}`;
}

/** The day n days after (before, when negative) a day. */
export function shiftDay(day: DayKey, n: number): DayKey {
    const [y, m, d] = day.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return dayKey(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/**
 * The day a key moves the calendar's focus to: the arrows a day or a week, Home and End the week's
 * Monday and Sunday, Page Up and Page Down a month (with Shift a year), kept within the month's
 * days (31 January and Page Down: 28 or 29 February). Null for any other key.
 */
export function dayByKey(day: DayKey, key: string, shift = false): DayKey | null {
    const [y, m, d] = day.split('-').map(Number);
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (key in steps) return shiftDay(day, steps[key]);
    if (key === 'Home' || key === 'End') {
        const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday 0
        return shiftDay(day, key === 'Home' ? -weekday : 6 - weekday);
    }
    if (key === 'PageUp' || key === 'PageDown') {
        const to = addMonths({ year: y, month: m }, (key === 'PageUp' ? -1 : 1) * (shift ? 12 : 1));
        const last = new Date(Date.UTC(to.year, to.month, 0)).getUTCDate();
        return dayKey(to.year, to.month, Math.min(d, last));
    }
    return null;
}

/** The day an instant falls on in the zone. */
export function dayOf(t: number, tz: string): DayKey {
    const w = wallTime(t, tz);
    return dayKey(w.year, w.month, w.day);
}

/**
 * Whether t is the start of its day in the zone (`startOfDay`): its midnight, or where the clocks
 * skip midnight the first instant after the skip (01:00).
 */
export function isDayStart(t: number, tz: string): boolean {
    const w = wallTime(t, tz);
    return t === startOfDay(w.year, w.month, w.day, tz);
}

/** A range's first and last day: an end at the start of a day ends the day before. */
export function rangeDays(start: number, end: number, tz: string): { first: DayKey; last: DayKey } {
    const first = dayOf(start, tz);
    const last = isDayStart(end, tz) && end > start ? shiftDay(dayOf(end, tz), -1) : dayOf(end, tz);
    return { first, last: last < first ? first : last };
}

/** One edge of the range as the panel's two fields show it. */
export interface EdgeText {
    date: string;
    time: string;
}

/**
 * An instant as a date and a time of day (seconds only when it has them). The start of a day is
 * its 00:00 (also where the clocks skip midnight); as the end of a range (after start), it is 24:00
 * of the day before: a range of whole days ends on its last day.
 */
export function edgeText(t: number, tz: string, endAfter?: number): EdgeText {
    const w = wallTime(t, tz);
    if (isDayStart(t, tz)) {
        const day = dayKey(w.year, w.month, w.day);
        return endAfter !== undefined && t > endAfter ? { date: shiftDay(day, -1), time: '24:00' } : { date: day, time: '00:00' };
    }
    return { date: dayKey(w.year, w.month, w.day), time: `${pad(w.hour)}:${pad(w.minute)}${w.second ? `:${pad(w.second)}` : ''}` };
}

/** The two fields as one expression the time picker reads ("2026-11-22 24:00"). */
export function edgeInput(e: EdgeText): string {
    return `${e.date.trim()} ${e.time.trim()}`;
}

/**
 * What is wrong with a date or time field, or null: the one that is wrong (a time of 27:61 is the
 * time's, never the date's), a day the month does not have and an hour or minute out of range included.
 */
export function edgeProblem(e: EdgeText): { part: 'date' | 'time'; text: string } | null {
    const date = e.date.trim();
    const d = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(date);
    const days = d ? new Date(Date.UTC(Number(d[1]), Number(d[2]), 0)).getUTCDate() : 0;
    if (!d || Number(d[2]) < 1 || Number(d[2]) > 12 || Number(d[3]) < 1 || Number(d[3]) > days) {
        return { part: 'date', text: date ? `"${date}" is not a date: give it as 2026-11-27.` : 'Give a date.' };
    }
    const time = e.time.trim();
    const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time);
    const [h, m, sec] = t ? [Number(t[1]), Number(t[2]), Number(t[3] ?? 0)] : [NaN, NaN, NaN];
    // (24:00 ends a day; no other time past 23:59:59.)
    if (!t || m > 59 || sec > 59 || h > 24 || (h === 24 && (m > 0 || sec > 0))) {
        return { part: 'time', text: time ? `"${time}" is not a time: give it as 14:30 (24-hour clock).` : 'Give a time.' };
    }
    return null;
}

/** The panel's From and To in dates: each a date and a time, or To as now (following the clock). */
export interface DateEdges {
    from: EdgeText;
    to: EdgeText;
    toNow: boolean;
}

export type EdgeResolved = Resolved | { ok: false; field: 'from' | 'to'; part: 'date' | 'time'; error: string; also?: AlsoWrong };

/** What Apply makes of the date and time fields: a range, or the field that is wrong and why. */
export function resolveEdges(e: DateEdges, tz: string, now: number, maxRange = Infinity): EdgeResolved {
    const fromBad = edgeProblem(e.from);
    if (fromBad) {
        // (To checked on its own as well: both fields say what is wrong with them at once.)
        const toBad = e.toNow ? null : edgeProblem(e.to);
        const toUnread = !e.toNow && !toBad && parseTime(edgeInput(e.to), tz, now, true) === null;
        const also: AlsoWrong | undefined = toBad ? { field: 'to', part: toBad.part, error: toBad.text }
            : toUnread ? { field: 'to', error: `"${edgeInput(e.to)}" is not a time.` } : undefined;
        return { ok: false, field: 'from', part: fromBad.part, error: fromBad.text, ...(also ? { also } : {}) };
    }
    if (!e.toNow) {
        const toBad = edgeProblem(e.to);
        if (toBad) return { ok: false, field: 'to', part: toBad.part, error: toBad.text };
    }
    return resolveRange(edgeInput(e.from), e.toNow ? 'now' : edgeInput(e.to), tz, now, maxRange);
}

/** The first month the calendar shows: the last day's month at the right, or the first day's when both do not fit. */
export function viewMonth(first: DayKey, last: DayKey, count: 1 | 2): { year: number; month: number } {
    const [fy, fm] = first.split('-').map(Number);
    const [ly, lm] = last.split('-').map(Number);
    const months = (ly - fy) * 12 + (lm - fm);
    if (months >= count) return { year: fy, month: fm };
    const d = new Date(Date.UTC(ly, lm - 1 - (count - 1), 1));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

/** The month n months after a month. */
export function addMonths(m: { year: number; month: number }, n: number): { year: number; month: number } {
    const d = new Date(Date.UTC(m.year, m.month - 1 + n, 1));
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 };
}

/** The days of a month as the calendar lays them out: blanks before the first, weeks from Monday. */
export function monthCells(year: number, month: number): Array<DayKey | null> {
    const back = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const out: Array<DayKey | null> = Array.from({ length: back }, () => null);
    for (let d = 1; d <= days; d++) out.push(dayKey(year, month, d));
    return out;
}

/** Whole days from one day to another (in either order) that make a range longer than allowed. */
export function daysTooLong(a: DayKey, b: DayKey, maxRange: number, tz: string): boolean {
    if (!isFinite(maxRange)) return false;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const start = parseTime(lo, tz, 0);
    const end = parseTime(hi, tz, 0, true);
    return start !== null && end !== null && end - start > maxRange;
}

export interface PickInput {
    /** The day clicked first, waiting for the second. */
    anchor: DayKey | null;
    spanLock: boolean;
    /** The range's span and From's time of day, for a click with the span locked. */
    span: number;
    fromTime: string;
    tz: string;
}

export interface PickResult {
    from: EdgeText;
    to: EdgeText;
    anchor: DayKey | null;
}

/**
 * A click on a day. The first sets From to that day 00:00 and To to its end; the second sets To
 * to the end of its day (before the first day: the two swap). With the span locked, one click
 * moves the whole range to start on that day at From's time of day.
 */
export function pickDay(day: DayKey, p: PickInput): PickResult {
    if (p.spanLock) {
        const start = parseTime(`${day} ${p.fromTime}`, p.tz, 0) ?? parseTime(day, p.tz, 0)!;
        return { from: edgeText(start, p.tz), to: edgeText(start + p.span, p.tz, start), anchor: null };
    }
    if (!p.anchor) {
        return { from: { date: day, time: '00:00' }, to: { date: day, time: '24:00' }, anchor: day };
    }
    const [a, b] = p.anchor <= day ? [p.anchor, day] : [day, p.anchor];
    return { from: { date: a, time: '00:00' }, to: { date: b, time: '24:00' }, anchor: null };
}

export interface CalendarMarks {
    /** The range the fields hold, as days. */
    selected: { first: DayKey; last: DayKey } | null;
    anchor: DayKey | null;
    hover: DayKey | null;
    today: DayKey;
    /** With the span locked, the days a click on the hovered day would move the range to. */
    locked: { first: DayKey; last: DayKey } | null;
    maxRange: number;
    tz: string;
}

export type DayMark = 'start' | 'end' | 'in' | 'preview' | 'today' | 'future' | 'off';

/** How a day looks: the range's first and last day, the band between, a preview while picking. */
export function dayMarks(day: DayKey, c: CalendarMarks): DayMark[] {
    const out: DayMark[] = [];
    let band: { first: DayKey; last: DayKey } | null = null;
    let preview = false;
    if (c.anchor) {
        const other = c.hover ?? c.anchor;
        band = c.anchor <= other ? { first: c.anchor, last: other } : { first: other, last: c.anchor };
        preview = true;
    } else if (c.locked) {
        band = c.locked;
        preview = true;
    } else {
        band = c.selected;
    }
    if (band) {
        if (day === band.first) out.push('start');
        if (day === band.last) out.push('end');
        if (day > band.first && day < band.last) out.push(preview ? 'preview' : 'in');
    }
    if (day === c.today) out.push('today');
    if (day > c.today) out.push('future');
    if (c.anchor && !c.locked && daysTooLong(c.anchor, day, c.maxRange, c.tz)) out.push('off');
    return out;
}

/** Why a day cannot be the last one: the range would be longer than allowed. */
export function tooLongText(maxRange: number): string {
    return `At most ${spanWords(maxRange)} in one chart here`;
}

/**
 * Why quick ranges are off, for under them (a touch screen has no tooltip): "Maximum range here
 * is 7 days: Last 30 days is off.", or one that cannot be read with why. Null when none is.
 */
export function quickRangesOff(list: Array<{ label: string; disabled?: string }>, maxRange: number): string | null {
    const off = list.filter((r) => r.disabled);
    if (!off.length) return null;
    const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs[0]);
    const long = off.filter((r) => /^Longer/.test(r.disabled!)).map((r) => r.label);
    const words = long.length ? [`Maximum range here is ${spanWords(maxRange)}: ${and(long)} ${long.length > 1 ? 'are' : 'is'} off.`] : [];
    off.filter((r) => !/^Longer/.test(r.disabled!)).forEach((r) => words.push(`${r.label} is off: ${r.disabled!.replace(/\.$/, '')}.`));
    return words.join(' ');
}

/** An instant in words for the panel: "Fri 27 Nov 06:04", the year when it is not this year. */
export function shortWhen(t: number, tz: string, now: number, year = false, seconds = true): string {
    const w = wallTime(t, tz);
    const y = year || w.year !== wallTime(now, tz).year;
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}${y ? ` ${w.year}` : ''} ${pad(w.hour)}:${pad(w.minute)}`
        + (w.second && seconds ? `:${pad(w.second)}` : '');
}

/**
 * What Apply will do, in words: "Fri 27 Nov 06:04 to now, following the clock". A range that
 * moves with the clock (relative) is said to the minute: its seconds are noise.
 */
export function describeRange(start: number, end: number, live: boolean, tz: string, now: number, relative = false, tr: Translate = english): string {
    // (Both with their year when either is not this year.)
    const year = wallTime(start, tz).year !== wallTime(now, tz).year || (!live && wallTime(end, tz).year !== wallTime(now, tz).year);
    const at = (t: number) => shortWhen(t, tz, now, year, !relative);
    return live ? tr('{0} to now, following the clock', at(start)) : tr('{0} to {1}', at(start), at(end));
}

/** What an expression means now, under its field: "Thu 26 Nov 2026 06:00", "Now, following the clock". */
export function expressionMeaning(text: string, tz: string, now: number, isTo: boolean): string | null {
    if (isTo && /^now$/i.test(text.trim())) return 'Now, following the clock';
    const t = parseTime(text, tz, now, isTo);
    return t === null ? null : shortWhen(t, tz, now, true);
}

/**
 * Whether the panel opens on the expression fields: a range relative to now that the date and
 * time fields would not show as such (not a quick range, not the last so long, not a fixed start
 * up to now).
 */
export function opensAsExpression(expr: RangeExpr | undefined, list: QuickRange[]): boolean {
    if (!expr) return false;
    if (list.some((q) => q.from === expr.from && q.to === expr.to)) return false;
    if (KNOWN_RANGES.some((q) => q.from === expr.from && q.to === expr.to)) return false;
    if (expr.to === 'now' && (/^now-\d+[smhdwMy]$/.test(expr.from) || !/^now/i.test(expr.from))) return false;
    return true;
}
