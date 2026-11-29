/**
 * The ECharts option for a chart: grids from the geometry, one y axis per unit, lanes for
 * discrete pens, min/max bands, comparison lines, bad-quality bands, notes and alarms.
 * Built from plain data so it can be checked without a browser.
 */
import { AxisLayout } from './axes';
import { COMPARE_DASHES, compareColor, CompareCurve, laneStrips } from './compare';
import { segments, STATE_PALETTE, stateColor } from './discrete';
import { formatValue } from './format';
import { Geometry } from './layout';
import {
    EXCURSION_STITCH, LIMIT_DASH, LIMIT_EXCURSION_FILL, LIMIT_EXCURSION_HALO, LIMIT_FILL, LIMIT_FLAG_ROOM, LIMIT_INK, LIMIT_LABEL_HEIGHT, LIMIT_NAMES, limitBands, limitBreach, Limit,
    formatLimit, LimitExcursion, limitExcursions, limitPieces, layoutLimitLabels, ResolvedLimits
} from './limits';
import { barOverflows, capLabelInset, FLAG_HALF } from './bars';
import { barRects, spacedMarks } from './marks';
import { badPeriods, PenData, windowOf } from './series';
import { MarkerMode, Note } from './state';
import { chooseStep, labels, ticks } from './timeAxis';

export interface RenderPen {
    id: string;
    name: string;
    unit: string;
    format?: string;
    color: string;
    dash: 'solid' | 'dashed' | 'dotted';
    visible: boolean;
    discrete: boolean;
    line: 'linear' | 'step';
    /** How a numeric pen is drawn. Unset: a line. */
    style?: 'line' | 'area' | 'bar' | 'points';
    data?: PenData;
    /** Its comparison curves, one per comparison that has data for it. */
    compare?: CompareCurve[];
    states?: Record<string, string>;
    /** Colours set for its states (the binding, the chart and the configuration, merged). */
    stateColors?: Record<string, string>;
    /**
     * A step lane's header: its label fitted to the lane, and the colour key of the states in its
     * data (up to five, then how many more).
     */
    laneHead?: { label: string; key: Array<{ text: string; color: string }>; more: number };
    /** The limits it shows (a numeric pen), with how they are drawn. */
    limits?: ResolvedLimits;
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
            || p.dash !== q.dash || p.visible !== q.visible || p.discrete !== q.discrete || p.line !== q.line
            || p.style !== q.style || p.data !== q.data || p.compare !== q.compare) return false;
        if (json(p.states) !== json(q.states) || json(p.stateColors) !== json(q.stateColors) || json(p.limits) !== json(q.limits)
            || json(p.laneHead) !== json(q.laneHead)) return false;
    }
    return true;
}

/**
 * Pointing at a pen in the legend: that pen stands out (ECharts emphasis, focus on its series),
 * every other series fades to 18%.
 */
const EMPHASIS = { focus: 'series', blurScope: 'global' } as const;

/**
 * A pen's bars, drawn as rectangles in time by the chart itself (a custom series): ECharts' own
 * bars widen the axis they sit on to make room, which would move them off their times. Each bar
 * reaches from zero (or the bottom of the plot when the axis does not show zero) to its value.
 * One whose period has not ended yet (still filling) is lighter, with a dashed edge; one whose
 * period the view cuts (at the left or the right edge) fades out towards that edge, as it goes on
 * outside the view. Under the line pens: a line over a bar stays in view.
 */
function barSeries(pen: RenderPen, plot: number, yi: number, rects: Array<[number, number, number, number, number]>,
    bad: Array<[number, number]>, start: number, end: number, limits: Limit[] = []): Record<string, unknown> {
    // (A bar beyond a limit is in that limit's colour, as a line is.)
    const colorOf = (v: number) => (limits.length ? limitBreach(v, limits) : null)?.level;
    return {
        id: `pen:${pen.id}`,
        name: pen.name,
        type: 'custom',
        xAxisIndex: plot,
        yAxisIndex: yi,
        // (The value sets the y axis's range; the two times are the bar's edges.)
        encode: { x: [0, 1], y: 2 },
        data: rects,
        clip: true,
        animation: false,
        silent: true,
        emphasis: EMPHASIS,
        z: 2,
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const a = api.coord([api.value(0), api.value(2)]);
            const b = api.coord([api.value(1), 0]);
            const bottom = cs.y + cs.height;
            const base = Math.max(cs.y, Math.min(bottom, b[1]));
            const w = b[0] - a[0];
            // (A small gap between neighbours, while a bar is wide enough to keep one.)
            const gap = w > 6 ? 1.5 : 0;
            const running = api.value(3) === 1;
            const cut = api.value(4) as number;
            const over = colorOf(api.value(2));
            const color = over ? LIMIT_INK[over] : pen.color;
            const strong = running ? 0.4 : 0.85;
            // (Drawn as far as the plot's edges, so a cut bar fades out where the view cuts it.)
            const x0 = Math.max(cs.x, a[0] + gap);
            const x1 = Math.min(cs.x + cs.width, b[0] - gap);
            const width = Math.max(1, x1 - x0);
            const fill = cut ? cutFill(color, strong, (cut & 1) !== 0, (cut & 2) !== 0, width) : alpha(color, strong);
            return {
                type: 'rect',
                shape: { x: x0, y: Math.min(a[1], base), width, height: Math.abs(base - a[1]),
                    r: w > 8 ? [(cut & 1) ? 0 : 2, (cut & 2) ? 0 : 2, 0, 0] : 0 },
                style: running ? { fill, stroke: color, lineWidth: 1, lineDash: [3, 2] } : { fill },
                blur: { style: { opacity: 0.18 } }
            };
        },
        markArea: bad.length ? {
            silent: true,
            itemStyle: { color: 'rgba(208,59,59,0.10)', borderColor: 'rgba(208,59,59,0.5)', borderWidth: 0 },
            label: { show: false },
            data: bad.map(([a, b]) => [{ xAxis: Math.max(a, start) }, { xAxis: Math.min(b, end) }])
        } : undefined
    };
}

