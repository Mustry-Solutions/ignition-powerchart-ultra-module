/**
 * The chart state: everything that makes a chart what it is, saved with a chart and
 * encoded in the URL. Pure; no DOM.
 */

import { CapsulePick, pickOf } from './conditions';
import { MAX_EXPR, parse, references } from './expr';
import { NOTE_COLOR } from './ink';
import { limitPenIds, limitsOf, PenLimits } from './limits';
import { KEPT_ABSOLUTE, parseTime } from './timeRange';

/** A tag, a bound pen, a calculated pen, or a condition (the periods where an expression is true). */
export type PenKind = 'tag' | 'bound' | 'calc' | 'cond';

/**
 * A pen a calculated pen or a condition uses, and the name its expression calls it by: {Name}. The
 * pen is any other pen on the chart, by its id.
 */
export interface PenInput {
    pen: string;
    name: string;
}

/** Most inputs one calculated pen or condition has. */
export const MAX_INPUTS = 20;

/** Most characters of an input's reference name. */
export const MAX_INPUT_NAME = 100;

/** What the chart shows of time: continuous (unset), or only a condition's capsules, chained or laid over each other. */
export interface ChartView {
    /** Chain View: the capsules end to end. Capsule Time: the capsules over each other from their start. */
    mode: 'chain' | 'capsule';
    /** The condition's pen id. */
    cond: string;
    /** Which of its capsules are shown. */
    pick: CapsulePick;
    /**
     * Capsule Time: fixed periods drawn from the same start as references, wherever they are (a
     * golden batch from months ago), each by its name.
     */
    refs?: RefPeriod[];
}

/** A reference period of a view: its name and its own times. */
export interface RefPeriod {
    name: string;
    start: number;
    end: number;
}

/** Most reference periods a view keeps. */
export const MAX_REFS = 3;
/** The longest name of a reference period, in characters. */
export const MAX_REF_NAME = 60;
/** The longest reference period: a year. */
export const MAX_REF_SPAN = 366 * 86_400_000;

/**
 * Reference periods as kept: a name (white space squeezed, cut to MAX_REF_NAME), a start and a later
 * end within the times any chart shows (as timeModel's EARLIEST and LATEST) and at most MAX_REF_SPAN
 * apart, each period once, at most MAX_REFS; else none.
 */
export function refsOf(raw: unknown): RefPeriod[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: RefPeriod[] = [];
    for (const r of raw) {
        if (out.length >= MAX_REFS) break;
        if (!isObj(r) || typeof r.name !== 'string' || typeof r.start !== 'number' || typeof r.end !== 'number') continue;
        const name = r.name.replace(/\s+/g, ' ').trim().slice(0, MAX_REF_NAME).trim();
        const start = Math.round(r.start);
        const end = Math.round(r.end);
        if (!name || !(start >= Date.UTC(1970, 1, 1)) || !(end <= Date.UTC(9999, 11, 31)) || end <= start || end - start > MAX_REF_SPAN) continue;
        if (out.some((o) => o.start === start && o.end === end)) continue;
        out.push({ name, start, end });
    }
    return out.length ? out : undefined;
}

/** Most capsule colours a chart keeps. */
export const MAX_CAPSULE_COLORS = 50;
export type AxisSide = 'auto' | 'left' | 'right';
export type LineMode = 'linear' | 'step';
/** How a numeric pen is drawn: a line (straight or in steps, see LineMode), an area, bars or points. */
export type PenStyle = 'line' | 'area' | 'bar' | 'points';
export const PEN_STYLES: PenStyle[] = ['line', 'area', 'bar', 'points'];
/** Most state colours one pen keeps: the editor sets no more, a chart opens with no more. */
export const MAX_STATE_COLORS = 50;
/**
 * The longest state a colour is kept for, in characters: a longer text value is cut as it enters a
 * chart (`series.chartText`, at most 256 characters with its length and checksum after them), so
 * every state a lane shows fits. The editor sets no longer one, a chart opens with no longer one.
 */
export const MAX_STATE_KEY = 300;
export type MarkerMode = 'auto' | 'on' | 'off';
/** The period one bar covers, on the chart's clock and calendar. */
export type BarUnit = 'minute' | 'hour' | 'day' | 'week' | 'month';
export const BAR_UNITS: BarUnit[] = ['minute', 'hour', 'day', 'week', 'month'];
/** What one bar is, of the values stored in its period. */
export type BarValue = 'sum' | 'avg' | 'median' | 'min' | 'max' | 'count';
export const BAR_VALUES: BarValue[] = ['sum', 'avg', 'median', 'min', 'max', 'count'];
/**
 * The most units one bar covers, as the gateway allows (Periods.maxEvery): minutes and hours start
 * again at every midnight, so a bar of them is at most a day.
 */
export const MAX_EVERY: Record<BarUnit, number> = { minute: 1440, hour: 24, day: 999, week: 999, month: 999 };
/** One bar per so many minutes, hours, days, weeks or months, and what it is of their values. */
export interface BarSpec {
    every: number;
    unit: BarUnit;
    value: BarValue;
}
export type CompareOffset = 'day' | 'week' | 'year';
export type PlotMode = 'unit' | 'pen' | 'custom';

/** Most comparisons on one chart, the preset counting as one. */
export const MAX_COMPARISONS = 4;

/** Most plots one chart may be split into by hand: the editor makes no more (`axes.placePen`). */
export const MAX_PLOTS = 12;
/**
 * Highest plot number a pen keeps as a chart opens: any a chart was ever given (pens are numbered
 * from the plots on screen, one past them for a new plot), so a chart with more plots than an
 * editor makes now opens as it was saved, not merged into its last plot.
 */
