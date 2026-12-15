/**
 * The chart's time scale: where a real time sits along the x axis, and back. The ordinary chart is
 * continuous (x is the time itself). Chain View lays a condition's capsules end to end, each gap a
 * narrow band that says how much time was cut out; Capsule Time lays them over each other from
 * their start, so x is the time since each one started. The canvas, the axis, the x-trace, the
 * brushes and the reads all go through one scale. ECharts draws on a value axis in x, with the
 * ticks and labels this scale gives. Pure.
 */
import { Capsule, durationText } from './conditions';
import { DAYS, formatLong, MONTHS, wallTime } from './format';
import { chooseStep, Step, ticks as calendarTicks } from './timeAxis';

/** One capsule of a chained scale: its real times, and where it starts along x. */
export interface Segment {
    start: number;
    end: number;
    x0: number;
    open?: boolean;
}

/** A cut of a chained scale: the band along x between two capsules and the real time it leaves out. */
export interface Cut {
    x0: number;
    x1: number;
    ms: number;
}

/** A tick of the axis: where, its label, and whether it marks a capsule's start (its full date and time). */
export interface ScaleTick {
    x: number;
    label: string;
    strong?: boolean;
}

export type ScaleKind = 'time' | 'chain' | 'since';

export interface TimeScale {
    kind: ScaleKind;
    /** The whole axis along x. */
    min: number;
    max: number;
    segments: Segment[];
    cuts: Cut[];
    /** Where a real time is along x; null outside what the scale shows (cut out, or before a capsule). */
    toX(t: number): number | null;
    /** The real time at x; null in a cut (or past the newest capsule's end, in Capsule Time). */
    toTime(x: number): number | null;
}

/** The ordinary scale: x is the time. */
export const CONTINUOUS: TimeScale = {
    kind: 'time', min: -Infinity, max: Infinity, segments: [], cuts: [], toX: (t) => t, toTime: (x) => x
};

/**
 * Each cut's share of the capsules' own time (about 13 px across a 1,000 px plot, room for its
 * label on its side), and the most the cuts take together. A share of time, not pixels, so the
 * scale, and with it every capsule's read, stays the same as the plot's width changes.
 */
export const CUT_SHARE = 0.013;
const CUTS_MAX = 0.12;

/**
 * The scale of Chain View: the capsules end to end from the first one's start (x is then a time
 * where the first capsule is, so x stays in the range of times), each cut a narrow band of a fixed
 * share of the closed capsules' time (narrower when there are many), so a cut's width says nothing
 * of its length: its label does. With a capsule still open, of all their time rounded up to a power
 * of two, so the open one growing moves the cuts only as it doubles that, and a long open one
 * beside short closed ones leaves the cuts in sight. `now`: where an open capsule ends for now.
 */
export function chainScale(caps: Capsule[], now: number): TimeScale {
    const segs: Segment[] = [];
    const cuts: Cut[] = [];
    const ends = caps.map((c) => (c.open ? Math.max(c.start + 1, c.end, now) : c.end));
    const all = caps.reduce((s, c, i) => s + Math.max(1, ends[i] - c.start), 0);
    const closed = caps.reduce((s, c, i) => s + (c.open ? 0 : Math.max(1, ends[i] - c.start)), 0);
    const base = caps.some((c) => c.open) ? Math.max(closed, 2 ** Math.ceil(Math.log2(Math.max(2, all)))) : closed || all;
    const n = caps.length - 1;
    const cutW = n > 0 ? Math.max(1, Math.round(base * Math.min(CUT_SHARE, CUTS_MAX / n))) : 0;
    const origin = caps.length ? caps[0].start : 0;
    let x = origin;
    caps.forEach((c, i) => {
        if (i > 0) {
            cuts.push({ x0: x, x1: x + cutW, ms: c.start - ends[i - 1] });
            x += cutW;
        }
        segs.push({ start: c.start, end: ends[i], x0: x, ...(c.open ? { open: true } : {}) });
        x += Math.max(1, ends[i] - c.start);
    });
    return {
        kind: 'chain', min: origin, max: Math.max(origin + 1, x), segments: segs, cuts,
        toX: (t) => {
            const s = segs.find((g) => t >= g.start && t <= g.end);
            return s ? s.x0 + (t - s.start) : null;
        },
        toTime: (xx) => {
            const s = segs.find((g) => xx >= g.x0 && xx <= g.x0 + (g.end - g.start));
            return s ? s.start + (xx - s.x0) : null;
        }
    };
}

