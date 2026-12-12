/**
 * Y axes: one per unit, alternating left and right, each auto-ranged on the visible pens
 * of its unit over the visible range, unless dragged to a manual scale. Stacked charts
 * put each unit in its own plot. Discrete pens get lanes instead of an axis. Pure.
 */
import { limitsInView } from './limits';
import { AxisScale, MAX_AXIS_SCALES, MAX_PLOTS, PenState, PlotMode } from './state';
import { PenData, windowOf } from './series';

export interface AxisPen {
    id: string;
    unit: string;
    side: 'auto' | 'left' | 'right';
    visible: boolean;
    discrete: boolean;
    data?: PenData;
    /** Comparison data drawn on the same axis. */
    extra?: PenData[];
    /** Drawn as a line (not steps): a cut line ends on an interpolated value. */
    linear?: boolean;
    /** The plot the pen was put in (1 = first), for the "custom" plot layout. */
    plot?: number;
    /** The values of the limits it shows: auto-range takes in those near the data (see limitsInView). */
    limits?: number[];
    /**
     * Drawn as bars, at the time `now`: its axis takes in zero (a bar's height is its value, and an
     * axis from 119.8 made 1% look like three times as much), and a bar whose period has not ended
     * yet is left out of the range while finished bars are in view (a period still filling must not
     * squash the others).
     */
    bars?: { now: number };
}

/**
 * How analog pens share plots when the chart is stacked: a plot per unit, a plot per pen,
 * or the plot each pen was put in. Not stacked: one plot for all.
 */
export type { PlotMode } from './state';

export interface Axis {
    /** Key of its manual scale in the chart state, the same while its plot and unit are (axisKey). */
    key: string;
    /** The key its manual scale was read from: its own, or a chart's from before plots had keys (its unit); none when automatic. */
    scaleKey?: string;
    unit: string;
    side: 'left' | 'right';
    /** Position among axes on the same side and plot (0 nearest the plot). */
    slot: number;
    /** Plot (grid) index; always 0 when not stacked. */
    plot: number;
    penIds: string[];
    min: number;
    max: number;
    manual: boolean;
}

export interface AxisLayout {
    axes: Axis[];
    /** Number of plots for analog pens. */
    plots: number;
    /** Discrete pen ids, one lane each, in pen order. */
    lanes: string[];
}

/** Min and max of a pen's numeric values in [start, end], band included. */
export function extent(d: PenData, start: number, end: number, linear = true, barsNow?: number): [number, number] | null {
    // Not past where its values are held to (a comparison's read, a binding's cover): the
    // line is cut there, so a row after it does not size the axis.
    const held = d.heldUntil ?? Infinity;
    let [a, b] = windowOf(d.t, start, Math.min(end, held));
    // The point before the window draws the line into it, so it counts too.
    if (a > 0) a--;
    if (b < d.t.length && d.t[b] <= held) b++;
    let lo = Infinity;
    let hi = -Infinity;
    // (Bars per period: the bar still filling counts only when no finished one is in view.)
    const ends = barsNow !== undefined ? d.ends : undefined;
    let finished = false;
    for (let i = a; ends && i < b; i++) if (ends[i] > start && ends[i] <= barsNow!) finished = true;
    for (let i = a; i < b; i++) {
        if (d.q && d.q[i] === 2) {
            continue; // bad values are gaps on screen, so they do not size the axis either
        }
        if (ends && (ends[i] <= start || (finished && ends[i] > barsNow!))) continue;
        const v = d.v[i];
        if (typeof v === 'number' && Number.isFinite(v)) {
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
        }
        const mn = d.min?.[i];
        const mx = d.max?.[i];
        if (typeof mn === 'number') lo = Math.min(lo, mn);
        if (typeof mx === 'number') hi = Math.max(hi, mx);
    }
    // A line cut at heldUntil ends between its last row and the next (which is left out
    // above): its value at the cut, or at the right edge when the cut lies beyond it, counts
    // too. (A step line holds its last value, already counted.)
    const at = Math.min(held, end);
    if (linear && Number.isFinite(held) && b > 0 && b < d.t.length && d.t[b] > held && at >= start && d.t[b - 1] <= at) {
        const v0 = d.v[b - 1];
        const v1 = d.v[b];
        const good = (k: number) => !d.q || d.q[k] !== 2;
        if (typeof v0 === 'number' && typeof v1 === 'number' && good(b - 1) && good(b) && d.t[b] > d.t[b - 1]) {
            const v = v0 + ((v1 - v0) * (at - d.t[b - 1])) / (d.t[b] - d.t[b - 1]);
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
        }
    }
    return lo <= hi ? [lo, hi] : null;
}