export const MAX_PLOT_NUMBER = 1000;

export interface PenState {
    /** Stable within the chart; calculated pens refer to other pens by it. */
    id: string;
    kind: PenKind;
    /** Tag path of a tag pen, such as [default]Line1/Flow. */
    path?: string;
    /** Id of a bound pen in props.boundPens. */
    ref?: string;
    /**
     * Expression of a calculated pen or a condition, in Ignition's expression language with its
     * inputs by name, such as derivative({Level}, 3600) or {Status} = "Running".
     */
    expr?: string;
    /** The pens a calculated pen or a condition uses, each with the name its expression calls it by. */
    inputs?: PenInput[];
    /** A condition: periods shorter than this are left out (ms). */
    minMs?: number;
    /** A condition: periods apart by less than this are joined (ms). */
    bridgeMs?: number;
    /** Overrides of what the tag or binding says. */
    name?: string;
    unit?: string;
    format?: string;
    color: string;
    visible: boolean;
    axis: AxisSide;
    line: LineMode;
    /** How it is drawn when it is not a step lane. Unset: as its binding asks, else a line. */
    style?: PenStyle;
    /** Its line's width in pixels, one of LINE_WIDTHS. Unset: 2. */
    width?: number;
    /** Its line's dash. Unset: solid, or dashed and dotted for the second and third pen of one colour (penDash). */
    dash?: PenDash;
    /** Shown as bars: one bar per period (unset: a bar per point as the chart reads it). */
    bars?: BarSpec;
    /** Draw as a step lane (booleans, states, text). Unset: from the data type. */
    discrete?: boolean;
    /** Colours for its states (by value or label, such as "Cleaning"), set on this chart. */
    stateColors?: Record<string, string>;
    /** The plot the pen is in (1 = top) when the chart's plots are arranged by hand. */
    plot?: number;
    /**
     * Its limits (HiHi, Hi, Lo, LoLo), shown when set: each typed here or taken from the tag or
     * binding. Unset: a tag or calculated pen shows none, a bound pen its binding's.
     */
    limits?: PenLimits;
}

export interface Note {
    id: string;
    t: number;
    /** End of a range note. */
    t2?: number;
    text: string;
    color?: string;
    /** The pen it is on (drawn on that pen's plot only); none: across the chart. */
    penId?: string;
}

export interface AxisScale {
    min: number;
    max: number;
}

export interface ChartState {
    v: 1;
    pens: PenState[];
    /** Visible range, epoch ms. When live, end follows now and only the span counts. */
    start: number;
    end: number;
    live: boolean;
    /** The range as picked relative to now ("now-6h" to "now", "now-1d/d" for Yesterday):
     * evaluated again when the chart opens, and by a live chart as the clock moves. */
    expr?: { from: string; to: string };
    spanLock: boolean;
    /** More than one plot; plotMode says how pens share them. */
    stacked: boolean;
    /** Stacked: a plot per unit (default), a plot per pen, or each pen's own plot number. */
    plotMode?: PlotMode;
    /** Not stacked, and One plot was picked by hand: kept with more than three units (a chart
     * too narrow for the axes side by side still shows a plot per unit). */
    onePlot?: true;
    compare: CompareOffset | null;
    /** Comparisons from earlier starts: how far back each reads, in ms from the chart's start,
     * nearest first. With the preset at most four in all. Absent when there are none. */
    compareShifts?: number[];
    markers: MarkerMode;
    band: boolean;
    alarms: boolean;
    /** Manual scale per axis key (after an axis drag); absent: auto-range. */
    axes: Record<string, AxisScale>;
    /** X-trace timestamps. */
    traces: number[];
    /**
     * Range brushes, in the order they were drawn: spans whose statistics the table under the
     * chart shows. A reading, as the traces are: kept in the address and a saved chart, never a
     * change. Absent when there are none.
     */
    brushes?: Brush[];
    /**
     * The statistics the brush table shows, in the table's order, when the user picked them
     * (absent: the view's `brushColumns`, else the defaults). Kept as the brushes are.
     */
    brushColumns?: StatKey[];
    notes: Note[];
    /** Chain View or Capsule Time of a condition on the chart; absent: the time as it runs. */
    view?: ChartView;
    /**
     * Capsule Time: a colour chosen for a condition's capsule, by its start (whole ms, as text); the
     * others keep their default. Kept while the view is off, and only while the chart has a condition.
     */
    capsuleColors?: Record<string, string>;
}

/** The statistics the brush table can show, in its order (chart/brushStats.ts says them). */
export const STAT_KEYS = ['min', 'max', 'avg', 'median', 'stddev', 'lcl', 'ucl', 'sum', 'count', 'beyond', 'delta', 'first', 'last'] as const;
export type StatKey = typeof STAT_KEYS[number];

/**
 * The brush table's columns a list names (a chart's, or the view's prop), in the table's order,
 * each once, names in any letters; null when it names none it knows: the next one down decides.
 */
export function statColumnsOf(raw: unknown): StatKey[] | null {
    if (!Array.isArray(raw)) return null;
    const asked = new Set(raw.filter((k): k is string => typeof k === 'string').map((k) => k.trim().toLowerCase()));
    const keys = STAT_KEYS.filter((k) => asked.has(k));
    return keys.length ? keys : null;
}

/** A range brush: a span of time marked on the chart, epoch ms, start before end. */
export interface Brush {
    start: number;
    end: number;
}

export const STATE_VERSION = 1;

/**
 * Pen colours: the eight validated categorical slots in fixed order. Pens beyond eight
 * reuse a slot with a dashed line (see penDash), so colour is never the only cue.
 */
