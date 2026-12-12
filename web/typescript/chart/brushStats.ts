/**
 * Range brushes and what the table under the chart says of them: a pen's statistics over a span
 * (lowest, highest, time-weighted average, the values at its edges and the change between them;
 * the median, sum, standard deviation and control limits of the values stored in it),
 * worked out from the data the chart holds, raw or aggregated, never read again for it; whether
 * the data held reaches over a brush; a brush's edges as a drag puts them; its span in words.
 * Pure.
 */
import { Loaded } from './aggregation';
import { formatBoxDate, formatNumber, formatValue, wallTime } from './format';
import { BAD, GAP, GOOD, indexAtOrBefore, PenData, sampleAt, typicalStep, UNCERTAIN, Value } from './series';
import { isHigh, levelsAt, Limit, limitBreach, LIMIT_NAMES, stepTimes } from './limits';
import { Brush, MAX_BRUSHES, StatKey } from './state';

export type { StatKey };
import { shortSpan, spanWords } from './timeRange';

/** A numeric pen's statistics over a span (see spanStats). */
export interface NumericStats {
    kind: 'numeric';
    /** The lowest and highest value held in the span: of an aggregated pen, its slices' min and max. */
    min: number | null;
    max: number | null;
    /** The time-weighted average of the line drawn, over the time it has a good value. */
    avg: number | null;
    /** The line's value at the span's start and end (else its first and last good value in it). */
    first: number | null;
    last: number | null;
    /** last minus first. */
    delta: number | null;
    /**
     * Of the good (and uncertain) values stored in the span, each counted once (of an aggregated
     * pen, its slices' averages): their median, their sum, their standard deviation (of a sample,
     * n - 1) and the control limits, their mean plus and minus three standard deviations.
     */
    median: number | null;
    sum: number | null;
    stddev: number | null;
    ucl: number | null;
    lcl: number | null;
}

/** A step lane's (or a text pen's) state at the span's edges, and how often it changed in it. */
export interface StateStats {
    kind: 'states';
    first: Value;
    last: Value;
    changes: number;
}

/** What spanStats says of a pen over a span. */
export type SpanStats = (NumericStats | StateStats) & {
    /** Stored values (or aggregated slices) inside the span, bad ones too, gap points and rows only drawn left out. */
    points: number;
    /** Time in the span without a good value (bad quality, nothing stored, before the data), ms. */
    missing: number;
    /** The span's time the values cover (it ends at the end of the data held, or now), ms. */
    span: number;
    bad: boolean;
    gap: boolean;
    uncertain: boolean;
};

export interface SpanOptions {
    /** The line is drawn straight between values (else each value is held until the next). */
    linear: boolean;
    /** A step lane: its states at the edges, no arithmetic on them. */
    discrete: boolean;
    /** Nothing is held past this time (now): a span reaching beyond it ends here. */
    until?: number;
    /**
     * The median, sum, standard deviation and control limits are wanted (a column shows them):
     * only then are the values kept and sorted. Absent: wanted.
     */
    ofValues?: boolean;
    /** Chain View's cuts along x: no time, so neither held through nor missing. */
    cuts?: ReadonlyArray<{ x0: number; x1: number }>;
}

/** How much of `a` to `b` the cuts take. */
function cutIn(cuts: SpanOptions['cuts'], a: number, b: number): number {
    let n = 0;
    for (const c of cuts ?? []) n += Math.max(0, Math.min(b, c.x1) - Math.max(a, c.x0));
    return n;
}

const quality = (d: PenData, i: number) => (d.q ? d.q[i] : GOOD);
const numberAt = (d: PenData, i: number) => {
    const v = d.v[i];
    const q = quality(d, i);
    return q !== GAP && q !== BAD && typeof v === 'number' && Number.isFinite(v) ? v : null;
};

const cache = new WeakMap<PenData, Map<string, SpanStats>>();

/**
 * A pen's statistics over [start, end] from the data the chart holds. A numeric pen: the lowest
 * and highest value it holds there (the line at the span's edges too, and an aggregated slice's
 * min and max for each slice reaching into it, as the band draws them), the average of the line as drawn weighted by time (a
 * linear line between two values by its trapezoid, a held value by its rectangle), the line's
 * value at each edge and their difference. Bad quality, a gap and time before the data count as
 * missing, never as a value; uncertain values count and are said. A step lane or a pen of text: its
 * state at each edge and how often it changed. Data is replaced, never changed, so a result is
 * kept per data and span.
 */
export function spanStats(d: PenData, start: number, end: number, opts: SpanOptions): SpanStats {
    const until = Math.min(end, opts.until ?? Infinity);
    const key = `${start}|${until}|${opts.linear}|${opts.discrete}|${opts.ofValues !== false}|${(opts.cuts ?? []).map((c) => `${c.x0}:${c.x1}`).join()}`;
    let kept = cache.get(d);
    const hit = kept?.get(key);
    if (hit) return hit;
    // (A range-bound pen's values end where its binding has answered for, heldUntil: the time after
    // it is missing, not a shorter span.)
    const held = Math.max(start, Math.min(until, d.heldUntil ?? Infinity));
    const base = compute(d, start, held, opts);
    const out = held < until ? { ...base, span: Math.max(0, until - start - cutIn(opts.cuts, start, until)),
        missing: base.missing + (until - held - cutIn(opts.cuts, held, until)) } : base;
    if (!kept) cache.set(d, (kept = new Map()));
    if (kept.size > 64) kept.clear();
    kept.set(key, out);
    return out;
}

