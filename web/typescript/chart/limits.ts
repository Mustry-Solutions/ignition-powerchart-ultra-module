/**
 * Pen limits: up to four levels per pen (HiHi, Hi, Lo, LoLo). Their values come from the tag
 * (its alarm setpoints and, when asked, its engineering range), from the binding of a bound pen,
 * or are typed on the chart. They are drawn as lines, as a shaded band beyond them, or both,
 * and the pen's line takes the limit's colour while it is outside a limit. Pure.
 */

import { formatValue } from './format';

export type LimitLevel = 'hihi' | 'hi' | 'lo' | 'lolo';
/** From the top down, as the editor lists them. */
export const LIMIT_LEVELS: LimitLevel[] = ['hihi', 'hi', 'lo', 'lolo'];
export const LIMIT_NAMES: Record<LimitLevel, string> = { hihi: 'HiHi', hi: 'Hi', lo: 'Lo', lolo: 'LoLo' };
export type LimitDraw = 'line' | 'band' | 'both';

/**
 * Limit colours: an amber for Hi and Lo and a burnt orange for HiHi and LoLo, darker steps of the
 * status palette's warning and serious (red is for bad quality and critical alarms), dark enough
 * for a 1 px line on the chart's surface (4.2:1 and 4.3:1). The two are close in hue on purpose
 * (one escalates the other), so they are never told apart by colour alone: HiHi and LoLo are
 * drawn heavier, and every line and trace mark carries its level's name.
 */
export const LIMIT_INK: Record<LimitLevel, string> = { hihi: '#c25a2b', hi: '#a66f00', lo: '#a66f00', lolo: '#c25a2b' };
/**
 * The band beyond a limit: the status palette's warning (Hi, Lo) and the HiHi line's burnt orange,
 * faint, so the trend reads through it and it never looks like the red of bad quality.
 */
export const LIMIT_FILL: Record<LimitLevel, string> = {
    hihi: 'rgba(194,90,43,0.085)', hi: 'rgba(250,178,25,0.10)', lo: 'rgba(250,178,25,0.10)', lolo: 'rgba(194,90,43,0.085)'
};

/**
 * The shade between a limit and the line where the line is beyond it: the limit's ink, light, so a
 * value beyond a limit shows by an area as well as by the line's colour (on an amber or orange pen
 * the line's colour hardly changes). Beyond HiHi the line is also beyond Hi: the shades add up.
 */
export const LIMIT_EXCURSION_FILL: Record<LimitLevel, string> = {
    hihi: 'rgba(194,90,43,0.26)', hi: 'rgba(166,111,0,0.20)', lo: 'rgba(166,111,0,0.20)', lolo: 'rgba(194,90,43,0.26)'
};
/** A halo along the line where it is beyond a limit (under it, wider), so the line reads thicker there. */
export const LIMIT_EXCURSION_HALO: Record<LimitLevel, string> = {
    hihi: 'rgba(194,90,43,0.42)', hi: 'rgba(166,111,0,0.36)', lo: 'rgba(166,111,0,0.36)', lolo: 'rgba(194,90,43,0.42)'
};

/**
 * A limit line's dash: Hi and Lo a fine dash, 1 px; HiHi and LoLo dash-dotted, 2 px, so they are told
 * from Hi and Lo by more than their colour and never read as a pen's line, an orange pen's included
 * (a pen's line is solid, or evenly dashed when it shares its colour with another pen).
 */
export const LIMIT_DASH = { inner: [5, 4], outer: [10, 3, 2, 3] };

