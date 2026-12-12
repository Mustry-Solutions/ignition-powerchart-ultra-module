/**
 * Readings: a pen's value at a time, as the x-trace boxes and the phone's readout both say it.
 * One model for both: where a value comes from (a stored value, read off the line between two, a
 * bucket's average, a live value), its quality, a gap, a value held from before, a bar's period,
 * a limit it is beyond, and each comparison's value at the same time. Pure: the chart hands in
 * what it knows beyond the pen (the range, the time zone, what has been read) as a ReadingContext.
 */
import { Axis, AxisLayout } from './axes';
import { BARS_INCOMPLETE, BARS_QUALITY_MIXED, barCut, barCutWords, barFlagsAt, barIndexAt, barPeriodWords, barTraceWord, capTraceY } from './bars';
import { comparedAt, CompareCurve, curveColor, compareDash, compareTraceTag, compareValueText } from './compare';
import { STATE_PALETTE, stateColor } from './discrete';
import { formatBoxTime, formatLong, formatShort, formatValue, shortDateParts } from './format';
import { Geometry, xOf, yOf } from './layout';
import { themedCss } from './ink';
import { breachWords, levelsAt, Limit, LIMIT_CSS, LIMIT_NAMES, limitBreach, periodLevels } from './limits';
import { marksPerPx, Marks, storedOnly } from './marks';
import { RenderPen } from './options';
import { BAD, GAP, indexAtOrBefore, PenData, readTo, Sample, sampleAt, typicalStep, Value, windowOf } from './series';
import { BarSpec } from './state';
import { spanWords } from './timeRange';
import { boxLines, layoutLabels, TRACE_BOX_H, TRACE_BOX_H2 } from './traceLayout';

/** What the chart knows of a pen beyond what it draws. */
export interface ReadingPen {
    /** Its rows come from a binding (lab samples, SQL rows): they may hold planned values, read on. */
    bound: boolean;
    /** Shown as one bar per period: its setting. */
    bars?: BarSpec;
    /** Its unit, as the chart names it. */
    unit: string;
    /**
     * Whether its reading waits for the history read on its way (unset: unless bound): not a pen shown as bars per
     * period, which that read does not bring.
     */
    waits?: boolean;
}

/** What a reading depends on beyond the pen: handed in by the chart. */
export interface ReadingContext {
    tz: string;
    chart: { start: number; end: number; live: boolean };
    now: number;
    /** When the history on screen was read: a range that is not live has no reading after it. */
    readAsOf?: number;
    /** The end of the last history read that completed: points after it came in live. */
    lastReadEnd: number;
    /** Milliseconds per pixel of the plot. */
    perPx: number;
    /** A view of a condition's capsules: the real time of a place along its x (absent: x is time). */
    timeOf?: (x: number) => number | null;
    /** Whether live values come in, when the chart drawn says otherwise (a view's, whose x is no time). */
    liveData?: boolean;
    /** A history read for the range is on its way and the data at hand does not cover it. */
    pending: boolean;
    /**
     * The end of the read on its way when the pen's answer of it came (undefined: none came): its data is a
     * reading of the range, its averages up to that end (see readEndFor).
     */
    arrived?: (id: string) => number | undefined;
    pen(id: string): ReadingPen | undefined;
}

const markCache = new WeakMap<PenData, { key: string; m: Marks }>();

/** The marks a points or centred-bar pen is drawn with (marks.spacedMarks, as options.ts draws them), kept per data and range. */
function marksOf(d: PenData, start: number, end: number, until: number, perPx: number): Marks {
    const key = `${start}|${end}|${until}|${perPx}`;
    const kept = markCache.get(d);
    if (kept?.key === key) return kept.m;
    const m = marksPerPx(...storedOnly(d), start, end, until, perPx);
    markCache.set(d, { key, m });
    return m;
}

/**
 * The mark drawn nearest t (a point, or a centred bar, which may average several stored values), when it is within
 * its spacing (6 px at least) and no gap or bad value lies between it and t: what a points or centred-bar pen reads
 * there, with how many values it averages and the worst quality of those (uncertain or good). None: the pen reads
 * as a line read at its stored values would (held, a gap, bad quality).
 */
