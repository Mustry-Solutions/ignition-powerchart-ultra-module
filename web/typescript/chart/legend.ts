/**
 * What the legend shows, made from what the chart knows: its pens (label, swatch, unit, tooltip,
 * errors and the Pens tab's groups), a step lane's header, the comparisons its head has room for
 * and the earlier bars that failed beside them, and the phone readout's rows. The chart hands in
 * its facts (labels, tag info, the layout drawn, text widths); React only draws the result and
 * keeps the events. Pure.
 */
import { loadOf, loadText, loadTip, PenLoads, penLoading } from './loadTimes';
import { AxisLayout } from './axes';
import { BARS_INCOMPLETE, BARS_QUALITY_MIXED, barQualifier, barValueChoice, periodWords } from './bars';
import { Comparison, foldComparisons } from './compare';
import { distinctStates, STATE_PALETTE, stateColor } from './discrete';
import { formatValue } from './format';
import { fitLabel, fullLabel, PenLabel } from './names';
import { AlarmEvent, RenderPen } from './options';
import { CompareBars } from './penData';
import { penGroup, showGroups } from './penGroups';
import { plotGroups, unitsOf } from './penRows';
import { ReadingContext, ReadoutReading, readoutReading } from './readings';
import { hasDataIn, PenResult } from './series';
import { ChartState, PenState } from './state';

/** How a pen is drawn, for its swatch. */
export type SwatchStyle = 'line' | 'area' | 'bar' | 'points' | 'lane' | 'condition';

/** One pen in the legend: what names it and how it looks, never a value. */
export interface LegendPen {
    id: string;
    label: PenLabel;
    color: string;
    dash: 'solid' | 'dashed' | 'dotted';
    /** Its line's width in pixels; unset: 2. */
    width?: number;
    style: SwatchStyle;
    /** A step lane's state colours (up to four are shown). */
    laneColors?: string[];
    unit: string;
    /** Bars per period: what a bar is ("sum per hour"), and short ("sum/h") for a narrow cell. */
    qualifier?: { long: string; short: string };
    visible: boolean;
    error?: string;
    /** Nothing in the range: the swatch is drawn hollow. */
    noData?: boolean;
    flash?: boolean;
    /** Tooltip lines: where the label comes from, the tag tooltip, the unit, the error, its load times. */
    tip: string;
    /** Its data is on its way (its own read, or one of the pens it is worked out from): a spinner in its swatch's place. */
    loading?: boolean;
    /**
     * Its last read's times ("0.42 s · query 0.35 s"), while View > Load times is on ('' before its
     * first read came): after its unit on a desktop, in the phone's Pens sheet. Its tooltip says them always.
     */
    load?: string;
    /** The Pens tab's group ("Plot 1", "Step lanes"), for the phone's Pens sheet, and its place there. */
    group?: string;
    groupUnits?: string;
    groupOrder?: number;
}

/** A pen's row in the phone's readout: its legend entry and what it reads at the trace's time. */
export interface ReadoutRow extends ReadoutReading {
    pen: LegendPen;
}

/** What the legend's pens are made from, beyond the pens as drawn. */
export interface LegendInput {
    /** The pens as drawn (chart/options.ts), in the Pens tab's order. */
    pens: RenderPen[];
    chart: Pick<ChartState, 'pens' | 'start' | 'end'>;
    data: Record<string, PenResult>;
    /** A clean display: its legend leaves step lanes (their header says them) and hidden pens out. */
    clean: boolean;
    /** The plots and axes as last drawn: the phone's Pens sheet groups by them. */
    layout: Pick<AxisLayout, 'axes' | 'plots'> | null;
    /** A history read for the range on screen is on its way: "no data" is not said yet. */
    pending: boolean;
    /** The pen whose entry flashes (just added). */
    flashPen: string | null;
    label(id: string): PenLabel;
    /** The tag's friendly name, when its info is known. */
    friendlyName(pen: PenState): string | undefined;
    /** Why the tag's info could not be read, if so. */
    infoError(pen: PenState): string | undefined;
    /** Whether the pen is drawn as bars per period (its bars setting applies). */
    barsShown(pen: PenState): boolean;
    /** Where a named calculated pen comes from ("Calculated: ..."), for its tooltip. */
    source(pen: PenState): string;
    /** Each pen's load (chart/loadTimes.ts): its spinner, its times in its tooltip, and beside it while `showTimes`. */
    loads?: PenLoads;
    showTimes?: boolean;
    /** The pens a calculated pen or a condition is worked out from: it loads while any of them does. */
    inputsOf?(id: string): readonly string[];
}

