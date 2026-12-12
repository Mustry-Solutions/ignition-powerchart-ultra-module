/**
 * What the chart draws, from what it shows: the axis layout (with the plots picked by itself when
 * the unit axes do not fit, `arrange`), its geometry, each step lane's header fitted to its lane,
 * and the ECharts option. Every input is handed in, the clock too, so it is the same for the same
 * inputs. Pure; the component keeps it while its inputs are the same.
 */
import { AxisLayout } from './axes';
import { arrange, AutoStacked, Geometry, TILE_MIN_PLOT } from './layout';
import { laneHead, LaneMeasure } from './legend';
import { PenLabel } from './names';
import { Ink } from './ink';
import { AlarmEvent, buildOption, drawsConditionRow, RenderPen } from './options';
import { ChartState, Note } from './state';
import type { Cut, ScaleTick } from './timeScale';

export interface ChartModelInput {
    chart: Pick<ChartState, 'start' | 'end' | 'live' | 'stacked' | 'axes' | 'plotMode' | 'onePlot' | 'markers' | 'band' | 'pens'>;
    /** Its pens as drawn, in the chart's order (renderPens). */
    pens: RenderPen[];
    /** The component's size in pixels. */
    width: number;
    height: number;
    /** A dashboard tile (the clean display): it does not scroll, so its plots may be shorter and the date under the time axis stays in view. */
    tile: boolean;
    /** The notes drawn. */
    notes: Note[];
    alarms: AlarmEvent[];
    /** When the history on screen was read (its `asOf`), if known. */
    readAt?: number;
    tz: string;
    /** The time now. */
    now: number;
    /** A pen's label, for its lane's header. */
    label(id: string): PenLabel;
    /** Text widths for a lane's header. */
    measure: LaneMeasure;
    /** The colours it is drawn with; the light theme's when not given. */
    ink?: Ink;
    /**
     * Chain View or Capsule Time: the axis's own ticks and the cuts between capsules (the chart's
     * range is then the part of the view's axis shown, and every time on it is along x).
     */
    scale?: { ticks: ScaleTick[]; cuts: Cut[] };
}

export interface ChartModel {
    option: Record<string, unknown>;
    layout: AxisLayout;
    geometry: Geometry;
    /** Why it shows a plot per unit although one plot was asked for (see arrange). */
    autoStacked?: AutoStacked;
}

export function chartModel(input: ChartModelInput): ChartModel {
    const { chart, now } = input;
    // (Drawn, and fitted on its axis, from a read's provisional slices in its data's place: only here.)
    const pens = input.pens.map((p) => (p.preview && !p.discrete ? { ...p, data: p.preview } : p));
    const end = chart.end;
    // (A condition has no axis: it is drawn in its own row at the top.)
    const conditions = pens.filter(drawsConditionRow).length;
    const axisPens = pens.filter((p) => !p.condition).map((p) => {
        const st = chart.pens.find((x) => x.id === p.id)!;
        return {
            id: p.id, unit: p.unit, side: st.axis, visible: p.visible, discrete: p.discrete, plot: st.plot,
            data: p.data, extra: p.compare?.map((c) => c.data), linear: p.line !== 'step',
            limits: p.limits?.levels.map((l) => l.value), bars: p.style === 'bar' && !p.discrete ? { now } : undefined
        };
    });
    const { layout, geometry: g, autoStacked } = arrange(axisPens, chart.start, end, chart.stacked, chart.axes, input.width,
        input.height, chart.plotMode ?? 'unit', !!chart.onePlot, input.tile ? TILE_MIN_PLOT : undefined, conditions);
    // (Each step lane's header: its label and the colour key of its states, fitted to the lane.)
    const headed = pens.map((p) => {
        const lane = layout.lanes.indexOf(p.id);
        return lane >= 0 && g.lanes[lane] ? { ...p, laneHead: laneHead(p, input.label(p.id), g.lanes[lane].width, input.measure) } : p;
    });
    const option = buildOption({
        // (Drawn up to the time the data was read, the same cutoff the readings use, not the
        // clock at drawing: else "last read" moved whenever anything redrew.)
        // (A view draws each capsule to its end: its own reads say how far they reach.)
        pens: headed, layout, geometry: g, start: chart.start, end,
        until: input.scale ? end : chart.live ? end : Math.min(end, now, input.readAt ?? Infinity),
        ...(input.readAt !== undefined ? { readAsOf: input.readAt } : {}),
        ...(input.scale ? { scale: input.scale } : {}),
        tz: input.tz, now, live: chart.live, markers: chart.markers, band: chart.band, notes: input.notes, alarms: input.alarms,
        ...(input.ink ? { ink: input.ink } : {})
    });
    return { option, layout, geometry: g, ...(autoStacked ? { autoStacked } : {}) };
}
