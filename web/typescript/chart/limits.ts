/**
 * Pen limits: up to four levels per pen (HiHi, Hi, Lo, LoLo). Their values come from the tag
 * (its alarm setpoints and, when asked, its engineering range), from the binding of a bound pen,
 * or are typed on the chart. They are drawn as lines, as a shaded band beyond them, or both,
 * and the pen's line takes the limit's colour while it is outside a limit. Pure.
 */

import { alpha } from './draw';
import { formatValue } from './format';
import { Ink, LIGHT_INK } from './ink';
import { BAD } from './series';

export type LimitLevel = 'hihi' | 'hi' | 'lo' | 'lolo';
/** From the top down, as the editor lists them. */
export const LIMIT_LEVELS: LimitLevel[] = ['hihi', 'hi', 'lo', 'lolo'];
export const LIMIT_NAMES: Record<LimitLevel, string> = { hihi: 'HiHi', hi: 'Hi', lo: 'Lo', lolo: 'LoLo' };
export type LimitDraw = 'line' | 'band' | 'both';

/**
 * Limit colours: an amber for Hi and Lo and a burnt orange for HiHi and LoLo, darker steps of the
 * status palette's warning and serious (red is for bad quality and critical alarms), dark enough
 * for a 1 px line on the chart's surface (4.2:1 and 4.3:1; the dark theme's lighter steps likewise
 * on its surface). The two are close in hue on purpose (one escalates the other), so they are never
 * told apart by colour alone: HiHi and LoLo are drawn heavier, and every line and trace mark carries
 * its level's name. From the chart's ink (`--pcu-limit-hi`, `--pcu-limit-hihi`).
 */
export function limitInk(ink: Ink = LIGHT_INK): Record<LimitLevel, string> {
    return { hihi: ink.limitHihi, hi: ink.limitHi, lo: ink.limitHi, lolo: ink.limitHihi };
}
export const LIMIT_INK = limitInk();
/** The limit colours as the page's styles have them, for the x-trace's marks and the limits editor. */
export const LIMIT_CSS: Record<LimitLevel, string> = {
    hihi: 'var(--pcu-limit-hihi)', hi: 'var(--pcu-limit-hi)', lo: 'var(--pcu-limit-hi)', lolo: 'var(--pcu-limit-hihi)'
};
/**
 * The band beyond a limit: the status palette's warning (Hi, Lo) and the HiHi line's burnt orange,
 * faint, so the trend reads through it and it never looks like the red of bad quality.
 */
export function limitFill(ink: Ink = LIGHT_INK): Record<LimitLevel, string> {
    const outer = alpha(ink.limitHihi, 0.085);
    const inner = alpha(ink.warning, 0.10);
    return { hihi: outer, hi: inner, lo: inner, lolo: outer };
}
export const LIMIT_FILL = limitFill();

/**
 * The shade between a limit and the line where the line is beyond it: the limit's ink, light, so a
 * value beyond a limit shows by an area as well as by the line's colour (on an amber or orange pen
 * the line's colour hardly changes). Beyond HiHi the line is also beyond Hi: the shades add up.
 */
export function limitExcursionFill(ink: Ink = LIGHT_INK): Record<LimitLevel, string> {
    const outer = alpha(ink.limitHihi, 0.26);
    const inner = alpha(ink.limitHi, 0.20);
    return { hihi: outer, hi: inner, lo: inner, lolo: outer };
}
export const LIMIT_EXCURSION_FILL = limitExcursionFill();
/** A halo along the line where it is beyond a limit (under it, wider), so the line reads thicker there. */
export function limitExcursionHalo(ink: Ink = LIGHT_INK): Record<LimitLevel, string> {
    const outer = alpha(ink.limitHihi, 0.42);
    const inner = alpha(ink.limitHi, 0.36);
    return { hihi: outer, hi: inner, lo: inner, lolo: outer };
}

/**
 * A limit line's dash: Hi and Lo a fine dash, 1 px; HiHi and LoLo dash-dotted, 2 px, so they are told
 * from Hi and Lo by more than their colour and never read as a pen's line, an orange pen's included
 * (a pen's line is solid, or evenly dashed when it shares its colour with another pen).
 */
export const LIMIT_DASH = { inner: [5, 4], outer: [10, 3, 2, 3] };

/**
 * The stitch along a line where it is beyond a limit: short gaps in the plot's ground over the pen's
 * own line, so an excursion shows in any pen colour and on a plot only a few dozen pixels high.
 */
export const EXCURSION_STITCH = [3, 3];

/** What the chart keeps of a pen's limits, saved with the chart and in its link. */
export interface PenLimits {
    /** Not shown (also for a bound pen whose binding passes limits). */
    off?: true;
    /** Drawn as lines, a band beyond the limits, or both. Unset: as the binding asks, else lines. */
    draw?: LimitDraw;
    /** Typed values. null: that level is not shown. Left out: the tag's or binding's. */
    hihi?: number | null;
    hi?: number | null;
    lo?: number | null;
    lolo?: number | null;
    /** HiHi and LoLo are the tag's engineering high and low. */
    eng?: true;
    /** The line keeps its own colour outside the limits. */
    plain?: true;
    /**
     * Levels that follow another pen of the chart (its id), over time: each value it has holds until
     * its next one, so the level steps where that pen's value changes. Before a typed value, a tag's
     * or a binding's.
     */
    pens?: Partial<Record<LimitLevel, string>>;
}