/** Largest magnitude an axis bound takes: room to pad and subtract without overflowing to Infinity. */
const AXIS_LIMIT = 1e300;

/**
 * Rounded limits with some room, so lines do not touch the plot edges. Always two finite, distinct
 * bounds far enough apart for ECharts to put ticks between them, whatever the values (one value,
 * values next to zero, values near the largest double).
 */
export function niceRange(lo: number, hi: number): [number, number] {
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo > hi) return [0, 1];
    lo = Math.max(-AXIS_LIMIT, Math.min(AXIS_LIMIT, lo));
    hi = Math.max(-AXIS_LIMIT, Math.min(AXIS_LIMIT, hi));
    const size = Math.max(Math.abs(lo), Math.abs(hi));
    // One value, or two too close to tell apart at this size (or next to zero): 5% either side (1 around zero).
    if (size < 1e-200 || hi - lo <= size * 1e-9) {
        const mid = lo / 2 + hi / 2;
        const d = Math.abs(mid) >= 1e-12 ? Math.abs(mid) * 0.05 : 1;
        return [mid - d, mid + d];
    }
    const pad = (hi - lo) * 0.06;
    let a = lo - pad;
    let b = hi + pad;
    // Keep a zero baseline when the data is all positive and close to it.
    if (lo >= 0 && a < 0) a = 0;
    if (hi <= 0 && b > 0) b = 0;
    const span = b - a;
    const mag = Math.pow(10, Math.floor(Math.log10(span)) - 1);
    const out: [number, number] = [Math.floor(a / mag) * mag, Math.ceil(b / mag) * mag];
    return Number.isFinite(out[0]) && Number.isFinite(out[1]) && out[1] > out[0] ? out : [a, b];
}

/**
 * The key of an axis's manual scale: its unit on a chart of one plot or a plot per unit (where a
 * unit is on one plot only, as every chart keyed its scales before), else its plot's key
 * (`p:<pen id>` for a plot per pen, `c:<number>` for plots set by hand) and its unit, so a scale
 * set on one plot's axis scales that plot only.
 */
export function axisKey(plotKey: string, unit: string): string {
    return plotKey === '' || plotKey.startsWith('u:') ? unit : `${plotKey}|${unit}`;
}

/** A manual scale under the key, its own only (never one an object inherits, such as "constructor"). */
function scaleOf(manual: Record<string, AxisScale>, key: string): AxisScale | undefined {
    return Object.prototype.hasOwnProperty.call(manual, key) ? manual[key] : undefined;
}

/**
 * A chart's manual scales with one axis's scale set (or, `scale` null, taken away), under its own
 * key (Axis.key). An axis scaled by a key from before plots had keys (its unit, which every plot of
 * that unit reads) first gives each other axis on screen that reads it the same scale under its own
 * key, so only this axis changes. Past MAX_AXIS_SCALES the oldest scale no axis on screen reads
 * gives way, so a chart keeps every scale it shows.
 */
