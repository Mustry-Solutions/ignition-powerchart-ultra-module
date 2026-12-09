/**
 * Pixel geometry of the chart: one rectangle per analog plot and per discrete lane, and
 * where each y axis sits. ECharts draws into these rectangles and the overlays (x-trace,
 * axis drag, box zoom) use the same numbers, so pointer positions map to times and values
 * without asking the chart. Pure.
 */
import { Axis, AxisLayout, AxisPen, layoutAxes, PlotMode } from './axes';
import { AxisScale } from './state';

export interface Rect {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface AxisBox {
    axis: Axis;
    /** The strip the axis labels occupy, for dragging it. */
    rect: Rect;
}

export interface Geometry {
    width: number;
    height: number;
    /** Left and right edges of every plot and lane. */
    plotLeft: number;
    plotWidth: number;
    plots: Rect[];
    lanes: Rect[];
    /** One thin row per condition shown, at the top, above the plots. */
    conditions: Rect[];
    axes: AxisBox[];
    /** The strip below the last plot or lane with the time labels. */
    timeAxis: Rect;
}

export const AXIS_WIDTH = 58;
export const LANE_HEIGHT = 24;
export const LANE_GAP = 4;
/** Room above each lane for its pen's name. */
export const LANE_LABEL = 13;
/** Tallest lane, when a chart has only lanes and room to spare. */
export const MAX_LANE = 96;
export const PLOT_GAP = 14;
export const TOP = 26;
/** The time axis strip: tick labels, the date under them, and a row for pinned trace times. */
export const BOTTOM = 56;
export const SIDE_PAD = 10;
/** Smallest analog plot; with more plots and lanes than fit, the chart grows and scrolls. */
export const MIN_PLOT = 60;
/** Smallest analog plot on a dashboard tile, which does not scroll: its plots fit its height. */
export const TILE_MIN_PLOT = 24;
/** A condition's row at the top of the chart, and the room between and under the rows. */
export const CONDITION_ROW = 12;
export const CONDITION_GAP = 3;

/**
 * minPlot: the smallest analog plot. A dashboard tile, which does not scroll, passes a smaller one
 * than MIN_PLOT so its plots fit its height and the time axis keeps the row with the date.
 */
export function geometry(width: number, height: number, layout: AxisLayout, laneLabelWidth = 0, minPlot = MIN_PLOT,
    conditionRows = 0): Geometry {
    const leftCount = Math.max(0, ...layout.axes.filter((a) => a.side === 'left').map((a) => a.slot + 1));
    const rightCount = Math.max(0, ...layout.axes.filter((a) => a.side === 'right').map((a) => a.slot + 1));
    const left = SIDE_PAD + Math.max(leftCount * AXIS_WIDTH, laneLabelWidth, layout.axes.length ? 0 : 8);
    // (No right axis: room for the last time label to stay whole.)
    const right = SIDE_PAD + (rightCount ? rightCount * AXIS_WIDTH : 18);
    const plotWidth = Math.max(40, width - left - right);
    const analog = layout.axes.length > 0 ? layout.plots : 0;
    // Lanes only: they share the height (up to MAX_LANE each) instead of leaving it empty.
    const laneH = analog || !layout.lanes.length ? LANE_HEIGHT
        : Math.max(LANE_HEIGHT, Math.min(MAX_LANE, Math.floor((height - TOP - BOTTOM) / layout.lanes.length) - LANE_GAP - LANE_LABEL));
    const lanesHeight = layout.lanes.length * (laneH + LANE_GAP + LANE_LABEL);
    // (Conditions: a thin row each at the top, the plots below them.)
    const condH = conditionRows ? conditionRows * (CONDITION_ROW + CONDITION_GAP) + CONDITION_GAP : 0;
    const top = TOP + condH;
    const avail = Math.max(0, height - top - BOTTOM - lanesHeight - Math.max(0, analog - 1) * PLOT_GAP
        - (analog && layout.lanes.length ? PLOT_GAP / 2 : 0));
    const plotHeight = analog ? Math.max(minPlot, Math.floor(avail / analog)) : 0;
    const plots: Rect[] = [];
    // Lanes only: the block of lanes in the middle of the height, not stuck at the top.
    let y = analog || !layout.lanes.length ? top : top + Math.max(0, Math.floor((height - top - BOTTOM - lanesHeight) / 2));
    for (let i = 0; i < analog; i++) {
        plots.push({ left, top: y, width: plotWidth, height: plotHeight });
        y += plotHeight + PLOT_GAP;
    }
    if (analog) {
        y -= PLOT_GAP;
        y += layout.lanes.length ? PLOT_GAP / 2 : 0;
    }
    const lanes: Rect[] = [];
    for (let i = 0; i < layout.lanes.length; i++) {
        lanes.push({ left, top: y + LANE_LABEL + LANE_GAP / 2, width: plotWidth, height: laneH });
        y += laneH + LANE_GAP + LANE_LABEL;
    }
    const conditions: Rect[] = [];
    for (let i = 0; i < conditionRows; i++) {
        conditions.push({ left, top: TOP + CONDITION_GAP + i * (CONDITION_ROW + CONDITION_GAP), width: plotWidth, height: CONDITION_ROW });
    }
    const axes: AxisBox[] = layout.axes.map((axis) => {
        const plot = plots[axis.plot] ?? plots[0];
        const x = axis.side === 'left'
            ? left - (axis.slot + 1) * AXIS_WIDTH
            : left + plotWidth + axis.slot * AXIS_WIDTH;
        return { axis, rect: { left: x, top: plot.top, width: AXIS_WIDTH, height: plot.height } };
    });
    // Taller than the space given when plots and lanes need it: the canvas then scrolls,
    // and the time axis stays below the last lane.
    const full = Math.max(height, Math.ceil(y + BOTTOM));
    return {
        width,
        height: full,
        plotLeft: left,
        plotWidth,
        plots,
        lanes,
        conditions,
        axes,
        timeAxis: { left, top: y, width: plotWidth, height: Math.max(0, full - y) }
    };
}

export function timeAt(g: Geometry, x: number, start: number, end: number): number {
    return start + ((x - g.plotLeft) / g.plotWidth) * (end - start);
}

export function xOf(g: Geometry, t: number, start: number, end: number): number {
    return g.plotLeft + ((t - start) / (end - start)) * g.plotWidth;
}

export function yOf(rect: Rect, v: number, min: number, max: number): number {
    return rect.top + rect.height - ((v - min) / (max - min)) * rect.height;
}

/** Index of the plot or lane under y, for knowing where a pointer is. */
export function hit(rects: Rect[], x: number, y: number): number {
    return rects.findIndex((r) => x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height);
}

/** Why the chart shows a plot per unit although one plot was asked for. */
export type AutoStacked = 'narrow' | 'many';

/**
 * Axis layout and geometry for a chart of the given size. Unit axes side by side that would
 * leave too little room to plot (many units on a phone) are stacked instead, one plot per
 * unit with its own readable axis ('narrow': one plot cannot be shown). More than three units
 * are stacked too, a plot per unit reading better than two scales a side ('many'), unless one
 * plot was picked by hand (`keepOne`). Drawing and pointer use this one result.
 */
export function arrange(pens: AxisPen[], start: number, end: number, stacked: boolean,
    manual: Record<string, AxisScale>, width: number, height: number,
    mode: PlotMode = 'unit', keepOne = false, minPlot = MIN_PLOT, conditionRows = 0): { layout: AxisLayout; geometry: Geometry; autoStacked?: AutoStacked } {
    let layout = layoutAxes(pens, start, end, stacked, manual, mode);
    const laneLabel = layout.lanes.length ? 8 : 0;
    let g = geometry(width, height, layout, laneLabel, minPlot, conditionRows);
    if (!stacked && layout.axes.length > 1) {
        // (Also more than two axes on a phone: each unit gets its own plot and the plot its width.)
        const narrow = g.plotWidth < Math.max(120, width * 0.45) || (width < 640 && layout.axes.length > 2);
        const reason: AutoStacked | undefined = narrow ? 'narrow' : layout.axes.length > 3 && !keepOne ? 'many' : undefined;
        if (reason) {
            layout = layoutAxes(pens, start, end, true, manual);
            g = geometry(width, height, layout, laneLabel, minPlot, conditionRows);
            return { layout, geometry: g, autoStacked: reason };
        }
    }
    return { layout, geometry: g };
}

/**
 * The one rule the Plots menu and the chart settings show: whether One plot can be picked, and
 * the note under the choices. Too narrow: it cannot. Many units: it can, and is then kept.
 */
export function plotChoice(autoStacked: AutoStacked | undefined): { singleDisabled: boolean; note: string | null } {
    if (autoStacked === 'narrow') {
        return { singleDisabled: true, note: 'Too narrow for the unit axes side by side: shown a plot per unit.' };
    }
    if (autoStacked === 'many') {
        return { singleDisabled: false, note: 'More than three units: shown a plot per unit. Pick One plot to keep them together.' };
    }
    return { singleDisabled: false, note: null };
}