export const PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export function defaultState(now: number, spanMs: number = 8 * HOUR): ChartState {
    return {
        v: 1,
        pens: [],
        start: now - spanMs,
        end: now,
        live: true,
        spanLock: false,
        stacked: false,
        compare: null,
        markers: 'auto',
        band: true,
        alarms: false,
        axes: {},
        traces: [],
        notes: []
    };
}

/** The first palette colour no visible pen uses yet, else the next in order. */
export function nextColor(pens: PenState[]): string {
    const used = new Set(pens.map((p) => p.color.toLowerCase()));
    const free = PALETTE.find((c) => !used.has(c));
    return free ?? PALETTE[pens.length % PALETTE.length];
}

export type PenDash = 'solid' | 'dashed' | 'dotted';
export const PEN_DASHES: PenDash[] = ['solid', 'dashed', 'dotted'];
/** The line widths a pen may have, in pixels; 2 is a pen's own. */
export const LINE_WIDTHS = [1, 2, 3, 4] as const;
export const DEFAULT_LINE_WIDTH = 2;

/** A pen's dash: its own when set, else solid for the first pen with a colour, then dashed, then dotted. */
export function penDash(pens: PenState[], pen: PenState): PenDash {
    if (pen.dash) return pen.dash;
    const same = pens.filter((p) => p.color.toLowerCase() === pen.color.toLowerCase());
    const i = same.indexOf(pen);
    return i <= 0 ? 'solid' : i === 1 ? 'dashed' : 'dotted';
}

/** The form of a chart note's id: "n" and base-36 digits (newNoteId). */
const NOTE_ID = /^n[0-9a-z]{1,20}$/;

/** A chart note id no note on the chart has: "n" and `seed` in base 36, or the next number free. */
export function newNoteId(notes: Note[], seed: number): string {
    const used = new Set(notes.map((n) => n.id));
    let k = Math.max(1, Math.floor(seed));
    while (used.has(`n${k.toString(36)}`)) k++;
    return `n${k.toString(36)}`;
}

/**
 * The form of a pen id, as newPenId makes them: a lower-case prefix and a number. Records keyed by
 * pen id (data, live values, labels) take no other, so an id such as "__proto__" or "constructor"
 * from a link never reaches one.
 */
export const PEN_ID = /^[a-z]{1,8}\d{1,30}$/;

/**
 * A pen id with the prefix of its kind (p for tags, c for calculations, k for conditions) that no
 * pen has, and none a calculation or condition still uses as an input: a removed pen's id is never given to another, so a
 * calculation that used it reports the missing input instead of quietly using a different tag.
 */
export function newPenId(pens: PenState[], prefix = 'p'): string {
    let max = pens.length;
    const take = (id: string) => {
        const m = /^([a-z]+)(\d{1,9})$/i.exec(id);
        if (m && m[1] === prefix) max = Math.max(max, +m[2]);
    };
    const used = new Set<string>();
    pens.forEach((p) => {
        take(p.id);
        used.add(p.id);
        p.inputs?.forEach((i) => { take(i.pen); used.add(i.pen); });
        // (Also while its limits are off: they follow these pens again once switched on.)
        limitPenIds(p, true).forEach((id) => { take(id); used.add(id); });
    });
    // (Numbers of more than nine digits, from a hand-made link, are not counted; the loop
    // still steps past any id in use.)
    let n = max + 1;
    while (used.has(`${prefix}${n}`)) n++;
    return `${prefix}${n}`;
}

/** Largest time a JavaScript Date holds, in ms. */
export const MAX_TIME = 8.64e15;

function time(x: unknown, dflt: number): number {
    return typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < MAX_TIME ? x : dflt;
}

export function span(state: ChartState): number {
    return state.end - state.start;
}

