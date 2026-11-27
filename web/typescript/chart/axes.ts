/**
 * Y axes: one per unit, alternating left and right, each auto-ranged on the visible pens
 * of its unit over the visible range, unless dragged to a manual scale. Stacked charts
 * put each unit in its own plot. Discrete pens get lanes instead of an axis. Pure.
 */
import { limitsInView } from './limits';
import { AxisScale, PlotMode } from './state';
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
    /** Key for manual scales in the chart state: the unit, or "" for pens without one. */
    key: string;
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
            const m = manual[key];
            let range: [number, number] = lo <= hi ? niceRange(lo, hi) : [0, 1];
            if (m) {
                range = [m.min, m.max];
            }
            axes.push({ key, unit: key, side, slot, plot, penIds: group.map((p) => p.id), min: range[0], max: range[1],
                manual: !!m });
        }
    }
    return { axes, plots: stacked ? Math.max(1, plotsUsed) : 1, lanes };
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