export function withAxisScale(manual: Record<string, AxisScale>, axes: Axis[], key: string, scale: AxisScale | null): Record<string, AxisScale> {
    const axis = axes.find((a) => a.key === key);
    const next = { ...manual };
    const legacy = axis?.scaleKey !== undefined && axis.scaleKey !== axis.key ? axis.scaleKey : undefined;
    if (legacy !== undefined) {
        const was = next[legacy];
        for (const a of axes) if (a.scaleKey === legacy && a.key !== key) next[a.key] = was;
        delete next[legacy];
    }
    if (scale) {
        delete next[key];
        next[key] = scale;
    } else {
        delete next[key];
    }
    const shown = new Set(axes.flatMap((a) => [a.key, a.scaleKey ?? a.key]));
    for (const k of Object.keys(next)) {
        if (Object.keys(next).length <= MAX_AXIS_SCALES) break;
        if (!shown.has(k)) delete next[k];
    }
    return next;
}

export function layoutAxes(pens: AxisPen[], start: number, end: number, stacked: boolean,
    manual: Record<string, AxisScale>, mode: PlotMode = 'unit'): AxisLayout {
    const lanes = pens.filter((p) => p.discrete && p.visible).map((p) => p.id);
    const plotKey = (p: AxisPen): string => !stacked ? '' : mode === 'pen' ? `p:${p.id}`
        : mode === 'custom' ? `c:${Math.max(1, Math.round(p.plot ?? 1))}` : `u:${p.unit.trim()}`;
    // Plots in order of their first pen (custom: by plot number), each with its units in
    // order of their first pen. A plot whose pens are all hidden takes no room.
    const plotOrder: string[] = [];
    const groups = new Map<string, Map<string, AxisPen[]>>();
    for (const p of pens) {
        if (p.discrete) continue;
        const pk = plotKey(p);
        if (!groups.has(pk)) {
            groups.set(pk, new Map());
            plotOrder.push(pk);
        }
        const units = groups.get(pk)!;
        const key = p.unit.trim();
        if (!units.has(key)) units.set(key, []);
        units.get(key)!.push(p);
    }
    if (stacked && mode === 'custom') {
        plotOrder.sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
    }
    const axes: Axis[] = [];
    let plotsUsed = 0;
    for (const pk of plotOrder) {
        const units = groups.get(pk)!;
        const hasVisible = [...units.values()].some((g) => g.some((p) => p.visible));
        if (!hasVisible) {
            continue; // A plot with only hidden pens takes no plot and no axis.
        }
        const plot = stacked ? plotsUsed : 0;
        plotsUsed++;
        const slots = new Map<string, number>();
        let inPlot = 0;
        for (const [key, group] of units) {
            // A unit keeps the side it got when it was added: hiding another unit's pens never
            // moves it (units count in order, hidden or not).
            const n = inPlot++;
            const visible = group.filter((p) => p.visible);
            if (visible.length === 0) {
                continue; // A unit with only hidden pens takes no axis.
            }
            const pinned = group.find((p) => p.side !== 'auto')?.side as 'left' | 'right' | undefined;
            const side = pinned ?? (n % 2 === 0 ? 'left' : 'right');
            const slotKey = `${plot}:${side}`;
            const slot = slots.get(slotKey) ?? 0;
            slots.set(slotKey, slot + 1);
            let lo = Infinity;
            let hi = -Infinity;
            for (const p of visible) {
                for (const d of [p.data, ...(p.extra ?? [])]) {
                    const e = d ? extent(d, start, end, p.linear !== false, p.bars?.now) : null;
                    if (e) {
                        lo = Math.min(lo, e[0]);
                        hi = Math.max(hi, e[1]);
                    }
                }
            }
            // (Bars stand on zero: the axis shows it, whatever their values.)
            if (lo <= hi && visible.some((p) => p.bars)) {
                lo = Math.min(lo, 0);
                hi = Math.max(hi, 0);
            }
            const limits = visible.flatMap((p) => p.limits ?? []);
            if (limits.length) {
                for (const v of limitsInView(limits, lo, hi)) {
                    lo = Math.min(lo, v);
                    hi = Math.max(hi, v);
                }
            }
            const own = axisKey(stacked ? pk : '', key);
            const scaleKey = scaleOf(manual, own) ? own : scaleOf(manual, key) ? key : undefined;
            const m = scaleKey !== undefined ? manual[scaleKey] : undefined;
            let range: [number, number] = lo <= hi ? niceRange(lo, hi) : [0, 1];
            if (m) {
                range = [m.min, m.max];
            }
            axes.push({ key: own, ...(scaleKey !== undefined ? { scaleKey } : {}), unit: key, side, slot, plot, penIds: group.map((p) => p.id),
                min: range[0], max: range[1], manual: !!m });
        }
    }
    return { axes, plots: stacked ? Math.max(1, plotsUsed) : 1, lanes };
}