function isObj(x: unknown): x is Record<string, unknown> {
    return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function str(x: unknown, max = 500): string | undefined {
    return typeof x === 'string' && x.length <= max ? x : undefined;
}

const COLOR = /^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$|^rgba?\([\d\s.,%]+\)$|^[a-zA-Z]{3,20}$/;

/** A colour as a chart keeps one (hex of 3, 4, 6 or 8 digits, rgb() or rgba(), or a colour's name), trimmed; else none. */
export function validColor(x: unknown): string | undefined {
    return typeof x === 'string' && COLOR.test(x.trim()) ? x.trim() : undefined;
}

function color(x: unknown, dflt: string): string {
    return validColor(x) ?? dflt;
}

/** Most pens a chart state keeps; also the gateway's limit for a configuration without Maximum Pens. */
export const MAX_PENS_IN_STATE = 200;

/** Most manual axis scales a chart keeps: as many as it can have axes, one per pen (axes.withAxisScale sets no more). */
export const MAX_AXIS_SCALES = MAX_PENS_IN_STATE;

/**
 * The most pens a chart may have under a configuration: the gateway's own limit when its init
 * says it (penLimit), else the configuration's Maximum Pens, else the gateway's limit for an
 * empty Maximum Pens (as many as a state keeps). Before the configuration is known: that too.
 */
export function penLimit(config: { maxPens?: number | null; penLimit?: number } | null | undefined): number {
    const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 1;
    if (config && valid(config.penLimit)) return Math.min(Math.floor(config.penLimit), MAX_PENS_IN_STATE);
    if (config && valid(config.maxPens)) return Math.min(Math.floor(config.maxPens), MAX_PENS_IN_STATE);
    return MAX_PENS_IN_STATE;
}

/** Where a chart with more pens than a configuration allows came from, for what its notice says. */
export type PenLimitSource = 'link' | 'view' | 'saved' | 'chart';

/**
 * A chart cut to the pens a configuration allows: its first `max` pens, in their order (a
 * calculation over a pen left out says its input is missing), and how many were left out.
 */
export function withinPenLimit(state: ChartState, max: number): { state: ChartState; leftOut: number } {
    if (state.pens.length <= max) return { state, leftOut: 0 };
    return { state: keptView({ ...state, pens: state.pens.slice(0, max) }), leftOut: state.pens.length - max };
}

/** The chart with its view of a condition only while that condition is one of its pens (else no view), and capsule colours only with a condition. */
export function keptView(state: ChartState): ChartState {
    const v = state.view;
    let out = v && !state.pens.some((p) => p.id === v.cond && p.kind === 'cond') ? { ...state, view: undefined } : state;
    // (Capsule colours only while there is a condition to colour.)
    if (out.capsuleColors && !out.pens.some((p) => p.kind === 'cond')) out = { ...out, capsuleColors: undefined };
    return out;
}

/** What a chart cut to the pen limit says: how many pens it had, and that the first are shown. */
export function penLimitNotice(source: PenLimitSource, total: number, max: number): string {
    const what = source === 'link' ? `This link has ${total} pens` : source === 'view' ? `This view asks for ${total} pens`
        : source === 'saved' ? `This saved chart has ${total} pens` : `This chart has ${total} pens`;
    return `${what} and a chart here has at most ${max}: the first ${max} are shown.`;
}

const RELATIVE = /^now([-+]\d+[smhdwMy])*(\/[smhdwMy]([-+]\d+[smhdwMy])*)?$/;

/**
 * A kept From and To, when both read as time expressions that mean a time now (in UTC: a zone
 * moves a time by hours, never out of what a Date holds): not now-300000y, nor 30 February.
 */
function exprOf(x: unknown, now: number): { from: string; to: string } | undefined {
    if (!isObj(x) || typeof x.from !== 'string' || typeof x.to !== 'string') return undefined;
    const from = x.from.slice(0, 60);
    const to = x.to.slice(0, 60);
    const kept = (x: string) => RELATIVE.test(x) || KEPT_ABSOLUTE.test(x);
    if (!kept(from) || !kept(to) || !(from.startsWith('now') || to.startsWith('now'))) return undefined;
    // (An offset is checked where it is said, in the chart's zone; here only that the time is one.)
    const time = (x: string) => x.replace(/ [+-]\d{2}:\d{2}$/, '');
    return parseTime(time(from), 'UTC', now) !== null && parseTime(time(to), 'UTC', now, true) !== null ? { from, to } : undefined;
}
/**
 * Most notes of its own a chart saves: the note editor adds no more, and Save refuses a chart with
 * more (`notesRefusal`).
 */
export const MAX_NOTES = 500;

/**
 * Most notes of its own a chart opens with: more than a stored chart holds (60 kB, at least 18
 * bytes a note), so a saved chart always opens with all its notes; only a link or a binding made
 * by hand is cut past it, and the chart then says it has this many or more (`notesNotice`).
 */
export const MAX_OPEN_NOTES = 5000;

/** What a chart opened with more notes than it can save says, `total` of them (see MAX_OPEN_NOTES). */
export function notesNotice(source: PenLimitSource, total: number): string | null {
    if (total <= MAX_NOTES) return null;
    const what = source === 'link' ? 'This link has' : source === 'saved' ? 'This saved chart has' : source === 'view' ? 'This view asks for'
        : 'This chart has';
    const count = total >= MAX_OPEN_NOTES ? `${MAX_OPEN_NOTES} notes or more (the first ${MAX_OPEN_NOTES} are shown)` : `${total} notes`;
    return `${what} ${count}, and a chart saves at most ${MAX_NOTES}: remove ${total - MAX_NOTES}${total >= MAX_OPEN_NOTES ? ' or more' : ''}`
        + ' in the notes list to save it.';
}

/** Why Save refuses the chart `state` (more notes of its own than a chart saves), else null. */
export function notesRefusal(state: ChartState): string | null {
    const n = state.notes.length;
    return n > MAX_NOTES ? `This chart has ${n} notes and a chart saves at most ${MAX_NOTES}: remove ${n - MAX_NOTES} in the notes list to save it.`
        : null;
}

/** Why the note editor adds no note of the chart's own to `state`, else null. */
export function noteLimitRefusal(state: ChartState): string | null {
    return state.notes.length >= MAX_NOTES ? `A chart keeps at most ${MAX_NOTES} notes: remove one in the notes list to add another.` : null;
}

/** Most characters a note's text keeps, a chart's own and a binding's alike. */
export const MAX_NOTE_TEXT = 1000;
export const MAX_TRACES = 10;
/** Most range brushes a chart keeps: one more drawn takes the place of the oldest. */
export const MAX_BRUSHES = 6;

/** The range brushes a chart keeps from a link or a stored state: spans a Date holds, at most MAX_BRUSHES. */
export function brushesOf(raw: unknown): Brush[] {
    if (!Array.isArray(raw)) return [];
    const ok = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) < MAX_TIME;
    return raw.filter((b): b is Brush => isObj(b) && ok(b.start) && ok(b.end) && (b.start as number) < (b.end as number))
        .map((b) => ({ start: b.start, end: b.end })).slice(0, MAX_BRUSHES);
}

/**
 * A tag path as the gateway reads it (PathRules.parse): trimmed, and its provider and each of its
 * parts trimmed, so "[default] Plant/Flow " is "[default]Plant/Flow". The gateway answers tag info
 * and notes for that path, and the chart finds them by it. A path the gateway would not read is
 * only trimmed (it is refused there).
 */