function markNear(d: PenData, t: number, ctx: ReadingContext, until: number): { t: number; v: number; n: number; q: number } | null {
    const m = marksOf(d, ctx.chart.start, ctx.chart.end, until, ctx.perPx);
    if (!m.data.length) return null;
    let lo = 0;
    let hi = m.data.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (m.data[mid][0] < t) lo = mid + 1;
        else hi = mid;
    }
    const i = lo > 0 && Math.abs(m.data[lo - 1][0] - t) <= Math.abs(m.data[lo][0] - t) ? lo - 1 : lo;
    const [mt, v] = m.data[i];
    if (Math.abs(mt - t) > Math.max(m.step, 6 * ctx.perPx)) return null;
    // (Not past what the pen is known to: a mark is never read for a time after it.)
    if (t > until) return null;
    const from = Math.min(mt, t);
    const to = Math.max(mt, t);
    const bad = (k: number) => d.v[k] === null || d.q?.[k] === GAP || d.q?.[k] === BAD;
    // (A bad value or a gap between them, or holding at the pointer itself, is said as it is: never a mark beside it.
    // Before a later mark, the row that holds at the pointer is the one at or before it.)
    const atPointer = indexAtOrBefore(d.t, t);
    if (t < mt && atPointer >= 0 && bad(atPointer)) return null;
    for (let k = Math.max(0, indexAtOrBefore(d.t, from)); k < d.t.length && d.t[k] <= to; k++) {
        if (d.t[k] !== mt && d.t[k] >= from && bad(k)) return null;
    }
    // (The stored values it averages: those of its slot, as marksPerPx groups them, never one past what the pen is known to.)
    const slotEnd = (Math.floor(mt / m.step) + 1) * m.step;
    const last = Math.min(until, ctx.chart.end);
    let q = 0;
    for (let k = Math.max(0, indexAtOrBefore(d.t, mt)); k < d.t.length && d.t[k] < slotEnd && d.t[k] <= last; k++) {
        if (d.t[k] >= mt && typeof d.v[k] === 'number' && d.q?.[k] === 1) q = 1;
    }
    return { t: mt, v, n: m.counts[i] ?? 1, q };
}

/** A pen's reading at a time, as the trace boxes and the phone readout say it. */
export interface Reading {
    s: Sample | null;
    text: string;
    muted: boolean;
    held: boolean;
    /** Before the value: what it is (a bar: "sum of 08:00 to 09:00"). */
    word?: string;
    /**
     * What a phone's readout says on a line under the value, as touch has no tooltip: a bar's
     * aggregation, period and whether the period reaches beyond the view.
     */
    detail?: string;
    note: string;
    color: string;
    y?: number;
    /** Beyond a limit: its mark (▲ above, ▼ below), level name, colour and the words for a tooltip. */
    limit?: { mark: string; name: string; color: string; words: string };
}

/** What is known about a reading, in one bracket: " (uncertain, interpolated)". */
export function marks(list: Array<string | false | null | undefined>): string {
    const m = list.filter((x): x is string => !!x);
    return m.length ? ` (${m.join(', ')})` : '';
}

/** A sample's time beside a reading at `at`: the time, with the date when it is another day. */
export function sampleWhen(sample0: number, at0: number, ctx: Pick<ReadingContext, 'tz' | 'chart' | 'timeOf'>): string {
    // (In a view, its places along x as their real times.)
    const sample = realTime(sample0, ctx);
    const at = realTime(at0, ctx);
    const day = (x: number) => formatShort(x, ctx.tz, 'date').slice(0, -9);
    // (Another day in the short form every box says a time in: "Thu 26 Nov 21:46:36".)
    return day(sample) === day(at) ? formatShort(sample, ctx.tz, 'none') : formatBoxTime(sample, ctx.tz, ctx.chart.start, true);
}

/** A place along a view's x as its real time (`ctx.timeOf`); on a chart of time, the time itself. */
export function realTime(x: number, ctx: Pick<ReadingContext, 'timeOf'>): number {
    return ctx.timeOf ? ctx.timeOf(x) ?? x : x;
}

/** A reading from aggregated history (between two averages too), not from the live values after it. */
export function fromAverages(d: PenData | undefined, s: Sample, lastReadEnd: number): boolean {
    return !!d && d.mode === 'agg' && (s.between ? s.between[1] : s.t) <= lastReadEnd;
}

/** How a pen is said, for gapText. */
export interface PenLook {
    discrete: boolean;
    line?: 'linear' | 'step';
    format: string;
    unit: string;
    states?: Record<string, string>;
}

/**
 * What a pen with no sample in the range shows (`i`: the index of its first point after the range
 * starts): the earlier value it holds (a step line, or nothing after it), the line between the
 * samples on either side, or a bad earlier value.
 */
export function gapText(d: PenData, i: number, look: PenLook, tz: string): string {
    const at = (k: number) => formatShort(d.t[k], tz, 'date').slice(0, -3);
    // (A step lane's value by its state's name, as the lane, the legend and the trace say it.)
    const val = (k: number) => formatValue(d.v[k] as Value, look.format, look.discrete ? undefined : look.unit, look.states);
    const gap = (k: number) => !!d.q && d.q[k] === GAP;
    const bad = (k: number) => !gap(k) && (d.v[k] === null || (d.q ? d.q[k] === BAD : false));
    if (gap(i - 1)) return i >= 2 ? `nothing stored since ${at(i - 2)}` : 'nothing stored';
    if (bad(i - 1)) return `the last earlier value (${at(i - 1)}) is bad quality`;
    const linear = (look.line ?? 'linear') === 'linear' && !look.discrete;
    if (linear && i < d.t.length && !bad(i) && !gap(i)) return `the line runs from ${val(i - 1)} at ${at(i - 1)} to ${val(i)} at ${at(i)}`;
    return `holds ${val(i - 1)} from ${at(i - 1)}`;
}

/** "Bad quality since <time>": from the first bad point of the run the reading is in. */
export function badText(d: PenData | undefined, s: Sample, at: number, word: string, ctx: Pick<ReadingContext, 'tz' | 'chart' | 'timeOf'>): string {
    if (!d) return word;
    const bad = (k: number) => d.v[k] === null || (d.q ? d.q[k] === BAD : false);
    let [i] = windowOf(d.t, s.t, s.t + 1);
    if (i >= d.t.length || !bad(i)) return word;
    while (i > 0 && bad(i - 1)) i--;
    return d.t[i] < at ? `${word} since ${sampleWhen(d.t[i], at, ctx)}` : word;
}

