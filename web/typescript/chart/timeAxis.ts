/**
 * Time axis ticks at logical boundaries (whole minutes, hours, midnights, Mondays, first
 * of the month) in the chart's time zone, with readable 24-hour labels: the date is
 * written on the first tick and wherever the day changes. Pure.
 */
import { DAYS, fromWallTime, isAmbiguous, MONTHS, offsetAt, wallTime } from './format';

const S = 1000;
const M = 60 * S;
const H = 60 * M;
const D = 24 * H;

export type StepUnit = 'ms' | 's' | 'min' | 'h' | 'd' | 'w' | 'mo' | 'y';

export interface Step {
    unit: StepUnit;
    n: number;
    /** Approximate length, for choosing. */
    ms: number;
}

export const STEPS: Step[] = [
    { unit: 'ms', n: 100, ms: 100 }, { unit: 'ms', n: 250, ms: 250 }, { unit: 'ms', n: 500, ms: 500 },
    { unit: 's', n: 1, ms: S }, { unit: 's', n: 2, ms: 2 * S }, { unit: 's', n: 5, ms: 5 * S },
    { unit: 's', n: 10, ms: 10 * S }, { unit: 's', n: 15, ms: 15 * S }, { unit: 's', n: 30, ms: 30 * S },
    { unit: 'min', n: 1, ms: M }, { unit: 'min', n: 2, ms: 2 * M }, { unit: 'min', n: 5, ms: 5 * M },
    { unit: 'min', n: 10, ms: 10 * M }, { unit: 'min', n: 15, ms: 15 * M }, { unit: 'min', n: 30, ms: 30 * M },
    { unit: 'h', n: 1, ms: H }, { unit: 'h', n: 2, ms: 2 * H }, { unit: 'h', n: 3, ms: 3 * H },
    { unit: 'h', n: 6, ms: 6 * H }, { unit: 'h', n: 12, ms: 12 * H },
    { unit: 'd', n: 1, ms: D }, { unit: 'd', n: 2, ms: 2 * D }, { unit: 'w', n: 1, ms: 7 * D },
    { unit: 'w', n: 2, ms: 14 * D },
    { unit: 'mo', n: 1, ms: 30 * D }, { unit: 'mo', n: 2, ms: 61 * D }, { unit: 'mo', n: 3, ms: 91 * D },
    { unit: 'mo', n: 6, ms: 182 * D },
    { unit: 'y', n: 1, ms: 365 * D }, { unit: 'y', n: 2, ms: 730 * D }, { unit: 'y', n: 5, ms: 1826 * D },
    { unit: 'y', n: 10, ms: 3652 * D }, { unit: 'y', n: 25, ms: 9131 * D }, { unit: 'y', n: 50, ms: 18262 * D },
    { unit: 'y', n: 100, ms: 36525 * D }
];

/** The smallest step that leaves at least minPx between ticks. */
export function chooseStep(span: number, widthPx: number, minPx = 90): Step {
    const maxTicks = Math.max(2, Math.floor(widthPx / minPx));
    for (const s of STEPS) {
        if (span / s.ms <= maxTicks) {
            return s;
        }
    }
    return STEPS[STEPS.length - 1];
}

