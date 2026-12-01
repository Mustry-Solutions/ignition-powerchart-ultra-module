/** Words for bars per period: what a bar holds and for how long. Pure. */
import { formatBoxDate, startOfDay, wallTime } from './format';
import { LIMIT_FLAG_ROOM } from './limits';
import { BarFlags, GOOD, PenData } from './series';
import { BAR_VALUES, BarSpec, BarUnit, BarValue, MAX_EVERY } from './state';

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

/** What bars made from the historian's own aggregates say (the gateway's `qualityMixed`). */
export const BARS_QUALITY_MIXED = 'These bars may include bad-quality values: the tag holds too many values in this range '
    + 'to read one by one, so they come from the historian\'s own sums per period.';

/** What bars with periods left out say (the gateway's `incomplete`). */
export const BARS_INCOMPLETE = 'Some periods have no bar: they hold too many values to read one by one, and the '
    + 'historian\'s own totals for them are missing, disagree with its count, or (for an average over several slices) '
    + 'cannot be combined, so no bar of a part is shown.';

/** "hour", "15 minutes", "8 hours", "day"; short: "h", "15 min". */
export function periodWords(spec: Pick<BarSpec, 'every' | 'unit'>, short = false): string {
    const [one, many, abbr] = UNIT_WORDS[spec.unit];
    if (short) return spec.every === 1 ? abbr : `${spec.every} ${abbr}`;
    return spec.every === 1 ? one : `${spec.every} ${many}`;
}