/**
 * The stitch along a line where it is beyond a limit: short white gaps over the pen's own line, so
 * an excursion shows in any pen colour and on a plot only a few dozen pixels high.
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
}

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
}

/** A pen's limits as drawn: the levels that have a value, how they are drawn, and whether the line is coloured outside them. */
export interface ResolvedLimits {
    levels: Limit[];
    draw: LimitDraw;
    outside: boolean;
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
    for (const level of LIMIT_LEVELS) {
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
    return { levels, draw: own?.draw ?? source?.draw ?? 'line', outside: !own?.plain };
}

const isHigh = (l: LimitLevel) => l === 'hi' || l === 'hihi';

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
export function limitPieces(levels: Limit[], extent?: [number, number]): LimitPiece[] {
    const cuts = [...new Set(levels.map((l) => l.value))].sort((a, b) => a - b);
    if (!cuts.length) return [];
    // (The values in order: below the lowest cut, each cut on its own, between two cuts, above the
    // highest; each coloured as limitBreach says for a value in it.)
    type Part = { from?: number; to?: number; point?: number; color?: string };
    const colorAt = (v: number) => {
        const over = limitBreach(v, levels);
        return over ? LIMIT_INK[over.level] : undefined;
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
    const at = (l: LimitLevel) => levels.find((x) => x.level === l);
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

/** What is wrong with the order of the levels, such as "HiHi is below Hi", or null. */
export function limitOrderProblem(levels: Limit[]): string | null {
    const c = limitConflicts(levels)[0];
    return c ? `${LIMIT_NAMES[c.above.level]} is below ${LIMIT_NAMES[c.below.level]}` : null;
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
 * What a level in a conflict is told beside its field, such as "must be above Hi 82.0" (its first
 * conflict), by level. `fmt` formats a value as the pen does.
 */
export function conflictNotes(conflicts: LimitConflict[], fmt: (v: number) => string): Partial<Record<LimitLevel, string>> {
    const out: Partial<Record<LimitLevel, string>> = {};
    for (const c of conflicts) {
        out[c.above.level] ??= `must be above ${LIMIT_NAMES[c.below.level]} ${fmt(c.below.value)}`;
        out[c.below.level] ??= `must be below ${LIMIT_NAMES[c.above.level]} ${fmt(c.above.value)}`;
    }
    return out;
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
    return { apply, held: next };
}

/** A stretch of a pen's line beyond a limit, as a closed shape from the limit out to the line: [time, value] corners. */
export interface LimitExcursion {
    level: LimitLevel;
    points: Array<[number, number]>;
}

/**
 * Where a pen's line goes beyond its limits, as shapes between each limit and the line (shaded
 * under the line in the limit's colour, so a value beyond a limit shows by more than the line's
 * colour, also on a pen whose own colour is close to the limit's). Per level, strictly beyond it;
 * an excursion beyond HiHi is also beyond Hi, so its shades add up. `points` are the line's points
 * (null: a gap, where a shape ends); `step`: the line holds each value to the next point.
 */
export function limitExcursions(points: Array<[number, number | null]>, levels: Limit[], step = false): LimitExcursion[] {
    // (A stepped line as the straight one it draws: each value held to the next point, then the jump.)
    const line: Array<[number, number | null]> = [];
    points.forEach((p, i) => {
        const prev = points[i - 1];
        if (step && prev && prev[1] !== null && p[1] !== null && p[0] > prev[0]) line.push([p[0], prev[1]]);
        line.push(p);
    });
    const out: LimitExcursion[] = [];
    for (const l of levels) {
        const high = isHigh(l.level);
        const c = l.value;
        const beyond = (v: number) => (high ? v > c : v < c);
        // (Where the segment from a to b crosses the limit.)
        const cross = (a: [number, number], b: [number, number]): [number, number] => [a[0] + ((c - a[1]) / (b[1] - a[1])) * (b[0] - a[0]), c];
        let run: Array<[number, number]> | null = null;
        const close = () => {
            if (run && run[run.length - 1][0] > run[0][0]) out.push({ level: l.level, points: [[run[0][0], c], ...run, [run[run.length - 1][0], c]] });
            run = null;
        };
        for (let i = 0; i < line.length; i++) {
            const [t, v] = line[i];
            if (v === null) {
                close();
                continue;
            }
            const prev = line[i - 1];
            const from: [number, number] | undefined = prev && prev[1] !== null ? [prev[0], prev[1]] : undefined;
            if (beyond(v)) {
                // (Starts where the line crosses the limit, or at its first point after a gap.)
                if (!run) run = from ? [cross(from, [t, v])] : [];
                run.push([t, v]);
            } else if (run) {
                // (Ends where the line crosses back.)
                run.push(cross(from!, [t, v]));
                close();
            }
        }
        close();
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

/**
 * A typed limit value: a number with a point or a comma, or undefined. (One comma and no point is a
 * decimal comma; commas with a point group thousands.) See readLimitInput for why one is not.
 */
export function parseLimitInput(text: string): number | undefined {
    return readLimitInput(text).value;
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