/** The ids of the pens a pen's limits follow (none while they are off, unless `evenOff`: still named, as newPenId keeps them). */
export function limitPenIds(p: { limits?: PenLimits }, evenOff = false): string[] {
    return p.limits && (evenOff || !p.limits.off) && p.limits.pens ? [...new Set(Object.values(p.limits.pens).filter((id): id is string => !!id))] : [];
}

/**
 * A level that follows a pen, over time: [time, value] from its first value on, each value held
 * until the next time; null where that pen has no value (a gap, bad quality, past what it is held
 * to), where the level is not drawn and nothing is beyond it.
 */
export type LimitSteps = Array<[number, number | null]>;

/** A level as its source gives it: the value and where it comes from ("alarm High level"). */
export interface SourceLimit {
    value: number;
    from: string;
}

/** The limits a pen's source offers: a tag's alarm setpoints and engineering range, or a binding's. */
export interface LimitSource {
    levels: Partial<Record<LimitLevel, SourceLimit>>;
    /** A tag's engineering range (EngLow and EngHigh). */
    eng?: { low: number; high: number };
    /** How a binding asks for its limits to be drawn. */
    draw?: LimitDraw;
    /** A tag with more alarms than were read for its limits. */
    truncated?: boolean;
}

export interface Limit {
    level: LimitLevel;
    value: number;
    /** Typed on the chart (else it follows its source). */
    typed: boolean;
    /** Where a value that is not typed comes from. */
    from?: string;
    /**
     * Read from the tag on a range that reaches back more than an hour: the tag's setpoint now, which
     * need not be what applied then (see markCurrent). Said on the plot and in the x-trace.
     */
    current?: true;
    /** Follows this pen of the chart (its id), with its name: `value` is then its latest value, `steps` its values over time. */
    pen?: string;
    penName?: string;
    steps?: LimitSteps;
    /** Its steps are the pen it follows read aggregated (slices' averages): what is worked out against it is near only. */
    rough?: true;
}

/** A pen's limits as drawn: the levels that have a value, how they are drawn, and whether the line is coloured outside them. */
export interface ResolvedLimits {
    levels: Limit[];
    draw: LimitDraw;
    outside: boolean;
    /** Levels that follow a pen, by its id: not among `levels` until that pen's values are laid on them (withPenLevels). */
    fromPens?: Partial<Record<LimitLevel, string>>;
}

const LEVEL_KEYS: Record<string, LimitLevel> = {
    hihi: 'hihi', highhigh: 'hihi', hh: 'hihi',
    hi: 'hi', high: 'hi', h: 'hi',
    lo: 'lo', low: 'lo', l: 'lo',
    lolo: 'lolo', lowlow: 'lolo', ll: 'lolo'
};

/** A level from a key as typed in a binding: "HiHi", "hi_hi", "high high", "LL". */
export function levelOf(key: string): LimitLevel | undefined {
    return LEVEL_KEYS[key.toLowerCase().replace(/[\s_-]/g, '')];
}

/**
 * A limit's value, the same check for every source (typed, saved, linked, a binding's, a tag's):
 * a finite number no larger than 1e15 and, apart from zero, no smaller than 1e-12, so the
 * axis it widens keeps bounds ECharts can divide into ticks. Anything else is no limit.
 */
export function limitValue(x: unknown): number | undefined {
    if (typeof x !== 'number' || !Number.isFinite(x)) return undefined;
    const a = Math.abs(x);
    return a === 0 ? 0 : a >= 1e-12 && a <= 1e15 ? x : undefined;
}

function num(x: unknown): number | undefined {
    if (typeof x === 'number') return limitValue(x);
    if (typeof x === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?\s*$/.test(x)) return num(parseFloat(x));
    if (typeof x === 'object' && x !== null && 'value' in (x as Record<string, unknown>)) return num((x as Record<string, unknown>).value);
    return undefined;
}

/** A pen's limits as saved or linked, or undefined when there are none worth keeping. Never throws. */
export function limitsOf(raw: unknown): PenLimits | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
    const o = raw as Record<string, unknown>;
    const out: PenLimits = {};
    if (o.off === true) out.off = true;
    if (o.draw === 'line' || o.draw === 'band' || o.draw === 'both') out.draw = o.draw;
    for (const l of LIMIT_LEVELS) {
        if (o[l] === null) out[l] = null;
        else {
            const v = num(o[l]);
            if (v !== undefined) out[l] = v;
        }
    }
    if (o.eng === true) out.eng = true;
    if (o.plain === true) out.plain = true;
    if (typeof o.pens === 'object' && o.pens !== null && !Array.isArray(o.pens)) {
        const pens: NonNullable<PenLimits['pens']> = {};
        // (Checked against a pen's form where the chart's pens are read, after a pen given a new id
        // there takes its references with it, state.ts.)
        for (const l of LIMIT_LEVELS) {
            const id = (o.pens as Record<string, unknown>)[l];
            if (typeof id === 'string' && id.length > 0 && id.length <= 64) pens[l] = id;
        }
        if (Object.keys(pens).length) out.pens = pens;
    }
    return out;
}

/** A pen's limits passed in its binding: `{"hi": 7.3, "HiHi": 7.4, "draw": "band"}`. */
export function boundLimitsOf(raw: unknown): LimitSource | undefined {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
    const levels: LimitSource['levels'] = {};
    let draw: LimitDraw | undefined;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
        if (k.toLowerCase() === 'draw' || k.toLowerCase() === 'show') {
            const d = String(v).toLowerCase();
            draw = d === 'band' || d === 'both' ? d : d === 'line' || d === 'lines' ? 'line' : draw;
            continue;
        }
        const level = levelOf(k);
        const value = num(v);
        if (level && value !== undefined) levels[level] = { value, from: 'the binding' };
    }
    return Object.keys(levels).length ? { levels, ...(draw ? { draw } : {}) } : undefined;
}

