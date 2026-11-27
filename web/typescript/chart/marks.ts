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
}

export function spacedMarks(t: number[], v: Array<number | string | null>, start: number, end: number, until: number,
    plotWidth: number): Marks {
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < t.length; k++) {
        const x = v[k];
        if (typeof x === 'number' && Number.isFinite(x) && t[k] >= start && t[k] <= end && t[k] <= until) pts.push([t[k], x]);
    }
    const msPerPx = Math.max(1, end - start) / Math.max(1, plotWidth);
    const step = Math.min(MAX_PX * msPerPx, Math.max(usualGap(pts, end - start), MIN_PX * msPerPx));
    if (pts.length < 2) return { data: pts, step };
    const out: Array<[number, number]> = [];
    let slot = Math.floor(pts[0][0] / step);
    let first = pts[0][0];
    let sum = 0;
    let n = 0;
    for (const [tt, x] of pts) {
        const s = Math.floor(tt / step);
        if (s !== slot && n) {
            out.push([first, sum / n]);
            sum = 0;
            n = 0;
            first = tt;
            slot = s;
        }
        if (!n) first = tt;
        sum += x;
        n++;
    }
    if (n) out.push([first, sum / n]);
    return { data: out, step };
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
 * Bars per period, as the gateway made them (a start in t, an end in ends): each drawn in the
 * middle of its period, the step its usual length (a month is not always as long as the next).
 */
export function periodBars(d: { t: number[]; v: Array<number | string | null>; ends?: number[] }, start: number, end: number): Marks {
    const data: Array<[number, number]> = [];
    const lengths: number[] = [];
    const ends = d.ends ?? [];
    for (let k = 0; k < d.t.length; k++) {
        const x = d.v[k];
        const e = ends[k] ?? d.t[k];
        if (typeof x !== 'number' || !Number.isFinite(x) || e <= start || d.t[k] >= end) continue;
        data.push([(d.t[k] + e) / 2, x]);
        lengths.push(e - d.t[k]);
    }
    lengths.sort((a, b) => a - b);
    return { data, step: lengths.length ? lengths[Math.floor(lengths.length / 2)] : 1 };
}

/** The ends of the periods periodBars draws, in the same order. */
export function periodEnds(d: { t: number[]; v: Array<number | string | null>; ends?: number[] }, start: number, end: number): number[] {
    const out: number[] = [];
    const ends = d.ends ?? [];
    for (let k = 0; k < d.t.length; k++) {
        const x = d.v[k];
        const e = ends[k] ?? d.t[k];
        if (typeof x !== 'number' || !Number.isFinite(x) || e <= start || d.t[k] >= end) continue;
        out.push(e);
    }
    return out;
}