function compute(d: PenData, a: number, b: number, opts: SpanOptions): SpanStats {
    const n = d.t.length;
    const span = Math.max(0, b - a - cutIn(opts.cuts, a, b));
    const i0 = indexAtOrBefore(d.t, a);
    let points = 0;
    let missing = 0;
    let bad = false;
    let gap = false;
    let uncertain = false;
    // (A pen whose values in the span are text is said by its states, as a step lane is.)
    let text = false;
    for (let k = Math.max(0, i0); k < n && d.t[k] <= b; k++) if (typeof d.v[k] === 'string') text = true;
    const states = opts.discrete || text;
    let min = Infinity;
    let max = -Infinity;
    const see = (v: number | null | undefined) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) return;
        if (v < min) min = v;
        if (v > max) max = v;
    };
    let integral = 0;
    let goodTime = 0;
    const values: number[] = [];
    let changes = 0;
    let prev: Value | undefined;
    if (span > 0 && (i0 < 0 || n === 0)) missing += Math.min(n ? d.t[0] : b, b) - a - cutIn(opts.cuts, a, Math.min(n ? d.t[0] : b, b));
    // (A row that only holds the value before it, as a view draws to a capsule's end, is no value stored.)
    const drawnOnly = new Set(d.drawnOnly ?? []);
    for (let k = Math.max(0, i0); k < n && d.t[k] <= b; k++) {
        const t = d.t[k];
        const next = k + 1 < n ? d.t[k + 1] : Infinity;
        const segA = Math.max(t, a);
        const segB = Math.min(next, b);
        const len = Math.max(0, segB - segA - cutIn(opts.cuts, segA, segB));
        const inside = t >= a;
        const q = quality(d, k);
        if (q === GAP) {
            // (A state after one of Chain View's cuts is no change: the time between was cut out.)
            if (cutIn(opts.cuts, t, t + 1) > 0) prev = undefined;
            if (inside || len > 0) gap = true;
            missing += len;
            continue;
        }
        if (inside && !drawnOnly.has(t)) points++;
        const v = d.v[k];
        if (v === null || q === BAD || (typeof v === 'number' && !Number.isFinite(v))) {
            if (inside || len > 0) bad = true;
            missing += len;
            continue;
        }
        if (q === UNCERTAIN && (inside || len > 0)) uncertain = true;
        if (states) {
            if (inside && prev !== undefined && prev !== v) changes++;
            prev = v;
            goodTime += len;
            continue;
        }
        if (typeof v !== 'number') continue;
        if (inside) {
            see(v);
            if (opts.ofValues !== false && !drawnOnly.has(t)) values.push(v);
        }
        // (An aggregated slice from its start to the next: its min and max count wherever it reaches
        // into the span, as the band under the line shows them there.)
        if (next > a && t < b) {
            see(d.min?.[k]);
            see(d.max?.[k]);
        }
        if (len <= 0) continue;
        const v2 = k + 1 < n ? numberAt(d, k + 1) : null;
        const toBad = k + 1 < n && quality(d, k + 1) !== GAP && v2 === null;
        if (opts.linear && toBad) {
            // (The line stops at the last good value before a bad one: what follows is that bad
            // quality, as the band drawn there and an x-trace say.)
            missing += len;
            bad = true;
            continue;
        }
        if (opts.linear && v2 !== null && next > t) {
            const at = (x: number) => v + (v2 - v) * ((x - t) / (next - t));
            const va = at(segA);
            const vb = at(segB);
            see(va);
            see(vb);
            integral += ((va + vb) / 2) * len;
        } else {
            see(v);
            integral += v * len;
        }
        goodTime += len;
    }
    const common = { points, missing, span, bad, gap, uncertain };
    const edge = (at: number) => {
        const s = sampleAt(d, at, opts.linear && !states);
        return s && s.q !== GAP && s.q !== BAD && s.v !== null ? s.v : null;
    };
    // (No value at an edge, the line not yet started or in a gap there: the first or last good
    // value inside the span.)
    const firstInside = () => {
        for (let k = Math.max(0, i0); k < n && d.t[k] <= b; k++) {
            if (d.t[k] >= a && quality(d, k) !== GAP && quality(d, k) !== BAD && d.v[k] !== null) return d.v[k];
        }
        return null;
    };
    const lastInside = () => {
        for (let k = indexAtOrBefore(d.t, b); k >= 0 && d.t[k] >= a; k--) {
            if (quality(d, k) !== GAP && quality(d, k) !== BAD && d.v[k] !== null) return d.v[k];
        }
        return null;
    };
    const first = span > 0 ? edge(a) ?? firstInside() : null;
    const last = span > 0 ? edge(b) ?? lastInside() : null;
    if (states) return { kind: 'states', first, last, changes, ...common };
    const num = (v: Value) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    const f = num(first);
    const l = num(last);
    return {
        ...ofValues(values),
        kind: 'numeric',
        min: min <= max ? min : null,
        max: min <= max ? max : null,
        avg: goodTime > 0 ? integral / goodTime : min === max ? min : null,
        first: f,
        last: l,
        delta: f !== null && l !== null ? l - f : null,
        ...common
    };
}