/**
 * The limits a pen shows: each level typed on the chart, else from its source (the tag's
 * engineering range for HiHi and LoLo when asked), unless it is switched off. Null when the
 * pen shows no limits: switched off, or never switched on (`shownByDefault`: a bound pen whose
 * binding passes limits shows them until the chart turns them off).
 */
export function resolveLimits(own: PenLimits | undefined, source: LimitSource | undefined, shownByDefault = false): ResolvedLimits | null {
    if (own?.off || (!own && !shownByDefault)) return null;
    const levels: Limit[] = [];
    const fromPens: NonNullable<ResolvedLimits['fromPens']> = {};
    for (const level of LIMIT_LEVELS) {
        const pen = own?.pens?.[level];
        if (pen) {
            fromPens[level] = pen;
            continue;
        }
        const typed = own?.[level];
        if (typed === null) continue;
        // (Every value is checked here as well, whatever it came through.)
        if (typeof typed === 'number') {
            const v = limitValue(typed);
            if (v !== undefined) levels.push({ level, value: v, typed: true });
            continue;
        }
        if (own?.eng && source?.eng && (level === 'hihi' || level === 'lolo')) {
            const v = limitValue(level === 'hihi' ? source.eng.high : source.eng.low);
            if (v !== undefined) levels.push({ level, value: v, typed: false, from: level === 'hihi' ? 'engineering high' : 'engineering low' });
            continue;
        }
        const s = source?.levels[level];
        const v = limitValue(s?.value);
        if (s && v !== undefined) levels.push({ level, value: v, typed: false, from: s.from });
    }
    return { levels, draw: own?.draw ?? source?.draw ?? 'line', outside: !own?.plain, ...(Object.keys(fromPens).length ? { fromPens } : {}) };
}

/** What a pen gives a level that follows it: its values over time, and its name. */
export interface LevelPen {
    name: string;
    steps: LimitSteps;
    /** Its values are slices' averages (read aggregated or reduced). */
    rough?: boolean;
}

/**
 * Whether a level of a pen in `own` may follow a pen in `other`: the same unit, or either without one (a number
 * compared in another unit, kPa against bar, would read as this pen's).
 */
export function unitsAgree(own: string | undefined, other: string | undefined): boolean {
    const a = own?.trim() ?? '';
    const b = other?.trim() ?? '';
    return !a || !b || a === b;
}

/**
 * The levels that follow a pen laid on a pen's limits: each with that pen's values over time (see
 * LimitSteps) and, as its `value`, the latest of them. A level whose pen is not on the chart, not
 * read yet or without a value is not drawn.
 */
export function withPenLevels(r: ResolvedLimits, pens: (id: string) => LevelPen | undefined): ResolvedLimits {
    if (!r.fromPens) return r;
    const levels = [...r.levels];
    for (const level of LIMIT_LEVELS) {
        const id = r.fromPens[level];
        const p = id ? pens(id) : undefined;
        if (!id || !p) continue;
        let value: number | undefined;
        for (let i = p.steps.length - 1; i >= 0 && value === undefined; i--) {
            const v = p.steps[i][1];
            if (v !== null) value = limitValue(v);
        }
        if (value === undefined) continue;
        levels.push({ level, value, typed: false, from: p.name, pen: id, penName: p.name, steps: p.steps, ...(p.rough ? { rough: true as const } : {}) });
    }
    levels.sort((a, b) => LIMIT_LEVELS.indexOf(a.level) - LIMIT_LEVELS.indexOf(b.level));
    return { ...r, levels };
}

/**
 * A pen's values as a level's steps: each stored value held to the next one; a gap and a value of
 * bad quality hold none; the last value held to `heldUntil` when the pen has one (a row after it, kept
 * for the line's way there, holds nothing), else on. A value no limit takes (see limitValue) holds none either.
 */
export function stepsOf(d: { t: number[]; v: unknown[]; q?: number[]; heldUntil?: number }, readTo?: number): LimitSteps {
    const out: LimitSteps = [];
    let lastRow = -Infinity;
    // (Known up to where its data is held and, read from a historian, to when it was read (`readTo`), as its readings say.)
    const until = readTo === undefined ? d.heldUntil : Math.min(readTo, d.heldUntil ?? Infinity);
    // (A value stored at that time itself is known there, as the pen's own reading has it: unknown from right after.)
    for (let i = 0; i < d.t.length && (until === undefined || d.t[i] <= until); i++) {
        lastRow = d.t[i];
        const v = d.v[i];
        const ok = d.q ? d.q[i] !== BAD : true;
        const value = ok ? limitValue(v) ?? null : null;
        // (A run of one value is its first time only.)
        if (out.length && out[out.length - 1][1] === value) continue;
        out.push([d.t[i], value]);
    }
    if (until !== undefined && out.length && out[out.length - 1][1] !== null) {
        out.push([lastRow === until ? until + 1 : until, null]);
    }
    return out;
}

/** The value a level has at time t: its own, or for one that follows a pen the value held then (null: none then). */
export function limitAt(l: Limit, t: number): number | null {
    const s = l.steps;
    if (!s) return l.value;
    let lo = 0;
    let hi = s.length - 1;
    if (hi < 0 || t < s[0][0]) return null;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (s[mid][0] <= t) lo = mid;
        else hi = mid - 1;
    }
    return s[lo][1];
}