export function tagPath(path: string): string {
    const p = path.trim();
    const m = /^\[([^[\]]+)\](.*)$/.exec(p);
    if (!m) return p;
    const provider = m[1].trim();
    if (!provider) return p;
    const parts = m[2] === '' ? [] : m[2].split('/').map((x) => x.trim());
    if (parts.some((x) => x === '')) return p;
    return `[${provider}]${parts.join('/')}`;
}

/**
 * Accepts any parsed JSON (a saved chart, a URL, props) and returns a valid state:
 * unknown fields dropped, missing ones defaulted, sizes bounded. Never throws.
 */
/** A pen's name, unit and format, each only as text (at most 200 characters; empty is none). */
function penTexts(pen: PenState, raw: Record<string, unknown>): void {
    for (const k of ['name', 'unit', 'format'] as const) {
        const v = str(raw[k], 200);
        if (v !== undefined && v !== '') {
            pen[k] = v;
        }
    }
}

/** A pen's line width and dash as kept: one of LINE_WIDTHS but 2, one of PEN_DASHES; else unset. */
function penLine(pen: PenState, raw: Record<string, unknown>): void {
    if (typeof raw.width === 'number' && raw.width !== DEFAULT_LINE_WIDTH && (LINE_WIDTHS as readonly number[]).includes(raw.width)) pen.width = raw.width;
    if (typeof raw.dash === 'string' && (PEN_DASHES as string[]).includes(raw.dash)) pen.dash = raw.dash as PenDash;
}

/**
 * A tag pen of the view's own chart (props.initial.pens) by the rules a chart state's pens follow
 * (normalizeState): its path as the gateway reads it, a name, unit and format only as text, a
 * colour only in a colour's form (else the next one free), a line width and dash as a chart keeps
 * them, and a `line` of `linear` or `step` when the view gives one (`viewLine`: else straight until
 * its tag info says, showAs.defaultLine); null without a path. Its limits are
 * the chart's to add.
 */
export function viewPen(raw: unknown, pens: PenState[]): PenState | null {
    if (!isObj(raw)) return null;
    const path = str(raw.path, 1000);
    const tag = path === undefined ? '' : tagPath(path);
    if (!tag) return null;
    const pen: PenState = { id: newPenId(pens), kind: 'tag', path: tag, color: color(raw.color, nextColor(pens)), visible: true,
        axis: 'auto', line: viewLine(raw) ?? 'linear' };
    penTexts(pen, raw);
    penLine(pen, raw);
    return pen;
}

/** The line a pen of the view's own chart (props.initial.pens) is given by the view: `linear` or `step`; else none. */
export function viewLine(raw: unknown): LineMode | undefined {
    return isObj(raw) && (raw.line === 'linear' || raw.line === 'step') ? raw.line : undefined;
}

/** Most milliseconds a condition's minimum or bridge may be: a year. */
export const MAX_CONDITION_MS = 366 * DAY;

/** A condition's minimum or bridge as kept: whole milliseconds from 0 to a year; else 0. */
function duration(x: unknown): number {
    return typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(MAX_CONDITION_MS, Math.round(x))) : 0;
}

/**
 * Whether a reference name is one an input may have: some text without braces or a line break, at
 * most MAX_INPUT_NAME characters, not starting with #.
 */
export function inputNameOk(name: string): boolean {
    const n = name.trim();
    return n.length > 0 && n.length <= MAX_INPUT_NAME && !/[{}\n\r]/.test(n) && !n.startsWith('#');
}

/**
 * A pen's inputs as kept: pen ids of a pen's form and names an input may have, each pen and name (in
 * any letters) once, at most as many as a chart keeps pens (a calculation saved before inputs had
 * names may use more than the editor adds, MAX_INPUTS).
 */
function inputsOf(raw: unknown): PenInput[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: PenInput[] = [];
    for (const x of raw.slice(0, MAX_PENS_IN_STATE)) {
        if (!isObj(x) || typeof x.pen !== 'string' || typeof x.name !== 'string' || !inputNameOk(x.name)) continue;
        const name = x.name.trim();
        if (out.some((i) => i.pen === x.pen || i.name.toLowerCase() === name.toLowerCase())) continue;
        out.push({ pen: x.pen, name });
    }
    return out;
}

/**
 * The name an input is called by in an expression: a tag's own name as written (the last part of
 * its path, case kept: {PumpSpeed}); when another input has that name, with as many folders before
 * it as tell them apart ({Pump2/Flow}). Any other pen by its name (`label`, or its reference). Never
 * one of `taken` (in any letters).
 */
export function inputName(pen: Pick<PenState, 'kind' | 'path' | 'ref' | 'name' | 'id'>, taken: string[], label?: string, from = 1): string {
    const used = new Set(taken.map((t) => t.toLowerCase()));
    const free = (n: string) => inputNameOk(n) && !used.has(n.trim().toLowerCase());
    const clean = cleanInputName;
    if (pen.kind === 'tag' && pen.path) {
        const parts = pathParts(pen.path);
        for (let k = Math.min(from, parts.length); k <= parts.length; k++) {
            const n = clean(parts.slice(-k).join('/'));
            if (free(n)) return n;
        }
    }
    const base = clean(pen.name || label || (pen.kind === 'bound' ? pen.ref ?? '' : '') || pen.id) || pen.id;
    if (free(base)) return base;
    for (let k = 2; k < 1000; k++) {
        const n = `${base.slice(0, MAX_INPUT_NAME - 4)} ${k}`;
        if (free(n)) return n;
    }
    return pen.id;
}