/** How long a line is beyond its limits within a span, and the outermost level it passed. */
export interface Beyond {
    /** Time above a high level or below a low one, ms. */
    ms: number;
    /** The outermost level it passed, the side and level named in the cell. */
    worst: Limit['level'] | null;
    /** That level is the tag's setpoint now, drawn over a range reaching further back (Limit.current): the cell says so. */
    worstCurrent?: true;
    /** Some level judged against is the tag's setpoint now (Limit.current). */
    current?: true;
    /** Time the line has a value and no level is known (one that follows a pen in a gap of it), ms: not judged. */
    unknown: number;
    /** Time the line has a value and some level is known, ms: what `ms` is judged over. */
    judged: number;
}

/**
 * The time in [a, b] the line drawn is beyond a limit (above the lowest high level, below the
 * highest low one), against the levels as they were at each moment (a level that follows a pen
 * steps with it, and holds nothing before its first value). Between two good values the line is
 * held, or straight where `linear`, so the time is to where it crosses; bad quality and gaps hold
 * no value, so no time beyond. Chain View's cuts hold no time.
 */
export function beyondTime(d: PenData, a: number, b: number, levels: Limit[], linear: boolean, cuts?: SpanOptions['cuts']): Beyond {
    const order: Record<Limit['level'], number> = { hi: 1, lo: 1, hihi: 2, lolo: 2 };
    const times = stepTimes(levels, a, b);
    let ms = 0;
    let unknown = 0;
    let judged = 0;
    let worst: Limit | null = null;
    // (How many levels of its side the worst one's value passed: the outermost by value, as the x-trace names it
    // (limits.limitBreach), and over the brush the one past the most levels.)
    let worstRank = 0;
    let current = false;
    const n = d.t.length;
    const end = Math.min(b, d.heldUntil ?? Infinity);
    // (The steps are walked once beside the values: the segments come in order of time.)
    let j = 0;
    for (let k = Math.max(0, indexAtOrBefore(d.t, a)); k < n && d.t[k] < end; k++) {
        const v = numberAt(d, k);
        if (v === null) continue;
        const t = d.t[k];
        const next = k + 1 < n ? d.t[k + 1] : Infinity;
        const segA = Math.max(t, a);
        const segB = Math.min(next, end);
        if (segB <= segA) continue;
        const v2 = k + 1 < n ? numberAt(d, k + 1) : null;
        // (The line stops at the last good value before a bad one, as spanStats has it.)
        if (linear && k + 1 < n && quality(d, k + 1) !== GAP && v2 === null) continue;
        const straight = linear && v2 !== null && next > t;
        const at = (x: number) => (straight ? v + (v2! - v) * ((x - t) / (next - t)) : v);
        // (Split where a level steps: in each piece the levels hold.)
        while (j < times.length && times[j] <= segA) j++;
        const cutsAt = [segA];
        for (let i = j; i < times.length && times[i] < segB; i++) cutsAt.push(times[i]);
        cutsAt.push(segB);
        for (let i = 0; i + 1 < cutsAt.length; i++) {
            const x0 = cutsAt[i];
            const x1 = cutsAt[i + 1];
            const held = levelsAt(levels, x0);
            const time = Math.max(0, x1 - x0 - cutIn(cuts, x0, x1));
            if (!held.length) {
                unknown += time;
                continue;
            }
            judged += time;
            if (held.some((l) => l.current)) current = true;
            const highs = held.filter((l) => l.level === 'hi' || l.level === 'hihi');
            const lows = held.filter((l) => l.level === 'lo' || l.level === 'lolo');
            const hi = highs.length ? Math.min(...highs.map((l) => l.value)) : Infinity;
            const lo = lows.length ? Math.max(...lows.map((l) => l.value)) : -Infinity;
            const y0 = at(x0);
            const y1 = at(x1);
            // The part of [x0, x1] above hi (below lo), the line straight between y0 and y1.
            const part = (above: (y: number) => boolean, limit: number) => {
                if (!Number.isFinite(limit)) return 0;
                const in0 = above(y0);
                const in1 = above(y1);
                if (in0 && in1) return x1 - x0;
                if (!in0 && !in1) return 0;
                const cross = x0 + ((limit - y0) / (y1 - y0)) * (x1 - x0);
                return in0 ? cross - x0 : x1 - cross;
            };
            // (Levels that cross, a high one under a low one, which one that follows a pen may: every value
            // is beyond one of them, and the time is counted once.)
            const len = hi < lo ? x1 - x0 : part((y) => y > hi, hi) + part((y) => y < lo, lo);
            if (len <= 0) continue;
            ms += Math.max(0, len - cutIn(cuts, x0, x1) * (len / (x1 - x0)));
            // (Each extreme of the piece named as the x-trace names its value, over every level held (a high one first, as
            // limitBreach has it where levels cross).)
            for (const y of [Math.max(y0, y1), Math.min(y0, y1)]) {
                const l = limitBreach(y, held);
                if (!l) continue;
                const rank = held.filter((x) => isHigh(x.level) === isHigh(l.level) && (isHigh(x.level) ? y > x.value : y < x.value)).length;
                if (worst === null || rank > worstRank || (rank === worstRank && order[l.level] > order[worst.level])) {
                    worst = l;
                    worstRank = rank;
                }
            }
        }
    }
    return { ms, worst: worst?.level ?? null, ...(worst?.current ? { worstCurrent: true as const } : {}), ...(current ? { current: true as const } : {}),
        unknown, judged };
}

/**
 * A time beyond limits as a cell says it: "12 min (4%), HiHi", "none"; with the time no level was known said
 * after it ("none, no level for 5 min"), and nothing at all when no level was known while the line had a value.
 */
