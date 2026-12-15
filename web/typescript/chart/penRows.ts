/**
 * The Pens tab's rows and the notes list, made from what the chart knows: each pen's name, unit,
 * format, how it is shown, its state colours, its points or bars in the range, the plot it is in
 * and the units on that plot; each note on screen with the pen it is on. The chart hands in its
 * facts (labels, tag info, the layout drawn); the side panel only draws the result. Pure.
 */
import { AxisLayout } from './axes';
import { distinctStates, ownStateKeys, STATE_PALETTE, stateColor, stateKey } from './discrete';
import { formatValue } from './format';
import { PenFacts } from './penFacts';
import { gapText } from './readings';
import { GAP, PenData, PenResult, Value, windowOf } from './series';
import { ShowAs } from './showAs';
import { ChartState, Note, PenState, tagPath } from './state';

export interface PenRow {
    pen: PenState;
    /** Drawn from provisional slices: its values are not said until its own answer comes. */
    loading?: true;
    /** How it is drawn now (a step lane, or a numeric style), for the "Show as" choice. */
    showAs?: ShowAs;
    /** A step lane's states with their colour, and whether the chart sets that colour itself. */
    /**
     * A step lane's states: the key its colour is kept under (discrete.stateKey), the text the lane
     * shows, its colour, and the keys of the pen's own colours that name it (none: not set here).
     */
    states?: Array<{ key: string; label: string; color: string; own: boolean; ownKeys: string[] }>;
    name: string;
    unit: string;
    format: string;
    source: string;
    discrete: boolean;
    error?: string;
    points: number;
    aggregated: boolean;
    /** A calculated pen: "aggregated" means it is computed from aggregated inputs. */
    calculated?: boolean;
    /** No sample in the range: the time of the earlier value the pen holds. */
    heldFrom?: string;
    /** A discrete lane with its changes reduced to the chart width. */
    reduced?: boolean;
    /** Live values were skipped because they came too fast. */
    overrun?: boolean;
    /** Shown as one bar per period: how many bars, and whether the last one is still filling. */
    bars?: { count: number; running: boolean;
        /** The last one, still filling, beyond the plot: its value and where ("102,138.9, above the plot"). */
        beyond?: string };
    /** A condition: its periods in the range, whether the last is still open, and whether it is shown. */
    condition?: { count: number; open: boolean; shown: boolean;
        /** Of them, those a view can show: not true since before the range (`conditions.viewable`). */
        viewable: number };
    /** The plot the pen is drawn in (1 = top); 0 for a step lane, a condition or a hidden pen. */
    plot: number;
    /** Units on that plot, for its heading. */
    plotUnits?: string;
}

/** A note in the list: from the pen's historian, or kept with the chart. */
export interface NoteRow {
    id: string;
    t: number;
    t2?: number;
    text: string;
    /** Name of the pen it is on; empty for a chart note. */
    pen: string;
    color?: string;
    historian: boolean;
    /** From a binding on the view (batches and such): shown, not changed here. */
    readOnly?: boolean;
    /** A historian note that cannot be changed here, whoever asks, and why (noteFixed). */
    fixed?: string;
}

/** Which plot each pen is drawn in (1 = top), and the units on each plot, from the layout drawn. */
export interface PlotGroups {
    plotOf: Map<string, number>;
    plotUnits: Map<number, string[]>;
}

export function plotGroups(layout: Pick<AxisLayout, 'axes'> | null): PlotGroups {
    const plotOf = new Map<string, number>();
    const plotUnits = new Map<number, string[]>();
    layout?.axes.forEach((a) => {
        a.penIds.forEach((id) => plotOf.set(id, a.plot + 1));
        const u = plotUnits.get(a.plot + 1) ?? [];
        if (a.unit) u.push(a.unit);
        plotUnits.set(a.plot + 1, u);
    });
    return { plotOf, plotUnits };
}

/** The units on the plot a pen is drawn in, for its group's heading. */
export function unitsOf(groups: PlotGroups, id: string): string {
    return (groups.plotUnits.get(groups.plotOf.get(id) ?? 0) ?? []).join(', ');
}

/** The values a pen has in [start, end]: its points there that are not gap points. */
export function pointsIn(d: PenData, start: number, end: number): number {
    const [a, b] = windowOf(d.t, start, end);
    if (!d.q) return b - a;
    let n = 0;
    for (let i = a; i < b; i++) if (d.q[i] !== GAP) n++;
    return n;
}