const cleanInputName = (n: string) => n.replace(/[{}\n\r]/g, ' ').replace(/^#+/, '').trim().slice(0, MAX_INPUT_NAME);
const pathParts = (path: string) => path.replace(/^\[[^\]]*\]/, '').split('/').filter(Boolean);

/**
 * The names of several inputs named at once, as inputName names each: tags of the same name with as
 * many folders as tell them apart, all of them alike ({Line1/Flow} and {Line2/Flow}, never {Flow}
 * beside {Line2/Flow}).
 */
export function inputNames(pens: Pick<PenState, 'kind' | 'path' | 'ref' | 'name' | 'id'>[]): string[] {
    const names: string[] = [];
    const tags = pens.map((p) => (p.kind === 'tag' && p.path ? pathParts(p.path).map((x) => x.toLowerCase()) : null));
    const tail = (parts: string[], k: number) => parts.slice(-k).join('/');
    pens.forEach((pen, i) => {
        const own = tags[i];
        let from = 1;
        if (own) {
            while (from < own.length && tags.some((o, j) => j !== i && o && tail(o, from) === tail(own, from))) from++;
        }
        names.push(inputName(pen, names, undefined, from));
    });
    return names;
}

/** The name a calculation before 1.3 could call a pen by: its own, else its tag's. */
function legacyName(p: PenState): string | undefined {
    if (p.name) return p.name;
    const parts = p.kind === 'tag' && p.path ? pathParts(p.path) : [];
    return parts.length ? parts[parts.length - 1] : undefined;
}

/** A view as kept: Chain View or Capsule Time of a condition on the chart, with its pick; else none. */
function viewOf(raw: unknown, pens: PenState[]): ChartView | undefined {
    if (!isObj(raw) || (raw.mode !== 'chain' && raw.mode !== 'capsule') || typeof raw.cond !== 'string') return undefined;
    const cond = pens.find((p) => p.id === raw.cond && p.kind === 'cond');
    const refs = refsOf(raw.refs);
    return cond ? { mode: raw.mode, cond: cond.id, pick: pickOf(raw.pick), ...(refs ? { refs } : {}) } : undefined;
}

/** Capsule colours as kept: a start in ms (as text) to a colour, at most MAX_CAPSULE_COLORS; else none. */
function capsuleColorsOf(raw: unknown): Record<string, string> | undefined {
    if (!isObj(raw)) return undefined;
    const out: Record<string, string> = {};
    let n = 0;
    for (const [k, v] of Object.entries(raw)) {
        const c = validColor(v);
        if (!c || !/^-?\d{1,16}$/.test(k) || Math.abs(Number(k)) >= MAX_TIME || n >= MAX_CAPSULE_COLORS) continue;
        out[String(Number(k))] = c;
        n++;
    }
    return n ? out : undefined;
}

