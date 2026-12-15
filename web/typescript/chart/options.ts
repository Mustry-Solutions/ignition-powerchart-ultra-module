/**
 * The ECharts option for a chart: grids from the geometry, one y axis per unit, lanes for
 * discrete pens, min/max bands, comparison lines, bad-quality bands, notes and alarms.
 * Built from plain data so it can be checked without a browser.
 */
import { AxisLayout } from './axes';
import { COMPARE_DASHES, compareColor, CompareCurve, laneStrips, REF_DASH } from './compare';
import { segments, STATE_PALETTE, stateColor, StateColors } from './discrete';
import { Geometry } from './layout';
import { levelsAt, LIMIT_FLAG_ROOM, limitBreach, limitExcursions, limitInk, limitPieces, limitTimePieces, layoutLimitLabels, MAX_TIME_PIECES, ResolvedLimits, stepped } from './limits';
import { barOverflows } from './bars';
import { barSeries, capSeries, compareBarSeries } from './barSeries';
import { alpha, BLUR, EMPHASIS, group, PROVISIONAL_OPACITY } from './draw';
import { fadeOf, Ink, LIGHT_INK, themed } from './ink';
import { excursionSeries, limitDrawing, LimitDrawing, limitSeries } from './limitSeries';
import { barRects, spacedMarks, storedOnly } from './marks';
import { badPeriods, ownRead, PenData, windowOf } from './series';
import { MarkerMode, Note } from './state';
import type { Capsule } from './conditions';
import { Cut, cutText, ScaleTick } from './timeScale';
import { chooseStep, labels, ticks } from './timeAxis';

export { PROVISIONAL_OPACITY };

/** A line's points with no marker on the rows a view only draws (held in from before a capsule or on to its end). */
function unmarked(points: Array<[number, number | null]>, drawnOnly: number[] | undefined): Array<[number, number | null] | { value: [number, number | null]; symbol: 'none' }> {
    if (!drawnOnly?.length) return points;
    const skip = new Set(drawnOnly);
    return points.map((p) => (skip.has(p[0]) ? { value: p, symbol: 'none' as const } : p));
}

export interface RenderPen {
    id: string;
    name: string;
    unit: string;
    format?: string;
    color: string;
    dash: 'solid' | 'dashed' | 'dotted';
    /** Its line's width in pixels; unset: 2. */
    width?: number;
    visible: boolean;
    discrete: boolean;
    line: 'linear' | 'step';
    /** How a numeric pen is drawn. Unset: a line. */
    style?: 'line' | 'area' | 'bar' | 'points';
    /** Its data (never provisional slices: see preview). */
    data?: PenData;
    /**
     * A read's provisional slices drawn in its data's place until the read's own answer comes
     * (series.previews): only the chart's drawing takes them (chartModel), anything that says or works out
     * a value has its data, and a pen with one says it loads.
     */
    preview?: PenData;
    /** Its comparison curves, one per comparison that has data for it. */
    compare?: CompareCurve[];
    states?: Record<string, string>;
    /** Colours set for its states, by layer: the binding's, the chart's, the configuration's (PenFacts.stateColors). */
    stateColors?: StateColors;
    /**
     * A step lane's header: its label fitted to the lane, and the colour key of the states in its
     * data (up to five, then how many more).
     */
    laneHead?: { label: string; key: Array<{ text: string; color: string }>; more: number };
    /** The limits it shows (a numeric pen), with how they are drawn. */
    limits?: ResolvedLimits;
    /**
     * A condition: its periods, drawn in a lane at the top and as light shading over the plots
     * (`row` false: neither, as in Capsule Time, where every period starts at the same place).
     */
    condition?: { capsules: Capsule[]; row?: false };
}

/** Whether a pen is a condition drawn as a row at the top (and as shading over the plots). */
export function drawsConditionRow(p: RenderPen): boolean {
    return !!p.condition && p.visible && p.condition.row !== false;
}

/**
 * Whether two lists of pens draw the same chart: the same pens with the same settings, the same
 * data and comparison curves (by identity: data is replaced, never changed in place) and equal
 * states, state colours and limits (rebuilt on every render, so compared by content). The chart's
 * option is built again only when they differ, so a limit read again from its tag (a new alarm
 * setpoint) or bars that finished loading reach the chart without any other change.
 */
