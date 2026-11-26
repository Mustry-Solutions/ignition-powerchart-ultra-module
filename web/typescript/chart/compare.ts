/**
 * Period comparison: the same pens a day, week or year earlier, moved onto the visible
 * range. The shift follows the calendar in the chart's time zone at the start of the
 * range: "1 day earlier" is the same wall-clock time the day before (23 or 25 hours across
 * a clock change), "1 year earlier" the same date a year before (29 February becomes
 * 28 February). The whole range moves by that one amount, both to read the earlier data
 * and to draw it, so the earlier range is always in order and maps back exactly. Pure.
 */
import { fromWallTime, wallTime } from './format';
import { CompareOffset } from './state';
import { PenData } from './series';

export const COMPARE_LABEL: Record<CompareOffset, string> = {
    day: '1 day earlier',
    week: '1 week earlier',
    year: '1 year earlier'
};

/** The period in a few characters, for x-trace values short of room. */
export const COMPARE_TAG: Record<CompareOffset, string> = {
    day: '1d ago',
    week: '1w ago',
    year: '1y ago'
};

function daysIn(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The instant `n` periods away from t (negative is earlier), on the zone's calendar. */
export function shiftCalendar(t: number, c: CompareOffset, n: number, tz: string): number {
    const w = wallTime(t, tz);
    let { year, month, day } = w;
    if (c === 'year') {
        year += n;
        day = Math.min(day, daysIn(year, month));
    } else {
        const d = new Date(Date.UTC(year, month - 1, day + n * (c === 'week' ? 7 : 1)));
        year = d.getUTCFullYear();
        month = d.getUTCMonth() + 1;
        day = d.getUTCDate();
    }
    return fromWallTime({ year, month, day, hour: w.hour, minute: w.minute, second: w.second, ms: w.ms }, tz);
}

/** How far back the comparison reads for a range starting at `start`, in milliseconds. */
export function compareShift(start: number, c: CompareOffset, tz = 'UTC'): number {
    return start - shiftCalendar(start, c, -1, tz);
}

/** The earlier range to query for the visible one. */
export function earlierRange(start: number, end: number, c: CompareOffset, tz = 'UTC'): [number, number] {
    const d = compareShift(start, c, tz);
    return [start - d, end - d];
}

/** Earlier data moved forward onto the visible range by the shift it was read with. */
export function shiftForward(d: PenData, shift: number): PenData {
    return { ...d, t: d.t.map((t) => t + shift) };
}