/** The levels as they are at time t: each with its value then, one with none then left out. */
export function levelsAt(levels: Limit[], t: number): Limit[] {
    if (!levels.some((l) => l.steps)) return levels;
    const out: Limit[] = [];
    for (const l of levels) {
        const v = limitAt(l, t);
        if (v !== null) out.push(l.steps ? { ...l, value: v } : l);
    }
    return out;
}

/**
 * The levels a bar per period [from, to) is held against: each as it is at the period's start, or, for a level that
 * follows a pen and is not known there (the pen it follows was read from the chart's start, later than a period cut
 * by it), as it is where it is first known within the period, so the part of the period read is still told. Each
 * level at its own moment: one known only later never moves another's (a Hi known at the start is held at the start).
 */
export function periodLevels(levels: Limit[], from: number, to: number): Limit[] {
    if (!levels.some((l) => l.steps)) return levels;
    const out: Limit[] = [];
    for (const l of levels) {
        if (!l.steps) {
            out.push(l);
            continue;
        }
        const first = limitAt(l, from) !== null ? from : l.steps.find(([t, v]) => t > from && t < to && v !== null)?.[0];
        const v = first === undefined ? null : limitAt(l, first);
        if (v !== null) out.push({ ...l, value: v });
    }
    return out;
}

/** Whether some level follows a pen, so the limits change over time. */
export function stepped(levels: Limit[]): boolean {
    return levels.some((l) => l.steps);
}

/** The times within [start, end] where a level that follows a pen changes, with start and end, in order. */
export function stepTimes(levels: Limit[], start: number, end: number): number[] {
    const times = new Set<number>([start, end]);
    for (const l of levels) for (const [t] of l.steps ?? []) if (t > start && t < end) times.add(t);
    return [...times].sort((a, b) => a - b);
}

/** The lowest and highest value of the levels within [start, end] (the value held at start included), for an axis to take in. */
export function limitValuesIn(levels: Limit[], start: number, end: number): number[] {
    const out: number[] = [];
    for (const l of levels) {
        if (!l.steps) {
            out.push(l.value);
            continue;
        }
        let lo = Infinity;
        let hi = -Infinity;
        const at = limitAt(l, start);
        if (at !== null) lo = hi = at;
        for (const [t, v] of l.steps) {
            if (t <= start || t > end || v === null) continue;
            lo = Math.min(lo, v);
            hi = Math.max(hi, v);
        }
        if (lo <= hi) out.push(lo, ...(hi > lo ? [hi] : []));
    }
    return out;
}

/** Whether a level is a high one (Hi, HiHi). */
export const isHigh = (l: LimitLevel): boolean => l === 'hi' || l === 'hihi';

const isOuter = (l: LimitLevel) => l === 'hihi' || l === 'lolo';

/**
 * The high limits from the lowest up, and the low ones from the highest down; of two at one
 * value the outer level (HiHi, LoLo) comes last, so it is the one a value beyond both is beyond.
 */
function sides(levels: Limit[]): { highs: Limit[]; lows: Limit[] } {
    const outerLast = (a: Limit, b: Limit) => Number(isOuter(a.level)) - Number(isOuter(b.level));
    return {
        highs: levels.filter((l) => isHigh(l.level)).sort((a, b) => a.value - b.value || outerLast(a, b)),
        lows: levels.filter((l) => !isHigh(l.level)).sort((a, b) => b.value - a.value || outerLast(a, b))
    };
}

/**
 * The limit a value is beyond: the outermost one it passes (above HiHi is HiHi, not Hi), or
 * null inside them. Beyond means strictly beyond: a value on a limit is inside it, as an Above
 * Setpoint alarm is, on the high side and the low side alike; of two levels at one value, the
 * outer one. Everything that tells a value beyond a limit (the line's and the points' colours,
 * bars, the x-trace and readout) goes by this.
 */
export function limitBreach(v: number, levels: Limit[]): Limit | null {
    if (!Number.isFinite(v)) return null;
    const { highs, lows } = sides(levels);
    let out: Limit | null = null;
    for (const h of highs) if (v > h.value) out = h;
    if (out) return out;
    for (const l of lows) if (v < l.value) out = l;
    return out;
}

/** A piece of an ECharts piecewise visual map: the values within its bounds take its colour. */
export interface LimitPiece {
    gt?: number;
    gte?: number;
    lt?: number;
    lte?: number;
    color: string;
}

/**
 * Pieces for an ECharts piecewise visual map on a pen's values: the stretches beyond the limits, each
 * in the colour of the limit it is beyond, as limitBreach says for every value, the limits' own values
 * included (a value on a limit is inside it, so a piece ends short of it with lt or gt). The pieces
 * never overlap, also when the levels are typed out of order (ECharts cannot draw overlapping pieces).
 * Values inside every limit match no piece and keep the pen's colour.
 *
 * With `extent` (the axis's min and max), the outermost pieces end a span beyond the axis instead of
 * at infinity: ECharts draws a line's colours only from pieces with two ends.
 */
