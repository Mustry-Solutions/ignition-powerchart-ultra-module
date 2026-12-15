import * as React from 'react';
import { Translation } from './translation';
import * as echarts from 'echarts/core';
import { BarChart, CustomChart, LineChart, ScatterChart } from 'echarts/charts';
import { AxisPointerComponent, GraphicComponent, GridComponent, MarkAreaComponent, MarkLineComponent, VisualMapPiecewiseComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { emphasisedCompare, isCompareBox, isCompareSeries } from '../chart/compare';
import { clusterFlags, FLAG_GAP, flagX, NoteFlag } from '../chart/flags';
import { Geometry, hit, timeAt, xOf } from '../chart/layout';
import { Brush } from '../chart/state';

export type { NoteFlag };
import { placeBadges, placeTraces, READOUT_ROW, TracePlacement } from '../chart/traceLayout';
import { rangeMoved } from '../chart/timeModel';
import { TraceView } from '../chart/readings';

echarts.use([LineChart, BarChart, ScatterChart, CustomChart, GridComponent, GraphicComponent, MarkLineComponent, MarkAreaComponent, AxisPointerComponent,
    VisualMapPiecewiseComponent,
    CanvasRenderer]);

/** A value beyond a limit: ▲ (above) or ▼ (below), the level ("Hi") and its colour. */
/** How far inside the plot's edge a "pinned trace" chip sits, px. */
const EDGE_INSET = 10;

export interface CanvasHandlers {
    onSize(width: number, height: number): void;
    onHover(t: number | null): void;
    /** rect: the plot (or lane, after the plots) clicked in, -1 when none. */
    onClickTime(t: number, add: boolean, rect?: number): void;
    onBoxZoom(start: number, end: number): void;
    onPan(deltaMs: number, done: boolean): void;
    onWheelZoom(factor: number, anchor: number): void;
    /**
     * An axis drag: `totalPx` since the press. Scales around the point pressed (`at`, a
     * fraction from the top), or with `move` (Shift) shifts the scale.
     */
    onAxisDrag(key: string, totalPx: number, heightPx: number, at: number, move: boolean, done: boolean): void;
    onAxisZoom(key: string, factor: number, at: number): void;
    onAxisReset(key: string): void;
    onBack(): void;
    onRemoveTrace(t: number): void;
    /** A range brush drawn from `start` to `end` (the brush tool's drag, or Enter twice from the keyboard). */
    onBrush(start: number, end: number): void;
    /** The brush at this place in the chart's list taken away. */
    onRemoveBrush(index: number): void;
}

/** What a drag across the plot does: zoom to a box, move in time, or mark a range brush. */
export type DragTool = 'zoom' | 'pan' | 'brush';

interface Props extends CanvasHandlers {
    option: Record<string, unknown> | null;
    geometry: Geometry | null;
    start: number;
    end: number;
    tool: DragTool;
    traces: TraceView[];
    /** The range brushes, numbered from 1 in this order. */
    brushes?: Brush[];
    hover: TraceView | null;
    /** A chart on a dashboard (display "clean"): hover values only, the range cannot be changed. */
    locked?: boolean;
    /** Time navigation on a clean tile, with ordinary wheel and vertical touch scrolling left to the page. */
    cleanNavigation?: boolean;
    /** A phone: pinned traces show only their line and time (their values are in the readout). */
    phone?: boolean;
    /** The pen pointed at in the legend: emphasised, the others faded. */
    emphasis?: string | null;
    /** The pens in legend order: a readout below the chart lists them so, the same for every trace. */
    penOrder?: string[];
    /** The chart follows now: the keyboard reading starts at its newest edge. */
    live?: boolean;
    /** A small flag per note at the top of its plot: its text on hover, opened on click. */
    flags?: NoteFlag[];
    onFlag?(id: string): void;
}


type Drag =
    | { kind: 'box'; x0: number; x1: number; pointer: number }
    | { kind: 'brush'; x0: number; x1: number; pointer: number }
    | { kind: 'pan'; lastX: number; pointer: number; started: boolean; middle?: boolean }
    | { kind: 'axis'; key: string; y0: number; at: number; move: boolean; height: number; pointer: number }
    | { kind: 'pinch'; dist: number; mid: number };

interface State {
    box: { x0: number; x1: number } | null;
    /** The box drawn is a range brush on its way, not a zoom. */
    brushing: boolean;
    /** The keyboard's brush on its way: where Enter marked its start. */
    keyBrush: number | null;
    /** The flag cluster whose list of notes is open. */
    /** The notes of the open note list: it stays with them as Live moves the groups. */
    flagList: string[] | null;
    belowInView: boolean;
}


const CLICK_PX = 5;
/** Height of one row of x-trace time badges. */
const BADGE_ROW = 20;

/**
 * Top of a time badge row: rows 0 and 1 in the strip below the time axis line, further rows
 * (many traces close together) above it.
 */
function badgeTop(axisTop: number, row: number, under = 0, upper = axisTop): number {
    // (Only the first row fits under the time labels: the next ones go up, just above the axis,
    // never below the chart where they would be cut off.)
    // (Above the step lanes when there are some: on a lane a time would hide its states.)
    return row === 0 ? axisTop + 1 + under : upper + 1 - row * BADGE_ROW;
}

/** The first badge row goes under the time labels, so a trace never hides them. */
const UNDER_LABELS = 35;

/**
 * The ECharts canvas with an overlay that owns every pointer gesture: drag to box zoom,
 * Shift-drag (or the pan tool, a middle-button drag, or one finger) to pan, wheel to zoom around the pointer,
 * pinch to zoom, drag or wheel on a y axis to scale it, click to place an x-trace.
 */
/** Flags closer than this merge: a finger needs a flag 40 px wide, a mouse 26. */
const flagGap = () => (typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 40 : FLAG_GAP);

export class ChartCanvas extends React.Component<Props, State> {
    static contextType = Translation;
    declare context: React.ContextType<typeof Translation>;
    state: State = { box: null, brushing: false, keyBrush: null, flagList: null, belowInView: false };

    /** Whether the readouts below the chart are scrolled into view (the chip pointing there then goes). */
    private onCanvasScroll = () => {
        const v = this.viewport;
        const g = this.props.geometry;
        if (!v || !g) return;
        const inView = v.scrollTop + v.clientHeight > g.height + 24;
        if (inView !== this.state.belowInView) this.setState({ belowInView: inView });
    };
    private host: HTMLDivElement | null = null;
    private chart: echarts.ECharts | null = null;
    private resize: ResizeObserver | null = null;
    private measureFrame = 0;
    private drag: Drag | null = null;
    private downAt = { x: 0, y: 0 };
    private pointers = new Map<number, { x: number; y: number }>();
    private hoverFrame = 0;

    componentDidMount(): void {
        if (!this.host || !this.viewport) return;
        this.chart = echarts.init(this.host, undefined, { renderer: 'canvas' });
        // The viewport's size goes to the layout; the chart itself may be taller and scroll.
        // Measured on the next frame: a resize in the observer's own callback loops otherwise.
        this.resize = new ResizeObserver(() => { cancelAnimationFrame(this.measureFrame); this.measureFrame = requestAnimationFrame(() => this.measure()); });
        this.resize.observe(this.viewport);
        this.resize.observe(this.host);
        this.overlay?.addEventListener('wheel', this.onWheel, { passive: false });
        document.addEventListener('pointerdown', this.closeFlagList, true);
        document.addEventListener('keydown', this.flagListKey, true);
        this.measure();
        this.apply();
    }

    componentDidUpdate(prev: Props): void {
        if (prev.option !== this.props.option || prev.emphasis !== this.props.emphasis) {
            this.emphasise(prev.emphasis ?? null, prev.option !== this.props.option);
        }
        // A note list closes when the user moves the range; Live creeping forward leaves it open.
        const span = this.props.end - this.props.start;
        // The range moved under a pointer that stays where it was (a box zoom, a pan, a group's
        // member moving this chart): the reading is the time under the pointer again, not the one
        // it was at before. (Not on Live creeping forward.)
        if (this.pointerAt && !this.drag && rangeMoved(prev, this.props)) this.hover(this.pointerAt.x, this.pointerAt.y);
        if (this.state.flagList && (prev.end - prev.start !== span || Math.abs(prev.start - this.props.start) > span * 0.05)) {
            this.setState({ flagList: null });
        } else if (this.state.flagList && prev.flags !== this.props.flags) {
            // The open list takes on its group's notes as they change, so it follows the group while
            // any of its notes is still on screen (not only the ones it opened with).
            const open = this.state.flagList;
            const group = clusterFlags(this.props.flags ?? [], flagGap()).find((c) => c.some((x) => open.includes(x.id)));
            const ids = group?.map((x) => x.id);
            if (ids && ids.join('|') !== open.join('|')) this.setState({ flagList: ids });
        }
    }

    /** A note list closes on a pointer anywhere else (a dialog opening is such a pointer too). */
    private closeFlagList = (e: PointerEvent) => {
        if (!this.state.flagList) return;
        const t = e.target as Element | null;
        if (t && t.closest && (t.closest('.pcu-flaglist') || t.closest('.pcu-flag-hit'))) return;
        this.setState({ flagList: null });
    };

    private flagListKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && this.state.flagList) this.setState({ flagList: null });
    };

    componentWillUnmount(): void {
        document.removeEventListener('pointerdown', this.closeFlagList, true);
        document.removeEventListener('keydown', this.flagListKey, true);
        this.overlay?.removeEventListener('wheel', this.onWheel);
        this.resize?.disconnect();
        this.chart?.dispose();
        cancelAnimationFrame(this.hoverFrame);
        cancelAnimationFrame(this.measureFrame);
    }

    private measure(): void {
        if (!this.host || !this.viewport) return;
        const r = this.host.getBoundingClientRect();
        this.chart?.resize({ width: r.width, height: r.height });
        this.props.onSize(Math.round(this.viewport.clientWidth), Math.round(this.viewport.clientHeight));
    }

    private viewport: HTMLDivElement | null = null;

    /**
     * The limits on the chart, per pen, as drawn ("p1:lines=88/82;bands=2;coloured"): the values of
     * the lines on the plot, the number of bands, and whether the line takes the limits' colours.
     * (For checks from outside, which cannot read the canvas.)
     */
    private capsDrawn(): string | undefined {
        // The bars beyond the plot, per pen, as capped ("p1:2"), for checks from outside.
        const series = (this.props.option?.series ?? []) as Array<{ id?: string; data?: unknown[] }>;
        const parts = series.filter((x) => x.id?.startsWith('barcap:')).map((x) => `${x.id!.slice('barcap:'.length)}:${x.data?.length ?? 0}`);
        return parts.length ? parts.join(' ') : undefined;
    }

    /** The pens drawn from provisional slices, lighter, until their own answer comes ("p1 p3"), for checks from outside. */
    private provisionalDrawn(): string | undefined {
        const series = (this.props.option?.series ?? []) as Array<{ id?: string; pcuProvisional?: boolean }>;
        const ids = series.filter((x) => x.pcuProvisional && x.id?.startsWith('pen:')).map((x) => x.id!.slice('pen:'.length));
        return ids.length ? ids.join(' ') : undefined;
    }

    private limitsDrawn(): string | undefined {
        const series = (this.props.option?.series ?? []) as Array<{ id?: string; pcuLimits?: { lines: number[]; bands: number; stepped?: number } }>;
        const coloured = new Set(((this.props.option?.visualMap ?? []) as Array<{ seriesIndex: number }>).map((v) => series[v.seriesIndex]?.id ?? ''));
        const parts = series.filter((x) => x.id?.startsWith('limits:')).map((x) => {
            const pen = x.id!.slice('limits:'.length);
            const lines = (x.pcuLimits?.lines ?? []).slice().sort((a, b) => b - a);
            const stepped = x.pcuLimits?.stepped ? `;stepped=${x.pcuLimits.stepped}` : '';
            return `${pen}:lines=${lines.join('/')};bands=${x.pcuLimits?.bands ?? 0}${stepped}${coloured.has(`pen:${pen}`) ? ';coloured' : ''}`;
        });
        return parts.length ? parts.join(' ') : undefined;
    }

    private apply(): void {
        // (At once, not on the next frame: the pen pointed at is brought forward on the series
        // this sets, see emphasise.)
        if (this.chart && this.props.option) {
            this.chart.setOption(this.props.option, { notMerge: true });
        }
    }

    /** The series of a pen (its line, lane, comparisons), by their ids. */
    private seriesOf(penId: string): string[] {
        const series = (this.props.option?.series ?? []) as Array<{ id?: string }>;
        // (A comparison pointed at in the legend: its curves of every pen.)
        const cmp = emphasisedCompare(penId);
        if (cmp !== null) return series.map((x) => x.id ?? '').filter((id) => isCompareSeries(id, cmp));
        return series.map((x) => x.id ?? '').filter((id) => id.endsWith(`:${penId}`) && !id.startsWith('band'));
    }

    /**
     * The pen pointed at in the legend stands out, the others fade (ECharts emphasis and blur),
     * and a new option is set in between. ECharts only takes the fade off series it knows it
     * faded, and a new option (live values every second) makes new series that do not know it
     * while their drawn lines stay faded: so the fade comes off every series before the option
     * is replaced, and is put on again after it, never left to the next frame.
     */
    private emphasise(before: string | null, optionChanged: boolean): void {
        if (!this.chart) return;
        if (before) this.chart.dispatchAction({ type: 'downplay' });
        if (optionChanged) this.apply();
        const now = this.props.emphasis;
        if (now) {
            const ids = this.seriesOf(now);
            if (ids.length) this.chart.dispatchAction({ type: 'highlight', seriesId: ids });
        }
    }

    /**
     * The series drawn faded or brought forward now, as ECharts holds them (not as asked): for
     * checks from outside, which cannot read the canvas.
     */
    private drawnEmphasis = (): { faded: string[]; forward: string[] } => {
        const views = ((this.chart as unknown as { _chartsViews?: Array<{ __alive?: boolean; __model?: { id?: string };
            group: { traverse(cb: (el: { currentStates?: string[] }) => void): void } }> })?._chartsViews) ?? [];
        const faded = new Set<string>();
        const forward = new Set<string>();
        for (const v of views) {
            if (!v.__alive || !v.__model?.id) continue;
            v.group.traverse((el) => {
                if (el.currentStates?.includes('blur')) faded.add(v.__model!.id!);
                if (el.currentStates?.includes('emphasis')) forward.add(v.__model!.id!);
            });
        }
        return { faded: [...faded].sort(), forward: [...forward].sort() };
    };

    private local(e: { clientX: number; clientY: number }): { x: number; y: number } {
        const r = this.host!.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    private inPlots(x: number, y: number): boolean {
        const g = this.props.geometry;
        if (!g) return false;
        return hit([...g.plots, ...g.lanes], x, y) >= 0;
    }

    private axisAt(x: number, y: number): { key: string; height: number; top: number } | null {
        const g = this.props.geometry;
        if (!g) return null;
        const b = g.axes.find((a) => x >= a.rect.left && x <= a.rect.left + a.rect.width
            && y >= a.rect.top && y <= a.rect.top + a.rect.height);
        return b ? { key: b.axis.key, height: b.rect.height, top: b.rect.top } : null;
    }

    private inTimeAxis(x: number, y: number): boolean {
        const g = this.props.geometry;
        if (!g) return false;
        const r = g.timeAxis;
        return x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height;
    }

    private cleanTouch = false;

    private onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        // The middle button pans with either tool, as a drag with the pan tool does.
        const middle = e.pointerType === 'mouse' && e.button === 1;
        if (e.button !== 0 && e.pointerType === 'mouse' && !middle) return;
        const p = this.local(e);
        if (middle) {
            if (this.props.locked || this.pointers.size > 0 || (!this.inPlots(p.x, p.y) && !this.inTimeAxis(p.x, p.y))) return;
            // (Not the browser's own middle-button scrolling.)
            e.preventDefault();
            this.pointers.set(e.pointerId, p);
            (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
            this.downAt = p;
            this.drag = { kind: 'pan', lastX: p.x, pointer: e.pointerId, started: false, middle: true };
            return;
        }
        if (this.props.locked) {
            // A tap on a touch screen shows the values there and keeps them after the finger lifts;
            // a second tap on the same spot clears them. Nothing changes the range.
            if (e.pointerType !== 'mouse') this.tap(p);
            return;
        }
        if (this.props.cleanNavigation) {
            if (!this.inPlots(p.x, p.y) && !this.inTimeAxis(p.x, p.y)) return;
            const touch = e.pointerType === 'touch';
            if (this.pointers.size > 0) {
                if (!touch || !this.cleanTouch || this.pointers.size >= 2) return;
            } else {
                if (!e.isPrimary) return;
                this.cleanTouch = touch;
            }
        }
        this.pointers.set(e.pointerId, p);
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        this.downAt = p;
        if (this.pointers.size === 2) {
            if (this.props.cleanNavigation && this.drag?.kind === 'pan' && this.drag.started) {
                this.props.onPan(0, true);
            }
            const [a, b] = [...this.pointers.values()];
            this.drag = { kind: 'pinch', dist: Math.abs(a.x - b.x) || 1, mid: (a.x + b.x) / 2 };
            this.setState({ box: null, brushing: false });
            return;
        }
        const axis = this.axisAt(p.x, p.y);
        if (axis && !this.props.cleanNavigation) {
            this.drag = { kind: 'axis', key: axis.key, y0: p.y, at: (p.y - axis.top) / Math.max(1, axis.height), move: e.shiftKey,
                height: axis.height, pointer: e.pointerId };
            return;
        }
        if (this.inTimeAxis(p.x, p.y)) {
            this.drag = { kind: 'pan', lastX: p.x, pointer: e.pointerId, started: false };
            return;
        }
        if (!this.inPlots(p.x, p.y)) return;
        // (A finger pans, unless the range brush is the tool: then it marks a brush, as the mouse does.)
        const brush = this.props.tool === 'brush' && !this.props.cleanNavigation && !e.shiftKey;
        const pan = !brush && (this.props.cleanNavigation || e.shiftKey || this.props.tool === 'pan' || e.pointerType === 'touch');
        this.drag = pan ? { kind: 'pan', lastX: p.x, pointer: e.pointerId, started: false }
            : { kind: brush ? 'brush' : 'box', x0: p.x, x1: p.x, pointer: e.pointerId };
    };

    private msPerPx(): number {
        const g = this.props.geometry;
        return g ? (this.props.end - this.props.start) / g.plotWidth : 0;
    }

    /** Where the mouse is over the chart, or null. */
    private pointerAt: { x: number; y: number } | null = null;

    private onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const p = this.local(e);
        this.pointerAt = e.pointerType === 'mouse' ? p : null;
        if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, p);
        const d = this.drag;
        if (d && this.props.cleanNavigation && !this.pointers.has(e.pointerId)) return;
        if (!d) {
            this.hover(p.x, p.y);
            return;
        }
        if (d.kind === 'pinch') {
            const pts = [...this.pointers.values()];
            if (pts.length < 2) return;
            const dist = Math.abs(pts[0].x - pts[1].x) || 1;
            const g = this.props.geometry;
            if (g && Math.abs(dist - d.dist) > 4) {
                this.props.onWheelZoom(d.dist / dist, (d.mid - g.plotLeft) / g.plotWidth);
                d.dist = dist;
            }
        } else if (d.kind === 'box' || d.kind === 'brush') {
            const g = this.props.geometry!;
            d.x1 = Math.max(g.plotLeft, Math.min(g.plotLeft + g.plotWidth, p.x));
            if (Math.abs(d.x1 - d.x0) >= CLICK_PX) this.setState({ box: { x0: d.x0, x1: d.x1 }, brushing: d.kind === 'brush' });
        } else if (d.kind === 'pan') {
            const dx = p.x - d.lastX;
            if (d.started || Math.abs(p.x - this.downAt.x) >= CLICK_PX) {
                d.started = true;
                if (dx !== 0) {
                    this.props.onPan(-dx * this.msPerPx(), false);
                    d.lastX = p.x;
                }
            }
        } else if (d.kind === 'axis') {
            this.props.onAxisDrag(d.key, p.y - d.y0, d.height, d.at, d.move, false);
        }
    };

    private onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
        const p = this.local(e);
        const tracked = this.pointers.delete(e.pointerId);
        if (this.props.cleanNavigation && !tracked) return;
        const d = this.drag;
        this.drag = null;
        if (!d) return;
        const moved = Math.abs(p.x - this.downAt.x) >= CLICK_PX || Math.abs(p.y - this.downAt.y) >= CLICK_PX;
        const g = this.props.geometry;
        if (d.kind === 'box' || d.kind === 'brush') {
            this.setState({ box: null, brushing: false });
            if (e.type === 'pointercancel') return;
            if (moved && g && Math.abs(d.x1 - d.x0) >= CLICK_PX) {
                const a = timeAt(g, Math.min(d.x0, d.x1), this.props.start, this.props.end);
                const b = timeAt(g, Math.max(d.x0, d.x1), this.props.start, this.props.end);
                if (d.kind === 'brush') this.props.onBrush(a, b);
                else this.props.onBoxZoom(a, b);
            } else if (!moved && g) {
                this.props.onClickTime(timeAt(g, p.x, this.props.start, this.props.end), e.altKey || e.ctrlKey || e.metaKey,
                    hit([...g.plots, ...g.lanes], p.x, p.y));
            }
        } else if (d.kind === 'pan') {
            if (d.started) this.props.onPan(0, true);
            // (A middle click without a drag places no trace.)
            else if (e.type === 'pointercancel' || moved || d.middle) return;
            else if (this.props.cleanNavigation) {
                if (e.pointerType !== 'mouse') this.tap(p);
            } else if (g && this.inPlots(p.x, p.y)) {
                this.props.onClickTime(timeAt(g, p.x, this.props.start, this.props.end), e.altKey || e.ctrlKey || e.metaKey,
                    hit([...g.plots, ...g.lanes], p.x, p.y));
            }
        } else if (d.kind === 'axis') {
            this.props.onAxisDrag(d.key, p.y - d.y0, d.height, d.at, d.move, true);
        } else if (d.kind === 'pinch') {
            this.props.onPan(0, true);
        }
    };

    /** Whether the chart is taller than its viewport, so it scrolls. */
    private scrolls(): boolean {
        const g = this.props.geometry;
        return !!g && !!this.viewport && g.height > this.viewport.clientHeight + 1;
    }

    /** A native, non-passive listener: a wheel the chart uses must not also scroll the page. */
    private onWheel = (e: WheelEvent) => {
        // A locked chart leaves the wheel to the page it sits on.
        if (this.props.locked || (this.props.cleanNavigation && !e.altKey)) return;
        const p = this.local(e);
        const g = this.props.geometry;
        if (!g) return;
        const delta = e.deltaY || e.deltaX;
        if (!delta) return;
        const axis = this.props.cleanNavigation ? null : this.axisAt(p.x, p.y);
        const factor = Math.pow(1.0015, Math.max(-400, Math.min(400, delta)));
        if (axis) {
            e.preventDefault();
            this.props.onAxisZoom(axis.key, factor, (p.y - axis.top) / axis.height);
            return;
        }
        const inPlot = hit(g.plots, p.x, p.y) >= 0;
        // A chart that scrolls takes a plain vertical wheel over its lanes to scroll.
        if (!this.props.cleanNavigation && this.scrolls() && !inPlot && !e.shiftKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) return;
        if (!this.inPlots(p.x, p.y) && !this.inTimeAxis(p.x, p.y)) return;
        e.preventDefault();
        if (!this.props.cleanNavigation && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
            this.props.onPan(delta * this.msPerPx(), false);
            this.props.onPan(0, true);
            return;
        }
        this.props.onWheelZoom(factor, (p.x - g.plotLeft) / g.plotWidth);
    };

    private overlay: HTMLDivElement | null = null;

    private onDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
        if (this.props.locked) return;
        const p = this.local(e);
        const axis = this.axisAt(p.x, p.y);
        if (axis && !this.props.cleanNavigation) this.props.onAxisReset(axis.key);
        else if (this.inPlots(p.x, p.y)) this.props.onBack();
    };

    private hover(x: number, y: number): void {
        cancelAnimationFrame(this.hoverFrame);
        this.hoverFrame = requestAnimationFrame(() => {
            const g = this.props.geometry;
            if (g && this.inPlots(x, y)) this.props.onHover(timeAt(g, x, this.props.start, this.props.end));
            else this.props.onHover(null);
        });
    }

    /** The time the keyboard reading is at, while the plot has the focus. */
    private keyT: number | null = null;
    /** Traces pinned with Enter, for Escape to take back. */
    private keyPins: number[] = [];

    private onPlotFocus = (e: React.FocusEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget || this.keyT !== null) return;
        // (Focus from a click is the pointer's business; from Tab, the reading starts mid-range.)
        if (!e.currentTarget.matches(':focus-visible')) return;
        // (On a live chart at its newest edge, where the eye is; else mid-range.)
        this.keyT = this.props.live ? this.props.end : this.props.start + (this.props.end - this.props.start) / 2;
        this.props.onHover(this.keyT);
    };

    private onPlotBlur = () => {
        if (this.state.keyBrush !== null) this.setState({ keyBrush: null });
        if (this.keyT === null) return;
        this.keyT = null;
        this.props.onHover(null);
    };

    private onPlotKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (e.target !== e.currentTarget) return;
        const { start, end } = this.props;
        const span = end - start;
        if (this.props.cleanNavigation && e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            this.props.onPan((e.key === 'ArrowLeft' ? -1 : 1) * span / 10, true);
        } else if (this.props.cleanNavigation && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === '+' || e.key === '=' || e.key === '-')) {
            e.preventDefault();
            this.props.onWheelZoom(e.key === '-' ? 1.25 : 0.8, 0.5);
        } else if (this.props.cleanNavigation && e.key === 'Backspace' && !e.altKey && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            this.props.onBack();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const step = span / (e.shiftKey ? 10 : 100);
            const from = this.keyT ?? (this.props.live ? end : start + span / 2);
            this.keyT = Math.max(start, Math.min(end, from + (e.key === 'ArrowLeft' ? -step : step)));
            this.props.onHover(this.keyT);
        } else if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            this.keyT = e.key === 'Home' ? start : end;
            this.props.onHover(this.keyT);
        } else if (e.key === 'Enter' && this.keyT !== null && this.props.tool === 'brush' && !this.props.locked && !this.props.cleanNavigation) {
            // With the range brush: Enter marks its start, Enter again its end.
            e.preventDefault();
            const at = this.keyT;
            const from = this.state.keyBrush;
            if (from === null) this.setState({ keyBrush: at });
            else {
                this.setState({ keyBrush: null });
                if (Math.abs(at - from) >= 1) this.props.onBrush(Math.min(from, at), Math.max(from, at));
            }
        } else if (e.key === 'Escape' && this.state.keyBrush !== null) {
            e.preventDefault();
            this.setState({ keyBrush: null });
        } else if (e.key === 'Enter' && this.keyT !== null) {
            e.preventDefault();
            // (Once per time: Enter again on a pinned time adds no second trace.)
            const t = Math.round(this.keyT);
            const g = this.props.geometry;
            const near = g ? (end - start) / Math.max(1, g.plotWidth) : 0;
            if (this.props.traces.some((tr) => tr.pinned && Math.abs(tr.t - t) <= near)) return;
            this.props.onClickTime(this.keyT, true, 0);
            this.keyPins.push(t);
        } else if (e.key === 'Escape' && (this.keyT !== null || this.keyPins.length)) {
            // The last trace pinned from the keyboard goes first, then the reading itself.
            const pin = this.keyPins.pop();
            if (pin !== undefined) {
                this.props.onRemoveTrace(pin);
                return;
            }
            this.keyT = null;
            this.props.onHover(null);
        }
    };

    /** Where a locked chart was last tapped, its readout kept until a second tap there. */
    private tapX: number | null = null;
    private tapY = 0;

    private tap(p: { x: number; y: number }) {
        const again = this.tapX !== null && Math.abs(p.x - this.tapX) < 12 && Math.abs(p.y - this.tapY) < 24;
        this.tapX = again ? null : p.x;
        this.tapY = p.y;
        if (again) {
            cancelAnimationFrame(this.hoverFrame);
            this.props.onHover(null);
        } else {
            this.hover(p.x, p.y);
        }
    }

    private onLeave = (e: React.PointerEvent<HTMLDivElement>) => {
        this.pointerAt = null;
        if ((this.props.locked || this.props.cleanNavigation) && e.pointerType !== 'mouse' && this.tapX !== null) return;
        cancelAnimationFrame(this.hoverFrame);
        if (!this.drag) this.props.onHover(null);
    };

    private cursor(): string {
        return this.props.tool === 'pan' || this.props.cleanNavigation ? 'grab' : this.props.tool === 'brush' ? 'col-resize' : 'crosshair';
    }

    private inLegendOrder(boxes: TraceView['boxes']): TraceView['boxes'] {
        const order = this.props.penOrder ?? [];
        const at = (id: string) => { const base = id.split(':')[0]; const i = order.indexOf(base); return (i < 0 ? 999 : i) + (id.includes(':') ? 0.5 : 0); };
        return boxes.slice().sort((a, b) => at(a.id) - at(b.id));
    }

    private renderTrace(tr: TraceView, key: string, place: TracePlacement, badge: { x: number; row: number }, label: string) {
        const t = this.context;
        const g = this.props.geometry;
        if (!g || tr.x < g.plotLeft - 1 || tr.x > g.plotLeft + g.plotWidth + 1) return null;
        const right = place.left;
        const maxWidth = place.maxWidth;
        const top = g.plots[0]?.top ?? g.lanes[0]?.top ?? 0;
        const bottom = g.timeAxis.top;
        return (
            <div key={key} className={`pcu-trace${tr.pinned ? ' pcu-trace--pinned' : ''}`}>
                <div className="pcu-trace__line" style={{ left: tr.x, top, height: bottom - top }} />
                {place.below && (
                    <div className="pcu-trace__readout" style={{ top: place.dy, left: 8, maxWidth }} data-testid="pcu-trace-readout" tabIndex={-1}>
                        {tr.header}
                    </div>
                )}
                <div className="pcu-trace__time" style={{ left: badge.x, top: badgeTop(bottom, badge.row, UNDER_LABELS, g.lanes[0]?.top ?? bottom) }}>
                    <span className="pcu-trace__label" title={tr.header}>{label}</span>
                    {tr.pinned && (
                        <button type="button" className="pcu-trace__close" aria-label={t('Remove this x-trace')}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => { e.stopPropagation(); this.props.onRemoveTrace(tr.t); }}>×</button>
                    )}
                </div>
                {!place.hidden && (place.below ? this.inLegendOrder(tr.boxes) : tr.boxes).map((b, k) => (
                    this.renderBox(b, k, tr, place, right, maxWidth, g.width)
                ))}
            </div>
        );
    }

    /**
     * A trace box: the value, then the pen's name; on two lines (a bar's period, or a name too
     * long beside the value) rather than cutting the name short. Short of room, the value with
     * the pen's shortest name on one line.
     */
    private renderBox(b: TraceView['boxes'][number], k: number, tr: TraceView, place: TracePlacement, right: boolean,
        maxWidth: number, width: number) {
        const two = b.lines === 2 && !place.compact && !place.below;
        const value = (
            <>
                <span className="pcu-trace__value">{b.value}</span>
                {b.limit && <span className="pcu-trace__limit" data-testid="pcu-trace-limit"><i style={{ color: b.limit.color }}>{b.limit.mark}</i>{b.limit.name}</span>}
            </>
        );
        const name = <span className={`pcu-trace__name${place.compact ? ' pcu-trace__name--short' : ''}`}>{place.compact ? b.short : b.name}</span>;
        // (A comparison pointed at in the legend: its boxes stand out, the others fade, as on the plot.)
        const cmp = emphasisedCompare(this.props.emphasis);
        const focus = cmp === null ? '' : isCompareBox(b.id, cmp) ? ' pcu-trace__box--forward' : ' pcu-trace__box--faded';
        const cls = `pcu-trace__box${b.muted ? ' pcu-trace__box--muted' : ''}${right ? ' pcu-trace__box--left' : ''}`
            + `${place.compact ? ' pcu-trace__box--compact' : ''}${two ? ` pcu-trace__box--two${b.word ? ' pcu-trace__box--period' : ''}` : ''}${focus}`;
        return (
            <div key={b.id} className={cls}
                style={place.below ? { top: place.dy + (k + 1) * READOUT_ROW, left: 8, maxWidth }
                    : right ? { top: b.top + place.dy, right: width - tr.x + 8, maxWidth }
                    : { top: b.top + place.dy, left: tr.x + 8, maxWidth }}
                title={b.title} data-testid="pcu-trace-box" data-id={b.id} data-lines={two ? 2 : 1}>
                {two ? (
                    <>
                        <span className="pcu-trace__row">
                            <span className="pcu-trace__swatch" style={{ background: b.color }} />
                            {value}
                            {b.word && name}
                        </span>
                        <span className="pcu-trace__row pcu-trace__row--sub" data-testid="pcu-trace-sub">{b.word ?? name}</span>
                    </>
                ) : (
                    <>
                        <span className="pcu-trace__swatch" style={{ background: b.color }} />
                        {place.compact && b.tag && <span className="pcu-trace__tag">{b.tag}</span>}
                        {b.word && !place.compact && <span className="pcu-trace__qual">{b.word}</span>}
                        {value}
                        {name}
                    </>
                )}
            </div>
        );
    }

    /**
     * Pinned traces and the hover trace, their boxes placed together so none overlap, and
     * the lowest point they reach (the canvas grows to it, so every value can be scrolled to).
     */
    private renderTraces(): { nodes: React.ReactNode; bottom: number; below: boolean } {
        const t = this.context;
        const g = this.props.geometry;
        if (!g) return { nodes: null, bottom: 0, below: false };
        // (No hover readout while a note list is open: its boxes would sit under the list.)
        const all = (this.props.hover && !this.state.flagList ? [...this.props.traces, this.props.hover] : this.props.traces)
            .filter((tr) => tr.x >= g.plotLeft - 1 && tr.x <= g.plotLeft + g.plotWidth + 1)
            // (On a phone a pinned trace's values are in the readout under the chart: only its line and time here.)
            .map((tr) => (this.props.phone && tr.pinned ? { ...tr, boxes: [] } : tr));
        // Pinned traces outside the range: a chip at that edge says they are still there.
        const outside = (side: 'left' | 'right') => this.props.traces.filter((tr) => side === 'left' ? tr.x < g.plotLeft - 1 : tr.x > g.plotLeft + g.plotWidth + 1);
        const edgeChips = (['left', 'right'] as const).filter((side) => outside(side).length).map((side) => (
            <button type="button" key={`edge-${side}`} className={`pcu-trace-edge pcu-trace-edge--${side}`} data-testid="pcu-trace-edge"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                    // To the nearest of them, keeping the span.
                    e.stopPropagation();
                    const ts = outside(side).map((tr) => tr.t);
                    const t = side === 'left' ? Math.max(...ts) : Math.min(...ts);
                    // (On whole minutes or seconds, as a person would pick it, as long as the trace stays well inside.)
                    const span = this.props.end - this.props.start;
                    const centred = t - span / 2;
                    const step = [60_000, 1_000].find((st) => {
                        const f = Math.round(centred / st) * st;
                        return t >= f + span * 0.1 && t <= f + span * 0.9;
                    });
                    const from = step ? Math.round(centred / step) * step : centred;
                    this.props.onBoxZoom(from, from + span);
                }}
                // (Inside the plot's edges by a few px: an axis's unit sits just beyond them, at the same height.)
                style={side === 'left' ? { left: g.plotLeft + EDGE_INSET, top: Math.max(0, (g.plots[0]?.top ?? 0) - 18) }
                    : { right: g.width - g.plotLeft - g.plotWidth + EDGE_INSET, top: Math.max(0, (g.plots[0]?.top ?? 0) - 18) }}
                title={`${outside(side).length === 1 ? 'A pinned trace is' : `${outside(side).length} pinned traces are`} ${side === 'left' ? 'before' : 'after'} this range: ${outside(side).map((tr) => tr.header).join(', ')}`}>
                {side === 'left' ? '◂ ' : ''}{outside(side).length === 1 ? t('pinned trace') : t('{0} pinned traces', outside(side).length)}{side === 'right' ? ' ▸' : ''}
            </button>
        ));
        const top = g.plots[0]?.top ?? g.lanes[0]?.top ?? 0;
        // Time badges centred on their lines, moved apart (on further rows when crowded) and
        // kept inside the canvas, with their remove buttons; the value boxes keep off them.
        // Badges with the full time; when they crowd onto a second row, all with the short one.
        const widthsOf = (texts: string[]) => texts.map((t, i) => t.length * 6.4 + 14 + (all[i].pinned ? 18 : 0));
        let labels = all.map((tr) => tr.header);
        let widths = widthsOf(labels);
        let badges = placeBadges(all.map((tr, i) => ({ x: tr.x, w: widths[i], pinned: tr.pinned })), g.width);
        if (badges.some((b, i) => b.row > 0 && all[i].pinned)) {
            labels = all.map((tr) => tr.short ?? tr.header);
            widths = widthsOf(labels);
            badges = placeBadges(all.map((tr, i) => ({ x: tr.x, w: widths[i], pinned: tr.pinned })), g.width);
        }
        const badgeRects = badges.map((b, i) => ({ x0: b.x - widths[i] / 2, x1: b.x + widths[i] / 2,
            y0: badgeTop(g.timeAxis.top, b.row, UNDER_LABELS, g.lanes[0]?.top ?? g.timeAxis.top),
            y1: badgeTop(g.timeAxis.top, b.row, UNDER_LABELS, g.lanes[0]?.top ?? g.timeAxis.top) + BADGE_ROW, pinned: all[i].pinned }));
        // The time labels: a readout below the chart starts under them.
        badgeRects.push({ x0: 0, x1: g.width, y0: g.timeAxis.top + 3, y1: g.timeAxis.top + g.timeAxis.height, pinned: true });
        const places = placeTraces(all.map((tr) => ({ x: tr.x, pinned: tr.pinned,
            boxes: tr.boxes.map((b) => ({ top: b.top, lines: b.lines,
                chars: b.lines === 2
                    ? Math.max(b.value.length + (b.limit ? b.limit.name.length + 2 : 0) + (b.word ? b.name.length + 1 : 0), (b.word ?? b.name).length)
                    : b.value.length + b.name.length + (b.word ? b.word.length + 1 : 0) + (b.limit ? b.limit.name.length + 2 : 0),
                // (A box short of room leaves out what a bar is: the value with the pen's short name.)
                valueChars: b.value.length + (b.tag ? b.tag.length + 1 : 0) + b.short.length + 1 + (b.limit ? b.limit.name.length + 2 : 0),
                home: b.home, wide: !!b.word })) })),
            g.width, g.plotLeft + g.plotWidth, top, g.timeAxis.top, badgeRects);
        let bottom = 0;
        all.forEach((tr, i) => {
            if (!tr.pinned) return;
            bottom = Math.max(bottom, places[i].bottom + 4);
            // (The one row of badges under the time labels fits in the chart's bottom margin.)
            if (badges[i].row === 0) bottom = Math.max(bottom, badgeTop(g.timeAxis.top, 0, UNDER_LABELS) + BADGE_ROW - 2);
        });
        return { nodes: [...edgeChips, ...all.map((tr, i) => this.renderTrace(tr, tr.pinned ? `t${tr.t}` : 'hover', places[i], badges[i], labels[i]))],
            bottom, below: all.some((tr, i) => tr.pinned && !!places[i].below) };
    }

    /**
     * The range brushes: a band over the plots and lanes for each, cut at the plot's edges (one
     * wholly outside the range is not drawn: the table under the chart still lists it), with its
     * number and × at its foot. The keyboard's brush on its way is drawn from its start to the reading.
     */
    private renderBrushes(): React.ReactNode {
        const t = this.context;
        const g = this.props.geometry;
        if (!g) return null;
        const { start, end } = this.props;
        const top = g.plots[0]?.top ?? g.lanes[0]?.top ?? 0;
        const height = g.timeAxis.top - top;
        const left = g.plotLeft;
        const right = g.plotLeft + g.plotWidth;
        const band = (a: number, b: number) => {
            const x0 = Math.max(left, xOf(g, a, start, end));
            const x1 = Math.min(right, xOf(g, b, start, end));
            return x1 > x0 ? { x0, x1 } : null;
        };
        // (Its number at the foot of the last plot: on a step lane it would hide the states, at the top the note flags.)
        const last = g.plots[g.plots.length - 1];
        const tagTop = Math.max(0, (last ? last.top + last.height : g.timeAxis.top) - top - 22);
        const nodes = (this.props.brushes ?? []).map((br, i) => {
            const at = band(br.start, br.end);
            if (!at) return null;
            const n = i + 1;
            return (
                <div key={`b${br.start}-${br.end}`} className="pcu-brush" data-testid="pcu-brush" data-index={n}
                    style={{ left: at.x0, width: Math.max(1, at.x1 - at.x0), top, height }}>
                    <span className="pcu-brush__tag" style={{ top: tagTop }}>
                        <span className="pcu-brush__num">{n}</span>
                        <button type="button" className="pcu-brush__close" aria-label={t('Remove range brush {0}', n)} data-testid="pcu-brush-remove"
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => { e.stopPropagation(); this.props.onRemoveBrush(i); }}>×</button>
                    </span>
                </div>
            );
        });
        const kb = this.state.keyBrush;
        const keyAt = kb !== null && this.keyT !== null ? band(Math.min(kb, this.keyT), Math.max(kb, this.keyT)) : null;
        return (
            <>
                {nodes}
                {keyAt && <div className="pcu-brush pcu-brush--drawing" data-testid="pcu-brush-drawing"
                    style={{ left: keyAt.x0, width: Math.max(1, keyAt.x1 - keyAt.x0), top, height }} />}
            </>
        );
    }

    render() {
        const t = this.context;
        const box = this.state.box;
        const g = this.props.geometry;
        const traces = this.renderTraces();
        // The chart keeps its height; values of crowded pinned traces below it make the
        // canvas taller, to scroll to.
        const height = g ? Math.max(g.height, Math.ceil(traces.bottom)) : undefined;
        return (
            <div className="pcu-canvas" ref={(el) => { this.viewport = el; }} data-testid="pcu-canvas" onScroll={this.onCanvasScroll}>
                {/* Values of crowded pinned traces below the chart: a chip at the plot's top right says so and goes
                    there, only while they are out of view (it covers no trace's time or ×). */}
                {g && traces.below && !this.state.belowInView && (
                    <div className="pcu-canvas__more-wrap" style={{ top: 0 }}>
                        <button type="button" className="pcu-canvas__more" data-testid="pcu-trace-more"
                            // (At the bottom right of the last plot: the top is where note flags sit.)
                            style={{ marginTop: Math.max(4, (g.plots.length ? g.plots[g.plots.length - 1].top + g.plots[g.plots.length - 1].height : g.timeAxis.top) - 32),
                                marginRight: g.width - g.plotLeft - g.plotWidth + 6 }}
                            onPointerDown={(e) => e.stopPropagation()}
                            // (To the first readout below the chart, not past it to the end.)
                            onClick={() => {
                                this.viewport?.scrollTo({ top: Math.max(0, g.timeAxis.top + g.timeAxis.height - 40), behavior: 'smooth' });
                                // (The focus goes with it, to the first readout, as the chip goes away.)
                                this.viewport?.querySelector<HTMLElement>('[data-testid="pcu-trace-readout"]')?.focus({ preventScroll: true });
                            }}>
                            {t('Trace values below ↓')}</button>
                    </div>
                )}
                <div className="pcu-canvas__inner" style={{ height }}>
                <div className="pcu-canvas__chart" ref={(el) => { this.host = el; }} style={{ height: g ? g.height : undefined, bottom: g ? 'auto' : undefined }} />
                <div className="pcu-canvas__overlay" ref={(el) => {
                    this.overlay = el;
                    if (el) (el as unknown as { pcuEmphasis?: () => unknown }).pcuEmphasis = this.drawnEmphasis;
                }}
                    style={{ cursor: this.cursor(), touchAction: this.props.cleanNavigation || this.props.locked || (height && this.viewport && height > this.viewport.clientHeight + 1) ? 'pan-y' : 'none' }}
                    onPointerDown={this.onPointerDown} onPointerMove={this.onPointerMove}
                    onPointerUp={this.onPointerUp} onPointerCancel={this.onPointerUp}
                    onPointerLeave={this.onLeave} onDoubleClick={this.onDoubleClick}
                    // (A middle-button press starts no scrolling of the browser's own over the plot: it pans.)
                    onMouseDown={(e) => { if (e.button === 1 && !this.props.locked) e.preventDefault(); }}
                    // From the keyboard: the arrow keys move the reading, Enter pins a trace there.
                    title={this.props.cleanNavigation ? t('Drag to pan. Alt or Option-scroll, or pinch, to zoom time.') : undefined}
                    tabIndex={0} role="application" aria-roledescription={t('trend chart')}
                    aria-label={t(this.props.cleanNavigation ? 'Trend chart: Alt with Left or Right pans time, Plus and Minus zoom, Backspace restores the previous range, Left and Right move the reading'
                        : this.props.locked ? 'Trend chart: Left and Right move the reading (Shift for larger steps), Home and End go to the edges'
                        : this.props.tool === 'brush' ? 'Trend chart: Left and Right move the reading (Shift for larger steps), Home and End go to the edges, Enter marks the start of a range brush there and Enter again its end, Escape cancels it'
                        : 'Trend chart: Left and Right move the reading (Shift for larger steps), Home and End go to the edges, Enter pins a trace there, Escape takes back the last pinned trace, then the reading')}
                    onKeyDown={this.onPlotKey} onFocus={this.onPlotFocus} onBlur={this.onPlotBlur}
                    data-limits={this.limitsDrawn()} data-bar-caps={this.capsDrawn()} data-provisional={this.provisionalDrawn()} data-emphasis={this.props.emphasis || undefined} data-testid="pcu-plot">
                    {g && !this.props.cleanNavigation && g.axes.map((a) => (
                        <div key={`axis-${a.axis.key}-${a.axis.plot}`} className="pcu-axis-handle" data-axis={a.axis.key} data-plot={a.axis.plot}
                            title={this.props.locked ? a.axis.unit || undefined : t('{0}: drag to scale, Shift-drag to move, scroll to scale, double-click for auto', a.axis.unit || t('Axis'))}
                            style={{ left: a.rect.left, top: a.rect.top, width: a.rect.width, height: a.rect.height }}>
                            {a.axis.manual && !this.props.locked && (
                                // A hand-set scale says so, and goes back to automatic in one click.
                                <button type="button" className="pcu-axis-auto" data-testid="pcu-axis-auto" data-axis={a.axis.key}
                                    title={t('{0} is scaled by hand: click for automatic', a.axis.unit || t('This axis'))}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => { e.stopPropagation(); this.props.onAxisReset(a.axis.key); }}>{t('Manual ↺')}</button>
                            )}
                        </div>
                    ))}
                    {(() => {
                        const clusters = clusterFlags(this.props.flags ?? [], flagGap());
                        // (The open list belongs to the first group with one of its notes, so a group that gains or
                        // loses a note as Live moves keeps its list open.)
                        const open = this.state.flagList;
                        const openIndex = open ? clusters.findIndex((c) => c.some((x) => open.includes(x.id))) : -1;
                        return clusters.map((c, ci) => {
                        const f = c[0];
                        const many = c.length > 1;
                        // (A group's flag sits in the middle of its notes.)
                        const cx = flagX(c);
                        const key = c.map((x) => x.id).join('|');
                        return (
                            <React.Fragment key={key}>
                                <button type="button" className="pcu-flag-hit"
                                    data-testid="pcu-note-flag" data-count={c.length}
                                    title={many ? `${t('{0} notes here: click to list them', c.length)}\n\n${c.map((x) => x.text.split('\n')[0]).join('\n')}` : f.text}
                                    aria-label={many ? t('{0} notes', c.length) : t('Note: {0}', f.text)} style={{ left: cx, top: f.y }}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        // Several, or one that cannot be changed: its text in a list (a tap has no hover).
                                        if (many || !f.open) this.setState({ flagList: ci === openIndex ? null : c.map((x) => x.id) });
                                        else this.props.onFlag?.(f.id);
                                    }}>
                                    <span className={`pcu-flag${many ? ' pcu-flag--many' : ''}`} style={{ color: f.color }}>{many ? c.length : null}</span>
                                </button>
                                {ci === openIndex && g && (
                                    <div className="pcu-flaglist" role="menu" data-testid="pcu-note-list"
                                        style={{ width: Math.min(260, g.width - 8), left: Math.max(4, Math.min(g.width - 4 - Math.min(260, g.width - 8), f.x - 120)), top: f.y + 18 + Math.min(220, c.length * 44 + 8) > g.height ? Math.max(4, f.y - Math.min(220, c.length * 44 + 8) - 4) : f.y + 18 }}
                                        onPointerDown={(e) => e.stopPropagation()}>
                                        <div className="pcu-flaglist__head">
                                            <span>{c.length === 1 ? t('Note') : t('{0} notes', c.length)}</span>
                                            <button type="button" className="pcu-icon" aria-label={t('Close')} data-testid="pcu-note-list-close"
                                                onClick={(e) => { e.stopPropagation(); this.setState({ flagList: null }); }}>×</button>
                                        </div>
                                        {c.map((x) => (
                                            <button key={x.id} type="button" role="menuitem" disabled={!x.open}
                                                onClick={(e) => { e.stopPropagation(); this.setState({ flagList: null }); this.props.onFlag?.(x.id); }}>
                                                <span className="pcu-flaglist__dot" style={{ background: x.color }} />
                                                <span className="pcu-flaglist__text">{x.text}</span>
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </React.Fragment>
                        );
                        });
                    })()}
                    {this.renderBrushes()}
                    {box && g && (
                        <div className={this.state.brushing ? 'pcu-brush pcu-brush--drawing' : 'pcu-box'} data-testid={this.state.brushing ? 'pcu-brush-drawing' : undefined}
                            style={{ left: Math.min(box.x0, box.x1), width: Math.abs(box.x1 - box.x0),
                            top: g.plots[0]?.top ?? g.lanes[0]?.top ?? 0, height: g.timeAxis.top - (g.plots[0]?.top ?? g.lanes[0]?.top ?? 0) }} />
                    )}
                    {traces.nodes}
                </div>
                </div>

            </div>
        );
    }
}
