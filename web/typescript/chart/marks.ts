import { barCut } from './bars';
import { BAD, GAP } from './series';
/**
 * Bars and points as a pen's stored values, at one spacing across the range. Live values come
 * far closer together than the history they follow (every change, against a minute or a bucket
 * per pixel), so drawn as they come the newest part would be a solid block of bars or a smear of
 * dots. Values closer together than the usual spacing (and never closer than a few
 * pixels) are averaged into one mark at the first one's time; history that is already that far
 * apart stays as it is.
 */

/** The fewest pixels between two marks, and the most a mark stands for. */
const MIN_PX = 3;
const MAX_PX = 34;

export interface Marks {
    data: Array<[number, number]>;
    /** The time a mark stands for, in ms: what sets a bar's width. */
    step: number;
    /** How many stored values each mark of `data` averages. */
    counts: number[];
}

export function spacedMarks(t: number[], v: Array<number | string | null>, start: number, end: number, until: number,
    plotWidth: number): Marks {
    return marksPerPx(t, v, start, end, until, Math.max(1, end - start) / Math.max(1, plotWidth));
}

/** spacedMarks by the milliseconds a pixel of the plot stands for (the x-trace knows those: readings.ReadingContext.perPx). */
export function marksPerPx(t: number[], v: Array<number | string | null>, start: number, end: number, until: number,
    msPerPx: number): Marks {
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < t.length; k++) {
        const x = v[k];
        if (typeof x === 'number' && Number.isFinite(x) && t[k] >= start && t[k] <= end && t[k] <= until) pts.push([t[k], x]);
    }
    const step = Math.min(MAX_PX * msPerPx, Math.max(usualGap(pts, end - start), MIN_PX * msPerPx));
    if (pts.length < 2) return { data: pts, step, counts: pts.map(() => 1) };
    const out: Array<[number, number]> = [];
    const counts: number[] = [];
    let slot = Math.floor(pts[0][0] / step);
    let first = pts[0][0];
    let sum = 0;
    let n = 0;
    for (const [tt, x] of pts) {
        const s = Math.floor(tt / step);
        if (s !== slot && n) {
            out.push([first, sum / n]);
            counts.push(n);
            sum = 0;
            n = 0;
            first = tt;
            slot = s;
        }
        if (!n) first = tt;
        sum += x;
        n++;
    }
    if (n) {
        out.push([first, sum / n]);
        counts.push(n);
    }
    return { data: out, step, counts };
}

/**
 * A pen's good and uncertain stored values: without the rows a view only draws (held in from before a capsule or on
 * to its end, `PenData.drawnOnly`), and without a value of bad quality or a gap, which is no reading of the pen and
 * is never averaged into a mark. What its points and centred bars are drawn from.
 */
export function storedOnly(d: { t: number[]; v: Array<number | string | null>; q?: number[]; drawnOnly?: number[] }):
    [number[], Array<number | string | null>] {
    const bad = (i: number) => d.q !== undefined && (d.q[i] === BAD || d.q[i] === GAP);
    if (!d.drawnOnly?.length && !d.q?.some((_, i) => bad(i))) return [d.t, d.v];
    const skip = new Set(d.drawnOnly ?? []);
    const t: number[] = [];
    const v: Array<number | string | null> = [];
    d.t.forEach((x, i) => {
        if (!skip.has(x) && !bad(i)) { t.push(x); v.push(d.v[i]); }
    });
    return [t, v];
}

/**
 * The spacing most of the range is drawn at: the gap that half the time between points is spent
 * in, so a short live tail of many close values does not set it. Holes (over a twentieth of the
 * range) are not spacing and are left out.
 */
function usualGap(pts: Array<[number, number]>, range: number): number {
    const gaps: number[] = [];
    for (let k = 1; k < pts.length; k++) {
        const d = pts[k][0] - pts[k - 1][0];
        if (d > 0 && d <= range / 20) gaps.push(d);
    }
    if (!gaps.length) return 0;
    gaps.sort((a, b) => a - b);
    const half = gaps.reduce((a, b) => a + b, 0) / 2;
    let sum = 0;
    for (const d of gaps) {
        sum += d;
        if (sum >= half) return d;
    }
    return gaps[gaps.length - 1];
}



/**
 * Bars as rectangles in time: [from, to, value, still running (1) or not (0), cut by the view]
 * (cut: 1 at the left edge, 2 at the right, 3 both; see barCut). A bar per period spans its
 * period (the gateway's start and end); other bars are centred on their point and 70% of the
 * usual spacing wide, never cut but at where the values are held to (held) when not live. Drawn by
 * the chart itself, so a bar stays on its time exactly.
 * now: the clock (a bar holding it is still running); live: the view's end follows the clock.
 */
/**
 * A bar as drawn: from, to, its value, whether still filling (1), its cut edges (1 left, 2 right), and for a bar
 * centred on its point that point's time (a period's bar is of its start, `from`): the moment its limits are read at.
 */
export type BarRect = [number, number, number, number, number, number?];

export function barRects(d: { t: number[]; v: Array<number | string | null>; q?: number[]; ends?: number[]; drawnOnly?: number[] }, start: number, end: number,
    until: number, plotWidth: number, held = Infinity, now = until, live = false): BarRect[] {
    if (d.ends) {
        const out: BarRect[] = [];
        for (let k = 0; k < d.t.length; k++) {
            const x = d.v[k];
            const e = d.ends[k] ?? d.t[k];
            if (typeof x !== 'number' || !Number.isFinite(x) || e <= start || d.t[k] >= end) continue;
            const c = barCut(d.t[k], e, start, end, now, live);
            out.push([d.t[k], e, x, c.running ? 1 : 0, (c.left ? 1 : 0) + (c.right ? 2 : 0)]);
        }
        return out;
    }
    const m = spacedMarks(...storedOnly(d), start, end, held, plotWidth);
    // (Never wider than 24 px.)
    const half = Math.min(m.step * 0.35, (12 * (end - start)) / Math.max(1, plotWidth));
    // (Not past where the values are held to, such as when their read was made, as a line ends there;
    // live, the last bar is drawn whole as the clock moves on.)
    const right = live ? Infinity : held;
    return m.data.map(([t, v]) => [t - half, Math.min(t + half, Math.max(t, right)), v, 0, 0, t]);
}
