/** Period comparison: the same pens, a day, week or year earlier, shifted onto now. Pure. */
import { CompareOffset, DAY } from './state';
import { PenData } from './series';

export const COMPARE_LABEL: Record<CompareOffset, string> = {
    day: '1 day earlier',
    week: '1 week earlier',
    year: '1 year earlier'
};

/**
 * Offset in ms. A year is 364 days so weekdays line up (Monday with Monday), the usual
 * choice for plant data with weekly patterns.
 */
export function compareOffsetMs(c: CompareOffset): number {
    return c === 'day' ? DAY : c === 'week' ? 7 * DAY : 364 * DAY;
}

/** The earlier range to query for the visible one. */
export function earlierRange(start: number, end: number, c: CompareOffset): [number, number] {
    const o = compareOffsetMs(c);
    return [start - o, end - o];
}

/** Earlier data moved forward onto the visible range. */
export function shiftForward(d: PenData, c: CompareOffset): PenData {
    const o = compareOffsetMs(c);
    return { ...d, t: d.t.map((t) => t + o) };
}