/** A reading in a gap: "nothing stored since <the last value before it>". */
export function storedGapText(d: PenData | undefined, s: Sample, at: number, ctx: Pick<ReadingContext, 'tz' | 'chart' | 'timeOf'>): string {
    if (!d) return 'nothing stored';
    const i = indexAtOrBefore(d.t, s.t);
    // (The last stored value before the gap point, which is held for a while after it.)
    let k = i - 1;
    while (k >= 0 && d.q && d.q[k] === GAP) k--;
    return k >= 0 ? `nothing stored since ${sampleWhen(d.t[k], at, ctx)}` : 'nothing stored';
}

/** A pen's value at a time (see readAt). */
export interface ReadAt {
    s: Sample | null;
    held: boolean;
    estimated: boolean;
    stored: number | null;
    future?: boolean;
    heldSince?: number;
    /** A points or centred-bar pen's mark that averages more than one stored value: how many, from `stored`. */
    averaged?: number;
}

/**
 * A pen's value at a time, the one reading the trace and the legend both show. Between stored
 * points far apart on screen (lab samples hours apart) a value read off the line is an
 * estimate: within 6 px of a stored point it is that point, further away it is "interpolated".
 * A pen with no sample in the whole range shows the earlier value it holds ("held").
 */
export function readAt(p: RenderPen, t: number, ctx: ReadingContext, snap = true): ReadAt {
    if (!p.data) return { s: null, held: false, estimated: false, stored: null };
    const { chart, perPx } = ctx;
    const bound = !!ctx.pen(p.id)?.bound;
    // Later than now, or than the read of a range that is not live: nothing has been read
    // there yet, and the last value is no reading of that time. (Bound pens may hold planned
    // values: they read on.)
    // (A pen read since the chart's last whole read, as its line is drawn: series.readTo. Not in a view, whose
    // x is no clock time, as options.heldTo.)
    const readUntil = chart.live || ctx.timeOf ? ctx.now : Math.min(ctx.now, readTo(p.data, ctx.readAsOf) ?? ctx.now);
    if (t > readUntil + 1000 && !bound) {
        return { s: null, held: false, estimated: false, stored: null, future: true };
    }
    // (Points and bars centred on their points draw the stored points only, at one spacing (marks.spacedMarks): the
    // reading is the mark under the pointer, said with its time, never a value read off a line between them; its
    // limits at its own time. Away from every mark it reads as held at its stored values, never interpolated.)
    const marks = !p.discrete && !p.data.ends && (p.style === 'points' || p.style === 'bar');
    if (marks) {
        // (Not past what the pen is known to, as its marks are drawn: a binding's cover, `heldUntil`.)
        const k = markNear(p.data, t, ctx, Math.min(readUntil, p.data.heldUntil ?? Infinity));
        if (k) return { s: { t: k.t, v: k.v, q: k.q, interpolated: false }, held: false, estimated: false, stored: k.t, ...(k.n > 1 ? { averaged: k.n } : {}) };
    }
    let s = sampleAt(p.data, t, p.line === 'linear' && !p.discrete && !marks);
    let estimated = false;
    // The stored point a sparse pen's value was read from, when the trace snapped to it.
    let stored: number | null = null;
    if (s?.interpolated && s.between) {
        const [a, b] = s.between;
        // (Only a gap well beyond the pen's usual spacing: a tag logged every minute and seen
        // zoomed in is not an estimate worth a mark. A bound pen (lab samples, SQL rows) is a
        // set of separate readings: any long stretch is an estimate.)
        // (A tag's history mixes rates (a deadband, a backfill once a minute next to live values
        // every second): only a gap of a quarter of an hour or more is worth a mark there.)
        const sparse = b - a > 12 * perPx && (bound || (b - a > 3 * typicalStep(p.data) && b - a >= 15 * 60_000));
        // (Only an earlier point: a sample taken after the time pointed at is no reading of it.)
        const near = a;
        // Near a stored point the trace reads that point, if it lies in the range on screen
        // (a sample after the range's end is not a reading of this range).
        if (snap && Math.abs(t - near) <= 6 * perPx && near >= chart.start && near <= chart.end) {
            s = sampleAt(p.data, near, false);
            if (sparse) stored = near;
        } else {
            estimated = sparse;
        }
    }
    const w = windowOf(p.data.t, chart.start, chart.end);
    // (A step lane keeps its state by nature: "held" is said of line pens only.)
    const held = !p.discrete && s !== null && s.v !== null && !s.interpolated && s.t < chart.start && w[0] === w[1];
    // A line pen past its last stored point by more than its usual spacing: the value is held
    // from that point, which is said with its time. (A step lane holds by nature.)
    let heldSince: number | undefined;
    if (!held && !p.discrete && s !== null && s.v !== null && !s.interpolated && s.t < t) {
        // (A bound pen past its last row carries that row forward from the first instant: a lab
        // value two hours old is no reading of now.)
        const last = p.data.t[p.data.t.length - 1] === s.t;
        if (bound ? last && t - s.t > perPx : t - s.t > Math.max(3 * typicalStep(p.data), 4 * perPx, 15 * 60_000)) heldSince = s.t;
    }
    return { s, held, estimated, stored, heldSince };
}

