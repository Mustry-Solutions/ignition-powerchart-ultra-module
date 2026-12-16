/**
 * Period comparison: the same pens a day, week or year earlier, or from earlier starts the
 * user gives (kept as offsets from the chart's start), moved onto the visible range. A
 * preset's shift follows the calendar in the chart's time zone at the start of the range:
 * "1 day earlier" is the same wall-clock time the day before (23 or 25 hours across a clock
 * change), "1 year earlier" the same date a year before (29 February becomes 28 February).
 * The whole range moves by that one amount, both to read the earlier data and to draw it,
 * so the earlier range is always in order and maps back exactly. Pure.
 */
import { formatBoxTime, formatValue, fromWallTime, isoTime, MONTHS, wallTime } from './format';
import { CompareOffset, compareShiftOk, MAX_COMPARE_SHIFT, MAX_COMPARISONS, MIN_COMPARE_SHIFT } from './state';
import { GAP, PenData, Sample } from './series';
import { EARLIEST } from './timeModel';

export const COMPARE_LABEL: Record<CompareOffset, string> = {
    day: '1 day earlier',
    week: '1 week earlier',
    year: '1 year earlier'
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

/**
 * Earlier data moved forward onto the visible range by the shift it was read with (a bar's period
 * end too, and the times its bars' quality was said for, so barFlagsAt reads them at its bars).
 */
export function shiftForward(d: PenData, shift: number): PenData {
    return { ...d, t: d.t.map((t) => t + shift), ...(d.ends ? { ends: d.ends.map((e) => e + shift) } : {}),
        ...(d.drawnOnly ? { drawnOnly: d.drawnOnly.map((t) => t + shift) } : {}),
        ...(d.barFlags ? { barFlags: d.barFlags.map((f) => ({ ...f, from: f.from + shift, to: f.to + shift })) } : {}) };
}

/** A comparison's line per position on the chart: dashes that stay apart when lines cross. */
export const COMPARE_DASHES: number[][] = [[6, 4], [2, 3], [10, 3, 2, 3], [1, 2]];

/** A reference period's dash in Capsule Time, drawn thicker than the pen's own line. */
export const REF_DASH = [8, 4];

/** A comparison's dash: its own by its place; none for a capsule (solid, told apart by its colour); a reference's. */
export function compareDash(c: { index: number; source?: string; ref?: true }): number[] {
    return c.ref ? REF_DASH : c.source === 'capsule' ? [] : COMPARE_DASHES[c.index % COMPARE_DASHES.length];
}

/**
 * The colours Capsule Time draws the older capsules in by default, newest first (the newest is
 * drawn in each pen's own colour): as many as it shows at most (MAX_PICKED, less the newest), far
 * apart, readable on light and dark, and none of them a pen's default colour (state.PALETTE).
 */
export const CAPSULE_COLORS = ['#d9480f', '#0c8599', '#9c36b5', '#b08900', '#c2255c', '#2b8a3e', '#5c7cfa', '#8a6d3b',
    '#e8590c', '#15aabf', '#cc5de8', '#74b816', '#f06595', '#364fc7', '#a61e4d', '#087f5b', '#862e9c', '#495057', '#ff922b'];

/** An older capsule's colour in Capsule Time: the one chosen for it, else the default for its age (0 the newest older one). */
export function capsuleColor(age: number, chosen?: string): string {
    return chosen ?? CAPSULE_COLORS[age % CAPSULE_COLORS.length];
}

/** How much lighter than the pen each comparison is drawn (mixed with white). */
// (Far enough apart to tell comparisons by their shade too, not only by their dash.)
const COMPARE_LIGHTEN = [0.18, 0.4, 0.56, 0.68];

/** One earlier period the chart is compared with. */
export interface Comparison {
    /** Stable while the chart moves: the preset's name, else the offset ("s" typed, "b" from the binding). */
    key: string;
    /** How far back it reads, in ms. */
    shift: number;
    /** In the legend: "1 week earlier", "From 20 Nov 08:00". */
    label: string;
    /** Where there is little room (an x-trace box short of it): "1 week earlier", "20 Nov 08:00". */
    tag: string;
    /** Its place on the chart (0 to 3; a capsule's from 0 for the newest older one): its dash and shade. */
    index: number;
    /** A day, week or year back, a time typed, one the view binds, or a period of a condition (Chain View, Capsule Time). */
    source: 'preset' | 'custom' | 'binding' | 'capsule';
    /**
     * Where along the chart's x it lands, when not the chart's range: a condition's period, read on
     * its own (its own time is this range less the shift) and at its own width.
     */
    range?: { start: number; end: number };
    /** The plot width its range is drawn across, px (with `range`). */
    width?: number;
    /** A capsule's colour in Capsule Time (absent: the shade of the pen by its index). */
    color?: string;
    /** A reference period of Capsule Time: drawn thicker and dashed, in each pen's own colour. */
    ref?: true;
}

/** The comparison curve of one pen. */
export interface CompareCurve {
    /** Its comparison's key (a condition's period: "cap:" and its start). */
    key?: string;
    index: number;
    label: string;
    tag: string;
    data: PenData;
    /** How far back it reads, in ms, and where it comes from (as its Comparison). */
    shift?: number;
    source?: Comparison['source'];
    /** A capsule's colour in Capsule Time. */
    color?: string;
    /** A reference period (see Comparison.ref). */
    ref?: true;
}

/**
 * What an x-trace box at time t says of a comparison: a preset in the legend's words ("1 week
 * earlier"), any other by the time of the value it shows ("22 Nov 18:15", not the time the
 * comparison starts at, which the legend says).
 */
export function compareTraceTag(c: Pick<CompareCurve, 'label' | 'tag' | 'shift' | 'source'>, t: number, tz: string, ref: number): string {
    if (c.source === 'preset' || c.shift === undefined) return c.source === 'preset' ? c.label : c.tag;
    // (In the short form every box says a time in: "Fri 20 Nov 12:00".)
    return formatBoxTime(t - c.shift, tz, ref);
}

/**
 * A comparison's value at a trace's time, in the words of its x-trace box and of its row under
 * its pen in a phone readout: the value in the pen's format and unit, with "(uncertain)" or "(avg
 * of 1 minute)" after it; "bad quality"; a step lane's state by its text, or "no data". Null: a
 * line's comparison has no value there (no box, no row).
 */
export function compareValueText(c: Sample | null, pen: { format?: string; unit?: string; states?: Record<string, string>; discrete?: boolean },
    averageOf?: string): string | null {
    if (pen.discrete) {
        return c === null || c.q === GAP ? 'no data' : c.v === null ? 'bad quality'
            : formatValue(c.v, pen.format, undefined, pen.states) + (c.q === 1 ? ' (uncertain)' : '');
    }
    if (c === null || c.q === GAP || (typeof c.v !== 'number' && c.v !== null)) return null;
    if (c.v === null) return 'bad quality';
    const how = [c.q === 1 && 'uncertain', averageOf && `avg of ${averageOf}`].filter(Boolean);
    return formatValue(c.v, pen.format, pen.unit) + (how.length ? ` (${how.join(', ')})` : '');
}

/** The time of a comparison's value shown at time t, for a box's tooltip ("20 Nov 18:15:30"). */
export function comparedAt(c: Pick<CompareCurve, 'shift'>, t: number, tz: string, ref: number): string | null {
    return c.shift === undefined ? null : formatBoxTime(t - c.shift, tz, ref, true);
}

const pad = (n: number) => String(n).padStart(2, '0');

/** 20 Nov 08:00 (with the seconds when they are not 0, the year when it is not the chart's). */
export function compareTime(t: number, tz: string, ref: number, seconds = false): string {
    const w = wallTime(t, tz);
    const year = wallTime(ref, tz).year !== w.year ? ` ${w.year}` : '';
    // (To the minute in labels: a batch start's seconds made the legend's head run off; the tooltip has them.)
    return `${w.day} ${MONTHS[w.month - 1]}${year} ${pad(w.hour)}:${pad(w.minute)}${seconds && w.second ? `:${pad(w.second)}` : ''}`;
}

/**
 * The chart's comparisons in order: the preset, those typed (nearest first), then those
 * the view binds, at most four. One that reads the same period as another is left out.
 */
export function comparisonsOf(chart: { start: number; compare: CompareOffset | null; compareShifts?: number[] },
    tz: string, bound: number[] = []): Comparison[] {
    const out: Comparison[] = [];
    const taken = (shift: number) => out.some((c) => Math.abs(c.shift - shift) < MIN_COMPARE_SHIFT);
    if (chart.compare) {
        out.push({ key: chart.compare, shift: compareShift(chart.start, chart.compare, tz), label: COMPARE_LABEL[chart.compare],
            tag: COMPARE_LABEL[chart.compare], index: 0, source: 'preset' });
    }
    const add = (shift: number, source: 'custom' | 'binding') => {
        if (out.length >= MAX_COMPARISONS || !compareShiftOk(Math.round(shift)) || taken(shift)) return;
        const from = chart.start - shift;
        out.push({ key: `${source === 'custom' ? 's' : 'b'}${Math.round(shift)}`, shift, label: `From ${compareTime(from, tz, chart.start)}`,
            tag: compareTime(from, tz, chart.start), index: out.length, source });
    };
    (chart.compareShifts ?? []).forEach((s) => add(s, 'custom'));
    bound.forEach((s) => add(s, 'binding'));
    return out;
}

/**
 * The offset of a comparison starting at `t`, lined up with the chart's start, or why it
 * cannot be one.
 */
export function shiftTo(t: number, start: number, tz: string): { ok: true; shift: number } | { ok: false; error: string } {
    if (!Number.isFinite(t)) return { ok: false, error: 'That is not a time.' };
    if (t >= start) {
        return { ok: false, error: `${compareTime(t, tz, start, true)} is not before the chart's start (${compareTime(start, tz, start, true)}): `
            + 'a comparison starts earlier than the chart.' };
    }
    if (t < EARLIEST) {
        return { ok: false, error: `${compareTime(t, tz, start, true)} is before 1 February 1970, the earliest time a chart shows.` };
    }
    // (The rule a link keeps comparisons by, compareShiftOk: none the chart could not keep.)
    const shift = Math.round(start - t);
    if (shift < MIN_COMPARE_SHIFT) {
        return { ok: false, error: `${compareTime(t, tz, start, true)} is less than a second before the chart's start: a comparison starts at least a second earlier.` };
    }
    if (!compareShiftOk(shift)) {
        return { ok: false, error: `A comparison starts less than ${Math.round(MAX_COMPARE_SHIFT / (366 * 24 * 3_600_000))} years before the chart.` };
    }
    return { ok: true, shift };
}

/**
 * The times of the compareTo prop: epoch ms or ISO 8601 text, at most four, in their order. A date
 * and time names its zone (`Z` or an offset), as one instant on every browser; a date alone is its
 * UTC midnight; a date and time without a zone is no time (`isoTime`, `zoned`).
 */
export function parseCompareTimes(raw: unknown): number[] {
    const list = Array.isArray(raw) ? raw : raw === null || raw === undefined || raw === '' ? [] : [raw];
    const out: number[] = [];
    for (const x of list) {
        const t = typeof x === 'number' ? x : typeof x === 'string' && x.trim()
            ? (/^-?\d+$/.test(x.trim()) ? Number(x.trim()) : isoTime(x.trim(), true) ?? NaN) : NaN;
        if (Number.isFinite(t) && Math.abs(t) < 8.64e15 && !out.includes(t)) out.push(t);
        if (out.length >= MAX_COMPARISONS) break;
    }
    return out;
}

/** A comparison's colour: the pen's, lighter (or the colour as is when it is not #rrggbb). */
export function compareColor(hex: string, index: number): string {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) return hex;
    const f = COMPARE_LIGHTEN[Math.min(index, COMPARE_LIGHTEN.length - 1)];
    const n = parseInt(m[1], 16);
    const mix = (c: number) => Math.round(c + (255 - c) * f).toString(16).padStart(2, '0');
    return `#${mix((n >> 16) & 255)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}

/**
 * A comparison's shade of the secondary ink, as the page's styles have it (its key in the legend's
 * head and in Other times...), lighter towards the raised ground as compareColor makes a pen's.
 */
export function compareInkCss(index: number): string {
    const f = COMPARE_LIGHTEN[Math.min(index, COMPARE_LIGHTEN.length - 1)];
    return `color-mix(in srgb, var(--pcu-ink-2) ${Math.round((1 - f) * 100)}%, var(--pcu-raised))`;
}

/**
 * Where a step lane's strips go (fractions of its height, top to bottom): the states now,
 * then one strip per comparison. Null when the comparisons' strips would be thinner than
 * 3 px: then the earlier states are read in the x-trace only.
 */
export function laneStrips(height: number, n: number): Array<[number, number]> | null {
    if (n <= 0) return [[0, 1]];
    // (The states now keep room for their text, 10 px on the lowest lane.)
    const now = n === 1 ? 0.62 : 0.56;
    if (((height - 4) * (1 - now)) / n - 1 < 3) return null;
    const out: Array<[number, number]> = [[0, now]];
    for (let i = 0; i < n; i++) out.push([now + ((1 - now) * i) / n, now + ((1 - now) * (i + 1)) / n]);
    return out;
}

const COMPARE_SHORT: Record<CompareOffset, string> = { day: '1 day', week: '1 week', year: '1 year' };

/** What the toolbar's chip says after "vs": the one comparison, else how many there are. */
export function compareChip(list: Comparison[]): string | null {
    if (!list.length) return null;
    if (list.length > 1) return `${list.length} periods`;
    const c = list[0];
    return c.source === 'preset' ? COMPARE_SHORT[c.key as CompareOffset] : c.tag;
}

/**
 * How many of the comparisons the legend's head shows in `room` px, each `widths` wide: all when
 * they fit, else as many as fit beside the "+N" that stands for the rest (`more` px wide).
 */
export function foldComparisons(widths: number[], room: number, more: number): number {
    if (widths.reduce((a, b) => a + b, 0) <= room) return widths.length;
    let used = more;
    let n = 0;
    for (const w of widths) {
        if (used + w > room) break;
        used += w;
        n++;
    }
    return n;
}

/**
 * A comparison pointed at (or tapped) in the legend's head: its curves come forward on every
 * pen and the rest fade, as a pen pointed at in the legend does. Named so no pen id can be it.
 */
export function compareEmphasis(index: number): string {
    return `@cmp${index}`;
}

/** The comparison an emphasis names, or null (a pen, or nothing). */
export function emphasisedCompare(emphasis: string | null | undefined): number | null {
    const m = /^@cmp(\d+)$/.exec(emphasis ?? '');
    return m ? Number(m[1]) : null;
}

/**
 * The colour a comparison's curve is said in (x-trace, brush table) as it is drawn: a reference period in the pen's own
 * colour, a capsule in its own, any other comparison a lighter shade of the pen's.
 */
export function curveColor(penColor: string, c: { ref?: boolean; color?: string; index: number }): string {
    return c.ref ? penColor : c.color ?? compareColor(penColor, c.index);
}

/** A chart series that draws this comparison (a curve, a lane's strip or bars, of any pen). */
export function isCompareSeries(id: string, index: number): boolean {
    // (A capsule's curve in Capsule Time too, "cap0:p1", and a reference period's, "ref20:p1".)
    const m = /^(?:(?:lane|bar)?cmp|cap|ref)(\d*):/.exec(id);
    return !!m && (m[1] ? Number(m[1]) : 0) === index;
}

/** An x-trace box of this comparison (its ids: "p1:cmp", "p1:cmp1"). */
export function isCompareBox(id: string, index: number): boolean {
    const m = /:cmp(\d*)$/.exec(id);
    return !!m && (m[1] ? Number(m[1]) : 0) === index;
}