export function normalizeState(raw: unknown, now: number): ChartState {
    const base = defaultState(now);
    if (!isObj(raw)) {
        return base;
    }
    const pens: PenState[] = [];
    const seen = new Set<string>();
    const rawPens = Array.isArray(raw.pens) ? raw.pens.slice(0, MAX_PENS_IN_STATE) : [];
    // (Ids of newPenId's form only. A pen with another id gets a new one no pen here has, and a
    // calculation that referred to its old id refers to the new one.)
    const kept = new Set(rawPens.map((p) => (isObj(p) && typeof p.id === 'string' && PEN_ID.test(p.id) ? p.id : '')).filter((x) => x));
    const renamed = new Map<string, string>();
    for (const p of rawPens) {
        if (!isObj(p)) {
            continue;
        }
        const kind: PenKind = p.kind === 'bound' || p.kind === 'calc' || p.kind === 'cond' ? p.kind : 'tag';
        const given = typeof p.id === 'string' ? p.id : '';
        let id = given;
        if (!PEN_ID.test(id) || seen.has(id)) {
            id = newPenId([...pens, ...[...kept].map((k) => ({ id: k }) as PenState)], kind === 'calc' ? 'c' : kind === 'cond' ? 'k' : 'p');
            kept.add(id);
            if (given && !PEN_ID.test(given) && !renamed.has(given)) renamed.set(given, id);
        }
        const pen: PenState = {
            id,
            kind,
            color: color(p.color, nextColor(pens)),
            visible: p.visible !== false,
            axis: p.axis === 'left' || p.axis === 'right' ? p.axis : 'auto',
            line: p.line === 'step' ? 'step' : 'linear'
        };
        if (kind === 'tag') {
            const path = str(p.path, 1000);
            pen.path = path === undefined ? undefined : tagPath(path);
            if (!pen.path) {
                continue;
            }
        } else if (kind === 'bound') {
            pen.ref = str(p.ref, 200);
            if (!pen.ref) {
                continue;
            }
        } else {
            pen.expr = str(p.expr, MAX_EXPR);
            if (!pen.expr) {
                continue;
            }
            const inputs = inputsOf(p.inputs);
            if (inputs) pen.inputs = inputs;
            if (kind === 'cond') {
                // (None is left out, as a link and the editor leave it.)
                const min = duration(p.minMs);
                const bridge = duration(p.bridgeMs);
                if (min) pen.minMs = min;
                if (bridge) pen.bridgeMs = bridge;
            }
        }
        penTexts(pen, p);
        penLine(pen, p);
        if (typeof p.discrete === 'boolean') {
            pen.discrete = p.discrete;
        }
        // (A line is kept for a bound pen only, where it overrides the binding's style: elsewhere it is
        // what an unset style draws.)
        if (typeof p.style === 'string' && (PEN_STYLES as string[]).includes(p.style) && (p.style !== 'line' || kind === 'bound')) {
            pen.style = p.style as PenStyle;
        }
        const bars = barSpecOf(p.bars);
        if (bars) pen.bars = bars;
        if (isObj(p.stateColors)) {
            const colors: Record<string, string> = {};
            for (const [k, v] of Object.entries(p.stateColors).slice(0, MAX_STATE_COLORS)) {
                const c = typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : undefined;
                // (No "__proto__" key, as for the axes below.)
                if (c && k.length > 0 && k.length <= MAX_STATE_KEY && k !== '__proto__') colors[k] = c;
            }
            if (Object.keys(colors).length) pen.stateColors = colors;
        }
        if (typeof p.plot === 'number' && Number.isFinite(p.plot)) {
            pen.plot = Math.max(1, Math.min(MAX_PLOT_NUMBER, Math.round(p.plot)));
        }
        const limits = limitsOf(p.limits);
        // (Switched off is what a tag or calculated pen is without limits: kept for a bound pen only.)
        if (limits && !(limits.off && kind !== 'bound')) pen.limits = limits;
        seen.add(id);
        pens.push(pen);
    }
    const end = time(raw.end, now);
    let start = time(raw.start, end - 8 * HOUR);
    if (start >= end) {
        start = end - HOUR;
    }
    const axes: Record<string, AxisScale> = {};
    if (isObj(raw.axes)) {
        for (const [k, v] of Object.entries(raw.axes).slice(0, MAX_AXIS_SCALES)) {
            // (JSON reads 1e999 as Infinity: only finite scales. A "__proto__" key from a link
            // would set the object's prototype instead of a scale: left out.)
            if (k !== '__proto__' && isObj(v) && typeof v.min === 'number' && typeof v.max === 'number' && Number.isFinite(v.min)
                && Number.isFinite(v.max) && v.max > v.min) {
                axes[k] = { min: v.min, max: v.max };
            }
        }
    }
    const notes: Note[] = [];
    if (Array.isArray(raw.notes)) {
        // (Never cut to what a chart saves: Save says so, so no note is lost by opening and saving it.)
        for (const n of raw.notes.slice(0, MAX_OPEN_NOTES)) {
            if (isObj(n) && typeof n.t === 'number' && Number.isFinite(n.t) && Math.abs(n.t) < MAX_TIME && typeof n.text === 'string') {
                // (Only an id of a chart note's own form, used once: the chart tells notes apart by id, a
                // historian note's "h:" and a bound note's "bound" included.)
                const id = typeof n.id === 'string' && NOTE_ID.test(n.id) && !notes.some((x) => x.id === n.id) ? n.id : newNoteId(notes, notes.length + 1);
                const note: Note = { id, t: n.t, text: n.text.slice(0, MAX_NOTE_TEXT) };
                if (typeof n.t2 === 'number' && Number.isFinite(n.t2) && n.t2 > n.t && n.t2 < MAX_TIME) {
                    note.t2 = n.t2;
                }
                if (typeof n.color === 'string') {
                    note.color = color(n.color, NOTE_COLOR);
                }
                notes.push(note);
            }
        }
    }
    // Inputs by the ids pens have here (a pen given a new id above keeps its place as an input); a
    // calculation stored before inputs were named, whose expression named its pens by id ({#p1},
    // {p1}), gets its inputs from those, each named as the pen it is.
    const ids = new Set(pens.map((p) => p.id));
    for (const p of pens) {
        if (p.kind !== 'calc' && p.kind !== 'cond') continue;
        if (p.inputs) {
            // (An input names a pen only by an id of newPenId's form: no "__proto__" keys a record.)
            p.inputs = p.inputs.map((i) => ({ ...i, pen: renamed.get(i.pen) ?? i.pen })).filter((i) => PEN_ID.test(i.pen));
        } else if (p.expr) {
            const inputs: PenInput[] = [];
            let expr = p.expr;
            let refs: string[] = [];
            try {
                refs = references(parse(p.expr));
            } catch {
                refs = [];
            }
            const found: { ref: string; id: string }[] = [];
            for (const ref of refs) {
                const bare = ref.startsWith('#') ? ref.slice(1) : ref;
                let id = renamed.get(bare) ?? bare;
                // (As charts before 1.3 read them: by id first, else ({#…} excepted) by the name one pen
                // alone has, its own name or its tag's.)
                if (!ids.has(id) && !ref.startsWith('#')) {
                    const named = pens.filter((x) => x !== p && legacyName(x)?.toLowerCase() === ref.trim().toLowerCase());
                    if (named.length === 1) id = named[0].id;
                }
                if (ids.has(id) && !found.some((f) => f.ref === ref)) found.push({ ref, id });
            }
            // (One pen spelt two ways, {p1} and {#p1}: one input, both references renamed to it.)
            const pensOf = [...new Set(found.map((f) => f.id))];
            // (In one pass: a name given to one reference is never taken for another's.)
            const named = (names: string[]) => expr.replace(/\{([^{}]*)\}/g, (all, r: string) => {
                const f = found.find((x) => x.ref === r.trim());
                return f ? `{${names[pensOf.indexOf(f.id)]}}` : all;
            });
            let names = inputNames(pensOf.map((id) => pens.find((x) => x.id === id)!));
            // (Tag names longer than the ids they replace can take it past what an expression may hold:
            // short names then, which the editor can rename.)
            if (named(names).length > MAX_EXPR) names = pensOf.map((_, k) => `In${k + 1}`);
            expr = named(names);
            pensOf.forEach((id, k) => inputs.push({ pen: id, name: names[k] }));
            if (inputs.length) {
                p.inputs = inputs;
                p.expr = expr;
            }
        }
    }
    // (A limit taken from a pen names it as an input does: by the id it has here, of a pen's form.)
    for (const p of pens) {
        const from = p.limits?.pens;
        if (!from) continue;
        const kept: NonNullable<PenLimits['pens']> = {};
        for (const [level, id] of Object.entries(from) as Array<[keyof typeof from, string]>) {
            const to = renamed.get(id) ?? id;
            if (PEN_ID.test(to) && to !== p.id) kept[level] = to;
        }
        if (Object.keys(kept).length) p.limits = { ...p.limits, pens: kept };
        else {
            const { pens: _gone, ...rest } = p.limits!;
            void _gone;
            p.limits = rest;
        }
    }
    const view = viewOf(raw.view, pens);
    const capsuleColors = pens.some((p) => p.kind === 'cond') ? capsuleColorsOf(raw.capsuleColors) : undefined;
    const compare: CompareOffset | null = raw.compare === 'day' || raw.compare === 'week' || raw.compare === 'year' ? raw.compare : null;
    const shifts = compareShiftsOf(raw.compareShifts, MAX_COMPARISONS - (compare ? 1 : 0));
    return {
        v: 1,
        pens,
        start,
        end,
        live: raw.live === true,
        ...(exprOf(raw.expr, now) ? { expr: exprOf(raw.expr, now) } : {}),
        spanLock: raw.spanLock === true,
        stacked: raw.stacked === true,
        ...(raw.plotMode === 'pen' || raw.plotMode === 'custom' ? { plotMode: raw.plotMode } : {}),
        ...(raw.onePlot === true && raw.stacked !== true ? { onePlot: true as const } : {}),
        compare,
        ...(shifts.length ? { compareShifts: shifts } : {}),
        markers: raw.markers === 'on' || raw.markers === 'off' ? raw.markers : 'auto',
        band: raw.band !== false,
        alarms: raw.alarms === true,
        axes,
        traces: Array.isArray(raw.traces)
            ? raw.traces.filter((t): t is number => typeof t === 'number' && Math.abs(t) < MAX_TIME).slice(0, MAX_TRACES)
            : [],
        ...(brushesOf(raw.brushes).length ? { brushes: brushesOf(raw.brushes) } : {}),
        ...(statColumnsOf(raw.brushColumns) ? { brushColumns: statColumnsOf(raw.brushColumns)! } : {}),
        notes,
        ...(view ? { view } : {}),
        ...(capsuleColors ? { capsuleColors } : {})
    };
}

