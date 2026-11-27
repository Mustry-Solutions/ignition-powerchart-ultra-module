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