export function limitPieces(levels: Limit[], extent?: [number, number], ink: Ink = LIGHT_INK): LimitPiece[] {
    const cuts = [...new Set(levels.map((l) => l.value))].sort((a, b) => a - b);
    if (!cuts.length) return [];
    // (The values in order: below the lowest cut, each cut on its own, between two cuts, above the
    // highest; each coloured as limitBreach says for a value in it.)
    type Part = { from?: number; to?: number; point?: number; color?: string };
    const colorAt = (v: number) => {
        const over = limitBreach(v, levels);
        return over ? limitInk(ink)[over.level] : undefined;
    };
    const parts: Part[] = [{ to: cuts[0], color: colorAt(cuts[0] - 1 - Math.abs(cuts[0])) }];
    cuts.forEach((c, i) => {
        parts.push({ point: c, color: colorAt(c) });
        const next = cuts[i + 1];
        parts.push(next === undefined ? { from: c, color: colorAt(c + 1 + Math.abs(c)) } : { from: c, to: next, color: colorAt((c + next) / 2) });
    });
    const out: LimitPiece[] = [];
    let run: { color: string; first: Part; last: Part } | null = null;
    const close = () => {
        if (!run) return;
        const { first, last, color } = run;
        const piece: LimitPiece = { color };
        if (first.point !== undefined) piece.gte = first.point;
        else if (first.from !== undefined) piece.gt = first.from;
        if (last.point !== undefined) piece.lte = last.point;
        else if (last.to !== undefined) piece.lt = last.to;
        out.push(piece);
        run = null;
    };
    for (const p of parts) {
        if (run && p.color === run.color) {
            run.last = p;
            continue;
        }
        close();
        if (p.color) run = { color: p.color, first: p, last: p };
    }
    close();
    const bounded = (p: LimitPiece) => p.gt !== undefined || p.gte !== undefined || p.lt !== undefined || p.lte !== undefined;
    if (extent && out.length && !(out.length === 1 && !bounded(out[0]))) {
        const reach = Math.max(extent[1] - extent[0], Math.abs(cuts[cuts.length - 1] - cuts[0]), 1);
        const first = out[0];
        const last = out[out.length - 1];
        if (first.gt === undefined && first.gte === undefined) first.gt = Math.min(extent[0], cuts[0]) - reach;
        if (last.lt === undefined && last.lte === undefined) last.lte = Math.max(extent[1], cuts[cuts.length - 1]) + reach;
    }
    return out;
}

/**
 * Bands beyond the limits, clipped to the axis [min, max]: from each limit out to the next one,
 * the outermost to the edge of the plot. Each in its level's fill.
 */
export function limitBands(levels: Limit[], min: number, max: number): Array<{ level: LimitLevel; from: number; to: number }> {
    const { highs, lows } = sides(levels);
    const out: Array<{ level: LimitLevel; from: number; to: number }> = [];
    const clip = (a: number, b: number, level: LimitLevel) => {
        const lo = Math.max(min, Math.min(a, b));
        const hi = Math.min(max, Math.max(a, b));
        if (hi > lo) out.push({ level, from: lo, to: hi });
    };
    highs.forEach((h, i) => clip(h.value, highs[i + 1]?.value ?? Math.max(max, h.value), h.level));
    lows.forEach((l, i) => clip(l.value, lows[i + 1]?.value ?? Math.min(min, l.value), l.level));
    return out;
}

/** Two levels out of order: `above` must not be below `below` (HiHi under Hi, Lo over Hi, ...). */
export interface LimitConflict {
    above: Limit;
    below: Limit;
}

/**
 * Every pair of levels out of order, neighbours first (HiHi and Hi, Hi and Lo, Lo and LoLo, then
 * those one apart, ...), from the top down, so the first is the one to name.
 */
export function limitConflicts(levels: Limit[]): LimitConflict[] {
    // (A level that follows a pen changes over time: it is never out of order as a whole.)
    const at = (l: LimitLevel) => levels.find((x) => x.level === l && !x.steps);
    const out: LimitConflict[] = [];
    for (let d = 1; d < LIMIT_LEVELS.length; d++) {
        for (let i = 0; i + d < LIMIT_LEVELS.length; i++) {
            const a = at(LIMIT_LEVELS[i]);
            const b = at(LIMIT_LEVELS[i + d]);
            if (a && b && a.value < b.value) out.push({ above: a, below: b });
        }
    }
    return out;
}

/**
 * A limit's value as the chart says it (labels, the editor, its messages): in the pen's number
 * format, with a long whole part grouped in thousands also where that format does not group, so
 * 1e9 reads 1,000,000,000.0 and not 1000000000.0.
 */
export function formatLimit(v: number, pattern?: string): string {
    return formatValue(v, pattern).replace(/(^|[^\d.,])(\d{5,})/, (_m, lead: string, d: string) =>
        lead + d.replace(/\B(?=(\d{3})+(?!\d))/g, ','));
}

/**
 * The first conflict in words, said of the level marked wrong (see conflictMarks), as the editor
 * shows it and as the chart says it when the editor closes on it: "Hi 1,000,000,000.0 must be below
 * HiHi 99.0"; with both marked, "HiHi must be above Hi".
 */
export function conflictWords(c: LimitConflict, marks: Partial<Record<LimitLevel, string>>, fmt: (v: number) => string): string {
    const a = marks[c.above.level] !== undefined;
    const b = marks[c.below.level] !== undefined;
    if (a && !b) return `${LIMIT_NAMES[c.above.level]} ${fmt(c.above.value)} must be above ${LIMIT_NAMES[c.below.level]} ${fmt(c.below.value)}`;
    if (b && !a) return `${LIMIT_NAMES[c.below.level]} ${fmt(c.below.value)} must be below ${LIMIT_NAMES[c.above.level]} ${fmt(c.above.value)}`;
    return `${LIMIT_NAMES[c.above.level]} must be above ${LIMIT_NAMES[c.below.level]}`;
}