/**
 * The scale of Capsule Time: every capsule laid from the newest one's start (x is the newest
 * capsule's own time there, and the time since each start is x less that start), as long as the
 * longest. A real time maps through the newest capsule; past the newest one's end, x is the time
 * of the newest older capsule that reaches there (so a trace can be pinned on it too).
 */
export function sinceScale(caps: Capsule[], now: number): TimeScale {
    const ends = caps.map((c) => (c.open ? Math.max(c.end, now) : c.end));
    const longest = caps.reduce((m, c, i) => Math.max(m, ends[i] - c.start), 1);
    const newest = caps[caps.length - 1];
    const origin = newest ? newest.start : 0;
    const segs: Segment[] = caps.map((c, i) => ({ start: c.start, end: ends[i], x0: origin, ...(c.open ? { open: true } : {}) }));
    const newestEnd = newest ? ends[caps.length - 1] : 0;
    // (Past the newest one's end: the newest older capsule that reaches x.)
    const olderAt = (x: number): Segment | undefined => {
        for (let k = segs.length - 2; k >= 0; k--) if (x - origin <= segs[k].end - segs[k].start) return segs[k];
        return undefined;
    };
    return {
        kind: 'since', min: origin, max: origin + longest, segments: segs, cuts: [],
        toX: (t) => {
            if (!newest) return null;
            if (t >= newest.start && t <= newestEnd) return t;
            // (An older capsule's time, where it reaches past the newest one's end.)
            // (Only the one a time there maps back through, so a trace pinned there stays the same.)
            const s = segs.find((g) => t >= g.start && t <= g.end);
            const x = s ? origin + (t - s.start) : null;
            return x !== null && x > newestEnd && olderAt(x) === s ? x : null;
        },
        toTime: (x) => {
            if (!newest || x < origin) return null;
            if (x <= newestEnd) return x;
            const s = olderAt(x);
            return s ? s.start + (x - origin) : null;
        }
    };
}

/**
 * The real time nearest to x that the scale shows: in a cut, the edge of the capsule on the side
 * of `toward` (-1 the one before, 1 the one after). What a brush or a box drawn across a cut takes.
 */
export function timeNear(scale: TimeScale, x: number, toward: -1 | 1 = 1): number | null {
    const t = scale.toTime(x);
    if (t !== null || !scale.segments.length) return t;
    if (scale.kind === 'since') return scale.toTime(Math.max(scale.min, Math.min(x, scale.max)));
    const segs = scale.segments;
    const first = segs[0];
    const last = segs[segs.length - 1];
    if (x < first.x0) return first.start;
    if (x > last.x0 + (last.end - last.start)) return last.end;
    const after = segs.findIndex((s) => s.x0 > x);
    return toward < 0 ? segs[after - 1].end : segs[after].start;
}

/**
 * Where a real time is along x, or the nearest edge of what the scale shows (a brush that reaches
 * into a cut): the next capsule's start, or toward -1 (the end of a span) the capsule before's end.
 */