/** The largest axis end typed: beyond it the axis's ticks cannot be worked out. */
export const MAX_SCALE_END = 1e15;

/** The least span between an axis's ends typed: its labels show 8 decimals at most. */
export const MIN_SCALE_SPAN = 1e-6;

/**
 * A scale typed for an axis, its Min and Max as text (a dot for decimals; one left empty keeps that
 * end where the axis has it now, `now`), or why it is refused: not a number, beyond MAX_SCALE_END
 * either way, or Min not below Max.
 */
export function typedScale(minText: string, maxText: string, now: AxisScale): { scale: AxisScale } | { refusal: string } {
    const read = (text: string, own: number): number | null => {
        const s = text.trim().replace(/\s+/g, '');
        if (s === '') return own;
        // (A decimal comma reads as a dot, as the limit fields read it (limits.readLimitInput); with a dot, commas group.)
        const t = s.includes('.') ? s.replace(/,/g, '') : /^[-+]?\d*,\d+([eE][-+]?\d+)?$/.test(s) ? s.replace(',', '.') : s;
        if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) return null;
        const v = Number(t);
        return Number.isFinite(v) ? v : null;
    };
    const large = 'is too large: an axis reaches 10^15 at most either way.';
    const min = read(minText, now.min);
    if (min === null) return { refusal: 'Min is not a number: type one such as 0 or -12.5.' };
    if (Math.abs(min) > MAX_SCALE_END) return { refusal: `Min ${large}` };
    const max = read(maxText, now.max);
    if (max === null) return { refusal: 'Max is not a number: type one such as 100 or 12.5.' };
    if (Math.abs(max) > MAX_SCALE_END) return { refusal: `Max ${large}` };
    if (!(min < max)) return { refusal: 'Min must be below Max.' };
    // (An axis's labels show 8 decimals at most (options.axisDecimals) and its ticks need room in a number's precision:
    // closer ends would read as one label, or give no ticks at all.)
    if (max - min < Math.max(MIN_SCALE_SPAN, Math.max(Math.abs(min), Math.abs(max)) * 1e-9)) {
        return { refusal: 'Min and Max are too close: an axis needs at least 0.000001 between them, and a billionth of their size.' };
    }
    return { scale: { min, max } };
}

/** An axis end as the scale fields show it: its number in full, to six significant digits. */
export function scaleText(v: number): string {
    return String(Number(v.toPrecision(6)));
}

/**
 * Dragging an axis: dy pixels (down positive) over an axis of heightPx moves its range;
 * zooming scales it around the pointer (at 0 top .. 1 bottom).
 */
export function dragAxis(scale: AxisScale, dyPx: number, heightPx: number): AxisScale {
    const per = (scale.max - scale.min) / Math.max(1, heightPx);
    const d = dyPx * per;
    return { min: scale.min + d, max: scale.max + d };
}

export function zoomAxis(scale: AxisScale, factor: number, at: number): AxisScale {
    const f = Math.max(0.01, Math.min(100, factor));
    const pivot = scale.max - (scale.max - scale.min) * Math.max(0, Math.min(1, at));
    return { min: pivot - (pivot - scale.min) * f, max: pivot + (scale.max - pivot) * f };
}