/** The legend's pens: conditions, lines, then step lanes (a hidden pen keeps its place, but for a clean display). */
export function legendPens(input: LegendInput): LegendPen[] {
    const { pens, chart, data, clean, layout } = input;
    const ordered = [...pens.filter((x) => x.condition), ...pens.filter((x) => !x.discrete && !x.condition), ...pens.filter((x) => x.discrete)];
    // The phone's Pens sheet heads its pens as the Pens tab does: by plot, step lanes, hidden.
    const plots = plotGroups(layout);
    const groupOf = (pen: RenderPen) => penGroup({ discrete: pen.discrete, plot: pen.visible ? plots.plotOf.get(pen.id) ?? 0 : 0,
        plotUnits: unitsOf(plots, pen.id), condition: pen.condition ? { shown: pen.visible } : undefined });
    const grouped = showGroups(layout?.plots ?? 1, new Set(ordered.map((x) => groupOf(x).key)).size);
    return ordered.filter((x) => !(clean && (x.discrete || !x.visible))).map((pen) => {
        const st = chart.pens.find((x) => x.id === pen.id)!;
        const r = data[pen.id];
        const d = r?.data;
        const label = input.label(pen.id);
        const friendly = input.friendlyName(st);
        const error = r?.error?.message ?? input.infoError(st);
        // (Its load, read for the tag it shows now: a pen id given to another pen does not take it over.)
        const own = st.kind === 'tag' ? loadOf(input.loads, pen.id, st.path) : undefined;
        // (Not of a pen drawn from provisional slices: its own answer is still to come.)
        const noData = pen.visible && !!d && !pen.preview && !input.pending && !r.awaitingBinding && !hasDataIn(d, chart.start, chart.end);
        const bars = st.bars && input.barsShown(st) ? st.bars : undefined;
        const laneColors = pen.discrete && d
            ? [...new Set(distinctStates(d).slice(0, 4).filter((v) => v !== null).map((v) => stateColor(v, pen.states, STATE_PALETTE, pen.stateColors)))]
            : undefined;
        const source = label.kind === 'path' ? label.full
            : label.kind === 'named' ? `${label.text}\nName set on this chart. Tag: ${st.path ?? ''}`
                : label.kind === 'bound' ? `Bound pen "${label.text}" (binding ${st.ref ?? ''})`
                    : st.name ? `${st.name}\n${input.source(st)}` : `Calculated: ${label.text}`;
        // (A calculated pen or a condition loads while a pen it is worked out from does. Its tooltip,
        // which a screen reader says too, says so, as the spinner does.)
        const loading = !!r?.awaitingBinding || (st.kind === 'tag' ? !!own?.loading : !!input.loads && penLoading(input.loads, pen.id, input.inputsOf));
        const tip = [source,
            friendly && friendly !== label.text ? `Tag tooltip: ${friendly}` : '',
            pen.unit && !pen.discrete && !pen.condition ? `Unit: ${pen.unit}` : '',
            pen.condition ? `${pen.condition.capsules.length} capsule${pen.condition.capsules.length === 1 ? '' : 's'} in this range` : '',
            bars ? `One bar per ${periodWords(bars)}: ${barValueChoice(bars.value)} of its values` : '',
            bars && d?.qualityMixed ? BARS_QUALITY_MIXED : '',
            bars && d?.incomplete ? BARS_INCOMPLETE : '',
            error ? `Error: ${error}` : '',
            noData ? 'No data in this range' : '',
            d?.truncated ? 'More data than the chart reads at once: zoom in for every point' : '',
            loading ? 'Loading: its data is on its way.' : '',
            clean ? '' : loadTip(own)].filter(Boolean).join('\n');
        // (While the legend says times, every pen has its place for them, empty until its first read comes.)
        const load = input.showTimes ? loadText(own) ?? '' : undefined;
        const group = grouped ? groupOf(pen) : null;
        return {
            id: pen.id, label, color: pen.color, dash: pen.dash, ...(pen.width !== undefined ? { width: pen.width } : {}), style: pen.condition ? 'condition' as const : pen.discrete ? 'lane' as const : pen.style ?? 'line',
            laneColors, unit: pen.discrete || pen.condition ? '' : pen.unit, visible: pen.visible, error, noData, flash: input.flashPen === pen.id, tip,
            qualifier: bars ? { long: barQualifier(bars), short: barQualifier(bars, true) } : undefined,
            ...(loading ? { loading } : {}), ...(load !== undefined ? { load } : {}),
            ...(group ? { group: group.title, groupUnits: group.units, groupOrder: group.order } : {})
        };
    });
}

export type LaneHead = NonNullable<RenderPen['laneHead']>;

/** Text widths for a lane's header: its key's text and its label (bold), in pixels. */
export interface LaneMeasure {
    text(s: string): number;
    bold(s: string): number;
}