/**
 * The conflicts a typed value takes part in: those the chart does not take on (it keeps the last
 * limits in order, on the plot and in the link, while the typed ones are not). A conflict between
 * two levels of the tag or binding is theirs to put right and is drawn as it is.
 */
export function typedConflicts(levels: Limit[]): LimitConflict[] {
    return limitConflicts(levels).filter((c) => c.above.typed || c.below.typed);
}

/**
 * What each field says about the order of the levels, by level, and so which fields are marked
 * wrong: of the two levels in a conflict only the one changed last (`edited`, the latest last) is,
 * else the one typed, else both (as they came from a link or a saved chart). It is told what it
 * must be against the other, its neighbour first: Hi typed at 30 under Lo 42 and LoLo 36 reads
 * "must be above Lo 42.0", and Lo and LoLo say nothing.
 */
export function conflictMarks(conflicts: LimitConflict[], edited: LimitLevel[], fmt: (v: number) => string): Partial<Record<LimitLevel, string>> {
    const out: Partial<Record<LimitLevel, string>> = {};
    const above = (c: LimitConflict) => `must be above ${LIMIT_NAMES[c.below.level]} ${fmt(c.below.value)}`;
    const below = (c: LimitConflict) => `must be below ${LIMIT_NAMES[c.above.level]} ${fmt(c.above.value)}`;
    for (const c of conflicts) {
        const a = edited.lastIndexOf(c.above.level);
        const b = edited.lastIndexOf(c.below.level);
        const marks: Array<'above' | 'below'> = a > b ? ['above'] : b > a ? ['below']
            : c.above.typed && !c.below.typed ? ['above'] : c.below.typed && !c.above.typed ? ['below'] : ['above', 'below'];
        if (marks.includes('above')) out[c.above.level] ??= above(c);
        if (marks.includes('below')) out[c.below.level] ??= below(c);
    }
    return out;
}

/** The largest limit a field takes, as it is said. */
export const LIMIT_MAX_TEXT = '1e15';

/**
 * What a limit's field reads as: its value, or why it is none ("not a number", "too large: at most
 * 1e15"). Empty: neither (the level takes its source's value).
 */
export function readLimitInput(text: string): { value?: number; problem?: string } {
    const s = text.trim().replace(/\s/g, '');
    if (!s) return {};
    const norm = s.includes('.') ? s.replace(/,/g, '') : /^[-+]?\d*,\d+$/.test(s) ? s.replace(',', '.') : s;
    if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(norm)) return { problem: 'not a number' };
    const x = parseFloat(norm);
    const v = limitValue(x);
    if (v !== undefined) return { value: v };
    return { problem: !Number.isFinite(x) || Math.abs(x) > 1e15 ? `too large: at most ${LIMIT_MAX_TEXT}` : 'too close to zero: at least 1e-12, or 0' };
}

/**
 * How far back a tag's setpoints read now are taken as those that applied: a chart of the last hour
 * or less (live or a moment ago) shows them as the limits; one reaching back further, also a live
 * chart of a week or a range that ended a minute ago, draws them over older samples and calls them
 * current.
 */
export const RECENT = 60 * 60_000;
/** The slack on RECENT, so a live chart of the last hour never flickers as its range moves on. */
export const RECENT_SLACK = 5 * 60_000;

/** Whether a range starting at `start` holds samples older than RECENT before now. */
export function coversPast(start: number, now: number): boolean {
    return start < now - RECENT - RECENT_SLACK;
}

/**
 * A tag pen's limits on a range that covers the past (see coversPast): the levels read from the tag
 * (its alarm setpoints and engineering range) are its setpoints now, so they are marked current;
 * typed levels, and a binding's, are as given and stay as they are.
 */
export function markCurrent(r: ResolvedLimits, fromTag: boolean, past: boolean): ResolvedLimits {
    if (!fromTag || !past || !r.levels.some((l) => !l.typed)) return r;
    return { ...r, levels: r.levels.map((l) => (l.typed ? l : { ...l, current: true })) };
}

/** A value beyond a limit in words, as the x-trace says it: "above Hi 82.0 %", "below current Lo 42.0 %". */
export function breachWords(l: Limit, value: string): string {
    return `${isHigh(l.level) ? 'above' : 'below'} ${l.current ? 'current ' : ''}${LIMIT_NAMES[l.level]} ${value}`;
}

/** The levels of a pen's limits that a change can put out of order (the values, and the engineering range as HiHi and LoLo). */
export const LEVEL_KEYS_OF_LIMITS: Array<keyof PenLimits> = ['hihi', 'hi', 'lo', 'lolo', 'eng'];

/**
 * A change to a pen's limits in its settings, checked: `apply` the limits to keep on the chart
 * (unchanged in their levels while the change puts a typed level out of order, though a change of
 * how they are drawn still applies), and `held` the limits as typed while they are out of order
 * (null when the change is taken on as a whole).
 */
export function checkLimitChange(kept: PenLimits, next: PenLimits, source: LimitSource | undefined, shownByDefault: boolean):
    { apply: PenLimits; held: PenLimits | null } {
    const resolved = resolveLimits(next, source, shownByDefault);
    if (!resolved || !typedConflicts(resolved.levels).length) return { apply: next, held: null };
    const apply: PenLimits = { ...next };
    for (const k of LEVEL_KEYS_OF_LIMITS) {
        if (kept[k] === undefined) delete apply[k];
        else (apply as Record<string, unknown>)[k] = kept[k];
    }
    // (A level that stops following its pen falls back to its typed value: out of order, it waits too, still
    // following, as a typed one does.)
    if (kept.pens === undefined) delete apply.pens;
    else apply.pens = kept.pens;
    return { apply, held: next };
}