function beyondText(b: Beyond, span: number): string {
    if (b.judged <= 0) return '';
    const unknown = b.unknown > 0 ? `, no level for ${brushLength({ start: 0, end: b.unknown })}` : '';
    if (b.ms <= 0) return `none${unknown}`;
    const share = span > 0 ? Math.round((b.ms / span) * 100) : null;
    const shareText = share === null ? '' : share === 0 ? ' (<1%)' : ` (${share}%)`;
    return `${brushLength({ start: 0, end: b.ms })}${shareText}${b.worst ? `, ${b.worstCurrent ? 'current ' : ''}${LIMIT_NAMES[b.worst]}` : ''}${unknown}`;
}

/** The median, sum, standard deviation (of a sample) and control limits (mean ± 3σ) of values. */
export function ofValues(values: number[]): Pick<NumericStats, 'median' | 'sum' | 'stddev' | 'ucl' | 'lcl'> {
    const n = values.length;
    if (!n) return { median: null, sum: null, stddev: null, ucl: null, lcl: null };
    const sorted = [...values].sort((x, y) => x - y);
    const median = n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    let sum = 0;
    for (const v of values) sum += v;
    if (n < 2) return { median, sum, stddev: null, ucl: null, lcl: null };
    const mean = sum / n;
    let squares = 0;
    for (const v of values) squares += (v - mean) * (v - mean);
    const stddev = Math.sqrt(squares / (n - 1));
    return { median, sum, stddev, ucl: mean + 3 * stddev, lcl: mean - 3 * stddev };
}

/** What the statistics of a pen are worked out from, for the note beside them. */
export function aggregatedWords(d: PenData, calculated: boolean): string {
    if (calculated) return 'calculated from aggregated data';
    const step = typicalStep(d);
    return Number.isFinite(step) && step > 0
        ? `from averages of ${spanWords(Math.max(1000, Math.round(step / 1000) * 1000))} with their min and max`
        : 'from aggregated data';
}

/**
 * The time the data held reaches over: what the last history read covered, up to now when it
 * read up to its own now (a live chart and its values since, or a range ending later than now,
 * read again every 30 seconds), else the range on screen.
 */
export function heldSpan(loaded: Loaded | null, chart: { start: number; end: number; live: boolean }, now: number): Brush {
    if (!loaded) return { start: chart.start, end: chart.live ? Math.max(now, chart.end) : chart.end };
    const from = Math.max(loaded.start, loaded.droppedBefore ?? -Infinity);
    const toNow = (loaded.live && chart.live)
        || (loaded.asOf !== undefined && loaded.end >= loaded.asOf - 1000 && chart.end > loaded.end + 1000);
    const to = Math.max(loaded.end, loaded.coveredUntil ?? -Infinity);
    return { start: from, end: toNow ? Math.max(now, to) : to };
}

/**
 * The part of a brush the data held reaches over (a second's leeway at each edge; a part beyond
 * now counts, as nothing is stored there yet), or null when none of it is held: the leeway widens a
 * brush that reaches into the data, never one wholly before or after it, nor one that only touches its
 * edge. What a read on its way covers so far (`partial`, HistoryLoader.arrivedCover) is held to its end
 * exactly, with no leeway, and a brush wholly after now is held once it reaches the time that read was made.
 */
export function heldPart(brush: Brush, held: Brush, now: number, partial?: { readAt: number }): Brush | null {
    const leeway = partial ? 0 : 1000;
    // (A brush wholly after now is held when the data reaches now, or the time its read was made: nothing is stored there yet.)
    if (brush.start >= now && held.end >= (partial ? partial.readAt : now - 1000)) return { start: brush.start, end: brush.end };
    if (brush.end <= held.start || brush.start >= held.end) return null;
    const start = brush.start >= held.start - leeway ? brush.start : held.start;
    const end = Math.min(brush.end, now) <= held.end + leeway ? brush.end : held.end;
    return end > start ? { start, end } : null;
}

/** Whether the data held covers the whole of a brush. */
export function brushHeld(brush: Brush, held: Brush, now: number): boolean {
    const part = heldPart(brush, held, now);
    return !!part && part.start === brush.start && part.end === brush.end;
}

/** Steps a brush's edges are put on: whole seconds to a quarter hour, the same in every time zone. */
const STEPS = [1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000];

/**
 * A brush as a drag from `a` to `b` puts it, `perPx` ms to a pixel: its edges on the largest whole
 * step within about three pixels (as a person reads them off the axis), never so large that the
 * brush shrinks to nothing; under a second a pixel, to the millisecond.
 */
export function snapBrush(a: number, b: number, perPx: number, within?: Brush): Brush {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const step = [...STEPS].reverse().find((s) => s <= perPx * 3 && s * 4 <= hi - lo);
    if (!step) return { start: Math.round(lo), end: Math.round(hi) };
    // (Never past the range on screen: a drag from the plot's edge starts at the range's start, the
    // data held reaching no further.)
    const start = Math.max(Math.round(lo / step) * step, within ? Math.ceil(within.start) : -Infinity);
    const end = Math.min(Math.round(hi / step) * step, within ? Math.floor(within.end) : Infinity);
    return end > start ? { start, end } : { start: Math.round(lo), end: Math.round(hi) };
}

/** The brushes with one more drawn: the oldest goes once there are MAX_BRUSHES; one drawn again exactly is not added twice. */
export function withBrush(brushes: Brush[] | undefined, brush: Brush): Brush[] {
    const list = (brushes ?? []).filter((x) => x.start !== brush.start || x.end !== brush.end);
    return [...list, brush].slice(-MAX_BRUSHES);
}