export function sameRenderPens(a: readonly RenderPen[], b: readonly RenderPen[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    const json = (x: unknown) => (x === undefined ? '' : JSON.stringify(x));
    for (let i = 0; i < a.length; i++) {
        const p = a[i];
        const q = b[i];
        if (p.id !== q.id || p.name !== q.name || p.unit !== q.unit || p.format !== q.format || p.color !== q.color
            || p.dash !== q.dash || p.width !== q.width || p.visible !== q.visible || p.discrete !== q.discrete || p.line !== q.line
            || p.style !== q.style || p.data !== q.data || p.preview !== q.preview || p.compare !== q.compare || p.condition?.capsules !== q.condition?.capsules
            || p.condition?.row !== q.condition?.row) return false;
        if (json(p.states) !== json(q.states) || json(p.stateColors) !== json(q.stateColors) || !sameLimits(p.limits, q.limits)
            || json(p.laneHead) !== json(q.laneHead)) return false;
    }
    return true;
}

/**
 * Two pens' limits the same: by content, a level that follows a pen by its steps' identity (made once
 * per data, see PowerChartUltra's limitSteps, and as long as a pen's data).
 */
function sameLimits(a: ResolvedLimits | undefined, b: ResolvedLimits | undefined): boolean {
    if (a === b) return true;
    if (!a || !b || a.levels.length !== b.levels.length) return false;
    const plain = (r: ResolvedLimits) => JSON.stringify({ ...r, levels: r.levels.map(({ steps: _s, ...l }) => l) });
    return a.levels.every((l, i) => l.steps === b.levels[i].steps) && plain(a) === plain(b);
}

export interface AlarmEvent {
    path: string;
    name: string;
    label: string;
    priority: string;
    priorityLevel: number;
    active: number;
    ack?: number;
    clear?: number;
}

/**
 * Where a pen's last value is held to: on a chart that is not live and no view, up to when its own read was made
 * when that is newer than the chart's last whole read (series.ownRead: the chart's is the read before's until every
 * pen came, and none on the first), provisional slices alike; else the chart's `until`.
 */
export function heldTo(d: PenData, input: Pick<RenderInput, 'until' | 'readAsOf' | 'now' | 'live' | 'scale'>, end: number): number {
    if (input.scale || input.live || !ownRead(d, input.readAsOf)) return input.until;
    return Math.min(end, input.now ?? d.readAt, d.readAt);
}

export interface RenderInput {
    pens: RenderPen[];
    layout: AxisLayout;
    geometry: Geometry;
    start: number;
    end: number;
    /** Where the last value of a pen is held to: now for a live chart, else the end. */
    until: number;
    /** When the chart's last whole read was made (none before the first): a pen read since is held to its own (heldTo). */
    readAsOf?: number;
    /** The clock (a bar holding it is still filling); `until` when not given. */
    now?: number;
    /** The view's end follows the clock. */
    live?: boolean;
    tz: string;
    markers: MarkerMode;
    band: boolean;
    notes: Note[];
    alarms: AlarmEvent[];
    /** The colours it is drawn with (the component's theme and styles); the light theme's when not given. */
    ink?: Ink;
    /** Chain View or Capsule Time: the axis's own ticks, and the cuts between capsules (grey bands that say how long). */
    scale?: { ticks: ScaleTick[]; cuts: Cut[] };
    /**
     * The title of an axis that shows one pen (its label fitted to the room it has, with its unit:
     * chartModel's axisTitles), by yAxisId; an axis not named here says its unit.
     */
    axisTitles?: Record<string, string>;
}

/** The one key of a y axis among the plots: its plot and its key there. */
export function yAxisId(a: { plot: number; key: string }): string {
    return `${a.plot}\u0000${a.key}`;
}

/** The pen an axis shows alone (visible, not a step lane), if it shows one alone. */
export function soloPen<P extends { id: string; visible: boolean; discrete: boolean }>(pens: P[], a: { penIds: string[] }): P | undefined {
    const shown = pens.filter((p) => a.penIds.includes(p.id) && p.visible && !p.discrete);
    return shown.length === 1 ? shown[0] : undefined;
}

/** Alarm colours from the status palette, by Ignition priority (0 diagnostic .. 4 critical). */
export function alarmColor(level: number, ink: Ink = LIGHT_INK): string {
    return level >= 4 ? ink.critical : level === 3 ? ink.serious : level === 2 ? ink.warning : ink.muted;
}

/** The same, as the page's styles have them (the alarm list). */
export function alarmCss(level: number): string {
    return `var(--pcu-${level >= 4 ? 'critical' : level === 3 ? 'serious' : level === 2 ? 'warning' : 'ink-3'})`;
}

/** Line points of a pen in the window (plus one each side), the last value held to `until`. */
export function linePoints(d: PenData, start: number, end: number, until: number): Array<[number, number | null]> {
    let [a, b] = windowOf(d.t, start, end);
    if (a > 0) a--;
    if (b < d.t.length) b++;
    const out: Array<[number, number | null]> = [];
    for (let i = a; i < b; i++) {
        const v = d.v[i];
        const bad = d.q ? d.q[i] === 2 : false;
        out.push([d.t[i], typeof v === 'number' && !bad ? v : null]);
    }
    const last = out[out.length - 1];
    if (last && last[0] < until && b >= d.t.length && last[1] !== null) {
        out.push([Math.min(until, end), last[1]]);
    }
    return out;
}

/**
 * Line points up to `at`: later points dropped, the line ended at `at` with the value
 * between the last point and the next (a line), or the last value (steps); a gap (null)
 * on either side ends it at the last point instead, as an x-trace reading there does.
 */
export function clipPoints(points: Array<[number, number | null]>, at: number, linear: boolean): Array<[number, number | null]> {
    const i = points.findIndex((p) => p[0] > at);
    if (i < 0) return points;
    const out = points.slice(0, i);
    const last = out[out.length - 1];
    const next = points[i];
    if (last && last[0] < at && last[1] !== null) {
        if (!linear) out.push([at, last[1]]);
        else if (next[1] !== null) out.push([at, last[1] + ((next[1] - last[1]) * (at - last[0])) / (next[0] - last[0])]);
    }
    return out;
}

function bandPoints(d: PenData, start: number, end: number, held = Infinity): { lo: Array<[number, number | null]>; span: Array<[number, number | null]> } {
    let [a, b] = windowOf(d.t, start, Math.min(end, held));
    if (a > 0) a--;
    if (b < d.t.length && d.t[b] <= held) b++;
    const lo: Array<[number, number | null]> = [];
    const span: Array<[number, number | null]> = [];
    for (let i = a; i < b; i++) {
        const mn = d.min?.[i];
        const mx = d.max?.[i];
        // A bad reading has no band either: it is a gap like the line.
        const bad = d.q ? d.q[i] === 2 : false;
        if (!bad && typeof mn === 'number' && typeof mx === 'number') {
            lo.push([d.t[i], mn]);
            span.push([d.t[i], mx - mn]);
        } else {
            lo.push([d.t[i], null]);
            span.push([d.t[i], null]);
        }
    }
    return { lo, span };
}

/**
 * Decimals for an axis's labels: those of the tick step the axis picks (a 1, 2, 3 or 5 times a
 * power of ten over the range split in about `splits`), the same for every label.
 */
export function axisDecimals(range: number, splits = 5): number {
    if (!(range > 0)) return 0;
    const raw = range / splits;
    const e = Math.floor(Math.log10(raw));
    const f = raw / 10 ** e;
    const exp = f < 7 ? e : e + 1;
    return Math.max(0, Math.min(8, -exp));
}

/** An axis label with exactly `decimals` decimals, so the labels of one axis line up. */
export function formatAxis(v: number, decimals: number): string {
    const s = v.toFixed(decimals);
    const [i, f] = s.split('.');
    const neg = i.startsWith('-');
    const body = (neg ? i.slice(1) : i).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const out = (neg ? '-' : '') + body + (f ? '.' + f : '');
    return out === '-0' ? '0' : out;
}

function showSymbols(mode: MarkerMode, points: number, plotWidth: number): boolean {
    if (mode === 'on') return true;
    if (mode === 'off') return false;
    return points > 0 && points <= plotWidth / 10;
}

export function buildOption(input: RenderInput): Record<string, unknown> {
    const { geometry: g, layout, start, end, tz } = input;
    const ink = input.ink ?? LIGHT_INK;
    const fade = fadeOf(ink);
    // (A narrow chart keeps at least three time labels: closer together, they still fit.)
    const step = chooseStep(end - start, g.plotWidth, g.plotWidth < 420 ? Math.max(44, Math.min(90, g.plotWidth / 5)) : 90);
    const tickTimes = ticks(start, end, step, tz);
    // A label is centred on its tick; one that would run off the canvas is left out (its
    // tick and grid line stay) rather than cut off. A tick on the range's very start or end (a
    // day, Yesterday's midnights) has its label drawn inward from it instead, so every chart of
    // that range shows it, whatever room its axes leave. The labels are made for the ticks that
    // keep one, so the first label shown carries the date.
    const atStart = tickTimes.length > 0 && tickTimes[0] === start;
    const atEnd = tickTimes.length > 0 && tickTimes[tickTimes.length - 1] === end;
    const fits = (t: number, text: string) => {
        const x = g.plotLeft + ((t - start) / (end - start)) * g.plotWidth;
        const w = Math.max(...text.split('\n').map((l) => l.length)) * 6.2 + 4;
        if (atStart && t === start) return x + w <= g.width;
        if (atEnd && t === end) return x - w >= 0;
        return x - w / 2 >= 0 && x + w / 2 <= g.width;
    };
    let labelled = tickTimes;
    let tickLabels = labels(labelled, step, tz);
    for (let i = 0; i < 3; i++) {
        const keep = labelled.filter((t, j) => fits(t, tickLabels[j]));
        if (keep.length === labelled.length) break;
        labelled = keep;
        tickLabels = labels(labelled, step, tz);
    }
    let labelOf = new Map<number, string>(labelled.map((t, i) => [t, fits(t, tickLabels[i]) ? tickLabels[i] : '']));
    // A view's axis has ticks of its own: a capsule's start with its date and time (in bold), the
    // times of day inside it; or the time since each start. A label that runs into the one before is left out.
    if (input.scale) {
        tickTimes.length = 0;
        labelOf = new Map();
        let lastRight = -Infinity;
        for (const tk of input.scale.ticks) {
            tickTimes.push(tk.x);
            const x = g.plotLeft + ((tk.x - start) / Math.max(1, end - start)) * g.plotWidth;
            const w = tk.label.length * (tk.strong ? 6.8 : 6.2) + 6;
            const left = tk.strong ? x : x - w / 2;
            const show = left >= lastRight && left + w <= g.width;
            labelOf.set(tk.x, show ? (tk.strong ? `{b|${tk.label}}` : tk.label) : '');
            if (show) lastRight = left + w;
        }
    }

    const rects = [...g.plots, ...g.lanes];
    // Exactly these rectangles: ECharts 6 would otherwise shrink a grid to fit its axis
    // labels, and the pointer (x-trace, box zoom) maps times on the rectangles given here.
    const grids = rects.map((r) => ({ left: r.left, top: r.top, width: r.width, height: r.height, containLabel: false,
        outerBoundsMode: 'none' }));
    const last = rects.length - 1;
    const xAxis = rects.map((_, i) => ({
        type: 'value',
        gridIndex: i,
        min: start,
        max: end,
        axisLine: { show: i === last, lineStyle: { color: ink.muted } },
        axisTick: { show: i === last, customValues: tickTimes, lineStyle: { color: ink.muted } },
        axisLabel: {
            show: i === last,
            customValues: tickTimes,
            formatter: (v: number) => labelOf.get(v) ?? '',
            color: ink.secondary,
            fontSize: 11,
            lineHeight: 14,
            hideOverlap: true,
            ...(atStart && !input.scale ? { alignMinLabel: 'left' } : {}),
            ...(atEnd && !input.scale ? { alignMaxLabel: 'right' } : {}),
            ...(input.scale ? { rich: { b: { fontWeight: 600, color: ink.primary, fontSize: 11, align: 'left' } } } : {})
        },
        splitLine: { show: true, lineStyle: { color: ink.grid, width: 1 } },
        axisPointer: { show: true, label: { show: false } }
    }));

    const soloColor = (a: { penIds: string[] }) => soloPen(input.pens, a)?.color;
    const sharedPens = (a: { penIds: string[] }) => input.pens.filter((p) => a.penIds.includes(p.id) && p.visible && !p.discrete);
    const swatches = (a: { penIds: string[] }) => Object.fromEntries(sharedPens(a).map((p, k) =>
        [`s${k}`, { color: p.color, fontSize: 10, padding: [0, 2, 0, 0] }]));
    const yAxis: Record<string, unknown>[] = [];
    // One y axis per unit per plot: the same unit can sit in two plots (a plot per pen).
    const axisIndex = new Map<string, number>();
    const axisId = yAxisId;
    layout.axes.forEach((a) => {
        // (An axis of one pen is named after it, a square in its colour before the name, and wears that colour on its
        // line; its name and labels keep the theme's text colour, which any pen colour may not stand out against. In one
        // plot, the one nearest the plot runs inward, over the plot, where there is room for a name.)
        const solo = soloColor(a);
        const title = solo ? input.axisTitles?.[axisId(a)] : undefined;
        const inward = !!title && layout.plots === 1 && a.slot === 0;
        axisIndex.set(axisId(a), yAxis.length);
        const splits = Math.max(2, Math.min(6, Math.floor((g.plots[a.plot]?.height ?? 200) / 32)));
        const decimals = axisDecimals(a.max - a.min, splits);
        yAxis.push({
            type: 'value',
            gridIndex: a.plot,
            position: a.side,
            offset: a.slot * 58,
            min: a.min,
            max: a.max,
            scale: true,
            // About one label per 32 px of plot height: a short plot on a phone gets two or three, not seven.
            splitNumber: splits,
            // Several pens on one axis: a square in each pen's colour before the unit (strokes ran into one).
            name: title !== undefined ? `{s0|■} ${title}` : (sharedPens(a).length > 1 ? sharedPens(a).map((_, k) => `{s${k}|■}`).join('') + ' ' : '') + a.unit,
            // Stacked plots sit close together: the unit runs along the axis, so it never
            // lands on the labels of the plot above.
            ...(layout.plots > 1
                ? { nameLocation: 'middle', nameRotate: a.side === 'left' ? 90 : -90, nameGap: 44,
                    nameTextStyle: { color: ink.secondary, fontSize: 11, rich: swatches(a) } }
                // (Above the conditions' rows, which sit between it and its plot.)
                : { nameLocation: 'end', nameGap: 8 + (g.conditions.length ? g.plots[0].top - g.conditions[0].top : 0),
                    nameTextStyle: { color: ink.secondary, fontSize: 11,
                        align: (a.side === 'left') !== inward ? 'right' : 'left', rich: swatches(a) } }),
            // An axis of one pen wears that pen's colour on its line, so it is clear whose it is.
            axisLine: { show: true, lineStyle: { color: soloColor(a) ?? (a.manual ? ink.primary : ink.muted), width: a.manual || soloColor(a) ? 2 : 1 } },
            axisTick: { show: true, lineStyle: { color: ink.muted } },
            axisLabel: { color: ink.secondary, fontSize: 11, formatter: (v: number) => formatAxis(v, decimals),
                showMinLabel: false, showMaxLabel: false },
            splitLine: { show: a.slot === 0 && a.side === 'left', lineStyle: { color: ink.grid } },
            axisPointer: { show: false }
        });
    });
    // Lanes: a hidden 0..1 axis each.
    const laneAxis: number[] = [];
    layout.lanes.forEach((_, i) => {
        laneAxis.push(yAxis.length);
        yAxis.push({ type: 'value', gridIndex: g.plots.length + i, min: 0, max: 1, show: false });
    });

    // Limits: each pen's drawn on its axis, then the labels of each plot laid out together (every pen
    // and axis of the plot), so none covers another, and clear of the note flags at the top of the plot
    // where a flag sits above them.
    const limitDraw = new Map<string, LimitDrawing>();
    for (const pen of input.pens) {
        const axis = !pen.discrete && pen.visible && pen.limits?.levels.length ? layout.axes.find((a) => a.penIds.includes(pen.id)) : undefined;
        if (!axis || (!pen.data && !pen.compare?.length)) continue;
        // (Several pens on its plot, on one axis or two: each label says whose it is.)
        const onPlot = input.pens.filter((p) => p.visible && !p.discrete && layout.axes.some((a) => a.plot === axis.plot && a.penIds.includes(p.id)));
        limitDraw.set(pen.id, limitDrawing(pen, pen.limits!, axis, g.plots[axis.plot]?.height ?? 200, onPlot.length > 1, g.plotWidth * 0.3,
            { start, end }));
    }
    // (Note flags as the chart puts them: a note on a pen on that pen's plot, any other on the first;
    // per plot, pixels from its left.)
    const pxPerMs = g.plotWidth / Math.max(1, end - start);
    // (Each as where its flag is and where its period ends, the title of a period beside the flag.)
    const flagsOn = (i: number): Array<[number, number]> => input.notes.filter((n) => {
        if ((n.t2 ?? n.t) < start || n.t > end) return false;
        const lane = n.penId !== undefined ? layout.lanes.indexOf(n.penId) : -1;
        const onPlot = n.penId === undefined || lane >= 0 ? (n.penId === undefined ? 0 : -1)
            : layout.axes.find((a) => a.penIds.includes(n.penId!))?.plot ?? 0;
        return onPlot === i;
    }).map((n): [number, number] => [(Math.max(n.t, start) - start) * pxPerMs, (Math.min(n.t2 ?? n.t, end) - start) * pxPerMs]);
    g.plots.forEach((plot, i) => {
        const here = input.pens.filter((p) => limitDraw.has(p.id) && layout.axes.find((a) => a.penIds.includes(p.id))?.plot === i);
        const labels = here.flatMap((p) => limitDraw.get(p.id)!.labels);
        if (!labels.length) return;
        const reach = Math.max(...labels.map((l) => l.width)) + 3 + 20;
        const flagged = flagsOn(i).some(([x]) => x < reach);
        const byId = new Map(labels.map((l) => [l.id, l]));
        for (const spot of layoutLimitLabels(labels, plot.height, flagged ? LIMIT_FLAG_ROOM : 0)) {
            const first = byId.get(spot.ids[0])!;
            first.top = spot.top;
            for (const id of spot.ids.slice(1)) {
                // (Too many for a low plot: joined to the one before.)
                first.texts.push(...byId.get(id)!.texts);
                byId.get(id)!.top = undefined;
            }
        }
    });

    const series: Record<string, unknown>[] = [];
    const visualMaps: Record<string, unknown>[] = [];
    for (const pen of input.pens) {
        // (A condition is drawn in its row at the top and as shading, below.)
        if (pen.condition) continue;
        // (A pen whose data is not here yet can still have its comparison drawn.)
        const curves = pen.compare ?? [];
        if (!pen.visible || (!pen.data && !curves.length)) continue;
        if (pen.discrete) {
            const lane = layout.lanes.indexOf(pen.id);
            if (lane < 0) continue;
            // With comparisons the lane splits: the states now on top, each earlier period
            // below in a lighter strip of its own, so all read at the same x. When the strips
            // would be too thin to see, the lane shows now only and the x-trace the rest.
            const strips = laneStrips(g.lanes[lane]?.height ?? 0, curves.length);
            const split = curves.length > 0 && strips !== null;
            const laneOf = (id: string, d: PenData, top: number, bottom: number, opacity: number,
                name: string) => {
                const segs = segments(d, start, end, Math.min(heldTo(d, input, end), d.heldUntil ?? Infinity), pen.states, pen.format);
                return {
                    id,
                    name,
                    type: 'custom',
                    emphasis: EMPHASIS,
                    xAxisIndex: g.plots.length + lane,
                    yAxisIndex: laneAxis[lane],
                    silent: true,
                    animation: false,
                    clip: true,
                    // The text and colour columns are text: a first state such as "001" must not
                    // make ECharts read the column as numbers ("1", NaN for "A03").
                    dimensions: ['from', 'to', 'y', { name: 'text', type: 'ordinal' }, { name: 'fill', type: 'ordinal' }, 'bad'],
                    encode: { x: [0, 1], y: 2 },
                    data: segs.map((sg) => [sg.start, sg.end, 0.5, sg.text, sg.bad ? ink.critical : themed(stateColor(sg.value, pen.states, STATE_PALETTE, pen.stateColors), ink), sg.bad ? 1 : 0]),
                    renderItem: (_params: unknown, api: any) => {
                        const x0 = api.coord([api.value(0), 0])[0];
                        const x1 = api.coord([api.value(1), 0])[0];
                        const r = g.lanes[lane];
                        const y = r.top + 2 + (r.height - 4) * top;
                        const h = Math.max(2, (r.height - 4) * (bottom - top) - (split ? 1 : 0));
                        const w = Math.max(1, x1 - x0);
                        const fill = api.value(4) as string;
                        const text = String(api.value(3));
                        const bad = api.value(5) === 1;
                        const children: any[] = [{
                            type: 'rect',
                            shape: { x: x0, y, width: w, height: h, r: 2 },
                            style: { fill: bad ? alpha(ink.critical, 0.18) : fill, stroke: bad ? ink.critical : ink.surface,
                                lineWidth: 1, lineDash: bad ? [3, 2] : undefined, opacity },
                            blur: { style: { opacity: fade * opacity } }
                        }];
                        const tx = x0 + 4;
                        if (h >= 10 && x1 - tx > text.length * 6.5 + 4) {
                            children.push({
                                type: 'text',
                                style: { text, x: tx, y: y + h / 2, verticalAlign: 'middle',
                                    fill: fill === ink.stateOff || bad || opacity < 1 ? ink.primary : ink.onFill, fontSize: 11 },
                                blur: { style: { opacity: fade } }
                            });
                        }
                        return group(children);
                    }
                };
            };
            if (pen.data) series.push(laneOf(`lane:${pen.id}`, pen.data, 0, split ? strips![0][1] : 1, 1, pen.name));
            if (split) {
                curves.forEach((c, k) => {
                    // (The first keeps the id it always had; each one lighter than the one before.)
                    series.push(laneOf(c.index === 0 ? `lanecmp:${pen.id}` : `lanecmp${c.index}:${pen.id}`, c.data, strips![k + 1][0],
                        strips![k + 1][1], 0.45 - 0.07 * k, `${pen.name} (${c.label})`));
                });
            }
            continue;
        }
        const axis = layout.axes.find((a) => a.penIds.includes(pen.id));
        if (!axis) continue;
        const yi = axisIndex.get(axisId(axis))!;
        const lim = pen.limits?.levels.length ? pen.limits : undefined;
        // (Beyond a limit the line takes the limit's colour: a piecewise visual map on its values.)
        // (Not on provisional slices, which may yet be bad: the line keeps its colour until its own answer.
        // Limits that change over time, a level following a pen: on its times instead, see below.)
        const provisional = !!pen.data?.provisional;
        const overTime = !!lim && stepped(lim.levels);
        const pieces = lim?.outside && !overTime && !provisional ? limitPieces(lim.levels, [axis.min, axis.max], ink) : [];
        // A bar pen's comparisons are bars of the earlier periods (read with the pen's own period and
        // value), never a line of earlier values beside them.
        // (An earlier bar is never still filling: drawn as of the end of time.)
        const compareBar = (c: CompareCurve) => compareBarSeries(pen, c, axis.plot, yi,
            barRects(c.data, start, end, input.until, g.plotWidth, Infinity, Infinity, false));
        const compareBars = () => curves.filter((c) => c.data.ends).map(compareBar);
        // Capsule Time: each older period a solid line in its own colour (the capsule's, the same on every pen);
        // a reference period thicker and dashed, in the pen's own colour.
        const curveSeries = (c: CompareCurve): Record<string, unknown> => {
            const capsule = c.source === 'capsule';
            return {
                // (The first keeps the id it always had.)
                id: c.ref ? `ref${c.index}:${pen.id}` : capsule ? `cap${c.index}:${pen.id}` : c.index === 0 ? `cmp:${pen.id}` : `cmp${c.index}:${pen.id}`,
                name: `${pen.name} (${c.label})`,
                type: 'line',
                xAxisIndex: axis.plot,
                yAxisIndex: yi,
                // Not drawn past what was read (or what its binding covers).
                data: clipPoints(linePoints(c.data, start, end, Math.min(end, c.data.heldUntil ?? Infinity)),
                    c.data.heldUntil ?? Infinity, pen.line !== 'step'),
                showSymbol: false,
                step: pen.line === 'step' ? 'end' : false,
                connectNulls: false,
                animation: false,
                silent: true,
                // Each comparison its own dash and a lighter shade of the pen's colour.
                lineStyle: c.ref ? { color: pen.color, width: (pen.width ?? 1.5) + 1.5, type: REF_DASH, opacity: 0.85 }
                    : capsule ? { color: c.color ?? pen.color, width: 1.5, type: 'solid', opacity: 1 }
                    : { color: compareColor(pen.color, c.index), width: 1.5, type: COMPARE_DASHES[c.index % COMPARE_DASHES.length], opacity: 0.9 },
                emphasis: EMPHASIS,
                blur: BLUR,
                z: 2
            };
        };

        // (In a view, its older capsules and reference periods as their lines, as for any pen: viewData lays them.)
        const viewCurves = () => curves.filter((c) => !c.data.ends && (c.source === 'capsule' || c.ref)).map(curveSeries);
        if (pen.style === 'bar' && !pen.data) {
            series.push(...compareBars(), ...viewCurves());
            continue;
        }
        if (pen.data) {
        const until = heldTo(pen.data, input, end);
        const held = Math.min(until, pen.data.heldUntil ?? Infinity);
        // (Cut where its values are held to, such as a calculation over a comparison.)
        const points = pen.data.heldUntil !== undefined
            ? clipPoints(linePoints(pen.data, start, end, held), pen.data.heldUntil, pen.line !== 'step')
            : linePoints(pen.data, start, end, held);
        // (Bad periods end where the values are held to, as the line does. None of provisional slices: a slice's
        // quality is not where in it a fault began, which the read's own answer says; its gaps break the line still.)
        const bad = pen.data.provisional ? [] : badPeriods(pen.data, held).map(([a, b]): [number, number] => [a, Math.min(b, pen.data!.heldUntil ?? Infinity)])
            .filter(([a, b]) => b >= start && a <= end && a <= b);
        const symbols = showSymbols(input.markers, points.length, g.plotWidth);
        // (A read's provisional slices, lighter until its own answer comes.)
        const light = pen.data.provisional ? PROVISIONAL_OPACITY : 1;
        // (Not under bars or points: between separate marks the band reads as stray lines.)
        if (input.band && pen.data.mode === 'agg' && pen.data.min && pen.data.max && pen.style !== 'bar' && pen.style !== 'points') {
            // (Not past where its values are held to, as the line.)
            const { lo, span } = bandPoints(pen.data, start, end, pen.data.heldUntil ?? Infinity);
            const stack = `band:${pen.id}`;
            series.push({ id: `bandlo:${pen.id}`, type: 'line', xAxisIndex: axis.plot, yAxisIndex: yi, data: lo,
                stack, stackStrategy: 'all', symbol: 'none', lineStyle: { opacity: 0 }, silent: true, animation: false,
                step: pen.line === 'step' ? 'end' : false, tooltip: { show: false }, z: 1 });
            series.push({ id: `band:${pen.id}`, type: 'line', xAxisIndex: axis.plot, yAxisIndex: yi, data: span,
                stack, stackStrategy: 'all', symbol: 'none', lineStyle: { opacity: 0 }, areaStyle: { color: alpha(pen.color, 0.18 * light) },
                blur: { areaStyle: { opacity: 0.2 } },
                silent: true, animation: false, step: pen.line === 'step' ? 'end' : false, tooltip: { show: false }, z: 1 });
        }
        const style = pen.style ?? 'line';
        // (Points are the stored points only, not the line's last value held on to the end, at one
        // spacing, so a live tail of close values draws as the history before it. Bars likewise, as
        // rectangles in time: see barRects.)
        const marks = style === 'points' ? spacedMarks(...storedOnly(pen.data), start, end, held, g.plotWidth) : null;
        const rects = style === 'bar' ? barRects(pen.data, start, end, until, g.plotWidth, held, input.now ?? input.until, !!input.live) : null;
        if (rects) {
            // (Provisional slices: no limit colour and no value written past the axis, as they may yet be bad.)
            series.push(barSeries(pen, axis.plot, yi, rects, bad, start, end, lim?.outside && !pen.data.provisional ? lim.levels : [], ink));
            const caps = pen.data.provisional ? [] : barOverflows(rects, axis.min, axis.max);
            if (caps.length) series.push(capSeries(pen, axis.plot, yi, caps, pen.unit, flagsOn(axis.plot), ink));
            if (limitDraw.has(pen.id)) series.push(...limitSeries(pen, limitDraw.get(pen.id)!, axis, yi, start, ink));
            series.push(...compareBars(), ...viewCurves());
            continue;
        }
        // (A colour set here would win over the visual map's: left out when the limits colour the line.
        // One piece for every value, from levels out of order, is simply the line's colour: ECharts
        // draws no gradient without a bound.)
        const whole = pieces.length === 1 && pieces[0].gt === undefined && pieces[0].lte === undefined;
        // (Beyond a limit, the stretch between the limit and the line shaded in the limit's colour: seen
        // by more than the line's colour, also on a pen whose own colour is close to the limit's.)
        // (Its stitch goes over the pen's line, after it.)
        let stitch: Record<string, unknown> | undefined;
        // (Limits that change over time colour the line by its times: where it is beyond the limits as they were then.)
        // (Points: each its own colour, against the levels at its own time, as its x-trace says; no pieces between them.)
        const timePieces = lim?.outside && overTime && !provisional && style !== 'points' ? limitTimePieces(points, lim.levels, pen.line === 'step', ink) : [];
        const pointInk = lim?.outside && overTime && !provisional && style === 'points' ? limitInk(ink) : null;
        if (((pieces.length && !whole) || timePieces.length) && style !== 'points') {
            const [shade, over] = excursionSeries(pen, limitExcursions(points, lim!.levels, pen.line === 'step'), axis, yi, start, ink);
            series.push(shade);
            stitch = over;
        }
        // (Past MAX_TIME_PIECES the line keeps its own colour: its excursions are shaded still.)
        const byTime = timePieces.length > 0 && timePieces.length <= MAX_TIME_PIECES;
        const mapped = (pieces.length && !whole) || byTime;
        const own = mapped ? {} : { color: whole ? pieces[0].color : pen.color };
        if (byTime) {
            visualMaps.push({ type: 'piecewise', show: false, seriesIndex: series.length, dimension: 0, pieces: timePieces,
                outOfRange: { color: pen.color } });
        } else if (pieces.length && !whole) {
            visualMaps.push({ type: 'piecewise', show: false, seriesIndex: series.length, dimension: 1, pieces,
                outOfRange: { color: pen.color } });
        }
        series.push({
            id: `pen:${pen.id}`,
            name: pen.name,
            ...(style === 'points'
                    ? { type: 'scatter', symbol: 'circle', symbolSize: 5, itemStyle: { ...own, opacity: light } }
                    : { type: 'line', showSymbol: symbols, symbol: 'circle', symbolSize: 6, step: pen.line === 'step' ? 'end' : false,
                        connectNulls: false, sampling: undefined, lineStyle: { ...own, width: pen.width ?? 2, type: pen.dash, opacity: light },
                        itemStyle: { ...own, borderColor: ink.surface, borderWidth: 1, opacity: light },
                        // An area fills down to the bottom of the plot, lightly, so lines over it still read.
                        ...(style === 'area' ? { areaStyle: { color: alpha(pen.color, 0.22 * light), origin: 'start' } } : {}) }),
            xAxisIndex: axis.plot,
            yAxisIndex: yi,
            ...(light < 1 ? { pcuProvisional: true } : {}),
            data: marks ? (pointInk ? marks.data.map(([t, v]) => {
                const over = typeof v === 'number' ? limitBreach(v, levelsAt(lim!.levels, t)) : null;
                return over ? { value: [t, v], itemStyle: { color: pointInk[over.level] } } : [t, v];
            }) : marks.data) : symbols ? unmarked(points, pen.data.drawnOnly) : points,
            animation: false,
            silent: true,
            emphasis: EMPHASIS,
            blur: BLUR,
            z: style === 'area' ? 2 : 3,
            markArea: bad.length ? {
                silent: true,
                itemStyle: { color: alpha(ink.critical, 0.10), borderColor: alpha(ink.critical, 0.5), borderWidth: 0 },
                label: { show: false },
                data: bad.map(([a, b]) => [{ xAxis: Math.max(a, start) }, { xAxis: Math.min(b, end) }])
            } : undefined
        });
        if (stitch) series.push(stitch);
        }
        // (Bars have theirs pushed with them, above.)
        if (limitDraw.has(pen.id)) series.push(...limitSeries(pen, limitDraw.get(pen.id)!, axis, yi, start, ink));
        for (const c of curves) series.push(c.data.ends ? compareBar(c) : curveSeries(c));
    }

    // Notes and alarms on an empty series per plot and lane, so every plot shows them.
    const inRange = (a: number, b: number) => b >= start && a <= end;
    const shownConditions = input.pens.filter(drawsConditionRow);
    rects.forEach((_, i) => {
        const top = i === 0;
        const markLines: any[] = [];
        const markAreas: any[] = [];
        const pxPerMs = g.plotWidth / Math.max(1, end - start);
        // A label only where there is room for it, so dense notes never overlap.
        // Note labels sit above the plot, alarm labels inside it: each row keeps its own room.
        const lastLabelX: Record<'note' | 'alarm', number> = { note: -Infinity, alarm: -Infinity };
        // A range's label starts at its start; a line's label is centred on the line.
        // (align: where the label sits against its time, as it is drawn: from it, centred on it, or ending at it.)
        const roomFor = (t: number, text: string, width: number, align: 'left' | 'center' | 'right' = 'left',
            row: 'note' | 'alarm' = 'note', whole = false): boolean => {
            // (A narrow band still shows its text, cut short, down to 40 px; a note's label only whole.)
            const needed = whole ? Math.min(160, text.length * 6.5 + 8) : Math.min(160, text.length * 6.5 + 8, Math.max(40, width));
            const at = (Math.max(t, start) - start) * pxPerMs;
            const x = align === 'center' ? at - needed / 2 : align === 'right' ? at - needed : at;
            if (width < needed || x < lastLabelX[row]) return false;
            // (The room it takes is the room it is drawn in: a band's label runs on to the whole
            // text or the band's end, past the 160 px it needed to be shown at all.)
            lastLabelX[row] = x + Math.max(needed, whole ? Math.min(width, text.length * 6.5 + 14) : 0);
            return true;
        };
        const notes = input.notes.slice().sort((a, b) => a.t - b.t);
        // The plot or lane a pen is drawn in (plots first, then lanes, as rects are).
        const rectOf = (penId: string): number => {
            const lane = layout.lanes.indexOf(penId);
            if (lane >= 0) return g.plots.length + lane;
            return layout.axes.find((a) => a.penIds.includes(penId))?.plot ?? -1;
        };
        // Many periods in view (under 30 px each on average): a faint fill with no edges or labels, so
        // the trend stays readable; zoomed in, each period gets its edges and text back.
        // A range ending later than now: a thin line at now and a light tint after it, where
        // nothing has been read yet.
        if (input.until < end - 1000 && input.until > start) {
            // (Blue-grey and named, unlike a note's grey band: this part has simply not happened yet.)
            markAreas.push([{ xAxis: input.until, itemStyle: { color: alpha(ink.future, 0.11) },
                label: { show: top && (end - input.until) * pxPerMs > 70, formatter: () => 'not yet read', position: 'insideTop',
                    color: ink.secondary, fontSize: 10, distance: 18 } }, { xAxis: end }]);
            // ("last read", not "now": the line stays where the data was read until the next read.)
            markLines.push({ xAxis: input.until, lineStyle: { color: ink.secondary, type: 'dashed', width: 1 },
                label: { show: top && roomFor(input.until, 'last read', 160, 'center'), formatter: () => 'last read', position: 'end',
                    color: ink.secondary, fontSize: 10 } });
        }
        // A condition's periods: light shading in its colour over the plots, under everything else
        // (not in a view of the capsules, which shows only them: its lane says where they are).
        if (i < g.plots.length && !input.scale) {
            for (const pen of shownConditions) {
                for (const c of pen.condition!.capsules) {
                    if (!inRange(c.start, c.end)) continue;
                    markAreas.push([{ xAxis: Math.max(c.start, start), itemStyle: { color: alpha(pen.color, 0.08) } }, { xAxis: Math.min(c.end, end) }]);
                }
            }
        }
        // Chain View: each cut a narrow grey band, which says on the top plot how much time it leaves out.
        for (const cut of input.scale?.cuts ?? []) {
            if (!inRange(cut.x0, cut.x1)) continue;
            const w = (Math.min(cut.x1, end) - Math.max(cut.x0, start)) * pxPerMs;
            markAreas.push([{ xAxis: Math.max(cut.x0, start), itemStyle: { color: alpha(ink.muted, 0.22) },
                label: { show: top && w >= 11, formatter: () => cutText(cut.ms), position: 'inside', rotate: 90, color: ink.secondary, fontSize: 10 } },
            { xAxis: Math.min(cut.x1, end) }]);
        }
        const periods = notes.filter((n) => n.t2 !== undefined && inRange(n.t, n.t2)).length;
        const dense = periods > g.plotWidth / 30;
        for (const n of notes) {
            // A note on a pen is drawn on that pen's plot only (its flag shows its text there).
            if (n.penId !== undefined && rectOf(n.penId) >= 0 && rectOf(n.penId) !== i) continue;
            const color = themed(n.color ?? ink.secondary, ink);
            if (n.t2 !== undefined && inRange(n.t, n.t2)) {
                // A period of the whole chart (a batch from the view) is drawn on the plots, not
                // across the step lanes, where it would hide the states.
                if (n.penId === undefined && i >= g.plots.length) continue;
                const w = (Math.min(n.t2, end) - Math.max(n.t, start)) * pxPerMs;
                // A note's period is neutral grey with a dashed edge: colour is for pens and red for
                // alarms (its flag carries the pen's colour).
                // (A bound annotation's own colour stays on the band's edge and its flag.)
                // (A chart-wide period is a light band without a border: its flag marks where it starts.)
                const band = dense ? { color: alpha(ink.secondary, 0.045), borderWidth: 0 }
                    : n.penId !== undefined
                        ? { color: alpha(ink.secondary, 0.07), borderColor: alpha(ink.secondary, 0.45), borderWidth: 1, borderType: 'dashed' }
                        : { color: alpha(ink.secondary, 0.06), borderWidth: 0 };
                markAreas.push([{ xAxis: Math.max(n.t, start), itemStyle: band,
                    // (Its label only inside its own band, whole, on a light ground so a line under it
                    // stays apart; a band too narrow for it has its text on the flag.)
                    label: { show: top && !dense && roomFor(n.t, n.text, w, 'left', 'alarm', true), formatter: () => n.text, position: 'insideTopLeft',
                        color: ink.primary, fontSize: 11, distance: 4, offset: [2, 0], overflow: 'truncate', width: Math.max(10, w - 12),
                        backgroundColor: alpha(ink.raised, 0.85), padding: [1, 3], borderRadius: 3 } },
                { xAxis: Math.min(n.t2, end) }]);
            } else if (n.t >= start && n.t <= end) {
                // Near an edge the label runs inwards, so it is never cut off.
                const x = (n.t - start) * pxPerMs;
                const align = x > g.plotWidth - 80 ? 'right' : x < 80 ? 'left' : 'center';
                markLines.push({ xAxis: n.t, lineStyle: { color, type: 'solid', width: 1.5 },
                    label: { show: top && roomFor(n.t, n.text, 160, align), formatter: () => n.text, position: 'end', color: ink.primary,
                        fontSize: 11, align, width: 150, overflow: 'truncate' } });
            }
        }
        for (const a of input.alarms.slice().sort((x, y) => x.active - y.active)) {
            // A very short alarm is still a visible band (3 px at least).
            const until = Math.max(a.clear ?? input.until, a.active + 3 / Math.max(1e-12, pxPerMs));
            if (!inRange(a.active, until)) continue;
            const c = alarmColor(a.priorityLevel, ink);
            const aw = (Math.min(until, end) - Math.max(a.active, start)) * pxPerMs;
            // (A short alarm is drawn stronger: a faint 3 px band is easy to miss.)
            markAreas.push([{ xAxis: Math.max(a.active, start), itemStyle: { color: alpha(c, aw < 8 ? 0.45 : 0.13) },
                label: { show: top && roomFor(a.active, a.label, aw, 'left', 'alarm'), formatter: () => a.label, position: 'insideTopLeft', color: ink.primary,
                    fontSize: 10, overflow: 'truncate', width: Math.max(10, aw - 6) } },
            { xAxis: Math.min(until, end) }]);
        }
        if (!markLines.length && !markAreas.length) return;
        const yi = i < g.plots.length
            ? (layout.axes.findIndex((a) => a.plot === i) >= 0 ? axisIndex.get(axisId(layout.axes.find((a) => a.plot === i)!))! : 0)
            : laneAxis[i - g.plots.length];
        series.push({
            id: `overlay:${i}`,
            type: 'line',
            xAxisIndex: i,
            yAxisIndex: yi,
            data: [],
            silent: true,
            animation: false,
            // (Notes and alarms stay as they are while a pen is pointed at.)
            blur: { lineStyle: { opacity: 1 }, itemStyle: { opacity: 1 } },
            markLine: markLines.length ? { symbol: 'none', silent: true, animation: false, data: markLines } : undefined,
            markArea: markAreas.length ? { silent: true, animation: false, data: markAreas } : undefined
        });
    });

    // Each step lane says whose it is above its left end (never over a state), with the colour key of
    // its states after the label: 8 px squares and the states' names.
    const graphic: Array<Record<string, unknown>> = layout.lanes.map((id, i) => {
        const pen = input.pens.find((p) => p.id === id);
        const r = g.lanes[i];
        if (!pen || !r) return null;
        const head = pen.laneHead;
        const esc = (t: string) => t.replace(/[{}|]/g, ' ');
        const key = head ? head.key.map((k, j) => `  {k${j}|}{t|${esc(k.text)}}`).join('') + (head.more ? `  {t|+${head.more}}` : '') : '';
        const rich: Record<string, unknown> = {
            l: { fill: ink.secondary, font: '600 10px sans-serif' },
            t: { fill: ink.secondary, font: '10px sans-serif', padding: [0, 0, 0, 3] }
        };
        head?.key.forEach((k, j) => { rich[`k${j}`] = { backgroundColor: themed(k.color, ink), width: 8, height: 8, borderRadius: 2 }; });
        return {
            type: 'text', silent: true, z: 100, left: r.left, top: r.top - 13,
            style: { text: `{l|${esc(head?.label ?? pen.name)}}${key}`, rich, width: r.width, overflow: 'truncate' }
        };
    }).filter((x): x is NonNullable<typeof x> => x !== null);
    // Each condition's row at the top: its periods in its colour, its name before the row (or in it,
    // with no room before it), a period still open with an open end.
    const msToPx = g.plotWidth / Math.max(1, end - start);
    shownConditions.forEach((pen, k) => {
        const r = g.conditions[k];
        if (!r) return;
        graphic.push({ type: 'rect', silent: true, z: 1, shape: { x: r.left, y: r.top, width: r.width, height: r.height, r: 2 },
            style: { fill: alpha(ink.muted, 0.12) } });
        for (const c of pen.condition!.capsules) {
            if (!inRange(c.start, c.end)) continue;
            const x0 = r.left + (Math.max(c.start, start) - start) * msToPx;
            const x1 = r.left + (Math.min(c.end, end) - start) * msToPx;
            graphic.push({ type: 'rect', silent: true, z: 2, shape: { x: x0, y: r.top, width: Math.max(2, x1 - x0), height: r.height, r: 2 },
                style: { fill: pen.color, opacity: 0.85, ...(c.open ? { stroke: pen.color, lineDash: [3, 2] } : {}) } });
        }
        const room = r.left - 8;
        const name = pen.name.length * 6 > room && room > 0 ? `${pen.name.slice(0, Math.max(1, Math.floor(room / 6) - 1))}…` : pen.name;
        graphic.push(room >= 36
            ? { type: 'text', silent: true, z: 3, left: Math.max(0, r.left - 4 - Math.min(room, name.length * 6)), top: r.top,
                style: { text: name, fill: ink.secondary, font: '600 10px sans-serif', width: room, overflow: 'truncate' } }
            : { type: 'text', silent: true, z: 3, left: r.left + 3, top: r.top, style: { text: pen.name, fill: ink.primary, font: '600 10px sans-serif',
                width: Math.max(10, r.width - 6), overflow: 'truncate' } });
    });
    return {
        animation: false,
        backgroundColor: 'transparent',
        textStyle: { fontFamily: 'inherit' },
        grid: grids,
        xAxis,
        yAxis,
        series,
        ...(visualMaps.length ? { visualMap: visualMaps } : {}),
        graphic,
        axisPointer: { link: [{ xAxisIndex: 'all' }], lineStyle: { color: ink.secondary, type: 'dashed' } }
    };
}