/**
 * A cut bar's fill: full strength, fading out over the last 32 px (at most 60% of the bar) towards
 * each edge the view cuts, the same on either side.
 */
function cutFill(color: string, strong: number, left: boolean, right: boolean, width: number): Record<string, unknown> {
    const weak = strong * 0.2;
    const fade = Math.min(0.6, 32 / width);
    const stops = [
        { offset: 0, color: alpha(color, left ? weak : strong) },
        { offset: left ? fade : 0, color: alpha(color, strong) },
        { offset: right ? 1 - fade : 1, color: alpha(color, strong) },
        { offset: 1, color: alpha(color, right ? weak : strong) }
    ];
    return { type: 'linear', x: 0, y: 0, x2: 1, y2: 0, colorStops: stops, global: false };
}

/** The text of a bar's overflow cap: "▲ 102,138.9 so far". */
export function capText(v: number, dir: number, running: boolean, format?: string, unit?: string): string {
    return `${dir > 0 ? '▲' : '▼'} ${formatValue(v, format, unit || undefined)}${running ? ' so far' : ''}`;
}

/**
 * Bars beyond the plot (a period still filling that has outgrown the finished ones, or an axis
 * scaled by hand): at the edge where the bar is cut, a line across it and its value in a label
 * ("▲ 102,138.9 so far"), without hovering. Over the lines, so the value is never hidden. A
 * finished bar too narrow for its label keeps only the mark. `flags`: the note flags on its plot, each
 * from its flag to the end of its period (pixels from the plot's left); a label at the top goes below
 * a flag, or a period's title, it would cover.
 */
function capSeries(pen: RenderPen, plot: number, yi: number, caps: Array<[number, number, number, number, number]>,
    unit: string | undefined, flags: Array<[number, number]>): Record<string, unknown> {
    return {
        id: `barcap:${pen.id}`,
        type: 'custom',
        xAxisIndex: plot,
        yAxisIndex: yi,
        encode: { x: [0, 1] },
        data: caps,
        clip: true,
        animation: false,
        silent: true,
        emphasis: EMPHASIS,
        z: 6,
        tooltip: { show: false },
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const x0 = Math.max(cs.x, api.coord([api.value(0), 0])[0]);
            const x1 = Math.min(cs.x + cs.width, api.coord([api.value(1), 0])[0]);
            const v = api.value(2) as number;
            const running = api.value(3) === 1;
            const up = (api.value(4) as number) > 0;
            const edge = up ? cs.y : cs.y + cs.height;
            const text = capText(v, up ? 1 : -1, running, pen.format, unit);
            const tw = text.length * 6.3 + 12;
            const children: any[] = [
                { type: 'line', shape: { x1: x0 + 1, y1: edge + (up ? 1 : -1), x2: x1 - 1, y2: edge + (up ? 1 : -1) },
                    style: { stroke: pen.color, lineWidth: 3 }, blur: { style: { opacity: 0.18 } } }
            ];
            if (running || x1 - x0 >= tw) {
                const cx = Math.max(cs.x + 2 + tw / 2, Math.min(cs.x + cs.width - 2 - tw / 2, (x0 + x1) / 2));
                // (Below the note flags at the top of the plot where one, or the title of a period beside
                // its flag, would sit under the label.)
                const flagged = up && flags.some(([a, b]) => cs.x + a - FLAG_HALF < cx + tw / 2 && cs.x + b + FLAG_HALF > cx - tw / 2);
                const inset = capLabelInset(flagged);
                children.push({ type: 'text', x: cx, y: up ? edge + inset : edge - inset,
                    style: { text, align: 'center', verticalAlign: up ? 'top' : 'bottom', fill: INK.primary,
                        font: '600 11px sans-serif', backgroundColor: 'rgba(255,255,255,0.94)', borderColor: pen.color,
                        borderWidth: 1, borderRadius: 3, padding: [2, 5] },
                    blur: { style: { opacity: 0.18 } } });
            }
            return group(children);
        }
    };
}