const pad = (n: number) => String(n).padStart(2, '0');

/**
 * A brush's span in words, in the short form of the trace badges: "Thu 26 Nov 08:00 to 09:30",
 * "Thu 26 Nov 23:00 to Fri 27 Nov 01:00", with seconds when an edge has them, the year only when
 * it is not the year of `ref`.
 */
export function brushWords(brush: Brush, tz: string, ref = brush.start): string {
    const a = wallTime(brush.start, tz);
    const b = wallTime(brush.end, tz);
    const secs = a.second !== 0 || b.second !== 0 || a.ms !== 0 || b.ms !== 0;
    const time = (w: typeof a) => `${pad(w.hour)}:${pad(w.minute)}${secs ? `:${pad(w.second)}` : ''}`;
    const sameDay = a.day === b.day && a.month === b.month && a.year === b.year;
    return `${formatBoxDate(brush.start, tz, ref)} ${time(a)} to ${sameDay ? '' : `${formatBoxDate(brush.end, tz, ref)} `}${time(b)}`;
}

/** A brush's length in short words: "1 h 30 min". */
export function brushLength(brush: Brush): string {
    return shortSpan(brush.end - brush.start);
}

/** How a statistic is said in the table: in the pen's format and unit; a difference with its sign. */
export function statText(v: number | null, format: string | undefined, unit: string, signed = false): string {
    if (v === null) return '';
    const text = formatValue(v, format, unit || undefined);
    // (A rise says +, so it reads apart from a value; formatValue writes a fall's - itself.)
    return signed && v > 0 && !text.startsWith('+') ? `+${text}` : text;
}

/** A pen as the brush table is handed it: its legend entry and what the chart holds of it. */
export interface BrushPen {
    id: string;
    /** Its name as the legend says it, in full. */
    name: string;
    color: string;
    unit: string;
    format?: string;
    states?: Record<string, string>;
    discrete: boolean;
    line: 'linear' | 'step';
    data?: PenData;
    /** Drawn from a read's provisional slices for now (RenderPen.preview): no statistics until its own answer. */
    loading?: boolean;
    /** Its data does not come from the history read on its way (a bound pen, one shown as bars per period): `apartHeld`. */
    apart?: boolean;
    /**
     * Its comparisons: their words ("1 week earlier"), colour and data, already on the chart's time,
     * and how far back each reads (its values reach to now plus that, as drawn).
     */
    compare?: Array<{ label: string; color: string; data: PenData; shift?: number }>;
    /** Shown as one bar per period. */
    bars: boolean;
    /** A calculated pen (its aggregated data is calculated from aggregated inputs). */
    calculated: boolean;
    /** Calculated from at least one aggregated input. */
    fromAggregated: boolean;
    /** Why the pen has no data, when it says so in the legend. */
    error?: string;
    /** Its limits as drawn (a level that follows a pen with its steps). */
    limits?: Limit[];
    /** Some level of its limits follows a pen: with none of them known here, it says so, not that it has no limits. */
    followsPens?: boolean;
}

/** The statistics a row can say, in the table's order; `name` in the column chooser. */
export const STAT_COLUMNS = [
    { key: 'min', label: 'Min', name: 'Minimum', tip: 'The lowest value in the brush' },
    { key: 'max', label: 'Max', name: 'Maximum', tip: 'The highest value in the brush' },
    { key: 'avg', label: 'Avg', name: 'Average', tip: 'The average over the brush, weighted by time' },
    { key: 'median', label: 'Median', name: 'Median', tip: 'The middle one of the values stored in the brush' },
    { key: 'stddev', label: 'Std dev', name: 'Standard deviation', tip: 'The standard deviation of the values stored in the brush (of a sample)' },
    { key: 'lcl', label: 'LCL', name: 'Lower control limit', tip: 'The mean of the values stored in the brush minus three standard deviations' },
    { key: 'ucl', label: 'UCL', name: 'Upper control limit', tip: 'The mean of the values stored in the brush plus three standard deviations' },
    { key: 'sum', label: 'Sum', name: 'Sum', tip: 'The total of the values stored in the brush' },
    { key: 'count', label: 'Count', name: 'Count', tip: 'How many values are stored in the brush, bad ones too; on a live chart each live value as it came, which may be more than the historian keeps' },
    { key: 'beyond', label: 'Beyond', name: 'Time beyond limits', tip: 'How long the line is above a Hi or HiHi or below a Lo or LoLo, against the limit at each moment, and its share of the brush' },
    { key: 'delta', label: 'Delta', name: 'Delta', tip: 'Last minus First (of a step lane: how often its state changed)' },
    { key: 'first', label: 'First', name: 'First', tip: 'The value at the brush\'s start' },
    { key: 'last', label: 'Last', name: 'Last', tip: 'The value at the brush\'s end' }
] as const satisfies ReadonlyArray<{ key: StatKey; label: string; name: string; tip: string }>;

/** The columns a table shows unless the view or the chart says otherwise. */
export const DEFAULT_STAT_COLUMNS: StatKey[] = ['min', 'max', 'avg', 'delta', 'first', 'last'];

/** The columns a table shows: the chart's pick, else the view's, else the defaults. */
export function shownColumns(chart: StatKey[] | undefined, view: StatKey[] | null): StatKey[] {
    return chart?.length ? chart : view ?? DEFAULT_STAT_COLUMNS;
}