/** What the rows are made from, beyond the pens. */
export interface PenRowInput {
    chart: Pick<ChartState, 'pens' | 'start' | 'end'>;
    /** The pens' data (series.settledAll: never provisional slices). */
    data: Record<string, PenResult>;
    /** The pens drawn from a read's provisional slices for now (series.previews). */
    previews?: Record<string, unknown>;
    /** The plots and axes as last drawn. */
    layout: Pick<AxisLayout, 'axes'> | null;
    tz: string;
    now: number;
    facts: Pick<PenFacts, 'discrete' | 'format' | 'unit' | 'shownUnit' | 'states' | 'stateColors' | 'style' | 'infoError'>;
    /** The pen's name as the legend says it, in full. */
    name(pen: PenState): string;
    /** Where the pen comes from: its tag path, its binding, its expression. */
    source(pen: PenState): string;
    /** The ids of the pens a calculated pen reads. */
    calcInputs(pen: PenState): string[];
}

/** The Pens tab's rows, one per pen in the chart's order. */
export function penRows(input: PenRowInput): PenRow[] {
    const { chart, data, layout, facts } = input;
    const groups = plotGroups(layout);
    return chart.pens.map((pen) => {
        const r = data[pen.id];
        // (Drawn from provisional slices: no values yet, nor those of before, which are no longer drawn: the row says it loads.)
        const loading = !!input.previews?.[pen.id];
        const d = loading ? undefined : r?.data;
        const w = d ? windowOf(d.t, chart.start, chart.end) : [0, 0];
        const discrete = facts.discrete(pen);
        const format = facts.format(pen);
        const unit = facts.unit(pen);
        const labels = facts.states(pen);
        // A calculated pen is as aggregated as its inputs; a pen with no sample in the range
        // holds its last earlier value, and says from when.
        const fromAgg = (pen.kind === 'calc' || pen.kind === 'cond') && input.calcInputs(pen).some((id) => data[id]?.data?.mode === 'agg');
        const heldFrom = d && w[1] === w[0] && w[0] > 0
            ? gapText(d, w[0], { discrete, line: pen.line, format, unit, states: labels }, input.tz) : undefined;
        // A step lane's states (the first 20 seen) with the colour each is drawn in, for its settings.
        const colors = discrete ? facts.stateColors(pen) : undefined;
        // (Its colour is kept under the state's value, stateKey, and said by the text the lane shows.)
        const states = discrete && d ? distinctStates(d).slice(0, 20).filter((v): v is Exclude<Value, null> => v !== null).map((v) => {
            const ownKeys = ownStateKeys(v, labels, pen.stateColors);
            return { key: stateKey(v), label: formatValue(v, format, undefined, labels), color: stateColor(v, labels, STATE_PALETTE, colors),
                own: ownKeys.length > 0, ownKeys };
        }) : undefined;
        const style = facts.style(pen);
        const axis = layout?.axes.find((a) => a.penIds.includes(pen.id));
        return {
            ...(loading ? { loading: true as const } : {}),
            showAs: discrete ? 'lane' as const : style !== 'line' ? style : pen.line === 'step' ? 'step' as const : 'line' as const, states,
            // (Named as in the legend, the whole path under it.)
            pen, name: input.name(pen), unit, format, source: input.source(pen), discrete,
            // (Its values, not the gap points where its line breaks.)
            points: d ? pointsIn(d, chart.start, chart.end) : 0,
            aggregated: d?.mode === 'agg' || fromAgg, calculated: pen.kind === 'calc' || pen.kind === 'cond', heldFrom, reduced: !!d?.reduced, overrun: !!d?.overrun,
            bars: d?.ends ? barSummary(d, { start: chart.start, end: chart.end, now: input.now, axis,
                format: pen.bars?.value === 'count' ? '' : format, unit: facts.shownUnit(pen) }) : undefined,
            error: r?.error?.message ?? facts.infoError(pen),
            condition: pen.kind === 'cond' ? conditionSummary(r?.capsules ?? [], chart.start, chart.end, pen.visible) : undefined,
            plot: pen.visible && !discrete ? groups.plotOf.get(pen.id) ?? 0 : 0,
            plotUnits: unitsOf(groups, pen.id)
        };
    });
}

/** A condition's row: its periods that touch the range, and whether the last of them is still open. */
export function conditionSummary(caps: ReadonlyArray<{ start: number; end: number; open?: boolean; before?: true }>, start: number, end: number,
    shown: boolean): NonNullable<PenRow['condition']> {
    const inRange = caps.filter((c) => c.end > start && c.start < end);
    return { count: inRange.length, open: !!inRange[inRange.length - 1]?.open, shown, viewable: inRange.filter((c) => !c.before).length };
}

/** Where a pen's bars are summed up: the range on screen, now, its axis and how its values are said. */
export interface BarView {
    start: number;
    end: number;
    now: number;
    axis?: Pick<AxisLayout['axes'][number], 'min' | 'max'>;
    format: string;
    unit: string;
}

/**
 * A pen's bars in its Pens tab row: how many are in view, whether the last one is still filling,
 * and its value when it reaches beyond the plot (its cap on the chart says it too).
 */