/**
 * Where a reading comes from, for a trace box's tooltip: a stored value at its time, a value read
 * off the line between two, a bucket's average, a live value.
 */
export function sampleNote(p: RenderPen, t: number, ctx: ReadingContext): string {
    if (!p.data) return '';
    const r = readAt(p, t, ctx);
    if (r.future) return 'No reading yet at this time';
    if (!r.s) return '';
    // What a point on the line is, point by point: a live value (after the last history read,
    // whatever came before), a bucket's average (aggregated data) or a stored value.
    const agg = p.data.mode === 'agg';
    // (An aggregated point is the average of a span, said with the span's length.)
    const bucket = agg ? spanWords(Math.round(typicalStep(p.data) / 1000) * 1000) : '';
    // (In a view, a place along x said as its real time; a row a view only draws, held in from before a
    // capsule or on to its end, is no value stored there.)
    const real = (x: number) => realTime(x, ctx);
    const at = (x: number) => formatLong(real(x), ctx.tz);
    const readEnd = readEndFor(p, ctx);
    const what = (x: number, many: boolean) => real(x) > readEnd && (ctx.liveData ?? ctx.chart.live)
        ? (agg ? (many ? 'averages of live values' : 'the average of the live values up to') : many ? 'live values' : 'a live value')
        : agg ? (many ? `averages of ${bucket} spans` : `the average of the ${bucket} up to`) : (many ? 'stored values' : 'a stored value');
    const drawn = (x: number) => !!p.data!.drawnOnly?.includes(x);
    if (r.s.interpolated && r.s.between && drawn(r.s.between[0]) && !drawn(r.s.between[1])) {
        return `Read off the line from the value before the capsule to ${what(r.s.between[1], false)} at ${at(r.s.between[1])}`;
    }
    if (r.s.interpolated && r.s.between ? drawn(r.s.between[1]) : drawn(r.s.t)) {
        return 'The value before, held through the capsule';
    }
    if (r.s.interpolated && r.s.between && what(r.s.between[0], true) !== what(r.s.between[1], true)) {
        return `Read off the line between ${what(r.s.between[0], false)} at ${at(r.s.between[0])} and ${what(r.s.between[1], false)} at ${at(r.s.between[1])}`;
    }
    if (r.s.interpolated && r.s.between) {
        return `Read off the line between ${what(r.s.between[1], true)} at ${at(r.s.between[0])} and ${at(r.s.between[1])}`;
    }
    // (A mark that averages several stored values, as the trace says: their average, never "a stored value".)
    if (r.averaged) return `The average of ${r.averaged} ${what(r.s.t, true)} from ${at(r.s.t)}, drawn as one mark`;
    const v = what(r.s.t, false);
    return `${v[0].toUpperCase()}${v.slice(1)}${v.endsWith('up to') ? '' : ' at'} ${at(r.s.t)}`;
}

/** The bar of a pen shown as one bar per period that holds a time ("no data" where none does). */
export function barAt(p: RenderPen, t: number, ctx: ReadingContext): Reading {
    const d = p.data!;
    const ends = d.ends!;
    const k = barIndexAt(d, t);
    const info = ctx.pen(p.id);
    // (The gateway says "average", "minimum" ...; the box says it short: avg, min, max.)
    const spec = info?.bars;
    const what = spec?.value ?? ({ average: 'avg', mean: 'avg', minimum: 'min', maximum: 'max' } as Record<string, string>)[d.barValue ?? 'avg'] ?? d.barValue ?? 'avg';
    if (k < 0) return { s: null, text: 'no data', muted: true, held: false, note: 'No bar at this time', color: p.color };
    const v = d.v[k];
    const { chart, now } = ctx;
    // The period that holds now is still filling: "so far".
    const cut = barCut(d.t[k], ends[k], chart.start, chart.end, now, chart.live);
    const partial = cut.running;
    // The same words for every bar's period ("27 Nov 05:00 to 06:00", "27 Nov 23:00 to now").
    const period = barPeriodWords(d.t[k], ends[k], now, ctx.tz, chart.start);
    // The box says what the bar is and its period ("sum of 27 Nov 08:00 to 09:00"); whether
    // its period reaches beyond the view is said in its tooltip (the bar fades out to that edge).
    const lead = spec ? barTraceWord(spec.value, info?.unit ?? '') : `${what} of`;
    const word = `${lead} ${period}`;
    const names: Record<string, string> = { sum: 'Sum', avg: 'Average', median: 'Median', min: 'Minimum', max: 'Maximum', count: 'Count' };
    const beyond = barCutWords(cut);
    const detail = `${word}${beyond ? `, ${beyond}` : ''}`;
    const note = `${names[what] ?? what} of ${period}${partial ? ', so far: the period has not ended yet' : ''}`
        + `${beyond ? `\nThe period ${beyond}: its value includes values outside it.` : ''}`
        // (Of this bar's period only: bars a refresh read whole beside older aggregates say nothing.)
        + `${barFlagsAt(d, k).qualityMixed ? `\n${BARS_QUALITY_MIXED}` : ''}`;
    const value = typeof v === 'number' ? formatValue(v, what === 'count' ? '' : p.format, p.unit || undefined) : v === null ? 'bad quality' : String(v);
    const text = value + marks([partial && 'so far']);
    return { s: { t: d.t[k], v, q: 192, interpolated: false }, text, muted: v === null || partial, held: false, word, detail, note,
        color: p.color };
}