/**
 * A step lane's header: the pen's label and the colour key of the states in its data (up to
 * five, then "+2"), fitted to the lane's width; the key gives way before the label does.
 */
export function laneHead(p: RenderPen, label: PenLabel, width: number, measure: LaneMeasure): LaneHead {
    const states = p.data ? distinctStates(p.data).filter((v) => v !== null) : [];
    let key = states.slice(0, 5).map((v) => ({ text: formatValue(v, p.format, undefined, p.states),
        color: stateColor(v, p.states, STATE_PALETTE, p.stateColors) }));
    // (Each entry: its swatch, a gap, its text and the gap to the next; "+N" takes 30 px.)
    const keyWidth = (list: typeof key) => list.reduce((n, k) => n + 8 + 3 + 8 + measure.text(k.text), 0) + (states.length > list.length ? 30 : 0);
    const want = Math.min(measure.bold(fullLabel(label)), 140);
    while (key.length && width - keyWidth(key) < want) key = key.slice(0, -1);
    return { label: fitLabel(label, width - keyWidth(key) - 4, measure.bold).text, key, more: states.length - key.length };
}

/**
 * A comparison whose earlier bars could not be read for some pens, or (`incomplete`) were read
 * with periods left out (BARS_INCOMPLETE): said beside it in the legend's head, so a period left
 * out never reads as one with no data.
 */
export interface CompareError {
    key: string;
    label: string;
    names: string;
    why: string;
    incomplete?: boolean;
}

/**
 * The comparisons whose earlier bars failed for a visible bar pen, each with the pens' names and
 * the first error; then those whose earlier bars for a visible bar pen left periods out. Only bars
 * read for the pen's setting and the comparison's shift count.
 */
export function compareErrors(comparisons: Comparison[], pens: PenState[], compareBars: Record<string, Record<string, CompareBars>>,
    barsKey: (p: PenState) => string | null, name: (p: PenState) => string): CompareError[] {
    const read = (c: Comparison) => pens.filter((p) => p.visible && barsKey(p) !== null).map((p) => ({ p, b: compareBars[c.key]?.[p.id] }))
        .filter(({ p, b }) => b && b.spec === barsKey(p) && b.shift === c.shift);
    const failed = comparisons.flatMap((c) => {
        const bad = read(c).filter(({ b }) => b!.error);
        return bad.length ? [{ key: c.key, label: c.label, names: bad.map(({ p }) => name(p)).join(', '), why: bad[0].b!.error!.message }] : [];
    });
    const incomplete = comparisons.flatMap((c) => {
        const cut = read(c).filter(({ b }) => !b!.error && b!.data?.incomplete);
        return cut.length ? [{ key: c.key, label: c.label, names: cut.map(({ p }) => name(p)).join(', '), why: BARS_INCOMPLETE, incomplete: true }] : [];
    });
    return [...failed, ...incomplete];
}

/**
 * How many comparisons the legend's head shows beside the shared folders (and the alarm count),
 * the rest folded into "+N": `width` is the legend's, `prefix` the folders' text width (0 for none).
 */
export function headComparisons(comparisons: Comparison[], width: number, prefix: number, alarms: boolean, measure: (s: string) => number): number {
    const room = width - (prefix ? prefix * 0.92 + 14 : 0) - (alarms ? 130 : 0) - 8;
    // (Each: its dash swatch, a gap, its label and the gap to the next; "+N" takes 44 px.)
    return foldComparisons(comparisons.map((c) => 20 + 6 + measure(c.label) + 14), room, 44);
}

/** The phone readout's rows at a trace's time: the visible pens in the legend's order, each with its reading. */
export function readoutRows(legend: LegendPen[], pens: RenderPen[], t: number, ctx: ReadingContext): ReadoutRow[] {
    return legend.filter((x) => x.visible)
        .map((lp) => ({ pen: lp, ...readoutReading(pens.find((x) => x.id === lp.id)!, t, ctx, lp.label.full) }));
}

/**
 * The pen an alarm in the alarm list is on: the tag pen of its whole tag path (in any case, and
 * with the spaces the gateway trims around the provider and each folder), never one whose path
 * is only part of it, nor the same path under another provider.
 */
export function alarmPen(a: Pick<AlarmEvent, 'path'>, pens: PenState[]): PenState | undefined {
    const key = (path: string) => {
        const m = /^\s*\[([^\]]*)\](.*)$/.exec(path);
        return m ? `[${m[1].trim()}]${m[2].split('/').map((x) => x.trim()).join('/')}`.toLowerCase() : path.trim().toLowerCase();
    };
    const path = key(a.path);
    return pens.find((p) => p.kind === 'tag' && !!p.path && key(p.path) === path);
}