export function xNear(scale: TimeScale, t: number, toward: -1 | 1 = 1): number | null {
    const x = scale.toX(t);
    if (x !== null || !scale.segments.length) return x;
    if (scale.kind === 'since') return null;
    const segs = scale.segments;
    if (t < segs[0].start) return segs[0].x0;
    const last = segs[segs.length - 1];
    if (t > last.end) return last.x0 + (last.end - last.start);
    const k = segs.findIndex((s) => s.start > t);
    if (toward < 0 && k > 0) return segs[k - 1].x0 + (segs[k - 1].end - segs[k - 1].start);
    return segs[k].x0;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A capsule's start under the axis: "Tue 8 Dec 14:05" (with the year when it is not this one). */
export function capsuleStartLabel(t: number, tz: string, ref: number): string {
    const w = wallTime(t, tz);
    const year = wallTime(ref, tz).year !== w.year ? ` ${w.year}` : '';
    return `${DAYS[w.weekday]} ${w.day} ${MONTHS[w.month - 1]}${year} ${pad(w.hour)}:${pad(w.minute)}`;
}

/** A tick's time of day by the step: 14:30, 14:30:15, or the date for a step of days. */
function tickLabel(t: number, step: Step, tz: string): string {
    const w = wallTime(t, tz);
    if (step.unit === 'd' || step.unit === 'w' || step.unit === 'mo' || step.unit === 'y') return `${w.day} ${MONTHS[w.month - 1]}`;
    return `${pad(w.hour)}:${pad(w.minute)}${step.unit === 's' || step.unit === 'ms' ? `:${pad(w.second)}` : ''}`;
}

/** Steps of time since a start, for Capsule Time's axis. */
const SINCE_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800].map((s) => s * 1000);

/**
 * The axis's ticks over x0 to x1 for a plot `width` px wide: a chained scale's capsule starts with
 * their full date and time, and ticks inside each capsule at whole times of day (those too close to
 * a start left out); Capsule Time's at whole durations since the start ("+1 h"); the ordinary
 * scale has none of its own (the time axis makes them).
 */
export function scaleTicks(scale: TimeScale, x0: number, x1: number, width: number, tz: string, ref: number): ScaleTick[] {
    if (!(x1 > x0) || width <= 0) return [];
    const perPx = (x1 - x0) / width;
    if (scale.kind === 'since') {
        // (Whole durations since the start: x less the scale's origin.)
        const o = scale.min;
        const step = SINCE_STEPS.find((s) => s / perPx >= 80) ?? SINCE_STEPS[SINCE_STEPS.length - 1];
        const out: ScaleTick[] = [];
        for (let d = Math.max(0, Math.ceil((x0 - o) / step) * step); o + d <= x1 && out.length < 400; d += step) {
            out.push(d === 0 ? { x: o, label: 'start', strong: true } : { x: o + d, label: `+${durationText(d)}` });
        }
        return out;
    }
    if (scale.kind !== 'chain') return [];
    const step = chooseStep(x1 - x0, width, 90);
    const out: ScaleTick[] = [];
    // (A start's label is about 100 px wide: a tick closer than that after it is left out.)
    const clear = 110 * perPx;
    for (const s of scale.segments) {
        const segEnd = s.x0 + (s.end - s.start);
        if (segEnd < x0 || s.x0 > x1) continue;
        if (s.x0 >= x0) out.push({ x: s.x0, label: capsuleStartLabel(s.start, tz, ref), strong: true });
        // (Only the part of it shown: a zoom deep into a long capsule gets its ticks too.)
        const from = Math.max(s.start, s.start + (x0 - s.x0));
        const to = Math.min(s.end, s.start + (x1 - s.x0));
        for (const t of calendarTicks(from, to, step, tz)) {
            const x = s.x0 + (t - s.start);
            if (x < x0 || x > x1 || x - s.x0 < clear) continue;
            out.push({ x, label: tickLabel(t, step, tz) });
        }
    }
    return out;
}

/** The x-trace's header at x: the real time there, the cut it is in, or the time since each start. */
export function scaleTimeText(scale: TimeScale, x: number, tz: string): string {
    if (scale.kind === 'since') return `+${durationText(Math.max(0, x - scale.min))} from each start`;
    const t = scale.toTime(x);
    if (t !== null) return formatLong(t, tz);
    const cut = scale.cuts.find((c) => x >= c.x0 && x <= c.x1);
    return cut ? `${durationText(cut.ms)} cut out` : '';
}

/** What a cut's band says: "2 h 27 min cut". */
export function cutText(ms: number): string {
    return `${durationText(ms)} cut`;
}