/**
 * Whether a pen's values at hand are not a reading yet: a read for the range on screen still on its
 * way and the pen's answer of it not come (`ReadingContext.arrived`), or slices drawn while their quality is read (`RenderPen.preview`), which may yet be bad.
 */
function pendingFor(p: RenderPen, ctx: ReadingContext): boolean {
    const pen = ctx.pen(p.id);
    return ((ctx.pending && ctx.arrived?.(p.id) === undefined && (pen?.waits ?? true)) || !!p.preview) && !pen?.bound;
}

/** Where a pen's history read ends, its points after it live values: its own read's while the others still load. */
function readEndFor(p: RenderPen, ctx: ReadingContext): number {
    return ctx.arrived?.(p.id) ?? ctx.lastReadEnd;
}

/** A pen's reading at a time, without the limit it may be beyond (see reading). */
export function readingOf(p: RenderPen, t: number, ctx: ReadingContext): Reading {
    // Bars per period: the bar under the time, said with what it is ("sum") and its period.
    if (p.data?.ends) return barAt(p, t, ctx);
    // (Slices still read for their quality drawn in its data's place: no value at all, so nothing is placed or said by it.)
    if (p.preview) return { s: null, text: 'loading…', muted: true, held: false, note: '', color: p.color };
    const { s, held: held0, estimated: est0, stored, future, heldSince, averaged } = readAt(p, t, ctx);
    const pending = pendingFor(p, ctx);
    // (A point read from aggregated data is a bucket's average, and says so.)
    // (In a view, the sample's real time against the read's end.)
    const average = !pending && !!s && s.v !== null && fromAverages(p.data, s.between ? { ...s, between: [realTime(s.between[0], ctx), realTime(s.between[1], ctx)] }
        : { ...s, t: realTime(s.t, ctx) }, readEndFor(p, ctx));
    const held = held0 && !pending;
    const estimated = est0 && !pending;
    const valueText = pending ? 'loading…' : future ? 'no reading yet' : s === null ? 'no data'
        : s.q === GAP ? storedGapText(p.data, s, t, ctx)
        : s.v === null ? badText(p.data, s, t, 'bad quality', ctx)
        : formatValue(s.v, p.format, p.discrete ? undefined : p.unit, p.states);
    // (A sparse pen read from a stored point near the trace: that point's own time.)
    const quality = marks([!pending && s && s.q === 1 && 'uncertain', held && s && `held from ${sampleWhen(s.t, t, ctx)}`, estimated && 'interpolated',
        average && p.data && `avg of ${spanWords(Math.round(typicalStep(p.data) / 1000) * 1000)}`,
        stored !== null && !pending && (averaged
            ? `avg of ${averaged} values from ${formatShort(realTime(stored, ctx), ctx.tz, 'none').slice(0, 5)}`
            : `stored ${formatShort(realTime(stored, ctx), ctx.tz, 'none').slice(0, 5)}`),
        heldSince !== undefined && !pending && `held from ${sampleWhen(heldSince, t, ctx)}`]);
    const color = p.discrete && s && s.v !== null ? themedCss(stateColor(s.v, p.states, STATE_PALETTE, p.stateColors)) : p.color;
    return { s, text: valueText + quality, muted: s === null || s.v === null || held, held, note: pending ? '' : sampleNote(p, t, ctx), color };
}

/** A bar's or a point's levels: at its own time, for a bar per period as its colour has them (periodLevels). */
function ownLevels(p: RenderPen, levels: Limit[], at: number): Limit[] {
    const d = p.data;
    if (!d?.ends) return levelsAt(levels, at);
    const i = indexAtOrBefore(d.t, at);
    return i >= 0 && d.t[i] === at ? periodLevels(levels, at, d.ends[i] ?? at) : levelsAt(levels, at);
}

/** A pen's reading at a time, as the trace boxes and the phone readout say it. */
export function reading(p: RenderPen, t: number, ctx: ReadingContext): Reading {
    const r = readingOf(p, t, ctx);
    // Beyond a limit: a small mark after the value ("▲ Hi"), in the box's tooltip with the limit.
    const v = r.s?.v;
    // (A bar per period is its period's value whatever else is read: any other reading waits, a points pen's too.
    // Against the limits as they were at that moment: a level that follows a pen steps with it; a bar's or a point's at
    // its own time, the start of its period or its mark's, as it is coloured: barSeries, options.)
    const period = !!p.data?.ends;
    const own = period || p.style === 'bar' || p.style === 'points';
    const over = typeof v === 'number' && p.limits && !p.discrete && (period || !pendingFor(p, ctx))
        ? limitBreach(v, own ? ownLevels(p, p.limits.levels, r.s?.t ?? t) : levelsAt(p.limits.levels, t)) : null;
    if (!over) return r;
    const high = over.level === 'hi' || over.level === 'hihi';
    // (A tag's setpoint now, on a range in the past: "▲ current Hi", "above current Hi 82.0 %".)
    const words = breachWords(over, formatValue(over.value, p.format, p.unit));
    return { ...r, limit: { mark: high ? '▲' : '▼', name: `${over.current ? 'current ' : ''}${LIMIT_NAMES[over.level]}`,
        color: LIMIT_CSS[over.level], words } };
}