/**
 * What a custom series draws for an item: these children and nothing else. (ECharts keeps a group's
 * old children when the new list is empty, so shading of limits since changed would stay drawn on a
 * chart that gets no further option, such as one on a range in the past.)
 */
function group(children: unknown[]): Record<string, unknown> {
    return { type: 'group', $mergeChildren: false, children };
}

const BLUR = { lineStyle: { opacity: 0.18 }, itemStyle: { opacity: 0.18 }, areaStyle: { opacity: 0.05 } };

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

export interface RenderInput {
    pens: RenderPen[];
    layout: AxisLayout;
    geometry: Geometry;
    start: number;
    end: number;
    /** Where the last value of a pen is held to: now for a live chart, else the end. */
    until: number;
    /** The clock (a bar holding it is still filling); `until` when not given. */
    now?: number;
    /** The view's end follows the clock. */
    live?: boolean;
    tz: string;
    markers: MarkerMode;
    band: boolean;
    notes: Note[];
    alarms: AlarmEvent[];
}

export const INK = { primary: '#0b0b0b', secondary: '#52514e', muted: '#8a8984', grid: '#e6e5e0', surface: '#fcfcfb' };

/** Alarm colours from the status palette, by Ignition priority (0 diagnostic .. 4 critical). */
export function alarmColor(level: number): string {
    return level >= 4 ? '#d03b3b' : level === 3 ? '#ec835a' : level === 2 ? '#fab219' : '#8a8984';
}

