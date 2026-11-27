/**
 * Pen limits: up to four levels per pen (HiHi, Hi, Lo, LoLo). Their values come from the tag
 * (its alarm setpoints and, when asked, its engineering range), from the binding of a bound pen,
 * or are typed on the chart. They are drawn as lines, as a shaded band beyond them, or both,
 * and the pen's line takes the limit's colour while it is outside a limit. Pure.
 */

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
}

export interface Limit {
    level: LimitLevel;
    value: number;
    /** Typed on the chart (else it follows its source). */
    typed: boolean;
    /** Where a value that is not typed comes from. */
    from?: string;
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

function num(x: unknown): number | undefined {
    if (typeof x === 'number') return Number.isFinite(x) && Math.abs(x) < 1e300 ? x : undefined;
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
        if (typeof typed === 'number') {
            levels.push({ level, value: typed, typed: true });
            continue;
        }
        if (own?.eng && source?.eng && (level === 'hihi' || level === 'lolo')) {
            levels.push({ level, value: level === 'hihi' ? source.eng.high : source.eng.low, typed: false,
                from: level === 'hihi' ? 'engineering high' : 'engineering low' });
            continue;
        }
        const s = source?.levels[level];
        if (s) levels.push({ level, value: s.value, typed: false, from: s.from });
    }
    return { levels, draw: own?.draw ?? source?.draw ?? 'line', outside: !own?.plain };
}

const isHigh = (l: LimitLevel) => l === 'hi' || l === 'hihi';

/** The high limits from the lowest up, and the low ones from the highest down. */
function sides(levels: Limit[]): { highs: Limit[]; lows: Limit[] } {
    return {
        highs: levels.filter((l) => isHigh(l.level)).sort((a, b) => a.value - b.value),
        lows: levels.filter((l) => !isHigh(l.level)).sort((a, b) => b.value - a.value)
    };
}

/**
 * The limit a value is beyond: the outermost one it passes (above HiHi is HiHi, not Hi), or
 * null inside them. A value on a limit is inside it, as an Above Setpoint alarm is.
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

/**
 * Pieces for an ECharts piecewise visual map on a pen's values: the stretches beyond the limits, each
 * in the colour of the limit it is beyond (see limitBreach), from the limits' values in order, so they
 * never overlap, also when the levels are typed out of order (ECharts cannot draw overlapping pieces).
 * Values inside every limit match no piece and keep the pen's colour.
 *
 * With `extent` (the axis's min and max), the outermost pieces end a span beyond the axis instead of
 * at infinity: ECharts draws a line's colours only from pieces with two ends.
 */
export function limitPieces(levels: Limit[], extent?: [number, number]): Array<{ gt?: number; lte?: number; color: string }> {
    const cuts = [...new Set(levels.map((l) => l.value))].sort((a, b) => a - b);
    if (!cuts.length) return [];
    const out: Array<{ gt?: number; lte?: number; color: string }> = [];
    // (One stretch below the lowest value, one between each two, one above the highest, each
    // coloured as a value inside it is.)
    const bounds: Array<[number | undefined, number | undefined]> = [[undefined, cuts[0]]];
    for (let i = 0; i + 1 < cuts.length; i++) bounds.push([cuts[i], cuts[i + 1]]);
    bounds.push([cuts[cuts.length - 1], undefined]);
    for (const [a, b] of bounds) {
        const probe = a === undefined ? b! - 1 - Math.abs(b!) : b === undefined ? a + 1 + Math.abs(a) : (a + b) / 2;
        const over = limitBreach(probe, levels);
        if (!over) continue;
        const color = LIMIT_INK[over.level];
        const last = out[out.length - 1];
        // (Next to a stretch of the same colour: one piece.)
        if (last && last.color === color && last.lte === a) {
            if (b === undefined) delete last.lte;
            else last.lte = b;
            continue;
        }
        out.push({ ...(a !== undefined ? { gt: a } : {}), ...(b !== undefined ? { lte: b } : {}), color });
    }
    if (extent && out.length && !(out.length === 1 && out[0].gt === undefined && out[0].lte === undefined)) {
        const reach = Math.max(extent[1] - extent[0], Math.abs(cuts[cuts.length - 1] - cuts[0]), 1);
        const first = out[0];
        const last = out[out.length - 1];
        if (first.gt === undefined) first.gt = Math.min(extent[0], cuts[0]) - reach;
        if (last.lte === undefined) last.lte = Math.max(extent[1], cuts[cuts.length - 1]) + reach;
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

/** What is wrong with the order of the levels, such as "HiHi is below Hi", or null. */
export function limitOrderProblem(levels: Limit[]): string | null {
    const at = (l: LimitLevel) => levels.find((x) => x.level === l)?.value;
    const order: LimitLevel[] = ['hihi', 'hi', 'lo', 'lolo'];
    for (let i = 0; i < order.length; i++) {
        for (let j = i + 1; j < order.length; j++) {
            const a = at(order[i]);
            const b = at(order[j]);
            if (a !== undefined && b !== undefined && a < b) return `${LIMIT_NAMES[order[i]]} is below ${LIMIT_NAMES[order[j]]}`;
        }
    }
    return null;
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

/** A typed limit value: a number with a point or a comma, or undefined. */
export function parseLimitInput(text: string): number | undefined {
    const s = text.trim().replace(/\s/g, '');
    if (!s) return undefined;
    // (One comma and no point is a decimal comma; commas with a point group thousands.)
    const norm = s.includes('.') ? s.replace(/,/g, '') : /^[-+]?\d*,\d+$/.test(s) ? s.replace(',', '.') : s;
    return /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(norm) ? num(parseFloat(norm)) : undefined;
}