/**
 * A stretch of a pen's line beyond a limit, as a closed shape from the limit out to the line: [time, value] corners
 * (the limit's first corner, the line's, then the limit's back to the start); `line` the line's corners alone.
 */
export interface LimitExcursion {
    level: LimitLevel;
    points: Array<[number, number]>;
    line: Array<[number, number]>;
}

/**
 * Where a pen's line goes beyond its limits, as shapes between each limit and the line (shaded
 * under the line in the limit's colour, so a value beyond a limit shows by more than the line's
 * colour, also on a pen whose own colour is close to the limit's). Per level, strictly beyond it;
 * an excursion beyond HiHi is also beyond Hi, so its shades add up. `points` are the line's points
 * (null: a gap, where a shape ends); `step`: the line holds each value to the next point. A level
 * that follows a pen is checked against its value at each moment: the shape's edge on the limit steps
 * with it, and where the limit steps past the line the shape starts or ends there.
 */
export function limitExcursions(points: Array<[number, number | null]>, levels: Limit[], step = false): LimitExcursion[] {
    const line = lineCorners(points, step);
    const out: LimitExcursion[] = [];
    for (const l of levels) {
        const high = isHigh(l.level);
        const beyond = (v: number, c: number | null) => c !== null && (high ? v > c : v < c);
        // (Where the segment from a to b crosses the level's value c.)
        const cross = (a: [number, number], b: [number, number], c: number): [number, number] =>
            [a[0] + ((c - a[1]) / (b[1] - a[1])) * (b[0] - a[0]), c];
        // (The line with a corner wherever the level steps between two of its points, so the level holds one value over each segment.)
        const pts = l.steps ? withCorners(line, l.steps.map((s) => s[0])) : line;
        let top: Array<[number, number]> | null = null;
        let base: Array<[number, number]> = [];
        const close = (c?: number | null) => {
            if (top && top.length) {
                const last = top[top.length - 1];
                if (c !== undefined && c !== null && !(base.length && base[base.length - 1][0] === last[0] && base[base.length - 1][1] === c)) base.push([last[0], c]);
                if (last[0] > top[0][0]) out.push({ level: l.level, points: [base[0], ...top, ...base.slice(1).reverse()], line: top });
            }
            top = null;
            base = [];
        };
        for (let i = 0; i < pts.length; i++) {
            const [t, v] = pts[i];
            if (v === null) {
                if (top) close(limitAt(l, top[top.length - 1][0]));
                continue;
            }
            const prev = pts[i - 1];
            // (The segment from the point before, under the value the level holds over it.)
            const held = prev ? limitAt(l, prev[0]) : null;
            if (prev && prev[1] !== null && held !== null) {
                const a: [number, number] = [prev[0], prev[1]];
                const inB = beyond(v, held);
                if (top) {
                    if (inB) top.push([t, v]);
                    else {
                        // (Ends where the line crosses back.)
                        const x = cross(a, [t, v], held);
                        top.push(x);
                        base.push(x);
                        close();
                    }
                } else if (inB) {
                    // (Starts where the line crosses the limit.)
                    const x = cross(a, [t, v], held);
                    top = [x, [t, v]];
                    base = [x];
                }
            }
            // (The level's value from this point on: where it steps, the shape follows it, starts or ends here.)
            const c = limitAt(l, t);
            if (top) {
                if (c === held) continue;
                if (beyond(v, c)) {
                    if (held !== null) base.push([t, held]);
                    base.push([t, c!]);
                } else close(held);
            } else if (beyond(v, c)) {
                top = [[t, v]];
                base = [[t, c!]];
            }
        }
        if (top) close(limitAt(l, top[top.length - 1][0]));
    }
    return out;
}

/** A line's corners: a stepped line as the straight one it draws, each value held to the next point, then the jump. */
function lineCorners(points: Array<[number, number | null]>, step: boolean): Array<[number, number | null]> {
    if (!step) return points;
    const line: Array<[number, number | null]> = [];
    points.forEach((p, i) => {
        const prev = points[i - 1];
        if (prev && prev[1] !== null && p[1] !== null && p[0] > prev[0]) line.push([p[0], prev[1]]);
        line.push(p);
    });
    return line;
}

/** A line of straight segments with a corner added at each of `times` strictly inside a segment between two values. */
function withCorners(line: Array<[number, number | null]>, times: number[]): Array<[number, number | null]> {
    const out: Array<[number, number | null]> = [];
    const ts = [...new Set(times)].sort((a, b) => a - b);
    let k = 0;
    line.forEach((p, i) => {
        const prev = line[i - 1];
        while (k < ts.length && ts[k] <= (prev ? prev[0] : -Infinity)) k++;
        if (prev && prev[1] !== null && p[1] !== null) {
            while (k < ts.length && ts[k] < p[0]) {
                const t = ts[k++];
                out.push([t, prev[1] + ((p[1] - prev[1]) * (t - prev[0])) / (p[0] - prev[0])]);
            }
        }
        out.push(p);
    });
    return out;
}