/** What a pen put in a plot by hand comes to: the chart's pens and manual scales then, or why it is refused. */
export type Placed = { pens: PenState[]; axes: Record<string, AxisScale> } | { refusal: string };

/**
 * A pen put in a plot by hand (the Pens tab, its editor): every pen keeps the plot it is in on
 * screen (plots counted from the top, 1, 2, 3, ...; a pen on no plot now its own number, up to the
 * last), the moved pen goes to `plot` (one past the last: a new plot below), then the plots are
 * numbered 1, 2, 3, ... again, each plot's manual scales with it (`axes`, the chart's, laid out in
 * `mode`; a scale by unit alone, of one plot or a plot per unit, kept as it is). A move that makes more plots than MAX_PLOTS and than the chart shows
 * now is refused with why: a chart with more (one of a plot per pen, or saved so) keeps them and
 * can still move its pens between them.
 */
export function placePen(pens: PenState[], layout: Pick<AxisLayout, 'axes' | 'plots'> | null, id: string, plot: number,
    axes: Record<string, AxisScale> = {}, mode?: PlotMode): Placed {
    const current = new Map<string, number>();
    layout?.axes.forEach((a) => a.penIds.forEach((pid) => current.set(pid, a.plot + 1)));
    const shown = layout?.plots ?? 1;
    const target = Math.max(1, Math.min(Math.round(plot), shown + 1));
    const numbered = pens.map((p) => ({ ...p, plot: p.id === id ? target : current.get(p.id) ?? Math.max(1, Math.min(p.plot ?? 1, shown)) }));
    // (Counted over the pens on a plot now, and the one moved: the plots the chart will show.)
    const plots = new Set(numbered.filter((p) => p.id === id || current.has(p.id)).map((p) => p.plot)).size;
    if (plots > MAX_PLOTS && plots > shown) {
        return { refusal: `A chart is split into at most ${MAX_PLOTS} plots by hand: put the pen in one of them.` };
    }
    const order = [...new Set(numbered.map((p) => p.plot))].sort((a, b) => a - b);
    const placed = numbered.map((p) => ({ ...p, plot: order.indexOf(p.plot) + 1 }));
    // A plot's manual scales go with it (axisKey): from plots set by hand, the plot a pen that
    // stayed was in to the one it is in now; from a plot per pen, the pen's plot to the one it is
    // in now. The moved pen's plot of its own, if it had one, is no more, nor its scales.
    const kept: Record<string, AxisScale> = {};
    const custom = new Map<number, number>();
    if (mode === 'custom') {
        const stayed = pens.map((p, i) => ({ p, to: placed[i].plot })).filter(({ p }) => p.id !== id);
        for (const { p, to } of [...stayed.filter(({ p }) => current.has(p.id)), ...stayed.filter(({ p }) => !current.has(p.id))]) {
            const was = Math.max(1, Math.round(p.plot ?? 1));
            if (!custom.has(was)) custom.set(was, to);
        }
    }
    const perPen = new Map(mode === 'pen' ? placed.filter((p) => p.id !== id).map((p) => [p.id, p.plot] as const) : []);
    for (const [k, v] of Object.entries(axes)) {
        const m = /^([cp]):([^|]+)\|/.exec(k);
        const mine = m && ((m[1] === 'c' && mode === 'custom') || (m[1] === 'p' && mode === 'pen'));
        const to = !mine ? undefined : m![1] === 'c' ? custom.get(Number(m![2])) : perPen.get(m![2]);
        if (!mine) kept[k] = v;
        else if (to !== undefined) kept[`c:${to}|${k.slice(m![0].length)}`] ??= v;
    }
    return { pens: placed, axes: kept };
}

/** Why a pen cannot go to a new plot below, if so (see placePen). */
export function newPlotRefusal(pens: PenState[], layout: Pick<AxisLayout, 'axes' | 'plots'> | null, id: string): string | null {
    const r = placePen(pens, layout, id, (layout?.plots ?? 1) + 1);
    return 'refusal' in r ? r.refusal : null;
}