/** A row of the brush table: a pen, or one of its comparisons under it. */
export interface BrushRow {
    id: string;
    name: string;
    color: string;
    /** The unit its numbers are in (said beside its name, not in every cell). */
    unit: string;
    /** A comparison's row, under its pen. */
    compare?: boolean;
    /** Each statistic as said, in the pen's format ('' when it has none). */
    cells: Record<StatKey, string>;
    /** Why a cell is empty where the row has numbers (a sum of aggregated data). */
    tips?: Partial<Record<StatKey, string>>;
    /** No statistics, and why ("Bars per period: hover a bar for its value"), said across the row. */
    message?: string;
    /** Worked out from aggregated data. */
    aggregated: boolean;
    /** What else to know: missing time, uncertain values. */
    flags: string[];
}

/** A brush in the table: its words and its rows. */
export interface BrushGroup {
    index: number;
    brush: Brush;
    words: string;
    length: string;
    /** The data held does not reach over it: no rows until the chart shows it. */
    outside: boolean;
    /** A view of a condition does not show it (it lies between the capsules shown): no rows. */
    hidden?: true;
    /** Only this part of it is held: the rows are of this part ("Thu 26 Nov 10:20 to 10:45"). */
    part?: string;
    rows: BrushRow[];
    /** Rows from aggregated data, said under the group: how they were made. */
    aggregated: string;
}

export interface BrushTableInput {
    brushes: Brush[];
    /** The columns shown (absent: all): the statistics of the values stored are worked out only for those. */
    columns?: StatKey[];
    pens: BrushPen[];
    held: Brush;
    /** `held` is what a read on its way covers so far, made at `readAt`: held to its end exactly (heldPart). */
    partial?: { readAt: number };
    /**
     * With `partial`: what the chart held without that read (brushStats.heldSpan of the last whole read), over which a
     * brush has the rows of the pens apart from that read (`BrushPen.apart`) and of the comparisons, read apart too,
     * where the cover does not reach as well; a pen that came in it has its own row over the cover only, one that waits
     * for it over the cover, else over this. Rows with numbers over different parts: the group says no part, and each
     * such row over less than the brush says its own.
     */
    apartHeld?: Brush;
    /**
     * The range a read on its way is of (the range on screen): a pen that waits for it says it loads over the part of a
     * brush within it, also where the data held does not reach.
     */
    asked?: Brush;
    now: number;
    tz: string;
    /** The year the chart is in: a brush in another says its year. */
    ref: number;
    /**
     * A view of a condition's capsules: a span along its axis as the real times it says and the
     * time in capsules it holds (the cuts left out). Absent: the axis is time.
     */
    real?: (b: Brush, index: number) => { brush: Brush; ms: number; hidden?: true } | null;
    /** Chain View's cuts along x, which hold no time. */
    cuts?: ReadonlyArray<{ x0: number; x1: number }>;
}

const EMPTY: Record<StatKey, string> = { min: '', max: '', avg: '', median: '', stddev: '', lcl: '', ucl: '', sum: '', count: '', beyond: '', delta: '', first: '', last: '' };

/** A count of values stored, with thousands grouped. */
function countText(n: number): string {
    return formatNumber(n, '#,##0');
}

/** What a cell left empty says, where the row has numbers. */
const TIPS = {
    sliced: 'Not from aggregated data, whose slices hide the spread within them: zoom in for the stored values',
    sum: 'Not from aggregated data: a total of averages is no total of the values. Zoom in for the stored values',
    one: 'One value stored in the brush: no spread',
    currentLevel: 'Against the tag\'s limits now: the chart reaches back further than they are known to have held',
    roughLevel: 'Near only: a level follows a pen read as aggregated data (slices\' averages). Zoom in for its stored values',
    count: 'Not from aggregated data: its slices do not say how many values each holds. Zoom in for the stored values',
    reduced: 'Changes reduced to two per slice of the chart\'s width: zoom in to count the values stored',
    partial: 'Not every value stored was read (more than the chart reads raw, or live values skipped): at least as many',
    noLimits: 'This pen has no limits',
    noLevel: 'No level was known in the brush: each follows a pen that has no value here',
    states: 'A step lane has no arithmetic: its states at the edges and how often they changed are under First, Last and Delta'
};

const VALUE_KEYS: StatKey[] = ['median', 'sum', 'stddev', 'lcl', 'ucl'];

/**
 * A pen's or comparison's row over `brush`. `within`: the words of that part of the group's brush when the rows of
 * a group cover different parts, said in a message that judges it (bad quality, nothing stored, no data).
 */
