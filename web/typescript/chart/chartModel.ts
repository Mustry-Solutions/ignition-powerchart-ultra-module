/**
 * What the chart draws, from what it shows: the axis layout (with the plots picked by itself when
 * the unit axes do not fit, `arrange`), its geometry, each step lane's header fitted to its lane,
 * and the ECharts option. Every input is handed in, the clock too, so it is the same for the same
 * inputs. Pure; the component keeps it while its inputs are the same.
 */
import { AxisLayout } from './axes';
import { arrange, AutoStacked, AXIS_WIDTH, Geometry, SIDE_PAD, TILE_MIN_PLOT } from './layout';
import { laneHead, LaneMeasure } from './legend';
import { fitLabel, PenLabel } from './names';
import { Ink } from './ink';
import { limitValuesIn } from './limits';
import { AlarmEvent, buildOption, drawsConditionRow, RenderPen, soloPen, yAxisId } from './options';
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
    /** A pen's label, for its lane's header and the title of an axis it has alone. */
    label(id: string): PenLabel;
    /** Text widths for a lane's header and an axis's title. */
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
            limits: p.limits ? limitValuesIn(p.limits.levels, chart.start, end) : undefined, bars: p.style === 'bar' && !p.discrete ? { now } : undefined
        };
    });
    const { layout, geometry: g, autoStacked } = arrange(axisPens, chart.start, end, chart.stacked, chart.axes, input.width,
        input.height, chart.plotMode ?? 'unit', !!chart.onePlot, input.tile ? TILE_MIN_PLOT : undefined, conditions);
    // (Each step lane's header: its label and the colour key of its states, fitted to the lane.)
    const headed = pens.map((p) => {
        const lane = layout.lanes.indexOf(p.id);
        return lane >= 0 && g.lanes[lane] ? { ...p, laneHead: laneHead(p, input.label(p.id), g.lanes[lane].width, input.measure) } : p;
    });
    const axisTitles = titles(layout, g, pens, input);
    const option = buildOption({
        // (Drawn up to the time the data was read, the same cutoff the readings use, not the
        // clock at drawing: else "last read" moved whenever anything redrew.)
        // (A view draws each capsule to its end: its own reads say how far they reach.)
        pens: headed, layout, geometry: g, start: chart.start, end,
        until: input.scale ? end : chart.live ? end : Math.min(end, now, input.readAt ?? Infinity),
        ...(input.readAt !== undefined ? { readAsOf: input.readAt } : {}),
        ...(input.scale ? { scale: input.scale } : {}),
        tz: input.tz, now, live: chart.live, markers: chart.markers, band: chart.band, notes: input.notes, alarms: input.alarms, axisTitles,
        ...(input.ink ? { ink: input.ink } : {})
    });
    return { option, layout, geometry: g, ...(autoStacked ? { autoStacked } : {}) };
}

/** Smallest room for a name beside its unit: else the axis says its unit only. */
const MIN_NAME_PX = 24;

/**
 * The title of each axis that shows one pen: its label with its unit, fitted to the room the axis has
 * for it (as fitLabel fits a label: folders left out first), at the axis title's 11 px. Along the axis
 * when the plots are stacked; in one plot above it, the axis nearest the plot running inward over a
 * share of the plot's width, any other outward within its own slot (the outermost to the edge).
 */
function titles(layout: AxisLayout, g: Geometry, pens: RenderPen[], input: ChartModelInput): Record<string, string> {
    const measure = (s: string) => input.measure.text(s) * 1.1;
    const out: Record<string, string> = {};
    for (const a of layout.axes) {
        const pen = soloPen(pens, a);
        if (!pen) continue;
        const outermost = !layout.axes.some((b) => b.side === a.side && b.plot === a.plot && b.slot > a.slot);
        const room = layout.plots > 1 ? (g.plots[a.plot]?.height ?? 0) - 12
            : a.slot === 0 ? Math.min(320, g.plotWidth * 0.4)
                : AXIS_WIDTH - 6 + (outermost ? SIDE_PAD : 0);
        const unit = a.unit ? ` (${a.unit})` : '';
        const left = room - measure(unit);
        if (left < MIN_NAME_PX) continue;
        // (The axis name is rich text: a pen's own braces and bars would read as styles, as in a limit's label.)
        out[yAxisId(a)] = (fitLabel(input.label(pen.id), left, measure).text + unit).replace(/[{}|]/g, ' ');
    }
    return out;
}