/** The shortest offset of a comparison (a second: two closer than that read the same period), and the longest (a century). */
export const MIN_COMPARE_SHIFT = 1000;
export const MAX_COMPARE_SHIFT = 100 * 366 * DAY;

/**
 * Whether an offset is one a comparison may have: the one rule of the editor, a binding and a
 * link alike, so a comparison the chart shows is never one its link drops.
 */
export function compareShiftOk(shift: number): boolean {
    return Number.isFinite(shift) && shift >= MIN_COMPARE_SHIFT && shift < MAX_COMPARE_SHIFT;
}

/**
 * Offsets of comparisons from earlier starts: whole milliseconds that compareShiftOk allows,
 * each once, nearest first, at most `max`.
 */
export function compareShiftsOf(raw: unknown, max: number): number[] {
    if (!Array.isArray(raw)) return [];
    const out: number[] = [];
    for (const x of raw) {
        const v = typeof x === 'number' && Number.isFinite(x) ? Math.round(x) : NaN;
        if (compareShiftOk(v) && !out.some((o) => Math.abs(o - v) < MIN_COMPARE_SHIFT)) out.push(v);
    }
    return out.sort((a, b) => a - b).slice(0, Math.max(0, max));
}

/**
 * The parts of a state that make it "changed" compared with the saved one. A live chart
 * moves with the clock, so only its span counts, not its start and end.
 */
export function canonical(state: ChartState): string {
    // (Pinned x-traces and range brushes, with the brush table's columns, are readings, not a change
    // to the chart: they never mark it Changed.)
    const { start, end, traces, brushes, brushColumns, ...rest } = state;
    void brushColumns;
    void traces;
    void brushes;
    // (A range picked relative to now is its expressions; a live one otherwise its span.)
    const time = state.expr ? {} : state.live ? { span: Math.round((end - start) / 1000) } : { start, end };
    return stableStringify({ ...rest, ...time });
}

/** JSON with object keys sorted and undefined values left out, so equal states compare equal. */
export function stableStringify(x: unknown): string {
    if (Array.isArray(x)) {
        return '[' + x.map((e) => (e === undefined ? 'null' : stableStringify(e))).join(',') + ']';
    }
    if (isObj(x)) {
        const keys = Object.keys(x).filter((k) => x[k] !== undefined).sort();
        return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(x[k])).join(',') + '}';
    }
    return JSON.stringify(x);
}

export function sameChart(a: ChartState, b: ChartState): boolean {
    return canonical(a) === canonical(b);
}

/** A pen's bars setting as saved or linked, or undefined when it is not one. */
export function barSpecOf(raw: unknown): BarSpec | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const o = raw as Record<string, unknown>;
    const unit = BAR_UNITS.find((u) => u === o.unit);
    const value = BAR_VALUES.find((v) => v === o.value);
    const every = typeof o.every === 'number' && Number.isFinite(o.every) ? Math.round(o.every) : 1;
    // (Within the gateway's bounds per unit: a period it refuses would fail every read.)
    if (!unit || !value || every < 1 || every > MAX_EVERY[unit]) return undefined;
    return { every, unit, value };
}