export function barSummary(d: PenData, view: BarView): NonNullable<PenRow['bars']> {
    const ends = d.ends!;
    const { start, end, now, axis } = view;
    // (The bars in view: the data may hold more, read for a wider range before.)
    const shown = d.t.map((_, i) => i).filter((i) => ends[i] > start && d.t[i] < end);
    const last = shown.length ? shown[shown.length - 1] : -1;
    const running = last >= 0 && ends[last] > now && d.t[last] <= now;
    const v = last >= 0 ? d.v[last] : null;
    const beyond = running && axis && typeof v === 'number' && (v > axis.max || v < axis.min);
    return { count: shown.length, running,
        beyond: beyond ? `${formatValue(v as number, view.format, view.unit || undefined)}, ${v as number > axis!.max ? 'above' : 'below'} the plot` : undefined };
}

/** A note from a pen's historian, as the notes list is handed it. */
export interface HistorianNoteIn {
    /** Its storage id; empty when the historian keeps none for it. */
    id: string;
    path: string;
    type?: string;
    time: number;
    endTime?: number;
    /** Its text, or the start of it when `cut`. */
    text: string;
    /** The gateway sent only the start of its text: longer than a chart shows. */
    cut?: boolean;
}

/**
 * A stored historian note's identity, as the gateway knows it (`NoteMoves.key`): its tag, the path
 * as `PathRules` reads it in lower case (tag paths compare without case), and its storage id in
 * lower case. Two historians may hold notes of one id on two tags (an annotation copied): each
 * note keeps its own. The one key for rows, flags, the note a key opens and the edits made here.
 */
export function noteKey(n: Pick<HistorianNoteIn, 'id' | 'path'>): string {
    return `h:${tagPath(n.path).toLowerCase()}|${n.id.trim().toLowerCase()}`;
}

/**
 * The keys the chart shows historian notes by, one per note in this order and each another: a
 * stored note's identity (noteKey); for a note the historian keeps no id for, `h~` and what it
 * holds (tag, times, type, text), numbered when two hold the same.
 */
export function historianKeys(notes: HistorianNoteIn[]): string[] {
    const seen = new Map<string, number>();
    return notes.map((n) => {
        if (n.id) return noteKey(n);
        const base = `h~${tagPath(n.path).toLowerCase()}|${n.time}|${n.endTime ?? ''}|${n.type ?? ''}|${n.text}`;
        const k = seen.get(base) ?? 0;
        seen.set(base, k + 1);
        return k ? `${base}#${k}` : base;
    });
}

/**
 * Why a historian note cannot be changed or removed here, whoever asks; null when it can be (by a
 * user who may): one the historian keeps no id for cannot be named to it, and one cut short would
 * be stored back without the rest of its text.
 */
export function noteFixed(n: Pick<HistorianNoteIn, 'id' | 'cut'>): string | null {
    if (!n.id) return 'From the historian, which keeps no id for it: it cannot be changed or removed here.';
    if (n.cut) return 'Longer than the chart shows: change it where it is stored.';
    return null;
}

/** A historian note's text as the chart shows it: one cut short ends in an ellipsis. */
export function noteText(n: Pick<HistorianNoteIn, 'text' | 'cut'>): string {
    return n.cut && !n.text.endsWith('\u2026') ? `${n.text}\u2026` : n.text;
}

export interface NoteRowInput {
    chart: Pick<ChartState, 'start' | 'end'>;
    /** Historian notes (none while notes are not shown). */
    historian: HistorianNoteIn[];
    /** The chart's own notes (none while notes are not shown). */
    own: Note[];
    /** Annotations from a binding on the view (none while notes are not shown): listed, read only. */
    bound: Note[];
    /** The pen a historian note is on, if it is on the chart. */
    penOf(n: HistorianNoteIn): PenState | undefined;
    /** A pen's shortest label that still tells it apart. */
    label(pen: PenState): string;
}

/** The notes list: historian notes, the chart's own and a binding's, those that reach into the range. */
export function noteRows(input: NoteRowInput): NoteRow[] {
    const { chart } = input;
    const keys = historianKeys(input.historian);
    return [
        ...input.historian.map((n, i) => {
            const pen = input.penOf(n);
            return { id: keys[i], t: n.time, t2: n.endTime, text: noteText(n), pen: pen ? input.label(pen) : n.path,
                color: pen?.color, historian: true, fixed: noteFixed(n) ?? undefined };
        }),
        ...input.own.map((n) => ({ id: n.id, t: n.t, t2: n.t2, text: n.text, pen: '', color: n.color, historian: false })),
        // (Annotations from a binding, such as batches, are listed too; they are read only.)
        ...input.bound.map((n) => ({ id: n.id, t: n.t, t2: n.t2, text: n.text, pen: 'From the view', color: n.color, historian: true, readOnly: true }))
    ].filter((n) => (n.t2 ?? n.t) >= chart.start && n.t <= chart.end);
}