function rowOf(id: string, name: string, color: string, d: PenData | undefined, pen: BrushPen, brush: Brush, now: number,
    aggregated: boolean, compare: boolean, ofValues = true, cuts?: SpanOptions['cuts'], within?: string, beyondColumn = true): BrushRow {
    const where = within ?? 'the brush';
    const reduced = !!d?.reduced;
    const base = { id, name, color, unit: pen.discrete ? '' : pen.unit, compare, aggregated, flags: [] as string[] };
    if (pen.bars) return { ...base, cells: EMPTY, message: 'Shown as bars per period: hover a bar for its value', aggregated: false };
    // (A long range's quick line has no quality yet, and what it replaced on screen is no longer drawn, if anything: no statistics.)
    if (pen.loading && !compare) return { ...base, cells: EMPTY, message: 'Loading: its values come with their quality in a moment', aggregated: false };
    if (!d) return { ...base, cells: EMPTY, message: pen.error ?? 'Not read yet', aggregated: false };
    const s = spanStats(d, brush.start, brush.end, { linear: pen.line === 'linear' && !pen.discrete, discrete: pen.discrete, until: now, ofValues, cuts });
    if (s.span <= 0) return { ...base, cells: EMPTY, message: compare ? 'No earlier values here yet' : 'Not yet: the brush starts after now',
        aggregated: false };
    const flags: string[] = [];
    const part = (ms: number) => (ms >= s.span - 1 ? 'all of it' : brushLength({ start: 0, end: ms }));
    if (s.missing > 0) {
        flags.push(s.bad && s.gap ? `no good value for ${part(s.missing)}` : s.bad ? `bad quality for ${part(s.missing)}`
            : s.gap ? `nothing stored for ${part(s.missing)}` : `no data for ${part(s.missing)}`);
    }
    if (s.uncertain) flags.push('includes uncertain values');
    // (Raw values cut short, live values skipped, or changes reduced (a calculation over a lane so held): the rows
    // held are at least as many as stored.)
    const partial = !!d.truncated || !!d.overrun || !!d.reduced;
    const counted = (n: number) => `${partial ? 'at least ' : ''}${countText(n)}`;
    // (Values stored there, all of bad quality: how many, as the Count column says of raw values.)
    const stored = s.points > 0 && d.mode !== 'agg' && !aggregated && !reduced
        ? ` (${counted(s.points)} ${s.points === 1 ? 'value' : 'values'} stored)` : '';
    if (s.kind === 'states') {
        const say = (v: Value) => (v === null ? '' : formatValue(v, pen.format, undefined, pen.states));
        if (s.first === null && s.last === null) return { ...base, cells: EMPTY, message: s.bad ? `Bad quality${within ? ` in ${within}` : ''}${stored}` : `No data in ${where}${stored}`, flags: [] };
        // (Changes reduced to two per slice of the chart's width: at least as many as counted.)
        const changes = s.changes === 1 ? '1 change' : `${s.changes} changes`;
        const tips: Partial<Record<StatKey, string>> = {};
        for (const k of ['min', 'max', 'avg', 'beyond', ...VALUE_KEYS] as StatKey[]) tips[k] = TIPS.states;
        // (Aggregated slices say no count of what each holds, as on a line: none, with why.)
        const sliced = d.mode === 'agg' || aggregated;
        if (reduced) tips.count = TIPS.reduced;
        else if (sliced) tips.count = TIPS.count;
        else if (partial) tips.count = TIPS.partial;
        return { ...base, cells: { ...EMPTY, first: say(s.first), last: say(s.last), count: reduced || sliced ? '' : counted(s.points),
            delta: reduced && s.changes > 0 ? `at least ${changes}` : changes }, tips, flags };
    }
    if (s.min === null && s.avg === null && s.first === null) {
        return { ...base, cells: EMPTY, message: s.bad && !s.gap ? `Bad quality in ${within ? `all of ${within}` : 'the whole brush'}${stored}`
            : s.gap && !s.bad ? `Nothing stored in ${where}` : `No data in ${where}${stored}`, flags: [] };
    }
    const t = (v: number | null, signed = false) => statText(v, pen.format, '', signed);
    // (Of slices' averages, a sum is no sum of the values stored, and their spread hides the spread
    // within each slice, so far too small a standard deviation and limits inside the band: said
    // only of raw values. Their median is near the values' and says so with the row's ≈.)
    const sliced = d.mode === 'agg' || (aggregated && !reduced);
    const tips: Partial<Record<StatKey, string>> = {};
    if (sliced) {
        tips.count = TIPS.count;
        if (s.sum !== null) tips.sum = TIPS.sum;
        if (s.median !== null) tips.stddev = tips.lcl = tips.ucl = TIPS.sliced;
    } else if (s.median !== null && s.stddev === null) {
        tips.stddev = tips.lcl = tips.ucl = TIPS.one;
    }
    if (!sliced && partial) tips.count = TIPS.partial;
    // (Against the limits as they were at each moment, along the line as drawn: of aggregated data
    // its slices' averages, the row's ≈ saying so.)
    const over = beyondColumn && pen.limits?.length && !compare
        ? beyondTime(d, brush.start, Math.min(brush.end, now), pen.limits, pen.line === 'linear', cuts) : null;
    if (beyondColumn && !over) tips.beyond = compare ? 'Limits are the pen\'s own, not its earlier period\'s' : pen.followsPens ? TIPS.noLevel : TIPS.noLimits;
    else if (over && over.judged <= 0) tips.beyond = TIPS.noLevel;
    // (A level that follows a pen read aggregated: near only, whatever this pen's data is, and said so in the cell.)
    const roughLevel = !!over && over.judged > 0 && !!pen.limits?.some((l) => l.rough);
    if (roughLevel) tips.beyond = TIPS.roughLevel;
    // (The tag's setpoints now, over a range reaching further back: as the plot and the x-trace, it says so.)
    else if (over && over.judged > 0 && over.current) tips.beyond = TIPS.currentLevel;
    return { ...base, cells: { min: t(s.min), max: t(s.max), avg: t(s.avg), median: t(s.median),
        stddev: sliced ? '' : t(s.stddev), lcl: sliced ? '' : t(s.lcl), ucl: sliced ? '' : t(s.ucl), sum: sliced ? '' : t(s.sum),
        count: sliced ? '' : counted(s.points), beyond: over && over.judged > 0 ? `${roughLevel ? '≈ ' : ''}${beyondText(over, s.span)}` : '',
        delta: t(s.delta, true), first: t(s.first), last: t(s.last) }, ...(Object.keys(tips).length ? { tips } : {}), flags };
}

