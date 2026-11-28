/** Words for bars per period: what a bar holds and for how long. Pure. */
import { formatBoxDate, wallTime } from './format';
import { BarSpec, BarUnit, BarValue } from './state';

const UNIT_WORDS: Record<BarUnit, [string, string, string]> = {
    // singular, plural, short
    minute: ['minute', 'minutes', 'min'],
    hour: ['hour', 'hours', 'h'],
    day: ['day', 'days', 'd'],
    week: ['week', 'weeks', 'w'],
    month: ['month', 'months', 'mo']
};

const VALUE_WORDS: Record<BarValue, [string, string]> = {
    // word, short
    sum: ['sum', 'sum'],
    avg: ['average', 'avg'],
    median: ['median', 'median'],
    min: ['minimum', 'min'],
    max: ['maximum', 'max'],
    count: ['count', 'count']
};

/** "hour", "15 minutes", "8 hours", "day"; short: "h", "15 min". */
export function periodWords(spec: Pick<BarSpec, 'every' | 'unit'>, short = false): string {
    const [one, many, abbr] = UNIT_WORDS[spec.unit];
    if (short) return spec.every === 1 ? abbr : `${spec.every} ${abbr}`;
    return spec.every === 1 ? one : `${spec.every} ${many}`;
}

/** "sum per hour", "average per 15 minutes"; short: "sum/h", "avg/15 min". */
export function barQualifier(spec: BarSpec, short = false): string {
    const v = VALUE_WORDS[spec.value];
    return short ? `${v[1]}/${periodWords(spec, true)}` : `${v[0]} per ${periodWords(spec)}`;
}

/** The word before a bar's value in the trace: "sum", "avg", "median", "min", "max", "count". */
export function barValueWord(value: BarValue): string {
    return VALUE_WORDS[value][1];
}

/** For the "Each bar is" choice: "the sum", "the average", ... */
export function barValueChoice(value: BarValue): string {
    return `the ${VALUE_WORDS[value][0]}`;
}

/** The unit choice's words, plural: "minutes", "hours", ... */
export function unitChoice(unit: BarUnit): string {
    return UNIT_WORDS[unit][1];
}

/**
 * A unit per time ("m³/h", "kg/min", "l/s", "units per hour"): a rate. A historian stores a rate
 * as often as it changes, so its stored values added up give no amount.
 */
export function isRate(unit: string | undefined): boolean {
    const u = (unit ?? '').trim();
    return /\/\s*(s|sec|second|min|minute|h|hr|hour|d|day|wk|week|mo|month|y|yr|year)\.?$/i.test(u)
        || /\bper\s+(second|minute|hour|day|week|month|year)$/i.test(u);
}

/**
 * The unit of a bar's value: none for a count, and none for the sum of a rate (the values stored
 * in a period added up: a sum of samples, not an amount over time, so neither "m³/h" nor "m³" is
 * true of it). Any other bar keeps the pen's unit.
 */
export function barUnit(unit: string, value: BarValue): string {
    if (value === 'count') return '';
    if (value === 'sum' && isRate(unit)) return '';
    return unit;
}

/**
 * What a bar's value is, before it in the x-trace: "sum of", "avg of", and "sum of stored values"
 * for a rate added up, which has no unit to say what it is.
 */
export function barTraceWord(value: BarValue, unit: string): string {
    if (value === 'sum' && isRate(unit)) return 'sum of stored values';
    return `${barValueWord(value)} of`;
}

/**
 * How a bar's period meets the view: cut at the left edge (it started before the view), cut at
 * the right edge (it ends after the view, and values after the view's end exist: not on a live
 * chart, whose end is now), and running (it holds now, so it is still filling). A running bar is
 * not cut on the right by a view that ends at or after now: there is nothing there yet.
 */
export interface BarCut {
    left: boolean;
    right: boolean;
    running: boolean;
}

export function barCut(barStart: number, barEnd: number, viewStart: number, viewEnd: number, now: number, live = false): BarCut {
    const running = barEnd > now && barStart <= now;
    // (A second's leeway: the view's end and the clock are read at slightly different moments.)
    const right = !live && Math.min(barEnd, now) > viewEnd + 1000;
    return { left: barStart < viewStart, right, running };
}

/** A bar's period cut by the view's edges: some of its values lie outside the view. */
export function barClipped(barStart: number, barEnd: number, viewStart: number, viewEnd: number, now = Infinity, live = false): boolean {
    const c = barCut(barStart, barEnd, viewStart, viewEnd, now, live);
    return c.left || c.right;
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A bar's period in words, the same way for every bar and in the short form of every trace box:
 * the weekday and date, then the times ("Fri 27 Nov 05:00 to 06:00", "Fri 27 Nov 23:00 to Sat
 * 28 Nov 00:00"), a whole day by its date ("Thu 26 Nov", "Tue 24 Nov to Thu 26 Nov"), and "to
 * now" for the bar still filling. The year only when it is not the year of `ref`.
 */
export function barPeriodWords(start: number, end: number, now: number, tz: string, ref = start): string {
    const a = wallTime(start, tz);
    const date = (t: number) => formatBoxDate(t, tz, ref);
    const running = end > now;
    const midnight = (w: { hour: number; minute: number; second: number }) => w.hour === 0 && w.minute === 0 && w.second === 0;
    const b = wallTime(end, tz);
    if (midnight(a) && midnight(b)) {
        // Whole days: the last day is the one before the end.
        if (running) return `${date(start)} to now`;
        const last = wallTime(end - 1, tz);
        const sameDay = last.day === a.day && last.month === a.month && last.year === a.year;
        return sameDay ? date(start) : `${date(start)} to ${date(end - 1)}`;
    }
    const time = (w: { hour: number; minute: number }) => `${pad(w.hour)}:${pad(w.minute)}`;
    if (running) return `${date(start)} ${time(a)} to now`;
    const sameDay = b.day === a.day && b.month === a.month && b.year === a.year;
    return `${date(start)} ${time(a)} to ${sameDay ? '' : `${date(end)} `}${time(b)}`;
}

/**
 * Where a bar's period meets the view's edges, in words for a line under its value (a tooltip
 * on a desktop): "starts before the view", "ends after the view", both, or nothing.
 */
export function barCutWords(cut: BarCut): string {
    return cut.left && cut.right ? 'starts before the view and ends after it'
        : cut.left ? 'starts before the view' : cut.right ? 'ends after the view' : '';
}

/**
 * Bars whose value is beyond the plot (above its top or below its bottom): where the bar is cut,
 * a cap says the value. Each [from, to, value, running (1) or not, above (1) or below (-1)].
 */
export function barOverflows(rects: Array<[number, number, number, number, ...number[]]>, min: number, max: number):
    Array<[number, number, number, number, number]> {
    const out: Array<[number, number, number, number, number]> = [];
    for (const r of rects) {
        if (r[2] > max) out.push([r[0], r[1], r[2], r[3], 1]);
        else if (r[2] < min) out.push([r[0], r[1], r[2], r[3], -1]);
    }
    return out;
}
