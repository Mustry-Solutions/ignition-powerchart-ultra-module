/** Words for bars per period: what a bar holds and for how long. Pure. */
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

/** A bar's period cut by the view's edges: some of its values lie outside the view. */
export function barClipped(barStart: number, barEnd: number, viewStart: number, viewEnd: number): boolean {
    return barStart < viewStart || barEnd > viewEnd;
}