/** Tick instants in [start, end] for the step, aligned in the zone. */
export function ticks(start: number, end: number, step: Step, tz: string, max = 400): number[] {
    const out: number[] = [];
    if (!(end > start)) {
        return out;
    }
    const w = wallTime(start, tz);
    if (step.unit === 'ms' || step.unit === 's' || step.unit === 'min' || step.unit === 'h') {
        const size = step.unit === 'ms' ? step.n : step.unit === 's' ? step.n * S : step.unit === 'min'
            ? step.n * M : step.n * H;
        // Align on the wall clock from local midnight, so 3 h ticks fall on 00, 03, 06 ...
        // How far clocks move inside the window (an hour, or 30 minutes in some zones);
        // walking the wall clock from that far before the start reaches both occurrences
        // of a repeated time even when the window starts inside the second one.
        const shiftMs = Math.abs(offsetAt(start, tz) - offsetAt(end, tz)) || H;
        const w0 = wallTime(start - shiftMs, tz);
        let day = new Date(Date.UTC(w0.year, w0.month - 1, w0.day));
        let k = Math.ceil((w0.hour * H + w0.minute * M + w0.second * S + w0.ms) / size);
        // Wall-clock times that happen twice (clocks going back) get a tick at both
        // instants, so the candidates are gathered and put in time order at the end.
        const found = new Set<number>();
        const done = () => [...found].sort((a, b) => a - b).slice(0, max);
        for (let days = 0; days < 400; days++) {
            for (; k * size < D; k++) {
                const off = k * size;
                const t = fromWallTime({
                    year: day.getUTCFullYear(), month: day.getUTCMonth() + 1, day: day.getUTCDate(),
                    hour: Math.floor(off / H), minute: Math.floor((off % H) / M), second: Math.floor((off % M) / S),
                    ms: off % S
                }, tz);
                if (t - shiftMs > end || found.size >= max + 2) {
                    return done();
                }
                const b = wallTime(t, tz);
                const same = (x: number) => {
                    const a = wallTime(x, tz);
                    return a.hour === b.hour && a.minute === b.minute && a.second === b.second && a.ms === b.ms;
                };
                const at = size <= H ? [t - shiftMs, t, t + shiftMs].filter((x) => x === t || same(x)) : [t];
                for (const x of at) {
                    if (x >= start && x <= end) found.add(x);
                }
            }
            k = 0;
            day = new Date(day.getTime() + D);
        }
        return done();
    }
    // Days and up: walk the calendar.
    let y = w.year;
    let mo = w.month;
    let d = w.day;
    if (step.unit === 'd' || step.unit === 'w') {
        if (step.unit === 'w') {
            // Back to Monday.
            const back = (w.weekday + 6) % 7;
            const dt = new Date(Date.UTC(y, mo - 1, d - back));
            y = dt.getUTCFullYear(); mo = dt.getUTCMonth() + 1; d = dt.getUTCDate();
        } else if (step.n > 1) {
            // Even days of the month for a 2-day step.
            d = d - ((d - 1) % step.n);
        }
    } else if (step.unit === 'mo') {
        d = 1;
        mo = mo - ((mo - 1) % step.n);
    } else {
        d = 1;
        mo = 1;
        y = y - (y % step.n);
    }
    for (let guard = 0; guard < max * 2 && out.length < max; guard++) {
        const t = fromWallTime({ year: y, month: mo, day: d, hour: 0, minute: 0, second: 0, ms: 0 }, tz);
        if (t > end) {
            break;
        }
        if (t >= start) {
            out.push(t);
        }
        const next = new Date(Date.UTC(y, mo - 1, d));
        if (step.unit === 'd') next.setUTCDate(next.getUTCDate() + step.n);
        else if (step.unit === 'w') next.setUTCDate(next.getUTCDate() + 7 * step.n);
        else if (step.unit === 'mo') next.setUTCMonth(next.getUTCMonth() + step.n);
        else next.setUTCFullYear(next.getUTCFullYear() + step.n);
        y = next.getUTCFullYear(); mo = next.getUTCMonth() + 1; d = next.getUTCDate();
    }
    return out;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/**
 * Labels for the ticks: the time of day (with seconds or milliseconds when the step needs
 * them), and on a second line the date on the first tick and where the day changes.
 */
export function labels(tickTimes: number[], step: Step, tz: string): string[] {
    let lastDay = '';
    let lastYear = -1;
    return tickTimes.map((t, i) => {
        const w = wallTime(t, tz);
        const dayKey = `${w.year}-${w.month}-${w.day}`;
        const dateText = `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}` + (i === 0 || w.year !== lastYear
            ? ` ${w.year}` : '');
        let label: string;
        if (step.unit === 'y') {
            label = String(w.year);
        } else if (step.unit === 'mo') {
            label = `${MONTHS[w.month - 1]} ${w.year}`;
        } else if (step.unit === 'd' || step.unit === 'w') {
            label = dateText;
        } else {
            let time = `${pad(w.hour)}:${pad(w.minute)}`;
            if (step.unit === 's' || step.unit === 'ms') {
                time += `:${pad(w.second)}`;
            }
            if (step.unit === 'ms') {
                time += `.${pad(w.ms, 3)}`;
            }
            // In the hour that happens twice, the offset tells the two apart.
            if (isAmbiguous(t, tz)) {
                const off = Math.round(offsetAt(t, tz) / 60_000);
                time += ` ${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
            }
            label = i === 0 || dayKey !== lastDay ? `${time}\n${dateText}` : time;
        }
        lastDay = dayKey;
        lastYear = w.year;
        return label;
    });
}