/**
 * The most pieces a line is coloured by over time (limitTimePieces): past it the visual map costs ECharts
 * more than a frame on every draw, so the line keeps its own colour and its excursions their shading only.
 */
export const MAX_TIME_PIECES = 500;

/**
 * Pieces for an ECharts piecewise visual map on a line's times, for limits that change over time
 * (a level that follows a pen): each stretch of time the line is beyond a limit, in the colour of the
 * outermost limit it is beyond then, as limitBreach says against the levels at that moment. Times
 * between match no piece and keep the pen's colour.
 */
export function limitTimePieces(points: Array<[number, number | null]>, levels: Limit[], step = false, ink: Ink = LIGHT_INK): LimitPiece[] {
    const line = withCorners(lineCorners(points, step), levels.flatMap((l) => (l.steps ?? []).map((s) => s[0])));
    // (Every time the line crosses a level within a segment, and its corners: between two of them it is beyond the same limits.)
    const cuts: number[] = [];
    for (let i = 0; i < line.length; i++) {
        const [t, v] = line[i];
        cuts.push(t);
        const prev = line[i - 1];
        if (!prev || prev[1] === null || v === null || t <= prev[0]) continue;
        for (const l of levelsAt(levels, prev[0])) {
            const c = l.value;
            if ((prev[1] - c) * (v - c) < 0) cuts.push(prev[0] + ((c - prev[1]) / (v - prev[1])) * (t - prev[0]));
        }
    }
    const times = [...new Set(cuts)].sort((a, b) => a - b);
    const valueAt = (t: number): number | null => {
        // (The segment holding t: its value there along the line.)
        let lo = 0;
        let hi = line.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (line[mid][0] <= t) lo = mid;
            else hi = mid - 1;
        }
        const a = line[lo];
        const b = line[lo + 1];
        if (!b || a[1] === null || b[1] === null) return null;
        return b[0] > a[0] ? a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]) : b[1];
    };
    const inkOf = limitInk(ink);
    const out: LimitPiece[] = [];
    for (let i = 0; i + 1 < times.length; i++) {
        const mid = (times[i] + times[i + 1]) / 2;
        const v = valueAt(mid);
        const over = v === null ? null : limitBreach(v, levelsAt(levels, mid));
        if (!over) continue;
        const color = inkOf[over.level];
        const last = out[out.length - 1];
        if (last && last.color === color && last.lte === times[i]) last.lte = times[i + 1];
        else out.push({ gte: times[i], lte: times[i + 1], color });
    }
    return out;
}

/**
 * The values an axis should take in when it auto-ranges: the limits near the data (within one
 * data span of it), so a pen near its limits shows them and a far-off limit (an engineering high
 * of 1,000 over values of 50) does not flatten the line. With no data, every limit.
 */
export function limitsInView(values: number[], lo: number, hi: number): number[] {
    if (!(lo <= hi)) return values;
    const reach = Math.max(hi - lo, Math.abs(hi) * 0.05, 1e-9);
    return values.filter((v) => v >= lo - reach && v <= hi + reach);
}

/** Whether the limits of a pen drawn so apply: not to bars of a count or a sum per period, which are in other units. */
export function limitsApply(style: string | undefined, bars: { value: string } | undefined): boolean {
    return !(style === 'bar' && bars && (bars.value === 'count' || bars.value === 'sum'));
}

/** Whether a pen's limits take a level from its source (the tag or binding): shown, and a level neither typed nor off. */
export function inheritsLevels(own: PenLimits | undefined): boolean {
    if (!own || own.off) return false;
    return LIMIT_LEVELS.some((l) => own[l] === undefined);
}

/** A limit label's height on the chart (10 px text in a chip: its padding and border). */
export const LIMIT_LABEL_HEIGHT = 15;
/** The room at the top of a plot kept for note flags (on a phone the tallest), clear of limit labels. */
export const LIMIT_FLAG_ROOM = 20;

/**
 * Tops for the limit labels of one plot (pixels from its top), all its pens and axes together: each
 * as near the top it asks for (`want`) as the others allow, never covering another, all between
 * `minTop` and the plot's bottom. When the plot is too low for all of them, the closest ones join
 * into one label (its ids in order), so none is lost.
 */
export function layoutLimitLabels(items: Array<{ id: string; want: number }>, height: number, minTop = 0): Array<{ ids: string[]; top: number }> {
    const h = LIMIT_LABEL_HEIGHT;
    const gap = 2;
    const maxTop = Math.max(minTop, height - h);
    const groups = items.slice().sort((a, b) => a.want - b.want)
        .map((i) => ({ ids: [i.id], want: Math.max(minTop, Math.min(maxTop, i.want)) }));
    const fits = Math.max(1, Math.floor((maxTop - minTop) / (h + gap)) + 1);
    while (groups.length > fits) {
        let k = 0;
        for (let i = 1; i + 1 < groups.length; i++) {
            if (groups[i + 1].want - groups[i].want < groups[k + 1].want - groups[k].want) k = i;
        }
        groups[k].ids.push(...groups[k + 1].ids);
        groups.splice(k + 1, 1);
    }
    const tops: number[] = [];
    groups.forEach((g, i) => tops.push(i ? Math.max(g.want, tops[i - 1] + h + gap) : g.want));
    for (let i = groups.length - 1; i >= 0; i--) {
        tops[i] = Math.min(tops[i], i === groups.length - 1 ? maxTop : tops[i + 1] - h - gap);
    }
    return groups.map((g, i) => ({ ids: g.ids, top: Math.max(minTop, tops[i]) }));
}