function alpha(hex: string, a: number): string {
    const m = /^#([0-9a-f]{6})$/i.exec(hex);
    if (!m) {
        return hex;
    }
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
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

/** A pen's limits as drawn on its axis: the lines on the plot, the bands, and its labels (laid out per plot, see limitLabelTops). */
interface LimitDrawing {
    lines: Limit[];
    bands: Array<{ level: Limit['level']; from: number; to: number }>;
    /** Labels: their rich text (labels of one pen too close together share one), where each would sit, its width. */
    labels: Array<{ id: string; texts: string[]; want: number; width: number; top?: number }>;
}

/**
 * A pen's limits on its axis: dashed lines with their level, value and unit at the plot's left end
 * (away from the newest values), and bands beyond them in the levels' fills. HiHi and LoLo are drawn
 * heavier than Hi and Lo. A limit off the axis's range is not drawn; its label sits at that edge with
 * an arrow ("HiHi 1,000 % ↑"). On a plot with several pens, each label starts with a square in its
 * pen's colour and, where the plot is wide enough (`nameRoom`, pixels), the pen's name. A high limit's
 * label sits above its line, a low one's below. Where (pixels from the plot's top) is settled for all
 * labels of a plot together, see buildOption.
 */
function limitDrawing(pen: RenderPen, lim: ResolvedLimits, axis: { min: number; max: number }, plotHeight: number,
    shared: boolean, nameRoom = 0): LimitDrawing {
    const { min, max } = axis;
    const lines = lim.draw !== 'band';
    const bands = lim.draw !== 'line';
    const h = LIMIT_LABEL_HEIGHT;
    const yOf = (v: number) => plotHeight - ((v - min) / Math.max(1e-300, max - min)) * plotHeight;
    const unit = pen.unit ? ` ${pen.unit}` : '';
    const value = (l: Limit, arrow: string) => `${formatLimit(l.value, pen.format)}${unit}${arrow}`;
    // (The pen's name only where it fits: a fifth of the plot's width at most, with the label.)
    const named = shared && nameRoom > 0 && (pen.name.length + 16) * 6 <= nameRoom;
    // (A tag's setpoint now on a range in the past: "Current Hi 82.0 %", said once per label.)
    const cur = (l: Limit, after?: Limit) => (l.current && !after?.current ? 'Current ' : '');
    const plain = (l: Limit, arrow = '', lead = true, after?: Limit) =>
        `${lead && named ? `${pen.name} ` : ''}${cur(l, after)}${LIMIT_NAMES[l.level]} ${value(l, arrow)}`;
    const text = (l: Limit, arrow = '', lead = true, after?: Limit) =>
        `${lead && shared ? '{s|■} ' : ''}${lead && named ? `{p|${pen.name.replace(/[{}|]/g, ' ')}} ` : ''}${cur(l, after) ? '{c|Current} ' : ''}`
        + `{n|${LIMIT_NAMES[l.level]}} ${value(l, arrow)}`;
    const out: LimitDrawing = { lines: [], bands: bands ? limitBands(lim.levels, min, max) : [], labels: [] };
    // (From the outermost in, per side: a label closer than its height to one already placed joins
    // that one, "HiHi 88.0 % · Hi 82.0 %", so a pen's labels stay few on a low plot.)
    const placed: Array<{ at: number; label: LimitDrawing['labels'][number]; last: Limit }> = [];
    const add = (at: number, want: number, l: Limit, arrow = '') => {
        const near = placed.find((p) => Math.abs(p.at - at) < h);
        if (near) {
            near.label.texts.push(text(l, arrow, false, near.last));
            near.label.width += plain(l, arrow, false, near.last).length * 6 + 10;
            near.last = l;
            return;
        }
        const width = plain(l, arrow).length * 6 + (shared ? 12 : 0) + 10;
        const label = { id: `${pen.id}:${placed.length}`, texts: [text(l, arrow)], want, width };
        placed.push({ at, label, last: l });
        out.labels.push(label);
    };
    const outward = lim.levels.slice().sort((a, b) => {
        const high = (l: Limit) => l.level === 'hi' || l.level === 'hihi';
        return high(a) === high(b) ? (high(a) ? b.value - a.value : a.value - b.value) : high(a) ? -1 : 1;
    });
    for (const l of outward) {
        if (!lines) continue;
        const high = l.level === 'hi' || l.level === 'hihi';
        if (l.value > max || l.value < min) {
            // Off the axis: its label at the edge it is beyond, inside the plot.
            const above = l.value > max;
            add(above ? 0 : plotHeight, above ? 1 : plotHeight - h - 1, l, above ? ' ↑' : ' ↓');
            continue;
        }
        out.lines.push(l);
        const y = yOf(l.value);
        add(y, high ? y - 1 - h : y + 1, l);
    }
    return out;
}

/**
 * The limits of a pen as series of their own that fade with it when another pen is pointed at
 * (custom series, whose shapes take part in ECharts' blur, unlike mark lines): `limits:` the bands
 * and lines under the pen's line, `limitlabels:` the labels above it. Each also says what it draws
 * in `pcuLimits`, for checks that cannot read the canvas.
 */
function limitSeries(pen: RenderPen, d: LimitDrawing, axis: { min: number; max: number; plot: number }, yi: number,
    start: number): Record<string, unknown>[] {
    const fade = { style: { opacity: 0.18 } };
    const rich = { s: { fill: pen.color, fontSize: 10 }, p: { fill: INK.secondary, fontSize: 10 },
        n: { fill: INK.primary, fontSize: 10, fontWeight: 600 }, c: { fill: INK.secondary, fontSize: 10, fontStyle: 'italic' } };
    const base = {
        type: 'custom', xAxisIndex: axis.plot, yAxisIndex: yi, data: [[start, axis.min]], encode: { x: 0, y: 1 },
        silent: true, animation: false, emphasis: EMPHASIS, clip: false
    };
    const shapes = {
        ...base,
        id: `limits:${pen.id}`,
        name: `${pen.name} limits`,
        z: 1,
        pcuLimits: { lines: d.lines.map((l) => l.value), bands: d.bands.length },
        renderItem: (params: any, api: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            const y = (v: number) => api.coord([start, v])[1];
            const children: any[] = d.bands.map((b) => ({
                type: 'rect', shape: { x: cs.x, y: y(b.to), width: cs.width, height: Math.max(0, y(b.from) - y(b.to)) },
                style: { fill: LIMIT_FILL[b.level] }, emphasis: { style: { fill: LIMIT_FILL[b.level] } }, blur: fade
            }));
            for (const l of d.lines) {
                const heavy = l.level === 'hihi' || l.level === 'lolo';
                // (On the half pixel, so a 1 px line is crisp. HiHi and LoLo dash-dotted and heavier: never
                // read as a pen's line, an orange one included, nor as Hi and Lo.)
                const at = Math.round(y(l.value)) + 0.5;
                const style = { stroke: LIMIT_INK[l.level], lineWidth: heavy ? 2 : 1, lineDash: heavy ? LIMIT_DASH.outer : LIMIT_DASH.inner, fill: null };
                // (Its pen pointed at: the limit keeps its colour, it does not light up.)
                children.push({ type: 'line', shape: { x1: cs.x, y1: at, x2: cs.x + cs.width, y2: at }, style, emphasis: { style }, blur: fade });
            }
            return group(children);
        }
    };
    const labels = {
        ...base,
        id: `limitlabels:${pen.id}`,
        name: `${pen.name} limit labels`,
        z: 4,
        pcuLimits: { labels: d.labels.filter((l) => l.top !== undefined).map((l) => ({ text: l.texts.join(' · '), top: l.top, height: LIMIT_LABEL_HEIGHT })) },
        renderItem: (params: any) => {
            const cs = params.coordSys as { x: number; y: number; width: number; height: number };
            return group(
                d.labels.filter((l) => l.top !== undefined).map((l) => ({
                    type: 'text', x: cs.x + 3, y: cs.y + l.top!,
                    // (A light chip, so a label reads over the lines, bands and the trend under it.)
                    style: { text: l.texts.join(' · '), rich, fill: INK.secondary, fontSize: 10, verticalAlign: 'top',
                        backgroundColor: 'rgba(255,255,255,0.92)', borderColor: 'rgba(11,11,11,0.14)', borderWidth: 1,
                        padding: [1, 4, 1, 4], borderRadius: 3 },
                    blur: fade
                }))
            );
        }
    };
    return [shapes, labels];
}

/**
 * Where a pen's line is beyond a limit: the shapes between the limit and the line, each in a light
 * shade of its limit's colour, and a halo along the line there, under the line (a custom series, so
 * they fade with the pen).
 */
function excursionSeries(pen: RenderPen, shapes: LimitExcursion[], axis: { plot: number; min: number }, yi: number, start: number):
    Record<string, unknown>[] {
    const blur = { style: { opacity: 0.18 } };
    // (The line beyond a limit stitched in white over the pen's own line: it reads as broken there in
    // any pen colour, at any plot height, also where the shade beside it is a sliver.)
    const stitch = {
        id: `excursionstitch:${pen.id}`, name: `${pen.name} beyond its limits, stitched`, type: 'custom', xAxisIndex: axis.plot, yAxisIndex: yi,
        data: [[start, axis.min]], encode: { x: 0, y: 1 }, silent: true, animation: false, emphasis: EMPHASIS, clip: true, z: 3,
        tooltip: { show: false },
        renderItem: (_params: any, api: any) => group(shapes.map((x) => {
            const style = { fill: null, stroke: 'rgba(255,255,255,0.95)', lineWidth: 1.2, lineDash: EXCURSION_STITCH, lineCap: 'butt' };
            return { type: 'polyline', shape: { points: x.points.slice(1, -1).map((pt) => api.coord(pt)) }, style, emphasis: { style }, blur, z2: 10 };
        }))
    };
    return [{
        id: `excursion:${pen.id}`, name: `${pen.name} beyond its limits`, type: 'custom', xAxisIndex: axis.plot, yAxisIndex: yi,
        // (One item on the axis, so it is drawn; the shapes are its drawing.)
        data: [[start, axis.min]], encode: { x: 0, y: 1 }, silent: true, animation: false, emphasis: EMPHASIS, clip: true, z: 2,
        tooltip: { show: false },
        pcuExcursions: shapes.length,
        renderItem: (_params: any, api: any) => group(shapes.flatMap((x) => {
            const at = x.points.map((pt) => api.coord(pt));
            const fill = { fill: LIMIT_EXCURSION_FILL[x.level], stroke: null };
            // (And a halo along the line itself, so it reads thicker there: a small excursion has little shade.)
            const halo = { fill: null, stroke: LIMIT_EXCURSION_HALO[x.level], lineWidth: 5, lineJoin: 'round', lineCap: 'round' };
            return [
                { type: 'polygon', shape: { points: at }, style: fill, emphasis: { style: fill }, blur },
                { type: 'polyline', shape: { points: at.slice(1, -1) }, style: halo, emphasis: { style: halo }, blur }
            ];
        }))
    }, stitch];
}

export function buildOption(input: RenderInput): Record<string, unknown> {
    const { geometry: g, layout, start, end, tz } = input;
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
    const labelOf = new Map<number, string>(labelled.map((t, i) => [t, fits(t, tickLabels[i]) ? tickLabels[i] : '']));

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
        axisLine: { show: i === last, lineStyle: { color: INK.muted } },
        axisTick: { show: i === last, customValues: tickTimes, lineStyle: { color: INK.muted } },
        axisLabel: {
            show: i === last,
            customValues: tickTimes,
            formatter: (v: number) => labelOf.get(v) ?? '',
            color: INK.secondary,
            fontSize: 11,
            lineHeight: 14,
            hideOverlap: true,
            ...(atStart ? { alignMinLabel: 'left' } : {}),
            ...(atEnd ? { alignMaxLabel: 'right' } : {})
        },
        splitLine: { show: true, lineStyle: { color: INK.grid, width: 1 } },
        axisPointer: { show: true, label: { show: false } }
    }));

    const soloColor = (a: { penIds: string[] }) => {
        const shown = input.pens.filter((p) => a.penIds.includes(p.id) && p.visible && !p.discrete);
        return shown.length === 1 ? shown[0].color : undefined;
    };
    const sharedPens = (a: { penIds: string[] }) => input.pens.filter((p) => a.penIds.includes(p.id) && p.visible && !p.discrete);
    const swatches = (a: { penIds: string[] }) => Object.fromEntries(sharedPens(a).map((p, k) =>
        [`s${k}`, { color: p.color, fontSize: 10, padding: [0, 2, 0, 0] }]));
    const yAxis: Record<string, unknown>[] = [];
    // One y axis per unit per plot: the same unit can sit in two plots (a plot per pen).
    const axisIndex = new Map<string, number>();
    const axisId = (a: { plot: number; key: string }) => `${a.plot}\u0000${a.key}`;
    layout.axes.forEach((a) => {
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
            name: (sharedPens(a).length > 1 ? sharedPens(a).map((_, k) => `{s${k}|■}`).join('') + ' ' : '') + a.unit,
            // Stacked plots sit close together: the unit runs along the axis, so it never
            // lands on the labels of the plot above.
            ...(layout.plots > 1
                ? { nameLocation: 'middle', nameRotate: a.side === 'left' ? 90 : -90, nameGap: 44,
                    nameTextStyle: { color: INK.secondary, fontSize: 11, rich: swatches(a) } }
                : { nameLocation: 'end', nameGap: 8,
                    nameTextStyle: { color: INK.secondary, fontSize: 11, align: a.side === 'left' ? 'right' : 'left', rich: swatches(a) } }),
            // An axis of one pen wears that pen's colour on its line, so it is clear whose it is.
            axisLine: { show: true, lineStyle: { color: soloColor(a) ?? (a.manual ? INK.primary : INK.muted), width: a.manual || soloColor(a) ? 2 : 1 } },
            axisTick: { show: true, lineStyle: { color: INK.muted } },
            axisLabel: { color: INK.secondary, fontSize: 11, formatter: (v: number) => formatAxis(v, decimals),
                showMinLabel: false, showMaxLabel: false },
            splitLine: { show: a.slot === 0 && a.side === 'left', lineStyle: { color: INK.grid } },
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
        limitDraw.set(pen.id, limitDrawing(pen, pen.limits!, axis, g.plots[axis.plot]?.height ?? 200, onPlot.length > 1, g.plotWidth * 0.3));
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
                const segs = segments(d, start, end, Math.min(input.until, d.heldUntil ?? Infinity), pen.states, pen.format);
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
                    data: segs.map((sg) => [sg.start, sg.end, 0.5, sg.text, sg.bad ? '#d03b3b' : stateColor(sg.value, pen.color,
                        pen.states, STATE_PALETTE, pen.stateColors), sg.bad ? 1 : 0]),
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
                            style: { fill: bad ? 'rgba(208,59,59,0.18)' : fill, stroke: bad ? '#d03b3b' : '#fcfcfb',
                                lineWidth: 1, lineDash: bad ? [3, 2] : undefined, opacity },
                            blur: { style: { opacity: 0.18 * opacity } }
                        }];
                        const tx = x0 + 4;
                        if (h >= 10 && x1 - tx > text.length * 6.5 + 4) {
                            children.push({
                                type: 'text',
                                style: { text, x: tx, y: y + h / 2, verticalAlign: 'middle',
                                    fill: fill === '#c8c7c1' || bad || opacity < 1 ? INK.primary : '#ffffff', fontSize: 11 }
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
        const pieces = lim?.outside ? limitPieces(lim.levels, [axis.min, axis.max]) : [];
        if (pen.data) {
        const held = Math.min(input.until, pen.data.heldUntil ?? Infinity);
        // (Cut where its values are held to, such as a calculation over a comparison.)
        const points = pen.data.heldUntil !== undefined
            ? clipPoints(linePoints(pen.data, start, end, held), pen.data.heldUntil, pen.line !== 'step')
            : linePoints(pen.data, start, end, held);
        // (Bad periods end where the values are held to, as the line does.)
        const bad = badPeriods(pen.data, held).map(([a, b]): [number, number] => [a, Math.min(b, pen.data!.heldUntil ?? Infinity)])
            .filter(([a, b]) => b >= start && a <= end && a <= b);
        const symbols = showSymbols(input.markers, points.length, g.plotWidth);
        // (Not under bars or points: between separate marks the band reads as stray lines.)
        if (input.band && pen.data.mode === 'agg' && pen.data.min && pen.data.max && pen.style !== 'bar' && pen.style !== 'points') {
            // (Not past where its values are held to, as the line.)
            const { lo, span } = bandPoints(pen.data, start, end, pen.data.heldUntil ?? Infinity);
            const stack = `band:${pen.id}`;
            series.push({ id: `bandlo:${pen.id}`, type: 'line', xAxisIndex: axis.plot, yAxisIndex: yi, data: lo,
                stack, stackStrategy: 'all', symbol: 'none', lineStyle: { opacity: 0 }, silent: true, animation: false,
                step: pen.line === 'step' ? 'end' : false, tooltip: { show: false }, z: 1 });
            series.push({ id: `band:${pen.id}`, type: 'line', xAxisIndex: axis.plot, yAxisIndex: yi, data: span,
                stack, stackStrategy: 'all', symbol: 'none', lineStyle: { opacity: 0 }, areaStyle: { color: alpha(pen.color, 0.18) },
                blur: { areaStyle: { opacity: 0.2 } },
                silent: true, animation: false, step: pen.line === 'step' ? 'end' : false, tooltip: { show: false }, z: 1 });
        }
        const style = pen.style ?? 'line';
        // (Points are the stored points only, not the line's last value held on to the end, at one
        // spacing, so a live tail of close values draws as the history before it. Bars likewise, as
        // rectangles in time: see barRects.)
        const marks = style === 'points' ? spacedMarks(pen.data.t, pen.data.v, start, end, held, g.plotWidth) : null;
        const rects = style === 'bar' ? barRects(pen.data, start, end, input.until, g.plotWidth, held, input.now ?? input.until, !!input.live) : null;
        if (rects) {
            series.push(barSeries(pen, axis.plot, yi, rects, bad, start, end, lim?.outside ? lim.levels : []));
            const caps = barOverflows(rects, axis.min, axis.max);
            if (caps.length) series.push(capSeries(pen, axis.plot, yi, caps, pen.unit, flagsOn(axis.plot)));
            if (limitDraw.has(pen.id)) series.push(...limitSeries(pen, limitDraw.get(pen.id)!, axis, yi, start));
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
        if (pieces.length && !whole && style !== 'points') {
            const [shade, over] = excursionSeries(pen, limitExcursions(points, lim!.levels, pen.line === 'step'), axis, yi, start);
            series.push(shade);
            stitch = over;
        }
        const own = pieces.length && !whole ? {} : { color: whole ? pieces[0].color : pen.color };
        if (pieces.length && !whole) {
            visualMaps.push({ type: 'piecewise', show: false, seriesIndex: series.length, dimension: 1, pieces,
                outOfRange: { color: pen.color } });
        }
        series.push({
            id: `pen:${pen.id}`,
            name: pen.name,
            ...(style === 'points'
                    ? { type: 'scatter', symbol: 'circle', symbolSize: 5, itemStyle: { ...own } }
                    : { type: 'line', showSymbol: symbols, symbol: 'circle', symbolSize: 6, step: pen.line === 'step' ? 'end' : false,
                        connectNulls: false, sampling: undefined, lineStyle: { ...own, width: 2, type: pen.dash },
                        itemStyle: { ...own, borderColor: INK.surface, borderWidth: 1 },
                        // An area fills down to the bottom of the plot, lightly, so lines over it still read.
                        ...(style === 'area' ? { areaStyle: { color: alpha(pen.color, 0.22), origin: 'start' } } : {}) }),
            xAxisIndex: axis.plot,
            yAxisIndex: yi,
            data: marks ? marks.data : points,
            animation: false,
            silent: true,
            emphasis: EMPHASIS,
            blur: BLUR,
            z: style === 'area' ? 2 : 3,
            markArea: bad.length ? {
                silent: true,
                itemStyle: { color: 'rgba(208,59,59,0.10)', borderColor: 'rgba(208,59,59,0.5)', borderWidth: 0 },
                label: { show: false },
                data: bad.map(([a, b]) => [{ xAxis: Math.max(a, start) }, { xAxis: Math.min(b, end) }])
            } : undefined
        });
        if (stitch) series.push(stitch);
        }
        // (Bars have theirs pushed with them, above.)
        if (limitDraw.has(pen.id)) series.push(...limitSeries(pen, limitDraw.get(pen.id)!, axis, yi, start));
        for (const c of curves) {
            series.push({
                // (The first keeps the id it always had.)
                id: c.index === 0 ? `cmp:${pen.id}` : `cmp${c.index}:${pen.id}`,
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
                lineStyle: { color: compareColor(pen.color, c.index), width: 1.5,
                    type: COMPARE_DASHES[c.index % COMPARE_DASHES.length], opacity: 0.9 },
                emphasis: EMPHASIS,
                blur: BLUR,
                z: 2
            });
        }
    }

    // Notes and alarms on an empty series per plot and lane, so every plot shows them.
    const inRange = (a: number, b: number) => b >= start && a <= end;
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
            markAreas.push([{ xAxis: input.until, itemStyle: { color: alpha('#5b7fa6', 0.11) },
                label: { show: top && (end - input.until) * pxPerMs > 70, formatter: () => 'not yet read', position: 'insideTop',
                    color: INK.secondary, fontSize: 10, distance: 18 } }, { xAxis: end }]);
            // ("last read", not "now": the line stays where the data was read until the next read.)
            markLines.push({ xAxis: input.until, lineStyle: { color: INK.secondary, type: 'dashed', width: 1 },
                label: { show: top && roomFor(input.until, 'last read', 160, 'center'), formatter: () => 'last read', position: 'end',
                    color: INK.secondary, fontSize: 10 } });
        }
        const periods = notes.filter((n) => n.t2 !== undefined && inRange(n.t, n.t2)).length;
        const dense = periods > g.plotWidth / 30;
        for (const n of notes) {
            // A note on a pen is drawn on that pen's plot only (its flag shows its text there).
            if (n.penId !== undefined && rectOf(n.penId) >= 0 && rectOf(n.penId) !== i) continue;
            const color = n.color ?? INK.secondary;
            if (n.t2 !== undefined && inRange(n.t, n.t2)) {
                // A period of the whole chart (a batch from the view) is drawn on the plots, not
                // across the step lanes, where it would hide the states.
                if (n.penId === undefined && i >= g.plots.length) continue;
                const w = (Math.min(n.t2, end) - Math.max(n.t, start)) * pxPerMs;
                // A note's period is neutral grey with a dashed edge: colour is for pens and red for
                // alarms (its flag carries the pen's colour).
                // (A bound annotation's own colour stays on the band's edge and its flag.)
                // (A chart-wide period is a light band without a border: its flag marks where it starts.)
                const band = dense ? { color: alpha(INK.secondary, 0.045), borderWidth: 0 }
                    : n.penId !== undefined
                        ? { color: alpha(INK.secondary, 0.07), borderColor: alpha(INK.secondary, 0.45), borderWidth: 1, borderType: 'dashed' }
                        : { color: alpha(INK.secondary, 0.06), borderWidth: 0 };
                markAreas.push([{ xAxis: Math.max(n.t, start), itemStyle: band,
                    // (Its label only inside its own band, whole, on a light ground so a line under it
                    // stays apart; a band too narrow for it has its text on the flag.)
                    label: { show: top && !dense && roomFor(n.t, n.text, w, 'left', 'alarm', true), formatter: () => n.text, position: 'insideTopLeft',
                        color: INK.primary, fontSize: 11, distance: 4, offset: [2, 0], overflow: 'truncate', width: Math.max(10, w - 12),
                        backgroundColor: 'rgba(255,255,255,0.85)', padding: [1, 3], borderRadius: 3 } },
                { xAxis: Math.min(n.t2, end) }]);
            } else if (n.t >= start && n.t <= end) {
                // Near an edge the label runs inwards, so it is never cut off.
                const x = (n.t - start) * pxPerMs;
                const align = x > g.plotWidth - 80 ? 'right' : x < 80 ? 'left' : 'center';
                markLines.push({ xAxis: n.t, lineStyle: { color, type: 'solid', width: 1.5 },
                    label: { show: top && roomFor(n.t, n.text, 160, align), formatter: () => n.text, position: 'end', color: INK.primary,
                        fontSize: 11, align, width: 150, overflow: 'truncate' } });
            }
        }
        for (const a of input.alarms.slice().sort((x, y) => x.active - y.active)) {
            // A very short alarm is still a visible band (3 px at least).
            const until = Math.max(a.clear ?? input.until, a.active + 3 / Math.max(1e-12, pxPerMs));
            if (!inRange(a.active, until)) continue;
            const c = alarmColor(a.priorityLevel);
            const aw = (Math.min(until, end) - Math.max(a.active, start)) * pxPerMs;
            // (A short alarm is drawn stronger: a faint 3 px band is easy to miss.)
            markAreas.push([{ xAxis: Math.max(a.active, start), itemStyle: { color: alpha(c, aw < 8 ? 0.45 : 0.13) },
                label: { show: top && roomFor(a.active, a.label, aw, 'left', 'alarm'), formatter: () => a.label, position: 'insideTopLeft', color: INK.primary,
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
    const graphic = layout.lanes.map((id, i) => {
        const pen = input.pens.find((p) => p.id === id);
        const r = g.lanes[i];
        if (!pen || !r) return null;
        const head = pen.laneHead;
        const esc = (t: string) => t.replace(/[{}|]/g, ' ');
        const key = head ? head.key.map((k, j) => `  {k${j}|}{t|${esc(k.text)}}`).join('') + (head.more ? `  {t|+${head.more}}` : '') : '';
        const rich: Record<string, unknown> = {
            l: { fill: INK.secondary, font: '600 10px sans-serif' },
            t: { fill: INK.secondary, font: '10px sans-serif', padding: [0, 0, 0, 3] }
        };
        head?.key.forEach((k, j) => { rich[`k${j}`] = { backgroundColor: k.color, width: 8, height: 8, borderRadius: 2 }; });
        return {
            type: 'text', silent: true, z: 100, left: r.left, top: r.top - 13,
            style: { text: `{l|${esc(head?.label ?? pen.name)}}${key}`, rich, width: r.width, overflow: 'truncate' }
        };
    }).filter(Boolean);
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
        axisPointer: { link: [{ xAxisIndex: 'all' }], lineStyle: { color: INK.secondary, type: 'dashed' } }
    };
}