// ----- comparisons -----

/**
 * A comparison's sample at a time: of a bar pen, the earlier period's bar that holds it (its value
 * at the bar's start); else its value there.
 */
export function compareSample(p: RenderPen, cv: CompareCurve, t: number): Sample | null {
    if (!cv.data.ends) return sampleAt(cv.data, t, p.line === 'linear' && !p.discrete);
    const k = barIndexAt(cv.data, t);
    return k < 0 ? null : { t: cv.data.t[k], v: cv.data.v[k], q: cv.data.q?.[k] ?? 0, interpolated: false };
}

/**
 * A comparison in a box's tooltip: as the legend says it, and the time of the value shown ("1 week
 * earlier, 20 Nov 18:15"); of bars, the earlier bar's period ("1 week earlier, 20 Nov 08:00 to 09:00").
 */
export function compareTitle(cv: CompareCurve, t: number, ctx: Pick<ReadingContext, 'tz' | 'chart' | 'timeOf'>): string {
    const k = cv.data.ends && cv.shift !== undefined ? barIndexAt(cv.data, t) : -1;
    if (k >= 0) {
        const shift = cv.shift!;
        return `${cv.label}, ${barPeriodWords(cv.data.t[k] - shift, cv.data.ends![k] - shift, Infinity, ctx.tz, ctx.chart.start - shift)}`;
    }
    const at = comparedAt(cv, t, ctx.tz, ctx.chart.start);
    return at ? `${cv.label}, ${at}` : cv.label;
}

/**
 * What was said of the quality of a comparison's earlier bar at a time, for its tooltip: may include
 * bad-quality values, periods left out (barFlagsAt, of that bar's read alone); nothing for a line.
 */
export function compareBarNote(cv: CompareCurve, t: number): string {
    const k = cv.data.ends ? barIndexAt(cv.data, t) : -1;
    if (k < 0) return '';
    const f = barFlagsAt(cv.data, k);
    return `${f.qualityMixed ? `\n${BARS_QUALITY_MIXED}` : ''}${f.incomplete ? `\n${BARS_INCOMPLETE}` : ''}`;
}

/** A comparison's x-trace box id (the first keeps the one it always had). */
export function compareBoxId(penId: string, c: CompareCurve): string {
    return c.index === 0 ? `${penId}:cmp` : `${penId}:cmp${c.index}`;
}

/** A comparison's value at a time (see compareValueText), or null where it has none. */
export function compareValue(p: RenderPen, cv: CompareCurve, c: Sample | null): string | null {
    return compareValueText(c, { format: p.format, unit: p.unit, states: p.states, discrete: p.discrete },
        cv.data.mode === 'agg' ? spanWords(Math.round(typicalStep(cv.data) / 1000) * 1000) : undefined);
}

// ----- the desktop's x-trace -----

export interface TraceLimit {
    mark: string;
    name: string;
    color: string;
}

/** A vertical trace with one value box per pen. */
export interface TraceView {
    t: number;
    x: number;
    header: string;
    /** The time in fewer characters, for badges that crowd. */
    short?: string;
    pinned: boolean;
    boxes: Array<{ id: string; top: number; y: number;
        /** The pen's label fitted to a box, and its shortest form for a box short of room. */
        name: string; short: string; value: string;
        /** Bars per period: what the bar is and its period ("sum of 27 Nov 08:00 to 09:00"), on a second line. */
        word?: string;
        /** 2: on two lines (the value first, then the period or the name), rather than cut short. */
        lines?: 1 | 2;
        /** The box's tooltip: the whole path, the value, where it comes from. */
        title: string;
        color: string; muted?: boolean;
        /** A short mark shown in place of the name when room is short (the comparison's period). */
        tag?: string;
        /** Top and bottom of the box's own plot or lane. */
        home?: [number, number];
        /** Beyond a limit: ▲ or ▼, the level's name and colour, after the value. */
        limit?: TraceLimit }>;
}

/** A pen's label in a trace box: fitted to the box, its shortest form, and the whole of it (for the tooltip). */
export interface TraceLabel {
    name: string;
    short: string;
    full: string;
}

/**
 * The x-trace at a time: a box per visible pen (and per comparison) with its reading, beside its
 * value on its plot or lane, laid out so none overlap. On a phone a step lane has no box (its
 * state is in the readout).
 */