/**
 * The brush table: a group per brush in the order drawn, numbered from 1, with a row per pen (in
 * the legend's order and words) and a row under it per comparison. A brush the data held does
 * not reach over has no rows (outside). A step lane says its states at the edges and its changes;
 * a pen shown as bars per period says why it has no statistics.
 */
export function brushGroups(input: BrushTableInput): BrushGroup[] {
    const { brushes, pens, held, now, tz, ref } = input;
    const ofValues = !input.columns || input.columns.some((k) => VALUE_KEYS.includes(k));
    const beyond = !input.columns || input.columns.includes('beyond');
    const how = (d: PenData, pen: BrushPen) => (d.reduced ? 'changes reduced to two per slice of the chart\'s width'
        : pen.fromAggregated && d.mode !== 'agg' ? 'calculated from aggregated data' : aggregatedWords(d, pen.calculated));
    return brushes.map((brush, index) => {
        const r = input.real?.(brush, index);
        // (One the view does not show: said by its own times, without rows.)
        const covered = r?.hidden ? null : heldPart(brush, held, now, input.partial);
        // (While a read is on its way, the pens apart from it and the comparisons, read apart, over what the chart held
        // without it; the pens that came over its cover so far, those that wait over either.)
        const apartPart = r?.hidden ? null : input.partial && input.apartHeld ? heldPart(brush, input.apartHeld, now) : covered;
        const labelPart = covered ?? apartPart;
        const asked = input.asked;
        const askedPart = !r?.hidden && asked && brush.end > asked.start && brush.start < asked.end
            ? { start: Math.max(brush.start, asked.start), end: Math.min(brush.end, asked.end) } : null;
        // (Each row's part first: whether the rows that judge their part cover different ones decides how each says it.)
        const made: Array<{ make: (within?: string) => BrushRow; part: Brush; judges: boolean }> = [];
        const agg = new Set<string>();
        // (Pens that wait for a read that does not reach the brush: no row, nor their comparisons' rows under none.)
        let away = 0;
        for (const pen of pens) {
            if (!pen.apart && pen.loading && asked && !askedPart) {
                away++;
                continue;
            }
            // (A pen that waits for the read on its way: over what that read asks, which its answer replaces the data
            // held with, not over what the chart held before it.)
            const ownPart = pen.apart ? apartPart : pen.loading ? (asked ? askedPart : labelPart) : covered;
            const d = pen.data;
            const aggregated = !pen.bars && (d?.mode === 'agg' || !!d?.reduced || pen.fromAggregated);
            if (ownPart) {
                // (A pen whose row waits for its read says nothing of how its values were read.)
                if (aggregated && d && !pen.loading) agg.add(how(d, pen));
                made.push({ make: (w) => rowOf(pen.id, pen.name, pen.color, d, pen, ownPart, now, aggregated, false, ofValues, input.cuts, w, beyond),
                    part: ownPart, judges: !!d && !pen.bars && !pen.loading });
            }
            if (!apartPart) continue;
            (pen.compare ?? []).forEach((c, k) => {
                const ca = !pen.bars && (c.data.mode === 'agg' || !!c.data.reduced);
                if (ca) agg.add(how(c.data, { ...pen, calculated: false, fromAggregated: false }));
                // (An earlier period's values are drawn up to now plus how far back it reads.)
                made.push({ make: (w) => rowOf(`${pen.id}:${k}`, c.label, c.color, c.data, pen, apartPart, now + Math.max(0, c.shift ?? 0), ca, true, ofValues, undefined, w, beyond),
                    part: apartPart, judges: !pen.bars });
            });
        }
        // (Rows that judge different parts of the brush, while a read is on its way: no part said of the group, each such
        // row over less than the brush saying its own, in its flags or its message.)
        const same = (x: Brush, y: Brush) => x.start === y.start && x.end === y.end;
        const judging = made.filter((m) => m.judges);
        const mixed = judging.some((m) => !same(m.part, judging[0].part));
        const words = (x: Brush) => { const rx = input.real ? input.real(x, index) : null; return brushWords(rx?.brush ?? x, tz, ref); };
        const rows = made.map(({ make, part, judges }) => {
            if (!mixed || !judges || same(part, brush)) return make();
            const row = make(words(part));
            return row.message ? row : { ...row, flags: [...row.flags, `over ${words(part)}`] };
        });
        // (No row that judges its part (rows only of pens that load, say): the part their rows share, or none said when
        // they cover different ones.)
        const others = made.length && made.every((m) => same(m.part, made[0].part)) ? made[0].part : made.length ? brush : null;
        const groupPart = mixed ? brush : judging[0]?.part ?? others ?? labelPart;
        // (Beyond the cover with no row to give, or every row left out for a read that does not reach the brush: outside,
        // as it is once the read is whole.)
        const shown = rows.length || (covered && !away) ? groupPart : null;
        const whole = !!shown && same(shown, brush);
        const rp = shown && input.real ? input.real(shown, index) : null;
        return { index, brush, words: brushWords(r?.brush ?? brush, tz, ref), length: r ? shortSpan(r.ms) : brushLength(brush), outside: !shown, rows, ...(r?.hidden ? { hidden: true as const } : {}),
            ...(shown && !whole ? { part: brushWords(rp?.brush ?? shown, tz, ref) } : {}), aggregated: [...agg].join('; ') };
    });
}