/** The bar whose period holds t (its start, inclusive, to its end), or -1. */
export function barIndexAt(d: { t: number[]; ends?: number[] }, t: number): number {
    if (!d.ends) return -1;
    for (let i = 0; i < d.t.length; i++) if (d.t[i] <= t && t < d.ends[i]) return i;
    return -1;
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

export { MAX_EVERY };

/** How many units per bar, kept within what the unit allows. */
export function everyFor(unit: BarUnit, every: number): number {
    return Math.max(1, Math.min(MAX_EVERY[unit], Math.round(every)));
}

/**
 * The bars a pen gets when a period is picked: one per that period, each the average of the values
 * stored in it, whatever the pen (for a rate the only one of them that is a rate per period).
 */
export function startBars(unit: BarUnit, every = 1): BarSpec {
    return { every, unit, value: 'avg' };
}

/**
 * The "Each bar is" choices for a pen of this unit, in order. For a rate the average comes first and
 * says it is the one for a rate; the sum stays, called what it is: the stored values added up.
 */
export function barValueChoices(unit: string | undefined): Array<{ value: BarValue; label: string }> {
    if (!isRate(unit)) return BAR_VALUES.map((value) => ({ value, label: barValueChoice(value) }));
    const order: BarValue[] = ['avg', ...BAR_VALUES.filter((v) => v !== 'avg')];
    return order.map((value) => ({ value, label: value === 'avg' ? 'the average (for a rate)'
        : value === 'sum' ? 'the sum of stored values' : barValueChoice(value) }));
}

/** What the bars settings say under them: where bars start, and what the value picked is, and is not, good for. */
export function barsHelp(spec: BarSpec | undefined, unit: string | undefined, tz: string): string {
    if (!spec) {
        return 'As the chart reads the pen: a bar per stored value, or per slice of the chart\'s width when there are more. '
            + 'Pick a period for a sum, median or count.';
    }
    const start = spec.unit === 'week' ? 'Monday' : spec.unit === 'month' ? 'first of the month' : spec.unit === 'day' ? 'day at 00:00' : spec.unit;
    const period = periodWords(spec);
    const u = (unit ?? '').trim();
    const rate = isRate(u);
    const what = spec.value === 'sum' && rate
        ? `${u} is a rate. The sum adds the values the historian stored in each ${period}, so it grows with how often they `
            + `were stored (a busy ${period} stores more), not with the amount: it is no total. Pick the average for the ${u} `
            + `of each ${period}.`
        : spec.value === 'sum' ? `Sum adds the values stored in each ${period}: right for amounts logged per event (a count, a batch `
            + 'weight). For a rate such as m³/h, pick the average.'
            : spec.value === 'avg' && rate ? `For a rate such as ${u} each bar is the average: a sum would add the stored values, `
                + 'which grows with how often they were stored.'
                : spec.value === 'median' ? 'The median reads every stored value, so a long range takes longer.'
                    : spec.value === 'count' ? 'Count is how many values were stored in each period.' : '';
    return `Bars start on the ${start} in ${tz}.${what ? ` ${what}` : ''}`;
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
    // (Ending at the next midnight is the end of the same day: "23:00 to 00:00", no date again.)
    const last = midnight(b) ? wallTime(end - 1, tz) : b;
    const sameDay = last.day === a.day && last.month === a.month && last.year === a.year;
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

/** A bar cap's label: its height (11 px text in a chip), and its gap from the plot's edge. */
export const CAP_LABEL_H = 17;
export const CAP_LABEL_GAP = 5;
/** Half a note flag's width (a flag with a count is 24 px wide), and a little room. */
export const FLAG_HALF = 14;

/** How far in from the plot's edge a cap's label starts: below the note flags where one would sit under it. */
export function capLabelInset(flagged: boolean): number {
    return flagged ? LIMIT_FLAG_ROOM + 3 : CAP_LABEL_GAP;
}

/**
 * Where the x-trace's box for a bar beyond the plot is wanted (its centre, pixels): past its cap's
 * label (wherever that sits, below a note flag too), so the box never covers the value the cap says.
 */
export function capTraceY(plotTop: number, plotHeight: number, above: boolean, boxHeight: number): number {
    return above ? plotTop + capLabelInset(true) + CAP_LABEL_H + 3 + boxHeight / 2
        : plotTop + plotHeight - CAP_LABEL_GAP - CAP_LABEL_H - 3 - boxHeight / 2;
}

/**
 * How long after a bar's period ended values for it may still reach the historian (store and
 * forward): a bar that ended less than this before a read is read again with the open ones.
 */
export const BAR_SETTLE_MS = 60_000;

const DAY_MS = 86_400_000;
/** The first Monday of 1970 (its epoch day), which weeks are counted from, as the gateway does. */
const FIRST_MONDAY = 4;

/**
 * The end of the bar period that holds t, on the gateway's rule of periods (its `Periods`): minutes
 * and hours from the start of every day in the zone (`startOfDay`) (a period that does not divide the day ends at the next
 * midnight), days, weeks (from Monday) and months counted on the calendar since 1970. Null for a
 * unit it does not know.
 */
export function barPeriodEnd(t: number, every: number, unit: string, tz: string): number | null {
    const w = wallTime(t, tz);
    // (A calendar day as days since 1970, and the instant it starts in the zone, as the gateway
    // has it: its midnight, or the first instant after the clocks skip midnight.)
    const epochDay = Date.UTC(w.year, w.month - 1, w.day) / DAY_MS;
    const midnight = (d: number) => {
        const u = new Date(d * DAY_MS);
        return startOfDay(u.getUTCFullYear(), u.getUTCMonth() + 1, u.getUTCDate(), tz);
    };
    const n = Math.max(1, Math.round(every));
    const mod = (a: number, b: number) => ((a % b) + b) % b;
    switch (unit) {
        case 'minute':
        case 'hour': {
            const start = midnight(epochDay);
            const p = n * (unit === 'minute' ? 60_000 : 3_600_000);
            return Math.min(start + (Math.floor((t - start) / p) + 1) * p, midnight(epochDay + 1));
        }
        case 'day':
            return midnight(epochDay - mod(epochDay, n) + n);
        case 'week': {
            const monday = epochDay - mod(epochDay - FIRST_MONDAY, 7);
            const weeks = (monday - FIRST_MONDAY) / 7;
            return midnight(monday + 7 * (n - mod(weeks, n)));
        }
        case 'month': {
            const m = (w.year - 1970) * 12 + w.month - 1;
            const next = m - mod(m, n) + n;
            return midnight(Date.UTC(1970 + Math.floor(next / 12), mod(next, 12), 1) / DAY_MS);
        }
        default:
            return null;
    }
}

/**
 * Where the bars of a range ending at `end` end: the end of the latest period of any of these
 * pens that the range shows part of (an hourly bar of a range ending 12:30 runs to 13:00, and the
 * gateway reads all of it). `end` itself when there is none.
 */
export function barsEnd(end: number, pens: Array<{ every: number; unit: string }>, tz: string): number {
    let out = end;
    for (const p of pens) out = Math.max(out, barPeriodEnd(end - 1, p.every, p.unit, tz) ?? end);
    return out;
}

/**
 * Where a refresh of bars read up to `readEnd` at `readAt` starts: the first bar that was not
 * finished then, because its period ended after the range read (it was still open, or cut at the
 * range's end) or less than BAR_SETTLE_MS before the read (values for it may still have been on
 * their way). The bars before it are finished and kept. With no such bar, the end of the last one
 * (a later period starts there or after). Null when there is nothing to build on (no bars, or none
 * with their periods): the whole range is read again. A comparison's bars, moved forward, give
 * both times moved forward too.
 */
export function barsRefreshFrom(d: PenData | undefined, readEnd: number, readAt = readEnd): number | null {
    if (!d?.ends || !d.t.length) return null;
    const settled = Math.min(readEnd, readAt - BAR_SETTLE_MS);
    for (let i = 0; i < d.t.length; i++) if (d.ends[i] > settled) return d.t[i];
    return d.ends[d.ends.length - 1];
}

/**
 * What bars say of their quality (`qualityMixed`, `incomplete`) and over which times: the reads
 * they were said by. Bars of one read (no barFlags) say it of all of them.
 */
function flagsOf(d: PenData): BarFlags[] {
    if (d.barFlags) return d.barFlags;
    return d.qualityMixed || d.incomplete
        ? [{ from: -Infinity, to: Infinity, ...(d.qualityMixed ? { qualityMixed: true } : {}), ...(d.incomplete ? { incomplete: true } : {}) }]
        : [];
}

/**
 * What was said of the quality of bar `k` alone: the flags of the reads whose times overlap its
 * period (barFlags), so a bar a refresh read whole says nothing of an older read's aggregates kept
 * beside it. The pen-wide `qualityMixed` and `incomplete` say it of any bar (the legend's word).
 */
export function barFlagsAt(d: PenData, k: number): { qualityMixed: boolean; incomplete: boolean } {
    const from = d.t[k];
    const to = d.ends?.[k] ?? from;
    const over = flagsOf(d).filter((f) => f.from < Math.max(to, from + 1) && f.to > from);
    return { qualityMixed: over.some((f) => f.qualityMixed), incomplete: over.some((f) => f.incomplete) };
}

/**
 * The bars kept that ended by `from` followed by the bars a refresh read from there; kept bars
 * whose period ended by `keepFrom` (out of view on the left, a live chart moved on) are left out.
 * The gateway answers a read from the start of the period that holds `from`, which for a pen with
 * longer or other periods than the one the refresh starts for lies before `from`: every kept bar
 * that ends after `from` lies in what was read again, so the refresh's word on it counts (a bar of
 * its own, or none when that period now has no value). What the refresh says of the whole (its
 * value, mode) is taken from it; any other flag either part has stays. `qualityMixed` and
 * `incomplete` stay only with the times they were said for (barFlags): a kept read's from
 * `keepFrom` to `from`, the refresh's from where it read; once those bars are read again or out
 * of view, the flag goes.
 */
export function mergeBars(kept: PenData, fresh: PenData, from: number, keepFrom = -Infinity): PenData {
    let lo = 0;
    while (kept.ends && lo < kept.t.length && kept.ends[lo] <= keepFrom) lo++;
    let hi = lo;
    while (hi < kept.t.length && (kept.ends ? kept.ends[hi] <= from : kept.t[hi] < from)) hi++;
    const n = hi - lo;
    const m = fresh.t.length;
    const part = <T>(a: T[]) => a.slice(lo, hi);
    const out: PenData = { ...kept, ...fresh, t: [...part(kept.t), ...fresh.t], v: [...part(kept.v), ...fresh.v] };
    for (const [k, v] of Object.entries(kept)) {
        if (v === true && k !== 'qualityMixed' && k !== 'incomplete') (out as unknown as Record<string, unknown>)[k] = true;
    }
    const readFrom = Math.min(from, fresh.t[0] ?? from);
    const flags = [
        ...flagsOf(kept).map((f) => ({ ...f, from: Math.max(f.from, keepFrom), to: Math.min(f.to, from) })).filter((f) => f.from < f.to),
        ...flagsOf(fresh).map((f) => ({ ...f, from: Math.max(f.from, readFrom) })).filter((f) => f.from < f.to)
    ];
    delete out.qualityMixed;
    delete out.incomplete;
    delete out.barFlags;
    if (flags.length) {
        out.barFlags = flags;
        if (flags.some((f) => f.qualityMixed)) out.qualityMixed = true;
        if (flags.some((f) => f.incomplete)) out.incomplete = true;
    }
    const join = <T>(a: T[] | undefined, b: T[] | undefined, fill: T): T[] | undefined =>
        a || b ? [...(a ? part(a) : new Array<T>(n).fill(fill)), ...(b ?? new Array<T>(m).fill(fill))] : undefined;
    const set = <K extends keyof PenData>(k: K, v: PenData[K] | undefined) => {
        if (v === undefined) delete out[k];
        else out[k] = v;
    };
    set('ends', join(kept.ends, fresh.ends, 0));
    set('counts', kept.counts && fresh.counts ? join(kept.counts, fresh.counts, 0) : undefined);
    set('q', join(kept.q, fresh.q, GOOD));
    set('min', kept.min || fresh.min ? join(kept.min, fresh.min, null) : undefined);
    set('max', kept.max || fresh.max ? join(kept.max, fresh.max, null) : undefined);
    if (kept.exact || fresh.exact) {
        const exact: Record<number, string> = {};
        for (const [i, v] of Object.entries(kept.exact ?? {})) if (+i >= lo && +i < hi) exact[+i - lo] = v;
        for (const [i, v] of Object.entries(fresh.exact ?? {})) exact[+i + n] = v;
        set('exact', exact);
    }
    return out;
}