export function traceView(t: number, pinned: boolean, pens: RenderPen[], layout: AxisLayout, g: Geometry, ctx: ReadingContext,
    look: { label(id: string): TraceLabel; phone: boolean }): TraceView {
    const { chart, tz } = ctx;
    const x = xOf(g, t, chart.start, chart.end);
    const boxes: TraceView['boxes'] = [];
    type Item = { id: string; y: number; height: number; name: string; short: string; value: string; color: string; muted?: boolean;
        tag?: string; word?: string; title: string; home?: [number, number]; limit?: Reading['limit']; lines?: 1 | 2 };
    const byPlot = new Map<number, Item[]>();
    const add = (plot: number, item: Item) => {
        if (!byPlot.has(plot)) byPlot.set(plot, []);
        // Its own plot or lane: a value shown without the pen name must stay beside it.
        const r = plot >= 1000 ? g.lanes[plot - 1000] : g.plots[plot];
        if (r) item.home = [r.top, r.top + r.height];
        byPlot.get(plot)!.push(item);
    };
    for (const p of pens) {
        // (A pen whose current data has not come still shows its comparison.)
        const curves = p.compare ?? [];
        if (!p.visible || (!p.data && !curves.length)) continue;
        // The same label as the legend, fitted to a box; the shortest one when boxes crowd.
        const { name, short, full } = look.label(p.id);
        const r0 = reading(p, t, ctx);
        const title = `${full}: ${r0.word ? `${r0.word} ` : ''}${r0.text}${r0.limit ? `, ${r0.limit.words}` : ''}${r0.note ? `\n${r0.note}` : ''}`;
        if (p.discrete) {
            // (On a phone a lane's box would cover the lane it reads: its state is in the readout.)
            if (look.phone) continue;
            const lane = layout.lanes.indexOf(p.id);
            const r = g.lanes[lane];
            // (Its swatch is the state's own colour in the lane.)
            if (r) add(1000 + lane, { id: p.id, y: r.top + r.height / 2, height: 20, name, short, value: r0.text, title,
                color: r0.color, muted: r0.s === null || r0.s.v === null });
            // Each earlier period's state in a box of its own: its strip is too thin for a label
            // (or, with many comparisons on a low lane, not drawn at all).
            if (r) curves.forEach((cv) => {
                const c = sampleAt(cv.data, t, false);
                const was = compareValueText(c, { format: p.format, states: p.states, discrete: true })!;
                const tag = compareTraceTag(cv, t, tz, chart.start);
                add(1000 + lane, { id: compareBoxId(p.id, cv), y: r.top + r.height / 2 + 1 + cv.index, height: 20,
                    // (In the state's colour, as its lane and the current box are.)
                    name: `${tag} · ${name}`, short, value: was, title: `${compareTitle(cv, t, ctx)} · ${full}: ${was}`,
                    color: c && c.v !== null ? themedCss(stateColor(c.v, p.states, STATE_PALETTE, p.stateColors)) : p.color, muted: true, tag });
            });
            continue;
        }
        const axis: Axis | undefined = layout.axes.find((a) => a.penIds.includes(p.id));
        if (!axis) continue;
        const r = g.plots[axis.plot];
        const s = r0.s;
        const y = s && typeof s.v === 'number' ? yOf(r, s.v, axis.min, axis.max) : r.top + r.height / 2;
        // (Provisional slices have no reading yet: no box of their own; the legend's spinner says they load.)
        if (p.data && !p.preview) {
            const lines = boxLines({ value: r0.text, name, word: r0.word, extra: r0.limit ? r0.limit.name.length + 2 : 0 });
            const height = lines === 2 ? TRACE_BOX_H2 : TRACE_BOX_H;
            // (A bar beyond the plot: the box past its cap's label, which says the value too, never over it.)
            const capped = p.style === 'bar' && s && typeof s.v === 'number' && (s.v > axis.max || s.v < axis.min);
            const want = capped ? capTraceY(r.top, r.height, s!.v as number > axis.max, height) : y;
            add(axis.plot, { id: p.id, y: Math.max(r.top, Math.min(r.top + r.height, want)), height,
                lines, name, short, value: r0.text, word: r0.word, title, color: p.color, muted: r0.muted, limit: r0.limit });
        }
        for (const cv of curves) {
            const c = compareSample(p, cv, t);
            // (A bad earlier reading says so, as the current one does; an average says so too.)
            const value = compareValue(p, cv, c);
            if (c && value !== null) {
                const cy = typeof c.v === 'number' ? yOf(r, c.v, axis.min, axis.max) : r.top + r.height / 2;
                const tag = compareTraceTag(cv, t, tz, chart.start);
                const lines = boxLines({ value, name: `${tag} · ${name}` });
                add(axis.plot, { id: compareBoxId(p.id, cv), y: Math.max(r.top, Math.min(r.top + r.height, cy)),
                    height: lines === 2 ? TRACE_BOX_H2 : TRACE_BOX_H, lines,
                    name: `${tag} · ${name}`, short, value, title: `${compareTitle(cv, t, ctx)} · ${full}: ${value}${compareBarNote(cv, t)}`,
                    color: curveColor(p.color, cv), muted: true, tag });
            }
        }
    }
    // All the trace's boxes laid out together over the plots and lanes (on a stacked chart a
    // plot can be lower than its boxes), so none of them overlap.
    const items = [...byPlot.values()].flat();
    const rects = [...g.plots, ...g.lanes];
    if (items.length && rects.length) {
        const minY = Math.min(...rects.map((r) => r.top)) - 2;
        const maxY = Math.max(...rects.map((r) => r.top + r.height)) + 2;
        layoutLabels(items.map((i) => ({ id: i.id, y: i.y, height: i.height })), minY, maxY).forEach((l) => {
            const it = items.find((i) => i.id === l.id)!;
            boxes.push({ id: l.id, top: l.top, y: l.y, name: it.name, short: it.short, value: it.value, word: it.word, title: it.title,
                color: it.color, muted: it.muted, tag: it.tag, home: it.home, lines: it.lines,
                ...(it.limit ? { limit: { mark: it.limit.mark, name: it.limit.name, color: it.limit.color } } : {}) });
        });
    }
    const span = chart.end - chart.start;
    // (The short form, used when badges crowd, keeps the date when the range spans days.)
    return { t, x, header: formatLong(t, tz, span < 120_000), short: formatShort(t, tz, shortDateParts(chart.start, chart.end, tz),
        span < 120_000), pinned, boxes };
}

// ----- the phone's readout -----

/** A pen's row in the phone's readout, what it says (the chart adds the pen's legend entry). */
export interface ReadoutReading {
    /** Its reading at the trace's time, in its unit and format. */
    value: string;
    /**
     * A second line under the value, for what a touch screen cannot show in a tooltip: a bar's
     * aggregation and period, and whether the period reaches beyond the view.
     */
    detail?: string;
    /** No reading there ("no data", bad quality): said lighter. */
    noReading: boolean;
    /** A step lane's state colour. */
    state?: string;
    title?: string;
    /** Beyond a limit: ▲ or ▼, the level and its colour, after the value. */
    limit?: TraceLimit;
    /**
     * The earlier periods it is compared with, each on a row under it: the time its value is
     * from ("Fri 27 Nov 13:27") and the value, in its dash and shade (a step lane's with its state's colour).
     */
    compare?: Array<{ id: string; index: number; when: string; value: string; noReading: boolean; title: string; color: string; dash: number[]; state?: string }>;
}

/**
 * A pen's row in the phone's readout at a time: the same reading as its x-trace box, the value in
 * its narrow column and how it was read ("avg of 1 minute") in the row's tooltip; each comparison's
 * value on a row under it. `full`: the pen's whole label.
 */
export function readoutReading(pen: RenderPen, t: number, ctx: ReadingContext, full: string): ReadoutReading {
    // (Provisional slices without data of its own: loading, as its x-trace says.)
    const r = pen.data || pen.preview ? reading(pen, t, ctx) : null;
    const how = r ? /\s*\(([^()]*)\)$/.exec(r.text) : null;
    const value = r ? (how ? r.text.slice(0, how.index) : r.text) : 'no data';
    const title = [how?.[1], r?.limit?.words, r?.note].filter(Boolean).join('. ') || undefined;
    // (The whole value in its column; a bar's aggregation, period and edge on a line under it.)
    // Each earlier period's value on a row under the pen, as the desktop's box says it: the
    // value, and the time it is from ("Fri 27 Nov 13:27").
    const compare = (pen.compare ?? []).flatMap((cv) => {
        const c = compareSample(pen, cv, t);
        const was = compareValue(pen, cv, c);
        if (was === null) return [];
        // (A reference period by its name, as touch has no tooltip; any other by the time it is from.)
        const tag = cv.ref ? cv.label : compareTraceTag(cv, t, ctx.tz, ctx.chart.start);
        const how = /\s*\(([^()]*)\)$/.exec(was);
        return [{ id: compareBoxId(pen.id, cv), index: cv.index, when: tag, value: how ? was.slice(0, how.index) : was,
            noReading: !c || c.v === null, title: `${compareTitle(cv, t, ctx)} · ${full}: ${was}${compareBarNote(cv, t)}`,
            color: curveColor(pen.color, cv), dash: compareDash(cv),
            ...(pen.discrete && c && c.v !== null ? { state: themedCss(stateColor(c.v, pen.states, STATE_PALETTE, pen.stateColors)) } : {}) }];
    });
    return { value, detail: r?.detail, noReading: !r || r.s === null || r.s.v === null,
        state: pen.discrete && r && r.s && r.s.v !== null ? r.color : undefined, title,
        ...(compare.length ? { compare } : {}),
        ...(r?.limit ? { limit: { mark: r.limit.mark, name: r.limit.name, color: r.limit.color } } : {}) };
}

/**
 * The pinned trace a phone's readout shows: of the traces in the range, in time order, the one
 * picked with its arrows when it is still there, else the newest; null when none is in the range.
 * `step(k)`: the trace k places on from it, round the ends.
 */
export function readoutTrace(traces: number[], start: number, end: number, picked: number | undefined):
    { t: number; index: number; count: number; step(k: number): number } | null {
    const inRange = traces.filter((t) => t >= start && t <= end).sort((a, b) => a - b);
    if (!inRange.length) return null;
    const index = picked !== undefined && inRange.includes(picked) ? inRange.indexOf(picked) : inRange.length - 1;
    const n = inRange.length;
    return { t: inRange[index], index, count: n, step: (k) => inRange[(((index + k) % n) + n) % n] };
}
